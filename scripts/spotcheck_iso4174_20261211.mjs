#!/usr/bin/env node
/**
 * 抽查「三个含 4174 的 verify_screen 脚本」的检出准确性
 *
 * ⚠️ 本脚本只读：不执行那三个 verify_screen 脚本，只调检查器读它们的源码判定。
 *
 * 为什么需要这个抽查
 * ------------------
 * 这三个脚本是「隔离豁免」最容易出错的一类：它们**同时**有以下三件事
 *   ① 真 mkdtemp + 临时 dataDir（强隔离标记 → 本该豁免）
 *   ② 文件里出现 `127.0.0.1:4174`（线上基址 → 反向保护可能让豁免失效）
 *   ③ 4174 那处是只读 `GET /api/health`（不是写 → 不该让豁免失效）
 * 判据必须同时满足：有强标记、4174 存在、但 4174 上没有写动词 → 豁免成立。
 * 任何一环判错，结果都会从 `⊘ 豁免` 变成 `✗ 不合规`（误报）或反过来（漏判）。
 *
 * 三个关键事实，就是本抽查要逐条确认的：
 *   F1 强标记是**代码里真调用**，不是注释/字符串（否则 X-6 失效）
 *   F2 4174 只出现在**只读 GET** 上，附近没有写动词（X-8 的"只读不失效"前提）
 *   F3 检查器最终判为 `⊘ 豁免`，且 liveHits 为空（说明没有识别出任何 4174 写）
 *
 * 退出码：0 全部符合预期 / 1 有不符合 / 2 脚本自身异常
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECKER = 'scripts/check_script_sideeffects_20261210.mjs';

const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_UNEXPECTED = 2;

/** 三个被抽查的脚本，以及它们各自的隔离端口（来自源码 `const PORT = …`） */
const TARGETS = [
  { file: 'verify_screen_20_warranty_acceptance.mjs', isoPort: 4176 },
  { file: 'verify_screen_22_agents.mjs',              isoPort: 4177 },
  { file: 'verify_screens_18_25_26_42_45.mjs',        isoPort: 4176 },
];

