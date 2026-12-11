#!/usr/bin/env node
/**
 * scripts/extract_acl_claims_20261211.mjs · 从 docs/*.md 自动提取权限断言清单
 *
 * ============================================================================
 * 一、这个脚本解决什么
 * ============================================================================
 * M-1 的根本教训是「文档写了权限结论，代码里却是另一回事」：
 *   docs 说「GET /api/v2/agents 无角色限制」，实际 engine.js 有 AGENT_ROSTER_ROLES 白名单。
 *
 * 手工维护的案例表（scripts/lib/acl_claim_cases_20261210.mjs）只能覆盖人工挑出来的
 * 十几条。文档里还有大量同类型断言没人逐条核过 —— 本脚本把它们**全部列出来**，
 * 让「有哪些断言待核」这件事从"没人知道"变成"有一份清单"。
 *
 * 它**只做提取，不做判定**。判「这条断言对不对」需要真实发请求，
 * 那是 check_acl_claim_20261210.mjs 的事。两个脚本的职责严格分开：
 *   · 本脚本    文档 → 清单（哪些断言存在、在哪、属于哪档）
 *   · 实测脚本  案例表 → 真请求（断言与实测是否一致）
 *
 * ============================================================================
 * 二、三档分类（本脚本的核心设计）
 * ============================================================================
 * 用户要求「无法确认是否属于权限断言的条目单独标注」。所以不搞二元判定，
 * 而是三档，且**可提取的才进 ASSERT，可疑的进 UNSURE，绝不静默丢弃**：
 *
 *   ASSERT  高置信度：行内同时出现「权限主体」+「确定性动作/结果」，且不在排除语境
 *   UNSURE  无法确认：命中部分特征但缺证据，或处在历史/待办/示例等可疑语境
 *   EXCLUDED 明确不是断言，但**仍要列出**并说明理由（只列统计 + 样本）
 *
 * 【为什么 EXCLUDED 也要记录】
 * 只报 ASSERT 的话，运维无法区分「扫描过了发现没有」和「根本没扫到」。
 * 本项目的既有教训：静默跳过会让「做了」和「没做」看起来一样。
 *
 * ============================================================================
 * 三、已识别的 5 类误判陷阱（每一类都有对应的处理）
 * ============================================================================
 * ① 行号伪命中：`shared/engine.js:4033` 含子串 "403"，但不是 HTTP 403。
 *    → 先把 `xxx.js:数字` 抹掉再匹配状态码。
 *
 * ② 代码块内的示例：```js 里贴的示例请求/响应含 403，那是**样例**不是**断言**。
 *    → 跟踪 fenced code block 状态，块内一律降到 UNSURE（不直接断言，但不丢）。
 *
 * ③ 历史/已更正的旧结论：文档里常有「曾写 X，实测 Y」「已作废」。
 *    旧结论是**错误的**，不能当断言。→ 语境含历史词则降 UNSURE 并标注。
 *
 * ④ 状态码出现在 URL/版本号里：如 /api/v2、v403。
 *    → 状态码必须前后有边界（非字母数字、非 . / :）。
 *
 * ⑤ 表格里的「角色」列：一行可能列 5 个角色却只断言其中 1 个，
 *    机械拆分会造出假断言。→ 不做角色拆解，只原样引用整行。
 *
 * ============================================================================
 * 四、诚实边界（本脚本不假装能做的事）
 * ============================================================================
 * · **不做语义理解**。判据是词形与共现，不是读懂句子。所以必然有误报/漏报。
 *   本脚本的定位是「把候选摊开给人看」，不是「给出权威结论」。
 * · **不判定断言真假**。只提取，不核对。
 * · **不去重合并**。同一结论可能在多份文档出现（如「仅业主可作废」）。
 *   去重要判断"是不是同一件事"，那是语义问题；本脚本按位置逐条列出。
 * · 一个表格行里含多个断言时，按**一行一条**记，不拆分。
 *
 * ============================================================================
 * 五、退出码（沿用项目约定）
 * ============================================================================
 *   0  正常提取完成（**不代表断言都对**，只代表脚本跑通了）
 *   2  脚本自身失败（docs 目录不存在等）
 * 本脚本不返回 1 —— 它没有"断言不符"这个概念，返回 1 会被误解成权限有问题。
 *
 * 用法：
 *   node scripts/extract_acl_claims_20261211.mjs              # 人读清单
 *   node scripts/extract_acl_claims_20261211.mjs --json       # JSON（供其它脚本消费）
 *   node scripts/extract_acl_claims_20261211.mjs --stats      # 只看各档统计
 *   node scripts/extract_acl_claims_20261211.mjs --unsure     # 只看无法确认的
 *   node scripts/extract_acl_claims_20261211.mjs --file=关键字  # 只看某份文档
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DOCS_DIR = path.join(ROOT, 'docs');

const EXIT_OK = 0;
const EXIT_UNEXPECTED = 2;

/* ==========================================================================
 * 一、判据词表
 *
 * 全部具名导出，便于单测逐条核对「为什么这一条算/不算」。
 * 改词表等于改判据口径，必须同步改 tests/test_extract_acl_claims_20261211.mjs。
 * ======================================================================== */

