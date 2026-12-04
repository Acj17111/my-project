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

export function makeEngine(prefix, now) {
  const dataDir = tmpDataDir(prefix);
  return { engine: new OpsEngine({ dataDir, ...(now ? { now } : {}) }), dataDir };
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
