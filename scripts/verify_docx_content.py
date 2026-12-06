#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
docx 与 md 的内容完整性校验

不看转换器自己的 verify（它在实体修复前统计，会假阳性），
而是直接比对：md 里每个有意义的文本片段，是否都能在 docx 里找到。

做法：把 md 按行取「去格式后的纯文字片段」，在 docx 全文里做子串查找。
找不到的列为缺失，按缺失比例判定。
"""

import os
import re
import html
import zipfile
import sys

ROOT = r'D:\workbuddy\2026-11-13-19-31-51'
DOCS = os.path.join(ROOT, 'docs')


def docx_text(path):
    with zipfile.ZipFile(path) as z:
        xml = z.read('word/document.xml').decode('utf-8')
    return html.unescape(''.join(re.findall(r'<w:t[^>]*>([^<]*)</w:t>', xml)))


def md_fragments(path, min_len=8):
    """抽出 md 里的实质文本片段（去 markdown 标记）"""
    out = []
    for raw in open(path, encoding='utf-8').read().split('\n'):
        s = raw.strip()
        if not s:
            continue
        if re.match(r'^\|[\s\-:|]+\|?$', s):          # 表格分隔行
            continue
        if re.match(r'^[-=*_]{3,}$', s):                # 分隔线
            continue
        s = re.sub(r'^#+\s*', '', s)                    # 标题标记
        s = re.sub(r'^>\s*', '', s)                     # 引用标记
        s = re.sub(r'^([-*+]|\d+\.)\s+', '', s)         # 列表标记
        s = s.replace('|', ' ')                          # 表格竖线
        s = re.sub(r'[`*]', '', s)                       # 行内标记
        s = re.sub(r'\[([^\]]*)\]\([^)]*\)', r'\1', s)   # 链接
        s = re.sub(r'\s+', '', s)
        if len(s) >= min_len:
            out.append(s)
    return out


def check(md_path, docx_path):
    if not os.path.exists(docx_path):
        return None
    dt = re.sub(r'\s+', '', docx_text(docx_path))
    frags = md_fragments(md_path)
    if not frags:
        return {'name': os.path.basename(md_path), 'total': 0, 'miss': [], 'rate': 100}
    miss = []
    for f in frags:
        # 取片段的前 18 字做探测（长片段可能被断行，短探测更稳）
        probe = f[:18] if len(f) > 18 else f
        if probe not in dt:
            miss.append(f[:36])
    rate = round((len(frags) - len(miss)) / len(frags) * 100, 1)
    return {'name': os.path.basename(md_path), 'total': len(frags), 'miss': miss, 'rate': rate}


if __name__ == '__main__':
    targets = sys.argv[1:]
    if not targets:
        targets = sorted(f for f in os.listdir(DOCS) if f.endswith('.md'))

    bad = 0
    for f in targets:
        md = os.path.join(DOCS, f)
        dx = os.path.join(DOCS, f[:-3] + '.docx')
        r = check(md, dx)
        if r is None:
            continue
        flag = 'OK  ' if r['rate'] >= 98 else ('WARN' if r['rate'] >= 90 else 'FAIL')
        if flag != 'OK  ':
            bad += 1
        print(f"[{flag}] {r['rate']:5.1f}%  {r['name']}  ({r['total']} 片段)")
        for m in r['miss'][:3]:
            print(f"          缺: {m}")
    print(f"\n低于 98% 的：{bad} 个")
