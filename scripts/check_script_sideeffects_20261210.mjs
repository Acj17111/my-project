#!/usr/bin/env node
/**
 * scripts/check_script_sideeffects_20261210.mjs · 脚本副作用标注检查（M-2）
 *
 * ============================================================================
 * 一、为什么需要这个脚本
 * ============================================================================
 * `scripts/` 里有脚本会真实建项目组、整份替换云端快照、批量改档位常量、清空演示数据。
 * 跑错一个就改掉线上数据，而且事后无痕迹 —— 这类风险靠「人记得看文件头」防不住：
 * 文件头里有没有 ⚠️ 全靠写的人自觉，新人接手时根本不知道自己手里的脚本会不会写库。
 *
 * 本脚本把这条约束变成机器强制的：**有写副作用的脚本，文件头必须有警示 + 必须有还原路径 +
 * 必须写明目标范围**，三条全中才算合规。
 *
 * ============================================================================
 * 二、判据（三层，逐层收窄误报）
 * ============================================================================
 *
 * 第一层 · 这个脚本有没有「写副作用」？（任一即算）
 *   A1 真业务写请求  —— 源码出现写动词字面量 `'POST' | 'PUT' | 'PATCH' | 'DELETE'`，
 *                       且**该调用附近的 URL** 不是 CDP 调试端点、不是登录端点。
 *   A2 直接写 store  —— `.flush(` / `flushNow(` / `d.<集合>.push(` / `store.replace(` /
 *                       `store.reset(`（见下方「A2 为什么比任务卡多三种」）。
 *   A3 显式声明      —— 注释里写了「会修改线上数据 / 会变更线上数据」，兜底。
 *
 * 第二层 · 误报过滤
 *   ① 上下文判定法（解决 CDP / 登录误报）
 *      只看写请求那一行会把「PUT /json/new」「POST /api/auth/login」全算成写业务数据。
 *      所以从写请求所在行向上找 6 行、向下找 2 行，**按「离得最近的 URL」判定**归类：
 *        URL 命中 /json/new | /json/version | /devtools/ | webSocketDebuggerUrl → CDP，不计
 *        URL 命中 /api/auth/login | /api/auth/refresh                        → 登录，不计
 *        其余                                                                → 业务写，计
 *      为什么用「上下文」而不是「整份文件」：一个文件常常既登录又写业务
 *      （如 verify_membercount 里有 1 处 LOGIN + 2 处建组），按整份文件判会整片归成一类。
 *
 *   ② 隔离实例识别（解决「写自己的临时库」被当成「写线上库」）
 *      多数验收脚本会起一台**进程内隔离实例**：临时 dataDir + 随机端口（或 4176），
 *      写的是临时目录里的引擎，**碰不到 4174 云端实例、碰不到 data/**。
 *      识别依据（任一）：`mkdtemp` / `makeEngine(` / `tmpdir()` / `dataDir` / `:4176` /
 *      源码声明「临时 dataDir」「隔离实例」「不碰 4174」。
 *      反向保护：若同一文件里存在**指向 4174 的基址常量**或 `ONLINE_BASE_URL`，豁免失效
 *      （防止「一边起隔离引擎、一边写线上」的脚本被误豁免）。
 *      被豁免的脚本**在输出里单独列出并注明理由**，不静默跳过 —— 运维要知道它为什么没要求 ⚠️。
 *
 * 第三层 · 合不合规（三条全中）
 *   ① 有效果警示：文件头 40 行内含 `⚠️` / `会修改` / `会变更`
 *   ② 有还原说明：全文件含 `还原|回滚|rollback|恢复原状` **且** 含具体还原手段
 *                   `unsplit|renegotiate|重置|恢复|还原命令`
 *      —— 「且」是刻意的：只出现「还原」二字不够（常见于「无法还原」这种否定句），
 *         必须指出拿什么手段还原。
 *   ③ 有目标范围：文件头 40 行内出现 `PG-\d{3}` / 集合名 / 文件路径
 *
 * ============================================================================
 * 三、与任务卡判据的三处差异（都是实测推出来的，不是偷懒）
 * ============================================================================
 * ① 写请求识别从「只看 `method: 'POST'`」扩到「任何写动词字面量」。
 *    本项目大量脚本把方法当参数传：`api('POST', '/api/v2/budget/books', ...)`、
 *    `call('PUT', '/api/progress/prg-002', ...)`、`req(engine, 'POST', '/api/service/chat')`。
 *    只认 `method:` 会漏掉 `verify_p21_agent_actions_live`（它真的建书+拆分，任务卡 M-2-C#2 明确
 *    要求必须识别）等 5 个真写线上脚本 —— 这是比误报更危险的漏判。
 *
 * ② A2 多了 `store.replace(` 与 `store.reset(`。
 *    `scripts/reset-demo.js` 用 `store.reset()` 直接把演示数据整份重置（只留一份备份），
 *    一行 `.flush(/.push(` 都没有 —— 按任务卡原判据会漏掉这个「一键清空」的脚本。
 *    `store.replace(` 是整份替换（restore_cloud_snapshot 用它全量还原）。
 *
 * ③ 隔离实例豁免同时作用于 A1 与 A2。
 *    任务卡只对「写 store」写了豁免。但实测有 7 个脚本是「起隔离实例 + 对实例发 HTTP 写请求」
 *    （verify_screen_20 / verify_release / verify_d10_evidence / verify_qa_fixes /
 *     verify_screens_18_25_26_42_45 / verify_screen_22_agents / verify_membercount），
 *    它们写的是同一个临时库，只是走了 HTTP 而不是直接 push。
 *    判据的核心目的是区分「写自己的临时库」与「写线上库」，两者应同等对待。
 *
 * 明确不做：不扫 `fs.writeFile`。实测 0 命中（项目里没有脚本往 data/ 或 logs/ 写文件），
 * 写走 `store.replace()` → `flush()` → `fs` 这条链，盯 store 方法就够。
 * 若将来出现直接落盘脚本，在这里补 A2 模式即可（TODO 见 analyzeFile 注释）。
 *
 * ============================================================================
 * 三点五、判据演进 · 每条排除规则的由来（全是「为什么」，代码本身看不出来）
 * ============================================================================
 * 这份判据经四轮打磨定稿（3ef37fe → fc05650 → 842dd9a → 本版），每一条排除都是踩过才加的。
 * 后人改判据前**务必先读这一节**，否则会把已经堵上的洞重新打开。
 *
 * ① 为什么要在检测前**剥离注释**（stripComments）
 *    第一版直接扫原文，结果注释里的**否命题**被当成证据：
 *    一个脚本注释写「本文件没有任何 mkdtemp / tmpdir / :4176，它是隔离实例，不碰 4174」，
 *    检查器就读出了「mkdtemp 临时目录 + 隔离端口 :4176」两个豁免理由 ——
 *    一个真建 PG-999 并 flush() 写盘的脚本拿到了退出码 0。
 *    现在：A1/A2 与隔离识别只看剥离后的代码；自我声明类文字降为**弱标记，不得单独成立**。
 *    剥离用「等长空格替换」而不是删除，保证字符偏移与行号不变。
 *
 * ② 为什么「线上写入」不再看变量名（原 RE_LIVE_BASE 已删）
 *    第一版按 `const xxxBase = 'http://…:4174'` 这种赋值形态匹配，两种写法直接绕过：
 *      · 内联 URL：`fetch('http://127.0.0.1:4174/api/…', { method: 'POST' })`
 *      · 变量名不叫 base/url：`const HOST = 'http://127.0.0.1:4174'`
 *    更糟的是检查器自己的 evidence 里明写着 4174，结论却是「豁免」——
 *    **判定依据和证据不是同一个东西**，这种不一致比漏判更难查。
 *    现在：只看代码里的 4174 字面量 + 上下文窗口里有没有写动词，与变量名彻底解耦。
 *
 * ③ 为什么 4174 **不要求冒号**（`/\b4174\b/`）
 *    第二轮修完仍要求 `:4174`，于是端口被当**裸数字**传的写法全绕过：
 *      · `const PORT = process.env.PORT || 4174` + `'http://127.0.0.1:' + PORT`
 *      · `const p = 4174` + `'127.0.0.1:' + p`
 *      · `http.request({ host: '127.0.0.1', port: 4174, method: 'POST' })`
 *    三者都能让真打 4174 的脚本被当成隔离实例、退出码 0。
 *    放宽的只是「怎么认 4174」，**没有放宽「写才算」**：只读 GET 窗口里没有写动词。
 *
 * ④ 为什么 ③ **不认备份路径**（output/ • backups/ • *.backup.* • 备份/还原语义行）
 *    主理人裁决：备份落在哪是**手段**，不是**范围**。
 *    运维拿「备份在 output/backup/snap.json」回滚时，仍然不知道要恢复哪些集合 ——
 *    这正是 ③ 要防的事。同理「还原路径：cp data/store.backup.json data/store.json」
 *    里的 data/store.json 是还原目的地，也不算（所以按**行**判断语义，而不是按文件名）。
 *
 * ⑤ 为什么 ③ **不认 `dataDir: './data'`**
 *    两个理由：a) `./data` 是所有 engine 脚本的默认目录，等于没说清动哪个集合/文件；
 *    b) 更要紧的是**可绕过**：只提备份路径的脚本只要加一行 `dataDir: './data'`
 *    就能让 ③ 过，刚堵上的口子又开了。
 *    （附：短脚本的**代码**若落在文件头 40 行内，代码里的 PG 编号/集合名仍算范围 ——
 *     「代码即声明」，注释撒谎不影响代码自己说了实话。）
 *
 * ⑥ 为什么只读 GET 4174 **不杀豁免**
 *    verify_screen_20 / verify_screen_22 / verify_screens_18_25_26_42_45 三个脚本
 *    都有一段「云端 4174 只读核对」（GET /api/health），见 4174 就失效会把这三个
 *    正确豁免的脚本打成误报。所以要求「4174 所在行的窗口内出现写动词」才失效。
 *
 * ⑦ 已知边界（**故意不修**，不是漏的）
 *    · 端口不从字面量来的写法认不到（如从 config/cloud.json 读端口），
 *      要兜住它得上「读配置即要求标注」的更宽规则，会误伤合法脚本，仓库当前 0 命中。
 *      详见 RE_LIVE_HOST 上方注释里的处置建议。
 *    · 只认大写写动词字面量：小写 `method: 'post'`、`axios.post()`、方法名藏在变量里
 *      等写法不在判定内（仓库 grep 0 命中）。见 findSideEffects 的 TODO。
 *
 * ============================================================================
 * 四、扫描范围
 * ============================================================================
 * 只扫 `scripts/` 根目录的 `.mjs` / `.js`（不递归）：
 *   · `scripts/hooks/`  —— git 钩子，由 git 自身管理（任务卡排除项）
 *   · `scripts/lib/`    —— 数据表/工具库，不被直接执行（acl_claim_cases 是案例表）
 *   · `scripts/_oneoff/`—— 已归档的一次性脚本，头部 README 说明不再执行
 *   · `scripts/test_*.py` —— Python 测试，非本任务范围
 * 本文件自身不扫：检查器的源码里必然含有 `'POST'` 等字面量（判据常量），扫自己必自报。
 *
 * ============================================================================
 * 五、退出码（三态，项目既有约定，参考 scripts/check_acl_claim_20261210.mjs:44-66）
 * ============================================================================
 *   0  全部合规
 *   1  有不合规（缺警示 / 缺还原说明 / 缺目标范围）
 *   2  脚本自身异常（目录不存在、读文件失败、参数非法、运行时异常）
 *
 * 退出码语义必须分清：把「检查没跑起来」报成 1，会让人去补注释，而真正的问题是路径写错了。
 *
 * ============================================================================
 * 六、用法
 * ============================================================================
 *   node scripts/check_script_sideeffects_20261210.mjs                # 人读输出
 *   node scripts/check_script_sideeffects_20261210.mjs --verbose      # 额外打印每处写请求的归类依据
 *   node scripts/check_script_sideeffects_20261210.mjs --json         # 机器可读（只输出 JSON）
 *   node scripts/check_script_sideeffects_20261210.mjs --dir <路径>    # 换扫描目录（反向验证用）
 *
 * 汇总行（供 verify_all 解析，格式固定）：
 *   [sideeffect] 脚本 <N> / 有副作用 <a> / 合规 <b> / 缺失警示 <c> / 缺失还原说明 <d> / 缺失目标范围 <e>
 *   恒有 b + (有任一项缺失的脚本数) === a
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXIT_OK = 0;
const EXIT_VIOLATION = 1;
const EXIT_UNEXPECTED = 2;

/** 本文件名：扫描时排除自己（理由见文件头「扫描范围」） */
const SELF_FILE = 'check_script_sideeffects_20261210.mjs';

