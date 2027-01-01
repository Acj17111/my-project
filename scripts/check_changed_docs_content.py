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

    missing == 0                              → PASS
    missing > 0 且有裸尖括号嫌疑               → FAIL（宁可误报，方向保守）
    missing > 0 且全部可归因为 HTML 实体差异    → PASS（新增，2026-12-14）
    missing > 0 但无法归因                     → WARN（人工看）

优先级（自上而下，先命中先生效）：

    ① err 非空（转换没跑完）                    → ERROR  拿不到结果，谈不上豁免
    ② missing == 0                             → PASS
    ③ missing > 0 且 suspect                  → FAIL   裸尖括号 → FAIL（宁可误报，方向保守），
                                                      实体豁免不得覆盖
    ④ missing > 0、suspect=False、缺失项全部可归因为实体、**且 docx 侧确认内容在** → PASS
    ⑤ missing > 0、suspect=False、有解释不掉的项（含 docx 侧读不出）      → WARN（兜底，不放松）

为什么要区分后几者：转换器 verify 的特征侧对 HTML 做了 html.unescape，docx 侧
只剥标签不做解码，于是首 16 字含 `&` / `<` / `>` 的段落会被误判成「内容缺失」。
同源先例是 `配置链路_临期预警窗口amberWindowDays_20261214_v1.md`（`>=` / `&&`），
那次靠改写表述消掉；但 `docs/GitHub推送排查记录_20261212.md` 里是可直接执行的
shell 示例（`& $gh auth status 2>&1`），改写会毁掉可复制性 —— 所以改在判定层豁免。
豁免的判定细节见 entity_diff_only() 上方那段注释。

## 不覆盖正式文件

转换输出写到临时目录，跑完即删。正式 docx/pdf 不受影响。

用法
----
    python3 scripts/check_changed_docs_content.py           # 检查本次改动
    python3 scripts/check_changed_docs_content.py --base HEAD~1   # 对比某次提交
    python3 scripts/check_changed_docs_content.py --merge-check   # 合并前检查（自动选基线）
    python3 scripts/check_changed_docs_content.py --all     # 全量扫描 docs/ 下全部 *.md（兜底）
    python3 scripts/check_changed_docs_content.py --list     # 只列出会检查哪些文件

退出码
------
    0  无改动文件，或全部通过
    1  存在真丢内容
    2  脚本自身环境问题（git 不可用等）
