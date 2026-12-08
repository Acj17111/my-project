#!/usr/bin/env node
/**
 * 比对 Word 与 PDF 的版心是否一致
 *
 * 用法：node scripts/check_margins_20261207.mjs [docx路径] [pdf路径]
 *      不带参数时抽查全部三件套
 *
 * 原理：
 *   Word —— 读 word/document.xml 的 <w:pgMarg>，单位 twip（1/1440 英寸），精确值
 *   PDF  —— 读 md2pdf.py 的 PAGE_MARGIN 常量 + 用 pypdfium2 测量文字实际落点
 *
 * 为什么 PDF 不能直接读页边距：PDF 标准里没有"页边距"字段，
 * 只有内容（文字/图形）的坐标。边距是"内容边界到页边界的距离"，
 * 所以要么从生成参数取，要么从字形坐标反推。本脚本两者都做。
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import * as DocPattern from '../shared/doc_pattern.js';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = process.cwd();
const MM_PER_INCH = 25.4;
const TWIP_PER_INCH = 1440;

/** 读 Word 的页边距（mm） */
function readWordMargin(docxPath) {
  // docx 是 zip，需借助 node 的 zlib 手工解压太麻烦，改调 python 更稳
  const py = `
import zipfile, re, json, sys
z = zipfile.ZipFile(${JSON.stringify(docxPath)})
xml = z.read('word/document.xml').decode('utf-8')
# 取**所有**节的 pgMar。一个 docx 可有多节，各节边距独立；
# 只读第一个曾导致第 2~N 节改了没改看不出来（2026-12-08 踩到）。
mgs = re.findall(r'<w:pgMar\\b[^/]*/>', xml)
if not mgs:
    print(json.dumps({'error': 'no pgMar'})); sys.exit()
# 逐节收集，**不能互相覆盖** —— 否则只要最后一节合规就报通过，
# 前面的节再乱也发现不了（2026-12-08 反向验证时踩到）。
sects = [dict(re.findall(r'w:(\\w+)="(\\d+)"', mg)) for mg in mgs]
v = sects[0]
# 任一节与第一节不一致时，把各节值并列输出，便于定位
sect_diff = [x for x in sects if any(x.get(k) != v.get(k) for k in ('top','right','bottom','left','footer') if k in v or k in x)]
s = re.search(r'<w:pgSz[^/]*/>', xml)
sv = dict(re.findall(r'w:(\\w+)="(\\d+)"', s.group(0)))
mm = 25.4 / 1440
out = {k: round(int(v[k]) * mm, 2) for k in ('top','bottom','left','right','footer') if k in v}
out['page_w'] = round(int(sv['w']) * mm, 1)
out['page_h'] = round(int(sv['h']) * mm, 1)
out['sect_count'] = len(sects)
out['sect_diff'] = len(sect_diff)
print(json.dumps(out))
`;
  const raw = execFileSync('python3', ['-c', py], { encoding: 'utf-8' });
  return JSON.parse(raw.trim());
}

/** 读 PDF 生成参数里的 PAGE_MARGIN（mm） */
function readPdfMarginConst() {
  const s = readFileSync(path.join(ROOT, 'scripts/md2pdf.py'), 'utf-8');
  const m = s.match(/PAGE_MARGIN\s*=\s*([\d.]+)\s*\*\s*mm/);
  return m ? parseFloat(m[1]) : null;
}

/** 用 pypdfium2 测 PDF 文字的落点（mm），取正文页极值 */
function measurePdfText(pdfPath) {
  const py = `
import pypdfium2 as pdfium, json, sys
pdf = pdfium.PdfDocument(${JSON.stringify(pdfPath)})
mm = 25.4 / 72
x0 = []; x1 = []; y0 = []; y1 = []
# 跳过封面；但**单页文档无封面可跳** —— 否则 range(1,1) 为空，
# 报「no text」，把 1 页的正常 PDF 误判成无文字。
# 实测：变更摘要_时区全链路收尾、误报排查说明_PDF自检 都是 1 页且有 900~1400 字，
# 却被报数据异常。
for pno in range(1 if len(pdf) > 1 else 0, len(pdf)):
    page = pdf[pno]
    w, h = page.get_size()
    tp = page.get_textpage()
    for i in range(tp.count_chars()):
        l, b, r, t = tp.get_charbox(i)
        x0.append(l); x1.append(w - r)
        y0.append(b); y1.append(h - t)
if not x0:
    print(json.dumps({'error': 'no text'})); sys.exit()
print(json.dumps({
  'pages': len(pdf),
  'text_left':   round(min(x0) * mm, 1),
  'text_right':  round(min(x1) * mm, 1),
  'text_bottom': round(min(y0) * mm, 1),
  'text_top':    round(min(y1) * mm, 1),
}))
`;
  const raw = execFileSync('python3', ['-c', py], { encoding: 'utf-8' });
  return JSON.parse(raw.trim());
}

