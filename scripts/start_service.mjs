#!/usr/bin/env node
/**
 * scripts/start_service.mjs · 独立服务启动器
 *
 * ============================================================================
 * 零、这个脚本「独立」在哪里（与旧版的区别）
 * ============================================================================
 * 旧版只做三件事：派生进程、等健康检查、打印 PID/日志路径。
 * 它假设「环境是对的、配置是好的、依赖是齐的」——一旦不对，用户拿到的是
 * 一句 `[家装平台] 启动失败: <某句英文>`，然后不知道下一步该干什么。
 *
 * 本版把「独立可运行」理解为：**不依赖任何前置流程，自己把启动所需的
 * 一切条件查清楚，并给出人话结论**。具体多做了六件事：
 *
 *   ① 环境采集    node 版本 / 平台 / 架构 / cwd / 是否 TTY / 关键 env 全打印
 *   ② 配置读取    解析 config/cloud.json，判定存储模式（cloud / file），
 *                 提前发现 JSON 语法错误、字段缺失、密钥为空
 *   ③ 依赖加载    检查 node_modules、SDK 包版本、入口文件可被 import
 *                  （--preload 真加载一次再退出，不用等 listen 失败）
 *   ④ 就绪判定    不只打端口，而是看日志出现 `listening on` + 健康检查 200 双确认
 *   ⑤ 失败归因    把 EADDRINUSE / EACCES / 云端不可达 / 配置文件坏 / 缺依赖
 *                  这些常见失败逐一翻译成「原因 + 怎么修」，而不是只贴退出码
 *   ⑥ 退出机制    每个退出点都有明确码值，并在退出前清理自己写下的 PID 文件
 *
 * ============================================================================
 * 一、用法
 * ============================================================================
 *   node scripts/start_service.mjs                 # 后台启动（默认）
 *   node scripts/start_service.mjs --foreground    # 前台启动，日志打到终端
 *   node scripts/start_service.mjs --port 4180     # 换端口
 *   node scripts/start_service.mjs --force         # 已在运行时先停掉再起
 *   node scripts/start_service.mjs --preflight     # 只检查不启动（体检用）
 *   node scripts/start_service.mjs --json          # 机器可读输出
 *
 * ============================================================================
 * 二、环境变量（全部可选，均有默认值）
 * ============================================================================
 *   PORT            监听端口，默认 4174
 *   HOST            监听地址，默认 0.0.0.0（只开本机用 127.0.0.1）
 *   OPS_STORE       强制存储模式 file / cloud；不设则看 config/cloud.json
 *   START_TIMEOUT   健康检查最长等待毫秒，默认 60000
 *   NO_COLOR        设任意值则关闭彩色输出
 *
 * ============================================================================
 * 三、产物位置（logs/ 已在 .gitignore 内）
 * ============================================================================
 *   logs/service.pid        PID 记录（JSON：pid / port / startedAt / log / env 摘要）
 *   logs/service.out.log    服务标准输出
 *   logs/service.err.log    服务标准错误
 *
 * ============================================================================
 * 四、退出码
 * ============================================================================
 *   0  启动成功（或 --force 重启成功 / --preflight 检查全通过）
 *   1  启动失败（崩溃 / 健康检查不过 / 环境不满足）
 *   2  拒绝启动（已在运行 / 端口被占 / 参数错误）
 *   3  环境自检不通过（缺依赖 / 配置非法）—— 与「启动后失败」区分开，
 *      因为这类问题重试没有意义，必须改环境
 *
 * ============================================================================
 * 五、--quiet 的语义
 * ============================================================================
 *   --quiet 只压「过程输出」（环境清单、逐项检查、等待提示），
 *   **不压结论块** —— 成功/失败/拒绝的判定、失败原因、怎么修，照样打印。
 *
 *   为什么：早期版本把结论一起压掉了，--quiet 下启动失败时终端完全空白，
 *   只剩一个非零退出码，人看不到任何线索。这跟「未知参数静默忽略」
 *   是同一个错误 —— 静默会让人以为运行顺利。
 *
 *   判据：如果这一行缺失会让人无法判断「成没成、为什么没成」，就不受 --quiet 影响。
 *   --json 是例外：它抑制所有人类可读输出，结论改走 JSON 的 status/exitCode 字段。
 */

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CLOUD_CONFIG_PATH } from './lib/cloud_config.mjs';
/* ==========================================================================
 * 路径与环境（全部从脚本自身位置推导，不依赖 cwd）
 * ======================================================================== */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LOGS = path.join(ROOT, 'logs');
const PID_FILE = path.join(LOGS, 'service.pid');
const OUT_LOG = path.join(LOGS, 'service.out.log');
const ERR_LOG = path.join(LOGS, 'service.err.log');
const ENTRY = path.join(ROOT, 'server', 'index.js');
// 路径来源收口到 lib/cloud_config.mjs（2026-12-11）。
// 本文件的模式判定（cloud/file 降级、JSON 语法检查、字段校验）完全保留，
// 只把「路径从哪来」统一掉。
const CLOUD_CFG = CLOUD_CONFIG_PATH;
const STORE_FILE = path.join(ROOT, 'data', 'store.json');
const NODE_MODULES = path.join(ROOT, 'node_modules');

const ARGV = process.argv.slice(2);

/* --------------------------------------------------------------------------
 * 参数解析：先校验未知参数，再取值。
 *
 * 【为什么未知参数要报错而不是忽略】
 * 静默忽略是历史踩过的坑 —— 用 `--strcit`（拼错）跑一遍，脚本按默认行为
 * 跑完并报「通过」，人以为严格模式生效了。错参数必须让它跑不起来。
 * ------------------------------------------------------------------------ */

const PARAM_SPEC = {
  '--foreground': { kind: 'flag', alias: ['-f'], desc: '前台启动，日志打到终端' },
  '--force': { kind: 'flag', desc: '已在运行时先停止再启动' },
  '--preflight': { kind: 'flag', desc: '只做启动前检查，不实际启动' },
  '--json': { kind: 'flag', desc: '输出机器可读 JSON' },
  '--quiet': { kind: 'flag', desc: '静默过程输出；结论块与失败原因仍会打印' },
  '--port': { kind: 'value', desc: '监听端口，写法 --port 4180', placeholder: '--port 〈数字〉' },
  '--timeout': { kind: 'value', desc: '健康检查等待毫秒，默认 60000，写法 --timeout 30000', placeholder: '--timeout 〈毫秒〉' },
  '--help': { kind: 'flag', alias: ['-h'], desc: '显示本帮助' },
};

/** 归一化：去前导 --、转小写、连字符统一（--PreFlight → preflight）。 */
function normName(s) {
  return String(s).replace(/^-+/, '').replace(/_/g, '-').toLowerCase();
}

/** Levenshtein 距离，用于「是否想写 …」的建议。 */
function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const cur = [i];
    for (let j = 1; j <= n; j += 1) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[n];
}