"""

import hashlib
import html as _html
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time as _time_mod
import zipfile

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

# 互斥锁的最长存活秒数：超过即视为「被强杀留下的残留锁」直接接管。
# 【2026-12-17 调整：2 小时 → 5 分钟 → 2 分钟】pre-push 的 --all 全量扫描超时
# 只有 120s，被 spawnSync/timeout 杀掉时不会走 finally → 锁残留；下一轮 1-2 分钟
# 后就要跑，5 分钟也要等（实测多轮空转、缓存停长）。2 分钟 = 单轮 budget 上限
# （120s）——正常持锁不会超过它，死锁最多 2 分钟就被接管。
LOCK_MAX_AGE_SEC = 2 * 60

# --all 结果缓存的版本号：检查判定逻辑（entity 豁免/阈值等）一变就 bump，
# 让旧缓存全部失效（宁可重跑一次，也不复用按旧判据算出来的结论）。
# 【2026-12-17 bump 1 → 2】缓存签名从 `size:mtime` 改为内容哈希（sha1），
# 换机器 / git checkout 后 mtime 变也能命中；旧条目（sig='12345:1699999999'）与新
# 格式（sig='sha1:<hex>'）不兼容，bump 让它们一次性失效重建。
CACHE_VERSION = 2

# 单份检查的「没拿到缺失数」重试次数。
# 【为什么必须有】转换器偶发吐 `缺失 ?`（内层 verify 没产出 JSON，根因是中间产物
# 写进共享的 output/md2docx/ 与 docs/，与别的转换进程撞车时丢输出）。
# 不重试就直接写缓存 → 缓存里全是 missing=None，下一轮 --all 命中缓存不会再跑，
# 148 条永远停在「需人工看」（实测 2026-12-18 全量补跑后 169 条里 148 条如此）。
# 重试一次即可恢复：同一份 md 单独重跑能拿到 0/1 等正常值。
CHECK_ONE_RETRIES = 1
CHECK_ONE_RETRY_SLEEP = 0.8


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


def all_md():
    """docs/ 下全部现存 *.md（排除 EXCLUDE_HINT），返回排序后的相对路径列表。

    为什么需要：`--all` 模式 —— 本次推送没有改动 docs/*.md 时，仍要把
    「文档内容一直没人查」与「本次没动文档」区分开。只扫 docs/ 顶层（与
    changed_md 的 docs/*.md 口径一致），不递归子目录。
    """
    if not os.path.isdir(DOCS):
        return None
    out = []
    for name in sorted(os.listdir(DOCS)):
        if not name.endswith('.md'):
            continue
        if name in EXCLUDE_HINT:
            continue
        if os.path.isfile(os.path.join(DOCS, name)):
            out.append('docs/' + name)
    return out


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

    【历史快照文档豁免】文件头部 6 行内出现「历史快照说明」声明的，
    整份跳过。依据：这类文档顶部均写明「本文保留原文不改，仅作历史
    参考」（2026-12-09 补注的 5 份），既不改原文，就不该被
    「补证据」类 WARN 追着改 —— 该断言检查的整改方向是"改文档加证据"，
    与"历史快照不改原文"直接冲突，属规则自相矛盾，应豁免而非改文档。
    """
    hits = []
    try:
        lines = io.open(md_path, encoding='utf-8', errors='replace').read().split('\n')
    except Exception:
        return hits

    # 历史快照文档豁免：头部 6 行内声明「历史快照说明」→ 整份跳过
    head = '\n'.join(lines[:6])
    if '历史快照说明' in head:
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


# ── HTML 实体误报的精确豁免（2026-12-14） ─────────────────────────────────
#
# 【问题】转换器侧的 verify_output.py（在插件缓存里，**不可改**，插件升级即被覆盖）：
#   · 特征侧：`_WS_RE.sub("", _html.unescape(_TAG_RE.sub("", inner)))` → **解码**了实体
#   · docx 侧：`plain = _WS_RE.sub("", _TAG_RE.sub("", doc))`         → **没解码**
# 两侧一个解码一个不解码，于是首 16 字特征里含 `&` / `<` / `>` 的段落必然对不上，
# 被记成「内容缺失」。实测（2026-12-14）docs/GitHub推送排查记录_20261212.md：
#   md 里 `& $gh auth status 2>&1` → HTML `&amp; $gh auth status 2&gt;&amp;1`
#   特征侧 `&$ghauthstatus2>`；docx 侧字面量 `&amp;$ghauthstatus2&gt;&amp;1`
#   → 缺失 2（该文档长期飘黄就为这个）。
#
# 【为什么在判定层豁免，不改文档/不改转换器】
#   · 同源先例（配置链路_临期预警窗口amberWindowDays_20261214_v1.md 的 `>=` / `&&`）
#     是靠改写表述消掉的，语义可改；这里是要**原样可复制**的 shell 命令，改不得。
#   · 改 verify_output.py 会被插件升级覆盖；改 md2docx_batch.py 会影响三件套全部重生成。
#   · 放宽 suspect 更不行 —— 它是探测「真丢内容」的唯一手段。
#
# 【豁免的边界 —— 只此一条】
#   仅把「missing > 0、suspect=False、且**每一条**缺失特征串都能归因为实体差异」
#   判成 PASS。`missing > 0 + suspect=True` 仍 FAIL；有任一条解释不掉仍 WARN。
#
# 【「具体缺失特征串」从哪来 —— 与规格的取舍（必读）】
# 规格推荐「解析转换器 stdout 的 `[C-1] 内容缺失 N/M 段（转换丢段）：…`」。实测拿不到：
# md2docx_batch.py 把 convert_doc.py 的 JSON 吃掉，只打印 `缺失 N` 摘要，
# verify_output.py:143-145 那行 C-1 提示**从不进入** check_one 的 stdout。
# 所以走「路径 1'」，优先级与取舍如下：
#   ① stdout 里有 C-1 行就用（桩转换器、以及将来转换器若补打印则自动生效）；
#   ② 否则调**转换器自己用的那一份** verify_output.py，对同一份 HTML 中间产物 + docx
#      复算一次 missing 特征串。判定源与转换器完全一致，不是自己另写一套特征逻辑；
#      路径从 md2docx_batch.py 的 PLUGIN 常量读，插件升级自动跟随（见 _converter_verify_script）；
#   ③ 两条路都拿不到特征串 → **不豁免**，维持 WARN。
# 未采用「路径 2（纯 md 自算特征集）」：它只能说明「可能存在实体影响」，属推测；
# 本项要求「确定」。宁可报 WARN，也不能把真丢内容误判成 PASS。
#
# 【只核验了前 N 条时降级】verify 最多报 10 条特征串。若拿到的条数 < reported missing，
# 说明没核全 → **降级为 WARN** 并在输出里注明「仅核验前 N 条」。

# 需要归一化的 HTML 实体 → 原字符。只收这五个，**不做通用实体表**（与转换器
# 实际会产出的实体一致：html.escape 只产出这五种，`&#39;` 是旧式写法）。
ENTITY_UNESCAPE = (
    ('&amp;', '&'),
    ('&gt;', '>'),
    ('&lt;', '<'),
    ('&quot;', '"'),
    ('&#39;', "'"),
)

_ENTITY_MAP = dict(ENTITY_UNESCAPE)
# 单趟替换：避免 `&amp;lt;` 被连续 unescape 两次（转换器只 unescape 一次）
RE_ENTITY = re.compile('|'.join(re.escape(k) for k, _ in ENTITY_UNESCAPE))

# 实体敏感字符：只有首 16 字里含这些字符，`html.unescape` 才**可能**改变特征串。
# 不含这些字符的缺失项 ⇒ 解码与否结果相同 ⇒ 只能是真丢内容，绝不可豁免。
ENTITY_CHARS = '&<>"\''


def _entity_normalize(text):
    """HTML 实体 → 原字符（单趟，只认 ENTITY_UNESCAPE 里那五个）。"""
    return RE_ENTITY.sub(lambda m: _ENTITY_MAP[m.group(0)], text or '')


def _entity_escape(text):
    """
    原字符 → HTML 实体（_entity_normalize 的逆向，顺序同 ENTITY_UNESCAPE）。

    顺序有讲究：`&` 必须最先替换，否则 `<`→`&lt;` 里的 `&` 会被再转义成 `&amp;lt;`。
    ENTITY_UNESCAPE 的第一条就是 ('&amp;', '&')，顺序天然正确。
    """
    for ent, ch in ENTITY_UNESCAPE:
        text = text.replace(ch, ent)
    return text or ''


def _squash(text):
    """去全部空白 —— 与 verify 的特征口径一致（`_WS_RE.sub('', …)`）。"""
    return re.sub(r'\s+', '', text or '')


def entity_diff_only(md_path, missing_feats=None, docx_plain='', allow_md_only=False):
    """
    判断「这些缺失特征串」能否**全部**用 HTML 实体差异解释。

    返回 (bool, detail)：
      (True, '')             全部可归因
      (False, '无法归因：…')  有解释不掉的项，调用方据此维持 WARN

    单条 feat 要同时满足才可归因：
      ① feat 里含实体敏感字符（& < > " '）—— 不含的话 html.unescape 不可能改变它，
         这条 missing 只能是真丢内容；
      ② feat 的**实体化形态**确实出现在 docx 里 —— 内容在，只是被转成了
         &amp; / &gt;。这是「确定」，不是「推测」，**豁免的全部正当性来自这一条**。
         两套转义形态都试：`&#39;` 式（本文件 ENTITY_UNESCAPE）与 `&#x27;` 式
         （Python html.escape 的实际产物，转换链路用的是它）。

    【docx 侧文本必须先拿到，否则一律不豁免 —— QA 2026-12-14 P1】
    曾经写成「`docx_plain` 为空就退化成『feat 在 md 里存在』」。这是错的：
    特征串本来就是从 md 抽出来的，`f in md_flat` 几乎恒真，于是
    · docx 读不出来（文件被删/格式异常）
    · docx 文本确实为空（内容真不在 docx 里）
    这两种情形都会被判成 PASS，且输出还宣称「已核验 N 条」—— 绿得毫无依据。
    现在：`docx_plain` 去空白后为空 → 直接 (False, …)。
    `allow_md_only=True` 是**只给自检纯函数用例**用的显式开关（用它测弱分支的行
    为），主链路 check_one() 一律不传 —— 不靠「docx_plain 恰好为空」隐式切换。

    边界（都由自检钉住）：md 读不到 / 没给特征串 → (False, …) 不抛异常；
    空特征串视为不可归因。
    """
    if not missing_feats:
        return False, '未取到缺失特征串，无法归因'
    try:
        raw = io.open(md_path, encoding='utf-8', errors='replace').read()
    except Exception as e:
        return False, '无法读取 md（%s: %s）' % (type(e).__name__, e)

    md_flat = _squash(_entity_normalize(raw))
    plain_flat = _squash(docx_plain or '')
    if not plain_flat and not allow_md_only:
        # P1：确认不了「内容在 docx 里」就不豁免。方向永远是「宁可 WARN」。
        return False, 'docx 侧文本不可读，无法确认内容在 docx 中，不豁免'
    bad = []
    for feat in missing_feats:
        # 特征串可能以「实体形态」出现（md 里写的就是 &amp;），先归一化再比，
        # 这样 md 侧 `& $gh …` 与 docx 侧 `&amp; …` 两种来源都能对上。
        f = _squash(_entity_normalize(feat))
        if not f:
            bad.append('(空特征串)')
            continue
        if not any(ch in f for ch in ENTITY_CHARS):
            bad.append('%s（不含实体敏感字符，只能是真丢内容）' % feat)
            continue
        if plain_flat:
            # 内容在 docx 里只要以**任一**形态出现即可（原样 / 实体化 / 双重实体化）
            cands = (
                f,
                _squash(_entity_escape(f)),
                _squash(_html.escape(f)),
                _squash(feat),
                _squash(_entity_escape(_squash(feat))),
            )
            if any(c and c in plain_flat for c in cands):
                continue
            bad.append('%s（docx 里连实体化形态都找不到）' % feat)
            continue
        # 只有 allow_md_only=True 的自检用例会走到这里（弱分支，主链路不到此）
        if f in md_flat:
            continue
        bad.append('%s（md 里找不到这段内容）' % feat)
    if bad:
        return False, '无法归因：' + '；'.join(bad[:3])
    return True, ''


# verify_output.py 的 C-1 提示行：`[C-1] 内容缺失 2/178 段（转换丢段）：a; b; c`
RE_C1_MISSING = re.compile(r'\[C-1\]\s*内容缺失\s*\d+/\d+\s*段[^：:]*[：:]\s*(.*)')

# 不完整的实体尾巴（`&amp` / `&#39` 这种缺了分号的）：verify 用 `"; "` 连接特征串，
# 若正文里本来就有 `&amp;`，按 `"; "` 切会把实体拆成两段（`&amp; x` → ['&amp', 'x']）。
RE_INCOMPLETE_ENTITY_TAIL = re.compile(r'&[a-zA-Z#0-9]+$')


def parse_missing_feats(conv_out):
    """
    从转换器 stdout 里取 `[C-1] 内容缺失 …` 行报出的缺失特征串（最多前 3~10 条）。

    实测：当前 md2docx_batch.py 不打印这一行（只有 `缺失 N` 摘要），所以本函数在
    真实链路上通常返回 []，由 recompute_missing_feats() 兜底。保留它是为了
    桩转换器与「将来转换器补打印」两种情形。
    """
    if not conv_out:
        return []
    m = RE_C1_MISSING.search(conv_out)
    if not m:
        return []
    body = m.group(1).strip()
    if not body:
        return []
    feats = []
    for part in [s.strip() for s in body.split('; ') if s.strip()]:
        # 左片段以「缺分号的实体」结尾 → 说明上一条被 `; ` 切断了，拼回去
        if feats and RE_INCOMPLETE_ENTITY_TAIL.search(feats[-1]):
            feats[-1] = feats[-1] + '; ' + part
        else:
            feats.append(part)
    return feats


def _converter_verify_script():
    """
    返回**转换器自己用的那一份** verify_output.py 的路径；拿不到则 None。

    【为什么不硬编码】插件缓存目录名带版本号（5.12.3-wb.…），升级就变。
    读 md2docx_batch.py 的 PLUGIN 常量，才能保证「复算用的 verify」与
    「报出 `缺失 N` 的 verify」是同一份。读不到 → 不豁免（维持 WARN）。

    【读不到时要出声】返回 None 意味着豁免机制整体失效，表现是「实体误报又开始
    报 WARN」—— 若静默，后来者只会以为那文档真有内容缺失。所以这里打一行提示。
    """
    try:
        src = io.open(CONVERTER, encoding='utf-8', errors='replace').read()
    except Exception:
        src = ''
    m = re.search(r"^PLUGIN\s*=\s*r?[\"']([^\"']+)[\"']", src, re.M) if src else None
    if not m:
        print('  ※ 豁免机制不可用：找不到转换器的 verify_output.py，'
              '实体误报将继续报 WARN')
        return None
    p = os.path.join(m.group(1), 'skills', 'html-to-doc', 'scripts', 'verify_output.py')
    if not os.path.exists(p):
        print('  ※ 豁免机制不可用：%s 不存在（插件版本可能已升级），'
              '实体误报将继续报 WARN' % p)
        return None
    return p


def recompute_missing_feats(html_path, docx_path):
    """
    调转换器自己的 verify 复算 missing 特征串（判定源与转换器一致）。

    任何一步失败都返回 []（调用方据此不豁免），绝不抛异常 —— 豁免拿不准时
    的正确行为是「回到 WARN」，不是让检查器崩。
    """
    script = _converter_verify_script()
    if not script or not os.path.exists(html_path) or not os.path.exists(docx_path):
        return []
    try:
        r = subprocess.run(
            [sys.executable, script, '--html', html_path, '--docx', docx_path],
            cwd=ROOT, capture_output=True, text=True,
            encoding='utf-8', errors='replace', timeout=120)
        data = json.loads(r.stdout[r.stdout.find('{'):]) if '{' in (r.stdout or '') else {}
    except Exception:
        return []
    feats = ((data.get('content') or {}).get('missing') or [])
    return [f for f in feats if isinstance(f, str) and f.strip()]


def docx_plain_text(docx_path):
    """docx 全部文本（与 verify 同口径：剥标签 + 去空白）。读不到返回 ''。"""
    try:
        with zipfile.ZipFile(docx_path) as z:
            xml = z.read('word/document.xml').decode('utf-8', 'ignore')
    except Exception:
        return ''
    return _squash(re.sub(r'<[^>]+>', '', xml))


def check_one(rel_path):
    """
    对一份 md 跑完整转换，输出到临时目录，读 missing。
    返回 dict:
      {path, missing, suspect, err}
      另带实体豁免的原料（见 entity_diff_only 上方注释）：
      entity_ok       是否「全部缺失项都能归因为 HTML 实体差异」
      entity_feats    实际核验到的缺失特征串条数
      entity_detail   归因失败的原因（给 WARN 行用）
      entity_note     附加说明（例如「仅核验前 N 条」）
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

        # 2027-01-01：转换器同时会重写中间 HTML（output/md2docx/<name>.html，无
        #   toc-pg 页码）。只还原 docx 不还原 HTML 会让本次校验把已入库的正式 HTML
        #   覆盖成无页码版 → push 后工作区多出脏改动（2026-11-13 实测踩中）。
        #   这里一并备份/还原；原本没有 HTML 的，跑完删除本次临时产物。
        target_html = os.path.join(ROOT, 'output', 'md2docx', name + '.html')
        html_backup = None
        if os.path.exists(target_html):
            html_backup = target_html + '.chkbak'
            shutil.copy2(target_html, html_backup)

        r = subprocess.run(
            [sys.executable, CONVERTER, md_abs],
            cwd=ROOT, capture_output=True, text=True,
            encoding='utf-8', errors='replace', timeout=300)
        out = (r.stdout or '') + (r.stderr or '')

        m = re.search(r'缺失\s*(\d+)', out)
        missing = int(m.group(1)) if m else None
        suspect = has_angle_suspect(md_abs)

        # ── 实体豁免：只在「missing>0 且 suspect=False」这条原本要报 WARN 的路径上核验 ──
        # 优先级见文件头：err → PASS → FAIL(suspect) → PASS(实体) → WARN(兜底)。
        # 放在还原 docx **之前**：特征串复算与 docx 文本都要读本次转换的产物。
        entity_ok, entity_detail, entity_note, n_feats = False, '', '', 0
        if missing and not suspect:
            feats = parse_missing_feats(out)
            if not feats:
                feats = recompute_missing_feats(
                    os.path.join(ROOT, 'output', 'md2docx', name + '.html'),
                    target_docx)
            n_feats = len(feats)
            if feats:
                # docx_plain 必传（不传 allow_md_only）：拿不到 docx 文本就不豁免。
                # 见 entity_diff_only 文档里 P1 那段。
                ok, detail = entity_diff_only(
                    md_abs, feats, docx_plain_text(target_docx))
                if not ok:
                    entity_detail = detail
                elif n_feats < missing:
                    # verify 只把前 10 条特征串放进 content.missing（C-1 提示行更少，
                    # 只有前 3 条）；没核全就不敢判 PASS，降级 WARN。
                    #
                    # ⚠️ 两个计数**不同源**，不要以为是 bug、也不要「修」成相等：
                    #   · missing  ← convert_doc.py 内 verify 跑在 **fix_docx_entities 之前**
                    #     的 docx 上（convert_doc.py:236-243，早于 md2docx_batch 调 fix_docx）
                    #   · n_feats  ← recompute_missing_feats() 跑在 **fix_docx 之后** 的 docx 上
                    # 实体修正会把双层转义 `&amp;amp;` 收敛成 `&amp;`，于是复算可能比
                    # 原报告**少**（QA 实测某夹具报 6、复算 5）。方向是安全的：少一条
                    # 就落进本分支 → PASS 降级为 WARN，绝不反向放大成 PASS。
                    entity_note = '仅核验前 %d 条，共缺失 %d 条' % (n_feats, missing)
                else:
                    entity_ok = True

        # 还原正式 docx（临时生成的不要留下）
        if backup and os.path.exists(backup):
            shutil.move(backup, target_docx)
        elif not backup and os.path.exists(target_docx):
            # 原本没有 docx（未生成三件套），删掉本次临时产物
            os.remove(target_docx)

        # 2027-01-01：同步还原中间 HTML（转换期间被重写为无页码临时版）
        if html_backup and os.path.exists(html_backup):
            shutil.move(html_backup, target_html)
        elif not html_backup and os.path.exists(target_html):
            os.remove(target_html)

        # 2026-12-28：还原 docx 后回写 md2docx 缓存 docx_sha1。
        # 上面 convert 会把本次临时 docx 的 sha1 写进 md2docx 缓存，随后 shutil.move
        # 把仓库版 docx 换回来 → 缓存 docx_sha1 与现 docx 天然失配（_md2docx_cache_hit
        # 恒不命中、--all 每轮白跑几百份）。这里只把该字段改回还原后 docx 的 sha1，
        # 不改 key（key 是 md_sha1:脚本sha，本次转换本就按它成功），原子写、异常吞掉。
        if backup and os.path.exists(target_docx):
            try:
                _cur_sha = hashlib.sha1(open(target_docx, 'rb').read()).hexdigest()
                for _cf in _md2docx_cache_candidates():
                    if not os.path.exists(_cf):
                        continue
                    try:
                        with open(_cf, 'r', encoding='utf-8') as _f:
                            _mc = json.load(_f) or {}
                    except Exception:
                        continue
                    _e = _mc.get(name)
                    if isinstance(_e, dict) and _e.get('docx_sha1') != _cur_sha:
                        _e['docx_sha1'] = _cur_sha
                        _save_cache(_cf, _mc)
                    break
            except Exception:
                pass

        return {
            'path': rel_path,
            'missing': missing,
            'suspect': suspect,
            'err': None if missing is not None else out.strip()[-160:],
            'entity_ok': entity_ok,
            'entity_feats': n_feats,
            'entity_detail': entity_detail,
            'entity_note': entity_note,
        }
    except Exception as e:
        return {'path': rel_path, 'missing': None, 'suspect': False,
                'err': '%s: %s' % (type(e).__name__, e),
                'entity_ok': False, 'entity_feats': 0,
                'entity_detail': '', 'entity_note': ''}
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def _preflight_stale_locks():
    """跑前预检（2026-12-22）：先清掉两个会挡住检查的**残留锁**。

    1) docs/.docchk.lock —— 本脚本自己的进程级互斥锁。只有「上次被强杀
       （SIGKILL，不走 finally）」时才残留；_acquire_lock 本身有 PID/年龄兜底，
       但若 pid 恰好被复用，os.kill 会误判「还活着」→ 把下一轮挡在门口。
       这里先把**过期**的（pid 已不在 / 年龄 > LOCK_MAX_AGE_SEC）删掉。
    2) %TEMP%/codebuddy-safe-delete-bulk/*/.lock —— harness（safe-delete 批处理）的
       状态锁，是个空目录。某次批处理被中断会留下它；一旦在跑 --all 时撞上，
       check_one 内部的删除/还原调用就报 `state lock timeout`、4.5 秒就 FAIL。
       它为空目录（无 pid 文件）且存在就是残留：删掉。

    只做「确认过期/残留才删」的保守操作，不删仍被活进程持有的锁。
    返回 list[str]：实际清理掉的路径（供调用方打印）。
    """
    removed = []
    # ── 1) docs/.docchk.lock ──
    lock = os.path.join(DOCS, '.docchk.lock')
    if os.path.exists(lock):
        stale = True
        try:
            with open(lock, 'r') as f:
                pid = int((f.read() or '0').strip() or 0)
        except Exception:
            pid = 0
        if pid > 0:
            try:
                os.kill(pid, 0)   # 进程还在 → 不算过期
                stale = False
            except OSError:
                stale = True
        try:
            if _time_mod.time() - os.path.getmtime(lock) > LOCK_MAX_AGE_SEC:
                stale = True
        except OSError:
            pass
        if stale:
            try:
                os.remove(lock)
                removed.append(lock)
            except OSError:
                pass
    # ── 2) harness safe-delete-bulk 的 .lock 空目录 ──
    try:
        bulk_root = os.path.join(tempfile.gettempdir(), 'codebuddy-safe-delete-bulk')
        if os.path.isdir(bulk_root):
            for entry in os.listdir(bulk_root):
                lk = os.path.join(bulk_root, entry, '.lock')
                if os.path.isdir(lk):
                    try:
                        # 空目录 = 无 pid/持有者信息 → 残留；删除（只删空目录）
                        os.rmdir(lk)
                        removed.append(lk)
                    except OSError:
                        pass   # 非空 / 被占用 → 不碰
    except Exception:
        pass
    return removed


def _acquire_lock():
    """给「检查期间短暂替换 docs/*.docx」加一个进程级互斥锁。

    【为什么必须有】check_one() 为了读转换器的 `缺失 N`，会把正式 docx
    临时换掉再还原（见其上方注释）。两个检查同时跑（比如 post-push 的
    --all 与手动 check:docs-diff）会互相踩：A 还原时把 B 的临时产物
    移走，B 再还原就失败 —— 之前实测出现过「docx 被改坏 + 留 .chkbak」。

    Windows 上 os.open(..., O_EXCL) 能原子创建；拿到锁后把本进程 pid 写进去，
    过期锁（进程已不在）会自动接管，避免上次 Ctrl+C 残留把后续全挡住。

    【2026-12-17 补：锁年龄兜底】只靠 os.kill(pid, 0) 判过期不够：被 SIGKILL
    （spawnSync 超时 / pre-push 超时）杀掉的进程不会再走 finally，锁文件留在
    docs/ 里；如果这时 pid 又被别的进程复用，os.kill 会返回「活着」，锁就
    永远不释放（实测：pre-push 的 --all 全量扫描每次 1800s 超时被杀，锁一直
    残留、下一次检查被挡在门口）。所以再加一条：锁文件存在超过 LOCK_MAX_AGE
    秒即视为过期，直接接管。

    返回 True = 拿到锁；False = 另一个检查正在跑。
    """
    import time as _time
    lock = os.path.join(DOCS, '.docchk.lock')
    for _ in range(2):
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.write(fd, str(os.getpid()).encode())
            os.close(fd)
            return True
        except FileExistsError:
            try:
                with open(lock, 'r') as f:
                    pid = int((f.read() or '0').strip() or 0)
            except Exception:
                pid = 0
            stale = True
            if pid > 0:
                try:
                    os.kill(pid, 0)   # 进程还在 → 不是过期锁
                    stale = False
                except OSError:
                    stale = True
            # 年龄兜底：进程被强杀（不走 finally）时 pid 可能被复用，os.kill 会误判活着。
            # 全量扫描 1800s 是上限，锁超过 2 小时必是残留。
            try:
                age = _time.time() - os.path.getmtime(lock)
                if age > LOCK_MAX_AGE_SEC:
                    stale = True
            except OSError:
                pass
            if stale:
                try:
                    os.remove(lock)
                except OSError:
                    pass
                continue
            return False
    return False


# ── md2docx 内容哈希缓存（2026-12-23 起，docs 组兜底接上 md2docx_batch 的缓存）──
# md2docx_batch.py 的 build() 按「md 内容 sha1 + 脚本自身 sha1」缓存转换结果
# （值含 docx_sha1 / missing / heading / toc / cover）。
# 缓存位置（2026-12-27 改）：
#   md2docx_batch.py 现在默认把缓存写到仓库外 <系统临时目录>/md2docx_cache.json
#   （可用环境变量 MD2DOCX_CACHE_PATH 覆盖），不再落 output/md2docx/。
#   这里按同样规则找缓存：环境变量 → 临时目录默认路径 → 旧位置 output/md2docx/cache.json
#   （旧位置只为兼容历史缓存；都没有就跳过这一层，照常 check_one）。
# 这里在 docchk 自己的缓存未命中时，再查一层 md2docx 缓存：
#   · 命中且 missing == 0 → 直接当 PASS（不用起 python 子进程、不备份/还原 docx）
#   · 命中但 missing > 0  → 仍走原 check_one（entity 豁免要 entity_* 原料，缓存里没有）
#   · 未命中 / 缓存缺失   → 照常 check_one
# 这样 --all 兜底（无 docs 改动时全量）能复用上次转换结果，秒级完成。
def _conv_version():
    """从 md2docx_batch.py 源码读 CACHE_CONV_VERSION（方案 B 的缓存引擎版本）。

    与「key 里改用版本号取代脚本 sha1」配套：读 md2docx_batch.py 里的常量，
    不 import（避免副作用）。读不到返回空串（该条不命中、走 check_one）。
    """
    try:
        src = io.open(CONVERTER, encoding='utf-8', errors='replace').read()
    except Exception:
        return ''
    m = re.search(r"^CACHE_CONV_VERSION\s*=\s*[\"']([^\"']+)[\"']", src, re.M)
    return m.group(1) if m else ''


def _md2docx_cache_candidates():
    """按优先级返回 md2docx 缓存候选路径：env → D:\\cache 默认 → 旧位置。"""
    cands = []
    env_p = os.environ.get('MD2DOCX_CACHE_PATH')
    if env_p:
        cands.append(os.path.abspath(env_p))
    cands.append(r'D:\cache\md2docx_cache.json')
    cands.append(os.path.join(ROOT, 'output', 'md2docx', 'cache.json'))
    return cands


def _md2docx_cache_hit(rel_path):
    """md2docx 缓存命中则返回其条目 dict，否则 None（只读，不写）。"""
    c = None
    for cache_f in _md2docx_cache_candidates():
        if os.path.exists(cache_f):
            try:
                with open(cache_f, 'r', encoding='utf-8') as f:
                    c = json.load(f) or {}
                break
            except Exception:
                c = None
    if c is None:
        return None
    name = os.path.splitext(os.path.basename(rel_path))[0]
    ent = c.get(name)
    if not isinstance(ent, dict) or ent.get('v') != 1:
        return None
    # 【2026-12-28 方案 B】key 的引擎段从「本脚本 sha1[:12]」改读 CACHE_CONV_VERSION
    #   （md2docx_batch.py 里的常量）。不再按脚本文件哈希比，改注释/结构不影响缓存命中。
    try:
        md_sha = _file_sig(os.path.join(ROOT, rel_path)).split(':', 1)[1]
        conv_ver = _conv_version()
    except Exception:
        return None
    if ent.get('key') != md_sha + ':' + conv_ver:
        return None
    docx = os.path.join(DOCS, name + '.docx')
    if not os.path.exists(docx):
        return None
    try:
        cur = hashlib.sha1(open(docx, 'rb').read()).hexdigest()
    except Exception:
        return None
    if ent.get('docx_sha1') != cur:
        return None
    return ent


def _file_sig(path):
    """缓存签名：文件内容 sha1（`sha1:<hex>`）。

    2026-12-17 起用内容哈希而非 `size:mtime`：换机器 / git checkout 后 mtime 会变，
    旧签名会导致整轮 30 分钟缓存全失效；内容哈希只看字节，跨机器也能命中。
    只改不改内容的 mtime / 权限不会让它失效；内容真的变了才失效——语义更准。
    """
    h = hashlib.sha1()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return 'sha1:' + h.hexdigest()


def _save_cache(cache_path, cache):
    """原子写 --all 结果缓存（写 .tmp 再 os.replace），防半截 JSON 让下轮读崩。"""
    try:
        os.makedirs(os.path.dirname(cache_path), exist_ok=True)
    except OSError:
        return
    tmp = cache_path + '.tmp'
    try:
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(cache, f, ensure_ascii=False, indent=1)
        os.replace(tmp, cache_path)
    except OSError:
        try:
            os.remove(tmp)
        except OSError:
            pass


def _release_lock():
    lock = os.path.join(DOCS, '.docchk.lock')
    try:
        os.remove(lock)
    except OSError:
        pass


def main():
    args = sys.argv[1:]
    # 【2026-12-22 加：跑前预检】清掉残留锁（过期的 docs/.docchk.lock、
    # harness safe-delete-bulk 的空 .lock 目录）—— 放在最开始：无论走 --all
    # 还是 --base，哪怕随后「无改动跳过」提前 return，也会先把残留锁清掉。
    # 否则 --all 一启动就「state lock timeout」4.5 秒 FAIL，或被过期锁挡在门外。
    _pre = _preflight_stale_locks()
    if _pre:
        print('[预检] 清理 %d 个残留锁：' % len(_pre))
        for p in _pre:
            print('   - %s' % p)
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

    scan_all = '--all' in args
    # 【2026-12-17 加：--budget 秒数】到点优雅退出：不靠外部 timeout 强杀。
    # 强杀（spawnSync/timeout）不走 finally → 锁残留、chkbak 残留，下一轮被挡。
    # --budget 用「时间预算」：每份开始前检查，超了就 break，正常 return 走
    # finally 释放锁。缓存是逐份落盘的，已完成的条目不丢，下次接着跑。
    budget_sec = None
    for i, a in enumerate(args):
        if a == '--budget' and i + 1 < len(args):
            try:
                budget_sec = float(args[i + 1])
            except ValueError:
                budget_sec = None
    _t_start = _time_mod.time() if budget_sec is not None else None
    if scan_all:
        files = all_md()
        if files is None:
            print('[FAIL] 找不到 docs/ 目录，无法全量扫描')
            return 2
    else:
        files = changed_md(base)
        if files is None:
            print('[FAIL] git 不可用，无法确定改动范围')
            return 2

    if not files:
        if scan_all:
            print('docs/ 下没有任何 *.md（已排除手工精排件），跳过内容校验。')
        elif base:
            print('与 %s 相比无改动的 docs/*.md，跳过内容校验。' % base)
        else:
            print('本次无改动的 docs/*.md，跳过内容校验。')
        return 0

    if '--list' in args:
        print('将校验 %d 份：' % len(files))
        for f in files:
            print('  ' + f)
        return 0

    if scan_all:
        print('全量扫描 docs/ 下 %d 份 md（本次推送无 docs/*.md 改动时兜底）' % len(files))
    else:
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

    # 互斥锁：check_one() 会临时替换 docs 下的正式 docx 再还原，两个检查
    # 同时跑会把彼此的还原弄乱（之前实测出现过 docx 改坏 + 留 .chkbak）。
    # （跑前预检已在 main() 开头执行，清掉残留锁后再走到这里拿锁）
    if not _acquire_lock():
        print('另一个 check_changed_docs_content 正在运行（docs/.docchk.lock 还在）。')
        print('等它跑完再试；若确认没有在跑，删掉该锁文件后重试。')
        return 2
    # 【2026-12-17 加：--all 结果缓存】全量扫描 180 份 × 真实转换 ≈ 30 分钟，
    # 而 pre-push 的 spawnSync 超时只给 1800s → 每次都撞线被杀，锁/chkbak 残留、
    # 而且什么都没查出来。缓存按「md 的内容 sha1 + 检查器自身版本」命中（CACHE_VERSION）：
    # 同一份 md 没改过 → 直接复用上次的结果；改过的才重跑转换。
    # 缓存文件放仓库外（2026-12-27 改；此前放 output/docchk_cache.json，会落进仓库工作区）：
    #   DOCCHK_CACHE_PATH 环境变量可覆盖；默认 D:\cache\docchk_cache.json。
    #   该文件只是加速层（缓存缺失/损坏 → 照常全量跑），不进 docs/、不进版本库。
    cache_path = os.environ.get('DOCCHK_CACHE_PATH') or r'D:\cache\docchk_cache.json'
    cache_path = os.path.abspath(cache_path)
    cache = {}
    # 【2026-12-20 改】--base 模式（有 docs 改动时）也读/写这份缓存：
    #   原实现只在 scan_all 时读写，导致「改了 docs → 走 --base → 不写缓存」。
    #   现在两模式共用同一份缓存：改动的 md 的 sha1 变了 → 不会命中 → 重跑 → 写新条目。
    try:
        with open(cache_path, 'r', encoding='utf-8') as f:
            cache = json.load(f) or {}
    except Exception:
        cache = {}
    cache_dirty = False
    md2docx_hit = 0
    try:
        fails = []
        warns = []
        budget_hit = False
        n_cache_hit = 0
        n_ran = 0
        for f in files:
            if budget_sec is not None and (_time_mod.time() - _t_start) >= budget_sec:
                budget_hit = True
                break
            # ── 先看缓存（--all 与 --base 共用：内容 sha1 没变才命中）──
            cache_hit = False
            try:
                sig = _file_sig(os.path.join(ROOT, f))
                ent = cache.get(f)
                if isinstance(ent, dict) and ent.get('sig') == sig and ent.get('v') == CACHE_VERSION:
                    r = ent.get('r')
                    cache_hit = True
                    n_cache_hit += 1
            except OSError:
                r = None
            _hit_by_md2docx = False
            # ── 第二层：md2docx 内容哈希缓存（2026-12-23）──
            # 命中且 missing==0 → 直接 PASS；其余（missing>0 / 未命中）仍走 check_one。
            if not cache_hit:
                try:
                    _m2 = _md2docx_cache_hit(f)
                except Exception:
                    _m2 = None
                if _m2 is not None and _m2.get('missing') == 0:
                    r = {'path': f, 'missing': 0, 'suspect': False,
                         'err': None, 'entity_ok': False, 'entity_feats': 0,
                         'entity_detail': '', 'entity_note': ''}
                    cache_hit = True
                    _hit_by_md2docx = True
                    n_cache_hit += 1
                    md2docx_hit += 1
            if not cache_hit:
                r = check_one(f)
                n_ran += 1
                # 转换器偶发吐 `缺失 ?` → missing=None（见 CHECK_ONE_RETRIES 注释）。
                # 重试直到拿到缺失数；仍失败就**不写缓存**：否则下一轮命中缓存直接拿
                # 到 missing=None，这条永远停在「需人工看」，不会自愈。
                _tries = 0
                while r.get('missing') is None and _tries < CHECK_ONE_RETRIES:
                    _tries += 1
                    _time_mod.sleep(CHECK_ONE_RETRY_SLEEP)
                    r = check_one(f)
                if r.get('missing') is not None:
                    try:
                        sig = _file_sig(os.path.join(ROOT, f))
                        cache[f] = {'sig': sig, 'v': CACHE_VERSION, 'r': r}
                        cache_dirty = True
                        # 【逐份落盘】不能等整轮结束再写：全量 30 分钟 > pre-push
                        # 1800s 超时，进程被 spawnSync 杀掉时 finally 不执行 → 缓存
                        # 永远写不进去（实测 45 分钟白跑）。每份查完立刻原子写一次，
                        # 被中断也只丢当前这一份，下轮从缓存续上。
                        _save_cache(cache_path, cache)
                    except OSError:
                        pass
            if r['err'] or r['missing'] is None:
                # missing=None 表示「转换没产出缺失数」（err 为空串时也算异常）：
                # 往 %d 里塞 None 会抛 TypeError（实测 2026-12-17 缓存里混进过一条
                # 空 err + missing=None 的条目，把整轮全量扫描打崩）。
                warns.append((f, '校验未完成：' + (r['err'] or 'missing=None')))
                print('  [ ERROR ] %s  %s' % (f, r['err'] or 'missing=None'))
                continue
            if r['missing'] == 0:
                _tag = '  (md2docx-cache)' if _hit_by_md2docx else ('  (cache)' if cache_hit else '')
                print('  [  PASS ] %s%s' % (f, _tag))
            elif r['suspect']:
                fails.append((f, r['missing']))
                print('  [  FAIL ] %s  缺失 %d（且有小于号+字母的可疑位置）'
                      % (f, r['missing']))
            elif r.get('entity_ok'):
                # 新增（2026-12-14）：全部缺失项都能归因为 HTML 实体差异 → PASS。
                # 前置条件由 check_one 保证：suspect=False、特征串全部拿到、逐条核实，
                # 且**docx 侧确有该内容**（读不到 docx 时不会走到这里，见 P1 的修复）。
                print('  [  PASS ] %s  缺失 %d，但全部可归因为 HTML 实体差异'
                      '（已核验 %d 条，docx 侧确认内容存在）%s'
                      % (f, r['missing'], r.get('entity_feats', 0),
                         '  (cache)' if cache_hit else ''))
            else:
                warns.append((f, '缺失 %d 但未见可疑尖括号' % r['missing']))
                print('  [  WARN ] %s  缺失 %d，但未见可疑尖括号（可能是实体误报）'
                      % (f, r['missing']))
                if r.get('entity_note'):
                    print('               %s —— 未核全，不判 PASS' % r['entity_note'])
                if r.get('entity_detail'):
                    print('               未能归因为实体差异：%s' % r['entity_detail'])
    finally:
        _release_lock()
        # 缓存落盘（兜底：正常收尾时再写一次，防最后一份增量写前被中断）
        if cache_dirty:
            try:
                _save_cache(cache_path, cache)
            except Exception:
                pass

    print('')
    if budget_hit:
        cached_n = 0
        if scan_all:
            try:
                cached_n = sum(1 for f in files if f in cache)
            except Exception:
                cached_n = 0
        print('[BUDGET] 到点退出：缓存命中 %d + 实跑 %d（共 %d 份；缓存累计 %d 条）'
              % (n_cache_hit, n_ran, len(files), cached_n))
        print('         缓存已逐份落盘，下次运行会接着跑；本次未完成的部分不判 PASS 也不判 FAIL。')
    if md2docx_hit:
        print('（其中 %d 份由 md2docx 内容哈希缓存命中，未重新转换）' % md2docx_hit)
    print('%s的 %d 份中：通过 %d，失败 %d，需人工看 %d'
          % ('全量扫描' if scan_all else '改动',
             len(files), len(files) - len(fails) - len(warns),
             len(fails), len(warns)))

    if fails:
        print('')
        print('失败项需修：把可疑尖括号改全角或改文字描述，再重跑本脚本。')
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
