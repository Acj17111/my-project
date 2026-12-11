/**
 * tests/helpers_v2.mjs · Phase 3 专项测试公共辅助（qa-engineer）
 *
 * 说明：本文件不匹配 npm test 的 `tests/*.test.mjs` glob，不会被当作用例执行，
 *       仅被 tests/test_*_v2.mjs 与 tests/perf_v2.test.mjs 导入。
 *
 * 关注点：flow.js 的每日归档 / 封存包 / 备份适配层落盘在「仓库根目录」的
 * archive/ 与 backups/ 下（与 dataDir 无关）。为避免测试污染工作区，
 * 提供 artifactSnapshot / artifactRestore：测试前快照、测试后恢复原状。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpsEngine } from '../shared/engine.js';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));

export function tmpDataDir(prefix = 'wb_v2_') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix + Date.now() + '_'));
}

/**
 * 建一个隔离的引擎实例，返回 { engine, dataDir }。
 *
 * 【接口说明】返回的是**对象而非 engine 本身** —— 有 11 个测试文件写的是
 * `const { engine, dataDir } = makeEngine(...)`，需要 dataDir 来检查落盘产物。
 * 若把返回值改成裸 engine，这 11 个文件全要改，且它们再也拿不到 dataDir。
 *
 * 【那 210 处 `const engine = makeEngine(...)` 怎么办】见下面的 makeIsolatedEngine()：
 * 它返回裸 engine，专供「不需要 dataDir」的调用方。
 *
 * @param {string} [prefix] 临时目录前缀（便于出错时认出是哪个测试留下的）
 * @param {() => string} [now] 时钟函数；不传则用引擎默认的真实时钟
 */
export function makeEngine(prefix, now) {
  const dataDir = tmpDataDir(prefix);
  return { engine: new OpsEngine({ dataDir, ...(now ? { now } : {}) }), dataDir };
}

/**
 * 建一个隔离的引擎实例，**直接返回 OpsEngine**（不包一层对象）。
 *
 * 2026-12-11 新增。原因：13 个测试文件原先各自写了一份本地 makeEngine，
 * 全部返回裸 engine，调用点写的是 `const engine = makeEngine()`（共 210 处），
 * 甚至直接 `makeEngine().d.xxx`。把这些调用点全部改成解构 `{ engine } = ...`
 * 要动 210 行，收益为零、风险不小。
 *
 * 所以两种形态各留一个入口：要 dataDir 用 makeEngine，只要 engine 用本函数。
 *
 * @param {string} [prefix] 临时目录前缀
 * @param {() => string | string} [now] 时钟。**接受函数或字符串**：
 *        13 处本地实现里两者都有（`now: () => NOW` 与 `now: now` 各半），
 *        统一在这里归一化，避免调用方每次都包一层箭头函数。
 * @param {(dir: string) => void} [trackDir] 可选：把临时目录登记到调用方的清理数组。
 *        各测试文件用的是各自的 TMP_DIRS / TMP 数组，命名不统一，
 *        无法在此硬编码；传个回调用最少的耦合度解决。
 * @returns {OpsEngine}
 */
export function makeIsolatedEngine(prefix, now, trackDir) {
  const dataDir = tmpDataDir(prefix);
  if (typeof trackDir === 'function') trackDir(dataDir);

  // now 归一化：字符串包装成函数，函数原样用，都不传则交给引擎默认（真实时间）。
  const nowFn = typeof now === 'string' ? () => now : now;
  return new OpsEngine({ dataDir, ...(nowFn ? { now: nowFn } : {}) });
}

/**
 * 建一个**时钟可变**的隔离引擎，返回 { engine, dir, setClock }。
 *
 * 2026-12-11 新增。供需要在测试中途改时间的用例（例如 verif
 * 「同一周期内两次动作的排序」必须在运行期把 clock 往前推）。
 *
 * 【为什么不并进 makeIsolatedEngine】那边返回裸 engine，调用方写
 * `const engine = makeEngine()`。要让 setClock 可用就得返回对象，
 * 这会改变返回类型 —— 210 处调用全要改。所以单独一个入口，
 * 只有真正需要拨钟的文件用它。
 *
 * @param {string} [prefix]
 * @param {string|(() => string)} [startNow] 起始时刻
 * @param {(dir: string) => void} [trackDir]
 * @returns {{engine: OpsEngine, dir: string, setClock: (v: string) => void}}
 */
export function makeClockEngine(prefix, startNow, trackDir) {
  const dir = tmpDataDir(prefix);
  if (typeof trackDir === 'function') trackDir(dir);

  let clock = typeof startNow === 'string' ? startNow : (startNow ? startNow() : new Date().toISOString());
  const engine = new OpsEngine({ dataDir: dir, now: () => clock });
  return { engine, dir, setClock: (v) => { clock = v; } };
}


/** 进程内直连引擎（不走 HTTP 层） */
export function req(engine, method, p, body, token, query, headers) {
  return engine.request({
    method, path: p, body: body || {}, query: query || {},
    headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(headers || {}),
    },
  });
}

