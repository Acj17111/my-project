#!/usr/bin/env node
/**
 * scripts/start_heartbeat.mjs · 后台启动心跳监控（detached + UTF-8 日志）
 *
 * ============================================================================
 * 为什么需要这层包装
 * ============================================================================
 * 直接用 `nohup node scripts/service_heartbeat.mjs &` 有两个坑，都实测踩过：
 *
 *   ① 被会话回收 —— 用 `&` 起的进程挂在 bash 的作业控制下，
 *      会话/轮次结束会被一起清理。项目里记过同类教训（PID 19884 就是这么死的）。
 *      必须 detached: true + stdio 重定向 + unref()，三件齐备。
 *
 *   ② 中文日志乱码 —— spawn 时用 `fs.openSync(path,'a')` 得到的 fd，
 *      Node 子进程写入时按平台默认编码（Windows 是 GBK/ANSI），
 *      而脚本输出的是 UTF-8，落到文件里就是「鏈嶅姟蹇冭烦」这种乱码。
 *      正确做法是让**父进程**打开一个 UTF-8 写入流并传 fd，
 *      或让子进程自己把 `process.stdout` 包成 UTF-8。
 *      这里选择后者更稳：见下方 --utf8-stdout 说明。
 *
 * ============================================================================
 * 用法
 * ============================================================================
 *   node scripts/start_heartbeat.mjs                 # 后台启动（默认 2s 采样）
 *   node scripts/start_heartbeat.mjs --interval 1000 # 改采样间隔
 *   node scripts/start_heartbeat.mjs --status        # 查状态
 *   node scripts/start_heartbeat.mjs --stop          # 停止
 *   node scripts/start_heartbeat.mjs --foreground    # 前台跑（调试用）
 *
 * 产物：
 *   logs/heartbeat.pid        心跳进程 PID
 *   logs/heartbeat.out.log    控制台输出（UTF-8）
 *   logs/heartbeat.jsonl      结构化记录（由心跳脚本自己写）
 *   logs/heartbeat-state.json 当前状态（由心跳脚本自己写）
 *
 * 退出码：0 成功 / 1 失败 / 2 已在运行或参数错误
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LOGS = path.join(ROOT, 'logs');
const SCRIPT = path.join(HERE, 'service_heartbeat.mjs');
const PID_F = path.join(LOGS, 'heartbeat.pid');
const OUT_F = path.join(LOGS, 'heartbeat.out.log');

const ARGV = process.argv.slice(2);

/* ==========================================================================
 * 参数
 * ======================================================================== */

const KNOWN = new Set([
  '--interval', '--timeout', '--fail-threshold', '--stop-on-dead', '--duration',
  '--status', '--stop', '--ensure', '--foreground', '--help',
]);

{
  const bad = [];
  for (let i = 0; i < ARGV.length; i += 1) {
    const a = ARGV[i];
    if (!a.startsWith('-')) continue;
    const bare = a.split('=')[0];
    if (!KNOWN.has(bare)) { bad.push(a); continue; }
    // 取值型参数吃掉下一个 token
    // 取值型参数要连它的值一起跳过，否则值会被当成未知参数
    if (['--interval', '--timeout', '--fail-threshold', '--duration'].includes(bare) && !a.includes('=')) i += 1;
  }
  if (bad.length) {
    console.error(`[heartbeat] 未知参数：${bad.join('、')}`);
    console.error('[heartbeat] 可用：--interval --timeout --fail-threshold --stop-on-dead --status --stop --foreground --help');
    process.exit(2);
  }
}

const WANT_STATUS = ARGV.includes('--status');
const WANT_STOP = ARGV.includes('--stop');
const WANT_ENSURE = ARGV.includes('--ensure');
const FOREGROUND = ARGV.includes('--foreground');

if (ARGV.includes('--help')) {
  console.log('');
  console.log('用法：node scripts/start_heartbeat.mjs [选项]');
  console.log('');
  console.log('后台启动服务心跳监控（detached，不受会话回收影响）。');
  console.log('');
  console.log('  --interval <ms>       采样间隔，默认 2000');
  console.log('  --timeout <ms>        单次健康检查超时，默认 800');
  console.log('  --fail-threshold <n>  连续失败几次判定死亡，默认 1');
  console.log('  --duration <ms>       监控时长，默认 0=不限');
  console.log('  --stop-on-dead        检测到死亡即退出');
  console.log('  --status              查当前心跳进程状态');
  console.log('  --stop                停止心跳监控');
  console.log('  --ensure              幂等启动：活着就静默退出 0，死了才拉起');
  console.log('                        （供看门狗/计划任务调用）');
  console.log('  --foreground          前台运行（调试）');
  console.log('');
  console.log('产物：logs/heartbeat.pid / .out.log / .jsonl / -state.json');
  console.log('');
  process.exit(0);
}

const getVal = (k, def) => {
  const i = ARGV.findIndex((a) => a === k || a.startsWith(k + '='));
  if (i < 0) return def;
  const a = ARGV[i];
  return a.includes('=') ? a.split('=')[1] : ARGV[i + 1];
};

