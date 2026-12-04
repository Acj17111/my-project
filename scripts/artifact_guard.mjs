#!/usr/bin/env node
/**
 * scripts/artifact_guard.mjs · 验证脚本工程卫生守卫（backend-engineer）
 *
 * 目的：verify_release / verify_d10_evidence / verify_qa_fixes 等验证脚本会经
 * shared/flow.js 在仓库根 archive/ 与 backups/ 落盘（每日归档 / 封存包 / 云端模拟备份 /
 * backup-index.jsonl），跑完若不清理即成为仓库泄漏（data/ 为空可佐证非业务数据）。
 *
 * 用法（内容级快照/恢复，标准 = 跑后与跑前逐文件字节一致）：
 *   import { snapshotArtifacts, restoreArtifacts } from './artifact_guard.mjs';
 *   const snap = snapshotArtifacts();
 *   process.on('exit', () => { const g = restoreArtifacts(snap); console.log(...); });
 *
 * 恢复语义：删除跑动期间新增的文件；回写被覆写/被追加的文件（如 backup-index.jsonl）；
 * 清理跑动期间新建的空目录。快照中不存在且跑后仍缺失的目录不重建。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
const GUARD_DIRS = [
  path.join(ROOT, 'archive'),
  path.join(ROOT, 'backups'),
];

function walkFiles(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

function walkDirs(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const p = path.join(dir, e.name);
    out.push(p);
    walkDirs(p, out);
  }
  return out;
}

export function snapshotArtifacts() {
  const files = new Map();
  for (const dir of GUARD_DIRS) {
    for (const f of walkFiles(dir)) {
      files.set(f, fs.readFileSync(f));
    }
  }
  const dirs = new Set();
  for (const dir of GUARD_DIRS) for (const d of walkDirs(dir)) dirs.add(d);
  return { files, dirs };
}

export function restoreArtifacts(snap) {
  const removed = [];
  const restored = [];
  // ① 删除跑动期间新增的文件
  for (const dir of GUARD_DIRS) {
    for (const f of walkFiles(dir)) {
      if (!snap.files.has(f)) {
        try { fs.rmSync(f, { force: true }); removed.push(path.relative(ROOT, f)); } catch { /* ignore */ }
      }
    }
  }
  // ② 回写被覆写/被追加/被删除的快照文件（字节级一致）
  for (const [f, buf] of snap.files) {
    let cur = null;
    try { cur = fs.readFileSync(f); } catch { /* missing */ }
    if (!cur || !cur.equals(buf)) {
      try {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, buf);
        restored.push(path.relative(ROOT, f));
      } catch { /* ignore */ }
    }
  }
  // ③ 清理跑动期间新建的空目录（快照中已存在的目录不动）
  for (const dir of GUARD_DIRS) {
    const all = walkDirs(dir).sort((a, b) => b.length - a.length); // 自底向上
    for (const d of all) {
      if (snap.dirs.has(d)) continue;
      try {
        if (fs.existsSync(d) && fs.readdirSync(d).length === 0) fs.rmdirSync(d);
      } catch { /* ignore */ }
    }
  }
  return { removed, restored };
}