/**
 * 权限主体：出现这些词，说明句子在讲「谁」。
 * 注意 ROLE_TOKEN_RE 单独处理角色英文名（ADMIN / AI_BUDGET 等），不走这里。
 */
export const SUBJECT_WORDS = [
  '角色', '业主', '设计', '监理', '供应商', '施工', '劳务', '项管', '项目管理',
  '管理员', '预算员', '资料员', '成员', '席位', '本人', '他人',
  'ADMIN', 'OWNER', 'DESIGN', 'SUPERVISOR', 'SUPPLIER', 'CONTRACTOR',
  'PROJECT_ADMIN', 'AI_BUDGET', 'AI_DOC',
];

/**
 * 明确的排他性断定句式 —— 有这些才算「可判真假的断言」。
 *
 * 【为什么单独抽出这一组】
 * 第一版把 RESULT_WORDS 里任意一个词（含"权限"“允许”）都算作断言信号，
 * 结果 1036 条 ASSERT 里有 642 条（62%）只有结果词、没有状态码也没有 errCode。
 * 抽样后发现大量是**说明性文字**：
 *   「本次改动 | 打通的档案写权限链路」     ← 在描述做了什么，不是断言
 *   「为什么「写 ⊆ 读」的前置条件已满足」   ← 在解释设计原因，不是断言
 * 这些不能被验证，放进 ASSERT 只会稀释清单。
 *
 * 所以：只有**句法上带排他/否定的断定句**才算可验证断言。它们都有明确主语与结论，
 * 任何人都能拿代码或实测去核对真假。
 */
/**
 * 宽泛的权限词 —— **弱信号**，只用于「这行是不是和权限有关」的初筛。
 *
 * 与 ASSERTIVE_PATTERNS 的区别：
 *   RESULT_WORDS      出现了说明"话题涉及权限"，但可能只是在解释设计、描述改动
 *   ASSERTIVE_PATTERNS 出现了说明"这行在下一个可判真假的断定"
 * 只有后者能进 ASSERT，前者最多进 UNSURE。这个区分是第二版判据的核心。
 */
export const RESULT_WORDS = [
  '无权', '无权限', '不得', '不可', '不能', '禁止', '拒绝',
  '仅', '只能', '只可', '均可', '都可', '放行', '允许', '可访问', '可读', '可写',
  '权限', '白名单', '准入', '越权', '隔离', '豁免',
];