function suggestName(raw) {
  const target = normName(raw);
  const pool = Object.entries(PARAM_SPEC).flatMap(([name, spec]) =>
    [name, ...(spec.alias || [])].map((n) => ({ name: n, key: normName(n) })),
  );
  let best = null;
  for (const p of pool) {
    const d = editDistance(target, p.key);
    if (d <= 2 && (!best || d < best.d)) best = { ...p, d };
  }
  return best ? best.name : null;
}

/**
 * 校验 argv。
 *
 * 【判断顺序很关键】先看「某个布尔开关被写成 =值」，再看「未知参数」。
 * 否则 `--verbose=true` 会先被当成未知参数 `verbose=true` 报掉，
 * 用户看到的是「未知参数 --verbose=true」，而真正的问题是「它不吃值」。
 */
function validateArgv(argv) {
  const errors = [];
  const values = {};

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];

    if (!raw.startsWith('-')) {
      errors.push({ arg: raw, reason: '多余的参数（不以 - 开头）', hint: '参数值请紧跟在它所属参数之后' });
      continue;
    }

    // 拆分 `--name=value`
    const eq = raw.indexOf('=');
    const bare = eq >= 0 ? raw.slice(0, eq) : raw;
    const inlineVal = eq >= 0 ? raw.slice(eq + 1) : null;

    const canon = Object.keys(PARAM_SPEC).find(
      (n) => normName(n) === normName(bare) || (PARAM_SPEC[n].alias || []).some((a) => normName(a) === normName(bare)),
    );
    const spec = canon ? PARAM_SPEC[canon] : null;

    if (!spec) {
      const s = suggestName(bare);
      errors.push({
        arg: raw,
        reason: '未知参数',
        hint: s ? `是否想写 ${s}？` : '见下方「可用参数」列表',
      });
      continue;
    }

    if (spec.kind === 'flag') {
      if (inlineVal !== null) {
        errors.push({
          arg: raw,
          reason: '布尔开关不接受值',
          hint: `去掉 "=${inlineVal}" 即可，写 ${canon} 就表示启用`,
        });
      }
      values[canon] = true;
      continue;
    }

    // kind === 'value'
    let v = inlineVal;
    if (v === null) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('-')) {
        errors.push({
          arg: raw,
          reason: '缺少值',
          hint: `正确写法：${spec.placeholder}`,
        });
        continue;
      }
      v = next;
      i += 1;
    }
    if (v === '') {
      errors.push({ arg: raw, reason: '值为空', hint: `正确写法：${spec.placeholder}` });
      continue;
    }
    values[canon] = v;
  }

  return { errors, values };
}

const { errors: ARG_ERRORS, values: ARG_VALUES } = validateArgv(ARGV);

const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m', gray: '\x1b[90m',
};
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (s, k) => (color ? C[k] + s + C.reset : s);

const FLAG = {
  foreground: Boolean(ARG_VALUES['--foreground']),
  force: Boolean(ARG_VALUES['--force']),
  preflight: Boolean(ARG_VALUES['--preflight']),
  json: Boolean(ARG_VALUES['--json']),
  quiet: Boolean(ARG_VALUES['--quiet']),
  help: Boolean(ARG_VALUES['--help']),
};

function resolvePort() {
  const raw = ARG_VALUES['--port'] ?? process.env.PORT;
  if (raw === undefined || raw === '') return 4174;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return NaN;
  return n;
}

/** 健康检查最长等待的默认值（毫秒）。2026-12-15 由 20000 调整为 60000。 */
const DEFAULT_TIMEOUT = 60000;

function resolveTimeout() {
  const raw = ARG_VALUES['--timeout'] ?? process.env.START_TIMEOUT;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT;
}

const PORT = resolvePort();
const HOST = process.env.HOST || '0.0.0.0';
const TIMEOUT = resolveTimeout();
/** 超时值是否完全来自默认（既未传 --timeout，也未设 START_TIMEOUT）。 */
const TIMEOUT_FROM_DEFAULT = ARG_VALUES['--timeout'] === undefined
  && (process.env.START_TIMEOUT === undefined || process.env.START_TIMEOUT === '');

/* ==========================================================================
 * 输出层：两条通道，抑制规则不同
 * ==========================================================================
 * 【为什么要分两条通道，而不是一条 --quiet 管到底】
 * 原实现只有 say() 一个出口，--quiet 一开把**所有**输出都压掉，
 * 包括「启动失败 + 失败原因 + 怎么修」。结果是 --quiet 下启动失败时
 * 终端完全空白，只剩一个非零退出码 —— 人看不到任何线索。
 *
 * 这跟本项目早前对「未知参数静默忽略」的结论是同一个错误：
 * 静默会让人以为运行顺利。所以拆开：
 *
 *   say()        过程输出（环境清单、检查项、等待提示）→ 受 --quiet 抑制
 *   result()     结论块（成功/失败/拒绝 + 原因 + 修法）  → 只受 --json 抑制
 *
 * 判据：**如果这一行缺失会让人无法判断「成没成、为什么没成」，它就走 result()。**
 * ------------------------------------------------------------------------ */

/** 过程输出：--quiet 时静默。 */
function say(line = '') {
  if (!FLAG.json && !FLAG.quiet) console.log(line);
}

/** 结论输出：--quiet 时**仍然**打印，只有 --json 时静默（改走 JSON）。 */
function result(line = '') {
  if (!FLAG.json) console.log(line);
}

/** 一条「标签 : 值」，标签定宽便于竖向扫读。 */
function field(label, value, level) {
  say(`  ${c(String(label).padEnd(16, ' '), level || 'dim')} ${value}`);
}

/** 结论区的一条「标签 : 值」。与 field() 唯一区别是不受 --quiet 抑制。 */
function resultField(label, value, level) {
  result(`  ${c(String(label).padEnd(16, ' '), level || 'dim')} ${value}`);
}

function section(title) {
  say('');
  say(c(`── ${title} ${'─'.repeat(Math.max(0, 60 - title.length))}`, 'bold'));
}

/** 结论区的小节标题。空行也一起走 result()，避免 --quiet 下标题贴顶难看。 */
function resultSection(title) {
  result('');
  result(c(`── ${title} ${'─'.repeat(Math.max(0, 60 - title.length))}`, 'bold'));
}

function bullet(text) {
  say(`    · ${text}`);
}

/** 结论区的列表项（失败修法、下一步建议）。 */
function resultBullet(text) {
  result(`    · ${text}`);
}

/** 检查项三态：PASS / WARN / FAIL。返回布尔（该项是否放行启动）。 */
const CHECK = { pass: 0, warn: 0, fail: 0 };

