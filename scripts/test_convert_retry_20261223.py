#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
test_convert_retry_20261223.py · md2docx_batch build() 的 convert_doc 失败自动重试回归测试

背景（2026-12-23）：
  editor_sdk 瞬时高负载时，convert_doc.py 会以非 0 退出码失败（随后探针 ok、重试一次即过）。
  之前只能人工重跑；现在 build() 在「退出码非 0 或 docx 未本轮新生成」时自动重试，
  默认 1 次、间隔 3 秒（CONVERT_RETRY / CONVERT_RETRY_WAIT，可用 --retry / --retry-wait 覆盖）。

守四件事（全部用桩 subprocess.run，不依赖 editor_sdk）：
  ① 第 1 次 convert_doc 失败 → 自动重试 1 次 → 第 2 次成功 = 成功（calls=2, ok）
  ② --retry 0（CONVERT_RETRY=0）→ 不重试，维持旧行为（calls=1, 失败）
  ③ 一直失败（重试用尽）→ 仍按原失败路径返回（calls=2, docx=False, err 含「退出码」）
  ④ 成功路径无回归：第 1 次即成功时只调用 1 次 convert_doc，结果 ok

运行：python3 scripts/test_convert_retry_20261223.py
"""

import os
import sys
import shutil
import subprocess
import types

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

import md2docx_batch as mb

PASS, FAIL = [], []


def check(name, cond, detail=''):
    (PASS if cond else FAIL).append((name, detail))
    print(('  PASS  ' if cond else 'FAIL  ') + name + (f'  [{detail}]' if detail and not cond else ''))


SAMPLE = 'docs/提交41d9d02_diff统计_20261223_v1.md'
DOCX = os.path.join(ROOT, 'docs', '提交41d9d02_diff统计_20261223_v1.docx')
HTML = os.path.join(ROOT, 'output', 'md2docx', '提交41d9d02_diff统计_20261223_v1.html')


def run_case(mode, retry_n):
    """mode: 'fail_then_ok' | 'always_fail' | 'ok_first'

    返回 (r, calls)。用桩替换 subprocess.run，仅拦截 convert_doc.py 调用。
    """
    calls = {'n': 0}
    real_run = subprocess.run
    real_bytes = None

    def fake_run(cmd, **kw):
        nonlocal real_bytes
        if any('convert_doc.py' in str(c) for c in cmd):
            calls['n'] += 1
            out = cmd[cmd.index('--output') + 1]
            if mode == 'ok_first' or (mode == 'fail_then_ok' and calls['n'] >= 2):
                if real_bytes is None:
                    real_bytes = open(DOCX, 'rb').read()
                with open(out, 'wb') as f:
                    f.write(real_bytes)
                return types.SimpleNamespace(returncode=0, stdout='{"verify":{}}', stderr='')
            # 失败：不写 docx
            return types.SimpleNamespace(returncode=1, stdout='', stderr='simulated fail')
        return real_run(cmd, **kw)

    # 备份会被覆盖的 docx/html
    bak_docx = DOCX + '.t_bak'
    bak_html = HTML + '.t_bak'
    if os.path.exists(DOCX):
        shutil.copy2(DOCX, bak_docx)
    if os.path.exists(HTML):
        shutil.copy2(HTML, bak_html)
    old = (mb.CONVERT_RETRY, mb.CONVERT_RETRY_WAIT)
    mb.CONVERT_RETRY, mb.CONVERT_RETRY_WAIT = retry_n, 0.1
    subprocess.run = fake_run
    try:
        r = mb.build(SAMPLE, do_convert=True, use_cache=False)  # 关缓存：本测试测的是重试，不是缓存
    finally:
        subprocess.run = real_run
        mb.CONVERT_RETRY, mb.CONVERT_RETRY_WAIT = old
        if os.path.exists(bak_docx):
            shutil.copy2(bak_docx, DOCX)
            os.remove(bak_docx)
        if os.path.exists(bak_html):
            shutil.copy2(bak_html, HTML)
            os.remove(bak_html)
    return r, calls['n']


def main():
    print('\n[一] 第1次失败 → 自动重试 → 第2次成功')
    r, n = run_case('fail_then_ok', 1)
    check('convert_doc 被调用 2 次', n == 2, f'实际 {n}')
    check('最终 ok（docx 非空）', bool(r.get('docx')), str(r.get('err')))

    print('\n[二] --retry 0 → 不重试（旧行为）')
    r, n = run_case('always_fail', 0)
    check('convert_doc 只调用 1 次', n == 1, f'实际 {n}')
    check('失败（docx=None）', not r.get('docx'))
    check('err 含「退出码」', '退出码' in (r.get('err') or ''), str(r.get('err')))

    print('\n[三] 一直失败 → 重试用尽仍失败')
    r, n = run_case('always_fail', 1)
    check('convert_doc 被调用 2 次', n == 2, f'实际 {n}')
    check('失败（docx=None）', not r.get('docx'))
    check('err 含「退出码」', '退出码' in (r.get('err') or ''), str(r.get('err')))

    print('\n[四] 成功路径无回归：第1次即成功')
    r, n = run_case('ok_first', 1)
    check('convert_doc 只调用 1 次', n == 1, f'实际 {n}')
    check('ok', bool(r.get('docx')))

    print(f'\n合计 {len(PASS) + len(FAIL)} 项：PASS {len(PASS)} / FAIL {len(FAIL)}')
    return 0 if not FAIL else 1


if __name__ == '__main__':
    sys.exit(main())
