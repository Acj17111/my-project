# -*- coding: utf-8 -*-
"""把简单 Markdown（标题/段落/列表/表格/代码块/引用）转成 .docx。用于 CI 比对报告导出。"""
import re, sys
from docx import Document
from docx.shared import Pt, RGBColor, Cm, Mm
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

SRC = sys.argv[1]; DST = sys.argv[2]
lines = open(SRC, encoding="utf-8").read().splitlines()

doc = Document()
# 页面：A4 + 四边 17mm（与 md2pdf 的 PAGE_MARGIN 对齐；默认 Letter 8.5x11 改掉）
sec = doc.sections[0]
sec.page_width, sec.page_height = Mm(210), Mm(297)
for attr in ("left_margin", "right_margin", "top_margin", "bottom_margin"):
    setattr(sec, attr, Mm(17))
# 可用正文宽度（twips）：A4 11906 - 2*17mm(963*2) ≈ 9980
CONTENT_W_DXA = int((sec.page_width - sec.left_margin - sec.right_margin) / 635)  # EMU->twips: 1 twip=635 EMU

# ═══════════ 页脚 + 页码 ═══════════
# 版式（与 md2pdf 的页脚约定对齐）：
#   页脚分左右两段：左侧文档标题（小号灰字），右侧「第 N 页 / 共 M 页」。
#   用「右对齐制表位」把页码推到右边缘；页码是 Word 域（PAGE / NUMPAGES），
#   在 Word 里打开会自动更新，不是写死的数字。
def _add_field(par, instr, size=8.5, color=None):
    """在段落里插入一个 Word 域（如 PAGE / NUMPAGES）。"""
    r1 = par.add_run(); fc1 = OxmlElement("w:fldChar"); fc1.set(qn("w:fldCharType"), "begin"); r1._r.append(fc1)
    r2 = par.add_run(); it = OxmlElement("w:instrText"); it.set(qn("xml:space"), "preserve"); it.text = " %s " % instr; r2._r.append(it)
    r3 = par.add_run(); fc2 = OxmlElement("w:fldChar"); fc2.set(qn("w:fldCharType"), "separate"); r3._r.append(fc2)
    r4 = par.add_run("1")
    r5 = par.add_run(); fc3 = OxmlElement("w:fldChar"); fc3.set(qn("w:fldCharType"), "end"); r5._r.append(fc3)
    for r in (r1, r2, r3, r4, r5):
        r.font.size = Pt(size)
        if color:
            r.font.color.rgb = RGBColor.from_string(color)
    return par

def _setup_footer(doc, title):
    """配置页脚：左侧标题 + 右侧「第 N 页 / 共 M 页」（Word 域）。"""
    sec = doc.sections[0]
    f = sec.footer
    f.is_linked_to_previous = False
    par = f.paragraphs[0]
    par.alignment = WD_ALIGN_PARAGRAPH.LEFT
    # 右对齐制表位 = 正文宽度（页脚可用宽度），让页码贴右边缘
    par.paragraph_format.tab_stops.add_tab_stop(sec.page_width - sec.left_margin - sec.right_margin, WD_TAB_ALIGNMENT.RIGHT)
    if title:
        r = par.add_run(title + "\t")
        r.font.size = Pt(8.5)
        r.font.color.rgb = RGBColor.from_string("6B7280")
    else:
        r = par.add_run("\t"); r.font.size = Pt(8.5)
    r = par.add_run("第 "); r.font.size = Pt(8.5); r.font.color.rgb = RGBColor.from_string("6B7280")
    _add_field(par, "PAGE", size=8.5, color="6B7280")
    r = par.add_run(" 页 / 共 "); r.font.size = Pt(8.5); r.font.color.rgb = RGBColor.from_string("6B7280")
    _add_field(par, "NUMPAGES", size=8.5, color="6B7280")
    r = par.add_run(" 页"); r.font.size = Pt(8.5); r.font.color.rgb = RGBColor.from_string("6B7280")
    # 页脚与正文留一点间距
    sec.footer_distance = Mm(12.5)
    return f
# 基础字体（中文）
st = doc.styles["Normal"]
st.font.name = "Microsoft YaHei"
st.font.size = Pt(10.5)
st.element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")

def shade(cell, hexcolor):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd"); shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto"); shd.set(qn("w:fill"), hexcolor)
    tcPr.append(shd)