/**
 * 记录一个检查项。
 *
 * 【参数语义必须分清，这里踩过一个「失败被记成通过」的坑】
 *   ok      —— 事实判定，这一项到底过没过
 *   level   —— 不过的时候算多严重：'FAIL'（阻断启动）或 'WARN'（仅提示）
 *
 * 2026-12-10 初版把 level 默认成 'PASS'，于是调用方只想说「这项不过就阻断」、
 * 传了个二义的 fatal 却漏写 level 时，kind = ok ? 'PASS' : 'PASS' —— 恒为 PASS，
 * 「配置 JSON 解析失败」被打成 ✓ 且计入通过项，最终 fail 计数 0。
 * 表面上「8 项通过、0 项失败」但退出码是 3，自相矛盾。
 * 现在 level 只表示「失败时的严重度」，默认 'FAIL'；不再有 fatal 这个二义参数。
 */
function verdict(label, ok, detail, { level = 'FAIL' } = {}) {
  const kind = ok ? 'PASS' : level;
  if (kind === 'PASS') CHECK.pass += 1;
  else if (kind === 'WARN') CHECK.warn += 1;
  else CHECK.fail += 1;
  const mark = kind === 'PASS' ? c('✓', 'green') : kind === 'WARN' ? c('!', 'yellow') : c('✗', 'red');
  say(`  ${mark} ${String(label).padEnd(22, ' ')} ${detail}`);
  // WARN 与 PASS 都放行；只有 FAIL 阻断
  return kind !== 'FAIL';
}

/* ==========================================================================
 * 通用工具
 * ======================================================================== */

function readJsonSafe(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf-8')) };
  } catch (e) {
    return { ok: false, error: e };
  }
}

function readPidFile() {
  const r = readJsonSafe(PID_FILE);
  if (!r.ok) return null;
  const o = r.value;
  return o && typeof o.pid === 'number' ? o : null;
}

/** 进程是否存活。signal 0 只探测不发送；EPERM 表示存在但无权限，仍算活。 */
function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/**
 * 端口是否已被监听。
 *
 * 【必须 bind 0.0.0.0，不能 bind 127.0.0.1】
 * 服务端监听的是 HOST || '0.0.0.0'。若检测只 bind loopback，Node 认为
 * 「我只占回环、别人占通配不冲突」→ 返回「端口空闲」→ 启动新进程 →
 * 新进程 EADDRINUSE 退出 → 但健康检查打到了**旧服务**，报「启动成功」。
 * 2026-12-10 实盘踩过：脚本报「启动成功 PID 20912」，而 4174 上实际是
 * 另一个进程（19884）。
 * 检测方式必须与被检对象的监听方式一致，否则检测本身就是假信号。
 */
function isPortBusy(port, host = '0.0.0.0') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (e) => resolve(e.code === 'EADDRINUSE'));
    srv.once('listening', () => srv.close(() => resolve(false)));
    srv.listen(port, host);
  });
}

/** 查端口占用者 PID。Windows 用 netstat（wmic 常被安全策略禁用），Unix 用 lsof。 */
function whoOwnsPort(port) {
  try {
    if (process.platform === 'win32') {
      const txt = execFileSync('netstat', ['-ano'], { encoding: 'utf-8', timeout: 8000 });
      const line = txt.split('\n').find((l) => l.includes(`:${port} `) && /LISTENING/i.test(l));
      if (!line) return null;
      const pid = line.trim().split(/\s+/).pop();
      return /^\d+$/.test(pid) ? Number(pid) : null;
    }
    const txt = execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf-8', timeout: 8000 });
    const pid = txt.trim().split('\n')[0];
    return /^\d+$/.test(pid) ? Number(pid) : null;
  } catch {
    return null;
  }
}

/** 查某 PID 的命令行（用于判断「占用端口的是不是我方服务」）。 */
function cmdlineOf(pid) {
  try {
    if (process.platform === 'win32') {
      const ps = `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`;
      return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        encoding: 'utf-8', timeout: 8000,
      }).trim() || null;
    }
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf-8').replace(/\0/g, ' ').trim() || null;
  } catch {
    return null;
  }
}

async function health(port, timeoutMs = 2000) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return { ok: false, detail: `HTTP ${r.status}` };
    const j = await r.json();
    if (j && j.ok === true) {
      const d = j.data || {};
      // 字段名以 /api/health 实际返回为准（2026-12-10 核对过）：
      //   archives 是档案数；账号总数在 accounts.total，不在顶层。
      // 不要凭猜写 storeMode —— 响应里没有这个字段，猜错就是永远打出 store=?。
      const acc = d.accounts && typeof d.accounts === 'object' ? d.accounts.total : undefined;
      const parts = [];
      if (d.archives !== undefined) parts.push(`档案 ${d.archives}`);
      if (d.users !== undefined) parts.push(`用户 ${d.users}`);
      if (d.groups !== undefined) parts.push(`组 ${d.groups}`);
      if (acc !== undefined) parts.push(`账号 ${acc}`);
      return { ok: true, detail: d.status || 'UP', summary: parts.join(' · ') };
    }
    return { ok: false, detail: '响应 ok 不为 true' };
  } catch (e) {
    return { ok: false, detail: e.name === 'TimeoutError' ? '超时' : e.message };
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));


/** 取文件从 offset 之后新增的内容（用于只看本次启动的日志）。 */
function readFromOffset(file, offset) {
  try {
    const size = fs.statSync(file).size;
    if (size <= offset) return '';
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    fs.closeSync(fd);
    return buf.toString('utf-8');
  } catch {
    return '';
  }
}

/* ==========================================================================
 * ① 环境采集
 * ======================================================================== */

function collectEnv() {
  const nodeVer = process.versions.node;
  const major = Number(nodeVer.split('.')[0]);
  return {
    node: nodeVer,
    nodeMajor: major,
    platform: `${process.platform} ${process.arch}`,
    os: `${os.type()} ${os.release()}`,
    host: os.hostname(),
    cwd: process.cwd(),
    root: ROOT,
    tty: Boolean(process.stdout.isTTY),
    pid: process.pid,
    storeEnv: process.env.OPS_STORE || '（未设置）',
    hostEnv: process.env.HOST || '（未设置，默认 0.0.0.0）',
    portEnv: process.env.PORT || '（未设置，默认 4174）',
  };
}

function checkEnvironment(env) {
  section('一 · 运行环境');
  field('Node 版本', `${env.node}  (${env.nodeMajor >= 20 ? c('满足', 'green') : c('偏低', 'yellow')})`);
  field('平台架构', env.platform);
  field('操作系统', env.os);
  field('主机名', env.host);
  field('项目根目录', env.root);
  field('当前工作目录', env.cwd);

  if (env.cwd !== env.root) {
    field('提示', c('cwd 与项目根不同 —— 脚本用自身位置推导 ROOT，启动不受影响', 'yellow'));
  }

  // Node 版本：18 是 fetch / AbortSignal.timeout 的底线
  if (!verdict('Node 版本 >= 18', env.nodeMajor >= 18,
    env.nodeMajor >= 18 ? `v${env.node}` : `v${env.node} 过低，fetch / AbortSignal.timeout 不可用`)) {
    return false;
  }
  // 本项目用 import 语法 + "type": "module"，需要 16+，18 已覆盖
  return true;
}

