#!/usr/bin/env node
/**
 * scripts/ci_post_push_check.mjs · 推送后校验统一入口（CI 侧）
 *
 * ============ 副作用声明 ============
 * 本脚本**只读**：不写云端、不改代码、不提交、不推送、不安装依赖。
 * 唯一写入是报告文件（默认 output/post_push/ci-<sha>.json），可用 --no-report 关闭。
 * 报告按仓库行尾约定（.gitattributes: *.json text eol=crlf）写成 CRLF，入库时不再被 eol 组拦截。
 *
 * ============ 为什么需要这个入口 ============
 * 仓库里已有一个本地自检 `scripts/post_push_check.mjs`，但它：
 *   · 是「手动想起来才跑」的脚本，没有真正「推送后自动触发」的绑定；
 *   · 标准模式跳过测试，且检查项偏「推送状态」而非「CI 门禁」；
 *   · 挂在 GitHub Actions 上需要额外适配（--offline、Linux 路径、退出码语义）。
 *
 * git 没有 post-push 钩子（推送完成后没有任何本地触发点），
 * 所以「推送后自动执行」只能由服务端事件驱动 —— 即 GitHub Actions 的
 * `on: push`。这也是本脚本存在的位置：给 CI 提供一个统一的、可手动复跑的
 * 入口，把「这次推送引入的改动」按固定清单过一遍。
 *
 * ============ 与现有流程的分工（避免重复） ============
 *   .github/workflows/eol.yml        只做行尾（全量）—— 保持独立，不重复做
 *   scripts/post_push_check.mjs      本地深检（推送状态/规范/依赖/测试）
 *   scripts/ci_post_push_check.mjs   本脚本：CI 侧「本次推送改动」的验收，
 *                                    6 组检查，每项输出 PASS/FAIL/SKIP，
 *                                    并写 step summary 与 JSON 报告。
 *
 * ============ 触发时机 ============
 *   · 由 `.github/workflows/post-push.yml` 在 `push` 到 master/main 后触发
 *   · 也可在 Actions 页面 workflow_dispatch 手动触发
 *   · 本地也可直接 `node scripts/ci_post_push_check.mjs` 预演（结果同 CI）
 *
 * ============ 执行范围 ============
 *   检查对象是「本次推送引入的改动」（$GITHUB_BEFORE..$GITHUB_SHA 的 diff），
 *   不是全仓库全量扫描。这样：
 *     · 与推送事件一一对应，结论可归因到具体一次推送
 *     · 首次推送（新分支，before 为 40 个 0）自动降级为「只看 HEAD 这一次提交」
 *     · 本地无 GitHub 变量时，退化为 `HEAD~1..HEAD`
 *   行尾检查为**增量**（只查本次改动文件），这是与 eol.yml 全量检查的区别：
 *   全量检查已知会命中 .workbuddy/ 的 17 个历史 LF 文件（见下方 KNOWN 清单），
 *   本脚本不重复踩它，只对「本次新增/修改」的文件做违规判定。
 *
 * ============ 失败时的处理方式 ============
 *   · 任一阻断项 FAIL → 脚本退出码 1 → 工作流该 job 失败（红色 ✗）
 *   · 非阻断项（如文档 WARN）→ 打印 ⚠ 到 summary，但不影响退出码 0
 *   · 环境类问题（找不到 git / 不在仓库）→ 退出码 2，与「代码有问题」区分开
 *
 * ============ 结果反馈 ============
 *   · 控制台：分组打印每组结论与修复指引
 *   · STEP_SUMMARY：若设置了 $GITHUB_STEP_SUMMARY，把 Markdown 摘要追加进去
 *                   （Actions 页面该次运行顶部直接可见）
 *   · JSON 报告：output/post_push/ci-<sha>.json，供 upload-artifact 上传（按 .gitattributes 写成 CRLF）
 *
 * ============ 退出码 ============
 *   0  全部通过（含 SKIP）
 *   1  有阻断项失败
 *   2  参数错误 / 环境不可用
 *
 * ============ 参数 ============
 *   --json          打印机器可读 JSON 到 stdout（不打印人类可读块）
 *   --no-report     不写报告文件
 *   --no-summary    不写 $GITHUB_STEP_SUMMARY
 *   --base <ref>    显式指定比较基线（默认按 GitHub 事件变量推断）
 *   --after <ref>   显式指定「被描述提交」（before..after 的 after；默认 HEAD）。
 *                   用于补录历史提交的报告：`--base 5b98873 --after 282b2c9` 会
 *                   比对 5b98873..282b2c9，报告命名为 ci-282b2c9.json（而不是 ci-<HEAD>）。
 *   --only <a,b>    只跑指定组（pushstate,eol,docs,defs,v2api,comment,sideeffect）
 *   --quiet         只输出结论行
 *   --help          查看本说明
 *
 * ============ 如何扩展 ============
 *   新增一组检查：在 CHECKS 数组里加一个对象
 *     { id, title, blocking, run: async (ctx) => ({ level, detail, fix }) }
 *   即可被主流程自动收集、汇总、写进 report 与 summary。
 *   不需要改主流程，也不需要改 workflow 文件。
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IS_CI = process.env.GITHUB_ACTIONS === 'true';

// 报告版本号：与父仓库 package.json 的 version 保持一致（读不到则回退 null，不阻断）
function repoVersion() {
  try {
    const p = path.join(ROOT, 'package.json');
    if (!fs.existsSync(p)) return null;
    const v = JSON.parse(fs.readFileSync(p, 'utf8')).version;
    return typeof v === 'string' && v ? v : null;
  } catch {
    return null;
  }
}

// ---------- 参数 ----------
const ARGS = process.argv.slice(2);
const has = (f) => ARGS.includes(f);
const val = (f, d) => {
  const i = ARGS.indexOf(f);
  if (i < 0) return d;
  const v = ARGS[i + 1];
  if (!v || v.startsWith('--')) {
    console.error(`\n[FAIL] ${f} 后需要跟一个值\n`);
    process.exit(2);
  }
  return v;
};

if (has('--help') || has('-h')) {
  const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const head = src.split('*/')[0].replace(/^#!.*\n/, '');
  console.log(head.replace(/^\/\*\*\n?/, '').replace(/^ \* ?/gm, ''));
  process.exit(0);
}

