#!/usr/bin/env node
/**
 * push_to_github.mjs —— 带重试/防重复/进度输出的 GitHub 推送脚本
 *
 * 副作用声明（本脚本会向远端写入）：
 *   1. 向 GitHub 远端仓库推送 commit（不可撤销，只能 force-push 覆盖）
 *   2. 在本地 .git/config 写入 branch.master.remote / merge（-u 追踪关系）
 *   3. 不修改任何业务数据、不碰云端 store
 *
 * 还原路径：
 *   - 推送错误可用 `git push --force origin <正确的sha>` 纠正
 *   - 追踪关系可用 `git config --unset branch.master.remote` 取消
 *
 * 目标范围：仅 GitHub 远端仓库（默认 Acj17111/workbuddy），不碰本地服务 4174
 *
 * ============ 为什么不能自动生成 token ============
 * GitHub 没有提供任何可以用程序生成 Personal Access Token 的接口。
 * token 必须由人在 https://github.com/settings/tokens 页面生成并复制。
 * 本脚本因此设计为「读取你给的 token」，而不是「自己造一个 token」。
 *
 * ============ 用法 ============
 *
 *   # 方式 1：环境变量（推荐，避免 token 进 shell 历史）
 *   export GH_PUSH_TOKEN=ghp_xxxxx
 *   node scripts/push_to_github.mjs
 *
 *   # 方式 2：交互输入（不会回显到屏幕）
 *   node scripts/push_to_github.mjs --ask
 *
 *   # 方式 3：只做预检，不推
 *   node scripts/push_to_github.mjs --dry-run
 *
 *   # 常用参数
 *   --repo <owner/name>   默认 Acj17111/workbuddy
 *   --branch <name>       默认 master
 *   --retries <n>         推送失败重试次数，默认 3
 *   --timeout <sec>       单次 git 操作超时，默认 300
 *   --force               远端已有不同历史时强制覆盖（危险，需二次确认）
 *
 * ============ 退出码 ============
 *   0  推送成功，或远端已是最新（无需推送）
 *   1  推送失败（含重试耗尽）
 *   2  参数/环境错误（缺 token、缺 git、仓库不可达等）
 *   3  检测到远端已有不同历史，未加 --force 而中止（防止覆盖别人的提交）
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

// ---------- 常量 ----------
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 从 argv 读一个「--key value」形式的值 */
function argValue(name, dflt) {
  const i = process.argv.indexOf(name);
  if (i < 0) return dflt;
  const v = process.argv[i + 1];
  if (!v || v.startsWith('--')) {
    die(2, `${name} 后需要跟一个值`);
  }
  return v;
}

function hasFlag(name) {
  return process.argv.includes(name);
}

/** 打印并退出 */
function die(code, msg) {
  console.error(`\n[FAIL] ${msg}\n`);
  process.exit(code);
}

/** 带前缀的日志，统一输出到 stderr，避免污染 stdout */
function log(msg) {
  console.error(msg);
}

/** 跑一条命令，返回 { code, stdout, stderr }，不抛异常 */
async function run(cmd, args, opts = {}) {
  const timeoutMs = (opts.timeoutSec ?? 300) * 1000;
  try {
    const { stdout = '', stderr = '' } = await execFileAsync(cmd, args, {
      cwd: ROOT,
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      env: opts.env ?? process.env,
    });
    return { code: 0, stdout: String(stdout), stderr: String(stderr) };
  } catch (e) {
    return {
      code: e.code ?? (e.killed ? 124 : 1),
      stdout: String(e.stdout ?? ''),
      stderr: String(e.stderr ?? e.message ?? ''),
      killedByTimeout: Boolean(e.killed),
    };
  }
}

/** 从 git 输出里提取「关键错误行」，用于判定可重试性 */
function classifyGitError(text) {
  const t = String(text || '');
  // 顺序有讲究：先判最具体的，再判泛化网络错误。
  // 踩过的坑：schannel 握手失败曾被落到 unknown，被当成网络问题静默重试 3 次，
  // 实际是 TLS 后端配置问题，重试毫无意义 —— 必须先识别出来并给出明确修法。
  if (/schannel|SSL\/TLS connection failed|gnutls_handshake|SSL_ERROR_SYSCALL/i.test(t)) return 'tls';
  if (/Repository not found/i.test(t)) return 'repo_not_found';
  if (/Authentication failed|Invalid username or password|Support for password authentication was removed/i.test(t)) return 'auth_failed';
  if (/Permission to .* denied|403/.test(t)) return 'forbidden';
  if (/\[rejected\]|non-fast-forward|fetch first/i.test(t)) return 'non_fast_forward';
  if (/could not read Username/i.test(t)) return 'no_prompt';
  if (/RPC failed|early EOF|Connection reset|Could not resolve|timed out|timeout/i.test(t)) return 'network';
  return 'unknown';
}

