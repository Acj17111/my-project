#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""串行单份预热：逐份 check_one + 写 docchk 缓存（绕开 --all 批量转换撞 editor_sdk 卡死）。

用法:
    python tmp_preheat_serial.py            # 跑一轮（逐份处理缺缓存的 docs）
    python tmp_preheat_serial.py --once     # 只处理 1 份后退出（调试）
    python tmp_preheat_serial.py --limit N  # 本次最多处理 N 份

可选可调参数（环境变量）:
    PREHEAT_MAX_MIN   单轮总时长上限（分钟，默认 25）
    PREHEAT_RETRIES   单份失败重试次数（默认 1）

落盘:
    output/docchk_cache.json  → 用 check_changed 的 _file_sig/_save_cache，判据与 --all 一致
    tmp_serial.log            → 追加日志（每份一行）
"""

import argparse
import importlib.util
import json
import os
import subprocess
import sys
import time

ROOT = r'D:\workbuddy\2026-11-13-19-31-51'
PROBE = os.path.join(ROOT, 'scripts', 'check_editor_sdk.mjs')
PS1 = os.path.join(ROOT, 'scripts', 'guard_editor_sdk.ps1')
CACHE_PATH = os.path.join(ROOT, 'output', 'docchk_cache.json')
LOG = os.path.join(ROOT, 'tmp_serial.log')


def log(msg):
    line = '[%s] %s' % (time.strftime('%H:%M:%S'), msg)
    with open(LOG, 'a', encoding='utf-8') as f:
        f.write(line + '\n')
    print(line, flush=True)


def load_mod():
    spec = importlib.util.spec_from_file_location(
        'cc', os.path.join(ROOT, 'scripts', 'check_changed_docs_content.py'))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def probe():
    """探针：ok=True 表示 editor_sdk 可用。失败重试 2 次。"""
    for _ in range(2):
        try:
            r = subprocess.run(['node', PROBE], cwd=ROOT, capture_output=True,
                               text=True, encoding='utf-8', timeout=30)
            if '\u2713 editor_sdk' in ((r.stdout or '') + (r.stderr or '')):
                return True
        except Exception:
            pass
        time.sleep(1.5)
    return False


def restart_sdk():
    """调 guard 重启 editor_sdk；最终以探针为准。"""
    try:
        subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass',
                        '-File', PS1, '-Probe', '-Restart', '-IntervalSec', '3'],
                       cwd=ROOT, capture_output=True, text=True, encoding='utf-8',
                       errors='replace', timeout=120)
    except Exception as e:
        log('  guard 调用异常: %s' % e)
    time.sleep(2)
    return probe()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--once', action='store_true')
    ap.add_argument('--limit', type=int, default=0)
    args = ap.parse_args()

    max_min = float(os.environ.get('PREHEAT_MAX_MIN', '25'))
    retries = int(os.environ.get('PREHEAT_RETRIES', '1'))
    t0 = time.time()

    m = load_mod()
    log('=== serial preheat start（预算 %g 分钟，重试 %d）===' % (max_min, retries))

    # 读现有缓存
    try:
        with open(CACHE_PATH, encoding='utf-8') as f:
            cache = json.load(f) or {}
    except Exception:
        cache = {}

    all_md = m.all_md() or []
    pending = []
    for rel in all_md:
        try:
            sig = m._file_sig(os.path.join(ROOT, rel))
            ent = cache.get(rel)
            if isinstance(ent, dict) and ent.get('sig') == sig and ent.get('v') == m.CACHE_VERSION \
                    and isinstance(ent.get('r'), dict) and ent['r'].get('missing') is not None:
                continue
        except Exception:
            pass
        pending.append(rel)

    log('docs 总数 %d，已缓存 %d，待处理 %d' % (len(all_md), len(all_md) - len(pending), len(pending)))
    done = 0
    failed = 0
    i = 0
    while i < len(pending):
        if (time.time() - t0) / 60 >= max_min:
            log('预算到点，退出（本轮处理 %d 份）' % done)
            break
        if args.limit and done >= args.limit:
            log('达到 --limit %d，退出' % args.limit)
            break

        rel = pending[i]
        # 每份之前探针
        if not probe():
            log('  sdk 不可用 → guard 重启')
            if not restart_sdk():
                log('  sdk 重启后仍不可用 → 等下一次')
                i += 1
                continue

        ok = False
        for attempt in range(retries + 1):
            try:
                r = m.check_one(rel)
            except Exception as e:
                r = {'path': rel, 'missing': None, 'suspect': False,
                     'err': '%s: %s' % (type(e).__name__, e)}
            if r.get('missing') is not None:
                # 写缓存（与 --all 同格式）
                try:
                    sig = m._file_sig(os.path.join(ROOT, rel))
                    cache[rel] = {'sig': sig, 'v': m.CACHE_VERSION, 'r': r}
                    m._save_cache(CACHE_PATH, cache)
                except Exception as e:
                    log('  写缓存失败: %s' % e)
                miss = r.get('missing')
                log('  [OK] %s  missing=%s' % (rel, miss))
                ok = True
                done += 1
                break
            # 失败：探针一下，不可用就 guard 重启再试
            if attempt < retries:
                log('  [RETRY] %s  missing=None' % rel)
                if not probe():
                    log('    sdk 不可用 → guard 重启')
                    restart_sdk()
        if not ok:
            failed += 1
            log('  [SKIP] %s  重试 %d 次仍 missing=None（留给下一轮）' % (rel, retries))
        i += 1
        if args.once:
            break

    log('=== serial preheat end: 成功 %d，跳过 %d，剩余 %d ==='
        % (done, failed, len(pending) - i))
    with open(CACHE_PATH, encoding='utf-8') as f:
        try:
            print('docchk 缓存当前 %d 条' % len(json.load(f)))
        except Exception:
            pass


if __name__ == '__main__':
    main()
