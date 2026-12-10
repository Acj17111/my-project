#!/usr/bin/env node
/**
 * scripts/service_heartbeat.mjs · 服务存活心跳监控
 *
 * ============================================================================
 * 一、解决什么问题
 * ============================================================================
 * 2026-12-10 当天，4174 服务在 1 小时内被终止 4 次，每次都查不出原因：
 *   · 日志里没有任何退出记录（无 SIGTERM、无 crash、无 flush）
 *   · 服务本身健康，数据完好
 *   · 进程消失得无声无息
 *
 * 进程终止审计（4689）后来抓到了第 4 次：退出状态 0x0，08:37:57。
 * 但这只给出「什么时候死的」，给不出「死前在干什么、活了几秒、当时健康吗」。
 *
 * 本脚本补上这一层：持续采样，把「死亡时刻精确到秒」+「死前最后状态」落盘。
 *
 * ============================================================================
 * 二、判定模型：三层
 * ============================================================================
 * 只判「进程在不在」是不够的 —— 进程可能活着但已经不服务了（hang 死）。
 * 所以分三层，任一层失败都算「不健康」，但**分级记录**：
 *
 *   ① PID 存活    signal 0 探测。失败 = 进程确实没了（P0 死亡）
 *   ② 端口监听    4174 有 LISTEN。失败但 PID 活 = 进程在但没在听（P1 异常）
 *   ③ HTTP 健康   /api/health 返回 ok=true。失败但端口在 = 服务在但不健康（P1 异常）
 *
 * **不过度判定**：只有 ①失败 才记 `DEAD`；②③ 失败记 `DEGRADED`。
 * 因为「进程在但暂时响应慢」不等于死，混为一谈会产生大量假警报
 * （本项目已有教训：mtime 判据四向失效、git status 假脏）。
 *
 * ============================================================================
 * 三、时间参数（可调）
 * ============================================================================
 *   --interval <ms>   采样间隔，默认 2000（2 秒）
 *                     —— 为什么 2 秒：能精确到秒级的死亡时刻，
 *                        又不至于把 CPU 打满（每次采样 <5ms）
 *   --timeout <ms>    单次 HTTP 健康检查超时，默认 1500
 *                     —— 必须 < interval，否则采样会堆叠
 *   --fail-threshold  连续 N 次 PID 探测失败才判定死亡，默认 1
 *                     —— 默认 1 是因为 signal 0 是同步系统调用，不会误报；
 *                        若担心瞬时抖动（如系统繁忙），可调到 2~3
 *   --duration <ms>   总监控时长，默认 0（不限，直到 Ctrl+C 或 --stop-on-dead）
 *   --stop-on-dead    一旦判定死亡立即退出（默认：记录后继续观察复活）
 *
 * ============================================================================
 * 四、死亡时刻的判定与记录
 * ============================================================================
 * 【判定规则】
 *   在采样时刻 T 发现 PID 不存活，而上一次采样 T-prev 时存活
 *   → 死亡时刻区间是 (T-prev, T]
 *   → 记录为 `diedAt = T`（首次观测到死亡的时刻），并附 `lastSeenAlive = T-prev`
 *   → 同时给出 `diedBetween` 区间，精度 = 采样间隔
 *
 * **为什么不取区间中点**：中点看起来「更准」，但它是推测值。
 * 记录实际观测到的边界（最后一次活着 / 第一次发现已死）才是可复现的事实。
 * 需要更精确就把 --interval 调小。
 *
 * 【记录内容】
 *   每条状态变化追加一行 JSON 到 `logs/heartbeat.jsonl`（JSON Lines，逐行可解析）
 *   另外维护 `logs/heartbeat-state.json` 存当前最新状态（便于外部读取）
 *
 *   JSON 字段：
 *     ts          本次采样时刻（ISO 8601，含毫秒）
 *     tsLocal     同上，本地时区可读格式（含秒）
 *     status      ALIVE | DEGRADED | DEAD
 *     pid         PID 文件里的 PID
 *     pidAlive    ① 层结果
 *     portListen  ② 层结果
 *     httpOk      ③ 层结果
 *     httpDetail  ③ 层失败原因
 *     seq         采样序号（从 1 开始）
 *     note        备注（首次启动、复活、状态变化原因等）
 *
 *   死亡时额外字段：
 *     diedAt          首次观测到死亡的时刻（本地可读 + ISO）
 *     lastSeenAlive   最后一次确认存活的时刻
 *     diedBetween     "lastSeenAlive ~ diedAt"
 *     aliveForMs      从本次启动到死亡的存活时长（毫秒）
 *     lastGoodSample  死前最后一次完整健康样本（含数据规模快照）
 *
 * ============================================================================
 * 五、状态呈现
 * ============================================================================
 * 控制台：每次状态**变化**打一行（不刷屏），格式：
 *   [08:39:20] ALIVE     pid=16020  port=OK http=OK   活 2s
 *   [08:41:03] DEAD      pid=16020  port=-- http=--   存活 103s  ← 死亡时刻
 *
 * 状态不变时只在每 30 秒打一条「仍在监控」简报，避免日志被淹没。
 *
 * ============================================================================
 * 六、退出码
 * ============================================================================
 *   0  监控正常结束（--duration 到期，或 --stop-on-dead 后死亡）
 *   1  监控期间检测到死亡（未加 --stop-on-dead 时，结束时返回 1）
 *   2  脚本自身无法启动（无 PID 文件等）
 */

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LOGS = path.join(ROOT, 'logs');
const PID_FILE = path.join(LOGS, 'service.pid');
const JSONL = path.join(LOGS, 'heartbeat.jsonl');
const STATE = path.join(LOGS, 'heartbeat-state.json');

