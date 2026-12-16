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
 * ⑦ 第五轮（QA 终审）补的三个洞
 *    · S1「算出来了却不用」：liveHits 早就算出「4174 上有写动词」，但只用来解豁免，
 *      **没参与「有没有副作用」的判定**。于是一个真打 4174 的脚本，只要写请求附近有更近的
 *      CDP/登录 URL，就被 classifyWriteSite 归成 cdp/login → 不计入 evidence →
 *      status=clean、报告里连一行都看不到（比第一轮的 P1 更静默）。
 *      现在 liveHits 直接进 evidence，`hasSideEffect` 也认它。
 *    · S2「字符串买到豁免」：stripComments 只抹注释、保留字符串，而强标记在 code 上匹配，
 *      于是一行日志文案 `'mkdtemp( 建临时目录'` 就换来豁免（豁免跳过 ①②③ 全部三项）。
 *      现在强标记只在 codeNoStr（注释 + 字符串内容都抹掉）上匹配。
 *      对照实验：把强标记清空后，那 7 个「豁免」脚本全部变成有副作用 —— 说明它们当时
 *      唯一的合规理由就是豁免，一个可伪造的豁免 = 判据对它们完全失效。
 *    · S6/S7「否定句读成肯定句」：② 曾靠 `还原命令`/`重置`/`--apply` 这类元词与开关词过检，
 *      于是「还原命令：git checkout -- x.mjs」「还原：无需重置」「还原：无法还原，只能再
 *      --apply 一次」「本项目不保留任何 _backup 文件」四句假还原全过；
 *      ③ 曾把「**而不是**容器内的 data/store.json」「'audit' **永不删除**」当成范围证据 ——
 *      两句方向都与「我改了什么」相反。现在 ② 换成就近否定判定，③ 用整行否定判定。
 *      代价：③ 的并列句可能被整行误伤（「不改 A，但改 B」）。这是**故意的**取舍——
 *      误伤会变成可见的红，作者补一句就修；漏判是静默放行，正是本判据要防的。
 *
 * ⑧ 已知边界（**故意不修**，不是漏的；每条都在 47 个探针里留了用例）
 *    · S10 端口不从字面量来的写法认不到（如从 config/cloud.json 读端口），
 *      要兜住它得上「读配置即要求标注」的更宽规则，会误伤合法脚本，仓库当前 0 命中。
 *      详见 RE_LIVE_HOST 上方注释里的处置建议。
 *    · S5 只认大写写动词字面量：小写 `method: 'post'`、`axios.post()`、方法名藏在变量里
 *      等写法不在判定内（仓库 grep 0 命中）。见 findSideEffects 的 TODO。
 *    · A2 覆盖范围（第六轮更新）：除了 `.flush(` / `flushNow(` / `d.<集合>.push(` /
 *      `store.replace(` / `store.reset(`，还认「**直接落盘**」这一支：
 *      `writeFile` / `writeFileSync` 且路径里出现 `data` 或 `store.json`（见
 *      STORE_WRITE_PATTERNS 的 fileWrite）。
 *      **仍然看不见**的三族（都是真缺口，别以为补了这条就没事了）：
 *      ① **路径经变量中转**：`const P = path.join(ROOT,'data','store.json'); fs.writeFileSync(P,…)`
 *         —— 正则认不到，要上数据流；
 *      ② `splice(` / `unshift(` / 直接赋值 `d.x = []` 这类「改数组但不 flush」的写法只在小脚本里
 *         出现，当前仓库 0 命中。加 `\.splice\(` 会误伤普通的数组切片，故不加。
 *    · 【SDK 写云端，判据完全看不见 —— 在库真实漏判，不是理论缺口】
 *      `migrate_to_cloud.mjs` 通过 `createWorkBuddyCloud()`（`@tencent-ai/…-cloud-sdk`）写云端，
 *      文件里既没有写动词字面量（`'POST'` 等），也没有 `store.flush()` / `writeFileSync('data/…')`，
 *      A1/A2 全部不命中 → 判 **clean（只读脚本）**。**现状是错的**，写在这里是为了让它可见，
 *      不是"已知就没问题"。
 *      仅靠静态扫描不易覆盖（SDK 方法名可变）。若要兜，需另加「import 了云 SDK 且脚本名含
 *      migrate/sync/push」这类启发式，误报风险需单独评估 —— 未做。
 *    · 【事实更正】第六轮之前这一节写过「`migrate_to_cloud.mjs` / `start_service.mjs` 都
 *      `path.join(ROOT,'data','store.json')` 并写文件」——**这句是错的**，已逐个核对源码：
 *      `start_service.mjs` 只 `existsSync/statSync` 那个路径（读），写的是 PID 文件与日志；
 *      `migrate_to_cloud.mjs` 只 `readFile(STORE_PATH)`（读），写的是**云端**（见上一条 SDK）。
 *      两者被判「只读」的原因完全不同：前者**判得对**（它不写项目数据），后者是**漏判**。
 *    · 窗口是启发式：线上基址的窗口已从「上 6 / 下 2」加宽到「上 6 / 下 6」
 *      （否则「常量在上、写请求在 5 行后」会漏），但仍不是数据流分析 ——
 *      相隔几十行的写法仍认不到（探针 B10 就是这类）。
 *    · 【为什么不猜「同行 host」：一个试过又撤掉的方案】
 *      早期版本试过「写动词行自带非 4174 的显式主机 → 不是线上写」，用来消除下面那类误报
 *      （「只读核对 4174 + 就近写自己的隔离实例」）。**已经撤掉**，原因有三：
 *        ① **同行任何 host 都能当挡箭牌**：`headers: { origin: 'http://localhost:4300' }`、
 *           `catch(e => console.log('见 http://example.com', e))`、同行再写一个隔离实例的 fetch ——
 *           实测都能让一个**真写 4174** 的脚本变成 `clean/exempt`（探针 C2/C4/C1b）；
 *        ② 想堵①就得追「端口变量指向哪个值」，于是要处理 `const P = … || 4174`、裸赋值
 *           `P = 4174`、`Number('4174')`、`4_174` 等写法 —— 复杂度迅速超过它能带来的价值，
 *           而且这条路今天已经回退过一次（把 d/e 两族打回 exempt）；
 *        ③ **误报是可见的，绕过是不可见的**：误报会红在明处，作者补一句标注就过；
 *           绕过是静默 `clean`，运维以为没问题，直到它改了线上数据。
 *      **结论：不做。宁可要 4 个吵闹的红，不要 1 个安静的白。**
 *      下列脚本含「只读核对 4174 + 写自己隔离实例」，仅当两者相距 ≤6 行时会误报。
 *      当前三处距离分别是 57 / 27 / 16 行，**均超出窗口，实际是 ⊘ 豁免，不误报**：
 *        · `verify_screen_20_warranty_acceptance.mjs`  4174@430 写动@373  距离 57
 *        · `verify_screen_22_agents.mjs`               4174@500 写动@473  距离 27
 *        · `verify_screens_18_25_26_42_45.mjs`         4174@426 写动@410  距离 16
 *      若将来有人在这三处的 4174 行 ±6 行内新增写动词，它们会变红 —— 那时补标注即可，
 *      **不要去调窗口**（DOWN=3 只治距离远的那一族，治不了这类）。
 *      危险区分别是 [424,436] / [494,506] / [420,432]，区间内当前 0 个写动词。
 *    · 【只读核对 + 近距离写自己的实例 会被连坐】h3/h4 形态：
 *      4174 只做 `GET /api/health`，6 行内写隔离端口 4300（`'http://127.0.0.1:' + P`），
 *      当前判为「有副作用」（`liveBase=true`）→ **误报**，按上一条的裁决接受。
 *      当前仓库 0 命中（真实的三处只读核对离写动词 16~57 行，见上）。
 *    · 【liveHits 的定位：启发式，不精确】**别在它上面加规则。**
 *      它靠「4174 行 ±6 行内有写动词」来判定「这个脚本往线上写了」。局限：
 *      · 抓到的可能是**巧合** —— 如 `verify_gaps_live` 的 `verbLine=17`，实际是文件顶部
 *        `api()` 辅助函数定义内的 `method: 'POST'`，与它真正打的第 56/64/69/90 行无关；
 *      · 也可能**漏** —— URL 与调用相距 >6 行（S4）。
 *      它只用于「解豁免」（`isolated = strong && !liveBase`），**不当作「有没有副作用」的
 *      主证据** —— 主证据是三份 `evidence`（业务写 / 写 store / 显式声明）+ A1 的 URL 归类。
 *      所以那几个脚本 pass 得对，靠的是 evidence 里的真实业务写；liveHits 只是恰好也在。
 *      它现在既能蒙对、也能误判（W2）、还能被绕过，信噪比不够高；但当前仓库 0 误报，
 *      且它是唯一能解豁免的手段，故**保留不动**。要改就往 A1 的数据流走，别调窗口。
 *    · 扫描范围外的东西会**报数**（见 main 里的「已跳过 N 个（原因）」）：子目录、非 js 文件、
 *      检查器自身、`_offline|_simulate` 命名的脚本。S9 的教训是「静默跳过 = 绿灯不可信」。
 *
 * ⑨ 已知缺口：以下写法**判不出来**，属刻意构造，不在判据范围内
 *    （每条都有对应探针，见 `_probe`；当前真实仓库 0 命中）
 *    1. `P = Number(process.env.PORT || '4174')` —— 端口值包成字符串：两档都不认，
 *       而且**外层根本没「4174 行」**，后面的变量追溯压根不会被调用（探针 J2）。
 *    2. `4_174` / `0x104e` / `4000 + 174` —— 数字字面量的其他合法写法（探针 J3/J4/J5）。
 *    3. URL 与调用相距 > 6 行（`LIVE_CTX_DOWN=6` 之外，探针 B10 相距 40 行）。
 *    4. `writeFileSync('output/store.json')` **会误报** —— A2 的 writeFile 支见 `store.json`
 *       就命中，即便路径里没有 `data`（备份副本不是线上 store，探针 P5）。
 *    5. `appendFileSync('data/store.json')` **会漏判** —— A2 只收 `writeFile`/`writeFileSync`，
 *       改成 append 写同一文件会静默判「只读」（探针 P6）。
 *    **注意：`let P = 4300; P = 4174;`（裸赋值）不是缺口** —— 现版本里 `P = 4174;` 那一行
 *    本身就是 4174 基址，会被正常命中（探针 K2 → fail）。曾短暂列为缺口，那是「同行 host
 *    排除」那一版才有的事；那一版已整段撤掉，别照着旧结论去"修"一个不存在的问题。
 *
 *    【为什么到此为止】以上全部是**刻意构造**才触发的写法；而已堵住的那些才是常态写法
 *    （`process.env.PORT || 4174` 端口拼接、`headers.origin` 带别的主机、CDP/登录遮蔽、
 *    字符串里假装 mkdtemp、② 的元词与否定句…）。**判据在此处停止收敛** ——
 *    继续追下去，改坏已堵项的风险大于新堵一个洞的收益：今天「同行 host 排除」那一版
 *    就把已经堵好的 d/e 两族打回过一次，最后整段撤掉。
 *    再往下要动，请先读本节的 ①②③ 三条理由，并准备好覆盖 `_probe` 全部探针的对照数据。
 *
 *    【保守分支 ≠ 判据漏洞】端口变量追不到赋值时（跨文件 import / 函数返回值 / 配置对象
 *    深层属性），本判据一律**按线上写处理**（多要一次标注）。这个方向是安全的，
 *    属「已知误报面」，不需要修。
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
 *   node scripts/check_script_sideeffects_20261210.mjs --shared       # 扫 shared/ 库模块（增量模式）
 *
 * 汇总行（供 verify_all 解析，格式固定）：
 *   [sideeffect] 脚本 <N> / 有副作用 <a> / 合规 <b> / 缺失警示 <c> / 缺失还原说明 <d> / 缺失目标范围 <e>
 *   恒有 b + (有任一项缺失的脚本数) === a
 *
 * ============================================================================
 * 七、`--shared` 增量模式（2026-12-16 补，F5）
 * ============================================================================
 * 【它补的是哪个洞】本文件原先只扁平读 `scripts/`（默认 `--dir` 就是 `scripts/`），
 * `shared/` 的库模块**从来没被扫过** —— S1 的 `shared/ai_budget_skills.js` 是新模块，
 * 那盏「check_script_sideeffects 通过」的绿灯却与它毫无关系。这正是 S9 那句
 *「静默跳过 = 绿灯不可信」的又一次现形。
 *
 * 【为什么不是把 shared/ 塞进默认扫描】两者要的结论不一样，混在一起会双边失真：
 *   · `scripts/` 的判据是「有写副作用的脚本必须自证」（⚠️ 警示 + 还原路径 + 目标范围）；
 *   · `shared/` 的判据只是「它是库，不是脚本」—— 库没有自己的效果警示可写
 *     （副作用由调用方承担），强加三条标注只会训练人乱写头注。
 *
 * 【口径】只扫 `shared/` 顶层 `.js`（沿用 listScripts 的排除与报数规则）：
 *   · 无写副作用        → `clean`，退出码 0；
 *   · 有写副作用 + 在 SHARED_ALLOWLIST → `allowlisted`，**不计 fail**（判据结论仍为「有副作用」）；
 *   · 有写副作用 + 不在白名单 → `fail`，退出码 1，并列出证据。
 * 输出前缀 `[sideeffect-shared]`，**默认模式的输出逐字节不变**（`--shared` 是增量模式）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXIT_OK = 0;
