#!/usr/bin/env node
/**
 * scripts/audit_process_killer.mjs · 排查「谁在杀 node 服务」
 *
 * ============================================================================
 * 一、为什么需要这个工具
 * ============================================================================
 * 2026-12-10 实测：服务在 08:11:59 与 08:23:06 两次启动后，均在数分钟内消失，
 * 且 service.err.log / service.out.log **没有任何退出记录**。
 *
 * server/index.js 装了 installFlushGuards，收到 SIGTERM/SIGINT 会打印
 * 「已落盘退出」。没有任何记录 ⇒ 只能是 TerminateProcess 强杀。
 *
 * 但「被强杀」只是推论，无法回答「谁干的」。Windows 默认不记录进程终止，
 * 所以要靠两步把不可见的操作变成可追溯：
 *   ① auditpol 开启「进程创建」「进程终止」审计（管理员权限，一次性）
 *   ② 从安全日志读 4688（创建）/ 4689（退出），按时间窗口筛选
 *
 * ============================================================================
 * 二、审计范围
 * ============================================================================
 *   进程创建 4688 —— 谁启动了新进程（可用于发现「某人正在执行 taskkill」）
 *   进程终止 4689 —— 谁结束了进程（关键：看不到「谁」，但能看到「何时」）
 *
 * 【重要局限，必须说清】
 * 4689 事件**不包含发起终止的进程 ID**。Windows 安全日志只记录
 * 「哪个进程退出了、由哪个用户上下文、退出状态」，不记录调用
 * TerminateProcess 的来源。所以本工具能确定「死亡时刻」，但不能直接
 * 指出凶手——那要靠死亡时刻与 4688 时间线做**关联推理**。
 *
 * ============================================================================
 * 三、用法
 * ============================================================================
 *   node scripts/audit_process_killer.mjs --enable          # 开启审计（需管理员）
 *   node scripts/audit_process_killer.mjs --status          # 看审计开关状态
 *   node scripts/audit_process_killer.mjs --since 60        # 查最近 60 分钟
 *   node scripts/audit_process_killer.mjs --since 60 --json # 机器可读
 *
 * 退出码：0 正常 / 1 未发现相关信息 / 2 环境问题（权限、审计未开）
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PID_FILE = path.join(ROOT, 'logs', 'service.pid');

const ARGV = process.argv.slice(2);
const AS_JSON = ARGV.includes('--json');
const DO_ENABLE = ARGV.includes('--enable');
const DO_STATUS = ARGV.includes('--status');
const sinceIdx = ARGV.indexOf('--since');
const SINCE_MIN = sinceIdx >= 0 ? Number(ARGV[sinceIdx + 1]) : 60;

const C = { reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m' };
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (s, k) => (color ? C[k] + s + C.reset : s);

function say(line = '') {
  if (!AS_JSON) console.log(line);
}

function ps(script) {
  return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', timeout: 60000, windowsHide: true,
  }).trim();
}

/* ==========================================================================
 * 开启 / 查询审计
 * ======================================================================== */

/**
 * 执行 auditpol 并解码。
 *
 * 【必须按 GBK 解码】
 * auditpol 在中文 Windows 上输出的是 **GBK（代码页 936）**，不是 UTF-8。
 * 用 encoding:'utf8' 拿到的是 `ϵͳ��˲���` 这样的乱码，
 * 于是「进程终止」这类中文子类别名永远匹配不上，全部报「未解析」。
 * 实测确认过：JSON.stringify 输出里全是 \\ufffd 替换字符。
 *
 * 解法：不指定 encoding，拿 Buffer 自己按 GBK 解。
 */
function auditpol(args) {
  const buf = execFileSync('auditpol', args, { windowsHide: true });
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch {
    // 极老 Node 无 gbk decoder 时退回 latin1，至少不会抛错
    return buf.toString('latin1');
  }
}

function enableAudit() {
  say('');
  say(c('开启进程审计', 'bold'));
  say('─'.repeat(64));
  const subs = ['进程创建', '进程终止'];
  let ok = 0;
  for (const s of subs) {
    try {
      const out = auditpol(['/set', `/subcategory:${s}`, '/success:enable', '/failure:enable']).trim();
      say(`  ${c('✓', 'green')} ${s.padEnd(12)} ${out}`);
      ok += 1;
    } catch (e) {
      say(`  ${c('✗', 'red')} ${s.padEnd(12)} ${String(e.message).split('\n')[0]}`);
      say(`    ${c('提示', 'dim')} 需要管理员权限；请在「以管理员身份运行」的终端里执行`);
    }
  }
  return ok === subs.length ? 0 : 2;
}