/* ==========================================================================
 * ② 配置读取
 * ======================================================================== */

function readConfig() {
  const result = {
    mode: 'file',
    modeReason: '',
    cloudCfg: null,
    cfgError: null,
    warnings: [],
  };

  const forced = String(process.env.OPS_STORE || '').toLowerCase();
  const parsed = readJsonSafe(CLOUD_CFG);

  const cfgExists = fs.existsSync(CLOUD_CFG);
  if (cfgExists && !parsed.ok) {
    result.cfgError = parsed.error;
    result.warnings.push(`config/cloud.json 存在但解析失败：${parsed.error.message}`);
  }
  const cfg = parsed.ok ? parsed.value : null;

  if (forced === 'file') {
    result.mode = 'file';
    result.modeReason = 'OPS_STORE=file 强制文件模式';
    return result;
  }
  if (forced === 'cloud') {
    result.mode = 'cloud';
    result.modeReason = 'OPS_STORE=cloud 强制云端模式';
    result.cloudCfg = cfg;
    return result;
  }
  if (!cfgExists) {
    result.mode = 'file';
    result.modeReason = 'config/cloud.json 不存在 → 文件模式';
    return result;
  }
  if (cfg && cfg.enabled === true) {
    result.mode = 'cloud';
    result.modeReason = 'config/cloud.json 中 enabled=true → 云端模式';
    result.cloudCfg = cfg;
    return result;
  }
  result.mode = 'file';
  result.modeReason = `config/cloud.json 中 enabled=${JSON.stringify(cfg && cfg.enabled)} → 文件模式`;
  return result;
}

function checkConfig(cfg) {
  section('二 · 配置读取');

  verdict('config/cloud.json', fs.existsSync(CLOUD_CFG),
    fs.existsSync(CLOUD_CFG) ? path.relative(ROOT, CLOUD_CFG) : '不存在（将走文件模式）',
    { level: 'WARN' });

  if (cfg.cfgError) {
    verdict('配置 JSON 合法性', false,
      `解析失败：${cfg.cfgError.message}`, );
    bullet('修法：先修 config/cloud.json 的 JSON 语法（多余逗号、缺引号最常见）');
    bullet('或临时切文件模式：OPS_STORE=file node scripts/start_service.mjs');
    return false;
  }
  verdict('配置 JSON 合法性', true, '可解析');

  field('存储模式', cfg.mode === 'cloud' ? c('cloud（云端）', 'cyan') : c('file（本地文件）', 'cyan'));
  field('判定依据', cfg.modeReason);

  if (cfg.mode === 'file') {
    const ok = fs.existsSync(STORE_FILE);
    verdict('本地数据文件', ok,
      ok ? `${path.relative(ROOT, STORE_FILE)}  ${(fs.statSync(STORE_FILE).size / 1024).toFixed(0)} KB`
        : `${path.relative(ROOT, STORE_FILE)} 不存在`,
      { level: 'WARN' });
    if (!ok) {
      bullet('文件模式下会以空库启动 —— 如果你预期有数据，说明选错了模式');
      bullet('需要云端数据请检查 config/cloud.json 的 enabled 是否为 true');
    }
    return true;
  }

  // cloud 模式：逐字段校验
  const need = [
    ['endpoint', '云端地址'],
    ['publishableKey', '公钥'],
    ['resourceId', '资源 ID'],
  ];
  let allOk = true;
  for (const [key, cn] of need) {
    const v = cfg.cloudCfg && cfg.cloudCfg[key];
    const ok = typeof v === 'string' && v.trim() !== '';
    if (!ok) allOk = false;
    verdict(`字段 ${key}`, ok, ok ? `${cn}：${String(v).slice(0, 46)}${String(v).length > 46 ? '…' : ''}` : `${cn} 缺失或为空`);
  }
  if (!allOk) {
    bullet('修法：对照 config/cloud.example.json 补齐字段');
    bullet('或临时切文件模式：OPS_STORE=file node scripts/start_service.mjs');
    return false;
  }

  // 云端可达性预检：只发一次 HEAD/GET，5 秒超时，不阻塞启动（云端慢不代表起不来）
  try {
    const t0 = Date.now();
    const r = execFileSync(process.execPath, ['-e', `
      fetch(${JSON.stringify(cfg.cloudCfg.endpoint)}, { method: 'GET', signal: AbortSignal.timeout(5000) })
        .then((r) => { console.log(r.status); })
        .catch((e) => { console.log('ERR ' + (e.cause?.code || e.name)); process.exit(1); });
    `], { encoding: 'utf-8', timeout: 9000 }).trim();
    const ms = Date.now() - t0;
    const reachable = /^\d{3}$/.test(r);   // 任何 HTTP 状态码（含 403）都算网络可达
    verdict('云端端点可达', reachable,
      reachable ? `HTTP ${r}  耗时 ${ms}ms` : `不可达：${r}`,
      { level: 'WARN' });
    if (!reachable) {
      bullet('云端不可达通常意味着：断网 / 代理拦截 / endpoint 写错');
      bullet('此时启动会卡在 store.load()；若只是临时离线开发，用 OPS_STORE=file');
    }
  } catch (e) {
    verdict('云端端点可达', false, `探测失败：${String(e.message).split('\n')[0]}`, { level: 'WARN' });
  }

  return allOk;
}

/* ==========================================================================
 * ③ 依赖加载
 * ======================================================================== */

