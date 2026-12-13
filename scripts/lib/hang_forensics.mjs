/**
 * scripts/lib/hang_forensics.mjs · 挂死现场证据采集
 * ============================================================================
 *
 * 目的
 *   上一次 `post_push_check --full` 挂死（2026-12-13，1198s）时，现场只留下
 *   一份 JSON 报告：没有调用栈、没有句柄明细、没有 TAP 原始输出，导致只能
 *   定位到「卡在不 resolve 的 await 上」，无法定位到具体哪一行。
 *
 *   本模块在挂死发生的那一刻、**在杀进程树之前**，把能拿到的证据抢下来落盘。
 *
 * 设计约束（按重要性排序）
 *   ① 绝不阻塞主流程：采集本身有总预算（默认 20s），且每个外部命令都有超时；
 *      任何一步失败只记录不抛错——取证失败不能把一次自检变成崩溃。
 *   ② 绝不干扰被测进程：只用读取类操作（tasklist / Get-Process / taskkill 前
 *      的只读查询），不对子进程注入、不 attach 调试器、不发送信号。
 *   ③ 证据可独立解读：每个文件自带 header（时间、判定依据、命令原文），
 *      不依赖主报告也能看懂。
 *
 * 判定条件（为什么是「CPU 增量为 0」）
 *   挂死的形态分两类：
 *     · CPU 100% 不降   → 死循环，进程仍活着，不会挂死
 *     · CPU 增量为 0    → 停在不会 resolve 的 await / 句柄未释放，这才是本次形态
 *   实测那次：8 秒内 CPU 增量 0、TCP 仅 1 条 Listen、线程 12、句柄 263。
 *   所以判定 = 「持续 N 次采样 CPU 无增长」且「已运行超过宽限期」。
 *   单看总耗时会被「正常但慢」误判，单看 CPU 快照又分不清死活，必须两者结合。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** 单条外部命令的超时（ms）。取证不能因为一条命令卡住而拖垮主流程。 */
const CMD_TIMEOUT_MS = 8000;

/** 整个采集流程的总预算（ms）。超出后放弃剩余步骤，保留已采到的部分。 */
const TOTAL_BUDGET_MS = 20000;

/** 证据文件命名前缀 */
const FILE_PREFIX = 'hang';

/**
 * 默认保留策略。
 *   上限 20 份：单次挂死证据约 20~80KB，20 份最多约 1.6MB，可接受。
 *   每份是独立目录，便于整体归档或整体删除。
 */
export const DEFAULT_KEEP = 20;

/**
 * 采样进程状态（Windows 用 PowerShell CIM，POSIX 用 ps）。
 * 返回结构化的进程条目；失败返回 { error }。
 */
function sampleProcesses() {
  if (process.platform === 'win32') {
    // 用 CIM 而不是 tasklist：tasklist 拿不到 CPU 秒数与 PPID，判定需要这两个。
    const ps = [
      '$ErrorActionPreference = "SilentlyContinue";',
      'Get-CimInstance Win32_Process |',
      'Where-Object { $_.Name -match "node|npm|cmd" } |',
      'ForEach-Object {',
      '  $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue;',
      '  if ($p) { [PSCustomObject]@{',
      '    pid = $_.ProcessId; ppid = $_.ParentProcessId;',
      '    name = $_.Name;',
      '    cpuSec = [math]::Round($p.CPU, 3);',
      '    memMB = [math]::Round($p.WorkingSet64/1MB, 1);',
      '    threads = $p.Threads.Count; handles = $p.HandleCount;',
      '    startedAt = $p.StartTime.ToString("o");',
      '    cmdLine = $_.CommandLine',
      '  } }',
      '} | ConvertTo-Json -Compress -Depth 3',
    ].join(' ');
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', timeout: CMD_TIMEOUT_MS, windowsHide: true,
    });
    if (r.error) return { error: String(r.error.message) };
    const txt = String(r.stdout || '').trim();
    if (!txt) return { items: [] };
    try {
      const parsed = JSON.parse(txt);
      return { items: Array.isArray(parsed) ? parsed : [parsed] };
    } catch (e) {
      return { error: `JSON 解析失败：${e.message}`, raw: txt.slice(0, 2000) };
    }
  }
  const r = spawnSync('ps', ['-eo', 'pid,ppid,pcpu,pmem,stat,etime,args'], {
    encoding: 'utf8', timeout: CMD_TIMEOUT_MS,
  });
  if (r.error) return { error: String(r.error.message) };
  return { raw: String(r.stdout || '') };
}

