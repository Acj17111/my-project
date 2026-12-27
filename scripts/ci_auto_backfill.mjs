#!/usr/bin/env node
/**
 * scripts/ci_auto_backfill.mjs · 一键「入库 + 推送 + 六步核对」
 *
 * ============ 副作用声明 ============
 * ⚠ 本脚本**会修改仓库**（git add / git commit / git push），属于会写操作：
 *   · 会把 output/post_push/ 下未跟踪的 ci-*.json 入库成独立提交并推送 origin/main
 *   · 会触发 pre-push 的 8 组检查（失败则中止，不推送）
 * 目标范围：仅 output/post_push/ci-*.json（报告入库提交）；**不碰**业务代码、文档源、云端数据、store.json
 * 还原路径：提交推送后若需撤销：`git reset --soft HEAD~1`（仅本地撤销入库提交，未推前有效）；
 *           已推送的提交需 `git revert <sha>`（改写历史另议，不在本脚本职责）。
 * 只读预演：`node scripts/ci_auto_backfill.mjs --dry-run` 只列清单、不动 git。
 *
 * ============ 这个脚本解决什么问题 ============
 * pre-push 钩子（2026-12-26 A 方案）在 8 组检查全 PASS 后会自动生成
 * output/post_push/ci-<HEAD>.json，但**只生成、不入库**（写库需显式确认）。
 * 以前入库这份报告要手工走：git add -f → git commit → git push → verify_ci_backfill。
 * 本脚本把这条链收成一条命令：扫待入库 → 预校验 → 入库 → 推送 → 六步核对 → 打印结论。
 *
 * ============ 用法 ============
 *   node scripts/ci_auto_backfill.mjs             # 入库全部待入库 ci 报告 + 推送 + 六步核对
 *   node scripts/ci_auto_backfill.mjs --dry-run   # 只列待入库清单，不动 git（预演）
 *   node scripts/ci_auto_backfill.mjs --no-verify # 入库+推送后不跑六步核对
 *   node scripts/ci_auto_backfill.mjs --json      # 机器可读输出
 *
 * ============ 行为（按顺序）============
 *   0. 非 --dry-run 时先 `git fetch origin`（失败仅 WARN，不阻断）
 *   1. 扫描 output/post_push/ 下未跟踪（??）的 ci-*.json
 *      · 0 份 → 「没有待入库报告，结束」并退出 0（不产生任何 git 写）
 *   2. 预校验（原子：任一条失败 → 整批拒绝，不做任何 git 写）
 *      · 路径必须匹配 output/post_push/ci-<7位SHA>*.json
 *      · 文件存在、且确实是「未跟踪」状态、清单内不重复
 *   3. 逐份转 CRLF（.gitattributes: *.json text eol=crlf）
 *   4. 单个 commit：`ci: 入库 <sha…> 推送后校验报告（N 份）`
 *   5. `git push origin main`；失败 → 打印 stderr 并退出 1（给出 `git reset --soft HEAD~1` 恢复命令）
 *      · 这次 push 会再次触发 pre-push 8 组检查 + 钩子自动生成段；
 *        因为入库提交只改 output/post_push/ci-*.json（自指轮），钩子会跳过生成，链条不滚
 *   6. 默认跑 `node scripts/verify_ci_backfill.mjs` 六步核对，打印「✓ 补录合规 / ✗ 有问题」
 *   7. 收尾列出当前待入库状态（应回到 0 份）
 *
 * 退出码：0 成功且核对通过；1 预校验失败 / git 失败 / 六步核对 FAIL；2 用法或环境错误
 *
 * 注：本脚本**不实现**自指判断（那是 ci_report_loop.mjs 与 pre-push 钩子的职责）；
 *     判据复用 verify_ci_backfill.mjs（以入库提交为 --commit 做六步核对）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POST_PUSH = path.join(ROOT, 'output', 'post_push');

const ARGS = process.argv.slice(2);
const DRY = ARGS.includes('--dry-run');
const JSON_OUT = ARGS.includes('--json');
const NO_VERIFY = ARGS.includes('--no-verify');
// --base <ref>：手动指定比较基线（PB_BASE 透传）：指明「被描述提交的父」。
//   默认 '' = 不启用（行为与旧版一致：扫描到啥就入库啥）。
//   有值时在入库前 re-generate：以 --base <ref> --after <HEAD> 重跑 ci_post_push_check → 报告会按指定基线刷新。
const BASE = (() => { const i = ARGS.indexOf('--base'); return i >= 0 && ARGS[i+1] && !ARGS[i+1].startsWith('--') ? ARGS[i+1] : ''; })();
const CI_REPORT_RE = /^output\/post_push\/ci-[0-9a-f]{7}.*\.json$/;
// 规范报告名：ci-<sha>.json（不含 .<时间戳> 后缀）；带时间戳的是 pick() 的另存产物，不入库。
const CANON_REPORT_RE = /^output\/post_push\/ci-[0-9a-f]+.*\.json$/;
const isCanonReport = (f) => CANON_REPORT_RE.test(f) && !/\.[0-9]{8}-[0-9]{6}\.json$/.test(f);
// 时间戳副本：ci-<sha>.<YYYYMMDD-HHMMSS>.json（pick() 另存的产物；不入库，入库后清理）
const isStampReport = (f) => /\.\d{8}-\d{6}\.json$/.test(f);

const log = [];
const say = (s) => { log.push(s); if (!JSON_OUT) console.log(s); };

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...opts });
  return { code: r.status === null ? 1 : r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

// push 重试（2026-12-26）：网络抖动（exit 128 / timed out / Connection reset）→ 自动重试。
// 钩子/门禁拦截（pre-push exit 1，stderr 含「阻断」「FAIL」等）不重试——重试无意义。
function pushWithRetry(args, { retries = 3, waitMs = 2000 } = {}) {
  let last = null;
  for (let i = 0; i <= retries; i++) {
    if (i) { say(`[WARN] git push 网络失败（退出码 ${last ? last.code : '?'}），${waitMs / 1000}s 后第 ${i}/${retries} 次重试……`); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs); }
    last = sh('git', ['push', ...args], { timeout: 180000 });
    if (last.code === 0) return last;
    const msg = (last.err || '') + (last.out || '');
    // 只看 stderr 网络关键词；仅凭 exit 128 不判网络（权限/remote rejected 也会 128）
    const network = /timed out|Connection reset|Could not resolve host|Connection refused|unable to connect|remote end hung up|early EOF|RPC failed/i.test(msg);
    if (!network) return last; // 钩子/门禁拦截 → 不重试
  }
  return last;
}

function toCrlf(file) {
  const b = fs.readFileSync(file);
  const n = b.toString('utf8').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  if (n === b.toString('utf8')) return false;
  fs.writeFileSync(file, n, 'utf8');
  return true;
}

function out(obj) {
  if (JSON_OUT) console.log(JSON.stringify(obj, null, 1));
}

function main() {
  if (!fs.existsSync(POST_PUSH)) {
    console.error(`[ERR] 目录不存在：${POST_PUSH}`);
    process.exit(2);
  }

  // 0) 非 dry-run 先 fetch（六步核对第 ⑥ 项依赖 origin/main 为最新）
  if (!DRY) {
    const f = sh('git', ['fetch', 'origin'], { timeout: 60000 });
    if (f.code !== 0) say('[WARN] git fetch origin 未成功（可能离线）：' + (f.err || f.out || '').slice(0, 200));
    else say('✓ 已 git fetch origin（origin/main 为最新）');
  }

  // 1) 扫描待入库报告（只认未跟踪 ?? 状态）
  const st = sh('git', ['status', '--porcelain', '--', 'output/post_push']);
  const pending = st.out
    .split(/\r?\n/)
    .filter((l) => l.startsWith('?? '))
    .map((l) => l.slice(3).trim())
    .filter((f) => CI_REPORT_RE.test(f) && isCanonReport(f))
    .sort();

  say(`待入库报告（${pending.length} 份）：`);
  for (const f of pending) say(`  - ${f}`);

  if (!pending.length) {
    say('没有待入库报告，结束。');
    out({ ok: true, pending: 0, mode: 'auto', dryRun: DRY });
    process.exit(0);
  }

  // 2) 预校验（原子：任一条失败 → 整批拒绝，不做任何 git 写）
  const failed = [];
  const seen = new Set();
  for (const f of pending) {
    if (seen.has(f)) { failed.push({ report: f, reason: '重复（同一文件出现多次）' }); continue; }
    seen.add(f);
    if (!CI_REPORT_RE.test(f)) { failed.push({ report: f, reason: '路径非法' }); continue; }
    if (!fs.existsSync(path.join(ROOT, f))) { failed.push({ report: f, reason: '文件不存在' }); continue; }
  }
  if (failed.length) {
    say('结论：✗ 预校验未通过 → 整批未入库（不做任何 git 写）');
    for (const x of failed) say(`  ✗ ${x.report}  ${x.reason}`);
    out({ ok: false, mode: 'auto', dryRun: DRY, pending: pending.length, failed });
    process.exit(1);
  }

  if (DRY) {
    say('--dry-run：不动 git。');
    out({ ok: true, mode: 'auto', dryRun: true, pending });
    process.exit(0);
  }

  // 2.5) --base <ref>：按指定基线重生成报告（PB_BASE 透传）
  //      用 ci_post_push_check --base <ref> --after <HEAD> 重生成 output/post_push/ci-<HEAD>.json
  //      （报告名仍取 after=HEAD，只换 before 基线；pushstate/files 判据不受影响）。
  //      不带 --base 时不做任何动作，与旧版行为一致。
  if (BASE) {
    const headSha = sh('git', ['rev-parse', '--short', 'HEAD']).out;
    const chk = sh('node', ['scripts/ci_post_push_check.mjs', '--base', BASE, '--after', headSha, '--force-replace'], { timeout: 240000 });
    say('✓ 已按 --base ' + BASE + ' --after ' + headSha + ' 重生成 ci-' + headSha + '.json');
    if (chk.code !== 0) say('[WARN] 重生成校验退出码 ' + chk.code + '（继续入库）');
  }

  // 3) 转 CRLF（eol 组会检查本次改动的文本文件）
  for (const f of pending) toCrlf(path.join(ROOT, f));

  // 4) add -f + 单 commit
  const add = sh('git', ['add', '-f', '--', ...pending]);
  if (add.code !== 0) {
    console.error('[ERR] git add 失败：', add.err);
    process.exit(1);
  }
  const short = pending.map((f) => (f.match(/ci-([0-9a-f]{7})/) || [])[1]).filter(Boolean);
  const msg = `ci: 入库 ${short.join('、')} 推送后校验报告（${pending.length} 份）`;
  const commit = sh('git', ['commit', '-m', msg]);
  if (commit.code !== 0) {
    console.error('[ERR] git commit 失败：', commit.err);
    process.exit(1);
  }
  say(commit.out.split(/\r?\n/)[0]);
  const commitSha = sh('git', ['rev-parse', '--short', 'HEAD']).out;

  // 5) push（会触发 pre-push 8 组 + 钩子自指判断：入库提交只改 ci-*.json → 跳过自动生成）
  const push = pushWithRetry(['origin', 'main']);
  if (push.code !== 0) {
    console.error('[ERR] git push 失败：\n' + push.err);
    console.error('恢复：git reset --soft HEAD~1（撤销本地入库提交，未推送前有效）');
    process.exit(1);
  }
  const pushed = push.out.split(/\r?\n/).filter((l) => l.includes('->')).join(' | ');
  say('✓ push: ' + (pushed || '(ok)'));
  // 钩子输出里若出现「自指轮」说明链条已停（预期）
  if (push.out.includes('自指轮')) say('✓ 钩子判定自指轮 → 未再生成下一份报告（链条停）');

  // 6) 六步核对（复用 verify_ci_backfill.mjs；判据只此一套）
  let verifyOk = null;
  if (!NO_VERIFY) {
    const v = sh('node', ['scripts/verify_ci_backfill.mjs', '--commit', commitSha], { timeout: 120000 });
    // 把核对输出原样打印（它是人类可读的，含每步 ✓/✗）
    if (v.out) console.log(v.out);
    verifyOk = v.code === 0;
    if (!verifyOk) {
      console.error('\n[ERR] 六步核对未通过（verify_ci_backfill 退出码 ' + v.code + '）');
    }
  }

  // 7) 收尾
  // 7.5) 清理同 sha 的时间戳副本（未跟踪的 ci-<sha>.<stamp>.json）
  //      规范名报告已入库；时间戳副本只是「工作区状态」不同的重复件，留着会长期占一行 ??。
  //      只删「同 sha 前缀 + 未跟踪 + 磁盘存在」的；已跟踪的绝不删。
  const cleaned = [];
  for (const f of pending) {
    const m = f.match(/ci-([0-9a-f]{7,40})\.json$/);
    if (!m) continue;
    const prefix = `output/post_push/ci-${m[1]}.`;
    let entries = [];
    try { entries = fs.readdirSync(POST_PUSH); } catch { /* 目录不可读则跳过 */ }
    for (const g of entries) {
      const rel = `output/post_push/${g}`;
      if (rel === f || !isStampReport(rel) || !rel.startsWith(prefix)) continue;
      const tracked = sh('git', ['ls-files', '--error-unmatch', '--', rel]).code === 0;
      if (!tracked) { fs.rmSync(path.join(ROOT, rel), { force: true }); cleaned.push(rel); }
    }
  }
  if (cleaned.length) say('✓ 已清理时间戳副本：' + cleaned.join('、'));

  const after = sh('git', ['status', '--porcelain', '--', 'output/post_push']).out;
  const afterCanon = after
    ? after.split(/\r?\n/).filter((l) => {
        const p = l.slice(3).trim();
        return isCanonReport(p);
      }).map((l) => '  ' + l).join('\n')
    : '';
  say('\n批处理完成。当前待入库：');
  say(afterCanon || '  （无）');

  const ok = verifyOk !== false;
  out({ ok, mode: 'auto', committed: commitSha, pushed: true, pending: pending.length, verify: verifyOk, cleaned });
  process.exit(ok ? 0 : 1);
}

main();