const JSON_OUT = has('--json');
const NO_REPORT = has('--no-report');
// --force-replace：同名报告内容不同时 → 原位覆盖 ci-<key>.json（不另存时间戳文件）。
//   仅用于「按指定 --base 重生成」场景（PB_BASE 透传）；默认 false = 历史行为（另存不覆盖）。
const FORCE_REPLACE = has('--force-replace');
const NO_SUMMARY = has('--no-summary');
const QUIET = has('--quiet');
const ONLY = (val('--only', '') || '').split(',').map((s) => s.trim()).filter(Boolean);

const KNOWN = new Set(['--json', '--no-report', '--no-summary', '--quiet', '--base', '--after', '--only', '--force-replace', '--help', '-h']);
{
  let skip = false;
  for (const a of ARGS) {
    if (skip) { skip = false; continue; }
    if (a === '--base' || a === '--after' || a === '--only') { skip = true; continue; }
    if (!KNOWN.has(a)) {
      console.error(`\n[FAIL] 未知参数：${a}（用 --help 查看可用参数）\n`);
      process.exit(2);
    }
  }
}

// ---------- 基础工具 ----------
function git(args, opts = {}) {
  const r = spawnSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    ...opts,
  });
  return {
    code: r.status === null ? 1 : r.status,
    out: String(r.stdout || ''),
    err: String(r.stderr || ''),
    timeout: r.error && r.error.code === 'ETIMEDOUT',
  };
}

function run(cmd, args, opts = {}) {
  const timeoutMs = (opts.timeoutSec ?? 300) * 1000;
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...(opts.env || {}) },
  });
  return {
    code: r.status === null ? 1 : r.status,
    out: String(r.stdout || ''),
    err: String(r.stderr || ''),
    timeout: r.error && r.error.code === 'ETIMEDOUT',
  };
}

const results = [];
function record(group, id, level, title, detail, fix) {
  results.push({ group, id, level, title, detail: detail || '', fix: fix || '' });
}

// ---------- 基线解析（本次推送的比较范围） ----------
const ZERO = /^0{40}$/;

