#!/usr/bin/env node
/**
 * scripts/ci_report_loop.mjs · 报告链收尾（入库全部待处理报告 → 提交 → 推送，到此为止）
 *
 * 用法：
 *   node scripts/ci_report_loop.mjs            # 一次性入库所有待入库报告（推荐）
 *   node scripts/ci_report_loop.mjs --dry-run  # 只列出将入库的报告，不动 git
 *   node scripts/ci_report_loop.mjs --check    # 入库推送后再跑一次 --base HEAD~1，把新报告也一起入库
 *   node scripts/ci_report_loop.mjs --max N    # 最多只处理 N 份（默认不限）
 *
 * 行为：
 *   1. 扫描 output/post_push/ 下未跟踪（git status ??）的 ci-*.json
 *   2. 一次性 git add 全部 → 单个 commit（"ci: 入库 <sha…> 推送后校验报告（N 份）"）→ git push origin main
 *   3. 默认**到此为止**：不再自动生成下一份报告。
 *      原因：推送后校验有 GitHub Actions（.github/workflows/post-push.yml）在上传 artifact，
 *      本地再生成 ci-<新HEAD>.json 只会让「入库→新报告→再入库」无限循环。--check 才生成，
 *      且生成的新报告会并入同一批下一次入库，不单开链条。
 *   4. 报告全部转为 CRLF（.gitattributes: *.json text eol=crlf）
 *
 * 退出码：0 成功；1 有步骤失败（会打印失败环节）
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POST_PUSH = path.join(ROOT, 'output', 'post_push');

const ARGS = process.argv.slice(2);
const DRY = ARGS.includes('--dry-run');
const CHECK = ARGS.includes('--check');
const val = (f, d) => {
  const i = ARGS.indexOf(f);
  return i >= 0 && ARGS[i + 1] && !ARGS[i + 1].startsWith('--') ? ARGS[i + 1] : d;
};
const MAX = Number(val('--max', '0')) || 0;

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...opts });
  return { code: r.status ?? 1, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

function toCrlf(file) {
  const b = fs.readFileSync(file);
  if (!b.length) return false;
  const n = b.toString('utf8').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  if (n === b.toString('utf8')) return false;
  fs.writeFileSync(file, n, 'utf8');
  return true;
}

function main() {
  if (!fs.existsSync(POST_PUSH)) {
    console.error(`[ERR] 目录不存在：${POST_PUSH}`);
    process.exit(1);
  }

  // 1) 待入库的 ci-*.json（只认未跟踪 ?? 状态）
  const st = sh('git', ['status', '--porcelain', '--', 'output/post_push']);
  const pending = st.out
    .split(/\r?\n/)
    .filter((l) => l.startsWith('?? '))
    .map((l) => l.slice(3).trim())
    .filter((f) => /^output\/post_push\/ci-[0-9a-f]{7}.*\.json$/.test(f))
    .sort();

  console.log(`待入库报告（${pending.length} 份）：`);
  for (const f of pending) console.log(`  - ${f}`);

  if (!pending.length) {
    console.log('没有待入库报告，结束。');
    process.exit(0);
  }
  if (DRY) {
    console.log('--dry-run：不动 git。');
    process.exit(0);
  }

  const batches = MAX > 0 ? [pending.slice(0, MAX)] : [pending];
  for (const batch of batches) {
    for (const f of batch) toCrlf(path.join(ROOT, f));

    // 2) add + commit + push
    const add = sh('git', ['add', '--', ...batch]);
    if (add.code !== 0) { console.error('[ERR] git add 失败：', add.err); process.exit(1); }

    const short = batch.map((f) => (f.match(/ci-([0-9a-f]{7})/) || [])[1]).filter(Boolean);
    const msg = `ci: 入库 ${short.join('、')} 推送后校验报告（${batch.length} 份）`;
    const commit = sh('git', ['commit', '-m', msg]);
    if (commit.code !== 0) { console.error('[ERR] git commit 失败：', commit.err); process.exit(1); }
    console.log(commit.out.split(/\r?\n/)[0]);

    const push = sh('git', ['push', 'origin', 'main'], { timeout: 180000 });
    if (push.code !== 0) { console.error('[ERR] git push 失败：\n' + push.err); process.exit(1); }
    const pushed = push.out.split(/\r?\n/).filter((l) => l.includes('->')).join(' | ');
    console.log('✓ push:', pushed || '(ok)');

    // 3) 默认到此为止：不自动生成下一份报告（避免 入库→新报告→再入库 的无限链）。
    //    只有 --check 才跑 --base HEAD~1 生成新报告；新报告并入下一次批处理，不单开链条。
    if (CHECK) {
      const chk = sh('node', ['scripts/ci_post_push_check.mjs', '--base', 'HEAD~1'], { timeout: 240000 });
      const saved = (chk.out.match(/报告已保存：(.+)/) || [])[1];
      const head = sh('git', ['rev-parse', '--short', 'HEAD']).out;
      if (chk.code !== 0) { console.error('[ERR] 推送后校验失败：\n' + (chk.out + chk.err).slice(-500)); process.exit(1); }
      if (saved) {
        const f = saved.replace(/^.*post_push[\\/]/, 'output/post_push/');
        toCrlf(path.join(ROOT, f));
        console.log(`✓ 新报告：${f}（HEAD ${head}）`);
      } else {
        console.log(`✓ 校验通过（HEAD ${head}），未找到报告输出行`);
      }
    } else {
      console.log('✓ 已入库并推送；未生成下一份报告（需要时加 --check）');
    }
  }

  // 收尾：列出最新状态
  const after = sh('git', ['status', '--porcelain', '--', 'output/post_push']).out;
  console.log('\n批处理完成。当前待入库：');
  console.log(after ? after.split(/\r?\n/).map((l) => '  ' + l).join('\n') : '  （无）');
}

main();
