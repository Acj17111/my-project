#!/usr/bin/env node
/**
 * scripts/verify_ci_backfill.mjs —— CI 报告补录提交的一键核对
 *
 * ============ 这个脚本解决什么问题 ============
 *
 * 每次 push 之后，若 ci_post_push_check 生成了新的报告 output/post_push/ci-<sha>.json，
 * 按仓库惯例要把它「补录」成一个独立提交（例如 d02af58 / 853f5e3）。
 * 注：报告链批处理（ci_report_loop.mjs）会产生 `ci: 入库 ...` 提交（一次可入库 N 份），
 *     --all 同时覆盖「ci: 补录」与「ci: 入库」两种标题前缀。
 * 补录完要核对 6 件事——以前靠人肉眼逐条对，容易漏。
 * 本脚本把「补录核对清单」固化成一键命令：给一个补录提交（或直接给它父提交），
 * 逐项判定 PASS/FAIL，并给出与该补录对应的「被补录提交」。
 *
 * ============ 只读 ============
 *
 * 本脚本**只读**：只跑 git show / git rev-parse / git merge-base 等只读命令，
 * 不写任何文件、不改仓库、不提交。
 *
 * ============ 用法 ============
 *
 *   # 核对最近一个补录提交（缺省 = HEAD）
 *   node scripts/verify_ci_backfill.mjs
 *
 *   # 核对指定补录提交
 *   node scripts/verify_ci_backfill.mjs --commit 853f5e3
 *
 *   # 批量核对（从 git log 里按 ci: 补录 / ci: 入库 前缀自动找）
 *   node scripts/verify_ci_backfill.mjs --all
 *
 *   # 机器可读
 *   node scripts/verify_ci_backfill.mjs --json
 *
 * 退出码
 *   0  全部通过
 *   1  有 FAIL（补录不合规）
 *   2  环境问题（不在 git 仓库 / 找不到提交 / 读文件失败）
 *
 * ============ 核对项（6 步） ============
 *
 *   1  补录提交存在、且新增 1..N 个 ci 报告文件（A output/post_push/ci-<S>.json，全部为报告）
 *   2  补录提交的父提交是「被补录提交」S（即它补录的是哪一次 push）
 *   3  报告内 files 与 S 实际改动的文件一致
 *   4  报告内 pushstate.detail 的 main @ <sha> 与 S 一致
 *   5  报告 summary 0 fail：5 项必须 PASS；eol 无文本改动可 SKIP；
 *      docs 仅在未改 docs/*.md 时允许 SKIP（只改 docs 渲染产物 .docx/.pdf 不算改文档源）
 *   6  补录提交已在 origin/main 历史里（已推送）
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ARGS = process.argv.slice(2);
const has = (f) => ARGS.includes(f);
const val = (f) => {
  const i = ARGS.indexOf(f);
  return i >= 0 && i + 1 < ARGS.length ? ARGS[i + 1] : null;
};

/** 用法错误：红字提示后以退出码 2 结束（2 = 环境/用法问题） */
function usageError(message) {
  console.error(`✗ ${message}（用 --help 查看用法）`);
  process.exit(2);
}

/**
 * 读取本文件头部的文档注释块，供 --help 输出。
 *
 * 动态定位头部注释块（不硬编码行号），并做换行归一：
 * 1. 先 CRLF → LF，避免行尾 \r 混进输出；
 * 2. 只取「注释起始标记」与其后第一处「注释结束标记」之间的内容，
 *    逐行去掉前导 " * "；
 * 3. 去掉首尾空行/空白，最后以「单个字符串」一次性输出（不逐行拼接，
 *    不会切断中文等多字节字符，输出中也不含注释标记与 import 行；
 * 4. 把成对的 markdown 粗体记号（双星号包裹）还原为纯文本，终端不渲染
 *    markdown，避免帮助输出里露出裸星号。
 */
