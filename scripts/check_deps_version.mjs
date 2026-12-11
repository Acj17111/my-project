#!/usr/bin/env node
/**
 * 依赖版本一键检查（只读）
 *
 * 为什么需要：本项目因「没查 dist-tags 就按 package.json 推断」误判过一次 ——
 * 把「我们锁的 dev 版」当成了「平台上只有 dev 版」，白挂了一轮待办。
 * 这个脚本把那次教训固化成一条命令，升级前跑一次即可。
 *
 * 检查顺序（强制，对应长期记忆里立的规）：
 *   ① npm view <pkg> dist-tags      ← 上游发布状态（第一手依据）
 *   ② npm view <pkg> time --json    ← 各版本发布时间
 *   ③ 读取 package.json / lock / node_modules  ← 项目当前状态（仅用于对比，不作判断依据）
 *   ④ 比对，给出结论
 *
 * 核心原则：
 *   「项目当前状态」与「上游发布状态」是两个事实来源。
 *   package.json 只说我们锁了什么，不说仓库里有什么。
 *   判断一律以上游 dist-tags 为准。
 *
 * 运行：
 *   node scripts/check_deps_version.mjs                  # 检查全部（默认）
 *   node scripts/check_deps_version.mjs --pkg <name>     # 只查某个包
 *   node scripts/check_deps_version.mjs --offline        # 跳过网络，只读本地状态
 *
 * 退出码（三档，供 CI 与人工区分）：
 *   0  已声明版本 = dist-tags.latest，且四处一致        ← 健康
 *   1  存在偏差（落后 / 用了非 latest / 三处不一致）    ← 需处理
 *   2  脚本执行异常（npm 不可用、网络失败、JSON 解析失败）← 环境问题，不是依赖问题
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXIT_OK = 0;
const EXIT_DRIFT = 1;
const EXIT_UNEXPECTED = 2;

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const argv = process.argv.slice(2);
const OFFLINE = argv.includes('--offline');
const pkgFilterIdx = argv.indexOf('--pkg');
const PKG_FILTER = pkgFilterIdx >= 0 ? argv[pkgFilterIdx + 1] : null;

/**
 * 定位 npm 的 JS 入口，用 node 直接执行。
 *
 * 为什么不用 execFileSync('npm', ...)：
 *   ① Windows 上 npm 是 npm.cmd，execFileSync 不补 PATHEXT → spawnSync npm ENOENT
 *   ② 改成 'npm.cmd' 又报 EINVAL —— Node 在 Windows 上不允许直接 exec .cmd/.bat
 *   ③ shell:true 能绕过，但参数经 shell 解释，包名含特殊字符即有注入风险
 *
 * 正解：找到 npm 包里的 npm-cli.js，用当前 node 进程执行它。
 *      纯 JS 入口，跨平台一致，无 shell 参与。
 */
