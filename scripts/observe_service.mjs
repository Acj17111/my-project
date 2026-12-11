#!/usr/bin/env node
/**
 * scripts/observe_service.mjs · 生产只读观察器
 *
 * ============================================================================
 * 用途
 * ============================================================================
 * 在**不停服、不重启**的前提下，定时采集服务的健康指标并落盘，
 * 供事后判断「这段时间稳不稳」。
 *
 * 与心跳的分工（两者互补，不重复）：
 *   心跳（service_heartbeat.mjs）—— 2 秒一次，只判生/死，负责抓死亡时刻
 *   本脚本（observe_service.mjs）—— 15 秒一次，采集完整指标，负责量化趋势
 *
 * ============================================================================
 * 采集的指标
 * ============================================================================
 *   ① 可用性   /api/health 是否 ok、响应延迟（ms）
 *   ② 业务量   health 返回的 archives/users/groups/accounts
 *   ③ 资源     node 进程的工作集内存、CPU 累计时间、句柄数、线程数
 *   ④ 日志     service.err.log 的行数增长（新增错误行）
 *   ⑤ 存活     PID 是否仍存活、端口是否仍在听
 *
 * 【为什么只读 err.log 的行数而不读内容】
 * 观察期内不能干扰服务，也不该把大文件读进内存。
 * 用「行数增长」判断「有没有新错误写入」，需要内容时再去 tail。
 * 另外 WARN 那行每次启动都会写一条，属已知噪音，单独计数剔除。
 *
 * ============================================================================
 * 输出
 * ============================================================================
 *   控制台：每轮一行摘要（不刷屏）
 *   文件：logs/observe-<时间戳>.jsonl  逐轮完整样本
 *         logs/observe-<时间戳>-summary.json  结束时汇总
 *
 * ============================================================================
 * 用法
 * ============================================================================
 *   node scripts/observe_service.mjs                 # 默认 12 分钟、15 秒一次
 *   node scripts/observe_service.mjs --minutes 15
 *   node scripts/observe_service.mjs --interval 10000
 *   node scripts/observe_service.mjs --minutes 1 --interval 5000   # 快速自测
 *
 * 退出码：
 *   0  观察正常结束，未发现异常
 *   1  观察期内出现异常（服务死亡 / 健康失败 / 延迟超阈 / 内存异常增长）
 *   2  无法开始（无 PID 文件）
 */

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// service.pid 的读取收口到 scripts/lib/service_pid.mjs（2026-12-11）。
// 原来 scripts/ 下有 4 份逐字相同的 readPid()，格式一变漏改一处就会
// 出现「两个脚本对同一个 PID 文件给出相反判断且不报错」。
// 注意：本脚本自身仍会写观测日志（JSONL / SUMMARY），那是它的业务功能；
// 收口的只是「读 PID」这一件事，模块本身零写操作。
import { PID_FILE, readPid } from './lib/service_pid.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LOGS = path.join(ROOT, 'logs');
const ERR_LOG = path.join(LOGS, 'service.err.log');

/* ==========================================================================
 * 参数
 * ======================================================================== */

const SPEC = {
  '--minutes': '观察时长（分钟），默认 12',
  '--interval': '采样间隔（毫秒），默认 15000',
  '--help': '显示帮助',
};

const ARGV = process.argv.slice(2);
const VAL = {};
{
  const bad = [];
  for (let i = 0; i < ARGV.length; i += 1) {
    const a = ARGV[i];
    if (!a.startsWith('-')) continue;
    const bare = a.split('=')[0];
    if (!SPEC[bare]) { bad.push(a); continue; }
    if (bare !== '--help') {
      if (a.includes('=')) VAL[bare] = a.split('=')[1];
      else { VAL[bare] = ARGV[i + 1]; i += 1; }
    }
  }
  if (bad.length) {
    console.error(`未知参数：${bad.join('、')}`);
    console.error(`可用：${Object.keys(SPEC).join(' ')}`);
    process.exit(2);
  }
}

if (ARGV.includes('--help')) {
  console.log('');
  console.log('用法：node scripts/observe_service.mjs [选项]');
  console.log('');
  console.log('只读观察服务健康指标，不停服不重启。');
  console.log('');
  for (const [k, v] of Object.entries(SPEC)) console.log(`  ${k.padEnd(12)} ${v}`);
  console.log('');
  console.log('产物：logs/observe-<时间戳>.jsonl 与 -summary.json');
  console.log('退出码：0 无异常 / 1 发现异常 / 2 无法开始');
  console.log('');
  process.exit(0);
}