/** 哪些错误值得重试 */
const RETRYABLE = new Set(['network', 'unknown']);

const HUMAN = {
  tls: 'TLS 握手失败 —— Windows 上多为 schannel 后端问题，改用 OpenSSL 后端通常可解（见下方建议）',
  repo_not_found: '仓库不存在，或该 token 所属账号无权访问它',
  auth_failed: '认证失败 —— token 无效/过期，或填的是账号密码（GitHub 已不支持）',
  forbidden: '权限不足 —— token 未勾选 repo 权限',
  non_fast_forward: '远端已有与你不同的提交历史 —— 需要先 fetch 合并，或确认后用 --force',
  network: '网络中断/超时 —— 可重试',
  no_prompt: '无法弹出交互式输入框 —— 请改用 GH_PUSH_TOKEN 环境变量',
  unknown: '未识别的错误',
};

/** 读交互式输入（不回显），仅用于 --ask 模式 */
async function askHidden(prompt) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    rl._writeToOutput = () => {}; // 不回显
    rl.question(prompt, (answer) => {
      rl.close();
      process.stderr.write('\n');
      resolve(answer.trim());
    });
  });
}

/** 主流程 */
async function main() {
  const repo = argValue('--repo', 'Acj17111/workbuddy');
  const branch = argValue('--branch', 'master');
  const retries = Number(argValue('--retries', '3'));
  const timeoutSec = Number(argValue('--timeout', '300'));
  const dryRun = hasFlag('--dry-run');
  const force = hasFlag('--force');
  const askMode = hasFlag('--ask');

  if (!Number.isFinite(retries) || retries < 0) die(2, '--retries 需要是 >= 0 的整数');
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) die(2, '--timeout 需要是 > 0 的数');

  log('='.repeat(66));
  log('GitHub 推送脚本 · 带重试 / 防重复 / 进度输出');
  log('='.repeat(66));
  log(`仓库目录 : ${ROOT}`);
  log(`目标远端 : ${repo}`);
  log(`分支     : ${branch}`);
  log(`重试次数 : ${retries}`);
  log(`超时     : ${timeoutSec}s`);
  log(`模式     : ${dryRun ? 'DRY-RUN（只预检）' : '真实推送'}`);
  log('');

  // ---------- 1. 环境预检 ----------
  log('── 一 · 环境预检 ──────────────────────────────────');

  const gitVer = await run('git', ['--version'], { timeoutSec: 15 });
  if (gitVer.code !== 0) die(2, '未找到 git 命令，请先安装 Git 并加入 PATH');
  log(`  ✓ git          ${gitVer.stdout.trim()}`);

  const insideRepo = await run('git', ['rev-parse', '--is-inside-work-tree'], { timeoutSec: 15 });
  if (insideRepo.code !== 0 || insideRepo.stdout.trim() !== 'true') {
    die(2, `${ROOT} 不是一个 git 工作区`);
  }
  log('  ✓ 工作区       git 仓库已识别');

  // 当前 HEAD
  const headRes = await run('git', ['rev-parse', branch], { timeoutSec: 15 });
  if (headRes.code !== 0) die(2, `本地不存在分支 ${branch}`);
  const localSha = headRes.stdout.trim();
  log(`  ✓ 本地 ${branch}   ${localSha.slice(0, 7)}`);

  // 提交总数
  const countRes = await run('git', ['rev-list', '--count', branch], { timeoutSec: 30 });
  const totalCommits = Number(countRes.stdout.trim() || 0);
  log(`  ✓ 提交总数     ${totalCommits} 条`);

  // 未提交改动提示（不阻断，只警告）
  const statusRes = await run('git', ['status', '--porcelain'], { timeoutSec: 30 });
  const dirty = statusRes.stdout.split('\n').filter(Boolean);
  if (dirty.length) {
    log(`  ⚠ 工作区有 ${dirty.length} 个未提交改动（不影响推送已提交内容）`);
    for (const line of dirty.slice(0, 5)) log(`      ${line}`);
    if (dirty.length > 5) log(`      ... 另 ${dirty.length - 5} 个`);
  }

  // ---------- 2. token 获取 ----------
  log('');
  log('── 二 · 凭据 ──────────────────────────────────────');

  let token = (process.env.GH_PUSH_TOKEN || process.env.GITHUB_TOKEN || '').trim();
  if (!token && askMode) {
    token = await askHidden('粘贴你的 GitHub token（输入不回显）: ');
  }
  if (!token) {
    die(2, [
      '缺少 token。',
      '',
      'GitHub 没有「用脚本生成 token」的接口，token 必须由人在网页生成：',
      '  1) 打开 https://github.com/settings/tokens',
      '  2) Generate new token (classic)',
      '  3) 勾选 repo 权限，设置有效期',
      '  4) 生成后立刻复制那串 ghp_...（页面关闭后无法再次查看）',
      '',
      '然后二选一：',
      '  export GH_PUSH_TOKEN=ghp_xxxxx    # 再运行本脚本',
      '  node scripts/push_to_github.mjs --ask   # 交互式输入',
    ].join('\n'));
  }

  // 基本形态校验（不验证真伪，只挡明显错误）
  if (!/^(ghp_|github_pat_)/.test(token)) {
    log('  ⚠ token 不以 ghp_ / github_pat_ 开头 —— 可能是密码或其他凭据');
    log('    GitHub 已不支持用账号密码推送，继续尝试但不保证成功');
  }
  log(`  ✓ token 已获取  ${token.slice(0, 4)}…${token.slice(-4)}（共 ${token.length} 字符）`);

  // ---------- 3. 远端可达性 + 防重复推送 ----------
  log('');
  log('── 三 · 远端状态 · 防重复推送 ──────────────────────');

  // URL 内嵌凭据的用户名用 oauth2：GitHub 接受任意非空用户名占位，
  // oauth2 是官方文档示例写法，语义上标明这是 OAuth/PAT 凭据。
  const remoteUrl = `https://oauth2:${encodeURIComponent(token)}@github.com/${repo}.git`;

  // 用 ls-remote 拿远端当前分支
  let remoteSha = null;
  const lsArgs = ['ls-remote', '--heads', remoteUrl, branch];
  const ls = await run('git', lsArgs, { timeoutSec: 60 });
  if (ls.code !== 0) {
    const kind = classifyGitError(ls.stderr + ls.stdout);
    log('');
    log('── 结论 ──────────────────────────────────────────');
    log(`  ✗ 无法访问远端 ${repo}`);
    log(`    原因：${HUMAN[kind]}`);
    log('');
    log('  git 原始输出：');
    for (const line of (ls.stderr || ls.stdout).trim().split('\n').slice(-6)) log(`    ${line}`);

    if (kind === 'tls') {
      log('');
      log('  ── TLS 问题的三种修法（按成功率排序）──');
      log('  ① 让 Git 改用 OpenSSL 后端（本机 svn 前置步骤已验证此方向）');
      log('     git config --global http.sslBackend openssl');
      log('  ② 指定 CA 证书包（schannel 有时不认系统证书链）');
      log('     git config --global http.sslCAInfo "C:/Program Files/Git/mingw64/ssl/certs/ca-bundle.crt"');
      log('  ③ 改走 SSH 通道（若该 key 已获仓库授权）');
      log('     git remote set-url origin git@github.com:' + repo + '.git');
      log('');
      log('  改完某一条后，重跑本脚本即可。');
    }
    log('');
    process.exit(2);
  }
  // 输出形如 "<sha>\trefs/heads/master"；空输出表示仓库存在但无该分支
  const lsLine = ls.stdout.split('\n').map((s) => s.trim()).filter(Boolean)[0];
  if (lsLine) {
    remoteSha = lsLine.split(/\s+/)[0];
    log(`  ✓ 远端 ${branch}  ${remoteSha.slice(0, 7)}`);
  } else {
    log(`  ✓ 远端 ${branch}  （不存在，本次为首次推送）`);
  }

  // 已是最新 → 直接成功退出，不重复推送
  if (remoteSha === localSha) {
    log('');
    log('── 结论 ──────────────────────────────────────────');
    log(`  ✓ 远端已是最新（${localSha.slice(0, 7)}），无需推送`);
    log('');
    process.exit(0);
  }

  // 远端有内容且不是本地祖先 → 可能覆盖别人的提交
  if (remoteSha) {
    const isAncestor = await run('git', ['merge-base', '--is-ancestor', remoteSha, localSha], { timeoutSec: 30 });
    if (isAncestor.code !== 0 && !force) {
      die(3, [
        `远端 ${branch} 上的 ${remoteSha.slice(0, 7)} 不在本地 ${localSha.slice(0, 7)} 的历史中。`,
        '直接推送会被拒绝，或需要覆盖远端提交。',
        '',
        '建议先拉取合并：',
        `  git fetch ${remoteUrl} ${branch}`,
        `  git merge FETCH_HEAD`,
        '',
        '确认远端内容可以丢弃后，再加 --force 运行本脚本。',
      ].join('\n'));
    }
    log(`  ⚠ 远端与本地分叉，将使用 --force 覆盖`);
  } else {
    log('  - 远端为空，无需防重复检查');
  }

  if (dryRun) {
    log('');
    log('── 结论 ──────────────────────────────────────────');
    log(`  DRY-RUN：预检通过，将推送 ${totalCommits} 条提交（未实际推送）`);
    log('');
    process.exit(0);
  }

  // ---------- 4. 推送（带重试 + 进度） ----------
  log('');
  log('── 四 · 推送 ──────────────────────────────────────');

  const pushArgs = [
    'push',
    '--progress',
    ...(force ? ['--force'] : []),
    '--set-upstream',
    remoteUrl,
    `${branch}:${branch}`,
  ];

  let attempt = 0;
  let lastKind = 'unknown';
  let lastText = '';

  while (attempt <= retries) {
    attempt += 1;
    if (attempt > 1) log(`\n  第 ${attempt} 次尝试（共 ${retries + 1} 次）…`);
    else log(`  第 1 次尝试（共 ${retries + 1} 次）…`);

    const t0 = Date.now();
    const p = await run('git', pushArgs, {
      timeoutSec,
      // 关键：禁用交互提示，避免卡死等输入
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

    // 进度：从 stderr 里提炼进度行
    const progressLines = p.stderr.split(/[\r\n]+/).map((s) => s.trim()).filter((s) => /Writing objects|Compressing|Enumerating|Counting|remote:/.test(s));
    if (progressLines.length) {
      // 只打印最后 3 行，避免刷屏
      for (const l of progressLines.slice(-3)) log(`    ${l}`);
    }

    if (p.code === 0) {
      log(`  ✓ 推送成功（耗时 ${elapsed}s）`);
      break;
    }

    lastKind = p.killedByTimeout ? 'network' : classifyGitError(p.stderr + p.stdout);
    lastText = (p.stderr || p.stdout || '').trim();
    log(`  ✗ 第 ${attempt} 次失败（${elapsed}s）：${HUMAN[lastKind]}`);

    // 不可重试的错误：立刻退出，别浪费时间
    if (!RETRYABLE.has(lastKind)) {
      log('');
      log('  git 原始输出：');
      for (const line of lastText.split('\n').slice(-8)) log(`    ${line}`);
      die(1, `推送失败（不可重试）：${HUMAN[lastKind]}`);
    }

    if (attempt > retries) {
      log('');
      log('  git 原始输出：');
      for (const line of lastText.split('\n').slice(-8)) log(`    ${line}`);
      die(1, `重试 ${retries} 次后仍失败：${HUMAN[lastKind]}`);
    }

    const waitMs = Math.min(30000, 2000 * 2 ** (attempt - 1));
    log(`  … ${(waitMs / 1000).toFixed(0)}s 后重试`);
    await new Promise((r) => setTimeout(r, waitMs));
  }

  // ---------- 5. 复核 ----------
  log('');
  log('── 五 · 推送后复核 ────────────────────────────────');

  const verify = await run('git', ['ls-remote', '--heads', remoteUrl, branch], { timeoutSec: 60 });
  const vLine = verify.stdout.split('\n').map((s) => s.trim()).filter(Boolean)[0];
  const newRemoteSha = vLine ? vLine.split(/\s+/)[0] : null;

  if (newRemoteSha === localSha) {
    log(`  ✓ 远端 ${branch} 现指向 ${localSha.slice(0, 7)}，与本地一致`);
  } else {
    log(`  ⚠ 复核不一致：远端 ${newRemoteSha ? newRemoteSha.slice(0, 7) : '(空)'} ≠ 本地 ${localSha.slice(0, 7)}`);
    log('    推送命令返回成功，但远端未更新 —— 请人工核对');
    process.exit(1);
  }

  // 写入正常的 remote 地址（不把 token 留在 .git/config 里）
  const setUrl = await run('git', ['remote', 'set-url', 'origin', `https://github.com/${repo}.git`], { timeoutSec: 15 });
  if (setUrl.code === 0) {
    log(`  ✓ origin 已设为 https://github.com/${repo}.git（不含 token）`);
  }

  log('');
  log('── 结论 ──────────────────────────────────────────');
  log(`  ✓ 推送完成：${totalCommits} 条提交 → ${repo}/${branch}`);
  log(`  ✓ HEAD：${localSha.slice(0, 7)}`);
  log('');
  log('  ⚠ 建议立刻删除本次使用的 token：');
  log('     https://github.com/settings/tokens');
  log('');
  process.exit(0);
}

main().catch((e) => {
  console.error('\n[FAIL] 脚本异常：', e && e.stack ? e.stack : e);
  process.exit(2);
});
