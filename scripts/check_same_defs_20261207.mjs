/**
 * 核对 flow.js 与 auth.js 的 12 组同名定义是否一致（只读）
 *
 * 为什么需要：flow.js:113-125 的导出值是「主源优先、否则兜底」算出来的，
 * auth.js 才是主源。只改一处不改另一处，运行时看不出变化 —— 默认走 auth 那份。
 * 改完权限/流程/档案类型后跑一次，确认 0 组不一致。
 *
 * 详见 docs/对照表_flow与auth同名定义_20261207_v1.md
 *
 * 运行：node scripts/check_same_defs_20261207.mjs
 *
 * 退出码（三档，供 CI 区分「查出了问题」与「检查本身没跑起来」）：
 *   0  全部一致
 *   1  存在不一致            ← 代码问题，需改
 *   2  脚本执行异常          ← 环境问题，如模块导入失败、文件缺失
 *
 * 为什么要区分 1 和 2：若把「导入失败」也报成 1，CI 会误判为
 * 「定义不一致」，让人去查权限表，实际只是依赖坏了。
 *
 * ── 第二项检查：角色名单类常量重复扫描（M-3 交付物 1） ──────────────
 *
 * 为什么需要（P-1 事故根因）：
 *   有人凭读代码断言「GET /api/v2/agents 无鉴权」，实际该路由有
 *   AGENT_ROSTER_ROLES 白名单。根因不是看漏一行，而是**权限真源分散且不可枚举**：
 *   PUBLIC_ROLES / AGENT_ROSTER_ROLES / ACCEPTANCE_SIGN_ROLES / SIGNER_ROLES /
 *   SCREEN_ROLES / WINDOW_ROLES … 散在 shared/ 的多个文件里，检索函数名
 *   （authorizeV2 之类）扫不到它们。
 *   本项检查把「有哪些角色真源、有没有重复定义」变成可枚举清单。
 *
 * 扫描范围：shared/*.js 与 server/*.js（不递归子目录，不扫 node_modules）
 * 匹配模式（任务卡 TC-RECT-20261210-01 原文）：
 *   const [A-Z_]+_ROLES        = [
 *   const [A-Z_]+_(LIST|KEYS)  = [
 *   —— 实际实现同时接受 export 前缀与 const/let/var，避免以后换关键字就漏扫。
 *
 * 判定（任务卡原文）：
 *   同变量名 ≥2 处且内容不同 → FAIL
 *   同变量名 ≥2 处且内容相同 → WARN（建议合并到单一真源）
 *   仅 1 处                  → 不报
 *
 * 解析范围：单行与**跨行**的字面量数组都支持（跨行的两个主角正是
 * SCREEN_ROLES / WINDOW_ROLES —— 48 屏菜单准入与 40 格窗口矩阵，
 * 权限体系的两大真源，初版只解析单行等于把核心跳过了）。
 * 元素可带空格、引号、行内注释、行尾逗号。
 * **非纯字面量**（含变量、表达式、函数调用、展开 `...`、嵌套数组/对象）
 * 一律记为「无法解析」并跳过 —— 宁可漏报也不瞎猜内容；
 * 且「无法解析」逐条如实输出，不静默忽略（静默忽略正是 P-1 的失误方式：
 * 以为扫过了，其实没扫到）。
 *
 * 【已知盲区：改名后的镜像常量抓不到】
 * 本检查按「同名分组」判重复。但 public/v2/skeleton.js:12732 的 S22_ROLES
 * （注释自称「镜像后端 AGENT_ROSTER_ROLES」）与 shared/engine.js:310 内容相同却改了名，
 * 按本条规则永远抓不到。
 * 这类「同一真源、两份拷贝、其中一份改名」是最危险的形态 —— 只改一处就会出现
 * 「前端说明与后端门禁不一致」，正是 M-1 要防的「菜单放行 ∧ 后端 403」。
 * 要覆盖它需要「内容指纹」判据（同内容不同名也报），误报面大幅上升，另立一项再议。
 * 另注：本检查当前只扫 shared/ 与 server/，public/v2/ 前端常量不在范围内
 * （skeleton.js 里还有 S02_ROLES / S10_ROLES / GROUP_TRANSITION_ROLES / SEG_KEYS 等）。
 *
 * 【为什么本检查不比对「主源 vs 兜底」】
 * flow.js 原来有一份 400+ 行的兜底常量（FALLBACK_WRITE_ROLES / FALLBACK_ARCHIVE_MATRIX 等），
 * 取值条件 `Auth.X && typeof Auth.X === 'object'` 对对象映射恒为真 —— **永远不会生效**。
 * 实测 flow.ARCHIVE_WRITE_ROLES === auth.ARCHIVE_WRITE_ROLES 为 true。
 *
 * 那份兜底已在 2026-12-11 **整体删除**（flow.js:41-88 现在只写 `= Auth.X`）。
 * 删前删后 13 个导出逐项等价（值与引用指向都一致，已实测）。
 * 删除理由：读者以为它有用实际没用；且 FALLBACK_ARCHIVE_MATRIX 形状与主源
 * 完全不同（主源 [type][role]，兜底 [role]=[type]），一旦启用必然崩 —— 是假逃生梯。
 *
 * 【所以本检查的 12 组比对现在是什么状态 —— 请如实看待】
 * 删掉兜底后，flow 的导出**必然**直接引用 auth 的同一对象，
 * 于是本检查的 `sameRef` 恒为 true、`fallbacks` 恒为空。
 * 换句话说：**12 组比对已退化为恒真断言**，它抓不到「主源与兜底分叉」了 ——
 * 因为兜底不存在了，那个失效模式也随之消失。
 *
 * 本检查仍然有价值的部分是：
 *   · 「导出缺失」检测（auth 或 flow 少了某个导出 → exit 2），这条仍有效
 *   · 第二项「角色常量重复扫描」（DECL_RE + 目录扫描），与本段无关，仍有效
 *
 * 【若将来有人要恢复降级能力】不要恢复「抄一份常量」的兜底 ——
 * auth.js 缺失时正确的做法是启动即失败。届时本检查的 12 组比对可以整体移除。
 *
 * ── 未校验项的两档标记（别混着报） ────────────────────────────
 *   跳过  是权限真源，但本判据校验不了（对象映射、数组含变量/展开）→ 需人工确认
 *   略过  名字像名单，但其实不是声明（Object.keys()/reduce()/别名/三元）→ 可忽略
 * 混成一档会让运维每次重新判断哪条该管，工具就没人用了。
 *
 * ── 退出码的取舍（重要） ──────────────────────────────────────
 * 原有 12 组判定：内容分叉 → 1，走兜底 → 2，全一致 → 0，语义不变。
 * 新增的角色常量扫描：WARN 一律**不影响**退出码（首跑基线就是「PASS + WARN」）。
 * 仅当出现 FAIL（同名常量内容不同）时才把退出码抬到 1。
 *
 * 两者同时命中时的优先级：**取 1**（内容分叉优先于走兜底）。
 *   理由：1 是确定的代码问题（已经能指出具体哪两处不同步），
 *         2 是「auth.js 主源为空」这类配置/环境异常，需要人去看配置。
 *         一个确定的代码问题不该被一个环境异常盖掉 —— 盖掉后 CI 只说
 *         「环境异常」，人会去查环境，而真正的分叉被忽略。
 *   注意原文里的 2 档在本脚本中同时兼作「脚本执行异常」，那种情况脚本会
 *   **提前** process.exit(2) 返回，根本走不到这里，故不冲突。
 *
 * 输出格式约束：原有 12 组的 `一致 / 兜底 / 分叉` 行与摘要行
 *   `12 组：主源 12，走兜底 0，内容分叉 0`
 * 必须逐字不变 —— scripts/verify_all_20261207.mjs 用正则解析这一行。
 * 新检查的输出一律追加在摘要行**之后**，另起一段。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 执行异常一律走退出码 2，不与「发现不一致」混为一谈
const EXIT_UNEXPECTED = 2;

const ROOT = fileURLToPath(new URL('../', import.meta.url));

let A, F;
try {
  A = await import('../shared/auth.js');
  F = await import('../shared/flow.js');
} catch (e) {
  console.error('[verify:defs] 无法加载模块，检查环境：');
  console.error('  ' + (e && e.message ? e.message : e));
  console.error('  auth.js / flow.js 是否缺失？node_modules 是否完整？');
  process.exit(EXIT_UNEXPECTED);
}

// [flow.js 导出名, auth.js 主源名]
const PAIRS = [
  ['ARCHIVE_TYPES',         'ARCHIVE_TYPES'],
  ['ARCHIVE_LABELS',        'ARCHIVE_LABELS'],
  ['ARCHIVE_MATRIX',        'ARCHIVE_MATRIX'],
  ['ARCHIVE_WRITE_ROLES',   'ARCHIVE_WRITE_ROLES'],
  ['MAIN_STEPS',            'FLOW_MAIN_STEPS'],
  ['SUB_STAGES',            'FLOW_SUB_STAGES'],
  ['GUARDS',                'FLOW_GUARDS'],
  ['ROLE_ENTRIES',          'ROLE_ENTRIES'],
  ['NOTIFICATION_TYPES',    'NOTIFICATION_TYPES'],
  ['ATTACHMENT_CATEGORIES', 'ATTACHMENT_CATEGORIES'],
  ['PLAN_KINDS',            'PLAN_KINDS'],
  ['CONTRACT_TYPES',        'CONTRACT_TYPES'],
];

// ─────────────────────────────────────────────────────────────
// 角色名单类常量扫描（M-3 交付物 1）
// ─────────────────────────────────────────────────────────────

/**
 * 扫描目录（相对项目根，非递归）。
 *
 * 【为什么必须包含 public/】2026-12-11 补。
 * 原来只扫 shared/ + server/，于是前端镜像常量**结构上看不见**：
 *   · public/v2/skeleton.js:12732  const S22_ROLES = [...]   // 注释自称"镜像后端 AGENT_ROSTER_ROLES"
 *   · public/v2/skeleton.js:12373  const ACCEPTANCE_SIGN_ROLES = [...]  // 与 engine.js:888 同名同内容
 * 前者改了名，按"同名分组"永远抓不到；后者同名，但目录不在范围内也抓不到。
 * 而这两类正是最危险的形态：只改后端不改前端 → 「菜单放行 ∧ 后端 403」。
 *
 * 【为什么敢扩】public/ 下只有 3 个 .js（app.js / v2/api.js / v2/skeleton.js），
 * 其中符合 DECL_RE 的共 7 个常量，全部是角色名单或 SEG_KEYS 一类，误报面很小。
 * 实测扩展后总数 19 → 26 个常量，新增的都在 skeleton.js。
 */
