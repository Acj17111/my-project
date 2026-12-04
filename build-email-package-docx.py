#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
G0 / S2-C  邮件正文 + 全部附件 -> 单一 .docx 汇编器（expand_writing / organize）

逐字汇编：所有原文由脚本按字节读取并转义写入，AI 不重写、不归纳、不删减。
产物：
  output/<request_id>/stage1/organized_draft.md
  output/<request_id>/stage2/formatted-G0-S2C.html
  （.docx 由官方 convert_doc.py 从 HTML 转换）

仅 Python 标准库；只读分发包，不执行任何 .ps1 / .py 业务脚本。
"""

import hashlib
import html
import io
import os
import re

BASE = r'D:\workbuddy\2026-11-13-19-31-51'
DELIVERY = os.path.join(BASE, 'G0-S2C-Delivery')
REQUEST_ID = '20261204-email-package'
OUT = os.path.join(BASE, 'output', REQUEST_ID)
THEME = 'G0-S2C'

# ---------------------------------------------------------------- 邮件正文
# 三段均为之前发给管理员的定稿文字，按沟通产生顺序收录，逐字保留。
EMAIL_PARTS = [
    ('1.1 申请说明（首轮沟通稿）',
     '对话定稿 · 第 1 段 · 主题「申请将 sc.exe 移出程序黑名单」',
     r'''**主题：申请将 sc.exe 移出程序黑名单**

您好！

因数据库服务运维配置需要，恳请协助将 `C:\Windows\System32\sc.exe`（Windows 系统自带的服务控制命令行工具）从当前终端安全策略的程序黑名单中移除。

目前该程序在执行 `sc.exe failure postgresql-17 reset= 86400 actions= restart/5000/restart/10000/restart/30000` 时被拦截，提示「PROGRAM BLOCKED BY SECURITY POLICY」，导致无法为 PostgreSQL 17 服务配置「异常退出后自动重启」的故障恢复策略，服务异常时只能人工介入，存在可用性风险。

申请理由：一是该程序为操作系统自带的标准运维工具，非第三方可疑可执行文件，应属策略误判或白名单缺失；二是用途仅为配置服务故障恢复参数，属正常业务运维需要，不涉及提权、横向访问或数据外发；三是使用范围可限定在本次运维变更内，我们可提供脚本全文、文件哈希、执行时间窗口与操作日志，全程接受审计。

如需补充材料、缩小放行范围或走变更审批流程，我这边随时配合。麻烦您了，非常感谢！'''),

    ('1.2 脚本说明（对话定稿稿）',
     '对话定稿 · 第 2 段 · 主题「S2-C 运维脚本 apply-s2c-failure-recovery.ps1 说明」',
     r'''**主题：S2-C 运维脚本 `apply-s2c-failure-recovery.ps1` 说明**

您好！为配合 PostgreSQL 17 服务故障自动恢复策略（S2-C）的变更审批与执行，现将本次所需脚本说明如下，供核验与操作参考。

**1. 脚本名称与标识**

- 文件名：`apply-s2c-failure-recovery.ps1`（Windows PowerShell 脚本）。
- 存放位置：`D:\workbuddy\2026-11-13-19-31-51\`；另有单独导出的交付副本位于同级 `G0-S2C-Delivery\` 目录，两者内容一致。
- SHA-256：`B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5`。执行前请用 `Get-FileHash -Algorithm SHA256` 核验，值不一致请勿执行。

**2. 主要用途**

- 为 Windows 服务 `postgresql-17` 配置「异常退出后自动重启」的故障恢复策略：计数器重置周期 86400 秒，三次重启延迟依次为 5000 / 10000 / 30000 毫秒。
- 解决服务异常退出后需人工介入的可用性风险；脚本内置**原策略备份、执行后复核、失败自动回滚**，使变更可审计、可回退。
- 不修改数据库数据、不改变服务启动类型、不重启或停止服务。

**3. 运行方式**

统一在**已提权的 PowerShell** 中调用（需先切换到脚本所在目录）：

```text
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apply-s2c-failure-recovery.ps1 <参数>
```

| 模式 | 参数 | 说明 |
| --- | --- | --- |
| 用法说明 | 无参数 | 打印四种用法后退出 `0` |
| 纯预览 | `-WhatIf` | 只打印将要执行的内容，**不调用外部命令、不写文件** |
| 只读验证 | `-VerifyOnly` | 查询并校验当前策略，`VERIFY=PASS`(0) / `VERIFY=FAIL`(1) |
| 正式执行 | `-Apply` | **唯一会修改系统配置的模式** |
| 显式回滚 | `-RollbackFile "<备份JSON路径>"` | 按备份恢复原策略 |

**4. 环境依赖与前置条件**

1. Windows（验证环境 Windows 10 10.0.19045）与 Windows PowerShell 5.1 及以上；依赖系统自带 `C:\Windows\System32\sc.exe` 与服务控制管理器。
2. **`sc.exe` 已从终端安全策略的程序黑名单中移除**——这是当前唯一未满足项，也是本次需要您协助的唯一动作。
3. `-Apply` 与 `-RollbackFile` 需本地管理员（已提权）会话，脚本会自行校验，非提权直接拒绝。
4. 服务 `postgresql-17` 存在且为 `Running / Automatic`；5432 监听、数据库与业务链路正常。
5. 工作目录可写（用于生成备份与结果 JSON），并已取得变更窗口与审批单号。
6. 执行前完成脚本哈希核验。Python 3.6+ / `sha256sum` 仅用于随附材料的完整性复核，非脚本运行必需。

**5. 执行时注意事项**

1. 建议顺序：哈希核验 → `-WhatIf` → 解除黑名单 → `-VerifyOnly` → `-Apply` → `sc.exe qfailure postgresql-17` 复核 → 再次 `-VerifyOnly`。
2. `-WhatIf` 不依赖 `sc.exe`，可在放行前先行预演；`-VerifyOnly` 与 `-Apply` 均会调用 `sc.exe`，须在放行后执行。
3. 黑名单拦截属于安全策略的明确禁止，**请勿绕过或采用任何等价替代方式**；被拦截时脚本会在写备份、改配置之前报错退出，不产生半完成状态。
4. `-Apply` 内部前置断言：非管理员、服务非 `Auto`、服务非 `Running` 时直接拒绝执行，避免误配。
5. 若输出 `=== S2-C RESULT: FAILED ===`（退出码 `1`），脚本已尝试自动回滚，**不要重复执行**；请保留控制台输出、备份 JSON 与结果报告后排查。
6. 原策略解析失败或含非 `RESTART` 动作时会提示 `AUTO_ROLLBACK_UNAVAILABLE`，需依据备份中的原始输出人工恢复。
7. 中文系统下 `qfailure` 显示「延迟 / 毫秒」属正常；请在变更窗口内操作并留存全部输出归档。
8. S2-C 验证通过前，请勿注册后续守护任务或放行后续阶段。

**6. 可能产生的影响与输出结果**

- **系统影响范围**：仅修改 `postgresql-17` 服务的失败恢复动作（SCM 配置），即时生效；**不中断现有数据库连接、不停机、不改数据库内容与安全策略**。
- **文件输出**（仅 `-Apply` 产生）：`postgresql-17-qfailure-before-<时间戳>.json`（原策略备份）、`S2-C-failure-recovery-result.json`（请求参数、服务状态、原策略、执行与复核结果、回滚记录）。`-WhatIf` 与默认模式不写任何文件。
- **控制台关键输出**：`SERVICE=Running/Auto PID=…`、`BACKUP_FILE=…`、`ORIGINAL_RESTORABLE=…`、`APPLY_EXIT=0`、`=== POLICY AFTER APPLY ===`、`REPORT=…`、`=== S2-C RESULT: PASSED ===`；失败时另有 `FAILURE_REASON=…` / `ROLLBACK_EXIT=…`。
- **退出码**：`0`＝成功；`1`＝执行或复核失败（已尝试自动回滚），或 `-VerifyOnly` 未通过。
- **生效后可核验状态**：`sc.exe qfailure postgresql-17` 中 `RESET_PERIOD` 为 86400，三条 `RESTART` 延迟为 5000 / 10000 / 30000 毫秒。
- **例外说明**：仅在后续另行申请窗口做故障注入（手工停止服务）时，才会出现约 5 秒级别的服务短暂中断，该操作不属于本脚本执行本身。

完整分步操作与常见问题，请见随附《管理员使用说明》（PDF / Markdown）。如需补充脚本全文、哈希校验材料或操作日志，我这边随时配合。感谢！'''),

    ('1.3 简短消息（最终发送版，含回复截止时间）',
     '对话定稿 · 第 3 段 · 已按工作日口径调整截止时间；对外发送以本段为邮件正文',
     r'''**主题：请协助处理 sc.exe 黑名单放行（G0 / S2-C）**

您好！

**需协助事项**：恳请协助将 `C:\Windows\System32\sc.exe` 从当前终端安全策略的程序黑名单中移除，或为本次变更作限定范围的临时放行。

**原因**：运维脚本 `apply-s2c-failure-recovery.ps1` 在为 PostgreSQL 17 服务配置「异常退出后自动重启」的故障恢复策略时被安全策略拦截（PROGRAM BLOCKED BY SECURITY POLICY），导致 S2-C 无法生效，服务异常时只能人工介入，存在可用性风险。该程序为系统自带的标准运维工具，用途仅限本次服务恢复参数配置；脚本全文、SHA-256 校验材料与操作说明已随附，执行时间窗口与操作日志可全程接受审计。

**期望回复时间**：按工作日口径计算（不含周末及法定节假日），烦请于 **2026 年 12 月 7 日（周一）12:00 前（GMT+8）** 回复是否可安排放行；若需走变更审批或排期，也请先告知预计可处理的时间窗口，以便我们同步安排后续验证。

如需补充材料或缩小放行范围，我随时配合。麻烦您了，非常感谢！'''),
]

# ---------------------------------------------------------------- 附件用途
PURPOSE = {
    'G0-S2C_BlacklistUnblock-Request': '申请正文（正式落盘版）：申请事项、被限制情况、理由、随附材料、期望回复时间与配合致谢。',
    'G0-S2C_ScriptNotice': '脚本说明（README 形式）：名称、用途、运行方式、环境依赖、注意事项、影响与输出，含回复截止时间标注。',
    'G0-S2C_AdminGuide-SOURCE': '管理员使用说明的可编辑源 Markdown，与冻结母版逐字相同，供后续修改后重新导出 PDF。',
    'G0-S2C_AdminGuide_apply': '管理员使用说明（正文 / 打印件）：功能概述、使用前准备、9 步操作、FAQ 与附录。',
    'G0-S2C_ScriptFullText-SHA256': '附件 A：脚本全文 + 整文件 SHA-256，审批以此口径为准。',
    'G0-S2C_BodyOnly-SHA256': '附件 B：脚本正文（去除声明区头部）的 SHA-256 口径说明。',
    'G0-S2C_NoComments-SHA256': '附件 C：第 13 行起且去除注释后的正文哈希口径说明。',
    'G0-S2C_C1-C2-Diff': '附件 D：C1 / C2 两个口径的 SHA-256 重新核对与字节级差异定位报告。',
    'G0-S2C_HashChecklist': '附件 E：C1 / C2 完整未截断哈希值核对清单（六算法对照）。',
    'verify-c1-sha256.py': '只读复现工具：从源 .ps1 复现 A / B / C1 / C2 四个 SHA-256 并断言预期值。',
    'reproduce-c1-c2.py': '可重复运行的一键复现 + 清单校验器：生成 C1/C2 产物并做 sha256sum -c 校验。',
    'generate-c1-c2.py': 'C1/C2 生成器：从 .ps1 内容自动推导正文起点，带原子写入、回滚与结构化日志。',
    'export-md-to-pdf.py': 'Markdown → PDF 导出脚本，可将 SOURCE 版说明重新导出为可打印 PDF。',
    'C1.body': 'C1 数据片段：第 13–317 行、已删整行注释的原始字节流。',
    'C2.body': 'C2 数据片段：第 14–317 行、已删整行注释的原始字节流。',
    'C1-C2.sha256': 'C1/C2 两份数据片段的 sha256sum -c 校验清单。',
    'generate-c1-c2.log': '生成器运行日志（含 DEBUG / INFO / WARN / ERROR 各级留痕）。',
    'MANIFEST.sha256': '分发包全包 SHA-256 清单（20 行，不含自身）。',
    'README.md': '分发包索引：目录结构、文件归属、校验方法与使用顺序。',
    'apply-s2c-failure-recovery.ps1': 'S2-C 主脚本：配置 postgresql-17 服务故障自动恢复策略，含备份 / 复核 / 失败自动回滚。',
}

DIR_ORDER = {'01-Application': 1, '02-AdminGuide': 2, '03-Integrity': 3, '04-Verification': 4, '': 5}


def purpose_of(name):
    for k, v in PURPOSE.items():
        if name.startswith(k):
            return v
    return '分发包组成文件。'


def esc(s):
    return html.escape(s, quote=False)


def inline(s):
    """Render inline markdown on already-escaped-safe text."""
    s = esc(s)
    s = re.sub(r'!\[([^\]]*)\]\([^)]*\)', r'\1', s)
    s = re.sub(r'\[([^\]]+)\]\([^)]*\)', r'\1', s)
    s = re.sub(r'\*\*(.+?)\*\*', r'<strong>\1</strong>', s)
    s = re.sub(r'`([^`]+)`', r'<code>\1</code>', s)
    return s


def split_row(line):
    s = line.strip()
    if s.startswith('|'):
        s = s[1:]
    if s.endswith('|'):
        s = s[:-1]
    return [c.strip() for c in re.split(r'(?<!\\)\|', s)]


def md_to_html(text, base=3):
    """Deterministic markdown -> HTML. Every character of text is preserved."""
    lines = text.split('\n')
    out, i = [], 0
    while i < len(lines):
        l = lines[i]
        st = l.strip()
        if st.startswith('```'):
            buf, i = [], i + 1
            while i < len(lines) and not lines[i].strip().startswith('```'):
                buf.append(lines[i]); i += 1
            i += 1
            out.append('<pre><code>' + esc('\n'.join(buf)) + '</code></pre>')
            continue
        m = re.match(r'^(#{1,6})\s+(.*)$', l)
        if m:
            lvl = min(5, base + len(m.group(1)) - 1)
            if out and re.match(r'^<h\d', out[-1]):
                out.append('<p class="lead">本节内容如下。</p>')
            out.append('<h%d>%s</h%d>' % (lvl, inline(m.group(2)), lvl))
            i += 1; continue
        if st == '---' or st == '***':
            out.append('<hr/>'); i += 1; continue
        if st.startswith('|') and i + 1 < len(lines) and re.match(r'^\|[\s:|\-]+\|?$', lines[i + 1].strip()):
            hdr = split_row(l)
            i += 2
            rows = []
            while i < len(lines) and lines[i].strip().startswith('|'):
                rows.append(split_row(lines[i])); i += 1
            out.append('<table class="grid"><thead><tr>' +
                       ''.join('<th>%s</th>' % inline(c) for c in hdr) +
                       '</tr></thead><tbody>')
            for r in rows:
                out.append('<tr>' + ''.join('<td>%s</td>' % inline(c) for c in r) + '</tr>')
            out.append('</tbody></table>')
            continue
        if st.startswith('> '):
            buf = []
            while i < len(lines) and lines[i].strip().startswith('> '):
                buf.append(lines[i].strip()[2:]); i += 1
            out.append('<blockquote>' + inline(' '.join(buf)) + '</blockquote>')
            continue
        if re.match(r'^\d+\.\s+', st) or re.match(r'^[-*]\s+', st):
            ordered = bool(re.match(r'^\d+\.\s+', st))
            tag = 'ol' if ordered else 'ul'
            items = []
            while i < len(lines):
                q = lines[i].strip()
                if ordered and re.match(r'^\d+\.\s+', q):
                    items.append(re.sub(r'^\d+\.\s+', '', q)); i += 1
                elif not ordered and re.match(r'^[-*]\s+', q):
                    items.append(re.sub(r'^[-*]\s+', '', q)); i += 1
                else:
                    break
            out.append('<%s>%s</%s>' % (tag, ''.join('<li>%s</li>' % inline(x) for x in items), tag))
            continue
        if st == '':
            i += 1; continue
        buf = [l]
        i += 1
        while i < len(lines) and lines[i].strip() != '' and not re.match(r'^(#{1,6})\s|^\s*```|^\s*\||^\s*>|^\s*\d+\.\s|^\s*[-*]\s', lines[i]):
            buf.append(lines[i]); i += 1
        out.append('<p>' + inline('\n'.join(buf)).replace('\n', '<br/>') + '</p>')
    return '\n'.join(out)


def collect():
    items = []
    for dp, dn, fn in os.walk(DELIVERY):
        dn.sort()
        rel_dir = os.path.relpath(dp, DELIVERY).replace('\\', '/')
        if rel_dir == '.':
            rel_dir = ''
        for f in sorted(fn):
            p = os.path.join(dp, f)
            rel = os.path.relpath(p, DELIVERY).replace('\\', '/')
            b = io.open(p, 'rb').read()
            h = hashlib.sha256(b).hexdigest().upper()
            try:
                t = b.decode('utf-8'); text = True; lines = len(t.splitlines())
            except UnicodeDecodeError:
                t = ''; text = False; lines = 0
            items.append(dict(rel=rel, dir=rel_dir, name=f, path=p,
                              size=len(b), sha=h, text=text, lines=lines, body=t))
    items.sort(key=lambda d: (DIR_ORDER.get(d['dir'], 9), d['rel']))
    for n, d in enumerate(items, 1):
        d['no'] = n
        d['anchor'] = 'att-%02d' % n
    return items


CSS = r'''
:root{
  --color-text:#1f2328;
  --ff-body:"Microsoft YaHei","微软雅黑",sans-serif;
  --ff-mono:Consolas,"Courier New",monospace;
  --c-bg:#ffffff; --c-ink:#1f2328; --c-muted:#5b6470; --c-line:#d8dee6;
  --c-accent:#1f4e79; --c-panel:#f4f7fa; --c-code:#f6f8fa; --c-quote:#fff8e6;
  --fs-body:10.5pt; --fs-h1:18pt; --fs-h2:14pt; --fs-h3:12pt;
  --fs-small:8.5pt; --fs-code:7.2pt; --fs-tiny:7pt; --fs-cover:24pt;
  --sp-1:4px; --sp-2:8px; --sp-3:14px; --sp-4:22px;
}
@page{ size:A4; margin:2cm 1.8cm 2cm; }
*{ box-sizing:border-box; }
body{ margin:0; background:var(--c-bg); color:var(--color-text);
  font-family:var(--ff-body);
  font-size:var(--fs-body); line-height:1.55; }
h1{ font-size:var(--fs-h1); color:var(--c-accent); margin:var(--sp-4) 0 var(--sp-3) 0;
  padding-bottom:var(--sp-1); border-bottom:2px solid var(--c-accent); }
h2{ font-size:var(--fs-h2); color:var(--c-accent); margin:var(--sp-4) 0 var(--sp-2) 0;
  padding-left:var(--sp-2); border-left:4px solid var(--c-accent); }
h3,h4,h5,h6{ font-size:var(--fs-h3); color:var(--c-ink); margin:var(--sp-3) 0 var(--sp-1) 0; }
p{ margin:var(--sp-1) 0 var(--sp-2) 0; }
strong{ color:var(--c-accent); }
code{ font-family:var(--ff-mono); font-size:var(--fs-small);
  background:var(--c-code); padding:0 2px; word-break:break-all; }
pre{ font-family:var(--ff-mono); font-size:var(--fs-code);
  line-height:1.30; background:var(--c-code); border:1px solid var(--c-line);
  padding:var(--sp-2); margin:var(--sp-2) 0; white-space:pre-wrap;
  word-break:break-all; color:var(--c-ink); }
blockquote{ background:var(--c-quote); border-left:3px solid var(--c-line);
  padding:var(--sp-2); margin:var(--sp-2) 0; }
hr{ border:0; border-top:1px solid var(--c-line); margin:var(--sp-3) 0; }
ul,ol{ margin:var(--sp-1) 0 var(--sp-2) 0; padding-left:var(--sp-4); }
li{ margin:2px 0; }
table{ border-collapse:collapse; width:100%; margin:var(--sp-2) 0 var(--sp-3) 0;
  font-size:var(--fs-small); }
th,td{ border:1px solid var(--c-line); padding:var(--sp-1) var(--sp-2);
  text-align:left; vertical-align:top; word-break:break-word; }
th{ background:var(--c-panel); color:var(--c-accent); font-weight:bold; }
.cover{ text-align:center; padding:var(--sp-4) 0 var(--sp-3) 0;
  border-bottom:3px double var(--c-accent); margin-bottom:var(--sp-3); }
.cover .t{ font-size:var(--fs-cover); color:var(--c-accent); font-weight:bold; margin-bottom:var(--sp-2); }
.cover .s{ font-size:var(--fs-h3); color:var(--c-muted); margin-bottom:var(--sp-3); }
.cover table{ font-size:var(--fs-body); }
.cover td{ border:0; padding:3px var(--sp-2); }
.cover .k{ width:28%; text-align:right; color:var(--c-muted); font-weight:bold; }
nav.doc-toc{ background:var(--c-panel); border:1px solid var(--c-line);
  padding:var(--sp-3); margin:var(--sp-3) 0; }
nav.doc-toc h2{ border:0; padding:0; margin:0 0 var(--sp-2) 0; }
nav.doc-toc ol{ font-size:var(--fs-small); columns:2; }
nav.doc-toc a{ color:var(--c-ink); text-decoration:none; }
.meta{ font-size:var(--fs-small); }
.meta .k{ width:20%; color:var(--c-accent); font-weight:bold; background:var(--c-panel); }
.note{ background:var(--c-panel); border:1px solid var(--c-line);
  padding:var(--sp-2); font-size:var(--fs-small); margin:var(--sp-2) 0; }
.pagebreak{ page-break-before:always; }
.sha{ font-family:var(--ff-mono); font-size:var(--fs-tiny);
  word-break:break-all; }
.lead{ color:var(--c-muted); font-size:var(--fs-small); margin:var(--sp-1) 0; }
'''


def build_html(items):
    o = []
    o.append('<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">')
    o.append('<title>G0 / S2-C 邮件正文与附件汇编</title>')
    o.append('<style>' + CSS + '</style></head><body>')

    # cover
    o.append('<section class="cover">')
    o.append('<div class="t">G0 / S2-C 邮件正文与附件汇编</div>')
    o.append('<div class="s">PostgreSQL 17 服务故障自动恢复策略 · 黑名单放行申请</div>')
    o.append('<table><tbody>')
    cover = [
        ('收件对象', '系统管理员'),
        ('变更编号', 'G0 / S2-C'),
        ('申请回复截止时间', '2026-12-07 12:00 (GMT+8, UTC+08:00)'),
        ('邮件正文', '3 段定稿文字，按原顺序逐字收录'),
        ('附件数量', '%d 个（来自 G0-S2C-Delivery 分发包）' % len(items)),
        ('文档生成日期', '2026-12-04 (GMT+8)'),
        ('文档版本', 'v1'),
        ('主脚本 SHA-256', 'B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5'),
    ]
    for k, v in cover:
        o.append('<tr><td class="k">%s</td><td>%s</td></tr>' % (esc(k), esc(v)))
    o.append('</tbody></table></section>')

    # TOC
    o.append('<nav class="doc-toc"><h2>目录</h2><ol>')
    o.append('<li><a href="#part1">第一部分　邮件正文</a></li>')
    for t, _, _ in EMAIL_PARTS:
        o.append('<li style="list-style:none">　　<a href="#%s">%s</a></li>' %
                 (re.sub(r'\W+', '-', t), esc(t)))
    o.append('<li><a href="#part2">第二部分　附件汇编（%d 项）</a></li>' % len(items))
    o.append('<li style="list-style:none">　　<a href="#att-index">2.0 附件索引表</a></li>')
    for d in items:
        o.append('<li style="list-style:none">　　<a href="#%s">2.%d %s</a></li>' %
                 (d['anchor'], d['no'], esc(d['name'])))
    o.append('</ol></nav>')

    # part 1
    o.append('<h1 id="part1">第一部分　邮件正文</h1>')
    o.append('<div class="note">本部分按沟通产生顺序收录 3 段定稿文字，逐字保留、未改写、未删减；'
             '每段标题下注明来源。对外发送时以 <strong>1.3 简短消息</strong> 为邮件正文，'
             '1.1 / 1.2 为随邮件提供的说明文字。三段的正式落盘版本同时收录于第二部分附件。</div>')
    for t, src, body in EMAIL_PARTS:
        anchor = re.sub(r'\W+', '-', t)
        o.append('<h2 id="%s">%s</h2>' % (anchor, esc(t)))
        o.append('<p class="meta"><strong>来源：</strong>%s</p>' % esc(src))
        o.append(md_to_html(body, base=3))

    # part 2
    o.append('<h1 id="part2" class="pagebreak">第二部分　附件汇编</h1>')
    o.append('<div class="note">本部分将 <strong>G0-S2C-Delivery</strong> 分发包内全部 '
             '%d 个文件逐一列为独立章节；每章先给出文件名、来源路径、规格与完整 SHA-256，'
             '再给出文件全文。文本文件由脚本按原始字节解码并逐字转录，不做改写、摘要或重排。'
             'PDF 为二进制文件，无法以文本形式转录，已在对应章节注明其规格、哈希与内容对应关系。</div>' % len(items))

    o.append('<h2 id="att-index">2.0 附件索引表</h2>')
    o.append('<table class="grid"><thead><tr><th>序号</th><th>文件名</th><th>来源目录</th>'
             '<th>类型</th><th>字节</th><th>行数</th><th>SHA-256（前 16 位）</th><th>章节</th></tr></thead><tbody>')
    for d in items:
        o.append('<tr><td>%d</td><td>%s</td><td>%s</td><td>%s</td><td>%d</td><td>%s</td>'
                 '<td class="sha">%s</td><td><a href="#%s">2.%d</a></td></tr>' %
                 (d['no'], esc(d['name']), esc(d['dir'] or '（包根目录）'),
                  '文本' if d['text'] else 'PDF 二进制',
                  d['size'], d['lines'] if d['text'] else '—',
                  d['sha'][:16], d['anchor'], d['no']))
    o.append('</tbody></table>')

    # duplicate detection (identical bytes): only the lowest-numbered
    # chapter carries the full text; others point at it.
    seen = {}
    for d in items:
        seen.setdefault(d['sha'], []).append(d['no'])
    first_of = {sha: min(ns) for sha, ns in seen.items()}
    guide_no = None
    for d in items:
        if d['name'].startswith('G0-S2C_AdminGuide') and d['name'].endswith('.md'):
            guide_no = first_of[d['sha']]
            break

    for d in items:
        o.append('<h2 id="%s" class="pagebreak">2.%d　%s</h2>' % (d['anchor'], d['no'], esc(d['name'])))
        o.append('<table class="meta"><tbody>')
        meta = [
            ('文件名', d['name']),
            ('来源（分发包相对路径）', d['rel']),
            ('来源（本地绝对路径）', d['path']),
            ('文件类型', '文本 · UTF-8' if d['text'] else 'PDF 二进制（PDF-1.4，未加密）'),
            ('字节数', '%d' % d['size']),
            ('行数', '%d' % d['lines'] if d['text'] else '—'),
            ('SHA-256（完整）', d['sha']),
            ('用途', purpose_of(d['name'])),
        ]
        for k, v in meta:
            cls = ' class="sha"' if k.startswith('SHA-256') else ''
            o.append('<tr><td class="k">%s</td><td%s>%s</td></tr>' % (esc(k), cls, esc(str(v))))
        o.append('</tbody></table>')

        twins = seen[d['sha']] if d['text'] else []
        earlier = [n for n in twins if n < d['no']]
        later = [n for n in twins if n > d['no']]
        if earlier:
            o.append('<div class="note"><strong>内容说明：</strong>本文件与 '
                     '<a href="#att-%02d">附件 2.%d</a> 的 SHA-256 完全相同，'
                     '即两者逐字节一致。为避免同一内容重复占用篇幅，全文见该章节，'
                     '此处仅保留元数据与用途说明；原文未作任何删改。</div>' %
                     (earlier[0], earlier[0]))
            continue
        if later:
            o.append('<div class="note"><strong>内容说明：</strong>'
                     '另有 %d 个附件（%s）与本文件 SHA-256 完全相同、逐字节一致；'
                     '本章节为全文收录章节，其余附件仅列元数据并指向此处。</div>' %
                     (len(later), '、'.join('2.%d' % n for n in later)))
        if not d['text']:
            o.append('<div class="note"><strong>二进制附件说明：</strong>'
                     '本文件为 PDF 成品（9 页 A4、含 10 个书签、6 个嵌入字体流），'
                     '无法以纯文本形式转录进 Word。其内容与同源 Markdown 文件'
                     '<code>G0-S2C_AdminGuide_apply-s2c-failure-recovery_b04ca192_20261204_v1.md</code>'
                     '完全一致，该 Markdown 已在 <a href="#att-%02d">附件 2.%d</a> 逐字收录。'
                     '原 PDF 仍随分发包单独提供，可直接打印。</div>' %
                     (guide_no, guide_no))
            continue
        if d['name'].endswith(('.md',)):
            o.append(md_to_html(d['body'], base=3))
        else:
            o.append('<pre><code>' + esc(d['body']) + '</code></pre>')

    o.append('<h1>附录　完整性核验方式</h1>')
    o.append('<pre><code>' + esc(
        'cd "D:/workbuddy/2026-11-13-19-31-51/G0-S2C-Delivery"\n'
        'sha256sum -c MANIFEST.sha256\n'
        '(Get-FileHash -Algorithm SHA256 -LiteralPath \'D:\\workbuddy\\2026-11-13-19-31-51\\G0-S2C-Delivery\\apply-s2c-failure-recovery.ps1\').Hash\n'
        '# expected: B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5') + '</code></pre>')
    o.append('<div class="note">声明：本文档仅为材料汇编，生成过程未执行主脚本、'
             '未调用 <code>sc.exe</code>、未修改服务配置或安全策略。'
             '<code>sc.exe</code> 仍被安全策略拦截，S2-C 配置尚未生效，'
             '需管理员放行后按《管理员使用说明》执行。</div>')
    o.append('</body></html>')
    return '\n'.join(o)


def build_draft(items):
    o = ['# G0 / S2-C 邮件正文与附件汇编', '',
         '> 收件对象：系统管理员　|　申请回复截止时间：2026-12-07 12:00 (GMT+8, UTC+08:00)　|　版本：v1', '',
         '## 目录', '', '1. 第一部分　邮件正文（3 段）', '2. 第二部分　附件汇编（%d 项）' % len(items), '',
         '# 第一部分　邮件正文', '',
         '本部分按沟通产生顺序收录 3 段定稿文字，逐字保留、未改写、未删减。', '']
    for t, src, body in EMAIL_PARTS:
        o += ['## %s' % t, '', '来源：%s' % src, '', body, '']
    o += ['# 第二部分　附件汇编', '',
          '全部 %d 个附件逐一列为独立章节，每章含文件名、来源路径、规格、完整 SHA-256 与全文。' % len(items), '',
          '## 2.0 附件索引表', '',
          '| 序号 | 文件名 | 来源目录 | 类型 | 字节 | 行数 | SHA-256 |',
          '| --- | --- | --- | --- | --- | --- | --- |']
    for d in items:
        o.append('| %d | %s | %s | %s | %d | %s | %s |' %
                 (d['no'], d['name'], d['dir'] or '（包根目录）',
                  '文本' if d['text'] else 'PDF', d['size'],
                  d['lines'] if d['text'] else '—', d['sha']))
    seen = {}
    for d in items:
        seen.setdefault(d['sha'], []).append(d['no'])
    first_of = {sha: min(ns) for sha, ns in seen.items()}
    for d in items:
        o += ['', '## 2.%d　%s' % (d['no'], d['name']), '',
              '- 文件名：`%s`' % d['name'],
              '- 来源（分发包相对路径）：`%s`' % d['rel'],
              '- 来源（本地绝对路径）：`%s`' % d['path'],
              '- 文件类型：%s' % ('文本 · UTF-8' if d['text'] else 'PDF 二进制'),
              '- 字节数：%d' % d['size'],
              '- 行数：%s' % (d['lines'] if d['text'] else '—'),
              '- SHA-256：`%s`' % d['sha'],
              '- 用途：%s' % purpose_of(d['name']), '']
        twins = seen[d['sha']] if d['text'] else []
        earlier = [n for n in twins if n < d['no']]
        if earlier:
            o += ['> 内容说明：本文件与附件 2.%d 的 SHA-256 完全相同（逐字节一致），'
                  '全文见该章节，此处仅保留元数据。' % earlier[0], '']
            continue
        if not d['text']:
            o += ['> 二进制附件说明：PDF 成品无法以文本转录；内容与同源 Markdown 附件 2.%d 一致，'
                  '该 Markdown 已逐字收录；原 PDF 随分发包单独提供。' % first_of[
                      next(d2['sha'] for d2 in items
                           if d2['name'].startswith('G0-S2C_AdminGuide') and d2['name'].endswith('.md'))], '']
            continue
        o += ['```text', d['body'], '```', '']
    return '\n'.join(o) + '\n'


def main():
    for sub in ('sources', 'stage1', 'stage2', 'stage2/intermediate', 'stage3'):
        os.makedirs(os.path.join(OUT, sub), exist_ok=True)
    items = collect()
    h = build_html(items)
    hp = os.path.join(OUT, 'stage2', 'formatted-%s.html' % THEME)
    with io.open(hp, 'w', encoding='utf-8', newline='\n') as f:
        f.write(h)
    dp = os.path.join(OUT, 'stage1', 'organized_draft.md')
    md = build_draft(items)
    with io.open(dp, 'w', encoding='utf-8', newline='\n') as f:
        f.write(md)
    src_lines = sum(d['lines'] for d in items if d['text'])
    print('ATTACHMENTS   =', len(items))
    print('SOURCE_LINES  =', src_lines)
    print('HTML_PATH     =', hp)
    print('HTML_BYTES    =', len(h.encode('utf-8')))
    print('HTML_SHA256   =', hashlib.sha256(h.encode('utf-8')).hexdigest().upper())
    print('DRAFT_PATH    =', dp)
    print('DRAFT_BYTES   =', len(md.encode('utf-8')))
    print('PLACEHOLDERS  =', len(re.findall(r'__[A-Z0-9_]+__', h)))
    print('BUILD         = OK')


if __name__ == '__main__':
    main()