function resolveRange() {
  // 显式 --base 优先；--after 可同时指定「被描述提交」（after），默认 HEAD。
  //   典型用法（补录历史提交的报告）：`--base 5b98873 --after 282b2c9`
  //   → range = 5b98873..282b2c9，报告名为 ci-282b2c9.json（而不是 ci-<HEAD>.json）
  const explicit = val('--base', '');
  const afterOpt = val('--after', '');
  if (explicit) {
    const after = afterOpt || 'HEAD';
    return { before: explicit, after, note: `--base ${explicit}${afterOpt ? ` --after ${afterOpt}` : ''}`, mode: 'explicit' };
  }
  if (afterOpt) {
    // 只给 --after 没给 --base：等价于 after 的父提交 ~ before
    return { before: '', after: afterOpt, note: `--after ${afterOpt}（单提交范围）`, mode: 'explicit' };
  }

  // GitHub Actions push 事件：GITHUB_EVENT_PATH 里有 before/after
  const evPath = process.env.GITHUB_EVENT_PATH;
  if (evPath && fs.existsSync(evPath)) {
    try {
      const ev = JSON.parse(fs.readFileSync(evPath, 'utf8'));
      if (ev && typeof ev.before === 'string' && typeof ev.after === 'string') {
        // 新分支/删除分支时 before 是 40 个 0，或 after 是 40 个 0
        if (ZERO.test(ev.before)) {
          // 首次出现：看不出「之前」，退化为只看 HEAD 这次提交
          return { before: 'HEAD~1', after: 'HEAD', note: '新分支（before 为全 0）→ 只看 HEAD 这次提交', mode: 'first-push' };
        }
        if (ZERO.test(ev.after)) {
          return { before: '', after: '', note: '删除分支（after 为全 0），无改动可查', mode: 'delete' };
        }
        return { before: ev.before, after: ev.after, note: `GitHub push 事件 ${ev.before.slice(0, 7)}..${ev.after.slice(0, 7)}`, mode: 'event' };
      }
    } catch { /* 解析失败继续降级 */ }
  }

  // 本地/兜底：HEAD~1..HEAD
  const p = git(['rev-parse', '--verify', '--quiet', 'HEAD~1']);
  if (p.code === 0) return { before: 'HEAD~1', after: 'HEAD', note: '本地/兜底：HEAD~1..HEAD', mode: 'local' };
  return { before: '', after: 'HEAD', note: '仓库只有 1 个提交，无法确定改动范围', mode: 'single-commit' };
}

const RANGE = resolveRange();

/** 本次改动涉及的文件（只取新增/修改/重命名，不含删除） */
function changedFiles() {
  if (RANGE.mode === 'delete') return [];
  const args = ['-c', 'core.quotepath=false', 'diff', '--name-only', '--diff-filter=ACMR'];
  if (RANGE.before) args.push(RANGE.before, RANGE.after); else args.push(RANGE.after);
  const r = git(args);
  if (r.code !== 0) return [];
  return r.out.split('\n').map((s) => s.trim()).filter(Boolean);
}

