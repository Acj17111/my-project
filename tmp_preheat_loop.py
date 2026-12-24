#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""预热总控：反复调用 tmp_preheat_serial.py 直到 docchk 缓存达到 217（或达到上限轮数）。

用法:
    python tmp_preheat_loop.py

行为:
  - 每轮：python tmp_preheat_serial.py（自带 25 分钟预算、单份 retry 1 次、sdk 不可用就 guard 重启）
  - 每轮结束后读 output/docchk_cache.json 条数，满 217 就停
  - 若连续 3 轮条数零增长，写告警并继续（不自杀，需人工看）
  - serial 的 stderr 在 rc!=0 时转发到 tmp_loop.log，全文另存 tmp_serial.err.log
  - 日志：tmp_loop.log
"""

import json
import os
import subprocess
import sys
import time

ROOT = r'D:\workbuddy\2026-11-13-19-31-51'
CACHE = os.path.join(ROOT, 'output', 'docchk_cache.json')
LOG = os.path.join(ROOT, 'tmp_loop.log')
ERR_LOG = os.path.join(ROOT, 'tmp_serial.err.log')
TARGET = 217
MAX_ROUNDS = 200
ZERO_STALL = 3


def count():
    try:
        with open(CACHE, encoding='utf-8') as f:
            return len(json.load(f))
    except Exception:
        return -1


def log(msg):
    line = '[%s] %s' % (time.strftime('%H:%M:%S'), msg)
    with open(LOG, 'a', encoding='utf-8') as f:
        f.write(line + '\n')
    print(line, flush=True)


def main():
    log('=== loop start（目标 %d）===' % TARGET)
    rounds = 0
    zero = 0
    while True:
        n = count()
        log('round %d 开始，当前 %d/%d' % (rounds, n, TARGET))
        if n >= TARGET:
            log('=== 达成 %d 条，DONE ===' % n)
            break
        if rounds >= MAX_ROUNDS:
            log('=== 达到最大轮数 %d，停止（当前 %d）===' % (MAX_ROUNDS, n))
            break
        r = subprocess.run([sys.executable, os.path.join(ROOT, 'tmp_preheat_serial.py')],
                           cwd=ROOT, capture_output=True, text=True, encoding='utf-8',
                           errors='replace')
        tail = '\n'.join((r.stdout or '').rstrip().splitlines()[-2:])
        log('round %d 结束 rc=%d | %s' % (rounds, r.returncode, tail.replace('\n', ' / ')))
        # ── stderr 转发：rc!=0 时把 serial 的 traceback 记下来，
        #    同时全文另存 tmp_serial.err.log，方便定位 rc=1 的崩溃根因。
        err = (r.stderr or '').rstrip()
        if err:
            with open(ERR_LOG, 'a', encoding='utf-8') as f:
                f.write('===== round %d  %s  rc=%d =====\n%s\n' % (
                    rounds, time.strftime('%H:%M:%S'), r.returncode, err))
            if r.returncode != 0:
                tail_err = ' / '.join(err.splitlines()[-8:])
                log('  stderr(tail): ' + tail_err)
        after = count()
        if after > n:
            zero = 0
        else:
            zero += 1
            if zero >= ZERO_STALL:
                log('!! 连续 %d 轮零增长（停在 %d/%d），请人工检查 editor_sdk 稳定性'
                    % (zero, after, TARGET))
                zero = 0
        rounds += 1
        time.sleep(2)
    log('=== loop end 当前 %d/%d，共 %d 轮 ===' % (count(), TARGET, rounds))


if __name__ == '__main__':
    main()