export function login(engine, username, password) {
  const r = engine.request({
    method: 'POST', path: '/api/auth/login',
    body: { username, password }, headers: {},
  });
  if (r.status !== 200 || !r.body.data || !r.body.data.token) {
    throw new Error(`登录失败 ${username}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
  return r.body.data.token;
}

/**
 * 铸造一个会话 token（绕过登录，直接写 engine.d.sessions）。
 *
 * 为什么不走 login()：login 需要明文口令，而测试不该依赖 demo 口令 ——
 * 口令一改全部测试都挂，且会把密码带进测试代码。直接写 sessions 只依赖
 * 「账号存在」这一事实，与口令无关。
 *
 * 【为什么抽到 helpers】2026-12-11 合并。此前 14 个测试文件各写了一份 mint()，
 * 差异只在三处（见下面三个可选参数）。7 份甚至是逐字相同。
 * 分散的危害不是行数，而是**语义漂移**：这是安全相关逻辑（token 格式、
 * 过期时间），某次只改了一份（例如统一 token 格式或修正过期判定），
 * 其余 13 份仍用旧逻辑 —— 各自都能通过，但测的已不是同一件事。
 *
 * @param {object} engine   OpsEngine 实例
 * @param {string} username 账号用户名（在 groupAccounts 或 users 里查）
 * @param {object} [opts]
 * @param {string} [opts.now]        会话创建时间。默认 new Date().toISOString()。
 *                                   固定时钟的测试要传，否则 createdAt 随真实时间漂移。
 * @param {string} [opts.expiresAt]  过期时间。默认 now + 1 小时。
 *                                   固定时钟的测试必须显式传一个远期值，
 *                                   否则 principal() 会判过期。
 * @param {boolean} [opts.uniqueToken] 是否在 token 里加随机后缀。默认 false。
 *                                   需要「同一账号铸造多个不同会话」时传 true
 *                                   （例如测试多会话隔离、或避免复用同一 token 掩盖 bug）。
 * @returns {{token: string, acc: object}}
 * @throws {Error} 账号不存在 —— 这是测试夹具错误，必须立刻失败而不是返回 undefined
 */
export function mint(engine, username, opts = {}) {
  const { now, expiresAt, uniqueToken = false } = opts;

  // 两处查找：普通账号在 groupAccounts，管理员等可能在 users。
  // 顺序不能反 —— groupAccounts 是业务账号的主表。
  const acc = engine.d.groupAccounts.find((a) => a.username === username)
    || engine.d.users.find((u) => u.username === username);
  if (!acc) {
    throw new Error(`seed 里应有账号 ${username}`);
  }

  const createdAt = now || new Date().toISOString();
  const expires = expiresAt || new Date(Date.now() + 3600 * 1000).toISOString();
  const token = uniqueToken
    ? `tok-${username}-${Math.random().toString(36).slice(2, 8)}`
    : `tok-${username}`;

  engine.d.sessions[token] = { userId: acc.id, createdAt, expiresAt: expires };
  return { token, acc };
}

/* ---------------- 工作区落盘产物的快照与恢复 ---------------- */

const ARTIFACT_DIRS = [
  path.join(ROOT, 'archive', 'sealed'),
  path.join(ROOT, 'archive', 'daily'),
  path.join(ROOT, 'archive', 'files'),
  path.join(ROOT, 'backups', 'cloud-sim'),
];

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p));
    else out.push(p);
  }
  return out;
}

export function artifactSnapshot() {
  // 内容级快照：除文件清单外记录每个文件的内容（均为小文件，全量读入开销可忽略）。
  // 恢复时既能删除测试新建文件，也能回写被测试覆写的既有文件（如演示日归档 texts.json），
  // 避免跨轮累积内容污染。注意：若上一轮运行被中断留下泄漏文件，本轮快照会将其视为
  // 既有文件——残留需人工清理（见报告工程注意事项）。
  const snap = { index: null, files: new Map() };
  for (const dir of ARTIFACT_DIRS) {
    for (const f of walkFiles(dir)) snap.files.set(f, fs.readFileSync(f));
  }
  const idx = path.join(ROOT, 'backups', 'backup-index.jsonl');
  snap.index = fs.existsSync(idx) ? fs.readFileSync(idx) : null;
  return snap;
}

export function artifactRestore(snap) {
  for (const dir of ARTIFACT_DIRS) {
    for (const f of walkFiles(dir)) {
      if (!snap.files.has(f)) {
        try { fs.rmSync(f, { force: true }); } catch { /* ignore */ }
      } else {
        try {
          const cur = fs.readFileSync(f);
          if (!cur.equals(snap.files.get(f))) fs.writeFileSync(f, snap.files.get(f));
        } catch { /* ignore */ }
      }
    }
  }
  const idx = path.join(ROOT, 'backups', 'backup-index.jsonl');
  try {
    if (snap.index === null) { if (fs.existsSync(idx)) fs.rmSync(idx, { force: true }); }
    else fs.writeFileSync(idx, snap.index);
  } catch { /* ignore */ }
  // 清掉本测试新建的空目录（快照中已存在的目录不动）
  for (const dir of ARTIFACT_DIRS) {
    const prune = (d) => {
      if (!fs.existsSync(d)) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) prune(path.join(d, e.name));
      }
      if (d !== dir && fs.existsSync(d) && fs.readdirSync(d).length === 0) {
        try { fs.rmdirSync(d); } catch { /* ignore */ }
      }
    };
    prune(dir);
  }
}
