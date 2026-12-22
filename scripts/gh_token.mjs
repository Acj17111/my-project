#!/usr/bin/env node
/**
 * gh_token.mjs —— GitHub token 的本地持久化读写工具
 *
 * ============ 这个脚本解决什么问题 ============
 *
 * push_diagnose.mjs 支持从 output/.gh_token 读 token，但写 token 这件事一直靠
 * 手工执行 PowerShell 命令。实测反复失败：命令报错被忽略、工作目录不对、
 * CRLF/BOM 混入导致认证报 "Invalid username or token" 却看不出原因。
 *
 * 本脚本把「写、读、更新、删」四件事收敛成一条命令，并对所有失败情形给出
 * 可执行的提示。写出的文件保证：无 BOM、无行尾空白、单行、UTF-8。
 *
 * ============ 用法 ============
 *
 *   # 写入（首次）：从参数
 *   node scripts/gh_token.mjs set ghp_xxxxxxxx
 *
 *   # 写入（首次）：从标准输入（避免 token 进 shell 历史）
 *   node scripts/gh_token.mjs set --stdin
 *
 *   # 更新（已有文件时覆盖，需 --force 或确认）
 *   node scripts/gh_token.mjs set ghp_newtoken --force
 *
 *   # 读取校验（只显示长度与前后各 4 位，不打印完整 token）
 *   node scripts/gh_token.mjs check
 *
 *   # 删除（推送完成后清理）
 *   node scripts/gh_token.mjs rm
 *
 * ============ 退出码 ============
 *
 *   0  成功
 *   1  校验失败 / 需要人工确认
 *   2  用法错误 / 环境问题
 *
 * ============ 安全性 ============
 *
 *   · 文件路径固定为 output/.gh_token（已在 .gitignore 第 91 行；且 output/* 第 26 行亦覆盖）
 *   · 任何输出都不打印完整 token，最多显示前 4 位与后 4 位
 *   · --stdin 模式不把 token 写进 shell 历史
 *   · 写入前检查父目录存在性与可写性，失败给出明确原因
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

// ---------------------------------------------------------------- 常量

/** 仓库根：脚本在 scripts/ 下，上一级即根 */
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

/** token 文件位置（相对仓库根） */
const TOKEN_REL = 'output/.gh_token';
const TOKEN_ABS = path.join(ROOT, TOKEN_REL);

/** GitHub token 合法前缀（classic 与 fine-grained 及若干变体） */
const TOKEN_PREFIXES = ['ghp_', 'github_pat_', 'gho_', 'ghs_', 'ghu_', 'ghr_'];

/** 已知长度：classic 40，fine-grained 约 93。允许 ±1 以容纳误加的单个换行被剥前的状态 */
const KNOWN_LENGTHS = [40, 41, 93, 94];

// ---------------------------------------------------------------- 输出

const log = (m = '') => console.log(m);
const ok = (m) => console.log(`  ✓ ${m}`);
const bad = (m) => console.log(`  ✗ ${m}`);
const warn = (m) => console.log(`  ⚠ ${m}`);
const info = (m) => console.log(`    ${m}`);

const die = (msg, code = 1) => {
  bad(msg);
  process.exit(code);
};

// ---------------------------------------------------------------- 清洗与校验

/**
 * 清洗 token 文本：剥 BOM、去所有换行、去首尾引号、去首尾空白。
 *
 * 【为什么每一步都必要】
 *   · BOM（EF BB BF）：编辑器或 PowerShell 的 -Encoding utf8 会写入，
 *     token 前多三个字节 → GitHub 报 "Invalid username or token"
 *   · 换行：echo / Set-Content 默认带 CRLF，token 末尾混进 \r → 同样报错
 *   · 引号：从命令行复制时容易带上成对引号 → 成为 token 的一部分
 *   · 空白：复制时容易带尾随空格
 */
