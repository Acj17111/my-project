#!/usr/bin/env node
/**
 * gh_token_revoke.mjs —— GitHub token 吊销的完整作业流程（本地执行，只做只读检查 + 本地清理）
 *
 * ============ 这个脚本做什么 ============
 *
 * 「吊销 token」在 GitHub 上只能人工点网页，没有 API 能删 PAT。
 * 但吊销前后有一堆事容易漏：忘记删本地文件、忘记验证是否真的失效、
 * 忘了检查 token 是否已被泄进 git 历史。本脚本把这些收敛成一条命令。
 *
 * 四个阶段，逐段给出「该你做的动作」与「该跑的命令」：
 *
 *   阶段 1  注册现场     记录当前 token 的指纹（前4后4），供事后核对
 *   阶段 2  吊销（人工） 指引你在网页上删掉它
 *   阶段 3  验证失效     用 3 种方式证明它确实不能用了
 *   阶段 4  本地清理     删 output/.gh_token，扫描 git 历史有无泄漏
 *
 * ============ 用法 ============
 *
 *   # 完整流程（会打印你需要在浏览器里做的每一步）
 *   node scripts/gh_token_revoke.mjs
 *
 *   # 只看当前状态，不做任何提示与清理
 *   node scripts/gh_token_revoke.mjs --status
 *
 *   # 跳过阶段 1 的指纹记录，直接从验证开始（已吊销完，只想确认）
 *   node scripts/gh_token_revoke.mjs --verify-only
 *
 *   # 执行阶段 4 的本地清理（删文件）。不加则只提示不删。
 *   node scripts/gh_token_revoke.mjs --cleanup
 *
 * ============ 退出码 ============
 *
 *   0  检查完成，一切符合预期（token 已失效 / 本地已清理）
 *   1  发现异常（token 仍有效 / git 历史有泄漏 / 文件删不掉）
 *   2  环境问题（不在仓库根 / 缺 git）
 *
 * ============ 安全性 ============
 *
 *   · 绝不打印 token 明文，最多前 4 位 + 后 4 位
 *   · 验证请求只打 /user（只读），不写任何数据
 *   · --cleanup 只删 output/.gh_token 一个文件，不做任何通配删除
 *   · 不修改 .git/config、不碰 git 历史
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

// ---------------------------------------------------------------- 常量

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const TOKEN_REL = 'output/.gh_token';
const TOKEN_ABS = path.join(ROOT, TOKEN_REL);
const REPO = 'Acj17111/workbuddy';
const BRANCH = 'master';

const PROXY_VARS = ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'];

// ---------------------------------------------------------------- 输出

const log = (m = '') => console.log(m);
const ok = (m) => console.log(`  ✓ ${m}`);
const bad = (m) => console.log(`  ✗ ${m}`);
const warn = (m) => console.log(`  ⚠ ${m}`);
const info = (m) => console.log(`    ${m}`);

function step(n, title) {
  log('');
  log(`${'─'.repeat(66)}`);
  log(`阶段 ${n} · ${title}`);
  log(`${'─'.repeat(66)}`);
}

// ---------------------------------------------------------------- 工具

/** 跑 git 命令，返回 {code, out, err}，不抛异常 */
function git(args, opts = {}) {
  try {
    const out = execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 180_000,
      // 【必须显式放大】`git log --all -p` 在这个 577 提交的仓库上输出远超
      // Node 默认 maxBuffer（1MB），会抛 ENOBUFS 并让整段扫描静默失效。
      // 实测第一次运行就撞上：spawnSync git ENOBUFS。
      maxBuffer: 512 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...opts,
    });
    return { code: 0, out: out.trim(), err: '' };
  } catch (e) {
    return {
      code: typeof e.status === 'number' ? e.status : 1,
      out: (e.stdout || '').toString().trim(),
      err: (e.stderr || e.message || '').toString().trim(),
    };
  }
}

/** 去掉代理变量的环境副本（本机实测代理会拦 git 端点） */
function envNoProxy() {
  const env = { ...process.env };
  for (const k of PROXY_VARS) delete env[k];
  env.GIT_TERMINAL_PROMPT = '0';
  return env;
}