/** 「文件头」的行数口径。判据 ①③ 都只用这 40 行，与任务卡一致 */
const HEADER_LINES = 40;

/** 上下文判定法的窗口：向上 6 行、向下 2 行（实测能覆盖「URL 写在上一行/同级对象里」的所有写法） */
const CTX_UP = 6;
const CTX_DOWN = 2;

/* ==========================================================================
 * 判据常量（正则集中在这里，便于日后单独调整而不动流程）
 * ======================================================================== */

/** A1：写动词字面量。故意不区分写法（method: 'POST' / api('POST', …) / req(e,'POST',…) 都能命中） */
const RE_WRITE_VERB = /['"](POST|PUT|PATCH|DELETE)['"]/g;

/** 上下文里的 URL 特征 */
const RE_CDP_URL = /\/json\/(?:new|version|list|close|activate|protocol)|webSocketDebuggerUrl|\/devtools\//;
const RE_CDP_MARK = /webSocketDebuggerUrl|\/devtools\/|CDP|Chrome DevTools/;
const RE_LOGIN_URL = /\/api\/auth\/(?:login|refresh)/;
const RE_URL_TOKEN = /\/api\/[^\s'"`),]*|\/json\/[^\s'"`),]*|https?:\/\/[^\s'"`),]+/;

/** A2：直接写 store 的五种形态 */
const STORE_WRITE_PATTERNS = [
  { kind: 'flush', re: /\.\s*flush\s*\(/g, label: '.flush()' },
  { kind: 'flushNow', re: /\bflushNow\s*\(/g, label: 'flushNow()' },
  {
    kind: 'push',
    // d.audit.push( / engine.d.warranty.push( / data.groupAccounts.push(
    // 排除 b.fails.push( / c.logs.push( / RESULT.steps.push( 这类「收集断言结果」的推送
    re: /(?:^|[^\w$])(?:[\w$]+\.)?d\.\w+\.push\s*\(|\b(?:data|snapshot)\.\w+\.push\s*\(/gm,
    label: 'd.<集合>.push()',
  },
  { kind: 'replace', re: /\bstore\.replace\s*\(/g, label: 'store.replace()' },
  { kind: 'reset', re: /\bstore\.reset\s*\(/g, label: 'store.reset()' },
];

/** A3：显式声明副作用 */
const RE_DECLARED = /会修改线上数据|会变更线上数据/;

/**
 * 隔离实例识别（第二层 ②）
 *
 * ⚠️ 强标记只认**代码行**（调用/字面量），必须在剥离注释后的源码里匹配。
 * 为什么：QA 复验时用一个「注释里写着『本文件没有任何 mkdtemp / tmpdir / :4176，
 * 它是隔离实例，不碰 4174』」的探针脚本，就骗到了豁免 —— 检查器把注释里的**否命题**
 * 当成了证据，一个真建 PG-999 并 flush() 写盘的脚本拿到了退出码 0。
 * 所以：强标记在 code 上匹配，且「自我声明」降为弱标记（见 ISOLATION_WEAK）。
 */
const ISOLATION_STRONG = [
  { re: /\bmkdtemp\w*\s*\(/, label: 'mkdtemp 临时目录' },
  { re: /\bmakeEngine\s*\(/, label: '测试 helper makeEngine()' },
  { re: /\btmpdir\s*\(\s*\)/, label: 'os.tmpdir()' },
  // 隔离端口：4176 起（4174 是云端主实例，4175/4176/4177 是各屏验收用的隔离端口）
  { re: /:\s*417[5-9]\b/, label: '隔离端口 :4176' },
];

/**
 * 弱标记（**不得单独成立**，只作佐证/说明用）：
 *   · 「隔离实例 / 临时 dataDir / 不碰 4174」——纯自我声明，注释里写什么都行，不能当证据；
 *   · `dataDir` 变量名——`scripts/reset-demo.js` 写的是 `const dataDir = …'../data/'`，
 *     那是仓库真实数据目录，把裸 dataDir 当隔离证据会直接漏掉这个「一键清空」脚本。
 */
const ISOLATION_WEAK = [/临时 dataDir|隔离实例|不碰 4174/, /\bdataDir\b/];

/**
 * 线上写入识别（反向保护，替代原来「靠变量名 base/url 认基址」的做法）。
 *
 * 原来按 `const xxxBase = 'http://…:4174'` 这种赋值形态匹配，QA 实测两种绕过：
 *   · 内联 URL：`fetch('http://127.0.0.1:4174/api/v2/budget/books', { method:'POST' })`
 *   · 变量名不叫 base/url：`const HOST = 'http://127.0.0.1:4174'`
 * 现在改为对**代码行里的 4174 字面量**生效，再用同一套上下文窗口判断：
 * 窗口内出现写动词 → 该处是线上写，豁免失效；只有只读 GET → 豁免保持。
 *
 * ⚠️ 不要求冒号（`/\b4174\b/` 而不是 `/:4174\b/`）。这是第四轮补的窟窿：
 * 端口被当**裸数字**传入的写法全都绕过过 ——
 *   `const PORT = process.env.PORT || 4174` + `'http://127.0.0.1:' + PORT`
 *   `const p = 4174` + `'127.0.0.1:' + p`
 *   `http.request({ host:'127.0.0.1', port: 4174, method:'POST' })`
 * 三者实测都能让一个真打 4174 的脚本被当成「隔离实例」拿到退出码 0。
 * 放宽的只是「怎么认 4174」，**没有放宽「写才算」** ——
 * 只读 GET 的窗口里没有写动词，照样豁免（三个验收脚本由自测守住）。
 *
 * 为什么必须区分「只读 GET」：verify_screen_20 / verify_screen_22 /
 * verify_screens_18_25_26_42_45 三个脚本都有一段「云端 4174 只读核对」（GET /api/health），
 * 见 4174 就失效会把这三个正确豁免的脚本打成误报。
 *
 * 【已知边界 · 故意不修】若脚本的基址里**没有任何 4174 字面量**（端口从配置读，
 * 如 `const base = 'http://127.0.0.1:' + (process.env.PORT || readPort('config/cloud.json'))`），
 * 本判据认不出来，会被当成非线上写入。
 * 为什么不修：要兜住它只能上「凡是读 config/cloud.json 就强制要求标注」这类更宽的规则，
 * 会误伤所有合法读配置的脚本；且当前仓库 0 命中。这是**已知的、故意的**缺口，
 * 不是漏掉的 —— 若将来出现「从配置读端口 + 写库」的脚本，请在 ISOLATION_STRONG
 * 里加一条针对该写法的强标记，而不是放宽 4174 的匹配。
 */
const RE_LIVE_HOST = /\b4174\b/;

/** 其它线上证据（在代码里出现即算）：线上基址环境变量、仓库真实数据目录 */
const RE_LIVE_EXTRA = /ONLINE_BASE_URL|['"`]\.\.\/data\/['"`]/;

/** 合规判据 ①：文件头 40 行内的效果警示 */
const RE_WARNING = /⚠️|⚠|会修改|会变更/;

/**
 * 合规判据 ②：还原说明 = 有「还原语义」+ 有「具体手段」。
 *
 * ⚠️ 「手段」词表刻意收窄：原来含 `恢复`，「恢复原状」一句话就能同时满足
 * 「有还原词」和「有手段」两支，判据被自己架空（QA 实测 d_vague_restore 过检）。
 * 现在只认**可执行的具体动作**：接口端点、脚本名、命令行开关、备份文件名。
 */
const RE_RESTORE_WORD = /还原|回滚|rollback|恢复原状/i;
/**
 * 「具体手段」词表：只认**能作用于被改数据的动作**。
 * 刻意不收 `git checkout`：它恢复的是源码文件，不是这些脚本写进云端 / data/*.json 的数据，
 * 「还原：git checkout -- package.json」是典型的假还原路径（QA 的 a_pkgpath 探针）。
 */
const RE_RESTORE_MEANS =
  /unsplit|renegotiate|重置|还原命令|--disable|--apply|--ids|restore_cloud_snapshot|backup_cloud_snapshot|\bcp\s|store\.backup|_backup|\.backup\.|(?:DELETE|POST|PUT|PATCH)\s+\/api\/[\w/${}.-]+/i;

/**
 * 合规判据 ③：目标范围。
 *
 * ⚠️ 原来有一支是「任意 `xxx.json` / `data/` 路径」，结果**近乎恒真**：
 * 每个真实脚本都有 `import … from '../shared/engine.js'`，import 的模块路径
 * 就把「文件路径」这支满足了（QA 实测 c_nothing 探针只报缺警示/缺还原，没报缺范围）。
 * 现在把路径一支收紧为「已知数据目录 + 含目录分隔 + 带扩展名」，并在取 header 文本时
 * 剔除 import / export-from / require 行（见 headerForScope）。
 * 集合名一支也要求出现在代码化上下文（反引号/引号包裹、或 `d.groups` 这种点号访问），
 * 避免散文里的英文单词（如 CHANGELOG 的 changes）蒙中。
 */
const COLLECTION_NAMES = [
  'groups', 'groupMembers', 'groupAccounts', 'designatedMembers', 'budgetBooks', 'budgets',
  'archives', 'dailyArchives', 'warranty', 'policyFlags', 'directMessages', 'notifications',
  'aiWorkflowRuns', 'serviceChats', 'agentCalls', 'progress', 'materials', 'changes',
  'calls', 'flowStates', 'files', 'audit', 'users', 'projects',
];

/**
 * 集合名分两档（裁决结果：见下方「备份路径不算范围」）：
 *  · 有辨识度的名字（directMessages / policyFlags / groupAccounts …）——散文里几乎不会出现，
 *    裸词出现即算范围证据。
 *  · 也是英文常用词的名字（changes / files / calls / progress / users / projects / audit …）——
 *    必须出现在代码化上下文（引号包裹或点号访问）才算，
 *    否则「变更历史见 CHANGELOG 的 changes 一节」这种散文就会蒙中（QA 的 b_word_changes 探针）。
 */
const COLLECTION_PLAIN = [
  'groups', 'groupMembers', 'groupAccounts', 'designatedMembers', 'budgetBooks', 'policyFlags',
  'directMessages', 'notifications', 'archives', 'dailyArchives', 'aiWorkflowRuns',
  'serviceChats', 'agentCalls', 'flowStates', 'warranty', 'budgets',
];
const COLLECTION_AMBIGUOUS = ['changes', 'files', 'calls', 'progress', 'materials', 'users', 'projects', 'audit'];

const RE_SCOPE_PG = /\bPG-\d{3}\b/;
/** 反引号 / 双引号 / 单引号（用于「引号包裹」这一支） */
const QUOTE_CHARS = '`"\'';
/**
 * 数据路径：只认**被修改的对象**所在的目录。
 * ⚠️ 裁决结果：`output` / `backups` **不在白名单里** ——
 * 「备份写到 output/backup/snap.json」只说明了手段，没说明动了什么数据，
 * 运维拿这句话仍不知道要恢复哪些集合。③ 要的正是「你动了什么」。
 * 也不接受 `<时间戳>` 这类示意占位符（注释里的示意路径不算证据）。
 */
const RE_SCOPE_PATH_SRC = '(?:data|config|docs|logs|archive|public)\\/[\\w./$\\-{}]*\\.[a-z]+';
/** 备份目的地不算范围：data/store.backup.json、data/cloud_projectids_backup_<ts>.json 都属此类 */
const RE_BACKUP_FILE = /\.backup\.|_backup/i;

const RE_SCOPE_COLLECTION_PLAIN = new RegExp('\\b(?:' + COLLECTION_PLAIN.join('|') + ')\\b');
const RE_SCOPE_COLLECTION_CODE = new RegExp(
  [
    '[' + QUOTE_CHARS + '](?:' + COLLECTION_NAMES.join('|') + ')[' + QUOTE_CHARS + ']',
    '\\.(?:' + COLLECTION_NAMES.join('|') + ')\\b',
    '\\b(?:' + COLLECTION_NAMES.join('|') + ')\\.[\\w$]+',
  ].join('|'),
);
const RE_SCOPE_COLLECTION_AMBIGUOUS_CODE = new RegExp(
  [
    '[' + QUOTE_CHARS + '](?:' + COLLECTION_AMBIGUOUS.join('|') + ')[' + QUOTE_CHARS + ']',
    '\\.(?:' + COLLECTION_AMBIGUOUS.join('|') + ')\\b',
  ].join('|'),
);

/**
 * 判据 ③ 的实判函数（比一条大正则更可控：路径要能逐个过滤掉备份文件）。
 *
 * ③ 认什么（三条并列，任一命中即算）：
 *   1. **PG 编号**（`PG-026`）—— 最硬，指到具体项目组；
 *   2. **集合名** —— ③ 认的是「PG 编号 **或** 集合名」，不是只认 PG 编号。
 *      集合名分两档（这条分档是必须的，见下）：
 *        · 有辨识度的裸词即算：groups / groupMembers / groupAccounts / designatedMembers /
 *          budgetBooks / policyFlags / directMessages / notifications / archives /
 *          dailyArchives / aiWorkflowRuns / serviceChats / agentCalls / flowStates /
 *          warranty / budgets —— 这些词在中文文档的散文里几乎不会自然出现；
 *        · **也是英文常用词的**（changes / files / calls / progress / materials / users /
 *          projects / audit）必须出现在**代码化上下文**（反引号或引号包裹、或 `.changes` /
 *          `d.changes` 这种点号访问）才算。
 *          为什么：QA 的 b_word_changes 探针只写「变更历史见 CHANGELOG 的 changes 一节」，
 *          裸词匹配会把散文里的英文单词当成范围声明。
 *   3. **被修改的数据文件**（`data/store.json` 这类**被覆盖的对象**）。
 *      不算的两种（裁决：手段 ≠ 范围）：
 *        · 备份产物文件名（`.backup.` / `_backup`），如 `data/store.backup.json`；
 *        · 出现在**备份/还原语义行**上的路径 —— 「还原路径：cp A B」里的 B 只是还原目的地；
 *        · `output/` `backups/` 目录整体不在白名单（备份落在哪不说明动了什么数据）。
 *
 * 另外两条刻意不收的证据：
 *   · 模块 import 路径（`import … from '../shared/engine.js'`）—— 每个真实脚本都有，
 *     收它就等于 ③ 恒真（QA 的 c_nothing 探针只报缺警示/缺还原，就栽在这）；
 *   · `dataDir: './data'` 这类**目录名** —— 没说清动哪个集合/文件，且等于所有 engine
 *     脚本的默认值；更要紧的是可绕过：只提备份路径的脚本加一行 `dataDir` 就能让 ③ 过。
 *
 * @param {string} text 文件头 40 行（已剔除 import/require 行）
 * @returns {{ok: boolean, reason: string|null, paths: string[], skippedBackupPaths: string[]}}
 */
function detectScope(text) {
  const pg = text.match(RE_SCOPE_PG);
  if (pg) return { ok: true, reason: `PG 编号 ${pg[0]}`, paths: [], skippedBackupPaths: [] };

  // 数据路径：**逐行**判定，两类都不算范围证据
  //   ① 文件名本身是备份产物（.backup. / _backup）
  //   ② 该行讲的是备份/还原（「还原路径：cp A B」里的 B 是还原目的地，属手段不属范围）
  const kept = [];
  const skipped = [];
  for (const line of text.split('\n')) {
    const isBackupOrRestoreLine = /备份|还原|回滚|restore|backup/i.test(line);
    const paths = line.match(new RegExp(RE_SCOPE_PATH_SRC, 'g')) || [];
    for (const p of paths) {
      if (RE_BACKUP_FILE.test(p)) {
        skipped.push(`${p}（备份产物）`);
        continue;
      }
      if (isBackupOrRestoreLine) {
        skipped.push(`${p}（出现在备份/还原语义行，属手段）`);
        continue;
      }
      kept.push(p);
    }
  }
  if (kept.length > 0) {
    return { ok: true, reason: `被修改的数据路径 ${kept[0]}`, paths: kept, skippedBackupPaths: skipped };
  }

  // 集合名（有辨识度的裸词 / 常用词要求代码化上下文）
  const plain = text.match(RE_SCOPE_COLLECTION_PLAIN);
  if (plain) {
    return { ok: true, reason: `集合名 ${plain[0]}`, paths: kept, skippedBackupPaths: skipped };
  }
  const amb = text.match(RE_SCOPE_COLLECTION_AMBIGUOUS_CODE);
  if (amb) {
    return { ok: true, reason: `集合名（代码上下文）${amb[0]}`, paths: kept, skippedBackupPaths: skipped };
  }
  const coded = text.match(RE_SCOPE_COLLECTION_CODE);
  if (coded) {
    return { ok: true, reason: `集合名（代码上下文）${coded[0]}`, paths: kept, skippedBackupPaths: skipped };
  }

  return { ok: false, reason: null, paths: kept, skippedBackupPaths: skipped };
}

/* ==========================================================================
 * 工具函数
 * ======================================================================== */

/**
 * 剥离注释，把注释字符替换成空格（**保持字符偏移与换行不变**，这样行号、正则下标都还能用）。
 *
 * 为什么必须剥：检查器原来直接在原文上匹配，注释里的文字就成了证据 ——
 *   · P1：注释写「本文件没有 mkdtemp，它是隔离实例」→ 检查器把**否命题**当强标记，
 *     一个真写盘的探针脚本被豁免成退出码 0；
 *   · P6：A2 的证据行号经常指向「注释里提到 store.replace()」的那一行。
 * 剥完之后只认代码行，两类问题一起消失。
 *
 * 实现要点：单引号 / 双引号 / 模板字符串内的 `//` 不能被当注释起点
 * （本项目脚本里有大量 `'http://127.0.0.1:4174/...'`、模板串里嵌 CDP page-eval），
 * 所以要做一个最小状态机：normal / 'string' / "string" / `template` / // 行注释 / 块注释。
 * 状态机只处理「哪种状态」不解析语义，对目的（去掉注释）够用。
 *
 * @param {string} src
 * @returns {string} 与 src 等长、注释位置被空格覆盖的字符串
 */
function stripComments(src) {
  const out = src.split('');
  const blank = (i) => {
    if (i < out.length && out[i] !== '\n' && out[i] !== '\r') out[i] = ' ';
  };
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];

    // 行注释
    if (c === '/' && next === '/') {
      let j = i;
      while (j < n && src[j] !== '\n') {
        blank(j);
        j += 1;
      }
      i = j;
      continue;
    }

    // 块注释
    if (c === '/' && next === '*') {
      let j = i;
      while (j < n && !(src[j] === '*' && src[j + 1] === '/')) {
        blank(j);
        j += 1;
      }
      // 收尾的 `*/` 也抹掉
      blank(j);
      blank(j + 1);
      i = j + 2;
      continue;
    }

    // 字符串 / 模板串：整体跳过内容，避免把字符串里的 // 当注释
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (src[j] === quote) {
          j += 1;
          break;
        }
        // 单双引号字符串不跨行（跨行说明是语法错，按行终止，避免整份源码被吃掉）
        if (quote !== '`' && src[j] === '\n') break;
        j += 1;
      }
      i = j;
      continue;
    }

    i += 1;
  }
  return out.join('');
}