export const ASSERTIVE_PATTERNS = [
  /仅\s*[^，。；|]{1,24}?\s*(?:可|能|允许|可见|可访问|可读写)/,   // 仅 X 可…
  // 「仅 ADMIN」「只 ADMIN」这类**没有动词**的排他表述。
  // 实测踩到：「| 写 acceptance | 仅 ADMIN（D-03 红线）|」——
  // 它没有"可/能"，但"仅 ADMIN"本身就完整表达了排他，是明确可验证的断言。
  // 要求 `仅/只` 后面紧跟一个角色标识，避免把"仅此一次"这类误收。
  /(?:仅|只)\s*(?:是)?\s*(?:ADMIN|OWNER|DESIGN|SUPERVISOR|SUPPLIER|CONTRACTOR|PROJECT_ADMIN|AI_BUDGET|AI_DOC|业主|设计|监理|供应商|施工|劳务|项管|管理员|预算员|资料员)/,
  // 「只有 X 个 / 只有 11 项」是**数量**，不是权限。
  // 所以这里要求「只有」后面跟的是角色或动作，不能是纯数字+量词。
  /只\s*(?:能|可)\s*(?!\d)/,                                       // 只能/只可（后面不是数字）
  /[^，。；]{1,20}?\s*(?:无权|无权限|不得|禁止|不能访问|不可访问)/, // X 无权…
  /(?:明确)?(?:排除|不在)[^，。；|]{0,20}?(?:其中|白名单|名单)/,    // 明确排除 X
  /(?:白名单|准入)[^，。；|]{0,10}?(?:为|是|含|包括)/,              // 白名单为…
];


/** HTTP 状态码与 errCode —— 最强的断言信号（明确到"具体返回什么"） */
export const STATUS_RE = /\b(401|403|404|409|410|422|423)\b/;
export const ERRCODE_RE = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:FORBIDDEN|DENIED|REQUIRED|SCOPE|LOCKED|SUSPENDED|OUT_OF_SCOPE))\b/;

/** 角色英文标识（全大写 + 下划线），用于识别"主体" */
export const ROLE_TOKEN_RE = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)\b/;

/**
 * 排除语境：出现这些词说明该行在讲历史/待办/示例，不是当前有效断言。
 * 命中则降为 UNSURE 并说明理由 —— 不直接丢，因为有些历史句本身就是
 * 「旧结论 → 实测纠正」，恰恰是最有价值的信息。
 */
export const HISTORICAL_WORDS = ['已更正', '已作废', '过时', '曾写', '原为', '旧版', '此前误', '不要判', '已废弃', '已撤销'];
export const PENDING_WORDS = ['待办', 'TODO', '未实现', '尚未实现', '计划中', '下一步'];

/**
 * 解释性 / 边界说明语境 —— 这类句子虽然提到状态码，但**不在下断言**。
 *
 * 实测踩到的两条典型：
 *   「**为什么不是 423**：本项目 423 专用于 ACCOUNT_LOCKED」  ← 在解释编号分配
 *   「这属于 v1 旧体系，与本节职责无关；需单独评估」          ← 在划范围
 * 它们若混进 ASSERT，会让人去核对一个不存在的断言。
 */
export const EXPLANATORY_WORDS = [
  '为什么不是', '为什么不', '为何不是', '与本节', '无关', '需单独评估',
  '属于 v1', '旧体系', '不在本节', '详见', '参见', '本章不',
];

/**
 * 范围 / 统计语境 —— 「仅 X」在这里讲的是**适用范围或统计结论**，不是**权限**。
 *
 * 实测踩到的两条：
 *   「| 要逐条勾选执行 | **XLSX**（仅供应商结算变更清单）|」 ← 讲这份表格覆盖谁，不是谁有权限
 *   「窗口、席位、档位…——**一个端点都没有**」               ← 统计结论，不是权限断言
 * 它们会让「仅」这个字被误当成排他断言。
 *
 * 判据：句子里出现「清单 / 表格 / 文件 / 字段 / 数据 / 端点 / 数量」这类**对象本身**
 * 的词，且没有「可 / 能 / 访问 / 操作」这类**动作**词时，视为范围语境。
 */