const EXIT_VIOLATION = 1;
const EXIT_UNEXPECTED = 2;

/** 本文件名：扫描时排除自己（理由见文件头「扫描范围」） */
const SELF_FILE = 'check_script_sideeffects_20261210.mjs';

/** 默认扫描目录（脚本目录 `scripts/`）：本文件所在目录 */
const SCRIPTS_DIR = fileURLToPath(new URL('.', import.meta.url));

/**
 * `--shared` 模式的默认扫描目录（库模块目录 `shared/`）。
 *
 * 【为什么要单列一个模式】原实现只扁平读 `scripts/`（`listScripts` 不递归），
 * 默认 `--dir` 就是 `scripts/` —— 于是 `shared/` 里的库模块**从来没被扫过**：
 * S1 的 `shared/ai_budget_skills.js` 明明是新模块，检查器的那盏绿灯却与它无关
 * （「少扫了谁」不可见 = 绿灯不可信，S9 的教训）。
 * `--shared` 把 `shared/` 顶层 `.js` 纳入同一套副作用判据，
 * 但**结论口径不同**：库模块不是「脚本」，判据只用来验证「它是库而不是脚本」。
 */
const SHARED_DIR = fileURLToPath(new URL('../shared/', import.meta.url));

/**
 * `--shared` 模式的白名单：**已存在的**、有写副作用的库模块。
 *
 * 【登记而不是放宽判据】这 6 个文件确实有写副作用（`.flush()` / `d.<集合>.push(` …），
 * 判据给出的「有副作用」结论**必须保持为真** —— 这里只决定「是否阻断」：
 *   白名单内命中 → 报 `allowlisted`（不计 fail）
 *   白名单外命中 → 报 `fail`（退出码 1）
 *
 * 【登记理由】库模块被 HTTP 入口调用，副作用由**调用方**承担（engine.js 的写操作由
 * server 层 / 路由 / 权限门禁决定谁来触发）；它们本身是库，不是「跑错就改线上数据」的脚本。
 * 此模式只验证它们是库而非脚本 —— 所以不给它们强加「⚠️ 警示 + 还原路径 + 目标范围」
 * 这套面向**可执行脚本**的三条标注要求（给库加脚本头注只会训练人忽略标注）。
 *
 * 【新增文件进白名单的条件】只有当它是「库、副作用由调用方承担」才登记；
 * 新写一个真有写副作用又不在白名单的模块，`--shared` 必须红 —— 那是设计意图，
 * 不是要往这里加名字的理由。**别为了让绿灯而加名字。**
 *
 * 【匹配方式：按 basename，不绑定目录（P2-2）】`SHARED_ALLOWLIST.includes(r.file)`
 * 比的是文件名。默认路径（`shared/`）下没问题；但 `--dir <别的目录> --shared` 是
 * **反向验证入口**，那时任意目录里叫 `engine.js` 的文件都会被放行 —— 别指望白名单
 * 在别的目录保持严格，也不要拿它当安全边界。真要严格，改用 `path.join(shared, name)` 比对。
 *
 * 【2026-12-16 补 `group_count_guard.js` · 为什么登记】它不在最初 6 个里，
 * 是因为判据没认出来，不是因为它只读：`writeBaseline()`（:169-180）有真实的
 * fs.mkdirSync + fs.writeFileSync + fs.renameSync 落盘。没认出来是已知缺口 ①：
 * 检查器的 fileWrite 正则要求参数里出现 `store.json` 或 `data/` 字面量，
 * 而这里的路径是变量中转（`file` / `tmp` / `file`）—— 源码见检查器头部「明确不做」。
 * 所以它在 `--shared` 下曾被报 `✓ 只读库模块`，那是一句**与事实不符**的绿灯：
 * 一个真有写盘的库被当成 clean，正是「少扫了谁不可见」的反面。
 * 登记之后它如实报 `allowlisted`（判据仍为 hasSideEffect=true 处，
 * 只是不在阻断名单里）；它被调用方 `scripts/migrate_m3_seats.mjs` 传路径触发，
 * 属于「库、副作用由调用方承担」，符合入白名单条件。
 */