/**
 * 把源码切成行数组（保留原行号 1-based 语义）。
 * @param {string} src
 * @returns {{lines: string[], starts: number[]}} lines 与每行首字符在 src 中的下标
 */
function splitLines(src) {
  const lines = [];
  const starts = [];
  let start = 0;
  for (let i = 0; i < src.length; i += 1) {
    if (src[i] === '\n') {
      starts.push(start);
      lines.push(src.slice(start, i).replace(/\r$/, ''));
      start = i + 1;
    }
  }
  starts.push(start);
  lines.push(src.slice(start).replace(/\r$/, ''));
  return { lines, starts };
}

/**
 * 由字符下标反查 0-based 行号（二分）。
 * @param {number[]} starts 每行首字符下标（升序）
 * @param {number} idx
 * @returns {number}
 */
function lineIndexAt(starts, idx) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= idx) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * 上下文判定法（第二层 ①）：给一处写请求定性质。
 *
 * 取「离写请求最近的一行含 URL 的代码」作为依据，而不是整份文件：
 * 同一个文件里既有 login 又有业务写是常态。
 *
 * @param {string[]} lines 全文行数组
 * @param {number} lineIdx 写请求所在行（0-based）
 * @returns {{verdict: 'cdp'|'login'|'business', url: string|null, evidenceLine: number|null}}
 */
