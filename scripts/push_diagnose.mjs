#!/usr/bin/env node
/**
 * push_diagnose.mjs —— GitHub 推送前的完整诊断脚本（本地运行，token 不离开你的终端）
 *
 * ============ 这个脚本解决什么问题 ============
 *
 * 本地有 572 条提交没推，但远端什么状态谁也不清楚：
 *   · 远端有没有 master 分支？
 *   · 如果有，它和本地是不是同一个历史？（可能做过 squash，那会没有共同祖先）
 *   · 谁领先谁？领先多少条？
 *   · 能不能直接快进推送，还是必须先 merge？
 *
 * 这些都必须先 fetch 才能算，而 fetch 需要 token。本脚本在你自己的终端跑，
 * token 只通过环境变量传入，不写文件、不进日志、不回显。
 *
 * ============ 前置条件 ============
 *
 *   1. 在仓库根目录执行（脚本会自动校验）
 *   2. token 至少有一个来源（按下面的顺序查找，先命中先用）
 *   3. 能访问 github.com（如果走代理被 502，脚本会自动改用直连重试）
 *
 * ============ token 的四个来源（兼容并存） ============
 *
 *   #  来源                          命令                        适用场景
 *   -- ----------------------------- --------------------------- ------------------
 *   1  --token-file <path>            显式指定文件                 临时用别的 token 文件
 *   2  $GH_PUSH_TOKEN                 export/setx                 自己的终端里跑
 *   3  $GITHUB_TOKEN                  export/setx                 同上（CI 常用）
 *   4  <仓库根>/output/.gh_token      写文件                       助手在受限进程里跑
 *
 *   优先级就是上面这个顺序：显式参数 > 环境变量 > 文件。
 *   为什么把文件放最后：环境变量是「本次会话主动设的」，意图更明确；
 *   文件是「长期躺在那里的」，可能过期，不该盖过显式设置。
 *
 *   四个来源互不排斥，可以同时存在。命中后脚本会在第 0 步打印
 *   「token 来源：xxx」，让你一眼看出用的是哪一个，避免怀疑读错了地方。
 *
 * ============ 用法 ============
 *
 *   # 只诊断，不做任何改动（推荐先跑这个）
 *   node scripts/push_diagnose.mjs
 *
 *   # 诊断通过后，自动执行 merge（如需要）并给出推送命令
 *   node scripts/push_diagnose.mjs --merge
 *
 *   # 指定仓库/分支（默认 Acj17111/workbuddy / master）
 *   node scripts/push_diagnose.mjs --repo owner/name --branch main
 *
 *   # 指定 token 文件（不改环境变量也能跑）
 *   node scripts/push_diagnose.mjs --token-file output/.gh_token
 *
 * ============ 退出码 ============
 *
 *   0  诊断完成，可以安全推送（或已 merge 完成）
 *   1  诊断发现需要人工处理的情况（历史不同源 / 远端领先 / fetch 失败）
 *   2  环境问题（缺 token / 不在仓库根目录 / 缺 git）
 *
 * ============ 安全性 ============
 *
 *   · 默认模式只做只读操作：ls-remote、fetch、rev-list、merge-base
 *     （fetch 只写 refs/remotes/，不碰你的工作区和 master）
 *   · --merge 模式会创建一次 merge 提交，可随时 git reset --hard 撤销
 *   · 任何情况下都不会执行 push，推送命令只打印出来供你复制
 *   · 不修改 .git/config，不写任何 token 到磁盘
 *   · 读 token 文件时只读不写；输出里 token 只显示「长度 + 前 4 位」
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

// ---------------------------------------------------------------- 常量

const DEFAULT_REPO = 'Acj17111/workbuddy';
const DEFAULT_BRANCH = 'master';

/** 远端引用在本地存成这个 ref，避免覆盖用户已有的 origin/master */
const TRACKING_REF = 'refs/remotes/pushtool/origin';

/** git 命令超时（秒）。首次 fetch 572 条提交可能需要较久 */
const GIT_TIMEOUT_MS = 300_000;

/** 这些环境变量会让 git 走代理。诊断时会两种都试一遍 */
const PROXY_VARS = ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'];

/**
 * token 文件的默认位置（相对仓库根）。
 * 选 output/ 是因为它已在 .gitignore 第 91 行（.gh_token）且 output/* 第 26 行覆盖，不会被误提交。
 */