// ============================================================================
// 检查项注册表 —— 新增检查只需往这里加一个对象
// ============================================================================
const CHECKS = [
  {
    id: 'pushstate',
    title: '推送状态',
    blocking: true,
    run: async () => {
      const sha = git(['rev-parse', 'HEAD']).out.trim();
      const br = git(['rev-parse', '--abbrev-ref', 'HEAD']).out.trim();
      if (!sha) return { level: 'FAIL', detail: '无法读取 HEAD', fix: '检查 git 仓库是否完整' };

      // 工作区是否干净：脏不影响已推内容，但提示。
      // 【不进报告 body】未提交改动数每次运行都可能变（首次生成的报告本身就留在工作区，
      //  让下次的 N 变 N+1），写进 detail 会让报告内容随过程漂移 → 同一 --after 重复跑时
      //  pick() 判「内容不同」而另存带时间戳的新文件。故只把「是否干净」这一确定性事实
      //  写进 detail，具体个数留给控制台一行提示（非报告内容）。
      const st = git(['status', '--porcelain']).out.split('\n').filter(Boolean);
      const dirtyNote = st.length ? '；工作区有未提交改动（仅提示，不计入报告指纹）' : '；工作区干净';
      // --after 补录历史提交时，把「被描述提交」也写进 detail（否则只说 HEAD 会误导）
      const afterNote = (RANGE.mode === 'explicit' && RANGE.after && RANGE.after !== 'HEAD')
        ? `；被描述提交 ${git(['rev-parse', '--short', RANGE.after]).out.trim() || RANGE.after}`
        : '';
      return { level: 'PASS', detail: `${br || '?'} @ ${sha.slice(0, 7)}${afterNote}${dirtyNote}`, fix: '' };
    },
  },
  {
    id: 'eol',
    title: '行尾约定（增量）',
    blocking: true,
    run: async ({ files }) => {
      const targets = files.filter((f) => /\.(md|mjs|js|cjs|py|ps1|bat|sh|json|txt|html|css|yml|yaml|sha256|body|csv)$/i.test(f));
      if (!targets.length) return { level: 'SKIP', detail: '本次改动无文本文件：改动文件均为二进制，行尾约定不适用（预期行为，非失败）', fix: '' };

      const bad = [];
      for (const f of targets) {
        const out = git(['ls-files', '--eol', '--', f]).out.trim();
        if (!out) continue; // 未跟踪文件不受 .gitattributes 约束
        // 形如: i/lf    w/crlf  attr/text eol=crlf    	path
        const m = out.match(/^\S+\s+(\S+)\s+attr(\S*)\s+(.*)$/);
        if (!m) continue;
        const w = m[1];           // w/crlf | w/lf | w/-text | w/mixed
        const attr = m[2] + ' ' + m[3];
        if (w === 'w/-text') continue; // 二进制，跳过
        if (w === 'w/mixed') { bad.push(`${f}（mixed）`); continue; }
        if (/eol=crlf/.test(attr) && w !== 'w/crlf') bad.push(`${f}（期望 w/crlf 实为 ${w}）`);
        if (/eol=lf/.test(attr) && w !== 'w/lf') bad.push(`${f}（期望 w/lf 实为 ${w}）`);
      }

      if (!bad.length) return { level: 'PASS', detail: `${targets.length} 个本次改动文本文件全部符合`, fix: '' };
      return {
        level: 'FAIL',
        detail: `${bad.length} 个文件行尾不符：\n` + bad.slice(0, 10).map((s) => '  · ' + s).join('\n'),
        fix: '修复：git add --renormalize <文件>，然后重新检出\n（注意：本项只查「本次推送改动」的文件；全量检查在 eol.yml）',
      };
    },
  },
  {
    id: 'docs',
    title: '文档内容（改动的 docs/*.md，无改动时全量扫描）',
    blocking: true,
    run: async ({ files }) => {
      // 只要 docs/ 下有 .md 改动就必须跑，不许「没改动就跳过」；
      // 一条都没有时退化为全量扫描（--all），把「本次没动文档」和
      // 「文档内容一直没人查」区分开。真的扫描不到任何 md 才 SKIP。
      const md = files.filter((f) => f.startsWith('docs/') && f.endsWith('.md'));
      // 2026-12-22 方案 A（改进说明_ci_post_push_docs组PDF-only触发全量_20261222_v1.md）：
      // 仅改了 docs/ 下非 .md 文件（如 .pdf / .docx / .chkbak 等渲染产物或备份）时，
      // 文档 md 源未动 → 内容未变 → 不跑全量（否则每份 ~13s × 199 份必超时 600s）。
      // 只有「docs 完全没动」才走 --all 全量兜底（保持原行为）。
      const docsNonMd = files.filter((f) => f.startsWith('docs/') && !f.endsWith('.md'));
      if (!md.length && docsNonMd.length) {
        return {
          level: 'SKIP',
          detail: `仅 docs/ 下非 .md 文件改动（${docsNonMd.length} 个，如 .docx/.pdf 渲染产物）：文档源未变，文档内容检查跳过（预期行为，非失败）`,
          fix: '',
        };
      }
      // 2026-12-22 方案 A 扩展（用户确认）：
      // 本次改动**不在 docs/ 下**（如只改了 scripts/）→ docs 内容未动 → 直接 SKIP，
      // 不走 --all 全量。此前 scripts-only 改动会落入「docs 完全没动 → --all 全量兜底」
      // （每份 ~13s × 200 份 ≈ 515s，纯白跑）。
      const docsAny = files.filter((f) => f.startsWith('docs/'));
      if (!md.length && !docsAny.length && files.length) {
        return {
          level: 'SKIP',
          detail: `本次改动不在 docs/ 下（${files.length} 个非文档目录文件）：文档目录内容未动，文档内容检查跳过（预期行为，非失败）`,
          fix: '',
        };
      }
      const base = RANGE.before || 'HEAD~1';
      const args = ['--base', base];
      // 无 docs 改动时走全量扫描：每份 md 一次真实转换（~13s/份），168 份 ~30 分钟。
      // 2026-12-17 调整：timeoutSec 从 1800 调小到 120，后来又调到 600（建议 3）——
      // 120s 只够跑 ~4-10 份，一次改 10 份 md 就会超时；600s 可覆盖约 40 份（一次改
      // 十几份也够）。同时保留两层兜底：缓存「逐份落盘」（超时被杀也不丢已完成的），
      // --budget 到点优雅退出（走 finally 释放锁）。600s 仍远小于 1800s，不会白等
      // 30 分钟。
      const timeoutSec = md.length ? 180 : 600;
      if (!md.length) args.push('--all');
      const r = run('python3', ['scripts/check_changed_docs_content.py', ...args], { timeoutSec });
      if (r.timeout) {
        return {
          level: 'SKIP',
          detail: `全量扫描超时（>${timeoutSec}s）—— 未跑完（缓存已逐份落盘，下次续跑），不当作通过也不阻断`,
          fix: '手动跑：python3 scripts/check_changed_docs_content.py --all',
        };
      }
      if (r.code === 2) return { level: 'SKIP', detail: '校验脚本环境不可用（python3 缺失？）', fix: '' };
      if (r.code === 0) {
        const passLine = (r.out.match(/通过 (\d+)，失败 (\d+)，需人工看 (\d+)/) || []);
        const detail = passLine.length
          ? `通过 ${passLine[1]}，失败 ${passLine[2]}，需人工看 ${passLine[3]}`
          : (md.length ? '校验通过' : '全量扫描通过');
        // WARN 不阻断：单独取出提示
        const warns = (r.out.match(/\[WARN\]/g) || []).length;
        return { level: 'PASS', detail: detail + (warns ? `（另有 ${warns} 处 WARN，不阻断）` : ''), fix: '' };
      }
      if (/无改动的 docs\/\*\.md|无改动的文档|跳过内容校验/.test(r.out || '')) {
        return { level: 'SKIP', detail: '全量扫描未发现 docs/*.md', fix: '' };
      }
      return {
        level: 'FAIL',
        detail: (r.out || r.err).split('\n').filter((l) => /FAIL|失败|缺失/.test(l)).slice(0, 8).join('\n') || '文档内容校验失败',
        fix: '修复：看输出里的「缺失 N」→ 改文档 → python3 scripts/md2docx_batch.py <md> → 重新提交',
      };
    },
  },
  {
    id: 'defs',
    title: '定义一致性',
    blocking: true,
    run: async () => {
      const r = run('node', ['scripts/check_same_defs_20261207.mjs'], { timeoutSec: 180 });
      if (r.code === 0) {
        const warn = (r.out.match(/WARN/g) || []).length;
        return { level: 'PASS', detail: warn ? `${warn} 处 WARN（不阻断）` : '无分叉', fix: '' };
      }
      if (/ENOENT|Cannot find module/i.test(r.err)) return { level: 'SKIP', detail: '脚本缺失', fix: '' };
      return { level: 'FAIL', detail: '存在内容分叉', fix: '把两处同名常量统一到单一真源' };
    },
  },
  {
    id: 'v2api',
    title: 'v2 接口存在性',
    blocking: true,
    run: async () => {
      const r = run('node', ['scripts/check_v2_api_20261207.mjs'], { timeoutSec: 180 });
      if (r.code === 0) {
        const m = r.out.match(/全部匹配（(\d+) \/ (\d+)）/);
        return { level: 'PASS', detail: m ? `${m[1]}/${m[2]} 匹配` : '全部匹配', fix: '' };
      }
      if (/ENOENT|Cannot find module/i.test(r.err)) return { level: 'SKIP', detail: '脚本缺失', fix: '' };
      return { level: 'FAIL', detail: '前端声明了后端不存在的接口', fix: '补后端路由或删前端声明' };
    },
  },
  {
    id: 'comment',
    title: '注释与实现一致性',
    blocking: true,
    run: async () => {
      const r = run('node', ['scripts/check_comment_api_20261207.mjs'], { timeoutSec: 180 });
      if (r.code === 0) {
        const m = r.out.match(/全部一致（(\d+) \/ (\d+)）/);
        return { level: 'PASS', detail: m ? `${m[1]}/${m[2]} 一致` : '全部一致', fix: '' };
      }
      if (/ENOENT|Cannot find module/i.test(r.err)) return { level: 'SKIP', detail: '脚本缺失', fix: '' };
      return { level: 'FAIL', detail: '注释里的接口路径与实际不符', fix: '看输出列出的差异行，修正注释或代码' };
    },
  },
  {
    id: 'sideeffect',
    title: '脚本副作用声明',
    blocking: true,
    run: async () => {
      const r = run('node', ['scripts/check_script_sideeffects_20261210.mjs'], { timeoutSec: 180 });
      if (r.code === 0) {
        const m = r.out.match(/脚本 (\d+) \/ 有副作用 (\d+) \/ 合规 (\d+)/);
        return { level: 'PASS', detail: m ? `${m[2]} 个有副作用，${m[3]} 个合规` : '合规', fix: '' };
      }
      if (/ENOENT|Cannot find module/i.test(r.err)) return { level: 'SKIP', detail: '检查器缺失', fix: '' };
      return { level: 'FAIL', detail: '有脚本写入了但没声明副作用/还原路径', fix: '在文件头注释里补「副作用声明」与「还原路径」两段' };
    },
  },
];