function classifyWriteSite(lines, lineIdx) {
  const order = [0];
  for (let d = 1; d <= Math.max(CTX_UP, CTX_DOWN); d += 1) {
    if (d <= CTX_UP) order.push(-d); // 先上后下：URL 通常写在方法名之前（多行对象/多参调用）
    if (d <= CTX_DOWN) order.push(d);
  }

  for (const delta of order) {
    const i = lineIdx + delta;
    if (i < 0 || i >= lines.length) continue;
    const text = lines[i];
    if (!text) continue;

    const urlMatch = text.match(RE_URL_TOKEN);
    if (urlMatch) {
      const url = urlMatch[0];
      if (RE_LOGIN_URL.test(url)) return { verdict: 'login', url, evidenceLine: i + 1 };
      if (RE_CDP_URL.test(url)) return { verdict: 'cdp', url, evidenceLine: i + 1 };
      return { verdict: 'business', url, evidenceLine: i + 1 };
    }

    // 只有 CDP 标记、没有 URL 的行（如 webSocketDebuggerUrl 单独一行）
    if (RE_CDP_MARK.test(text)) return { verdict: 'cdp', url: null, evidenceLine: i + 1 };
  }

  // 上下 6/2 行都找不到 URL：判不了就不放过（宁可多要求一个标注，也不要漏一个写库脚本）
  return { verdict: 'business', url: null, evidenceLine: null };
}