function main() {
  const args = process.argv.slice(2);
  let pairs = [];

  if (args.length >= 2) {
    pairs.push({ docx: args[0], pdf: args[1] });
  } else {
    // 2026-12-08 起改为模式匹配：原先硬编码 '_20261207_v1.docx'，
    // 其它日期的文档完全扫不到。规则见 shared/doc_pattern.js。
    const allFiles = readdirSync(path.join(ROOT, 'docs'));
    const picked = DocPattern.pickLatest(allFiles, '.docx');
    const docs = picked.items.map((x) => ({
      docx: path.join(ROOT, 'docs', x.base + '.docx'),
      pdf: path.join(ROOT, 'docs', x.base + '.pdf'),
      name: x.base,
    }));

    // 另收：不带 _YYYYMMDD_vN 后缀的 docx。
    // 它们不在三件套体系内（不进 verify 的三件套统计），但仍是对外文档，
    // 边距同样要与 PDF 一致 —— 否则同一批文档两种版式。
    // 2026-12-08 实测这类共 4 份，均已统一为 963 twips。
    const covered = new Set(picked.items.map((x) => x.base + '.docx'));
    for (const f of allFiles) {
      if (!f.endsWith('.docx') || covered.has(f)) continue;
      docs.push({
        docx: path.join(ROOT, 'docs', f),
        pdf: path.join(ROOT, 'docs', f.replace(/\.docx$/, '.pdf')),
        name: f.replace(/\.docx$/, ''),
      });
    }
    // 只比较 docx/pdf 都存在的一对
    pairs = docs.filter((p) => existsSync(p.docx) && existsSync(p.pdf));
  }

  const pdfConst = readPdfMarginConst();
  console.log('='.repeat(74));
  console.log(`PDF 生成参数 PAGE_MARGIN = ${pdfConst} mm（四边统一）`);
  console.log('='.repeat(74));
  console.log();

  let bad = 0;
  const rows = [];

  for (const p of pairs) {
    if (!existsSync(p.docx)) {
      console.log(`✗ 缺 docx: ${path.basename(p.docx)}`);
      bad++;
      continue;
    }
    let w, pdfM;
    try {
      w = readWordMargin(p.docx);
      pdfM = measurePdfText(p.pdf);
    } catch (e) {
      console.log(`✗ ${p.name || path.basename(p.docx)} 读取失败: ${e.message}`);
      bad++;
      continue;
    }
    if (w.error || pdfM.error) {
      console.log(`✗ ${p.name || path.basename(p.docx)} 数据异常: ${JSON.stringify({ w, pdfM })}`);
      bad++;
      continue;
    }

    const wordW = +(w.page_w - w.left - w.right).toFixed(1);
    const wordH = +(w.page_h - w.top - w.bottom).toFixed(1);
    const pdfW = +(210 - 2 * pdfConst).toFixed(1);
    const pdfH = +(297 - 2 * pdfConst).toFixed(1);

    const ok = Math.abs(w.left - pdfConst) < 0.1 &&
               Math.abs(w.right - pdfConst) < 0.1 &&
               Math.abs(w.top - pdfConst) < 0.1 &&
               Math.abs(w.bottom - pdfConst) < 0.1;

    // 页脚距：2026-12-08 起要求 12.5mm，使页码在 docx / pdf 下位置一致。
    // 此前不校验，导致 docx 17.5mm 与 pdf 9mm 长期不一致却无人发现。
    const FOOTER_MM = 12.5;
    const footerOk = w.footer == null || Math.abs(w.footer - FOOTER_MM) < 0.1;
    // 多节文档：任一节与第一节不一致即判失败
    const sectOk = (w.sect_diff || 0) === 0;
    const allOk = ok && footerOk && sectOk;

    rows.push({
      name: p.name || path.basename(p.docx, '.docx'),
      word: `${w.top}/${w.bottom}/${w.left}/${w.right}`,
      pdf: `${pdfConst}/${pdfConst}/${pdfConst}/${pdfConst}`,
      core: `${wordW}×${wordH}`,
      pdfCore: `${pdfW}×${pdfH}`,
      ok: allOk,
      footer: w.footer,
      footerOk,
      sectDiff: w.sect_diff || 0,
      pdfText: pdfM,
    });
    if (!allOk) bad++;
  }

  if (rows.length) {
    console.log('上/下/左/右（mm）                    版心（mm）        页脚距（mm）');
    console.log('-'.repeat(74));
    for (const r of rows) {
      const ft = r.footer == null ? '—' : `${r.footer}`;
      const ftMark = (r.footerOk ? '' : '  ← 页脚距应为 12.5') +
                     (r.sectDiff ? '  ← 多节设置不一致' : '');
      console.log(
        `${r.ok ? '✓' : '✗'} ${r.name.padEnd(30).slice(0, 30)} ` +
        `Word ${r.word.padEnd(24)} ${r.core}`
      );
      console.log(
        `${' '.repeat(2)}${''.padEnd(30).slice(0, 30)} ` +
        `PDF  ${r.pdf.padEnd(24)} ${r.pdfCore}   页脚 ${ft}${ftMark}`
      );
    }
    console.log('-'.repeat(74));
    console.log();
    console.log('说明：');
    console.log('  · Word 的四个值直接从 pgMar 换算，是精确值');
    console.log('  · PDF 没有「页边距」字段，上用生成参数 PAGE_MARGIN，');
    console.log('    版心由 A4 减去两侧边距算出');
    console.log('  · PDF 文字实测落点（受段落间距/页码影响，仅作参考）：');
    const t = rows[0].pdfText;
    console.log(`    左 ${t.text_left} / 右 ${t.text_right} / 上 ${t.text_top} / 下 ${t.text_bottom} mm`);
  }

  console.log();
  console.log(`结果：${rows.length - bad} 份一致，${bad} 份不一致`);
  process.exitCode = bad > 0 ? 1 : 0;
}

main();
