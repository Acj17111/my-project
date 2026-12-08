#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
修正 docx 里的 HTML 实体**多层转义**残留

## 问题是什么

docx 的 word/document.xml 是 XML。在 XML 里：

    <w:t>a =&gt; b</w:t>      单层：正确。XML 解析得 'a => b'，Word 显示 'a => b'
    <w:t>a =&amp;gt; b</w:t>   双层：错误。XML 解析得 'a =&gt; b'，Word 显示 'a =&gt; b'

转换器（html-to-doc）把 HTML 文本写进 XML 时，若原文本已含实体，会再转义一次，
形成「双层」。这类节点的 Word 显示结果是实体字面量，需要修。

## 修法

对每个 <w:t> 的文本：

  1. 反复 unescape 直到稳定 → 得到「Word 本应显示的文本」
  2. 对该文本做一次合法 XML 转义 → 得到「正确的 XML 文本」
  3. 仅当 (2) != 原文本 时才替换，并计数

第 1 步必须循环：unescape 一次只解一层，双层需要解两次。

## 历史缺陷（本文件曾存在的两个 bug，勿回归）

① 自我抵消：旧实现是 `_xml_safe(html.unescape(inner))`，
   两函数互为逆运算，净效果为零 —— 「修正条数」恒为 0，从不真正修。
② 假阳性：旧实现把单层 `&gt;` 当作需修（其实已合法），
   反而把合法的 `&amp;amp;` 改成 `&amp;`。计数增加了，但方向是错的。

现改为「解到稳定 → 重新转义 → 严格比较」，两个问题一并消除。
"""

import re
import html
import os
import shutil
import zipfile
import sys

# <w:t ...>文本</w:t>。文本部分不含 '<'（XML 文本节点的实体已转义，不会有裸 <）
_WT = re.compile(r'(<w:t[^>]*>)([^<]*)(</w:t>)')

# unescape 收敛上限，防止异常输入（如超长实体链）无限循环
_MAX_UNESCAPE_ROUNDS = 8


def to_display_text(s):
    """反复 unescape 直到稳定，得到「Word 本应显示的文本」。

    单层 'a =&gt; b'      → 'a => b'（一次即稳定）
    双层 'a =&amp;gt; b'  → 'a => b'（两次才稳定）
    """
    prev = None
    for _ in range(_MAX_UNESCAPE_ROUNDS):
        if prev == s:
            break
        prev = s
        s = html.unescape(s)
    return s


def to_legal_xml(text):
    """把显示文本转成合法的 XML 文本节点内容（只转义必须转义的三个字符）。"""
    return text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def fix_docx(docx_path, dry_run=False):
    """修正 docx 里的多层实体转义。

    @param docx_path docx 文件路径
    @param dry_run   True 时只统计不写回
    @returns dict    {'changed': 实际替换的节点数, 'scanned': 扫描的节点数,
                      'samples': [(原文本, 新文本), ...] 最多 5 条}
    """
    tmp = docx_path + '.fixtmp'
    changed = 0
    scanned = 0
    samples = []

    with zipfile.ZipFile(docx_path) as zin, zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == 'word/document.xml':
                s = data.decode('utf-8')

                def rep(m):
                    nonlocal changed, scanned
                    head, inner, tail = m.group(1), m.group(2), m.group(3)
                    if not inner:
                        return m.group(0)
                    scanned += 1

                    legal = to_legal_xml(to_display_text(inner))
                    if legal == inner:
                        return m.group(0)          # 已经合法：不动，也不计数

                    changed += 1
                    if len(samples) < 5:
                        samples.append((inner, legal))
                    return head + legal + tail

                s = _WT.sub(rep, s)
                data = s.encode('utf-8')
            zout.writestr(item, data)

    if dry_run:
        os.remove(tmp)       # 预演：删临时文件，保留原 docx
    else:
        shutil.move(tmp, docx_path)

    return {'changed': changed, 'scanned': scanned, 'samples': samples}


if __name__ == '__main__':
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    dry = '--dry-run' in sys.argv
    for p in args:
        r = fix_docx(p, dry_run=dry)
        flag = '（预演，未写回）' if dry else ''
        print(f'{p}: 扫描 {r["scanned"]} 个文本节点，修正 {r["changed"]} 处{flag}')
        for old, new in r['samples']:
            print(f'    {old!r} → {new!r}')