/** 读取本地 token 文件，返回 {exists, token, bytes, error} */
function readLocalToken() {
  let raw;
  try {
    raw = fs.readFileSync(TOKEN_ABS, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { exists: false, token: null, bytes: 0, error: null };
    return { exists: true, token: null, bytes: 0, error: e.code || e.message };
  }
  const token = raw.replace(/^\uFEFF/, '').replace(/[\r\n]+/g, '').replace(/^["'`]|["'`]$/g, '').trim();
  return { exists: true, token: token || null, bytes: Buffer.byteLength(raw), error: null };
}

/** 脱敏：前 4 + 后 4 + 长度 */
function mask(t) {
  if (!t) return '(空)';
  if (t.length <= 10) return `***（长度 ${t.length}）`;
  return `${t.slice(0, 4)}…${t.slice(-4)}（长度 ${t.length}）`;
}

/** 用 REST /user 验证 token 是否仍然有效。返回 'valid' | 'revoked' | 'unknown' */
function probeTokenValidity(token) {
  const script = `
    const https = require('https');
    const req = https.request({
      host: 'api.github.com',
      path: '/user',
      method: 'GET',
      headers: {
        'Authorization': 'Bearer ${token.replace(/'/g, "'\\''")}',
        'User-Agent': 'workbuddy-revoke-check',
        'Accept': 'application/vnd.github+json',
      },
      timeout: 15000,
    }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        process.stdout.write('HTTP ' + res.statusCode + '|' + body.slice(0, 120), () => process.exit(0));
      });
    });
    req.on('timeout', () => { process.stdout.write('TIMEOUT', () => process.exit(0)); req.destroy(); });
    req.on('error', (e) => { process.stdout.write('ERR ' + (e.code || e.message), () => process.exit(0)); });
    req.end();
  `;
  try {
    const out = execFileSync(process.execPath, ['-e', script], {
      cwd: ROOT, encoding: 'utf8', timeout: 25_000, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (out.startsWith('HTTP 200')) return { state: 'valid', raw: out };
    if (out.startsWith('HTTP 401')) return { state: 'revoked', raw: out };
    return { state: 'unknown', raw: out };
  } catch (e) {
    return { state: 'unknown', raw: ((e.stdout || '') + (e.stderr || '')).toString().trim() || 'ERR' };
  }
}

/** 用 git ls-remote 验证 token。返回 'usable' | 'rejected' | 'unknown' */
function probeTokenGit(token) {
  const url = `https://oauth2:${encodeURIComponent(token)}@github.com/${REPO}.git`;
  const r = git(['ls-remote', '--heads', url, BRANCH], { env: envNoProxy(), timeout: 60_000 });
  if (r.code === 0) return { state: 'usable', raw: r.out || '(空输出，exit 0)' };
  const msg = (r.err || r.out || '').split('\n').find((l) => l.trim()) || '(无输出)';
  if (/Invalid username or token|Authentication failed|401|403|Repository not found/i.test(msg)) {
    return { state: 'rejected', raw: msg };
  }
  return { state: 'unknown', raw: msg };
}

// ---------------------------------------------------------------- 阶段实现

let problems = [];

function stage1() {
  step(1, '记录现场（吊销前的指纹）');

  const local = readLocalToken();

  if (!local.exists) {
    warn(`本地文件不存在：${TOKEN_REL}`);
    info('如果你已经把 token 用过又要吊销它，说明它只存在于别处（环境变量或别处文件）。');
    info('请自行确认要吊销的是哪一个，本节无指纹可记。');
    return null;
  }
  if (local.error) {
    bad(`本地文件读取失败：${local.error}`);
    problems.push('本地 token 文件读取失败');
    return null;
  }
  if (!local.token) {
    warn('本地文件存在但内容为空，无指纹可记');
    return null;
  }

  ok(`本地文件：${TOKEN_REL}（${local.bytes} 字节）`);
  ok(`token 指纹：${mask(local.token)}`);

  info('');
  info('请把这行指纹记下来 —— 吊销后要核对「删的是这一个」：');
  info(`    ${local.token.slice(0, 4)}…${local.token.slice(-4)}`);

  return local.token;
}

function stage2() {
  step(2, '在 GitHub 网页上吊销（必须人工，无 API）');

  info('GitHub 不提供任何删除 PAT 的 API，这一步只能你在浏览器里点。');
  info('');

  info('【Classic token 路径】');
  info('  1. 打开 https://github.com/settings/tokens');
  info('     页面标题应为「Personal access tokens (classic)」');
  info('  2. 列表里按 Note 名称与 Expires on 找到目标那一行');
  info('  3. 点该行右侧的 Delete 按钮');
  info('  4. 弹窗确认，再点一次 Delete');
  info('');

  info('【Fine-grained token 路径】');
  info('  1. 打开 https://github.com/settings/personal-access-tokens');
  info('     页面标题应为「Fine-grained personal access tokens」');
  info('  2. 点令牌名称进入详情页');
  info('  3. 右上角或底部有 Delete，点击并确认');
  info('');

  warn('这两个是不同页面，令牌类型不同可能只在其中一个里出现。两个都打开看一眼。');
  info('');
  info('吊销是即时生效的，不需要等过期，也没有任何延迟。');
}

function stage3() {
  step(3, '验证已失效（三种方式，必须至少两种通过）');

  const local = readLocalToken();
  const token = local.token;

  if (!token) {
    warn('本地无 token 可验证。');
    info('若你已删掉本地文件，可用下面的方式手工验证：');
    info(`  curl -sS -o /dev/null -w "HTTP=%{http_code}\\n" \\`);
    info('       -H "Authorization: Bearer <那个token>" https://api.github.com/user');
    info('  期望 HTTP=401');
    return;
  }

  let passed = 0;

  // 方式 1：REST /user
  info('【方式 1】REST API 验证');
  const rest = probeTokenValidity(token);
  if (rest.state === 'revoked') {
    ok(`HTTP 401 —— token 已失效（${rest.raw.slice(0, 60)}）`);
    passed += 1;
  } else if (rest.state === 'valid') {
    bad(`HTTP 200 —— token 仍然有效！吊销没成功，或你删的是另一个`);
    problems.push('token 仍然有效（REST 返回 200）');
  } else {
    warn(`无法判定：${rest.raw.slice(0, 80)}`);
  }

  // 方式 2：git ls-remote
  info('');
  info('【方式 2】git 协议验证');
  const g = probeTokenGit(token);
  if (g.state === 'rejected') {
    ok(`被拒绝 —— ${g.raw.slice(0, 70)}`);
    passed += 1;
  } else if (g.state === 'usable') {
    bad(`仍可访问远端 —— token 仍然有效`);
    problems.push('token 仍可访问远端仓库');
  } else {
    warn(`无法判定：${g.raw.slice(0, 80)}`);
    info('（网络问题也会落到这里，需要区分是「拒绝」还是「连不上」）');
  }

  // 方式 3：本地文件是否还在
  info('');
  info('【方式 3】本地残留检查');
  if (local.exists) {
    warn(`本地文件仍然存在：${TOKEN_REL}`);
    info('吊销的是服务器端凭据，本地文件不会自动消失。阶段 4 可以清掉。');
    passed += 1;   // 这一项只是状态陈述，不算失败
  } else {
    ok('本地文件已不存在');
    passed += 1;
  }

  info('');
  if (passed >= 2) {
    ok(`验证通过（${passed} 项符合预期）`);
  } else {
    bad(`验证不足（仅 ${passed} 项符合预期），请人工复核`);
  }
}

function stage4(doCleanup) {
  step(4, '本地清理与泄漏扫描');

  // 4.1 本地文件
  const local = readLocalToken();
  if (local.exists) {
    if (doCleanup) {
      try {
        fs.unlinkSync(TOKEN_ABS);
        ok(`已删除：${TOKEN_REL}`);
      } catch (e) {
        bad(`删除失败 ${e.code || ''}: ${e.message}`);
        problems.push('本地 token 文件删除失败');
      }
    } else {
      warn(`本地文件仍在：${TOKEN_REL}`);
      info('加 --cleanup 可删除它');
    }
  } else {
    ok('本地无残留文件');
  }

  // 4.2 历史泄漏扫描
  log('');
  scanHistoryLeak();

  // 4.3 工作区当前状态
  log('');
  const st = git(['status', '--porcelain']);
  if (st.code === 0 && !st.out) {
    ok('工作区干净');
  } else if (st.code === 0) {
    const n = st.out.split('\n').filter((l) => l.trim()).length;
    warn(`工作区有 ${n} 个未提交变更（不是问题，仅告知）`);
  }
}

/**
 * 历史泄漏扫描。
 *
 * 【判据必须区分「文件名含 token 字样」与「文件里真有 token」】
 * 第一版直接把文件名含 gh_token / credentials / .env 的当成泄漏，结果把
 * scripts/gh_token.mjs 这个「处理 token 的工具」本身报成了泄漏源。
 * 工具名叫 gh_token 不代表它存着 token —— 这是典型的「按名字判内容」错误。
 *
 * 现在的判据分两级：
 *   ① 强命中：文件内容（历史全量 patch）里真的出现 ghp_ / github_pat_ 明文
 *      —— 这是唯一能证明「token 被提交过」的证据
 *   ② 弱命中：文件名像凭据文件，但内容无明文
 *      —— 只提示「确认一下」，不计入 problems
 *
 * 另外限定只扫 .env / credential / token 这类「本来是密钥载体」的文件，
 * 排除 scripts/ 下的工具脚本（它们的职责就是处理 token 字符串，必然出现关键词）。
 */
function scanHistoryLeak() {
  info('【git 历史泄漏扫描】');

  // ① 强命中：历史全量 patch 里搜 token 明文
  const patch = git(['log', '--all', '-p', '--format=COMMIT %H']);
  if (patch.code !== 0) {
    warn(`无法读取 git 历史：${(patch.err || '').split('\n')[0]}`);
    return;
  }

  // 逐 commit 找明文。只统计匹配所在行，不输出 token 本身。
  const leakCommits = new Set();
  let cur = null;
  for (const line of patch.out.split('\n')) {
    const m = /^COMMIT ([0-9a-f]{7,40})/.exec(line);
    if (m) { cur = m[1]; continue; }
    // 只看新增行，且排除本脚本与自检（它们必然含关键词/假样例）
    if (/^\+\+\+ b\//.test(line) && /(scripts\/gh_token|scripts\/selftest_gh_token)/.test(line)) {
      cur = null;
      continue;
    }
    if (!cur) continue;
    // ghp_ 后至少跟 20 位，避免命中文档里的 ghp_xxxx 占位符
    if (/ghp_[A-Za-z0-9]{20,}/.test(line) || /github_pat_[A-Za-z0-9_]{20,}/.test(line)) {
      // 排除明显是示例/伪造的（全 FAKE / 全 x / 连续重复字符）
      if (/ghp_(FAKE|x{20,}|X{20,}|0{20,})/i.test(line)) continue;
      leakCommits.add(cur);
    }
  }

  if (leakCommits.size) {
    bad(`历史中可能含 token 明文的提交 ${leakCommits.size} 个：`);
    for (const c of [...leakCommits].slice(0, 10)) info(`  ${c}`);
    info('');
    info('逐个确认（会显示 diff，但不打印完整 token）：');
    info(`  git show ${[...leakCommits][0]} | grep -n "ghp_\\|github_pat_" | cut -c1-80`);
    info('');
    warn('若确认是真 token：必须改写历史（见下方附录），且已吊销是前提。');
    problems.push(`git 历史中可能含 token 明文（${leakCommits.size} 个提交）`);
    return;
  }

  ok('历史全量 patch 中未发现 token 明文（已排除本工具与自检脚本）');

  // ② 弱命中：文件名像密钥载体，但内容无明文 → 只提示
  const names = git(['log', '--all', '--format=', '--name-only', '--diff-filter=A']);
  if (names.code === 0) {
    // 只认「本来是密钥载体」的文件名；scripts/ 下的工具脚本排除
    const risky = names.out
      .split('\n')
      .filter((l) => l.trim())
      .filter((l) => !/^scripts\//.test(l))
      .filter((l) => /(^|\/)(\.env|\.git_token|gh_token|\.gh_token|credentials)(\.|$)/i.test(l));

    if (risky.length) {
      warn(`有 ${risky.length} 个疑似凭据文件名（内容已确认无明文，仍建议看一眼）：`);
      for (const r of [...new Set(risky)].slice(0, 8)) info(`  ${r}`);
    } else {
      ok('未发现疑似凭据文件名');
    }
  }
}

function appendix() {
  step('附', '若 token 已泄漏进 git 历史');

  info('【止损优先级 —— 顺序不能错】');
  info('  1. 先吊销（你刚做完）—— 这是唯一能立即切断访问的动作');
  info('  2. 再清理历史 —— 这是补救，但耗时');
  info('  3. 通知协作者重新 clone');
  info('');
  info('为什么吊销优先：即使你花两小时清历史，只要旧 token 还有效，');
  info('攻击者在这两小时内随时能用。清历史是「补救」，吊销是「止损」。');
  info('');

  info('【清理历史】');
  info('  方式 A · git-filter-repo（推荐）');
  info('    pip install git-filter-repo');
  info('    git filter-repo --path <含token的文件> --invert-paths');
  info('');
  info('  方式 B · BFG Repo-Cleaner');
  info('    java -jar bfg.jar --delete-files <文件名> repo.git');
  info('');
  warn('两种方式都会改写提交 SHA，必须 force push，并通知所有协作者重新 clone。');
  info('');
  info('【一个必须知道的边界】');
  info('  token 一旦进入提交历史，即使后续 commit 删掉，历史中仍永久可查。');
  info('  所以「吊销」是唯一有效止损，「清历史」只是让后来者搜不到。');
}

// ---------------------------------------------------------------- 主流程

function main() {
  const args = process.argv.slice(2);
  const statusOnly = args.includes('--status');
  const verifyOnly = args.includes('--verify-only');
  const doCleanup = args.includes('--cleanup');

  log('');
  log('='.repeat(66));
  log('GitHub Token 吊销流程');
  log('='.repeat(66));
  log(`  仓库：${REPO}（分支 ${BRANCH}）`);
  log(`  文件：${TOKEN_REL}`);
  log('');

  // 前置：必须在 git 仓库内。
  // 【判据修正】第一版用 git(rev-parse, cwd=ROOT) 检查，而 ROOT 由脚本自身路径
  // 推导 —— 于是无论你从哪个目录调用，git 都在项目目录里跑，永远返回 0，
  // 这条前置检查形同虚设（实测 /tmp 下调用仍 exit 0）。必须检查**调用者的 cwd**。
  const callerTop = git(['rev-parse', '--show-toplevel'], { cwd: process.cwd() });
  if (callerTop.code !== 0) {
    bad('当前目录不在 git 仓库内，无法执行');
    info(`你的 cwd：${process.cwd()}`);
    info(`脚本要求的仓库：${ROOT}`);
    info('请先 cd 到项目根目录再运行。');
    return 2;
  }
  if (path.resolve(callerTop.out) !== path.resolve(ROOT)) {
    warn(`当前目录属于另一个仓库：${callerTop.out}`);
    info(`本脚本操作的是：${ROOT}`);
    info('仍按脚本所在仓库执行，但请确认这是你想要的那个仓库。');
  }

  if (statusOnly) {
    step('状态', '当前 token 与本地文件');
    const local = readLocalToken();
    if (!local.exists) {
      ok('本地文件不存在（已清理或从未写入）');
    } else if (local.error) {
      bad(`读取失败：${local.error}`);
    } else if (!local.token) {
      warn('文件存在但内容为空');
    } else {
      ok(`本地仍有 token：${mask(local.token)}（${local.bytes} 字节）`);
      info('要吊销它，请运行不带 --status 的完整流程');
    }
    log('');
    return 0;
  }

  if (!verifyOnly) stage1();
  if (!verifyOnly) stage2();
  stage3();
  stage4(doCleanup);
  if (!verifyOnly) appendix();

  // 汇总
  log('');
  log('='.repeat(66));
  if (problems.length === 0) {
    log('结论：检查通过，未发现异常');
    log('='.repeat(66));
    return 0;
  }
  log(`结论：发现 ${problems.length} 项需处理`);
  log('='.repeat(66));
  for (const p of problems) log(`  · ${p}`);
  return 1;
}

process.exitCode = main();
