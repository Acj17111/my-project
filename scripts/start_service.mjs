#!/usr/bin/env node
/**
 * scripts/start_service.mjs · 服务启动器（带 PID / 日志路径自报）
 *
 * ============================================================================
 * 一、解决什么问题
 * ============================================================================
 * 后台启动服务后最常见的三个困惑：
 *   ① 进程到底起来了没有？PID 是多少？
 *   ② 日志写到哪里去了？（后台启动时控制台是空的）
 *   ③ 想停的时候怎么停？PID 文件在哪？
 *
 * 本脚本把这三件事在启动时一次性打印清楚，并在三种异常情形下
 * 给出明确结论而不是静默：
 *
 *   情形                     行为
 *   ──────────────────────────────────────────────────────────────
 *   已在运行（同端口/同PID）   拒绝重复启动，打印已在运行的那个 PID 与端口
 *   端口被别的进程占用         拒绝启动，打印占用者 PID（Windows 用 netstat）
 *   启动后立刻退出（崩溃）     打印退出码 + 日志尾部，并删除失效的 PID 文件
 *   启动超时（进程活着但     打印「进程在但未响应」，保留 PID 文件供排查
 *     健康检查不过）
 *
 * ============================================================================
 * 二、适用环境
 * ============================================================================
 *   · Node.js >= 18（用 fetch 做健康检查）
 *   · Windows / macOS / Linux 均可
 *   · 项目根目录执行（脚本用自身位置推导 ROOT，不依赖 cwd）
 *
 *   Windows 特有：无法用 SIGTERM 优雅停子进程，停止请用 scripts/stop_service.mjs
 *   或 `taskkill /PID <pid> /T /F`（/T 连子进程一起停）。
 *
 * ============================================================================
 * 三、用法
 * ============================================================================
 *   node scripts/start_service.mjs                # 后台启动，打印 PID 与路径
 *   node scripts/start_service.mjs --foreground   # 前台启动（日志直接打到终端）
 *   node scripts/start_service.mjs --port 4180    # 换端口
 *   node scripts/start_service.mjs --force        # 已在运行时先停掉再启动
 *   node scripts/start_service.mjs --json         # 机器可读输出
 *
 * 产物位置（均在 logs/ 下，已被 .gitignore 忽略）：
 *   logs/service.pid        PID 文件（JSON，含 pid/port/startedAt/log）
 *   logs/service.out.log    服务标准输出
 *   logs/service.err.log    服务标准错误
 *
 * 退出码：
 *   0  成功启动（或 --force 重启成功）
 *   1  启动失败（进程立刻退出 / 健康检查不过）
 *   2  拒绝启动（已在运行 / 端口被占 / 用法错误）
 */

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LOGS = path.join(ROOT, 'logs');
const PID_FILE = path.join(LOGS, 'service.pid');
const OUT_LOG = path.join(LOGS, 'service.out.log');
const ERR_LOG = path.join(LOGS, 'service.err.log');
const ENTRY = path.join(ROOT, 'server', 'index.js');

const ARGV = process.argv.slice(2);
const FLAG = {
  foreground: ARGV.includes('--foreground') || ARGV.includes('-f'),
  force: ARGV.includes('--force'),
  json: ARGV.includes('--json'),
  quiet: ARGV.includes('--quiet'),
};
const portArgIdx = ARGV.indexOf('--port');
const PORT = portArgIdx >= 0 ? Number(ARGV[portArgIdx + 1]) : (Number(process.env.PORT) || 4174);

const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m',
};
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (s, k) => (color ? C[k] + s + C.reset : s);

/* ==========================================================================
 * 工具
 * ======================================================================== */

const out = [];
function say(line = '') {
  out.push(line);
  if (!FLAG.json && !FLAG.quiet) console.log(line);
}

/** 打印一组「标签 : 值」，标签统一宽度便于扫读。 */
function field(label, value, level) {
  const tag = label.padEnd(14, ' ');
  say(`  ${c(tag, level || 'dim')} ${value}`);
}

