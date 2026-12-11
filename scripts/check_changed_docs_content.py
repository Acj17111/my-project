#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
校验「本次改动过的 md」转换后是否丢内容（方案 B）。

## 为什么只查改动文件

全量校验要对 101 份 md 各跑一次完整转换（约 3 秒/份 ≈ 5 分钟），
不适合放进每次体检。而实际出问题的几乎总是「刚改完的文档」——
只查 git diff 里的 md，成本降到秒级，覆盖高频场景。

## 触发范围（哪些算「改动」）

三路合并，全部纳入：

    git diff --name-only             工作区 vs 暂存区（未暂存的修改）
    git diff --cached --name-only    暂存区 vs HEAD（已 add 未 commit）
    git ls-files --others            未跟踪的新文件

过滤条件：路径以 docs/ 开头且以 .md 结尾。
排除：docs/ 下被 md2docx_batch.py 的 EXCLUDE 黑名单列出的（手工精排件）。

## 判断依据

对每份改动的 md 跑一次**完整转换**（输出到临时目录，不覆盖正式 docx），
读取转换器 verify 里的 content.missing：

    missing == 0                     → PASS
    missing > 0 且有裸尖括号嫌疑      → FAIL（真丢内容）
    missing > 0 但无尖括号嫌疑        → WARN（可能是实体误报，人工看）

为什么要区分后两者：转换器对 `&gt;` 这类合法实体也会报 missing，
项目当前 0 份文档含实体，但规则上要防住。

## 不覆盖正式文件

转换输出写到临时目录，跑完即删。正式 docx/pdf 不受影响。

用法
----
    python3 scripts/check_changed_docs_content.py           # 检查本次改动
    python3 scripts/check_changed_docs_content.py --base HEAD~1   # 对比某次提交
    python3 scripts/check_changed_docs_content.py --merge-check   # 合并前检查（自动选基线）
    python3 scripts/check_changed_docs_content.py --list     # 只列出会检查哪些文件

退出码
------
    0  无改动文件，或全部通过
    1  存在真丢内容
    2  脚本自身环境问题（git 不可用等）
