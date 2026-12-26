#!/usr/bin/env node
/**
 * scripts/ci_report_loop.mjs · 报告链批处理（入库全部待处理报告 → 提交 → 推送 → 自动生成下一份）
 *
 * 用法：
 *   node scripts/ci_report_loop.mjs              # 一次性入库全部待处理报告，并自动生成下一份（默认续链）
 *   node scripts/ci_report_loop.mjs --no-check   # 只入库+推送，不生成下一份报告（停链收尾）
 *   node scripts/ci_report_loop.mjs --requests f # 批量入库：按请求列表文件（JSON）逐条校验→原子入库
 *   node scripts/ci_report_loop.mjs --dry-run    # 只列出将入库的报告，不动 git
 *   node scripts/ci_report_loop.mjs --max N      # 本次最多入库 N 份（默认不限）
 *   node scripts/ci_report_loop.mjs --json       # 机器可读输出（合并自 backfill_auto）
 *
 * --requests 请求文件格式（两种均可，可多个 --requests 合并去重）：
 *   1) ["output/post_push/ci-aaa.json", "output/post_push/ci-bbb.json"]
 *   2) { "requests": [ {"report":"output/post_push/ci-aaa.json"}, … ] }
 * 原子性策略：先逐条预校验（路径合法 / 存在 / 未跟踪 ?? / 不重复）；任一条失败 → 整批拒绝
 *   （不做任何 git 写），逐条给出失败原因；全部通过才 toCrlf → 一次 git add -f → 单 commit
 *   → 单 push。push 失败时打印 [ERR] 并 exit 1，给出恢复命令（git reset --soft HEAD~1）。
 *
 * 注：默认行为是「入库 + 推送 → 自动生成下一份报告」（续链）；要入库即停链时加 `--no-check`。
 *
 * 行为：
 *   0. 补录前先 `git fetch origin`（硬要求 #3；失败仅 WARN 不阻断）
 *   1. 扫描 output/post_push/ 下未跟踪（git status ??）的 ci-*.json，**一次性**全部
 *   2. 单个 commit（"ci: 入库 <sha…> 推送后校验报告（N 份）"）→ git push origin main
 *   3. 【默认续链】推送成功后自动执行
 *      node scripts/ci_post_push_check.mjs --base <S>^ --after <S> 生成下一份报告
 *      （要停链时加 `--no-check` 跳过这一步）
 *      （<S> = 刚推送的提交；--base 取被补录提交的父，不是上一个 ci: 补录提交——
 *      这样 report.files 只含 S 自身改动，verify_ci_backfill ③ 才会一致）
 *      ci-<新HEAD>.json（转 CRLF）。新报告留给**下一次**批处理，不单开链条；
 *      循环不会自我生出无限提交，只有你再次运行本脚本才会入库它。
 *   4. 报告全部转为 CRLF（.gitattributes: *.json text eol=crlf）
 *
 * 合并自 backfill_auto_20261225.mjs（2026-12-25）：
 *   · `git add -f` —— output/ 被 .gitignore 忽略，不带 -f 可能 add 失败
 *   · `--json` —— 机器可读输出（{ok, pending, committed, message, ...}）
 *
 * 退出码：0 成功；1 有步骤失败（会打印失败环节）；2 用法/环境错误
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
const CHECK = !ARGS.includes('--no-check'); // 默认自动生成下一份报告；--no-check 停链
const val = (f, d) => {
  const i = ARGS.indexOf(f);
  return i >= 0 && ARGS[i + 1] && !ARGS[i + 1].startsWith('--') ? ARGS[i + 1] : d;
};
const MAX = Number(val('--max', '0')) || 0;
// --requests f（可多次出现）：批量入库的请求列表文件（JSON）。
const REQ_FILES = [];
for (let i = 0; i < ARGS.length; i++) {
  if (ARGS[i] === '--requests' && ARGS[i + 1] && !ARGS[i + 1].startsWith('--')) REQ_FILES.push(ARGS[i + 1]);
}
const CI_REPORT_RE = /^output\/post_push\/ci-[0-9a-f]{7}.*\.json$/;

const log = [];
const say = (s) => { log.push(s); if (!JSON_OUT) console.log(s); };

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...opts });
  return { code: r.status === null ? 1 : r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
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

  // 0) 补录前先 git fetch（硬要求 #3）：第 ⑥ 项判据依赖本地 origin/main 为最新。
  //    失败不阻断（离线/无远端时给提示继续），但提醒远端引用可能过时。
  if (!DRY) {
    const f = sh('git', ['fetch', 'origin'], { timeout: 60000 });
    if (f.code !== 0) say('[WARN] git fetch origin 未成功（可能离线）：' + (f.err || f.out || '').slice(0, 200));
    else say('✓ 已 git fetch origin（origin/main 为最新）');
  }

  // 1) 待入库的 ci-*.json（只认未跟踪 ?? 状态）
  const st = sh('git', ['status', '--porcelain', '--', 'output/post_push']);
  const pendingUntracked = st.out
    .split(/\r?\n/)
    .filter((l) => l.startsWith('?? '))
    .map((l) => l.slice(3).trim())
    .filter((f) => CI_REPORT_RE.test(f))
    .sort();

  // 1r) --requests 批量模式：按请求列表逐条校验（原子：任一条失败 → 整批拒绝、不做 git 写）
  let pending = pendingUntracked;
  let requestMode = false;
  let requestResults = null;
  if (REQ_FILES.length) {
    requestMode = true;
    const requested = [];
    const seen = new Set();
    const failed = [];
    const untrackedSet = new Set(pendingUntracked);
    for (const rf of REQ_FILES) {
      let text;
      try {
        text = fs.readFileSync(path.resolve(ROOT, rf), 'utf8').replace(/^\uFEFF/, '');
      } catch (e) {
        failed.push({ report: rf, reason: '请求文件读取失败：' + (e.message || e) });
        continue;
      }
      let parsed;
      try { parsed = JSON.parse(text); } catch (e) {
        failed.push({ report: rf, reason: '请求文件 JSON 解析失败：' + (e.message || e) });
        continue;
      }
      const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.requests) ? parsed.requests : null);
      if (!list) { failed.push({ report: rf, reason: '请求文件格式错误：应为数组或 {requests:[...]}' }); continue; }
      for (const item of list) {
        const rep = (typeof item === 'string') ? item : (item && typeof item.report === 'string' ? item.report : null);
        if (!rep) { failed.push({ report: String(item), reason: '请求项缺少 report 字段' }); continue; }
        const norm = rep.replace(/\\/g, '/');
        if (!CI_REPORT_RE.test(norm)) { failed.push({ report: rep, reason: '路径非法：必须是 output/post_push/ci-<7位SHA>*.json' }); continue; }
        if (seen.has(norm)) { failed.push({ report: rep, reason: '重复请求（同一文件出现多次）' }); continue; }
        seen.add(norm);
        if (!fs.existsSync(path.join(ROOT, norm))) { failed.push({ report: rep, reason: '文件不存在' }); continue; }
        if (!untrackedSet.has(norm)) { failed.push({ report: rep, reason: '不是未跟踪的待入库报告（已跟踪或不在 pending）' }); continue; }
        requested.push(norm);
      }
    }
    requestResults = {
      total: requested.length + failed.length,
      succeeded: [],
      failed,
    };
    say(`批量续链入库请求（${requestResults.total} 条）：`);
    for (const f of requested) say(`  ✓ ${f}  待入库`);
    for (const x of failed) say(`  ✗ ${x.report}  失败：${x.reason}`);
    if (failed.length) {
      say('结论：✗ 有失败项 → 整批未入库（原子性：预校验未通过，不做任何 git 写）');
      out({ ok: false, mode: 'requests', total: requestResults.total, succeeded: [], failed, commit: null, pushed: false });
      process.exit(1);
    }
    pending = requested;
  }

  say(`待入库报告（${pending.length} 份）：`);
  for (const f of pending) say(`  - ${f}`);

  if (!pending.length) {
    say('没有待入库报告，结束。');
    out({ ok: true, pending: 0, mode: requestMode ? 'requests' : 'scan' });
    process.exit(0);
  }
  if (DRY) {
    say('--dry-run：不动 git。');
    out({ ok: true, dryRun: true, pending, mode: requestMode ? 'requests' : 'scan' });
    process.exit(0);
  }
  for (const f of pending) if (requestResults) requestResults.succeeded.push(f);

  const batches = MAX > 0 ? [pending.slice(0, MAX)] : [pending];
  const committed = [];
  for (const batch of batches) {
    for (const f of batch) toCrlf(path.join(ROOT, f));

    // 2) add + commit + push（-f：output/ 被 .gitignore 忽略）
    const add = sh('git', ['add', '-f', '--', ...batch]);
    if (add.code !== 0) { console.error('[ERR] git add 失败：', add.err); process.exit(1); }

    const short = batch.map((f) => (f.match(/ci-([0-9a-f]{7})/) || [])[1]).filter(Boolean);
    const msg = `ci: 入库 ${short.join('、')} 推送后校验报告（${batch.length} 份）`;
    const commit = sh('git', ['commit', '-m', msg]);
    if (commit.code !== 0) { console.error('[ERR] git commit 失败：', commit.err); process.exit(1); }
    say(commit.out.split(/\r?\n/)[0]);
    committed.push(...batch);

    const push = sh('git', ['push', 'origin', 'main'], { timeout: 180000 });
    if (push.code !== 0) { console.error('[ERR] git push 失败：\n' + push.err); process.exit(1); }
    const pushed = push.out.split(/\r?\n/).filter((l) => l.includes('->')).join(' | ');
    say('✓ push: ' + (pushed || '(ok)'));

    // 3) 默认自动生成下一份报告（ci-<新HEAD>.json，转 CRLF），留给下一次批处理入库；
    //    新报告不自动提交，链条不会自我生出无限提交。`--no-check` 可跳过这一步（停链）。
    //    自指保护：若本次入库提交的改动只有 output/post_push/ci-*.json（即本轮只是「入库上一份 ci 报告」，
    //    非业务改动），再生成下一份只会无限自指滚动 → 跳过生成、链条在此自动停止。
    if (CHECK) {
      const touched = sh('git', ['show', '--name-only', '--format=', 'HEAD']).out
        .split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const isSelfRef = touched.length > 0 && touched.every((f) => /^output\/post_push\/ci-[0-9a-f]{7}.*\.json$/.test(f));
      if (isSelfRef) {
        say('✓ 检测到本轮仅入库 ci 报告（自指轮），已跳过生成下一份报告，链条自动停止');
        continue;
      }
      // --base 取被补录提交 S 的父（<S>^ = HEAD^，单提交范围），而不是上一个 ci: 补录提交；
      //   否则 range 横跨多笔提交，report.files 会多出前面提交的文件，verify_ci_backfill ③ FAIL。
      const pushedSha = sh('git', ['rev-parse', '--short', 'HEAD']).out;
      const chk = sh('node', ['scripts/ci_post_push_check.mjs', '--base', `${pushedSha}^`, '--after', pushedSha], { timeout: 240000 });
      const saved = (chk.out.match(/报告已保存：(.+)/) || [])[1];
      const head = sh('git', ['rev-parse', '--short', 'HEAD']).out;
      if (chk.code !== 0) { console.error('[ERR] 推送后校验失败：\n' + (chk.out + chk.err).slice(-500)); process.exit(1); }
      if (saved) {
        const f = saved.replace(/^.*post_push[\\/]/, 'output/post_push/');
        toCrlf(path.join(ROOT, f));
        say(`✓ 新报告：${f}（HEAD ${head}）`);
      } else {
        say(`✓ 校验通过（HEAD ${head}），未找到报告输出行`);
      }
    } else {
      say('✓ 已入库并推送；已按 --no-check 跳过下一份报告生成');
    }
  }

  // 收尾：列出最新状态
  const after = sh('git', ['status', '--porcelain', '--', 'output/post_push']).out;
  say('\n批处理完成。当前待入库：');
  say(after ? after.split(/\r?\n/).map((l) => '  ' + l).join('\n') : '  （无）');
  if (requestMode && requestResults) {
    const newSha = sh('git', ['rev-parse', '--short', 'HEAD']).out;
    out({ ok: true, mode: 'requests', total: requestResults.total, succeeded: requestResults.succeeded, failed: [], commit: newSha, pushed: true });
  } else {
    out({ ok: true, pending: pending.length, committed, message: `ci: 入库 … 推送后校验报告（${committed.length} 份）` });
  }
}

main();