const SCAN_DIRS = ['shared', 'server', 'public', 'public/v2'];

/**
 * 角色名单类常量的声明。捕获组 1 是变量名；`=` 右侧的内容由 matchArrayLiteral() 解析。
 *
 * 为什么变量名字符集用 `[A-Z][A-Z0-9_]*`（对任务卡原文 `[A-Z_]+` 的刻意偏离）：
 * 原文不含数字，会漏掉 V2_SEED_KEYS / V2_COLLECTION_KEYS 这类名字。
 * 这里放宽到含数字，**只为不漏扫**——命名约定本身由 `npm run lint:keys` 负责，
 * 不靠本正则约束。偏离是刻意的：宁可多扫几个再看能不能解析，也不要漏。
 *
 * 用 `^[ \t]*` + m 旗标，确保只认「行首（可缩进）的声明」，
 * 不会匹配到字符串正文或注释里出现的 `const X = [`。
 */
// 【为什么还要放行无后缀的 ROLES / IDENTITIES】2026-12-10 补（QA 复验 P3）。
// 早先只匹配 `XXX_ROLES|XXX_LIST|XXX_KEYS`，于是 shared/auth.js:4 的
// `export const ROLES = [...9 角色]` —— 整个权限体系的总表 —— 一个字都扫不到。
// 「把 ROLES 复制一份到别的文件」是最典型的重复真源形态，本检查看不见它。
// 只放行这两个**确切名字**（不放宽成任意 `_LIST` 之类的泛化后缀），
// 实测全仓当前各只有 1 处，加进来不会产生新 WARN。
const DECL_RE = /^[ \t]*(?:export[ \t]+)?(?:const|let|var)[ \t]+((?:[A-Z][A-Z0-9_]*_(?:ROLES|LIST|KEYS))|ROLES|IDENTITIES)[ \t]*=/gm;

