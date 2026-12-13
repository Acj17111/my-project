#!/usr/bin/env node
/**
 * scripts/post_push_check.mjs · 推送后自检
 *
 * ============ 副作用声明 ============
 * 本脚本**只读**：不写云端、不改代码、不提交、不推送。
 * 唯一写入是自检报告文件（默认 output/post_push/），可用 --no-report 关闭。
 * 不启动常驻服务，不占用 4174 端口。
 *
 * ============ 为什么需要 ============
 * 项目已有一套成熟检查器（verify_all / selftest / check:* 共 40+ 条命令），
 * 但它们是「手动想起来才跑」。推送后最该验的四件事恰恰最容易漏：
 *   ① 推上去的到底是不是本地最新（推错 commit / 漏推）
 *   ② 代码规范有没有在新改动上破功
 *   ③ 依赖有没有飘（云端 SDK 版本必须锁死）
 *   ④ 测试有没有因为最新改动变红
 * 本脚本把这几件事串成一次运行，并在失败时给出**可直接执行**的修法。
 *
 * ============ 与 verify_all 的分工（重要，避免重复造轮子） ============
 *   verify_all      业务与权限体系的深度体检（19+ 项，1-2 分钟）
 *   post_push_check 推送这一动作的**验收**（4 组，约 8 秒；--full 含测试约 5 分钟）
 * 两者不重叠：前者问「系统对不对」，后者问「这次推送成不成立」。
 *
 * ============ 用法 ============
 *   node scripts/post_push_check.mjs                  # 标准（跳过慢测试，约 8s）
 *   node scripts/post_push_check.mjs --full           # 全量（含 1041 项测试，约 5min）
 *   node scripts/post_push_check.mjs --offline        # 断网可跑（跳过远端一致性）
 *   node scripts/post_push_check.mjs --json           # 机器可读输出
 *   node scripts/post_push_check.mjs --no-report      # 不落盘报告
 *   node scripts/post_push_check.mjs --quiet          # 只输出结论
 *
 * ============ 退出码 ============
 *   0  全部通过
 *   1  有失败项（阻断）
 *   2  参数错误 / 环境不可用（连 git 都没有）
 *
 * ============ 挂到 pre-push hook（可选） ============
 *   见文件末尾「如何自动运行」注释。
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------- 参数 ----------
const ARGS = process.argv.slice(2);
const has = (f) => ARGS.includes(f);
const val = (f, d) => {
  const i = ARGS.indexOf(f);
  if (i < 0) return d;
  const v = ARGS[i + 1];
  if (!v || v.startsWith('--')) die(2, `${f} 后需要跟一个值`);
  return v;
};

const FULL = has('--full');
const OFFLINE = has('--offline');
const JSON_OUT = has('--json');
const NO_REPORT = has('--no-report');
const QUIET = has('--quiet');

// 未知参数直接报错，不静默忽略（静默忽略比报错更危险）
const KNOWN = new Set(['--full', '--offline', '--json', '--no-report', '--quiet', '--timeout']);
let skipNext = false;
for (const a of ARGS) {
  if (skipNext) { skipNext = false; continue; }
  if (a === '--timeout') { skipNext = true; continue; }
  if (!KNOWN.has(a)) die(2, `未知参数：${a}\n       用 --help 查看可用参数`);
}
if (has('--help') || has('-h')) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('* ============ 用法')[0].split('/**')[1]);
  process.exit(0);
}

const TIMEOUT_SEC = Number(val('--timeout', '600'));

// ---------- 输出 ----------
const results = [];
let currentGroup = '';

function die(code, msg) {
  console.error(`\n[FAIL] ${msg}\n`);
  process.exit(code);
}

function group(title) {
  currentGroup = title;
  if (!QUIET && !JSON_OUT) {
    console.log('');
    console.log(`── ${title} ${'─'.repeat(Math.max(0, 58 - title.length * 2))}`);
  }
}

/**
 * 记录一条检查结果
 * @param {'PASS'|'FAIL'|'SKIP'} level
 */
