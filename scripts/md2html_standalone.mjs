#!/usr/bin/env node
/**
 * Markdown → 单文件独立 HTML（inline CSS，无外部依赖，桌面/移动端自适应）
 *
 * 为什么写这个：docs/ 下的报告（.md）要发给团队成员直接查看，
 * 不想依赖 docx/pdf 查看器、也不想走外部 CDN/字体/脚本。
 * 现有 md2docx_batch.py 产出的 HTML 是给 convert_doc 用的中间体，
 * 带封面/页码等打印版式，不适合直接当「网页版报告」看。
 *
 * 覆盖的 Markdown 子集（本例报告用到的全部）：
 *   - 标题 ## ~ ####、加粗 **…**、行内代码 `…`、围栏代码块 ```…```
 *   - 表格（带对齐行 |---|）、引用块 >、有序/无序列表、分割线 ---
 *   - 水平滚动容器包裹表格（窄屏可横滑，不撑破页面）
 *
 * 用法：
 *   node scripts/md2html_standalone.mjs <输入.md> [输出.html]
 *   node scripts/md2html_standalone.mjs <输入.md> --stdout
 *
 * 输出默认：与输入同名 .html
 */
import fs from 'node:fs';
import path from 'node:path';

function esc(s) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 行内语法：**加粗**、`code`、⚠️ 原样保留 */
function inline(text) {
  let out = esc(text);
  // 行内代码先保护，避免其中的 * 被当成加粗
  const codes = [];
  out = out.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(c);
    return `\u0000C${codes.length - 1}\u0000`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // 恢复行内代码（内部内容已做过 esc，直接放入 <code>）
  out = out.replace(/\u0000C(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
  return out;
}

function splitRow(line) {
  // 去掉首尾竖线后按竖线切分；不处理转义竖线（本报告无此用法）
  const s = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return s.split('|').map((c) => c.trim());
}

function isTableSep(line) {
  return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes('-');
}

function renderTable(lines) {
  const head = splitRow(lines[0]);
  const body = lines.slice(2).map(splitRow);
  const align = splitRow(lines[1]).map((c) => {
    if (/^:.*:$/.test(c)) return 'center';
    if (/^.*:$/.test(c)) return 'right';
    return '';
  });
  const th = head
    .map((c, i) => `<th${align[i] ? ` style="text-align:${align[i]}"` : ''}>${inline(c)}</th>`)
    .join('');
  const rows = body
    .map(
      (r) =>
        '<tr>' +
        r.map((c, i) => `<td${align[i] ? ` style="text-align:${align[i]}"` : ''}>${inline(c)}</td>`).join('') +
        '</tr>',
    )
    .join('\n');
  return `<div class="tbl-wrap" tabindex="0" role="region" aria-label="数据表，可横向滚动">
<table class="tbl">
<thead><tr>${th}</tr></thead>
<tbody>
${rows}
</tbody>
</table>
</div>`;
}

function convert(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 空行
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }

    // 围栏代码块
    if (/^```/.test(line)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++; // 跳过结束 ```
      out.push(`<pre class="code"><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }

    // 分割线
    if (/^\s*(-{3,}|_{3,})\s*$/.test(line)) {
      out.push('<hr class="sep">');
      i++;
      continue;
    }

    // 标题
    const hm = /^(#{1,6})\s+(.*)$/.exec(line);
    if (hm) {
      const level = hm[1].length;
      out.push(`<h${level}>${inline(hm[2].trim())}</h${level}>`);
      i++;
      continue;
    }

    // 表格：本行有 | 且下一行是分隔行
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const buf = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      out.push(renderTable(buf));
      continue;
    }

    // 引用块（可能连续多行）
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${buf.map((b) => inline(b)).join('<br>')}</blockquote>`);
      continue;
    }

    // 无序列表
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i++;
      }
      out.push('<ul>\n' + items.map((t) => `<li>${inline(t)}</li>`).join('\n') + '\n</ul>');
      continue;
    }

    // 有序列表
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i++;
      }
      out.push('<ol>\n' + items.map((t) => `<li>${inline(t)}</li>`).join('\n') + '\n</ol>');
      continue;
    }

    // 普通段落（连续非空行合并）
    const buf = [];
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^```/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
    ) {
      buf.push(lines[i]);
      i++;
    }
    out.push(`<p>${buf.map((b) => inline(b)).join('<br>')}</p>`);
  }

  return out.join('\n');
}

const CSS = `
:root{
  --bg:#f7f8fa; --surface:#ffffff; --border:#e4e7ec;
  --text:#1a1d23; --muted:#5b6472; --faint:#8a94a6;
  --primary:#1f4e79; --primary-light:#e8f0f8;
  --ok:#0d7a5f; --ok-bg:#e6f4ef;
  --warn:#b45309; --warn-bg:#fef3e2;
  --code-bg:#1f2937; --code-fg:#e5e7eb;
  --mono:'SFMono-Regular',Consolas,'Courier New',monospace;
  --sans:-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;
}
@media (prefers-color-scheme: dark){
  :root{
    --bg:#14161a; --surface:#1c1f26; --border:#2c313a;
    --text:#e6e8ec; --muted:#9aa3b0; --faint:#6b7280;
    --primary:#7aa9d6; --primary-light:#1e2a38;
    --ok:#4ade80; --ok-bg:#14301f;
    --warn:#fbbf24; --warn-bg:#33270f;
    --code-bg:#0f1419; --code-fg:#d6dde6;
  }
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0; padding:0;
  font-family:var(--sans); background:var(--bg); color:var(--text);
  line-height:1.75; font-size:15.5px; -webkit-font-smoothing:antialiased;
}
.page{max-width:960px; margin:0 auto; padding:36px 24px 56px}
h1{
  font-size:27px; line-height:1.3; font-weight:700; letter-spacing:-.01em;
  margin:0 0 18px; padding-bottom:14px; border-bottom:2px solid var(--primary);
  color:var(--text);
}
h2{
  font-size:20px; font-weight:650; margin:36px 0 12px; padding-left:12px;
  border-left:4px solid var(--primary); line-height:1.35;
}
h3{font-size:16.5px; font-weight:650; margin:24px 0 8px; color:var(--primary)}
h4{font-size:15px; font-weight:650; margin:18px 0 6px}
p{margin:10px 0}
ul,ol{margin:10px 0; padding-left:26px}
li{margin:5px 0}
strong{font-weight:650}
a{color:var(--primary)}
code{
  font-family:var(--mono); font-size:.9em;
  background:var(--primary-light); color:var(--primary);
  padding:1.5px 5px; border-radius:4px; word-break:break-word;
}
pre.code{
  background:var(--code-bg); color:var(--code-fg);
  border-radius:8px; padding:14px 16px; margin:14px 0;
  overflow-x:auto; -webkit-overflow-scrolling:touch;
  font-size:13px; line-height:1.65;
}
pre.code code{background:transparent; color:inherit; padding:0; font-size:inherit; word-break:normal}
blockquote{
  margin:14px 0; padding:10px 16px;
  border-left:4px solid var(--primary);
  background:var(--primary-light); border-radius:0 6px 6px 0;
  color:var(--text);
}
blockquote p{margin:5px 0}
hr.sep{border:0; border-top:1px solid var(--border); margin:30px 0}