const MINUTES = Number(VAL['--minutes'] ?? 12);
const INTERVAL = Number(VAL['--interval'] ?? 15000);

if (!Number.isFinite(MINUTES) || MINUTES <= 0) {
  console.error(`--minutes 需要正数，收到：${VAL['--minutes']}`);
  process.exit(2);
}
if (!Number.isFinite(INTERVAL) || INTERVAL < 1000) {
  console.error(`--interval 至少 1000ms，收到：${VAL['--interval']}`);
  process.exit(2);
}

/* ==========================================================================
 * 判定阈值（集中定义，便于调）
 * ======================================================================== */

const THRESHOLD = {
  // 延迟：健康检查是极轻请求，正常 < 50ms。
  // 超过 500ms 说明云端或进程本身有问题；单次可能抖动，连续 2 次才告警。
  latencyWarn: 500,
  latencyFail: 2000,
  // 内存：本服务实测基线约 60~90MB。超过 400MB 视为异常增长
  memWarnMB: 400,
  memFailMB: 800,
  // 内存单周期增长超过这个值，可能是泄漏
  memGrowthWarnMB: 50,
};

function localStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function localIso(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function isListening(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port });
    const done = (v) => { try { s.destroy(); } catch { /* ignore */ } resolve(v); };
    s.setTimeout(800, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

async function httpHealth(port, timeoutMs = 3000) {
  const t0 = Date.now();
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latency = Date.now() - t0;
    if (!r.ok) return { ok: false, latency, detail: `HTTP ${r.status}` };
    const j = await r.json();
    return {
      ok: j && j.ok === true,
      latency,
      detail: j?.data?.status || '?',
      data: j?.data || {},
    };
  } catch (e) {
    return {
      ok: false,
      latency: Date.now() - t0,
      detail: e.name === 'TimeoutError' ? `超时 ${timeoutMs}ms` : (e.code || e.message),
    };
  }
}

/**
 * 读 node 进程的资源占用。
 *
 * 【为什么用 Get-CimInstance 而不是 Get-Process】
 * CimInstance 能一次拿到 KernelModeTime / UserModeTime / HandleCount /
 * ThreadCount / WorkingSetSize，且单位明确（100ns）。Get-Process 的
 * CPU 属性在 Windows PowerShell 5.1 里经常是空值。
 */
function procStats(pid) {
  try {
    const out = execFileSync('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue;`
      + ' if ($p) { "{0}|{1}|{2}|{3}|{4}" -f $p.WorkingSetSize,$p.KernelModeTime,$p.UserModeTime,$p.HandleCount,$p.ThreadCount }',
    ], { encoding: 'utf-8', timeout: 8000 }).trim();
    if (!out) return null;
    const [ws, kt, ut, hc, tc] = out.split('|').map(Number);
    return {
      memMB: Math.round((ws / 1024 / 1024) * 10) / 10,
      cpuSec: Math.round(((kt + ut) / 10000000) * 10) / 10,
      handles: hc,
      threads: tc,
    };
  } catch { return null; }
}