/**
 * 采集并写入一份挂死现场证据。
 *
 * @param {object} info
 * @param {string} info.reason       判定挂死的原因（人类可读）
 * @param {object} info.child        execFile 的子进程对象（用其 pid / spawnfile / spawnargs）
 * @param {string} info.cmd          原始命令名
 * @param {string[]} info.args       原始参数
 * @param {number} info.elapsedMs    已经运行了多久
 * @param {object[]} info.samples    CPU 采样序列 [{t, cpuSec, memMB, threads, handles}]
 * @param {number} [info.timeoutSec] 本次设定的超时
 * @param {string} [info.stdoutSoFar] 截至目前累积的 stdout（spawn 流式收流所得）
 * @param {string} [info.stderrSoFar] 截至目前累积的 stderr
 * @param {number} [info.stdoutDropped] stdout 因超限丢弃的字符数
 * @param {number} [info.stderrDropped] stderr 因超限丢弃的字符数
 * @param {string} outRoot           证据根目录（形如 output/post_push）
 * @param {object} [opts]
 * @param {number} [opts.keep]       保留份数上限
 * @param {boolean} [opts.quiet]     不打印采集过程
 * @returns {{dir?:string, files?:string[], skipped?:string, error?:string}}
 */
export function captureHangEvidence(info, outRoot, opts = {}) {
  const t0 = Date.now();
  const budgetLeft = () => TOTAL_BUDGET_MS - (Date.now() - t0);
  const log = opts.quiet ? () => {} : (...a) => console.log(...a);

  // 目录名用「本地时间 + 进程标识」双重唯一化，避免同一秒内多次触发互相覆盖。
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    '-',
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('');
  const childPid = info.child?.pid ?? 'nopid';
  const dirName = `${FILE_PREFIX}-${stamp}-pid${childPid}`;
  const dir = path.join(outRoot, dirName);

  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    return { error: `无法创建证据目录 ${dir}：${e.message}` };
  }

  const written = [];
  const write = (name, content) => {
    try {
      fs.writeFileSync(path.join(dir, name), content, 'utf8');
      written.push(name);
    } catch (e) {
      log(`  ⚠ 取证文件写入失败（${name}）：${e.message}`);
    }
  };

  log(`\n  ⚠ 检测到挂死，开始采集现场证据 → ${path.relative(process.cwd(), dir)}`);

  // 本地时间用固定格式输出：toString() 会随系统区域设置变化
  // （实测出现过阿拉伯语时区名 "غرينتش+08:00"，不可读也不可比对）
  const ymd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const hms = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

  // ---- 1. 结论摘要（最先写，即使后续全部失败也已留下判定依据） ----
  const why = [
    '挂死现场证据 · hang_forensics',
    '='.repeat(66),
    `采集时间      : ${now.toISOString()}（本地 ${ymd} ${hms}）`,
    `判定原因      : ${info.reason}`,
    `原始命令      : ${info.cmd} ${(info.args || []).join(' ')}`,
    `子进程 PID    : ${childPid}`,
    `已运行        : ${(info.elapsedMs / 1000).toFixed(1)}s`,
    `本次超时设定  : ${info.timeoutSec ?? '(未记录)'}s`,
    `平台          : ${process.platform} / node ${process.version}`,
    '',
    '判定口径：CPU 增量持续为 0 且运行超过宽限期 → 判为挂死。',
    '  纯「运行久」不算挂死（正常测试也需数百秒）；',
    '  纯「CPU 为 0」也不算（请求间隙本来就为 0）；',
    '  两者同时成立才是「停在不会 resolve 的等待上」。',
    '',
    '注意：本目录在杀进程树之前采集，因此进程当时仍存活，快照为真实现场。',
  ].join('\n');
  write('00-summary.txt', why);

  // ---- 2. CPU 采样序列 ----
  const s = Array.isArray(info.samples) ? info.samples : [];
  const sampleTxt = [
    'CPU / 内存 / 线程 / 句柄 采样序列',
    '-'.repeat(66),
    '序号\t相对耗时(s)\tcpuSec\tΔcpu\tmemMB\tthreads\thandles',
    ...s.map((x, i) => {
      const prev = i > 0 ? s[i - 1].cpuSec : x.cpuSec;
      const delta = typeof x.cpuSec === 'number' ? (x.cpuSec - prev).toFixed(2) : '?';
      return [
        i + 1,
        (x.t / 1000).toFixed(1),
        x.cpuSec ?? '?',
        delta,
        x.memMB ?? '?',
        x.threads ?? '?',
        x.handles ?? '?',
      ].join('\t');
    }),
    '',
    s.length
      ? `合计 ${s.length} 次采样；最后一次 Δcpu = ${
        s.length > 1 && typeof s.at(-1).cpuSec === 'number'
          ? (s.at(-1).cpuSec - s.at(-2).cpuSec).toFixed(2)
          : '?'} 秒`
      : '（无采样数据）',
  ].join('\n');
  write('01-cpu-samples.txt', sampleTxt);

  // ---- 3. 进程树快照 ----
  //
  // 只保留「与挂死进程有血缘关系」的进程。此前把全部 node/npm/cmd 都打进来，
  // 实测混入了十几个无关的 MCP 常驻进程（jianying-mcp 等），噪音远大于信号。
  // 血缘判定：从 childPid 出发，向上找祖先、向下找后代，构成闭包。
  if (budgetLeft() > 3000) {
    const snap = sampleProcesses();
    if (snap.error) {
      write('02-process-tree.txt', `进程快照采集失败：${snap.error}\n${snap.raw || ''}`);
    } else if (snap.items) {
      const all = snap.items;
      const byPid = new Map(all.map((p) => [Number(p.pid), p]));
      const related = new Set();

      // 向下：找所有后代
      let frontier = [Number(childPid)];
      while (frontier.length) {
        const cur = frontier.shift();
        if (related.has(cur)) continue;
        if (byPid.has(cur)) related.add(cur);
        for (const p of all) {
          if (Number(p.ppid) === cur && !related.has(Number(p.pid))) frontier.push(Number(p.pid));
        }
      }
      // 向上：找所有祖先（挂死进程本身的父链也有诊断价值）
      let up = byPid.get(Number(childPid));
      while (up && Number(up.ppid) > 0) {
        related.add(Number(up.ppid));
        up = byPid.get(Number(up.ppid));
      }
      // 兜底：命令行里出现本次脚本名的（防止 shell 层已被替换导致断链）
      for (const p of all) {
        const cl = String(p.cmdLine || '');
        if (childPid && cl.includes(String(childPid))) related.add(Number(p.pid));
      }

      const rows = all.filter((p) => related.has(Number(p.pid)));
      const lines = [
        '进程快照（与挂死进程有血缘关系的）',
        '-'.repeat(66),
        `挂死进程 PID: ${childPid}`,
        '',
        'PID\tPPID\tNAME\tCPU(s)\tMEM(MB)\tTHREADS\tHANDLES\tSTARTED\tCMDLINE',
        ...rows.map((p) => [
          p.pid, p.ppid, p.name, p.cpuSec, p.memMB, p.threads, p.handles,
          p.startedAt, (p.cmdLine || '').slice(0, 200),
        ].join('\t')),
        '',
        `共 ${rows.length} 个相关进程（同机 node/npm/cmd 总数 ${all.length}，已过滤无关进程）。`,
        '排查要点：',
        '  · 找 CMDLINE 含 test_ 的最深后代，即真正卡住的进程；',
        '  · 若该进程 CPU 与主进程同样停滞，说明整条链都在等；',
        '  · 对照 STARTED 与采集时间，可算出它卡了多久。',
      ].join('\n');
      write('02-process-tree.txt', lines);
    } else {
      write('02-process-tree.txt', `进程快照（原始输出）\n${snap.raw || '(空)'}`);
    }
  } else {
    write('02-process-tree.txt', '（预算不足，跳过进程快照）');
  }

  // ---- 4. 网络连接 ----
  if (budgetLeft() > 3000) {
    let netTxt;
    if (process.platform === 'win32') {
      const r = spawnSync('netstat', ['-ano'], { encoding: 'utf8', timeout: CMD_TIMEOUT_MS, windowsHide: true });
      netTxt = String(r.stdout || '');
      // 只保留 node 相关 PID 的行，避免几千行噪音
      const pids = new Set(
        (() => {
          try {
            const snap = sampleProcesses();
            return (snap.items || []).map((p) => String(p.pid));
          } catch { return []; }
        })(),
      );
      pids.add(String(childPid));
      const kept = netTxt.split(/\r?\n/).filter((ln) => {
        const cols = ln.trim().split(/\s+/);
        return cols.length >= 5 && pids.has(cols.at(-1));
      });
      netTxt = [
        '网络连接（仅相关 PID）',
        '-'.repeat(66),
        ...kept,
        '',
        '排查要点：若只剩 LISTEN 而无 ESTABLISHED/SYN_SENT，说明不是在等网络；',
        '若有 SYN_SENT 长期不消，说明卡在 TCP 握手（对端不可达）。',
      ].join('\n');
    } else {
      const r = spawnSync('ss', ['-tanp'], { encoding: 'utf8', timeout: CMD_TIMEOUT_MS });
      netTxt = String(r.stdout || r.error?.message || '');
    }
    write('03-network.txt', netTxt);
  }

  // ---- 5. 子进程输出（截至目前） ----
  //
  // 2026-12-13 改造：run() 已从 execFile（缓冲模式）换成 spawn + 流式收流，
  // 因此挂死当场能拿到「死前最后一段输出」——这正是定位卡点的关键线索：
  //   · TAP 输出里最后一条 ok / 未完成的文件名 → 卡在哪个测试文件
  //   · 若 stdout 停在半行 → 说明卡在某条打印之后
  // 仍要如实标注：这是「截至目前」而非「完整」，挂死时输出本来就没写完。
  const soOut = String(info.stdoutSoFar ?? '');
  const soErr = String(info.stderrSoFar ?? '');
  const droppedOut = Number(info.stdoutDropped ?? 0);
  const droppedErr = Number(info.stderrDropped ?? 0);
  const hasAny = soOut.length > 0 || soErr.length > 0;

  /** 尾部截取：输出可能很大（1041 项测试的 TAP 上万行），只保留尾部最有用 */
  const tailOf = (s, maxChars) => {
    if (s.length <= maxChars) return s;
    return `...[前 ${s.length - maxChars} 字符已省略，仅保留尾部]...\n` + s.slice(-maxChars);
  };

  const soFar = hasAny
    ? [
      '子进程输出（截至采集时刻）',
      '-'.repeat(66),
      `stdout 累计 ${soOut.length} 字符${droppedOut ? `（另有 ${droppedOut} 字符因超限丢弃）` : ''}`,
      `stderr 累计 ${soErr.length} 字符${droppedErr ? `（另有 ${droppedErr} 字符因超限丢弃）` : ''}`,
      '',
      '排查要点：stdout 的最后一行通常就是「卡住前最后完成的事」；',
      '若最后一行是半截（没有换行结尾），说明卡在它之后、下一条打印之前。',
      '',
      '='.repeat(66),
      '『 stdout 尾部 』',
      '='.repeat(66),
      tailOf(soOut, 32000) || '(空)',
      '',
      '='.repeat(66),
      '『 stderr 尾部 』',
      '='.repeat(66),
      tailOf(soErr, 16000) || '(空)',
    ].join('\n')
    : [
      '子进程输出（截至采集时刻）',
      '-'.repeat(66),
      '(空)',
      '',
      'run() 已改为 spawn 流式收流，正常情况下此处应有内容。',
      '本次为空的可能原因：',
      '  · 子进程启动后尚未产生任何输出就卡住（例如卡在模块加载/连库阶段）；',
      '  · 输出全部走了子进程自己重定向的文件，而非 stdout/stderr。',
      '这两种情况本身就值得注意——说明卡点在「开始工作之前」。',
    ].join('\n');
  write('04-child-output.txt', soFar);

  // ---- 6. 取证缺口清单 ----
  const gaps = [
    '本次取证能拿到 / 拿不到（如实记录，避免下游误判）',
    '='.repeat(66),
    '',
    '【已采集】',
    '  · 判定依据与时间线                     → 00-summary.txt',
    '  · CPU/内存/线程/句柄 变化序列           → 01-cpu-samples.txt',
    '  · 相关进程树（含命令行、启动时间）        → 02-process-tree.txt',
    '  · 网络连接状态                         → 03-network.txt',
    '  · 子进程实时输出（截至挂死时刻）          → 04-child-output.txt',
    '      2026-12-13 起由 execFile 缓冲模式改为 spawn 流式收流，此项已补齐。',
    '',
    '【未采集 · 原因】',
    '  · JS 调用栈',
    '      需要 --inspect 附加调试器或进程内自埋点，属侵入式操作，',
    '      会改变进程行为，与「不干扰主流程」冲突，故默认不做。',
    '      → 若确需，可对被测命令加 NODE_OPTIONS=--inspect 后人工附加。',
    '  · 事件循环活跃句柄（process._getActiveHandles）',
    '      跨进程无法读取，只能由被测进程自己上报。',
    '      → 建议在 tests/ 侧加一个 dev-only 的定时上报钩子。',
    '  · 系统级 CPU/内存/磁盘 IO 曲线',
    '      需要持续采样，成本高且与挂死点位关联弱，暂不采。',
    '',
    '结论口径：本目录已足以判断「卡在算还是卡在等」「卡了多久」',
    '以及「卡在最后哪一步输出之后」。',
    '仍不足以判断「卡在哪一行代码」——那需要调用栈。',
    '但配合 04-child-output.txt 的尾部输出，多数情况下可从',
    '「最后一个完成的测试文件名」「最后一条打印」反推到具体位置。',
  ].join('\n');
  write('05-gaps.txt', gaps);

  // ---- 7. 保留策略执行 ----
  let pruned = 0;
  try {
    pruned = pruneOldEvidence(outRoot, opts.keep ?? DEFAULT_KEEP);
  } catch (e) {
    log(`  ⚠ 清理旧证据失败：${e.message}`);
  }

  const cost = Date.now() - t0;
  log(`  ✓ 已采集 ${written.length} 个文件（耗时 ${cost}ms${
    pruned ? `，清理旧证据 ${pruned} 份` : ''}）`);

  return { dir, files: written, pruned, costMs: cost };
}

/**
 * 只保留最近 N 份挂死证据目录。超出的按目录名中的时间戳从旧到新删除。
 * 目录名形如 hang-20261213-210700-pid1234，按字符串排序即时间序。
 */
export function pruneOldEvidence(outRoot, keep = DEFAULT_KEEP) {
  if (!fs.existsSync(outRoot)) return 0;
  const dirs = fs
    .readdirSync(outRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith(`${FILE_PREFIX}-`))
    .map((d) => d.name)
    .sort(); // 时间戳在前，字典序 = 时间序
  const overflow = dirs.length - keep;
  if (overflow <= 0) return 0;
  let n = 0;
  for (const name of dirs.slice(0, overflow)) {
    try {
      fs.rmSync(path.join(outRoot, name), { recursive: true, force: true });
      n += 1;
    } catch { /* 删不掉就留着，不阻断 */ }
  }
  return n;
}
