#!/usr/bin/env node
/**
 * scripts/t5_autoapply_20270102.mjs · T5 改完自动生效（守护进程）
 *
 * 用途：`q5_env.txt`（或 `--env-file` 指定的文件）里换了 key/模型/endpoint 之后，
 *   不必手工再跑一遍 P0 链 —— 本脚本轮询该文件的修改时间，发现变化就自动执行
 *   `t5_p0_run_20270102.mjs --force`：重启 4174 → 验 [T5] 注入 → 真冒烟 → 端点级。
 *
 * 用法：
 *   node scripts/t5_autoapply_20270102.mjs                # 轮询 1s，自动跑全链（含真调用）
 *   node scripts/t5_autoapply_20270102.mjs --no-call      # 自动跑时只 P0-1..P0-3（不花钱）
 *   node scripts/t5_autoapply_20270102.mjs --debounce 3000
 *   node scripts/t5_autoapply_20270102.mjs --env-file %TEMP%\hun.env
 *   node scripts/t5_autoapply_20270102.mjs --run-now      # 启动即先跑一次（不等待改动）
 *   node scripts/t5_autoapply_20270102.mjs --once         # 跑一次就退出（等价 --run-now）
 *   node scripts/t5_autoapply_20270102.mjs --json        # 机器可读事件流
 *   node scripts/t5_autoapply_20270102.mjs --dry-run     # 只打印「将执行什么」，不真跑
 *   node scripts/t5_autoapply_20270102.mjs --stop        # 停掉已在跑的守护（读 logs/t5_autoapply.pid）
 *   node scripts/t5_autoapply_20270102.mjs --status      # 看守护是否在跑 + 最近一次执行结果
 *
 * 它干什么（一次触发 = 一条 P0 链）：
 *   1. 文件 mtime 变化（防抖后）→ 跑 `node scripts/t5_p0_run_20270102.mjs [--no-call]`
 *   2. 把结果摘要（✓/✗ + PID + 关键行）写进 logs/t5_autoapply.log；
 *   3. 同一文件连续改（编辑器分步保存）只跑一次（等 500ms 静默后再触发）。
 *
 * ⚠️ 会修改线上数据：会重启 4174 端口服务（start_service.mjs --force），P0-4/P0-5 会发起真实 LLM 调用。
 * 影响范围：仅本机 4174 服务进程（PID 见 logs/service.pid）与本次调用费用（每轮 ≤¥0.10，P2-4 口径）。
 * 还原路径：Ctrl+C 停守护；服务回滚用 `node scripts/start_service.mjs --force` 用旧 env 重启即可。
 * 目标范围：q5_env.txt（或 --env-file 指定文件）；日志 logs/t5_autoapply.log + logs/t5_autoapply.pid。
 *
 * 退出码：0 正常；2 参数/环境错；3 已有守护在跑；4 --stop 时无守护
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = process.env.T5_AUTO_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 子进程调用时传了 `--`（见 runOnce）：argv 里可能带一个前导 `--`，解参数前先剥掉它
const ARGV_RAW = process.argv.slice(2);
const ARGV = ARGV_RAW[0] === '--' ? ARGV_RAW.slice(1) : ARGV_RAW;
const hasFlag = (f) => ARGV.includes(f);
const val = (f) => { const i = ARGV.indexOf(f); return i >= 0 ? ARGV[i + 1] : undefined; };

const AS_JSON = hasFlag('--json');
const NO_CALL = hasFlag('--no-call');
const DRY = hasFlag('--dry-run');
const RUN_NOW = hasFlag('--run-now') || hasFlag('--once');
const ONCE = hasFlag('--once');
const STOP = hasFlag('--stop');
const STATUS = hasFlag('--status');
const DEBOUNCE = Number(val('--debounce')) > 0 ? Number(val('--debounce')) : 800;
const POLL = Number(val('--poll')) > 0 ? Number(val('--poll')) : 1000;
const ENV_FILE = val('--env-file') || path.join(ROOT, 'q5_env.txt');
const PID_FILE = path.join(ROOT, 'logs', 't5_autoapply.pid');
const LOG_FILE = path.join(ROOT, 'logs', 't5_autoapply.log');
const P0 = path.join(ROOT, 'scripts', 't5_p0_run_20270102.mjs');

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  if (AS_JSON) console.log(JSON.stringify({ t: new Date().toISOString(), msg }));   // --json：每行一个 JSON 事件
  else console.log(line);
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch { /* 日志失败不影响主流程 */ }
}

function emit(obj) {
  if (AS_JSON) console.log(JSON.stringify(obj));
  else if (obj.msg) console.log(obj.msg);
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

function readPidFile() {
  try { return JSON.parse(fs.readFileSync(PID_FILE, 'utf8')); } catch { return null; }
}

function stopGuard() {
  const rec = readPidFile();
  if (!rec || !isAlive(rec.pid)) {
    console.error('没有在跑的守护（读不到 logs/t5_autoapply.pid 或进程已退出）');
    process.exit(4);
  }
  try { process.kill(rec.pid, 'SIGTERM'); } catch { /* Windows 也可能需要 /F，这里只是请求 */ }
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && isAlive(rec.pid)) { /* 等它退出 */ }
  if (isAlive(rec.pid)) {
    try { process.kill(rec.pid, 'SIGKILL'); } catch { /* ignore */ }
  }
  try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
  console.log(`已停止守护 PID ${rec.pid}`);
  process.exit(0);
}