/** 统计 err.log 的行数与大小，用于判断「有无新错误写入」。 */
function errLogStat() {
  try {
    const st = fs.statSync(ERR_LOG);
    return { size: st.size, mtime: st.mtime.toISOString() };
  } catch { return { size: 0, mtime: null }; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ==========================================================================
 * 主流程
 * ======================================================================== */

async function main() {
  const boot = readPid();
  if (!boot) {
    console.error(`找不到 PID 文件：${PID_FILE}`);
    console.error('没有可观察的对象。先启动服务：npm run serve');
    return 2;
  }

  const PORT = boot.port || 4174;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const JSONL = path.join(LOGS, `observe-${stamp}.jsonl`);
  const SUMMARY = path.join(LOGS, `observe-${stamp}-summary.json`);

  const totalMs = MINUTES * 60 * 1000;
  const rounds = Math.max(1, Math.floor(totalMs / INTERVAL));

  console.log('');
  console.log('生产只读观察');
  console.log('─'.repeat(66));
  console.log(`  观察对象     PID ${boot.pid}（端口 ${PORT}）`);
  console.log(`  服务启动于   ${boot.startedAt || '（未知）'}`);
  console.log(`  观察时长     ${MINUTES} 分钟（约 ${rounds} 轮）`);
  console.log(`  采样间隔     ${INTERVAL} ms`);
  console.log(`  样本文件     ${JSONL}`);
  console.log(`  汇总文件     ${SUMMARY}`);
  console.log('─'.repeat(66));
  console.log('');
  console.log('  阈值：延迟 warn>500ms / fail>2000ms；内存 warn>400MB / fail>800MB');
  console.log('       单周期内存增长 warn>50MB（疑似泄漏）');
  console.log('');

  const startedAt = Date.now();
  const errBase = errLogStat().size;
  const samples = [];
  const anomalies = [];
  let memPrev = null;
  let latencyStreak = 0;
  let diedAt = null;
  let lastErrSize = errBase;

  for (let i = 1; i <= rounds; i += 1) {
    const now = new Date();
    const pidAlive = isAlive(boot.pid);
    const portListen = pidAlive ? await isListening(PORT) : false;
    const h = portListen ? await httpHealth(PORT) : { ok: false, latency: null, detail: '端口未监听' };
    const ps = pidAlive ? procStats(boot.pid) : null;
    const errNow = errLogStat().size;

    const sample = {
      seq: i,
      ts: now.toISOString(),
      tsLocal: localIso(now),
      pidAlive,
      portListen,
      httpOk: h.ok,
      httpDetail: h.detail,
      latencyMs: h.latency,
      memMB: ps?.memMB ?? null,
      cpuSec: ps?.cpuSec ?? null,
      handles: ps?.handles ?? null,
      threads: ps?.threads ?? null,
      errLogBytes: errNow,
      errLogGrowth: errNow - lastErrSize,
      archives: h.data?.archives ?? null,
      users: h.data?.users ?? null,
      groups: h.data?.groups ?? null,
    };
    lastErrSize = errNow;
    samples.push(sample);

    // ---- 逐轮判定 ----
    if (!pidAlive && !diedAt) {
      diedAt = now;
      anomalies.push({
        kind: 'DEAD',
        at: localIso(now),
        detail: `PID ${boot.pid} 在观察期内消失（第 ${i} 轮）`,
      });
    }
    if (pidAlive && portListen && !h.ok) {
      anomalies.push({
        kind: 'HEALTH_FAIL',
        at: localIso(now),
        detail: `端口在听但健康检查失败：${h.detail}`,
      });
    }
    if (h.latency !== null && h.ok) {
      if (h.latency > THRESHOLD.latencyFail) {
        latencyStreak += 1;
        anomalies.push({
          kind: 'LATENCY_FAIL',
          at: localIso(now),
          detail: `健康检查 ${h.latency}ms 超过 ${THRESHOLD.latencyFail}ms`,
        });
      } else if (h.latency > THRESHOLD.latencyWarn) {
        latencyStreak += 1;
        // 连续 2 次才记，单次抖动不算
        if (latencyStreak === 2) {
          anomalies.push({
            kind: 'LATENCY_WARN',
            at: localIso(now),
            detail: `健康检查连续 ${latencyStreak} 次超过 ${THRESHOLD.latencyWarn}ms（本次 ${h.latency}ms）`,
          });
        }
      } else {
        latencyStreak = 0;
      }
    }
    if (ps) {
      if (ps.memMB > THRESHOLD.memFailMB) {
        anomalies.push({ kind: 'MEM_FAIL', at: localIso(now), detail: `工作集 ${ps.memMB}MB 超过 ${THRESHOLD.memFailMB}MB` });
      } else if (ps.memMB > THRESHOLD.memWarnMB) {
        anomalies.push({ kind: 'MEM_WARN', at: localIso(now), detail: `工作集 ${ps.memMB}MB 超过 ${THRESHOLD.memWarnMB}MB` });
      }
      if (memPrev !== null && ps.memMB - memPrev > THRESHOLD.memGrowthWarnMB) {
        anomalies.push({
          kind: 'MEM_GROWTH',
          at: localIso(now),
          detail: `一个采样周期内内存增长 ${Math.round(ps.memMB - memPrev)}MB（${memPrev} -> ${ps.memMB}）`,
        });
      }
      memPrev = ps.memMB;
    }
    if (errNow > lastErrSize && errNow - errBase > 0) {
      // 有新的 err 写入，但可能是已知 WARN，先记录不判异常
      sample.errNote = '有新内容写入 err.log';
    }

    // 落盘
    try { fs.appendFileSync(JSONL, JSON.stringify(sample) + '\n', 'utf-8'); } catch { /* ignore */ }

    // 控制台一行摘要
    const tag = pidAlive ? (h.ok ? 'OK  ' : 'DEGR') : 'DEAD';
    const memStr = ps ? `${ps.memMB}MB` : '--';
    const latStr = h.latency === null ? '--' : `${h.latency}ms`;
    console.log(`[${localStamp(now)}] ${i}/${rounds}  ${tag}  延迟 ${latStr.padStart(7)}  内存 ${memStr.padStart(8)}  err +${sample.errLogGrowth}B`);

    if (!pidAlive) break;   // 服务死了就不再继续采样
    if (i < rounds) await sleep(INTERVAL);
  }

  /* ========================================================================
   * 汇总
   * ====================================================================== */

  const alive = samples.filter((s) => s.pidAlive);
  const latencies = samples.filter((s) => s.httpOk && s.latencyMs !== null).map((s) => s.latencyMs);
  const mems = samples.filter((s) => s.memMB !== null).map((s) => s.memMB);

  const stat = (arr) => {
    if (!arr.length) return null;
    const sorted = [...arr].sort((a, b) => a - b);
    const sum = arr.reduce((a, b) => a + b, 0);
    return {
      min: sorted[0],
      max: sorted[sorted.length - 1],
      avg: Math.round((sum / arr.length) * 10) / 10,
      p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
      n: arr.length,
    };
  };

  const errGrowthTotal = lastErrSize - errBase;
  const okCount = samples.filter((s) => s.httpOk).length;
  const uptimePct = samples.length ? Math.round((okCount / samples.length) * 1000) / 10 : 0;

  const summary = {
    generatedAt: new Date().toISOString(),
    observedFrom: localIso(new Date(startedAt)),
    observedTo: localIso(new Date()),
    plannedMinutes: MINUTES,
    intervalMs: INTERVAL,
    roundsPlanned: rounds,
    roundsDone: samples.length,
    target: { pid: boot.pid, port: PORT },

    availability: {
      roundsWithOk: okCount,
      uptimePct,
      diedInWindow: Boolean(diedAt),
      diedAt: diedAt ? localIso(diedAt) : null,
    },
    latency: stat(latencies),
    memory: stat(mems),
    memoryGrowth: mems.length >= 2 ? Math.round((mems[mems.length - 1] - mems[0]) * 10) / 10 : null,
    errLogGrowthBytes: errGrowthTotal,
    finalSnapshot: samples.length ? {
      archives: samples[samples.length - 1].archives,
      users: samples[samples.length - 1].users,
      groups: samples[samples.length - 1].groups,
    } : null,
    anomalies,
    anomalyCount: anomalies.length,
  };

  try { fs.writeFileSync(SUMMARY, JSON.stringify(summary, null, 2) + '\n', 'utf-8'); } catch { /* ignore */ }

  console.log('');
  console.log('─'.repeat(66));
  console.log(' 观察汇总');
  console.log('─'.repeat(66));
  console.log(`  完成轮次       ${samples.length} / ${rounds}`);
  console.log(`  可用性         ${uptimePct}%（${okCount}/${samples.length} 轮健康）`);
  if (summary.latency) {
    console.log(`  延迟           min ${summary.latency.min}ms / avg ${summary.latency.avg}ms / p95 ${summary.latency.p95}ms / max ${summary.latency.max}ms`);
  }
  if (summary.memory) {
    console.log(`  内存           min ${summary.memory.min}MB / avg ${summary.memory.avg}MB / max ${summary.memory.max}MB`);
    console.log(`  内存净增长     ${summary.memoryGrowth}MB`);
  }
  console.log(`  err.log 增长   ${errGrowthTotal} 字节`);
  if (diedAt) console.log(`  服务死亡       ${localIso(diedAt)}`);
  console.log(`  异常条目       ${anomalies.length} 条`);
  if (anomalies.length) {
    for (const a of anomalies.slice(0, 10)) console.log(`    · [${a.kind}] ${a.at} ${a.detail}`);
    if (anomalies.length > 10) console.log(`    … 另有 ${anomalies.length - 10} 条，见 ${SUMMARY}`);
  }
  console.log('');
  console.log(`  样本：${JSONL}`);
  console.log(`  汇总：${SUMMARY}`);
  console.log('');

  return anomalies.length ? 1 : 0;
}

main()
  .then((c) => process.exit(c))
  .catch((e) => {
    console.error(`观察器自身异常：${e?.stack || e}`);
    process.exit(2);
  });