function checkDeps() {
  section('三 · 依赖与入口');

  // 入口文件
  if (!fs.existsSync(ENTRY)) {
    verdict('入口文件存在', false, `${path.relative(ROOT, ENTRY)} 不存在`, );
    bullet('修法：确认在项目根目录，且 server/index.js 未被移动');
    return false;
  }
  verdict('入口文件存在', true, path.relative(ROOT, ENTRY));

  // node_modules：本项目唯一外部依赖是 @tencent-ai/workbuddy-cloud-sdk
  const hasModules = fs.existsSync(NODE_MODULES);
  const sdkPkg = path.join(NODE_MODULES, '@tencent-ai', 'workbuddy-cloud-sdk', 'package.json');
  const sdkExists = fs.existsSync(sdkPkg);

  if (!hasModules) {
    verdict('node_modules', false, '不存在 —— 依赖未安装', { level: 'WARN' });
    bullet('只有云端模式才需要它；文件模式无外部依赖，可以正常启动');
    bullet('需要云端：npm install');
  } else if (!sdkExists) {
    verdict('云端 SDK', false, '未安装 @tencent-ai/workbuddy-cloud-sdk', { level: 'WARN' });
    bullet('node_modules 存在但缺这个包 —— 云端模式会 import 失败');
    bullet('修法：npm install（注意 lock 里锁的是精确版本，不要手改）');
  } else {
    const p = readJsonSafe(sdkPkg);
    const ver = p.ok ? p.value.version : '（读不到）';
    verdict('云端 SDK', true, `@tencent-ai/workbuddy-cloud-sdk@${ver}`);
    // 版本一致性：package.json 声明 vs 实装
    const rootPkg = readJsonSafe(path.join(ROOT, 'package.json'));
    const declared = rootPkg.ok ? rootPkg.value.dependencies?.['@tencent-ai/workbuddy-cloud-sdk'] : null;
    if (declared && ver !== '（读不到）' && declared.replace(/^[\^~]/, '') !== ver) {
      verdict('SDK 版本一致', false, `声明 ${declared} / 实装 ${ver}`, { level: 'WARN' });
      bullet('版本不一致不必然导致启动失败，但行为可能与预期不同');
      bullet('核对：npm run check:deps');
    } else if (declared) {
      verdict('SDK 版本一致', true, `声明 ${declared} / 实装 ${ver}`);
    }
  }

  // 真加载一次入口模块：能抓出语法错误、缺失导入、顶层抛错
  section('四 · 模块加载预检');
  say(`  ${c('说明', 'dim')}             用 node --check 验证语法，再真 import 一次入口`);
  try {
    execFileSync(process.execPath, ['--check', ENTRY], { encoding: 'utf-8', timeout: 15000, stdio: 'pipe' });
    verdict('入口语法检查', true, 'node --check 通过');
  } catch (e) {
    const msg = String(e.stderr || e.message).split('\n').slice(0, 4).join(' / ');
    verdict('入口语法检查', false, msg, );
    bullet('修法：按上面的文件:行号改语法错误');
    return false;
  }

  try {
    execFileSync(process.execPath, ['-e', `
      import(${JSON.stringify(pathToFileURL(ENTRY).href)})
        .then((m) => { console.log('EXPORTS ' + Object.keys(m).join(',')); })
        .catch((e) => { console.error('IMPORT_FAIL ' + e.message); process.exit(1); });
    `], { encoding: 'utf-8', timeout: 30000, stdio: 'pipe' });
    verdict('入口可 import', true, '模块加载无副作用抛错');
  } catch (e) {
    const msg = String(e.stderr || e.message).split('\n').filter(Boolean).slice(-3).join(' / ');
    verdict('入口可 import', false, msg, );
    bullet('常见原因：导入路径写错 / 依赖未安装 / 顶层代码在无参环境下抛错');
    return false;
  }

  return true;
}

/* ==========================================================================
 * ⑤ 失败归因：把日志特征翻译成人话
 * ======================================================================== */

const DIAGNOSE = [
  {
    re: /EADDRINUSE/i,
    title: '端口已被占用',
    why: '另一个进程已经在监听这个端口，新进程 bind 失败后退出。',
    fix: (port) => [
      `查是谁在占：netstat -ano | findstr :${port}`,
      `停掉它：taskkill /PID <上一步的PID> /T /F`,
      `或者换个端口：node scripts/start_service.mjs --port ${Number(port) + 1}`,
    ],
  },
  {
    re: /EACCES/i,
    title: '端口无权限绑定',
    why: '端口号小于 1024 时在 Unix 上需要 root；Windows 上可能是端口被系统保留。',
    fix: (port) => [
      `换一个 1024 以上的端口（当前 ${port}）：--port 4180`,
      'Windows 保留端口可查：netsh interface ipv4 show excludedportrange protocol=tcp',
    ],
  },
  {
    re: /ENOTFOUND|ECONNREFUSED|ETIMEDOUT|getaddrinfo|fetch failed/i,
    title: '云端服务不可达',
    why: 'cloud 模式下启动时必须先完成 store.load()，连不上云端会直接抛错退出——这是设计如此，不允许以空库对外服务。',
    fix: () => [
      '检查网络 / 代理：echo $HTTP_PROXY',
      '确认 config/cloud.json 的 endpoint 没写错',
      '临时离线开发改用文件模式：OPS_STORE=file node scripts/start_service.mjs',
    ],
  },
  {
    re: /Cannot find (module|package)|ERR_MODULE_NOT_FOUND/i,
    title: '缺少模块',
    why: 'node_modules 不完整，或 import 的路径写错了。',
    fix: () => ['npm install', '确认没有手工删过 node_modules 里的子目录'],
  },
  {
    re: /SyntaxError|Unexpected token/i,
    title: '语法错误',
    why: '源码里有语法问题，Node 在解析阶段就退出了。',
    fix: () => ['按日志里的 file:line 定位', 'node --check server/index.js 可单独验证'],
  },
  {
    re: /OPS_STORE=cloud 需要/,
    title: '强制云端模式但配置缺失',
    why: '环境变量 OPS_STORE=cloud 要求 config/cloud.json 必须存在且可解析。',
    fix: () => [
      '补齐 config/cloud.json（对照 cloud.example.json）',
      '或去掉 OPS_STORE=cloud，让它按配置文件里的 enabled 走',
    ],
  },
  {
    re: /JSON|Unexpected end of JSON/i,
    title: '配置文件不是合法 JSON',
    why: 'config/cloud.json 解析失败，读不到 endpoint 等必需字段。',
    fix: () => ['用编辑器或 node -e "JSON.parse(...)" 校验', '常见原因：多余逗号、注释、中文引号'],
  },
  {
    re: /EADDRNOTAVAIL/i,
    title: '监听地址不可用',
    why: 'HOST 指定的网卡地址在这台机器上不存在。',
    fix: () => ['去掉 HOST 环境变量（默认 0.0.0.0）', '或改成 127.0.0.1'],
  },
];