/* ==========================================================================
 * 参数解析：未知参数报错退出（与项目其它脚本一致的规矩）
 * ======================================================================== */

const SPEC = {
  '--interval': { kind: 'value', desc: '采样间隔毫秒（默认 2000）' },
  '--timeout': { kind: 'value', desc: '单次 HTTP 超时毫秒（默认 1500）' },
  '--fail-threshold': { kind: 'value', desc: '连续失败几次判定死亡（默认 1）' },
  '--duration': { kind: 'value', desc: '总监控时长毫秒（默认 0=不限）' },
  '--stop-on-dead': { kind: 'flag', desc: '检测到死亡立即退出' },
  '--quiet': { kind: 'flag', desc: '只在状态变化时输出' },
  '--help': { kind: 'flag', desc: '显示帮助' },
};

const ARGV = process.argv.slice(2);
const VAL = {};
const ERRORS = [];

for (let i = 0; i < ARGV.length; i += 1) {
  const a = ARGV[i];
  const eq = a.indexOf('=');
  const bare = eq >= 0 ? a.slice(0, eq) : a;
  const inline = eq >= 0 ? a.slice(eq + 1) : null;
  const spec = SPEC[bare];
  if (!spec) {
    ERRORS.push({ arg: a, reason: '未知参数', hint: '运行 --help 查看可用参数' });
    continue;
  }
  if (spec.kind === 'flag') {
    if (inline !== null) {
      ERRORS.push({ arg: a, reason: '布尔开关不接受值', hint: `去掉 "=${inline}"` });
    }
    VAL[bare] = true;
    continue;
  }
  let v = inline;
  if (v === null) {
    const nxt = ARGV[i + 1];
    if (nxt === undefined || nxt.startsWith('-')) {
      ERRORS.push({ arg: a, reason: '缺少值', hint: `${bare} 〈值〉` });
      continue;
    }
    v = nxt;
    i += 1;
  }
  VAL[bare] = v;
}

if (ERRORS.length) {
  console.error('');
  console.error(`参数错误（${ERRORS.length} 处）`);
  for (const e of ERRORS) {
    console.error(`  ✗ ${e.arg}`);
    console.error(`    原因 ${e.reason}｜${e.hint}`);
  }
  console.error('');
  console.error('可用参数：');
  for (const [k, s] of Object.entries(SPEC)) console.error(`  ${k.padEnd(18)} ${s.desc}`);
  console.error('');
  process.exit(2);
}

