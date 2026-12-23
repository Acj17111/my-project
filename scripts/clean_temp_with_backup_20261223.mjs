#!/usr/bin/env node
/**
 * scripts/clean_temp_with_backup_20261223.mjs · 清理临时产物目录（先备份 → 校验 → 再删 → 复核）
 *
 * ⚠️ 本脚本会**删除磁盘文件**（不可逆）：删除仓库内所有 `__pycache__/` 目录与 `*.ref/` 目录
 *    （位于 output/、scripts/ 等子目录下；`.gitignore` 第 55/94 行已忽略它们，不进 git）。
 *    默认是 dry-run（只打印不删除），加 `--apply` 才真正删除。
 *
 * 目标范围：
 *   · `**\/__pycache__/`      —— Python 字节码缓存（自动重建，删了无妨）
 *   · `**\/*.ref/`            —— 表格生成用「规格/构建脚本」目录（spec.mjs / build.py / verify.py 等）
 *
 * 还原路径（先备份再删，硬保证）：
 *   1. 删除前把将要删除的所有文件打进 `output/backup/clean_temp_<时间戳>.tar`（可用 `--backup-dir=` 改）
 *   2. 打包后**校验 tar 完整**（条目数 === 待删文件数；逐个可读出内容），校验不过 → 中止，不删任何东西
 *   3. 回滚命令（把备份解回原位）：
 *        `tar -xvf output/backup/clean_temp_<时间戳>.tar -C <仓库根目录>`
 *      （备份里的路径是相对仓库根的，如 `output/xxx.ref/spec.mjs`）
 *   4. 可用 `--restore <tar 路径>` 让本脚本代做解包（等价于上面的 tar 命令），再删备份可选 `--rm-tar`
 *   5. 保留策略：`--keep N` 只保留最近 N 份备份（默认 5；0 = 不限），删旧的
 *
 * 用法：
 *   node scripts/clean_temp_with_backup_20261223.mjs                 # dry-run：列出将删的目录/文件数/体积
 *   node scripts/clean_temp_with_backup_20261223.mjs --apply         # 真删（自动先备份 + 校验）
 *   node scripts/clean_temp_with_backup_20261223.mjs --apply --keep 3
 *   node scripts/clean_temp_with_backup_20261223.mjs --restore output/backup/clean_temp_xxx.tar
 *   node scripts/clean_temp_with_backup_20261223.mjs --targets __pycache__,ref   # 只清其中一类
 *   node scripts/clean_temp_with_backup_20261223.mjs --backup-dir=output/backup
 *
 * 退出码：0 成功（含 dry-run）；1 有步骤失败（打包/校验失败 → 未删任何文件）；2 参数错误/环境不可用
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------- 参数 ----------
const ARGS = process.argv.slice(2);
const has = (f) => ARGS.includes(f);
const val = (f, d) => {
  const i = ARGS.indexOf(f);
  if (i < 0) return d;
  const v = ARGS[i + 1];
  if (!v || v.startsWith('--')) { console.error(`\n[FAIL] ${f} 后需要跟一个值\n`); process.exit(2); }
  return v;
};
const argOf = (name) => {
  const hit = ARGS.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : '';
};

if (has('--help') || has('-h')) {
  const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  console.log(src.split('*/')[0].replace(/^\/\*\*?/, '').replace(/^ \* ?/gm, ''));
  process.exit(0);
}

const APPLY = has('--apply');
const KEEP = Number(val('--keep', '5')) || 0;
const BACKUP_DIR = path.resolve(ROOT, argOf('backup-dir') || path.join('output', 'backup'));
// --targets: 逗号分隔，可选 pycache / ref；不传 = 两类都清
const TARGETS = (argOf('targets') || 'pycache,ref').split(',').map((s) => s.trim()).filter(Boolean);
const RESTORE = val('--restore', '');

// ---------- 工具 ----------
function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024 * 1024, ...opts });
  return { code: r.status === null ? 1 : r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

/** 统一成 GNU tar 能接受的正斜杠相对路径（Windows path.join 给的 \ 分隔符 tar 不认） */
function posix(rel) {
  return rel.split(path.sep).join('/');
}

/** 递归收集要删的目录（按名字匹配），返回相对仓库根的路径 */
function findTargets() {
  const dirs = [];
  (function walk(rel) {
    const abs = path.join(ROOT, rel);
    let ents;
    try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const childRel = path.join(rel, e.name);
      const isPyc = e.name === '__pycache__';
      const isRef = e.name.endsWith('.ref');
      if ((isPyc && TARGETS.includes('pycache')) || (isRef && TARGETS.includes('ref'))) {
        dirs.push(childRel);
        continue; // 不再往里走（整目录删）
      }
      if (e.name === '.git' || e.name === 'node_modules') continue; // 不深入
      walk(childRel);
    }
  })('');
  return dirs.sort();
}

function listFiles(dirRel) {
  const out = [];
  (function walk(rel) {
    let ents;
    try { ents = fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const child = path.join(rel, e.name);
      if (e.isDirectory()) walk(child);
      else out.push(child);
    }
  })(dirRel);
  return out;
}

/** 打包（tar）；返回 { tarPath, entries } 或抛错
 * 【Windows 路径】GNU tar 会把 `D:\...` 的盘符当远程主机名（Cannot connect to D:），
 * 所以传路径时一律用**相对当前目录**的相对路径，避免盘符被当 host。 */
function makeTar(files, tarPath) {
  fs.mkdirSync(path.dirname(tarPath), { recursive: true });
  const relTar = path.relative(ROOT, tarPath);
  const r = sh('tar', ['-cf', posix(relTar), '-C', ROOT, ...files.map(posix)], { maxBuffer: 256 * 1024 * 1024 });
  if (r.code !== 0) throw new Error(`tar 打包失败：${r.err || r.out}`);
  return tarPath;
}

