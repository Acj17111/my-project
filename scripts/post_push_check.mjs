#!/usr/bin/env node
/**
 * scripts/post_push_check.mjs · 推送后自检
 *
 * ============ 副作用声明 ============
 * 本脚本**只读**：不写云端、不改代码、不提交、不推送。
 * 唯一写入是自检报告文件（默认 output/post_push/），可用 --no-report 关闭。
 * 不启动常驻服务，不占用 4174 端口。
 *
 * ============ 为什么需要 ============
 * 项目已有一套成熟检查器（verify_all / selftest / check:* 共 40+ 条命令），
 * 但它们是「手动想起来才跑」。推送后最该验的四件事恰恰最容易漏：
 *   ① 推上去的到底是不是本地最新（推错 commit / 漏推）
 *   ② 代码规范有没有在新改动上破功
 *   ③ 依赖有没有飘（云端 SDK 版本必须锁死）
 *   ④ 测试有没有因为最新改动变红
 * 本脚本把这几件事串成一次运行，并在失败时给出**可直接执行**的修法。
 *
 * ============ 与 verify_all 的分工（重要，避免重复造轮子） ============
 *   verify_all      业务与权限体系的深度体检（19+ 项，1-2 分钟）
 *   post_push_check 推送这一动作的**验收**（4 组，约 8 秒；--full 含测试约 5 分钟）
 * 两者不重叠：前者问「系统对不对」，后者问「这次推送成不成立」。
 *
 * ============ 用法 ============
 *   node scripts/post_push_check.mjs                  # 标准（跳过慢测试，约 8s）
 *   node scripts/post_push_check.mjs --full           # 全量（含 1041 项测试，约 5min）
 *   node scripts/post_push_check.mjs --offline        # 断网可跑（跳过远端一致性）
 *   node scripts/post_push_check.mjs --json           # 机器可读输出
 *   node scripts/post_push_check.mjs --no-report      # 不落盘报告
 *   node scripts/post_push_check.mjs --quiet          # 只输出结论
 *
 * ============ 挂死现场自动取证（2026-12-13 新增） ============
 * 背景：一次 --full 挂死 1198s，只留下 JSON 报告，没有调用栈/句柄/原始输出，
 *       只能定位到「卡在不会 resolve 的 await 上」，无法定位到具体行。
 *
 * 机制：run() 内挂一个 CPU 看门狗，判定条件（两者同时成立）：
 *       ① 已运行 ≥ --hang-grace（默认 120s）
 *       ② 连续 --hang-idle 次采样（间隔 --hang-sample，默认 30s）CPU 增量为 0
 *       命中后**先取证、再杀树**（杀了就采不到了）。
 *
 * 证据落盘：output/post_push/hang-<YYYYMMDD-HHmmss>-pid<PID>/
 *   00-summary.txt     判定依据与时间线（先写，保证即便后续失败也有记录）
 *   01-cpu-samples.txt CPU/内存/线程/句柄变化序列
 *   02-process-tree.txt 与挂死进程有血缘关系的进程树（已过滤无关进程）
 *   03-network.txt     相关 PID 的网络连接（区分「等网络」还是「等内部状态」）
 *   04-child-output.txt 子进程实时输出尾部（spawn 流式收流，含卡点前最后一步）
 *   05-gaps.txt        本次拿到与拿不到的证据清单（如实记录，防误判）
 *
 * 保留策略：默认最多 20 份（--hang-keep 可调），超出按时间从旧到新删除。
 * 不干扰原则：只用只读查询（PowerShell CIM / netstat），不 attach 调试器、
 *            不注入、不发信号；整个采集有 20s 总预算，任一步失败只告警不抛错。
 * 关闭方式：--no-hang-forensics（例如 CI 里不需要现场证据时）
 *
 * ============ 退出码 ============
 *   0  全部通过
 *   1  有失败项（阻断）
 *   2  参数错误 / 环境不可用（连 git 都没有）
 *
 * ============ 挂到 pre-push hook（可选） ============
 *   见文件末尾「如何自动运行」注释。
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureHangEvidence } from './lib/hang_forensics.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------- 参数 ----------
const ARGS = process.argv.slice(2);
const has = (f) => ARGS.includes(f);
const val = (f, d) => {
  const i = ARGS.indexOf(f);
  if (i < 0) return d;
  const v = ARGS[i + 1];
  if (!v || v.startsWith('--')) die(2, `${f} 后需要跟一个值`);
  return v;
};

const FULL = has('--full');
const OFFLINE = has('--offline');
const JSON_OUT = has('--json');
const NO_REPORT = has('--no-report');
const QUIET = has('--quiet');

// 未知参数直接报错，不静默忽略（静默忽略比报错更危险）
const KNOWN = new Set([
  '--full', '--offline', '--json', '--no-report', '--quiet', '--timeout',
  '--no-hang-forensics', '--hang-grace', '--hang-sample', '--hang-idle', '--hang-keep',
]);
let skipNext = false;
const VALUE_ARGS = new Set([
  '--timeout', '--hang-grace', '--hang-sample', '--hang-idle', '--hang-keep',
]);
for (const a of ARGS) {
  if (skipNext) { skipNext = false; continue; }
  if (VALUE_ARGS.has(a)) { skipNext = true; continue; }
  if (!KNOWN.has(a)) die(2, `未知参数：${a}\n       用 --help 查看可用参数`);
}
if (has('--help') || has('-h')) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('* ============ 用法')[0].split('/**')[1]);
  process.exit(0);
}

const TIMEOUT_SEC = Number(val('--timeout', '600'));

// ---------- 挂死看门狗（详见 run() 内注释与 scripts/lib/hang_forensics.mjs） ----------
/** 宽限期：运行未满此秒数不做挂死判定，避免误判「正常但慢」 */
const HANG_GRACE_SEC = Number(val('--hang-grace', '120'));
/** 采样间隔（秒） */
const HANG_SAMPLE_SEC = Number(val('--hang-sample', '30'));
/** 连续多少次采样 CPU 无增长才判定挂死 */
const HANG_IDLE_SAMPLES = Number(val('--hang-idle', '3'));
/** 证据保留份数上限 */
const HANG_KEEP = Number(val('--hang-keep', '20'));
/** --no-hang-forensics 可整体关闭取证（例如 CI 里不需要） */
const HANG_WATCH = !has('--no-hang-forensics');