function locateNpmCli() {
  // 常见布局：<node>/node_modules/npm/bin/npm-cli.js
  //          <node>/lib/node_modules/npm/bin/npm-cli.js
  const candidates = [
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  // 兜底：从 PATH 里的 npm 反推
  try {
    const which = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(which, ['npm'], { encoding: 'utf8', timeout: 10000 }).split(/\r?\n/)[0].trim();
    const guess = path.join(path.dirname(out), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (fs.existsSync(guess)) return guess;
  } catch { /* 继续返回 null */ }
  return null;
}

const NPM_CLI = locateNpmCli();

/**
 * 【仅供自检的注入点】环境变量 `WB_SELFTEST_DEPS_VIEW_INJECT` 指向一个 JSON 文件时，
 * 用该文件的记录**代替** `npm view` 的返回值；不设该变量时本脚本行为与原版逐字节一致。
 *
 * ⚠️ CI / 生产环境**禁止**设置该变量。若出现，视为配置错误。
 *    它能把 latest 伪造成任意值 —— 体检会把伪造值当真而报出假 PASS。
 *    为此 `scripts/verify_all_20261207.mjs` 调用本脚本时**主动剥离这两个变量**
 *    （见该文件 run() 的 stripEnv 参数），所以体检那条路结构上不受影响。
 *
 * 为什么需要：`OK` / `NOT_EXACT` / `DRIFT` / `NO_LATEST` / `UNKNOWN` 五种判定都要求
 * `distTags.latest` 有值（或查询抛错），而 `--offline` 会在取到 latest 之前就短路成
 * `LOCAL_ONLY`。也就是说**离线模式一条都测不到**它们 —— 而「`NOT_EXACT` 优先于 `DRIFT`」
 * 恰恰是本检查最容易写反的判据（写反了提示的处置动作就是错的）。
 * 本地假 registry 不可行（`npm view` 由 npm 自己实现），所以在「查上游」这一步开一个口子。
 *
 * 注入的边界（刻意收紧）：
 *   · 只替换「`npm view` 返回什么字符串」，**判定逻辑一行都不动**；
 *   · 注入文件按包名索引，形状 `{ "<pkg>": { distTags, time, unpackedSize, error } }`，
 *     `error` 非空即模拟查询失败（用于触达 `UNKNOWN`）；
 *   · 生效时会在输出里打显著标记（见 main 开头），让误触发**一眼可见**；
 *   · 不设环境变量时，本文件下方 `npmView()` 走的仍是原来那条 execFileSync。
 *
 * 【为什么名字带 WB_SELFTEST_ 前缀】原名叫 DEPS_VIEW_INJECT，过于通用，
 * 与外部环境变量撞名的概率不低。加前缀后误触发的可能性趋近于零。
 * 旧名仍被接受（见下方 legacy），避免历史自检/文档立刻失效，但会额外警告。
 */
function resolveInjectPath() {
  const cur = process.env.WB_SELFTEST_DEPS_VIEW_INJECT;
  if (cur) return { path: cur, legacy: false };
  const old = process.env.DEPS_VIEW_INJECT;
  if (old) return { path: old, legacy: true };
  return { path: null, legacy: false };
}

const INJECT = resolveInjectPath();
let VIEW_INJECT = null;
if (INJECT.path) {
  try {
    VIEW_INJECT = JSON.parse(fs.readFileSync(INJECT.path, 'utf8'));
  } catch (e) {
    // 注入文件读不到是「自检自己配错了」，按环境异常退出，不与依赖问题混淆
    console.error(`[deps] DEPS_VIEW_INJECT 读取失败：${e && e.message ? e.message : e}`);
    process.exit(EXIT_UNEXPECTED);
  }
}

/**
 * 用注入文件里的记录伪造一次 `npm view` 的 stdout（形态与真 npm 一致：JSON 或纯文本）。
 *
 * @param {string[]} args 与 npmView 收到的参数一致：['view', 包名, 字段, '--json'?]
 * @returns {string} 伪造成 npm 的 stdout（已 trim）
 */
function injectedView(args) {
  const [, name, field] = args;
  const entry = VIEW_INJECT[name];
  if (!entry) throw new Error(`DEPS_VIEW_INJECT 里没有 ${name} 的记录（自检夹具漏了一条）`);
  if (entry.error) throw new Error(entry.error);
  if (field === 'dist-tags') return JSON.stringify(entry.distTags || {});
  if (field === 'time') return JSON.stringify(entry.time || {});
  if (field === 'dist.unpackedSize') return entry.unpackedSize == null ? '' : String(entry.unpackedSize);
  throw new Error(`DEPS_VIEW_INJECT 不认识字段 ${field}`);
}

/** 跑 npm 命令并返回 stdout；失败抛错（由上层转成退出码 2） */
function npmView(args, timeout = 45000) {
  // npm view 在某些环境会因代理变量报错，这里显式剔除
  const env = { ...process.env };
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'npm_config_proxy', 'npm_config_https_proxy']) {
    delete env[k];
  }
  if (VIEW_INJECT) return injectedView(args); // ← 仅自检用；不设 DEPS_VIEW_INJECT 时不会走到这里
  if (!NPM_CLI) {
    throw new Error('找不到 npm-cli.js，无法执行 npm view（可用 --offline 跳过联网检查）');
  }
  return execFileSync(process.execPath, [NPM_CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function npmViewJson(args) {
  const out = npmView(args);
  // npm 偶尔会在 JSON 前打印警告，从第一个 { 或 [ 开始解析
  const start = out.search(/[{[]/);
  if (start < 0) throw new Error(`npm view 未返回 JSON：${out.slice(0, 120)}`);
  return JSON.parse(out.slice(start));
}

/** 读取项目当前状态（不联网） */
function readLocalState(pkgName) {
  const r = { declared: null, locked: null, installed: null };
  const pkgPath = path.join(ROOT, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      if (pkg[field] && pkg[field][pkgName]) {
        r.declared = pkg[field][pkgName];
        r.field = field;
        break;
      }
    }
  }
  const lockPath = path.join(ROOT, 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const entry = (lock.packages || {})[`node_modules/${pkgName}`];
    if (entry) r.locked = entry.version;
  }
  const instPath = path.join(ROOT, 'node_modules', pkgName, 'package.json');
  if (fs.existsSync(instPath)) {
    try {
      r.installed = JSON.parse(fs.readFileSync(instPath, 'utf8')).version;
    } catch { /* 损坏的 package.json 视为未安装 */ }
  }
  return r;
}

/** 是否为精确版本（非 range / 非 tag） */
function isExactSemver(v) {
  return !!v && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(v);
}

/** 列出声明里用到的 range 符号，用于提示 */
function rangeSymbol(v) {
  const m = v && v.match(/^[\^~><=*]/);
  return m ? m[0] : null;
}

function fmtBytes(n) {
  if (!Number.isFinite(n)) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// ── 主流程 ────────────────────────────────────────────────────────────

function main() {
  const pkgPath = path.join(ROOT, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    console.error('[deps] 找不到 package.json');
    return EXIT_UNEXPECTED;
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

  // 收集要检查的包：默认全部 deps
  const names = new Set();
  for (const field of ['dependencies', 'devDependencies']) {
    for (const n of Object.keys(pkg[field] || {})) names.add(n);
  }
  let targets = [...names].sort();
  if (PKG_FILTER) {
    if (!targets.includes(PKG_FILTER)) {
      console.error(`[deps] package.json 里没有依赖 ${PKG_FILTER}`);
      console.error(`        现有依赖：${targets.join(', ') || '（无）'}`);
      return EXIT_UNEXPECTED;
    }
    targets = [PKG_FILTER];
  }
  if (!targets.length) {
    console.log('[deps] package.json 没有依赖，无需检查');
    return EXIT_OK;
  }

  console.log('='.repeat(62));
  console.log('依赖版本检查' + (OFFLINE ? '（离线模式：跳过 dist-tags 查询）' : ''));
  console.log('='.repeat(62));

  // 【注入生效时必须一眼可见】否则误触发时人只会看到「latest=9.9.9」这种可疑数字，
  // 却不明白为什么和 package.json 对不上。用井号框起来，避免被当成普通说明行略过。
  if (VIEW_INJECT) {
    console.log('');
    console.log('#'.repeat(62));
    console.log('## ⚠ 使用注入数据（WB_SELFTEST_DEPS_VIEW_INJECT），不是真实上游状态');
    console.log(`## 注入文件：${INJECT.path}`);
    if (INJECT.legacy) {
      console.log('## ⚠ 你用的是旧变量名 DEPS_VIEW_INJECT，请改用 WB_SELFTEST_DEPS_VIEW_INJECT');
    }
    console.log('## 本输出仅用于自检；CI / 生产环境看到这几行即为配置错误。');
    console.log('#'.repeat(62));
    console.log('');
  }
  console.log('规则：判断版本一律以 npm dist-tags 为准，');
  console.log('      package.json / node_modules 仅作「项目当前状态」用于对比。\n');

  const results = [];
  let unexpected = null;

  for (const name of targets) {
    const local = readLocalState(name);
    const row = { name, local, remote: null, verdict: null, notes: [] };

    if (!OFFLINE) {
      try {
        row.remote = {
          distTags: npmViewJson(['view', name, 'dist-tags', '--json']),
          time: npmViewJson(['view', name, 'time', '--json']),
        };
        row.remote.unpackedSize = Number(npmView(['view', name, 'dist.unpackedSize'])) || null;
      } catch (e) {
        unexpected = `查询 ${name} 失败：${e && e.message ? e.message : e}`;
        row.verdict = 'UNKNOWN';
        results.push(row);
        continue;
      }
    }

    const latest = row.remote?.distTags?.latest ?? null;
    const declared = local.declared;

    // ── 判定 ──
    if (!latest) {
      row.verdict = OFFLINE ? 'LOCAL_ONLY' : 'NO_LATEST';
    } else if (!isExactSemver(declared)) {
      row.verdict = 'NOT_EXACT';
      row.notes.push(`声明为 ${declared}${rangeSymbol(declared) ? `（含 range 符号 ${rangeSymbol(declared)}）` : '（tag 或非语义化版本）'}`);
      row.notes.push('托管/生产依赖应锁精确版本，避免自动跳到未经验证的构建');
    } else if (declared !== latest) {
      row.verdict = 'DRIFT';
      row.notes.push(`声明 ${declared} ≠ latest ${latest}`);
    } else {
      row.verdict = 'OK';
    }

    // ── 三处一致性（与版本是否最新独立判断）──
    const trio = [declared, local.locked, local.installed].filter(Boolean);
    if (new Set(trio).size > 1) {
      row.notes.push(`三处不一致：声明 ${declared ?? '-'} / lock ${local.locked ?? '-'} / 实装 ${local.installed ?? '-'}`);
      row.notes.push('执行 npm install 使 lock 与 node_modules 对齐');
      // 本地不一致是硬问题，任何判定都应升级为 LOCK_MISMATCH。
      // 原写法只处理 'OK'，导致离线模式（verdict=LOCAL_ONLY）时漏判，
      // 明明不一致却报「全部健康」—— 实测踩到。
      if (row.verdict !== 'UNKNOWN') row.verdict = 'LOCK_MISMATCH';
    }
    if (!local.installed) {
      row.notes.push('node_modules 中未安装，执行 npm install');
    }

    results.push(row);
  }

  // ── 输出 ──
  for (const r of results) {
    const badge = {
      OK: '✓ 健康',
      DRIFT: '⚠ 落后',
      NOT_EXACT: '⚠ 非精确',
      LOCK_MISMATCH: '⚠ 不一致',
      NO_LATEST: '⚠ 无 latest',
      LOCAL_ONLY: '– 仅本地',
      UNKNOWN: '✗ 查询失败',
    }[r.verdict] || r.verdict;

    console.log(`【${r.name}】${badge}`);
    console.log(`  项目声明 : ${r.local.declared ?? '（未声明）'}`);
    console.log(`  lock     : ${r.local.locked ?? '-'}`);
    console.log(`  实装     : ${r.local.installed ?? '-'}`);
    if (r.remote) {
      const tags = r.remote.distTags || {};
      console.log(`  dist-tags: ${Object.entries(tags).map(([k, v]) => `${k}=${v}`).join('  ')}`);
      if (tags.latest) {
        const t = r.remote.time?.[tags.latest];
        console.log(`  latest   : ${tags.latest}${t ? `  （发布于 ${t.replace('T', ' ').slice(0, 19)}）` : ''}`);
      }
      if (r.remote.unpackedSize) console.log(`  体积     : ${fmtBytes(r.remote.unpackedSize)}`);
    }
    for (const n of r.notes) console.log(`  · ${n}`);
    console.log();
  }

  if (unexpected) {
    console.error(`[deps] ${unexpected}`);
    console.error('[deps] 这属于「检查没跑起来」，不是依赖有问题。');
    console.error('[deps] 若为网络问题，可先用 --offline 只核对本地三处一致性。');
    return EXIT_UNEXPECTED;
  }

  // ── 汇总 ──
  // LOCAL_ONLY 表示「离线模式没查上游」，它不代表本地一致 ——
  // 若本地三处不一致，verdict 仍是 LOCK_MISMATCH 而非 LOCAL_ONLY；
  // 但若只查了本地且一致，则应算健康。故此处按「是否已被判为健康」过滤。
  const bad = results.filter((r) => {
    if (r.verdict === 'OK') return false;
    if (r.verdict === 'LOCAL_ONLY') return false; // 离线且三处一致；不一致已被升级为 LOCK_MISMATCH
    return true;
  });
  console.log('-'.repeat(62));
  if (!bad.length) {
    const scope = OFFLINE
      ? '本地一致（离线模式未校验是否等于 latest）'
      : `均等于 dist-tags.latest 且三处一致`;
    console.log(`结论：全部健康（${results.length} 个依赖${scope}）`);
    return EXIT_OK;
  }
  console.log(`结论：${bad.length} / ${results.length} 个依赖需要处理`);
  for (const r of bad) console.log(`  · ${r.name}: ${r.verdict}`);
  console.log('\n提示：确认为可升级后，改 package.json 里的版本号再执行 npm install。');
  console.log('      升级前建议先比对代码差异，确认不是「只差版本号」。');
  return EXIT_DRIFT;
}

let code;
try {
  code = main();
} catch (e) {
  console.error('[deps] 脚本执行异常：');
  console.error('  ' + (e && e.stack ? e.stack : e));
  code = EXIT_UNEXPECTED;
}
process.exit(code);