/** 写动词字面量（与检查器 A1 同口径） */
const RE_WRITE_VERB = /['"](POST|PUT|PATCH|DELETE)['"]/;
/** 强隔离标记（与检查器 X-5 同口径，只在代码行判断） */
const STRONG_MARKS = [
  { re: /\bmkdtemp\w*\s*\(/, label: 'mkdtemp(' },
  { re: /\bmakeEngine\s*\(/, label: 'makeEngine(' },
  { re: /\btmpdir\s*\(\s*\)/, label: 'tmpdir()' },
];

/** 判断某行是否在行注释里或在块注释内（粗判，够用于本抽查） */
function isCommentLine(lines, idx) {
  const line = lines[idx];
  const trimmed = line.trim();
  if (trimmed.startsWith('//')) return true;
  if (trimmed.startsWith('*') || trimmed.startsWith('/*')) return true;
  // 块注释状态：往上找到最近的 /* 或 */，若最近的是 /* 则当前在注释内
  let inBlock = false;
  for (let i = 0; i <= idx; i += 1) {
    const t = lines[i];
    const open = t.lastIndexOf('/*');
    const close = t.lastIndexOf('*/');
    if (open > close) inBlock = true;
    else if (close > open) inBlock = false;
  }
  return inBlock;
}

function checkOne(target) {
  const rel = `scripts/${target.file}`;
  const abs = path.join(ROOT, rel);
  const result = { file: target.file, checks: [], ok: true };

  const add = (id, label, ok, detail) => {
    result.checks.push({ id, label, ok, detail });
    if (!ok) result.ok = false;
  };

  if (!fs.existsSync(abs)) {
    add('F0', '脚本存在', false, `找不到 ${rel}`);
    return result;
  }
  // 行尾归一化：下面按 \n 切行并逐行判定，CRLF 会残留 \r 致行首匹配失效
  const src = fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
  const lines = src.split('\n');

  // ── F1 强标记是代码里真调用 ──────────────────────────
  const codeHits = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (isCommentLine(lines, i)) continue;
    for (const m of STRONG_MARKS) {
      if (m.re.test(lines[i])) codeHits.push({ line: i + 1, label: m.label });
    }
  }
  add('F1', '强隔离标记是代码真调用（非注释/字符串）', codeHits.length > 0,
    codeHits.length
      ? codeHits.map((x) => `${x.label}@${x.line}`).join('、')
      : '未在代码行找到 mkdtemp/makeEngine/tmpdir');

  // ── F2 4174 那处是只读，附近没有写动词 ────────────────
  const liveLineIdx = [];
  for (let i = 0; i < lines.length; i += 1) {
    // 只认代码行里的 4174（注释里提到的「不碰 4174」不算）
    if (isCommentLine(lines, i)) continue;
    if (/:4174\b|\b4174\b/.test(lines[i])) liveLineIdx.push(i);
  }
  const liveWrite = [];
  for (const i of liveLineIdx) {
    // 与检查器同一窗口：上 6 下 6
    const lo = Math.max(0, i - 6);
    const hi = Math.min(lines.length - 1, i + 6);
    for (let j = lo; j <= hi; j += 1) {
      if (isCommentLine(lines, j)) continue;
      if (RE_WRITE_VERB.test(lines[j])) liveWrite.push({ liveLine: i + 1, verbLine: j + 1 });
    }
  }
  add('F2', '4174 处无写动词（只读 GET 才对）', liveWrite.length === 0,
    liveWrite.length
      ? liveWrite.map((x) => `4174@${x.liveLine} 附近 ${x.verbLine} 行有写动词`).join('；')
      : `4174 出现 ${liveLineIdx.length} 处（行 ${liveLineIdx.map((n) => n + 1).join('、')}），窗口内无写动词`);

  // ── F2b 4174 那几行确实是 GET（没有 method 字段）────────
  const liveReads = liveLineIdx.map((i) => ({
    line: i + 1,
    text: lines[i].trim(),
    hasMethod: /method\s*:/.test(lines[i]),
  }));
  add('F2b', '4174 请求为只读（行内无 method:）', liveReads.every((x) => !x.hasMethod),
    liveReads.map((x) => `${x.line}:${x.hasMethod ? '带 method' : '无 method'}`).join('、'));

  // ── F3 检查器判定为豁免、liveHits 为空 ────────────────
  let checker = null;
  try {
    // 【必须用 spawnSync 而不是 execFileSync】检查器的退出码是语义化的：
    //   0 = 全部合规 / 1 = 有不合规 / 2 = 自身异常
    // execFileSync 在退出码非 0 时会**抛异常**，于是「检查器正确地报了不合规」
    // 会被误判成「检查器坏了」——破坏一个脚本时三个全都红，就是这个 bug。
    // 用 spawnSync 拿 stdout + status，分别判断。
    const r = spawnSync('node', [CHECKER, '--json'], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000,
      env: { ...process.env, HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '' },
    });
    if (r.status === 2 || r.status === null) {
      add('F3', '检查器可运行', false,
        `退出码 ${r.status}（2/超时 表示检查器自身异常，不是判据结果）`
        + (r.stderr ? `；stderr: ${String(r.stderr).trim().slice(-160)}` : ''));
      return result;
    }
    checker = JSON.parse(r.stdout);
  } catch (e) {
    add('F3', '检查器可运行', false, `调用失败：${e.message}`);
    return result;
  }
  const row = (checker.scripts || []).find((s) => s.file.endsWith(target.file));
  if (!row) {
    add('F3', '检查器识别到该脚本', false, '--json 结果里找不到这个文件');
    return result;
  }
  add('F3', '检查器判为「有副作用 + 豁免」且无线上写',
    row.status === 'exempt' && row.hasSideEffect === true
      && row.isolated === true && (row.liveHits || []).length === 0,
    `status=${row.status} hasSideEffect=${row.hasSideEffect} isolated=${row.isolated} `
    + `liveBase=${row.liveBase} liveHits=${JSON.stringify(row.liveHits || [])}`);

  // ── F4 隔离端口与源码一致 ────────────────────────────
  const portDecl = src.match(/const\s+PORT\s*=\s*(\d{4})/);
  const declared = portDecl ? Number(portDecl[1]) : null;
  add('F4', '隔离端口与预期一致', declared === target.isoPort,
    `源码 const PORT = ${declared}，预期 ${target.isoPort}`
    + (declared >= 4175 && declared <= 4179 ? '（在 X-5 认的范围 :4175~:4179 内）' : '（⚠️ 不在 X-5 范围）'));

  return result;
}

function main() {
  let all = [];
  try {
    all = TARGETS.map(checkOne);
  } catch (e) {
    console.error(`[抽查] 自身异常：${e && e.message ? e.message : e}`);
    return EXIT_UNEXPECTED;
  }

  console.log('抽查「含 4174 的三个 verify_screen 脚本」的检出准确性');
  console.log('（只读：不执行那三个脚本，只核对检查器的判定）');
  console.log('='.repeat(72));

  let bad = 0;
  for (const r of all) {
    console.log('');
    console.log(`${r.ok ? '✓' : '✗'} ${r.file}`);
    for (const c of r.checks) {
      console.log(`   ${c.ok ? '·' : '✗'} [${c.id}] ${c.label}`);
      console.log(`        ${c.detail}`);
    }
    if (!r.ok) bad += 1;
  }

  console.log('');
  console.log('='.repeat(72));
  console.log(`抽查 ${all.length} 个脚本：符合预期 ${all.length - bad} / 不符合 ${bad}`);
  console.log('判定口径：F1 强标记须为代码真调用；F2 4174 窗口内无写动词；');
  console.log('          F3 检查器须判 exempt 且 liveHits 为空；F4 隔离端口在 :4175~:4179。');
  return bad > 0 ? EXIT_FAIL : EXIT_OK;
}

process.exit(main());