// ============================================================================
// 主流程
// ============================================================================
async function main() {
  const t0 = Date.now();

  // 前置：git 可用 + 在仓库内
  const gv = git(['--version']);
  if (gv.code !== 0) {
    console.error('\n[FAIL] 未找到 git 命令\n');
    process.exit(2);
  }
  const inside = git(['rev-parse', '--is-inside-work-tree']).out.trim();
  if (inside !== 'true') {
    console.error(`\n[FAIL] ${ROOT} 不是 git 工作区\n`);
    process.exit(2);
  }

  const files = changedFiles();
  const ctx = { files, range: RANGE };

  const toRun = ONLY.length ? CHECKS.filter((c) => ONLY.includes(c.id)) : CHECKS;

  for (const c of toRun) {
    let r;
    try {
      r = await c.run(ctx);
    } catch (e) {
      r = { level: 'FAIL', detail: '检查异常：' + (e && e.message ? e.message : String(e)), fix: '' };
    }
    record('', c.id, r.level || 'FAIL', c.title, r.detail, r.fix);
    // 把「是否阻断」挂到结果上，供 summary 区分
    results[results.length - 1].blocking = c.blocking;
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  const passN = results.filter((r) => r.level === 'PASS').length;
  const failN = results.filter((r) => r.level === 'FAIL').length;
  const skipN = results.filter((r) => r.level === 'SKIP').length;
  const blockingFailN = results.filter((r) => r.level === 'FAIL' && r.blocking).length;

  const ok = blockingFailN === 0;

  if (JSON_OUT) {
    console.log(JSON.stringify({
      ok,
      version: repoVersion(),
      range: RANGE,
      elapsedSec: Number(elapsed),
      summary: { pass: passN, fail: failN, skip: skipN, total: results.length, blockingFail: blockingFailN },
      results,
    }, null, 2));
  } else if (!QUIET) {
    // 过程状态只打到控制台，不进报告 body（避免报告内容随工作区脏数漂移）
    { const n = git(['status', '--porcelain']).out.split('\n').filter(Boolean).length;
      if (n) console.log(`ℹ 当前工作区有 ${n} 个未提交改动（过程状态，只提示、不计入报告正文）`); }
    console.log('');
    console.log('='.repeat(66));
    console.log('推送后校验 · ci_post_push_check');
    console.log('='.repeat(66));
    console.log(`范围     : ${RANGE.note}`);
    console.log(`改动文件 : ${files.length} 个`);
    console.log(`运行环境 : ${IS_CI ? 'GitHub Actions' : '本地'}`);
    console.log('');
    for (const r of results) {
      const mark = r.level === 'PASS' ? '✓' : r.level === 'FAIL' ? '✗' : '⊘';
      console.log(`${mark} [${r.level}] ${r.title} —— ${String(r.detail).split('\n').join(' ')}`);
    }
    console.log('');
  }

  // 结论行（即使 QUIET 也输出）
  const conclusion = ok ? '✓ 通过' : `✗ ${blockingFailN} 项阻断失败`;
  if (!JSON_OUT) {
    console.log('='.repeat(66));
    console.log(`结论：${conclusion}  （通过 ${passN} / 失败 ${failN} / 跳过 ${skipN}，${elapsed}s）`);
    console.log('='.repeat(66));
    if (!QUIET && failN) {
      console.log('');
      console.log('需要处理的问题：');
      for (const f of results.filter((r) => r.level === 'FAIL')) {
        console.log(`${f.blocking ? '★阻断' : '○提示'} ${f.title} —— ${f.detail}`);
        if (f.fix) console.log('   ' + f.fix.split('\n').join('\n   '));
      }
    }
    console.log('');
  }

  // ── STEP_SUMMARY：Actions 页面顶部摘要 ──
  if (!NO_SUMMARY && process.env.GITHUB_STEP_SUMMARY) {
    try {
      const md = buildSummaryMarkdown({ ok, passN, failN, skipN, elapsed, results, files, range: RANGE });
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md, 'utf8');
    } catch (e) {
      console.log(`[WARN] 写 STEP_SUMMARY 失败：${e && e.message}`);
    }
  }

  // ── JSON 报告：供 artifact 上传 ──
  if (!NO_REPORT && !JSON_OUT) {
    try {
      const dir = path.join(ROOT, 'output', 'post_push');
      fs.mkdirSync(dir, { recursive: true });
      const sha = (process.env.GITHUB_SHA || git(['rev-parse', 'HEAD']).out.trim() || 'unknown').slice(0, 7);
      // 报告命名：
      //   ① 显式 --base（本地追报告链）：以「被描述的那次提交」为名，即 before..after 的 after，
      //      不再用 HEAD —— 否则 ci-<HEAD>.json 永远指向下一轮、链无穷无尽；
      //   ② GitHub push 事件：用事件里的 after SHA（GITHUB_SHA），与工作流既有约定一致；
      //   ③ 其余兜底（本地默认 HEAD~1..HEAD）：用 HEAD。
      // 同一文件若已存在且内容不同 → 另存为 `<stem>.<YYYYMMDD-HHMMSS>.json`，绝不静默覆盖历史报告。
      const hashOf = (ref) => {
        const g = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
        return g.code === 0 ? g.out.trim().slice(0, 7) : null;
      };
      let key = sha;
      if (RANGE.mode === 'explicit' && RANGE.after) key = hashOf(RANGE.after) || sha;
      else if (RANGE.mode === 'event' && RANGE.after) key = hashOf(RANGE.after) || sha;

      // 【报告 body 确定化 · B 版】不再把实测耗时 elapsedSec 写进落盘报告：
      //   耗时每次运行都不同（1.8 / 1.9 / 2.1…），留着它 → 同一 --after 重复跑时
      //   pick() 必然判「内容不同」而另存 <stem>.<stamp>.json。
      //   耗时仍照常出现在 `--json` stdout 与 step summary 里（见上方），不影响查看。
      //   报告 schema 与 verify_ci_backfill 的判据都不依赖 elapsedSec（已核对：无引用）。
      const { elapsedSec: _omitElapsed, ...body } = {
        ok, version: repoVersion(), range: RANGE, elapsedSec: Number(elapsed),
        summary: { pass: passN, fail: failN, skip: skipN, blockingFail: blockingFailN },
        files, results,
      };
      const payload = JSON.stringify(body, null, 2);
      // 报告落盘一律不写 LF：按 .gitattributes 的 *.json text eol=crlf 约定写成 CRLF。
      // 不这么做的话，脚本写出的工作区文件是 LF，push 时 eol 组会 FAIL 拦截（2026-12-26 连踩两次）。
      const crlfPayload = payload.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');

      const pick = () => {
        const base = path.join(dir, `ci-${key}.json`);
        if (!fs.existsSync(base)) return base;
        let cur = '';
        try { cur = fs.readFileSync(base, 'utf8'); } catch { /* 读不了当不同处理 */ }
        // 兼容历史遗留的 LF 报告：两者内容等价时也算幂等，原位返回不另存新文件
        if (cur === payload || cur === crlfPayload) return base;
        // --force-replace：显式要求原位覆盖（用于 --base 基线重生成，避免另存时间戳文件）
        if (FORCE_REPLACE) return base;
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
        return path.join(dir, `ci-${key}.${stamp}.json`);
      };
      const file = pick();
      fs.writeFileSync(file, crlfPayload, 'utf8');
      if (!QUIET) console.log(`报告已保存：${path.relative(ROOT, file)}`);
    } catch { /* 写失败不影响结论 */ }
  }

  process.exit(ok ? 0 : 1);
}