function section(title) {
  say('');
  say(c(`── ${title} ${'─'.repeat(Math.max(0, 58 - title.length))}`, 'bold'));
}

/** 读 PID 文件。返回对象或 null（不存在 / 内容损坏）。 */
function readPidFile() {
  try {
    const raw = fs.readFileSync(PID_FILE, 'utf-8');
    const o = JSON.parse(raw);
    if (!o || typeof o.pid !== 'number') return null;
    return o;
  } catch {
    return null;
  }
}

/** 进程是否存活。signal 0 只探测不发送。 */
function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM 表示进程存在但无权限——仍算存活
    return e.code === 'EPERM';
  }
}

/** 端口是否已被监听（尝试 bind，失败即被占）。 */
function isPortBusy(port) {
  // 【必须 bind 0.0.0.0 而不是 127.0.0.1】
  // 服务端 start() 用的是 HOST || '0.0.0.0'，监听所有网卡。
  // 而只 bind 127.0.0.1 时，Node 认为「我只占 loopback，别人占通配不冲突」，
  // 于是返回「端口空闲」→ 脚本继续启动新进程 → 新进程因 EADDRINUSE 退出，
  // 但健康检查打到的是**旧服务**，判定为「启动成功」。
  // 2026-12-10 实测踩到：本脚本报「启动成功 PID 20912」，
  // 而 4174 上跑的是另一个旧进程（netstat 显示 19884）。
  // 检测必须与生产监听方式一致，否则检测本身是假信号。
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (e) => resolve(e.code === 'EADDRINUSE'));
    srv.once('listening', () => srv.close(() => resolve(false)));
    srv.listen(port, '0.0.0.0');
  });
}

/**
 * 查端口占用者的 PID。
 * Windows 用 netstat -ano（不依赖 wmic —— 它常被安全策略禁用），
 * 类 Unix 用 lsof，取不到就返回 null（不阻断，只少一条信息）。
 */
function whoOwnsPort(port) {
  try {
    if (process.platform === 'win32') {
      const txt = execFileSync('netstat', ['-ano'], { encoding: 'utf-8', timeout: 8000 });
      const line = txt.split('\n').find((l) => l.includes(`:${port}`) && /LISTENING/i.test(l));
      if (!line) return null;
      const pid = line.trim().split(/\s+/).pop();
      return /^\d+$/.test(pid) ? Number(pid) : null;
    }
    const txt = execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf-8', timeout: 8000,
    });
    const pid = txt.trim().split('\n')[0];
    return /^\d+$/.test(pid) ? Number(pid) : null;
  } catch {
    return null;
  }
}

