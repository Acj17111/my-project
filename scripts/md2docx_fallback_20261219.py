#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
md2docx_fallback_20261219.py · md2docx 的离线兜底（不依赖 editor_sdk）

为什么存在
----------
2026-12-19 editor_sdk（端口 39099）卡死：tools/list 200 但 tools/call 超时 >1s，
`md2docx_batch.py -> convert_doc.py` 全部失败。用户要求「缺件那个 docx 先手动补上，
别等 editor_sdk」。这里把 md 直接渲染成 docx，走的是**纯 XML 拼装**，不碰 editor_sdk、
不调任何 MCP —— 复用仓库里已有 docx 的样式骨架（styles/footer/settings/fontTable/
theme/numbering 等部件原样拷贝），正文由本脚本按 md 语法生成。

判据口径与 md2docx_batch.py（f03f326）一致：
  · 本次确实写出了一个新文件（调用方自行对比 mtime/size；本脚本只负责写）
  · 正文文本覆盖率 = docx 纯文本 / md 去格式文本，>= 90% 才算成功（<90% 退出码 2）
  · 产物体积 > 2000 字节（否则退出码 2）

用法
----
  python scripts/md2docx_fallback_20261219.py docs/xxx.md
      → 生成 docs/xxx.docx（覆盖同名）
  python scripts/md2docx_fallback_20261219.py docs/xxx.md --skeleton docs/404失败修复说明_20261218_v1.docx
      → 指定样式骨架（默认自动挑 docs/ 下最新、可读的 .docx）

已知限制（与 md2docx_batch / convert_doc 的产物差异）
----------------------------------------------------
  · 表格为等宽网格（列数相同、首行表头深底白字），不支持合并单元格
  · 目录是 Word 域（TOC \\o "1-3"），**首次打开需按 F9 或右键更新域**才有页码
  · 图片 / 脚注 / 公式不支持（本仓库这几份说明类文档未用到）
  · 不写 AIGC 隐标（docProps/custom.xml 不生成）—— 属 editor_sdk 生成物特征