function record(name, level, detail, fix = '') {
  results.push({ group: currentGroup, name, level, detail, fix });
  if (JSON_OUT || QUIET) return;
  const icon = level === 'PASS' ? '✓' : level === 'FAIL' ? '✗' : '⊘';
  const pad = '  ' + icon + ' ' + name;
  console.log(`${pad}${' '.repeat(Math.max(2, 34 - [...name].length * 2))}${detail}`);
  if (level === 'FAIL' && fix) {
    for (const line of fix.split('\n')) console.log(`      ${line}`);
  }
}

/** 跑一条命令，不抛异常 */
async function run(cmd, args, opts = {}) {
  // Windows 两连坑（都实测踩过）：
  //   ① execFile('npm') → ENOENT：npm 是 npm.cmd 不是 .exe
  //   ② execFile('npm.cmd') 直接调 → EINVAL：Node 从 v18.20/20.12 起
  //      禁止在无 shell 时执行 .cmd/.bat（CVE-2024-27980 修复的副作用）
  // 正解：.cmd 必须配 shell:true，且参数要自行加引号防注入。
  const isWinCmd = process.platform === 'win32' && cmd === 'npm';
  const exe = isWinCmd ? 'npm.cmd' : cmd;
  const quote = (s) => (/[\s"&|<>^]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : s);
  const finalArgs = isWinCmd ? args.map(quote) : args;
  try {
    const r = await execFileAsync(exe, finalArgs, {
      shell: isWinCmd,
      cwd: ROOT,
      timeout: (opts.timeoutSec ?? TIMEOUT_SEC) * 1000,
      maxBuffer: 128 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, ...(opts.env || {}) },
    });
    return { code: 0, out: String(r.stdout || ''), err: String(r.stderr || '') };
  } catch (e) {
    return {
      code: e.code ?? (e.killed ? 124 : 1),
      out: String(e.stdout || ''),
      err: String(e.stderr || e.message || ''),
      timeout: Boolean(e.killed),
    };
  }
}

// ============================================================================
// 第一组：推送状态（本次推送到底成不成立）
// ============================================================================
async function checkPushState() {
  group('一 · 推送状态');

  // 1.1 当前分支
  const br = await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { timeoutSec: 15 });
  const branch = br.out.trim() || '(unknown)';
  if (br.code === 0) record('当前分支', 'PASS', branch);
  else record('当前分支', 'FAIL', '无法读取', 'git rev-parse --abbrev-ref HEAD');

  // 1.2 本地 HEAD
  const head = await run('git', ['rev-parse', 'HEAD'], { timeoutSec: 15 });
  const localSha = head.out.trim();
  if (head.code !== 0) {
    record('本地 HEAD', 'FAIL', '读取失败', 'git rev-parse HEAD');
    return {};
  }
  record('本地 HEAD', 'PASS', localSha.slice(0, 7));

  // 1.3 提交总数
  const cnt = await run('git', ['rev-list', '--count', 'HEAD'], { timeoutSec: 30 });
  const total = cnt.out.trim();
  if (cnt.code === 0) record('提交总数', 'PASS', `${total} 条`);
  else record('提交总数', 'FAIL', '读取失败', 'git rev-list --count HEAD');

  // 1.4 远端是否已收下这个 commit（断网时跳过）
  if (OFFLINE) {
    record('远端一致性', 'SKIP', '--offline 跳过');
  } else {
    const rurl = await run('git', ['config', '--get', 'remote.origin.url'], { timeoutSec: 15 });
    const remoteUrl = rurl.out.trim();
    if (rurl.code !== 0 || !remoteUrl) {
      record('远端一致性', 'FAIL', '未配置 origin', 'git remote add origin <url>');
    } else {
      const ls = await run('git', ['ls-remote', '--heads', 'origin', branch], { timeoutSec: 60 });
      if (ls.code !== 0) {
        // 无凭据 / 私有库无权限 → 环境问题，不是代码问题，记 SKIP
        const why = /could not read Username|Authentication failed|Permission/i.test(ls.err + ls.out)
          ? '无凭据/无权限'
          : /Repository not found/i.test(ls.err + ls.out)
            ? '远端仓库不可达'
            : (ls.timeout ? '超时' : '连接失败');
        record('远端一致性', 'SKIP', `${why}（本机无法访问远端）`);
      } else {
        const line = ls.out.split('\n').map((s) => s.trim()).filter(Boolean)[0];
        const remoteSha = line ? line.split(/\s+/)[0] : null;
        if (!remoteSha) {
          record('远端一致性', 'FAIL', `远端无 ${branch} 分支`,
            `远端还没有这个分支 → 执行：git push -u origin ${branch}`);
        } else if (remoteSha === localSha) {
          record('远端一致性', 'PASS', `远端 = 本地 = ${localSha.slice(0, 7)}`);
        } else {
          record('远端一致性', 'FAIL', `远端 ${remoteSha.slice(0, 7)} ≠ 本地 ${localSha.slice(0, 7)}`,
            `远端不是最新 → 执行：git push origin ${branch}\n` +
            `若远端有你不认识的提交 → 先 git fetch 看清楚，不要直接 --force`);
        }
      }
    }
  }

  // 1.5 工作区是否干净（脏不影响推送，但要提示）
  const st = await run('git', ['status', '--porcelain'], { timeoutSec: 30 });
  const dirty = st.out.split('\n').filter(Boolean);
  if (dirty.length === 0) {
    record('工作区', 'PASS', '干净');
  } else {
    // 非阻断：未提交改动是过程状态，不是缺陷
    record('工作区', 'SKIP', `${dirty.length} 个未提交改动（不影响已推内容）`);
  }

  return { branch, localSha, total, remoteUrl: (await run('git', ['config', '--get', 'remote.origin.url'], { timeoutSec: 10 })).out.trim() };
}

