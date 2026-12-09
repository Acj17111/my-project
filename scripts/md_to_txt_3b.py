#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 3b 操作手册 md 转为 txt，并把 5 处 `echo` 改写表述还原为 `echo >>`。

为什么以 md 为源而不是 docx
--------------------------
实测 docx 内部结构（word/document.xml，267 段）：
  · 表格内容全部丢失（md 里 48 行表格，docx 无对应段落）
  · 代码块失去边界标记（只剩裸文本行，无法分辨哪几行属于同一个块）
  · 多出 27 段 TOC 目录页
  · 标题只保留 heading1 / heading2，原 md 的 H3 被降级

若从 docx 还原，会大量丢内容，与「不丢失段落」的要求相反。
故本脚本以 md 为源，保留完整层级与所有结构。

还原的 5 处
-----------
原文用「`echo` 追加（双大于号）」是为了绕开 md2docx 把 `>>` 当 HTML 标签闭合的问题
（实测：写 `echo >>` 后转 docx，缺失 3 段，内容真的丢失）。
但 txt 是纯文本，不存在转义问题，可以字面写 `echo >>`。

  行 114  小标题   **为什么用 `touch` 而不是 `echo >>`**：
  行 119  表格行   | `echo >>` | 是，追加空行 | ...
  行 203  引用块   ... 说明你用的是 `echo >>` 方式。
  行 269  引用块   ... 如果你用的是 `echo >>` 追加方式，方案 B 会一并丢掉 ...
  行 342  表格行   | 用了 `echo >>` 改了内容 | ...

用法
----
    python3 scripts/md_to_txt_3b.py
    python3 scripts/md_to_txt_3b.py --check   # 只报告将改动几处，不写文件
"""

import io
import os
import sys

SRC = 'docs/操作手册_三件套时效性验证3b_20261209_v1.md'
DST = 'docs/操作手册_三件套时效性验证3b_20261209_v1.txt'

# 需要还原的表述 —— 全部变体
REPLIES = [
    # 小标题（行 114）
    ('**为什么用 `touch` 而不是 `echo` 追加（双大于号）**：',
     '**为什么用 `touch` 而不是 `echo >>`**：'),
    # 表格行（行 119）
    ('| `echo` 追加（双大于号） | 是，追加空行 |',
     '| `echo >>` | 是，追加空行 |'),
    # 引用块（行 203）
    ('说明你用的是 `echo` 追加（双大于号） 方式。',
     '说明你用的是 `echo >>` 方式。'),
    # 引用块（行 269）
    ('如果你用的是 `echo` 追加（双大于号） 追加方式',
     '如果你用的是 `echo >>` 追加方式'),
    # 表格行（行 342）
    ('| 用了 `echo` 追加（双大于号） 改了内容 |',
     '| 用了 `echo >>` 改了内容 |'),
]


def convert(text):
    """返回 (新文本, 替换记录列表)。"""
    log = []
    for old, new in REPLIES:
        cnt = text.count(old)
        if cnt:
            text = text.replace(old, new)
        log.append((old, new, cnt))
    return text, log


def main():
    check_only = '--check' in sys.argv

    if not os.path.exists(SRC):
        print(f'源文件不存在: {SRC}')
        return 1

    raw = io.open(SRC, encoding='utf-8').read()
    new_text, log = convert(raw)

    # 统计
    total = sum(c for _, _, c in log)
    print(f'源文件: {SRC}')
    print(f'行数: {len(raw.splitlines())}  字符: {len(raw)}')
    print()
    print('替换明细:')
    for old, new, cnt in log:
        mark = 'OK ' if cnt else 'MISS'
        print(f'  [{mark}] x{cnt}  {old[:50]}')
    print()
    print(f'合计替换 {total} 处')

    if check_only:
        print('\n(--check 模式，未写文件)')
        return 0

    if total == 0:
        print('\n没有可替换的内容，可能已处理过。仍写出 txt 供核对。')

    # 统一 LF，避免 Windows 下出现 CRLF 造成与 md 不一致
    out = new_text.replace('\r\n', '\n').replace('\r', '\n')
    io.open(DST, 'w', encoding='utf-8', newline='\n').write(out)

    print(f'\n已写出: {DST}')
    print(f'  行数: {len(out.splitlines())}  字符: {len(out)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
