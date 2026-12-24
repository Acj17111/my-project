#!/usr/bin/env node
/**
 * scripts/gh_todo_snapshot.mjs —— GitHub 侧待办快照（issue / PR / Actions 一把捞）
 *
 * ============ 这个脚本解决什么问题 ============
 *
 * 每次想知道「GitHub 上还有没有活要干」都要手敲三条 gh 命令 + 肉眼筛：
 *   · open issues 里有没有没关的？
 *   · open PR 有没有待审/阻塞的？
 *   · Actions 最近跑得怎么样，有没有 failure？
 * 本脚本把这三件事合成一条命令，输出分组清单（P0 Actions 失败/PR 阻塞 → P1 open issue →
 * P2 待审 PR），并支持 --json 给程序用。
 *
 * ============ 只读 ============
 *
 * 本脚本**只读**：只调 gh 的 list/view 类命令，不改仓库、不发评论、不关 issue、不触发重跑。
 * 唯一写入是可选的报告文件（默认 output/post_push/gh_todo_snapshot.json，可用 --no-report 关闭）。
 *
 * ============ token 来源（与 push_diagnose.mjs 一致的优先级） ============
 *
 *   1  --token-file <path>      显式指定文件
 *   2  $GH_TOKEN / $GH_PUSH_TOKEN / $GITHUB_TOKEN   环境变量
 *   3  <仓库根>/output/.gh_token   本地文件（.gitignore 已覆盖，不入库）
 *
 *   命中后设置到子进程的 GH_TOKEN 里（只传子进程，不写文件、不打印完整值）。
 *
 * ============ 用法 ============
 *
 *   node scripts/gh_todo_snapshot.mjs                 # 人读输出（默认）
 *   node scripts/gh_todo_snapshot.mjs --json          # 机器可读 JSON（stdout）
 *   node scripts/gh_todo_snapshot.mjs --limit 30      # 每类最多取多少条（默认 30）
 *   node scripts/gh_todo_snapshot.mjs --no-report     # 不写报告文件
 *   node scripts/gh_todo_snapshot.mjs --repo owner/name   # 指定仓库（默认当前仓库）
 *   node scripts/gh_todo_snapshot.mjs --help
 *
 * 退出码
 *   0  成功（即便有 pending 待办也算成功，待办数量看输出）
 *   1  有 P0（Actions failure 或 PR 阻塞）
 *   2  环境问题（gh 未安装 / 未登录 / 取数失败）
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_TOKEN_FILE = 'output/.gh_token';
const DEFAULT_REPORT_FILE = 'output/gh_todo_snapshot.json';

const ARGS = process.argv.slice(2);
const has = (f) => ARGS.includes(f);
const val = (f) => {
  const i = ARGS.indexOf(f);
  return i >= 0 && i + 1 < ARGS.length ? ARGS[i + 1] : null;
};

if (has('--help') || has('-h')) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 40).join('\n').replace(/^ \* ?/gm, ''));
  process.exit(0);
}

const JSON_OUT = has('--json');
const NO_REPORT = has('--no-report');
const LIMIT = Number(val('--limit') || 30);
const REPO = val('--repo') || null; // owner/name，缺省用当前仓库

// ---------------------------------------------------------------- 工具

const log = (...a) => console.log(...a);

function readTokenFile(abs) {
  try {
    const t = fs.readFileSync(abs, 'utf8').trim();
    if (!t) return { token: null, error: '文件为空' };
    return { token: t, error: null };
  } catch (e) {
    return { token: null, error: e.message };
  }
}

/** 支持 --token-file；否则 GH_TOKEN/GH_PUSH_TOKEN/GITHUB_TOKEN；否则 output/.gh_token */
function resolveToken() {
  const notes = [];
  const tf = val('--token-file');
  if (tf) {
    const r = readTokenFile(path.resolve(ROOT, tf));
    if (r.token) return { token: r.token, source: `--token-file ${tf}`, notes };
    notes.push(`✗ --token-file：${r.error}`);
    return { token: null, source: null, notes };
  }
  for (const name of ['GH_TOKEN', 'GH_PUSH_TOKEN', 'GITHUB_TOKEN']) {
    const v = (process.env[name] || '').trim();
    if (v) return { token: v, source: `环境变量 ${name}`, notes };
    notes.push(`· 环境变量 ${name}：未设置或为空`);
  }
  const abs = path.join(ROOT, DEFAULT_TOKEN_FILE);
  if (fs.existsSync(abs)) {
    const r = readTokenFile(abs);
    if (r.token) return { token: r.token, source: `文件 ${DEFAULT_TOKEN_FILE}`, notes };
    notes.push(`✗ 文件 ${DEFAULT_TOKEN_FILE}：${r.error}`);
    return { token: null, source: null, notes };
  }
  notes.push(`· 文件 ${DEFAULT_TOKEN_FILE}：不存在`);
  return { token: null, source: null, notes };
}

/** 调 gh（execFileSync，argv 数组、不经 shell）。返回 stdout 字符串；失败抛错带 stderr。 */
function gh(args, envToken) {
  const env = { ...process.env, GH_TOKEN: envToken };
  try {
    return execFileSync('gh', args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      timeout: 60000,
    });
  } catch (e) {
    const stderr = (e.stderr || '').toString().trim();
    const err = new Error(`gh ${args.slice(0, 2).join(' ')} 失败：${e.message}${stderr ? ` — ${stderr}` : ''}`);
    err.stderr = stderr;
    throw err;
  }
}

