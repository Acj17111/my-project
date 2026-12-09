#!/usr/bin/env node
/**
 * scripts/service_status.mjs · 查看服务运行状态
 *
 * 输出四项：进程是否在、端口是否在听、健康检查、PID 文件路径。
 * 四项结论会互相印证 —— 任一项与其它不一致时明确提示（例如进程死了
 * 但 PID 文件还在，或端口有人听但不是 PID 文件记的那个）。
 *
 * 用法
 * ===========================================================================
 *   node scripts/service_status.mjs            # 人类可读
 *   node scripts/service_status.mjs --json     # 机器可读
 *
 * 退出码：0 健康 / 1 不健康或未运行
 */

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PID_FILE = path.join(ROOT, 'logs', 'service.pid');
const OUT_LOG = path.join(ROOT, 'logs', 'service.out.log');
const ERR_LOG = path.join(ROOT, 'logs', 'service.err.log');

const JSON_OUT = process.argv.includes('--json');
const C = { reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m' };
const color = process.stdout.isTTY && !process.env.NO_COLOR && !JSON_OUT;
const c = (s, k) => (color ? C[k] + s + C.reset : s);

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function readPid() {
  try {
    const o = JSON.parse(fs.readFileSync(PID_FILE, 'utf-8'));
    return o && typeof o.pid === 'number' ? o : null;
  } catch { return null; }
}

function portOwner(port) {
  try {
    if (process.platform === 'win32') {
      const txt = execFileSync('netstat', ['-ano'], { encoding: 'utf-8', timeout: 8000 });
      const line = txt.split('\n').find((l) => l.includes(`:${port}`) && /LISTENING/i.test(l));
      if (!line) return null;
      const pid = line.trim().split(/\s+/).pop();
      return /^\d+$/.test(pid) ? Number(pid) : null;
    }
    const txt = execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf-8', timeout: 8000 });
    const pid = txt.trim().split('\n')[0];
    return /^\d+$/.test(pid) ? Number(pid) : null;
  } catch { return null; }
}

async function main() {
  const rec = readPid();
  // ?? 与 || 不能直接混用（语法错误），必须加括号
  const port = rec?.port ?? (Number(process.env.PORT) || 4174);

  const pidAlive = rec ? isAlive(rec.pid) : false;
  const owner = portOwner(port);

  let health = { ok: false, detail: '端口无监听' };
  if (owner) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
      const j = await r.json();
      health = j?.ok === true
        ? { ok: true, detail: j.data?.status || 'UP' }
        : { ok: false, detail: '响应 ok 不为 true' };
    } catch (e) {
      health = { ok: false, detail: e.name === 'TimeoutError' ? '健康检查超时' : e.message };
    }
  }

  // 一致性判断
  const notes = [];
  if (pidAlive && owner === rec.pid) notes.push({ level: 'ok', text: '进程、端口、PID 文件三者一致' });
  if (pidAlive && owner && owner !== rec.pid) {
    notes.push({ level: 'warn', text: `进程 ${rec.pid} 活着，但端口 ${port} 被 PID ${owner} 占用（可能是别的实例）` });
  }
  if (!pidAlive && owner) {
    // 有 PID 文件但进程死了 vs 压根没有 PID 文件，两种情况说法要分开，
    // 否则会出现「PID 文件记录的 undefined 已不存在」这种读不通的提示。
    notes.push({
      level: 'warn',
      text: rec
        ? `PID 文件记录的 ${rec.pid} 已不存在，但端口 ${port} 仍被 PID ${owner} 占用（不是本脚本启动的实例）`
        : `无 PID 文件，但端口 ${port} 被 PID ${owner} 占用 —— 该实例未经 start_service.mjs 启动`,
    });
  }
  if (pidAlive && !owner) {
    notes.push({ level: 'warn', text: `进程 ${rec.pid} 活着，但端口 ${port} 无人监听（可能启动失败但未退出）` });
  }
  if (!pidAlive && !owner && !rec) {
    notes.push({ level: 'ok', text: '服务未运行（无 PID 文件，端口空闲）' });
  }
  if (!pidAlive && !owner && rec) {
    notes.push({ level: 'warn', text: `PID 文件存在但进程 ${rec.pid} 已死、端口空闲 —— 残留文件，可删` });
  }

  // 【判定基准：本脚本管理的实例，不是「端口上有没有服务」】
  // 若端口被别的进程占用且无 PID 文件，那不是我们起的实例，
  // 主结论应是「本脚本的服务未运行」，同时用 ⚠ 提示端口有他人占用。
  // 否则会出现「刚 stop 完，状态却显示 ● 运行中」这种自相矛盾的输出。
  const managed = pidAlive;
  const healthy = managed && health.ok;
  const portBusyByOther = owner !== null && (!rec || owner !== rec.pid);

  if (JSON_OUT) {
    console.log(JSON.stringify({
      healthy,
      managed,
      portBusyByOther,
      pidFile: PID_FILE,
      pid: rec?.pid ?? null,
      pidAlive,
      port,
      portOwner: owner,
      health,
      startedAt: rec?.startedAt ?? null,
      logs: { out: OUT_LOG, err: ERR_LOG },
      notes,
    }, null, 2));
    return healthy ? 0 : 1;
  }

  console.log('');
  console.log(c('── 服务状态 ' + '─'.repeat(50), 'bold'));
  const tag = managed
    ? (healthy ? c('● 运行中（本脚本管理）', 'green') : c('◐ 进程在但健康检查不过', 'yellow'))
    : c('○ 本脚本的服务未运行', 'red');
  console.log(`  ${tag}`);
  if (!managed && portBusyByOther) {
    console.log(c(`  （注意：端口 ${port} 上有另一个实例 PID ${owner}，但它不是本脚本启动的）`, 'dim'));
  }
  console.log('');
  console.log(`  ${c('PID'.padEnd(14), 'dim')} ${rec ? rec.pid : '（无 PID 文件）'}${rec && !pidAlive ? c('  ← 已不存在', 'yellow') : ''}`);
  console.log(`  ${c('PID 文件'.padEnd(14), 'dim')} ${PID_FILE}${rec ? '' : c('  （不存在）', 'dim')}`);
  console.log(`  ${c('日志（out）'.padEnd(14), 'dim')} ${OUT_LOG}`);
  console.log(`  ${c('日志（err）'.padEnd(14), 'dim')} ${ERR_LOG}`);
  console.log(`  ${c('端口'.padEnd(14), 'dim')} ${port}${owner ? `（PID ${owner} 监听中）` : c('（空闲）', 'dim')}`);
  console.log(`  ${c('健康检查'.padEnd(14), 'dim')} ${health.ok ? c('✓ ' + health.detail, 'green') : c('✗ ' + health.detail, 'red')}`);
  if (rec?.startedAt) console.log(`  ${c('启动于'.padEnd(14), 'dim')} ${rec.startedAt}`);

  if (notes.length) {
    console.log('');
    for (const n of notes) {
      const mark = n.level === 'ok' ? c('✓', 'green') : c('⚠', 'yellow');
      console.log(`  ${mark} ${n.text}`);
    }
  }
  console.log('');
  return healthy ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => { console.error(c(`状态检查异常：${e?.stack || e}`, 'red')); process.exit(1); });
