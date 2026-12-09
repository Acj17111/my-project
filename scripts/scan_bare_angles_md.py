#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
扫描 markdown 中的「裸尖括号」—— 会导致 md2docx 转换时内容被当 HTML 标签吞掉。

判定口径（三者都排除后剩下的才是裸尖括号）
----------------------------------------
1 **代码围栏内**：```...``` 之间，不转义（渲染器按代码处理）
2 **行内代码**：`...` 之间，不转义
3 **合法 HTML 标签**：<br> <b> <code> <sup> <sub> <kbd> <span> </...> 等，
   以及 <https://...> 自动链接、<!-- 注释 -->
4 **全角尖括号**：＜ ＞ 本就不是裸尖括号

剩下的 < 或 > 就是「裸的」：转换时会被当标签起始，吞掉后续内容。

用法
----
    python3 scripts/scan_bare_angles_md.py
    python3 scripts/scan_bare_angles_md.py --all   # 含 docs/ 之外
"""

import glob
import io
import os
import re
import sys

# 合法 HTML 标签（小写匹配）
HTML_TAGS = {
    'a', 'b', 'i', 'u', 's', 'p', 'br', 'hr', 'em', 'strong', 'code', 'pre',
    'span', 'div', 'sup', 'sub', 'kbd', 'mark', 'del', 'ins', 'small', 'big',
    'table', 'tr', 'td', 'th', 'thead', 'tbody', 'ul', 'ol', 'li', 'blockquote',
    'img', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'details', 'summary',
}

TAG_RE = re.compile(r'</?([a-zA-Z][a-zA-Z0-9]*)[^<>]*/?>')


def is_html_tag(seg):
    m = TAG_RE.match(seg)
    return bool(m) and m.group(1).lower() in HTML_TAGS


def scan_file(path, show_all=False):
    """返回 [(lineno, 片段)]。"""
    hits = []
    try:
        fh = io.open(path, encoding='utf-8', errors='replace')
    except Exception:
        return hits

    in_fence = False
    with fh:
        for lineno, raw in enumerate(fh, 1):
            line = raw.rstrip('\n')
            # 代码围栏切换
            if line.strip().startswith('```'):
                in_fence = not in_fence
                continue
            if in_fence:
                continue

            # 去掉行内代码段
            stripped = re.sub(r'`[^`]*`', '', line)

            # 去掉 markdown 语法前缀：
            #   引用块 >   列表 - / * / +   编号 1.   表格 |
            # 这些 > 是语法符号，不是裸尖括号（初版没排除，误报 700+）
            stripped = re.sub(r'^\s*(>\s*)+', '', stripped)
            stripped = re.sub(r'^\s*\|', '', stripped)

            # 逐字符找 < 或 >
            i = 0
            n = len(stripped)
            while i < n:
                ch = stripped[i]
                if ch == '<':
                    # 合法 HTML 标签？
                    if is_html_tag(stripped[i:]):
                        m = TAG_RE.match(stripped[i:])
                        i += m.end()
                        continue
                    # 自动链接 <http://...>
                    if re.match(r'<https?://[^<>]+>', stripped[i:]):
                        m = re.match(r'<https?://[^<>]+>', stripped[i:])
                        i += m.end()
                        continue
                    # HTML 注释
                    if stripped[i:i + 4] == '<!--':
                        j = stripped.find('-->', i)
                        i = (j + 3) if j >= 0 else n
                        continue
                    hits.append((lineno, line.strip()[:100]))
                    break
                elif ch == '>':
                    # 单独的 > 也算（如 a > b）
                    hits.append((lineno, line.strip()[:100]))
                    break
                i += 1
    return hits


def main():
    pats = ['docs/*.md']
    if '--all' in sys.argv:
        pats += ['*.md']
    files = []
    for p in pats:
        files.extend(glob.glob(p))
    files = sorted(set(f for f in files if os.path.isfile(f)))

    total = 0
    for f in files:
        hits = scan_file(f)
        if hits:
            total += len(hits)
            print('=== %s （%d 处）' % (f, len(hits)))
            for lineno, snip in hits:
                print('  L%-5d %s' % (lineno, snip))
            print('')

    print('扫描 %d 份 md，裸尖括号 %d 处' % (len(files), total))
    return 1 if total else 0


if __name__ == '__main__':
    sys.exit(main())