function auditStatus() {
  say('');
  say(c('当前审计状态', 'bold'));
  say('─'.repeat(64));
  const want = ['进程创建', '进程终止'];
  const res = {};
  for (const s of want) {
    try {
      const out = auditpol(['/get', `/subcategory:${s}`]);
      // 输出形如「  进程创建                                    成功和失败」
      // 【注意行首有两个空格】初版用 startsWith(s) 匹配不到，全部报「未解析」。
      // 改为：trim 后再找以子类名开头的那一行，取其后半段。
      // 工具输出为空/解析不到时，先怀疑判据（这里是编码与前导空格），
      // 再怀疑对象 —— 与项目里记的「查询返回空 ≠ 对象不存在」是同一类问题。
      const line = out.split(/\r?\n/).map((x) => x.trim()).find((x) => x.startsWith(s));
      const setting = line ? line.slice(s.length).trim() : '（未解析）';
      const enabled = /成功|失败/.test(setting);
      res[s] = { setting, enabled };
      say(`  ${enabled ? c('✓', 'green') : c('✗', 'red')} ${s.padEnd(12)} ${setting}`);
    } catch (e) {
      res[s] = { setting: 'ERROR', enabled: false };
      say(`  ${c('?', 'yellow')} ${s.padEnd(12)} 查询失败：${String(e.message).split('\n')[0]}`);
    }
  }
  return Object.values(res).every((x) => x.enabled) ? 0 : 2;
}

/* ==========================================================================
 * 读取事件日志
 * ======================================================================== */

/**
 * 读 4689（进程终止），筛出 node.exe 的退出。
 *
 * 【为什么要按时间窗口而不是「全部」】
 * 安全日志可能很大，全量读会很慢；且我们关心的是「本次服务启动之后」的死亡。
 * 时间窗口 + 进程名双重过滤，结果才有指向性。
 */