const SHARED_ALLOWLIST = [
  'engine.js',
  'flow.js',
  'store.js',
  'cloud_store.js',
  'budget_window.js',
  'exit_alert.js',
  'group_count_guard.js',
];

/** 「文件头」的行数口径。判据 ①③ 都只用这 40 行，与任务卡一致 */
const HEADER_LINES = 40;

/** 上下文判定法的窗口：向上 6 行、向下 2 行（实测能覆盖「URL 写在上一行/同级对象里」的所有写法） */
const CTX_UP = 6;
const CTX_DOWN = 2;

/** 线上基址（4174）的窗口：基址常写成常量放在前面，写请求在后面几行，所以比 A1 窗口更宽 */
const LIVE_CTX_UP = 6;
const LIVE_CTX_DOWN = 6;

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

/**
 * A2：直接写 store 的形态。
 *
 * 前五条是「经由 store API 写」，第六条是「绕过 API 直接落盘」——
 * 一个 `fs.writeFileSync('data/store.json', …)` 的脚本不调任何 `.flush()`，
 * 前五条一条都看不到它。判据只认**写到项目数据目录**的写：
 *   · 命中 `writeFile` / `writeFileSync`（**不**收 appendFile / mkdir / rm 等）；
 *   · 路径里必须出现 `data` 或 `store.json` / `store.backup.json`；
 *   · 刻意**不**命中临时目录：`\bdata\b` 有词边界，`AppData\Local\Temp\…` 里的 "Data"
 *     前一字符是 `p`（同为词字符）→ 不构成边界 → 不算；`os.tmpdir()` 更不含 data。
 * 已知局限（写在这里免得后人以为它能兜住）：路径经变量中转就认不到 ——
 *   `const P = path.join(ROOT,'data','store.json'); fs.writeFileSync(P, …)` 命中不了。
 *   仓库当前 0 命中，属「写临时文件」以外的真实缺口，但不是本轮能靠正则解决的。
 */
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
  {
    kind: 'fileWrite',
    // writeFileSync('data/store.json', …) / writeFile(path.join(ROOT,'data','store.json'), …)
    // 三条并列：① 参数里直接出现 store.json；② 引号包住 data 目录；③ path.join(…,'data',…)
    re: /\bwriteFile(?:Sync)?\s*\([^;\n]*?(?:\bstore\.json\b|\bstore\.backup\.json\b|['"`](?:\.\.?\/)?data\/['"`]|path\s*\.\s*(?:resolve|join)\s*\([^;\n]*?['"`]data['"`])/g,
    label: 'writeFile*(… data/store.json …)',
  },
];

/** A3：显式声明副作用 */
const RE_DECLARED = /会修改线上数据|会变更线上数据/;

/**
 * A2-共享版：`shared/` 库模块的**任意**磁盘写入。
 *
 * 为什么 `--shared` 模式不能沿用 fileWrite 那一支：那一支要求路径里出现
 * `data/` 或 `store.json` 字面量（怕 scripts 里写临时文件的脚本被误伤），
 * 但库模块的写法几乎全是**路径经变量中转**——
 *   `const tmp = file + '.tmp'; fs.writeFileSync(tmp, …)`（group_count_guard.js:178）
 *   `fs.writeFileSync(path.join(FILES_DIR_LOCAL, diskKey), buf)`（engine.js:4534）
 * 于是 `shared/group_count_guard.js` 有真实落盘却被判 `clean`，`--shared` 的绿灯说
 * 「只读库模块（无写副作用）」—— 一句与事实不符的话（QA 复验 P2-1）。
 *
 * 这个判据只在 `--shared` 模式下注入（默认模式绝不加载，保证 B5 逐字节不变）：
 * 扫的是 `shared/` 的**库**，不存在「脚本写自己的临时文件」这种合法情形，
 * 所以放宽成「调了写盘就算」，宁可把 `store.js` / `flow.js`（已在白名单）也再记一遍。
 * 已知仍不覆盖 `fs.open('w')` / `createWriteStream`（同缺口 ①，记在文件头，不在这里解决）。
 */