/**
 * 判断脚本是否「有写副作用」，返回证据清单。
 *
 * TODO（已知边界，不实现）：本判据只认大写写动词字面量（'POST'/'PUT'/…）。
 *   小写 `method: 'post'`、`axios.post()`、`http.request({method})` 走变量传值等写法
 *   不在判定范围内。当前仓库 grep 0 命中，属未来风险；出现时在这里补模式。
 *
 * @param {string} code      剥离注释后的源码（A1/A2 只在这里找证据）
 * @param {string} raw       原文（A3「显式声明」必须读注释，所以用原文）
 * @param {string[]} codeLines
 * @param {number[]} starts
 * @param {string[]} rawLines
 * @returns {{http: Array, store: Array, declared: Array, verbLines: number[]}}
 */
function findSideEffects(code, raw, codeLines, starts, rawLines) {
  const http = [];
  const store = [];
  const declared = [];
  const seen = new Set();
  const verbLines = [];

  // A1 写请求（只认代码里的写动词字面量，注释里的不算）
  RE_WRITE_VERB.lastIndex = 0;
  let m = RE_WRITE_VERB.exec(code);
  while (m !== null) {
    const lineIdx = lineIndexAt(starts, m.index);
    const cls = classifyWriteSite(codeLines, lineIdx);
    const key = `http|${m[1]}|${lineIdx + 1}`;
    if (!verbLines.includes(lineIdx)) verbLines.push(lineIdx);
    if (!seen.has(key)) {
      seen.add(key);
      http.push({
        kind: 'http',
        verb: m[1],
        line: lineIdx + 1,
        verdict: cls.verdict,
        url: cls.url,
        evidenceLine: cls.evidenceLine,
        text: (codeLines[lineIdx] || '').trim(),
      });
    }
    m = RE_WRITE_VERB.exec(code);
  }

  // A2 写 store（同样只认代码，注释里提到 store.replace() 不再算证据）
  for (const p of STORE_WRITE_PATTERNS) {
    p.re.lastIndex = 0;
    let sm = p.re.exec(code);
    while (sm !== null) {
      const lineIdx = lineIndexAt(starts, sm.index);
      const key = `store|${p.kind}|${lineIdx + 1}`;
      if (!seen.has(key)) {
        seen.add(key);
        store.push({
          kind: p.kind,
          label: p.label,
          line: lineIdx + 1,
          text: (codeLines[lineIdx] || '').trim(),
        });
      }
      // 零宽匹配保护：正常不会发生，防死循环
      if (sm.index === p.re.lastIndex) p.re.lastIndex += 1;
      sm = p.re.exec(code);
    }
  }

  // A3 显式声明（这一支的意义就是「人在注释里写明了」，所以读原文）
  const { starts: rawStarts } = splitLines(raw);
  const declRe = new RegExp(RE_DECLARED.source, 'g');
  let dm = declRe.exec(raw);
  while (dm !== null) {
    const lineIdx = lineIndexAt(rawStarts, dm.index);
    declared.push({ kind: 'declared', line: lineIdx + 1, text: (rawLines[lineIdx] || '').trim() });
    dm = declRe.exec(raw);
  }

  return { http, store, declared, verbLines };
}