/**
 * 为采样找一个「真正在干活」的目标 PID。
 *
 * 实测结论（2026-12-13，两组对照）：
 *   · node 命令走 shell:false → child.pid 就是真 node，采样直接可用
 *     （实测 threads=9 / mem=51.9MB，确实是活进程）
 *   · npm 走 shell:true        → child.pid 是 cmd.exe 外壳，对它采样只能得到
 *     threads=1 / mem=8MB / cpu≈0，会把「正常跑完的 1041 项测试」误判成挂死
 *     （2026-12-13 真实误报过一次）
 *
 * 所以：只有走 shell 分支（npm）时才需要沿父子链往下找 node 后代。
 * 非 shell 分支直接返回原 PID，避免无谓的额外查询开销。
 */
function resolveSampleTarget(rootPid, usedShell) {
  if (!usedShell || process.platform !== 'win32') return rootPid;
  try {
    const ps = '$ErrorActionPreference="SilentlyContinue"; ' +
      'Get-CimInstance Win32_Process | ' +
      'Where-Object { $_.Name -match "node|cmd" } | ' +
      'ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.Name)" }';
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', timeout: 8000, windowsHide: true,
    });
    const lines = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
    if (!lines.length) return rootPid;

    const kids = new Map(); // ppid -> [{pid,name}]
    for (const ln of lines) {
      const [pid, ppid, name] = ln.split('|');
      if (!pid || !ppid) continue;
      const k = Number(ppid);
      if (!kids.has(k)) kids.set(k, []);
      kids.get(k).push({ pid: Number(pid), name: String(name || '').toLowerCase() });
    }

    // 广度优先找最深的 node 进程
    let best = rootPid;
    let bestDepth = 0;
    const q = [{ pid: Number(rootPid), depth: 0 }];
    const seen = new Set([Number(rootPid)]);
    while (q.length) {
      const cur = q.shift();
      for (const k of (kids.get(cur.pid) || [])) {
        if (seen.has(k.pid)) continue;
        seen.add(k.pid);
        if (k.name.startsWith('node') && cur.depth + 1 > bestDepth) {
          best = k.pid;
          bestDepth = cur.depth + 1;
        }
        q.push({ pid: k.pid, depth: cur.depth + 1 });
      }
    }
    return best;
  } catch {
    return rootPid;
  }
}

/**
 * 读单个进程的 CPU/内存/线程/句柄。
 * 与 hang_forensics 的 sampleProcesses 分开：这里只要一个 PID，查询更轻。
 */
function sampleProcessesFor(pid) {
  if (process.platform === 'win32') {
    const ps = `$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; ` +
      'if ($p) { "$($p.CPU)|$([math]::Round($p.WorkingSet64/1MB,1))|$($p.Threads.Count)|$($p.HandleCount)" }';
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', timeout: 8000, windowsHide: true,
    });
    const out = String(r.stdout || '').trim();
    if (!out) return null;
    const [cpu, mem, threads, handles] = out.split('|');
    return {
      cpuSec: Number(cpu),
      memMB: Number(mem),
      threads: Number(threads),
      handles: Number(handles),
    };
  }
  const r = spawnSync('ps', ['-o', 'etime=,pcpu=,rss=,nlwp=', '-p', String(pid)], {
    encoding: 'utf8', timeout: 8000,
  });
  const out = String(r.stdout || '').trim();
  if (!out) return null;
  const cols = out.split(/\s+/);
  return {
    cpuSec: Number(cols[1]) || 0,
    memMB: Math.round((Number(cols[2]) || 0) / 1024),
    threads: Number(cols[3]) || 0,
    handles: 0,
  };
}

// ---------- 输出 ----------
const results = [];
let currentGroup = '';

function die(code, msg) {
  console.error(`\n[FAIL] ${msg}\n`);
  process.exit(code);
}

function group(title) {
  currentGroup = title;
  if (!QUIET && !JSON_OUT) {
    console.log('');
    console.log(`── ${title} ${'─'.repeat(Math.max(0, 58 - title.length * 2))}`);
  }
}

/**
 * 记录一条检查结果
 * @param {'PASS'|'FAIL'|'SKIP'} level
 */
function record(name, level, detail, fix = '') {
  results.push({ group: currentGroup, name, level, detail, fix });
  if (JSON_OUT || QUIET) return;
  const icon = level === 'PASS' ? '✓' : level === 'FAIL' ? '✗' : '⊘';
  const pad = '  ' + icon + ' ' + name;
  console.log(`${pad}${' '.repeat(Math.max(2, 34 - [...name].length * 2))}${detail}`);
  if (level === 'FAIL' && fix) {
    for (const line of fix.split('\n')) console.log(`      ${line}`);
  }
}

/**
 * 强制终止一棵进程树。
 *
 * 为什么不能只依赖 execFile 的 timeout：
 *   实测踩过（2026-12-13）——`npm test` 设了 timeout 1200s，到点后 execFile
 *   确实回调了 killed=true，但 Node 测试进程仍作为「孤儿孙进程」继续存活。
 *   原因是 Windows 下 .cmd 必须配 shell:true，此时被 spawn 的是 cmd.exe，
 *   timeout 只杀 cmd.exe 这一层，孙进程（node --test 及其子进程）会脱离父子
 *   关系继续跑满全程。表面报「超时」，实际资源没释放、耗时翻倍。
 *
 * 正解：Windows 用 taskkill /T /F 按 PID 连带整棵树；POSIX setsid 后 kill 进程组。
 * 杀不掉只告警不抛错——收尾动作失败不应掩盖真正的判定结果。
 */