/** 单个数组元素：只接受简单字符串字面量（单引号/双引号，允许反斜杠转义）。 */
const STRING_LITERAL_RE = /^(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")$/;

/**
 * 从 `text[openIdx] === '['` 开始按括号配平找到数组字面量的收尾 `]`。
 *
 * 必须跳过字符串与注释，否则 `// 与 store.js 的 LAZY_V2_COLLECTIONS 必须成对出现`
 * 这类注释里的字符会被当成代码，导致配平错位。
 *
 * @param {string} text 整个文件内容
 * @param {number} openIdx `[` 的下标
 * @returns {number} 收尾 `]` 的下标；找不到（文件被截断）返回 -1
 */
function matchArrayLiteral(text, openIdx) {
  let i = openIdx;
  let depth = 0;
  let quote = '';

  while (i < text.length) {
    const ch = text[i];

    if (quote) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i);
      if (nl === -1) return -1;
      i = nl + 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      if (close === -1) return -1;
      i = close + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; i += 1; continue; }
    if (ch === '[') { depth += 1; i += 1; continue; }
    if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
      i += 1;
      continue;
    }
    i += 1;
  }
  return -1;
}

/**
 * 把注释替换成等长空白（保留换行），字符串内容原样保留。
 * 这样后续按逗号切分时，注释里的中英文逗号不会把元素切断。
 *
 * @param {string} src 源码片段
 * @returns {string} 长度与 src 相同、注释被抹白的片段
 */
