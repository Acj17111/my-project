#!/usr/bin/env node
/**
 * scripts/stop_service.mjs · 停止由 start_service.mjs 启动的服务
 *
 * 配套脚本：
 *   start_service.mjs   启动并写 PID 文件
 *   service_status.mjs  查状态
 *   stop_service.mjs    本脚本，按 PID 文件停止
 *
 * 设计要点
 * ===========================================================================
 * 1. **只停 PID 文件里记的那个 PID**，不做全端口扫描杀进程 ——
 *    后者会误杀别人启动的实例，破坏「谁的进程谁负责」的边界。
 * 2. 停止后**删除 PID 文件**，避免下次启动被残留文件误导。
 * 3. Windows 上 `process.kill(pid,'SIGTERM')` 实际是 TerminateProcess（强杀），
 *    无法优雅停机；所以先试 kill，失败再用 taskkill /T 连子进程一起清。
 *    Unix 上 SIGTERM 是真信号，服务有机会收尾。
 *
 * 用法
 * ===========================================================================
 *   node scripts/stop_service.mjs              # 按 PID 文件停止
 *   node scripts/stop_service.mjs --pid 1234   # 停指定 PID（跳过 PID 文件）
 *   node scripts/stop_service.mjs --force      # 优雅失败后强杀
 *   node scripts/stop_service.mjs --keep-pid   # 停进程但保留 PID 文件（排查用）
 *
 * 退出码：0 成功或本来就没在跑 / 1 停止失败 / 2 用法错误
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// service.pid 的读取收口到 scripts/lib/service_pid.mjs（2026-12-11）。
// 至此 scripts/ 下原先 4 份逐字相同的 readPid() 全部合并为一处：
//   observe_service / service_heartbeat / service_status / stop_service。
// PID 文件格式若变化，只需改那个模块一处，不会出现「有脚本说活着、
// 有脚本说格式损坏」这种静默不一致。
//
// ⚠️ 本脚本对 PID 文件仍有**写/删**操作（unlinkSync，停止后清理记录）。
//    那是本脚本的业务动作，`lib/service_pid.mjs` 只提供读取路径常量 PID_FILE，
//    不承担删除职责 —— 保持该模块为零副作用的纯查询模块。
import { PID_FILE, readPid } from './lib/service_pid.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const ARGV = process.argv.slice(2);
const FLAG = {
  force: ARGV.includes('--force'),
  keepPid: ARGV.includes('--keep-pid'),
};
const pidIdx = ARGV.indexOf('--pid');
const FORCE_PID = pidIdx >= 0 ? Number(ARGV[pidIdx + 1]) : null;

const C = { reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m' };
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (s, k) => (color ? C[k] + s + C.reset : s);
const field = (k, v, lv) => console.log(`  ${c(k.padEnd(12), lv || 'dim')} ${v}`);

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log('');
  console.log(c('── 停止服务 ' + '─'.repeat(50), 'bold'));

  let target;
  let rec = null;

  if (FORCE_PID !== null) {
    if (!Number.isInteger(FORCE_PID) || FORCE_PID <= 0) {
      field('错误', c('--pid 需要一个正整数', 'red'));
      return 2;
    }
    target = FORCE_PID;
    field('来源', `--pid 参数指定`);
  } else {
    rec = readPid();
    if (!rec) {
      field('PID 文件', `${PID_FILE}（不存在或格式损坏）`);
      field('结果', c('没有正在运行的服务（无可停止对象）', 'green'));
      return 0;
    }
    target = rec.pid;
    field('来源', 'logs/service.pid');
    field('PID 文件', PID_FILE);
    if (rec.port) field('端口', String(rec.port));
    if (rec.startedAt) field('启动于', rec.startedAt);
  }

  field('目标 PID', String(target));

  if (!isAlive(target)) {
    field('状态', c(`进程已不存在（PID 文件残留）`, 'yellow'));
    if (!FLAG.keepPid && FORCE_PID === null) {
      try { fs.unlinkSync(PID_FILE); field('PID 文件', '已清理'); } catch { /* ignore */ }
    }
    return 0;
  }

  // ---- 停止 ----
  // Windows 上不存在「优雅停机」：Node 的 SIGTERM 实际是 TerminateProcess，
  // 而 taskkill 不带 /F 对无窗口的后台进程通常直接失败（实测报 Command failed）。
  // 所以 Windows 直接上 /T /F，不做无效的「先优雅再强杀」两段式，
  // 那只会多打印一条误导性的「优雅停止失败」。
  let stopped = false;
  if (process.platform === 'win32') {
    field('方式', 'taskkill /T /F（Windows 无优雅停机）');
  } else {
    field('方式', 'SIGTERM → 等待 5 秒');
  }

  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(target), '/T', '/F'], { timeout: 8000, stdio: 'pipe' });
      stopped = true;
    } else {
      process.kill(target, 'SIGTERM');
    }
  } catch (e) {
    field('停止', c(`失败：${String(e.message).split('\n')[0]}`, 'yellow'));
  }

  // 等它真的消失
  for (let i = 0; i < 50 && isAlive(target); i += 1) await sleep(100);
  stopped = stopped && !isAlive(target);

  // ---- 失败则强杀（--force 或 Windows 兜底）----
  if (isAlive(target)) {
    if (!FLAG.force && process.platform !== 'win32') {
      field('结果', c('✗ 进程仍在运行', 'red'));
      field('建议', '加 --force 强制终止');
      return 1;
    }
    field('尝试', '强制终止');
    try {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/PID', String(target), '/T', '/F'], { timeout: 8000, stdio: 'pipe' });
      } else {
        process.kill(target, 'SIGKILL');
      }
    } catch (e) {
      field('强制终止', c(`失败：${e.message.split('\n')[0]}`, 'red'));
    }
    for (let i = 0; i < 30 && isAlive(target); i += 1) await sleep(100);
    stopped = !isAlive(target);
  }

  // ---- 结果 ----
  if (stopped) {
    field('结果', c(`✓ 已停止（PID ${target}）`, 'green'));
    if (!FLAG.keepPid && FORCE_PID === null) {
      try { fs.unlinkSync(PID_FILE); field('PID 文件', '已删除'); } catch { /* ignore */ }
    } else if (FLAG.keepPid) {
      field('PID 文件', '已保留（--keep-pid）');
    }
    return 0;
  }

  field('结果', c('✗ 停止失败，进程仍在运行', 'red'));
  field('建议', `手动检查：tasklist /FI "PID eq ${target}"；或加 --force`);
  return 1;
}

main()
  .then((code) => { console.log(''); process.exit(code); })
  .catch((e) => { console.error(c(`停止器异常：${e?.stack || e}`, 'red')); process.exit(1); });