/**
 * 线上写入识别：代码里出现 `:4174` 的行，用上下文窗口看有没有写动词。
 * 只读 GET 不算（三个验收脚本都有 `GET /api/health` 的 4174 只读核对）。
 * @param {string[]} codeLines 剥离注释后的行
 * @param {number[]} verbLines 代码里写动词所在行（0-based）
 * @returns {Array<{line:number, verbLine:number}>}
 */
function detectLiveWrites(codeLines, verbLines) {
  const hits = [];
  for (let i = 0; i < codeLines.length; i += 1) {
    if (!RE_LIVE_HOST.test(codeLines[i])) continue;
    const lo = Math.max(0, i - CTX_UP);
    const hi = Math.min(codeLines.length - 1, i + CTX_DOWN);
    const inWindow = verbLines.filter((ln) => ln >= lo && ln <= hi);
    if (inWindow.length > 0) hits.push({ line: i + 1, verbLine: inWindow[0] + 1 });
  }
  return hits;
}

/**
 * 隔离实例识别（第二层 ②）。
 *
 * @param {string} code 剥离注释后的源码（强标记只在这里找）
 * @param {string} raw 原文（弱标记「孤立声明」只能作为佐证）
 * @param {string[]} codeLines
 * @param {number[]} verbLines
 * @returns {{isolated: boolean, reasons: string[], liveBase: boolean, liveHits: Array}}
 */
function detectIsolation(code, raw, codeLines, verbLines) {
  const strong = ISOLATION_STRONG.filter((mk) => mk.re.test(code)).map((mk) => mk.label);
  const weak = ISOLATION_WEAK.filter((re) => re.test(raw) || re.test(code));
  const liveHits = detectLiveWrites(codeLines, verbLines);
  const liveExtra = RE_LIVE_EXTRA.test(code);
  const liveBase = liveHits.length > 0 || liveExtra;

  // 强标记必须至少有一个；弱标记（自我声明 / dataDir）只作佐证，不能单独成立
  const reasons = strong.slice();
  if (strong.length > 0) {
    if (weak.some((re) => /dataDir/.test(String(re)))) reasons.push('临时 dataDir');
    if (/临时 dataDir|隔离实例|不碰 4174/.test(raw)) reasons.push('源码声明「临时 dataDir / 隔离实例 / 不碰 4174」');
  }

  const isolated = strong.length > 0 && !liveBase;
  return { isolated, reasons, liveBase, liveHits };
}

/**
 * 取用于判据 ③ 的文件头文本：前 40 行，但剔除模块加载语句。
 *
 * 为什么剔除：`import { OpsEngine } from '../shared/engine.js'` 的模块路径
 * 会让「文件路径」那一支恒真 —— 任何真实脚本都会 import 本地模块。
 * @param {string[]} lines 原文行
 * @returns {{text: string, removed: string[]}}
 */
