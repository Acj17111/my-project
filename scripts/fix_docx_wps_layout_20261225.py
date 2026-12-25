#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fix_docx_wps_layout_20261225.py -- 修 docx 的 C5（表格固定列宽）/ C7（Heading 样式）WPS 兼容 WARN

## 背景（2026-12-25）

`md2docx_batch.py` 调 convert_doc 生成的 docx（editor_sdk 引擎）有两处与
`scripts/check_wps_compat_20261225.mjs` 的判据对不上：

- **C7 导航样式**：convert_doc 给标题写的 `w:styleId` 是 Hex 化的（如 `000005`），
  在 `word/styles.xml` 里 `w:name="heading 1"` 其实是有的 —— Word/WPS 按 name 认；
  但检查器看 `w:pStyle w:val="Heading1"` 字面量，于是报「无 Heading 样式」。
  → 修：把 heading 1/2/3 的 styleId 统一改成 `Heading1/2/3`
  （同时改 styles.xml 的 styleId + document.xml 的 pStyle 引用）。
  ⚠ styleId 并非固定值（实测出现 000004~000009 / 000007/000008/00000f / Heading1 多种），
  必须按 styles.xml 里 `w:name` 反查映射，不能写死。

- **C5 表格**：convert_doc 写的每张表都是 `w:tblLayout w:type="autofit"`；
  多列表格（grid 非均分）检查器按「按内容分配」判 PASS，只有单列表格
  （grid=[9980] 均分）被算作未固定列宽 → 3/9 张固定触 WARN。
  → 修：所有 `tblLayout` 为 autofit 的表改成 `w:type="fixed"`（不动 tblGrid/tcW 值，
  列宽本来就是转换器算好的；fixed 只是让 WPS 不自动压缩均分列）。

## 用法

  python scripts/fix_docx_wps_layout_20261225.py                 # 扫 docs/ 全部 docx，只修有问题的
  python scripts/fix_docx_wps_layout_20261225.py --dry           # 只报告
  python scripts/fix_docx_wps_layout_20261225.py a.docx b.docx   # 指定文件

## 副作用

只改目标 docx 的 `word/styles.xml` 与 `word/document.xml`（原地写，先写 .tmp 再 os.replace）。
不改内容文本、不改其它 part。还原：git checkout -- docs/xxx.docx（或重跑 md2docx_batch）。

## 入口

只读检查器 `check_wps_compat_20261225.mjs` 判定：C5 PASS / C7 PASS；本脚本不调用它。
"""

import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(ROOT, 'docs')

# styles.xml 中 w:name="heading N" 的 styleId → 目标名
TARGET_NAME = {'heading 1': 'Heading1', 'heading 2': 'Heading2', 'heading 3': 'Heading3'}


def _style_map(styles_xml):
    """返回 {旧 styleId: (name, 新 styleId)}，只收 heading 1/2/3 且旧名非目标的。"""
    out = {}
    for m in re.finditer(r'<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>(.*?)</w:style>', styles_xml, re.S):
        sid, body = m.group(1), m.group(2)
        nm = re.search(r'<w:name w:val="([^"]+)"', body)
        if not nm:
            continue
        name = nm.group(1).strip().lower()
        tgt = TARGET_NAME.get(name)
        if tgt and sid != tgt:
            out[sid] = (nm.group(1), tgt)
    return out


def _normalize_headings(styles_xml, doc_xml, smap):
    """把 styles.xml 的 styleId 与 document.xml 的 pStyle 引用一起改名。返回 (新styles, 新doc, 改了几处)。"""
    n = 0
    new_styles = styles_xml
    new_doc = doc_xml
    for old, (name, tgt) in smap.items():
        # styles.xml：styleId 改名（只在该 style 的起始标签上）
        pat = re.compile(r'(<w:style\b[^>]*w:styleId=")' + re.escape(old) + r'(")')
        new_styles, k = pat.subn(r'\1' + tgt + r'\2', new_styles)
        # document.xml：w:pStyle w:val="old" → tgt
        pat2 = re.compile(r'(<w:pStyle\b[^>]*w:val=")' + re.escape(old) + r'(")')
        new_doc, k2 = pat2.subn(r'\1' + tgt + r'\2', new_doc)
        n += k + k2
    return new_styles, new_doc, n


def _fix_tables(doc_xml):
    """把所有 tblLayout autofit → fixed。返回 (新doc, 改了几张)。"""
    n = [0]

    def repl(m):
        tag = m.group(0)
        if 'w:type="autofit"' in tag or 'w:type="fixed"' not in tag:
            n[0] += 1
            return re.sub(r'w:type="[^"]*"', 'w:type="fixed"', tag)
        return tag

    new_doc = re.sub(r'<w:tblLayout\b[^>]*/?>', repl, doc_xml)
    return new_doc, n[0]


def rewrite(path, dry=False):
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if 'word/document.xml' not in names:
            return 'skip', '无 document.xml'
        doc_xml = z.read('word/document.xml').decode('utf-8')
        styles_xml = z.read('word/styles.xml').decode('utf-8') if 'word/styles.xml' in names else ''
        others = {n: z.read(n) for n in names}

    smap = _style_map(styles_xml) if styles_xml else {}
    new_styles, new_doc, h_count = _normalize_headings(styles_xml, doc_xml, smap) if smap else (styles_xml, doc_xml, 0)
    new_doc, t_count = _fix_tables(new_doc)

    if h_count == 0 and t_count == 0:
        return 'ok', '无需修改（C7=已规范，C5=已固定）'

    if dry:
        return 'would', f'heading {h_count} 处 → Heading1/2/3；表格 {t_count} 张 → tblLayout=fixed'

    tmp = path + '.tmp'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as z:
        for n in names:
            if n == 'word/document.xml':
                z.writestr(n, new_doc.encode('utf-8'))
            elif n == 'word/styles.xml' and h_count > 0:
                z.writestr(n, new_styles.encode('utf-8'))
            else:
                z.writestr(n, others[n])
    os.replace(tmp, path)
    return 'fixed', f'heading {h_count} 处 → Heading1/2/3；表格 {t_count} 张 → tblLayout=fixed'


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    dry = '--dry' in sys.argv
    if args:
        targets = [a if os.path.isabs(a) else os.path.join(ROOT, a) for a in args]
    else:
        targets = sorted(os.path.join(DOCS, f) for f in os.listdir(DOCS) if f.endswith('.docx'))

    stat = {'ok': 0, 'fixed': 0, 'would': 0, 'skip': 0}
    print(f'C5/C7 WPS 兼容修复（tblLayout→fixed + heading styleId→Heading1/2/3）｜共 {len(targets)} 份\n')
    for t in targets:
        if not os.path.exists(t):
            print(f'  ? {os.path.basename(t)} 不存在')
            stat['skip'] += 1
            continue
        try:
            st, msg = rewrite(t, dry)
        except Exception as e:
            print(f'  ! {os.path.basename(t)[:44]:46s} {type(e).__name__}: {e}')
            stat['skip'] += 1
            continue
        stat[st] = stat.get(st, 0) + 1
        if st in ('fixed', 'would', 'skip'):
            mark = {'fixed': '✓ 已修', 'would': '· 待修', 'skip': '?'}[st]
            print(f'  {mark} {os.path.basename(t)[:44]:46s} {msg}')

    print(f'\n无需修改 {stat["ok"]}｜本次修 {stat["fixed"]}｜待修 {stat["would"]}｜跳过 {stat["skip"]}')


if __name__ == '__main__':
    main()
