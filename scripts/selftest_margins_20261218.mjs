#!/usr/bin/env node
/**
 * `check:margins`（scripts/check_margins_20261207.mjs）的**自检** —— 补齐覆盖率缺口
 *
 * 为什么需要：
 *   check_margins 比对 Word 页边距（docx 的 pgMar）与 PDF（md2pdf.py 的 PAGE_MARGIN 常量），
 *   是「三件套版心一致」的唯一判据。它坏掉的表现很隐蔽：
 *     - 判据被改宽（比如只比 top/left，或容差放大）→ 全绿，但版心其实不一致；
 *     - 多节文档只取第一节 / 只取最后一节 → 漏报；
 *     - 页脚距 12.5mm 的校验被删 → 页码位置不一致无人发现；
 *     - pypdfium2 没装 → PDF 读取全部失败，却以「不一致」的形式退出 1（把环境问题
 *       误报成判据问题）。
 *
 * 被检对象没有导出纯函数、ROOT = process.cwd()、直接 main()。因此走沙箱：
 *   复制检查器到 <tmp>/scripts/check_margins_20261207.mjs，铺 shared/doc_pattern.js
 *   与 scripts/md2pdf.py（含 PAGE_MARGIN 常量），造最小 docx（手写 OOXML）
 *   + 最小 PDF（reportlab 生成 1 页文字），以沙箱为 cwd 执行副本。
 *
 * 覆盖：
 *   L1 门禁：检查器存在、依赖（python3 / pypdfium2 / reportlab）可用、能产出「结果：…」
 *   L2 判据（正反都要）：
 *     ① 正常对（docx pgMar=963 crlf≈17mm，footer=709≈12.5mm）→ ✓ 且退出码 0
 *     ② 边距不符（pgMar=920 → 16.23mm）→ ✗ 且退出码 1
 *     ③ 页脚距不符（footer=851 → 15.0mm）→ ✗（footerOk=false）
 *     ④ 多节不一致（两节 pgMar 不同）→ ✗（sect_diff>0）
 *     ⑤ 缺 docx 文件 → 报「缺 docx」且计 bad
 *   L3 输出/退出码：文本含「结果：N 份一致」；有 bad → 退出码 1、全 ✓ → 0；
 *      PAGE_MARGIN 常量被正确读出（打印 17 mm）
 *   L4 确定性：同一对夹具连跑两次输出一致
 *
 * 退出码：
 *   0 全部通过 / 1 判据或行为不符 / 2 被测检查器或环境不可用（pypdfium2 缺失等）
 *
 * ⚠️ 只写 os.tmpdir() 下的临时目录，不碰仓库内任何文件；finally 清理。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECKER = path.join(ROOT, 'scripts', 'check_margins_20261207.mjs');
const MD2PDF = path.join(ROOT, 'scripts', 'md2pdf.py');
const DOC_PATTERN = path.join(ROOT, 'shared', 'doc_pattern.js');

let pass = 0;
const fails = [];
function check(ok, name, detail = '') {
  if (ok) { pass++; return; }
  fails.push(detail ? `${name} —— ${detail}` : name);
}

const PY = process.platform === 'win32' ? 'python' : 'python3';

function childEnv() {
  const env = { ...process.env };
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']) delete env[k];
  return env;
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 120000, env: childEnv() });
  return { status: r.status === null ? -1 : r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/* ---------- 夹具构造 ---------- */

