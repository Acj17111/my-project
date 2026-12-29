#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
check_changed_docs_content.py（`check:docs-diff`）的**自检** —— `npm run check:docs-diff:selftest`

⚠️ 本脚本会写文件：
   · 临时目录：`tempfile.mkdtemp()`（即系统临时目录，**不是** `/tmp/`，理由见第四节坑 1）
     下建若干临时 git 仓库与临时 md；
   · **真实目录**：最后 5 条慢例用**桩转换器**（`SLOW_STUB_SOURCE`，不调 md2docx_batch /
     不依赖 editor_sdk）驱动 `check_one()`，桩会把 docx 写到 `docs/<name>.docx`
     （与真转换器同一落盘口径），所以跑完 `docs/` 里会短暂出现 `_selftest_docchk_*.docx`。
     `check_one()` 自己会删掉它们；本脚本另在 finally 里兜底再删一次，并在开始前拍下
     `docs/*.docx` 的 md5 快照、结束后逐个比对（这正是判据说明 6.3⑤ 要求的
     「跑完之后 docs/ 里的 docx 与跑之前逐字节相同」）。
     另外桩会写 `output/md2docx/<同名>.html`（中间产物，`check_one` 不管它），
     本脚本一并删掉并断言没残留 —— 否则跑一次自检就在 `output/` 里留 4 个垃圾文件。

============================================================================
一、为什么需要这个东西
============================================================================
`check_changed_docs_content.py` 是「文档改动后有没有被转换器吞内容」的最后一道闸。
它自己坏掉有四种形态，其中两种**不会变红**：

  ① `changed_md()` 漏收文件 —— 最常见的根因是 git 缺 `-c core.quotepath=false`，
     中文文件名被转成 `docs/CSS\\345\\217\\230...`，`startswith('docs/')` 直接失配。
     症状是「改了文档，脚本说本次无改动」→ **静默跳过，绿灯**。本项目实测踩过。
  ② `EXCLUDE_HINT` 与转换器 `EXCLUDE` 不一致 → 检查器要查一份转换器不生成的文件 →
     永远「校验未完成」→ 天天飘黄，人开始无视。
  ③ `scan_assertions_without_evidence()` 的判据被改宽 → 存量 17 份文档全中 → 天天红 →
     人把它关掉（这就是本项目「假 PASS」教训的镜像：**红到没人看等于没有检查**）。
  ④ ~~`ANGLE_HINT` 只匹配 `<[A-Za-z]`~~ → **2026-12-11 已修**：放宽到「ASCII ∪ 汉字」，
     `<对应 cmd>` 这类汉字尖括号现在能探测到，正确判 FAIL。自检翻转为「断言能命中」，
     并保留全角 `〈〉` / `<1>` 的反向断言防放宽过头。
  ⑤ **2026-12-14 新增的实体豁免若判宽，会造出第五种形态：假 PASS。**
     `entity_diff_only()` 是唯一一处能把 WARN 抬成 PASS 的判定；它一旦恒真、或把
     「不含实体字符的缺失项」也放过，**真丢内容就被静默吞掉**，而绿灯看起来一切正常。
     所以自检既测「该放过的放过」（L2_d2 ①②⑦ + L2_f G3b），也测「该拦的拦住」
     （L2_d2 ②'②''③⑧ + L2_f G3c/G3d/G3e），并用反向验证确认改坏函数后 G3b 会红。
     其中 ②'' 与 G3d 是 QA 2026-12-14 P1 的复盘：豁免的正当性全来自「docx 侧确认
     内容在」，此确认一旦静默失效（docx 读不出/文本为空），绿灯就不再证明任何事。
     另有**一条实体豁免慢例**（夹具 entity_exempt_pass）专钉「豁免链路被掐断」——
     docx_plain 接线被改传 ''、recompute_missing_feats 被改恒 []、docx_plain_text 被
     改恒 ''，这三种改法都只在「走 check_one() 带 docx 的路径」显形
     （2026-12-19 起该慢例改由桩转换器驱动，仍走过 check_one 的实体豁免判定链）。

前两种是「绿灯但没干活」，光看退出码发现不了 —— 只有反向验证（改坏一条判据、确认自检变红）
能证明这些断言真的在起作用。

============================================================================
二、五层各判什么
============================================================================
  L0 语法：`py_compile` 被测脚本。只挡语法错误，**不是健康证明**（未定义名字到运行时才炸）。
  L1 门禁：`import` 被测模块（模块无副作用，顶层只有常量），并要求它导出本自检要测的
           全部函数 / 常量。任一条不过 → **exit 2，后面一个夹具都不跑**
           （那种状态下逐条比对全是噪声，只会把根因埋掉）。
           另加环境前置：git 可用、慢例桩转换器可生成（不依赖 editor_sdk）、
           `os.path.join(ROOT, 绝对临时路径)` 确实得到绝对路径（慢例靠这个把临时 md 传给 check_one，见坑 2）。
  L2 逐夹具：
           · 断言类 19 条（纯函数，快）：触发词命中 / 证据 ±2 行内不报 / ±3 行报 /
             纠正性语境 / 词表行 / 指标定义 / 规则陈述 / 条件分支 / 各种证据词；
           · `_is_wordlist_row()` 直接单测 5 条（含「只有 1 个分隔符不算词表」）；
           · `ANGLE_HINT` 4 条（`<url>` 命中、`<对应 cmd>` 命中、全角 `〈〉` 不命中、`<1>`/`< b` 不命中）；
           · `EXCLUDE_HINT ⊆ EXCLUDE` 一致性；
           · `entity_diff_only()` 的 14 条纯函数断言（2026-12-14 实体豁免）：纯实体差异
             （docx 侧已确认）可归因 / docx 里找不到实体化形态则不可归因 / **docx 文本为空
             或只有空白一律不豁免** / `allow_md_only=True` 才走弱分支 / 混入非实体缺失整体
             不可归因且 detail 点名 / `ENTITY_UNESCAPE` 覆盖 &amp; &gt; &lt; / 空集合与
             md 不存在不抛异常 / 两种实体形态互匹配 / 无实体字符的缺失项不可归因（护栏）；
           · `changed_md()` 用**临时 git 仓库**实测：三路收集 + `docs/` + `.md` 过滤 +
             EXCLUDE_HINT 排除 + 中文路径（含 quotepath 的反向对照）；
           · `main()` 的 PASS/FAIL/WARN/ERROR 四路分级与退出码：用**桩转换器**
             （打印 `缺失 N`，不真转换）驱动真实 `main()`，每条 <0.1s；
             其中 G3b/G3c 锁住实体豁免（**可归因 → PASS**、**无法归因 → 仍 WARN**）；
           · 慢例 5 条走**桩转换器**（不依赖 editor_sdk）：missing==0 → PASS、假标签 → FAIL、
             汉字尖括号 → FAIL、<br> → WARN、实体豁免 → PASS。
  L3 汇总与同源：正例数/反例数与夹具表推导值一致；实际命中总数与夹具推导值一致；
           `PASS/FAIL/WARN` 三态在慢例里各至少 1 条；`--list` 不真的跑转换；
           `docs/` 里 docx 逐字节不变（6.3⑤）。
  L4 确定性：同一份夹具连跑两次结果一致（`changed_md` / `scan_assertions` / 桩转换各一遍）；
           内容相同的两份临时 md 判定一致。

============================================================================
三、退出码三态（与 docs/检查器自检判据说明_六检查器_20261211.md 1.2 同口径）
============================================================================
  0  全部断言通过
  1  判据 / 行为与期望不符（去看是判据变了，还是期望该改）
  2  **被测检查器自身不可用 / 环境缺失**：语法不过、import 失败、缺函数、
     git 不可用、桩转换器跑不出 `缺失 N`。
     —— 去修检查器或环境，**别改夹具**。自检脚本自身抛异常也归 2。

============================================================================
四、踩过的坑（每个都真实发生过）
============================================================================
  1. **临时目录不能用 `/tmp/`**。Windows 上 `/tmp` 是 Git Bash 的虚拟路径（映射到
     `<Git 安装目录>/tmp`），Python / Node 是原生程序，看不到这层映射。
     一律 `tempfile.mkdtemp()`（跟随 `%TEMP%`）。
  2. **`check_one()` 的 `rel_path` 传绝对路径**。它算 `md_abs = os.path.join(ROOT, rel_path)`；
     Windows 的 `os.path.join` 遇到带盘符的第二个参数会丢弃第一个参数，所以传
     `C:\\Users\\...\\Temp\\xxx.md` 能得到原样绝对路径（`ntpath.join` 语义）。
     这是「不改造被测脚本」也能测 check_one() 的关键 —— 不用给检查器加 `--root`。
     L1 里有一条断言专门锁住这个前提成立，免得将来换实现后静默失效。
  3. **`main()` 里 `--list` 必须在转换之前返回**。若有人把 `--list` 挪到转换后面，
     输出看着照样是「将校验 N 份」，但已经偷偷跑了 N 次 3 秒的转换。自检用桩转换器的
     调用日志来判定：`--list` 时日志必须是空的。
  4. **中文路径必须验证**。这是本项目踩过的真坑：不带 `-c core.quotepath=false` 时
     `git diff --name-only` 输出 `"docs/CSS\\345\\217\\230..."`，`startswith('docs/')` 全失配。
     自检除了断言「带参数时能收到中文名」，还跑一次**不带参数**的原始 git 命令，
     断言它确实吐出反斜杠转义 —— 这样「参数被删掉」会被立刻抓住，而不是靠人记得。
  5. **~~`<对应 cmd>` 缺口~~ → 2026-12-11 已修**。原 `ANGLE_HINT = re.compile(r'<[A-Za-z]')`
     只认字母，汉字尖括号探测不到 → 真丢内容只报 WARN。现放宽到 `<[A-Za-z\u4e00-\u9fff]`，
     自检从「断言探测不到」翻转为「断言能探测到」，慢例 `cjk_angle_fail` 的 level 从 WARN 改 FAIL。
     **这类「锁住缺口」的断言，修好时必须一起翻转 —— 否则修了也看不出来。**
  6. **慢例偶发「缺失 ?」必须重试一次，不能直接判环境不可用**。实测：单独跑连过 5 次，
     放进 `npm run selftest`（11 个自检串起来跑）时偶发拿到 `缺失 ?`（转换器内层没吐
     verify JSON）→ 被判「检查器自身不可用」→ exit 2，把「别人同时在转换文档」误报成
     「检查器坏了」。根因是旧实现走真转换器、把中间产物写进**共享的** `output/md2docx/` 与 `docs/`。
     所以 `check_one_with_retry()` 会重试一次；两次都失败才 block（缺依赖这类真环境问题
     重试也不会好）。2026-12-19 起慢例改走桩转换器（不依赖 editor_sdk），这个偶发源已消除。