if (VAL['--help']) {
  console.log('');
  console.log('用法：node scripts/service_heartbeat.mjs [选项]');
  console.log('');
  console.log('持续监控服务存活，死亡时记录精确到秒的时刻与死前状态。');
  console.log('');
  for (const [k, s] of Object.entries(SPEC)) console.log(`  ${k.padEnd(18)} ${s.desc}`);
  console.log('');
  console.log('产物：');
  console.log(`  ${JSONL}   逐行 JSON，一次状态变化一行`);
  console.log(`  ${STATE}   当前最新状态（滚动覆盖）`);
  console.log('');
  console.log('退出码：0 正常结束 / 1 监控期间出现死亡 / 2 无法启动');
  console.log('');
  process.exit(0);
}

function num(key, def) {
  const raw = VAL[key];
  if (raw === undefined) return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    console.error(`参数 ${key} 需要非负数字，收到：${raw}`);
    process.exit(2);
  }
  return n;
}

const INTERVAL = num('--interval', 2000);
const HTTP_TIMEOUT = num('--timeout', 1500);
const FAIL_THRESHOLD = num('--fail-threshold', 1);
const DURATION = num('--duration', 0);
const STOP_ON_DEAD = Boolean(VAL['--stop-on-dead']);
const QUIET = Boolean(VAL['--quiet']);

if (HTTP_TIMEOUT >= INTERVAL) {
  console.error('');
  console.error(`参数冲突：--timeout (${HTTP_TIMEOUT}) 必须小于 --interval (${INTERVAL})。`);
  console.error('原因：单次健康检查要等 HTTP_TIMEOUT 才返回，若它比采样间隔还长，');
  console.error('      下一次采样会在上一次还没结束时开始，采样堆叠、时间戳失去意义。');
  console.error('');
  console.error(`修法（二选一）：`);
  console.error(`  · 加大间隔：--interval ${HTTP_TIMEOUT * 2}  （得到 ${HTTP_TIMEOUT * 2}ms 间隔）`);
  console.error(`  · 缩短超时：--timeout ${Math.max(100, Math.floor(INTERVAL / 2))}  （配 ${INTERVAL}ms 间隔）`);
  console.error(`  · 或都不写，用默认：--interval 2000 --timeout 1500`);
  console.error('');
  process.exit(2);
}

/* ==========================================================================
 * 工具
 * ======================================================================== */

/** 本地时间，精确到秒。 */
function localStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function localClock(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 读 PID 文件。返回 {pid, port, startedAt, ...} 或 null。 */
function readPid() {
  try {
    const o = JSON.parse(fs.readFileSync(PID_FILE, 'utf-8'));
    return o && typeof o.pid === 'number' ? o : null;
  } catch {
    return null;
  }
}

/** ① PID 存活探测。signal 0 只探测不发送。EPERM 表示存在但无权限，仍算活。 */
function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/** ② 端口是否在监听。 */
function isListening(port) {
  return new Promise((resolve) => {
    const srv = net.createConnection({ host: '127.0.0.1', port });
    const done = (v) => { try { srv.destroy(); } catch { /* ignore */ } resolve(v); };
    srv.setTimeout(1000, () => done(false));
    srv.once('connect', () => done(true));
    srv.once('error', () => done(false));
  });
}

/** ③ HTTP 健康检查。返回 {ok, detail, data}。 */
async function httpHealth(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(HTTP_TIMEOUT),
    });
    if (!r.ok) return { ok: false, detail: `HTTP ${r.status}` };
    const j = await r.json();
    if (j && j.ok === true) {
      return { ok: true, detail: j.data?.status || 'UP', data: j.data || {} };
    }
    return { ok: false, detail: '响应 ok 不为 true' };
  } catch (e) {
    return { ok: false, detail: e.name === 'TimeoutError' ? `超时 ${HTTP_TIMEOUT}ms` : e.message };
  }
}

/** 追加一行 JSONL。失败不阻断监控（磁盘满等情况下也要继续观察）。 */
function appendJsonl(obj) {
  try {
    fs.mkdirSync(LOGS, { recursive: true });
    fs.appendFileSync(JSONL, JSON.stringify(obj) + '\n', 'utf-8');
  } catch { /* 落盘失败不阻断 */ }
}