/** 校验 tar：成员数 === 期望文件数，且每个成员都能读出内容 */
function verifyTar(tarPath, expectFiles) {
  const relTar = path.relative(ROOT, tarPath);
  const r = sh('tar', ['-tf', posix(relTar)]);
  if (r.code !== 0) return { ok: false, reason: 'tar -tf 失败：' + (r.err || r.out) };
  const names = r.out.split('\n').map((s) => s.trim()).filter(Boolean);
  if (names.length !== expectFiles.length) {
    return { ok: false, reason: `tar 条目数 ${names.length} ≠ 待删文件数 ${expectFiles.length}` };
  }
  // 逐个读出（tar -xOf），确认不是空文件/损坏
  let total = 0;
  for (const n of names) {
    const x = sh('tar', ['-xOf', posix(relTar), n], { maxBuffer: 32 * 1024 * 1024 });
    if (x.code !== 0) return { ok: false, reason: `成员读不出：${n}` };
    total += Buffer.byteLength(x.out, 'utf8');
  }
  return { ok: true, names, totalBytes: total };
}

function rmrf(abs) {
  fs.rmSync(abs, { recursive: true, force: true });
}

// ---------- restore 模式 ----------
if (RESTORE) {
  const tarPath = path.resolve(ROOT, RESTORE);
  if (!fs.existsSync(tarPath)) { console.error(`[FAIL] 备份不存在：${tarPath}`); process.exit(2); }
  const r = sh('tar', ['-xvf', posix(path.relative(ROOT, tarPath)), '-C', '.'], { maxBuffer: 256 * 1024 * 1024 });
  if (r.code !== 0) { console.error('[FAIL] 还原失败：' + (r.err || r.out)); process.exit(1); }
  console.log(`✓ 已从 ${path.relative(ROOT, tarPath)} 还原到仓库根目录`);
  if (has('--rm-tar')) { fs.unlinkSync(tarPath); console.log(`✓ 已删除备份 ${path.relative(ROOT, tarPath)}`); }
  process.exit(0);
}

// ---------- 主流程 ----------
const dirs = findTargets();
const files = [];
for (const d of dirs) files.push(...listFiles(d));
let totalSize = 0;
for (const f of files) { try { totalSize += fs.statSync(path.join(ROOT, f)).size; } catch {} }

console.log('============================================================');
console.log('  临时产物清理（先备份 → 校验 → 删除 → 复核）');
console.log('------------------------------------------------------------');
console.log(`  仓库根目录 : ${ROOT}`);
console.log(`  目标类型   : ${TARGETS.join(', ')}`);
console.log(`  命中目录   : ${dirs.length} 个`);
console.log(`  命中文件   : ${files.length} 个（${(totalSize / 1024).toFixed(1)} KB）`);
console.log(`  备份目录   : ${path.relative(ROOT, BACKUP_DIR)}`);
console.log(`  模式       : ${APPLY ? 'APPLY（真删）' : 'dry-run（只预览）'}`);
console.log('============================================================\n');

for (const d of dirs) console.log('  [dir] ' + d);
if (!dirs.length) {
  console.log('没有命中任何目录，结束。');
  process.exit(0);
}

if (!APPLY) {
  console.log('\n以上为预览。确认后加 --apply 执行（会先自动备份再删）：');
  console.log(`  node scripts/clean_temp_with_backup_20261223.mjs --apply`);
  process.exit(0);
}

// 1) 备份
const tarPath = path.join(BACKUP_DIR, `clean_temp_${stamp()}.tar`);
try {
  makeTar(files, tarPath);
} catch (e) {
  console.error(`[FAIL] 备份失败，未删除任何文件：${e.message}`);
  process.exit(1);
}
console.log(`\n[1/3] 已备份：${path.relative(ROOT, tarPath)}（${(fs.statSync(tarPath).size / 1024).toFixed(1)} KB）`);

// 2) 校验备份完整
const v = verifyTar(tarPath, files);
if (!v.ok) {
  console.error(`[FAIL] 备份校验未通过，未删除任何文件：${v.reason}`);
  console.error(`       备份保留在 ${path.relative(ROOT, tarPath)}，可人工检查`);
  process.exit(1);
}
console.log(`[2/3] 备份校验通过：${v.names.length} 个条目，解压 ${(v.totalBytes / 1024).toFixed(1)} KB`);

// 3) 删除 + 复核
let deleted = 0;
for (const d of dirs) {
  try { rmrf(path.join(ROOT, d)); deleted++; } catch (e) { console.error(`[WARN] 删除失败 ${d}: ${e.message}`); }
}
console.log(`[3/3] 已删除 ${deleted}/${dirs.length} 个目录（${files.length} 个文件）`);

// 复核
const left = findTargets();
console.log(`  复核：剩余命中目录 ${left.length} 个${left.length ? '（★ 有残留）' : '（✓ 已清空）'}`);
for (const d of left.slice(0, 10)) console.log('    [残留] ' + d);

// 保留策略
if (KEEP > 0) {
  const tars = fs.readdirSync(BACKUP_DIR).filter((f) => /^clean_temp_\d{8}-\d{6}\.tar$/.test(f)).sort();
  const drop = tars.slice(0, Math.max(0, tars.length - KEEP));
  for (const f of drop) fs.unlinkSync(path.join(BACKUP_DIR, f));
  if (drop.length) console.log(`  备份保留最近 ${KEEP} 份，已清掉较旧 ${drop.length} 份：${drop.join(', ')}`);
}

console.log(`\n完成。回滚命令：tar -xvf ${path.relative(ROOT, tarPath)} -C ${ROOT}`);
process.exit(left.length ? 1 : 0);
