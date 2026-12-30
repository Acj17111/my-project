#!/usr/bin/env node
/**
 * scripts/doc_trio_publish.mjs · 「md → 三件套 → 提交」一条龙（2026-12-30）
 *
 * ============ 副作用声明 ============
 * ⚠️ 本脚本**会修改仓库与本地文件**：
 *   · 重新生成 docs/<stem>.docx、docs/<stem>.pdf、output/md2docx/<stem>.html
 *   · 对 docx/pdf/中间 HTML 执行 git add（含 -f 处理被 .gitignore 忽略的 output/md2docx）
 *   · --commit 时创建一次本地 git commit（默认不 push、不跑 CI 补录）
 *   目标范围：仅 docs/<stem>.* 与 output/md2docx/<stem>.html；不碰业务代码、不改 docs/*.md 内容。
 *   还原路径：未提交前 `git checkout -- <文件>`；已提交未推 `git reset --soft HEAD~1`（回退提交，文件保留）；
 *             已推送用 `git revert <sha>`。
 *   只读预览：`node scripts/doc_trio_publish.mjs <md> --dry-run`（只跑转换与校验，不做 git 写）。
 *
 * ============ 解决什么问题 ============
 * 以往每次文档改动要手敲 8-10 条命令（md2docx → md2pdf → 转 HTML CRLF → git add → commit → push →
 * ci_auto_backfill）。漏一步就踩坑：HTML 行尾 LF 会让 push 后 eol 组 FAIL；output/md2docx 被
 * .gitignore 忽略要 git add -f；提交信息常忘写 body。本脚本把这条链收进一条命令，并默认
 * 生成带 body 的提交信息。
 *
 * ============ 用法 ============
 *   node scripts/doc_trio_publish.mjs <docs/x_v1.md>                      # 转换 + 校验 + 暂存（不提交）
 *   node scripts/doc_trio_publish.mjs <docs/x_v1.md> --commit             # 再本地提交（自动生成规范 message）
 *   node scripts/doc_trio_publish.mjs <docs/x_v1.md> --commit --message "docs(budget): xxx"   # 自定义 message
 *   node scripts/doc_trio_publish.mjs <docs/x_v1.md> --dry-run            # 只转换与校验，不 git add
 *   node scripts/doc_trio_publish.mjs <docs/x_v1.md> --push               # 提交后 push
 *   可选：--no-cache（默认 --no-cache）、--json（机器可读）
 *
 * 退出码：0 成功；1 某步失败（已打印失败步骤）；2 参数/环境错。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const ARGS = process.argv.slice(2);
const has = (f) => ARGS.includes(f);
const val = (f) => { const i = ARGS.indexOf(f); return i >= 0 ? ARGS[i + 1] : undefined; };
const pos = ARGS.filter((a) => !a.startsWith('--') && a !== val('--message') && a !== val('--title'));

const MD = pos[0] ? (path.isAbsolute(pos[0]) ? pos[0] : path.join(ROOT, pos[0])) : '';
const DRY = has('--dry-run');
const COMMIT = has('--commit');
const PUSH = has('--push');
const JSON_OUT = has('--json');
const MSG = val('--message') || '';
const TITLE = val('--title') || '';

if (!MD || !fs.existsSync(MD)) {
  console.error('用法：node scripts/doc_trio_publish.mjs <docs/xxx_v1.md> [--commit] [--push] [--dry-run] [--message "…"] [--json]');
  process.exit(2);
}

const log = [];
const say = (s) => { log.push(s); if (!JSON_OUT) console.log(s); };
function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...opts });
  return { code: r.status === null ? 1 : r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}
function fail(step, detail) {
  say(`[FAIL] ${step}${detail ? ' :: ' + detail : ''}`);
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, step, detail, log }, null, 1));
  process.exit(1);
}

const stem = path.basename(MD, '.md');
const docx = path.join('docs', stem + '.docx');
const pdf = path.join('docs', stem + '.pdf');
const html = path.join('output', 'md2docx', stem + '.html');

// 1) md2docx（--no-cache 保证真的重转）
say(`[1/5] md2docx: ${path.relative(ROOT, MD)}`);
const py = sh('python', ['scripts/md2docx_batch.py', '--no-cache', path.relative(ROOT, MD)]);
if (py.code !== 0) fail('md2docx', (py.err || py.out).slice(-400));
if (!fs.existsSync(path.join(ROOT, docx))) fail('md2docx', `未生成 ${docx}`);

// 2) md2pdf（title 取 md 的 h1 标题，保证 /Title == h1）
let h1 = TITLE;
if (!h1) {
  const m = fs.readFileSync(MD, 'utf8').split(/\r?\n/).find((l) => /^# /.test(l));
  h1 = m ? m.replace(/^#\s+/, '').trim() : stem;
}
say(`[2/5] md2pdf: ${pdf} (title=${h1})`);
const pm = sh('python', ['scripts/md2pdf.py', path.relative(ROOT, MD), pdf, h1]);
if (pm.code !== 0) fail('md2pdf', (pm.err || pm.out).slice(-400));
if (!fs.existsSync(path.join(ROOT, pdf))) fail('md2pdf', `未生成 ${pdf}`);

// 3) 中间 HTML 归一为 CRLF（.gitattributes: *.html text eol=crlf）
say('[3/5] HTML → CRLF');
const hp = path.join(ROOT, html);
if (fs.existsSync(hp)) {
  // 行尾归一：先把所有 CR/LF 折叠成 LF，再统一为 CRLF（避免 \r\r\n 这种重复 CR）。
  const raw = fs.readFileSync(hp, 'utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const norm = raw.replace(/\n/g, '\r\n');
  if (norm !== fs.readFileSync(hp, 'utf8')) fs.writeFileSync(hp, norm, 'utf8');
  const tail = fs.readFileSync(hp, 'utf8');
  if (/\r\n/.test(tail) === false || /\r\r\n/.test(tail)) fail('html-eol', 'HTML 行尾归一失败（非 CRLF 或含 \\r\\r\\n）');
} else {
  say(`[WARN] 未找到中间 HTML: ${html}`);
}

// 4) 校验
say('[4/5] 校验');
const checks = [];
const chk = (name, r, okCode = 0) => { checks.push({ name, ok: r.code === okCode }); if (r.code !== okCode) say(`[WARN] ${name}: ${(r.err || r.out).slice(-200)}`); };
chk('md_watch_check', sh('node', ['scripts/md_watch_check.mjs']));
chk('eol_strict', sh('node', ['scripts/check_eol_convention.mjs', '--strict']));
const failed = checks.filter((c) => !c.ok);
if (failed.length) fail('校验', failed.map((c) => c.name).join(','));

// 5) 暂存（/ 提交）
const files = [docx, pdf, html].filter((f) => fs.existsSync(path.join(ROOT, f)));
if (!DRY) {
  say('[5/5] git add');
  for (const f of files) {
    const rel = f.split(path.sep).join('/');
    const r = /^output\//.test(rel)
      ? sh('git', ['add', '-f', '--', rel])
      : sh('git', ['add', '--', rel]);
    if (r.code !== 0) fail('git add', r.err || r.out || f);
  }
  const st = sh('git', ['status', '--porcelain', '--', ...files]);
  say(st.out);
  if (COMMIT) {
    const msg = MSG || `docs(budget): 更新 ${stem} 三件套\n\n- 重建 ${docx} / ${pdf} / ${html}\n- 校验：md_watch_check 通过、eol --strict 合规`;
    const cm = sh('git', ['commit', '-m', msg]);
    if (cm.code !== 0) fail('git commit', (cm.err || cm.out).slice(-400));
    say('committed: ' + sh('git', ['log', '-1', '--oneline']).out);
    if (PUSH) {
      const ps = sh('git', ['push', 'origin', 'main'], { timeout: 180000 });
      if (ps.code !== 0) fail('git push', (ps.err || ps.out).slice(-400));
      say('pushed');
    }
  }
}

say('\n完成：' + (DRY ? '（dry-run，未做 git 写）' : COMMIT ? '已提交' : '已暂存'));
if (JSON_OUT) console.log(JSON.stringify({ ok: true, md: path.relative(ROOT, MD), files, checks, dry: DRY, committed: !DRY && COMMIT, pushed: !DRY && COMMIT && PUSH }, null, 1));
process.exit(0);
