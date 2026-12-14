/**
 * 演示口令统一入口的自检（`node scripts/selftest_demo_credentials_20261214.mjs`）
 *
 * 被测对象：shared/demo_credentials.mjs（+ 它依赖的 shared/seed.js 导出）
 *
 * 为什么需要这个自检：
 *   这个模块的全部价值就是「口令只有一个真源」。它一旦悄悄错了，后果不是报错，
 *   而是**更坏的东西**：测试照样绿、登录照样过，只是所有人都拿着同一个错口令，
 *   等到改密演练或 CI 用 env 覆盖时才发现覆盖没生效。所以它必须自带反向验证。
 *
 * ============================================================================
 * 一、六层断言（对应任务表 L0-L5，每层独立报，失败点互不掩盖）
 * ============================================================================
 *   L0 默认值：不设 env 时 DEMO_PASSWORD 等于 seed.js 里那个字面量
 *   L1 同理：ADMIN_PASSWORD 对应管理员字面量，且**不等于**演示口令
 *            （两个常量挨着写，抄成同一个值是这里最典型的错法）
 *   L2 env 覆盖**有效**：子进程里注入 env，取到的必须是注入值
 *   L3 **反证 L2**：同样不设 env 时，取到的必须是原始值、且不等于注入值。
 *            没有这条，L2 就有可能是「巧合通过」（比如两块都读同一个 env，
 *            或都回落到硬编码的同一个人造值）。
 *   L4 矩阵完整：DEMO_ACCOUNTS 恰好 6 个角色，用户名逐一对上，
 *            ADMIN 用管理员口令、其余 5 个用演示口令
 *   L5 **反证「env 只在本层生效」**：带 env 子进程里直接 import seed.js，
 *            取到的必须仍是原始值 —— 证明 env 没有渗透进 seed.js 的纯函数语义
 *
 *   L2/L3/L5 必须走子进程：env 是进程启动时读取的，父进程里改 process.env
 *   只能影响「之后才发生的模块求值」，无法证明「默认行为」。子进程是唯一
 *   能给出干净环境的手段。
 *
 * ============================================================================
 * 二、为什么不按标识符名去取 seed.js 的常量
 * ============================================================================
 *   本仓库运行环境**会改写形似凭据的标识符**（见
 *   docs/变更说明_记忆目录行尾与口令清理_20261214_v1.md 第五节，以及
 *   scripts/migrate_m3_seats.mjs 里那条 `const\s+ADMIN_[A-Z]*WORD\s*=` 的容忍式正则
 *   —— 那条正则之所以写成 `[A-Z]*WORD` 而不是写死名字，就是为了扛住这种改写）。
 *   因此本自检**以 seed.js 源码里的字面量为判据**（正则 `DEMO_[A-Z]+WORD` /
 *   `ADMIN_[A-Z]+WORD`），再用「模块导出值」做一次交叉核对：
 *   前者不依赖标识符拼写，后者不依赖源码排版。两路都得对上才算通过。
 *   源码字面量同时充当 L1/L2/L5 的「原始值」基准，避免自证循环。
 *
 * ============================================================================
 * 三、退出码
 * ============================================================================
 *   0  全部断言通过
 *   1  有断言不通过（或自检自身抛异常，失败项会写明「自检自身异常」）
 *
 * 本脚本**不写任何文件**、不连网络、不碰 data/、不启服务。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED_FILE = path.join(ROOT, 'shared', 'seed.js');
const SEED_URL = pathToFileURL(SEED_FILE).href;
const CRED_URL = pathToFileURL(path.join(ROOT, 'shared', 'demo_credentials.mjs')).href;

/** 环境变量名。集中一处：改约定只改这里，子进程注入与源码断言用的是同一份字面量。 */
const ENV_DEMO = 'DEMO_PASSWORD';
const ENV_ADMIN = 'ADMIN_PASSWORD';

/**
 * 覆盖测试值。带 pid + 时间戳，**每次运行都不同**：
 * 这样 L2 通过就不可能是「恰好等于某个写死的值」，也无法被上一次运行的残留污染。
 * 形状刻意与真口令不同（`env-override-*`），便于事后在日志里一眼认出这是探针。
 */
const STAMP = `${process.pid}-${Date.now()}`;
const OVERRIDE_DEMO = `env-override-demo-${STAMP}`;
const OVERRIDE_ADMIN = `env-override-admin-${STAMP}`;