function headerForScope(lines) {
  const removed = [];
  const kept = [];
  for (const line of lines.slice(0, HEADER_LINES)) {
    const isModuleLoad =
      /^\s*import\b/.test(line) ||
      /^\s*\}?\s*from\s+['"]/.test(line) ||
      /^\s*export\s+[^;]*\bfrom\s+['"]/.test(line) ||
      /\brequire\s*\(\s*['"]/.test(line);
    if (isModuleLoad) {
      removed.push(line.trim());
      continue;
    }
    // 兜底：把 `from '…'` 这种尾巴抹掉（单行 import 的变体）
    kept.push(line.replace(/\bfrom\s+['"][^'"]*['"]/g, ' '));
  }
  return { text: kept.join('\n'), removed };
}

/**
 * 合规三检查。
 * @param {string} src
 * @param {string[]} lines
 * @returns {{compliant: boolean, missing: string[], detail: Object}}
 */
function checkCompliance(src, lines) {
  const header = lines.slice(0, HEADER_LINES).join('\n');
  const headerArr = lines.slice(0, HEADER_LINES);

  // ① 效果警示（只认文件头 40 行；这一支读原文，因为 ⚠️ 本来就写在注释里）
  const headerHit = headerArr.find((l) => RE_WARNING.test(l));
  const warnLine = headerArr.indexOf(headerHit) >= 0 ? headerArr.indexOf(headerHit) + 1 : null;
  const hasWarning = Boolean(headerHit);
  // 警示写在 40 行之外时给出位置，便于补注释（不因它放宽判据）
  let warningOutside = null;
  if (!hasWarning) {
    const idx = lines.findIndex((l) => RE_WARNING.test(l));
    if (idx >= 0) warningOutside = idx + 1;
  }

  // ② 还原说明（"有还原语义" 且 "有具体手段"）
  const restoreWord = RE_RESTORE_WORD.test(src);
  const restoreMeans = RE_RESTORE_MEANS.test(src);
  const hasRestore = restoreWord && restoreMeans;

  // ③ 目标范围（只认文件头 40 行，且剔除 import 路径）
  const scope = headerForScope(lines);
  const scopeR = detectScope(scope.text);
  const hasScope = scopeR.ok;

  const missing = [];
  if (!hasWarning) missing.push('效果警示');
  if (!hasRestore) missing.push('还原说明');
  if (!hasScope) missing.push('目标范围');

  return {
    compliant: missing.length === 0,
    missing,
    detail: {
      hasWarning,
      warningLine: warnLine,
      warningOutsideHeader: warningOutside,
      restoreWord,
      restoreMeans,
      hasRestore,
      hasScope,
      scopeReason: scopeR.reason,
      scopePaths: scopeR.paths,
      scopeSkippedBackupPaths: scopeR.skippedBackupPaths,
      scopeRemovedImportLines: scope.removed.length,
    },
  };
}

/**
 * 分析单个脚本。
 * @param {string} fileName
 * @param {string} src
 * @returns {Object}
 */
function analyzeFile(fileName, src) {
  // 原文行：供判据 ①②③（标注都写在注释里）与 A3 使用
  const { lines, starts } = splitLines(src);
  // 代码行：把注释抹成空格（等长，行号不变），A1/A2 与隔离识别都只看这里
  const code = stripComments(src);
  const { lines: codeLines } = splitLines(code);

  const eff = findSideEffects(code, src, codeLines, starts, lines);
  const bizSites = eff.http.filter((s) => s.verdict === 'business');
  const iso = detectIsolation(code, src, codeLines, eff.verbLines);

  const evidence = [];
  for (const s of bizSites) evidence.push(`业务写请求 ${s.verb}（第 ${s.line} 行${s.url ? ' → ' + s.url : ''}）`);
  for (const s of eff.store) evidence.push(`写 store ${s.label}（第 ${s.line} 行）`);
  for (const s of eff.declared) evidence.push(`显式声明副作用（第 ${s.line} 行）`);

  const hasSideEffect = evidence.length > 0;

  const result = {
    file: fileName,
    hasSideEffect,
    status: 'pass', // pass / fail / exempt / clean
    evidence,
    isolated: iso.isolated,
    isolationReasons: iso.reasons,
    liveBase: iso.liveBase,
    liveHits: iso.liveHits,
    compliant: null,
    missing: [],
    detail: null,
    sites: {
      httpBusiness: bizSites.map((s) => ({ verb: s.verb, line: s.line, url: s.url, text: s.text })),
      httpIgnored: eff.http
        .filter((s) => s.verdict !== 'business')
        .map((s) => ({ verb: s.verb, line: s.line, url: s.url, verdict: s.verdict })),
      store: eff.store,
    },
  };

  if (!hasSideEffect) {
    result.status = 'clean';
    return result;
  }

  if (iso.isolated) {
    result.status = 'exempt';
    return result;
  }

  const comp = checkCompliance(src, lines);
  result.compliant = comp.compliant;
  result.missing = comp.missing;
  result.detail = comp.detail;
  result.status = comp.compliant ? 'pass' : 'fail';
  return result;
}

/**
 * 解析命令行参数。
 * 未知参数一律按「脚本自身异常」处理（退出码 2），避免拼错参数被当成「全部合规」。
 * @param {string[]} argv
 * @returns {{dir: string, json: boolean, verbose: boolean, help: boolean}}
 */
function parseArgs(argv) {
  const out = {
    dir: fileURLToPath(new URL('.', import.meta.url)),
    json: false,
    verbose: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--verbose' || a === '-v') out.verbose = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--dir') {
      const v = argv[i + 1];
      if (!v) throw new Error('--dir 需要一个目录参数');
      out.dir = path.resolve(process.cwd(), v);
      i += 1;
    } else if (a.startsWith('--dir=')) out.dir = path.resolve(process.cwd(), a.slice(6));
    else throw new Error(`未知参数：${a}（可用：--json / --verbose / --dir <路径> / --help）`);
  }
  return out;
}

/** 帮助文本 */
function usageText() {
  return [
    '用法：node scripts/check_script_sideeffects_20261210.mjs [选项]',
    '',
    '检查 scripts/ 下「有写副作用」的脚本是否声明了效果警示、还原路径、目标范围。',
    '',
    '选项：',
    '  --json             只输出机器可读 JSON（便于接入 verify_all）',
    '  --verbose          额外打印每处写请求/写 store 的原始行与归类依据',
    '  --dir <路径>       换扫描目录（默认 scripts/，反向验证用）',
    '  --help             显示本帮助',
    '',
    '退出码：0 全部合规 / 1 有不合规 / 2 脚本自身异常',
  ].join('\n');
}

/**
 * 列出待扫描文件：根目录 .mjs / .js，排除自身与明确排除项。
 * @param {string} dir
 * @returns {string[]} 文件名（不带路径，已排序）
 */
function listScripts(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const names = [];
  for (const e of entries) {
    if (!e.isFile()) continue; // 子目录（hooks/ lib/ _oneoff/ rules/ __pycache__）不扫
    const n = e.name;
    if (!/\.(?:mjs|js)$/i.test(n)) continue;
    if (n === SELF_FILE) continue; // 见文件头「扫描范围」
    if (/_offline|_simulate/i.test(n)) continue; // 任务卡排除项
    names.push(n);
  }
  names.sort((a, b) => a.localeCompare(b));
  return names;
}

/**
 * 主流程。
 * @returns {number} 退出码
 */
function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    // 参数错属于「脚本自身异常」：绝不能静默变成 0/1
    if (process.argv.includes('--json')) {
      process.stdout.write(JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, errors: [String(e.message)] }, null, 2) + '\n');
    } else {
      console.error(`[sideeffect] 参数错误：${e.message}`);
    }
    return EXIT_UNEXPECTED;
  }

  if (opts.help) {
    process.stdout.write(usageText() + '\n');
    return EXIT_OK;
  }

  // ---- 目录校验：不存在 / 不是目录 → 2（不得是 1）----
  let stat;
  try {
    stat = fs.statSync(opts.dir);
  } catch {
    const msg = `扫描目录不存在：${opts.dir}`;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, dir: opts.dir, errors: [msg] }, null, 2) + '\n');
    } else {
      console.error(`[sideeffect] ${msg}`);
      console.error('[sideeffect] 退出码 2（脚本自身异常）：路径错了不是「不合规」，别去补注释');
    }
    return EXIT_UNEXPECTED;
  }
  if (!stat.isDirectory()) {
    const msg = `扫描路径不是目录：${opts.dir}`;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, dir: opts.dir, errors: [msg] }, null, 2) + '\n');
    } else {
      console.error(`[sideeffect] ${msg}`);
    }
    return EXIT_UNEXPECTED;
  }

  // ---- 读文件（任一读取/分析失败 → 2）----
  let names;
  try {
    names = listScripts(opts.dir);
  } catch (e) {
    const msg = `读取目录失败：${e.message}`;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, dir: opts.dir, errors: [msg] }, null, 2) + '\n');
    } else {
      console.error(`[sideeffect] ${msg}`);
    }
    return EXIT_UNEXPECTED;
  }

  const results = [];
  const errors = [];
  for (const n of names) {
    try {
      const src = fs.readFileSync(path.join(opts.dir, n), 'utf8');
      results.push(analyzeFile(n, src));
    } catch (e) {
      errors.push(`${n}：${e.message}`);
    }
  }

  if (errors.length > 0) {
    if (opts.json) {
      process.stdout.write(
        JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, dir: opts.dir, errors }, null, 2) + '\n',
      );
    } else {
      for (const msg of errors) console.error(`[sideeffect] 读文件失败 ${msg}`);
      console.error('[sideeffect] 退出码 2（脚本自身异常）：文件读不全时不给合规结论');
    }
    return EXIT_UNEXPECTED;
  }

  // ---- 汇总 ----
  const sideEffectResults = results.filter((r) => r.hasSideEffect);
  const exempted = sideEffectResults.filter((r) => r.status === 'exempt');
  const judged = sideEffectResults.filter((r) => r.status !== 'exempt');
  const failed = judged.filter((r) => r.status === 'fail');
  const passed = judged.filter((r) => r.status === 'pass');
  const missWarning = judged.filter((r) => r.missing.includes('效果警示')).length;
  const missRestore = judged.filter((r) => r.missing.includes('还原说明')).length;
  const missScope = judged.filter((r) => r.missing.includes('目标范围')).length;

  const summary = {
    scanned: results.length,
    sideEffects: judged.length,
    compliant: passed.length,
    missingWarning: missWarning,
    missingRestore: missRestore,
    missingScope: missScope,
    exempted: exempted.length,
  };

  const exitCode = failed.length === 0 ? EXIT_OK : EXIT_VIOLATION;

  // ---- JSON 输出 ----
  if (opts.json) {
    const payload = {
      ok: exitCode === EXIT_OK,
      exitCode,
      generatedAt: new Date().toISOString(),
      dir: opts.dir,
      summary,
      scripts: results,
      errors: [],
    };
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    return exitCode;
  }

  // ---- 人读输出 ----
  const out = [];
  out.push(
    `[sideeffect] 扫描 ${results.length} 个脚本，识别有副作用 ${judged.length} 个` +
      `（另有 ${exempted.length} 个隔离实例已豁免）`,
  );

  const width = results.reduce((mx, r) => Math.max(mx, r.file.length), 0);
  const pad = (s) => s + ' '.repeat(Math.max(0, width - s.length));

  if (opts.verbose) {
    out.push('  ── 有副作用脚本的判定依据 ──');
    for (const r of judged) {
      out.push(`  · ${r.file}`);
      for (const ev of r.evidence) out.push(`      ${ev}`);
      for (const s of r.sites.httpIgnored) {
        out.push(`      （不计）${s.verb} 第 ${s.line} 行 → ${s.verdict === 'cdp' ? 'CDP 调试端点' : '登录端点'}`);
      }
    }
    out.push('  ' + '─'.repeat(Math.max(20, width)));
  }

  for (const r of failed) {
    const extra = [];
    for (const miss of r.missing) {
      if (miss === '效果警示' && r.detail && r.detail.warningOutsideHeader) {
        extra.push(`效果警示（⚠️ 在第 ${r.detail.warningOutsideHeader} 行，超出文件头 ${HEADER_LINES} 行）`);
      } else if (miss === '还原说明' && r.detail) {
        const why = r.detail.restoreWord ? '有「还原」字样但无具体还原手段' : '全文无「还原/回滚/恢复原状」';
        extra.push(`还原说明（${why}）`);
      } else {
        extra.push(miss);
      }
    }
    out.push(`  ✗ ${pad(r.file)} 缺「${extra.join('」「')}」`);
  }
  for (const r of passed) out.push(`  ✓ ${r.file}`);
  for (const r of exempted) {
    const why = r.isolationReasons.length > 0 ? r.isolationReasons.join(' + ') : '隔离实例';
    out.push(`  ⊘ ${pad(r.file)} 隔离实例，已豁免（${why}）`);
  }

  if (opts.verbose) {
    const cleaned = results.filter((r) => r.status === 'clean');
    out.push(`  ── 只读脚本 ${cleaned.length} 个（不要求标注）──`);
    for (const r of cleaned) out.push(`  · ${r.file}`);
  }

  out.push(
    `[sideeffect] 脚本 ${summary.scanned} / 有副作用 ${summary.sideEffects} / 合规 ${summary.compliant}` +
      ` / 缺失警示 ${summary.missingWarning} / 缺失还原说明 ${summary.missingRestore}` +
      ` / 缺失目标范围 ${summary.missingScope}`,
  );

  process.stdout.write(out.join('\n') + '\n');
  return exitCode;
}

let code = EXIT_UNEXPECTED;
try {
  code = main();
} catch (e) {
  // 兜底：任何未预期异常都是 2，绝不能让它落到 1（否则会被当成「有不合规」）
  if (process.argv.includes('--json')) {
    process.stdout.write(
      JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, errors: [`${e.name}: ${e.message}`] }, null, 2) + '\n',
    );
  } else {
    console.error(`[sideeffect] 脚本自身异常：${e && e.stack ? e.stack : e}`);
  }
  code = EXIT_UNEXPECTED;
}
process.exit(code);