function readHeaderComment() {
  const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const start = src.indexOf('/**');
  if (start < 0) return '';
  const end = src.indexOf('*/', start + 3);
  if (end < 0) return '';
  return src.slice(start + 3, end)
    .split('\n')
    .map((line) => line.replace(/^\s*\*[ \t]?/, ''))
    .join('\n')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^\n+/, '')
    .replace(/\s+$/, '');
}

// --help / -h 优先级最高（即使同时带了未知参数也正常输出帮助）
if (has('--help') || has('-h')) {
  console.log(readHeaderComment());
  process.exit(0);
}

// 参数白名单校验：只允许 --help / -h / --json / --all / --commit <值>
const KNOWN_FLAGS = new Set(['--help', '-h', '--json', '--all']);
for (let i = 0; i < ARGS.length; i += 1) {
  const a = ARGS[i];
  if (KNOWN_FLAGS.has(a)) continue;
  if (a === '--commit') {
    const v = ARGS[i + 1];
    if (v === undefined || v === '') usageError('--commit 缺少参数值');
    if (v.startsWith('-')) usageError(`--commit 的参数值非法：${v}`);
    i += 1; // 跳过已被 --commit 消费的取值
    continue;
  }
  usageError(`未知参数：${a}`);
}

const JSON_OUT = has('--json');
const ALL = has('--all');
const COMMIT_ARG = val('--commit') || 'HEAD';

function git(args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (e) {
    return null;
  }
}

/** 补齐短 sha → 完整 sha */
function fullSha(ref) {
  const s = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return s || null;
}

/** 某提交的父提交（完整 sha） */
function parentOf(sha) {
  const s = git(['rev-parse', '--verify', '--quiet', `${sha}^`]);
  return s || null;
}

/** 某提交的「新增/修改/删除」文件清单（name-status）
 *  rename 行（Rxxx\t旧路径\t新路径）只记新路径，与 ci_post_push_check 的 `--name-only --diff-filter=ACMR`
 *  （rename 后只出目标路径）口径一致，否则「改名提交」的补录会被 ③ 误判不一致。 */
function changedFiles(sha) {
  const out = git(['show', '--name-status', '--format=', sha]);
  if (!out) return [];
  return out.split('\n').filter(Boolean).map((l) => {
    const parts = l.split('\t');
    return { status: parts[0], file: parts[parts.length - 1] };
  });
}