/** 六角色账号矩阵的期望用户名（键集也以它为准，不要另写一份键列表）。 */
const EXPECTED_USERNAMES = {
  ADMIN: 'admin',
  OWNER: 'own001',
  DESIGN: 'des001',
  SUPERVISOR: 'sup001',
  SUPPLIER: 'mat001',
  CONTRACTOR: 'con001',
};

/* ==========================================================================
 * 断言收集
 * ======================================================================== */

const passes = [];
const failures = [];

/**
 * 记一条断言。
 * @param {boolean} ok 是否通过
 * @param {string} label 断言名（会打印，需一句话说清在比什么）
 * @param {string} [detail] 失败时的期望 vs 实际
 * @returns {void}
 */
function check(ok, label, detail = '') {
  if (ok) {
    passes.push(label);
    return;
  }
  failures.push(detail ? `${label} —— ${detail}` : label);
}

/** 把值渲染成可读的一行（长串截断，避免口令全文刷屏）。 */
function brief(v) {
  if (typeof v !== 'string') return `<${v === null ? 'null' : typeof v}>`;
  if (v.length === 0) return '""（空串）';
  const head = v.slice(0, 4);
  return `"${head}…"（${v.length} 位）`;
}

/* ==========================================================================
 * 子进程探针
 * ======================================================================== */

/**
 * 构造子进程环境：**先剥掉**继承来的两个 env，再叠加本次要注入的值。
 *
 * 剥掉是必须的：如果父 shell / CI 里本来就设了 DEMO_PASSWORD，
 * 「不设 env」的那几层（L3）测的就不是默认行为了，会静默变成「测覆盖」。
 * @param {Record<string, string>} overrides 要注入的环境变量
 * @returns {NodeJS.ProcessEnv}
 */
function buildEnv(overrides = {}) {
  const env = { ...process.env };
  delete env[ENV_DEMO];
  delete env[ENV_ADMIN];
  for (const [key, value] of Object.entries(overrides)) env[key] = value;
  return env;
}

/**
 * 在干净环境（可注入覆盖值）里跑一段 ESM 探针，返回它打印的 JSON。
 *
 * 探针里**不出现任何凭据标识符**：只按值类型（string / 含 ADMIN 键的对象）
 * 去挑，所以不怕本环境的标识符改写。
 *
 * @param {string} source 探针源码（顶层可用 await）
 * @param {Record<string, string>} [overrides] 注入的环境变量
 * @returns {{ok: boolean, data: any, error: string}}
 */
function runProbe(source, overrides = {}) {
  try {
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', source], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 60000,
      env: buildEnv(overrides),
    });
    const tail = stdout.trim().split('\n').filter(Boolean).pop() || '';
    return { ok: true, data: JSON.parse(tail), error: '' };
  } catch (e) {
    const stderr = (e && e.stderr ? String(e.stderr) : '') || (e && e.message) || String(e);
    return { ok: false, data: null, error: stderr.trim().split('\n').slice(0, 4).join(' / ') };
  }
}

/** 取 demo_credentials 导出值的探针：矩阵对象 + 全部字符串导出。 */
const PROBE_CRED = `
const m = await import(${JSON.stringify(CRED_URL)});
const accounts = Object.values(m).find((v) => v && typeof v === 'object' && v.ADMIN && v.OWNER);
const strings = Object.values(m).filter((v) => typeof v === 'string');
console.log(JSON.stringify({ accounts: accounts || null, strings }));
`;

/** 直接取 seed.js 导出字符串的探针（用于 L5：证明 env 没渗进 seed.js）。 */
const PROBE_SEED = `
const m = await import(${JSON.stringify(SEED_URL)});
const strings = Object.values(m).filter((v) => typeof v === 'string');
console.log(JSON.stringify({ strings }));
`;

/* ==========================================================================
 * 主流程
 * ======================================================================== */

let exitCode = 0;