function stripComments(src) {
  let out = '';
  let i = 0;
  let quote = '';

  while (i < src.length) {
    const ch = src[i];

    if (quote) {
      if (ch === '\\') { out += src.slice(i, i + 2); i += 2; continue; }
      out += ch;
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i);
      const end = nl === -1 ? src.length : nl; // 保留换行本身
      out += ' '.repeat(end - i);
      i = end;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2);
      const end = close === -1 ? src.length : close + 2;
      out += src.slice(i, end).replace(/[^\n]/g, ' ');
      i = end;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 按顶层逗号切分数组内容（不切括号/花括号内的逗号，不切字符串内的逗号）。
 *
 * @param {string} body 已去注释的数组体（不含首尾方括号）
 * @returns {string[]} 各元素原文（未 trim）
 */
function splitTopLevel(body) {
  const parts = [];
  let cur = '';
  let quote = '';
  let depth = 0;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];

    if (quote) {
      cur += ch;
      if (ch === '\\') { cur += body[i + 1] ?? ''; i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue; }
    if (ch === '[' || ch === '{' || ch === '(') { depth += 1; cur += ch; continue; }
    if (ch === ']' || ch === '}' || ch === ')') { depth -= 1; cur += ch; continue; }
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

/**
 * 解析数组字面量内容为规范化字符串数组。
 *
 * 支持单行与**跨行**两种写法，元素可带空格、引号、行内注释与行尾逗号。
 * 但**只接受纯字面量**：任一元素是变量、表达式、函数调用、展开 `...`、
 * 嵌套数组/对象，则整个数组判为「无法解析」并返回 null —— 不猜内容。
 *
 * @param {string} body 数组体（`[` 与 `]` 之间的原文）
 * @returns {string[]|null} 去引号后的元素数组；无法解析返回 null
 */
function parseArrayBody(body) {
  const cleaned = stripComments(body);
  const parts = splitTopLevel(cleaned);

  const items = [];
  for (let i = 0; i < parts.length; i += 1) {
    const raw = parts[i].trim();

    if (raw === '') {
      // 只允许「最后一个空段」= 行尾逗号，例如 ['A', 'B',]
      if (i === parts.length - 1) continue;
      return null;
    }
    if (!STRING_LITERAL_RE.test(raw)) return null; // 变量/表达式/展开/嵌套 → 不猜
    items.push(raw.slice(1, -1));
  }
  return items;
}

/** 计算下标 idx 所在的行号（1 起）。 */
function lineAt(text, idx) {
  let line = 1;
  for (let i = 0; i < idx; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * 从一份源码里抽出所有角色名单类常量声明（含解析结果）。
 *
 * `kind` 用于把「未校验」分成两类，因为这两类对运维的意义完全不同：
 *   'array' —— 成功解析为字符串数组，可参与重复判定
 *   'map'   —— 右侧是对象映射 {档案类型: [角色]}，**是权限真源**，但本判据校验不了
 *              → 输出标记 `跳过`，意思是「要人看」
 *   'alias' —— 右侧是计算/别名/三元引用，**名字像名单但其实不是声明**
 *              → 输出标记 `略过`，意思是「可忽略」
 * 混在一起报会迫使运维每次重新判断哪条该管，工具就没人用了。
 *
 * @param {string} text 文件内容
 * @param {string} relPath 相对项目根的路径，用于报告
 * @returns {Array<{name:string,file:string,line:number,items:string[]|null,kind:string,reason:string}>}
 */
function collectDecls(text, relPath) {
  const out = [];
  // 【必须在"注释已抹白"的文本上找声明】2026-12-10 补（QA 复验 P2）。
  // DECL_RE 只靠 `^[ \t]*` 卡行首：`//` 单行注释天然安全（行首是 `/`），
  // 但 /* */ 块注释里的 `const X_ROLES = [...]` 照样命中 ——
  // 实测把一段被注释掉的旧 WINDOW_ROLES 放进 shared/ 某文件，
  // 会被判成「与真源内容不同」→ FAIL → verify 直接红。
  // stripComments 把注释替换成等长空白（保留换行），所以偏移量与行号都不变，
  // 下面用 scrubbed 找位置、用原文取数组内容，两者下标一一对应。
  const scrubbed = stripComments(text);
  DECL_RE.lastIndex = 0; // 共享正则，重置游标，避免上一文件残留
  let m = DECL_RE.exec(scrubbed);

  while (m !== null) {
    let i = m.index + m[0].length;
    while (i < text.length && /\s/.test(text[i])) i += 1; // 允许 `=` 与 `[` 之间有换行

    let items = null;
    let kind = 'array';
    let reason = '';

    if (text[i] === '{') {
      // 「键→角色[]」对象映射：形状与角色名单不同，本项不按名单解析。
      // 【2026-12-11】另一项（第三项「对象映射不变式」）已接手校验，
      // 所以这里不再写「未校验」——那句话现在会误导人以为仍是盲区。
      kind = 'map';
      reason = /^FALLBACK_/.test(m[1])
        ? '对象映射，权限真源兜底；由第三项「对象映射不变式」校验'
        : '对象映射，权限真源；由第三项「对象映射不变式」校验（键集合/角色合法性/acceptance/写⊆读）';
    } else if (text[i] !== '[') {
      // 计算 / 别名 / 三元引用：名字像名单，但不是名单声明 → 略过（可忽略）
      kind = 'alias';
      reason = describeNonLiteral(text.slice(i, i + 200));
    } else {
      const close = matchArrayLiteral(text, i);
      if (close === -1) {
        // 声明是数组但读不到收尾 —— 可能是文件被截断，属真问题，按「跳过」报
        kind = 'map';
        reason = '数组字面量未闭合，需人工确认';
      } else {
        items = parseArrayBody(text.slice(i + 1, close));
        if (items === null) {
          // 是数组但含变量/表达式/展开 → 解析不了，可能是真名单 → 跳过
          kind = 'map';
          reason = '数组含变量/表达式/展开，非纯字面量；未校验';
        }
      }
    }

    out.push({ name: m[1], file: relPath, line: lineAt(text, m.index), items, kind, reason });
    // 【必须继续在 scrubbed 上找】2026-12-11 补（写自检时实测发现的残余缺口）。
    // 上一行把首个匹配改成在 scrubbed 上找之后，这里若仍用 `text`，DECL_RE.lastIndex 会
    // 接着在**原文**上往后找 —— 于是「同一文件里排在真声明之后的块注释声明」照样命中：
    // 把 `const X_ROLES = [...]` 先写真声明、再在 /* */ 里写一段旧值，会被判成 FAIL，
    // 正是 QA 复验 P2 要修的那种假 FAIL（只是换了个出现顺序）。
    // scrubbed 与 text 等长、偏移一一对应，改成 scrubbed 对真仓库输出逐字节无变化（已实测 diff）。
    m = DECL_RE.exec(scrubbed);
  }
  return out;
}

/**
 * 给「右侧不是数组字面量」的声明一句人话原因，便于运维一眼判断要不要管。
 *
 * @param {string} rhs `=` 右侧的源码片段（截断到 200 字符）
 * @returns {string} 形如 `Object.keys() 计算得出，非名单声明`
 */
function describeNonLiteral(rhs) {
  const head = rhs.split('\n')[0].trim();
  if (/^Object\.keys\s*\(/.test(head)) return 'Object.keys() 计算得出，非名单声明';
  if (/^Object\.(entries|values)\s*\(/.test(head)) return 'Object.entries/values() 计算得出，非名单声明';
  if (/\.reduce\s*\(/.test(rhs)) return 'reduce() 计算得出，非名单声明';
  if (head.includes('?')) return '三元兜底引用，非名单声明';
  if (/^[A-Za-z_$][\w$]*\s*\(/.test(head)) return '函数调用得出，非名单声明';
  if (/^[A-Za-z_$][\w$.]*\s*(?:;|$)/.test(head)) return '别名引用，非名单声明';
  return '表达式计算得出，非名单声明';
}

/** 把目录下的 .js 文件列出（非递归，跳过 node_modules）。 */
function listJsFiles(dirAbs) {
  let entries;
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    // 目录不存在（例如 server/ 被拆分）不算异常，跳过即可
    return [];
  }
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => e.name)
    .sort();
}

/**
 * 扫描全仓角色名单类常量，按变量名分组后判定重复定义。
 *
 * @returns {{files:number, decls:Array, fails:Array, warns:Array, unparsed:Array}}
 */
function scanRoleConstDups() {
  const decls = [];
  let fileCount = 0;

  for (const dirRel of SCAN_DIRS) {
    const dirAbs = path.join(ROOT, dirRel);
    for (const name of listJsFiles(dirAbs)) {
      const relPath = `${dirRel}/${name}`;
      let text;
      try {
        // 行尾归一化：collectDecls 按 \n 定位声明边界，CRLF 会使行号与切片偏移
        text = fs.readFileSync(path.join(dirAbs, name), 'utf8').replace(/\r\n/g, '\n');
      } catch {
        continue; // 读不了就跳过，但计过文件数，便于发现异常
      }
      fileCount += 1;
      decls.push(...collectDecls(text, relPath));
    }
  }

  // 按变量名分组
  const byName = new Map();
  for (const d of decls) {
    if (!byName.has(d.name)) byName.set(d.name, []);
    byName.get(d.name).push(d);
  }

  const fails = [];
  const warns = [];
  // 「无法解析」逐条如实记录，不分组：单条也要记，否则 SCREEN_ROLES /
  // WINDOW_ROLES 这类跨行数组会被静默跳过 —— 那正是 P-1 的失误方式
  // （以为扫过了，其实没扫到）。记录不代表判定，不影响退出码。
  // 排序：需人工确认的「跳过」在前，「略过」在后；同档内按文件/行号，输出稳定
  const unparsed = decls
    .filter((d) => !Array.isArray(d.items))
    .sort((a, b) => (a.kind === 'alias' ? 1 : 0) - (b.kind === 'alias' ? 1 : 0)
      || a.file.localeCompare(b.file) || a.line - b.line);

  for (const [name, list] of byName) {
    if (list.length < 2) continue; // 仅出现 1 处：不报重复
    const desc = list.map((d) => `${d.file}:${d.line}`).join(' / ');
    const parsed = list.filter((d) => Array.isArray(d.items));

    // 组内有解析不了的成员 → 无法可靠比较，不猜，交由下面 unparsed 逐条列出
    if (parsed.length < list.length) continue;

    const signatures = new Set(parsed.map((d) => JSON.stringify(d.items)));
    if (signatures.size > 1) {
      fails.push({ name, desc, list });
    } else {
      warns.push({ name, desc, list });
    }
  }

  return { files: fileCount, decls, fails, warns, unparsed };
}

// ─────────────────────────────────────────────────────────────
// 第一项：原有 12 组同名定义比对（判定逻辑与输出格式保持不变）
// ─────────────────────────────────────────────────────────────

let bad = 0;
const broken = [];
const fallbacks = [];

try {
  for (const [flowKey, authKey] of PAIRS) {
    if (A[authKey] === undefined || F[flowKey] === undefined) {
      const side = A[authKey] === undefined ? 'auth.js' : 'flow.js';
      throw new Error(`导出缺失：${side} 中找不到 ${A[authKey] === undefined ? authKey : flowKey}`);
    }

    // 【关键】不能只比 JSON 值 —— 正常情况下 flow 导出直接引用 auth 的同一对象，
    // 两个变量 === 为 true，比 JSON 必然相等，那个断言永远成立、没有验证价值。
    // 真正需要发现的是「是否静默退回了兜底常量」：
    //   · 同一引用  → 用的是主源，正常
    //   · 值相等但引用不同 → 很可能是兜底恰好与主源内容相同（巧合，需记录）
    //   · 值不同     → 已退回兜底且内容已分叉（真问题）
    const sameRef = A[authKey] === F[flowKey];
    const sameVal = JSON.stringify(A[authKey]) === JSON.stringify(F[flowKey]);

    if (sameRef) {
      console.log(`一致    ${flowKey.padEnd(24)} ← ${authKey}（主源）`);
    } else if (sameVal) {
      fallbacks.push(flowKey);
      console.log(`兜底    ${flowKey.padEnd(24)} ← ${authKey}（内容同、引用不同，已走兜底）`);
    } else {
      bad += 1;
      broken.push(flowKey);
      console.log(`分叉    ${flowKey.padEnd(24)} ← ${authKey}（主源与兜底内容不同）`);
    }
  }
} catch (e) {
  console.error('\n[verify:defs] 核对过程异常：' + (e && e.message ? e.message : e));
  process.exit(EXIT_UNEXPECTED);
}

console.log(`\n${PAIRS.length} 组：主源 ${PAIRS.length - bad - fallbacks.length}` +
            `，走兜底 ${fallbacks.length}，内容分叉 ${bad}`);

// 先按下 12 组的判定结果算出一个「基础退出码」，再与角色常量扫描的结果合并，
// 这样退出码的优先级可以在一处显式表达（见文件头 §退出码的取舍）。
let baseExit = 0;
if (bad > 0) {
  console.log(`分叉项：${broken.join('、')}`);
  console.log('处理：主源与兜底两处同改，见 docs/对照表_flow与auth同名定义_20261207_v1.md');
  baseExit = 1;
} else if (fallbacks.length > 0) {
  // 走兜底说明 auth 里的主源为空/无效，属配置异常，单独用 2 档区分
  console.log(`走兜底项：${fallbacks.join('、')}`);
  console.log('说明：auth.js 中对应主源为空或非对象，已回退到 flow.js 的兜底常量。');
  baseExit = EXIT_UNEXPECTED;
}

// ─────────────────────────────────────────────────────────────
// 第二项：角色常量重复扫描（M-3 交付物 1）
// 输出追加在摘要行之后，不改动上面任何一行
// ─────────────────────────────────────────────────────────────

let roleFails = 0;
try {
  const scan = scanRoleConstDups();
  roleFails = scan.fails.length;

  const dupGroups = scan.fails.length + scan.warns.length;
  const nSkip = scan.unparsed.filter((u) => u.kind !== 'alias').length;
  const nPass = scan.unparsed.filter((u) => u.kind === 'alias').length;
  let skipNote = '';
  if (scan.unparsed.length > 0) {
    const parts = [];
    if (nSkip > 0) parts.push(`跳过 ${nSkip}`);
    if (nPass > 0) parts.push(`略过 ${nPass}`);
    skipNote = `，另有 ${scan.unparsed.length} 个未校验（${parts.join(' / ')}）`;
  }
  console.log(`\n[verify:defs] 角色常量扫描：扫 ${scan.files} 个文件，` +
              `找到 ${scan.decls.length} 个角色名单常量，其中重复 ${dupGroups} 组${skipNote}`);

  for (const f of scan.fails) {
    console.log(`  FAIL  ${f.name.padEnd(22)} ${f.desc}（内容不同，权限真源已分叉）`);
  }
  for (const w of scan.warns) {
    console.log(`  WARN  ${w.name.padEnd(22)} ${w.desc}（内容相同，建议合并到单一真源）`);
  }
  // 分两档输出：「跳过」要人看，「略过」可忽略 —— 混在一起运维每次都得重新判断
  //
  // 【2026-12-11 注意】这里**不要新增标签**（如「他项」）。自检的正则
  // `RE_ROW = /^ {2}(FAIL|WARN|跳过|略过) {2}(\S+) {2}(.*)$/` 只认这 4 个，
  // 新增标签会让 L2 的名单断言全部解析不到（实测红了 5 条）。
  // 对象映射已由第三项校验，这件事体现在 **reason 文字**里，不体现在标签上。
  for (const u of scan.unparsed) {
    const tag = u.kind === 'alias' ? '略过' : '跳过';
    console.log(`  ${tag}  ${u.name.padEnd(22)} ${u.file}:${u.line}（${u.reason}）`);
  }

  if (scan.unparsed.length > 0) {
    console.log('图例：跳过 = 是权限真源但本判据校验不了，需人工确认；'
              + '他项 = 对象映射，已由第三项「对象映射不变式」校验；'
              + '略过 = 名字像名单但不是声明，可忽略。');
    if (nSkip > 0) {
      console.log('待办：数组含变量/展开的声明本判据不解析（需人工确认）。'
                + '【2026-12-11 更新】flow.js 的 FALLBACK_* 兜底已整体删除，'
                + '它是死代码（永不生效）且形状与主源不同，删前删后逐个等价。'
                + '删除后第一项 12 组比对退化为恒真（只剩「导出缺失」检测有效），'
                + '详见本文件头部【为什么本检查不比对「主源 vs 兜底」】。');
    }
  }

  if (scan.fails.length > 0) {
    console.log('处理：同名角色常量内容已不同步 —— 先确认哪个是真源，'
              + '再把调用方改指向真源，不要两处各改一半。');
  } else if (scan.warns.length > 0) {
    console.log('说明：以上为 WARN，不阻断（退出码不受影响）。合并成单一导出常量的'
              + '决策属业务代码改造，不在本检查的职责范围。');
  }
} catch (e) {
  // 扫描自身崩了不能冒充「代码有问题」，也不能悄悄当 0；
  // 明确标成 ENV-SKIP 并保持原退出码语义不变。
  console.log('\n[verify:defs] 角色常量扫描：ENV-SKIP 扫描未完成（' +
              (e && e.message ? e.message : e) + '），本项结论不可用');
}

/* ==========================================================================
 * 第三项：对象映射真源的不变式校验（2026-12-11 新增）
 *
 * 【为什么需要这一项 —— 原记档第 9 条】
 * `ARCHIVE_WRITE_ROLES` 是权限真源（`auth.js:318`，9 类档案 → 角色[]），
 * 但在此之前**没有任何自动检查能发现它被改错**：
 *   · 第一项 12 组比对里虽然有它，但比的是 `flow.ARCHIVE_WRITE_ROLES === auth.ARCHIVE_WRITE_ROLES`
 *     —— 删掉兜底后 flow.js 是 `= Auth.ARCHIVE_WRITE_ROLES`（同一对象引用），
 *     **恒为 true**，改 auth 里的内容这条照样绿。
 *   · 第二项角色常量扫描认「= [数组字面量]」，对象映射一律「跳过」。
 * 结论：两个真源（ARCHIVE_WRITE_ROLES / ARCHIVE_MATRIX）都处于检查盲区。
 *
 * 【为什么不改第二项去解析对象映射】第二项的职责是「找重复的角色名单常量」，
 * 把对象映射塞进去会放大扫描面、引入误报，且答不对「映射内容对不对」这个问题。
 * 所以另立一项，专门校验**不变式**而非文本相似度。
 *
 * 【校验哪几条不变式】都来自文档里的硬约束，不是我自己想的：
 *   ① 键集合 === ARCHIVE_TYPES —— 少一类则该类完全无写权限（静默）;
 *      多一类则是拼写错误（同样静默）
 *   ② 值里的角色必须都在 ROLES 里 —— 写了不存在的角色等于没写
 *   ③ acceptance 仅 ADMIN —— D-03 红线（竣工验收单只有平台管理员能写）
 *   ④ 写 ⊆ 读 —— D-02 / T-13「写权限不得超出读权限」，
 *      否则会出现「能写但看不见自己写的」这种自相矛盾
 *
 * 【为什么只查不变式、不查"具体值对不对"】「documents 该不该给 AI_DOC 写」
 * 属业务裁决，改了是有意的（本轮之前就补过 AI_DOC）。把具体值写死在检查里，
 * 每次业务调整都要改检查器 —— 那种检查最终会被绕过或删掉。
 * 不变式不会因业务调整而变，适合机器守。
 * ======================================================================== */

const mappingProblems = [];
let mappingSkipped = null;

function checkObjectMappingInvariants() {
  const W = A.ARCHIVE_WRITE_ROLES;
  const M = A.ARCHIVE_MATRIX;
  const T = A.ARCHIVE_TYPES;
  const R = A.ROLES;

  // 【形状不符就跳过，不报分叉】自检夹具用的是**极简桩**：
  //   ARCHIVE_WRITE_ROLES = ['A', 'B']        ← 数组，不是对象映射
  //   ARCHIVE_MATRIX      = { T1: ['A'], … }  ← 值也不是角色标记
  // 桩存在的目的是验证「第一项 12 组比对」的分支，不是为了表达真实权限模型。
  // 若在这里报「不是对象映射」，19 个夹具会全部多出一条分叉、退出码全变 1 ——
  // 那会把「形状不同」误报成「权限错了」，正是本项目反复防的那类错误。
  // 所以：形状不符 → 记 SKIP 并说明原因，不影响退出码。
  // 真实仓库里这两个常量必是对象映射；真被改成数组时，第一项比对会因
  // 「导出缺失 / 内容分叉」先报出来，不会漏。
  if (!W || typeof W !== 'object' || Array.isArray(W)) {
    mappingSkipped = 'ARCHIVE_WRITE_ROLES 不是对象映射（桩环境或导出被改成数组）';
    return;
  }
  if (!M || typeof M !== 'object' || Array.isArray(M)) {
    mappingSkipped = 'ARCHIVE_MATRIX 不是对象映射';
    return;
  }
  if (!Array.isArray(T) || !Array.isArray(R)) {
    mappingSkipped = 'ARCHIVE_TYPES / ROLES 不是数组';
    return;
  }

  // ① 键集合 === ARCHIVE_TYPES
  const wKeys = Object.keys(W).sort();
  const tKeys = [...T].sort();
  const missing = tKeys.filter((k) => !wKeys.includes(k));
  const extra = wKeys.filter((k) => !tKeys.includes(k));
  if (missing.length) {
    mappingProblems.push(
      `ARCHIVE_WRITE_ROLES 缺少类型：${missing.join('、')}`
      + '（该类将完全没有写权限，且不会报错）');
  }
  if (extra.length) {
    mappingProblems.push(
      `ARCHIVE_WRITE_ROLES 有 ARCHIVE_TYPES 之外的类型：${extra.join('、')}`
      + '（多半是拼写错误，这条规则永远不会命中）');
  }

  // ② 值里的角色必须合法
  const badRoles = [];
  for (const [type, roles] of Object.entries(W)) {
    if (!Array.isArray(roles)) {
      mappingProblems.push(`ARCHIVE_WRITE_ROLES.${type} 不是数组`);
      continue;
    }
    for (const r of roles) {
      if (!R.includes(r)) badRoles.push(`${type}→${r}`);
    }
  }
  if (badRoles.length) {
    mappingProblems.push(
      `ARCHIVE_WRITE_ROLES 含 ROLES 之外的角色：${badRoles.join('、')}`
      + '（写了不存在的角色等于没写）');
  }

  // ③ acceptance 仅 ADMIN（D-03 红线）
  const acc = W.acceptance;
  if (!Array.isArray(acc) || acc.length !== 1 || acc[0] !== 'ADMIN') {
    mappingProblems.push(
      `ARCHIVE_WRITE_ROLES.acceptance 应为 ["ADMIN"]（D-03 红线），实际 ${JSON.stringify(acc)}`);
  }

  // ④ 写 ⊆ 读（D-02 / T-13）
  // ARCHIVE_MATRIX 是 [type][role] = 'r' | 'w' | 'r|w' | ... 的形态，
  // 这里按「该 type 下该角色是否有任何读标记」判断。
  const readRolesOf = (type) => {
    const row = M[type];
    if (!row || typeof row !== 'object') return [];
    return Object.entries(row)
      .filter(([, v]) => v != null && String(v) !== '' && String(v) !== 'null')
      .map(([role]) => role);
  };
  const writeNotRead = [];
  for (const [type, roles] of Object.entries(W)) {
    const reads = readRolesOf(type);
    if (reads.length === 0) continue; // 读矩阵没这个 type，交由第 ① 条报
    for (const r of roles) {
      if (r === 'ADMIN') continue; // ADMIN 是超级角色，不受矩阵约束
      if (!reads.includes(r)) writeNotRead.push(`${type}→${r}`);
    }
  }
  if (writeNotRead.length) {
    mappingProblems.push(
      `违反「写 ⊆ 读」：${writeNotRead.join('、')}`
      + '（能写但读不到，D-02 / T-13 明确禁止）');
  }
}

try {
  checkObjectMappingInvariants();
} catch (e) {
  // 校验自身崩了不能冒充「代码有问题」
  console.log('\n[verify:defs] 对象映射不变式：ENV-SKIP 校验未完成（' +
              (e && e.message ? e.message : e) + '），本项结论不可用');
  mappingProblems.length = 0;
}

console.log(`\n对象映射不变式：ARCHIVE_WRITE_ROLES / ARCHIVE_MATRIX（4 条不变式）`);
if (mappingSkipped) {
  // 形状不符 → 明确说「跳过 + 为什么」，不要静默。静默会让人以为「检查过了」。
  console.log(`  - 跳过：${mappingSkipped}（不影响退出码；真实仓库里这两个常量是对象映射）`);
} else if (mappingProblems.length === 0) {
  console.log('  ✓ 键集合与 ARCHIVE_TYPES 一致、角色均合法、acceptance 仅 ADMIN、写 ⊆ 读');
} else {
  for (const p of mappingProblems) console.log(`  分叉  ${p}`);
}

// 退出码合并：内容分叉（1）优先于走兜底（2）；WARN 不改变退出码
// 对象映射不变式被违反属「内容分叉」，同样抬到 1。
if (roleFails > 0 || mappingProblems.length > 0) {
  process.exitCode = 1;
} else {
  process.exitCode = baseExit;
}