// ============================================================================
// 第二组：代码规范（这次改动有没有破功）
// ============================================================================
async function checkConventions() {
  group('二 · 代码规范');

  // 2.1 行尾约定
  const eol = await run('node', ['scripts/check_eol_convention.mjs'], { timeoutSec: 180 });
  if (eol.code === 0) {
    const m = eol.out.match(/文本（参与校验）\s+(\d+)\s+个/);
    record('行尾约定', 'PASS', m ? `${m[1]} 个文本文件全部符合` : '全部符合');
  } else if (/ENOENT|Cannot find module/i.test(eol.err)) {
    record('行尾约定', 'SKIP', '脚本缺失');
  } else {
    const bad = (eol.out.match(/\[EOL_MISMATCH\][^\n]*\n([^\n]*)/g) || []).length;
    record('行尾约定', 'FAIL', `${bad} 处不符合 .gitattributes`,
      '修法：git add --renormalize <文件> 后重新检出\n' +
      '若仍不符，检查 .gitattributes 是否有后置规则覆盖');
  }

  // 2.2 同名定义一致性（角色名单 / 常量分叉）
  const defs = await run('node', ['scripts/check_same_defs_20261207.mjs'], { timeoutSec: 180 });
  if (defs.code === 0) {
    const warn = (defs.out.match(/WARN/g) || []).length;
    record('定义一致性', 'PASS', warn ? `${warn} 处 WARN（不阻断）` : '无分叉');
  } else if (/ENOENT|Cannot find module/i.test(defs.err)) {
    record('定义一致性', 'SKIP', '脚本缺失');
  } else {
    record('定义一致性', 'FAIL', '存在内容分叉',
      '看输出里的「内容分叉」行，把两处常量统一到单一真源');
  }

  // 2.3 v2 接口存在性（前端声明 vs 后端路由）
  const v2 = await run('node', ['scripts/check_v2_api_20261207.mjs'], { timeoutSec: 180 });
  if (v2.code === 0) {
    const m = v2.out.match(/全部匹配（(\d+) \/ (\d+)）/);
    record('v2 接口', 'PASS', m ? `${m[1]}/${m[2]} 匹配` : '全部匹配');
  } else if (/ENOENT|Cannot find module/i.test(v2.err)) {
    record('v2 接口', 'SKIP', '脚本缺失');
  } else {
    record('v2 接口', 'FAIL', '前端声明了后端不存在的接口',
      '看输出里的「未匹配」路径，补后端路由或删前端声明');
  }

  // 2.4 注释与实现一致性
  const cm = await run('node', ['scripts/check_comment_api_20261207.mjs'], { timeoutSec: 180 });
  if (cm.code === 0) {
    const m = cm.out.match(/全部一致（(\d+) \/ (\d+)）/);
    record('注释一致性', 'PASS', m ? `${m[1]}/${m[2]} 一致` : '全部一致');
  } else if (/ENOENT|Cannot find module/i.test(cm.err)) {
    record('注释一致性', 'SKIP', '脚本缺失');
  } else {
    record('注释一致性', 'FAIL', '注释里的接口路径与实际不符',
      '看输出列出的差异行，修正注释或代码');
  }
}