def add_para(text, bold=False, size=None, color=None, style=None):
    p = doc.add_paragraph(style=style) if style else doc.add_paragraph()
    parts = re.split(r"(`[^`]+`)", text)
    for part in parts:
        if part.startswith("`") and part.endswith("`") and len(part) > 1:
            r = p.add_run(part[1:-1]); r.font.name = "Consolas"
            r.element.rPr.rFonts.set(qn("w:eastAsia"), "Consolas")
        else:
            r = p.add_run(part.replace("**", ""))
        if bold: r.bold = True
        if size: r.font.size = Pt(size)
        if color: r.font.color.rgb = RGBColor.from_string(color)
    return p

def _disp_w(s):
    """显示宽度：东亚宽字符按 2、其它按 1（列宽分配用）。"""
    import unicodedata
    return sum(2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1 for ch in s)

def _col_widths_dxa(header, data, total_dxa):
    """按内容分配列宽（twips）：每列取「表头/该列内容」最宽行的显示宽度，按比例缩放；
    限制每列在 total 的 8%~42% 之间，避免某一列被挤没或吃掉整行。"""
    n = len(header)
    need = []
    for i in range(n):
        w = _disp_w(header[i]) if i < len(header) else 2
        for row in data:
            if i < len(row):
                w = max(w, _disp_w(row[i]))
        need.append(max(w, 2))
    total = sum(need)
    widths = [max(total_dxa * 0.08, min(total_dxa * 0.42, total_dxa * w / total)) for w in need]
    s = sum(widths)
    return [int(w * total_dxa / s) for w in widths]

def _add_hyperlink(par, anchor, text, size=10, color="1F2328", bold=False):
    """在段落里插入内部超链接（跳转到书签 anchor）。"""
    link = OxmlElement("w:hyperlink")
    link.set(qn("w:anchor"), anchor)
    r = OxmlElement("w:r")
    rPr = OxmlElement("w:rPr")
    if bold:
        rPr.append(OxmlElement("w:b"))
    c = OxmlElement("w:color"); c.set(qn("w:val"), color); rPr.append(c)
    sz = OxmlElement("w:sz"); sz.set(qn("w:val"), str(int(size * 2))); rPr.append(sz)
    szCs = OxmlElement("w:szCs"); szCs.set(qn("w:val"), str(int(size * 2))); rPr.append(szCs)
    r.append(rPr)
    t = OxmlElement("w:t"); t.set(qn("xml:space"), "preserve"); t.text = text; r.append(t)
    link.append(r)
    par._p.append(link)
    return link

def _bookmark_name(idx):
    return "toc_bm_%d" % idx

def _add_bookmark(par, name, bid):
    """在标题段落开头加书签，供目录超链接跳转。"""
    bs = OxmlElement("w:bookmarkStart"); bs.set(qn("w:id"), str(bid)); bs.set(qn("w:name"), name)
    be = OxmlElement("w:bookmarkEnd"); be.set(qn("w:id"), str(bid))
    # OOXML 要求 <w:pPr> 是 <w:p> 的第一个子元素：书签要插在 pPr 之后
    pPr = par._p.find(qn("w:pPr"))
    idx = list(par._p).index(pPr) + 1 if pPr is not None else 0
    par._p.insert(idx, bs)
    par._p.append(be)

