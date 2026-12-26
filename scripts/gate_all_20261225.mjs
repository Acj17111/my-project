#!/usr/bin/env node
/**
 * scripts/gate_all_20261225.mjs · 一键全跑验证（只读汇总）
 *
 * 把 docs/报告链默认流程说明_20261223_v1.md「四·附 验证命令（一键复核）」里的
 * 六条命令串成一次运行，输出一张总表：
 *
 *   ① verify_ci_backfill --all          (补录合规复核)
 *   ② ci_post_push_check --no-report    (推送后校验 7 组，不写报告)
 *   ③ ci_report_loop --dry-run          (报告链批处理预演，不动 git)
 *   ④ verify_injection                  (T4/T5 宿主注入验证 S1–S7)
 *   ⑤ check_script_sideeffects          (脚本副作用声明检查)
 *   ⑥ git rev-parse HEAD origin/main + git status --short (本地/远端一致 + 工作区)
 *
 * 用法：
 *   node scripts/gate_all_20261225.mjs            # 跑全部 6 项
 *   node scripts/gate_all_20261225.mjs --json     # 机器可读
 *   node scripts/gate_all_20261225.mjs --skip-sideeffect  # 跳过错 ⑤
 *
 * 退出码：0 = 全部通过；1 = 有失败项；2 = 用法/环境错误
 *
 * 副作用声明：**只读**——不写仓库文件、不提交、不推送、不改云端。
 *   例外：③ 是 `ci_report_loop --dry-run`（预演，明确不动 git）；② 带 --no-report 不写报告文件。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGS = process.argv.slice(2);
const JSON_OUT = ARGS.includes('--json');
const SKIP_SIDE = ARGS.includes('--skip-sideeffect');

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...opts });
  return { code: r.status === null ? 1 : r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

const rows = [];

function run(id, title, fn) {
  const t0 = Date.now();
  const r = fn();
  const ms = Date.now() - t0;
  rows.push({ id, title, ...r, ms });
}

function pass(id, title, detail) { return { ok: true, id, title, detail }; }
function fail(id, title, detail) { return { ok: false, id, title, detail }; }

// ① verify_ci_backfill --all
run('verify_backfill', '补录合规复核', () => {
  const r = sh('node', ['scripts/verify_ci_backfill.mjs', '--all'], { timeout: 300000 });
  const bad = (r.out.match(/有问题/g) || []).length;
  const good = (r.out.match(/结论：✓ 补录合规/g) || []).length;
  const ok = r.code === 0 && bad === 0;
  return ok ? pass('verify_backfill', '补录合规复核', `合规 ${good} 条 / 有问题 ${bad} 条`)
            : fail('verify_backfill', '补录合规复核', `退出码 ${r.code}；有问题 ${bad} 条`);
});

// ② ci_post_push_check --no-report
run('ci_postpush', '推送后校验（7 组，不写报告）', () => {
  const r = sh('node', ['scripts/ci_post_push_check.mjs', '--no-report'], { timeout: 120000 });
  const m = r.out.match(/通过 (\d+) \/ 失败 (\d+) \/ 跳过 (\d+)/);
  const ok = r.code === 0;
  return ok ? pass('ci_postpush', '推送后校验（7 组）', m ? `通过 ${m[1]} / 失败 ${m[2]} / 跳过 ${m[3]}` : '通过')
            : fail('ci_postpush', '推送后校验（7 组）', `退出码 ${r.code}`);
});

// ③ ci_report_loop --dry-run
run('report_loop_dry', '报告链预演（--dry-run，不动 git）', () => {
  const r = sh('node', ['scripts/ci_report_loop.mjs', '--dry-run'], { timeout: 60000 });
  const m = r.out.match(/待入库报告（(\d+) 份）/);
  const ok = r.code === 0;
  return ok ? pass('report_loop_dry', '报告链预演', m ? `待入库 ${m[1]} 份` : 'ok')
            : fail('report_loop_dry', '报告链预演', `退出码 ${r.code}`);
});

// ④ verify_injection
run('verify_injection', 'T4/T5 宿主注入验证（S1–S7）', () => {
  const r = sh('node', ['scripts/verify_injection_20261224.mjs'], { timeout: 60000 });
  const ok = r.code === 0 && /注入已生效/.test(r.out);
  return ok ? pass('verify_injection', '宿主注入验证', 'S1–S7 全 PASS')
            : fail('verify_injection', '宿主注入验证', `退出码 ${r.code}`);
});

// ⑤ check_script_sideeffects
if (!SKIP_SIDE) {
  run('sideeffect', '脚本副作用声明检查', () => {
    const r = sh('node', ['scripts/check_script_sideeffects_20261210.mjs'], { timeout: 60000 });
    const ok = r.code === 0;
    const m = r.out.match(/脚本 (\d+) \/ 有副作用 (\d+) \/ 合规 (\d+) \/ 缺失警示 (\d+)/);
    return ok ? pass('sideeffect', '脚本副作用声明检查', m ? `合规 ${m[3]}/${m[2]}，缺失 ${m[4]}` : 'ok')
              : fail('sideeffect', '脚本副作用声明检查', `退出码 ${r.code}`);
  });
}

// ⑥ HEAD / origin/main 一致 + 工作区
run('git_state', '本地/远端一致 + 工作区', () => {
  const head = sh('git', ['rev-parse', 'HEAD']).out;
  const remote = sh('git', ['rev-parse', 'origin/main']).out;
  const st = sh('git', ['status', '--short']).out;
  // 待入库的 ci-*.json（报告链设计上“新报告留给下一次”的产物）不算脏
  const lines = st ? st.split(/\r?\n/).filter(Boolean) : [];
  const pendingReports = lines.filter((l) => /^\?\?\s+output\/post_push\/ci-[0-9a-f]{7}.*\.json$/.test(l));
  const dirty = lines.length - pendingReports.length;
  const ok = head === remote && dirty === 0;
  if (ok) return pass('git_state', '本地/远端一致 + 工作区',
    `HEAD=${head.slice(0, 7)}，待入库报告 ${pendingReports.length} 份` + (dirty ? `，脏 ${dirty} 处` : ''));
  return fail('git_state', '本地/远端一致 + 工作区',
    `HEAD ${head.slice(0, 7)} / origin ${remote.slice(0, 7)}，待入库报告 ${pendingReports.length} 份，脏 ${dirty} 处`);
});

const failed = rows.filter((r) => !r.ok);

if (JSON_OUT) {
  console.log(JSON.stringify({ ok: failed.length === 0, results: rows }, null, 2));
} else {
  console.log('\n────────────── 一键全跑验证 ──────────────');
  for (const r of rows) {
    console.log(`${r.ok ? '✓' : '✗'} [${r.ok ? 'PASS' : 'FAIL'}] ${r.id.padEnd(16)} ${r.title} — ${r.detail}（${r.ms}ms）`);
  }
  console.log('────────────────────────────────────────');
  console.log(failed.length === 0 ? `结论：✓ 全部通过（${rows.length}/${rows.length}）` : `结论：✗ 有失败 ${failed.length}/${rows.length}`);
}

process.exit(failed.length === 0 ? 0 : 1);
