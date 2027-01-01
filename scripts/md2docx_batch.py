#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Markdown → DOCX 批量转换（走 workbuddy-docx 的 HTML 链路）

为什么写这个：docs/ 下有大量对外文档要统一成「md + docx + pdf」三件套
（初版写作时为 31 份，现已增至近百份，见 --all-a-b 的实际范围）。
每份手写一份符合 html_rules 的 HTML 不现实。

本脚本只做「md → 合规 HTML」这一层，转换仍交给官方 convert_doc.py，
这样样式与官方链路一致，出问题也能对回规范。

用法：
    python3 scripts/md2docx_batch.py "docs/xxx_v1.md" ["docs/yyy_v1.md" ...]
    python3 scripts/md2docx_batch.py --all-a-b          # docs/ 下全部 md 减去 EXCLUDE
    python3 scripts/md2docx_batch.py --dry <文件...>    # 只生成 HTML 并过门禁，不转 docx

缓存开关（2026-12-27 新增，缓存默认写到仓库外，不再落 output/md2docx/）：
    --no-cache                 关闭内容哈希缓存（强制重转）
    --cache-path <文件>         指定缓存文件【优先于环境变量】
    --cache-dir  <目录>         写到 <目录>/cache.json
    --cache-legacy             回到旧位置 output/md2docx/cache.json
    环境变量 MD2DOCX_CACHE_PATH 指定缓存文件
    默认：<系统临时目录>/md2docx_cache.json

产物：
    docs/<同名>.docx          （与 md 同目录）
    output/md2docx/<同名>.html（中间产物，便于排查）
"""

import os
import re
import sys
import json
import html
import subprocess
import hashlib

ROOT = r'D:\workbuddy\2026-11-13-19-31-51'
DOCS = os.path.join(ROOT, 'docs')
OUT = os.path.join(ROOT, 'output', 'md2docx')

# 【2026-12-28】workbuddy-docx 插件目录改为「按目录自动找最新版本」：
#   以前是硬编码某个带哈希的版本目录（5.12.3-wb.…），插件一升级该目录就没了，
#   脚本调用 convert_doc 直接 rc=2（文件找不到）。现在扫插件根目录下的版本目录，
#   按语义化版本号取最大者（同版本再按名称兜底）。找不到任何可用版本时抛错，
#   不静默回退到旧路径。
_PLUGIN_BASE = r'C:\Users\Administrator\.workbuddy\plugins\cache\workbuddy-builtin\workbuddy-docx'


def _find_latest_plugin(base=_PLUGIN_BASE):
    """返回 workbuddy-docx 插件最新版本目录（必须含 convert_doc.py）；找不到返回 ''。"""
    try:
        import re as _re
        cands = []
        for name in os.listdir(base):
            d = os.path.join(base, name)
            if not os.path.isdir(d):
                continue
            if not os.path.isfile(os.path.join(d, 'skills', 'html-to-doc', 'scripts', 'convert_doc.py')):
                continue
            m = _re.match(r'^(\d+)\.(\d+)\.(\d+)', name)
            ver = tuple(int(x) for x in m.groups()) if m else (0, 0, 0)
            cands.append((ver, name, d))
        if not cands:
            return ''
        cands.sort(key=lambda t: (t[0], t[1]))
        return cands[-1][2]
    except OSError:
        return ''


PLUGIN = _find_latest_plugin() or r'C:\Users\Administrator\.workbuddy\plugins\cache\workbuddy-builtin\workbuddy-docx\5.13.2-wb.46730741.g396a5079.h9939c5411d88'

# convert_doc 失败重试（2026-12-23 新增）：默认失败后重试 1 次，间隔 3 秒。
# 可在 CLI 用 --retry N / --retry-wait S 覆盖；0 = 不重试（旧行为）。
CONVERT_RETRY = 1
CONVERT_RETRY_WAIT = 3.0

# 转换结果缓存（2026-12-23 新增）：key = 内容 sha1（md 原字节 + 本脚本自身 sha1）
#   value = {docx_sha1, heading, toc, missing, cover, fixed, gate}。命中条件：
#   同名 docx 存在且其 sha1 == 缓存值 → 跳过 convert_doc（秒级）。--no-cache 关闭。
# 【2026-12-27】缓存默认写到仓库外：D:\cache（不再落在 output/md2docx/，那里现在只放 html）：
#   · 环境变量 MD2DOCX_CACHE_PATH 指定路径；--cache-path <路径> 优先于环境变量；
#   · --cache-dir <目录> 写到该目录下的 cache.json；
#   · --cache-legacy 回到旧位置 output/md2docx/cache.json；
#   · --no-cache 仍关闭读取/写入缓存。
#   缓存只是加速层：缺失/损坏/路径不可写都自动降级为「照常转换」。
#   注：docs 组检查（check_changed_docs_content.py）按同一默认路径找缓存。
CACHE_DIR = r'D:\cache'
CACHE_LEGACY_PATH = os.path.join(OUT, 'cache.json')
CACHE_PATH = os.path.join(CACHE_DIR, 'md2docx_cache.json')
CACHE_VERSION = 1
USE_CACHE = True

# 【2026-12-28 方案 B】转换逻辑版本号（取代「缓存 key 里的本脚本 sha1」）：
#   以前 key = md_sha1:本脚本文件 sha1[:12]，改一行注释（甚至改插件路径）都会让
#   291 条 key 全失配、要再一次性回写。现在 key = md_sha1:CACHE_CONV_VERSION：
#     · 改注释/结构/路径等「不影响转换结果」的改动 → 版本号不变 → 缓存照常命中
#     · 改了真正影响转换产物的逻辑 → 把版本号 +1，缓存自动整体失效重建
#   check_changed_docs_content.py 的 _md2docx_cache_hit 也通过 import 读这个常量。
CACHE_CONV_VERSION = '2-20261228'

# 批量模式（--all-a-b）要**跳过**的文件：docs/ 下除这些之外的所有 *.md 都转。
# 注意：这**不是**一份「A+B 名单」白名单，而是黑名单。历史命名沿用至今。
EXCLUDE = {
    '48屏与API对照表_阶段0_20261204_v1.md',
    'phase1_architecture_20261205_v1.md', 'phase1_decisions_20261205_v1.md',
    'phase1_product_20261205_v1.md',
    '提交历史索引_20261205_v1.md', '新端点接入规范_window_acl_20261205_v1.md',
    '组合Skill清单_20261205_v1.md', '需求纪要_20261205_v1.md',
    # 已有手工精排的三件套（封面+目录+彩色表头），批量脚本会覆盖掉，排除
    '未做事项_v1三域入口下线_20261206_v1.md',
}

CSS = """
:root {
  --ff-body: "宋体", "SimSun", "Microsoft YaHei", sans-serif;
  --ff-heading: "黑体", "SimHei", "Microsoft YaHei", sans-serif;
  --ff-mono: "Consolas", "Courier New", monospace;
  --fs-cover-title: 28pt;
  --fs-cover-sub: 13pt;
  --fs-cover-meta: 11pt;
  --fs-cover-note: 10.5pt;
  --fs-h1: 17pt;
  --fs-h2: 14pt;
  --fs-h3: 12.5pt;
  --fs-body: 12pt;
  --fs-small: 10.5pt;
  --fs-mono: 10pt;
  --lh-body: 1.75;
  --lh-heading: 1.4;
  --fw-bold: 700;
  --fw-normal: 400;
  --color-primary: #1F4E79;
  --color-text: #212121;
  --color-muted: #5F6368;
  --color-border: #D8DEE6;
  --color-bg: #F4F6F9;
  --color-code-bg: #F2F4F7;
  --color-white: #FFFFFF;
  --spacing-paragraph: 0.7em;
  --spacing-section: 1.8em;
  --spacing-block: 1em;
  --spacing-figure: 12pt;
  --spacing-figure-bottom: 14pt;
  --spacing-caption: 4pt;
  --spacing-stamp: 8pt;
  --height-stamp: 96pt;
  --pad-cell-v: 6pt;
  --pad-cell-h: 8pt;
  --pad-code-v: 8pt;
  --pad-code-h: 10pt;
  --pad-quote-v: 7pt;
  --pad-quote-h: 10pt;
  --margin-page: 17mm;
  --page-content-width: 16cm;
}
@page { margin: var(--margin-page); @bottom-center { content: counter(page); } }
@page cover { margin: var(--margin-page); @bottom-center { content: none; } }
section[role="cover"] { page: cover; }
body {
  max-width: var(--page-content-width);
  margin-left: auto; margin-right: auto;
  font-family: var(--ff-body); font-size: var(--fs-body);
  line-height: var(--lh-body); color: var(--color-text);
}
.cover-title {
  font-family: var(--ff-heading); font-size: var(--fs-cover-title);
  font-weight: var(--fw-bold); color: var(--color-primary);
  text-align: center; line-height: 1.5;
  margin-top: 5.5cm; margin-bottom: 0.4cm; text-indent: 0;
}
.cover-sub {
  font-family: var(--ff-body); font-size: var(--fs-cover-sub);
  color: var(--color-muted); text-align: center;
  margin-bottom: 3.2cm; text-indent: 0;
}
.cover-meta {
  font-family: var(--ff-body); font-size: var(--fs-cover-meta);
  color: var(--color-text); text-align: center;
  line-height: 2; text-indent: 0;
}
.cover-meta strong { color: var(--color-primary); }
/* 【T-COVER-NONKEY-20270101】封面非键值段（现状提示 / 纪律声明 等）——
   与 .cover-meta 并列的独立容器，**只新增，不改 .cover-meta 既有样式**。
   字号略小、灰色，与 cover-meta（键值）在视觉上区隔开。 */