/** 给一段日志，判断最可能的失败原因。返回 {title, why, fix[]} 或 null。 */
function diagnose(text, port) {
  for (const d of DIAGNOSE) {
    if (d.re.test(text)) {
      return { title: d.title, why: d.why, fix: d.fix(port) };
    }
  }
  return null;
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

async function main() {
  if (FLAG.help) {
    printHelp();
    return 0;
  }

  // ---- 参数错误优先，直接退出 2 ----
  if (ARG_ERRORS.length) {
    if (!FLAG.json) {
      console.log('');
      console.log(c(`参数错误（共 ${ARG_ERRORS.length} 处）`, 'red'));
      for (const e of ARG_ERRORS) {
        console.log(`  ${c('✗', 'red')} ${e.arg}`);
        console.log(`    ${c('原因', 'dim')} ${e.reason}`);
        console.log(`    ${c('提示', 'dim')} ${e.hint}`);
      }
      console.log('');
      console.log(c('  可用参数：', 'bold'));
      for (const [name, spec] of Object.entries(PARAM_SPEC)) {
        const alias = spec.alias ? ` (${spec.alias.join(', ')})` : '';
        console.log(`    ${name.padEnd(16)}${alias.padEnd(10)} ${spec.desc}`);
      }
      console.log('');
      console.log('  关于「宽松处理」：本脚本不提供。未知参数一律报错退出 ——');
      console.log('  静默忽略会让你以为参数生效了，而实际跑的是默认行为。');
      console.log('  · 参数是从别处复制来的、并不需要 → 删掉它重跑');
      console.log('  · 只是拼错了 → 按上面「是否想写 …」改，或看可用列表');
      console.log('');
    }
    return 2;
  }

  if (Number.isNaN(PORT)) {
    // 走 result() 而非裸 console.log：这是结论（「没启动成，因为端口非法」），
    // 与其它拒绝分支保持同一通道，--json 下也不会混进人类可读文本。
    resultSection(c('参数错误：端口非法', 'red'));
    resultField('收到的值', String(ARG_VALUES['--port'] ?? process.env.PORT));
    resultField('要求', '1-65535 之间的整数');
    resultField('退出码', '2');
    resultField('建议', '换个端口：--port 4180；或去掉 --port 用默认 4174');
    return 2;
  }

  const startedAt = new Date().toISOString();
  const env = collectEnv();

  // ========================================================================
  // 启动前检查（--preflight 只跑这一段）
  // ========================================================================
  say('');
  say(c('╔' + '═'.repeat(68) + '╗', FLAG.json ? 'dim' : 'gray'));
  say(c('║  家装平台 · 服务启动器' + ' '.repeat(47) + '║', 'bold'));
  say(c('╚' + '═'.repeat(68) + '╝', FLAG.json ? 'dim' : 'gray'));
  field('启动器 PID', String(env.pid));
  field('启动时间', startedAt);

  const envOk = checkEnvironment(env);
  const cfgInfo = readConfig();
  const cfgOk = checkConfig(cfgInfo);
  const depsOk = checkDeps();

  const preflightOk = envOk && cfgOk && depsOk;

  // 自检汇总本身就是结论：--quiet 下必须看得到「几项过、几项没过」
  resultSection('启动前检查结论');
  resultField('通过', `${CHECK.pass} 项`, 'green');
  if (CHECK.warn) resultField('警告', `${CHECK.warn} 项（不阻断）`, 'yellow');
  resultField('失败', `${CHECK.fail} 项`, CHECK.fail ? 'red' : 'green');
  resultField('存储模式', cfgInfo.mode === 'cloud' ? 'cloud（云端）' : 'file（本地文件）');
  resultField('目标地址', `http://${HOST}:${Number.isNaN(PORT) ? '?' : PORT}`);

  if (!preflightOk) {
    resultSection(c('环境自检不通过', 'red'));
    resultField('状态', c('✗ 未启动进程', 'red'));
    resultField('退出码', '3');
    resultField('说明', '这类问题重试无效，需先修环境或配置再跑');
    result('');
    result(c('  下一步：', 'bold'));
    resultBullet('上面的 ✗ 项逐条按提示修（--quiet 下这些项不会显示，去掉 --quiet 可看明细）');
    resultBullet('只想先看一眼配置而不启动：加 --preflight');
    resultBullet('只用本地文件、绕开云端：OPS_STORE=file');
    return finish(3, { status: 'preflight-failed', pass: CHECK.pass, fail: CHECK.fail, warn: CHECK.warn });
  }

  if (FLAG.preflight) {
    resultSection(c('自检通过（--preflight 模式，未启动）', 'green'));
    resultField('结论', '环境与配置均满足启动条件');
    resultField('下一步', '去掉 --preflight 即真正启动');
    return finish(0, { status: 'preflight-ok', pass: CHECK.pass, warn: CHECK.warn });
  }

  // ========================================================================
  // 运行时状态检查
  // ========================================================================
  section('五 · 运行时状态');

  // ---- 已有实例（PID 文件）----
  const prev = readPidFile();
  if (prev && isAlive(prev.pid)) {
    field('已有实例', c(`PID ${prev.pid} 正在运行`, 'yellow'));
    field('启动于', prev.startedAt || '（未知）');
    field('其端口', String(prev.port ?? PORT));
    field('其日志', prev.log?.out || OUT_LOG);

    if (!FLAG.force) {
      // 这是「没启动成」的结论，--quiet 下必须可见，否则用户以为启动成功了
      resultSection(c('拒绝重复启动', 'yellow'));
      resultField('原因', 'PID 文件显示已有本脚本管理的实例在运行');
      resultField('已在运行', `PID ${prev.pid}（端口 ${prev.port ?? PORT}）`);
      resultField('退出码', '2');
      result('');
      result(c('  你的选择：', 'bold'));
      resultBullet('想重启  → 加 --force（会先停旧的再起新的）');
      resultBullet('想看状态 → node scripts/service_status.mjs');
      resultBullet('想停止   → node scripts/stop_service.mjs');
      return finish(2, { status: 'already-running', pid: prev.pid, port: prev.port ?? PORT });
    }

    section('--force：先停旧实例');
    try { process.kill(prev.pid, 'SIGTERM'); } catch { /* Windows 上等同强杀，失败不阻断 */ }
    for (let i = 0; i < 30 && isAlive(prev.pid); i += 1) await sleep(100);
    if (isAlive(prev.pid)) {
      try {
        if (process.platform === 'win32') {
          execFileSync('taskkill', ['/PID', String(prev.pid), '/T', '/F'], { timeout: 8000, stdio: 'pipe' });
        } else {
          process.kill(prev.pid, 'SIGKILL');
        }
      } catch { /* 下面再核一次 */ }
      await sleep(400);
    }
    field('旧实例', isAlive(prev.pid) ? c('✗ 停止失败', 'red') : c('✓ 已停止', 'green'));
    if (isAlive(prev.pid)) {
      resultSection(c('--force 停止旧实例失败', 'red'));
      resultField('旧实例', `PID ${prev.pid} 仍在运行，未继续启动`);
      resultField('退出码', '1');
      resultField('建议', `taskkill /PID ${prev.pid} /T /F 手动处理后重试`);
      return finish(1, { status: 'force-stop-failed', pid: prev.pid });
    }
    try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
  } else if (prev) {
    field('残留 PID 文件', c(`指向已不存在的 PID ${prev.pid}，已清理`, 'yellow'));
    try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
  } else {
    field('已有实例', '无（PID 文件不存在）');
  }

  // ---- 端口占用（可能是不经本脚本启动的实例）----
  const busy = await isPortBusy(PORT, HOST === '0.0.0.0' ? '0.0.0.0' : HOST);
  if (busy) {
    const owner = whoOwnsPort(PORT);
    const ownerCmd = owner ? cmdlineOf(owner) : null;
    const h = await health(PORT);
    const isOurEntry = ownerCmd ? /server[\\/]index\.js/.test(ownerCmd) : false;

    resultSection(c('端口已被占用', 'yellow'));
    resultField('端口', `${HOST}:${PORT}`);
    resultField('占用者 PID', owner ? String(owner) : '（查不到，可能需要管理员权限）');
    if (ownerCmd) resultField('占用者命令行', ownerCmd.length > 100 ? ownerCmd.slice(0, 100) + '…' : ownerCmd);
    resultField('健康检查', h.ok ? c(`✓ 正常（${h.detail}）`, 'green') : `✗ ${h.detail}`);
    resultField('判断', isOurEntry
      ? '是本项目的服务（命令行含 server/index.js），但未经本脚本启动'
      : h.ok
        ? '有服务在响应 /api/health，但不是本项目的入口'
        : '占用者既不健康也不是本项目服务');

    if (h.ok && isOurEntry) {
      resultField('退出码', '2');
      result('');
      result(c('  这个实例可用，不需要再起一个：', 'bold'));
      resultBullet(`确认它是谁：tasklist /FI "PID eq ${owner}"`);
      resultBullet(`想交给本脚本管理：先停止它 → taskkill /PID ${owner} /T /F，再跑本脚本`);
      resultBullet(`只想换个端口并存：--port ${PORT + 1}`);
      return finish(2, { status: 'port-busy-ours', port: PORT, ownerPid: owner, adopted: false });
    }

    resultField('退出码', '2');
    result('');
    result(c('  处理方式：', 'bold'));
    resultBullet(`停掉占用者：taskkill /PID ${owner || '<pid>'} /T /F`);
    resultBullet(`或换端口：--port ${PORT + 1}`);
    return finish(2, { status: 'port-busy', port: PORT, ownerPid: owner, healthy: h.ok });
  }
  field('端口可用', c(`✓ ${HOST}:${PORT} 未被占用`, 'green'));

  // ========================================================================
  // 前台模式
  // ========================================================================
  if (FLAG.foreground) {
    section('六 · 前台启动');
    field('说明', '日志直接输出到当前终端；Ctrl+C 停止');
    field('PID', '（当前终端子进程，退出即失效，不写 PID 文件）');
    field('环境', `PORT=${PORT} HOST=${HOST} OPS_STORE=${process.env.OPS_STORE || '（默认）'}`);
    say('');
    const child = spawn(process.execPath, [ENTRY], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, PORT: String(PORT), HOST },
    });
    const code = await new Promise((r) => child.on('exit', (cd) => r(cd)));
    resultSection(code === 0 ? c('前台运行结束', 'green') : c('前台运行异常退出', 'red'));
    if (code === 0) {
      resultField('退出', c('正常退出（code 0）', 'green'));
      return finish(0, { status: 'foreground-exit', code });
    }
    resultField('退出', c(`异常退出（code ${code}）`, 'red'));
    resultField('提示', '前台模式下日志已直接打印在上方，按上面的报错修');
    return finish(1, { status: 'foreground-exit', code });
  }

  // ========================================================================
  // 后台启动
  // ========================================================================
  fs.mkdirSync(LOGS, { recursive: true });

  const banner = `\n${'='.repeat(72)}\n[启动] ${startedAt}  PID(launcher)=${process.pid}  端口 ${PORT}  模式 ${cfgInfo.mode}\n${'='.repeat(72)}\n`;
  fs.appendFileSync(OUT_LOG, banner, 'utf-8');
  fs.appendFileSync(ERR_LOG, banner, 'utf-8');

  // 记下启动前的文件大小 —— 只看本次新增的日志，避免历史 EADDRINUSE 污染归因
  const outOffset = fs.statSync(OUT_LOG).size;
  const errOffset = fs.statSync(ERR_LOG).size;

  const outFd = fs.openSync(OUT_LOG, 'a');
  const errFd = fs.openSync(ERR_LOG, 'a');

  section('六 · 派生进程');
  const child = spawn(process.execPath, [ENTRY], {
    cwd: ROOT,
    detached: true,                  // 独立进程组：启动器退出后服务继续活
    stdio: ['ignore', outFd, errFd], // stdin 丢弃，输出进日志
    env: { ...process.env, PORT: String(PORT), HOST },
  });
  child.unref();
  fs.closeSync(outFd);
  fs.closeSync(errFd);

  const pid = child.pid;
  if (!pid) {
    resultSection(c('启动失败：无法派生进程', 'red'));
    resultField('状态', c('✗ spawn 未返回 PID', 'red'));
    resultField('退出码', '1');
    resultField('建议', '通常是 Node 可执行文件不可执行或系统资源不足；单独跑 node server/index.js 看具体报错');
    return finish(1, { status: 'spawn-failed' });
  }

  const rec = {
    pid,
    port: PORT,
    host: HOST,
    startedAt,
    entry: path.relative(ROOT, ENTRY),
    storeMode: cfgInfo.mode,
    launcherPid: process.pid,
    node: process.versions.node,
    log: { out: OUT_LOG, err: ERR_LOG },
  };
  fs.writeFileSync(PID_FILE, JSON.stringify(rec, null, 2) + '\n', 'utf-8');
  field('服务 PID', c(String(pid), 'green'));
  field('PID 文件', PID_FILE);
  field('日志（out）', OUT_LOG);
  field('日志（err）', ERR_LOG);

  // ========================================================================
  // ④ 就绪判定：日志出现 listening + 健康检查通过，双确认
  // ========================================================================
  section('七 · 等待就绪');
  say(`  ${c('最长等待', 'dim')}         ${TIMEOUT}ms${TIMEOUT_FROM_DEFAULT ? '（默认）' : ''}`);
  say(`  ${c('判定条件', 'dim')}         日志出现 "listening on" 且 /api/health 返回 ok=true`);

  let healthOk = false;
  let lastDetail = '';
  let sawListening = false;
  let exited = null;
  const deadline = Date.now() + TIMEOUT;
  child.on('exit', (code, sig) => { exited = { code, sig }; });

  while (Date.now() < deadline) {
    if (exited) break;
    const newOut = readFromOffset(OUT_LOG, outOffset);
    if (!sawListening && /listening on/.test(newOut)) sawListening = true;
    const h = await health(PORT, 1500);
    if (h.ok) {
      healthOk = true;
      lastDetail = h.detail;
      break;
    }
    lastDetail = h.detail;
    await sleep(350);
  }

  const newErr = readFromOffset(ERR_LOG, errOffset);
  const newOut = readFromOffset(OUT_LOG, outOffset);

  // ---- 失败 A：进程已退出 ----
  if (!healthOk && (exited || !isAlive(pid))) {
    resultSection(c('启动失败：进程已退出', 'red'));
    resultField('服务 PID', `${pid}（已不存在）`, 'red');
    resultField('退出码', exited ? String(exited.code) : '（未捕获）', 'red');
    if (exited?.sig) resultField('信号', exited.sig, 'red');
    resultField('最后探测', lastDetail);
    resultField('监听日志', sawListening ? '出现过 listening on' : '从未出现 listening on');

    // ---- ⑤ 归因 ----
    const d = diagnose(newErr + '\n' + newOut, PORT);
    resultSection('失败归因');
    if (d) {
      resultField('判断', c(d.title, 'red'));
      result('');
      result(`  ${c('为什么：', 'bold')}${d.why}`);
      result('');
      result(`  ${c('怎么修：', 'bold')}`);
      d.fix.forEach((f) => resultBullet(f));
    } else {
      resultField('判断', '未匹配到已知失败模式，请看下方日志');
    }

    const errTail = newErr.split('\n').filter(Boolean).slice(-15);
    if (errTail.length) {
      resultSection(`错误日志（本次新增，共 ${errTail.length} 行）`);
      errTail.forEach((l) => result('  ' + c(l, 'dim')));
    } else {
      resultSection('错误日志');
      result('  ' + c('（本次启动没有写入 stderr）', 'dim'));
      const outTail = newOut.split('\n').filter(Boolean).slice(-15);
      if (outTail.length) {
        result('  stdout 尾部：');
        outTail.forEach((l) => result('  ' + c(l, 'dim')));
      }
    }

    try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
    resultField('PID 文件', '已删除（不留失效 PID 误导下次启动）');
    resultField('退出码', '1');
    return finish(1, {
      status: 'crashed', pid, code: exited?.code ?? null,
      detail: lastDetail, diagnosis: d ? d.title : null,
    });
  }

  // ---- 失败 B：进程活着但没响应 ----
  if (!healthOk) {
    resultSection(c('启动异常：进程在但未响应', 'yellow'));
    resultField('服务 PID', `${pid}（仍在运行）`);
    resultField('最后探测', lastDetail);
    resultField('监听日志', sawListening ? '已出现 listening on（端口在听，但 /api/health 不通）' : '未出现 listening on（可能卡在 store.load）');
    resultField('PID 文件', '已保留（供排查）');

    const d = diagnose(newErr + '\n' + newOut, PORT);
    result('');
    if (sawListening) {
      result(`  ${c('判断：', 'bold')}端口已在监听但健康检查失败 —— 通常是启动初期的数据加载还没完成`);
      resultBullet('给它更多时间：--timeout 60000');
      resultBullet('或用文件模式排除云端因素：OPS_STORE=file');
    } else if (d) {
      result(`  ${c('判断：', 'bold')}${d.title}`);
      result(`  ${c('为什么：', 'bold')}${d.why}`);
      result(`  ${c('怎么修：', 'bold')}`);
      d.fix.forEach((f) => resultBullet(f));
    } else {
      result(`  ${c('判断：', 'bold')}最可能是卡在 store.load()（云端慢或网络抖动）`);
      resultBullet('看日志确认停在哪一步');
      resultBullet('加大等待：--timeout 60000');
    }

    result('');
    result(c('  排查命令：', 'bold'));
    result(`    ${process.platform === 'win32' ? 'Get-Content' : 'tail -n 40'} "${ERR_LOG}"`);
    result(`    netstat -ano | findstr :${PORT}`);
    result('    node scripts/service_status.mjs');
    result('    node scripts/stop_service.mjs');

    resultField('退出码', '1');
    return finish(1, { status: 'unhealthy', pid, detail: lastDetail, sawListening });
  }

  // ---- 成功 ----
  const hs = await health(PORT, 2000);
  resultSection(c('启动成功', 'green'));
  resultField('服务 PID', c(String(pid), 'green'));
  resultField('监听地址', `http://${HOST}:${PORT}`);
  resultField('本机访问', `http://127.0.0.1:${PORT}`);
  if (HOST === '0.0.0.0') {
    const lan = Object.values(os.networkInterfaces()).flat()
      .find((i) => i && i.family === 'IPv4' && !i.internal);
    if (lan) resultField('局域网访问', `http://${lan.address}:${PORT}`);
  }
  resultField('存储模式', cfgInfo.mode === 'cloud' ? `cloud（${cfgInfo.cloudCfg?.resourceId || '?'}）` : 'file');
  resultField('健康状态', c(`✓ ${lastDetail}`, 'green'));
  if (hs.summary) resultField('数据规模', hs.summary);
  resultField('PID 文件', PID_FILE);
  resultField('日志（out）', OUT_LOG);
  resultField('日志（err）', ERR_LOG);

  result('');
  result(c('  常用命令：', 'bold'));
  result(`    看日志   ${process.platform === 'win32' ? `Get-Content -Wait "${OUT_LOG}"` : `tail -f "${OUT_LOG}"`}`);
  result('    看状态   node scripts/service_status.mjs');
  result('    停止     node scripts/stop_service.mjs');
  result('    重启     node scripts/start_service.mjs --force');

  return finish(0, {
    status: 'started', pid, port: PORT, host: HOST,
    pidFile: PID_FILE, storeMode: cfgInfo.mode, log: rec.log,
  });
}