def build_toc_page(headings):
    """生成目录页：标题「目录」+ 每个条目一行（带书签超链接、页码右对齐占位）。
    headings = [(level, text)]，level 1/2/3 对应 h1/h2/h3。
    目录条目做成 Word 里可点击跳转／右键「切换域代码」的 TOC 域结构：
    简化起见这里用「域外壳 + 条目」的组合——
      · 外层：TOC 域（begin/instr/separate）→ Word 可识别为目录域；
      · 条目本身是 hyperlink(anchor) + 制表符 + 页码占位文本。
    Word 打开后按 Ctrl+A 再 F9 可重新生成页码；不按也能看到条目与占位页码。"""
    p = doc.add_paragraph()
    r = p.add_run("目录"); r.bold = True; r.font.size = Pt(15)
    r.font.color.rgb = RGBColor(0x1F, 0x23, 0x28)
    r.font.name = "Microsoft YaHei"; r.element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    hp = doc.add_paragraph()
    hpr = hp.add_run("（在 Word 中右键目录 →「更新域」/ 全选后按 F9 可刷新页码；条目可点击跳转）")
    hpr.font.size = Pt(8)
    hpr.font.color.rgb = RGBColor(0x6B, 0x72, 0x80)
    # TOC 域 begin + instr
    r1 = p.add_run(); fc = OxmlElement("w:fldChar"); fc.set(qn("w:fldCharType"), "begin"); r1._r.append(fc)
    r2 = p.add_run(); it = OxmlElement("w:instrText"); it.set(qn("xml:space"), "preserve")
    it.text = r' TOC \o "1-3" \h \z \u '
    r2._r.append(it)
    r3 = p.add_run(); fc2 = OxmlElement("w:fldChar"); fc2.set(qn("w:fldCharType"), "separate"); r3._r.append(fc2)
    # 条目
    for idx, (lv, txt) in enumerate(headings):
        lp = doc.add_paragraph()
        pf = lp.paragraph_format
        pf.space_before = Pt(4 if lv == 1 else 2)
        pf.space_after = Pt(2)
        pf.left_indent = Mm(0 if lv == 1 else (6 if lv == 2 else 12))
        # 右对齐制表位用于页码
        pf.tab_stops.add_tab_stop(CONTENT_W_DXA * 635, WD_TAB_ALIGNMENT.RIGHT)
        size = 11 if lv == 1 else 10
        _add_hyperlink(lp, _bookmark_name(idx), txt, size=size, bold=(lv == 1))
        rt = lp.add_run("\t"); rt.font.size = Pt(size)
        rp = lp.add_run("—"); rp.font.size = Pt(9); rp.font.color.rgb = RGBColor(0x6B, 0x72, 0x80)
    # TOC 域 end
    pe = doc.add_paragraph()
    re_ = pe.add_run(); fc3 = OxmlElement("w:fldChar"); fc3.set(qn("w:fldCharType"), "end"); re_._r.append(fc3)
    # 目录页末尾分页
    doc.add_page_break()

_TOC_HEADINGS = []   # [(level, text)] 收集顺序
_BM_ID = [1000]

def add_heading(text, level, size):
    """标题段落：用 Word 内置 Heading 1/2/3 样式 —— 导航窗格/书签/目录域都靠样式识别，
    只设字号不算标题。字号按 md 规格覆盖（18/14/12pt），颜色深色，保持「看起来一样」。
    同时挂书签，目录页的超链接跳过来。"""
    p = doc.add_paragraph(style="Heading %d" % level)
    _BM_ID[0] += 1
    _add_bookmark(p, _bookmark_name(len(_TOC_HEADINGS)), _BM_ID[0])
    _TOC_HEADINGS.append((level, text))
    r = p.add_run(text)
    r.font.size = Pt(size)
    r.font.bold = True
    r.font.color.rgb = RGBColor(0x1F, 0x23, 0x28)
    # 中文用微软雅黑（Heading 样式默认 may 用主题字体）
    r.font.name = "Microsoft YaHei"
    r.element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    return p

def add_table(rows):
    header = [c.strip() for c in rows[0].strip().strip("|").split("|")]
    sep = rows[1]
    data = []
    for r in rows[2:]:
        cells = [c.strip() for c in r.strip().strip("|").split("|")]
        data.append(cells)
    t = doc.add_table(rows=1, cols=len(header))
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    t.autofit = False
    widths = _col_widths_dxa(header, data, CONTENT_W_DXA)
    # 同步 tblGrid：Word 固定布局下按 gridCol 排版，只设 tcW 不生效
    grid = t._tbl.tblGrid
    for i, gc in enumerate(grid.findall(qn('w:gridCol'))):
        if i < len(widths):
            gc.set(qn('w:w'), str(widths[i]))
    for i, h in enumerate(header):
        c = t.rows[0].cells[i]; c.text = ""
        p = c.paragraphs[0]; r = p.add_run(h); r.bold = True
        r.font.size = Pt(9)
        shade(c, "F3F5F7")          # 浅灰表头（与 md2pdf 的 C_TH_BG 对齐）
        r.font.color.rgb = RGBColor(0x1F, 0x23, 0x28)  # 深色文字（浅底上可读）
        c.width = Cm(widths[i] / 567.0)  # 1 cm = 567 twips
    for row in data:
        cells = t.add_row().cells
        for i, v in enumerate(row[:len(header)]):
            c = cells[i]; c.text = ""
            c.width = Cm(widths[i] / 567.0)
            p = c.paragraphs[0]
            parts = re.split(r"(`[^`]+`)", v)
            for part in parts:
                if part.startswith("`") and part.endswith("`") and len(part) > 1:
                    r = p.add_run(part[1:-1]); r.font.name = "Consolas"; r.font.size = Pt(8.5)
                elif part:
                    r = p.add_run(part); r.font.size = Pt(9)
    return t