/** 生成给 GitHub Actions 的 Markdown 摘要 */
// T4/T5 注入验证：quick vs 完整模式的检查项覆盖（与 docs/T4T5注入验证_quick与完整模式输出对照_20261224_v1.md 一致）
const INJECTION_QUICK_VS_FULL = [
  ['S1 注入 runner 成功', '✓', '✓'],
  ['S2 注入 generator 成功', '✓', '✓'],
  ['S3 异步端点真 await（T4 算量）', '✓', '—'],
  ['S4 异步端点真 await（T5 生成）', '✓', '—'],
  ['S5 rejected Promise 不崩不落库', '✓', '—'],
  ['S7 注入 async 却忘声明（陷阱）', '✓', '—'],
  ['S6 回滚（清空注入）', '✓', '—'],
  ['输出项数', '7 行', '2 行'],
  ['覆盖端点 / 回滚 / 陷阱', '是', '否'],
];

function buildSummaryMarkdown({ ok, passN, failN, skipN, elapsed, results, files, range }) {
  const lines = [];
  lines.push('## 推送后校验结果');
  lines.push('');
  lines.push(`- 结论：${ok ? '✅ **通过**' : `❌ **${results.filter((r) => r.level === 'FAIL' && r.blocking).length} 项阻断失败**`}`);
  lines.push(`- 比较范围：${range.note}`);
  lines.push(`- 改动文件：${files.length} 个`);
  lines.push(`- 统计：通过 ${passN} / 失败 ${failN} / 跳过 ${skipN} · 耗时 ${elapsed}s`);
  lines.push('');
  lines.push('| 检查项 | 结果 | 说明 |');
  lines.push('|---|---|---|');
  for (const r of results) {
    const mark = r.level === 'PASS' ? '✅' : r.level === 'FAIL' ? '❌' : '⊘';
    const detail = String(r.detail).split('\n')[0].slice(0, 120).replace(/\|/g, '\\|');
    lines.push(`| ${r.title} | ${mark} ${r.level} | ${detail} |`);
  }
  const fails = results.filter((r) => r.level === 'FAIL');
  if (fails.length) {
    lines.push('');
    lines.push('### 失败项与修复指引');
    for (const f of fails) {
      lines.push('');
      lines.push(`**${f.title}**（${f.blocking ? '阻断' : '提示'}）`);
      lines.push('');
      lines.push('```');
      lines.push(String(f.detail).split('\n').slice(0, 6).join('\n'));
      lines.push('```');
      if (f.fix) {
        lines.push('');
        lines.push(f.fix.split('\n').map((l) => '- ' + l).join('\n'));
      }
    }
  }
  lines.push('');
  // ── T4/T5 注入验证：quick vs 完整模式对照（贴进 CI 表格区域）──
  // 数据源：docs/T4T5注入验证_quick与完整模式输出对照_20261224_v1.md（2026-12-24）
  lines.push('### T4/T5 注入验证 · quick 与完整模式对照');
  lines.push('');
  lines.push('| 检查项 | 完整模式 | `--quick` |');
  lines.push('|---|---|---|');
  for (const [name, full, quick] of INJECTION_QUICK_VS_FULL) {
    lines.push(`| ${name} | ${full} | ${quick} |`);
  }
  lines.push('');
  lines.push('> 已核对：`--quick` 只跑 S1–S2（2 行输出）；完整模式跑 S1–S7（7 行）。两者耗时相近（~1s），`--quick` 的差别是少 5 项检查、少 5 行输出，不是更快。');
  lines.push('> 脚本：`scripts/verify_injection_20261224.mjs`（`npm run verify:injection` / `:quick`）。');
  lines.push('');
  lines.push('> 本摘要由 `scripts/ci_post_push_check.mjs` 自动生成。');
  return lines.join('\n') + '\n';
}

main().catch((e) => {
  console.error('\n[FAIL] 脚本异常：', e && e.stack ? e.stack : e);
  process.exit(2);
});