const SHARED_WRITE_PATTERNS = [
  {
    kind: 'sharedFileWrite',
    re: /\b(?:fs\s*\.\s*)?(?:writeFileSync|writeFile|appendFileSync|appendFile|renameSync|rename|copyFileSync|copyFile|createWriteStream)\s*\(/g,
    label: 'fs 写盘调用',
  },
];

/**
 * 隔离实例识别（第二层 ②）
 *
 * ⚠️ 强标记只认**代码**（调用/字面量），并且要在「去掉注释**且去掉字符串内容**」的源码上匹配
 * （见 stripStrings）。两个坑都踩过：
 *   · 只在原文上匹配 → 注释里的否命题被当证据；
 *   · 只去注释、保留字符串 → 一行日志文案 `'mkdtemp( 建临时目录'` 就买到豁免。
 * 为什么：QA 复验时用一个「注释里写着『本文件没有任何 mkdtemp / tmpdir / :4176，
 * 它是隔离实例，不碰 4174』」的探针脚本，就骗到了豁免 —— 检查器把注释里的**否命题**
 * 当成了证据，一个真建 PG-999 并 flush() 写盘的脚本拿到了退出码 0。
 * 所以：强标记在 codeNoStr 上匹配，且「自我声明」降为弱标记（见 ISOLATION_WEAK）。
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
 * ⚠️ 「怎么认 4174」分两档，**不是**无脑 `/\b4174\b/`（第五轮修正，见下）：
 *
 *   档一 `RE_LIVE_HOST_COLON = /:4174\b/`  —— 冒号紧跟端口的形态，**字符串里也算**。
 *        这是基址的主流写法：`'http://127.0.0.1:4174/api/…'`、模板串、`LOCAL + ':4174'`。
 *        （注释已在 stripComments 抹掉，所以散文不会走到这里。）
 *
 *   档二 裸数字 `4174` —— **只在代码位算**（不在引号/模板串内）。覆盖端口被当裸数字传的三类：
 *        `const PORT = process.env.PORT || 4174` + `'http://127.0.0.1:' + PORT`
 *        `const p = 4174` + `'127.0.0.1:' + p`
 *        `http.request({ host:'127.0.0.1', port: 4174, method:'POST' })`
 *        三者实测都能让一个真打 4174 的脚本被当成「隔离实例」拿到退出码 0。
 *
 * 【为什么档二要排除字符串内】第四轮曾经直接上 `/\b4174\b/`，QA 立刻用一个反向探针证明
 * 它会把「警示语」当证据：脚本里写一行 `console.log('本脚本不会碰 4174，只写临时目录')`
 * 就足以让豁免失效 —— 一个**声明自己不碰线上**的脚本反而被判不合规。判据把「提到 4174」
 * 当成「写 4174」，方向是错的。字符串里的 4174 只有在它是**基址**（档一：裸端口紧跟冒号）
 * 时才可信；散文里的裸数字不算。
 *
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
const RE_LIVE_HOST_COLON = /:4174\b/;

/** 档二：裸数字 4174（只在代码位算，见 lineMentionsLiveHost） */
const RE_LIVE_HOST_BARE = /\b4174\b/g;

/**
 * 该行是否提到「线上基址」——两档判据的入口（见 RE_LIVE_HOST_COLON 上方注释）。
 *
 * @param {string} line 剥离注释后的一行代码
 * @returns {boolean}
 */
function lineMentionsLiveHost(line) {
  if (!line || line.indexOf('4174') < 0) return false;
  // 档一：`:4174` 出现在哪儿都算（它是 URL 的端口，不是散文）
  if (RE_LIVE_HOST_COLON.test(line)) return true;
  // 档二：裸数字。三处例外地判为「算」——
  //   ① 不在引号里（`port: 4174` / `|| 4174` / `const p = 4174`）；
  //   ② 落在**主机类字符串**里（`http://127.0.0.1:` + … 的模板串，见 B7 探针：
  //      `\`http://127.0.0.1:${process.env.PORT || 4174}\`` —— 4174 在 ${…} 里，
  //      是代码不是散文，但它确实在字符串的字符范围之内）；
  //   ③ 其余（散文/日志文案里的裸 4174）一律不算 —— 否则「本脚本不会碰 4174」
  //      这种**声明自己不碰线上**的句子会被当成线上写证据（W1 探针）。
  RE_LIVE_HOST_BARE.lastIndex = 0;
  let m = RE_LIVE_HOST_BARE.exec(line);
  while (m !== null) {
    const span = stringSpanAt(line, m.index);
    if (!span) return true;
    if (RE_HOST_LIKE.test(span.text)) return true;
    m = RE_LIVE_HOST_BARE.exec(line);
  }
  return false;
}

/** 主机类字符串：有 scheme 或是回环地址 —— 只有这类串里的裸端口才当基址用 */
const RE_HOST_LIKE = /:\/\/|127\.0\.0\.1|localhost/i;

/**
 * 取 idx 所在的字符串字面量（同行的最小跨度），不在字符串里则返回 null。
 *
 * 【为什么要它】区分「代码位 4174」与「散文里的 4174」只能靠引号状态。
 * 跨行字符串在本仓库 scripts/ 0 命中（都是单行 URL），故不做跨行跟踪；
 * 单行判错的最坏后果是漏一个裸数字命中（档一 `:4174` 仍然兜底）。
 *
 * @param {string} line
 * @param {number} idx
 * @returns {{start:number, text:string}|null} text 为引号之间的内容
 */
function stringSpanAt(line, idx) {
  let quote = null;
  let quoteStart = -1;
  for (let i = 0; i < idx; i += 1) {
    const c = line[i];
    if (quote) {
      if (c === '\\') { i += 1; continue; }
      if (c === quote) { quote = null; quoteStart = -1; }
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; quoteStart = i; }
  }
  if (!quote) return null;
  let j = idx;
  while (j < line.length) {
    if (line[j] === '\\') { j += 2; continue; }
    if (line[j] === quote) return { start: quoteStart, text: line.slice(quoteStart + 1, j) };
    j += 1;
  }
  // 未闭合（多行模板串等）：取到行尾即可，用于「像不像主机串」的粗判
  return { start: quoteStart, text: line.slice(quoteStart + 1) };
}

/**
 * 其它线上证据（在代码里出现即算）：线上基址环境变量、仓库真实数据目录。
 *
 * 第三项是 S3：只看 `'../data/'` 字面量太窄，`path.resolve('./data')` / `path.join(ROOT,'data')`
 * 这类拿到真实 data 目录的写法绕过去了（先豁免、再写真 data/）。
 *
 * ⚠️ 取 `path.*( … 'data')` 时**不能**用 `[^)]*` 跨参数：`path.resolve(path.dirname(x), 'data')`
 * 这种带嵌套括号的自然写法（从 import.meta.url 推仓库根再拼 data）会被漏掉 —— 而这正是
 * 「拿到真实 data 目录」最规范的写法，漏它等于 S3 只堵了一半。故改成 `[^;\n]{0,120}?`：
 * 允许跨括号，但不跨语句（`;`）与行，长度封顶 120 防病态回溯。
 * 代价：`path.join(tmp, 'data')`（临时目录下的 data）也会被当成真实数据目录 → 少给一次豁免。
 * 影响面比"临时目录"更宽，如实写清：**任何** `path.(resolve|join)(…, 'data')` 都算线上写入，
 * 包括 `path.resolve('output','data')`（只是备份输出目录）—— 方向仍是保守（多要一次标注），
 * 不靠「参数里出现 tmp/mkdtemp/tmpdir 就豁免」压窄：那等于要求作者给变量起特定名字才不算
 * 线上写，又变成「伺候判据」。
 * 这个方向是对的：**宁可让隔离脚本补标注，也不要让写真实 data 的脚本蒙过**。
 */
const RE_LIVE_EXTRA =
  /ONLINE_BASE_URL|['"`]\.\.\/data\/['"`]|path\.(?:resolve|join)\s*\([^;\n]{0,120}?['"`]\.?\/?data\/?['"`]/;

/** 合规判据 ①：文件头 40 行内的效果警示 */
const RE_WARNING = /⚠️|⚠|会修改|会变更/;

/**
 * 合规判据 ②：还原说明 = 有「还原语义」+ 有**具体手段**，且该句不是否定句。
 *
 * 词表演进：
 *   · 第一版含 `恢复` —— 「恢复原状」一句话同时满足「还原词」与「手段」两支，判据自我架空；
 *   · 第二版去掉 `恢复`，但保留了 `还原命令` / `重置` / `--apply` / `--ids` 这类
 *     **元词与开关词**，于是三句假还原全过（S6）：
 *        还原命令：git checkout -- x.mjs      ← 靠 `还原命令` 这个元词过
 *        还原：无需重置                        ← 靠 `重置` 过
 *        还原：无法还原，只能再 --apply 一次    ← 靠 `--apply` 过
 *   · 现版：只认**能作用于被改数据的具体动作**（脚本名/接口端点/反向开关/备份文件/cp），
 *     并对**否定句**整句排除（见 RE_NEGATION）。
 */
const RE_RESTORE_WORD = /还原|回滚|rollback|恢复原状/i;
/**
 * 「具体手段」词表：只认**能作用于被改数据的动作**。
 * 刻意不收：`git checkout`（恢复的是源码不是数据）、`还原命令`（元词，说什么都能带）、
 * `--apply` / `--ids`（开关/参数，不是还原动作本身）、`重置`（太泛，且被「无需重置」利用）。
 */
const RE_RESTORE_MEANS =
  /unsplit|renegotiate|--disable|node\s+scripts\/[\w.-]+\.m?js|restore_cloud_snapshot|backup_cloud_snapshot|\bcp\s|store\.backup|\.backup|_backup|(?:DELETE|POST|PUT|PATCH)\s+\/api\/[\w/${}.-]+/i;

/**
 * 否定词（S6/S7 共用）。
 *
 * 判法：**就近**判定 —— 只看证据命中位置前后各 12 个字符里有没有否定词，
 * 而不是整行有「不」就废掉整行。为什么不整行：
 *   「不改 groups，但会改 archives」这种并列句里，整行判定会把真证据一起废掉。
 *
 * 为什么必须有它（三个真实反例）：
 *   「还原：无需重置，改错了重新跑一遍即可」        —— 在说没法还原
 *   「本项目不保留任何 _backup 文件，出问题只能手工处理」—— 在说没有备份
 *   「本脚本不会碰 'audit' 这一集合」/「'audit' 永不删除」—— 方向与「我改了什么」相反
 */
const RE_NEGATION_NEAR = /不|無|无|没|沒|勿|别|別/;
/** ③ 用整行判定（理由见 detectScope 里的注释） */
const RE_NEGATION_LINE = /不|無|无|没|沒|勿|别|別|非|未/;
/** 就近窗口（字符数）。12 够覆盖「本项目不保留任何 」这类前置定语。 */
const NEG_WINDOW = 12;

/**
 * 元话语（meta-discourse）：**不是在否定证据本身，而是在描述操作顺序/注意事项**。
 *
 * 为什么必须单列（QA 终审的 p21 误伤）：`verify_p21_agent_actions_live_20261210` 的还原说明是
 *   「还原方法（两步，**顺序不能反**）：1. … POST /api/v2/budget/books/{id}/unsplit」
 * 句子里的「不」否的是「顺序」，不是「unsplit 能不能还原」。就近窗口（±12 字）会把
 * 这种**紧邻的元话语**读成否定，把同段真正的手段句一起废掉 —— 脚本明明是合规的却被判红。
 * 这与「无法还原」「不保留任何 _backup」方向相反：那两句否的正是证据本身。
 *
 * 判法：把这些片语在**等长抹掉**后再做否定词扫描（长度不变 → 命中下标不用换算）。
 */
const RE_NEG_META = /顺序不能反|顺序不可反|不能反|不要忘|别忘了|务必记/g;

/** 抹掉元话语（等长空格替换，保证下标不变） */
function stripMetaDiscourse(text) {
  return text.replace(RE_NEG_META, (m) => ' '.repeat(m.length));
}

/**
 * 证据命中处是否处于否定语境（前后各 NEG_WINDOW 字符内有否定词）。
 *
 * @param {string} text 一行文本
 * @param {number} idx 命中起始下标
 * @param {number} len 命中长度
 * @returns {boolean}
 */
function isNegatedNear(text, idx, len) {
  const lo = Math.max(0, idx - NEG_WINDOW);
  const hi = Math.min(text.length, idx + len + NEG_WINDOW);
  // 先抹元话语再判否定：「顺序不能反」不算否定证据（见 RE_NEG_META）
  const scan = stripMetaDiscourse(text.slice(lo, hi));
  return RE_NEGATION_NEAR.test(scan);
}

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
/**
 * M1：「常用词 + **集合 / 集合名**」也算代码化上下文。
 *
 * 为什么：`projects` / `users` / `audit` 这类词同时也是英文常用词，③ 原来只认
 * 「引号包裹」或「点号访问」，于是中文作者最自然的写法 `projects 集合` 反而不被识别 ——
 * 作者只能加反引号才能过检，那是在**伺候判据**，不是在写注释。
 * 「X 集合」这个中文词尾本身就是强标记（散文里不会写「CHANGELOG 的 changes 集合」），
 * 故放宽到中文词尾；QA 的 `b_word_changes`（「changes 一节」）仍然不认 —— 词尾不同。
 */
const RE_SCOPE_COLLECTION_CJK =
  new RegExp('\\b(?:' + COLLECTION_AMBIGUOUS.join('|') + ')\\s*集(?:合|合名)');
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

/** 判断「这一行是否本来有 ③ 证据」，仅用于把被否定排除的行记进 skipped 供审计 */
const RE_SCOPE_PATH_SRC_RE = new RegExp(RE_SCOPE_PATH_SRC);
const RE_SCOPE_COLLECTION_ANY = new RegExp(
  '\\b(?:' + COLLECTION_NAMES.join('|') + ')\\b|\\bPG-\\d{3}\\b',
  'i',
);

/**
 * 把一行按**中文标点**切成子句（M2 分句作废用）。
 *
 * 为什么只切中文标点、**不切 ASCII 逗号**：
 *   `APPEND_ONLY_COLLECTIONS = {'audit','sealedPackages'} 永不删除` 这句里，
 *   ASCII 逗号是**代码列表分隔符**，不是句子分隔；若按它切，`'audit'` 会和
 *   「永不删除」分开，于是 `'audit'` 那一支会变成实证据 —— 而这正是要拒的反向句。
 *   中文标点没有这个歧义：它出现在注释散文里，不会出现在代码列表中。
 *
 * @param {string} line
 * @returns {string[]} 子句数组（保留原顺序，空子句由调用方忽略）
 */
function splitClauses(line) {
  return String(line).split(/[，、；。（）]/);
}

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

  // 数据路径：**逐子句**判定，三类都不算范围证据
  //   ① 文件名本身是备份产物（.backup. / _backup）
  //   ② 该子句讲的是备份/还原（「还原路径：cp A B」里的 B 是还原目的地，属手段不属范围）
  //   ③ 该子句是**否定句**（S7）—— 仓库里有两处真实误判：
  //        verify_cloud_online：「业务数据确实来自云数据库，**而不是**容器内的 data/store.json」
  //        restore_cloud_snapshot：「APPEND_ONLY_COLLECTIONS = {'audit', …} **永不删除**」
  //      两句的方向都与「我改了什么」相反，靠它们过 ③ 等于判据没看懂就放行。
  //
  // 【M2：作废单位从「整行」改成「子句」】原先是整行否定 → 整行作废。
  // 代价是**最规范的写法反而被拒**（QA 的 L1/L2 探针）：
  //     「目标范围：data/store.json（不动 groups、不改 users）」→ 整行被「不动」废掉
  //     「目标范围：directMessages 与 notifications（不影响 audit、不改 users）」→ 同上
  //     以及 lead 给的措辞「…线上 `projects` 集合（…）。本脚本不写其他集合。」→ 被「不写」废掉
  // 这三句恰恰是运维最想看到的句子（同时说清"改什么"和"不碰什么"）。作者为了过检只能
  // 把限定语拆到另一行、或干脆不写 —— 那是让判据去规定人怎么写注释，方向错了。
  // 现在按中文标点切子句，只废掉含否定词的那个子句；两处真实反向句**仍然被拒**，
  // 因为否定词与证据落在**同一子句**里（见 splitClauses 的注释：不切 ASCII 逗号是关键）。
  const kept = [];
  const skipped = [];
  const positiveClauses = [];
  const pathRe = new RegExp(RE_SCOPE_PATH_SRC, 'g');
  for (const line of text.split('\n')) {
    const isBackupOrRestoreLine = /备份|还原|回滚|restore|backup/i.test(line);
    for (const clause of splitClauses(line)) {
      if (RE_NEGATION_LINE.test(clause)) {
        if (RE_SCOPE_PATH_SRC_RE.test(clause) || RE_SCOPE_COLLECTION_ANY.test(clause)) {
          const hit = clause.trim().slice(0, 60);
          skipped.push(`否定子句，已排除：${hit}`);
        }
        continue;
      }
      if (!clause.trim()) continue;
      positiveClauses.push(clause);
      pathRe.lastIndex = 0;
      let m = pathRe.exec(clause);
      while (m !== null) {
        const p = m[0];
        if (RE_BACKUP_FILE.test(p)) {
          skipped.push(`${p}（备份产物）`);
        } else if (isBackupOrRestoreLine) {
          skipped.push(`${p}（出现在备份/还原语义行，属手段）`);
        } else {
          kept.push(p);
        }
        if (m.index === pathRe.lastIndex) pathRe.lastIndex += 1;
        m = pathRe.exec(clause);
      }
    }
  }
  if (kept.length > 0) {
    return { ok: true, reason: `被修改的数据路径 ${kept[0]}`, paths: kept, skippedBackupPaths: skipped };
  }

  // 集合名同理：只在**非否定子句**里认
  const positiveText = positiveClauses.join('\n');
  const plain = positiveText.match(new RegExp(RE_SCOPE_COLLECTION_PLAIN.source, 'i'));
  if (plain) {
    return { ok: true, reason: `集合名 ${plain[0]}`, paths: kept, skippedBackupPaths: skipped };
  }
  const cjk = positiveText.match(new RegExp(RE_SCOPE_COLLECTION_CJK.source, 'i'));
  if (cjk) {
    return { ok: true, reason: `集合名（中文词尾）${cjk[0]}`, paths: kept, skippedBackupPaths: skipped };
  }
  const amb = positiveText.match(new RegExp(RE_SCOPE_COLLECTION_AMBIGUOUS_CODE.source, 'i'));
  if (amb) {
    return { ok: true, reason: `集合名（代码上下文）${amb[0]}`, paths: kept, skippedBackupPaths: skipped };
  }
  const coded = positiveText.match(new RegExp(RE_SCOPE_COLLECTION_CODE.source, 'i'));
  if (coded) {
    return { ok: true, reason: `集合名（代码上下文）${coded[0]}`, paths: kept, skippedBackupPaths: skipped };
  }

  return { ok: false, reason: null, paths: kept, skippedBackupPaths: skipped };
}