/** 手写最小 docx：word/document.xml 带给定 pgMar/footer 与节数 */
function makeDocx(dir, name, { pgMar = 963, footer = 709, sections = 1 } = {}) {
  const sect = [];
  for (let i = 0; i < sections; i++) {
    const left = i === 0 ? pgMar : pgMar + 100; // 第二节故意不同 → 制造 sect_diff
    sect.push(`<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="${pgMar}" w:right="${pgMar}" w:bottom="${pgMar}" w:left="${left}" w:header="851" w:footer="${footer}" w:gutter="0"/></w:sectPr>`);
  }
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>hello</w:t></w:r></w:p>
${sect.join('\n')}
</w:body></w:document>`;
  // 用 python zipfile 写（node 无内建 zip 写库）
  const py = `
import zipfile
z = zipfile.ZipFile(${JSON.stringify(path.join(dir, name))}, 'w', zipfile.ZIP_DEFLATED)
z.writestr('word/document.xml', ${JSON.stringify(xml)})
z.close()
`;
  const r = run(PY, ['-c', py], dir);
  if (r.status !== 0) throw new Error('makeDocx 失败: ' + (r.stderr || r.stdout));
  return path.join(dir, name);
}

/** 用 reportlab 造一页带文字的 PDF */
function makePdf(dir, name) {
  const py = `
from reportlab.pdfgen import canvas
c = canvas.Canvas(${JSON.stringify(path.join(dir, name))})
c.drawString(72, 700, "Hello PDF")
c.save()
`;
  const r = run(PY, ['-c', py], dir);
  if (r.status !== 0) throw new Error('makePdf 失败: ' + (r.stderr || r.stdout));
  return path.join(dir, name);
}

/* ---------- 沙箱 ---------- */

const tmpDirs = [];
function makeSandbox(tag) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `wb_selftest_margins_${tag}_`));
  tmpDirs.push(root);
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'shared'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.copyFileSync(CHECKER, path.join(root, 'scripts', 'check_margins_20261207.mjs'));
  fs.copyFileSync(DOC_PATTERN, path.join(root, 'shared', 'doc_pattern.js'));
  fs.copyFileSync(MD2PDF, path.join(root, 'scripts', 'md2pdf.py'));
  return root;
}

function runChecker(root, args) {
  return run(process.execPath, [path.join(root, 'scripts', 'check_margins_20261207.mjs'), ...args], root);
}

try {
  // ── L1 门禁 ──────────────────────────────────────────────
  check(fs.existsSync(CHECKER), 'L1 检查器脚本存在');
  check(fs.existsSync(MD2PDF), 'L1 md2pdf.py 存在（PAGE_MARGIN 真源）');
  check(fs.existsSync(DOC_PATTERN), 'L1 shared/doc_pattern.js 存在');
  const dep = run(PY, ['-c', 'import pypdfium2, reportlab; print("OK")'], ROOT);
  if (dep.status !== 0) {
    console.error('[selftest:margins] 环境依赖缺失：pypdfium2 / reportlab 不可用。');
    console.error('  安装：' + PY + ' -m pip install pypdfium2 reportlab');
    console.error('  原始错误：' + (dep.stderr || dep.stdout).slice(0, 300));
    process.exit(2);
  }
  check(true, 'L1 python 环境可用（pypdfium2 + reportlab）');
  // PAGE_MARGIN 能被读出来
  const m = fs.readFileSync(MD2PDF, 'utf8').match(/PAGE_MARGIN\s*=\s*([\d.]+)\s*\*\s*mm/);
  check(!!m && parseFloat(m[1]) > 0, 'L1 md2pdf.py 含 PAGE_MARGIN 常量', m && m[0]);
  const MARGIN = m ? parseFloat(m[1]) : 17;
  // mm→twips
  const twips = (mm) => Math.round(mm * 1440 / 25.4);

  // ── ① 正常对 ───────────────────────────────────────────
  {
    const root = makeSandbox('ok');
    const docx = makeDocx(path.join(root, 'docs'), 'ok_20261218_v1.docx', { pgMar: twips(MARGIN), footer: twips(12.5) });
    const pdf = makePdf(path.join(root, 'docs'), 'ok_20261218_v1.pdf');
    const r = runChecker(root, [docx, pdf]);
    check(r.status === 0, '① 正常对退出码 0', `实际 ${r.status}；${r.stdout.slice(-200)}`);
    check(/结果：1 份一致，0 份不一致/.test(r.stdout), '① 文本含「1 份一致」', r.stdout.slice(-200));
    check(r.stdout.includes('✓ ok_20261218_v1'), '① 行首 ✓', r.stdout.slice(0, 400));
    check(r.stdout.includes('PAGE_MARGIN = ' + MARGIN + ' mm'), '① 打印 PAGE_MARGIN 常量', r.stdout.slice(0, 200));
  }

  // ── ② 边距不符（pgMar 偏小 1mm）──────────────────────────
  {
    const root = makeSandbox('bad');
    const wrong = twips(MARGIN - 1); // 16mm vs 17mm → 差异 1mm > 0.1 容差
    const docx = makeDocx(path.join(root, 'docs'), 'bad_20261218_v1.docx', { pgMar: wrong, footer: twips(12.5) });
    const pdf = makePdf(path.join(root, 'docs'), 'bad_20261218_v1.pdf');
    const r = runChecker(root, [docx, pdf]);
    check(r.status === 1, '② 边距不符退出码 1', `实际 ${r.status}`);
    check(/结果：0 份一致，1 份不一致/.test(r.stdout), '② 文本含「1 份不一致」', r.stdout.slice(-200));
    check(r.stdout.includes('✗ bad_20261218_v1'), '② 行首 ✗', r.stdout.slice(0, 300));
  }

  // ── ③ 页脚距不符（footer=851 → 15mm）──────────────────
  {
    const root = makeSandbox('footer');
    const docx = makeDocx(path.join(root, 'docs'), 'ft_20261218_v1.docx', { pgMar: twips(MARGIN), footer: twips(15) });
    const pdf = makePdf(path.join(root, 'docs'), 'ft_20261218_v1.pdf');
    const r = runChecker(root, [docx, pdf]);
    check(r.status === 1, '③ 页脚距不符退出码 1', `实际 ${r.status}`);
    check(r.stdout.includes('页脚距应为 12.5') || r.stdout.includes('✗ ft_20261218_v1'), '③ 提示页脚距问题', r.stdout.slice(-300));
  }

  // ── ④ 多节不一致（sections=2，第二节 left 不同）────────
  {
    const root = makeSandbox('sect');
    const docx = makeDocx(path.join(root, 'docs'), 'sect_20261218_v1.docx', { pgMar: twips(MARGIN), footer: twips(12.5), sections: 2 });
    const pdf = makePdf(path.join(root, 'docs'), 'sect_20261218_v1.pdf');
    const r = runChecker(root, [docx, pdf]);
    check(r.status === 1, '④ 多节不一致退出码 1', `实际 ${r.status}`);
    check(r.stdout.includes('多节设置不一致'), '④ 提示「多节设置不一致」', r.stdout.slice(-300));
  }

  // ── ⑤ 缺 docx ─────────────────────────────────────────
  {
    const root = makeSandbox('missing');
    const pdf = makePdf(path.join(root, 'docs'), 'nope_20261218_v1.pdf');
    const r = runChecker(root, [path.join(root, 'docs', 'nope_20261218_v1.docx'), pdf]);
    check(r.status === 1, '⑤ 缺 docx 退出码 1', `实际 ${r.status}`);
    check(r.stdout.includes('缺 docx'), '⑤ 报「缺 docx」', r.stdout.slice(0, 300));
  }

  // ── L4 确定性 ─────────────────────────────────────────
  {
    const root = makeSandbox('det');
    const docx = makeDocx(path.join(root, 'docs'), 'det_20261218_v1.docx', { pgMar: twips(MARGIN), footer: twips(12.5) });
    const pdf = makePdf(path.join(root, 'docs'), 'det_20261218_v1.pdf');
    const a = runChecker(root, [docx, pdf]);
    const b = runChecker(root, [docx, pdf]);
    check(a.stdout === b.stdout && a.status === b.status, 'L4 连跑两次输出一致');
  }
} catch (e) {
  console.error('[selftest:margins] 自身异常：', e && e.stack ? e.stack : e);
  for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  process.exit(2);
}

for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }

const buf = fs.readFileSync(CHECKER);
const md5 = createHash('md5').update(buf).digest('hex');
console.log(`[selftest:margins] ${pass} 通过 / ${fails.length} 失败`);
for (const f of fails) console.log('  ✗ ' + f);
console.log(`[selftest:margins] 被测文件 md5=${md5} size=${buf.length}`);
process.exit(fails.length ? 1 : 0);
