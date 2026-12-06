#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
修正 docx 里的 HTML 实体残留

背景：html-to-doc 的转换器不解析 HTML 实体，`&amp;` 会被原样写进 docx，
Word 里显示成 "&amp;" 而不是 "&"。凡是正文含 & < > 的文档都会中招
（代码片段、比较符号、URL 参数尤其常见）。

修法：对 word/document.xml 里每个 <w:t> 的文本做一次 unescape。
因为原文本经历过「我 escape 一次 + XML 再 escape 一次」两道，unescape 一次
正好还原到「合法 XML」的形态，Word 打开即显示正确字符。

安全网：unescape 后若出现裸 & （不属于任何实体的），补 escape 回 &amp;，
否则 XML 非法、Word 会报文件损坏。
"""

import re
import html
import shutil
import zipfile
import sys

# 合法实体形态：&name; 或 &#123; 或 &#x1F;
_ENTITY = re.compile(r'&(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);')


def _xml_safe(text):
    """把裸字符转义成 XML 实体，但保留已经是实体的片段（避免二次转义）"""
    parts, idx = [], 0
    for m in _ENTITY.finditer(text):
        seg = text[idx:m.start()]
        parts.append(seg.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;'))
        parts.append(m.group(0))
        idx = m.end()
    tail = text[idx:]
    parts.append(tail.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;'))
    return ''.join(parts)


def fix_docx(docx_path):
    tmp = docx_path + '.fixtmp'
    changed = 0
    with zipfile.ZipFile(docx_path) as zin, zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == 'word/document.xml':
                s = data.decode('utf-8')

                def rep(m):
                    nonlocal changed
                    head, inner, tail = m.group(1), m.group(2), m.group(3)
                    if not inner:
                        return m.group(0)
                    fixed = _xml_safe(html.unescape(inner))
                    if fixed == inner:
                        return m.group(0)
                    changed += 1
                    return head + fixed + tail

                s = re.sub(r'(<w:t[^>]*>)([^<]*)(</w:t>)', rep, s)
                data = s.encode('utf-8')
            zout.writestr(item, data)
    shutil.move(tmp, docx_path)
    return changed


if __name__ == '__main__':
    for p in sys.argv[1:]:
        n = fix_docx(p)
        print(f'{p}: 修正 {n} 处文本节点')
