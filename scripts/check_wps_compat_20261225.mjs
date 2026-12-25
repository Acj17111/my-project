#!/usr/bin/env node
/**
 * scripts/check_wps_compat_20261225.mjs —— Word(.docx) → WPS 迁移前的「兼容性检查清单」（只读）
 *
 * 用途：把 docx 迁到 WPS 用之前，逐项自动检查「WPS 打开时最容易出问题的要素」，
 * 给出 PASS / WARN / FAIL 与人工修复建议，替代肉眼逐份打开。
 *
 * 检查什么（8 项）：
 *   C1 文件完整性      docx 是合法 zip，含 word/document.xml
 *   C2 页面 A4         纸张 210×297mm（WPS 默认也是 A4；若为 Letter 会分页偏移）
 *   C3 页边距           四边 17mm 左右（窄边距在 WPS 里易与默认冲突）
 *   C4 字体             文档用到的字体是否在 WPS 常见内置集里（微软雅黑/黑体/等线等）；
 *                      不在 → WARN（WPS 会做字体替换，需人工确认）
 *   C5 表格              表数 + 是否用固定列宽（tblLayout=fixed 或 tblGrid 非均分）；固定列宽 → WPS 不易被自动压缩
 *   C6 目录/域          是否有 TOC 域（`TOC \o`）、PAGE/NUMPAGES、bookmarkStart（跳转依赖）
 *   C7 导航样式          是否用 Heading 1/2/3（WPS 导航窗格 / 自动目录靠它）
 *   C8 图片              有图片则提示「建议嵌入型，不用浮动」（WPS 浮动定位与 Word 有差异）
 *
 * 用法：
 *   node scripts/check_wps_compat_20261225.mjs                  # 检查 docs/ 下全部 docx（全量，默认排除 ~$ 临时文件）
 *   node scripts/check_wps_compat_20261225.mjs <file.docx> ...  # 指定若干文件
 *   node scripts/check_wps_compat_20261225.mjs --json           # 机器可读
 *   node scripts/check_wps_compat_20261225.mjs --list           # 只列有 WARN/FAIL 的文件
 *   node scripts/check_wps_compat_20261225.mjs --help
 *
 * 退出码（与仓内其它检查器一致）：
 *   0  全部通过（WARN 不算失败）
 *   1  有 FAIL（如文件不是合法 docx）
 *   2  环境问题（参数错误、读文件失败）
 *
 * 只读：不写任何文件、不改 docx、不提交。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = path.join(ROOT, 'docs');

const ARGS = process.argv.slice(2);
const has = (f) => ARGS.includes(f);

if (has('--help') || has('-h')) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')
    .split('\n').slice(1, 60).join('\n').replace(/^ \* ?/gm, ''));
  process.exit(0);
}

const AS_JSON = has('--json');
const LIST_ONLY = has('--list');

// ── 极简 zip 读取 ──────────────────────────────────────────────
// 用 Node 内置 zlib 解压 deflate；不引第三方依赖（仓库检查器约定零依赖）。
import zlib from 'node:zlib';

function readZip(file) {
  const buf = fs.readFileSync(file);
  // 找 EOCD（End of Central Directory）
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const total = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < total; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    // 本地文件头 → 数据偏移
    const lhNameLen = buf.readUInt16LE(localOff + 26);
    const lhExtraLen = buf.readUInt16LE(localOff + 28);
    const dataOff = localOff + 30 + lhNameLen + lhExtraLen;
    const raw = buf.subarray(dataOff, dataOff + compSize);
    let data;
    try {
      data = method === 0 ? raw : zlib.inflateRawSync(raw);
    } catch { data = Buffer.alloc(0); }
    entries.set(name, data);
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// ── 在 XML 里找东西（正则足够，这是检查器不是解析器）──────────
const pick = (xml, re) => (xml.match(re) || []);

const WPS_FONTS = new Set([
  'microsoft yahei', '微软雅黑', 'simhei', '黑体', 'simsun', '宋体', 'dengxian', '等线', 'courier',
  'fangsong', '仿宋', 'kaiti', '楷体', 'simkai', 'simfang', 'consolas', 'courier new',
  'calibri', 'arial', 'times new roman', 'segoe ui', '宋体', '宋体-简', '等线 light',
]);

function checkOne(file) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const res = { file: rel, size: 0, checks: [], warn: 0, fail: 0 };
  const push = (id, level, detail, fix) => {
    res.checks.push({ id, level, detail, fix: fix || '' });
    if (level === 'WARN') res.warn++;
    if (level === 'FAIL') res.fail++;
  };

  let st;
  try { st = fs.statSync(file); } catch (e) {
    push('C1 文件完整性', 'FAIL', `读不到文件：${e.message}`, '确认路径');
    return res;
  }
  res.size = st.size;

  const entries = readZip(file);
  if (!entries || !entries.has('word/document.xml')) {
    push('C1 文件完整性', 'FAIL', '不是合法 docx（缺 word/document.xml 或 zip 损坏）', '用 Word/WPS 打开另存为 .docx');
    return res;
  }
  push('C1 文件完整性', 'PASS', `zip 合法，含 word/document.xml（${entries.size} 个 part）`, '');

  const doc = entries.get('word/document.xml').toString('utf8');
  const styles = entries.has('word/styles.xml') ? entries.get('word/styles.xml').toString('utf8') : '';
  const footerText = [...entries.keys()].filter((n) => /^word\/footer\d*\.xml$/.test(n))
    .map((n) => entries.get(n).toString('utf8')).join('\n');
  const all = doc + '\n' + styles + '\n' + footerText;

  // C2 页面尺寸
  const pgSz = pick(doc, /<w:pgSz[^/]*w:w="(\d+)"[^/]*w:h="(\d+)"/).length ? doc.match(/<w:pgSz[^/]*w:w="(\d+)"[^/]*w:h="(\d+)"/) : null;
  if (pgSz) {
    const w = Number(pgSz[1]), h = Number(pgSz[2]);
    // A4 = 11906 × 16838 twips
    if (Math.abs(w - 11906) <= 20 && Math.abs(h - 16838) <= 20) {
      push('C2 页面 A4', 'PASS', `A4（${w}×${h} twips）`, '');
    } else {
      push('C2 页面 A4', 'WARN', `非 A4（${w}×${h} twips）`, 'WPS 默认 A4，换纸会导致分页偏移；建议改 A4');
    }
  } else {
    push('C2 页面 A4', 'WARN', '未找到 pgSz（可能用默认 Letter）', '检查页面设置');
  }

  // C3 页边距
  const pgMar = doc.match(/<w:pgMar[^/]*w:top="(\d+)"[^/]*w:right="(\d+)"[^/]*w:bottom="(\d+)"[^/]*w:left="(\d+)"/);
  if (pgMar) {
    const [t, r, b, l] = pgMar.slice(1, 5).map(Number);
    if (t === 964 && r === 964 && b === 964 && l === 964) {
      push('C3 页边距', 'PASS', '四边 17mm（964 twips）', '');
    } else if (t === 1440 && r === 1800) {
      push('C3 页边距', 'WARN', `Word 默认边距（上下 1in / 左右 1.25in），非本仓库 17mm 基准`, '与本仓库约定不同：若与其它文档并排看会不一致');
    } else {
      push('C3 页边距', 'PASS', `自定义边距（t=${t} r=${r} b=${b} l=${l} twips）`, '');
    }
  } else {
    push('C3 页边距', 'WARN', '未找到 pgMar', '检查页面设置');
  }

  // C4 字体
  const fonts = new Set();
  for (const m of all.matchAll(/(?:w:ascii|w:eastAsia|w:hAnsi|w:cs)="([^"]*)"/g)) {
    const v = m[1].trim();
    // 跳过空的与主题/语言类伪值（如 en-US、日文主题名），只看真实字体名
    if (!v || /^[a-z]{2}-[A-Z]{2}$/.test(v)) continue;
    fonts.add(v);
  }
  const unknown = [...fonts].filter((f) => !WPS_FONTS.has(String(f).toLowerCase()));
  if (unknown.length === 0) {
    push('C4 字体', 'PASS', `字体均在 WPS 常见内置集内（${[...fonts].length} 个）`, '');
  } else {
    push('C4 字体', 'WARN', `含可能被 WPS 替换的字体：${unknown.slice(0, 6).join(', ')}${unknown.length > 6 ? ' …' : ''}`,
      '本机装该字体，或在 WPS 里确认替换后样式');
  }

  // C5 表格（2026-12-25 放宽：`<w:tblLayout w:type="fixed">` 即固定布局 = 按内容定过列宽）
  //   判据（任一满足即视为固定列宽，PASS）：
  //     ① 该表 tblPr 里有 `w:tblLayout w:type="fixed"`（Word/WPS 均按 tblGrid 固定排版，不自动压缩）
  //     ② tblGrid 存在且列宽非均分（按内容分配过）
  //   均分（列宽全等）但 tblLayout 是 fixed 的：是「内容本身等宽」的合理结果（2 列表格两列
  //   宽度相近），不算问题 —— 之前判 WARN 太严，2026-12-25 放宽。
  const tbls = [...doc.matchAll(/<w:tbl>([\s\S]*?)<\/w:tbl>/g)].map((m) => m[1]);
  const tblCount = tbls.length;
  if (tblCount === 0) {
    push('C5 表格', 'PASS', '无表格', '');
  } else {
    let fixed = 0;
    for (const t of tbls) {
      const isFixedLayout = /<w:tblLayout w:type="fixed"/.test(t);
      const grid = t.match(/<w:tblGrid>(.*?)<\/w:tblGrid>/);
      let contentWidth = false;
      if (grid) {
        const ws = [...grid[1].matchAll(/w:w="(\d+)"/g)].map((m) => Number(m[1]));
        contentWidth = ws.length >= 2 && !ws.every((v) => v === ws[0]);
      }
      if (isFixedLayout || contentWidth) fixed++;
    }
    // 表格文字用的字体大小是否过小（<8pt）
    const small = pick(doc, /<w:sz w:val="(1[0-5])"/g).length;
    push('C5 表格', fixed === tblCount ? 'PASS' : 'WARN',
      `${tblCount} 张表，${fixed}/${tblCount} 张为固定列宽（tblLayout=fixed 或按内容分配）${small ? `（有小字号 ${small} 处）` : ''}`,
      fixed === tblCount ? '' : 'WPS 可能压缩均分列宽；打开后右键表格→取消自动调整');
  }

  // C6 目录 / 域 / 书签
  const toc = /TOC\s+\\o/.test(all);
  const pageField = /<w:instrText[^>]*>\s*PAGE\s*<\/w:instrText>/.test(footerText + doc);
  const numPages = /<w:instrText[^>]*>\s*NUMPAGES\s*<\/w:instrText>/.test(footerText + doc);
  const bookmarks = pick(doc, /<w:bookmarkStart/g).length;
  const hyperlinks = pick(doc, /<w:hyperlink/g).length;
  if (toc || bookmarks || pageField) {
    push('C6 目录/域', 'PASS',
      `TOC=${toc ? '有' : '无'}；PAGE=${pageField ? '有' : '无'}；NUMPAGES=${numPages ? '有' : '无'}；书签=${bookmarks}；超链接=${hyperlinks}`,
      'WPS 打开后：右键目录 → 更新域（或全选 F9）刷新页码/条目');
  } else {
    push('C6 目录/域', 'PASS', '无目录/域（纯正文文档）', '');
  }

  // C7 导航样式
  const h1 = pick(doc, /w:pStyle w:val="Heading1"/g).length;
  const h2 = pick(doc, /w:pStyle w:val="Heading2"/g).length;
  const h3 = pick(doc, /w:pStyle w:val="Heading3"/g).length;
  if (h1 + h2 + h3 > 0) {
    push('C7 导航样式', 'PASS', `Heading 1/2/3 = ${h1}/${h2}/${h3}（WPS 导航窗格可用）`, '');
  } else {
    push('C7 导航样式', 'WARN', '无 Heading 样式：WPS 导航窗格 / 自动目录无法识别标题', '改用标题 1/2/3 样式');
  }

  // C8 图片
  const images = (entries.size ? [...entries.keys()].filter((n) => /^word\/media\//.test(n)).length : 0);
  if (images === 0) {
    push('C8 图片', 'PASS', '无图片', '');
  } else {
    const drawing = pick(doc, /<w:drawing>/g).length;
    push('C8 图片', 'WARN', `${images} 个图片（drawing=${drawing}）`,
      'WPS 尽量用嵌入型；浮动布局要做位置实测');
  }

  return res;
}

// ── 文件列表 ──────────────────────────────────────────────────
function listDocx() {
  if (!fs.existsSync(DOCS)) return [];
  return fs.readdirSync(DOCS)
    .filter((n) => n.toLowerCase().endsWith('.docx') && !n.startsWith('~$'))
    .map((n) => path.join(DOCS, n))
    .sort();
}

const targets = (() => {
  const explicit = ARGS.filter((a) => !a.startsWith('--'));
  if (explicit.length) {
    return explicit.map((a) => (path.isAbsolute(a) ? a : path.join(process.cwd(), a)));
  }
  return listDocx();
})();

if (targets.length === 0) {
  console.error('✗ 没找到要检查的 docx（docs/ 下没有 .docx？）');
  process.exit(2);
}

const results = targets.map(checkOne);
const failN = results.filter((r) => r.fail > 0).length;
const warnN = results.filter((r) => r.fail === 0 && r.warn > 0).length;
const passN = results.filter((r) => r.fail === 0 && r.warn === 0).length;

if (AS_JSON) {
  console.log(JSON.stringify({ ok: failN === 0, total: results.length, pass: passN, warn: warnN, fail: failN, results }, null, 2));
} else if (LIST_ONLY) {
  for (const r of results) {
    if (r.warn || r.fail) console.log(`${r.fail ? '✗' : '⚠'} ${r.file}  (WARN ${r.warn} / FAIL ${r.fail})`);
  }
  if (!results.some((r) => r.warn || r.fail)) console.log('（全部 PASS，无 WARN/FAIL）');
} else {
  console.log('\n## docx → WPS 兼容性检查清单\n');
  for (const r of results) {
    const icon = r.fail ? '✗' : r.warn ? '⚠' : '✓';
    console.log(`${icon} ${r.file}  （${(r.size / 1024).toFixed(1)} KB）`);
    for (const c of r.checks) {
      const ci = c.level === 'PASS' ? '✓' : c.level === 'WARN' ? '⚠' : '✗';
      console.log(`   ${ci} [${c.level}] ${c.id} — ${c.detail}`);
      if (c.level !== 'PASS' && c.fix) console.log(`       修复：${c.fix}`);
    }
    console.log('');
  }
  console.log('='.repeat(60));
  console.log(`结论：✓ ${passN} 份通过 / ⚠ ${warnN} 份有 WARN / ✗ ${failN} 份 FAIL（共 ${results.length} 份）`);
  console.log('='.repeat(60));
  console.log('提示：--json 机器可读；--list 只列有问题的文件（PASS 项默认也显示）');
}

process.exit(failN > 0 ? 1 : 0);
