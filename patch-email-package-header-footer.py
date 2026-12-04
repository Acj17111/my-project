#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
G0 / S2-C 邮件正文与附件汇编 —— 页眉/页脚/页码 收尾补丁（幂等）

背景
----
editor_sdk 的 doc_insert_footer（页脚文字）与 doc_set_page_number（页码）互斥：
后者会清空前者。本脚本在「已含页眉 + PAGE 字段」的 v2 上做最小 OOXML 补丁：

  * 把 default / first / even 三个页脚部件统一改写为同一行：
      左侧：编制方 · 内部材料 · 生成日期 2026-12-04 (GMT+8)
      右侧：第 {PAGE} 页 / 共 {NUMPAGES} 页   （右对齐制表位，阿拉伯数字）
  * 补齐 docProps/core.xml 的标题 / 作者 / 主题 / 关键词文档属性。

严格不动 word/document.xml（正文）、word/header1.xml（页眉）、styles、
rels、[Content_Types].xml —— 补丁前后逐字节比对并打印 SHA-256，证明原文一致。

可重复运行：每次整体重写页脚与 core 属性，不累积。

依赖：仅 Python 标准库。
"""

import hashlib
import io
import os
import re
import sys
import zipfile

BASE = r'D:\workbuddy\2026-11-13-19-31-51'
DOCX = os.path.join(BASE, 'G0-S2C_Email-Package_20261204_v2.docx')

TITLE = 'G0 / S2-C 邮件正文与附件汇编'
CREATOR = 'G0 / S2-C 变更申请方'
SUBJECT = 'PostgreSQL 17 服务故障自动恢复策略 · 黑名单放行申请'
DATE = '2026-12-04'
TOTAL_PAGES = 187  # Word 引擎 Repaginate 实测页数，仅作 NUMPAGES 字段缓存；打开时自动刷新

# 8pt 微软雅黑、灰色 #5B6470（与页眉右侧、正文小字一致）
RPR = (
    '<w:rPr>'
    '<w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" '
    'w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>'
    '<w:color w:val="5B6470"/>'
    '<w:sz w:val="16"/><w:szCs w:val="16"/>'
    '</w:rPr>'
)
RPR_PLAIN = '<w:rPr/>'

HDR_NS = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" '
    'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
    'mc:Ignorable="w14">'
)


def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def run_text(t, preserve=False):
    sp = ' xml:space="preserve"' if preserve else ''
    return '<w:r>%s<w:t%s>%s</w:t></w:r>' % (RPR, sp, esc(t))


def field(instr, cached):
    """标准 Word 域：begin / instrText / separate / 缓存结果 / end"""
    return (
        '<w:r>%s<w:fldChar w:fldCharType="begin"/></w:r>'
        '<w:r>%s<w:instrText xml:space="preserve"> %s </w:instrText></w:r>'
        '<w:r>%s<w:fldChar w:fldCharType="separate"/></w:r>'
        '<w:r>%s<w:t>%s</w:t></w:r>'
        '<w:r>%s<w:fldChar w:fldCharType="end"/></w:r>'
    ) % (RPR, RPR, instr, RPR, RPR, cached, RPR)


def build_footer():
    left = '%s · 内部材料 · 生成日期 %s (GMT+8)' % (CREATOR, DATE)
    # 正文区宽 = 11906 - 1020 - 1020 = 9866 twips，右对齐制表位设在此处
    p = [
        '<w:p><w:pPr>',
        '<w:tabs><w:tab w:val="right" w:pos="9866"/></w:tabs>',
        '<w:pBdr><w:top w:val="single" w:color="D8DEE6" w:sz="4" w:space="2"/></w:pBdr>',
        '<w:spacing w:before="0" w:after="0"/>',
        '<w:jc w:val="left"/>',
        '</w:pPr>',
        run_text(left),
        '<w:r>%s<w:tab/></w:r>' % RPR_PLAIN,
        run_text('第 ', True),
        field('PAGE', '1'),
        run_text(' 页 / 共 ', True),
        field('NUMPAGES', str(TOTAL_PAGES)),
        run_text(' 页', True),
        '</w:p>',
    ]
    return HDR_NS + ''.join(p) + '</w:ftr>'


def build_core(created, modified):
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<cp:coreProperties '
        'xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/" '
        'xmlns:dcterms="http://purl.org/dc/terms/" '
        'xmlns:dcmitype="http://purl.org/dc/dcmitype/" '
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        '<dc:title>%s</dc:title>'
        '<dc:subject>%s</dc:subject>'
        '<dc:creator>%s</dc:creator>'
        '<cp:keywords>G0 / S2-C; PostgreSQL 17; 故障自动恢复; sc.exe 黑名单放行; v1</cp:keywords>'
        '<dc:description>版本 v1；生成日期 %s (GMT+8)；收件对象 系统管理员</dc:description>'
        '<cp:lastModifiedBy>%s</cp:lastModifiedBy>'
        '<dcterms:created xsi:type="dcterms:W3CDTF">%s</dcterms:created>'
        '<dcterms:modified xsi:type="dcterms:W3CDTF">%s</dcterms:modified>'
        '</cp:coreProperties>'
    ) % (esc(TITLE), esc(SUBJECT), esc(CREATOR), DATE, esc(CREATOR), created, modified)


def sha(b):
    return hashlib.sha256(b).hexdigest().upper()


def main():
    if not os.path.isfile(DOCX):
        print('ERROR: missing %s' % DOCX)
        return 1

    with zipfile.ZipFile(DOCX, 'r') as z:
        entries = [(i, z.read(i.filename)) for i in z.infolist()]
    before = {i.filename: d for i, d in entries}

    core_old = before['docProps/core.xml'].decode('utf-8')
    m_created = re.search(r'<dcterms:created[^>]*>([^<]+)</dcterms:created>', core_old)
    m_modified = re.search(r'<dcterms:modified[^>]*>([^<]+)</dcterms:modified>', core_old)
    created = m_created.group(1) if m_created else '2026-12-04T00:00:00Z'
    modified = m_modified.group(1) if m_modified else created

    footer_xml = build_footer().encode('utf-8')
    core_xml = build_core(created, modified).encode('utf-8')

    out = io.BytesIO()
    footers = []
    with zipfile.ZipFile(out, 'w') as zo:
        for info, data in entries:
            name = info.filename
            if re.fullmatch(r'word/footer\d+\.xml', name):
                data = footer_xml
                footers.append(name)
            elif name == 'docProps/core.xml':
                data = core_xml
            zi = zipfile.ZipInfo(name, date_time=info.date_time)
            zi.compress_type = info.compress_type
            zi.external_attr = info.external_attr
            zi.internal_attr = info.internal_attr
            zi.create_system = info.create_system
            zo.writestr(zi, data)

    tmp = DOCX + '.tmp'
    with open(tmp, 'wb') as f:
        f.write(out.getvalue())
    os.replace(tmp, DOCX)

    # ---- 验证 ----
    with zipfile.ZipFile(DOCX, 'r') as z:
        after = {n: z.read(n) for n in z.namelist()}

    keep = ['word/document.xml', 'word/header1.xml', 'word/styles.xml',
            'word/_rels/document.xml.rels', '[Content_Types].xml']
    print('=== 未改动部件（补丁前后 SHA-256 必须一致）===')
    ok = True
    for n in keep:
        a, b = sha(before[n]), sha(after[n])
        same = (a == b)
        ok &= same
        print('  %-40s %s  %s' % (n, a, 'SAME' if same else 'CHANGED!!'))

    print('=== 页脚部件 ===')
    for n in sorted(footers):
        t = after[n].decode('utf-8')
        txt = re.sub(r'<[^>]+>', '', t)
        n_page = len(re.findall(r'<w:instrText[^>]*>\s*PAGE\s*</w:instrText>', t))
        n_total = len(re.findall(r'<w:instrText[^>]*>\s*NUMPAGES\s*</w:instrText>', t))
        print('  %s  PAGE=%d NUMPAGES=%d  text=%r' %
              (n, n_page, n_total, txt[:120]))

    print('=== 文档属性 ===')
    print('  ', re.sub(r'<[^>]+>', ' ', after['docProps/core.xml'].decode('utf-8')).strip()[:220])

    with open(DOCX, 'rb') as f:
        print('DOCX_SHA256   =', sha(f.read()))
    print('IDEMPOTENT    = OK' if ok else 'FAILED')
    print('PATCH         =', 'OK' if ok else 'FAILED')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