// ============================================================================
// 第三组：依赖与安全
// ============================================================================
async function checkDeps() {
  group('三 · 依赖与安全');

  // 3.1 依赖版本锁定（云端 SDK 必须锁精确版本）
  const depArgs = OFFLINE ? ['scripts/check_deps_version.mjs', '--offline'] : ['scripts/check_deps_version.mjs'];
  const dep = await run('node', depArgs, { timeoutSec: 120 });
  if (dep.code === 0) {
    const m = dep.out.match(/结论：([^\n]*)/);
    record('依赖版本', 'PASS', m ? m[1].trim().slice(0, 40) : '健康');
  } else if (/ENOENT|Cannot find module/i.test(dep.err)) {
    record('依赖版本', 'SKIP', '脚本缺失');
  } else {
    // 区分「依赖真有问题」与「网络导致查不到 dist-tags」
    const netFail = /ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|fetch failed/i.test(dep.err + dep.out);
    if (netFail && !OFFLINE) {
      record('依赖版本', 'SKIP', '网络不可达（加 --offline 可本地比对）');
    } else {
      record('依赖版本', 'FAIL', '声明/lock/实装 三者不一致或落后 latest',
        '看输出里的「项目声明 / lock / 实装 / dist-tags」四行\n' +
        '修法：npm install <pkg>@<目标版本>，并同步 package.json 的精确版本');
    }
  }

  // 3.2 依赖包本身的安全漏洞
  const audit = await run('npm', ['audit', '--audit-level=high', '--omit=dev'], { timeoutSec: 120 });
  // 实测输出形如 "found 0 vulnerabilities"（复数形式可能因版本而异，两种都匹配）
  const auditM = (audit.out + audit.err).match(/found (\d+) vulnerabilit(?:y|ies)/);
  if (/ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|ECONNRESET/i.test(audit.out + audit.err)) {
    record('依赖漏洞', 'SKIP', '网络不可达，无法查 npm 漏洞库');
  } else if (auditM) {
    const n = Number(auditM[1]);
    if (n === 0) {
      record('依赖漏洞', 'PASS', '0 漏洞');
    } else if (audit.code === 0) {
      // exit 0 但有数量 = 均低于 --audit-level=high 阈值
      record('依赖漏洞', 'PASS', `${n} 个（均低于 high 阈值）`);
    } else {
      record('依赖漏洞', 'FAIL', `${n} 个高危漏洞`,
        '先看完整报告：npm audit --omit=dev\n' +
        '修法：npm audit fix（不要盲跑 --force，会升大版本）');
    }
  } else {
    record('依赖漏洞', 'SKIP', `输出无法解析（exit=${audit.code}）`);
  }

  // 3.3 脚本副作用合规（有写操作的脚本必须声明还原路径）
  const se = await run('node', ['scripts/check_script_sideeffects_20261210.mjs'], { timeoutSec: 180 });
  if (se.code === 0) {
    const m = se.out.match(/脚本 (\d+) \/ 有副作用 (\d+) \/ 合规 (\d+)/);
    record('脚本副作用声明', 'PASS', m ? `${m[2]} 个有副作用，${m[3]} 个合规` : '合规');
  } else if (/ENOENT|Cannot find module/i.test(se.err)) {
    record('脚本副作用声明', 'SKIP', '检查器缺失');
  } else {
    record('脚本副作用声明', 'FAIL', '有脚本写入了但没声明副作用/还原路径',
      '看输出里「缺失警示 / 缺失还原说明 / 缺失目标范围」的条目\n' +
      '在文件头注释里补「副作用声明」与「还原路径」两段');
  }
}