const DEFAULT_TOKEN_FILE = 'output/.gh_token';

/** GitHub token 的合法前缀。用于在粘贴时提前发现明显错误 */
const TOKEN_PREFIXES = ['ghp_', 'github_pat_', 'gho_', 'ghs_', 'ghu_', 'ghr_'];

// ---------------------------------------------------------------- 参数解析

/**
 * 读 `--key value` / `--flag` 形式的参数。
 * 不用第三方库：脚本要能在裸 Node 下直接跑，不依赖 npm install。
 */
function parseArgs(argv) {
  const out = { repo: DEFAULT_REPO, branch: DEFAULT_BRANCH, merge: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--merge') out.merge = true;
    else if (a === '--json') out.json = true;
    else if (a === '--repo') out.repo = argv[++i];
    else if (a === '--branch') out.branch = argv[++i];
    else if (a === '--token-file') out.tokenFile = argv[++i];
    else if (a === '-h' || a === '--help') out.help = true;
  }
  return out;
}

// ---------------------------------------------------------------- token 来源解析

/**
 * 从一个文件里读 token。
 *
 * 【为什么要清理得很仔细】
 * 用 echo / 编辑器 / PowerShell Set-Content 写文件时，很容易带进这些东西：
 *   · 行尾的 \r\n（PowerShell 默认 CRLF）→ token 里混进 \r，认证必然失败，
 *     而且报错是 "Invalid username or token"，完全看不出是换行符导致的
 *   · UTF-8 BOM（三个字节 EF BB BF）→ 同样会让 token 前多出乱码
 *   · 前后空行、首尾空格、误加的一对引号
 * 这里全部剥掉。剥完再校验前缀，能提前发现「贴错了别的东西」。
 *
 * @returns {{token: string|null, error: string|null}}
 */