/* ==========================================================================
 * 工具
 * ======================================================================== */

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function readPid() {
  try {
    const n = Number(fs.readFileSync(PID_F, 'utf-8').trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch { return null; }
}

function readState() {
  try { return JSON.parse(fs.readFileSync(path.join(LOGS, 'heartbeat-state.json'), 'utf-8')); }
  catch { return null; }
}

/* ==========================================================================
 * --status：查状态
 * ======================================================================== */

if (WANT_STATUS) {
  const pid = readPid();
  const alive = pid ? isAlive(pid) : false;
  const st = readState();

  // 【残留 PID 文件要顺手清掉】
  // 2026-12-10 实测：心跳 21596 被外部杀掉后，heartbeat.pid 一直留着 21596。
  // 下次 --status 会显示「已停止（PID 文件残留）」，虽不算错但会让人困惑，
  // 更麻烦的是会让脚本以为「曾经有过心跳」。清理后状态才干净。
  if (pid && !alive) {
    try { fs.unlinkSync(PID_F); } catch { /* ignore */ }
  }

  // 【为什么要读心跳进程自己的启动时间】
  // state 文件只在「状态变化」时更新，服务一直 ALIVE 时它就不动。
  // 实测 08:43:22 起的采样时刻在 20 秒后仍是 08:43:22 —— 看起来像心跳卡死了，
  // 实际它在正常采样。所以必须额外给出心跳自身的存活时长，
  // 让人能区分「心跳在跑但状态没变」与「心跳挂了」。
  let hbUptime = null;
  if (alive) {
    try {
      const { execFileSync } = await import('node:child_process');
      const out = execFileSync('powershell', [
        '-NoProfile', '-NonInteractive', '-Command',
        `(Get-Process -Id ${pid}).StartTime.ToString('yyyy-MM-dd HH:mm:ss')`,
      ], { encoding: 'utf-8', timeout: 8000 }).trim();
      if (out) {
        hbUptime = out;
      }
    } catch { /* 取不到就算了，不影响主信息 */ }
  }

  console.log('');
  console.log('── 心跳监控状态 ' + '─'.repeat(40));
  if (pid && alive) {
    console.log(`  ● 运行中    PID ${pid}`);
    if (hbUptime) {
      const started = new Date(hbUptime.replace(' ', 'T'));
      const sec = Math.round((Date.now() - started.getTime()) / 1000);
      console.log(`  心跳启动于     ${hbUptime}（已运行 ${sec} 秒）`);
    }
  } else if (pid) {
    console.log(`  ○ 已停止    PID ${pid}（进程不存在，残留 PID 文件已清理）`);
  } else {
    console.log('  ○ 未运行（无 PID 文件）');
  }
  console.log(`  PID 文件       ${PID_F}`);

  if (st) {
    console.log('');
    console.log(`  监控对象       PID ${st.pid}`);
    console.log(`  最新状态       ${st.status}`);
    console.log(`  最后状态变化   ${st.tsLocal}（状态不变时不重复写，故可能早于当前时刻）`);
    if (st.status === 'DEAD') {
      console.log(`  死亡时刻       ${st.diedAtLocal}`);
      console.log(`  最后存活       ${st.lastSeenAliveLocal || '—'}`);
      console.log(`  存活时长       ${st.aliveForSec ?? '—'} 秒`);
    }
    if (st.snapshot) {
      console.log(`  数据快照       档案 ${st.snapshot.archives} · 用户 ${st.snapshot.users} · 组 ${st.snapshot.groups}`);
    }
  } else {
    console.log('  尚无状态记录（心跳可能刚启动）');
  }
  console.log('─'.repeat(50));
  console.log('');
  process.exit(alive ? 0 : 1);
}

/* ==========================================================================
 * --stop：停止
 * ======================================================================== */

if (WANT_STOP) {
  const pid = readPid();
  if (!pid || !isAlive(pid)) {
    console.log('心跳监控未在运行');
    try { fs.unlinkSync(PID_F); } catch { /* ignore */ }
    process.exit(0);
  }
  console.log(`停止心跳监控 PID ${pid} …`);
  try {
    if (process.platform === 'win32') {
      const { execFileSync } = await import('node:child_process');
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 8000, stdio: 'pipe' });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch { /* 下面再核 */ }

  await new Promise((r) => setTimeout(r, 800));
  const still = isAlive(pid);
  if (still) {
    console.log(`✗ 停止失败，PID ${pid} 仍在运行`);
    process.exit(1);
  }
  try { fs.unlinkSync(PID_F); } catch { /* ignore */ }
  console.log('✓ 已停止');
  process.exit(0);
}

/* ==========================================================================
 * 启动
 * ======================================================================== */

if (!fs.existsSync(SCRIPT)) {
  console.error(`找不到心跳脚本：${SCRIPT}`);
  process.exit(2);
}

// 已有实例则拒绝重复启动
const existing = readPid();
if (existing && isAlive(existing)) {
  if (WANT_ENSURE) {
    // 【--ensure 是幂等语义，专供看门狗/计划任务调用】
    // 活着就静默成功（退出 0），不报错、不重复启动。
    // 与默认行为（退出 2 并提示）的区别：
    //   默认 = 人手动启动，重复了要提醒他；
    //   --ensure = 机器定期检查，活着是本该如此，报错只会制造噪音。
    console.log(`[ensure] 心跳已在运行 PID ${existing}，无需操作`);
    process.exit(0);
  }
  console.log(`心跳监控已在运行（PID ${existing}）。要重启请先 --stop。`);
  process.exit(2);
}
if (existing) {
  try { fs.unlinkSync(PID_F); } catch { /* ignore */ }
}

fs.mkdirSync(LOGS, { recursive: true });

// 组装子进程参数
const childArgs = [SCRIPT];
for (const k of ['--interval', '--timeout', '--fail-threshold', '--duration']) {
  const v = getVal(k);
  if (v !== undefined) childArgs.push(k, String(v));
}
if (ARGV.includes('--stop-on-dead')) childArgs.push('--stop-on-dead');

/* --------------------------------------------------------------------------
 * UTF-8 输出：关键点（含两次实测踩坑）
 *
 * 【坑 1】中文乱码
 * 不能用 fs.openSync(path,'a') 直接给 stdio——子进程按平台默认编码写，
 * Windows 下中文变成「鏈嶅姟蹇冭烦」。改用 createWriteStream(..., {encoding:'utf8'})。
 *
 * 【坑 2】日志文件里只有 banner，没有内容（2026-12-10 实测）
 * 初版在 spawn 之后立刻 outStream.end()，父进程退出时把这个 fd 关了，
 * 子进程后续的所有输出都写进了已关闭的句柄 —— 文件里只剩启动横幅，
 * 而子进程的输出反而落到了父进程的终端上（因为 fd 复用/继承时序）。
 * 修法：**不要 end()**，让流对象活到父进程退出后再由 GC 释放；
 * 子进程已 detached 且持有独立 fd，父进程退出不影响它继续写。
 * 为此父进程退出前不需要（也不应该）关闭这个流。
 * ------------------------------------------------------------------------ */
const outStream = fs.createWriteStream(OUT_F, { flags: 'a', encoding: 'utf8' });
const banner = `\n${'='.repeat(64)}\n[心跳启动] ${new Date().toISOString()}  sample=${getVal('--interval', 2000)}ms\n${'='.repeat(64)}\n`;
outStream.write(banner);

/** 等流把 banner 刷到磁盘，再拿 fd 给子进程（否则子进程可能先写、banner 后到）。 */
await new Promise((r) => outStream.write('', r));
const OUT_FD = outStream.fd;

if (FOREGROUND) {
  // 前台：直接继承 stdio，最便于调试
  const c = spawn(process.execPath, childArgs, {
    cwd: ROOT, stdio: 'inherit', env: { ...process.env, NO_COLOR: '1' },
  });
  const code = await new Promise((r) => c.on('exit', r));
  console.log(`\n心跳前台运行结束，退出码 ${code}`);
  process.exit(code === 0 ? 0 : 1);
}

const child = spawn(process.execPath, childArgs, {
  cwd: ROOT,
  detached: true,
  stdio: ['ignore', OUT_FD, OUT_FD],
  env: { ...process.env, NO_COLOR: '1' },
});
child.unref();

fs.writeFileSync(PID_F, String(child.pid), 'utf-8');

console.log('');
console.log('── 心跳监控已启动 ' + '─'.repeat(38));
console.log(`  心跳 PID       ${child.pid}`);
console.log(`  监控对象       ${(() => {
  try { return `PID ${JSON.parse(fs.readFileSync(path.join(LOGS, 'service.pid'), 'utf-8')).pid}`; }
  catch { return '（无 PID 文件）'; }
})()}`);
console.log(`  采样间隔       ${getVal('--interval', 2000)}ms`);
console.log(`  PID 文件       ${PID_F}`);
console.log(`  控制台日志     ${OUT_F}`);
console.log(`  结构化记录     ${path.join(LOGS, 'heartbeat.jsonl')}`);
console.log(`  当前状态       ${path.join(LOGS, 'heartbeat-state.json')}`);
console.log('');
console.log('  查状态   node scripts/start_heartbeat.mjs --status');
console.log('  停止     node scripts/start_heartbeat.mjs --stop');
console.log('');

// 给子进程一点时间写首条状态，便于确认真的跑起来了
await new Promise((r) => setTimeout(r, 1500));
// 【不要 outStream.end()】—— 见上方「坑 2」。父进程退出时流自然释放，
// 子进程已 detached 且持独立 fd，不受影响。
const alive = isAlive(child.pid);
if (!alive) {
  console.error(`✗ 心跳进程启动后立即退出，请查看 ${OUT_F}`);
  process.exit(1);
}
console.log(`✓ 已确认运行（PID ${child.pid} 存活）`);
process.exit(0);