/** 把 gh --json 结果解析成数组（gh 输出为空时返回 []） */
function ghJson(args, envToken) {
  const out = gh(args, envToken).trim();
  if (!out) return [];
  return JSON.parse(out);
}

// ---------------------------------------------------------------- 主流程

function main() {
  const { token, source, notes } = resolveToken();
  if (!token) {
    log('✗ 未找到 GitHub token。');
    log('  查找顺序：--token-file > $GH_TOKEN/$GH_PUSH_TOKEN/$GITHUB_TOKEN > output/.gh_token');
    for (const n of notes) log('  ' + n);
    log('  写入：node scripts/gh_token.mjs set <token>');
    process.exit(2);
  }

  // 仓库定位：--repo 或 gh repo view
  let repo = REPO;
  try {
    if (!repo) repo = ghJson(['repo', 'view', '--json', 'nameWithOwner'], token).nameWithOwner;
  } catch (e) {
    log(`✗ 取仓库失败：${e.message}`);
    process.exit(2);
  }
  const repoScoped = repo ? ['-R', repo] : [];

  // 拉数据（任何一步失败都报清楚）
  let issues = [], prs = [], runs = [];
  try {
    issues = ghJson(['issue', 'list', ...repoScoped, '--state', 'open', '--limit', String(LIMIT), '--json',
      'number,title,state,labels,updatedAt,url,assignees'], token);
    prs = ghJson(['pr', 'list', ...repoScoped, '--state', 'open', '--limit', String(LIMIT), '--json',
      'number,title,state,labels,updatedAt,url,headRefName,author'], token);
    runs = ghJson(['run', 'list', ...repoScoped, '--limit', String(LIMIT), '--json',
      'databaseId,name,status,conclusion,updatedAt,event,headBranch'], token);
  } catch (e) {
    log(`✗ 取数失败：${e.message}`);
    process.exit(2);
  }

  // ---------- 分类 ----------
  const failedRuns = runs.filter((r) => r.status === 'completed' && r.conclusion !== 'success');
  const inProgressRuns = runs.filter((r) => r.status !== 'completed');
  const p0Prs = prs.filter((p) => (p.labels || []).some((l) => /blocked|needs-?work|merge conflict/i.test(l.name || '')));

  // 优先级：P0 失败 runs + 阻塞 PR；P1 open issue；P2 其余 open PR
  const report = {
    ok: true,
    generatedAt: new Date().toISOString(),
    repo,
    tokenSource: source,
    counts: {
      openIssues: issues.length,
      openPrs: prs.length,
      runs: runs.length,
      failedRuns: failedRuns.length,
      inProgressRuns: inProgressRuns.length,
      p0: failedRuns.length + p0Prs.length,
    },
    failedRuns,
    inProgressRuns,
    issues,
    prs,
    p0Prs,
  };

  // ---------- 输出 ----------
  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2));
    if (!NO_REPORT) writeReport(report);
    process.exit(failedRuns.length + p0Prs.length > 0 ? 1 : 0);
  }

  log('');
  log(`## GitHub 待办快照（${repo || '(unknown repo)'}）`);
  log(`- 生成时间：${report.generatedAt}`);
  log(`- token 来源：${source}`);
  log('');

  // P0
  log('### P0 · Actions 失败 / PR 阻塞');
  if (failedRuns.length === 0 && p0Prs.length === 0) {
    log('（无）');
  } else {
    for (const r of failedRuns) {
      log(`- [Actions 失败] ${r.name} — ${r.status}/${r.conclusion} · ${r.updatedAt} · ${r.event} ${r.headBranch || ''} · #${r.databaseId}`);
    }
    for (const p of p0Prs) {
      log(`- [PR 阻塞] #${p.number} ${p.title} — ${p.state} · ${p.updatedAt} · ${p.url || ''}`);
    }
  }
  log('');

  // 进行中的 run
  log('### 进行中 · Actions（未完成）');
  if (inProgressRuns.length === 0) log('（无）');
  else for (const r of inProgressRuns) log(`- ${r.name} — ${r.status} · ${r.updatedAt} · #${r.databaseId}`);
  log('');

  // P1
  log('### P1 · Open Issues');
  if (issues.length === 0) log('（无 — 0 个 open issue）');
  else {
    for (const i of issues) {
      const labels = (i.labels || []).map((l) => l.name).join(', ');
      log(`- #${i.number} ${i.title} — open · ${labels || '无标签'} · ${i.updatedAt} · ${i.url || ''}`);
    }
  }
  log('');

  // P2
  log('### P2 · Open PRs（待审）');
  const p2Prs = prs.filter((p) => !p0Prs.includes(p));
  if (p2Prs.length === 0) log('（无 — 0 个 open PR）');
  else {
    for (const p of p2Prs) {
      log(`- PR #${p.number} ${p.title} — ${p.state} · ${p.headRefName || ''} · ${p.updatedAt} · ${p.url || ''}`);
    }
  }
  log('');

  log('### 汇总');
  log(`- open issues: ${issues.length} / open PRs: ${prs.length} / runs(最近 ${runs.length}): 失败 ${failedRuns.length}`);
  log(`- P0: ${failedRuns.length + p0Prs.length} 条`);

  if (!NO_REPORT) writeReport(report);
  process.exit(failedRuns.length + p0Prs.length > 0 ? 1 : 0);
}

function writeReport(report) {
  try {
    const abs = path.join(ROOT, DEFAULT_REPORT_FILE);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify(report, null, 2) + '\n');
    log(`\n报告已保存：${DEFAULT_REPORT_FILE}`);
  } catch (e) {
    log(`\n（报告写入失败：${e.message}）`);
  }
}

main();