/* 表格：外层横向滚动；不撑破页面 */
.tbl-wrap{
  overflow-x:auto; -webkit-overflow-scrolling:touch;
  margin:14px 0; max-width:100%; min-width:0;
  border:1px solid var(--border); border-radius:8px;
  background:var(--surface);
}
.tbl{border-collapse:collapse; width:100%; min-width:560px; font-size:14px}
.tbl th,.tbl td{
  border-bottom:1px solid var(--border); padding:9px 12px; vertical-align:top;
  text-align:left; word-break:break-word;
}
.tbl thead th{
  background:var(--primary-light); color:var(--primary);
  font-weight:650; white-space:nowrap; border-bottom:2px solid var(--primary);
}
.tbl tbody tr:last-child td{border-bottom:0}
.tbl tbody tr:nth-child(even){background:var(--bg)}

@media (max-width:680px){
  body{font-size:15px}
  .page{padding:22px 14px 40px}
  h1{font-size:22px}
  h2{font-size:18px; margin-top:28px}
  h3{font-size:15.5px}
  .tbl{font-size:13px; min-width:520px}
  .tbl th,.tbl td{padding:8px 10px}
  pre.code{font-size:12.5px; padding:12px}
}
@media (max-width:400px){
  body{font-size:14.5px}
  .page{padding:18px 10px 36px}
  .tbl{min-width:480px}
}

/* 邮件客户端/无 CSS 环境兜底 */
@media print{
  body{background:#fff}
  .page{max-width:none; padding:0}
  .tbl-wrap{overflow:visible; border:0}
  .tbl{min-width:0}
  pre.code{white-space:pre-wrap; word-break:break-all}
}
`;

function renderPage(bodyHtml, title) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main class="page">
${bodyHtml}
</main>
</body>
</html>
`;
}

/** 从 md 第一行 # 标题提取 title，没有就用文件名 */
function extractTitle(md, fallback) {
  const m = /^#\s+(.+)$/m.exec(md);
  return m ? m[1].replace(/`/g, '').trim() : fallback;
}

function main() {
  const args = process.argv.slice(2);
  const toStdout = args.includes('--stdout');
  const files = args.filter((a) => !a.startsWith('--'));
  if (files.length < 1) {
    console.error('用法: node scripts/md2html_standalone.mjs <输入.md> [输出.html] [--stdout]');
    process.exit(2);
  }
  const inPath = files[0];
  const md = fs.readFileSync(inPath, 'utf8');
  const title = extractTitle(md, path.basename(inPath));
  const html = renderPage(convert(md), title);

  if (toStdout) {
    process.stdout.write(html);
    return;
  }
  const outPath = files[1] || inPath.replace(/\.md$/i, '.html');
  fs.writeFileSync(outPath, html, 'utf8');
  const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
  console.log(`[md2html] ${inPath} → ${outPath}（${kb} KB，单文件 / 内联样式 / 无外链）`);
}

main();