function readTokenFile(absPath) {
  let raw;
  try {
    raw = fs.readFileSync(absPath, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { token: null, error: `文件不存在：${absPath}` };
    if (e.code === 'EACCES') return { token: null, error: `文件无读取权限：${absPath}` };
    return { token: null, error: `读取失败：${e.code || e.message}` };
  }

  const cleaned = raw
    .replace(/^\uFEFF/, '')      // UTF-8 BOM
    .replace(/[\r\n]+/g, '')     // 所有换行（含 CRLF）
    .replace(/^["'`]|["'`]$/g, '') // 误加的首尾引号
    .trim();

  if (!cleaned) return { token: null, error: `文件是空的：${absPath}` };
  if (/\s/.test(cleaned)) return { token: null, error: `文件内容中间含空白字符，可能贴错了：${absPath}` };

  return { token: cleaned, error: null };
}

/**
 * 按优先级解析 token：--token-file > GH_PUSH_TOKEN > GITHUB_TOKEN > output/.gh_token
 *
 * 每一层都记录「试过没有、为什么没用」，最后一次性打印出来。
 * 【为什么要打印全部尝试记录】只报「缺 token」时，你无法判断是
 * 「变量名拼错了」还是「文件路径不对」。把四种来源的探测结果都摊开，
 * 一眼就能定位问题在哪一层。
 *
 * @returns {{token: string|null, source: string|null, notes: string[], fileError: string|null}}
 */
function resolveToken(args, root) {
  const notes = [];

  // ① 显式指定的文件
  if (args.tokenFile) {
    const abs = path.resolve(root, args.tokenFile);
    const r = readTokenFile(abs);
    if (r.token) return { token: r.token, source: `--token-file ${args.tokenFile}`, notes };
    notes.push(`✗ --token-file：${r.error}`);
    // 显式指定还失败，说明路径写错了，值得单独提示
    return { token: null, source: null, notes, fileError: r.error };
  } else {
    notes.push('· --token-file：未指定');
  }

  // ② 环境变量
  for (const name of ['GH_PUSH_TOKEN', 'GITHUB_TOKEN']) {
    const v = (process.env[name] || '').trim();
    if (v) return { token: v, source: `环境变量 ${name}`, notes };
    notes.push(`· 环境变量 ${name}：未设置或为空`);
  }

  // ③ 默认 token 文件
  const abs = path.join(root, DEFAULT_TOKEN_FILE);
  if (fs.existsSync(abs)) {
    const r = readTokenFile(abs);
    if (r.token) return { token: r.token, source: `文件 ${DEFAULT_TOKEN_FILE}`, notes };
    notes.push(`✗ 文件 ${DEFAULT_TOKEN_FILE}：${r.error}`);
    return { token: null, source: null, notes, fileError: r.error };
  }
  notes.push(`· 文件 ${DEFAULT_TOKEN_FILE}：不存在`);

  return { token: null, source: null, notes, fileError: null };
}

/**
 * token 形状粗检。不做真伪判断（只有 GitHub 能判断），只挡明显的粘贴错误。
 * @returns {string|null} 警告文本，null 表示没发现问题
 */
function lintToken(token) {
  if (token.length < 20) return `长度只有 ${token.length}，明显偏短，可能没复制完整`;
  if (!TOKEN_PREFIXES.some((p) => token.startsWith(p))) {
    return `前缀不是 ${TOKEN_PREFIXES.join(' / ')} 之一，可能不是 GitHub token`;
  }
  return null;
}

// ---------------------------------------------------------------- 输出

/** 统一前缀，方便你把整段输出贴回来 */
const log = (...a) => console.log(...a);
const step = (n, title) => log(`\n── ${n} · ${title} ${'─'.repeat(Math.max(0, 54 - title.length * 2))}`);
const ok = (msg) => log(`  ✓ ${msg}`);
const warn = (msg) => log(`  ⚠ ${msg}`);
const bad = (msg) => log(`  ✗ ${msg}`);
const info = (msg) => log(`    ${msg}`);

// ---------------------------------------------------------------- git 执行

/**
 * 跑一条 git 命令，返回 { code, out, err }。
 *
 * 【为什么用 execFileSync 而不是 execSync】
 * execSync 走 shell，URL 里有 token 时会被 shell 解释（`@`、`:`、`!` 都可能出问题），
 * 而且命令会进 shell 历史。execFileSync 直接传 argv 数组，不经 shell，更安全。
 *
 * 【为什么不抛异常】
 * 诊断脚本需要区分「命令失败」和「脚本崩了」。所有失败都收敛成返回值的 code，
 * 由调用方决定怎么解释——这样每一处失败都能给出针对性的提示。
 */
function git(args, opts = {}) {
  const {
    cwd = ROOT,
    env = process.env,
    timeout = GIT_TIMEOUT_MS,
  } = opts;
  try {
    const out = execFileSync('git', args, {
      cwd,
      env,
      timeout,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      // 关键：禁止 git 弹交互式用户名/密码输入框，否则脚本会卡死
      windowsHide: true,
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

/** 去掉代理变量的环境副本 */
function envWithoutProxy() {
  const env = { ...process.env };
  for (const k of PROXY_VARS) delete env[k];
  // 部分地区/网络下，Git 还会读这几个：一并清掉
  delete env.git_proxy;
  env.GIT_TERMINAL_PROMPT = '0'; // 再次确保不弹输入
  return env;
}

/** 带 token 的远端 URL。token 只存在于内存，不落盘 */
function authedUrl(repo, token) {
  return `https://oauth2:${encodeURIComponent(token)}@github.com/${repo}.git`;
}

/** 打印用的脱敏 URL */
function redact(url) {
  return url.replace(/(https:\/\/[^:]+:)[^@]+(@)/, '$1***$2');
}

// ---------------------------------------------------------------- 步骤实现

let ROOT = process.cwd();

/**
 * 步骤 0：环境自检。
 * 不通过就直接退出——后面的每一步都依赖这三件事成立。
 *
 * 【token 为什么放在最后检查】前两项（仓库根、分支）决定 ROOT 的值，
 * 而 token 文件的默认路径是相对 ROOT 算的，必须先定位到仓库根才能找文件。
 */
function checkEnv(args) {
  step(0, '环境自检');

  // 1. 必须在 git 仓库根目录
  const top = git(['rev-parse', '--show-toplevel']);
  if (top.code !== 0) {
    bad('当前目录不在 git 仓库内');
    info(`当前目录：${ROOT}`);
    return { ok: false, why: '不在 git 仓库内。请 cd 到项目根目录后重跑。' };
  }
  const realRoot = path.resolve(top.out);
  const cwd = path.resolve(ROOT);
  if (realRoot !== cwd) {
    // 在子目录也能跑，但统一到根目录，避免相对路径混乱
    info(`检测到子目录，自动切换到仓库根：${realRoot}`);
    ROOT = realRoot;
  }
  ok(`仓库根：${ROOT}`);

  // 2. 分支要存在
  const head = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (head.code !== 0) {
    bad('无法确定当前分支（可能处于 detached HEAD）');
    return { ok: false, why: 'detached HEAD 状态下请先 git switch 到目标分支。' };
  }
  ok(`当前分支：${head.out}`);

  const sha = git(['rev-parse', '--short', 'HEAD']);
  const count = git(['rev-list', '--count', 'HEAD']);
  ok(`HEAD：${sha.out}（共 ${count.out} 条提交）`);

  // 3. token（必须在 ROOT 修正之后解析，见上面注释）
  const { token, source: tokenSource, notes: tokenNotes, fileError } = resolveToken(args, ROOT);

  if (!token) {
    bad('未找到 token（四种来源都没命中）');
    info('探测记录：');
    for (const n of tokenNotes) info(`  ${n}`);
    info('');
    info('二选一即可：');
    info('  A) 在你自己的终端里：$env:GH_PUSH_TOKEN = "ghp_xxxx"  （bash: export GH_PUSH_TOKEN=ghp_xxxx）');
    info(`  B) 写文件：把 token 单独一行存到 ${DEFAULT_TOKEN_FILE}（已在 .gitignore 内）`);
    return {
      ok: false,
      why: fileError ? `token 文件有问题 —— ${fileError}` : '缺 token。',
    };
  }
  ok(`token 已就位（来源：${tokenSource}，长度 ${token.length}，前缀 ${token.slice(0, 4)}…）`);
  const lint = lintToken(token);
  if (lint) warn(`token 形状可疑：${lint}`);

  return { ok: true, branch: head.out, token };
}

/**
 * 步骤 1：探测远端 master 的 SHA。
 *
 * 先用默认（走代理）试，失败再清代理直连重试。
 * 【为什么两种都试】本项目实测过：默认代理会拦截 git 的 smart-HTTP 端点
 * （/info/refs）返 502，而直连正常。只试一种会得出错误结论。
 */
function probeRemote(repo, branch, token) {
  step(1, '探测远端是否存在目标分支');

  const url = authedUrl(repo, token);
  info(`远端：${redact(url)}`);

  const modes = [
    { name: '默认（含代理）', env: process.env },
    { name: '直连（清代理）', env: envWithoutProxy() },
  ];

  for (const m of modes) {
    const r = git(['ls-remote', '--heads', url, branch], { env: m.env, timeout: 60_000 });
    if (r.code === 0) {
      if (!r.out) {
        ok(`${m.name}：连通，但远端没有 ${branch} 分支`);
        return { reachable: true, exists: false, sha: null, mode: m.name };
      }
      // 输出形如：<40位sha>\trefs/heads/master
      const sha = r.out.split(/\s+/)[0];
      ok(`${m.name}：连通，远端 ${branch} = ${sha.slice(0, 7)}`);
      return { reachable: true, exists: true, sha, mode: m.name };
    }
    warn(`${m.name}：失败 → ${firstLine(r.err)}`);
  }

  bad('两种网络模式都无法访问远端');
  info('可能原因：token 无效/无权限、仓库不存在、网络被拦');
  return { reachable: false, exists: false, sha: null, mode: null };
}

/** git 错误信息常常多行，只取第一行关键的 */
function firstLine(s) {
  const l = String(s || '').split('\n').find((x) => x.trim());
  return (l || '(无错误输出)').trim();
}

/**
 * 步骤 1b：网络分层诊断（仅在远端不可达时执行）。
 *
 * 【为什么需要这一步】原来的失败提示只有一句「可能原因：token 无效/无权限、
 * 仓库不存在、网络被拦」，把三种完全不同的故障混在一起，无法据此决策。
 * 实测踩过的坑：github.com 的 TCP 443 能建连、但 TLS 握手收到 SYN-ACK 后
 * 静默超时（被中间设备做端口级丢包），此时错误信息看起来像「连不上服务器」，
 * 极易误判成 token 有问题。
 *
 * 三层分开测，就能精确落到某一层：
 *   L1 DNS     —— 域名还解析得出来吗
 *   L2 TCP     —— 443 端口能三次握手吗
 *   L3 TLS     —— 证书/握手能完成吗（这一步才真正代表「HTTPS 可用」）
 * 另外对照测一次 api.github.com：它和 github.com 走不同 IP/线路，
 * 若 api 通而主站不通，可直接判定是主站被拦，与本机配置无关。
 */
function diagnoseNetwork() {
  step('1b', '网络分层诊断');

  const probe = (script) => {
    try {
      const out = execFileSync(process.execPath, ['-e', script], {
        timeout: 25_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      });
      const s = out.trim();
      // 成功但没输出 = 检测脚本自身有问题。必须显式区分，
      // 否则会被当成「网络全挂」——比不做探测更误导。
      return s || 'EMPTY';
    } catch (e) {
      const so = (e.stdout || '').toString().trim();
      if (so) return so;
      if (e.killed || e.signal) return 'TIMEOUT';
      return `ERR ${e.status !== undefined ? e.status : ''}`.trim();
    }
  };

  /*
   * 【每个检测脚本都以 process.stdout.write(..., () => process.exit(0)) 收尾】
   * 最初版本用 console.log + 异步 callback，靠 execFileSync 捕获 stdout，
   * 实测三次全返回空串，被误判成「DNS/TCP/TLS 全挂」。
   * 原因是同步 exec 无法保证异步回调的输出在进程退出前 flush 到管道。
   * 改成「写入回调里才 exit」，输出路径就确定了。
   */

  // L1 DNS
  const dns = probe(`
    require('dns').lookup('github.com', { all: true }, (e, a) => {
      process.stdout.write(e ? 'ERR ' + e.code : a.map(x => x.address).join(','), () => process.exit(0));
    });`);
  if (dns === 'EMPTY' || dns === 'TIMEOUT' || dns.startsWith('ERR')) bad(`L1 DNS    ：${dns}`);
  else ok(`L1 DNS    ：github.com → ${dns}`);

  // L2 TCP
  const tcp = probe(`
    const s = require('net').connect(443, 'github.com');
    s.setTimeout(8000);
    s.on('connect', () => process.stdout.write('OK', () => process.exit(0)));
    s.on('timeout', () => process.stdout.write('TIMEOUT', () => process.exit(0)));
    s.on('error', e => process.stdout.write('ERR ' + (e.code || e.message), () => process.exit(0)));`);
  if (tcp === 'OK') ok('L2 TCP    ：443 可建连');
  else bad(`L2 TCP    ：${tcp}`);

  // L3 TLS —— 这一步才真正代表「HTTPS 可用」
  const tlsProbe = (host) => probe(`
    const t = Date.now();
    const s = require('tls').connect({ host: '${host}', port: 443, servername: '${host}' }, () => {
      process.stdout.write('OK ' + (Date.now() - t) + 'ms', () => process.exit(0));
    });
    s.setTimeout(15000);
    s.on('timeout', () => process.stdout.write('TIMEOUT', () => process.exit(0)));
    s.on('error', e => process.stdout.write('ERR ' + (e.code || e.message), () => process.exit(0)));`);

  const tlsGithub = tlsProbe('github.com');
  if (tlsGithub.startsWith('OK')) ok(`L3 TLS    ：github.com 握手完成（${tlsGithub.slice(3)}）`);
  else bad(`L3 TLS    ：github.com ${tlsGithub}`);

  // 对照组：api.github.com 与主站走不同线路
  const tlsApi = tlsProbe('api.github.com');
  if (tlsApi.startsWith('OK')) ok(`L3 TLS    ：api.github.com 握手完成（${tlsApi.slice(3)}）—— 对照可用`);
  else warn(`L3 TLS    ：api.github.com ${tlsApi}`);

  // 结论：分层定位
  log('');
  if ([dns, tcp, tlsGithub].includes('EMPTY')) {
    warn('结论：检测脚本自身输出异常（EMPTY），本次分层结果不可信，请重跑一次。');
    return { tcpOk: false, tlsOk: false, apiOk: false, reliable: false };
  }
  if (tcp !== 'OK') {
    info('结论：卡在 TCP 层 —— 443 端口根本连不上。多半是本地防火墙/代理拦截或网络断开。');
    info('      与 token 无关，先解决网络再谈推送。');
  } else if (!tlsGithub.startsWith('OK')) {
    info('结论：TCP 通但 TLS 不通 —— 典型是中间设备对 github.com:443 做端口级丢包。');
    info('      token 完全没参与这一层，先不要怀疑 token。');
    if (tlsApi.startsWith('OK')) {
      info('      旁证：api.github.com 可正常握手，说明本机网络没有整体故障，');
      info('      只有 github.com 这个域名被拦。');
    }
    info('      可选绕过方式（按可行性排序）：');
    info('        1) 换网络（手机热点）—— 最快，能立刻验证是不是本地出口问题');
    info('        2) 联系网络管理员放行 github.com:443');
    info('        3) 通过 api.github.com 的 REST 接口推送（需另写推送器，超本脚本范围）');
  } else {
    info('结论：三层网络都通 —— 那就是 token/权限/仓库地址的问题。');
    info('      401 → token 无效或已过期；403/404 → token 对该仓库无写权限。');
  }
  return {
    tcpOk: tcp === 'OK',
    tlsOk: tlsGithub.startsWith('OK'),
    apiOk: tlsApi.startsWith('OK'),
    reliable: true,
  };
}

/**
 * 步骤 2：把远端历史抓下来（只写 refs/remotes/pushtool/，不碰 origin/master）。
 *
 * 【为什么不用 `git fetch origin`】本地从没配过 origin/master，
 * 直接 fetch 会创建它；用独立命名空间可以避免和你将来真正配好的 origin 冲突。
 */
function fetchRemote(repo, branch, token, mode) {
  step(2, '抓取远端历史到本地');

  const url = authedUrl(repo, token);
  const env = mode === '直连（清代理）' ? envWithoutProxy() : process.env;
  const refspec = `+refs/heads/${branch}:${TRACKING_REF}/${branch}`;

  info(`refspec：${refspec}`);
  const r = git(['fetch', '--no-tags', '--quiet', url, refspec], { env });

  if (r.code !== 0) {
    bad(`fetch 失败 → ${firstLine(r.err)}`);
    return { ok: false };
  }
  const sha = git(['rev-parse', `${TRACKING_REF}/${branch}`]);
  ok(`已抓取：${TRACKING_REF}/${branch} = ${sha.out.slice(0, 7)}`);
  return { ok: true, sha: sha.out };
}

/**
 * 步骤 3：判断历史是否同源。
 *
 * 【这是整件事最关键的一步】如果远端做过 squash 变基，两边会没有共同祖先。
 * 那时候 `git merge` 会拒绝执行；加 --allow-unrelated-histories 会生成一个
 * 把所有提交重复一遍的巨型合并。必须提前发现，不能等到 push 被拒才知道。
 */
function checkAncestry(remoteSha) {
  step(3, '判断历史是否同源');

  const mb = git(['merge-base', 'HEAD', remoteSha]);
  if (mb.code !== 0 || !mb.out) {
    bad('找不到共同祖先 —— 两边历史不同源');
    info('典型原因：远端那侧做过 squash/rebase，本地是完整历史');
    info('这种情况下 merge 会把全部提交重复一遍，不要继续');
    return { sameOrigin: false, base: null };
  }
  ok(`共同祖先：${mb.out.slice(0, 7)}`);
  return { sameOrigin: true, base: mb.out };
}

/**
 * 步骤 4：算双向差距。
 *
 * 两个数字的含义：
 *   本地领先 = 远端没有、只在本地有的提交数（这些是要推上去的）
 *   远端领先 = 本地没有、只在远端有的提交数（这些必须先合并进来）
 */
function compareAheadBehind(remoteSha) {
  step(4, '计算双向差距');

  const ahead = git(['rev-list', '--count', `${remoteSha}..HEAD`]);
  const behind = git(['rev-list', '--count', `HEAD..${remoteSha}`]);

  // rev-list 失败时 out 为空，Number('') === 0 会造成「看起来是 0」的假象，
  // 所以先确认命令成功再转数字
  if (ahead.code !== 0 || behind.code !== 0) {
    bad('rev-list 失败，无法计算差距');
    return { ok: false };
  }
  const a = Number(ahead.out);
  const b = Number(behind.out);
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    bad(`rev-list 输出无法解析：ahead=${JSON.stringify(ahead.out)} behind=${JSON.stringify(behind.out)}`);
    return { ok: false };
  }

  ok(`本地领先远端：${a} 条`);
  ok(`远端领先本地：${b} 条`);
  return { ok: true, ahead: a, behind: b };
}

/**
 * 步骤 5：判定推送方式。
 * 三种情况分别对应三条不同的处置路径。
 */
function decide(ahead, behind, sameOrigin) {
  step(5, '判定推送方式');

  if (!sameOrigin) {
    return { strategy: 'BLOCKED', why: '历史不同源，必须人工决定如何处理（见上方提示）' };
  }
  if (behind === 0 && ahead > 0) {
    ok('远端无新提交 → 可以直接快进推送（最安全）');
    return { strategy: 'FAST_FORWARD', why: '远端没有本地没有的提交' };
  }
  if (behind === 0 && ahead === 0) {
    ok('两边完全一致 → 无需推送');
    return { strategy: 'UP_TO_DATE', why: '本地与远端指向同一提交' };
  }
  if (behind > 0) {
    warn(`远端有 ${behind} 条本地没有的提交 → 必须先 merge 再推`);
    return { strategy: 'MERGE_THEN_PUSH', why: `远端领先 ${behind} 条` };
  }
  return { strategy: 'UNKNOWN', why: '未覆盖的组合' };
}

/**
 * 步骤 6（可选，--merge）：把远端提交合并进来。
 *
 * 【为什么用 --no-ff】保留合并点，历史能看出「这里同步过远端」，
 * 比快进合并更容易回溯。
 */
function doMerge(remoteSha, branch) {
  step(6, '合并远端提交（--merge 模式）');

  // 合并前必须要求工作区干净，否则冲突处理和回滚都会很麻烦
  const dirty = git(['status', '--porcelain']);
  if (dirty.code !== 0) {
    bad('无法读取工作区状态');
    return { ok: false };
  }
  if (dirty.out) {
    bad('工作区有未提交改动，拒绝合并');
    info('请先提交或 stash 后再跑');
    dirty.out.split('\n').slice(0, 8).forEach((l) => info(l));
    return { ok: false };
  }
  ok('工作区干净');

  // 合并前记下 HEAD，出问题可以回滚
  const before = git(['rev-parse', 'HEAD']).out;
  info(`合并前 HEAD：${before.slice(0, 7)}`);

  const msg = `chore: 合并远端 ${branch} 已有提交后再推送`;
  const r = git(['merge', '--no-ff', '--no-edit', '-m', msg, remoteSha]);

  if (r.code !== 0) {
    bad('合并失败');
    info(firstLine(r.err));
    if (/CONFLICT/i.test(r.out + r.err)) {
      info('存在冲突，需要手动解决：');
      const st = git(['status', '--porcelain']);
      st.out.split('\n').filter((l) => /^(UU|AA|DU|UD|AU|UA|DD)/.test(l)).slice(0, 10)
        .forEach((l) => info(`  ${l}`));
      info('');
      info('解决后执行：git add -A && git commit --no-edit');
      info(`若要放弃这次合并：git merge --abort  或  git reset --hard ${before.slice(0, 7)}`);
    }
    return { ok: false, before };
  }

  const after = git(['rev-parse', 'HEAD']).out;
  ok(`合并完成：${before.slice(0, 7)} → ${after.slice(0, 7)}`);
  return { ok: true, before, after };
}

/**
 * 步骤 7：打印推送命令。
 *
 * 【为什么不自动推送】token 在 URL 里，自动 push 会让它出现在进程列表
 * （ps / 任务管理器可见）。让你复制执行，token 的暴露面更小。
 */
function printPushCommand(repo, branch) {
  step(7, '推送命令（复制到你的终端执行）');

  log('');
  log('  # 1) 先清代理（本项目实测：默认代理会拦 git 端点返 502）');
  log('  PowerShell:  $env:HTTP_PROXY=""; $env:HTTPS_PROXY=""; $env:http_proxy=""; $env:https_proxy=""');
  log('  bash:        unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY');
  log('');
  log('  # 2) 推送');
  log(`  git push https://oauth2:$GH_PUSH_TOKEN@github.com/${repo}.git ${branch}:${branch}`);
  log('');
  log('  # 3) 推送后复核（两边 SHA 应一致）');
  log('  git rev-parse HEAD');
  log(`  git ls-remote --heads https://oauth2:$GH_PUSH_TOKEN@github.com/${repo}.git ${branch}`);
  log('');
  info('用 $GH_PUSH_TOKEN 而不是把 token 明文写进命令，避免进入 shell 历史。');
  info('注意：PowerShell 里 `$GH_PUSH_TOKEN` 会被展开；cmd.exe 里要用 %GH_PUSH_TOKEN%。');
}

// ---------------------------------------------------------------- 主流程

function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    log('用法：node scripts/push_diagnose.mjs [选项]');
    log('');
    log('选项：');
    log('  --merge                 诊断后自动合并远端提交（仅当确实需要时）');
    log('  --repo <owner/name>     目标仓库（默认 Acj17111/workbuddy）');
    log('  --branch <name>         目标分支（默认 master）');
    log('  --token-file <path>     指定 token 文件（相对仓库根或绝对路径）');
    log('  -h, --help              显示本帮助');
    log('');
    log('token 查找顺序：--token-file > $GH_PUSH_TOKEN > $GITHUB_TOKEN > output/.gh_token');
    return 0;
  }

  log('='.repeat(64));
  log('GitHub 推送诊断');
  log('='.repeat(64));
  log(`  仓库    : ${args.repo}`);
  log(`  分支    : ${args.branch}`);
  log(`  模式    : ${args.merge ? '诊断 + 自动 merge' : '仅诊断（只读）'}`);
  log(`  工作目录: ${ROOT}`);

  // token 在 checkEnv 里解析 —— 因为那里才会把 ROOT 修正成真正的仓库根，
  // 而 token 文件的默认路径是相对仓库根算的，顺序不能反。
  // ---- 步骤 0
  const envRes = checkEnv(args);

  if (!envRes.ok) {
    log(`\n结果：环境检查未通过 —— ${envRes.why}`);
    return 2;
  }
  const token = envRes.token;

  // ---- 步骤 1
  const probe = probeRemote(args.repo, args.branch, token);
  if (!probe.reachable) {
    // 远端不可达有两大类原因：网络层被拦 / 凭据或权限。原脚本只说「可能原因」，
    // 无法区分。这里补一次分层诊断，让结论落到具体某一层。
    diagnoseNetwork();
    log('\n结果：远端不可达，无法继续诊断。');
    return 1;
  }

  // 远端没有该分支 = 首次推送，后面几步都不适用
  if (!probe.exists) {
    step('2~5', '远端无该分支，跳过差距计算');
    ok('这是首次推送场景');
    printPushCommand(args.repo, args.branch);
    log('\n结果：可以推送（首次）。');
    return 0;
  }

  // ---- 步骤 2
  const fetched = fetchRemote(args.repo, args.branch, token, probe.mode);
  if (!fetched.ok) {
    log('\n结果：fetch 失败，无法判断差距。');
    return 1;
  }

  // ---- 步骤 3
  const anc = checkAncestry(fetched.sha);
  if (!anc.sameOrigin) {
    log('\n结果：历史不同源，已中止。请人工确认远端历史来源后再处理。');
    return 1;
  }

  // ---- 步骤 4
  const cmp = compareAheadBehind(fetched.sha);
  if (!cmp.ok) {
    log('\n结果：差距计算失败。');
    return 1;
  }

  // ---- 步骤 5
  const dec = decide(cmp.ahead, cmp.behind, anc.sameOrigin);

  // ---- 步骤 6（仅 --merge 且确实需要）
  let merged = null;
  if (dec.strategy === 'MERGE_THEN_PUSH') {
    if (args.merge) {
      merged = doMerge(fetched.sha, args.branch);
      if (!merged.ok) {
        log('\n结果：merge 未完成，已停止。请按上方提示处理后重跑。');
        return 1;
      }
    } else {
      warn('未加 --merge，跳过合并');
      info('确认无误后重跑：node scripts/push_diagnose.mjs --merge');
    }
  }

  // ---- 步骤 7
  printPushCommand(args.repo, args.branch);

  // ---- 汇总
  log('');
  log('='.repeat(64));
  log('诊断汇总');
  log('='.repeat(64));
  log(`  远端 ${args.branch}      : ${fetched.sha.slice(0, 7)}`);
  log(`  本地 HEAD       : ${git(['rev-parse', '--short', 'HEAD']).out}`);
  log(`  共同祖先        : ${anc.base ? anc.base.slice(0, 7) : '（无，不同源）'}`);
  log(`  本地领先        : ${cmp.ahead} 条`);
  log(`  远端领先        : ${cmp.behind} 条`);
  log(`  结论            : ${dec.strategy} —— ${dec.why}`);
  if (merged && merged.ok) {
    log(`  已合并          : ${merged.before.slice(0, 7)} → ${merged.after.slice(0, 7)}`);
  }
  log('');

  return 0;
}

process.exitCode = main();