i = 0
while i < len(lines):
    ln = lines[i]
    if not ln.strip():
        i += 1; continue
    if ln.startswith("```"):
        j = i + 1; buf = []
        while j < len(lines) and not lines[j].startswith("```"):
            buf.append(lines[j]); j += 1
        p = doc.add_paragraph()
        r = p.add_run("\n".join(buf)); r.font.name = "Consolas"; r.font.size = Pt(8.5)
        r.font.color.rgb = RGBColor(0x33, 0x33, 0x33)
        i = j + 1; continue
    if ln.startswith("# "):
        add_heading(ln[2:], 1, 18); i += 1; continue
    if ln.startswith("## "):
        add_heading(ln[3:], 2, 14); i += 1; continue
    if ln.startswith("### "):
        add_heading(ln[4:], 3, 12); i += 1; continue
    if ln.strip() == "---":
        doc.add_paragraph("─" * 40); i += 1; continue
    if ln.startswith("|"):
        j = i
        while j < len(lines) and lines[j].startswith("|"):
            j += 1
        add_table(lines[i:j]); i = j; continue
    if ln.startswith("- ") or ln.startswith("* "):
        add_para(ln[2:], style="List Bullet"); i += 1; continue
    if re.match(r"^\d+\.\s", ln):
        add_para(re.sub(r"^\d+\.\s", "", ln), style="List Number"); i += 1; continue
    if ln.startswith(">"):
        add_para(ln.lstrip("> ").strip(), color="57606A"); i += 1; continue
    add_para(ln); i += 1

# 页脚：标题取文档第一个 "# " 行（没有则留空，只放页码）
_title = next((ln[2:].strip() for ln in lines if ln.startswith("# ")), "")
_setup_footer(doc, _title)

# ── 目录页：把正文 body 挪到新 doc，目录插到最前 ──
if _TOC_HEADINGS:
    body_children = list(doc.element.body)
    new_doc = Document()
    # 同步页面/样式设置
    nsec = new_doc.sections[0]
    nsec.page_width, nsec.page_height = sec.page_width, sec.page_height
    for a in ("left_margin", "right_margin", "top_margin", "bottom_margin"):
        setattr(nsec, a, getattr(sec, a))
    # 把旧 doc 的样式表整体搬过去：styles part 的 root 就是 styles element，直接 deepcopy 替换
    from copy import deepcopy as _dc
    sp_new = new_doc.part._styles_part
    sp_old = doc.part._styles_part
    sp_new._element = _dc(sp_old._element)
    # 样式元素换掉后需要让 doc.styles 重新绑定（懒加载）——直接赋值新 doc 的 styles 缓存
    new_doc.__dict__.pop('_styles', None)
    # 新 doc 的 body 清空（保留它自己的 sectPr），然后先放目录，再放旧 body 子元素
    _own_sect = new_doc.element.body.find(qn("w:sectPr"))
    for child in list(new_doc.element.body):
        if child is _own_sect:
            continue
        new_doc.element.body.remove(child)
    globals()["doc"] = new_doc          # build_toc_page 用全局 doc
    build_toc_page(_TOC_HEADINGS)       # 目录页 + page break 插在 new_doc 最前（sectPr 之前）
    # 旧的正文元素按顺序插到 sectPr 之前
    _sect = new_doc.element.body.find(qn("w:sectPr"))
    for child in body_children:
        if child.tag == qn("w:sectPr"):
            continue                    # 旧 sectPr 带旧 footer rId，丢弃
        if _sect is not None:
            _sect.addprevious(child)
        else:
            new_doc.element.body.append(child)
    # 页脚：新 doc 的 section 需要重新挂页脚（旧 doc 的 footer 关系不在新包里，要重建）
    _setup_footer(new_doc, _title)
    doc = new_doc

doc.save(DST)
print("saved:", DST)