/**
 * 判据 ②：还原说明。语义是「有一处**非否定**的具体动作，落在谈论还原/回滚的上下文附近」。
 *
 * 为什么必须排除否定语境（S6）：全文 `test()` 的写法被三句假还原全过 ——
 *     「还原命令：git checkout -- x.mjs」（靠 `还原命令` 这个元词）
 *     「还原：无需重置」（靠 `重置`，而「无需」正好否定它）
 *     「还原：无法还原，只能再 --apply 一次」（靠 `--apply` 这个开关）
 *     「本项目不保留任何 _backup 文件，出问题只能手工处理」（靠 `_backup` 这个词）
 *   共同点：句子在说「**没有**办法还原」，判据却读成了「有办法」。
 *
 * 判法：证据命中处所在**行或相邻一行**内出现了还原语义，且命中处不处于否定语境。
 * 允许「相邻一行」是因为最常见的排版是「还原路径：\n  `node scripts/xxx.mjs`」。
 *
 * @param {string} src 原文（还原说明写在注释里，所以读原文）
 * @returns {{ok: boolean, word: boolean, means: boolean, line: number|null, negatedLines: number[]}}
 */
function detectRestore(src) {
  const lines = src.split(/\r?\n/);
  const word = RE_RESTORE_WORD.test(src);
  const meansGlobal = new RegExp(RE_RESTORE_MEANS.source, 'gi');
  let meansLine = null;
  const negatedLines = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    // 该行（或相邻一行）在谈还原/回滚（含英文 rollback/restore）。
    // 取 −1/+1 三行：最常见的排版是「还原方法（两步…）：」（上一行标题）
    // 后面紧跟「1. … POST /api/…/unsplit」，只向上看一行会漏掉这种「标题 + 列表」写法。
    const context = `${lines[i - 1] || ''}\n${line}\n${lines[i + 1] || ''}`;
    if (!RE_RESTORE_WORD.test(context)) continue;
    meansGlobal.lastIndex = 0;
    let m = meansGlobal.exec(line);
    while (m !== null) {
      if (isNegatedNear(line, m.index, m[0].length)) {
        negatedLines.push(i + 1); // 记下行号，输出里能说清「这句被当成否定了」
      } else if (meansLine === null) {
        meansLine = i + 1;
      }
      if (m.index === meansGlobal.lastIndex) meansGlobal.lastIndex += 1;
      m = meansGlobal.exec(line);
    }
  }
  return { ok: word && meansLine !== null, word, means: meansLine !== null, line: meansLine, negatedLines };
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
 * 把源码里的**字符串/模板串内容**抹成等长空格（行号与偏移不变）。
 *
 * 【为什么需要它】`stripComments` 只抹注释、**保留字符串内容**，而隔离强标记（ISOLATION_STRONG）
 * 是在「没有注释的代码」上匹配的 —— 于是字符串里的同形文字会被当成调用证据。QA 的探针：
 *     const msg = 'mkdtemp( 建临时目录';   // 一行日志文案
 *     await store.flush();                // 真实写盘
 * 就凭这行文案拿到豁免（豁免会跳过 ①②③ 全部三项），退出码 0。
 * 判据可以接受「代码里真的建了临时目录」，但不能接受「日志里写了临时目录四个字」。
 *
 * 【为什么不干脆连 stripComments 一起改】A3「显式声明副作用」必须读注释（那是它的全部意义），
 * 弱的自我声明也要读原文；所以保留三份视图：
 *     raw（原文）/ code（去注释）/ codeNoStr（去注释 + 去字符串内容）。
 * 三份都等长，行号一致，互相对照不会串行。
 *
 * 模板串里的 `${…}` 也一并抹掉：本仓库 scripts/ 0 命中「模板串内插值里建临时目录」，
 * 抹掉的最坏后果是漏一个强标记（会退化成「要求标注」），不会误判成「有副作用」。
 *
 * @param {string} src
 * @returns {string} 与 src 等长、字符串内容被空格覆盖的字符串
 */