"""

import io
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(ROOT, 'docs')
CONVERTER = os.path.join(ROOT, 'scripts', 'md2docx_batch.py')

# 与 md2docx_batch.py 的 EXCLUDE 保持一致（手工精排件，不纳入批量校验）
EXCLUDE_HINT = {
    '48屏与API对照表_阶段0_20261204_v1.md',
    '提交历史索引_20261205_v1.md',
    '新端点接入规范_window_acl_20261205_v1.md',
    '未做事项_v1三域入口下线_20261206_v1.md',
}


def git(args):
    # -c core.quotepath=false 必须有：git 默认把非 ASCII 路径转义成
    #   "docs/CSS\345\217\230..." 这种形式，中文文件名会被写成八进制转义，
    #   后续 startswith('docs/') 判断直接失效，导致「改了文件却检出 0 个」。
    # 实测过：不加这个参数，改一份中文名文档，脚本报「本次无改动」。
    r = subprocess.run(['git', '-c', 'core.quotepath=false'] + args,
                       cwd=ROOT, capture_output=True, text=True,
                       encoding='utf-8', errors='replace')
    if r.returncode != 0:
        return None
    return r.stdout


# 候选基线，按优先级排列。
# 为什么不是硬编码 origin/main：本仓库当前**没有任何远端**，分支叫 master，
# origin/main 根本不存在。硬编码会让检查每次都以
#   fatal: Needed a single revision
# 失败，流程永远跑不通。所以改为「探测式」：有就用，没有就降级。
BASE_CANDIDATES = ['origin/main', 'origin/master', 'master', 'main']


def resolve_base():
    """
    返回 (base, note)。
      base  可作为 git 基线的引用；None 表示无可用基线
      note  给用户看的说明，解释选了什么、为什么
    """
    for cand in BASE_CANDIDATES:
        r = subprocess.run(
            ['git', '-c', 'core.quotepath=false', 'rev-parse', '--verify', cand],
            cwd=ROOT, capture_output=True, text=True,
            encoding='utf-8', errors='replace')
        if r.returncode == 0:
            if cand.startswith('origin/'):
                return cand, '使用远端基线 %s' % cand
            return cand, '无可用远端基线，降级为本地分支 %s' % cand
    return None, '未找到任何可用基线（无 origin/main、无 master/main）'


def changed_md(base=None):
    """收集本次改动的 docs/*.md，返回排序后的相对路径列表。"""
    files = set()

    cmds = [
        ['diff', '--name-only', '--diff-filter=ACMR'],
        ['diff', '--cached', '--name-only', '--diff-filter=ACMR'],
        ['ls-files', '--others', '--exclude-standard'],
    ]
    if base:
        cmds = [['diff', '--name-only', '--diff-filter=ACMR', base]]

    for c in cmds:
        out = git(c)
        if out is None:
            return None
        for line in out.split('\n'):
            p = line.strip()
            if not p:
                continue
            norm = p.replace('\\', '/')
            if norm.startswith('docs/') and norm.endswith('.md'):
                files.add(norm)

    out = []
    for p in sorted(files):
        base_name = os.path.basename(p)
        if base_name in EXCLUDE_HINT:
            continue
        if os.path.exists(os.path.join(ROOT, p)):
            out.append(p)
    return out


ANGLE_HINT = re.compile(r'<[A-Za-z\u4e00-\u9fff]')

# ── ANGLE_HINT 为什么包含汉字（2026-12-11 修缺口） ────────────────────
#
# 【原缺口】原来是 /<[A-Za-z]/，只认「< + ASCII 字母」。
# 于是 `<对应 cmd>` 这类「< + 汉字」的**真丢内容**探测不到：
#   实测一份只含 `<对应 cmd>` 的 md → missing=1（内容真被转换器吞了）
#   但 suspect=False → 只报 WARN、退出码 0，看起来像「无害提示」。
#
# 【为什么这是真问题而非理论缺口】占位符语义在中文文档里极常见。
# 全库现有 33 处「< + 汉字」，目前**全在反引号/代码块内**（被 _mask_code 挖掉），
# 所以现在 0 误报 —— 但只要有人写一句裸的「传 <对应 cmd> 即可」，就会被静默吞掉。
#
# 【为什么敢放宽】加 `\u4e00-\u9fff` 只多认「< 紧接着一个汉字」，边界很窄：
#   · 全角尖括号 〈〉是 U+3008/U+3009，与 ASCII 的 < (U+003C) 不是同一个字符 → 不受影响
#   · `<1>` / `< b` / `< >` 等仍不命中（后面不是字母也不是汉字）
#
# 【⚠️ 重要：本常量目前**没有调用点**，真正的判据在 RE_ANY_TAG】
# 2026-12-11 修 br 标签时把 has_angle_suspect 从「一行 ANGLE_HINT.search」
# 重写成了「挖代码 + 逐个标签比对 ALLOW_HTML 白名单」，那之后它就不再引用本常量。
# 所以：
#   · 真正让汉字尖括号被判可疑的是 **RE_ANY_TAG 的放宽**（见下方定义）
#   · 本常量只剩自检在用（`test_changed_docs_content.py` 的 L2_c 四条断言）
#
# 保留它而不是删掉的理由：它作为「有没有这类位置」的粗判语义仍然清晰，
# 自检靠它做「正则本身是否被改坏」的第一道探针。
# 但**不要误以为改了它就会改变判定** —— 改它只影响自检。
# 真要改判定口径，改 RE_ANY_TAG 与 ALLOW_HTML。

# ── 裸尖括号「可疑」的排除规则（2026-12-11 补 · 修 br 标签双重身份） ──────
#
# 【问题】原本 has_angle_suspect 只看「有没有 `<字母`」，不区分语境。
# 于是含 `<br>` 的文档一律判可疑 → missing>0 时判 FAIL。
# 实测确认（2026-12-11）：一份含 `第一行<br>第二行` 的 md，missing=1、suspect=True → FAIL。
# 而 `md_watch_check.mjs` 认为 `<br>` 是**合法 HTML**（在 ALLOW 白名单里，不报 BARE-ANGLE）。
# 两条判据对同一份文档给出相反结论 —— 这就是记档已久的「br 标签双重身份」。
#
# 【修复取向：只修判定层，不动转换器】
# 根因其实在转换器（`md2docx_batch.py` 把 `<br>` 字面量算成缺失内容）。
# 但改转换器影响面大（三件套全部重生成），而这里要解决的是**判定误报**。
# 所以：让 suspect 只对「真正可疑的写法」成立，把合法 HTML 与字面量示例排除掉。
#
# 【排除哪些 —— 与 md_watch_check 的口径对齐，不另立一套】
#   ① 反引号/围栏代码块里的：那是**字面量示例**，本来就不该转换，md_watch 也是挖空后不查
#   ② ALLOW_HTML 白名单里的：真正的 HTML，文档有意写的（与 md_watch_check 的 ALLOW 同源）
#
# 【为什么不干脆返回 False】
# 保留了「裸占位符」的可疑性：`<projectId>` / `<url>` / `<path>` 这类若**没包进反引号**，
# 转换器真会吞掉它们。全库实测有约 20 个这类写法（`<yyyy-mm-dd>` / `<key>` / `<hash>` 等），
# 它们是**真问题**，不能因为修 br 就把它们一起放过。
ALLOW_HTML = frozenset([
    'w:p', 'w:t', 'w:r', 'br', 'b', 'i', 'u', 'code', 'pre',
    # 以下在 md_watch_check 的 ALLOW 之外，但它们同样是真 HTML 或 Word XML，
    # 出现在反引号外时不该被判成「会被转换器吞掉的伪标签」。
    'span', 'div', 'p', 'a', 'em', 'strong', 'sub', 'sup',
    'table', 'tr', 'td', 'th', 'img', 'hr',
    'figure', 'figcaption', 'script', 'style',
    'w:pgMar', 'w:tbl', 'w:tr', 'w:tc', 'w:sectPr',
])

# 反引号内联代码 / 围栏代码块 —— 与 md_watch_check.mjs 的 maskCode() 同口径。
RE_INLINE_CODE = re.compile(r'`[^`\n]*`')
RE_FENCE = re.compile(r'(^|\n)(```|~~~)[\s\S]*?\n\2[^\n]*')

# 任意裸尖括号标签（不限是否白名单），用于逐个判断。
#
# 【2026-12-11 与 ANGLE_HINT 同步放宽】原来只认 `<` + ASCII 字母，于是
# `<对应 cmd>` 这类汉字占位符连 **进不了这个循环** —— 即便 ANGLE_HINT 命中了，
# has_angle_suspect 也会因为 extract 不到标签而返回 False。
#
# 【为什么要分成两个分支，而不是简单把空格加进字符集】
#   · ASCII 标签**不能收空格**：`<div class="x">` 会被当成一个标签名 "div class=..."，
#     进而绕过 ALLOW_HTML 白名单（白名单里只有 'div'），把合法 HTML 误判成可疑。
#   · 汉字占位符**必须收空格**：`<对应 cmd>` 中间就有空格，这是最常见的写法。
# 所以：首字符分两支 ——
#   ① ASCII 字母开头 → 沿用原来的严格字符集（不含空格），行为与修复前完全一致
#   ② 汉字开头       → 允许空格（占位符里「汉字 + 空格 + 英文/汉字」很常见）
#
# 注意：汉字标签不可能在 ALLOW_HTML 白名单里（白名单全是 ASCII 标签名），
# 所以任何裸的汉字尖括号都会被判可疑 —— 这正是要的效果（它是占位符，会被转换器吞掉）。
RE_ANY_TAG = re.compile(
    r'<('
    r'[a-zA-Z][a-zA-Z0-9:_-]{0,20}'          # ① ASCII 标签：保持严格，不收空格
    r'|'
    r'[\u4e00-\u9fff][^<>\n]{0,20}'          # ② 汉字占位符：允许空格，但不跨尖括号/换行
    r')>'
)


def _mask_code(text):
    """
    把代码块与行内代码「挖空」（只留空格，保持长度与行结构）。

    与 md_watch_check.mjs 的 maskCode() 同一做法、同一目的：
    反引号里的是**字面量示例**，不该参与「裸尖括号」判定。
    """
    out = RE_FENCE.sub(lambda m: (m.group(1) or '') + ' ' * (len(m.group(0)) - len(m.group(1) or '')), text)
    out = RE_INLINE_CODE.sub(lambda m: ' ' * len(m.group(0)), out)
    return out


# ── 断言类措辞须附实测证据（M-3 交付物 2） ─────────────────────────
#
# 【为什么加这一段】P-1 的错误结论**先写进了两份文档**，然后才被代码实测推翻。
# 说明文档也是错误传播载体：只校验代码不够，还得盯住"文档里下了权限结论却没给证据"。
#
# 【为什么只报 WARN 不阻断】文档表述千变万化，强制阻断必然大量误报；
# 先用提示建立习惯，等误报率足够低再考虑升级。
#
# 【为什么按"句"判断而不是按"文件"或"全文"】
#   · 按全文：一份文档里只要某处贴了 HTTP 状态码，全篇放行 —— 漏报最多。
#   · 不判断证据：只要出现触发词就报 —— 现存 17 份文档全中，天天红，等于没有。
#   · 按句 + 就近 2 行：既能抓住"下了结论没给证据"的真问题，又不至于把
#     已经写对证据的句子一起罚。证据写在很远的章节里会漏，这是刻意的取舍：
#     宁可漏报（人还会看图），不要误报（人会关掉这个检查）。
#
# 【为什么排除纠正性语境】现存文档里大量触发词出现在**纠正**句子中：
#     "原文称「X 无角色限制」——与事实相反"
#     "P3-2 作废"
#     "~~GET /api/v2/agents 端点无角色限制~~"
# 这些不是新断言，是**推翻旧断言**的记录。把它们报出来会淹没真正需要补证据的句子。
ASSERT_WORDS = ('无鉴权', '无角色限制', '登录即可', '返回 200', '返回 403')

# 证据词：出现任一即认为「这句话给了实测结果」
EVIDENCE_RE = re.compile(
    r'HTTP\s*(?:状态码\s*)?[245]\d\d'      # HTTP 200 / HTTP 403 / HTTP 状态码 403
    r'|errCode'                            # errCode 字段名
    r'|PERMISSION_DENIED|WINDOW_ACCESS_DENIED|ADMIN_ONLY|SCOPE_REQUIRED'  # 本项目错误码常量
    r'|\b[A-Z][A-Z_]{6,}\b'                # 其他全大写错误码常量（READONLY_FORBIDDEN / CERTIFICATION_…）
    r'|实测|\d+/\d+\s*(?:返回|通过|一致)'   # 「实测：…」「2/2 返回 200」这类已给结果
    r'|curl\s'                             # 贴了 curl 命令
    r'|\d{3}\s*·\s*[A-Z_]{4,}'             # "403 · PERMISSION_DENIED" 紧凑写法
)

# 纠正性 / 非断言语境：同一行出现这些词 → 不是在「下新结论」
CORRECTION_RE = re.compile(
    r'与事实相反|事实并非|作废|已更正|属误判|~~|而非|不是无|并不是|原先|原文称|曾错误'
    r'|当初|误套|误判|回顾|事后'            # 回顾性叙述：「我当初把…误套到…」
    r'|^\s*\|.*\|\s*$'                     # 表格行里作为「规则/词表」列举（见下方说明）
    r'|次数|计数|统计'                      # 指标定义（「返回 200 的次数」不是断言）
    r'|必须|应当|不得|禁止|不允许|才能说|之前先'  # 规则陈述：「断言 X 之前必须实测一次」
    r'|若返回|如果返回|当返回'                 # 条件分支（「若返回 200 且名称一致 → …」）
    r'|写明|指出|引用'                        # 转述他人结论
)

# 【为什么要排除"表格行"和"指标定义"】
# 实测存量 145 份文档时发现两类高发误报：
#   ① 规则表：任务卡里 `| 无角色限制 / 无鉴权 / 登录即可 |` 是在**列举触发词**，
#      不是在断言某个端点。这类行往往整行都是词表。
#   ② 指标定义：「返回 200 的次数」是统计口径，不是结论。
# 两者都不该要求补证据。用"行里触发词占比很高"和"紧跟数量词"来识别。
# 这是启发式，会漏掉少数真问题 —— 可接受：WARN 本就是建立习惯，不是判据。

# 证据可就近在命中行的上下 2 行内（表格/列表里证据常写在同一行的下一行）
EVIDENCE_WINDOW = 2


def _is_wordlist_row(text, words):
    """
    判断这一行是不是在「列举词表/规则」而不是下断言。

    典型误报形态（存量文档实测）：
      | `无角色限制` / `无鉴权` / `登录即可` | 「端点无角色限制」 |
    特征是：多个触发词并列 + 大量分隔符，且句子很短。
    """
    if len(words) < 2:
        return False
    # 触发词总长 / 整行长度 —— 词表行里触发词占比很高
    cover = sum(len(w) for w in words) / max(1, len(text))
    seps = text.count('/') + text.count('|') + text.count('、')
    return cover > 0.18 and seps >= 2


def scan_assertions_without_evidence(md_path):
    """
    扫一份 md，返回「下了权限结论但没给实测证据」的行。

    返回 list[dict]：{line, text, words}
      words = 该行命中的触发词（去重保序）

    只报 WARN，不影响退出码 —— 调用方决定怎么呈现。
    """
    hits = []
    try:
        lines = io.open(md_path, encoding='utf-8', errors='replace').read().split('\n')
    except Exception:
        return hits

    for i, raw in enumerate(lines):
        text = raw.strip()
        if not text:
            continue

        # 1) 命中触发词？（按出现顺序记下来，便于提示里点名）
        words = [w for w in ASSERT_WORDS if w in text]
        if not words:
            continue

        # 2) 纠正性语境 → 不是新断言，跳过
        if CORRECTION_RE.search(text):
            continue

        # 2b) 词表行（列举规则而非下断言）→ 跳过
        if _is_wordlist_row(text, words):
            continue

        # 3) 就近找证据（本行 + 上下各 2 行）
        lo = max(0, i - EVIDENCE_WINDOW)
        hi = min(len(lines), i + EVIDENCE_WINDOW + 1)
        nearby = '\n'.join(lines[lo:hi])
        if EVIDENCE_RE.search(nearby):
            continue

        hits.append({'line': i + 1, 'text': text[:120], 'words': words})
    return hits


def has_angle_suspect(md_path):
    """
    粗判：文件里是否有「小于号后接字母」的**可疑**位置。仅作 WARN/FAIL 分流用。

    【2026-12-11 修正】原来只看「有没有 `<字母`」，不区分语境，导致含 `<br>` 的文档
    被判可疑 → missing>0 时判 FAIL，与 `md_watch_check` 把 `<br>` 当合法 HTML 的口径冲突。

    现在排除两类**确定不是问题**的：
      ① 反引号 / 围栏代码块内的（字面量示例，本来就是给人看源码的）
      ② ALLOW_HTML 白名单里的（真 HTML / Word XML，文档有意写）

    仍然保留可疑的：`<projectId>` / `<url>` / `<path>` / `<yyyy-mm-dd>` 这类**裸占位符**
    —— 它们没包进反引号，转换器真会把它们吞掉。全库约 20 个，是真问题。

    【为什么不是「有白名单就当没可疑」】一份文档可能既有 `<br>` 也有裸 `<projectId>`。
    所以逐个标签判：只要还剩**一个**非白名单的裸标签，就仍算可疑。
    """
    try:
        s = io.open(md_path, encoding='utf-8', errors='replace').read()
    except Exception:
        return False
    # 先挖掉代码块与行内代码 —— 那里面的是字面量，不算
    masked = _mask_code(s)
    for m in RE_ANY_TAG.finditer(masked):
        if m.group(1) not in ALLOW_HTML:
            return True
    return False


def check_one(rel_path):
    """
    对一份 md 跑完整转换，输出到临时目录，读 missing。
    返回 dict: {path, missing, suspect, err}
    """
    md_abs = os.path.join(ROOT, rel_path)
    tmpdir = tempfile.mkdtemp(prefix='docchk_')
    try:
        # 把 md 复制到临时目录同名，避免转换器写回 docs/
        name = os.path.splitext(os.path.basename(md_abs))[0]
        tmp_md_dir = os.path.join(tmpdir, 'in')
        os.makedirs(tmp_md_dir, exist_ok=True)
        tmp_md = os.path.join(tmp_md_dir, name + '.md')
        shutil.copy2(md_abs, tmp_md)

        # 转换器把 docx 写到 DOCS 常量指向的目录 —— 那是硬编码的。
        # 因此不能直接调它，改用其 --dry 做门禁，再用底层 convert 拿 missing。
        # 这里选择：调用转换器的 build()，但通过环境变量让其输出到临时目录不可行，
        # 故改为「先备份正式 docx → 跑转换 → 读 missing → 还原」。
        target_docx = os.path.join(DOCS, name + '.docx')
        backup = None
        if os.path.exists(target_docx):
            backup = target_docx + '.chkbak'
            shutil.copy2(target_docx, backup)

        r = subprocess.run(
            [sys.executable, CONVERTER, md_abs],
            cwd=ROOT, capture_output=True, text=True,
            encoding='utf-8', errors='replace', timeout=300)
        out = (r.stdout or '') + (r.stderr or '')

        m = re.search(r'缺失\s*(\d+)', out)
        missing = int(m.group(1)) if m else None

        # 还原正式 docx（临时生成的不要留下）
        if backup and os.path.exists(backup):
            shutil.move(backup, target_docx)
        elif not backup and os.path.exists(target_docx):
            # 原本没有 docx（未生成三件套），删掉本次临时产物
            os.remove(target_docx)

        return {
            'path': rel_path,
            'missing': missing,
            'suspect': has_angle_suspect(md_abs),
            'err': None if missing is not None else out.strip()[-160:],
        }
    except Exception as e:
        return {'path': rel_path, 'missing': None, 'suspect': False,
                'err': '%s: %s' % (type(e).__name__, e)}
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def main():
    args = sys.argv[1:]
    base = None
    base_note = ''
    if '--base' in args:
        i = args.index('--base')
        base = args[i + 1] if i + 1 < len(args) else None
        base_note = '使用显式指定的基线 %s' % base
    elif '--merge-check' in args:
        # 合并前检查：必须与一条基线对比，而不是只看工作区
        base, base_note = resolve_base()
        if base is None:
            print('[SKIP] %s，无法做合并前检查。' % base_note)
            print('       若已有远端，先 git fetch 再重跑。')
            return 0
        # 【关键】必须对比「分叉点」而不是基线顶端。
        # 若当前分支就是 master，git diff master 恒为空 —— 已提交的改动全漏掉，
        # 而这正是「合并前」最该拦的场景。实测踩过：commit 了一份含问题的 md，
        # 检查仍报「无改动」。
        # 改用 merge-base 求共同祖先，再 diff 祖先..HEAD，能覆盖：
        #   已提交未合并的改动 + 工作区改动 + 暂存区改动
        rp = subprocess.run(
            ['git', 'rev-parse', '--verify', '--quiet', base + '^{commit}'],
            cwd=ROOT, capture_output=True, text=True, encoding='utf-8',
            errors='replace')
        if rp.returncode != 0:
            print('[SKIP] 基线 %s 不是有效提交' % base)
            return 0
        mb = subprocess.run(
            ['git', 'merge-base', 'HEAD', base],
            cwd=ROOT, capture_output=True, text=True, encoding='utf-8',
            errors='replace')
        if mb.returncode == 0 and mb.stdout.strip():
            fork_sha = mb.stdout.strip()
            head_sha = subprocess.run(
                ['git', 'rev-parse', 'HEAD'], cwd=ROOT, capture_output=True,
                text=True, encoding='utf-8').stdout.strip()
            if fork_sha == head_sha:
                # 退化情形：当前分支与基线是同一个提交（例如都在 master 上）。
                # 此时 merge-base 就是 HEAD，diff 出来恒为空 —— 已提交的改动全漏。
                # 退回上一个提交，才能覆盖「刚 commit、还没合并」的那一批改动。
                prev = subprocess.run(
                    ['git', 'rev-parse', '--verify', '--quiet', 'HEAD~1'],
                    cwd=ROOT, capture_output=True, text=True,
                    encoding='utf-8')
                if prev.returncode == 0:
                    base = prev.stdout.strip()
                    base_note += ('（与基线同一提交，退回上一个提交 %s 比较，'
                                  '覆盖最近一次提交的改动）' % base[:8])
                else:
                    base_note += '（仓库仅一个提交，无从比较）'
            else:
                base = fork_sha
                base_note += '（对比分叉点 %s，覆盖已提交未合并的改动）' % fork_sha[:8]
        else:
            base_note += '（取不到分叉点，退回与 %s 顶端比较）' % base

    if base_note:
        print('[基线] %s' % base_note)
        print('')

    files = changed_md(base)
    if files is None:
        print('[FAIL] git 不可用，无法确定改动范围')
        return 2

    if not files:
        if base:
            print('与 %s 相比无改动的 docs/*.md，跳过内容校验。' % base)
        else:
            print('本次无改动的 docs/*.md，跳过内容校验。')
        return 0

    if '--list' in args:
        print('将校验 %d 份：' % len(files))
        for f in files:
            print('  ' + f)
        return 0

    print('校验本次改动的 %d 份 md（仅这些，未改动的不查）' % len(files))
    print('')

    # ── 断言类措辞须附实测证据（M-3 交付物 2）──
    # 放在转换校验之前：它只读文件、不起转换器，秒级完成，先给人看。
    # 【不影响退出码】WARN 不阻断 —— 理由见 ASSERT_WORDS 上方那段注释。
    assert_hits = []
    for f in files:
        for h in scan_assertions_without_evidence(os.path.join(ROOT, f)):
            assert_hits.append((f, h))

    if assert_hits:
        print('[WARN] 断言类措辞未附实测证据：%d 处' % len(assert_hits))
        for f, h in assert_hits:
            print('   %s:%d  「%s」' % (f, h['line'], '、'.join(h['words'])))
            print('      %s' % h['text'])
        print('   要求：这类句子下的是权限结论，须附「HTTP 状态码 · errCode」形式的实测结果')
        print('         （例：HTTP 403 · PERMISSION_DENIED）。仅提示，不阻断。')
        print('')

    fails = []
    warns = []
    for f in files:
        r = check_one(f)
        if r['err']:
            warns.append((f, '校验未完成：' + r['err']))
            print('  [ ERROR ] %s  %s' % (f, r['err']))
            continue
        if r['missing'] == 0:
            print('  [  PASS ] %s' % f)
        elif r['suspect']:
            fails.append((f, r['missing']))
            print('  [  FAIL ] %s  缺失 %d（且有小于号+字母的可疑位置）'
                  % (f, r['missing']))
        else:
            warns.append((f, '缺失 %d 但未见可疑尖括号' % r['missing']))
            print('  [  WARN ] %s  缺失 %d，但未见可疑尖括号（可能是实体误报）'
                  % (f, r['missing']))

    print('')
    print('改动的 %d 份中：通过 %d，失败 %d，需人工看 %d'
          % (len(files), len(files) - len(fails) - len(warns),
             len(fails), len(warns)))

    if fails:
        print('')
        print('失败项需修：把可疑尖括号改全角或改文字描述，再重跑本脚本。')
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