"""

import os
import re
import shutil
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(ROOT, 'docs')

# 与 md2docx_batch.py 的版式常量对齐（见 docs/文档版式参数对照表_20261208_v1.md）
PAGE_W_TWIPS = 9980           # 正文宽 16cm ≈ 9072，这里沿用先例的 9980
PAGE_MARGIN = 963             # 17mm ≈ 963 twips
SZ_BODY = 21                  # 10.5pt
SZ_H1 = 34                    # 17pt
SZ_H2 = 28                    # 14pt
SZ_H3 = 24                    # 12pt
COLOR_PRIMARY = '1F4E79'
COLOR_TEXT = '212121'
COLOR_BORDER = 'd8dee6'

# 复用骨架时原样拷贝的部件（顺序无所谓，zip 内按名存）
COPY_PARTS = [
    '[Content_Types].xml',
    '_rels/.rels',
    'word/_rels/document.xml.rels',
    'word/styles.xml',
    'word/numbering.xml',
    'word/footer1.xml',
    'word/settings.xml',
    'word/fontTable.xml',
    'word/theme/theme1.xml',
]


def esc(s):
    return (s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
            .replace('"', '&quot;').replace("'", '&apos;'))


_RE_INLINE = re.compile(r'(\*\*.+?\*\*|`[^`]+`|\[([^\]]+)\]\(([^)]+)\))')


def run_inline(s, sz=SZ_BODY, color=COLOR_TEXT, force_bold=False):
    """把一行 md 行内语法 → 一串 <w:r>。支持 **粗** / `code` / [text](url)。"""
    out = []
    pos = 0
    for m in _RE_INLINE.finditer(s):
        if m.start() > pos:
            out.append(_run(s[pos:m.start()], sz=sz, color=color, bold=force_bold))
        tok = m.group(0)
        if tok.startswith('**'):
            inner = tok[2:-2]
            out.append(_run(inner, sz=sz, color=color, bold=True))
        elif tok.startswith('`'):
            inner = tok[1:-1]
            out.append(_run(inner, sz=sz, color=color, bold=force_bold, mono=True))
        else:  # 链接：只显示文字（url 在括号里，不额外展开）
            out.append(_run(m.group(2), sz=sz, color=color, bold=force_bold))
        pos = m.end()
    if pos < len(s):
        out.append(_run(s[pos:], sz=sz, color=color, bold=force_bold))
    return ''.join(out)


def _run(text, sz=SZ_BODY, color=COLOR_TEXT, bold=False, mono=False):
    if text == '':
        return ''
    font = 'Consolas' if mono else '宋体'
    rpr = (f'<w:rPr><w:rFonts w:hint="eastAsia" w:ascii="{font}" w:hAnsi="{font}" '
           f'w:eastAsia="{font}" w:cs="{font}"/>'
           + ('<w:b w:val="1"/>' if bold else '')
           + f'<w:color w:val="{color}"/><w:sz w:val="{sz}"/></w:rPr>')
    # 行首/行尾空格要保留（否则 Word 会吞）
    space = ' xml:space="preserve"' if text != text.strip() else ''
    return f'<w:r>{rpr}<w:t{space}>{esc(text)}</w:t></w:r>'


def para(inner_runs, ppr_extra='', style=None):
    ppr = ''
    if style:
        ppr += f'<w:pStyle w:val="{style}"/>'
    ppr += ppr_extra
    ppr = f'<w:pPr>{ppr}</w:pPr>' if ppr else ''
    return f'<w:p>{ppr}{inner_runs}</w:p>'


def heading(text, level, bid):
    """level 1/2/3 → 样式 000005/00000b/00000c（骨架里有 000005/00000b；3 级用同款 inline 格式）"""
    if level == 1:
        return ''.join([
            '<w:p><w:pPr><w:pStyle w:val="000005"/><w:keepNext w:val="1"/><w:keepLines w:val="1"/>'
            '<w:spacing w:before="432" w:beforeAutospacing="0" w:after="120" w:afterAutospacing="0" w:line="336"/>'
            '<w:outlineLvl w:val="0"/><w:rPr><w:color w:val="1f4e79"/><w:sz w:val="44"/><w:szCs w:val="44"/></w:rPr></w:pPr>',
            f'<w:bookmarkStart w:id="{bid}" w:name="section-{bid}"/>',
            _run(text, sz=SZ_H1, color=COLOR_PRIMARY, bold=True),
            f'<w:bookmarkEnd w:id="{bid}"/></w:p>'])
    if level == 2:
        return ''.join([
            '<w:p><w:pPr><w:pStyle w:val="00000b"/><w:keepNext w:val="1"/><w:keepLines w:val="1"/>'
            '<w:spacing w:before="288" w:beforeAutospacing="0" w:after="96" w:afterAutospacing="0" w:line="336"/>'
            '<w:outlineLvl w:val="1"/><w:rPr><w:color w:val="1f4e79"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:pPr>',
            f'<w:bookmarkStart w:id="{bid}" w:name="section-{bid}"/>',
            _run(text, sz=SZ_H2, color=COLOR_PRIMARY, bold=True),
            f'<w:bookmarkEnd w:id="{bid}"/></w:p>'])
    return ''.join([
        '<w:p><w:pPr><w:keepNext w:val="1"/><w:keepLines w:val="1"/>'
        '<w:spacing w:before="240" w:beforeAutospacing="0" w:after="60" w:afterAutospacing="0" w:line="336"/>'
        '<w:outlineLvl w:val="2"/><w:rPr><w:color w:val="1f4e79"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:pPr>',
        f'<w:bookmarkStart w:id="{bid}" w:name="section-{bid}"/>',
        _run(text, sz=SZ_H3, color=COLOR_PRIMARY, bold=True),
        f'<w:bookmarkEnd w:id="{bid}"/></w:p>'])


def body_para(text):
    return para(run_inline(text))


def bullet(text, level=0):
    ind = 420 * (level + 1)
    ppr = (f'<w:ind w:left="{ind}" w:hanging="420"/>'
           '<w:spacing w:before="0" w:after="40" w:line="360"/>')
    return para(_run('• ', sz=SZ_BODY, color=COLOR_PRIMARY) + run_inline(text), ppr_extra=ppr)


def numbered(text, level=0):
    ind = 420 * (level + 1)
    ppr = (f'<w:ind w:left="{ind}" w:hanging="420"/>'
           '<w:spacing w:before="0" w:after="40" w:line="360"/>')
    return para(run_inline(text), ppr_extra=ppr)


def code_block(lines):
    """代码块：等宽字体 + 灰底（用段落底纹）。"""
    out = []
    ppr = ('<w:shd w:val="clear" w:color="auto" w:fill="F2F4F7"/>'
           '<w:spacing w:before="60" w:after="60" w:line="300"/>')
    for ln in lines:
        out.append(para(_run(ln if ln else ' ', sz=18, color=COLOR_TEXT, mono=True),
                        ppr_extra=ppr))
    return ''.join(out)


def table(rows):
    """等宽网格表：首行表头（深底白字），每行等高。"""
    if not rows:
        return ''
    ncol = max(len(r) for r in rows)
    total = PAGE_W_TWIPS
    wcol = total // ncol
    border = ('<w:tcBorders>'
              '<w:top w:val="single" w:color="%s" w:sz="6"/>'
              '<w:left w:val="single" w:color="%s" w:sz="6"/>'
              '<w:bottom w:val="single" w:color="%s" w:sz="6"/>'
              '<w:right w:val="single" w:color="%s" w:sz="6"/></w:tcBorders>'
              % ((COLOR_BORDER,) * 4))
    out = ['<w:tbl><w:tblPr><w:tblW w:w="%d" w:type="dxa"/>'
           '<w:tblLayout w:type="autofit"/>'
           '<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="90" w:type="dxa"/>'
           '<w:bottom w:w="60" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar>'
           '</w:tblPr><w:tblGrid>' % total]
    out += [f'<w:gridCol w:w="{wcol}"/>' for _ in range(ncol)]
    out.append('</w:tblGrid>')
    for ri, row in enumerate(rows):
        cells = row + [''] * (ncol - len(row))
        trpr = '<w:trPr><w:tblHeader w:val="1"/></w:trPr>' if ri == 0 else ''
        out.append(f'<w:tr>{trpr}')
        for c in cells:
            if ri == 0:
                tcpr = (f'<w:tcPr><w:tcW w:w="{wcol}" w:type="dxa"/>{border}'
                        '<w:shd w:val="clear" w:color="auto" w:fill="1F4E79"/>'
                        '<w:tcMar><w:top w:w="80" w:type="dxa"/><w:left w:w="100" w:type="dxa"/>'
                        '<w:bottom w:w="80" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tcMar>'
                        '<w:vAlign w:val="center"/></w:tcPr>')
                out.append(f'<w:tc>{tcpr}{para(run_inline(c, sz=SZ_BODY, color="ffffff", force_bold=True))}</w:tc>')
            else:
                tcpr = (f'<w:tcPr><w:tcW w:w="{wcol}" w:type="dxa"/>{border}'
                        '<w:tcMar><w:top w:w="60" w:type="dxa"/><w:left w:w="90" w:type="dxa"/>'
                        '<w:bottom w:w="60" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tcMar>'
                        '<w:vAlign w:val="top"/></w:tcPr>')
                out.append(f'<w:tc>{tcpr}{para(run_inline(c, sz=SZ_BODY))}</w:tc>')
        out.append('</w:tr>')
    out.append('</w:tbl>')
    return ''.join(out)


def _cell_split(line):
    """按未转义的 | 切列，去掉首尾空段。"""
    s = line.strip()
    if s.startswith('|'):
        s = s[1:]
    if s.endswith('|'):
        s = s[:-1]
    parts, cur, i = [], '', 0
    while i < len(s):
        ch = s[i]
        if ch == '\\' and i + 1 < len(s):
            cur += s[i + 1]
            i += 2
            continue
        if ch == '|':
            parts.append(cur.strip())
            cur = ''
        else:
            cur += ch
        i += 1
    parts.append(cur.strip())
    return parts


def _is_table_sep(line):
    return bool(re.match(r'^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$', line))


def md_to_body(md):
    """md → document.xml 的 body 片段（顶层 block 级解析，行内递归）。"""
    lines = md.replace('\r\n', '\n').split('\n')
    out = []
    bid = [0]

    def nb():
        bid[0] += 1
        return bid[0]

    i = 0
    while i < len(lines):
        line = lines[i]
        s = line.strip()

        # ── 代码块（```）──
        if s.startswith('```'):
            buf = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith('```'):
                buf.append(lines[i])
                i += 1
            i += 1
            out.append(code_block(buf))
            continue

        # ── 表格 ──
        if s.startswith('|') and i + 1 < len(lines) and _is_table_sep(lines[i + 1]):
            header = _cell_split(s)
            i += 2
            rows = [header]
            while i < len(lines) and lines[i].strip().startswith('|'):
                rows.append(_cell_split(lines[i]))
                i += 1
            out.append(table(rows))
            continue

        # ── 标题 ──
        m = re.match(r'^(#{1,6})\s+(.*)$', s)
        if m:
            lvl = min(len(m.group(1)), 3)
            out.append(heading(m.group(2).strip(), lvl, nb()))
            i += 1
            continue

        # ── 分隔线 ──
        if re.match(r'^(-{3,}|\*{3,}|_{3,})$', s):
            out.append('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:color="%s" w:sz="6"/></w:pBdr></w:pPr></w:p>' % COLOR_BORDER)
            i += 1
            continue

        # ── 引用块 ──
        if s.startswith('>'):
            buf = []
            while i < len(lines) and lines[i].strip().startswith('>'):
                buf.append(re.sub(r'^\s*>\s?', '', lines[i]))
                i += 1
            for b in buf:
                out.append(para(run_inline(b), ppr_extra='<w:ind w:left="420"/><w:spacing w:before="40" w:after="40"/>'))
            continue

        # ── 无序列表 ──
        m = re.match(r'^(\s*)[-*+]\s+(.*)$', line)
        if m:
            lvl = len(m.group(1)) // 2
            out.append(bullet(m.group(2).strip(), lvl))
            i += 1
            continue

        # ── 有序列表 ──
        m = re.match(r'^(\s*)\d+[.)]\s+(.*)$', line)
        if m:
            lvl = len(m.group(1)) // 2
            out.append(numbered(m.group(2).strip(), lvl))
            i += 1
            continue

        # ── 空行 ──
        if not s:
            i += 1
            continue

        # ── 普通段落（连续行合并）──
        buf = [s]
        i += 1
        while i < len(lines) and lines[i].strip() and not re.match(
                r'^(#{1,6}\s|\s*[-*+]\s|\s*\d+[.)]\s|>|\||```)',
                lines[i].strip()):
            buf.append(lines[i].strip())
            i += 1
        out.append(body_para(' '.join(buf)))

    return ''.join(out)


def cover_block(title, date):
    """封面：大标题 + 日期（对齐先例的封面样式）。"""
    return ''.join([
        '<w:p><w:pPr><w:spacing w:before="2400" w:beforeAutospacing="0" w:after="220" w:afterAutospacing="0" w:line="420"/>'
        '<w:jc w:val="center"/><w:rPr><w:color w:val="1f4e79"/></w:rPr></w:pPr>',
        _run(title, sz=48, color=COLOR_PRIMARY, bold=True), '</w:p>',
        '<w:p><w:pPr><w:spacing w:before="0" w:after="1600" w:line="360"/><w:jc w:val="center"/></w:pPr>',
        _run(date, sz=24, color='5F6368'), '</w:p>',
        '<w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="963" w:right="963" w:bottom="963" w:left="963" w:header="851" w:footer="709" w:gutter="0"/>'
        '</w:sectPr></w:pPr></w:p>',
    ])


def toc_block():
    """目录域（TOC \\o "1-3"）—— 首次打开由 Word 更新域生成内容。"""
    return ''.join([
        '<w:p><w:pPr><w:spacing w:before="400" w:after="300"/><w:jc w:val="center"/></w:pPr>',
        _run('目录', sz=34, color=COLOR_PRIMARY, bold=True), '</w:p>',
        '<w:p><w:pPr><w:pStyle w:val="000003"/></w:pPr>',
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
        '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r>',
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>',
        '<w:r><w:t>（目录：在 Word 中右键「更新域」或按 F9 生成）</w:t></w:r>',
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
        '<w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="963" w:right="963" w:bottom="963" w:left="963" w:header="851" w:footer="709" w:gutter="0"/>'
        '</w:sectPr></w:pPr></w:p>',
    ])


def build_document_xml(md, title, date):
    body = md_to_body(md)
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
            'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" '
            'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
            'mc:Ignorable="w14"><w:body>'
            + cover_block(title, date) + toc_block() + body +
            '<w:p/>'
            '<w:sectPr><w:footerReference r:id="rId6" w:type="default"/>'
            '<w:type w:val="nextPage"/><w:pgSz w:w="11906" w:h="16838"/>'
            '<w:pgMar w:top="963" w:right="963" w:bottom="963" w:left="963" '
            'w:header="851" w:footer="709" w:gutter="0"/><w:pgNumType w:start="1"/>'
            '</w:sectPr></w:body></w:document>')


def pick_skeleton():
    """挑一个可用骨架：docs/ 下最新且体积合理的 .docx（需含全部 COPY_PARTS）。"""
    cands = []
    for f in os.listdir(DOCS):
        if not f.endswith('.docx'):
            continue
        p = os.path.join(DOCS, f)
        try:
            st = os.stat(p)
            cands.append((st.st_mtime, st.st_size, p))
        except OSError:
            continue
    cands.sort(reverse=True)
    for _, size, p in cands:
        if size < 2000:
            continue
        try:
            with zipfile.ZipFile(p) as z:
                names = set(z.namelist())
                if all(n in names for n in COPY_PARTS):
                    return p
        except Exception:
            continue
    return None


def coverage(md, docx_path):
    """正文覆盖率：docx 纯文本 / md 去格式文本（与 md2docx_batch.py 同式）。"""
    with zipfile.ZipFile(docx_path) as z:
        xml = z.read('word/document.xml').decode('utf-8')
    doc_text = ''.join(re.findall(r'<w:t[^>]*>([^<]*)</w:t>', xml))
    md_text = re.sub(r'[#*|>\-\s`]', '', md)
    if not md_text:
        return 0
    return round(len(doc_text) / len(md_text) * 100)


def main():
    args = sys.argv[1:]
    if not args or args[0] in ('-h', '--help'):
        print(__doc__)
        return 0
    src = args[0]
    if not os.path.isabs(src):
        src = os.path.join(ROOT, src)
    dst = src[:-3] + '.docx' if src.lower().endswith('.md') else src + '.docx'

    skeleton = None
    if '--skeleton' in args:
        skeleton = args[args.index('--skeleton') + 1]
        if not os.path.isabs(skeleton):
            skeleton = os.path.join(ROOT, skeleton)
    else:
        skeleton = pick_skeleton()
    if not skeleton or not os.path.exists(skeleton):
        print('✗ 找不到可用的 docx 骨架（docs/ 下需有 >=1 个含标准部件的 .docx）')
        return 1

    md = open(src, encoding='utf-8').read()
    title = os.path.basename(src).replace('.md', '')
    m = re.search(r'^#\s+(.+)$', md, re.M)
    if m:
        title = m.group(1).strip()
    date = '2026-12-19'

    doc_xml = build_document_xml(md, title, date)
    tmp = dst + '.tmp'
    with zipfile.ZipFile(skeleton) as zs, zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as zo:
        for n in COPY_PARTS:
            zo.writestr(n, zs.read(n))
        zo.writestr('word/document.xml', doc_xml.encode('utf-8'))
    os.replace(tmp, dst)

    size = os.path.getsize(dst)
    cov = coverage(md, dst)
    print(f'生成: {dst}（{size} 字节，覆盖率 {cov}%）')
    if size <= 2000 or (cov is not None and cov < 90):
        print(f'✗ 产物未达判据（>2000 字节且覆盖率>=90%）：{size} 字节 / {cov}%')
        return 2
    print('✓ 判据通过（>2000 字节 且 覆盖率>=90%）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