/** 健康检查。返回 {ok, detail}。 */
async function health(port, timeoutMs = 2000) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return { ok: false, detail: `HTTP ${r.status}` };
    const j = await r.json();
    if (j && j.ok === true) return { ok: true, detail: j.data?.status || 'UP' };
    return { ok: false, detail: '响应 ok 不为 true' };
  } catch (e) {
    return { ok: false, detail: e.name === 'TimeoutError' ? '超时' : e.message };
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 读日志尾部若干行，用于失败时定位。 */
function tail(file, n = 12) {
  try {
    const lines = fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean);
    return lines.slice(-n);
  } catch {
    return [];
  }
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

async function main() {
  const startedAt = new Date().toISOString();

  section('启动前检查');
  field('项目根目录', ROOT);
  field('入口文件', path.relative(ROOT, ENTRY));
  field('目标端口', String(PORT));

  // ---- 检查 1：入口是否存在 ----
  if (!fs.existsSync(ENTRY)) {
    field('结果', c('✗ 入口文件不存在，无法启动', 'red'));
    return finish(1, { status: 'error', reason: 'entry-missing' });
  }

  // ---- 检查 2：是否已有实例在运行（PID 文件）----
  const prev = readPidFile();
  if (prev && isAlive(prev.pid)) {
    section('已在运行');
    field('状态', c('拒绝重复启动', 'yellow'));
    field('PID', String(prev.pid));
    field('PID 文件', PID_FILE);
    field('日志（out）', prev.log?.out || OUT_LOG);
    field('日志（err）', prev.log?.err || ERR_LOG);
    field('启动于', prev.startedAt || '（未知）');
    field('端口', String(prev.port ?? PORT));

    if (!FLAG.force) {
      field('建议', `已在运行；要重启加 --force，要停止跑 node scripts/stop_service.mjs`);
      return finish(2, { status: 'already-running', pid: prev.pid });
    }
    section('--force 生效，先停止旧实例');
    try {
      process.kill(prev.pid, 'SIGTERM');
    } catch {
      /* Windows 上 SIGTERM 等同于强杀，失败也不阻断，后面会用 taskkill 兜底 */
    }
    // 等它退干净（最多 3 秒）
    for (let i = 0; i < 30 && isAlive(prev.pid); i += 1) await sleep(100);
    if (isAlive(prev.pid)) {
      try {
        if (process.platform === 'win32') {
          execFileSync('taskkill', ['/PID', String(prev.pid), '/T', '/F'], { timeout: 8000 });
        } else {
          process.kill(prev.pid, 'SIGKILL');
        }
      } catch { /* 忽略：下面会再验证一次 */ }
      await sleep(300);
    }
    field('旧实例', isAlive(prev.pid) ? c('✗ 停止失败', 'red') : c('✓ 已停止', 'green'));
    try { fs.unlinkSync(PID_FILE); } catch { /* 文件可能已被删 */ }
  } else if (prev) {
    // PID 文件存在但进程已死 —— 残留文件，清掉并报告
    field('残留 PID 文件', c(`存在但进程 ${prev.pid} 已不存在，已清理`, 'yellow'));
    try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
  }

  // ---- 检查 3：端口是否被占（可能是不经本脚本启动的实例）----
  const busy = await isPortBusy(PORT);
  if (busy) {
    const owner = whoOwnsPort(PORT);
    const h = await health(PORT);
    section('端口已被占用');
    field('状态', c('拒绝启动（端口冲突）', 'yellow'));
    field('端口', String(PORT));
    field('占用者 PID', owner ? String(owner) : '（查不到，可能需要管理员权限）');
    field('该端口健康检查', h.ok ? c(`✓ 已在提供服务（${h.detail}）`, 'green') : `✗ ${h.detail}`);
    field('判断', h.ok
      ? '看起来是本项目的服务已在运行（未经本脚本启动，故无 PID 文件）'
      : '占用者不是健康的本服务，请先查清是谁在用这个端口');
    field('建议', `换端口 --port <n>，或先停掉占用者；Windows: taskkill /PID ${owner || '<pid>'} /T /F`);
    return finish(2, { status: 'port-busy', port: PORT, ownerPid: owner, healthy: h.ok });
  }

  // ---- 前台模式：直接 exec，日志打到终端 ----
  if (FLAG.foreground) {
    section('前台启动');
    field('说明', '日志直接输出到当前终端；Ctrl+C 停止');
    field('PID', '（即当前终端中的子进程，退出后失效）');
    say('');
    const child = spawn(process.execPath, [ENTRY], {
      cwd: ROOT, stdio: 'inherit', env: { ...process.env, PORT: String(PORT) },
    });
    const code = await new Promise((r) => child.on('exit', r));
    say('');
    field('退出码', String(code), code === 0 ? 'green' : 'red');
    return finish(code === 0 ? 0 : 1, { status: 'foreground-exit', code });
  }

  // ---- 后台启动 ----
  fs.mkdirSync(LOGS, { recursive: true });
  // 追加分隔线，便于区分多次启动
  const banner = `\n${'='.repeat(70)}\n[启动] ${startedAt}  端口 ${PORT}\n${'='.repeat(70)}\n`;
  fs.appendFileSync(OUT_LOG, banner, 'utf-8');
  fs.appendFileSync(ERR_LOG, banner, 'utf-8');

  const outFd = fs.openSync(OUT_LOG, 'a');
  const errFd = fs.openSync(ERR_LOG, 'a');

  section('启动进程');
  const child = spawn(process.execPath, [ENTRY], {
    cwd: ROOT,
    detached: true,                 // 独立进程组：父进程退出后子进程继续活
    stdio: ['ignore', outFd, errFd], // 标准输入丢弃，输出重定向到日志
    env: { ...process.env, PORT: String(PORT) },
  });
  child.unref();
  fs.closeSync(outFd);
  fs.closeSync(errFd);

  const pid = child.pid;
  // 立刻写 PID 文件（即使后面检查失败，也留下排查线索）
  const rec = {
    pid,
    port: PORT,
    startedAt,
    entry: path.relative(ROOT, ENTRY),
    log: { out: OUT_LOG, err: ERR_LOG },
  };
  fs.writeFileSync(PID_FILE, JSON.stringify(rec, null, 2) + '\n', 'utf-8');
  field('已派生进程', `PID ${pid}`);

  // ---- 等健康检查通过（最多 15 秒）----
  section('等待服务就绪');
  let healthOk = false;
  let lastDetail = '';
  const deadline = Date.now() + 15000;
  let exited = null;
  child.on('exit', (code, sig) => { exited = { code, sig }; });

  while (Date.now() < deadline) {
    if (exited) break;                        // 进程自己退了，不用再等
    const h = await health(PORT, 1500);
    if (h.ok) { healthOk = true; lastDetail = h.detail; break; }
    lastDetail = h.detail;
    await sleep(400);
  }

  // ---- 崩溃：进程已退出 ----
  if (!healthOk && (exited || !isAlive(pid))) {
    section('启动失败：进程已退出');
    field('状态', c('✗ 启动失败', 'red'));
    field('PID', `${pid}（已不存在）`, 'red');
    field('退出码', exited ? String(exited.code) : '（未捕获）', 'red');
    if (exited?.sig) field('信号', exited.sig, 'red');
    field('最后一次探测', lastDetail);
    try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
    field('PID 文件', '已删除（避免留下失效 PID 误导下次启动）');
    const errTail = tail(ERR_LOG, 12);
    if (errTail.length) {
      section('错误日志尾部（logs/service.err.log）');
      errTail.forEach((l) => say('  ' + c(l, 'dim')));
    }
    return finish(1, { status: 'crashed', pid, code: exited?.code ?? null, detail: lastDetail });
  }

  // ---- 超时：进程活着但健康检查不过 ----
  if (!healthOk) {
    section('启动异常：进程在但未响应');
    field('状态', c('⚠ 进程存活，但健康检查 15 秒内未通过', 'yellow'));
    field('PID', `${pid}（仍在运行）`);
    field('最后一次探测', lastDetail);
    field('PID 文件', '已保留（便于排查，如确认无用请删）');
    say('');
    say(c('  排查建议：', 'bold'));
    say(`    · 看日志：${ERR_LOG}`);
    say(`    · 确认端口：netstat -ano | findstr :${PORT}`);
    say(`    · 停止：node scripts/stop_service.mjs`);
    return finish(1, { status: 'unhealthy', pid, detail: lastDetail });
  }

  // ---- 成功 ----
  section(c('启动成功', 'green'));
  field('PID', String(pid), 'green');
  field('PID 文件', PID_FILE);
  field('日志（out）', OUT_LOG);
  field('日志（err）', ERR_LOG);
  field('端口', String(PORT));
  field('健康状态', `✓ ${lastDetail}`, 'green');
  say('');
  say(c('  常用命令：', 'bold'));
  say(`    看日志   ${process.platform === 'win32' ? 'Get-Content' : 'tail -f'} "${OUT_LOG}"`);
  say('    看状态   node scripts/service_status.mjs');
  say('    停止     node scripts/stop_service.mjs');

  return finish(0, { status: 'started', pid, port: PORT, pidFile: PID_FILE, log: rec.log });
}

function finish(code, payload) {
  if (FLAG.json) console.log(JSON.stringify({ ok: code === 0, ...payload }, null, 2));
  return code;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(c(`\n启动器自身异常：${e?.stack || e}`, 'red'));
    process.exit(1);
  });