function writeState(obj) {
  try {
    fs.mkdirSync(LOGS, { recursive: true });
    fs.writeFileSync(STATE, JSON.stringify(obj, null, 2) + '\n', 'utf-8');
  } catch { /* ignore */ }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ==========================================================================
 * 主流程
 * ======================================================================== */

async function main() {
  const boot = readPid();
  if (!boot) {
    console.error(`找不到 PID 文件：${PID_FILE}`);
    console.error('没有可监控的对象。请先启动服务：npm run serve');
    // 仍然写一条记录，说明监控没能开始
    appendJsonl({
      ts: new Date().toISOString(),
      tsLocal: localStamp(),
      status: 'NO_TARGET',
      note: 'PID 文件不存在，监控未开始',
    });
    return 2;
  }

  const PORT = boot.port || 4174;

  console.log('');
  console.log('服务心跳监控');
  console.log('─'.repeat(64));
  console.log(`  监控对象     PID ${boot.pid}（端口 ${PORT}）`);
  console.log(`  服务启动于   ${boot.startedAt || '（未知）'}`);
  console.log(`  采样间隔     ${INTERVAL}ms`);
  console.log(`  健康超时     ${HTTP_TIMEOUT}ms`);
  console.log(`  死亡阈值     连续 ${FAIL_THRESHOLD} 次 PID 探测失败`);
  console.log(`  监控时长     ${DURATION ? `${DURATION}ms` : '不限（Ctrl+C 结束）'}`);
  console.log(`  记录文件     ${JSONL}`);
  console.log(`  当前状态     ${STATE}`);

  /* --------------------------------------------------------------------------
   * 【启动时目标有效性预检】2026-12-10 加
   *
   * 实测踩到：PID 文件记的是 16020（已死），而 4174 实际由 3768（旧机制启动）
   * 在服务。心跳照旧监控 16020，立刻判 DEAD 并一直 DEAD 下去 ——
   * 屏幕上写着「服务已死」，但用户在浏览器里访问得好好的。
   *
   * 这种「监控对象选错了」比监控不到更糟：它输出的是**错误结论**。
   * 所以启动时必须核对三件事，不一致就大声说清楚：
   *   ① PID 文件里的 PID 是否存活
   *   ② 端口上是否有别的进程在听
   *   ③ 若 ①② 不一致，明确提示「PID 文件过期，实际监听者是 X」
   * ------------------------------------------------------------------------ */
  const preAlive = isAlive(boot.pid);
  const preListen = await isListening(PORT);
  let preOwner = null;
  if (preListen) {
    try {
      const { execFileSync } = await import('node:child_process');
      const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        `(Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`,
      ], { encoding: 'utf-8', timeout: 8000 }).trim();
      if (/^\d+$/.test(out)) preOwner = Number(out);
    } catch { /* ignore */ }
  }

  console.log('─'.repeat(64));

  if (!preAlive) {
    console.log('');
    console.log(`  ⚠ 监控对象 PID ${boot.pid} 已不存在（PID 文件过期）。`);
    if (preOwner && preOwner !== boot.pid) {
      console.log(`    但端口 ${PORT} 正由 PID ${preOwner} 监听，且有服务在响应。`);
      console.log(`    说明：有一个「不是本三件套启动」的实例在跑（很可能是计划任务用旧 ps1 拉起的）。`);
      console.log('');
      console.log('    可选做法：');
      console.log(`      · 想监控那个实例 → 先停掉它，再用 npm run serve 接管`);
      console.log(`      · 只想看它死没死 → 手动改 PID 文件为 ${preOwner} 后重启心跳`);
      console.log('      · 想统一机制    → 执行方案 A（重新注册计划任务指向新启动器）');
    } else if (!preListen) {
      console.log(`    端口 ${PORT} 也没有监听 —— 服务确实没在跑。`);
      console.log('    心跳将继续监控，服务一旦起来即可捕获。');
    }
    console.log('');
  } else if (preOwner && preOwner !== boot.pid) {
    // PID 活着但端口被别人占 —— 极罕见，通常是两个实例打架
    console.log('');
    console.log(`  ⚠ PID ${boot.pid} 存活，但端口 ${PORT} 被 PID ${preOwner} 占用。`);
    console.log('    两个实例可能在抢端口，建议先停掉一个。');
    console.log('');
  }

  console.log('');
  console.log('─'.repeat(64));
  console.log('');

  let seq = 0;
  let prevStatus = null;
  let lastAliveAt = null;        // 最后一次确认存活的时刻（Date）
  let lastGoodSample = null;     // 死前最后一次完整健康样本
  let failStreak = 0;
  let diedAt = null;             // 首次观测到死亡的时刻
  let sawAnyDeath = false;
  let firstAliveAt = null;       // 本次监控中首次看到存活的时刻（用于算存活时长）
  let lastBriefAt = 0;
  const startedAt = Date.now();

  // 允许外部停止
  let stopping = false;
  process.on('SIGINT', () => {
    stopping = true;
    console.log('');
    console.log('收到 SIGINT，正在退出…');
  });

  while (!stopping) {
    if (DURATION && Date.now() - startedAt >= DURATION) break;

    seq += 1;
    const now = new Date();
    const pidAlive = isAlive(boot.pid);
    const portListen = pidAlive ? await isListening(PORT) : false;
    const h = portListen ? await httpHealth(PORT) : { ok: false, detail: '端口未监听' };

    // ---- 三层判定 ----
    let status;
    if (!pidAlive) {
      failStreak += 1;
      status = failStreak >= FAIL_THRESHOLD ? 'DEAD' : 'DYING';
    } else {
      failStreak = 0;
      status = (portListen && h.ok) ? 'ALIVE' : 'DEGRADED';
    }

    if (status === 'ALIVE') {
      lastAliveAt = now;
      if (!firstAliveAt) firstAliveAt = now;
      lastGoodSample = {
        ts: now.toISOString(),
        tsLocal: localStamp(now),
        port: PORT,
        health: h.detail,
        archives: h.data?.archives ?? null,
        users: h.data?.users ?? null,
        groups: h.data?.groups ?? null,
      };
    }

    // ---- 死亡时刻判定 ----
    if (status === 'DEAD' && !diedAt) {
      diedAt = now;
      sawAnyDeath = true;
      const diedRec = {
        ts: now.toISOString(),
        tsLocal: localStamp(now),
        status: 'DEAD',
        pid: boot.pid,
        pidAlive: false,
        portListen: false,
        httpOk: false,
        httpDetail: '进程不存在',
        seq,
        note: `连续 ${failStreak} 次探测不到进程`,
        diedAt: now.toISOString(),
        diedAtLocal: localStamp(now),
        lastSeenAlive: lastAliveAt ? lastAliveAt.toISOString() : null,
        lastSeenAliveLocal: lastAliveAt ? localStamp(lastAliveAt) : null,
        diedBetween: lastAliveAt
          ? `${localStamp(lastAliveAt)} ~ ${localStamp(now)}`
          : `（监控开始前已死）`,
        aliveForMs: firstAliveAt ? (now - firstAliveAt) : null,
        aliveForSec: firstAliveAt ? Math.round((now - firstAliveAt) / 1000) : null,
        lastGoodSample,
      };
      appendJsonl(diedRec);
      writeState(diedRec);

      console.log(`[${localClock(now)}] DEAD      pid=${boot.pid}  port=--  http=--`);
      if (lastAliveAt) {
        // 【存活时长要用 firstAliveAt，不能用 lastAliveAt】
        // 2026-12-10 实测踩到：初版用 now - lastAliveAt，算出「约 1 秒」，
        // 而实际是 8 秒（08:40:28 首次观测 → 08:40:36 死亡）。
        // lastAliveAt 是「最后一次确认存活」，只反映最后一个采样间隔；
        // firstAliveAt 才是「本次监控中首次看到存活」，两者语义完全不同。
        // JSONL 里记的 aliveForMs 用的是 firstAliveAt，所以文件是对的、打印是错的
        // —— 这种「落盘数据对、显示错」最难发现，必须两边同源。
        const sec = firstAliveAt ? Math.round((now - firstAliveAt) / 1000) : null;
        console.log(`             死亡时刻   ${localStamp(now)}`);
        console.log(`             最后存活   ${localStamp(lastAliveAt)}`);
        console.log(`             死亡区间   ${localStamp(lastAliveAt)} ~ ${localStamp(now)}（精度 ${INTERVAL}ms）`);
        if (sec !== null) console.log(`             存活时长   约 ${sec} 秒（从 ${localStamp(firstAliveAt)} 首次观测算起）`);
      } else {
        console.log(`             死亡时刻   ${localStamp(now)}`);
        console.log(`             监控开始前服务已不在`);
      }
      if (lastGoodSample) {
        console.log(`             死前快照   档案 ${lastGoodSample.archives ?? '?'} · `
          + `用户 ${lastGoodSample.users ?? '?'} · 组 ${lastGoodSample.groups ?? '?'}`);
      }
      console.log(`             记录已写入 ${JSONL}`);
      console.log('');

      if (STOP_ON_DEAD) break;
    }

    // ---- 正常采样：只在状态变化时输出 ----
    // 【死亡首次记录已由上面的分支处理，这里要跳过，否则同一次采样记两遍】
    // 2026-12-10 实测：初版未跳过，DEAD 在 JSONL 里出现两条
    // （一条带 diedAt/lastGoodSample 的完整记录，一条只有状态变更的简版），
    // 事后统计死亡次数会翻倍。
    const justDied = (status === 'DEAD' && diedAt && +diedAt === +now);
    if (justDied) {
      prevStatus = status;
      lastBriefAt = Date.now();
    } else if (status !== prevStatus) {
      const tag = status.padEnd(9);
      if (status === 'ALIVE') {
        const liveMs = firstAliveAt ? Date.now() - firstAliveAt : 0;
        console.log(`[${localClock(now)}] ${tag} pid=${boot.pid}  port=OK  http=OK   活 ${Math.round(liveMs / 1000)}s`);
      } else if (status === 'DEGRADED') {
        console.log(`[${localClock(now)}] ${tag} pid=${boot.pid}  port=${portListen ? 'OK' : '--'}  http=${h.ok ? 'OK' : '--'}`);
        console.log(`             进程在但服务异常：${h.detail}`);
      } else if (status === 'DYING') {
        console.log(`[${localClock(now)}] ${tag} pid=${boot.pid}  探测失败 ${failStreak}/${FAIL_THRESHOLD}`);
      }

      const rec = {
        ts: now.toISOString(),
        tsLocal: localStamp(now),
        status,
        pid: boot.pid,
        pidAlive,
        portListen,
        httpOk: h.ok,
        httpDetail: h.detail,
        seq,
        note: prevStatus ? `${prevStatus} -> ${status}` : '首次采样',
        ...(status === 'ALIVE' ? {
          snapshot: {
            archives: h.data?.archives ?? null,
            users: h.data?.users ?? null,
            groups: h.data?.groups ?? null,
          },
        } : {}),
      };
      appendJsonl(rec);
      writeState(rec);
      prevStatus = status;
      lastBriefAt = Date.now();
    } else if (!QUIET && status === 'ALIVE' && Date.now() - lastBriefAt >= 30000) {
      // 每 30 秒一条简报，证明监控还活着（否则长时间无输出会让人怀疑脚本挂了）
      const liveMs = firstAliveAt ? Date.now() - firstAliveAt : 0;
      console.log(`[${localClock(now)}] ...仍在监控  pid=${boot.pid} 持续存活 ${Math.round(liveMs / 1000)}s  已采样 ${seq} 次`);
      lastBriefAt = Date.now();
    }

    if (!stopping) await sleep(INTERVAL);
  }

  // ---- 收尾 ----
  const endRec = {
    ts: new Date().toISOString(),
    tsLocal: localStamp(),
    status: 'MONITOR_END',
    pid: boot.pid,
    seq,
    sawAnyDeath,
    diedAt: diedAt ? diedAt.toISOString() : null,
    diedAtLocal: diedAt ? localStamp(diedAt) : null,
    note: stopping ? '用户中断' : (DURATION ? '监控时长到期' : '正常结束'),
  };
  appendJsonl(endRec);

  console.log('');
  console.log('─'.repeat(64));
  console.log(` 监控结束：共采样 ${seq} 次，${sawAnyDeath ? '检测到死亡' : '全程存活'}`);
  if (diedAt) console.log(` 死亡时刻：${localStamp(diedAt)}`);
  console.log(` 记录文件：${JSONL}`);
  console.log('');

  return sawAnyDeath ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error('');
    console.error(`心跳监控自身异常：${e?.stack || e}`);
    appendJsonl({
      ts: new Date().toISOString(),
      tsLocal: localStamp(),
      status: 'MONITOR_ERROR',
      note: String(e?.message || e),
    });
    process.exit(2);
  });