function showStatus() {
  const rec = readPidFile();
  const running = rec && isAlive(rec.pid);
  console.log(`守护：${running ? `运行中 PID ${rec.pid}（启动 ${rec.startedAt || '?'}，监听 ${rec.envFile || ENV_FILE}）` : '未运行'}`);
  try {
    const lines = fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n');
    console.log('最近日志：');
    for (const l of lines.slice(-8)) console.log('  ' + l);
  } catch { console.log('  （无 logs/t5_autoapply.log）'); }
  process.exit(0);
}

if (STOP) stopGuard();
if (STATUS) showStatus();
if (hasFlag('--help') || hasFlag('-h')) {
  console.log('用法: node scripts/t5_autoapply_20270102.mjs [--no-call] [--env-file <f>] [--poll ms] [--debounce ms] [--once] [--run-now] [--json] [--dry-run] [--stop] [--status]');
  process.exit(0);
}

if (fs.existsSync(PID_FILE)) {
  const prev = readPidFile();
  if (prev && isAlive(prev.pid)) {
    console.error(`已有守护在跑（PID ${prev.pid}）。先 --stop 再启动。`);
    process.exit(3);
  }
  try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
}

const seen = new Map();          // file -> mtimeMs
const statOf = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
seen.set(ENV_FILE, statOf(ENV_FILE));

function snapshot() {
  const parts = [];
  parts.push(`file=${ENV_FILE}`);
  parts.push(`exists=${fs.existsSync(ENV_FILE) ? 'yes' : 'no'}`);
  parts.push(`mtime=${statOf(ENV_FILE)}`);
  return parts.join(' ');
}

function runOnce(reason) {
  // 【为什么要 `--` 分隔】Node 22 会把脚本后的 `--env-file <path>` 当成**自己的**标志（试过：
  //   `node script.mjs --env-file x` → `x: not found` 退出 9），脚本根本收不到；加 `--` 后
  //   argv 才原样落到脚本里。这一行不能省。
  // 【为什么前面一定要 `--`】Node 22 会把脚本后的 `--env-file <path>` 当成自己的标志吞掉
  //   （实测：写 `node p0.mjs --env-file x` → `x: not found` 退出 9，脚本收不到）；`--` 之后
  //   的参数才原样落到 argv。实测：`node s.mjs -- --env-file x` 的 argv 是 [--,--env-file,x]。
  const args = [P0, '--'];
  if (NO_CALL) args.push('--no-call');
  if (ENV_FILE) args.push('--env-file', ENV_FILE);
  const started = Date.now();
  log(`触发（${reason}）→ node ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
  if (DRY) {
    log('（--dry-run：未真正执行）');
    return { ok: true, rc: 0, dry: true, out: '' };
  }
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT, encoding: 'utf8', timeout: 300000,
    env: { ...process.env },
  });
  const out = ((r.stdout || '') + (r.stderr || '')).trim();
  const ms = Date.now() - started;
  if (r.status === 0) {
    const pick = out.split(/\r?\n/).filter((l) => /^[✓✗] (P0-|T5)/.test(l)).slice(0, 6).join(' | ');
    log(`✓ 完成 rc=0（${ms}ms）${pick ? '  ' + pick : ''}`);
  } else {
    log(`✗ 失败 rc=${r.status}（${ms}ms）`);
    for (const l of out.split(/\r?\n/).slice(-6)) log('    ' + l.slice(0, 300));
  }
  return { ok: r.status === 0, rc: r.status, out };
}

// ---- 启动提示 ----
log(`守护启动 PID=${process.pid}；监听 ${ENV_FILE}（poll=${POLL}ms debounce=${DEBOUNCE}ms）`);
try { fs.mkdirSync(path.dirname(PID_FILE), { recursive: true }); fs.writeFileSync(PID_FILE, JSON.stringify({ pid: process.pid, envFile: ENV_FILE, startedAt: new Date().toISOString(), poll: POLL, debounce: DEBOUNCE }, null, 2)); } catch (e) { log('写 pid 文件失败：' + e.message); }
process.on('SIGINT', () => { log('收到 SIGINT，退出'); try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ } process.exit(0); });
process.on('SIGTERM', () => { log('收到 SIGTERM，退出'); try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ } process.exit(0); });
process.on('exit', () => { try { const rec = readPidFile(); if (rec && rec.pid === process.pid) fs.unlinkSync(PID_FILE); } catch { /* ignore */ } });

if (RUN_NOW) {
  const r = runOnce('--run-now');
  if (ONCE) { try { const rec = readPidFile(); if (rec && rec.pid === process.pid) fs.unlinkSync(PID_FILE); } catch { /* ignore */ } process.exit(r.rc || 0); }
}

let timer = null;
function poll() {
  const t = statOf(ENV_FILE);
  if (seen.get(ENV_FILE) !== t) {
    const old = seen.get(ENV_FILE);
    seen.set(ENV_FILE, t);
    log(`检测到变化：${snapshot()}（旧 mtime=${old}）`);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      // 防抖后再确认一次：编辑器可能还在写
      if (statOf(ENV_FILE) !== t) { log('文件又在变化，重新等待（防抖）'); return; }
      runOnce('文件变化');
    }, DEBOUNCE);
  }
}
setInterval(poll, POLL);
