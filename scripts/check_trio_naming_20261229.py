#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
check_trio_naming_20261229.py —— docs/ 三件套命名核对（可重跑）

用途：
  核对 docs/ 下的「三件套」（.md + .docx + .pdf 同 stem）文件名是否符合
  「名称_YYYYMMDD_vN」惯例，并列出不符合的特例。

用法：
  python scripts/check_trio_naming_20261229.py            # 全量统计 + 列表
  python scripts/check_trio_naming_20261229.py --quiet    # 只打印汇总行
  python scripts/check_trio_naming_20261229.py --check <stem>   # 只核对指定 stem
  退出码：0 = 所有三件套符合惯例（或 --check 目标符合）；1 = 有不符合项。

口径（与 docs/post_restart_verify说明三件套命名核对_20261229_v1.md 一致）：
  - 三件套 = 同一 stem 同时存在 .md / .docx / .pdf 三个文件
  - 符合惯例 = stem 匹配 ^(.*?)_(\\d{8})(?:_v(\\d+))?$
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(ROOT, 'docs')
PAT = re.compile(r'^(.*?)_(\d{8})(?:_v(\d+))?$')


def collect(docs_dir=DOCS):
    files = os.listdir(docs_dir)
    bases = {}
    for f in files:
        stem, ext = os.path.splitext(f)
        bases.setdefault(stem, set()).add(ext)
    three = sorted(k for k, v in bases.items() if {'.md', '.docx', '.pdf'} <= v)
    return files, three


def check(three, pat=PAT):
    bad = [k for k in three if not pat.match(k)]
    with_v = [k for k in three if pat.match(k) and pat.match(k).group(3)]
    return bad, with_v


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    quiet = '--quiet' in argv
    target = None
    if '--check' in argv:
        i = argv.index('--check')
        if i + 1 < len(argv):
            target = argv[i + 1]

    files, three = collect()

    if target:
        hit = [k for k in three if k == target]
        if not hit:
            print('NOT-TRIO: %s 不在三件套列表中（缺 md/docx/pdf 之一）' % target)
            return 1
        ok = bool(PAT.match(hit[0]))
        print('%s  %s' % ('OK' if ok else 'BAD', hit[0]))
        return 0 if ok else 1

    bad, with_v = check(three)
    print('docs 文件总数: %d' % len(files))
    print('三件套组数: %d' % len(three))
    print('符合 名称_YYYYMMDD_vN: %d' % (len(three) - len(bad)))
    print('不符合: %d' % len(bad))
    print('带 _vN 后缀: %d / %d' % (len(with_v), len(three)))
    if not quiet:
        for b in bad:
            print('  BAD %s' % b)
    return 0 if not bad else 1


if __name__ == '__main__':
    sys.exit(main())
