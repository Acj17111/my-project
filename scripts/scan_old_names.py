#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
旧名残留精确扫描（区分「文件名引用」与「普通词句」）。

为什么需要区分
--------------
上一版脚本把中文词「使用说明」也当旧名扫，产生大量误报 ——
「管理员使用说明」是文档标题里的普通词组，不是文件名引用。
这类误报 34 处，会淹没真正的问题（实际只有 1 处）。

判定口径
--------
只有**同时满足**以下两条才算「旧名残留」：
  ① 9 个 base 名之一，且后接的不是 _20261205_v1
  ② 该名字处于「文件引用形态」：
     - 紧跟扩展名（.md / .docx / .pdf / .txt / .html）
     - 或位于反引号内、docs/ 路径内
     即：形如 `xxx.md`、docs/xxx.md、`docs/xxx.pdf`

纯文字（如「管理员使用说明」「本文档仅为使用说明」）不计。

豁免
----
docs/文档命名规范化对照表_20261209_v1.md
  该文档的「原名」列就是要记录 9 个旧名，属功能内容，不是残留。

用法
----
    python3 scripts/scan_old_names.py
    python3 scripts/scan_old_names.py --all    # 同时列出被判定为「普通词句」的命中
"""

import glob
import io
import os
import re
import sys

NAMES = [
    'cloud_integration_report',
    'phase1_architecture',
    'phase1_decisions',
    'phase1_product',
    'phase3_test_report',
    'phase5_online_acceptance',
    '使用说明',
    '组合Skill清单',
    '需求纪要',
]

SUFFIX = '_20261205_v1'
EXTS = ('md', 'docx', 'pdf', 'txt', 'html')
# 文件名引用的右侧形态：紧跟 .ext 或 .ext 前的边界
REF_TAIL = re.compile(r'\.(%s)\b' % '|'.join(EXTS))
# 左侧形态：反引号、/ 、括号、《 》 开头，或行首
LEFT_OK = set('`/(（《【[ \t"\'>')

EXEMPT = {
    'docs/文档命名规范化对照表_20261209_v1.md',
    'docs\\文档命名规范化对照表_20261209_v1.md',
}

PATTERNS = [
    'docs/*.md', 'docs/*.txt',
    'scripts/*.py', 'scripts/*.mjs',
    'config/*.json',
    '*.md', '*.py', '*.ps1', '*.json',
]


def is_file_ref(line, j, n):
    """判断 line[j:j+len(n)] 是否是「文件名引用」而非普通词句。"""
    tail = line[j + len(n):]
    after_suffix = tail.startswith(SUFFIX)
    if after_suffix:
        return False, False            # 已是新名
    # 右侧必须紧跟扩展名
    m = REF_TAIL.match(tail)
    if not m:
        return False, False            # 普通词句
    # 左侧必须是路径/反引号/括号等引用语境
    if j == 0:
        return True, True
    left = line[j - 1]
    if left in LEFT_OK:
        return True, True
    # docs/ 前缀
    if line[max(0, j - 6):j].endswith('docs/'):
        return True, True
    return True, False                 # 有扩展名但左侧是别的字，仍可能误报


def scan(path, show_all=False):
    stale, plain = [], []
    try:
        fh = io.open(path, encoding='utf-8', errors='replace')
    except Exception as e:
        return [(0, '?', f'<读取失败 {e}>')], []

    with fh:
        for lineno, line in enumerate(fh, 1):
            for n in NAMES:
                start = 0
                while True:
                    j = line.find(n, start)
                    if j < 0:
                        break
                    hit, ref = is_file_ref(line, j, n)
                    if hit:
                        snip = line.strip()
                        if len(snip) > 120:
                            snip = snip[:120] + '…'
                        if ref:
                            stale.append((lineno, n, snip))
                        elif show_all:
                            plain.append((lineno, n, snip))
                    start = j + len(n)
    return stale, plain


def main():
    show_all = '--all' in sys.argv
    files = []
    for pat in PATTERNS:
        files.extend(glob.glob(pat))
    files = sorted(set(f for f in files if os.path.isfile(f)))

    all_stale = []
    plain_total = 0

    for f in files:
        if f in EXEMPT or os.path.basename(f) in {os.path.basename(x) for x in EXEMPT}:
            continue
        stale, plain = scan(f, show_all)
        plain_total += len(plain)
        if stale:
            all_stale.append((f, stale))
        if plain and show_all:
            print(f'[普通词句·不计] {f}: {len(plain)} 处')

    print(f'\n扫描文件数: {len(files)}（豁免 1 份对照表）')
    print(f'判定为普通词句（不计）: {plain_total} 处')
    print(f'旧文件名引用残留: {sum(len(s) for _, s in all_stale)} 处')
    print()

    if all_stale:
        for f, stale in all_stale:
            print(f'=== {f} （{len(stale)} 处）')
            for lineno, name, snip in stale:
                print(f'  L{lineno}  [{name}]')
                print(f'        {snip}')
        print('\n结论：存在旧文件名引用残留。')
        return 1

    print('结论：全部文件中已无旧文件名引用。')
    return 0


if __name__ == '__main__':
    sys.exit(main())
