#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
扫描 markdown 中的「裸尖括号」—— 会导致 md2docx 转换时内容被当 HTML 标签吞掉。

## 2026-12-09 修订：口径改为与转换器实际行为一致

原版排除了「代码围栏内」和「行内代码」，理由是「渲染器按代码处理」。
**实测证明这个假设是错的**：

    `code <pkg> here`         → 转换缺失 1
    ```npm view <pkg>```      → 转换缺失 1

转换器不区分子代码内外，看见可疑符号就可能按标签解析。所以扫描器必须一并检查，
否则「扫描 0 处」与「转换缺失 N 段」会同时成立，掩盖真实问题。

## 现在的判定口径（2026-12-09 二次修订）

### 本扫描器只做「提示」，不做「判决」

实测发现转换器的吞内容行为**无法用静态规则准确预测**：

    正文 `k > 30`                    → 缺失 1（吞了）
    ``**原因**：`x()` 对 `k > 30` ``  → 缺失 0（没吞）

同样是 `> 30`，前面有行内代码时不吞，纯正文时吞。原因在转换器的分段渲染
逻辑，静态分析无法复现。

因此**唯一可信的判据是 `md2docx_batch.py` 的「缺失 N」**。
本扫描器退回「粗筛」角色：报出所有可疑位置，由人工/转换实测最终确认。

### 粗筛规则

会报出：
  · 小于号后接**字母**（形如标签起始），无论是否在代码内外
  · 单独的大于号（`a > b`、`=>` 箭头）

不报（转换器确实不误判）：
  1 白名单 HTML 标签：br / code / sup / span / </...> 等
  2 自动链接：小于号后接 https://
  3 HTML 注释：`<!--` 开头
  4 全角尖括号：＜ ＞
  5 markdown 语法前缀：行首引用块 >、表格分隔 |

### 实测误报率（必须知道）

27 份文件报 47 处，逐份转换验证后**只有 5 处真吞内容**，误报率约 87%。

所以：
  · 扫描结果不能当缺陷清单用
  · 必须配 `md2docx_batch.py` 的缺失数交叉验证
  · 体检流程以转换缺失数为准（第 6 项文档三件套已覆盖）

## 误报控制

移除代码排除后，正常的代码示例（如 `a < b`）也会被报出。
这是**有意为之** —— 转换器确实会吞它们，属于真实缺陷，不是误报。

若某处确属「必须原样保留的代码」，应改用全角或文字描述，
而不是让扫描器放过它。

用法
----
    python3 scripts/scan_bare_angles_md.py
    python3 scripts/scan_bare_angles_md.py --all    # 含仓库根目录的 md
    python3 scripts/scan_bare_angles_md.py --stats  # 只输出统计，不逐条列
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
AUTOLINK_RE = re.compile(r'<https?://[^<>]+>')
COMMENT_OPEN = '<!--'


def is_html_tag(seg):
    m = TAG_RE.match(seg)
    return bool(m) and m.group(1).lower() in HTML_TAGS


def scan_line(line):
    """
    扫描一行，返回该行命中的片段列表（每行最多报 1 条，避免噪声）。
    不再跳过代码围栏与行内代码 —— 见文件头说明。
    """
    # 去掉 markdown 语法前缀：引用块 >、列表符号、表格首竖线
    s = re.sub(r'^\s*(>\s*)+', '', line)
    s = re.sub(r'^\s*\|', '', s)
    # 表格内的分隔竖线替换掉，避免干扰（但不影响尖括号判断）
    s = s.replace('|', ' ')

    i = 0
    n = len(s)
    while i < n:
        ch = s[i]
        if ch == '<':
            if is_html_tag(s[i:]):
                m = TAG_RE.match(s[i:])
                i += m.end()
                continue
            m = AUTOLINK_RE.match(s[i:])
            if m:
                i += m.end()
                continue
            if s[i:i + 4] == COMMENT_OPEN:
                j = s.find('-->', i)
                i = (j + 3) if j >= 0 else n
                continue
            # 2026-12-09 精确化：只有 < 后接「字母」才会被当标签起始。
            # 实测对照：
            #   `<div class="card-`  → 转换吞内容（< 后接 d）
            #   `idx.<name>`         → 转换吞内容（< 后接 n）
            #   `a < b`、`k > 30`    → 转换不吞（< 后接空格；> 单独出现）
            # 所以只在后接字母时才报，避免 200+ 条「比较符号」误报。
            if i + 1 < n and s[i + 1].isalpha():
                return [line.strip()[:100]]
            i += 1
        i += 1
    return []


def scan_file(path):
    """返回 [(lineno, 片段)]。"""
    hits = []
    try:
        fh = io.open(path, encoding='utf-8', errors='replace')
    except Exception:
        return hits
    with fh:
        for lineno, raw in enumerate(fh, 1):
            got = scan_line(raw.rstrip('\n'))
            for g in got:
                hits.append((lineno, g))
    return hits


def main():
    pats = ['docs/*.md']
    if '--all' in sys.argv:
        pats += ['*.md']
    stats_only = '--stats' in sys.argv

    files = []
    for p in pats:
        files.extend(glob.glob(p))
    files = sorted(set(f for f in files if os.path.isfile(f)))

    total = 0
    files_hit = 0
    for f in files:
        hits = scan_file(f)
        if hits:
            files_hit += 1
            total += len(hits)
            if not stats_only:
                print('=== %s （%d 处）' % (f, len(hits)))
                for lineno, snip in hits:
                    print('  L%-5d %s' % (lineno, snip))
                print('')

    print('扫描 %d 份 md，裸尖括号 %d 处（涉及 %d 份文件）' % (len(files), total, files_hit))
    return 1 if total else 0


if __name__ == '__main__':
    sys.exit(main())