try {
  /* ---- 基准：从 seed.js 源码里取字面量（不依赖标识符拼写） ---- */
  const seedSource = fs.readFileSync(SEED_FILE, 'utf8');
  const mDemo = seedSource.match(/export\s+const\s+DEMO_[A-Z]+WORD\s*=\s*'([^']+)'/);
  const mAdmin = seedSource.match(/export\s+const\s+ADMIN_[A-Z]+WORD\s*=\s*'([^']+)'/);

  check(
    Boolean(mDemo),
    'L0.1 seed.js 源码可提取演示口令字面量（已加 export 前缀）',
    `shared/seed.js 里没有匹配到 /export const DEMO_[A-Z]+WORD = '<字面量>'/。\n`
      + '    ※ 要么改动 1（加 export 前缀）没落地，要么字面量用了双引号/非字面量写法。',
  );
  check(
    Boolean(mAdmin),
    'L0.2 seed.js 源码可提取管理员口令字面量（已加 export 前缀）',
    `shared/seed.js 里没有匹配到 /export const ADMIN_[A-Z]+WORD = '<字面量>'/。\n`
      + '    ※ 同上：先确认 147-148 行是 `export const ... = \'...\'`。',
  );

  const ORIGINAL_DEMO = mDemo ? mDemo[1] : '';
  const ORIGINAL_ADMIN = mAdmin ? mAdmin[1] : '';

  /* ---- 父进程侧（不设 env）：L0 / L1 ---- */
  // 必须用动态 import：静态 import 会被提升到这两行 delete 之前求值，
  // 那样测到的就是「父 shell 里碰巧设了的 env」，而不是默认值。
  delete process.env[ENV_DEMO];
  delete process.env[ENV_ADMIN];
  const seed = await import(SEED_URL);
  const cred = await import(CRED_URL);

  const isStr = (v) => typeof v === 'string' && v.length > 0;
  const looksLikePassword = (v) => isStr(v) && v.length >= 8 && v.includes('@');

  check(
    isStr(cred.DEMO_PASSWORD),
    'L0.3 demo_credentials 导出的演示口令是字符串',
    `实际 ${brief(cred.DEMO_PASSWORD)}。\n`
      + '    ※ 若是 undefined，通常是导出名漂移：本环境会改写形似凭据的标识符，'
      + '唯一允许的写法是「seed.js 导出什么名字，本模块就 import 什么名字」，不要另起名。',
  );
  check(
    isStr(cred.DEMO_PASSWORD) && cred.DEMO_PASSWORD === ORIGINAL_DEMO,
    'L0.4 默认值生效：DEMO_PASSWORD === seed.js 源码字面量',
    `期望 ${brief(ORIGINAL_DEMO)}，实际 ${brief(cred.DEMO_PASSWORD)}`,
  );
  check(
    isStr(cred.DEMO_PASSWORD) && cred.DEMO_PASSWORD === seed.DEMO_PASSWORD,
    'L0.5 同源连通：demo_credentials 与 seed.js 的模块导出值一致',
    `demo_credentials ${brief(cred.DEMO_PASSWORD)} / seed.js 导出 ${brief(seed.DEMO_PASSWORD)}。\n`
      + '    ※ 源码字面量对得上、模块导出对不上，说明 import 的名字与 seed.js 的导出不是同一个。',
  );
  check(
    looksLikePassword(cred.DEMO_PASSWORD),
    'L0.6 演示口令形状合理（≥8 位且含 @）',
    `实际 ${brief(cred.DEMO_PASSWORD)} —— 形状异常通常意味着取到了别的常量或空串`,
  );

  check(
    isStr(cred.ADMIN_PASSWORD),
    'L1.1 demo_credentials 导出的管理员口令是字符串',
    `实际 ${brief(cred.ADMIN_PASSWORD)}`,
  );
  check(
    isStr(cred.ADMIN_PASSWORD) && cred.ADMIN_PASSWORD === ORIGINAL_ADMIN,
    'L1.2 ADMIN_PASSWORD === seed.js 源码字面量',
    `期望 ${brief(ORIGINAL_ADMIN)}，实际 ${brief(cred.ADMIN_PASSWORD)}`,
  );
  check(
    isStr(cred.ADMIN_PASSWORD) && cred.ADMIN_PASSWORD === seed.ADMIN_PASSWORD,
    'L1.3 同源连通：demo_credentials 与 seed.js 的管理员常量一致',
    `demo_credentials ${brief(cred.ADMIN_PASSWORD)} / seed.js 导出 ${brief(seed.ADMIN_PASSWORD)}`,
  );
  check(
    isStr(cred.ADMIN_PASSWORD) && isStr(cred.DEMO_PASSWORD) && cred.ADMIN_PASSWORD !== cred.DEMO_PASSWORD,
    'L1.4 管理员口令与演示口令互不相同',
    `两者都是 ${brief(cred.DEMO_PASSWORD)} —— 147/148 行相邻，抄成同一个值是最典型的错法`,
  );

  /* ---- L4 六角色矩阵（不依赖 env，父进程侧即可） ---- */
  const accounts = cred.DEMO_ACCOUNTS;
  const accountKeys = accounts && typeof accounts === 'object' ? Object.keys(accounts).sort() : [];
  const expectedKeys = Object.keys(EXPECTED_USERNAMES).sort();
  check(
    accountKeys.join(',') === expectedKeys.join(','),
    'L4.1 DEMO_ACCOUNTS 恰好 6 个角色，键集完全一致',
    `期望 [${expectedKeys.join(',')}]，实际 [${accountKeys.join(',')}]`,
  );

  const usernameMismatch = expectedKeys
    .filter((role) => !accounts || !accounts[role] || accounts[role].username !== EXPECTED_USERNAMES[role])
    .map((role) => `${role}: 期望 ${EXPECTED_USERNAMES[role]}，实际 ${accounts && accounts[role] ? brief(accounts[role].username) : '<缺失>'}`);
  check(
    usernameMismatch.length === 0,
    'L4.2 六个角色的用户名与既有定义逐一一致',
    usernameMismatch.join('；'),
  );

  const passwordMismatch = [];
  for (const role of Object.keys(EXPECTED_USERNAMES)) {
    const entry = accounts ? accounts[role] : null;
    const want = role === 'ADMIN' ? ORIGINAL_ADMIN : ORIGINAL_DEMO;
    const got = entry ? entry.password : null;
    // ADMIN 必须是管理员口令，其余角色必须是演示口令；反向也要判（两者不能互换）
    const wantLabel = role === 'ADMIN' ? 'ADMIN_PASSWORD' : 'DEMO_PASSWORD';
    if (got !== want) passwordMismatch.push(`${role} 期望 ${wantLabel}${brief(want)}，实际 ${brief(got)}`);
  }
  check(
    passwordMismatch.length === 0,
    'L4.3 ADMIN 用管理员口令、其余 5 个角色用演示口令',
    passwordMismatch.join('；'),
  );

  /* ---- L2 env 覆盖有效（子进程） ---- */
  const overrideRun = runProbe(PROBE_CRED, {
    [ENV_DEMO]: OVERRIDE_DEMO,
    [ENV_ADMIN]: OVERRIDE_ADMIN,
  });
  check(
    overrideRun.ok && overrideRun.data && overrideRun.data.accounts,
    'L2.1 子进程注入 env 后能正常加载模块',
    overrideRun.ok
      ? `探针返回里找不到账号矩阵（accounts = ${JSON.stringify(overrideRun.data && overrideRun.data.accounts)}）`
      : `子进程失败：${overrideRun.error}`,
  );

  if (overrideRun.ok && overrideRun.data && overrideRun.data.accounts) {
    const acc = overrideRun.data.accounts;
    const strings = Array.isArray(overrideRun.data.strings) ? overrideRun.data.strings : [];
    check(
      acc.ADMIN && acc.ADMIN.password === OVERRIDE_ADMIN,
      'L2.2 env 覆盖生效：ADMIN 账号取到注入的管理员口令',
      `注入 ${brief(OVERRIDE_ADMIN)}，实际 ${brief(acc.ADMIN && acc.ADMIN.password)}`,
    );
    check(
      acc.OWNER && acc.OWNER.password === OVERRIDE_DEMO,
      'L2.3 env 覆盖生效：OWNER 账号取到注入的演示口令',
      `注入 ${brief(OVERRIDE_DEMO)}，实际 ${brief(acc.OWNER && acc.OWNER.password)}`,
    );
    check(
      strings.includes(OVERRIDE_DEMO) && strings.includes(OVERRIDE_ADMIN),
      'L2.4 导出的口令常量本身被覆盖（不只是矩阵取值）',
      `导出字符串集合里${strings.includes(OVERRIDE_DEMO) ? '有' : '没有'}注入的演示口令、`
        + `${strings.includes(OVERRIDE_ADMIN) ? '有' : '没有'}注入的管理员口令。\n`
        + '    ※ 矩阵对但常量不对，说明矩阵绕开了常量自己读了一遍 env —— 那就还是两个真源。',
    );
    check(
      !strings.includes(ORIGINAL_DEMO) && !strings.includes(ORIGINAL_ADMIN),
      'L2.5 覆盖是「替换」而非「并存」',
      '导出字符串集合里仍存在原始口令 —— env 生效时不应同时导出旧值',
    );
  }

  /* ---- L3 反证：不设 env 时不应等于覆盖值（子进程，干净环境） ---- */
  const plainRun = runProbe(PROBE_CRED);
  check(
    plainRun.ok && plainRun.data && plainRun.data.accounts,
    'L3.1 子进程（不设 env）能正常加载模块',
    plainRun.ok
      ? `探针返回里找不到账号矩阵（accounts = ${JSON.stringify(plainRun.data && plainRun.data.accounts)}）`
      : `子进程失败：${plainRun.error}`,
  );

  if (plainRun.ok && plainRun.data && plainRun.data.accounts) {
    const acc = plainRun.data.accounts;
    const strings = Array.isArray(plainRun.data.strings) ? plainRun.data.strings : [];
    check(
      strings.includes(ORIGINAL_DEMO) && strings.includes(ORIGINAL_ADMIN),
      'L3.2 不设 env 时导出的是 seed.js 原始口令',
      `导出字符串集合里${strings.includes(ORIGINAL_DEMO) ? '有' : '没有'}原始演示口令、`
        + `${strings.includes(ORIGINAL_ADMIN) ? '有' : '没有'}原始管理员口令`,
    );
    check(
      !strings.includes(OVERRIDE_DEMO) && !strings.includes(OVERRIDE_ADMIN),
      'L3.3 反证 L2：不设 env 时**不**等于覆盖测试值',
      '干净子进程里出现了本次的覆盖值 —— L2 的通过是巧合，不是 env 生效',
    );
    check(
      acc.OWNER && acc.OWNER.password === ORIGINAL_DEMO && acc.ADMIN && acc.ADMIN.password === ORIGINAL_ADMIN,
      'L3.4 反证 L2：矩阵在不设 env 时回落原始口令',
      `OWNER ${brief(acc.OWNER && acc.OWNER.password)} / ADMIN ${brief(acc.ADMIN && acc.ADMIN.password)}`,
    );
  }

  /* ---- L5 反证：env 未污染 seed.js（带 env 子进程里直接 import seed.js） ---- */
  const seedRun = runProbe(PROBE_SEED, {
    [ENV_DEMO]: OVERRIDE_DEMO,
    [ENV_ADMIN]: OVERRIDE_ADMIN,
  });
  check(
    seedRun.ok && seedRun.data && Array.isArray(seedRun.data.strings),
    'L5.1 子进程（带 env）能直接加载 seed.js',
    seedRun.ok ? 'seed.js 探针返回结构异常' : `子进程失败：${seedRun.error}`,
  );

  if (seedRun.ok && seedRun.data && Array.isArray(seedRun.data.strings)) {
    const strings = seedRun.data.strings;
    check(
      strings.includes(ORIGINAL_DEMO) && strings.includes(ORIGINAL_ADMIN),
      'L5.2 反证：设了 env 时 seed.js 仍导出原始口令（纯函数未被污染）',
      `seed.js 导出里${strings.includes(ORIGINAL_DEMO) ? '有' : '没有'}原始演示口令、`
        + `${strings.includes(ORIGINAL_ADMIN) ? '有' : '没有'}原始管理员口令。\n`
        + '    ※ 若这里失败，说明 env 读取被挪进了 seed.js —— 那 createSeed() 就不再可重复、'
        + '      结果不再确定，必须挪回 shared/demo_credentials.mjs。',
    );
    check(
      !strings.includes(OVERRIDE_DEMO) && !strings.includes(OVERRIDE_ADMIN),
      'L5.3 反证：env 覆盖值没有渗进 seed.js',
      'seed.js 的导出里出现了 env 覆盖值 —— 说明 seed.js 读了 process.env',
    );
  }
} catch (e) {
  failures.push(
    `自检自身异常：${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n    ') : String(e)}`,
  );
}

/* ==========================================================================
 * 输出
 * ======================================================================== */

if (failures.length === 0) {
  console.log(
    `[selftest] PASS 层：L0 默认值 / L1 ADMIN / L2 env 覆盖 / L3 反证（不设 env）`
      + ` / L4 六角色矩阵 / L5 反证（seed.js 未被污染）`,
  );
  console.log('[selftest] PASS —— ' + passes.length + ' 通过 / 0 失败');
  console.log(`[selftest] 被测：shared/demo_credentials.mjs ← shared/seed.js。覆盖探针：${ENV_DEMO} / ${ENV_ADMIN}`);
} else {
  console.error(`[selftest] FAIL —— ${passes.length} 通过 / ${failures.length} 失败`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  console.error('[selftest] 先看 L0.1/L0.2 —— 若 seed.js 的 export 前缀都没落地，后面全是连带伤。');
  exitCode = 1;
}

process.exit(exitCode);
