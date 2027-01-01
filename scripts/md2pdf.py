#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
Markdown → PDF（支持中文、表格、代码块）

设计要点
--------
· 中文字体：用系统 msyh.ttc（微软雅黑）做正文字体，msyhbd.ttc（雅黑粗体）做标题
· 报告风格：A4、合理页边距、表头带底色、代码块等宽字体带灰底
· 表格：从 markdown 表格语法解析为 reportlab Table，支持列宽自适应
"""
import os
import re
import sys
from reportlab.lib.pagesizes import A4

from reportlab.lib.units import mm
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

# 页边距四边统一 17mm，与 md2docx_batch.py 的 --margin-page 对齐
PAGE_MARGIN = 17 * mm

# 页脚布局（2026-12-08 定稿）：
#   页码基线 9mm，分隔线 12.5mm —— 分隔线在页码之上 3.5mm。
# 分隔线位置是既有视觉基准，固定不动；页码让位于其下。
# docx 侧 w:footer = 709 twips（12.51mm），与分隔线高度一致；
# Word 在页脚框内自上而下排版，页码文字实际落点由行距决定，
# 与 PDF 的 9mm 不保证逐点相同 —— 两者是各自的渲染约定。
FOOTER_Y = 9 * mm
FOOTER_RULE_Y = 12.5 * mm
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
    Preformatted, XPreformatted, KeepTogether, HRFlowable, PageBreak,
)

FONT_DIR = r'C:\Windows\Fonts'
pdfmetrics.registerFont(TTFont('YH', FONT_DIR + r'\msyh.ttc'))
pdfmetrics.registerFont(TTFont('YHB', FONT_DIR + r'\msyhbd.ttc'))
pdfmetrics.registerFont(TTFont('HEI', FONT_DIR + r'\simhei.ttf'))
# 符号兜底字体：YH/YHB/HEI 均无 U+2194 ↔ 等符号字形，reportlab 会映射成 NUL（抽文为 \x00）。
# seguisym.ttf 覆盖 ↔ ⊆ ⚠ ☐ ✅ ✓ 等符号，正文字体不变、仅对缺失字符切换。
pdfmetrics.registerFont(TTFont('SYM', FONT_DIR + r'\seguisym.ttf'))
YH_CMAP = set(pdfmetrics.getFont('YH').face.charToGlyph.keys())
HEI_CMAP = set(pdfmetrics.getFont('HEI').face.charToGlyph.keys())
SYM_CMAP = set(pdfmetrics.getFont('SYM').face.charToGlyph.keys())

# ── 配色 ──
C_TEXT = colors.HexColor('#1f2328')
C_MUTED = colors.HexColor('#57606a')
C_ACCENT = colors.HexColor('#0969da')
C_BORDER = colors.HexColor('#d0d7de')
C_TH_BG = colors.HexColor('#f0f4f8')
C_CODE_BG = colors.HexColor('#f6f8fa')
C_QUOTE_BG = colors.HexColor('#fff8e6')
C_QUOTE_BD = colors.HexColor('#e3b341')

# ── 样式 ──
S = {}
S['h1'] = ParagraphStyle('h1', fontName='YHB', fontSize=19, leading=26, textColor=C_TEXT, spaceBefore=0, spaceAfter=10)
S['h2'] = ParagraphStyle('h2', fontName='YHB', fontSize=13.5, leading=19, textColor=C_ACCENT, spaceBefore=15, spaceAfter=7)
S['h3'] = ParagraphStyle('h3', fontName='YHB', fontSize=11.5, leading=16, textColor=C_TEXT, spaceBefore=11, spaceAfter=5)
S['body'] = ParagraphStyle('body', fontName='YH', fontSize=9.3, leading=14.6, textColor=C_TEXT, spaceAfter=5)
S['li'] = ParagraphStyle('li', parent=S['body'], leftIndent=13, bulletIndent=3, spaceAfter=2.5)

# ── 目录（与 md2docx_batch.py 对齐：h1 ≥ 3 才出目录；只收 1-2 级标题） ──
S['toc_title'] = ParagraphStyle('toc_title', fontName='YHB', fontSize=15, leading=22,
                                textColor=C_TEXT, spaceBefore=0, spaceAfter=12)
S['toc1'] = ParagraphStyle('toc1', fontName='YHB', fontSize=10.2, leading=18,
                           textColor=C_TEXT, spaceBefore=3)
S['toc2'] = ParagraphStyle('toc2', fontName='YH', fontSize=9.6, leading=16,
                           textColor=C_MUTED, leftIndent=18)

# 目录门槛与 md2docx_batch.py 一致：一级标题至少 3 个才值得单独出一页目录
TOC_MIN_H1 = 3


class _PageCollectDoc(SimpleDocTemplate):
    """收集「标题序号 -> 页码」的一遍构建（不写文件，只为拿页号）。"""

    def __init__(self, *a, **kw):
        SimpleDocTemplate.__init__(self, *a, **kw)
        self.toc_pages = {}

    def afterFlowable(self, flowable):
        idx = getattr(flowable, '_tocIdx', None)
        if idx is None:
            return
        self.toc_pages.setdefault(idx, self.page)


def _toc_flowables(entries, pages, avail_w):
    """按 entries=[(level, text)] 与 pages={idx: page} 生成目录段落。

    每行「标题 …… 页码」：条目文字在左、页码右对齐，条目下衬一条细引导线
    （reportlab 的 Table 没有「点线前导」原语，用 LINEBELOW 细线近似 docx 目录
    的点线前导；两列 Table 比纯段落稳 —— 段落里要点线得按字数估，中英混排会跑版）。
    返回值以「目录」标题开头。
    """
    out = [Paragraph('目录', S['toc_title'])]
    pg_w = 26
    for k, (lv, txt) in enumerate(entries):
        pg = pages.get(k)
        pg_txt = str(pg) if pg else ''
        style = S['toc1'] if lv == 0 else S['toc2']
        # 标题段：粗体（一级）/ 常规（二级）
        body = Paragraph('<b>%s</b>' % txt if lv == 0 else txt, style)
        page_p = Paragraph(pg_txt, ParagraphStyle('tocpg', parent=style, alignment=2))
        t = Table([[body, page_p]], colWidths=[avail_w - pg_w, pg_w], hAlign='LEFT')
        t.setStyle(TableStyle([
            ('VALIGN', (0, 0), (-1, -1), 'BOTTOM'),
            ('LEFTPADDING', (0, 0), (-1, -1), 0),
            ('RIGHTPADDING', (0, 0), (-1, -1), 0),
            ('TOPPADDING', (0, 0), (-1, -1), 0),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 2),
            ('LINEBELOW', (0, 0), (0, 0), 0.4, C_BORDER),   # 引导细线（近似 docx 目录的点线前导）
        ]))
        out.append(t)
    return out


def _toc_entries(md, title):
    """从 markdown 文本里收集目录条目 [(level, text)]。

    与 md2docx_batch.py 同一套口径（2026-12-29 起 PDF 侧不再按 title 跳过标题）：
      · title 参数保留兼容调用签名，但只用于元数据 /Title 与页脚文字，
        不参与正文/目录取舍；传入 h1 文本时该 h1 照常渲染在 PDF 首页正文，
        也不从目录归一化里剔除，否则 min_lv 抬到 2、h1n 虚增，会凭空多出一页目录；
      · 以**文档中最浅的标题级别**为 h1 归一化（该脚本的 min_lv 规则），
        因此全篇都是 ## 的文档，其 ## 会被当作目录的一级条目；
      · 归一化后只收 level 0/1（h3 及更深不进目录）。
    返回 (entries, norm_h1_count)：entries 的 level 已归一化。
    """
    lines = re.sub(r'<!--.*?-->', '', md, flags=re.S).split('\n')
    raw = []  # (md_lv, text)
    in_code = False
    for ln in lines:
        # 【2026-12-21】跳过围栏代码块里的行：diff/bash 代码块内常有 `# 注释` 样式的行，
        # 会被误当标题收进目录（如变更说明里的 `# 2) ... **不能直接换成 <font> 标记**`），
        # 该标题文本再经 inline_md 会生成 <b>…<font>…</b> 标签交叉 → reportlab 报错整份失败。
        # 与 md_to_flowables / md2docx_batch 的「代码块优先」一致：``` 之内不算标题。
        st = ln.strip()
        if st.startswith('```'):
            in_code = not in_code
            continue
        if in_code:
            continue
        m = re.match(r'^(#{1,6})\s+(.*)$', st)
        if not m:
            continue
        lv = len(m.group(1))
        txt = re.sub(r'[`*]', '', m.group(2)).strip()
        # 【2026-12-29】不再按 title 跳过「文档标题」：title 只影响元数据/页脚，
        # 目录归一化必须与 md_to_flowables 的 _tocIdx 序号同源，否则下标错位。
        raw.append((lv, txt))
    if not raw:
        return [], 0
    min_lv = min(lv for lv, _ in raw)
    out = []
    for lv, txt in raw:
        lv2 = lv - min_lv
        if lv2 <= 1:
            out.append((lv2, txt))
    return out, sum(1 for lv, _ in raw if lv == min_lv)

S['quote'] = ParagraphStyle('quote', parent=S['body'], leftIndent=13, rightIndent=6,
                            textColor=colors.HexColor('#5c4a00'), backColor=C_QUOTE_BG,
                            borderWidth=0, borderPadding=(3, 6, 3, 8), spaceBefore=3, spaceAfter=6)
# ── 封面区样式（T-PDF-COVER-NONKEY-20270101）────────────────────────────
# 【只新增，不改 S['quote']】对齐 md2docx 的 cover-meta（键值）/ cover-note（非键值段）：
#   封面区是 PDF 侧**新加**的一个区块（此前 md2pdf 没有「封面」概念，文档头引用块
#   只走 S['quote'] 输出一次）。加封面区后：封面（键值 + 非键值）与正文 quote **两处**
#   都出现，与 html/docx 的语义一致。
S['cover_title'] = ParagraphStyle('cover_title', fontName='YHB', fontSize=18, leading=26,
                                  textColor=C_TEXT, spaceBefore=0, spaceAfter=10)
S['cover_meta'] = ParagraphStyle('cover_meta', parent=S['body'], fontSize=9.3, leading=15,
                                 textColor=C_TEXT, spaceBefore=4, spaceAfter=4)
S['cover_note'] = ParagraphStyle('cover_note', parent=S['body'], fontSize=8.8, leading=14,
                                 textColor=C_MUTED, spaceBefore=6, spaceAfter=6)
S['th'] = ParagraphStyle('th', fontName='YHB', fontSize=8.7, leading=12.5, textColor=C_TEXT)
S['td'] = ParagraphStyle('td', fontName='YH', fontSize=8.5, leading=12.5, textColor=C_TEXT)
S['code'] = ParagraphStyle('code', fontName='HEI', fontSize=7.9, leading=11.6, textColor=colors.HexColor('#24292f'))
S['caption'] = ParagraphStyle('caption', fontName='YH', fontSize=7.8, leading=11, textColor=C_MUTED)


def esc(t):
    """转义 reportlab 段落标记的保留字符"""
    return t.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


# emoji → ASCII 安全替换（微软雅黑等中文字体缺这些字形，直接用会渲染成方框）
# lint: allow-nonascii-keys  —— key 本身就是被替换的数据（emoji 字形），
# 不经过序列化传输，属规则合理豁免；禁止用于结构性的配置 key。
EMOJI_MAP = {
    '✅': '[OK]',
    '❌': '[X]',
    '⚠️': '[!]',
    '⚠': '[!]',
    '👉': '->',
    '✔': '[v]',
    '✗': '[x]',
    '🔴': '(红)',
    '🟡': '(黄)',
    '🟢': '(绿)',
    '⭐': '*',
    '📌': '*',
    '💡': '*',
    '🚀': '>>',
    '🎯': '>',
    '📋': '-',
    '🐛': '!',
    '⭐️': '*',
    # 历史 md 中残留的下标/变体选择符/替换符：YH+HEI+SYM 三字体并集均无字形，
    # 不替换会在 reportlab 抽文时落成 NUL（实测 74 份历史 PDF 残留 10 处）。
    'ᵢ': 'i',
    '\ufe0f': '',
    '\ufffd': '?',
    # tab 在 YH/HEI/SYM 均无字形，reportlab 会映射成 NUL；统一折成 4 空格
    '\t': '    ',
    # 带圈数字 ㉗ 仅 YH/YHB 有字形、HEI 与 SYM 均无，行内代码用 HEI 会出 NUL
    '㉗': '27',
}


def replace_emoji(t):
    for k, v in EMOJI_MAP.items():
        t = t.replace(k, v)
    # 兜底：清掉剩余的非 BMP emoji（避免方框）
    out = []
    for ch in t:
        o = ord(ch)
        if o > 0xFFFF or (0x1F300 <= o <= 0x1FAFF) or (0x2600 <= o <= 0x27BF and ch not in '—–·•'):
            out.append('')
        else:
            out.append(ch)
    return ''.join(out)


# 只按 reportlab 段落标记与 HTML 实体切分，其余为纯文本段
_MARKUP_SPLIT_RE = re.compile(
    r'(<\s*/?\s*[A-Za-z][^>]*>|&(?:[A-Za-z][A-Za-z0-9]*|#\d+|#x[0-9A-Fa-f]+);)'
)


def _wrap_missing_glyphs(t, cmap=None):
    """对「cmap（默认 YH）缺失且 SYM 具备」的字符用 <font name="SYM">…</font> 包裹。

    只处理标签外的文本段，跳过 <b>/<i>/<font ...>/</font> 等 reportlab 标记与
    &amp; / &nbsp; 等实体，避免破坏既有标记交叉与行内代码占位逻辑。
    """
    cmap = YH_CMAP if cmap is None else cmap
    if not any(ord(ch) not in cmap for ch in t):
        return t
    out = []
    for seg in _MARKUP_SPLIT_RE.split(t):
        if not seg or (seg.startswith('<') and seg.endswith('>')) or (seg.startswith('&') and seg.endswith(';')):
            out.append(seg)
            continue
        run = []
        run_sym = False
        for ch in seg:
            o = ord(ch)
            sym = (o not in cmap and o in SYM_CMAP)
            if run and sym != run_sym:
                out.append('<font name="SYM">' + ''.join(run) + '</font>' if run_sym else ''.join(run))
                run = []
            run_sym = sym
            run.append(ch)
        if run:
            out.append('<font name="SYM">' + ''.join(run) + '</font>' if run_sym else ''.join(run))
    return ''.join(out)


def _footer_font_runs(title):
    """把页脚标题按 YH/SYM 覆盖情况拆成 [(fontName, text), ...]。"""
    runs = []
    for ch in title:
        o = ord(ch)
        font = 'YH' if o in YH_CMAP else ('SYM' if o in SYM_CMAP else 'YH')
        if runs and runs[-1][0] == font:
            runs[-1] = (font, runs[-1][1] + ch)
        else:
            runs.append((font, ch))
    return runs


def _code_flowable(text):
    """把代码块文本渲染为可解析 reportlab 标记的 XPreformatted。

    Preformatted 不解析 <font> 标记，HEI 缺失的符号（如 ↔）会落成 NUL；
    改用 XPreformatted 并在 esc 之后按 HEI cmap 接入 SYM 兜底。
    先 esc 再 wrap：保证代码里的 `<` / `>` / `&` 以字面显示，不变成标记。
    """
    return XPreformatted(_wrap_missing_glyphs(esc(replace_emoji(text)), HEI_CMAP), S['code'])


def inline_md(t):
    """处理行内 markdown：**粗体**、`代码`、[链接]() 

    顺序很关键：先整体转义 → 再把 markdown 语法还原成 reportlab 标记，
    否则先造标记再转义会把 <b> 变成 &lt;b&gt; 显示成纯文本。
    """
    t = replace_emoji(t)

    # 1) 先转义全部特殊字符
    t = esc(t)

    # 1b) 【2026-12-21】源 md 常把 &nbsp; 当排版空格写（docs 下只有副作用检查那份有，8 处）。
    #     esc() 会把 & 转成 &amp; → reportlab 把 "&amp;nbsp;" 渲染成字面文字 "&nbsp;"，
    #     PDF 里就出现实体原文（实测 pypdf 抽文 &nbsp; 命中 8 次）。
    #     这里把被 esc 转义的常见实体还原回光实体，交给 reportlab 的 entity 解析
    #     （&nbsp; → U+00A0；&amp; → &；&lt; / &gt; / &quot; → 对应字符）。
    #     与 md2docx_batch.md_inline 的同名改动保持一致。
    t = re.sub(r'&amp;(nbsp|amp|lt|gt|quot);', r'&\1;', t)

    # 2) 行内代码 `x`：先换成占位符，**不能直接换成 <font> 标记**。
    #    起因：`**只扫 engine.js 会漏掉全部 `/api/flow/*`。**` 这种「粗体包代码」，
    #    若先把代码变成 <font>…</font>，粗体正则会把标记一起吃进去，
    #    产出 <b>…<font>…</b></font> —— 标签交叉，reportlab 直接报
    #    "saw </i> instead of expected </font>"，整份 PDF 生成失败。
    #    改为占位符：粗体/斜体处理完再回填，谁包谁都不会错配。
    codes = []

    def code_stash(m):
        # HEI 也缺 ‹ › ↔ 等符号，先按 HEI cmap 兜底再回填，避免行内代码出现 NUL
        inner = _wrap_missing_glyphs(m.group(1), HEI_CMAP)
        codes.append(f'<font face="HEI" color="#953800">{inner}</font>')
        return f'\x00CODE{len(codes) - 1}\x00'

    t = re.sub(r'`([^`]+)`', code_stash, t)

    # 3) 粗体 **x** → <b>x</b>（在转义之后做，生成的是真标记）
    t = re.sub(r'\*\*([^*]+)\*\*', r'<b>\1</b>', t)

    # 3b) 斜体 *x* → <i>x</i>（必须在粗体之后，否则会先吃掉粗体的星号）
    t = re.sub(r'\*([^*\n]+)\*', r'<i>\1</i>', t)

    # 3c) 回填行内代码
    for i, code in enumerate(codes):
        t = t.replace(f'\x00CODE{i}\x00', code)

    # 4) 链接 [x](url) → x
    t = re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', t)

    # 5) YH 缺失符号（如 ↔）用 SYM 兜底，避免 reportlab 映射成 NUL
    return _wrap_missing_glyphs(t)


def _disp_len(s):
    """显示宽度：中日韩全角字符算 2，其余（ASCII/数字/标点）算 1。
    列宽若按 len() 数（中文也当 1 个字）会把中文列算窄 → 表头/内容被折成多行。"""
    w = 0
    for ch in s:
        o = ord(ch)
        w += 2 if (0x2E80 <= o <= 0x9FFF or 0xF900 <= o <= 0xFAFF
                   or 0xFF00 <= o <= 0xFF60 or 0x3000 <= o <= 0x303F) else 1
    return w


def parse_table(lines, start):
    """解析 markdown 表格，返回 (rows, 消耗行数)"""
    rows = []
    i = start
    while i < len(lines) and lines[i].strip().startswith('|'):
        raw = lines[i].strip()
        if not re.match(r'^\|[\s:|-]+\|$', raw):
            # 拆单元格，忽略转义的 \|（否则正文里的 `\\| T2 \\| ...` 会被当成列分隔）
            line = raw.strip('|')
            out, buf, j = [], '', 0
            while j < len(line):
                if line[j] == '\\' and j + 1 < len(line) and line[j + 1] == '|':
                    buf += '|'
                    j += 2
                    continue
                if line[j] == '|':
                    out.append(buf.strip())
                    buf = ''
                    j += 1
                    continue
                buf += line[j]
                j += 1
            out.append(buf.strip())
            rows.append(out)
        i += 1
    return rows, i - start


def build_table(rows, avail_w, is_first_section=False):
    if not rows:
        return None
    ncols = max(len(r) for r in rows)
    rows = [r + [''] * (ncols - len(r)) for r in rows]

    data = []
    for ri, r in enumerate(rows):
        style = S['th'] if ri == 0 else S['td']
        data.append([Paragraph(inline_md(c), style) for c in r])

    # 列宽分配：分两条路（按列数选算法，避免「宽表改列宽 → 别的表被压窄多折行」的副作用）。
    #   ① ncols < 8（常规表）：沿用「显示宽度加权」——宽内容列保持宽，分页与旧版一致；
    #   ② ncols >= 8（宽表，如表头 9 列的对比表）：按「显示宽度 × 字号 + padding」折算
    #      每列需求、再按需求比例分版心宽 —— 表头才装得下、不被折成「md 核心字/符」。
    # 两处硬伤这次都修掉：
    #   a. 原先按 len() 数长度 → 中文列被低估一半，表头/内容被迫折行；
    #   b. 原先「先补最小宽再整体归一」→ 归一会把刚补的下限又冲掉（等于白填）。
    # 需求封顶 40% 版心宽（防长单元格把列抬爆）；下限 minw（列数多时按列数摊薄，否则
    # 9 列表格被 minw 挤到，单行高可能超页）。
    body_pt = 8.5
    cap = avail_w * 0.40
    minw = max(min(16 * mm, avail_w / max(ncols, 1) * 0.52), 11 * mm)
    if ncols >= 8:
        need = []
        for ci in range(ncols):
            mx = max(_disp_len(rows[ri][ci]) for ri in range(len(rows)))
            need.append(min(max(mx * body_pt + 12, minw), cap))
        total = sum(need)
        widths = [avail_w * n / total for n in need]
    else:
        weights = []
        for ci in range(ncols):
            mx = max(_disp_len(rows[ri][ci]) for ri in range(len(rows)))
            weights.append(max(mx, 3) ** 0.72)
        total = sum(weights)
        widths = [avail_w * w / total for w in weights]
        for i in range(ncols):
            if widths[i] < minw:
                widths[i] = minw
        widths = [w * avail_w / sum(widths) for w in widths]

    # 表头字号自适应：每列表头在「(列宽-2*pad)/显示宽度」的范围内取字号，
    # 上限 8.7（S['th']），下限 6.5；能一行放下就一行，放不下才折。
    # 目的：9 列表格在 A4 里表头不再被折成「md 核心字/符」这种断词。
    th_cell = []
    for ci in range(ncols):
        size = min(8.7, max(6.5, (widths[ci] - 10) / max(_disp_len(rows[0][ci]), 1)))
        th_cell.append(ParagraphStyle(f'th{ci}', parent=S['th'], fontSize=size,
                                      leading=size + 3.8))
    if th_cell:
        data = [[Paragraph(inline_md(rows[0][ci]), th_cell[ci]) for ci in range(ncols)]] + data[1:]

    t = Table(data, colWidths=widths, repeatRows=1, hAlign='LEFT')
    t.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), C_TH_BG),
        ('TEXTCOLOR', (0, 0), (-1, 0), C_TEXT),
        ('GRID', (0, 0), (-1, -1), 0.45, C_BORDER),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('LEFTPADDING', (0, 0), (-1, -1), 5),
        ('RIGHTPADDING', (0, 0), (-1, -1), 5),
        ('TOPPADDING', (0, 0), (-1, -1), 3.6),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 3.6),
        # 斑马纹，仅在有数据行时
        *([('BACKGROUND', (0, 1), (-1, -1), colors.white)] if len(rows) > 1 else []),
        *([('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor('#fafbfc')])] if len(rows) > 2 else []),
    ]))
    return t


def md_to_flowables(md, avail_w, base_dir=None, title=None):
    # 去掉 HTML 注释
    md = re.sub(r'<!--.*?-->', '', md, flags=re.S)
    lines = md.split('\n')
    out = []
    _toc_counter = {'n': 0}

    def _mdIdx(lvl):
        # 给 1-2 级标题一个按出现顺序递增的序号（第一遍渲染时用来回填页码）
        idx = _toc_counter['n']
        _toc_counter['n'] += 1
        return idx
    i = 0
    in_code = False
    code_buf = []
    in_quote = False
    quote_buf = []
    # 【T-PDF-COVER-NONKEY-20270101】封面区取数（文档头引用块）与 md2docx 的
    #   front_meta / front_rest 同口径：键值→front_meta，非键值段→front_rest。
    #   front_done=True 后不再取（只有文档头第一个引用块属于封面区）。
    front_meta = []
    front_rest = []
    front_done = False
    in_front = True   # 还没出现过「正文内容块」（h1 不算）→ 文档头区

    def _extract_front(text):
        """按 md2docx 口径把文档头引用块 text 拆成 键值 / 非键值段。

        与 md2docx_batch.py 的 front_meta 提取完全同规则：
          · part 切分 `\\s*[｜|]\\s*|\\s{2,}`；
          · `**键**：值` → front_meta；
          · 其余非空 part → front_rest（拼成文本）。
        """
        nonlocal front_done
        front_done = True
        rest_parts = []
        for part in re.split(r'\s*[｜|]\s*|\s{2,}', text):
            mm = re.match(r'\*\*([^*]+)\*\*[：:]\s*(.+)', part.strip())
            if mm:
                front_meta.append((mm.group(1), mm.group(2).strip()))
            elif part.strip():
                rest_parts.append(part.strip())
        if rest_parts:
            front_rest.append(' '.join(rest_parts))

    def flush_quote():
        nonlocal in_quote, quote_buf
        if quote_buf:
            txt = ' '.join(x.strip() for x in quote_buf if x.strip())
            if txt:
                # 引用块不再包单格 Table：超长引用会把单行撑到超过页面高度
                # （实测 787pt > 733pt，直接 LayoutError）。改用带左线的段落，
                # 段落可自动跨页，样式由 S['quote'] 提供。
                p = Paragraph(inline_md(txt), S['quote'])
                out.append(p)
                out.append(Spacer(1, 3))
        in_quote = False
        quote_buf = []

    while i < len(lines):
        ln = lines[i]
        s = ln.strip()

        # 【T-PDF-COVER-NONKEY-20270101】对齐 md2docx 的 in_front 语义：
        #   文档头区 =「尚未出现正文内容块」的那段。规则：
        #     · 空行不改变 in_front；
        #     · 一级标题（`# `）不算正文块（md 文档头常以 h1 开头）；
        #     · 引用块（`>` 行）本身不置 False（它正在被收集，稍后由条件判断）；
        #     · 其它任何内容（h2+ / 表格 / 列表 / 段落 / 代码 / 图片 / 印章 / 分隔线）→ False。
        #   这样「文档头第一个引用块」才能与 md2docx 同口径取到；正文中后续的引用块
        #   （如 AI预算员_P2P3 问题清单里那些 `曾经误按…` 的引用块）不会被误当元信息。
        if s and not s.startswith('>') and not re.match(r'^#\s+', s) and not s.startswith('`'):
            in_front = False

        # 代码块
        if s.startswith('```'):
            if in_code:
                # 长代码块必须切片输出：Preformatted 不可跨页，整块塞进单格
                # Table 时若行数过多（实测 67 行 → 787pt）会超过页面高度 733pt
                # 抛 LayoutError。每片控制在约 40 行以内，片间不留额外间距，
                # 视觉上仍是一整块；只有第一片画顶边、最后一片画底边。
                CHUNK = 40
                total = len(code_buf)
                for start in range(0, total, CHUNK):
                    piece = code_buf[start:start + CHUNK]
                    body = _code_flowable('\n'.join(piece))
                    tc = Table([[body]], colWidths=[avail_w], hAlign='LEFT')
                    is_first = start == 0
                    is_last = start + CHUNK >= total
                    style_cmds = [
                        ('BACKGROUND', (0, 0), (-1, -1), C_CODE_BG),
                        ('LEFTPADDING', (0, 0), (-1, -1), 7),
                        ('RIGHTPADDING', (0, 0), (-1, -1), 7),
                        ('TOPPADDING', (0, 0), (-1, -1), 5 if is_first else 1),
                        ('BOTTOMPADDING', (0, 0), (-1, -1), 5 if is_last else 1),
                    ]
                    if is_first:
                        style_cmds.append(('LINEABOVE', (0, 0), (-1, 0), 0.45, C_BORDER))
                        style_cmds.append(('LINEBEFORE', (0, 0), (0, -1), 0.45, C_BORDER))
                        style_cmds.append(('LINERIGHT', (0, 0), (-1, -1), 0.45, C_BORDER))
                    if is_last:
                        style_cmds.append(('LINEBELOW', (0, -1), (-1, -1), 0.45, C_BORDER))
                    tc.setStyle(TableStyle(style_cmds))
                    out.append(tc)
                out.append(Spacer(1, 6))
                in_code = False
                code_buf = []
            else:
                if in_quote:
                    flush_quote()
                in_code = True
            i += 1
            continue

        if in_code:
            code_buf.append(ln)
            i += 1
            continue

        # 引用
        if s.startswith('>'):
            in_quote = True
            quote_buf.append(s.lstrip('>').strip())
            i += 1
            continue
        elif in_quote:
            # 【T-PDF-COVER-NONKEY-20270101】in_quote 结束（即一个引用块收尾）：
            # 若这是**第一个引用块**（未取过 front）→ 按 md2docx 口径拆成 front_meta /
            # front_rest（**只读 quote_buf，不改下面的 flush_quote 输出**）。
            # 注：不能用 `not out` 判断文档头——h1 已经先入 out，见下面 h1 分支。
            if in_front and not front_done:
                # 与 md2docx 同口径：**不过滤空项**（`>` 空行 join 后成双空格 →
                # re.split(r'\s{2,}') 才能切出 part；过滤掉会让非键值段并进键值里）
                _extract_front(' '.join(x.strip() for x in quote_buf))
            flush_quote()

        # 图片（![alt](path)，路径相对 md 所在目录）
        m_img = re.match(r'^!\[([^\]]*)\]\(([^)]+)\)\s*$', s)
        if m_img:
            alt, rel = m_img.group(1), m_img.group(2).strip()
            img_path = rel
            if not os.path.isabs(img_path):
                cand = os.path.join(base_dir or '.', rel)
                if os.path.exists(cand):
                    img_path = cand
                else:
                    cand2 = os.path.join('docs', rel)
                    if os.path.exists(cand2):
                        img_path = cand2
            if os.path.exists(img_path):
                try:
                    from reportlab.platypus import Image as RLImage
                    from reportlab.lib.utils import ImageReader
                    iw, ih = ImageReader(img_path).getSize()
                    draw_w = min(avail_w, avail_w)
                    draw_h = draw_w * ih / iw
                    max_h = 190 * mm
                    if draw_h > max_h:
                        draw_h = max_h
                        draw_w = draw_h * iw / ih
                    out.append(Spacer(1, 4))
                    out.append(RLImage(img_path, width=draw_w, height=draw_h))
                    if alt:
                        cap = ParagraphStyle('imgcap', parent=S['caption'],
                                             alignment=1, spaceBefore=3)
                        out.append(Paragraph(inline_md(alt), cap))
                    out.append(Spacer(1, 8))
                    i += 1
                    continue
                except Exception as e:
                    out.append(Paragraph(esc(f'[图片渲染失败: {alt} — {e}]'), S['body']))
                    i += 1
                    continue
            else:
                out.append(Paragraph(esc(f'[图片缺失: {rel}]'), S['body']))
                i += 1
                continue

        # 盖章区标记：单独一行写 [[STAMP:高mm|文字]]，渲染为矩形框
        # 为什么不用 markdown 表格画框：表格空单元格没有行高，会塌成一条线
        m_stamp = re.match(r'^\[\[STAMP(?:\|([^\]]*))?\]\]$', s)
        if m_stamp:
            label = (m_stamp.group(1) or '公章').strip()
            from reportlab.platypus import Table as _T, TableStyle as _TS
            # 框宽 = 版心宽（avail_w），与正文左右边界对齐
            box_h = 34 * mm
            box_w = avail_w
            holder = _T([['']], colWidths=[box_w], rowHeights=[box_h])
            holder.setStyle(_TS([
                ('BOX', (0, 0), (-1, -1), 1.0, C_BORDER),
                ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                ('TOPPADDING', (0, 0), (-1, -1), 0),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
                ('LEFTPADDING', (0, 0), (-1, -1), 0),
                ('RIGHTPADDING', (0, 0), (-1, -1), 0),
            ]))
            out.append(Spacer(1, 6))
            out.append(holder)
            if label:
                from reportlab.platypus import Paragraph as _P
                out.append(Spacer(1, 3))
                out.append(_P(esc(label),
                              ParagraphStyle('stampcap', parent=S['caption'], alignment=1)))
            out.append(Spacer(1, 10))
            i += 1
            continue

        # 水平线
        if re.match(r'^(-{3,}|\*{3,}|_{3,})$', s):
            out.append(Spacer(1, 3))
            out.append(HRFlowable(width='100%', thickness=0.7, color=C_BORDER, spaceAfter=6))
            i += 1
            continue

        # 表格
        if s.startswith('|'):
            rows, used = parse_table(lines, i)
            t = build_table(rows, avail_w)
            if t is not None:
                out.append(t)
                out.append(Spacer(1, 7))
            i += used
            continue

        # 标题
        m = re.match(r'^(#{1,6})\s+(.*)$', s)
        if m:
            lvl = len(m.group(1))
            txt = inline_md(m.group(2))
            # 【2026-12-29】不再按 title 跳过「第一个 h1」：docx 把该标题印在首页封面，
            # PDF 首页正文也须渲染它；title 只用于元数据 /Title 与页脚，
            # 传文件名时正文完全不变。此处照常打 _tocIdx，与 _toc_entries 同源
            # （_PageCollectDoc 按 _tocIdx 回填页码，_toc_flowables 按 entries 下标取页码）。
            if lvl == 1:
                _p = Paragraph(txt, S['h1'])
                _p._tocIdx = _mdIdx(lvl)
                out.append(_p)
                out.append(HRFlowable(width='100%', thickness=1.4, color=C_ACCENT, spaceAfter=9))
            elif lvl == 2:
                _p = Paragraph(txt, S['h2'])
                _p._tocIdx = _mdIdx(lvl)
                out.append(_p)
            else:
                # lvl >= 3 也可能是目录条目（md2docx_batch 的 min_lv 归一化：全篇
                # 只有 ##/### 时，### 会归一化成目录二级）。同样打序号，保证与
                # _toc_entries 的下标一一对应；是否真的进目录由 _toc_entries 决定。
                _p = Paragraph(txt, S['h3'])
                _p._tocIdx = _mdIdx(lvl)
                out.append(_p)
            if lvl > 1:
                in_front = False
            i += 1
            continue

        # 列表
        m = re.match(r'^(\s*)([-*+]|\d+\.)\s+(.*)$', ln)
        if m:
            indent = len(m.group(1))
            bullet = '•' if m.group(2) in '-*+' else m.group(2)
            st = ParagraphStyle(f'li{indent}', parent=S['li'],
                                leftIndent=13 + indent * 6, bulletIndent=3 + indent * 6)
            out.append(Paragraph(f'<bullet>{bullet}</bullet> ' + inline_md(m.group(3)), st))
            i += 1
            continue

        # 空行
        if not s:
            i += 1
            continue

        # 普通段落
        out.append(Paragraph(inline_md(s), S['body']))
        i += 1

    if in_code and code_buf:
        body = _code_flowable('\n'.join(code_buf))
        out.append(body)
    if in_quote:
        if in_front and not front_done:
            _extract_front(' '.join(x.strip() for x in quote_buf))
        flush_quote()

    # 【T-PDF-COVER-NONKEY-20270101】封面区 flowables（**只新增，不改正文 quote**）：
    #   文档头引用块若含 键值(front_meta) / 非键值段(front_rest)，生成封面区的
    #   「标题 + 键值段 + 非键值段 + PageBreak」放到**正文 flow 前面**。
    #   正文 quote 仍原样保留（两处都出现，与 html/docx 语义一致）。
    if front_meta or front_rest:
        cover = []
        # 封面标题（如果 md 有 h1，用 h1 文本；没有就用 title 参数）
        _h1 = None
        for _ln in lines:
            _m = re.match(r'^#\s+(.+)$', _ln.strip())
            if _m:
                _h1 = re.sub(r'[`*]', '', _m.group(1)).strip()
                break
        cover.append(Paragraph(inline_md(_h1 or (title or '')), S['cover_title']))
        cover.append(HRFlowable(width='100%', thickness=1.4, color=C_ACCENT, spaceAfter=9))
        if front_meta:
            # 封面元信息区：只放 front_meta[:4]（与 md2docx cover-meta 同口径，前 4 条）
            meta_lines = [f'{k}：{inline_md(v)}' for k, v in front_meta[:4]]
            cover.append(Paragraph('<br/>'.join(meta_lines), S['cover_meta']))
        if front_rest:
            # 封面非键值段（独立容器，不放 cover_meta 里）→ 对应 docx 的 cover-note
            cover.append(Paragraph(inline_md(' '.join(front_rest)), S['cover_note']))
        cover.append(PageBreak())
        out = cover + out

    return out


def main():
    src, dst = sys.argv[1], sys.argv[2]
    # title 两种用法（2026-12-29）：
    #   ① 传文档名/stem → 只写元数据 /Title 与页脚文字，正文标题不受影响；
    #   ② 传 md 的第一个 h1 文本 → 元数据/页脚换成该标题，h1 仍渲染在 PDF 首页正文
    #      （与 docx 封面标题一致）；title 不参与正文/目录取舍，正文与 ① 完全相同。
    title = sys.argv[3] if len(sys.argv) > 3 else '变更说明'

    md = open(src, encoding='utf-8').read()

    # 页边距四边统一 17mm，与 md2docx_batch.py 的 --margin-page 保持一致。
    # 曾为 top 16 / bottom 15（给页码留位），与 Word 差 1–2mm，2026-12-07 统一。
    doc = SimpleDocTemplate(
        dst, pagesize=A4,
        leftMargin=PAGE_MARGIN, rightMargin=PAGE_MARGIN,
        topMargin=PAGE_MARGIN, bottomMargin=PAGE_MARGIN,
        title=title, author='home-decor-platform-review',
    )
    avail_w = doc.width

    import os as _os
    flow = md_to_flowables(md, avail_w, base_dir=_os.path.dirname(_os.path.abspath(src)), title=title)

    def on_page(canv, d):
        canv.saveState()
        canv.setFont('YH', 7.6)
        canv.setFillColor(C_MUTED)
        # 页脚按字形覆盖拆段：YH 正常字符用 YH，YH 缺失符号用 SYM，
        # 以 pdfmetrics.stringWidth 推进 x，保证页脚文字与 /Title 逐字一致。
        x = PAGE_MARGIN
        for font, seg in _footer_font_runs(title):
            canv.setFont(font, 7.6)
            canv.drawString(x, FOOTER_Y, seg)
            x += pdfmetrics.stringWidth(seg, font, 7.6)
        canv.drawRightString(A4[0] - PAGE_MARGIN, FOOTER_Y, f'第 {d.page} 页')
        canv.setStrokeColor(C_BORDER)
        canv.setLineWidth(0.4)
        canv.line(PAGE_MARGIN, FOOTER_RULE_Y, A4[0] - PAGE_MARGIN, FOOTER_RULE_Y)
        canv.restoreState()

    # 目录（与 md2docx_batch.py 同口径）：h1 ≥ TOC_MIN_H1 才出，单独一页、标题「目录」。
    # 两遍：第一遍把标题页码收进 pages；第二遍把目录插到最前面，再正式建成 dst。
    entries, h1n = _toc_entries(md, title)
    if h1n >= TOC_MIN_H1:
        # 第一遍：用临时 doc 收集「标题序号 -> 页码」（写到内存，不落盘）。
        # ⚠️ reportlab 的 build 会消费 flowable（拆分/换状态），所以第二遍必须
        # 用 fresh 的 md_to_flowables 重新生成 —— 复用同一个 flow 会得到 1 页空文档。
        from io import BytesIO
        probe = _PageCollectDoc(
            BytesIO(), pagesize=A4,
            leftMargin=PAGE_MARGIN, rightMargin=PAGE_MARGIN,
            topMargin=PAGE_MARGIN, bottomMargin=PAGE_MARGIN,
        )
        probe.build(md_to_flowables(md, avail_w, base_dir=_os.path.dirname(_os.path.abspath(src)), title=title),
                    onFirstPage=on_page, onLaterPages=on_page)
        pages = probe.toc_pages
        # 第二遍：正式文档（目录页占第 1 页 -> 正文页码整体 +1，所以页码列要加偏移）
        # 【T-PDF-COVER-NONKEY-20270101】probe 的 flow 与 full 用同一份 md_to_flowables
        #   （含封面区，若有）→ probe 的页码已把封面页算在内；再加目录页 1 页 = 正确。
        #   ⚠ 将来若改 probe 的 flow（比如让它不含封面），这里要重新核对偏移。
        TOC_PAGES = 1
        pages = {k: v + TOC_PAGES for k, v in pages.items()}
        final_doc = SimpleDocTemplate(
            dst, pagesize=A4,
            leftMargin=PAGE_MARGIN, rightMargin=PAGE_MARGIN,
            topMargin=PAGE_MARGIN, bottomMargin=PAGE_MARGIN,
            title=title, author='home-decor-platform-review',
        )
        toc_flow = _toc_flowables(entries, pages, avail_w)
        full = toc_flow + [PageBreak()] + md_to_flowables(
            md, avail_w, base_dir=_os.path.dirname(_os.path.abspath(src)), title=title)
        final_doc.build(full, onFirstPage=on_page, onLaterPages=on_page)
    else:
        doc.build(flow, onFirstPage=on_page, onLaterPages=on_page)
    print(f'生成: {dst}')


if __name__ == '__main__':
    main()