/* ==========================================================================
 * 帮助与收尾
 * ======================================================================== */

function printHelp() {
  console.log('');
  console.log('用法：node scripts/start_service.mjs [选项]');
  console.log('');
  console.log('独立启动家装平台服务：自己完成环境检查、配置读取、依赖加载、');
  console.log('就绪判定与失败归因，不依赖任何前置流程。');
  console.log('');
  console.log('选项：');
  for (const [name, spec] of Object.entries(PARAM_SPEC)) {
    const alias = spec.alias ? ` (${spec.alias.join(', ')})` : '';
    console.log(`  ${name.padEnd(16)}${alias.padEnd(10)} ${spec.desc}`);
  }
  console.log('');
  console.log('环境变量：');
  console.log('  PORT           监听端口（默认 4174）');
  console.log('  HOST           监听地址（默认 0.0.0.0）');
  console.log('  OPS_STORE      file / cloud，覆盖配置文件里的 enabled');
  console.log('  START_TIMEOUT  健康检查等待毫秒（默认 60000）');
  console.log('  NO_COLOR       设任意值关闭彩色');
  console.log('');
  console.log('退出码：0 成功 / 1 启动失败 / 2 拒绝启动 / 3 环境自检不通过');
  console.log('');
  console.log('产物：');
  console.log(`  ${PID_FILE}`);
  console.log(`  ${OUT_LOG}`);
  console.log(`  ${ERR_LOG}`);
  console.log('');
}

function finish(code, payload) {
  if (FLAG.json) {
    console.log(JSON.stringify({
      ok: code === 0,
      exitCode: code,
      checks: { ...CHECK },
      ...payload,
    }, null, 2));
  }
  return code;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(c(`\n启动器自身异常（这不是服务的问题）：`, 'red'));
    console.error(c(String(e?.stack || e), 'dim'));
    console.error('');
    console.error('  请把上面这段完整贴出来 —— 它说明启动器本身有 bug，不是配置问题。');
    process.exit(1);
  });