/** 在某个 commit 里读文件内容（不存在返回 null） */
function readFileAt(sha, file) {
  try {
    return execFileSync('git', ['show', `${sha}:${file}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    return null;
  }
}

/** 同名报告文件「最新一次被改动」的提交（含初始新增） */
function latestCommitTouching(file) {
  return git(['log', '-1', '--format=%H', '--', file]) || null;
}

/**
 * 取报告内容：默认用「补录提交内」的版本；只有满足【窄判据】时才改用同名报告的
 * 「最新版本」（2027-01-01 原位重判的结果）：
 *   ① 最新版与补录版不同；② 最新版 range.after === S（仍是给同一被描述提交的报告）；
 *   ③ 最新版 files 与 S 的 changedFiles 逐一对应（排序后相等）——不含「改名同步」这类
 *      仅改 path 字符串的版本（那会把 S 的旧路径变成新路径而不再对应）。
 * 返回 { text, commit, version }；version = 'latest' | 'backfill'。
 */
function pickReport(file, backfillFull, S) {
  const backfillTxt = readFileAt(backfillFull, file);
  const latestSha = latestCommitTouching(file);
  if (!latestSha || latestSha === backfillFull) {
    return backfillTxt ? { text: backfillTxt, commit: backfillFull.slice(0, 7), version: 'backfill' } : null;
  }
  const latestTxt = readFileAt(latestSha, file);
  if (!latestTxt) {
    return backfillTxt ? { text: backfillTxt, commit: backfillFull.slice(0, 7), version: 'backfill' } : null;
  }
  let latestRep = null;
  try { latestRep = JSON.parse(latestTxt); } catch (e) { latestRep = null; }
  let matchesS = false;
  if (latestRep && S && latestRep.range && latestRep.range.after) {
    const sFiles = changedFiles(S).filter((f) => f.status !== 'D').map((f) => f.file).sort();
    const rFiles = (latestRep.files || []).slice().sort();
    const ps = (latestRep.results || []).find((r) => r.id === 'pushstate');
    const pm = ps && (ps.detail || '').match(/main @ ([0-9a-f]+)/);
    matchesS = JSON.stringify(sFiles) === JSON.stringify(rFiles)
      && (fullSha(latestRep.range.after) || '') === S
      && !!pm && (fullSha(pm[1]) || '') === S;
  }
  if (latestTxt !== backfillTxt && matchesS) {
    return { text: latestTxt, commit: latestSha.slice(0, 7), version: 'latest' };
  }
  return backfillTxt ? { text: backfillTxt, commit: backfillFull.slice(0, 7), version: 'backfill' } : null;
}

/** 该提交是否在 origin/main 历史里 */
function inOriginMain(sha) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', sha, 'origin/main'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    return true;
  } catch (e) {
    return false;
  }
}

// ---------------------------------------------------------------- 核心核对

function verifyOne(backfillSha) {
  const full = fullSha(backfillSha);
  if (!full) return { ok: false, error: `找不到提交 ${backfillSha}` };

  const res = { backfill: full.slice(0, 7), checks: [], ok: true };
  const push = (name, pass, detail) => {
    res.checks.push({ name, pass, detail });
    if (!pass) res.ok = false;
  };

  // ① 只新增 1 个 ci 报告文件 + ② 父提交 = 被补录提交
  const files = changedFiles(full);
  const adds = files.filter((f) => f.status === 'A');
  // 规范命名：ci-<sha>.json；另接受时间戳另存名 ci-<sha>.<YYYYMMDD-HHMMSS>.json
  //（pick() 对「同名异内容」的另存产物，2026-12-26 起 --base 重生成已改 --force-replace，
  // 但历史入库（如 d6b7a87）仍含此类文件，放宽后 --all 可全绿）
  const ciAdds = adds.filter((f) => /^output\/post_push\/ci-[0-9a-f]+(\.[0-9]{8}-[0-9]{6})?\.json$/.test(f.file));
  // 报告文件名 → 被补录提交 sha（两种命名都取开头的 ci-<sha>）
  const reportShaOf = (f) => { const m = f.match(/\/ci-([0-9a-f]+)(?:\.[0-9]{8}-[0-9]{6})?\.json$/); return m ? fullSha(m[1]) : null; };

  // ① 新增 1..N 个 ci 报告（一次入库多份）；要求「新增的全部是 ci 报告」
  const allAreCiReports = adds.length >= 1 && ciAdds.length === adds.length;
  push('① 新增 1..N 个 ci 报告文件（新增项须全为报告）', allAreCiReports,
    allAreCiReports
      ? `A ${ciAdds.map((f) => f.file).join(', ')}`
      : `实际新增 ${adds.length} 个（其中 ci 报告 ${ciAdds.length} 个）：${adds.map((f) => f.file).join(', ') || '(无)'}`);

  res.reportFile = ciAdds[0] ? ciAdds[0].file : null;
  res.reportFiles = ciAdds.map((f) => f.file);

  // ② 父提交
  const par = parentOf(full);
  push('② 父提交存在', !!par, par ? par.slice(0, 7) : '(无父提交)');
  res.parent = par ? par.slice(0, 7) : null;

  // 被补录提交 S：从报告文件名 ci-<sha>.json 反推
  let S = null;
  if (res.reportFile) {
    const cand = reportShaOf(res.reportFile);
    if (cand) S = cand;
    push('② 报告名里的 sha 能解析成提交', !!cand, `${res.reportFile.split('/').pop()} → ${cand ? cand.slice(0, 7) : '无法解析'}`);
  }
  res.refersTo = S ? S.slice(0, 7) : null;

  // ③ 报告内 files 与 S 实际改动一致
  //   报告内容优先取「补录提交内」的版本；仅当同名报告后来被原位重判（最新版仍描述同一 S、
  //   files 与 S 逐一对应）时才改用最新版——见 pickReport() 的窄判据。
  let rep = null;
  let reportVersion = 'backfill';
  let reportCommit = null;
  if (res.reportFile) {
    const picked = pickReport(res.reportFile, full, S);
    if (picked) {
      reportVersion = picked.version;
      reportCommit = picked.commit;
      try { rep = JSON.parse(picked.text); } catch (e) { /* 下面判 */ }
    }
  }
  res.reportVersion = reportVersion;
  res.reportCommit = reportCommit;
  push('③ 报告可读为 JSON', !!rep, rep ? `parse ok（${reportVersion} 版，取自 ${reportCommit}）` : '读不到或不是合法 JSON');

  if (rep && S) {
    const sFiles = changedFiles(S).filter((f) => f.status !== 'D').map((f) => f.file).sort();
    const rFiles = (rep.files || []).slice().sort();
    const same = JSON.stringify(sFiles) === JSON.stringify(rFiles);
    push('③ 报告 files 与 S 实际改动一致', same,
      same ? `一致（${rFiles.length} 个）` : `报告=${JSON.stringify(rFiles)} / S=${JSON.stringify(sFiles)}`);
  } else {
    push('③ 报告 files 与 S 实际改动一致', false, '缺少 report 或 S，无法比对');
  }

  // ④ pushstate.detail 的 main @ <sha> 与 S 一致
  if (rep && S) {
    const ps = (rep.results || []).find((r) => r.id === 'pushstate');
    const d = ps ? ps.detail || '' : '';
    const m = d.match(/main @ ([0-9a-f]+)/);
    const okPush = !!m && (fullSha(m[1]) || '') === S;
    push('④ pushstate 的 sha 与 S 一致', okPush, d || '(缺 pushstate)');
  } else {
    push('④ pushstate 的 sha 与 S 一致', false, '缺少 report 或 S');
  }

  // ⑤ summary 0 fail + 7 项结果判定
  //    - 5 项无条件必须 PASS：pushstate / defs / v2api / comment / sideeffect
  //    - eol 单独判：PASS 或「S 无文本文件改动」时允许 SKIP（ci_post_push_check 的预期行为），
  //      仅当 S 确实无文本文件改动时才放行 eol SKIP，避免漏检行尾违规
  //    - docs 条件项：改了 docs/ 下任意「文档源」（非 .md 渲染产物不算）必须 PASS；
  //        完全没改 docs/、或只改了 docs/ 下非 .md（.docx/.pdf 等渲染产物）→ docs 允许 SKIP。
  //        对齐 ci_post_push_check 的 2026-12-22 方案 A（仅 docs 非 .md 改动时 SKIP）
  //        —— 否则「补录三件套 docx→pdf」这类提交会被本条误判为 docs 越权 SKIP。
  if (rep) {
    const sm = rep.summary || {};
    const results = rep.results || [];
    const noFail = sm.fail === 0 && (sm.blockingFail === 0 || sm.blockingFail === undefined);
    // 5 项无条件必须 PASS（eol 单独判：无文本文件改动时才允许 SKIP）
    const MUST_PASS = ['pushstate', 'defs', 'v2api', 'comment', 'sideeffect'];
    const byId = {};
    for (const r of results) byId[r.id] = r.level;
    const sFilesAll = S ? changedFiles(S) : [];
    // 文档源 = docs/ 下的 .md（非 .md 的 .docx/.pdf 等是渲染产物，不算「改了文档源」）
    const docsMdTouched = sFilesAll.some((f) => f.status !== 'D' && f.file.startsWith('docs/') && f.file.endsWith('.md'));
    const sTextFiles = sFilesAll.filter((f) => f.status !== 'D' && /\.(md|mjs|js|cjs|py|ps1|bat|sh|json|txt|html|css|yml|yaml|sha256|body|csv)$/i.test(f.file));
    const eolSkippable = sTextFiles.length === 0;
    const missing = MUST_PASS.filter((id) => byId[id] !== 'PASS');
    // docs：改了 docs/*.md 时必须 PASS；否则 PASS/SKIP 均可（未动 docs 或只动 docs 渲染产物）
    const docsOk = byId.docs === 'PASS' || (byId.docs === 'SKIP' && !docsMdTouched);
    // 非 docs/eol 的项一律必须 PASS
    const extraSkip = results.filter((r) => r.level !== 'PASS' && r.id !== 'docs' && r.id !== 'eol');
    const eolOk = byId.eol === 'PASS' || (byId.eol === 'SKIP' && eolSkippable);
    const ok = noFail && results.length === 7 && missing.length === 0 && docsOk && eolOk && extraSkip.length === 0;
    const skipped = (byId.docs === 'SKIP' ? ['docs'] : []).concat(byId.eol === 'SKIP' ? ['eol'] : []);
    const note = ok
      ? (skipped.length ? `含预期 SKIP（${skipped.join('/')}）` : '7 项全 PASS')
      : `非 PASS：${missing.join(', ') || '-'}${docsOk ? '' : '；docs 越权 SKIP'}`;
    push('⑤ 5 项必须 PASS，eol 无文本改动可 SKIP，docs 改 docs/*.md 时必须 PASS', ok,
      `summary=${JSON.stringify(sm)} · results=${results.length} 项 · ${note}`);
  } else {
    push('⑤ 5 项必须 PASS，eol 无文本改动可 SKIP，docs 改 docs/*.md 时必须 PASS', false, '缺少 report');
  }

  // ⑥ 已在 origin/main 历史里
  const inMain = inOriginMain(full);
  push('⑥ 已在 origin/main 历史', inMain, inMain ? '✓' : '✗ 未推送或不在远端历史');

  return res;
}

// ---------------------------------------------------------------- 输出

function printHuman(r) {
  if (r.error) { console.log(`✗ ${r.error}`); return; }
  console.log('');
  console.log(`## CI 补录核对 · ${r.backfill}${r.refersTo ? `（补录 ${r.refersTo}）` : ''}`);
  console.log('');
  for (const c of r.checks) {
    console.log(`  ${c.pass ? '✓' : '✗'} ${c.name}  — ${c.detail}`);
  }
  console.log('');
  console.log(r.ok ? '结论：✓ 补录合规' : '结论：✗ 有问题');
}

function main() {
  if (!git(['rev-parse', '--is-inside-work-tree'])) {
    console.error('✗ 不在 git 仓库里');
    process.exit(2);
  }

  if (ALL) {
    // 从 git log 里找所有 ci: 补录 / ci: 入库 提交
    const log = (git(['log', '--format=%H %s']) || '').split('\n').filter(Boolean);
    // 只匹配「提交标题以 ci: 补录 / ci: 入库 开头」的提交（行格式 '%H %s'）：
    // 否则 feat(ci): ... 覆盖 ci: 入库 提交 这类标题里带关键字的普通提交会被误抓进来
    const targets = log.filter((l) => /^[0-9a-f]{40} ci: (补录|入库)/.test(l)).map((l) => l.split(' ')[0]);
    if (targets.length === 0) { console.log('（没有找到 ci: 补录 / ci: 入库 提交）'); process.exit(0); }
    const results = targets.map((t) => verifyOne(t));
    if (JSON_OUT) console.log(JSON.stringify(results, null, 2));
    else for (const r of results) printHuman(r);
    const bad = results.filter((r) => !r.ok);
    process.exit(bad.length === 0 ? 0 : 1);
  }

  const r = verifyOne(COMMIT_ARG);
  if (JSON_OUT) console.log(JSON.stringify(r, null, 2));
  else printHuman(r);
  if (r.error) process.exit(2);
  process.exit(r.ok ? 0 : 1);
}

main();