function readTerminations(minutes) {
  const script = `
$since = (Get-Date).AddMinutes(-${minutes})
try {
  $ev = Get-WinEvent -FilterHashtable @{LogName='Security'; StartTime=$since; Id=4689} -ErrorAction Stop
} catch { '[]'; exit 0 }
$out = @()
foreach ($e in $ev) {
  $m = $e.Message
  # 只保留 node.exe 的退出，其它进程噪音太大
  if ($m -notmatch 'node\\.exe') { continue }
  $procName = if ($m -match '(?m)^\\s*进程名称:\\s*(.+)$') { $matches[1].Trim() } elseif ($m -match '(?m)^\\s*Process Name:\\s*(.+)$') { $matches[1].Trim() } else { '?' }
  $pid2 = if ($m -match '(?m)^\\s*进程 ID:\\s*(0x[0-9a-fA-F]+)') { [Convert]::ToInt32($matches[1],16) } elseif ($m -match '(?m)^\\s*Process ID:\\s*(0x[0-9a-fA-F]+)') { [Convert]::ToInt32($matches[1],16) } else { 0 }
  $subject = if ($m -match '(?m)^\\s*帐户名:\\s*(.+)$') { $matches[1].Trim() } elseif ($m -match '(?m)^\\s*Account Name:\\s*(.+)$') { $matches[1].Trim() } else { '?' }
  $out += [pscustomobject]@{ time = $e.TimeCreated.ToString('yyyy-MM-dd HH:mm:ss'); proc = $procName; pid = $pid2; user = $subject }
}
$out | ConvertTo-Json -Compress
`;
  try {
    const raw = ps(script);
    if (!raw || raw === '[]') return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

/**
 * 读 4688（进程创建），筛出「可能发起终止」的命令行。
 *
 * 关键正则：taskkill / Stop-Process / kill / TerminateProcess
 * 若在服务死亡前数秒内出现这些命令行，就是最强嫌疑。
 */
function readSuspiciousCreates(minutes) {
  const script = `
$since = (Get-Date).AddMinutes(-${minutes})
try {
  $ev = Get-WinEvent -FilterHashtable @{LogName='Security'; StartTime=$since; Id=4688} -ErrorAction Stop
} catch { '[]'; exit 0 }
$out = @()
foreach ($e in $ev) {
  $m = $e.Message
  if ($m -notmatch 'taskkill|Stop-Process|TerminateProcess|kill\\.exe|pkill') { continue }
  $cmd = if ($m -match '(?m)^\\s*进程命令行:\\s*(.+)$') { $matches[1].Trim() } elseif ($m -match '(?m)^\\s*Process Command Line:\\s*(.+)$') { $matches[1].Trim() } else { '?' }
  $creator = if ($m -match '(?m)^\\s*创建者进程名称:\\s*(.+)$') { $matches[1].Trim() } elseif ($m -match '(?m)^\\s*Creator Process Name:\\s*(.+)$') { $matches[1].Trim() } else { '?' }
  $out += [pscustomobject]@{ time = $e.TimeCreated.ToString('yyyy-MM-dd HH:mm:ss'); cmd = $cmd; creator = $creator }
}
$out | ConvertTo-Json -Compress
`;
  try {
    const raw = ps(script);
    if (!raw || raw === '[]') return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

function main() {
  if (DO_ENABLE) return enableAudit();
  if (DO_STATUS) return auditStatus();

  if (!Number.isFinite(SINCE_MIN) || SINCE_MIN <= 0) {
    console.error('--since 需要一个正整数（分钟）');
    return 2;
  }

  // 服务当前状态（作为时间基准）
  let rec = null;
  try { rec = JSON.parse(fs.readFileSync(PID_FILE, 'utf-8')); } catch { /* 无 PID 文件 */ }

  if (!AS_JSON) {
    say('');
    say(c('进程终止审计报告', 'bold'));
    say('─'.repeat(64));
    say(`  时间窗口       最近 ${SINCE_MIN} 分钟`);
    if (rec) {
      say(`  服务 PID       ${rec.pid}`);
      say(`  启动于         ${rec.startedAt}`);
    } else {
      say(`  服务 PID       （无 PID 文件，服务可能未运行）`);
    }
    say('');
  }

  const terms = readTerminations(SINCE_MIN);
  const sus = readSuspiciousCreates(SINCE_MIN);

  if (AS_JSON) {
    console.log(JSON.stringify({
      windowMinutes: SINCE_MIN,
      service: rec ? { pid: rec.pid, startedAt: rec.startedAt } : null,
      terminations: terms,
      suspiciousCreates: sus,
    }, null, 2));
    return terms.length || sus.length ? 0 : 1;
  }

  say(c(`node.exe 退出事件（4689）：${terms.length} 条`, 'bold'));
  if (terms.length === 0) {
    say(c('  未发现 —— 说明审计开启后没有 node 退出，或审计开启前已发生', 'dim'));
  } else {
    for (const t of terms) {
      const isService = rec && t.pid === rec.pid;
      const mark = isService ? c('← 当前服务', 'red') : '';
      say(`  ${t.time}  PID=${String(t.pid).padEnd(7)} 用户=${t.user}  ${mark}`);
    }
  }

  say('');
  say(c(`可疑的终止命令（4688 中含 taskkill/kill 等）：${sus.length} 条`, 'bold'));
  if (sus.length === 0) {
    say(c('  未发现 —— 窗口内没有人通过命令行杀进程', 'dim'));
  } else {
    for (const s of sus) {
      say(`  ${s.time}`);
      say(`    ${c('命令', 'dim')} ${s.cmd}`);
      say(`    ${c('来源', 'dim')} ${s.creator}`);
    }
  }

  // ---- 结论 ----
  say('');
  say(c('结论', 'bold'));
  say('─'.repeat(64));
  if (terms.length > 0 && sus.length > 0) {
    say(`  ${c('⚠ 窗口内既有 node 退出，也有终止命令被执行', 'yellow')}`);
    say('  下一步：把两者的时间对齐，相差数秒内的那条命令即为强嫌疑。');
  } else if (terms.length > 0) {
    say(`  ${c('⚠ 有 node 退出，但无命令行终止痕迹', 'yellow')}`);
    say('  说明终止不是通过 taskkill/kill 命令行发起的，可能是：');
    say('    · 某个程序调用 Win32 API TerminateProcess（不产生 4688 命令行）');
    say('    · 进程树随父进程一起被销毁（作业对象清理）');
    say('  → 这类情况 4689 只能给时间，给不了元凶，需要配合心跳日志缩小范围。');
  } else if (sus.length > 0) {
    say(`  ${c('注意：有终止命令，但窗口内没有 node 退出', 'yellow')}`);
    say('  可能是终止目标不是 node，或终止失败。');
  } else {
    say(`  ${c('✓ 窗口内未发现异常终止痕迹', 'green')}`);
    say('  若服务确实在此期间死过，说明审计开启得太晚，需重跑一次观察。');
  }
  say('');

  return terms.length || sus.length ? 0 : 1;
}

process.exitCode = main();