用法
----
    python3 scripts/test_changed_docs_content.py
    # 反向验证（指向改坏的副本，常规使用 / CI 不要设）：
    DOCS_CONTENT_CHECKER=<副本路径> python3 scripts/test_changed_docs_content.py
"""

import contextlib
import hashlib
import importlib.util
import io
import json
import os
import py_compile
import shutil
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FIXTURE = os.path.join(ROOT, 'tests', 'fixtures', 'docs_content_probes.json')

# 被测检查器。允许用环境变量指向副本，唯一用途是「反向验证」（在副本上改坏一条判据，
# 确认自检会红）。为什么不改真文件：这个检查器可能正被别人同时修改。
CHECKER = os.environ.get('DOCS_CONTENT_CHECKER') or os.path.join(
    HERE, 'check_changed_docs_content.py')
CHECKER = os.path.abspath(CHECKER)

# 真实转换器（md→docx）路径 —— **仅作为被测模块的默认常量 / 反向验证时的值使用**。
# 2026-12-19 起：慢例改走桩转换器（SLOW_STUB_SOURCE），不再调用本文件；
# 它的存在与否不再影响自检（缺了也不会 exit 2）。
# 【注意用 ROOT 而不是 HERE】反向验证时被测检查器会被指向临时副本，
# 但转换器仍是仓库里那一份（它是环境，不是被测对象）。用 HERE 会算成
# `<临时目录>/md2docx_batch.py` → 不存在。
CONVERTER = os.path.join(ROOT, 'scripts', 'md2docx_batch.py')

# L1 门禁：自检要用到的全部名字。少一个就没法测，属于「检查器自身不可用」。
REQUIRED_ATTRS = [
    'changed_md',                    # 三路 git 收集
    'scan_assertions_without_evidence',   # M-3 交付物 2
    '_is_wordlist_row',              # 词表行启发式
    'check_one',                     # 真实转换
    'has_angle_suspect',             # WARN/FAIL 分流的原料
    'entity_diff_only',              # HTML 实体误报的归因（2026-12-14）
    'main',                          # PASS/FAIL/WARN 分级
    'EXCLUDE_HINT', 'ANGLE_HINT', 'ASSERT_WORDS', 'EVIDENCE_WINDOW',
    'EVIDENCE_RE', 'CORRECTION_RE',
    'ENTITY_UNESCAPE',               # 实体表（防止被误删/清空）
]

# 每条 issue 级输出标签（main() 打印的固定形态，含两个空格 —— 与项目既有输出一致）
LABEL_PASS = '[  PASS ]'
LABEL_FAIL = '[  FAIL ]'
LABEL_WARN = '[  WARN ]'
LABEL_ERROR = '[ ERROR ]'

PASSED = []
FAILED = []
BLOCKED = []

TMPDIRS = []


# ---------------------------------------------------------------------------
# 断言与输出
# ---------------------------------------------------------------------------

def check(name, cond, detail=''):
    """记一条断言。失败时把「期望 vs 实际」打在同一行，省一次来回。"""
    if cond:
        PASSED.append(name)
        print('  PASS  ' + name)
        return True
    FAILED.append((name, detail))
    print('  FAIL  ' + name + (('  [' + str(detail) + ']') if detail else ''))
    return False


def block(reason):
    """记一条「环境 / 检查器不可用」的原因。有任意一条 → 最终 exit 2。"""
    BLOCKED.append(reason)
    print('  BLOCK ' + reason)


def section(title):
    print('\n' + title)


def md5_of(path):
    with open(path, 'rb') as f:
        return hashlib.md5(f.read()).hexdigest()


def new_tmp(prefix):
    d = tempfile.mkdtemp(prefix=prefix)
    TMPDIRS.append(d)
    return d


# ---------------------------------------------------------------------------
# git 辅助
# ---------------------------------------------------------------------------

def git_ok():
    """git 是否可用。不可用 → 环境问题，走 exit 2。"""
    try:
        r = subprocess.run(['git', '--version'], capture_output=True, text=True)
        return r.returncode == 0
    except Exception:
        return False


def git(cwd, args, quote_path=True):
    """
    跑一条 git，返回 (returncode, stdout)。

    quote_path=True 时带 `-c core.quotepath=false`（被测脚本的做法）；
    传 False 只用于反面对照 —— 证明「不带这个参数，中文名会被转义」。
    """
    base = ['git']
    if quote_path:
        base += ['-c', 'core.quotepath=false']
    r = subprocess.run(base + args, cwd=cwd, capture_output=True, text=True,
                       encoding='utf-8', errors='replace')
    return r.returncode, r.stdout


def git_init(repo):
    os.makedirs(repo, exist_ok=True)
    git(repo, ['init', '-q'])
    git(repo, ['config', 'user.email', 'selftest@example.com'])
    git(repo, ['config', 'user.name', 'selftest'])
    git(repo, ['config', 'commit.gpgsign', 'false'])
    return repo


def write(path, content):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with io.open(path, 'w', encoding='utf-8') as f:
        f.write(content)


def git_commit_all(repo, msg):
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-q', '-m', msg])


# ---------------------------------------------------------------------------
# 加载被测模块
# ---------------------------------------------------------------------------

def load_module(path):
    """按文件路径 import 被测模块（不走包导入，避免同名冲突）。"""
    spec = importlib.util.spec_from_file_location('docchk_under_test', path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules['docchk_under_test'] = mod
    spec.loader.exec_module(mod)
    return mod


def patch_root(mod, repo):
    """把被测模块的 ROOT / DOCS 指到临时仓库。函数内部读的是模块全局，patch 有效。"""
    old = (mod.ROOT, mod.DOCS)
    mod.ROOT = repo
    mod.DOCS = os.path.join(repo, 'docs')
    return old


def restore_root(mod, old):
    mod.ROOT, mod.DOCS = old


def patch_real_paths(mod):
    """
    把被测模块的 ROOT / DOCS / CONVERTER 指回**真仓库**。

    【为什么慢例必须这么做，而不是直接用被测脚本自己算出来的值】
    被测脚本的 `ROOT` 是 `dirname(dirname(__file__))` 推导的。反向验证时它的副本躺在
    临时目录里，于是它自己算出来的 `CONVERTER` 是 `<临时目录>/../scripts/md2docx_batch.py`
    —— 不存在，慢例全变成「真实转换跑不出缺失 N」，自检给 exit 2。
    那测的就不是**判据**，而是副本的路径推导。

    慢例要验的是 `check_one()` 的判定逻辑（跑转换、读 `缺失 N`、判 suspect、备份还原），
    所以路径必须先摆正到真仓库。`--root` 参数不存在，这已是「不改造被测脚本」下的等价做法。
    """
    old = (mod.ROOT, mod.DOCS, mod.CONVERTER)
    mod.ROOT = ROOT
    mod.DOCS = os.path.join(ROOT, 'docs')
    mod.CONVERTER = CONVERTER
    return old


def restore_real_paths(mod, old):
    mod.ROOT, mod.DOCS, mod.CONVERTER = old


# ---------------------------------------------------------------------------
# 桩转换器：冒充 md2docx_batch.py，只打印 `缺失 N`，不真转换
# ---------------------------------------------------------------------------

STUB_SOURCE = '''# -*- coding: utf-8 -*-
"""自检用的桩转换器：只打印 `缺失 N`，不做任何真实转换。"""
import os
import sys
import zipfile

log = os.environ.get('DOCCHK_STUB_LOG', '')
if log:
    with open(log, 'a', encoding='utf-8') as f:
        f.write(os.path.basename(sys.argv[1]) + '\\n')


def write_docx(text):
    """造一个只含 word/document.xml 的最小 docx（docx_plain_text 只读这个成员）。

    为什么桩要写 docx：2026-12-14 QA P1 之后，实体豁免**必须**在 docx 侧确认
    「内容确实在」，读不到 docx 一律不豁免。桩若不写 docx，G3b 就只能测到
    豁免的失败路径，测不到成功路径 —— 等于把「豁免到底能不能生效」整体让位给
    真转换慢例（2026-12-19 起已改由慢例桩驱动）。这里写最小 docx，让桩也能覆盖成功路径。
    """
    md = sys.argv[1]
    name = os.path.splitext(os.path.basename(md))[0]
    out = os.path.join(os.path.dirname(md), name + '.docx')
    xml = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
           '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
           '<w:body><w:p><w:r><w:t>' + text + '</w:t></w:r></w:p></w:body></w:document>')
    with zipfile.ZipFile(out, 'w') as z:
        z.writestr('word/document.xml', xml)


mode = os.environ.get('DOCCHK_STUB_MODE', 'zero')
if mode == 'zero':
    print('[    PASS] stub  标题绑定 True  目录域 True  缺失 0  覆盖 100%')
elif mode == 'one':
    print('[    PASS] stub  标题绑定 True  目录域 True  缺失 1  覆盖 60%')
elif mode == 'entity':
    # 2026-12-14 新增：模拟「缺失项可由 HTML 实体差异解释」的形态 ——
    # 既要报 `缺失 1`（check_one 读的摘要），又要打印 [C-1] 行给出具体特征串，
    # 后者是 entity_diff_only 做精确归因的输入（真实 md2docx_batch 不打印这行，
    # 但 check_one 支持从 stdout 取，桩用它把「stdout 路径」也覆盖住）。
    # docx 里写实体化形态（&amp;），与真转换产物一致。
    print('[    PASS] stub  标题绑定 True  目录域 True  缺失 1  覆盖 60%')
    print('[C-1] 内容缺失 1/50 段（转换丢段）：&amp; $gh auth status')
    write_docx('&amp;$ghauthstatus')
elif mode == 'entity_many':
    # 缺失 12 条，但 [C-1] 行只给出 2 条特征串 → 必须降级 WARN（「没核全不敢判 PASS」）。
    # 两条都给到可归因的实体形态，这样唯一的拦阻理由是「条数不足」，
    # 从而钉住 check_one 里 n_feats < missing 那条分支（QA P2-3）。
    print('[    PASS] stub  标题绑定 True  目录域 True  缺失 12  覆盖 60%')
    print('[C-1] 内容缺失 12/50 段（转换丢段）：&amp; $gh auth status; &amp; $gh auth token')
    write_docx('&amp;$ghauthstatus&amp;$ghauthtoken')
elif mode == 'entity_no_docx':
    # 特征串可归因但 docx 不存在 → 必须 WARN（QA P1：没有 docx 确认就不豁免）
    print('[    PASS] stub  标题绑定 True  目录域 True  缺失 1  覆盖 60%')
    print('[C-1] 内容缺失 1/50 段（转换丢段）：&amp; $gh auth status')
else:
    print('转换失败：桩转换器被要求失败')
'''


def make_stub(dirpath):
    p = os.path.join(dirpath, 'stub_converter.py')
    write(p, STUB_SOURCE)
    return p


# ---------------------------------------------------------------------------
# 慢例桩转换器：冒充 md2docx_batch.py 的「慢例版」——
#   不真转换（不碰 editor_sdk），按 md 内容决定输出的「缺失 N」/ [C-1] / docx / html。
#   这样 check_one() 的判定路径（读 缺失 N、has_angle_suspect、实体豁免、备份还原）
#   仍被完整执行，但整条链路**不依赖 editor_sdk**。
# ---------------------------------------------------------------------------

SLOW_STUB_SOURCE = r'''# -*- coding: utf-8 -*-
"""自检用「慢例桩转换器」：不真转换（不碰 editor_sdk），按 md 内容决定输出。"""
import os
import sys
import zipfile

md = sys.argv[1]
name = os.path.splitext(os.path.basename(md))[0]
text = open(md, encoding='utf-8', errors='replace').read()

# 与 md2docx_batch 的产物路径约定一致（都是 <cwd> 为根的仓库口径）：
#   docx 在 <cwd>/docs/<name>.docx（check_one 的 DOCS=<真 docs/>，cwd=ROOT）
#   html 在 <cwd>/output/md2docx/<name>.html（check_one 的 recompute 兜底读它）
# 注意：**不是** md 所在的临时目录（check_one 传的 md 是临时副本）。
outdir = os.path.join(os.getcwd(), 'output', 'md2docx')
os.makedirs(outdir, exist_ok=True)
html_path = os.path.join(outdir, name + '.html')


def write_docx(body_text):
    """写一个只含 word/document.xml 的最小 docx（docx_plain_text 读这个成员）。

    【路径口径与真转换器一致】md2docx_batch 把产物写到 `<cwd>/docs/<name>.docx`
    （check_one 的 cwd=ROOT，DOCS=ROOT/docs），**不是** md 所在目录 ——
    check_one 传给转换器的 md 是临时目录里的副本，但产物必须落在 docs/ 下，
    否则 check_one 找不到 target_docx（entity 路径会「docx 不可读→不豁免」）。
    """
    out = os.path.join(os.getcwd(), 'docs', name + '.docx')
    os.makedirs(os.path.dirname(out), exist_ok=True)
    xml = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
           '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
           '<w:body><w:p><w:r><w:t>' + body_text + '</w:t></w:r></w:p></w:body></w:document>')
    with zipfile.ZipFile(out, 'w') as z:
        z.writestr('word/document.xml', xml)


def write_html(p_text):
    """写一份 html 中间产物（供 recompute_missing_feats 的 verify 复算路径用）。"""
    with open(html_path, 'w', encoding='utf-8') as f:
        f.write('<html><body><p>' + p_text + '</p></body></html>')


if 'bare_ascii_tag_fail' in name or '<url>' in text:
    # 真丢内容形态：<url> 被当标签吞掉 → missing>0 且有裸尖括号（suspect=True → FAIL）
    print('[    PASS] stub  标题绑定 True  目录域 True  缺失 1  覆盖 60%')
    write_docx('probe')
    write_html('probe')
elif '<对应 cmd>' in text:
    # 汉字尖括号（同样 suspect=True → FAIL）
    print('[    PASS] stub  标题绑定 True  目录域 True  缺失 1  覆盖 60%')
    write_docx('probe')
    write_html('probe')
elif '<br>' in text:
    # <br> 字面量被算成缺失 → missing>0 但 suspect=False（br 白名单）→ WARN
    print('[    PASS] stub  标题绑定 True  目录域 True  缺失 1  覆盖 60%')
    write_docx('probe')
    write_html('probe')
elif '& $gh auth status' in text:
    # 实体豁免形态：stdout 给 [C-1] 特征串 + docx 含实体化文本 → entity_ok=True
    print('[    PASS] stub  标题绑定 True  目录域 True  缺失 1  覆盖 60%')
    print('[C-1] 内容缺失 1/50 段（转换丢段）：&amp; $gh auth status 2&gt;&amp;1')
    write_docx('&amp;amp; $gh auth status 2&amp;gt;&amp;amp;1')
    write_html('&amp; $gh auth status 2&gt;&amp;1')
else:
    # 干净形态：missing==0 → PASS
    print('[    PASS] stub  标题绑定 True  目录域 True  缺失 0  覆盖 100%')
    write_docx('probe')
    write_html('probe')
'''


def make_slow_stub(dirpath):
    """慢例专用桩转换器：不调用 md2docx_batch / editor_sdk。"""
    p = os.path.join(dirpath, 'slow_stub_converter.py')
    write(p, SLOW_STUB_SOURCE)
    return p


def make_proj(parent, name, files, dirty=True):
    """
    造一个临时项目（git 仓库 + docs/）。

    dirty=True：文件作为【未跟踪新文件】留下 → 三路收集里的 `ls-files --others` 命中；
    dirty=False：全部提交 → 工作区干净，`changed_md()` 应返回 []。

    files 既可以是 dict（常规写法），也可以是 (相对路径, 正文) 的列表。
    【为什么接受列表】中文文件名的用例必须写字面量，而 `{'docs/清.md': ...}` 这种
    非 ASCII dict key 会被 `npm run lint:keys` 拦下（项目规则：脚本里的 dict key 一律 ASCII）。
    用列表 + 局部变量可以把中文留在变量值里，同时不放松 lint 规则。
    """
    pairs = files.items() if hasattr(files, 'items') else files
    repo = git_init(os.path.join(parent, name))
    for rel, body in pairs:
        write(os.path.join(repo, rel.replace('/', os.sep)), body)
    if not dirty:
        git_commit_all(repo, 'fixture')
    return repo


def run_main(mod, repo, stub, args, stub_mode='zero'):
    """
    驱动真实的 `main()`：ROOT/DOCS/CONVERTER 指到临时项目 + 桩转换器，捕获 stdout。

    返回 (退出码, stdout)。
    """
    old_root = patch_root(mod, repo)
    old_conv = mod.CONVERTER
    mod.CONVERTER = stub
    old_argv = sys.argv
    old_mode = os.environ.get('DOCCHK_STUB_MODE')
    old_cache = os.environ.get('DOCCHK_CACHE_PATH')
    sys.argv = ['check_changed_docs_content.py'] + list(args)
    os.environ['DOCCHK_STUB_MODE'] = stub_mode
    # 自检隔离共享缓存（2026-12-29）：main() 首层缓存读 D:/cache/docchk_cache.json，
    # 自检夹具一律用同名 docs/case.md，若共享缓存里恰有同 sig 的旧条目（内容相同的
    # 夹具 md），main() 会直接命中旧 r（missing/entity_note 不一样）→ G3e 等断言假失败。
    # 故自检期间把 DOCCHK_CACHE_PATH 指到一次性临时文件（用完即删），不读也不脏共享缓存。
    _iso_cache = os.path.join(tempfile.mkdtemp(prefix='docchk_selftest_cache_'), 'cache.json')
    os.environ['DOCCHK_CACHE_PATH'] = _iso_cache
    buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(buf):
            code = mod.main()
    finally:
        sys.argv = old_argv
        mod.CONVERTER = old_conv
        restore_root(mod, old_root)
        if old_mode is None:
            os.environ.pop('DOCCHK_STUB_MODE', None)
        else:
            os.environ['DOCCHK_STUB_MODE'] = old_mode
        if old_cache is None:
            os.environ.pop('DOCCHK_CACHE_PATH', None)
        else:
            os.environ['DOCCHK_CACHE_PATH'] = old_cache
        try:
            os.remove(_iso_cache)
            os.rmdir(os.path.dirname(_iso_cache))
        except OSError:
            pass
    return code, buf.getvalue()


def spec_level(missing, suspect, err):
    """
    按判据说明 6.2 表格把 (missing, suspect, err) 映射成 main() 会打印的标签。

    【为什么这里还要写一遍】这不是「重复实现被测逻辑」：main() 的真实分级已由 G1-G5
    用**真实 main()** 逐条验过（那五条才是判据的断言）；这个函数只把慢例里 check_one()
    的**原料**翻译成同一个词表，好让慢例也能断言「三态各至少 1 条」。
    若两者不一致，G1-G5 会先红。
    """
    if err:
        return 'ERROR'
    if missing == 0:
        return 'PASS'
    return 'FAIL' if suspect else 'WARN'


# ===========================================================================
# L0 语法
# ===========================================================================

def layer0_syntax():
    section('[L0] 语法：被测脚本能否被解析')
    cf = os.path.join(new_tmp('docchk_pyc_'), 'docchk.pyc')
    try:
        py_compile.compile(CHECKER, cfile=cf, doraise=True)
        ok, detail = True, ''
    except py_compile.PyCompileError as e:
        ok, detail = False, str(e).split('\n')[0]
    except Exception as e:                     # 文件不存在等
        ok, detail = False, '%s: %s' % (type(e).__name__, e)
    if not check('L0 py_compile 通过', ok, detail):
        block('被测脚本语法不过：%s' % detail)
    print('        ※ 这一项只挡语法错误。未定义名字要运行时才炸，看 L1。')


# ===========================================================================
# L1 门禁
# ===========================================================================

def layer1_gate():
    section('[L1] 门禁：能不能 import、该有的函数在不在、环境前置是否成立')
    mod = None
    try:
        mod = load_module(CHECKER)
        check('L1 被测脚本可 import（模块无副作用）', True)
    except Exception as e:
        block('import 失败：%s: %s' % (type(e).__name__, e))
        return None

    missing = [a for a in REQUIRED_ATTRS if not hasattr(mod, a)]
    if not check('L1 导出了自检要测的全部名字', not missing,
                 '缺少：' + ', '.join(missing)):
        block('被测脚本缺少必需的名字：' + ', '.join(missing))
        return None

    check('L1 要测的确实都是可调用的', all(callable(getattr(mod, a)) for a in
                                        ('changed_md', 'scan_assertions_without_evidence',
                                         '_is_wordlist_row', 'check_one', 'main')),
          '有函数不是 callable')

    # 环境前置 1：git
    if not check('L1 环境：git 可用', git_ok(), 'git --version 失败'):
        block('git 不可用，无法测 changed_md')

    # 环境前置 2：慢例用桩转换器（不再依赖真实 md2docx_batch / editor_sdk）。
    #   只确认桩的生成器存在即可 —— 真转换器（CONVERTER）是否在盘上不影响自检。
    check('L1 环境：慢例桩转换器可生成（不依赖 editor_sdk）',
          callable(globals().get('make_slow_stub')), 'make_slow_stub 不存在')
    # 固化「慢例不依赖 editor_sdk」：慢例桩源码里不得出现真转换器 / editor_sdk 的调用。
    #   防止将来有人把慢例改回「调 md2docx_batch」而没人发现（2026-12-19 去依赖的意义）。
    _slow_src = str(globals().get('SLOW_STUB_SOURCE') or '')
    # 用 AST 判「代码里是否引用了真转换器/editor_sdk」而不是字符串文本 ——
    #   注释与 docstring 里为了说明「不碰 editor_sdk」会提到这些词（正常）。
    #   做法：收集源码里所有「标识符名」（Name/Attribute/函数调用名），
    #   看是否出现 md2docx_batch / editor_sdk / convert_doc。
    import ast as _ast
    _names = set()
    try:
        _tree = _ast.parse(_slow_src)
        for _n in _ast.walk(_tree):
            if isinstance(_n, _ast.Name):
                _names.add(_n.id)
            elif isinstance(_n, _ast.Attribute):
                _names.add(_n.attr)
            elif isinstance(_n, _ast.alias):
                _names.add(_n.name)
    except SyntaxError as _e:
        _names = set()
        check('L1 慢例桩源码可解析（AST）', False, 'SyntaxError: %s' % _e)
    check('L1 慢例桩源码不含 md2docx_batch / editor_sdk / convert_doc（不依赖真转换器）',
          bool(_slow_src) and not any(k in _names for k in
                                    ('md2docx_batch', 'editor_sdk', 'convert_doc')),
          '慢例桩源码（AST 标识符）里出现了真转换器/editor_sdk 的引用：%s'
          % sorted(_names & {'md2docx_batch', 'editor_sdk', 'convert_doc'}))

    # 环境前置 3：把绝对临时路径传给 check_one 时，join 必须原样保留
    # （见文件头坑 2；这条断言是慢例成立的前提，失效就必须立刻知道）
    probe_abs = os.path.join(tempfile.gettempdir(), 'docchk_probe_join', 'x.md')
    joined = os.path.join(ROOT, probe_abs)
    join_ok = os.path.isabs(joined) and os.path.normcase(joined) == os.path.normcase(probe_abs)
    if not check('L1 环境：绝对临时路径经 os.path.join(ROOT, …) 不被改写', join_ok,
                 'join 得到 %s，期望 %s' % (joined, probe_abs)):
        block('慢例的路径前提不成立，无法调用 check_one 测真实转换')

    return mod


# ===========================================================================
# L2-a 断言类探针（纯函数）
# ===========================================================================

def layer2_assertion_probes(mod, fixture):
    section('[L2-a] scan_assertions_without_evidence：触发词 + 证据窗口 + 三道闸')
    probes = fixture['assertionProbes']
    tmp = new_tmp('docchk_assert_')
    actual_total = 0
    expected_total = 0
    for p in probes:
        fp = os.path.join(tmp, p['id'] + '.md')
        write(fp, '\n'.join(p['lines']))
        got = [{'line': h['line'], 'words': list(h['words'])}
               for h in mod.scan_assertions_without_evidence(fp)]
        exp = p['expectHits']
        actual_total += len(got)
        expected_total += len(exp)
        ok = got == exp
        check('L2 %s 命中行与触发词' % p['id'], ok,
              '期望 %s，实际 %s' % (json.dumps(exp, ensure_ascii=False),
                                    json.dumps(got, ensure_ascii=False)))
    return probes, actual_total, expected_total


def layer2_wordlist_units(mod, fixture):
    section('[L2-b] _is_wordlist_row：直接单测（多触发词 + 分隔符≥2 + 覆盖率>0.18）')
    probes = fixture['wordlistUnitProbes']
    for p in probes:
        got = mod._is_wordlist_row(p['text'], p['words'])
        check('L2_b %s 是否词表行' % p['id'], got == p['expect'],
              '期望 %s，实际 %s' % (p['expect'], got))
    return probes


def layer2_angle_gap(mod):
    section('[L2-c] ANGLE_HINT：ASCII 与汉字尖括号都要认（2026-12-11 缺口已修）')
    check("L2_c ANGLE_HINT 命中 '<url>'（< 后接 ASCII 字母）",
          mod.ANGLE_HINT.search('<url>') is not None,
          '连字母尖括号都探测不到，说明正则被改坏了')
    # 【2026-12-11 缺口已修】原来是 /<[A-Za-z]/，`<对应 cmd>` 这类汉字尖括号探测不到
    # → missing>0 时只报 WARN，而内容是**真被转换器吞掉了**，应该 FAIL。
    # 现在正则放宽到「ASCII 字母 ∪ 汉字」。本断言从「断言探测不到」翻转为「断言能探测到」。
    check("L2_c ANGLE_HINT 命中 '<对应 cmd>'（汉字尖括号，原已记档缺口，已修）",
          mod.ANGLE_HINT.search('<对应 cmd>') is not None,
          '回退到只认 ASCII 了 —— 汉字占位符又会被静默吞掉。'
          '必须同步把夹具 cjk_angle_fail 的 level 期望改回 WARN')
    # 边界：全角尖括号不是 ASCII 的 < ，不该被这个正则命中（否则合法写法会被误报）
    check("L2_c ANGLE_HINT 不命中全角 '〈对应 cmd〉'（U+3008 ≠ U+003C）",
          mod.ANGLE_HINT.search('〈对应 cmd〉') is None,
          '全角尖括号是合法写法，被命中会导致误报')
    # 边界：<1> / < b 不是标签，不该命中
    check("L2_c ANGLE_HINT 不命中 '<1>' 与 '< b'（后面既非字母也非汉字）",
          mod.ANGLE_HINT.search('<1>') is None and mod.ANGLE_HINT.search('< b') is None,
          '放宽过头了')


def layer2_angle_suspect(mod):
    """
    has_angle_suspect 的语境判定（2026-12-11 修 br 标签双重身份时补）。

    【为什么必须单独测】原来这个函数只有一行 `bool(ANGLE_HINT.search(s))`，
    不区分语境，于是含 `<br>` 的文档被判可疑 → FAIL。修好后它要做三件事：
      ① 挖掉代码块与行内代码
      ② 排除 ALLOW_HTML 白名单
      ③ 但仍对裸占位符（`<projectId>`）判可疑
    任何一条错了都不会抛异常，只会让判定悄悄偏 —— 所以逐条锁住。
    """
    section('[L2-c2] has_angle_suspect 语境判定（br 标签双重身份修复）')
    import tempfile

    def suspect_of(text):
        fd, p = tempfile.mkstemp(suffix='.md')
        try:
            with io.open(fd, 'w', encoding='utf-8') as f:
                f.write(text)
            return mod.has_angle_suspect(p)
        finally:
            try:
                os.unlink(p)
            except OSError:
                pass

    # ① 白名单里的合法 HTML —— 不该可疑
    check("L2_c2 '<br>' 在反引号外 → 不可疑（它是合法 HTML，md_watch 也放行）",
          suspect_of('| a | b<br>c |') is False,
          '这正是「br 标签双重身份」的根因：判可疑会让含 br 的文档 FAIL')

    # ② 反引号内 / 代码块内 —— 字面量示例，不该可疑
    check("L2_c2 反引号内的 '<projectId>' → 不可疑（字面量示例）",
          suspect_of('参数 `<projectId>`') is False,
          '反引号里是给人看源码的，与 md_watch 的 maskCode 同口径')
    check("L2_c2 围栏代码块内的 '<div>' → 不可疑",
          suspect_of('```html\n<div>x</div>\n```') is False,
          '代码块内同理')

    # ③ 裸占位符 —— 仍是真问题，必须可疑
    check("L2_c2 裸 '<url>' → 仍可疑（没包反引号，转换器会吞）",
          suspect_of('见 <url> 处') is True,
          '修 br 不能把真占位符一起放过')
    check("L2_c2 裸 '<projectId>' → 仍可疑",
          suspect_of('传入 <projectId> 即可') is True,
          '同上')

    # ④ 混合：同一个文件里既有 br 又有裸占位符 —— 仍要可疑
    check("L2_c2 '<br>' 与裸 '<projectId>' 并存 → 仍可疑",
          suspect_of('a<br>b 与 <projectId>') is True,
          '逐个标签判，只要还剩一个非白名单的裸标签就算可疑；'
          '若这里判 False，说明实现被简化成「有白名单就当没可疑」了')

    # ⑤ 白名单外的真 HTML（span 等）—— 不该可疑
    check("L2_c2 '<span>' 在反引号外 → 不可疑（真 HTML）",
          suspect_of('用 <span> 包住') is False,
          'span/div/figure 等都是真 HTML，与 br 同类')

    # ⑥ 汉字占位符（2026-12-11 修的 ANGLE_HINT 缺口，真正生效的是 RE_ANY_TAG）
    check("L2_c2 裸 '<对应 cmd>' → 可疑（汉字占位符，会被转换器吞）",
          suspect_of('正文 <对应 cmd> 写法') is True,
          '回退到只认 ASCII 了。注意：真正生效的是 RE_ANY_TAG，不是 ANGLE_HINT')
    check("L2_c2 裸 '<口令>' → 可疑（汉字占位符，无空格）",
          suspect_of('password <口令> 处') is True,
          '同上')
    check("L2_c2 反引号内 '<对应 cmd>' → 不可疑（字面量示例）",
          suspect_of('参数 `<对应 cmd>`') is False,
          '汉字占位符包进反引号就是合法的，不该报')
    check("L2_c2 全角 '〈对应 cmd〉' → 不可疑（U+3008 ≠ U+003C）",
          suspect_of('用 〈对应 cmd〉 表示') is False,
          '全角尖括号是中文文档的合法写法，被命中会是大量误报')

    # ⑦ RE_ANY_TAG 的分支边界（2026-12-11 拆两支的关键约束）
    #    ASCII 分支**不收空格**，否则 `<div class="x">` 会被当成标签名
    #    "div class=..." 而绕过 ALLOW_HTML（白名单里只有 'div'）
    check("L2_c2 '<div class=\"x\">' → 不可疑（ASCII 分支不收空格，白名单能认出 div）",
          suspect_of('<div class="x">y</div>') is False,
          '若 RE_ANY_TAG 的 ASCII 分支收了空格，这里会被误判成可疑 —— '
          '因为标签名变成 \'div class="x"\'，不在 ALLOW_HTML 里')


def layer2_exclude_consistency(mod):
    section('[L2-d] EXCLUDE_HINT 与转换器 EXCLUDE 的一致性')
    try:
        conv = load_module(CONVERTER)
    except Exception as e:
        block('无法 import 转换器读取 EXCLUDE：%s: %s' % (type(e).__name__, e))
        return
    if not hasattr(conv, 'EXCLUDE'):
        block('转换器没有 EXCLUDE 常量，无法比对')
        return
    excl = set(conv.EXCLUDE)
    hint = set(mod.EXCLUDE_HINT)
    check('L2_d EXCLUDE_HINT ⊆ EXCLUDE（检查器跳过的一定是转换器也不批量生成的）',
          hint <= excl,
          '只在 EXCLUDE_HINT 里、转换器不排除的：%s' % sorted(hint - excl))
    check('L2_d EXCLUDE_HINT 非空（防止被误清空成空集而「永远一致」）',
          len(hint) >= 4, '只有 %d 条' % len(hint))
    # 【不是失败，只是让人看见】差集方向：转换器排除但检查器没排除——
    # check_one 是「显式传单个文件」调用，不经 EXCLUDE 分支，所以不会空跑；
    # 但两边名单长期漂移会让人误以为它们是一份东西。
    delta = sorted(excl - hint)
    print('        参考：转换器 EXCLUDE 有 %d 条、EXCLUDE_HINT 有 %d 条；'
          '仅转换器排除的 %d 条 = %s'
          % (len(excl), len(hint), len(delta), '、'.join(delta) if delta else '(无)'))


# ===========================================================================
# L2-d2 HTML 实体豁免（纯函数，快，不跑转换）
# ===========================================================================

def layer2_entity_exempt(mod):
    """
    2026-12-14 新增：`entity_diff_only()` 的纯函数断言。

    【为什么要单独测】这个函数是新加的唯一一处「把 WARN 抬成 PASS」的判定。
    它一旦判宽（例如恒返回 True，或把不含实体字符的缺失项也放过），
    真丢内容就会被静默吞掉 —— 正是本项目「红到没人看/假 PASS」的反面事故。
    所以既要测「该放过的放过」，也要测「该拦的拦住」。
    """
    section('[L2-d2] entity_diff_only：HTML 实体误报的归因（不跑转换）')
    tmp = new_tmp('docchk_entity_')

    def make_md(name, body):
        p = os.path.join(tmp, name + '.md')
        write(p, body)
        return p

    # md 原样写 `&` / `>`（真实文档的形态：shell 示例必须可复制）
    shell_md = make_md('shell',
                       '# 排查\n\n示例命令：\n\n```shell\n& $gh auth status 2>&1\n```\n')
    # md 里写的是实体形态（另一种来源：粘贴来的实体文本）
    esc_md = make_md('esc',
                     '# 排查\n\n```shell\n&amp; $gh auth status 2&gt;&amp;1\n```\n')
    # 【P2-2 修】不含任何实体字符的正文，且**整段都在 md 里**（原文没有逗号，
    # 特征串就是它的前 12 字）—— 这样「md 里找不到」这条判据不会替
    # ENTITY_CHARS 护栏挡枪：删掉护栏后 f 会在 docx_plain 里命中 → 变 True → 红。
    plain_md = make_md('plain', '# 平\n\n普通正文既无实体也无尖括号\n')
    # docx 侧文本里确实有这段（原样），所以「内容在不在 docx 里」不是拦阻理由
    plain_docx = '前缀普通正文既无实体也无尖括号后缀'

    # ① 纯实体差异 + docx 侧确认 → (True, '')：这是本次豁免的正例
    ok, detail = mod.entity_diff_only(shell_md, ['&$ghauthstatus2>'],
                                      '前缀&amp;$ghauthstatus2&gt;&amp;1后缀')
    check("L2_d2 纯实体差异（docx 侧已确认）→ (True, '')",
          ok is True and detail == '', '实际 (%s, %r)' % (ok, detail))

    # ② 给了 docx 文本时走「确定」分支：实体化形态确实在 docx 里 → 可归因
    ok, _ = mod.entity_diff_only(shell_md, ['&$ghauthstatus2>'],
                                 '前缀&amp;$ghauthstatus2&gt;&amp;1后缀')
    check('L2_d2 docx 里存在实体化形态 → 可归因（确定分支）', ok is True,
          '实际 %s' % ok)
    # ②' 反例：docx 里连实体化形态都没有 → 内容是真丢了，不可归因
    ok, detail = mod.entity_diff_only(shell_md, ['&$ghauthstatus2>'],
                                      '前缀里根本没有这段内容')
    check('L2_d2 docx 里找不到实体化形态 → 不可归因（防把真丢内容判 PASS）',
          ok is False, '实际 %s' % ok)

    # ②''【P1 钉住】docx 侧文本为空/读不出 → 一律不豁免，绝不许退化成「md 里存在就算过」。
    # 这正是 QA 实测到的假 PASS：docx 文本为空（内容真不在 docx 里）却报 PASS。
    ok, detail = mod.entity_diff_only(shell_md, ['&$ghauthstatus2>'], '')
    check("L2_d2 docx 文本为空 → 不豁免（P1：没有 docx 确认就没有绿灯）",
          ok is False and 'docx 侧' in detail, '实际 (%s, %r)' % (ok, detail))
    ok, detail = mod.entity_diff_only(shell_md, ['&$ghauthstatus2>'], '   \n  ')
    check('L2_d2 docx 文本只有空白 → 不豁免（去空白后为空）',
          ok is False and 'docx 侧' in detail, '实际 (%s, %r)' % (ok, detail))
    # 弱分支只对显式开了 allow_md_only 的用例开放（真实链路永不传该开关）
    ok, _ = mod.entity_diff_only(shell_md, ['&$ghauthstatus2>'],
                                 allow_md_only=True)
    check('L2_d2 allow_md_only=True 才走 md 弱分支（开关有效）', ok is True,
          '实际 %s' % ok)

    # ③ 一条非实体缺失 → False，且 detail 能看出是哪条
    bad_feat = '完全不存在的一段正文'
    ok, detail = mod.entity_diff_only(shell_md, ['&$ghauthstatus2>', bad_feat],
                                      '前缀&amp;$ghauthstatus2&gt;&amp;1后缀')
    check('L2_d2 混入一条非实体缺失 → 整体不可归因', ok is False,
          '实际 %s' % ok)
    check('L2_d2 归因失败的 detail 点名了具体那条', bad_feat in detail,
          '实际 detail=%r' % detail)

    # ④ ENTITY_UNESCAPE 覆盖必须的实体（防止被误删/清空导致「永远归因不了」）
    ents = dict(mod.ENTITY_UNESCAPE)
    check("L2_d2 ENTITY_UNESCAPE 覆盖 &amp; / &gt; / &lt;",
          ents.get('&amp;') == '&' and ents.get('&gt;') == '>'
          and ents.get('&lt;') == '<',
          '实际 %s' % (mod.ENTITY_UNESCAPE,))

    # ⑤ 空集合边界：没实体、也没给特征串 → 不抛异常（返回 False 是可接受的）
    threw = None
    try:
        ok, detail = mod.entity_diff_only(plain_md)
    except Exception as e:
        threw = '%s: %s' % (type(e).__name__, e)
    check('L2_d2 无实体 + 无特征串 → 不抛异常', threw is None and ok is False,
          '抛了 %s 或返回 True' % threw)

    # ⑥ md 文件不存在 → (False, …) 不抛
    threw = None
    try:
        ok, detail = mod.entity_diff_only(os.path.join(tmp, '不存在.md'), ['&x>'])
    except Exception as e:
        threw = '%s: %s' % (type(e).__name__, e)
    check('L2_d2 md 不存在 → (False, …) 不抛异常',
          threw is None and ok is False and '无法读取' in detail,
          '抛了 %s；或 detail=%r' % (threw, detail))

    # ⑦ 两种形态互匹配：特征侧（解码后）与 md 侧（可能是实体形态）都要能对上
    ok_raw, _ = mod.entity_diff_only(esc_md, ['&$ghauthstatus2>'],
                                     '前缀&amp;$ghauthstatus2&gt;后缀')
    ok_ent, _ = mod.entity_diff_only(shell_md, ['&amp;$ghauthstatus2'],
                                     '前缀&amp;amp;$ghauthstatus2&gt;后缀'
                                     '或是&amp;$ghauthstatus2')
    check('L2_d2 实体形态的 md 能匹配解码后的特征串', ok_raw is True,
          '实际 %s' % ok_raw)
    check('L2_d2 原样 md 能匹配实体形态的特征串', ok_ent is True,
          '实际 %s' % ok_ent)

    # ⑧【P2-2】不含实体敏感字符的缺失项：即便 md 里能找到、docx 里也有原文，
    # 也**不能**归因 —— 那说明内容是原样在的，missing 若真发生就只能是别的原因。
    # 夹具刻意做成「两道判据里只有 ENTITY_CHARS 这一道能拦住」，
    # 这样删掉 ENTITY_CHARS 护栏 → f 在 docx_plain 里命中 → 返回 True → 变红。
    ok, detail = mod.entity_diff_only(plain_md, ['普通正文既无实体也无'], plain_docx)
    check('L2_d2 无实体字符的缺失项 → 不可归因（ENTITY_CHARS 护栏）',
          ok is False and '不含实体敏感字符' in detail,
          '实际 (%s, %r)；这条若放过，真丢内容会被判 PASS' % (ok, detail))


# ===========================================================================
# L2-e changed_md：临时 git 仓库
# ===========================================================================

def layer2_changed_md(mod):
    section('[L2-e] changed_md：三路收集 + docs/ + .md 过滤 + EXCLUDE_HINT + 中文路径')
    tmp = new_tmp('docchk_git_')
    repo = git_init(os.path.join(tmp, 'repo'))
    docs = os.path.join(repo, 'docs')

    # 基线与全部文件一次提交，后面才有「已跟踪被改动」可用
    write(os.path.join(docs, '已提交_被改动.md'), '# 旧\n')
    write(os.path.join(docs, '已提交_未改动.md'), '# 未改\n')
    write(os.path.join(docs, '提交历史索引_20261205_v1.md'), '# 排除名单\n')
    write(os.path.join(docs, '将被删除.md'), '# 删\n')
    write(os.path.join(repo, 'README.md'), '# 根\n')
    git_commit_all(repo, 'c1')

    # ① 已跟踪被改动（git diff）
    write(os.path.join(docs, '已提交_被改动.md'), '# 新\n')
    # ② 暂存未提交（git diff --cached）
    write(os.path.join(docs, '已暂存_新文件.md'), '# 暂存\n')
    git(repo, ['add', 'docs/已暂存_新文件.md'])
    # ③ 未跟踪（git ls-files --others）
    write(os.path.join(docs, '未跟踪_新文件.md'), '# 新文件\n')
    # ④ 干扰项：非 md、非 docs/、EXCLUDE_HINT 里的、被删除的
    write(os.path.join(docs, '说明.txt'), 'not markdown\n')
    write(os.path.join(repo, 'README.md'), '# 根改了\n')
    write(os.path.join(docs, '提交历史索引_20261205_v1.md'), '# 排除名单改了\n')
    git(repo, ['rm', '-q', 'docs/将被删除.md'])

    old = patch_root(mod, repo)
    try:
        got = mod.changed_md()
        again = mod.changed_md()
    finally:
        restore_root(mod, old)

    expected = sorted([
        'docs/已提交_被改动.md',
        'docs/已暂存_新文件.md',
        'docs/未跟踪_新文件.md',
    ])
    check('L2_e changed_md 收集结果（三路 + 过滤 + 排除）', got == expected,
          '期望 %s，实际 %s' % (expected, got))
    if got is not None:
        check('L2_e 中文路径没有被转义（带 -c core.quotepath=false）',
              all('\\' not in p for p in got),
              '有被转义的路径：%s' % [p for p in got if '\\' in p])
        check('L2_e EXCLUDE_HINT 里的文件被排除',
              'docs/提交历史索引_20261205_v1.md' not in got,
              '结果里出现了排除名单里的文件')
    check('L2_e 连跑两次结果一致（L4 顺带）', got == again,
          '第一次 %s，第二次 %s' % (got, again))

    # 反面对照：不带 core.quotepath=false 时中文名确实被八进制转义 ——
    # 这条证明「参数不是可有可无」，将来有人删掉参数会被立刻抓住。
    rc, raw_out = git(repo, ['diff', '--name-only', '--diff-filter=ACMR'], quote_path=False)
    check('L2_e 反面对照：不带 quotepath=false 时中文名被转义（证明参数必要）',
          rc == 0 and '\\' in raw_out,
          '原始输出没有反斜杠转义，反面对照失效：%r' % raw_out[:120])

    # --base 分支：对比指定基线（单条 diff 命令，不走三路）
    repo2 = git_init(os.path.join(tmp, 'repo_base'))
    write(os.path.join(repo2, 'docs', 'a.md'), '# v1\n')
    git_commit_all(repo2, 'c1')
    write(os.path.join(repo2, 'docs', 'a.md'), '# v2\n')
    git_commit_all(repo2, 'c2')
    old = patch_root(mod, repo2)
    try:
        got_base = mod.changed_md('HEAD~1')
    finally:
        restore_root(mod, old)
    check('L2_e changed_md(base) 只报基线以来的改动', got_base == ['docs/a.md'],
          '期望 [docs/a.md]，实际 %s' % got_base)

    # 干净仓库 → []
    cn_md = 'docs/' + '\u6e05' + '.md'   # 中文文件名：验证 quotepath 关闭后仍能识别（非 ASCII dict key 会被 lint:keys 拦，故用变量）
    repo3 = make_proj(tmp, 'repo_clean', [(cn_md, '# 清\n')], dirty=False)
    old = patch_root(mod, repo3)
    try:
        got_clean = mod.changed_md()
    finally:
        restore_root(mod, old)
    check('L2_e 工作区干净时返回空列表（无改动 → 退出码 0 的前提）', got_clean == [],
          '期望 []，实际 %s' % got_clean)

    # git 不可用（git() 返回 None）→ changed_md 必须返回 None，让 main() 报 exit 2
    # 而不是静默返回空列表（那会把「查不了」伪装成「没改动」）。
    old_git = mod.git
    mod.git = lambda args: None
    old = patch_root(mod, repo)
    try:
        got_none = mod.changed_md()
    finally:
        mod.git = old_git
        restore_root(mod, old)
    check('L2_e git 出错时返回 None（不得伪装成「无改动」）', got_none is None,
          '实际 %s' % got_none)


# ===========================================================================
# L2-f main() 四路分级（桩转换器，快）
# ===========================================================================

def layer2_main_grading(mod):
    section('[L2-f] main() 分级与退出码：PASS / FAIL / WARN / ERROR / --list / 无改动')
    tmp = new_tmp('docchk_main_')
    stub = make_stub(tmp)
    log = os.path.join(tmp, 'stub_calls.log')
    old_log = os.environ.get('DOCCHK_STUB_LOG')
    os.environ['DOCCHK_STUB_LOG'] = log
    try:
        # G1 missing==0 → PASS + 退出码 0
        flat_md = 'docs/' + '\u5e73' + '.md'   # 同上：中文文件名用变量，避免非 ASCII dict key
        repo = make_proj(tmp, 'g1', [(flat_md, '# 平\n\n普通正文。\n')])
        code, out = run_main(mod, repo, stub, [], 'zero')
        check('L2_f G1 missing==0 → [  PASS ]', LABEL_PASS in out, out.strip()[:160])
        check('L2_f G1 missing==0 → 退出码 0', code == 0, '实得 %s' % code)

        # G2 missing>0 + 疑尖括号 → FAIL + 退出码 1
        repo = make_main_repo(tmp, 'g2', '# 尖\n\n伪标签 <url> 在这里。\n')
        code, out = run_main(mod, repo, stub, [], 'one')
        check('L2_f G2 missing>0 且有尖括号 → [  FAIL ]', LABEL_FAIL in out, out.strip()[:160])
        check('L2_f G2 missing>0 且有尖括号 → 退出码 1', code == 1, '实得 %s' % code)

        # G3 missing>0 但无尖括号 → WARN + 退出码 0（实体误报不该阻断）
        repo = make_main_repo(tmp, 'g3', '# 无尖\n\n这行没有任何尖括号。\n')
        code, out = run_main(mod, repo, stub, [], 'one')
        check('L2_f G3 missing>0 无尖括号 → [  WARN ]', LABEL_WARN in out, out.strip()[:160])
        check('L2_f G3 missing>0 无尖括号 → 退出码 0', code == 0, '实得 %s' % code)

        # G3b missing>0、无尖括号、缺失项**全部**可归因为实体差异 + docx 侧确认 → PASS
        # （2026-12-14 新增。桩用 mode='entity'：既报 `缺失 1`，又打印 [C-1] 行给出
        #   具体特征串，并写一个含 `&amp;$ghauthstatus` 的最小 docx ——
        #   三者齐了才走得到「豁免成功」这条路径。）
        # 这条是本次改动的核心断言：若 entity_diff_only 被判宽/判窄、或 docx 侧
        # 确认被掐断（QA P1），这里立刻红。
        ent_md = ('# 实体\n\n示例命令：\n\n```shell\n'
                  '& $gh auth status 2>&1\n```\n')
        repo = make_main_repo(tmp, 'g3b', ent_md)
        code, out = run_main(mod, repo, stub, [], 'entity')
        check('L2_f G3b 缺失项全部可归因为实体 + docx 确认 → [  PASS ]',
              LABEL_PASS in out, out.strip()[:200])
        check('L2_f G3b 缺失项全部可归因为实体 + docx 确认 → 退出码 0',
              code == 0, '实得 %s' % code)

        # G3c missing>0、无尖括号、缺失项**无法**归因 → 仍 WARN + 退出码 0
        # （兜底不放松：桩 mode='one' 不给 [C-1] 特征串，md 里也没有实体，什么都归因不了）
        repo = make_main_repo(tmp, 'g3c',
                              '# 无尖括号\n\n这段正文既没有实体字符也没有尖括号。\n')
        code, out = run_main(mod, repo, stub, [], 'one')
        check('L2_f G3c 缺失项无法归因 → 仍 [  WARN ]', LABEL_WARN in out,
              out.strip()[:200])
        check('L2_f G3c 缺失项无法归因 → 退出码 0', code == 0, '实得 %s' % code)

        # G3d 特征串可归因、但**没有 docx 侧确认** → 必须 WARN，不许 PASS
        # （QA P1 的直接复现：桩 mode='entity_no_docx' 不写 docx。若有人把
        #   entity_diff_only 的「docx 为空即不豁免」改回去，这条会变成 PASS → 红。）
        repo = make_main_repo(tmp, 'g3d', ent_md)
        code, out = run_main(mod, repo, stub, [], 'entity_no_docx')
        check('L2_f G3d 没有 docx 侧确认 → 不许 PASS，须 [  WARN ]',
              LABEL_PASS not in out and LABEL_WARN in out, out.strip()[:240])
        check('L2_f G3d 没有 docx 侧确认 → 退出码 0', code == 0, '实得 %s' % code)

        # G3e 缺失 12 条但只核到 2 条 → 降级 WARN（「没核全不敢判 PASS」）
        # （QA P2-3：这条分支原来无断言。桩 mode='entity_many' 的两条特征串**都**能
        #   归因，所以唯一拦阻理由就是条数不够 —— 删掉降级分支它立刻变 PASS → 红。）
        repo = make_main_repo(tmp, 'g3e', ent_md)
        code, out = run_main(mod, repo, stub, [], 'entity_many')
        check('L2_f G3e 只核验了部分缺失项 → 降级 [  WARN ]',
              LABEL_PASS not in out and LABEL_WARN in out, out.strip()[:240])
        check('L2_f G3e 只核验了部分缺失项 → 输出注明「仅核验前」',
              '仅核验前' in out, out.strip()[:240])
        check('L2_f G3e 只核验了部分缺失项 → 退出码 0', code == 0, '实得 %s' % code)

        # G4 触发词 + 无证据 → 打印 WARN 提示，但退出码不变
        assert_md = 'docs/' + '\u65ad\u8a00' + '.md'   # 同上
        repo = make_proj(tmp, 'g4', [(assert_md, '# 断言\n\n该端点无角色限制。\n')])
        code, out = run_main(mod, repo, stub, [], 'zero')
        check('L2_f G4 断言类措辞提示已打印（6.2）',
              '断言类措辞未附实测证据' in out, out.strip()[:200])
        check('L2_f G4 断言类措辞 WARN 不抬退出码', code == 0, '实得 %s' % code)

        # G5 转换器跑不出 `缺失 N` → ERROR（记 WARN，不记 FAIL）
        repo = make_main_repo(tmp, 'g5', '# 坏\n\n正文。\n')
        code, out = run_main(mod, repo, stub, [], 'none')
        check('L2_f G5 转换未完成 → [ ERROR ]（不是 FAIL）', LABEL_ERROR in out, out.strip()[:160])
        check('L2_f G5 转换未完成 → 退出码 0（记人工看，不阻断）', code == 0, '实得 %s' % code)

        # G6 --list 只列文件、不跑转换（用桩的调用日志判定）
        if os.path.exists(log):
            os.remove(log)
        repo = make_main_repo(tmp, 'g6', '# 列\n\n正文。\n')
        code, out = run_main(mod, repo, stub, ['--list'], 'zero')
        check('L2_f G6 --list 列出待校验文件', '将校验 1 份' in out, out.strip()[:160])
        check('L2_f G6 --list 退出码 0', code == 0, '实得 %s' % code)
        called = os.path.exists(log) and os.path.getsize(log) > 0
        check('L2_f G6 --list 没有真的跑转换（桩未被调用）', not called,
              '桩被调用了，转换被偷偷执行：%s' % (io.open(log, encoding='utf-8').read()[:120]
                                                  if called else ''))

        # G7 无改动 → 跳过内容校验 + 退出码 0
        clean_md = 'docs/' + '\u5e72\u51c0' + '.md'   # 同上
        repo = make_proj(tmp, 'g7', [(clean_md, '# 干净\n')], dirty=False)
        code, out = run_main(mod, repo, stub, [], 'zero')
        check('L2_f G7 无改动 md → 提示跳过内容校验', '跳过内容校验' in out, out.strip()[:160])
        check('L2_f G7 无改动 md → 退出码 0', code == 0, '实得 %s' % code)

        # G8 只有 EXCLUDE_HINT 里的文件改动 → 同样跳过
        repo = git_init(os.path.join(tmp, 'g8'))
        write(os.path.join(repo, 'docs', '提交历史索引_20261205_v1.md'), '# v1\n')
        git_commit_all(repo, 'c1')
        write(os.path.join(repo, 'docs', '提交历史索引_20261205_v1.md'), '# v2\n')
        code, out = run_main(mod, repo, stub, [], 'zero')
        check('L2_f G8 EXCLUDE_HINT 文件改动 → 不纳入（跳过内容校验）',
              '跳过内容校验' in out, out.strip()[:160])
        check('L2_f G8 EXCLUDE_HINT 文件改动 → 退出码 0', code == 0, '实得 %s' % code)
    finally:
        if old_log is None:
            os.environ.pop('DOCCHK_STUB_LOG', None)
        else:
            os.environ['DOCCHK_STUB_LOG'] = old_log


def make_main_repo(parent, name, md_body):
    """造一个「改动过的 docs/ 单文件」项目：先提交一版，再改一版 → git diff 命中。"""
    repo = git_init(os.path.join(parent, name))
    path = os.path.join(repo, 'docs', 'case.md')
    write(path, '# v1\n\n旧正文。\n')
    git_commit_all(repo, 'c1')
    write(path, md_body)
    return repo


# ===========================================================================
# L2-g 慢例：桩转换器驱动（不依赖 editor_sdk）
# ===========================================================================

def snapshot_docs_docx():
    """docs/ 下所有 docx 的 md5 快照（判据说明 6.3⑤ 要求跑完逐字节相同）。"""
    d = os.path.join(ROOT, 'docs')
    out = {}
    if not os.path.isdir(d):
        return out
    for f in sorted(os.listdir(d)):
        if f.lower().endswith('.docx'):
            p = os.path.join(d, f)
            try:
                out[f] = md5_of(p)
            except Exception:
                out[f] = '(读不到)'
    return out


def html_artifact(name):
    """
    转换器的中间产物路径：`output/md2docx/<name>.html`。

    【为什么要管它】`md2docx_batch.py` 每次转换都会写这个 HTML（便于排查），而
    `check_one()` 只负责还原/删除 `docs/` 里的 docx，不管它。慢例跑几轮就在
    `output/md2docx/` 里堆一堆 `_selftest_docchk_*.html`。自检要自己收拾干净，
    否则「跑一次自检多 4 个垃圾文件」会让人不敢跑它。
    """
    return os.path.join(ROOT, 'output', 'md2docx', name + '.html')


# 本自检产物的统一前缀。两个目录共用：
#   output/md2docx/  ← 转换器的中间 HTML
#   docs/            ← check_one 备份/还原时可能落下的 docx
# 用前缀识别归属，是因为自检要能安全删掉「上次自己留下的」文件而绝不误伤真实文档。
STALE_PREFIX = '_selftest_docchk_'


def sweep_stale_artifacts():
    """
    清掉**上次运行遗留**的本自检产物，返回被删的文件名列表（用于打印）。

    【为什么必须有这一步】`layer2_slow_probes` 的 finally 只删「本次新产生」的文件
    （判据是 `not preexisting`）。若上一次运行被中断、或与另一个转换进程并行，
    产物会留在共享目录里，而它**永远不会进 to_clean** —— 于是残留永久累积，
    且 L3 断言每次都红，自检无法自愈。2026-12-11 实际踩到，只能手工 rm。

    【为什么可以放心按前缀删】`_selftest_docchk_` 只由 `html_artifact()` 与
    fixture 里的 `fileName` 生成，真实文档不会用这个前缀（docs/ 下真实文件都是
    中文名 + 日期编号）。删错的风险为零。

    【为什么不删非本前缀的东西】`output/md2docx/` 里还有别人正常转换的产物，
    一律不碰 —— 这个函数只负责收拾自检自己的垃圾。
    """
    removed = []
    targets = [
        (os.path.join(ROOT, 'output', 'md2docx'), '.html'),
        (os.path.join(ROOT, 'docs'), '.docx'),
    ]
    for d, ext in targets:
        if not os.path.isdir(d):
            continue
        try:
            names = os.listdir(d)
        except Exception:
            continue
        for n in names:
            if not n.startswith(STALE_PREFIX) or not n.endswith(ext):
                continue
            try:
                os.remove(os.path.join(d, n))
                removed.append(n)
            except Exception:
                # 删不掉（被占用）不该让自检崩，但要让它可见 —— 下面的断言会红
                pass
    return sorted(removed)


RETRIED = []


def check_one_with_retry(mod, md_path, label):
    """
    跑一次 `check_one()`；拿不到 `缺失 N` 时**重试一次**再判定为环境问题。

    【为什么必须重试，而不是一次不成就 exit 2】踩过：
      单独跑本自检连过 5 次；放进 `npm run selftest`（11 个自检串起来跑）时，
      慢例偶发拿到 `缺失 ?`（即转换器内层没吐 verify JSON）→ 被判「检查器不可用」→ exit 2。
      根因是转换器依赖外部 docx 插件、且把中间产物写进**共享的** `output/md2docx/`
      与 `docs/`：与别的转换进程（别人的 `md2docx`、另一个自检）撞上时会偶发丢 verify 输出。
      一次偶发就报「检查器坏了」会让人去查一个不存在的问题 —— 所以重试一次；
      两次都拿不到才认定环境真的不可用（那种情况重试也不会好，例如缺 python 依赖）。
    """
    r = mod.check_one(md_path)
    if r.get('err') is not None:
        time.sleep(0.8)
        r = mod.check_one(md_path)
        r['retried'] = True
        RETRIED.append(label)
    return r


def layer2_slow_probes(mod, fixture):
    section('[L2-g] 慢例：桩转换器驱动（不依赖 editor_sdk），验证 check_one 的原料')
    probes = fixture['slowProbes']
    tmp = new_tmp('docchk_slow_')
    slow_stub = make_slow_stub(tmp)   # 慢例专用桩：不碰 md2docx_batch / editor_sdk

    # 【必须先把上次遗留的垃圾清掉，再拍 before 快照】
    #
    # 2026-12-11 踩到：自检在 finally 里清理时用的是 `not html_preexisting`，
    # 即「跑之前不存在才删」。于是**上一次运行留下的** `_selftest_docchk_*.html`
    # 永远进不了 to_clean、永远删不掉；而下面那条 L3 断言只看「目录里有没有这个前缀」，
    # 不区分是不是本次产生的 —— 结果**一次残留会永久污染之后每一次运行**，
    # 自检自己无法自愈，只能用 `rm` 手工解决。
    #
    # 这比红更糟：它会让这个自检长期红灯 → 人开始无视它 → 真问题也被无视。
    # 根源是转换器把中间产物写进**共享的** output/md2docx/，并行跑或进程被中断就会留残。
    #
    # 所以：这里主动清场。`_selftest_docchk_` 是本自检专用的文件名前缀
    # （见 html_artifact 与 fixture 的 fileName），不会误删真实文档产物。
    # 清理数量会打印出来 —— 如果经常非 0，说明上游有进程在中断，值得查。
    swept = sweep_stale_artifacts()
    if swept:
        print('  ※ 清掉了上次遗留的 %d 个中间产物：%s'
              % (len(swept), '、'.join(swept)))
    else:
        print('  上次无遗留中间产物（正常）')

    before = snapshot_docs_docx()
    # 两个「开跑时」的产物名快照，供末尾断言比较「本次是否多出东西」。
    # 必须在 sweep 之后拍 —— 否则会把刚清掉的上次遗留也算进基线，等于白清。
    before_docx_names = {n for n in before if n.startswith(STALE_PREFIX)}
    before_html_names = set()
    _out_dir0 = os.path.join(ROOT, 'output', 'md2docx')
    if os.path.isdir(_out_dir0):
        try:
            before_html_names = {n for n in os.listdir(_out_dir0)
                                 if n.startswith(STALE_PREFIX)}
        except Exception:
            before_html_names = set()
    results = {}
    to_clean = []          # 本次自检新产生的文件（原本不存在的），跑完一律删掉
    old_paths = patch_real_paths(mod)
    mod.CONVERTER = slow_stub   # 慢例用桩（不调用真转换器，不依赖 editor_sdk）
    try:
        for p in probes:
            name = p['fileName']
            md_path = os.path.join(tmp, name + '.md')
            write(md_path, p['md'])
            target_docx = os.path.join(ROOT, 'docs', name + '.docx')
            html = html_artifact(name)
            preexisting = os.path.exists(target_docx)
            html_preexisting = os.path.exists(html)
            r = check_one_with_retry(mod, md_path, p['id'])
            results[p['id']] = r

            if not preexisting and os.path.exists(target_docx):
                to_clean.append(target_docx)
            if not html_preexisting and os.path.exists(html):
                to_clean.append(html)

            if r['err'] is not None:
                block('真实转换跑不出「缺失 N」（%s）：%s' % (p['id'], r['err']))
                continue

            exp = p['expect']
            check('L2_g %s 转换器给出 missing %s' % (p['id'], '== 0' if exp['missingIsZero'] else '> 0'),
                  (r['missing'] == 0) if exp['missingIsZero'] else (r['missing'] > 0),
                  '实际 missing=%s' % r['missing'])
            check('L2_g %s suspect=%s（has_angle_suspect 判定）' % (p['id'], exp['suspect']),
                  r['suspect'] == exp['suspect'], '实际 %s' % r['suspect'])
            if exp.get('entityOk'):
                # 【QA P2-1】实体豁免慢例：不走 spec_level（它只认
                # missing/suspect，不认实体豁免），改断言 check_one 的豁免原料。
                # 这样「docx_plain 接线被掐 / recompute 恒 [] / docx_plain_text 恒 ''」
                # 三种链路掐断才会在这里变红（2026-12-19 起该慢例走慢例桩，
                # 仍经 check_one 的 docx 侧确认路径）。
                check('L2_g %s 实体豁免：entity_ok=True' % p['id'],
                      r.get('entity_ok') is True,
                      '实际 %s（detail=%r）' % (r.get('entity_ok'),
                                               r.get('entity_detail')))
                check('L2_g %s 实体豁免：至少核验 1 条特征串' % p['id'],
                      (r.get('entity_feats') or 0) >= 1,
                      '实际 entity_feats=%s' % r.get('entity_feats'))
                check('L2_g %s 分级应为 PASS（实体豁免）' % p['id'],
                      exp['level'] == 'PASS', '夹具期望写错：%s' % exp['level'])
            else:
                lv = spec_level(r['missing'], r['suspect'], r['err'])
                check('L2_g %s 分级应为 %s（6.2 表格）' % (p['id'], exp['level']),
                      lv == exp['level'], '实际 %s' % lv)
    finally:
        restore_real_paths(mod, old_paths)
        # 兜底：check_one 的还原分支若被改坏，别把临时 docx 留在 docs/ 里；
        # 顺带清掉转换器写的 HTML 中间产物。
        for f in to_clean:
            try:
                os.remove(f)
            except Exception:
                pass

    after = snapshot_docs_docx()
    check('L3 docs/ 里的 docx 跑完逐字节不变（6.3⑤ 备份/还原）', before == after,
          '有 docx 被改动或残留：前 %d 个 / 后 %d 个；差异 %s'
          % (len(before), len(after), sorted(set(after) - set(before)) or '内容变化'))

    # 残留检查必须放在 before/after 比对之后：残留本身就是「变了」，上面已经报过。
    # 这里再单独说一句，是为了区分「内容被改」和「多出文件」两种事故。
    #
    # 【判据是「不得比开跑时多」，不是「目录里不许有」】2026-12-11 修正。
    # 原写法查「目录里有没有 _selftest_docchk_ 前缀」，不区分归属 —— 上次中断
    # 留下的垃圾会让本次永久报红，且自检无法自愈。现在开跑前已 sweep 过，
    # 所以「跑完比开跑多出来的」才真的是本次没清理干净。
    docx_new = sorted(set(after) - set(before_docx_names))
    docx_new_stale = [n for n in docx_new if n.startswith(STALE_PREFIX)]
    check('L3 慢例没有在 docs/ 留下临时 docx', not docx_new_stale,
          '本次新增残留：%s（开跑前已 sweep 掉上次遗留 %d 个）'
          % (docx_new_stale, len(swept)))

    # output/ 侧同理：与开跑前的快照比较，而不是「目录里有没有这个前缀」。
    out_dir = os.path.join(ROOT, 'output', 'md2docx')
    html_now = set()
    if os.path.isdir(out_dir):
        try:
            html_now = {n for n in os.listdir(out_dir) if n.startswith(STALE_PREFIX)}
        except Exception:
            html_now = set()
    html_new = sorted(html_now - before_html_names)
    check('L3 慢例没有在 output/md2docx 留下 HTML 中间产物', not html_new,
          '本次新增残留：%s（开跑前已 sweep 掉上次遗留 %d 个）'
          % (html_new, len(swept)))
    return probes, results


def layer4_conversion_determinism(mod, fixture, results):
    section('[L4] 确定性：同一份 md 再跑一次（桩转换器），结论必须一致')
    if not results:
        check('L4 真实转换可重复', False, '慢例一条都没跑成（见 L2-g 的 BLOCK）')
        return
    p = fixture['slowProbes'][0]
    tmp = new_tmp('docchk_repeat_')
    md_path = os.path.join(tmp, p['fileName'] + '_r2.md')
    write(md_path, p['md'])
    target_docx = os.path.join(ROOT, 'docs', p['fileName'] + '_r2.docx')
    html = html_artifact(p['fileName'] + '_r2')
    old_paths = patch_real_paths(mod)
    mod.CONVERTER = make_slow_stub(tmp)   # 复用慢例桩：不依赖 editor_sdk
    try:
        r2 = check_one_with_retry(mod, md_path, p['fileName'] + '_r2')
    finally:
        restore_real_paths(mod, old_paths)
        for f in (target_docx, html):
            if os.path.exists(f):
                try:
                    os.remove(f)
                except Exception:
                    pass
    r1 = results.get(p['id'])
    if r1 is None:
        check('L4 真实转换可重复', False, '首轮结果缺失')
        return
    same = (r1['missing'] == r2['missing'] and r1['suspect'] == r2['suspect']
            and r2['err'] is None)
    check('L4 真实转换连跑两次结论一致', same,
          '第一次 missing=%s suspect=%s；第二次 missing=%s suspect=%s err=%s'
          % (r1['missing'], r1['suspect'], r2['missing'], r2['suspect'], r2['err']))

    # 内容相同的两份临时 md 判定一致
    a = os.path.join(tmp, 'same_a.md')
    b = os.path.join(tmp, 'same_b.md')
    write(a, '# 同\n\n该端点无角色限制。\n')
    write(b, '# 同\n\n该端点无角色限制。\n')
    ha = mod.scan_assertions_without_evidence(a)
    hb = mod.scan_assertions_without_evidence(b)
    check('L4 内容相同的两份 md 判定一致（无跨文件状态残留）',
          [(h['line'], h['words']) for h in ha] == [(h['line'], h['words']) for h in hb],
          'a=%s b=%s' % (ha, hb))


# ===========================================================================
# L3 汇总
# ===========================================================================

def layer3_aggregates(assert_probes, actual_total, expected_total,
                      wordlist_probes, slow_probes):
    section('[L3] 汇总：数字与夹具表推导值一致')
    pos = [p for p in assert_probes if p['expectHits']]
    neg = [p for p in assert_probes if not p['expectHits']]
    check('L3 正例 + 反例 = 断言类夹具总数',
          len(pos) + len(neg) == len(assert_probes),
          '%d + %d ≠ %d' % (len(pos), len(neg), len(assert_probes)))
    check('L3 正例数 ≥ 5', len(pos) >= 5, '只有 %d 个' % len(pos))
    check('L3 反例数 ≥ 10', len(neg) >= 10, '只有 %d 个' % len(neg))
    check('L3 实际命中总数 = 夹具表推导值', actual_total == expected_total,
          '实际 %d，期望 %d' % (actual_total, expected_total))
    check('L3 词表单测 ≥ 4 条', len(wordlist_probes) >= 4,
          '只有 %d 条' % len(wordlist_probes))
    levels = set(p['expect']['level'] for p in slow_probes)
    check('L3 慢例覆盖 PASS / FAIL / WARN 三态', {'PASS', 'FAIL', 'WARN'} <= levels,
          '只覆盖了 %s' % sorted(levels))


# ===========================================================================
# main
# ===========================================================================

def fingerprint():
    try:
        data = open(CHECKER, 'rb').read()
        return hashlib.md5(data).hexdigest(), len(data)
    except Exception:
        return '(读不到)', -1


def shown_checker_path():
    """
    给人看的被测文件路径：优先相对仓库根。

    【为什么套一层 try】反向验证时被测文件是临时目录里的副本，而 Windows 上临时目录在
    C: 盘、仓库在 D: 盘 —— `os.path.relpath` 跨盘直接抛
    `ValueError: path is on mount 'C:', start on mount 'D:'`。
    这一行本来只是打印用，抛异常会把「自检已经给出 PASS/FAIL」的结论冲成 exit 2
    （实测踩过：明明全过，最后却以「没有结论」收场）。
    """
    try:
        return os.path.relpath(CHECKER, ROOT)
    except Exception:
        return CHECKER


def main():
    print('检查器自检：check_changed_docs_content.py（check:docs-diff）')
    print('被测文件：%s' % CHECKER)
    print('判据真源：docs/检查器自检判据说明_六检查器_20261211.md 第六节')

    fixture = None
    try:
        with io.open(FIXTURE, encoding='utf-8') as f:
            fixture = json.load(f)
    except Exception as e:
        block('夹具表读不到（%s）：%s: %s' % (FIXTURE, type(e).__name__, e))

    fixture_count = 0
    layer0_syntax()
    mod = None
    if not BLOCKED:
        mod = layer1_gate()

    if mod is not None and fixture is not None and not BLOCKED:
        assert_probes, actual_total, expected_total = layer2_assertion_probes(mod, fixture)
        wordlist_probes = layer2_wordlist_units(mod, fixture)
        layer2_angle_gap(mod)
        layer2_angle_suspect(mod)
        layer2_exclude_consistency(mod)
        layer2_entity_exempt(mod)
        layer2_changed_md(mod)
        layer2_main_grading(mod)
        slow_probes, results = layer2_slow_probes(mod, fixture)

        # 夹具总数 = 断言类 19 + 词表单测 5 + 慢例 5 + 场景型 15
        #   （场景型 15：changed_md 的 3 个临时仓库（含 base / 干净仓库）
        #     + main() 的 G1-G8 共 8 个 + G3b/G3c/G3d/G3e 实体豁免 4 个）
        # 只报「断言 N 条」而不报「夹具 42 个」，看的人无法核对 N 是怎么来的。
        fixture_count = (len(assert_probes) + len(wordlist_probes)
                         + len(fixture['slowProbes']) + 15)

        layer3_aggregates(assert_probes, actual_total, expected_total,
                          wordlist_probes, fixture['slowProbes'])
        layer4_conversion_determinism(mod, fixture, results)

    # ---- 收尾输出 ----
    for d in TMPDIRS:
        shutil.rmtree(d, ignore_errors=True)

    md5, size = fingerprint()
    total = len(PASSED) + len(FAILED)

    if BLOCKED:
        print('\n[selftest] 结论：没有结论（检查器自身不可用 / 环境缺失，判据比对不完整）')
        for b in BLOCKED:
            print('  ✗ %s' % b)
        print('[selftest] 检查器 md5: %s  文件大小: %d 字节' % (md5, size))
        print('[selftest] 被测文件：%s' % shown_checker_path())
        return 2

    if FAILED:
        print('\n[selftest] FAIL %d 条不通过（通过 %d 条 / %d 个夹具）'
              % (len(FAILED), len(PASSED), fixture_count))
        for name, detail in FAILED:
            print('  ✗ %s —— %s' % (name, detail))
        print('[selftest] 检查器 md5: %s  文件大小: %d 字节' % (md5, size))
        print('[selftest] 被测文件：%s' % shown_checker_path())
        print('[selftest] 先看有没有 L1/BLOCK —— 若门禁挂了，先修检查器或环境，别改夹具。')
        return 1

    print('\n[selftest] PASS %d 个夹具 / %d 条断言 / 5 层'
          '（L0 语法 · L1 门禁 · L2 逐夹具 · L3 汇总 · L4 确定性）'
          % (fixture_count, total))
    print('[selftest] 检查器 md5: %s  文件大小: %d 字节' % (md5, size))
    print('[selftest] 被测文件：%s' % shown_checker_path())
    print('[selftest] 已修缺口：ANGLE_HINT 原只匹配 <[A-Za-z]，\'<对应 cmd>\' 这类汉字尖括号'
          '探测不到 → 真丢内容只报 WARN。2026-12-11 已放宽到「ASCII ∪ 汉字」，现正确判 FAIL。')
    print('[selftest] 仍存的口径差：转换器 md2docx_batch.py 仍会把 <br> 字面量算进「缺失」，'
          '故含 <br> 的文档 missing>0；判定层已排除 br 白名单 → 只报 WARN 不报 FAIL。')
    if RETRIED:
        print('[selftest] 注意：%d 个慢例首次没拿到「缺失 N」、重试后成功（转换器共享目录并发所致，'
              '不是检查器问题）：%s' % (len(RETRIED), '、'.join(RETRIED)))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception:
        import traceback
        traceback.print_exc()
        md5, size = fingerprint()
        print('[selftest] 结论：没有结论（自检自身异常）')
        print('[selftest] 检查器 md5: %s  文件大小: %d 字节' % (md5, size))
        sys.exit(2)
