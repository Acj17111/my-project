/**
 * scripts/lib/acl_claim_cases_20261210.mjs
 * 权限断言案例表 + 角色登录凭据（M-1 交付物 2）
 *
 * ---------------------------------------------------------------------------
 * 为什么把「数据」单独抽成一个文件
 * ---------------------------------------------------------------------------
 * 这张表被两处消费：
 *   ① scripts/check_acl_claim_20261210.mjs        —— 逐条实测比对
 *   ② scripts/test_check_acl_claim_20261210.mjs   —— 反向验证时篡改其中一条，确认校验器会报错
 *
 * 抽成纯数据文件后，反向验证可以「只改数据、不动校验逻辑」。这样能证明
 * 校验器真的在读这张表，而不是把自己的期望写死在代码里 —— 后者会让
 * 「篡改案例表 → 应当报错」这条自检变成永真，等于没测。
 *
 * ---------------------------------------------------------------------------
 * 为什么每条 expect 都必须实测过才写进来
 * ---------------------------------------------------------------------------
 * 本次 P-1 的根因正是「凭读代码断言后端无鉴权，实际有门禁」。
 * 若案例表的 expect 也是猜的，校验器只是在复述猜测，反而给错误结论盖了章。
 * 因此每条都带 measured 字段，记录实测时间、身份与实测结果（2026-12-10 · 127.0.0.1:4174）。
 * 改 expect 之前请先重测，并把 measured 一起改掉。
 *
 * ---------------------------------------------------------------------------
 * ⚠️ 本表只允许「零写入」的案例
 * ---------------------------------------------------------------------------
 * 本表会被 npm run verify 每轮执行。混入写操作会把「体检」变成「会改数据的体检」。故：
 *   · 拒绝类（403）：请求在权限判定处就被挡回，天然不写数据；
 *   · 放行类：一律用「能过门禁、但入参非法」的请求触达。
 *     例：定档传一个不存在的档位 → 400 INVALID_TIER。
 *     端点内的判定顺序是「权限 → 入参校验」，拿到 400 就证明权限已放行，
 *     又没有真的改档（见 shared/engine.js:5779-5782 与 5784-5786 的先后顺序）。
 * 代价是「放行」这一侧只能用 400 表达，不能用 200 表达。这是刻意的取舍，已在
 * check_acl_claim_20261210.mjs 与交付报告里说明。
 */

import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../../shared/demo_credentials.mjs';

/**
 * 默认服务地址。
 * 可被环境变量 ACL_CLAIM_BASE 或 CLI 参数 --base= 覆盖（场景③「服务不可达」靠它）。
 */
export const BASE = 'http://127.0.0.1:4174';

/**
 * 角色 → 登录凭据。
 *
 * 口令区分业务账号与管理员账号：业务账号走演示口令、管理员走管理口令，
 * 两者均从 shared/demo_credentials.mjs 导入（真源 shared/seed.js:147-148）。
 * 这里只收「有实测需要」的角色。未登记的角色不是「不支持」，
 * 而是「还没人为它写断言」—— 加断言时同时在这里补凭据即可。
 */
export const ROLE_ACCOUNTS = {
  OWNER: { username: 'own001', password: DEMO_PASSWORD },
  AI_BUDGET: { username: 'aib001', password: DEMO_PASSWORD },
  ADMIN: { username: 'admin', password: ADMIN_PASSWORD },
  PROJECT_ADMIN: { username: 'pma001', password: DEMO_PASSWORD },
  DESIGN: { username: 'des001', password: DEMO_PASSWORD },
};

/**
 * 断言案例表。
 *
 * 字段说明：
 *   id          案例标识，反向验证按 id 定位（test_check_acl_claim 篡改的就是它）
 *   endpoint    请求路径。可含占位符：
 *                 {projectId}  用本条 projectId 替换
 *                 {bookId}     用 resolveBook 动态解析出的真实预算书 id 替换
 *   method      HTTP 方法
 *   role        用哪个角色的 token 发请求（查 ROLE_ACCOUNTS）
 *   projectId   项目组编码；同时用于替换 endpoint 里的 {projectId}
 *   body        请求体（undefined 表示不发 body）
 *   expect      期望 HTTP 状态码
 *   expectCode  期望 errCode；null 表示不校验错误码
 *   resolveBook 需要 {bookId} 时，用它去 GET /api/v2/budget/books 解析一本真书
 *               （书不存在时端点会在权限判定前就 404 BOOK_NOT_FOUND，
 *                那样测到的就不是权限边界了，所以必须是真书）
 *   measured    实测记录（时间 · 身份 · 结果）
 *   source      断言出处（代码行或文档），便于 QA 复核「这条断言凭什么存在」
 */