// ============================================================================
// 第四组：测试
// ============================================================================
async function checkTests() {
  group('四 · 测试');

  if (!FULL) {
    record('全量测试', 'SKIP', '--full 才跑（约 5 分钟）');
    return;
  }

  const t0 = Date.now();
  const t = await run('npm', ['test'], { timeoutSec: 1200 });
  const sec = ((Date.now() - t0) / 1000).toFixed(0);

  // node --test 的 TAP 汇总
  const pass = t.out.match(/^# pass (\d+)/m);
  const fail = t.out.match(/^# fail (\d+)/m);
  const skip = t.out.match(/^# skipped (\d+)/m);
  const totalM = t.out.match(/^# tests (\d+)/m);

  if (t.code === 0) {
    record('全量测试', 'PASS',
      `${totalM ? totalM[1] : '?'} 项：通过 ${pass ? pass[1] : '?'} / 跳过 ${skip ? skip[1] : '0'}（${sec}s）`);
  } else if (t.timeout) {
    record('全量测试', 'FAIL', `${sec}s 超时未完成`,
      `加大超时：node scripts/post_push_check.mjs --full --timeout 1800`);
  } else {
    const failN = fail ? fail[1] : '?';
    // 抓出失败的用例名，最多 5 条
    const names = [...t.out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]).slice(0, 5);
    record('全量测试', 'FAIL', `${failN} 项失败（共 ${sec}s）`,
      (names.length ? '失败用例：\n' + names.map((n) => '  · ' + n).join('\n') + '\n' : '') +
      '定位：npm test 2>&1 | grep "^not ok"');
  }
}

// ============================================================================
// 主流程
// ============================================================================
async function main() {
  const t0 = Date.now();

  if (!JSON_OUT && !QUIET) {
    console.log('');
    console.log('='.repeat(66));
    console.log('推送后自检 · post_push_check');
    console.log('='.repeat(66));
    console.log(`目录     : ${ROOT}`);
    console.log(`模式     : ${FULL ? '全量（含测试）' : '标准（跳过测试）'}${OFFLINE ? ' · 离线' : ''}`);
    console.log(`超时     : ${TIMEOUT_SEC}s`);
  }

  // 前置：git 可用
  const gv = await run('git', ['--version'], { timeoutSec: 15 });
  if (gv.code !== 0) die(2, '未找到 git 命令');
  const inside = await run('git', ['rev-parse', '--is-inside-work-tree'], { timeoutSec: 15 });
  if (inside.out.trim() !== 'true') die(2, `${ROOT} 不是 git 工作区`);

  const meta = await checkPushState();
  await checkConventions();
  await checkDeps();
  await checkTests();

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  const passN = results.filter((r) => r.level === 'PASS').length;
  const failN = results.filter((r) => r.level === 'FAIL').length;
  const skipN = results.filter((r) => r.level === 'SKIP').length;

  // 失败项汇总 + 上报
  const failures = results.filter((r) => r.level === 'FAIL');

  if (JSON_OUT) {
    console.log(JSON.stringify({
      ok: failN === 0,
      elapsedSec: Number(elapsed),
      summary: { pass: passN, fail: failN, skip: skipN, total: results.length },
      meta,
      results,
    }, null, 2));
  } else {
    console.log('');
    console.log('='.repeat(66));
    console.log(`结论：${failN === 0 ? '✓ 通过' : `✗ ${failN} 项失败`}`);
    console.log(`  通过 ${passN} / 失败 ${failN} / 跳过 ${skipN}   耗时 ${elapsed}s`);
    console.log('='.repeat(66));

    if (failures.length) {
      console.log('');
      console.log('需要处理的问题：');
      console.log('');
      failures.forEach((f, i) => {
        console.log(`${i + 1}. [${f.group}] ${f.name} —— ${f.detail}`);
        if (f.fix) {
          for (const line of f.fix.split('\n')) console.log(`   ${line}`);
        }
        console.log('');
      });
      console.log('修完后重跑本脚本确认。');
    } else {
      console.log('');
      console.log('推送状态、代码规范、依赖与安全全部正常。');
      if (!FULL) console.log('（测试未跑，需要时加 --full）');
    }
    console.log('');
  }

  // 落盘报告
  if (!NO_REPORT && !JSON_OUT) {
    try {
      const dir = path.join(ROOT, 'output', 'post_push');
      fs.mkdirSync(dir, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const file = path.join(dir, `check-${ts}.json`);
      fs.writeFileSync(file, JSON.stringify({
        ok: failN === 0, elapsedSec: Number(elapsed), meta,
        summary: { pass: passN, fail: failN, skip: skipN }, results,
      }, null, 2), 'utf8');
      if (!QUIET) console.log(`报告已保存：${path.relative(ROOT, file)}`);
    } catch { /* 报告写失败不影响结论 */ }
  }

  process.exit(failN === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('\n[FAIL] 脚本异常：', e && e.stack ? e.stack : e);
  process.exit(2);
});

/* ============================================================================
 * 如何自动运行（三种方式，按侵入性从低到高）
 *
 * ── 方式 1：git pre-push hook（推送前跑，拦得住） ────────────────────────
 * 优点：推送失败会中止，问题代码上不去。
 * 缺点：会拖慢推送（标准模式约 8 秒）。
 *
 * 在 .git/hooks/pre-push 末尾追加（注意：该文件已有文档合并检查，别覆盖）：
 *
 *   # --- post_push_check（追加） ---
 *   if [ "$SKIP_POST_PUSH_CHECK" != "1" ]; then
 *     echo ""
 *     echo "──── 推送前自检 ────"
 *     node scripts/post_push_check.mjs --quiet || {
 *       echo ""
 *       echo "✗ 自检未通过，已阻止推送。"
 *       echo "  看详情：node scripts/post_push_check.mjs"
 *       echo "  临时跳过：SKIP_POST_PUSH_CHECK=1 git push"
 *       exit 1
 *     }
 *   fi
 *   # --- post_push_check end ---
 *
 * ── 方式 2：git alias（推送后手动一条命令跑） ──────────────────────────
 *   git config --global alias.pscheck "!node scripts/post_push_check.mjs"
 *   然后：git pscheck
 *
 * ── 方式 3：真·推送后自动跑（需 post-push hook，git 原生不支持） ────────
 * git 没有 post-push 钩子。真正的「推送后」要用包装脚本，例如在
 * package.json 加：
 *   "push:checked": "git push && node scripts/post_push_check.mjs"
 * 或者用 husky 的 post-push 插件。
 *
 * 三种方式的选择建议：
 *   · 个人开发 → 方式 2（不干扰，想起来跑）
 *   · 团队协作 → 方式 1（拦得住，保证门禁）
 *   · CI 流水线 → 直接调 node scripts/post_push_check.mjs --full --json
 * ========================================================================== */