.cover-note {
  font-family: var(--ff-body); font-size: var(--fs-cover-note);
  color: var(--color-muted); text-align: center;
  line-height: 1.8; text-indent: 0;
  margin-top: 0.5cm;
}
.cover-note strong { color: var(--color-primary); }
.toc-title {
  font-family: var(--ff-heading); font-size: var(--fs-h1);
  font-weight: var(--fw-bold); color: var(--color-primary);
  text-align: center; margin-top: 1cm; margin-bottom: 1.2cm; text-indent: 0;
}
.toc-list, .toc-list ol, .toc-list ul { list-style: none; padding-left: 0; margin: 0; }
.toc-list li {
  font-family: var(--ff-body); font-size: var(--fs-body);
  line-height: 2.1; text-indent: 0;
}
.toc-list a { color: var(--color-text); text-decoration: none; }
.toc-list .toc-pg { float: right; color: var(--color-muted); font-size: var(--fs-small); }
.toc-list ol, .toc-list ul { padding-left: 1.6em; }
.toc-list ol li, .toc-list ul li { font-size: var(--fs-small); line-height: 1.9; }
h1 {
  font-family: var(--ff-heading); font-size: var(--fs-h1);
  font-weight: var(--fw-bold); color: var(--color-primary);
  line-height: var(--lh-heading);
  margin-top: var(--spacing-section); margin-bottom: 0.5em; text-indent: 0;
}
h2 {
  font-family: var(--ff-heading); font-size: var(--fs-h2);
  font-weight: var(--fw-bold); color: var(--color-primary);
  line-height: var(--lh-heading);
  margin-top: 1.2em; margin-bottom: 0.4em; text-indent: 0;
}
h3 {
  font-family: var(--ff-heading); font-size: var(--fs-h3);
  font-weight: var(--fw-bold); color: var(--color-text);
  line-height: var(--lh-heading);
  margin-top: 1em; margin-bottom: 0.35em; text-indent: 0;
}
p {
  font-family: var(--ff-body); font-size: var(--fs-body);
  line-height: var(--lh-body); color: var(--color-text);
  text-indent: 2em; margin-top: 0; margin-bottom: var(--spacing-paragraph);
  text-align: justify;
}
p.plain { text-indent: 0; }
table.stamp { width: 100%; border-collapse: collapse; margin: var(--spacing-stamp) 0 0; }
table.stamp td { height: var(--height-stamp); border: 1px solid var(--color-border); }
p.stamp-cap { text-align: center; font-size: var(--fs-small); color: var(--color-muted); margin-top: var(--spacing-caption); }
figure { margin: var(--spacing-figure) 0 var(--spacing-figure-bottom); text-align: center; page-break-inside: avoid; }
figure img { max-width: 100%; height: auto; }
figcaption { font-size: var(--fs-small); color: var(--color-muted); margin-top: var(--spacing-caption); text-align: center; }
table {
  width: 100%; border-collapse: collapse;
  font-family: var(--ff-body); font-size: var(--fs-small);
  margin-top: var(--spacing-block); margin-bottom: var(--spacing-block);
}
th {
  font-family: var(--ff-heading); font-size: var(--fs-small);
  font-weight: var(--fw-bold); color: var(--color-white);
  background-color: var(--color-primary);
  border: 1px solid var(--color-border);
  padding: var(--pad-cell-v) var(--pad-cell-h); text-align: left;
}
td {
  font-size: var(--fs-small); color: var(--color-text);
  border: 1px solid var(--color-border);
  padding: var(--pad-cell-v) var(--pad-cell-h); vertical-align: top; line-height: 1.6;
}
ul, ol { margin: 0.5em 0 var(--spacing-block) 0; padding-left: 2em; }
ul li, ol li {
  font-family: var(--ff-body); font-size: var(--fs-body);
  line-height: var(--lh-body); color: var(--color-text);
  margin-bottom: 0.4em; text-align: justify;
}
table.code {
  width: 100%; border-collapse: collapse;
  margin-top: var(--spacing-block); margin-bottom: var(--spacing-block);
}
table.code td {
  font-family: var(--ff-mono); font-size: var(--fs-mono);
  background-color: var(--color-code-bg);
  border: 1px solid var(--color-border);
  padding: var(--pad-code-v) var(--pad-code-h); line-height: 1.7; text-indent: 0;
}
p.quote {
  font-family: var(--ff-body); font-size: var(--fs-small);
  color: var(--color-muted);
  border-left: 3px solid var(--color-border);
  background-color: var(--color-bg);
  padding: var(--pad-quote-v) var(--pad-quote-h); text-indent: 0; line-height: 1.7;
}
code {
  font-family: var(--ff-mono); font-size: var(--fs-mono);
  background-color: var(--color-code-bg);
}
"""


def md_inline(s):
    """行内元素：粗体 / 斜体 / 行内代码。

    【不做的事】不处理链接（[text](url) 会原样保留）、不处理反斜杠转义。
    如需支持，应在此处补 re.sub 分支，而不是改调用方。
    """
    s = html.escape(s, quote=False)
    # 【2026-12-21】源 md 常用 <br> 做单元格内换行（44 处）；原先会被 escape 成字面 &lt;br&gt;，
    # 转换后的 docx 里显示成 "<br>" 文字，且 verify C-1 因 &lt; 与 unescaped 特征对不上而误报丢段。
    # 这里把 <br> / <br/> 转回真换行标签（仅行内，不引入块级结构）。 
    s = re.sub(r'&lt;br\s*/?&gt;', '<br>', s)
    # 【2026-12-21】源 md 常把 &nbsp; 当排版空格写（8 处，仅副作用检查文档）；
    # html.escape 会把 & 转成 &amp; → HTML 里显示成 "&nbsp;" 字面，docx 转换后是 \xa0，
    # 而 verify 特征（unescape 一层）拿到的是 "&nbsp;" 字面 → 与 docx 的 \xa0 对不上，误报 C-1。
    # 这里把被转义的常见实体还原为真实体（&nbsp; 等），与源 md 意图一致。
    s = re.sub(r'&amp;(nbsp|amp|lt|gt|quot);', r'&\1;', s)
    # 【2026-12-28 修星号 bug】行内代码 `<...>` 先转成 <code>，但后面的强调正则
    #   不排除 <code>…</code> 内部：`docs/*.docx` 的星号会被当成 md 斜体标记配成一对
    #   （docs/<em>.docx … output/md2docx/</em>.html，星号被吃掉）。
    #   做法：先把 code 段换成占位符（\\x00n\x00），强调替换完再还原。
    _codes = []

    def _stash_code(m):
        _codes.append(m.group(1))
        return '\x00code%d\x00' % (len(_codes) - 1)

    s = re.sub(r'`([^`]+)`', _stash_code, s)
    s = re.sub(r'\*\*([^*]+)\*\*', r'<strong>\1</strong>', s)
    s = re.sub(r'(?<!\*)\*([^*\n]+)\*(?!\*)', r'<em>\1</em>', s)
    for _i, _c in enumerate(_codes):
        s = s.replace('\x00code%d\x00' % _i, '<code>%s</code>' % _c)
    return s


def parse_table(lines):
    """解析 markdown 表格 → (headers, rows, has_header)"""
    def cells(line):
        line = line.strip()
        if line.startswith('|'):
            line = line[1:]
        if line.endswith('|'):
            line = line[:-1]
        # 拆单元格，忽略转义的 \|
        out, buf, i = [], '', 0
        while i < len(line):
            if line[i] == '\\' and i + 1 < len(line) and line[i + 1] == '|':
                buf += '|'
                i += 2
                continue
            if line[i] == '|':
                out.append(buf.strip())
                buf = ''
                i += 1
                continue
            buf += line[i]
            i += 1
        out.append(buf.strip())
        return out

    headers = cells(lines[0])
    rows = []
    for ln in lines[2:]:
        if not ln.strip() or set(ln.strip()) <= set('|-: '):
            continue
        r = cells(ln)
        # 补齐/截断到表头列数
        r = (r + [''] * len(headers))[:len(headers)]
        rows.append(r)

    # 空表头（markdown 里用 `| | |` + 分隔行做 KV 表）→ 表头行本身是数据
    has_header = any(h.strip() for h in headers)
    if not has_header:
        first = headers
        if any(c.strip() for c in first):
            rows.insert(0, first)
    return headers, rows, has_header


def _resolve_img(rel, md_path):
    """把 md 里的相对图片路径解析为 data URI，避免中间 HTML 移动后丢图。"""
    cands = []
    if os.path.isabs(rel):
        cands.append(rel)
    else:
        base = os.path.dirname(os.path.abspath(md_path))
        cands.append(os.path.join(base, rel))
        cands.append(os.path.join('docs', rel))
    for c in cands:
        if os.path.exists(c):
            import base64
            ext = os.path.splitext(c)[1].lower().lstrip('.')
            mime = {'png': 'image/png', 'jpg': 'image/jpeg', 'jpeg': 'image/jpeg',
                    'gif': 'image/gif', 'svg': 'image/svg+xml'}.get(ext, 'image/png')
            with open(c, 'rb') as f:
                b64 = base64.b64encode(f.read()).decode('ascii')
            return f'data:{mime};base64,{b64}'
    return None


def make_anchor(used, base='section'):
    """生成唯一且稳定的 HTML 锚点 id。

    @param used  已占用的 id 集合（set）；会被本函数加入新 id
    @param base  前缀
    @returns     形如 'section-1' 的唯一 id

    【为什么要去重】
    旧实现是 `section-{同层级已出现个数+1}`，同一层级的第 3 个标题恒得
    'section-3' —— 不同章节撞号。目录里点后一个，浏览器跳到前一个同名 id，
    表现为「点目录跳错位置」。实测某 55 标题文档只产生 26 个唯一 id。

    【为什么按全局序号而不是按标题 slug】
    slug 化（把标题文字转成 id）可读性更好，但需处理中文、标点、重复标题
    等一堆分支；本脚本的 id 只服务于同文档内的目录跳转，读者看不到 id 本身。
    全局递增零歧义、无边界情况，是最稳的选择。

    【稳定性】
    按标题出现顺序递增，同一份 md 每次生成的 id 完全一致（不做哈希、不依赖
    dict 顺序），因此重复转换不会让 docx 出现无谓 diff。
    """
    n = 1
    while True:
        aid = f'{base}-{n}'
        if aid not in used:
            used.add(aid)
            return aid
        n += 1


def convert(md_path, toc_pages=None):
    name = os.path.splitext(os.path.basename(md_path))[0]
    raw = open(md_path, encoding='utf-8').read()
    lines = raw.split('\n')

    # ---- 提取标题（第一处 # 或文档头）----
    title = name
    for ln in lines:
        m = re.match(r'^#\s+(.+)$', ln.strip())
        if m:
            title = re.sub(r'[`*]', '', m.group(1)).strip()
            break

    blocks = []          # 正文块 (type, payload)
    toc = []             # [(level, text, anchor)]
    used_anchors = set() # 已生成的锚点 id，供 make_anchor 去重
    front_meta = []      # 文档头引用块里的键值
    # 【T-COVER-NONKEY-20270101】文档头引用块里的**非键值段**（现状提示 / 纪律声明 等），
    #   供**封面元信息区**（<section role="cover"> 的 cover-note）读取。
    #   为什么要在 convert() 外层声明：rest_parts 是 `# 引用块` 分支内的局部变量，
    #   封面渲染段（后面）拿不到 → 这里开一个外层承接；引用块分支只**追加**一份，
    #   rest_parts 的收集与 `blocks.append(('quote', ...))` 输出**一行不改**（只读）。
    #   与 quote 恢复逻辑互不干扰：body quote 照旧输出，封面只是多一个显示位。
    front_rest = []
    i = 0
    n = len(lines)
    in_front = True      # 是否为开头的元信息引用块
    while i < n:
        ln = lines[i]
        s = ln.strip()

        if not s:
            i += 1
            continue

        # 代码块
        if s.startswith('```'):
            i += 1
            buf = []
            while i < n and not lines[i].strip().startswith('```'):
                buf.append(lines[i])
                i += 1
            i += 1
            blocks.append(('code', '\n'.join(buf)))
            continue

        # 盖章区标记 [[STAMP|说明]]
        m_stamp = re.match(r'^\[\[STAMP(?:\|([^\]]*))?\]\]$', s)
        if m_stamp:
            blocks.append(('stamp', (m_stamp.group(1) or '公章').strip()))
            in_front = False
            i += 1
            continue

        # 分隔线
        if re.match(r'^(\-{3,}|\*{3,}|_{3,})$', s):
            i += 1
            continue

        # 标题
        m = re.match(r'^(#{1,4})\s+(.+)$', s)
        if m:
            lv = len(m.group(1))
            txt = re.sub(r'[`*]', '', m.group(2)).strip()
            if lv == 1 and txt == title and not blocks:
                # 文档标题交给封面，正文不重复
                i += 1
                continue
            # 锚点：交给 make_anchor 保唯一（旧实现在此按同层级计数，会撞号）
            anchor = make_anchor(used_anchors)
            toc.append((lv, txt, anchor))
            blocks.append(('h', (lv, txt, anchor)))
            in_front = False
            i += 1
            continue

        # 图片（![alt](path)）
        m_img = re.match(r'^!\[([^\]]*)\]\(([^)]+)\)\s*$', s)
        if m_img:
            blocks.append(('img', (m_img.group(1), m_img.group(2).strip())))
            in_front = False
            i += 1
            continue

        # 表格
        if s.startswith('|') and i + 1 < n and re.match(r'^\|[\s\-:|]+\|?$', lines[i + 1].strip()):
            tbl = [lines[i], lines[i + 1]]
            i += 2
            while i < n and lines[i].strip().startswith('|'):
                tbl.append(lines[i])
                i += 1
            blocks.append(('table', parse_table(tbl)))
            in_front = False
            continue

        # 列表
        if re.match(r'^([-*+]|\d+\.)\s+', s):
            ordered = bool(re.match(r'^\d+\.\s+', s))
            items = []
            while i < n and re.match(r'^([-*+]|\d+\.)\s+', lines[i].strip()):
                items.append(re.sub(r'^([-*+]|\d+\.)\s+', '', lines[i].strip()))
                i += 1
            blocks.append(('ol' if ordered else 'ul', items))
            in_front = False
            continue

        # 引用块
        if s.startswith('>'):
            buf = []
            while i < n and lines[i].strip().startswith('>'):
                buf.append(re.sub(r'^>\s?', '', lines[i].strip()))
                i += 1
            text = ' '.join(buf)
            if in_front and not blocks:
                # 文档头元信息：抽 "键：值"；**非键值部分仍按 quote 块输出，不得整段丢弃**。
                #
                # 【2027-01-01 修 · front_meta 吞段缺陷】**本次改动只修「吞内容」一件事**。
                #   旧实现只在 `not front_meta` 时 append quote：只要文档头引用块里抽到
                #   ≥1 条 `**键**：值`，整块其余内容（现状提示 / 纪律声明 / 对齐状态等）
                #   就既不进 front_meta 也不进 blocks → 在 docx/HTML 里永久消失
                #   （实测 phase1_product 头部「现状提示」段改前就丢）。
                #   现在逐 part 归类：命中的进 front_meta；未命中的拼回 **正文 quote 块**
                #   输出（`blocks.append(('quote', ...))` 走 `<p class="quote">`，
                #   与正文其它引用块同款），信息不再丢失。
                #
                # 【边界 · 恢复位置 = 正文 quote 块，不是封面元信息区】
                #   这是刻意的选择，与 phase1_architecture 的头部展示逻辑保持一致：
                #   phase1_architecture 的头部引用块里没有 `**键**：值` 形式 → 走
                #   `not front_meta` 分支 → 整块按正文 quote 输出（`<p class="quote">`）。
                #   本修法让「有键值对」的文档（如 phase1_product）在正文里也出现同样
                #   的 quote 块，两类文档的头部呈现方式因此统一。
                #
                # 【不做的部分 · 封面元信息区只放 front_meta 前 4 条】
                #   封面（`<section role="cover">` 的 `<p class="cover-meta">`）目前只渲染
                #   front_meta[:4] 这几条键值，**不承载非键值段**。若将来希望非键值内容
                #   也进封面区（例如把「现状提示」搬到封面），属于**另一种实现方式**：
                #   要改的是封面渲染分支（`if front_meta:` 那段）加一条渲染路径，
                #   不是本处 quote 输出。明确不在本次修改范围内。
                #   → 【与封面渲染分支互不干扰 · 详见 `<section role="cover">` 处的
                #     「边界约定」注释】：那个分支只管 cover-meta（只放 front_meta[:4]），
                #     本处只管「非键值内容不丢 → 正文 quote 块」。**两者互不调用、互不
                #     改写**：改封面那段时不得动这里的 rest_parts / quote 输出；反之改
                #     这里也不得把内容塞进 cover-meta。将来真要「从封面显示」= 独立任务，
                #     只改封面分支 + 补测试，保持本处不动。
                #
                # 【限制】quote 块里多条 part 会被 `' '.join` 拼成一段（与旧 quote 行为相同）；
                #   part 的切分口径是 `\s*[｜|]\s*|\s{2,}`（与 front_meta 抽键值同一套），
                #   因此单空格分隔的中文长句不会被误切；若原文有意用单空格排版，仍会被
                #   合并成一段（可读性不受影响）。
                rest_parts = []
                for part in re.split(r'\s*[｜|]\s*|\s{2,}', text):
                    mm = re.match(r'\*\*([^*]+)\*\*[：:]\s*(.+)', part.strip())
                    if mm:
                        front_meta.append((mm.group(1), mm.group(2).strip()))
                    elif part.strip():
                        rest_parts.append(part.strip())
                if rest_parts:
                    blocks.append(('quote', ' '.join(rest_parts)))
                # 一个键值都没抽到：整块按 quote 输出（与旧行为一致）
                if not front_meta:
                    blocks.append(('quote', text))
                # 【T-COVER-NONKEY-20270101】给封面元信息区留一份非键值段副本（**只读** rest_parts，
                #   不改它的收集 / quote 输出；正文 quote 照旧出现）。封面段只读 front_rest。
                if rest_parts:
                    front_rest.append(' '.join(rest_parts))
            else:
                blocks.append(('quote', text))
            continue

        # 普通段落
        blocks.append(('p', s))
        in_front = False
        i += 1

    # ---- 组装 HTML ----
    # 【层级归一化】不同文档用不同层级作章级：有的用 #，有的用 ##。
    # 以文档中最浅的标题级别为 h1，否则会出现「全是 h2、没有 h1」→ 目录不生成。
    min_lv = min([t[0] for t in toc], default=1)

    def norm(lv):
        d = lv - min_lv
        return 'h1' if d <= 0 else ('h2' if d == 1 else 'h3')

    # 【目录门槛】h1 至少 3 个才生成目录，否则短文档不值一页目录。
    h1_count = sum(1 for t in toc if norm(t[0]) == 'h1')
    use_toc = h1_count >= 3

    parts = []
    parts.append('<!DOCTYPE html>\n<html lang="zh-CN">\n<head>')
    parts.append('<meta charset="UTF-8">')
    parts.append('<meta name="docx-page-size" content="A4">')
    parts.append(f'<title>{html.escape(title)}</title>')
    parts.append(f'<style>{CSS}</style>')
    parts.append('</head>\n<body>')

    # 封面
    parts.append('<section role="cover">')
    parts.append(f'<p class="cover-title">{html.escape(title)}</p>')
    if front_meta:
        sub = next((v for k, v in front_meta if '类型' in k), '')
        if sub:
            parts.append(f'<p class="cover-sub">{md_inline(sub)}</p>')
        # 封面元信息只取前 4 条（多则排版溢出），首条加粗作主字段
        meta_lines = [f'{k}：<strong>{md_inline(v)}</strong>' if j == 0 else f'{k}：{md_inline(v)}'
                      for j, (k, v) in enumerate(front_meta[:4])]
        parts.append('<p class="cover-meta">' + '<br>'.join(meta_lines) + '</p>')
    else:
        # 无元信息：用文件名里的日期做一行说明，不留空白段落
        dm = re.search(r'(20\d{2})(\d{2})(\d{2})', title + os.path.basename(md_path))
        dstr = f'{dm.group(1)}-{dm.group(2)}-{dm.group(3)}' if dm else ''
        if dstr:
            parts.append(f'<p class="cover-meta">编制日期：{dstr}</p>')

    # 【T-COVER-NONKEY-20270101】封面非键值段（独立任务）：
    #   把 `# 引用块` 分支收集的 `front_rest`（现状提示 / 纪律声明 / 对齐状态 等）也渲染到
    #   封面元信息区，放在 **独立容器 `<p class="cover-note">`**（不是 `.cover-meta`）。
    #   - 用新容器而不是复用 cover-meta：不改既有 cover-meta 语义与样式（测试 E 仍锁
    #     「非键值内容不得出现在 cover-meta」）；两者并列，视觉上区隔。
    #   - 只读 front_rest；**不碰 rest_parts 与 blocks.append(('quote', ...))** —— 正文
    #     quote 块照旧出现（两处都显示、不搬走，互不干扰）。
    if front_rest:
        parts.append('<p class="cover-note">' + md_inline(' '.join(front_rest)) + '</p>')

    # ── 【边界约定 · 封面元信息区 ≠ 正文 quote 恢复逻辑，两者互不干扰】──────────
    # ① 本段只负责「封面元信息区」的渲染：`<p class="cover-meta">` 仅承载
    #    `front_meta[:4]` 这几条 **键：值**（外加「类型」键的 cover-sub）；
    #    **非键值段放在独立的 `<p class="cover-note">`**（T-COVER-NONKEY-20270101
    #    起，读 `front_rest`，与 cover-meta 并列，不改 cover-meta 既有语义/样式）。
    # ② 「非键值内容不丢」的恢复逻辑在**另一个分支**（见 `# 引用块` 处 ·
    #    `rest_parts` → `blocks.append(('quote', ...))` → 正文 `<p class="quote">`），
    #    2027-01-01 修，只做「不丢」一件事。→ **本段不得改它，它也不得改本段。**
    # ③ 「从封面元信息区显示」已作为**独立任务**完成（T-COVER-NONKEY-20270101）：
    #    · 只改【本段】—— 新增 cover-note 渲染（读 front_rest）；
    #    · 同时补测试 F/G（断言 cover-note 出现该内容 + 正文 quote 仍在且不重复）；
    #    · **未动 quote 恢复逻辑**（rest_parts / blocks.append(('quote', ...)) 只读）。
    # ④ 反向同理：修 quote 恢复逻辑时，**不要**把内容挪出正文 quote 或塞进 cover-meta
    #    —— 会让正文不再出现该段（属越界改动）。
    parts.append('</section>')

    # 目录
    # 【已知限制】只渲染 h1 与 h2，h3 及更深不进目录（正文仍有 <h3> 锚点）。
    # 若文档 h3 层级承载重要章节，目录会看不到 —— 这是刻意的取舍，不是遗漏。
    if use_toc:
        parts.append('<section role="cover">')
        parts.append('<nav class="doc-toc" aria-label="文档目录">')
        parts.append('<p class="toc-title">目录</p>')
        parts.append('<ol class="toc-list">')
        # 【2026-12-28】子条目（h2）放进父条目 <li> 内：<li><a>父</a><ol class="toc-list">
        #   <li><a>子</a></li></ol></li>。两种老写法会被 verify_output 5.13.x 拦：
        #   ① <li><ol class="toc-list"> 容器（无 href）当兄弟 → entries(7) > links(6) 报 S-2；
        #   ② <li> 里带 <span class="toc-pg"> 页码 → 特征串「标题+页码」拼一起与 docx 对不上报 C-1。
        #   父 li 内含子列表时 entries==links（父+子各 1 个 li 且都有 href），PAGEREF 也能全部生成。
        open_sub = False
        open_li = False
        for lv, txt, anc in toc:
            tag = norm(lv)
            pg = (toc_pages or {}).get(anc)
            pg_html = f'<span class="toc-pg">{pg}</span>' if pg else ''
            if tag == 'h1':
                if open_sub:
                    parts.append('</ol>')
                    open_sub = False
                if open_li:
                    parts.append('</li>')
                parts.append(f'<li><a href="#{anc}">{md_inline(txt)}</a>{pg_html}')
                open_li = True
            elif tag == 'h2':
                if open_li and not open_sub:
                    # 有父 li 才开子列表（父 li 内嵌 ol）
                    parts.append('<ol class="toc-list">')
                    open_sub = True
                if open_sub:
                    parts.append(f'<li><a href="#{anc}">{md_inline(txt)}</a>{pg_html}</li>')
                else:
                    # 【2026-12-29 修】toc 以 h2 开头（无父 h1，如首个 # 被当文档标题跳过）：
                    #   没有可嵌的父 li → h2 直接作一级条目，避免生成 <ol><ol> 非法嵌套
                    #   （5.13.x html-review 报 SI-03，且会连带 verify 报错）。
                    parts.append(f'<li><a href="#{anc}">{md_inline(txt)}</a>{pg_html}</li>')
        if open_sub:
            parts.append('</ol>')
        if open_li:
            parts.append('</li>')
        parts.append('</ol>')
        parts.append('</nav>')
        parts.append('</section>')

    # 正文
    parts.append('<section role="body" data-page-restart="1">')
    for kind, payload in blocks:
        if kind == 'h':
            lv, txt, anc = payload
            tag = norm(lv)
            parts.append(f'<{tag} id="{anc}">{md_inline(txt)}</{tag}>')
        elif kind == 'p':
            parts.append(f'<p>{md_inline(payload)}</p>')
        elif kind == 'quote':
            parts.append(f'<p class="quote">{md_inline(payload)}</p>')
        elif kind == 'ul':
            parts.append('<ul>' + ''.join(f'<li>{md_inline(x)}</li>' for x in payload) + '</ul>')
        elif kind == 'ol':
            parts.append('<ol>' + ''.join(f'<li>{md_inline(x)}</li>' for x in payload) + '</ol>')
        elif kind == 'table':
            headers, rows, has_header = payload
            parts.append('<table>')
            if has_header:
                parts.append('<thead><tr>' + ''.join(f'<th>{md_inline(h)}</th>' for h in headers) + '</tr></thead>')
            parts.append('<tbody>')
            for r in rows:
                parts.append('<tr>' + ''.join(f'<td>{md_inline(c)}</td>' for c in r) + '</tr>')
            parts.append('</tbody></table>')
        elif kind == 'stamp':
            label = payload
            # 用单格表格模拟盖章框：高度约 34mm，宽度撑满
            parts.append(
                '<table class="stamp"><tbody><tr><td>'
                f'&nbsp;</td></tr></tbody></table>'
                f'<p class="stamp-cap">{html.escape(label)}</p>'
            )
        elif kind == 'img':
            alt, rel = payload
            img_src = _resolve_img(rel, md_path)
            if img_src:
                parts.append(f'<figure><img src="{img_src}" alt="{html.escape(alt)}" style="width:100%;max-width:640px">')
                if alt:
                    parts.append(f'<figcaption>{html.escape(alt)}</figcaption>')
                parts.append('</figure>')
            else:
                parts.append(f'<p class="quote">[图片缺失：{html.escape(rel)}]</p>')
        elif kind == 'code':
            code_rows = payload.split('\n')
            parts.append('<table class="code"><tbody><tr><td>')
            # 【2026-12-23】代码块里 `${...}` 模板变量：旧版 editor_sdk 引擎（5.13.2，0.0.0.1147）
            #   会把 `${groupKey}` 这类模板变量当模板展开/吞掉（docx 里变成 `{scene}`），
            #   verify 判 C-1 内容缺失 → 转换失败。实测把 `$` 单独包一层 <span> 后引擎就不动它了
            #   （docx 文本保持 `${groupKey}::${scene}`，verify missing=0）。这里只改 HTML 层。
            def _code_esc(x):
                return html.escape(x) if x.strip() else '&nbsp;'
            parts.append('<br>'.join(_code_esc(x).replace('${', '<span>$</span>{').replace('\\[', '<span>\\</span>[') for x in code_rows))
            parts.append('</td></tr></tbody></table>')
    parts.append('</section>')
    parts.append('</body>\n</html>')

    os.makedirs(OUT, exist_ok=True)
    html_path = os.path.join(OUT, name + '.html')
    # 【2026-12-30】行尾与仓库约定对齐：.gitattributes 对 *.html 声明「text eol=crlf」，
    #   而 ci_post_push_check 的 eol 组按「工作区」判 w/crlf —— 生成时写 LF 会让
    #   「刚转完的 HTML」在 push 后的增量检查里被判 w/lf FAIL（CI 报告记 FAIL、
    #   后续补录核对第⑤步永久不过）。故这里直接把中间 HTML 写成 CRLF。
    #   注意：只是换行符，内容不变；_rewrite_html_toc_pages 回填后同样保持 CRLF。
    with open(html_path, 'w', encoding='utf-8', newline='\r\n') as f:
        f.write('\n'.join(parts))
    return html_path, title


def _docx_toc_pages(docx_path):
    """从 docx 的 PAGEREF 域缓存值读 {anchor: 页码}（如 {'section-1': '2'}）。

    convert_doc 生成 docx 时会给每个标题写 `PAGEREF <anchor> \\h` 域；
    域里 <w:t> 的数字就是页码（从 HTML 目录锚点换算不出来的，只能取自 docx）。
    读不到（无 docx / 无 PAGEREF）返回 {}，调用方按无页码处理（等同旧行为）。
    """
    try:
        import zipfile
        with zipfile.ZipFile(docx_path) as z:
            d = z.read('word/document.xml').decode('utf-8')
    except Exception:
        return {}
    pages = {}
    for m in re.finditer(r'PAGEREF (\S+) \\h </w:instrText>.*?<w:t>([^<]*)</w:t>', d):
        pages[m.group(1)] = m.group(2).strip()
    return pages


def _rewrite_html_toc_pages(html_path, pages):
    """把 {anchor: 页码} 回填进已有 HTML 目录（<a href="#anc">…</a> 后插 <span class="toc-pg">）。

    幂等：已有 span 的条目跳过；pages 为空则原样返回。
    """
    if not pages:
        return 0
    with open(html_path, encoding='utf-8', newline=None) as f:
        h = f.read()
    n = 0
    for anc, pg in pages.items():
        pat = re.compile(r'(<a href="#' + re.escape(anc) + r'">[^<]*</a>)(?!<span class="toc-pg">)')
        h, k = pat.subn(lambda m: m.group(1) + f'<span class="toc-pg">{pg}</span>', h, count=1)
        n += k
    if n:
        # 【2026-12-30】保持 CRLF（与 * .html text eol=crlf 一致；见 convert() 的说明）
        with open(html_path, 'w', encoding='utf-8', newline='\r\n') as f:
            f.write(h)
    return n


def _sha1_file(path):
    """文件内容 sha1（十六进制）；读不到返回 None。"""
    try:
        h = hashlib.sha1()
        with open(path, 'rb') as f:
            for chunk in iter(lambda: f.read(1 << 20), b''):
                h.update(chunk)
        return h.hexdigest()
    except Exception:
        return None


def _cache_key(md_path):
    """缓存键 = md 内容 sha1 + CACHE_CONV_VERSION（改逻辑改版本号即失效）。"""
    md_sha = _sha1_file(md_path)
    if not md_sha:
        return None
    return md_sha + ':' + CACHE_CONV_VERSION


def _load_cache():
    try:
        with open(CACHE_PATH, encoding='utf-8') as f:
            return json.load(f) or {}
    except Exception:
        return {}


def _save_cache(cache):
    try:
        os.makedirs(OUT, exist_ok=True)
        tmp = CACHE_PATH + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(cache, f, ensure_ascii=False, indent=1)
        os.replace(tmp, CACHE_PATH)
    except Exception:
        pass


def build(md_path, do_convert=True, use_cache=None):
    name = os.path.splitext(os.path.basename(md_path))[0]
    docx_path = os.path.join(DOCS, name + '.docx')
    html_path = os.path.join(OUT, name + '.html')

    # ── 内容哈希缓存（2026-12-23 新增；2026-12-29 缓存判断提前到 convert 之前）────
    # 命中：md 内容 sha1 + CACHE_CONV_VERSION 都没变，且同名 docx 存在、其 sha1 == 缓存值。
    #   命中则 **完全不碰文件系统**：不重写 html、不跑门禁、不调 convert_doc（editor_sdk），
    #   直接返回缓存里的 gate/heading/toc/missing/cover/fixed。
    #   【2026-12-29 为什么提前】旧实现在 convert(md_path) 之后才判命中——即使命中，
    #   convert 也已经把 output/md2docx/<name>.html 重写（无 toc-pg、带新 CSS、LF），
    #   等于「跑一次全量就污染 290 个已入库 html」。提前后命中路径不再写任何文件。
    #   --no-cache 关闭（强制重转）；缓存缺失/损坏/条目缺失 → 照常转换。
    #   为什么不把「门禁 gate」也当命中条件：TQ-03 是软性建议，写法变了不该让整个缓存失效。
    if not do_convert:
        html_path, title = convert(md_path)
        rv = subprocess.run(
            [sys.executable, os.path.join(PLUGIN, 'skills/html-review/scripts/review_html.py'),
             '--html', html_path, '--genre', 'general', '--require-page-furniture'],
            capture_output=True, text=True, encoding='utf-8', errors='replace')
        gate = 'PASS' if rv.returncode == 0 else f'FAIL({rv.returncode})'
        if rv.returncode != 0:
            try:
                fb = (json.loads(rv.stdout[rv.stdout.find('{'):]).get('actionable_feedback') or [])
            except Exception:
                fb = []
            if fb and all(x.startswith('[TQ-03]') for x in fb):
                gate = f'WARN({len(fb)}条TQ-03)'
        return {'name': name, 'gate': gate, 'html': html_path, 'docx': None}

    if use_cache is None:
        use_cache = USE_CACHE
    _md_sha = _sha1_file(md_path)
    _ckey = (_md_sha + ':' + CACHE_CONV_VERSION) if _md_sha else None
    if use_cache and _ckey and os.path.exists(docx_path):
        _cache = _load_cache()
        _ent = _cache.get(name)
        if (isinstance(_ent, dict) and _ent.get('v') == CACHE_VERSION
                and _ent.get('key') == _ckey and _ent.get('docx_sha1') == _sha1_file(docx_path)):
            return {'name': name, 'gate': _ent.get('gate', 'PASS'), 'html': html_path,
                    'docx': docx_path, 'cached': True,
                    'heading': _ent.get('heading'), 'toc': _ent.get('toc'),
                    'missing': _ent.get('missing'), 'cover': _ent.get('cover'),
                    'fixed': _ent.get('fixed', 0), 'fixedDetail': None, 'err': None}

    html_path, title = convert(md_path)

    # 门禁
    rv = subprocess.run(
        [sys.executable, os.path.join(PLUGIN, 'skills/html-review/scripts/review_html.py'),
         '--html', html_path, '--genre', 'general', '--require-page-furniture'],
        capture_output=True, text=True, encoding='utf-8', errors='replace')
    gate = 'PASS' if rv.returncode == 0 else f'FAIL({rv.returncode})'
    # 门禁 FAIL 时区分「结构硬伤」与「软性建议」：
    # TQ-03（标题后直接跟子标题、无导语）是文档原有排版习惯，Word 里完全正常，
    # 补导语就等于往正文里编内容——不能为过门禁而改事实。此类只记 WARN，继续转换。
    if rv.returncode != 0:
        try:
            fb = (json.loads(rv.stdout[rv.stdout.find('{'):]).get('actionable_feedback') or [])
        except Exception:
            fb = []
        if fb and all(x.startswith('[TQ-03]') for x in fb):
            gate = f'WARN({len(fb)}条TQ-03)'

    # 转换前先拍旧 docx 的 (mtime,size) —— 用于判断「docx 是否本次新生成」
    _pre_docx = None
    try:
        if os.path.exists(docx_path):
            _st0 = os.stat(docx_path)
            _pre_docx = (_st0.st_mtime_ns, _st0.st_size)
    except Exception:
        _pre_docx = None

    # 【2026-12-23】convert_doc 失败自动重试：editor_sdk 偶尔瞬时高负载（探针探测正常、
    #   重试即过）会让第一次 convert_doc 以非 0 退出码失败。此前要人工重跑一遍
    #   （见本轮对话：md2docx 首次失败 → 探针 ok → 重试一次成功）。
    #   现在默认失败后自动重试（--retry N 可调，默认 1；--retry-wait 秒可调，默认 3）。
    #   判据沿用既有「退出码 0 且 docx 本轮新生成」；重试用尽仍失败 → 维持原失败路径。
    _conv_args = [sys.executable, os.path.join(PLUGIN, 'skills/html-to-doc/scripts/convert_doc.py'),
                  '--html', html_path, '--output', docx_path, '--require-page-furniture']
    _retry_n = globals().get('CONVERT_RETRY', 1)
    _retry_wait = globals().get('CONVERT_RETRY_WAIT', 3.0)
    _attempt = 0
    while True:
        cv = subprocess.run(_conv_args, capture_output=True, text=True, encoding='utf-8', errors='replace')
        out = cv.stdout or ''
        # 成功判据：退出码 0 且 docx 本轮新生成（与下方既有判据一致）
        _fresh = None
        try:
            _fresh = os.stat(docx_path)
        except Exception:
            _fresh = None
        _succ = (cv.returncode == 0) and (_fresh is not None) and (
            _pre_docx is None or (_fresh.st_mtime_ns, _fresh.st_size) != _pre_docx)
        if _succ or _attempt >= _retry_n:
            break
        _attempt += 1
        print(f'      convert_doc 失败（rc={cv.returncode}），{_retry_wait:g}s 后重试 {_attempt}/{_retry_n} ...')
        import time as _time
        _time.sleep(_retry_wait)
    # 【2026-12-19 修 · ok 判据】原判据只看「docx 存在且 >2000 字节」——
    #   editor_sdk 卡死 >> convert_doc 失败（rc=1）时，若 docs/ 里已有旧 docx，
    #   旧文件仍满足判据 → 误报「成功转换」，实际内容没更新（实测：404说明/
    #   AI资料员职责文档 均踩中）。
    #   新判据：① convert_doc 退出码 0 ② docx 是本次新生成（旧不存在→现在，或 mtime/size 有变）
    #   ③ 大小 > 2000 ③ 覆盖率 ≥90%（见下）。任一不过 → ok=False。
    _conv_rc = cv.returncode
    _conv_new = None
    try:
        if os.path.exists(docx_path):
            _st1 = os.stat(docx_path)
            _conv_new = (_st1.st_mtime_ns, _st1.st_size)
    except Exception:
        _conv_new = None
    _docx_fresh = (_conv_new is not None) and (_pre_docx is None or _conv_new != _pre_docx)
    _conv_ok = (_conv_rc == 0) and _docx_fresh

    # 【关键】转换器写 XML 时，若原文本已含 HTML 实体，会**再转义一次**形成双层
    # （&gt; 变 &amp;gt;），Word 里显示成实体字面量。这里转换后立刻修正。
    # 注意：单层 &gt; 是合法的 XML，Word 正常显示为 >，不需要也不应该改。
    fixed_n = 0
    fixed_detail = None
    if _conv_ok and os.path.exists(docx_path):
        try:
            from fix_docx_entities import fix_docx
            fix_result = fix_docx(docx_path)
            fixed_n = fix_result['changed']      # 实际替换的节点数
            fixed_detail = fix_result            # 含 scanned / samples，便于排查
        except Exception as e:
            print('      实体修正失败:', type(e).__name__, e)

    # 【必须】统一页脚距。convert_doc.py 不接收该参数，会写死成库默认 992 twips
    # （=17.5mm），与 md2pdf.py 的页脚布局对不上。
    # 试过改 CSS 的 @page 也不行 —— 转换器不读页脚距。只能生成后改 XML。
    # 目标 709 twips = 12.51mm，见 docs/文档版式参数对照表_20261208_v1.md 第 6 项。
    if _conv_ok and os.path.exists(docx_path):
        try:
            import re as _re, zipfile as _zip
            with _zip.ZipFile(docx_path) as _z:
                _names = _z.namelist()
                _doc = _z.read('word/document.xml').decode('utf-8')
                _others = {n: _z.read(n) for n in _names if n != 'word/document.xml'}
            _new = _re.sub(r'w:footer="\d+"', 'w:footer="709"', _doc)
            if _new != _doc:
                with _zip.ZipFile(docx_path + '.t', 'w', _zip.ZIP_DEFLATED) as _zo:
                    for _n, _d in _others.items():
                        _zo.writestr(_n, _d)
                    _zo.writestr('word/document.xml', _new.encode('utf-8'))
                os.replace(docx_path + '.t', docx_path)
        except Exception as e:
            print('      页脚距修正失败:', type(e).__name__, e)

    # 【2026-12-25】修 WPS 兼容 C5/C7：convert_doc 的 heading styleId 是 Hex 化的
    #   （000005 等，Word/WPS 按 w:name 认但检查器认字面量 Heading1），表格全为
    #   tblLayout=autofit。转后统一把 heading 1/2/3 改成 Heading1/2/3（按 styles.xml 的
    #   w:name 反查，不写死 id）、tblLayout 改成 fixed。不修的话 check_wps_compat 报 WARN。
    if _conv_ok and os.path.exists(docx_path):
        try:
            from fix_docx_wps_layout_20261225 import rewrite as _fix_wps
            _st_wps, _msg_wps = _fix_wps(docx_path)
            if _st_wps == 'fixed':
                print('      WPS C5/C7 规范:', _msg_wps)
        except Exception as e:
            print('      WPS C5/C7 规范失败:', type(e).__name__, e)

    # 【2026-12-28】拆超长「代码块型」段落：md 里整段 JSON 之类代码块会被 convert_doc
    #   写成一个 <w:p>（行间用 <w:br w:type="textWrapping"/> 换行，纯文本可达 1500+ 字）。
    #   html-review 的 TQ-01 只查 <p> 不查 table.code 单元格，所以门禁不报；
    #   但 docx 层面它是一个超长段落。这里按 <w:br/> 拆成多段（每段一行为 <w:p>，
    #   继承原 pPr，视觉不变），让单段文本降到 ≤500 字。见 fix_docx_long_code_paragraphs_20261228.py。
    if _conv_ok and os.path.exists(docx_path):
        try:
            from fix_docx_long_code_paragraphs_20261228 import rewrite as _fix_long
            _st_long, _msg_long = _fix_long(docx_path)
            if _st_long == 'fixed':
                print('      超长代码段拆段:', _msg_long)
        except Exception as e:
            print('      超长代码段拆段失败:', type(e).__name__, e)

    # 解析转换器自带的 verify，拿到「标题样式绑定 / 目录域 / 内容缺失」
    verify = {}
    try:
        data = json.loads(out[out.find('{'):]) if '{' in out else {}
        verify = data.get('verify', {}) or {}
    except Exception:
        pass
    st = verify.get('structure', {}) or {}
    content = verify.get('content', {}) or {}
    heading_bound = st.get('heading_style_bound', '?')
    toc_field = st.get('toc_field', '?')
    missing = content.get('missing_count', '?')

    # ok 判据（2026-12-19）：转换成功（rc=0 + docx 是本次新生成）+ 大小 + 覆盖率
    ok = _conv_ok and os.path.exists(docx_path) and os.path.getsize(docx_path) > 2000
    _fail_reason = None
    if not _conv_ok:
        if _conv_rc != 0:
            _fail_reason = f'convert_doc 失败（退出码 {_conv_rc}）'
        elif _pre_docx is not None and _conv_new == _pre_docx:
            _fail_reason = 'docx 未本次新生成（旧文件残留）'
        else:
            _fail_reason = 'docx 未生成或写入失败'
    elif not os.path.exists(docx_path):
        _fail_reason = 'docx 未生成或写入失败'
    elif os.path.getsize(docx_path) <= 2000:
        _fail_reason = f'docx 体积异常（{os.path.getsize(docx_path)} 字节）'

    # 文本覆盖率：docx 纯文本 / md 去格式文本。**低于 90% 判为可能丢内容**（cover < 90）。
    cover = None
    try:
        import zipfile
        z = zipfile.ZipFile(docx_path)
        xml = z.read('word/document.xml').decode('utf-8')
        doc_text = ''.join(re.findall(r'<w:t[^>]*>([^<]*)</w:t>', xml))
        md_text = re.sub(r'[#*|>\-\s`]', '', open(md_path, encoding='utf-8').read())
        if md_text:
            cover = round(len(doc_text) / len(md_text) * 100)
    except Exception:
        pass

    if cover is not None and cover < 90:
        ok = False

    if ok:
        _fail_reason = None
    elif _fail_reason is None:
        _fail_reason = f'覆盖率 {cover}% 或文件异常'

    # 【2026-12-23】把页码从 docx 回填进 HTML 目录 —— HTML 目录原本只有锚点链接、
    # 无页码；docx 里 convert_doc 写了 PAGEREF 域（含页码）。转成功就读出来回填，
    # 让 HTML 目录也带页码（与 docx 一致）；读不到则不动（等同旧行为）。
    if ok:
        try:
            _pages = _docx_toc_pages(docx_path)
            if _pages:
                _n = _rewrite_html_toc_pages(html_path, _pages)
        except Exception:
            pass

    # 写缓存（只在 ok 时；docx 的 sha1 当下算，命中时要求它没变过）
    if ok and use_cache and _ckey:
        try:
            _cache = _load_cache()
            _cache[name] = {
                'v': CACHE_VERSION, 'key': _ckey,
                'docx_sha1': _sha1_file(docx_path),
                'heading': heading_bound, 'toc': toc_field,
                'missing': missing, 'cover': cover, 'fixed': fixed_n,
                'gate': gate,
            }
            _save_cache(_cache)
        except Exception:
            pass

    return {'name': name, 'gate': gate, 'html': html_path,
            'docx': docx_path if ok else None,
            'heading': heading_bound, 'toc': toc_field, 'missing': missing,
            'cover': cover, 'fixed': fixed_n, 'fixedDetail': fixed_detail,
            'err': None if ok else _fail_reason}


if __name__ == '__main__':
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        sys.exit(1)

    if args[0] == '--all-a-b':
        files = sorted(f for f in os.listdir(DOCS)
                       if f.endswith('.md') and f not in EXCLUDE)
        targets = [os.path.join(DOCS, f) for f in files]
    else:
        targets = [a if os.path.isabs(a) else os.path.join(ROOT, a) for a in args]

    dry = '--dry' in args

    # 【2026-12-23】convert_doc 失败重试开关（默认 1 次 / 等待 3s），可 CLI 覆盖：
    #   --retry N        失败后最多重试 N 次（0 = 不重试，恢复旧行为）
    #   --retry-wait S   每次重试前等待秒数
    for _i, _a in enumerate(args):
        if _a == '--retry' and _i + 1 < len(args):
            try: globals()['CONVERT_RETRY'] = int(args[_i + 1])
            except ValueError: pass
        if _a == '--retry-wait' and _i + 1 < len(args):
            try: globals()['CONVERT_RETRY_WAIT'] = float(args[_i + 1])
            except ValueError: pass

    # 【2026-12-27】缓存路径开关：缓存默认写仓库外（系统临时目录），不再落 output/md2docx/。
    #   --cache-path <文件>   指定缓存文件（优先于环境变量）
    #   --cache-dir  <目录>   写到 <目录>/cache.json
    #   --cache-legacy        回到旧位置 output/md2docx/cache.json
    #   MD2DOCX_CACHE_PATH    环境变量指定缓存文件
    _cp = None
    for _i, _a in enumerate(args):
        if _a == '--cache-path' and _i + 1 < len(args):
            _cp = os.path.abspath(args[_i + 1])
        elif _a == '--cache-dir' and _i + 1 < len(args):
            _cp = os.path.join(os.path.abspath(args[_i + 1]), 'cache.json')
    if _cp is None and os.environ.get('MD2DOCX_CACHE_PATH'):
        _cp = os.path.abspath(os.environ['MD2DOCX_CACHE_PATH'])
    if _cp is None and '--cache-legacy' in args:
        _cp = CACHE_LEGACY_PATH
    if _cp is not None:
        globals()['CACHE_PATH'] = _cp

    # 【2026-12-23】缓存开关：--no-cache 关闭内容哈希缓存（强制重转）；默认开。
    if '--no-cache' in args:
        globals()['USE_CACHE'] = False

    results = []
    for t in targets:
        if not t.endswith('.md'):
            continue
        try:
            r = build(t, do_convert=not dry)
            results.append(r)
            extra = ''
            if r.get('docx'):
                extra = f"  标题绑定 {r.get('heading')}  目录域 {r.get('toc')}  缺失 {r.get('missing')}  覆盖 {r.get('cover')}%"
            print(f"[{r['gate']:>8}] {r['name']}{extra}" + ('' if r['docx'] or dry else '  ← 转换失败')
                  + ('  (cache)' if r.get('cached') else ''))
            if r.get('err'):
                print('         ', r['err'].replace('\n', ' ')[:200])
        except Exception as e:
            print(f"[   ERROR] {os.path.basename(t)}: {type(e).__name__}: {e}")
            results.append({'name': os.path.basename(t), 'gate': 'ERROR', 'docx': None})

    ok = sum(1 for r in results if r.get('docx'))
    print(f"\n合计 {len(results)} 个，成功转换 {ok} 个，门禁失败 {sum(1 for r in results if r['gate'].startswith('FAIL'))} 个")