export const CASES = [
  // ── 第 1 组 · 屏 22（/api/v2/agents）：OWNER 200 / AI_BUDGET 200（方案 B，服务端收窄）
  {
    id: 'screen22-owner-ok',
    endpoint: '/api/v2/agents',
    method: 'GET',
    role: 'OWNER',
    projectId: null,
    body: undefined,
    expect: 200,
    expectCode: null,
    resolveBook: null,
    measured: '2026-12-10 · own001 · HTTP 200',
    source: 'shared/engine.js:310 AGENT_ROSTER_ROLES 含 OWNER；shared/screen_acl.js:73 屏 22 roles 含 OWNER',
  },
  {
    id: 'screen22-aib-self',
    endpoint: '/api/v2/agents',
    method: 'GET',
    role: 'AI_BUDGET',
    projectId: null,
    body: undefined,
    expect: 200,
    expectCode: null,
    resolveBook: null,
    measured: '2026-12-15 · aib001 · HTTP 200（方案 B：放开 AI 角色查看，服务端强制收窄为只回自己那一行）',
    // 【2026-12-15 方案 B 变更】原案例 screen22-aib-denied 断言 403 PERMISSION_DENIED。
    // 方案 B 落地后 AI_BUDGET / AI_DOC 进 AGENT_ROSTER_ROLES 白名单，并同步放开
    // screen_acl.js 屏 22 菜单；服务端在 agentRosterView 里按 ctx.p.role 强制收窄为
    // 「只回自己那一行 + summary 按自己重算」，/agents/actions 强制 agentId=登录 userId。
    // 故断言从 403 改为 200。见 docs/三项待确认_实现建议_20261210.md §1.3 方案 B。
    source: 'shared/engine.js:310 AGENT_ROSTER_ROLES 含 AI_BUDGET；agentRosterView isAiViewer 收窄（方案 B）',
  },

  // ── 第 2 组 · 预算定档（/tier）：仅本组业主 ───────────────────────────────
  {
    id: 'tier-owner-gatepass',
    endpoint: '/api/v2/budget/window/{projectId}/tier',
    method: 'POST',
    role: 'OWNER',
    projectId: 'PG-001',
    // 故意传不存在的档位：只为证明「权限放行」，不为真的改档（零写入）
    body: { tierKey: 'NO_SUCH_TIER' },
    expect: 400,
    expectCode: 'INVALID_TIER',
    resolveBook: null,
    measured: '2026-12-10 · own001（PG-001 业主）· HTTP 400 INVALID_TIER',
    source: 'shared/engine.js:5779-5782 权限（isOwner||isAdmin）在 5785 档位校验之前',
  },
  {
    id: 'tier-aib-denied',
    endpoint: '/api/v2/budget/window/{projectId}/tier',
    method: 'POST',
    role: 'AI_BUDGET',
    projectId: 'PG-001',
    // 传合法档位：若权限判定不存在，这条会真的改档 —— 正是它必须 403 的原因
    body: { tierKey: 'standard' },
    expect: 403,
    expectCode: 'TIER_DECIDE_FORBIDDEN',
    resolveBook: null,
    measured: '2026-12-10 · aib001 · HTTP 403 TIER_DECIDE_FORBIDDEN',
    source: 'shared/engine.js:5779「仅业主可确定预算档位」；screen_acl.js:88 屏 29 仅 OWNER',
  },

  // ── 第 3 组 · 预算出稿（POST /books）：仅本组 AI 预算员 ────────────────────
  {
    id: 'books-owner-denied',
    endpoint: '/api/v2/budget/books',
    method: 'POST',
    role: 'OWNER',
    projectId: 'PG-001',
    body: { projectId: 'PG-001', windowType: 'eng_budget', area: 128 },
    expect: 403,
    expectCode: 'BOOK_CREATE_FORBIDDEN',
    resolveBook: null,
    measured: '2026-12-10 · own001 · HTTP 403 BOOK_CREATE_FORBIDDEN',
    source: 'shared/engine.js:6247-6252「仅本组 AI 预算员可出稿」，业主在最后确认、不出稿',
  },

  // ── 第 4 组 · 预算拆分（/split）：仅本组 AI 预算员 ────────────────────────
  {
    id: 'split-owner-denied',
    endpoint: '/api/v2/budget/books/{bookId}/split',
    method: 'POST',
    role: 'OWNER',
    projectId: 'PG-001',
    body: {},
    expect: 403,
    expectCode: 'BOOK_SPLIT_FORBIDDEN',
    // 权限判定在书存在性之后，故必须用一本真实存在的书（否则先撞 404，测不到权限）
    resolveBook: { projectId: 'PG-001', windowType: 'eng_budget' },
    measured: '2026-12-10 · own001 · bb-PG-001-eng_budget-1 · HTTP 403 BOOK_SPLIT_FORBIDDEN',
    source: 'shared/engine.js:6598-6618 budgetSplitGate「仅本组 AI 预算员可拆分/撤回清单」',
  },

  // ── 第 5 组 · 作废（/void）：仅本组业主 ──────────────────────────────────
  {
    id: 'void-aib-denied',
    endpoint: '/api/v2/budget/books/{bookId}/void',
    method: 'POST',
    role: 'AI_BUDGET',
    projectId: 'PG-001',
    // 理由写足 2 个字：让请求在必要处失败于「权限」而不是「理由太短」，
    // 否则测到的是入参校验，不是权限边界
    body: { reason: '权限断言实测（只读探测，期望被拒）' },
    expect: 403,
    expectCode: 'BOOK_VOID_FORBIDDEN',
    resolveBook: { projectId: 'PG-001', windowType: 'eng_budget' },
    measured: '2026-12-10 · aib001 · bb-PG-001-eng_budget-1 · HTTP 403 BOOK_VOID_FORBIDDEN',
    source: 'shared/engine.js:6778-6781「仅本组业主可作废预算书」',
  },

  // ── 第 6 组 · 锁定（/lock）：仅本组业主 —— 2026-12-11 补 ──────────────────
  //
  // 补这条的理由：M-1-C 要求「至少 10 条」，原表只有 7 条。
  // 挑 lock 是因为它与已覆盖的 void 构成「同为业主专属、但错误码不同」的一对：
  // 作废与锁定是两个独立端点、两个独立错误码，只测 void 不能推出 lock 也有门禁。
  {
    id: 'lock-aib-denied',
    endpoint: '/api/v2/budget/books/{bookId}/lock',
    method: 'POST',
    role: 'AI_BUDGET',
    projectId: 'PG-001',
    // 空 body 是刻意的：lock 没有入参校验，权限判定就是第一道关。
    // 若门禁被误删，这条会**真的锁定**预算书 —— 但那正是它必须存在的原因。
    body: {},
    expect: 403,
    expectCode: 'BOOK_LOCK_FORBIDDEN',
    resolveBook: { projectId: 'PG-001', windowType: 'eng_budget' },
    measured: '2026-12-11 · aib001 · bb-PG-001-eng_budget-1 / -2 / bb-PG-006-eng_budget-1 三本均 HTTP 403 BOOK_LOCK_FORBIDDEN（换书、换组结论不变）',
    source: 'shared/engine.js:6917「仅本组业主可锁定预算书」（LOCK 端点权限判定先于状态判定）',
  },

  // ── 第 7 组 · 初估（/estimate）：仅本组席位上的 AI 预算员 / 设计 ────────────
  //
  // 补这条的理由：它是全表**唯一**一条判据落在「席位归属」而非「角色」的案例。
  // engine.js:5995-6006 的注释明确写了不能复用 canWindow（那会放行业主/项管），
  // 而是查 dm.aiBudgetIds / dm.designId。用 OWNER 测正好卡在这个差异上：
  // 业主在别的预算端点（定档、作废、锁定）都是放行方，唯独这里被拒。
  // 只测「AI 预算员能做什么」推不出「业主不能做什么」。
  {
    id: 'estimate-owner-denied',
    endpoint: '/api/v2/budget/window/{projectId}/estimate',
    method: 'POST',
    role: 'OWNER',
    projectId: 'PG-001',
    body: {},
    expect: 403,
    expectCode: 'ESTIMATE_FORBIDDEN',
    resolveBook: null,
    measured: '2026-12-11 · own001 · PG-001 与 PG-006 均 HTTP 403 ESTIMATE_FORBIDDEN',
    source: 'shared/engine.js:5995-6006 席位判定（isSeatedAi / isSeatedDesign），「业主只是等着看初估」',
  },

  // ── 第 8 组 · 材料清单（/api/materials）：窗口层准入 ─────────────────────
  //
  // 补这条的理由：全表**唯一**覆盖「窗口层」（WINDOW_MATRIX）而非「档案层」的案例。
  // 前 7 条的错误码全是 *_FORBIDDEN 或 PERMISSION_DENIED，
  // 这条是唯一会返回 WINDOW_ACCESS_DENIED 的 —— 两层是独立机制，
  // 只测档案层无法证明窗口层也接上了（engine.js:516-521 ⑧ 步）。
  //
  // 【为什么用 DESIGN 而不是 CONTRACTOR】两者在 mat_budget 列都是 null，
  // 但 DESIGN 在角色白名单内（['SUPPLIER','OWNER','SUPERVISOR','DESIGN','ADMIN']），
  // 所以对 DESIGN 而言**只有窗口层能拦住它** —— 这才能证明窗口层真的在工作。
  // 用 CONTRACTOR 的话两层都会拒，即使窗口层失效也照样 403，断言就失去了区分力。
  //
  // ⚠️ 本条依赖运行时配置 policyFlags.windowAcl === true。
  //    flag 关闭时第 ⑧ 步整段不执行，DESIGN 会走角色白名单 → 200 且返回数据。
  //    这是已知的环境依赖，不是断言写错；若未来默认关闭，请先确认再改本条。
  {
    id: 'materials-design-window-denied',
    endpoint: '/api/materials?projectId={projectId}',
    method: 'GET',
    role: 'DESIGN',
    projectId: 'PG-001',
    body: undefined,
    expect: 403,
    expectCode: 'WINDOW_ACCESS_DENIED',
    resolveBook: null,
    measured: '2026-12-11 · des001 · HTTP 403 WINDOW_ACCESS_DENIED（mat_budget / r）；重复 2 次结果一致',
    source: 'shared/engine.js:516-521 第 ⑧ 步 canWindow(DESIGN, mat_budget, r)；'
      + 'shared/window_acl.js WINDOW_MATRIX mat_budget 列 DESIGN=null',
  },

  // ── 第 9 组 · 跨组越权（PROJECT_OUT_OF_SCOPE）—— 2026-12-11 第二轮补 ───────
  //
  // 【这三条（9/10/11 组）补的不是"更多角色"，而是三种此前没有的**判据形态**】
  //
  // 前 8 条全部是「某角色 → 403」，形态单一。它有个盲区：
  // 如果某个端点的门禁写反了（该拒的放、该放的拒），单看 403 是看不出来的。
  // 下面三条分别引入，跨组维度 / 放行侧 / 同端点对照。
  //
  // 本条测**组归属**而非角色：own001 只属于 PG-001。
  // 与第 10 组（同账号访问自家 PG-001 → 200）构成**同角色、同端点、同账号、
  // 仅 projectId 不同**的对照 —— 这是全表区分力最强的一对，
  // 因为除了"组归属"之外的所有因素都被排除掉了。
  {
    id: 'cross-group-owner-denied',
    endpoint: '/api/groups/{projectId}/members',
    method: 'GET',
    role: 'OWNER',
    projectId: 'PG-006',     // own001 不属于 PG-006
    body: undefined,
    expect: 403,
    expectCode: 'PROJECT_OUT_OF_SCOPE',
    resolveBook: null,
    measured: '2026-12-11 · own001（仅属 PG-001）· 对 PG-006 / PG-011 / PG-030 均 HTTP 403 PROJECT_OUT_OF_SCOPE',
    source: 'shared/engine.js:3977 isDesignated(PG-006, own001)=false → PROJECT_OUT_OF_SCOPE',
  },

  // ── 第 10 组 · 同一账号访问自家组（放行侧对照）──────────────────────────
  //
  // 与第 9 组严格配对：同账号、同端点、同方法，只把 projectId 换成自己所属的 PG-001。
  // 期望 200 —— 这是全表**唯一一条**"跨组判据的放行侧"。
  //
  // 【为什么必须有这一条】只测第 9 组的 403，无法区分下面两种情况：
  //   ① isDesignated 判断正确 → 跨组拒、自家放（要的行为）
  //   ② 端点对所有非 ADMIN 一律 403（门禁写死了）→ 也会让第 9 组变绿
  // 加了本条，② 会在这里暴露成 FAIL。这是"拒绝类断言必须配放行对照"的一般道理。
  //
  // 本条不需要 resolveBook、不写数据，只读一次成员列表。
  {
    id: 'cross-group-owner-ok',
    endpoint: '/api/groups/{projectId}/members',
    method: 'GET',
    role: 'OWNER',
    projectId: 'PG-001',     // own001 就是 PG-001 的业主
    body: undefined,
    expect: 200,
    expectCode: null,
    resolveBook: null,
    measured: '2026-12-11 · own001 · 对自家 PG-001 HTTP 200',
    source: 'shared/engine.js:3977 同一判据的放行分支（isDesignated 为真则继续）',
  },

  // ── 第 11 组 · ADMIN 豁免（放行侧，用非法入参表达「已过门禁」）─────────────
  //
  // 前 10 条里没有任何一条测 ADMIN。而 ADMIN 恰恰是权限系统里**唯一有豁免权**的角色
  // （engine.js 里大量 `ctx.p.role === 'ADMIN' ||` 短路）。
  // 全表缺 ADMIN 意味着：如果豁免逻辑被误删，全部 10 条照样绿。
  //
  // 为什么不用 200 表达放行：定档是写操作，真改档会污染数据（本表禁止写入）。
  // 端点的判定顺序是「权限 → 入参校验」（engine.js:5808 权限在 5814 档位校验之前），
  // 所以传一个不存在的档位拿到 400 INVALID_TIER，就证明**权限已放行**且没真改档。
  // 这与第 2 组 tier-owner-gatepass 用的是同一手法，区别只是角色换成 ADMIN。
  {
    id: 'tier-admin-gatepass',
    endpoint: '/api/v2/budget/window/{projectId}/tier',
    method: 'POST',
    role: 'ADMIN',
    projectId: 'PG-001',
    body: { tierKey: 'NO_SUCH_TIER' },
    expect: 400,
    expectCode: 'INVALID_TIER',
    resolveBook: null,
    measured: '2026-12-11 · admin · PG-001 与 PG-006 均 HTTP 400 INVALID_TIER（重复 2 次一致）',
    source: 'shared/engine.js:5808 `if (!isOwner && !isAdmin)` —— ADMIN 走豁免分支放行，'
      + '落到 5814 档位校验返回 400',
  },

  // ── 第 12/13 组 · 状态判定先于权限判定（409 vs 403 的顺序）──────────────
  //
  // 【为什么补这两条】上一轮「作废/锁定/冻结」类共 62 条断言，其中 46 条是
  // 409 状态码（WINDOW_LOCKED 占 26 条），16 条是 403 权限码。
  // 逐条核过之后发现：
  //   · 16 条 403 里 15 条是 BOOK_LOCK_FORBIDDEN / BOOK_VOID_FORBIDDEN 的重复，
  //     而这两个**已由第 6/5 组覆盖**；剩下 1 条 READONLY_FORBIDDEN 代码里不存在
  //     （docs 自己也写「代码中无此码，阶段 2~3 待补」）—— 详见下方注释。
  //   · 46 条 409 是真的空白，但它们不是**权限**断言，不该混进本表。
  //
  // 所以只挑出一条**既能验证权限边界、又零写入**的 409 案例：
  // 【为什么是 /iterations 而不是 /estimate 或 /tier】
  //   · /estimate 看似零写入（幂等分支 changed:false），实际会调 recordAgentCall
  //     并 flush 落盘 —— 实测确认它会新增 agentCalls 记录（见 2026-12-11 的教训）。
  //   · /tier 的判定顺序是「窗口锁定 → 档位校验」，传非法档位先撞 INVALID_TIER，
  //     测不到 WINDOW_LOCKED。
  //   · /iterations 的 409 在权限层之后、写入层之前，纯拒绝。
  //     实测连调 3 次，agentCalls 计数 39 → 39 不变，确认零写入。
  //
  // 【这一对案例测什么】同账号、同端点、同方法，只换 projectId → 两个不同码：
  //   PG-001（窗口 CONFIRMED）→ 409 WINDOW_LOCKED
  //   PG-006（窗口 NEGOTIATING 但 own001 不是该组业主）→ 403 ITERATION_FORBIDDEN
  // 这直接证明了「状态判定先于权限判定」这个顺序，而不是靠读代码推断。
  // 若哪天有人把顺序改反，PG-001 就会从 409 变 403，这两条同时变红。
  {
    id: 'iterations-window-locked',
    endpoint: '/api/v2/budget/window/{projectId}/iterations',
    method: 'POST',
    role: 'OWNER',
    projectId: 'PG-001',      // 该组 eng_budget 窗口已 CONFIRMED
    body: {},
    expect: 409,
    expectCode: 'WINDOW_LOCKED',
    resolveBook: null,
    measured: '2026-12-11 · own001 · PG-001 HTTP 409 WINDOW_LOCKED；'
      + 'aib001 同样 409（与角色无关，是窗口状态）；连调 3 次零写入（agentCalls 39→39）',
    source: 'shared/engine.js:6182 窗口态判定在席位/权限判定之后、写入之前；'
      + 'docs/AI角色职责边界与实现说明_20261209_v1.md 等 26 处提及 WINDOW_LOCKED',
  },
  {
    id: 'iterations-own-not-seated',
    endpoint: '/api/v2/budget/window/{projectId}/iterations',
    method: 'POST',
    role: 'OWNER',
    projectId: 'PG-006',      // own001 不属于 PG-006
    body: {},
    expect: 403,
    expectCode: 'ITERATION_FORBIDDEN',
    resolveBook: null,
    measured: '2026-12-11 · own001 · PG-006 HTTP 403 ITERATION_FORBIDDEN',
    source: 'shared/engine.js:6161「仅本组业主 / 设计 / 项管 / AI 预算员可提交方案迭代」',
  },

  // ── 第 14-16 组 · 预算书审批四步的席位校验（APPROVAL_STEP_FORBIDDEN）───────
  //
  // 【为什么这三条价值高】文档《预算书审批流转_契约裁决_20261205_v1.md §二》
  // 明确写了「必须是席位级判断（dm.xxxId === 本人），不是 role === 'DESIGN'」，
  // 理由是「若只判角色，任意设计能签任意组的预算书，30 组隔离失效」。
  // 这三条用**角色对但 step 不对**来测 —— 正好卡在角色与席位两层之间：
  // 它证明了 STEP_ROLE 映射真的在起作用，而不只是「登录了就能签」。
  //
  // 【为什么必须用 bb-PG-001-mat_budget-1】实测发现状态判定在权限判定**之前**：
  //   bb-PG-001-eng_budget-1（LOCKED）  → 409 BOOK_LOCKED
  //   bb-PG-001-eng_budget-2（VOID）    → 409 / 幂等
  //   bb-PG-006-eng_budget-1（CONFIRMED）→ 409 BOOK_CONFIRMED
  // 全库只有这一本是 DRAFT 且只签了 ai 步，才能走到 APPROVAL_STEP_FORBIDDEN。
  // 该判断有代价：这个夹具依赖「这本书保持 DRAFT」，若将来被签完，这三条会变成 409。
  //
  // 【零写入已验证】连调 3 次后 book.status 仍 DRAFT、approval 各 at 全为 null。
  // 因为判定在写入之前就 return 了（engine.js:6505-6510）。
  {
    id: 'approve-owner-step-by-pm',
    endpoint: '/api/v2/budget/books/{bookId}/approve',
    method: 'POST',
    role: 'PROJECT_ADMIN',
    projectId: 'PG-001',
    body: { step: 'owner' },
    expect: 403,
    expectCode: 'APPROVAL_STEP_FORBIDDEN',
    // 这本书必须保持 DRAFT；不存在则记 SKIP，不会假绿
    resolveBook: { projectId: 'PG-001', windowType: 'mat_budget' },
    measured: '2026-12-11 · pma001 · HTTP 403 APPROVAL_STEP_FORBIDDEN「业主确认须由本组业主签署」',
    source: 'shared/engine.js:6504-6510 STEP_ROLE 映射；'
      + 'docs/预算书审批流转_契约裁决_20261205_v1.md §二',
  },
  {
    id: 'approve-manager-step-by-design',
    endpoint: '/api/v2/budget/books/{bookId}/approve',
    method: 'POST',
    role: 'DESIGN',
    projectId: 'PG-001',
    body: { step: 'manager' },
    expect: 403,
    expectCode: 'APPROVAL_STEP_FORBIDDEN',
    resolveBook: { projectId: 'PG-001', windowType: 'mat_budget' },
    measured: '2026-12-11 · des001 · HTTP 403 APPROVAL_STEP_FORBIDDEN「项管审核须由本组项目管理员签署」',
    source: 'shared/engine.js:6504-6510；同上契约 §二',
  },
  {
    id: 'approve-design-step-by-owner',
    endpoint: '/api/v2/budget/books/{bookId}/approve',
    method: 'POST',
    role: 'OWNER',
    projectId: 'PG-001',
    body: { step: 'design' },
    expect: 403,
    expectCode: 'APPROVAL_STEP_FORBIDDEN',
    resolveBook: { projectId: 'PG-001', windowType: 'mat_budget' },
    measured: '2026-12-11 · own001 · HTTP 403 APPROVAL_STEP_FORBIDDEN「设计复核须由本组设计签署」',
    source: 'shared/engine.js:6504-6510；同上契约 §二',
  },

  // ── 第 17-18 组 · 档案层的读矩阵（PERMISSION_DENIED）────────────────────
  //
  // 文档《权限矩阵契约规则说明_G11-G19_20261208_v1.md:236》与
  // 《项目护栏规则手册_20261208_v2.md:219》都写了同一个例子：
  //   「设计师请求 /api/archives 筛 settlement → ARCHIVE_MATRIX.settlement.DESIGN
  //     为 null → 403 PERMISSION_DENIED」
  // 这是全库唯一被两份文档各自举例的档案层判据，值得实测钉住。
  //
  // 【为什么只测拒绝侧、不配 200 对照】实测发现 GET /api/archives 的**放行**路径
  // 会写 ARCHIVE_VIEW 审计（engine.js:4122，在 authorizeV2 之后），
  // 而拒绝路径在 4108 行就 return 了 —— 拒绝侧零写入，放行侧不是。
  // 本表铁律是零写入，所以这里只放拒绝侧。
  // 代价：无法像 cross-group 那对那样排除「端点被写死成一律 403」的可能。
  // 这一点已在 docs/AI预算员职责边界与实现说明 的实测里有过 200 对照，此处不重复。
  {
    id: 'archives-design-settlement-denied',
    endpoint: '/api/archives?projectId={projectId}&type=settlement',
    method: 'GET',
    role: 'DESIGN',
    projectId: 'PG-001',
    body: undefined,
    expect: 403,
    expectCode: 'PERMISSION_DENIED',
    resolveBook: null,
    measured: '2026-12-11 · des001 · HTTP 403 PERMISSION_DENIED「无权访问该类档案」',
    source: 'shared/auth.js ARCHIVE_MATRIX.settlement 不含 DESIGN；'
      + 'engine.js:4108 authorizeV2 第 ⑦ 步；'
      + 'docs/权限矩阵契约规则说明_G11-G19_20261208_v1.md:236',
  },
  {
    id: 'archives-design-acceptance-denied',
    endpoint: '/api/archives?projectId={projectId}&type=acceptance',
    method: 'GET',
    role: 'DESIGN',
    projectId: 'PG-001',
    body: undefined,
    expect: 403,
    expectCode: 'PERMISSION_DENIED',
    resolveBook: null,
    measured: '2026-12-11 · des001 · HTTP 403 PERMISSION_DENIED',
    source: 'acceptance 仅 ADMIN 可读（接受 D-03 红线）；与上一条同端点不同 type，'
      + '证明档案层是**按 type 逐格判**而不是整端点一刀切',
  },
];