function cleanToken(raw) {
  return String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/[\r\n]+/g, '')
    .replace(/^["'`]|["'`]$/g, '')
    .trim();
}

/**
 * 校验 token 形状。
 *
 * 只做形状检查，不做真伪判断 —— 真伪只有 GitHub 能判断。这里挡的是
 * 「粘贴了错误内容」这类必然失败的输入。
 *
 * @returns {{fatal: string|null, warnings: string[]}}
 */
function validateToken(token) {
  const warnings = [];

  if (!token) {
    return { fatal: '内容为空', warnings };
  }
  if (/\s/.test(token)) {
    // 清洗后仍有空白 → 中间有空格，几乎必然是粘贴错误
    return { fatal: `中间含空白字符（长度 ${token.length}），可能是粘贴了多段内容`, warnings };
  }
  if (token.length < 20) {
    return { fatal: `长度只有 ${token.length}，明显偏短`, warnings };
  }
  if (!TOKEN_PREFIXES.some((p) => token.startsWith(p))) {
    // 前缀不对不一定是致命错（可能有新的前缀），但必须警告
    warnings.push(`前缀不是 ${TOKEN_PREFIXES.join(' / ')} 之一，可能不是 GitHub token`);
  }
  if (!KNOWN_LENGTHS.includes(token.length)) {
    warnings.push(`长度 ${token.length} 不在常见值 ${KNOWN_LENGTHS.join('/')} 内（若认证失败请重新复制）`);
  }
  return { fatal: null, warnings };
}

/** 脱敏显示：前 4 位 + 长度 + 后 4 位 */
function mask(token) {
  if (token.length <= 10) return `***（长度 ${token.length}）`;
  return `${token.slice(0, 4)}…${token.slice(-4)}（长度 ${token.length}）`;
}

// ---------------------------------------------------------------- 读

/**
 * 读取 token 文件。
 *
 * @returns {{exists: boolean, token: string|null, error: string|null, bytes: number}}
 */
function readToken() {
  let raw;
  try {
    raw = fs.readFileSync(TOKEN_ABS, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { exists: false, token: null, error: null, bytes: 0 };
    if (e.code === 'EACCES') return { exists: true, token: null, error: '文件无读取权限', bytes: 0 };
    if (e.code === 'EISDIR') return { exists: true, token: null, error: '该路径是目录，不是文件', bytes: 0 };
    return { exists: true, token: null, error: `${e.code || 'UNKNOWN'}: ${e.message}`, bytes: 0 };
  }

  const bytes = Buffer.byteLength(raw);
  const token = cleanToken(raw);
  if (!token) return { exists: true, token: null, error: '文件存在但内容为空（或清洗后为空）', bytes };
  return { exists: true, token, error: null, bytes };
}

// ---------------------------------------------------------------- 写

/**
 * 写入 token 文件。
 *
 * 【写法要点】
 *   · 用 fs.writeFileSync 直接写字符串，Node 默认 UTF-8 且**不加 BOM**
 *     （对比 PowerShell 的 -Encoding utf8 在 5.1 下会加 BOM）
 *   · 内容不带任何换行 —— 这是 GitHub 认证失败最常见的隐藏原因
 *   · 权限设为 0600（仅本人可读写）。Windows 上该位被忽略，但在
 *     WSL / Git Bash / Linux 环境下生效
 *
 * @returns {{ok: boolean, error: string|null}}
 */
function writeToken(token) {
  // 父目录必须存在
  const dir = path.dirname(TOKEN_ABS);
  if (!fs.existsSync(dir)) {
    return { ok: false, error: `父目录不存在：${dir}（output/ 应随仓库存在，请检查是否在正确的项目根）` };
  }
  if (!fs.statSync(dir).isDirectory()) {
    return { ok: false, error: `路径不是目录：${dir}` };
  }

  // 目录可写性预检 —— 提前给出比 writeFileSync 的 EACCES 更清楚的提示
  try {
    fs.accessSync(dir, fs.constants.W_OK);
  } catch {
    return { ok: false, error: `目录不可写：${dir}` };
  }

  try {
    fs.writeFileSync(TOKEN_ABS, token, { encoding: 'utf8', mode: 0o600 });
  } catch (e) {
    return { ok: false, error: `写入失败 ${e.code || ''}: ${e.message}` };
  }

  // 写后回读复核：确认落盘内容与预期完全一致（防编码层意外）
  const back = readToken();
  if (!back.exists || back.token !== token) {
    return { ok: false, error: `回读不一致（写入 ${token.length} 字符，读回 ${back.token ? back.token.length : 'null'}）` };
  }
  return { ok: true, error: null };
}

// ---------------------------------------------------------------- 子命令

function cmdSet(args) {
  const useStdin = args.includes('--stdin');
  const force = args.includes('--force');
  const positional = args.filter((a) => !a.startsWith('--'));

  log('');
  log('=== 写入 token ===');
  log('');

  // 已有文件 + 未加 --force → 要求确认（避免误覆盖有效 token）
  const existing = readToken();
  if (existing.exists && existing.token && !force) {
    warn(`已存在 token：${mask(existing.token)}`);
    info('若要覆盖，请加 --force：');
    info(`  node scripts/gh_token.mjs set <新token> --force`);
    info('或先删除：node scripts/gh_token.mjs rm');
    return 1;
  }

  let raw;
  if (useStdin) {
    // 从 stdin 读：避免 token 进入 shell 历史
    info('请粘贴 token 后按 Ctrl+D（bash）或 Ctrl+Z 再回车（PowerShell）：');
    try {
      raw = fs.readFileSync(0, 'utf8');
    } catch (e) {
      die(`读取标准输入失败：${e.message}`, 2);
    }
  } else {
    if (!positional.length) {
      bad('缺少 token 参数');
      info('用法：node scripts/gh_token.mjs set <token>');
      info('   或：node scripts/gh_token.mjs set --stdin   （从标准输入读，不进历史）');
      return 2;
    }
    raw = positional[0];
  }

  const token = cleanToken(raw);
  const { fatal, warnings } = validateToken(token);
  if (fatal) {
    bad(`token 无效：${fatal}`);
    info('请重新复制 GitHub token（https://github.com/settings/tokens）');
    return 1;
  }
  for (const w of warnings) warn(w);

  const w = writeToken(token);
  if (!w.ok) die(w.error, 2);

  ok(`已写入：${TOKEN_REL}`);
  ok(`内容校验：${mask(token)}`);
  ok('格式：UTF-8 无 BOM、无换行、单行');
  log('');
  info('下一步：node scripts/push_diagnose.mjs');
  return 0;
}

function cmdCheck(args) {
  const quiet = args.includes('--quiet');
  if (!quiet) {
    log('');
    log('=== 检查 token ===');
    log('');
  }

  const r = readToken();

  if (!r.exists) {
    if (!quiet) {
      bad(`文件不存在：${TOKEN_REL}`);
      info('写入：node scripts/gh_token.mjs set <token>');
    }
    return 1;
  }

  if (r.error) {
    if (!quiet) {
      bad(r.error);
      info(`路径：${TOKEN_ABS}`);
      info('修复：node scripts/gh_token.mjs rm && node scripts/gh_token.mjs set <token>');
    }
    return 1;
  }

  const { fatal, warnings } = validateToken(r.token);
  if (!quiet) {
    ok(`文件存在：${TOKEN_REL}`);
    ok(`大小：${r.bytes} 字节`);
    ok(`内容：${mask(r.token)}`);
  }
  if (fatal) {
    if (!quiet) {
      bad(`内容校验失败：${fatal}`);
      info('修复：node scripts/gh_token.mjs rm && node scripts/gh_token.mjs set <token>');
    }
    return 1;
  }
  for (const w of warnings) if (!quiet) warn(w);

  if (!quiet) {
    log('');
    ok('形状校验通过（真伪需由 GitHub 判定，见 push_diagnose.mjs 第 1 步）');
  }
  return 0;
}

function cmdRm() {
  log('');
  log('=== 删除 token ===');
  log('');

  if (!fs.existsSync(TOKEN_ABS)) {
    warn(`文件本就不存在：${TOKEN_REL}`);
    return 0;
  }
  try {
    fs.unlinkSync(TOKEN_ABS);
  } catch (e) {
    die(`删除失败 ${e.code || ''}: ${e.message}`, 2);
  }
  ok(`已删除：${TOKEN_REL}`);
  info('提醒：若该 token 已不再需要，请到 https://github.com/settings/tokens 吊销它');
  return 0;
}

function usage() {
  log('用法：node scripts/gh_token.mjs <命令> [参数]');
  log('');
  log('命令：');
  log('  set <token>        写入 token（已有文件时需 --force）');
  log('  set --stdin        从标准输入读 token（不进 shell 历史）');
  log('  check              检查文件与 token 形状');
  log('  rm                 删除 token 文件');
  log('');
  log('选项：');
  log('  --force            set 时允许覆盖已有 token');
  log('  --quiet            check 时只输出退出码，不打印');
  log('');
  log(`文件位置：${TOKEN_REL}（已在 .gitignore 内）`);
  return 0;
}

// ---------------------------------------------------------------- 主流程

function main() {
  const [cmd, ...rest] = process.argv.slice(2);

  if (!cmd || cmd === '-h' || cmd === '--help') return usage();
  if (cmd === 'set') return cmdSet(rest);
  if (cmd === 'check') return cmdCheck(rest);
  if (cmd === 'rm' || cmd === 'delete') return cmdRm();

  bad(`未知命令：${cmd}`);
  usage();
  return 2;
}

process.exitCode = main();