export const SCOPE_WORDS = ['清单', '表格', '文件', '字段', '数据', '端点数量', '一个端点都没有', '共 ', '合计'];

/** 端点形态：/api/... 出现说明能定位到具体接口 */
export const ENDPOINT_RE = /\/api\/[A-Za-z0-9_{}\-\/]*[A-Za-z0-9_}]/;

/* ==========================================================================
 * 二、单行分析
 * ======================================================================== */

/**
 * 抹掉「文件名:行号」这类子串，避免其中的 403 被当成 HTTP 状态码。
 *
 * 实测本仓库有 63 处 `shared/engine.js:4033` 这类引用，不处理会产生 63 条假断言。
 * 同时抹掉 URL 里的 v2/v403，以及纯数字版本号。
 *
 * @param {string} line 原始行
 * @returns {string} 抹掉行号与版本号后的行（长度可能变化，只用于匹配）
 */
export function stripFalseStatus(line) {
  return String(line)
    // xxx.js:4033 / xxx.mjs:123 / xxx.py:45
    .replace(/[A-Za-z0-9_\-./]+\.(?:js|mjs|cjs|py|json|md|ts):\d+/g, '〈文件行号〉')
    // URL 里的 /v2 /v403，避免 v 后面的数字被当状态码
    .replace(/\/v(\d{1,4})\b/g, '/v〈版本〉')
    // 单独出现的版本号形态 v403 / V403
    .replace(/\bv(\d{1,4})\b/gi, 'v〈版本〉')
    // 纯数字的年份/编号（2026-12-11、#4033）
    .replace(/#\d+/g, '〈编号〉');
}

/**
 * 判断一行属于哪一档。
 *
 * 判定顺序是刻意的：先看是不是"明确的断言信号"（状态码/errCode），
 * 再看"主体+结果共现"，最后才交给排除语境。这样「403 出现在待办段」这种
 * 情况会落到 UNSURE 而不是被直接丢掉。
 *
 * @param {string} rawLine 原始行
 * @param {{inCodeBlock: boolean}} ctx 行级上下文
 * @returns {{tier: 'ASSERT'|'UNSURE'|'EXCLUDED', reasons: string[], evidence: object}}
 */
export function classifyLine(rawLine, ctx) {
  const reasons = [];
  const cleaned = stripFalseStatus(rawLine);

  const hasStatus = STATUS_RE.test(cleaned);
  const errCodeMatch = cleaned.match(ERRCODE_RE);
  const hasErrCode = !!errCodeMatch;
  const hasEndpoint = ENDPOINT_RE.test(cleaned);
  const hasResult = RESULT_WORDS.some((w) => cleaned.includes(w));
  const assertiveHit = ASSERTIVE_PATTERNS
    .map((re) => ({ re: String(re), m: cleaned.match(re) }))
    .filter((x) => x.m);
  const hasAssertive = assertiveHit.length > 0;
  const subjects = SUBJECT_WORDS.filter((w) => cleaned.includes(w));
  const roleTokens = [...new Set(
    (cleaned.match(new RegExp(ROLE_TOKEN_RE.source, 'g')) || [])
      .filter((t) => /^(ADMIN|OWNER|DESIGN|SUPERVISOR|SUPPLIER|CONTRACTOR|PROJECT_ADMIN|AI_BUDGET|AI_DOC)$/.test(t)),
  )];
  const hasSubject = subjects.length > 0 || roleTokens.length > 0;

  const evidence = {
    hasStatus, hasErrCode, hasEndpoint, hasResult, hasAssertive,
    assertiveText: hasAssertive ? assertiveHit[0].m[0] : null,
    subjects, roleTokens,
    errCode: hasErrCode ? errCodeMatch[1] : null,
    status: hasStatus ? (cleaned.match(STATUS_RE) || [])[1] || null : null,
  };

  // ── 明确排除：空行、纯分隔线、标题行
  if (!cleaned.trim()) return { tier: 'EXCLUDED', reasons: ['空行'], evidence };
  if (/^\s*[-*_=|]{3,}\s*$/.test(cleaned)) return { tier: 'EXCLUDED', reasons: ['表格/分隔线'], evidence };
  if (/^\s*#{1,6}\s/.test(cleaned) && !hasStatus && !hasErrCode) {
    return { tier: 'EXCLUDED', reasons: ['标题行且无状态码/errCode'], evidence };
  }

  // ── 代码块内：样例请求 / 样例响应，不能当断言
  //
  // 【为什么不是一律 UNSURE】第一版把代码块内所有行都塞进 UNSURE，
  // 结果 UNSURE 有 4033 条来自代码块（占总 UNSURE 的 65%），绝大多数是
  // 普通的 import 语句、curl 命令、JSON 片段 —— 与权限毫无关系。
  // 那让"存疑清单"失去可用性：没人会去人工翻 4000 条。
  //
  // 现在分两种：
  //   · 块内有状态码/errCode/端点 → 可能是"示例响应里的权限结论"，值得人看 → UNSURE
  //   · 块内什么都没有            → 明确排除，只进统计
  if (ctx.inCodeBlock) {
    // 【先排除"代码行"本身】curl / fetch / http 方法声明这类是**怎么发请求**的
    // 说明，即便含 /api/ 路径也不是在断言权限。
    // 实测踩到：`curl -X POST http://.../api/v2/budget/books -d '{}'`
    // 因为含 /api/ 被判 UNSURE，但它是命令，不是断言。
    // 【注意不要把"请求示例"也排除掉】`POST /api/v2/xxx/estimate` 这种
    // 「方法 + 路径」是接口示例，可能暗示该接口的权限行为，值得人看 → 留 UNSURE。
    // 只排除带 shell/语言语法的真正代码行。
    const isCodeLike = /^\s*(?:curl|wget)\b/i.test(rawLine)
      || /^\s*(?:import|const|let|var|function|return|await|export)\b/.test(rawLine)
      || /^\s*[\w$.]+\s*=\s*/.test(rawLine)
      || /Authorization:|Content-Type:/.test(rawLine);
    // 端点也是有效信号：`POST /api/v2/xxx/estimate` 这类接口示例值得人看。
    // 但它只在**不是代码行**时才成立（curl 命令里也有 /api/，那不是断言）。
    const looksRelevant = hasStatus || hasErrCode || hasAssertive || (hasEndpoint && !isCodeLike);
    if (!looksRelevant) {
      return {
        tier: 'EXCLUDED',
        reasons: [isCodeLike
          ? '代码块内的代码/命令行（不构成权限断言）'
          : '代码块内的普通内容（无状态码/errCode/断定句）'],
        evidence,
      };
    }
    reasons.push('位于代码块内（可能是示例请求/响应，非断言）');
    if (hasStatus || hasErrCode) reasons.push('含状态码/errCode，但需人工确认是否为示例');
    return { tier: 'UNSURE', reasons, evidence };
  }

  // ── 排除语境：历史 / 待办 / 解释性
  const hist = HISTORICAL_WORDS.filter((w) => cleaned.includes(w));
  const pend = PENDING_WORDS.filter((w) => cleaned.includes(w));
  const expl = EXPLANATORY_WORDS.filter((w) => cleaned.includes(w));

  // ── 【范围语境】「仅 X」讲的是覆盖范围而不是权限，不能算断言
  //    典型：「（仅供应商结算变更清单）」——讲这份表格覆盖谁，不是谁能操作
  //    判据：有范围对象词，且**没有**权限动作词
  const scopeHit = SCOPE_WORDS.filter((w) => cleaned.includes(w));
  const hasActionWord = /(?:可|能|允许|无权|不得|禁止|访问|操作|写入|读取|查看|签署|审|删)/.test(cleaned);
  // 「只有 N 个 / 仅 N 项」是数量统计，无论有没有动作词都不算权限断言
  const isCountPhrase = /(?:仅|只)\s*有?\s*\d+\s*(?:个|项|条|处|类|格|种)/.test(cleaned);
  if ((scopeHit.length && !hasActionWord && !hasStatus && !hasErrCode) || (isCountPhrase && !hasStatus && !hasErrCode)) {
    return {
      tier: 'EXCLUDED',
      reasons: [isCountPhrase
        ? '数量统计语境（「只有 N 个/项」），讲规模而非权限'
        : `范围/统计语境（含「${scopeHit[0]}」但无权限动作词），讲覆盖范围而非权限`],
      evidence,
    };
  }
  // ── 无任何权限特征 → 明确排除（列出理由，不做断言）
  if (!hasStatus && !hasErrCode && !hasResult && !hasAssertive) {
    return { tier: 'EXCLUDED', reasons: ['无状态码/errCode/权限词'], evidence };
  }

  // ── 【核心收紧】能构成 ASSERT 的三种证据，至少要有一种：
  //      ① 具体状态码  ② 具体 errCode  ③ 明确的排他/否定断定句式
  //    「只有 权限/允许 这类泛词」不构成证据 —— 它无法被验证。
  const hasVerifiable = hasStatus || hasErrCode || hasAssertive;

  if (!hasVerifiable) {
    // 【为什么归 EXCLUDED 而不是 UNSURE】
    // 第一版归 UNSURE，产生 1626 条。抽样看这批内容基本都是：
    //   「权限判据：见下表」「检查权限」「权限相关代码在 xxx」
    // 它们是**关于权限的叙述**，不是**关于权限的断言**，没有真假可判。
    // 放进 UNSURE 只会淹没有价值的那几条（历史更正、示例响应等）。
    // 但仍记录理由并计数，保证"没漏扫"这件事可查 —— 见输出第三节的统计。
    return {
      tier: 'EXCLUDED',
      reasons: ['只有泛权限词，不构成可验证断言（无状态码/errCode/排他断定句）'],
      evidence,
    };
  }

  // ── 有可验证证据但缺主体 → 不知道在说"谁"，仍是 UNSURE
  //    （errCode/状态码本身隐含了"这是权限结果"，但若整行没有任何角色/席位词，
  //      很可能是在讲某个非权限的 404/409，需人工确认）
  if (!hasSubject && !hasErrCode) {
    reasons.push('有状态码但未指明主体（角色/席位/成员），可能是非权限类的错误码说明');
    return { tier: 'UNSURE', reasons, evidence };
  }

  // ── 到这里：有可验证证据 + 有主体，具备构成断言的全部条件
  if (hist.length) {
    reasons.push(`含历史/更正语（${hist.join('、')}），可能是已被否定的旧结论`);
    return { tier: 'UNSURE', reasons, evidence };
  }
  if (pend.length) {
    reasons.push(`含待办语（${pend.join('、')}），属计划而非现状`);
    return { tier: 'UNSURE', reasons, evidence };
  }
  if (expl.length) {
    reasons.push(`含解释/边界说明语（${expl.join('、')}），是在解释或划范围，不是下断言`);
    return { tier: 'UNSURE', reasons, evidence };
  }

  // ── 表格行但角色列含多个角色：不拆分，标注可能含多条
  if (/^\s*\|/.test(cleaned) && roleTokens.length > 1) {
    reasons.push(`表格行含 ${roleTokens.length} 个角色，可能对应多条断言（未拆分）`);
  }

  return { tier: 'ASSERT', reasons, evidence };
}

/* ==========================================================================
 * 三、整篇扫描
 * ======================================================================== */

/**
 * 扫描一份 markdown 文件的所有行。
 *
 * @param {string} absPath 文件绝对路径
 * @param {string} relPath 用于报告展示的相对路径
 * @returns {{file: string, lines: Array}}
 */
export function scanFile(absPath, relPath) {
  const text = fs.readFileSync(absPath, 'utf8');
  const rawLines = text.split(/\r?\n/);
  const out = [];
  let inCodeBlock = false;
  let fenceLang = '';

  rawLines.forEach((line, idx) => {
    // fenced code block 状态机：``` 或 ~~~ 成对出现
    const fence = line.match(/^\s*(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)/);
    if (fence) {
      if (!inCodeBlock) {
        inCodeBlock = true;
        fenceLang = fence[2] || '';
      } else {
        inCodeBlock = false;
        fenceLang = '';
      }
      // 围栏行本身不作为候选
      out.push({
        file: relPath, line: idx + 1, text: line.trimEnd(),
        tier: 'EXCLUDED', reasons: ['代码块围栏标记'], evidence: {},
      });
      return;
    }

    const { tier, reasons, evidence } = classifyLine(line, { inCodeBlock });
    out.push({
      file: relPath,
      line: idx + 1,
      text: line.trimEnd(),
      tier,
      reasons,
      evidence,
      ...(inCodeBlock ? { inCodeBlock: true, fenceLang } : {}),
    });
  });

  return { file: relPath, lines: out };
}

/* ==========================================================================
 * 四、主流程
 * ======================================================================== */

function main(argv) {
  const wantJson = argv.includes('--json');
  const statsOnly = argv.includes('--stats');
  const unsureOnly = argv.includes('--unsure');
  const fileFilter = (argv.find((a) => a.startsWith('--file=')) || '').replace('--file=', '');

  if (!fs.existsSync(DOCS_DIR)) {
    console.error(`[acl-extract] 找不到 docs 目录：${DOCS_DIR}`);
    process.exit(EXIT_UNEXPECTED);
  }

  let files = fs.readdirSync(DOCS_DIR).filter((f) => f.endsWith('.md')).sort();
  if (fileFilter) files = files.filter((f) => f.includes(fileFilter));
  if (files.length === 0) {
    console.error(`[acl-extract] 没有匹配的文档（--file=${fileFilter}）`);
    process.exit(EXIT_UNEXPECTED);
  }

  const all = [];
  for (const f of files) {
    try {
      all.push(...scanFile(path.join(DOCS_DIR, f), `docs/${f}`).lines);
    } catch (e) {
      console.error(`[acl-extract] 读取失败 ${f}：${e && e.message ? e.message : e}`);
    }
  }

  const asserts = all.filter((x) => x.tier === 'ASSERT');
  const unsure = all.filter((x) => x.tier === 'UNSURE');
  const excluded = all.filter((x) => x.tier === 'EXCLUDED');

  if (wantJson) {
    console.log(JSON.stringify({
      generatedAt: new Date().toISOString(),
      docCount: files.length,
      totals: { ASSERT: asserts.length, UNSURE: unsure.length, EXCLUDED: excluded.length, LINES: all.length },
      ASSERT: asserts.map(pickForJson),
      UNSURE: unsure.map(pickForJson),
      EXCLUDED_sample: excluded.slice(0, 50).map(pickForJson),
    }, null, 2));
    return;
  }

  if (statsOnly) {
    console.log(renderStats(files.length, all, asserts, unsure, excluded));
    return;
  }

  console.log('权限断言提取清单（M-1 交付物 1 · 自动提取）');
  console.log('='.repeat(78));
  console.log(`扫描 docs/*.md ${files.length} 份 · 共 ${all.length} 行`);
  console.log(`  ASSERT（高置信度断言）  ${String(asserts.length).padStart(5)} 条`);
  console.log(`  UNSURE（无法确认）      ${String(unsure.length).padStart(5)} 条`);
  console.log(`  EXCLUDED（明确排除）    ${String(excluded.length).padStart(5)} 条`);
  console.log('');
  console.log('说明：本清单只做**提取**，不判定断言真假。ASSERT ≠ 断言正确，');
  console.log('      只表示该行具备「权限主体 + 确定性结果」两个特征。');
  console.log('');

  if (!unsureOnly) {
    console.log('─'.repeat(78));
    console.log(`一、ASSERT · 高置信度权限断言（${asserts.length} 条，按文件分组）`);
    console.log('─'.repeat(78));
    for (const group of groupByFile(asserts)) {
      console.log(`\n▌ ${group.file}（${group.items.length} 条）`);
      for (const it of group.items) {
        const tag = [it.evidence.status ? `HTTP ${it.evidence.status}` : '', it.evidence.errCode || '']
          .filter(Boolean).join(' ');
        console.log(`  L${String(it.line).padEnd(5)} ${tag ? `[${tag}] ` : ''}${truncate(it.text, 110)}`);
        if (it.reasons.length) console.log(`         ↳ ${it.reasons.join('；')}`);
      }
    }
  }

  console.log('\n' + '─'.repeat(78));
  console.log(`二、UNSURE · 无法确认是否属于权限断言（${unsure.length} 条，需人工判断）`);
  console.log('─'.repeat(78));
  if (unsure.length === 0) {
    console.log('  （无）');
  } else {
    for (const group of groupByFile(unsure)) {
      console.log(`\n▌ ${group.file}（${group.items.length} 条）`);
      for (const it of group.items) {
        console.log(`  L${String(it.line).padEnd(5)} ${truncate(it.text, 110)}`);
        console.log(`         ↳ 存疑原因：${it.reasons.join('；')}`);
      }
    }
  }

  console.log('\n' + '─'.repeat(78));
  console.log(`三、EXCLUDED · 明确排除（${excluded.length} 条，只给统计与归类）`);
  console.log('─'.repeat(78));
  const exclByReason = new Map();
  for (const e of excluded) {
    const key = e.reasons[0] || '(无理由)';
    exclByReason.set(key, (exclByReason.get(key) || 0) + 1);
  }
  for (const [k, v] of [...exclByReason.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(v).padStart(5)} 条  ${k}`);
  }

  console.log('\n' + '='.repeat(78));
  console.log(`[acl-extract] 提取 ${asserts.length} 条断言 / ${unsure.length} 条存疑 / ${excluded.length} 条排除`);
  console.log('='.repeat(78));
}

function pickForJson(x) {
  return {
    file: x.file, line: x.line, tier: x.tier,
    text: x.text.trim().slice(0, 400),
    status: x.evidence?.status || null,
    errCode: x.evidence?.errCode || null,
    roles: x.evidence?.roleTokens || [],
    reasons: x.reasons,
    inCodeBlock: !!x.inCodeBlock,
  };
}

function groupByFile(items) {
  const m = new Map();
  for (const it of items) {
    if (!m.has(it.file)) m.set(it.file, []);
    m.get(it.file).push(it);
  }
  return [...m.entries()].map(([file, list]) => ({ file, items: list }));
}

function truncate(s, n) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

function renderStats(docCount, all, asserts, unsure, excluded) {
  const lines = [];
  lines.push(`扫描 ${docCount} 份文档 / ${all.length} 行`);
  lines.push(`ASSERT   ${asserts.length}`);
  lines.push(`UNSURE   ${unsure.length}`);
  lines.push(`EXCLUDED ${excluded.length}`);
  const byStatus = {};
  const byCode = {};
  for (const a of asserts) {
    if (a.evidence?.status) byStatus[a.evidence.status] = (byStatus[a.evidence.status] || 0) + 1;
    if (a.evidence?.errCode) byCode[a.evidence.errCode] = (byCode[a.evidence.errCode] || 0) + 1;
  }
  lines.push('');
  lines.push('ASSERT 里的状态码分布：' + JSON.stringify(byStatus));
  lines.push('ASSERT 里的 errCode 分布：' + JSON.stringify(byCode));
  return lines.join('\n');
}

/* 只在直接执行时跑 main，被 import 时只导出函数（便于单测） */
const isDirectRun = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error('[acl-extract] 脚本异常：' + (e && e.stack ? e.stack : e));
    process.exit(EXIT_UNEXPECTED);
  }
}

export { main };
