#!/usr/bin/env node
/**
 * scripts/backfill_auto_20261225.mjs · 补录自动化（P0）
 *
 * 把「push 完之后别人要手工做的 5 步」收成一条命令：
 *   1. 找尚未入库的 ci-*.json（output/post_push/ 下未跟踪 / 已改）
 *   2. 转 CRLF
 *   3. git add -f（output/ 被 .gitignore 忽略，必须 -f）
 *   4. git commit
 *   5. git push origin main
 *
 * 现状：`ci_report_loop.mjs` 已能「扫待入库 → 入库 → 推送 → 生成下一份」，
 * 但它不负责「把刚推的提交的报告生成出来」这一步（那是 push 之后的另一件事）。
 * 本脚本 = 补上这一段：`--gen` 先跑 ci_post_push_check 生成报告，再走入库+推送。
 *
 * 用法：
 *   node scripts/backfill_auto_20261225.mjs            # 找已有报告 → 入库 → 推送
 *   node scripts/backfill_auto_20261225.mjs --gen      # 先生成报告（--base HEAD~1）再入库推送
 *   node scripts/backfill_auto_20261225.mjs --dry-run  # 只列将做什么，不动 git
 *   node scripts/backfill_auto_20261225.mjs --json     # 机器可读
 *
 * 退出码：0 成功或无事可做；1 有步骤失败；2 用法/环境错误
 *
 * 副作用声明：会调用 git add/commit/push（写入本地仓库并推送到 origin/main）。
 *   还原路径：git reset --hard HEAD~1（若已推送则需 force-push，谨慎）。
 *   目标范围：仅 output/post_push/ci-*.json 相关提交，不碰其他文件。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POST_PUSH = path.join(ROOT, 'output', 'post_push');
const ARGS = process.argv.slice(2);
const GEN = ARGS.includes('--gen');
const DRY = ARGS.includes('--dry-run');
const JSON_OUT = ARGS.includes('--json');

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...opts });
  return { code: r.status ?? 1, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

function toCrlf(file) {
  const b = fs.readFileSync(file);
  const n = b.toString('utf8').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  if (n === b.toString('utf8')) return false;
  fs.writeFileSync(file, n, 'utf8');
  return true;
}

function pendingReports() {
  const st = sh('git', ['status', '--porcelain', '--', 'output/post_push']);
  return st.out.split(/\r?\n/).filter(Boolean)
    .filter((l) => /^\?\? |^ M |^M /.test(l))
    .map((l) => l.slice(3).trim())
    .filter((f) => /^output\/post_push\/ci-[0-9a-f]{7}.*\.json$/.test(f))
    .sort();
}

function main() {
  const log = [];
  const say = (s) => { log.push(s); if (!JSON_OUT) console.log(s); };

  if (!fs.existsSync(POST_PUSH)) { console.error('[ERR] 目录不存在：' + POST_PUSH); process.exit(2); }

  // 0) 可选：先为最新已推送提交生成报告
  if (GEN) {
    const chk = sh('node', ['scripts/ci_post_push_check.mjs', '--base', 'HEAD~1'], { timeout: 300000 });
    const saved = (chk.out.match(/报告已保存：(.+)/) || [])[1];
    if (chk.code !== 0) { console.error('[ERR] ci_post_push_check 失败：' + (chk.out + chk.err).slice(-400)); process.exit(1); }
    if (saved) {
      const f = saved.replace(/^.*post_push[\\/]/, 'output/post_push/');
      toCrlf(path.join(ROOT, f));
      say('✓ 生成报告：' + f);
    } else {
      say('（未解析到报告路径，跳过生成）');
    }
  }

  // 1) 待入库
  const pending = pendingReports();
  say('待入库报告（' + pending.length + ' 份）：');
  for (const f of pending) say('  - ' + f);

  if (!pending.length) {
    say('没有待入库报告，结束。');
    if (JSON_OUT) console.log(JSON.stringify({ ok: true, pending: 0 }, null, 1));
    process.exit(0);
  }
  if (DRY) {
    say('--dry-run：不动 git。');
    if (JSON_OUT) console.log(JSON.stringify({ ok: true, dryRun: true, pending }, null, 1));
    process.exit(0);
  }

  // 2) 转 CRLF + add -f
  for (const f of pending) toCrlf(path.join(ROOT, f));
  const add = sh('git', ['add', '-f', '--', ...pending]);
  if (add.code !== 0) { console.error('[ERR] git add 失败：' + add.err); process.exit(1); }

  // 3) commit
  const short = pending.map((f) => (f.match(/ci-([0-9a-f]{7})/) || [])[1]).filter(Boolean);
  const msg = `ci: 入库 ${short.join('、')} 推送后校验报告（${pending.length} 份）`;
  const commit = sh('git', ['commit', '-m', msg]);
  if (commit.code !== 0) { console.error('[ERR] git commit 失败：' + commit.err); process.exit(1); }
  say(commit.out.split(/\r?\n/)[0]);

  // 4) push
  const push = sh('git', ['push', 'origin', 'main'], { timeout: 240000 });
  if (push.code !== 0) {
    console.error('[ERR] git push 失败：\n' + (push.err || push.out).slice(-500));
    process.exit(1);
  }
  say('✓ push: ' + (push.out.split(/\r?\n/).filter((l) => l.includes('->')).join(' | ') || '(ok)'));

  if (JSON_OUT) console.log(JSON.stringify({ ok: true, committed: pending, message: msg }, null, 1));
  process.exit(0);
}

main();
