#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
构造页脚落点测试文档集

目的：实测 Word/WPS 中 w:footer 与页码实际落点的关系。
每个 docx 只改一处变量（footer 值 / 页边距 / 纸张 / 奇偶页设置），
便于隔离因果关系。

输出：output/footer_probe/*.docx
"""

import os
import shutil
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = os.path.join(ROOT, 'docs', '文档版式参数对照表_20261208_v1.docx')
OUT = os.path.join(ROOT, 'output', 'footer_probe')

MM = 25.4 / 1440


def tw(mm_val):
    return round(mm_val / MM)


def build(name, *, footer_tw, header_tw=851, top=963, right=963, bottom=963, left=963,
          page_w=11906, page_h=16838, even_odd=False, title_pg=False, footer_text='#'):
    """从基准文档派生一份测试文档。

    footer_text 用 # 是因为 WPS/Word 的 PAGE 域在未更新前显示缓存值，
    用固定文本可以避免「域未更新」造成的假象，便于精确测文字位置。
    """
    os.makedirs(OUT, exist_ok=True)
    dst = os.path.join(OUT, name + '.docx')
    shutil.copy(BASE, dst)

    with zipfile.ZipFile(dst) as z:
        names = z.namelist()
        doc = z.read('word/document.xml').decode('utf-8')
        ftr = z.read('word/footer1.xml').decode('utf-8')
        others = {n: z.read(n) for n in names if n not in ('word/document.xml', 'word/footer1.xml')}

    # —— 页面设置 ——
    import re
    # 文档可能有多个节，每节各有一份 pgMar —— 必须全部替换，
    # 否则真正生效的最后一节没改，测量结果会是旧值（构造阶段踩过）。
    new_mar = (f'<w:pgMar w:top="{top}" w:right="{right}" w:bottom="{bottom}" w:left="{left}"'
               f' w:header="{header_tw}" w:footer="{footer_tw}" w:gutter="0"/>')
    doc = re.sub(r'<w:pgMar\b[^/]*/>', new_mar, doc)
    doc = re.sub(r'<w:pgSz\b[^/]*/>', f'<w:pgSz w:w="{page_w}" w:h="{page_h}"/>', doc)

    # —— 奇偶页不同 / 首页不同 ——
    # 这两个开关放在 settings.xml
    settings_name = 'word/settings.xml'
    settings = others.get(settings_name, b'').decode('utf-8') if settings_name in others else None
    if settings is not None:
        settings = re.sub(r'<w:evenAndOddHeaders[^/]*/>', '', settings)
        settings = re.sub(r'<w:titlePg[^/]*/>', '', settings)
        inject = ''
        if even_odd:
            inject += '<w:evenAndOddHeaders/>'
        if title_pg:
            inject += '<w:titlePg/>'
        if inject:
            # 插在 settings 末尾前，位置不敏感
            settings = settings.replace('</w:settings>', inject + '</w:settings>', 1)
        others[settings_name] = settings.encode('utf-8')

    # —— 页脚内容改成固定文本，去掉 PAGE 域 ——
    ftr = re.sub(r'<w:r><w:fldChar w:fldCharType="begin"/></w:r>.*?<w:fldChar w:fldCharType="end"/></w:r>',
                 '', ftr, flags=re.S)
    ftr = re.sub(r'<w:t>[^<]*</w:t>', f'<w:t>{footer_text}</w:t>', ftr, count=1)
    if '<w:t>' not in ftr:
        ftr = ftr.replace('</w:p>', f'<w:r><w:t>{footer_text}</w:t></w:r></w:p>', 1)

    with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('word/document.xml', doc.encode('utf-8'))
        z.writestr('word/footer1.xml', ftr.encode('utf-8'))
        for n, d in others.items():
            z.writestr(n, d)

    return dst


def main():
    made = []

    # A 组：只变 footer 值，其余不变（标准 A4 / 边距 17mm）
    for mm_val in (9, 12.5, 15, 17.5, 20):
        made.append(build(f'A_footer_{mm_val}mm', footer_tw=tw(mm_val)))

    # B 组：footer 固定 12.5mm，变页边距（下边距是关键耦合项）
    for b_mm in (10, 17, 25, 30):
        made.append(build(f'B_bottom_{b_mm}mm', footer_tw=tw(12.5), bottom=tw(b_mm)))

    # C 组：footer 固定，变纸张尺寸
    for name, w, h in (('A4', 11906, 16838), ('A5', 8391, 11906), ('Letter', 12240, 15840)):
        made.append(build(f'C_page_{name}', footer_tw=tw(12.5), page_w=w, page_h=h))

    # D 组：footer 大于下边距（测试是否被页脚内容挤压上移）
    made.append(build('D_footer_gt_bottom', footer_tw=tw(25), bottom=tw(17)))

    # E 组：奇偶页不同 / 首页不同（只影响部件数量，不改变几何，用于验证前提）
    made.append(build('E_even_odd', footer_tw=tw(12.5), even_odd=True))
    made.append(build('E_title_pg', footer_tw=tw(12.5), title_pg=True))

    for p in made:
        print(os.path.basename(p))
    print(f'\n共 {len(made)} 份 → {OUT}')


if __name__ == '__main__':
    main()