function killTree(pid, logger = console) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      // /T 连带子进程，/F 强制。spawnSync 同步等它完成，避免竞态。
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 15000,
      });
    } else {
      // 负 PID = 整个进程组
      try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); }
    }
  } catch (e) {
    logger.warn?.(`  ⚠ 终止进程树失败（PID ${pid}）：${e.message}`);
  }
}

/** 跑一条命令，不抛异常 */
async function run(cmd, args, opts = {}) {
  // Windows 两连坑（都实测踩过）：
  //   ① execFile('npm') → ENOENT：npm 是 npm.cmd 不是 .exe
  //   ② execFile('npm.cmd') 直接调 → EINVAL：Node 从 v18.20/20.12 起
  //      禁止在无 shell 时执行 .cmd/.bat（CVE-2024-27980 修复的副作用）
  // 正解：.cmd 必须配 shell:true，且参数要自行加引号防注入。
  const isWinCmd = process.platform === 'win32' && cmd === 'npm';
  const exe = isWinCmd ? 'npm.cmd' : cmd;
  const quote = (s) => (/[\s"&|<>^]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : s);
  const finalArgs = isWinCmd ? args.map(quote) : args;
  const timeoutMs = (opts.timeoutSec ?? TIMEOUT_SEC) * 1000;

  /**
   * 为什么从 execFile 改成 spawn（2026-12-13）
   *
   * execFile 是「缓冲模式」：stdout/stderr 全部攒在内存，只在子进程退出时
   * 一次性回调。后果有两个，都造成过实际损失：
   *   ① 挂死时拿不到任何中间输出。上次 1198s 挂死，TAP 汇总一行都没留下来，
   *      只能靠猜「卡在哪」；有流式输出就能看出最后跑完的是哪个文件。
   *   ② maxBuffer 超限会静默杀进程。128MB 对 1041 项测试的 TAP 输出来说
   *      不算宽裕，一旦超限报错还极难辨认（错误信息只提 maxBuffer）。
   *
   * spawn + 流式收流的收益：
   *   · 边收边攒，挂死时能拿到「死前最后 N KB」，这是定位的关键线索；
   *   · 无 maxBuffer 限制，只按需截断（见 MAX_KEEP_BYTES）；
   *   · 顺带能把输出实时落盘，供事后完整复盘。
   *
   * 代价与对策：
   *   · spawn 不像 execFile 那样自动抛 err.code，退出码要自己从 close 事件取；
   *   · 需要自己处理 stdout/stderr 的 'error' 与底层 pipe 断裂；
   *   · 编码：显式 utf8，避免 Windows 默认 GBK 造成中文乱码。
   */
  const MAX_KEEP_BYTES = 64 * 1024 * 1024; // 单流保留上限，超出后丢弃后续（见 truncate 逻辑）

  let child = null;
  let timedOut = false;
  let stdoutBuf = '';
  let stderrBuf = '';
  let stdoutDropped = 0;
  let stderrDropped = 0;
  /** 供取证模块读取「截至目前」的输出（正是 execFile 拿不到的那部分） */
  const liveOutput = () => ({
    stdout: stdoutBuf,
    stderr: stderrBuf,
    stdoutDropped,
    stderrDropped,
  });

  const spawnPromise = new Promise((resolve) => {
    try {
      child = spawn(exe, finalArgs, {
        shell: isWinCmd,
        cwd: ROOT,
        windowsHide: true,
        env: { ...process.env, ...(opts.env || {}) },
        // 不用 inherit：全部走 pipe 由我们收集
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      // spawn 本身同步抛错（如 ENOENT），与 execFile 的语义保持一致
      resolve({ code: e.code === null ? 1 : e.code, out: '', err: String(e.message || e), timeout: false });
      return;
    }

    // ---- 流式收流：必须显式声明编码，否则 Windows 下子进程中文会变乱码 ----
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    /**
     * 分片拼接的唯一正确做法：只做字符串 +，不做任何「按行处理」。
     *
     * 一个 UTF-8 汉字占 3 字节，chunk 边界可能正好把一个字切成两半。
     * 这种情况由 setEncoding('utf8') 在内部用 StringDecoder 处理——
     * 它会把不完整的尾字节留到下一个 chunk 再拼，所以这里拿到的
     * chunk 一定是完整的字符串，直接 + 就是安全的。
     * 如果自己用 Buffer.concat 再 toString，反而会在边界处产生替换字符。
     */
    const append = (which, chunk) => {
      const cur = which === 'out' ? stdoutBuf : stderrBuf;
      if (cur.length >= MAX_KEEP_BYTES) {
        if (which === 'out') stdoutDropped += chunk.length; else stderrDropped += chunk.length;
        return;
      }
      const room = MAX_KEEP_BYTES - cur.length;
      if (chunk.length > room) {
        if (which === 'out') {
          stdoutBuf += chunk.slice(0, room);
          stdoutDropped += chunk.length - room;
        } else {
          stderrBuf += chunk.slice(0, room);
          stderrDropped += chunk.length - room;
        }
        return;
      }
      if (which === 'out') stdoutBuf += chunk; else stderrBuf += chunk;
    };

    child.stdout.on('data', (c) => append('out', c));
    child.stderr.on('data', (c) => append('err', c));

    // 流自身出错（如管道被对端关闭）不应让整个 run 悬空
    child.stdout.on('error', () => {});
    child.stderr.on('error', () => {});

    // ---- 结束条件判断 ----
    //
    // 用 'close' 而不是 'exit'：
    //   'exit' 在子进程退出瞬间就触发，此时 stdout/stderr 可能还有未读完的数据；
    //   'close' 等所有 stdio 流都关闭后才触发，能保证缓冲已收全。
    //   这正是 execFile 内部的做法，保持一致才不会丢尾部输出。
    child.on('close', (code, signal) => {
      const trail = (buf, dropped) => {
        if (!dropped) return buf;
        const mark = `\n\n[输出超限：已保留前 ${(MAX_KEEP_BYTES / 1024 / 1024).toFixed(0)}MB，`
          + `丢弃后续 ${dropped} 字符]\n`;
        // 保留头部（通常含错误起点）与尾部（含 TAP 汇总），中间标注截断
        const tailLen = Math.min(64 * 1024, buf.length);
        return buf.slice(0, buf.length - tailLen) + mark + buf.slice(-tailLen);
      };
      const outText = trail(stdoutBuf, stdoutDropped);
      const errText = trail(stderrBuf, stderrDropped);

      // 退出码语义对齐 execFile：被信号杀死时 code 为 null，用 1 兜底；
      // 超时统一报 124（与 coreutils timeout 的约定一致）。
      const exitCode = timedOut ? 124 : (code ?? (signal ? 1 : 1));
      resolve({
        code: exitCode,
        out: outText,
        err: errText || (signal ? `进程被信号终止：${signal}` : ''),
        timeout: timedOut,
      });
    });

    // spawn 失败（命令不存在、权限不足等）走 'error'，不会触发 'close'
    child.on('error', (e) => {
      resolve({
        code: e.code === null ? 1 : e.code,
        out: stdoutBuf,
        err: stderrBuf || String(e.message || e),
        timeout: timedOut,
      });
    });
  });

  /**
   * 硬超时：必须「先杀树」，不能交给子进程的 timeout（spawn 本来也没有 timeout 选项）。
   *
   * 实测数据（2026-12-13，三组对照，孙进程是长跑 600s 的 node）：
   *   ① 无 shell + 用 timeout    → 孙进程 ✓ 已清除
   *   ② 有 shell + 用 timeout    → 孙进程 ❌ 残留（孤儿）
   *   ③ 有 shell + timeout 之后杀树 → 孙进程 ❌ 残留
   *
   * ②③ 的根因：shell:true 时 child.pid 是 cmd.exe，超时先杀掉 cmd.exe，
   * 子树关系随即断裂；此后 taskkill /T 已无从追溯孙进程。
   *
   * 所以顺序必须是：在超时时刻由我们「先」对还活着的 cmd.exe 执行 /T 杀树，
   * 整棵树才会被连带终止。项目里 npm test 正是走 shell 分支，是这个坑的
   * 直接受害者（曾出现 1200s 到点后测试进程仍在跑）。
   */
  const startedAt = Date.now();
  const cpuSamples = [];
  const hardTimer = setTimeout(async () => {
    timedOut = true;
    // 顺序关键：先取证，再杀树。杀了就采不到了。
    await captureBeforeKill();
    if (child && child.pid) killTree(child.pid);
    // 兜底：若 'close' 因整棵树被强杀而迟迟不来，1s 后强制收尾
    setTimeout(() => {
      if (child && !child.killed) child.kill('SIGKILL');
    }, 1000);
  }, timeoutMs);

  /**
   * 挂死看门狗（与硬超时是两件事）。
   *
   * 硬超时 = 「到点就停」，不管卡没卡；
   * 看门狗 = 「判定它卡了」，可以远早于硬超时触发，尽早留下证据。
   *
   * 判定条件（两者同时成立）：
   *   ① 已运行 ≥ HANG_GRACE_SEC（宽限期，默认 120s）
   *      —— 避免正常但慢的命令被误判
   *   ② 连续 HANG_IDLE_SAMPLES 次采样（间隔 HANG_SAMPLE_SEC，默认 30s）
   *      CPU 增量均为 0
   *      —— 避免「恰好在请求间隙」被误判
   *
   * 实测依据（2026-12-13 那次挂死）：8 秒内 CPU 增量 0、TCP 仅 1 条 Listen，
   * 即典型「停在不会 resolve 的 await」。故以 CPU 停滞为主判据。
   *
   * 只看 CPU 会漏掉死循环（CPU 100% 但那也是挂死），所以额外加一条：
   * 运行超过 HARD_RATIO × 超时 仍未结束，也补采一次现场。
   */
  let watchdogTimer = null;
  let idleStreak = 0;
  let lastCpu = null;
  let evidenceDone = false;

  /** 采集现场（幂等，只采一次） */
  async function captureBeforeKill(reason) {
    if (evidenceDone) return;
    evidenceDone = true;
    if (!child || !child.pid) return;
    try {
      const outRoot = path.join(ROOT, 'output', 'post_push');
      // 关键：把「截至目前」的流式输出一并交给取证模块。
      // 这是从 execFile 换成 spawn 的主要收益——execFile 此时只能拿到空字符串。
      const live = liveOutput();
      const res = captureHangEvidence(
        {
          reason: reason || '硬超时到点，判定为挂死',
          child,
          cmd,
          args,
          elapsedMs: Date.now() - startedAt,
          samples: cpuSamples,
          timeoutSec: opts.timeoutSec ?? TIMEOUT_SEC,
          stdoutSoFar: live.stdout,
          stderrSoFar: live.stderr,
          stdoutDropped: live.stdoutDropped,
          stderrDropped: live.stderrDropped,
        },
        outRoot,
        { quiet: QUIET || JSON_OUT, keep: HANG_KEEP },
      );
      if (res.error) console.warn(`  ⚠ 取证失败：${res.error}`);
    } catch (e) {
      // 取证绝不能把自检本身弄崩
      console.warn(`  ⚠ 取证异常（已忽略）：${e.message}`);
    }
  }

  /** 单次采样：读子进程 CPU 秒数 */
  function sampleOnce() {
    if (!child || !child.pid) return;
    try {
      /**
       * 采样对象的选择（详见 resolveSampleTarget 注释）：
       *   node → shell:false，child.pid 即真 node，直接用；
       *   npm  → shell:true，child.pid 是 cmd.exe 外壳，必须往下找 node 后代。
       * 若不区分，会把「正常跑完的测试」误判成挂死（2026-12-13 真实误报过）。
       */
      const targetPid = resolveSampleTarget(child.pid, isWinCmd);
      const snap = sampleProcessesFor(targetPid);
      if (!snap) return;
      cpuSamples.push({
        t: Date.now() - startedAt,
        pid: targetPid,
        isShellOnly: targetPid === child.pid && isWinCmd,
        cpuSec: snap.cpuSec,
        memMB: snap.memMB,
        threads: snap.threads,
        handles: snap.handles,
      });
      // 仍是外壳（单线程）时不能据此判挂死——外壳本来就在等子进程
      if (isWinCmd && targetPid === child.pid && snap.threads <= 1) {
        idleStreak = 0;
        lastCpu = snap.cpuSec;
        return;
      }
      if (lastCpu !== null && Math.abs(snap.cpuSec - lastCpu) < 0.01) {
        idleStreak += 1;
      } else {
        idleStreak = 0;
      }
      lastCpu = snap.cpuSec;
    } catch { /* 采样失败不影响主流程 */ }
  }

  if (HANG_WATCH) {
    watchdogTimer = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      if (elapsed < HANG_GRACE_SEC * 1000) return; // 宽限期内不判定
      sampleOnce();
      if (idleStreak >= HANG_IDLE_SAMPLES) {
        // 已经判定挂死：先取证，但不杀——让硬超时统一负责终止，
        // 以免两处杀树互相干扰。取证是幂等的，硬超时会再调一次但直接返回。
        captureBeforeKill(
          `CPU 连续 ${idleStreak} 次采样无增长（采样间隔 ${HANG_SAMPLE_SEC}s，` +
          `已运行 ${(elapsed / 1000).toFixed(0)}s）→ 判定为挂死`,
        );
      }
    }, HANG_SAMPLE_SEC * 1000);
  }

  try {
    return await spawnPromise;
  } finally {
    clearTimeout(hardTimer);
    if (watchdogTimer) clearInterval(watchdogTimer);
  }
}

// ============================================================================
// 第一组：推送状态（本次推送到底成不成立）
// ============================================================================
async function checkPushState() {
  group('一 · 推送状态');

  // 1.1 当前分支
  const br = await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { timeoutSec: 15 });
  const branch = br.out.trim() || '(unknown)';
  if (br.code === 0) record('当前分支', 'PASS', branch);
  else record('当前分支', 'FAIL', '无法读取', 'git rev-parse --abbrev-ref HEAD');

  // 1.2 本地 HEAD
  const head = await run('git', ['rev-parse', 'HEAD'], { timeoutSec: 15 });
  const localSha = head.out.trim();
  if (head.code !== 0) {
    record('本地 HEAD', 'FAIL', '读取失败', 'git rev-parse HEAD');
    return {};
  }
  record('本地 HEAD', 'PASS', localSha.slice(0, 7));

  // 1.3 提交总数
  const cnt = await run('git', ['rev-list', '--count', 'HEAD'], { timeoutSec: 30 });
  const total = cnt.out.trim();
  if (cnt.code === 0) record('提交总数', 'PASS', `${total} 条`);
  else record('提交总数', 'FAIL', '读取失败', 'git rev-list --count HEAD');

  // 1.4 远端是否已收下这个 commit（断网时跳过）
  if (OFFLINE) {
    record('远端一致性', 'SKIP', '--offline 跳过');
  } else {
    const rurl = await run('git', ['config', '--get', 'remote.origin.url'], { timeoutSec: 15 });
    const remoteUrl = rurl.out.trim();
    if (rurl.code !== 0 || !remoteUrl) {
      record('远端一致性', 'FAIL', '未配置 origin', 'git remote add origin <url>');
    } else {
      const ls = await run('git', ['ls-remote', '--heads', 'origin', branch], { timeoutSec: 60 });
      if (ls.code !== 0) {
        // 无凭据 / 私有库无权限 → 环境问题，不是代码问题，记 SKIP
        const why = /could not read Username|Authentication failed|Permission/i.test(ls.err + ls.out)
          ? '无凭据/无权限'
          : /Repository not found/i.test(ls.err + ls.out)
            ? '远端仓库不可达'
            : (ls.timeout ? '超时' : '连接失败');
        record('远端一致性', 'SKIP', `${why}（本机无法访问远端）`);
      } else {
        const line = ls.out.split('\n').map((s) => s.trim()).filter(Boolean)[0];
        const remoteSha = line ? line.split(/\s+/)[0] : null;
        if (!remoteSha) {
          record('远端一致性', 'FAIL', `远端无 ${branch} 分支`,
            `远端还没有这个分支 → 执行：git push -u origin ${branch}`);
        } else if (remoteSha === localSha) {
          record('远端一致性', 'PASS', `远端 = 本地 = ${localSha.slice(0, 7)}`);
        } else {
          record('远端一致性', 'FAIL', `远端 ${remoteSha.slice(0, 7)} ≠ 本地 ${localSha.slice(0, 7)}`,
            `远端不是最新 → 执行：git push origin ${branch}\n` +
            `若远端有你不认识的提交 → 先 git fetch 看清楚，不要直接 --force`);
        }
      }
    }
  }

  // 1.5 工作区是否干净（脏不影响推送，但要提示）
  const st = await run('git', ['status', '--porcelain'], { timeoutSec: 30 });
  const dirty = st.out.split('\n').filter(Boolean);
  if (dirty.length === 0) {
    record('工作区', 'PASS', '干净');
  } else {
    // 非阻断：未提交改动是过程状态，不是缺陷
    record('工作区', 'SKIP', `${dirty.length} 个未提交改动（不影响已推内容）`);
  }

  return { branch, localSha, total, remoteUrl: (await run('git', ['config', '--get', 'remote.origin.url'], { timeoutSec: 10 })).out.trim() };
}

// ============================================================================
// 第二组：代码规范（这次改动有没有破功）
// ============================================================================
async function checkConventions() {
  group('二 · 代码规范');

  // 2.1 行尾约定
  const eol = await run('node', ['scripts/check_eol_convention.mjs'], { timeoutSec: 180 });
  if (eol.code === 0) {
    const m = eol.out.match(/文本（参与校验）\s+(\d+)\s+个/);
    record('行尾约定', 'PASS', m ? `${m[1]} 个文本文件全部符合` : '全部符合');
  } else if (/ENOENT|Cannot find module/i.test(eol.err)) {
    record('行尾约定', 'SKIP', '脚本缺失');
  } else {
    const bad = (eol.out.match(/\[EOL_MISMATCH\][^\n]*\n([^\n]*)/g) || []).length;
    record('行尾约定', 'FAIL', `${bad} 处不符合 .gitattributes`,
      '修法：git add --renormalize <文件> 后重新检出\n' +
      '若仍不符，检查 .gitattributes 是否有后置规则覆盖');
  }

  // 2.2 同名定义一致性（角色名单 / 常量分叉）
  const defs = await run('node', ['scripts/check_same_defs_20261207.mjs'], { timeoutSec: 180 });
  if (defs.code === 0) {
    const warn = (defs.out.match(/WARN/g) || []).length;
    record('定义一致性', 'PASS', warn ? `${warn} 处 WARN（不阻断）` : '无分叉');
  } else if (/ENOENT|Cannot find module/i.test(defs.err)) {
    record('定义一致性', 'SKIP', '脚本缺失');
  } else {
    record('定义一致性', 'FAIL', '存在内容分叉',
      '看输出里的「内容分叉」行，把两处常量统一到单一真源');
  }

  // 2.3 v2 接口存在性（前端声明 vs 后端路由）
  const v2 = await run('node', ['scripts/check_v2_api_20261207.mjs'], { timeoutSec: 180 });
  if (v2.code === 0) {
    const m = v2.out.match(/全部匹配（(\d+) \/ (\d+)）/);
    record('v2 接口', 'PASS', m ? `${m[1]}/${m[2]} 匹配` : '全部匹配');
  } else if (/ENOENT|Cannot find module/i.test(v2.err)) {
    record('v2 接口', 'SKIP', '脚本缺失');
  } else {
    record('v2 接口', 'FAIL', '前端声明了后端不存在的接口',
      '看输出里的「未匹配」路径，补后端路由或删前端声明');
  }

  // 2.4 注释与实现一致性
  const cm = await run('node', ['scripts/check_comment_api_20261207.mjs'], { timeoutSec: 180 });
  if (cm.code === 0) {
    const m = cm.out.match(/全部一致（(\d+) \/ (\d+)）/);
    record('注释一致性', 'PASS', m ? `${m[1]}/${m[2]} 一致` : '全部一致');
  } else if (/ENOENT|Cannot find module/i.test(cm.err)) {
    record('注释一致性', 'SKIP', '脚本缺失');
  } else {
    record('注释一致性', 'FAIL', '注释里的接口路径与实际不符',
      '看输出列出的差异行，修正注释或代码');
  }
}

// ============================================================================
// 第三组：依赖与安全
// ============================================================================
async function checkDeps() {
  group('三 · 依赖与安全');

  // 3.1 依赖版本锁定（云端 SDK 必须锁精确版本）
  const depArgs = OFFLINE ? ['scripts/check_deps_version.mjs', '--offline'] : ['scripts/check_deps_version.mjs'];
  const dep = await run('node', depArgs, { timeoutSec: 120 });
  if (dep.code === 0) {
    const m = dep.out.match(/结论：([^\n]*)/);
    record('依赖版本', 'PASS', m ? m[1].trim().slice(0, 40) : '健康');
  } else if (/ENOENT|Cannot find module/i.test(dep.err)) {
    record('依赖版本', 'SKIP', '脚本缺失');
  } else {
    // 区分「依赖真有问题」与「网络导致查不到 dist-tags」
    const netFail = /ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|fetch failed/i.test(dep.err + dep.out);
    if (netFail && !OFFLINE) {
      record('依赖版本', 'SKIP', '网络不可达（加 --offline 可本地比对）');
    } else {
      record('依赖版本', 'FAIL', '声明/lock/实装 三者不一致或落后 latest',
        '看输出里的「项目声明 / lock / 实装 / dist-tags」四行\n' +
        '修法：npm install <pkg>@<目标版本>，并同步 package.json 的精确版本');
    }
  }

  // 3.2 依赖包本身的安全漏洞
  const audit = await run('npm', ['audit', '--audit-level=high', '--omit=dev'], { timeoutSec: 120 });
  // 实测输出形如 "found 0 vulnerabilities"（复数形式可能因版本而异，两种都匹配）
  const auditM = (audit.out + audit.err).match(/found (\d+) vulnerabilit(?:y|ies)/);
  if (/ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|ECONNRESET/i.test(audit.out + audit.err)) {
    record('依赖漏洞', 'SKIP', '网络不可达，无法查 npm 漏洞库');
  } else if (auditM) {
    const n = Number(auditM[1]);
    if (n === 0) {
      record('依赖漏洞', 'PASS', '0 漏洞');
    } else if (audit.code === 0) {
      // exit 0 但有数量 = 均低于 --audit-level=high 阈值
      record('依赖漏洞', 'PASS', `${n} 个（均低于 high 阈值）`);
    } else {
      record('依赖漏洞', 'FAIL', `${n} 个高危漏洞`,
        '先看完整报告：npm audit --omit=dev\n' +
        '修法：npm audit fix（不要盲跑 --force，会升大版本）');
    }
  } else {
    record('依赖漏洞', 'SKIP', `输出无法解析（exit=${audit.code}）`);
  }

  // 3.3 脚本副作用合规（有写操作的脚本必须声明还原路径）
  const se = await run('node', ['scripts/check_script_sideeffects_20261210.mjs'], { timeoutSec: 180 });
  if (se.code === 0) {
    const m = se.out.match(/脚本 (\d+) \/ 有副作用 (\d+) \/ 合规 (\d+)/);
    record('脚本副作用声明', 'PASS', m ? `${m[2]} 个有副作用，${m[3]} 个合规` : '合规');
  } else if (/ENOENT|Cannot find module/i.test(se.err)) {
    record('脚本副作用声明', 'SKIP', '检查器缺失');
  } else {
    record('脚本副作用声明', 'FAIL', '有脚本写入了但没声明副作用/还原路径',
      '看输出里「缺失警示 / 缺失还原说明 / 缺失目标范围」的条目\n' +
      '在文件头注释里补「副作用声明」与「还原路径」两段');
  }
}

// ============================================================================
// 第四组：测试
// ============================================================================
async function checkTests() {
  group('四 · 测试');

  if (!FULL) {
    record('全量测试', 'SKIP', '--full 才跑（约 5 分钟）');
    return;
  }

  const t0 = Date.now();
  // 900s：npm test 实测稳定在 276~284s，给约 3 倍余量。
  // 早前设为 1200s 时，一次异常挂死硬等了 1198s 才报，白占用 20 分钟。
  // 配合 run() 的进程树强杀，超时现在是真的会中止，不再是纸面参数。
  const t = await run('npm', ['test'], { timeoutSec: 900 });
  const sec = ((Date.now() - t0) / 1000).toFixed(0);

  // node --test 的 TAP 汇总。
  //
  // 解析必须合并 stdout + stderr，理由（2026-12-13 实测）：
  //   · 正常结束时汇总行确实在 stdout（实测 156754 字节全在 stdout，stderr 为 0）
  //   · 但进程被强杀/异常终止时，stdout 可能被截断，汇总行压根没写出来；
  //     此时只看 stdout 就会全部取不到，进而把失败数显示成 "?"（无法定位）
  //   · 合并后即便 stdout 截断，也能从任一流的残留里捞到真实计数
  const tap = String(t.out || '') + '\n' + String(t.err || '');
  const num = (re) => {
    const m = tap.match(re);
    return m ? m[1] : null;
  };
  const pass = num(/^# pass (\d+)/m);
  const fail = num(/^# fail (\d+)/m);
  const skip = num(/^# skipped (\d+)/m);
  const totalM = num(/^# tests (\d+)/m);

  // 是否拿到了 TAP 汇总（有 '# tests' 行即可认为 TAP 完整输出过）
  const hasSummary = totalM !== null;

  /**
   * 从 TAP 里抽失败条目。
   *
   * 两种形态要分开看，混在一起会误导排查方向：
   *   · `not ok 17 - G3 请求体超限…`   → 单个用例失败（用例名）
   *   · `not ok 12 - tests/xxx.mjs`    → 整个文件级失败（进程崩溃/被杀），不是某条断言错
   * 早前把两者塞进同一个「失败用例」列表，于是报出 "tests\test_online_smoke.mjs"，
   * 看起来像用例失败，实际是文件级异常终止，指错了方向。
   */
  const rawNotOk = [...tap.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].trim());
  const fileLevel = rawNotOk.filter((n) => /^tests[\\/].*\.mjs$/i.test(n));
  const caseLevel = rawNotOk.filter((n) => !/^tests[\\/].*\.mjs$/i.test(n));

  if (t.code === 0) {
    // 正常路径：汇总行必然存在；若意外缺失说明输出被截断，如实说明而不是打 "?"
    const detail = hasSummary
      ? `${totalM} 项：通过 ${pass ?? '?'} / 跳过 ${skip ?? '0'}（${sec}s）`
      : `退出码 0 但未取到 TAP 汇总行（输出可能被截断，${sec}s）`;
    record('全量测试', 'PASS', detail);
    return;
  }

  if (t.timeout) {
    record('全量测试', 'FAIL', `${sec}s 超时未完成（已强制终止进程树）`,
      `测试段硬超时 900s。若确需更长：--timeout 1800\n` +
      `若稳定超时，优先查是不是某个用例卡在等待网络/句柄未释放`);
    return;
  }

  // 非 0 退出且非超时：区分「有用例失败」与「连汇总都没输出」
  if (!hasSummary) {
    // 最需要警惕的情形：进程异常终止，TAP 汇总缺失。
    // 这时不能说"N 项失败"（数不出来），也不能说"通过"，只能如实报异常终止。
    const tail = String(t.err || t.out || '').trim().split('\n').slice(-6).join('\n');
    record('全量测试', 'FAIL',
      `无 TAP 汇总行 → 测试进程异常终止（${sec}s，退出码 ${t.code}）`,
      (tail ? `输出尾部：\n${tail.split('\n').map((l) => '  ' + l).join('\n')}\n` : '') +
      `排查：单独跑 npm test 看是否稳定复现；此前实测有偶发挂死（耗时 1198s 后被截断）`);
    return;
  }

  // 有汇总行：如实上报真实失败数（不再是 "?"）
  const parts = [];
  if (caseLevel.length) {
    parts.push('失败用例：\n' + caseLevel.slice(0, 8).map((n) => '  · ' + n).join('\n'));
  }
  if (fileLevel.length) {
    parts.push('失败文件（整文件级，通常是进程崩溃/被杀而非断言失败）：\n' +
      fileLevel.slice(0, 8).map((n) => '  · ' + n).join('\n'));
  }
  // 有失败数但抓不到条目名：不能静默留空，否则「1 项失败」后面什么都没有，
  // 读者会误以为没有失败项。如实说明「未能定位」并给出下一步。
  if ((Number(fail) || 0) > 0 && !caseLevel.length && !fileLevel.length) {
    parts.push('未能从输出中定位失败条目名（TAP 可能被截断），请直接跑 npm test 查看');
  }
  parts.push('定位：npm test 2>&1 | grep "^not ok"');
  record('全量测试', 'FAIL', `${fail} 项失败（共 ${sec}s）`, parts.join('\n'));
}

// ============================================================================
// 主流程
// ============================================================================
async function main() {
  const t0 = Date.now();

  if (!JSON_OUT && !QUIET) {
    console.log('');
    console.log('='.repeat(66));
    console.log('推送后自检 · post_push_check');
    console.log('='.repeat(66));
    console.log(`目录     : ${ROOT}`);
    console.log(`模式     : ${FULL ? '全量（含测试）' : '标准（跳过测试）'}${OFFLINE ? ' · 离线' : ''}`);
    console.log(`超时     : ${TIMEOUT_SEC}s`);
  }

  // 前置：git 可用
  const gv = await run('git', ['--version'], { timeoutSec: 15 });
  if (gv.code !== 0) die(2, '未找到 git 命令');
  const inside = await run('git', ['rev-parse', '--is-inside-work-tree'], { timeoutSec: 15 });
  if (inside.out.trim() !== 'true') die(2, `${ROOT} 不是 git 工作区`);

  const meta = await checkPushState();
  await checkConventions();
  await checkDeps();
  await checkTests();

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  const passN = results.filter((r) => r.level === 'PASS').length;
  const failN = results.filter((r) => r.level === 'FAIL').length;
  const skipN = results.filter((r) => r.level === 'SKIP').length;

  // 失败项汇总 + 上报
  const failures = results.filter((r) => r.level === 'FAIL');

  if (JSON_OUT) {
    console.log(JSON.stringify({
      ok: failN === 0,
      elapsedSec: Number(elapsed),
      summary: { pass: passN, fail: failN, skip: skipN, total: results.length },
      meta,
      results,
    }, null, 2));
  } else {
    console.log('');
    console.log('='.repeat(66));
    console.log(`结论：${failN === 0 ? '✓ 通过' : `✗ ${failN} 项失败`}`);
    console.log(`  通过 ${passN} / 失败 ${failN} / 跳过 ${skipN}   耗时 ${elapsed}s`);
    console.log('='.repeat(66));

    if (failures.length) {
      console.log('');
      console.log('需要处理的问题：');
      console.log('');
      failures.forEach((f, i) => {
        console.log(`${i + 1}. [${f.group}] ${f.name} —— ${f.detail}`);
        if (f.fix) {
          for (const line of f.fix.split('\n')) console.log(`   ${line}`);
        }
        console.log('');
      });
      console.log('修完后重跑本脚本确认。');
    } else {
      console.log('');
      console.log('推送状态、代码规范、依赖与安全全部正常。');
      if (!FULL) console.log('（测试未跑，需要时加 --full）');
    }
    console.log('');
  }

  // 落盘报告
  if (!NO_REPORT && !JSON_OUT) {
    try {
      const dir = path.join(ROOT, 'output', 'post_push');
      fs.mkdirSync(dir, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const file = path.join(dir, `check-${ts}.json`);
      fs.writeFileSync(file, JSON.stringify({
        ok: failN === 0, elapsedSec: Number(elapsed), meta,
        summary: { pass: passN, fail: failN, skip: skipN }, results,
      }, null, 2), 'utf8');
      if (!QUIET) console.log(`报告已保存：${path.relative(ROOT, file)}`);
    } catch { /* 报告写失败不影响结论 */ }
  }

  process.exit(failN === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('\n[FAIL] 脚本异常：', e && e.stack ? e.stack : e);
  process.exit(2);
});

/* ============================================================================
 * 如何自动运行（三种方式，按侵入性从低到高）
 *
 * ── 方式 1：git pre-push hook（推送前跑，拦得住） ────────────────────────
 * 优点：推送失败会中止，问题代码上不去。
 * 缺点：会拖慢推送（标准模式约 8 秒）。
 *
 * 在 .git/hooks/pre-push 末尾追加（注意：该文件已有文档合并检查，别覆盖）：
 *
 *   # --- post_push_check（追加） ---
 *   if [ "$SKIP_POST_PUSH_CHECK" != "1" ]; then
 *     echo ""
 *     echo "──── 推送前自检 ────"
 *     node scripts/post_push_check.mjs --quiet || {
 *       echo ""
 *       echo "✗ 自检未通过，已阻止推送。"
 *       echo "  看详情：node scripts/post_push_check.mjs"
 *       echo "  临时跳过：SKIP_POST_PUSH_CHECK=1 git push"
 *       exit 1
 *     }
 *   fi
 *   # --- post_push_check end ---
 *
 * ── 方式 2：git alias（推送后手动一条命令跑） ──────────────────────────
 *   git config --global alias.pscheck "!node scripts/post_push_check.mjs"
 *   然后：git pscheck
 *
 * ── 方式 3：真·推送后自动跑（需 post-push hook，git 原生不支持） ────────
 * git 没有 post-push 钩子。真正的「推送后」要用包装脚本，例如在
 * package.json 加：
 *   "push:checked": "git push && node scripts/post_push_check.mjs"
 * 或者用 husky 的 post-push 插件。
 *
 * 三种方式的选择建议：
 *   · 个人开发 → 方式 2（不干扰，想起来跑）
 *   · 团队协作 → 方式 1（拦得住，保证门禁）
 *   · CI 流水线 → 直接调 node scripts/post_push_check.mjs --full --json
 * ========================================================================== */
