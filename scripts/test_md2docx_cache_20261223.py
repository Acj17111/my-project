#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
test_md2docx_cache_20261223.py · md2docx_batch 内容哈希缓存回归测试

背景（2026-12-23）：
  build() 新增内容哈希缓存：key = md 内容 sha1 + 本脚本 sha1，值含 docx sha1 与
  heading/toc/missing/cover/fixed。命中（md 没变、docx 的 sha1 与缓存一致）即跳过
  convert_doc（不调 editor_sdk）。--no-cache 关闭。

守六件事（全部用桩 subprocess.run，不依赖 editor_sdk）：
  ① 首次转换（无缓存）→ 调 convert_doc 1 次，并写入缓存条目
  ② 再跑一次 → 命中缓存，convert_doc 调 0 次，结果带 cached=True
  ③ --no-cache（use_cache=False）→ 忽略缓存，调 convert_doc 1 次
  ④ md 内容变了 → 缓存失效（key 变），调 convert_doc 1 次
  ⑤ docx 被改过（sha1 与缓存不符）→ 缓存失效，调 convert_doc 1 次
  ⑥ 缓存文件损坏 → 不报错，照常转换

运行：python3 scripts/test_md2docx_cache_20261223.py
"""

import os
import sys
import json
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


SAMPLE = os.path.join(ROOT, 'docs', '提交41d9d02_diff统计_20261223_v1.md')
DOCX = os.path.join(ROOT, 'docs', '提交41d9d02_diff统计_20261223_v1.docx')
HTML = os.path.join(ROOT, 'output', 'md2docx', '提交41d9d02_diff统计_20261223_v1.html')
CACHE = mb.CACHE_PATH
TMP_MD = SAMPLE.replace('.md', '.t_cache.md')
TMP_DOCX = TMP_MD.replace('.md', '.docx')
TMP_HTML = os.path.join(ROOT, 'output', 'md2docx', os.path.basename(TMP_MD).replace('.md', '.html'))


def _cleanup():
    for p in (TMP_MD, TMP_DOCX, TMP_HTML):
        if os.path.exists(p):
            os.remove(p)


def run_build(md_path, use_cache, real_docx_bytes, calls):
    """桩化 convert_doc：把 real_docx_bytes 写到 --output 路径；返回 build 结果 + 调用计数。"""
    real_run = subprocess.run

    def fake_run(cmd, **kw):
        if any('convert_doc.py' in str(c) for c in cmd):
            calls['n'] += 1
            out = cmd[cmd.index('--output') + 1]
            with open(out, 'wb') as f:
                f.write(real_docx_bytes)
            return types.SimpleNamespace(returncode=0, stdout='{"verify":{}}', stderr='')
        return real_run(cmd, **kw)

    subprocess.run = fake_run
    try:
        return mb.build(md_path, do_convert=True, use_cache=use_cache)
    finally:
        subprocess.run = real_run


def main():
    # 备份现场
    bak_md = SAMPLE + '.t_bak'
    bak_docx = DOCX + '.t_bak'
    bak_html = HTML + '.t_bak'
    bak_cache = CACHE + '.t_bak' if os.path.exists(CACHE) else None
    for src, dst in ((SAMPLE, bak_md), (DOCX, bak_docx), (HTML, bak_html)):
        if os.path.exists(src):
            shutil.copy2(src, dst)
    if bak_cache:
        shutil.copy2(CACHE, bak_cache)
    real_bytes = open(DOCX, 'rb').read()
    try:
        # 用临时 md/docx 避免污染正式文档
        shutil.copy2(SAMPLE, TMP_MD)
        shutil.copy2(DOCX, TMP_DOCX)
        if os.path.exists(CACHE):
            os.remove(CACHE)   # 从干净缓存开始

        print('\n[一] 首次转换（临时 md、无缓存）')
        calls = {'n': 0}
        r = run_build(TMP_MD, True, real_bytes, calls)
        check('convert_doc 调用 1 次', calls['n'] == 1, f'实际 {calls["n"]}')
        check('r.cached 为假', not r.get('cached'))
        check('缓存文件已生成', os.path.exists(CACHE))

        print('\n[二] 再跑一次 → 命中缓存')
        calls = {'n': 0}
        r = run_build(TMP_MD, True, real_bytes, calls)
        check('convert_doc 调用 0 次（跳过转换）', calls['n'] == 0, f'实际 {calls["n"]}')
        check('r.cached 为真', bool(r.get('cached')))
        check('docx 路径非空', bool(r.get('docx')))

        print('\n[三] --no-cache → 忽略缓存')
        calls = {'n': 0}
        r = run_build(TMP_MD, False, real_bytes, calls)
        check('convert_doc 调用 1 次', calls['n'] == 1, f'实际 {calls["n"]}')
        check('r.cached 为假', not r.get('cached'))

        print('\n[四] md 内容变了 → 缓存失效')
        _cleanup()
        shutil.copy2(SAMPLE, TMP_MD)
        shutil.copy2(DOCX, TMP_DOCX)
        calls = {'n': 0}
        run_build(TMP_MD, True, real_bytes, calls)   # 先建缓存
        with open(TMP_MD, 'a', encoding='utf-8') as f:
            f.write('\n<!-- cache test change -->\n')   # 改 md 内容
        calls = {'n': 0}
        r = run_build(TMP_MD, True, real_bytes, calls)
        check('md 改动 → convert_doc 被调用 1 次', calls['n'] == 1, f'实际 {calls["n"]}')
        check('r.cached 为假', not r.get('cached'))

        print('\n[五] docx 被改过（sha1 不符）→ 缓存失效')
        _cleanup()
        shutil.copy2(SAMPLE, TMP_MD)
        shutil.copy2(DOCX, TMP_DOCX)
        calls = {'n': 0}
        run_build(TMP_MD, True, real_bytes, calls)   # 建缓存
        with open(TMP_DOCX, 'ab') as f:
            f.write(b'\x00')                            # 改 docx 一字节
        calls = {'n': 0}
        r = run_build(TMP_MD, True, real_bytes, calls)
        check('docx 改动 → convert_doc 被调用 1 次', calls['n'] == 1, f'实际 {calls["n"]}')
        check('r.cached 为假', not r.get('cached'))

        print('\n[六] 缓存文件损坏 → 不报错，照常转换')
        with open(CACHE, 'w', encoding='utf-8') as f:
            f.write('{not json!!')
        calls = {'n': 0}
        r = run_build(TMP_MD, True, real_bytes, calls)
        check('损坏缓存 → convert_doc 被调用 1 次', calls['n'] == 1, f'实际 {calls["n"]}')
        check('结果 ok', bool(r.get('docx')))
        check('缓存被重建为合法 JSON',
              isinstance(json.load(open(CACHE, encoding='utf-8')), dict))
    finally:
        _cleanup()
        # 还原现场
        for bak, dst in ((bak_md, SAMPLE), (bak_docx, DOCX), (bak_html, HTML)):
            if os.path.exists(bak):
                shutil.copy2(bak, dst)
                os.remove(bak)
        if bak_cache:
            shutil.copy2(bak_cache, CACHE)
            os.remove(bak_cache)
        elif os.path.exists(CACHE):
            os.remove(CACHE)   # 测试前本无缓存 → 恢复为无缓存

    print(f'\n合计 {len(PASS) + len(FAIL)} 项：PASS {len(PASS)} / FAIL {len(FAIL)}')
    return 0 if not FAIL else 1


if __name__ == '__main__':
    sys.exit(main())
