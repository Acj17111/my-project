#!/usr/bin/env python3
"""
批量统一 docx 页面边距为 17mm（与 md2pdf.py 的 PAGE_MARGIN 对齐）

## 为什么需要

md2docx_batch.py → convert_doc.py 不接收边距参数，生成的 docx 沿用
python-docx 默认值 1440/1800 twips（= 25.4/31.75 mm，英制 1"/1.25"）。
而 PDF 侧 PAGE_MARGIN = 17 mm。两者不一致，check_margins 报「Word≠PDF」。

## 做法

直接改 word/document.xml 里的 <w:pgMar>，只动 top/right/bottom/left，
保留 header/footer/gutter（那是页眉页脚距边，不属于正文版心）。

## 用法

  python3 scripts/fix_docx_margin.py                 # 扫描 docs/ 全部 docx，只修不一致的
  python3 scripts/fix_docx_margin.py --dry           # 只报告，不写
  python3 scripts/fix_docx_margin.py a.docx b.docx   # 指定文件
"""

import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(ROOT, 'docs')

MM = 17                 # 目标边距，与 md2pdf.py 的 PAGE_MARGIN 一致
TWIPS_PER_MM = 1440 / 25.4
TARGET = 963    # 17mm=963.8 twips，向下取整与既有 ✓ 文档一致；差 1 twip = 0.0013mm，检查器容差 0.1mm

# 页脚距（w:footer）。默认 None = 不改，保持原值。
# 2026-12-08 用户要求统一为 12.5mm（= 709 twips），使页码距页底在不同渲染器下一致。
FOOTER_MM = None
FOOTER_TARGET = None


def read_margin(xml: str):
    m = re.search(r'<w:pgMar\b[^/]*/>', xml)
    if not m:
        return None
    tag = m.group(0)
    vals = {}
    for k in ('top', 'right', 'bottom', 'left', 'header', 'footer'):
        v = re.search(r'w:%s="(-?\d+)"' % k, tag)
        vals[k] = int(v.group(1)) if v else None
    return tag, vals


def rewrite(path: str, dry: bool):
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if 'word/document.xml' not in names:
            return 'skip', '无 document.xml'
        xml = z.read('word/document.xml').decode('utf-8')
        others = {n: z.read(n) for n in names if n != 'word/document.xml'}

    got = read_margin(xml)
    if not got:
        return 'skip', '无 pgMar（可能不是 A4 文档）'
    tag, vals = got

    need = {'top': TARGET, 'right': TARGET, 'bottom': TARGET, 'left': TARGET}
    if FOOTER_TARGET is not None:
        need['footer'] = FOOTER_TARGET
    if all(vals.get(k) == v for k, v in need.items()):
        return 'ok', '已是目标值'

    new_tag = tag
    for k in ('top', 'right', 'bottom', 'left'):
        new_tag = re.sub(r'w:%s="-?\d+"' % k, 'w:%s="%d"' % (k, TARGET), new_tag)
    if FOOTER_TARGET is not None:
        new_tag = re.sub(r'w:footer="-?\d+"', 'w:footer="%d"' % FOOTER_TARGET, new_tag)
    new_xml = xml.replace(tag, new_tag, 1)

    if dry:
        return 'would', f'top/right/bottom/left → {TARGET}' + (f' footer → {FOOTER_TARGET}' if FOOTER_TARGET is not None else '')

    # 重写 zip：保留其它条目原样，只替换 document.xml
    tmp = path + '.tmp'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as z:
        for n in names:
            if n == 'word/document.xml':
                z.writestr(n, new_xml.encode('utf-8'))
            else:
                z.writestr(n, others[n])
    os.replace(tmp, path)
    return 'fixed', f'top/right/bottom/left → {TARGET}' + (f' footer → {FOOTER_TARGET}' if FOOTER_TARGET is not None else '')


def main():
    global FOOTER_MM, FOOTER_TARGET
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    dry = '--dry' in sys.argv
    for a in sys.argv[1:]:
        if a.startswith('--footer-mm='):
            FOOTER_MM = float(a.split('=', 1)[1])
            FOOTER_TARGET = round(FOOTER_MM * TWIPS_PER_MM)

    if args:
        targets = [a if os.path.isabs(a) else os.path.join(ROOT, a) for a in args]
    else:
        targets = sorted(
            os.path.join(DOCS, f) for f in os.listdir(DOCS) if f.endswith('.docx')
        )

    stat = {'ok': 0, 'fixed': 0, 'would': 0, 'skip': 0}
    tip = f'目标边距：{TARGET} twips（{MM} mm）'
    if FOOTER_TARGET is not None:
        tip += f'｜页脚距：{FOOTER_TARGET} twips（{FOOTER_MM} mm）'
    print(f'{tip}｜共 {len(targets)} 份\n')
    for t in targets:
        if not os.path.exists(t):
            print(f'  ? {os.path.basename(t)} 不存在')
            stat['skip'] += 1
            continue
        st, msg = rewrite(t, dry)
        stat[st] = stat.get(st, 0) + 1
        if st in ('fixed', 'would', 'skip'):
            mark = {'fixed': '✓ 已修', 'would': '· 待修', 'skip': '?'}[st]
            print(f'  {mark} {os.path.basename(t)[:44]:46s} {msg}')

    print(f'\n已是目标值 {stat["ok"]}｜本次修 {stat["fixed"]}｜待修 {stat["would"]}｜跳过 {stat["skip"]}')


if __name__ == '__main__':
    main()