function stripStrings(src) {
  const out = src.split('');
  const blank = (i) => {
    if (i < out.length && out[i] !== '\n' && out[i] !== '\r') out[i] = ' ';
  };
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      blank(i); // 起始引号也抹：否则 /'mkdtemp('/ 这类残留仍可能被标记正则蒙到
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { blank(j); blank(j + 1); j += 2; continue; }
        if (src[j] === quote) { blank(j); j += 1; break; }
        // 单双引号不跨行（跨行说明源码有语法错，按行终止，避免整份被吃掉）
        if (quote !== '`' && src[j] === '\n') break;
        blank(j);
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
function findSideEffects(code, raw, codeLines, starts, rawLines, extraPatterns = []) {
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
  for (const p of STORE_WRITE_PATTERNS.concat(extraPatterns)) {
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
 * 线上写入识别：代码行里提到 4174（两档判据，见 lineMentionsLiveHost），
 * 再用上下文窗口看有没有写动词。
 * 只读 GET 不算（三个验收脚本都有 `GET /api/health` 的 4174 只读核对）。
 * @param {string[]} codeLines 剥离注释后的行
 * @param {number[]} verbLines 代码里写动词所在行（0-based）
 * @returns {Array<{line:number, verbLine:number}>}
 */
function detectLiveWrites(codeLines, verbLines) {
  const hits = [];
  for (let i = 0; i < codeLines.length; i += 1) {
    if (!lineMentionsLiveHost(codeLines[i])) continue;
    // 线上基址的窗口比 A1 分类窗口更宽（下探 6 行）：基址常写成常量放在文件头，
    // 写请求在 3~5 行后才出现（QA 的 G6：LIVE 常量 → BOOKS → cdpInfo → opts{method:'POST'} → fetch）。
    // 只读场景不受影响：窗口里没有写动词照样不算（三个验收脚本由此守住）。
    const lo = Math.max(0, i - LIVE_CTX_UP);
    const hi = Math.min(codeLines.length - 1, i + LIVE_CTX_DOWN);
    const inWindow = verbLines.filter((ln) => ln >= lo && ln <= hi);
    if (inWindow.length > 0) hits.push({ line: i + 1, verbLine: inWindow[0] + 1 });
  }
  return hits;
}

/**
 * 隔离实例识别（第二层 ②）。
 *
 * ⚠️ 强标记只在 **codeNoStr**（去注释 + 去字符串内容）上匹配。两个坑都踩过：
 *   · 只去注释 → 注释里的否命题被当证据（第一轮，见 ISOLATION_STRONG 注释）；
 *   · 去了注释但保留字符串 → 一行日志文案 `'mkdtemp( 建临时目录'` 就能买到豁免
 *     （第五轮，QA 探针 G3）。豁免跳过 ①②③ 三项，代价太高，不能靠字符串成立。
 *
 * @param {string} code 剥离注释后的源码（弱标记 / 线上写入识别用）
 * @param {string} codeNoStr 剥离注释**且**抹掉字符串内容（强标记只在这里找）
 * @param {string} raw 原文（弱标记「孤立声明」只能作为佐证）
 * @param {string[]} codeLines
 * @param {number[]} verbLines
 * @returns {{isolated: boolean, reasons: string[], liveBase: boolean, liveHits: Array}}
 */
function detectIsolation(code, codeNoStr, raw, codeLines, verbLines) {
  const strong = ISOLATION_STRONG.filter((mk) => mk.re.test(codeNoStr)).map((mk) => mk.label);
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

  // ② 还原说明（"有还原语义" 且 "有具体手段"，且该行不是否定句）
  const restoreR = detectRestore(src);
  const restoreWord = restoreR.word;
  const restoreMeans = restoreR.means;
  const hasRestore = restoreR.ok;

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
      restoreMeansLine: restoreR.line,
      restoreNegatedSkips: restoreR.negatedLines,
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
function analyzeFile(fileName, src, mode = 'scripts') {
  // 原文行：供判据 ①②③（标注都写在注释里）与 A3 使用
  const { lines, starts } = splitLines(src);
  // 代码行：把注释抹成空格（等长，行号不变），A1/A2 与隔离识别都只看这里
  const code = stripComments(src);
  // 再抹掉字符串内容：隔离强标记只能认真正的调用，不能被日志文案骗到（见 stripStrings）
  const codeNoStr = stripStrings(code);
  const { lines: codeLines } = splitLines(code);

  const eff = findSideEffects(code, src, codeLines, starts, lines, mode === 'shared' ? SHARED_WRITE_PATTERNS : []);
  const bizSites = eff.http.filter((s) => s.verdict === 'business');
  const iso = detectIsolation(code, codeNoStr, src, codeLines, eff.verbLines);

  const evidence = [];
  for (const s of bizSites) evidence.push(`业务写请求 ${s.verb}（第 ${s.line} 行${s.url ? ' → ' + s.url : ''}）`);
  // 【必须把线上写算进证据】liveHits 是「4174 基址 + 附近有写动词」，但那条写请求可能被
  // classifyWriteSite 归成 cdp / login（附近更近的一行是 CDP 或登录 URL），于是不进 bizSites。
  // 第五轮之前只看 evidence（= bizSites + store + declared），结果一个**真打 4174 写库**的脚本
  // status=clean、evidence=[]、exit 0 —— liveBase 明明已经是 true，却只用来解豁免，不用来定结论。
  // 一句话：判据自己算出了「这是线上写」，却没让它参与「有没有副作用」的判定。
  // 同一处写（同一行）若已作为业务写记录，就不再重复列一条。
  const bizLines = new Set(bizSites.map((s) => s.line));
  for (const h of iso.liveHits) {
    if (bizLines.has(h.verbLine)) continue;
    evidence.push(`线上写请求（第 ${h.verbLine} 行写动词 + 第 ${h.line} 行 4174 基址，最近的 URL 归不到业务写）`);
  }
  for (const s of eff.store) evidence.push(`写 store ${s.label}（第 ${s.line} 行）`);
  for (const s of eff.declared) evidence.push(`显式声明副作用（第 ${s.line} 行）`);

  // liveHits 已经进了 evidence（见上），这里再 OR 一次是**冗余保护**：
  // 将来若有人改动 evidence 的组装顺序/过滤条件，不至于把「判据自己算出的线上写」又丢掉（S1 就是这么丢的）。
  const hasSideEffect = evidence.length > 0 || iso.liveHits.length > 0;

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
 *
 * `--shared` 是**增量模式**：只把扫描目标从 `scripts/` 换成 `shared/`，
 * 默认（不带参数）的行为与输出一字不改。
 * `--dir <路径> --shared` 组合时以 `--dir` 为准（反向验证：拿探针目录验 `--shared` 的判据）。
 *
 * @param {string[]} argv
 * @returns {{dir: string, dirGiven: boolean, shared: boolean, json: boolean, verbose: boolean, help: boolean}}
 */
function parseArgs(argv) {
  const out = {
    dir: SCRIPTS_DIR,
    dirGiven: false,
    shared: false,
    json: false,
    verbose: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--verbose' || a === '-v') out.verbose = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--shared') out.shared = true;
    else if (a === '--dir') {
      const v = argv[i + 1];
      if (!v) throw new Error('--dir 需要一个目录参数');
      out.dir = path.resolve(process.cwd(), v);
      out.dirGiven = true;
      i += 1;
    } else if (a.startsWith('--dir=')) {
      out.dir = path.resolve(process.cwd(), a.slice(6));
      out.dirGiven = true;
    } else throw new Error(`未知参数：${a}（可用：--json / --verbose / --dir <路径> / --shared / --help）`);
  }
  // `--shared` 未显式给 --dir 时，扫描目标就是 shared/
  if (out.shared && !out.dirGiven) out.dir = SHARED_DIR;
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
    '  --shared           换成 shared/ 目录：只验证「库模块无写副作用」（白名单内报 allowlisted）',
    '  --help             显示本帮助',
    '',
    '退出码：0 全部合规 / 1 有不合规 / 2 脚本自身异常',
  ].join('\n');
}

/**
 * 列出待扫描文件：根目录 .mjs / .js，排除自身与明确排除项。
 *
 * 【S9】排除项必须**如实报数**，不能静默跳过。理由：一个检查器「少扫了谁」如果不可见，
 * 它的绿灯就不可信 —— 运维无从判断「这 59 个就是全部」还是「有 3 个被悄悄漏了」。
 * 所以这里返回 skipped 明细，由 main 打印一行「跳过 N 个（原因分布）」。
 *
 * @param {string} dir
 * @returns {{names: string[], skipped: Array<{name: string, reason: string}>}}
 */
function listScripts(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const names = [];
  const skipped = [];
  for (const e of entries) {
    if (e.isDirectory()) {
      skipped.push({ name: e.name + '/', reason: '子目录（不递归）' });
      continue;
    }
    if (!e.isFile()) {
      // 符号链接等：Dirent.isFile() 对 symlink 为 false，原来被**静默**跳过
      skipped.push({ name: e.name, reason: '非普通文件（符号链接等）' });
      continue;
    }
    const n = e.name;
    if (!/\.(?:mjs|js)$/i.test(n)) {
      skipped.push({ name: n, reason: '非 .mjs/.js' });
      continue;
    }
    if (n === SELF_FILE) {
      skipped.push({ name: n, reason: '检查器自身' });
      continue;
    }
    if (/_offline|_simulate/i.test(n)) {
      skipped.push({ name: n, reason: '文件名含 _offline/_simulate（任务卡排除项）' });
      continue;
    }
    names.push(n);
  }
  names.sort((a, b) => a.localeCompare(b));
  return { names, skipped };
}

/**
 * 读取并分析一批文件（默认模式与 `--shared` 模式共用，保证判据只有一份）。
 *
 * @param {string} dir   所在目录
 * @param {string[]} names 文件名（已由 listScripts 过滤）
 * @returns {{results: object[], errors: string[]}}
 */
function analyzeFiles(dir, names, mode = 'scripts') {
  const results = [];
  const errors = [];
  for (const n of names) {
    try {
      // 行尾归一化：analyzeFile 做字符级扫描，靠 '\n' 判定行注释边界；
      // CRLF 下会先遇到 \r，导致行注释未被清空、后续判定偏差。
      const src = fs.readFileSync(path.join(dir, n), 'utf8').replace(/\r\n/g, '\n');
      results.push(analyzeFile(n, src, mode));
    } catch (e) {
      errors.push(`${n}：${e.message}`);
    }
  }
  return { results, errors };
}

/**
 * `--shared` 模式主流程：验证 `shared/` 顶层库模块「没有写副作用」（白名单内除外）。
 *
 * 【与默认模式的三处不同 —— 都是刻意的】
 *   ① 不下「合规三连」：①⚠️警示 / ②还原路径 / ③目标范围 是给**可执行脚本**的要求，
 *      库模块没有自己的效果警示可写（副作用发生在调用方）；这里只判「有没有写副作用」。
 *   ② 白名单内命中报 `allowlisted`（不计 fail）：判据结论仍如实记为「有副作用」，
 *      只是不阻断（理由见 SHARED_ALLOWLIST 注释）。
 *   ③ 输出前缀是 `[sideeffect-shared]`：默认模式的汇总行格式一字不改，
 *      `--shared` 自成一段，互不污染（B5：默认输出逐字节不变）。
 *
 * @param {{dir: string, json: boolean, verbose: boolean}} opts
 * @returns {number} 退出码（0 全部 clean 或仅白名单命中 / 1 有白名单外命中 / 2 自身异常）
 */
function mainShared(opts) {
  // ---- 目录校验：不存在 / 不是目录 → 2（与默认模式同口径）----
  let stat;
  try {
    stat = fs.statSync(opts.dir);
  } catch {
    const msg = `扫描目录不存在：${opts.dir}`;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, mode: 'shared', dir: opts.dir, errors: [msg] }, null, 2) + '\n');
    } else {
      console.error(`[sideeffect-shared] ${msg}`);
      console.error('[sideeffect-shared] 退出码 2（脚本自身异常）：路径错了不是「不合规」');
    }
    return EXIT_UNEXPECTED;
  }
  if (!stat.isDirectory()) {
    const msg = `扫描路径不是目录：${opts.dir}`;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, mode: 'shared', dir: opts.dir, errors: [msg] }, null, 2) + '\n');
    } else {
      console.error(`[sideeffect-shared] ${msg}`);
    }
    return EXIT_UNEXPECTED;
  }

  // ---- 列目录（沿用 listScripts 的排除规则，排除项照样报数）----
  let listed;
  try {
    listed = listScripts(opts.dir);
  } catch (e) {
    const msg = `读取目录失败：${e.message}`;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, mode: 'shared', dir: opts.dir, errors: [msg] }, null, 2) + '\n');
    } else {
      console.error(`[sideeffect-shared] ${msg}`);
    }
    return EXIT_UNEXPECTED;
  }

  const { results, errors } = analyzeFiles(opts.dir, listed.names, 'shared');
  if (errors.length > 0) {
    if (opts.json) {
      process.stdout.write(
        JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, mode: 'shared', dir: opts.dir, errors }, null, 2) + '\n',
      );
    } else {
      for (const msg of errors) console.error(`[sideeffect-shared] 读文件失败 ${msg}`);
      console.error('[sideeffect-shared] 退出码 2（脚本自身异常）：文件读不全时不给结论');
    }
    return EXIT_UNEXPECTED;
  }

  // ---- 判定：clean / allowlisted / fail（判据结论「有/无写副作用」保持为真）----
  const cleaned = results.filter((r) => !r.hasSideEffect);
  const withSide = results.filter((r) => r.hasSideEffect);
  const allowlisted = withSide.filter((r) => SHARED_ALLOWLIST.includes(r.file));
  const violations = withSide.filter((r) => !SHARED_ALLOWLIST.includes(r.file));

  const summary = {
    scanned: results.length,
    sideEffects: withSide.length,
    allowlisted: allowlisted.length,
    violations: violations.length,
    clean: cleaned.length,
  };
  const exitCode = violations.length === 0 ? EXIT_OK : EXIT_VIOLATION;

  if (opts.json) {
    const payload = {
      ok: exitCode === EXIT_OK,
      exitCode,
      mode: 'shared',
      generatedAt: new Date().toISOString(),
      dir: opts.dir,
      summary,
      allowlist: SHARED_ALLOWLIST.slice(),
      skipped: listed.skipped,
      modules: results.map((r) => ({
        file: r.file,
        status: !r.hasSideEffect ? 'clean' : (SHARED_ALLOWLIST.includes(r.file) ? 'allowlisted' : 'fail'),
        hasSideEffect: r.hasSideEffect,
        evidence: r.evidence,
      })),
      errors: [],
    };
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    return exitCode;
  }

  const out = [];
  out.push(
    `[sideeffect-shared] 扫描 ${results.length} 个库模块，识别有写副作用 ${withSide.length} 个` +
      `（白名单 ${allowlisted.length} 个 / 白名单外 ${violations.length} 个）`,
  );
  // 【S9】排除项照样如实报数：绿灯必须能自证「我扫过的就是全部」
  if (listed.skipped.length > 0) {
    const byReason = new Map();
    for (const s of listed.skipped) byReason.set(s.reason, (byReason.get(s.reason) || 0) + 1);
    const detail = [...byReason.entries()].map(([reason, n]) => `${reason} ${n}`).join('；');
    out.push(`  （已跳过 ${listed.skipped.length} 个：${detail}）`);
  }

  const width = results.reduce((mx, r) => Math.max(mx, r.file.length), 0);
  const pad = (s) => s + ' '.repeat(Math.max(0, width - s.length));

  for (const r of violations) {
    out.push(`  ✗ ${pad(r.file)} 有写副作用且不在白名单`);
    for (const ev of r.evidence) out.push(`      ${ev}`);
    out.push('      —— 新增库模块若确有写副作用，请先确认它应是库还是脚本；'
      + '只有「库、副作用由调用方承担」才登记 SHARED_ALLOWLIST，别为了绿灯加名字');
  }
  for (const r of allowlisted) {
    out.push(`  ⚑ ${pad(r.file)} 有写副作用，已登记白名单（库模块被 HTTP 入口调用，副作用由调用方承担）`);
    if (opts.verbose) for (const ev of r.evidence) out.push(`      ${ev}`);
  }
  for (const r of cleaned) out.push(`  ✓ ${pad(r.file)} 只读库模块（无写副作用）`);

  // 汇总行（供 verify_all 解析，格式固定）：扫描数 / 有副作用数 / 白名单数 / 白名单外数 / 只读数
  // 「汇总」二字是锚点：首行也以 `[sideeffect-shared]` 开头，靠它把「报数」与「标题」分开。
  out.push(
    `[sideeffect-shared] 汇总 扫描 ${summary.scanned} 个 / 有副作用 ${summary.sideEffects} 个` +
      ` / 白名单 ${summary.allowlisted} 个 / 白名单外 ${summary.violations} 个 / 只读 ${summary.clean} 个`,
  );

  process.stdout.write(out.join('\n') + '\n');
  return exitCode;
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

  // ---- `--shared` 增量模式：走独立主流程，默认模式的输出一字不改 ----
  if (opts.shared) return mainShared(opts);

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
  let skipped = [];
  try {
    const listed = listScripts(opts.dir);
    names = listed.names;
    skipped = listed.skipped;
  } catch (e) {
    const msg = `读取目录失败：${e.message}`;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, dir: opts.dir, errors: [msg] }, null, 2) + '\n');
    } else {
      console.error(`[sideeffect] ${msg}`);
    }
    return EXIT_UNEXPECTED;
  }

  const { results, errors } = analyzeFiles(opts.dir, names);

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
      skipped,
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
  // 【S9】跳过项如实报数：绿灯必须能自证「我扫过的就是全部」
  if (skipped.length > 0) {
    const byReason = new Map();
    for (const s of skipped) byReason.set(s.reason, (byReason.get(s.reason) || 0) + 1);
    const detail = [...byReason.entries()].map(([reason, n]) => `${reason} ${n}`).join('；');
    out.push(`  （已跳过 ${skipped.length} 个：${detail}）`);
  }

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
