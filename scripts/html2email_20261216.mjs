#!/usr/bin/env node
/**
 * 把「网页版」单文件 HTML 报告转成**可直接粘贴/发送的邮件正文 HTML**。
 *
 * 为什么不能直接用原 HTML：
 *   - Gmail / Outlook / Apple Mail 会**剥掉 <style> 与 class**，只认元素上的 style="..."
 *   - 不支持 CSS 变量（var(--x)）、@media、flex / grid、overflow-x
 *   - <pre> 长行不会换行，会把邮件撑出屏幕
 *
 * 所以这里做三件事：
 *   1. 去掉 <head>/<style>，把样式**逐元素内联**（只保留邮件安全属性）
 *   2. 表格改为定宽 600px 的「居中卡片」，宽度用百分比；外层 div 去掉横向滚动
 *   3. 代码块改为可自动换行的浅色块；标题/引用/列表全部写成带 style 的语义标签
 *
 * 用法：
 *   node scripts/html2email_20261216.mjs <输入.html> [输出.html]
 *   输出默认：<输入>.email.html
 * 也可直接 import：renderEmailHtml(源html) → string（供 SendMessage body_format=HTML 用）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const F_FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Helvetica Neue',Helvetica,Arial,'PingFang SC','Microsoft YaHei',sans-serif;";
const F_MONO = "font-family:Consolas,'Courier New',Menlo,Monaco,monospace;";

const S = {
  body: `margin:0;padding:0;background-color:#f4f5f7;${F_FONT}`,
  outer: `margin:0;padding:0;background-color:#f4f5f7;${F_FONT}`,
  card: `max-width:600px;margin:0 auto;padding:20px 16px;background-color:#ffffff;color:#1a1d23;` +
        `font-size:14px;line-height:1.7;${F_FONT}`,
  h1: `margin:0 0 14px;padding-bottom:10px;border-bottom:2px solid #1f4e79;color:#1a1d23;` +
      `font-size:21px;line-height:1.35;font-weight:700;${F_FONT}`,
  h2: `margin:26px 0 10px;padding-left:10px;border-left:4px solid #1f4e79;color:#1a1d23;` +
      `font-size:17px;line-height:1.4;font-weight:700;${F_FONT}`,
  h3: `margin:18px 0 8px;color:#1f4e79;font-size:15px;line-height:1.45;font-weight:700;${F_FONT}`,
  h4: `margin:14px 0 6px;color:#1a1d23;font-size:14px;font-weight:700;${F_FONT}`,
  p: `margin:10px 0;color:#1a1d23;font-size:14px;line-height:1.7;${F_FONT}`,
  ul: `margin:10px 0;padding-left:22px;color:#1a1d23;`,
  ol: `margin:10px 0;padding-left:22px;color:#1a1d23;`,
  li: `margin:5px 0;color:#1a1d23;line-height:1.7;`,
  strong: `font-weight:700;color:#1a1d23;`,
  code: `${F_MONO}font-size:12.5px;background-color:#eef3f9;color:#1f4e79;` +
        `padding:1px 4px;border-radius:3px;word-break:break-all;`,
  codeBlock: `${F_MONO}font-size:12px;line-height:1.6;white-space:pre-wrap;word-break:break-all;` +
             `background-color:#f2f4f7;color:#1f2937;border:1px solid #dde3ea;border-radius:6px;` +
             `padding:10px 12px;margin:10px 0;display:block;`,
  blockquote: `margin:12px 0;padding:8px 12px;border-left:4px solid #1f4e79;` +
              `background-color:#eef3f9;color:#1a1d23;font-size:14px;line-height:1.7;${F_FONT}`,
  hr: `border:0;border-top:1px solid #e4e7ec;margin:22px 0;`,
  tableWrap: `margin:12px 0;width:100%;`,
  table: `border-collapse:collapse;width:100%;font-size:13px;line-height:1.55;` +
         `border:1px solid #e4e7ec;background-color:#ffffff;`,
  th: `border:1px solid #e4e7ec;border-bottom:2px solid #1f4e79;padding:7px 9px;text-align:left;` +
      `background-color:#eef3f9;color:#1f4e79;font-weight:700;` +
      `word-break:break-word;font-size:13px;`,
  td: `border:1px solid #e4e7ec;padding:7px 9px;text-align:left;vertical-align:top;` +
      `color:#1a1d23;word-break:break-word;font-size:13px;`,
};

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function decEsc(s) {
  // 源 HTML 里已经转义；从源里取出来的 raw text 需要还原成原文再统一转义
  return s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/**
 * 处理行内片段：保持 <code>/<strong> 标签，给它们补上内联样式，其余文字转义。
 * 为避免嵌套错误，这里按「先占位标签、再转义文本、再还原标签」的顺序做。
 */
function inlineify(fragment) {
  const slots = [];
  const stash = (html) => {
    slots.push(html);
    return `\u0001${slots.length - 1}\u0001`;
  };
  // 先把 <code>…</code>、<strong>…</strong> 摘出来递归处理
  let s = fragment.replace(/<code>(.*?)<\/code>/g, (_, c) =>
    stash(`<code style="${S.code}">${esc(decEsc(c))}</code>`),
  );
  s = s.replace(/<strong>(.*?)<\/strong>/g, (_, c) =>
    stash(`<strong style="${S.strong}">${inlineify(c)}</strong>`),
  );
  // 剩下的都是纯文本（可能含 &amp; 等）；按源转义状态直接复用更稳
  s = s.replace(/&(?!(amp|lt|gt|quot|#\d+|#x[0-9a-f]+);)/gi, '&amp;');
  s = s.replace(/\u0001(\d+)\u0001/g, (_, i) => slots[Number(i)] || '');
  return s;
}

function cleanAttrTags(html) {
  // 源 HTML 中 table/thead/tbody/tr 只有 class，重写时每个都带 style
  return html;
}

export function renderEmailHtml(srcHtml) {
  // 取 body 内容（若没有 body 标签则整份当正文）
  let body = srcHtml;
  const bm = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(srcHtml);
  if (bm) body = bm[1];
  // 去掉可能残留的 <style> / <head> 片段
  body = body.replace(/<style[\s\S]*?<\/style>/gi, '');
  // 去掉外层 <main class="page">
  body = body.replace(/^\s*<main[^>]*>\s*/i, '').replace(/\s*<\/main>\s*$/i, '');

  const out = [];
  // 逐个块级元素处理；表格整体单独处理
  const tableRe = /<div class="tbl-wrap"[^>]*>\s*<table class="tbl">([\s\S]*?)<\/table>\s*<\/div>/g;
  let last = 0;
  let m;
  while ((m = tableRe.exec(body))) {
    out.push(blocks(body.slice(last, m.index)));
    out.push(renderTable(m[1]));
    last = m.index + m[0].length;
  }
  out.push(blocks(body.slice(last)));

  const inner = out.join('\n');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>邮件正文 · .ref 忽略检查器测试报告</title>
</head>
<body style="${S.body}">
<div style="${S.outer}">
<div style="${S.card}">
${inner}
</div>
</div>
</body>
</html>`;
}

function renderTable(inner) {
  // 逐单元格重写：丢弃源上的 class 与重复属性，只保留对齐（text-align，左右/居中）这一个可变值
  const alignOf = (attrs) => {
    const a = /text-align:\s*(left|center|right)/i.exec(attrs);
    return a && a[1] !== 'left' ? `text-align:${a[1]};` : '';
  };
  let h = inner;
  // 注意：<th 必须后接空白或 '>'，否则会把 <thead> 也匹配进来（上一版就踩了这个坑）
  h = h.replace(/(<th)((?=[\s>])[^>]*)(>)([\s\S]*?)(<\/th>)/g, (_, open, attrs, gt, content) =>
    `${open} style="${alignOf(attrs)}${S.th}"${gt}${inlineify(content)}</th>`,
  );
  h = h.replace(/(<td)((?=[\s>])[^>]*)(>)([\s\S]*?)(<\/td>)/g, (_, open, attrs, gt, content) =>
    `${open} style="${alignOf(attrs)}${S.td}"${gt}${inlineify(content)}</td>`,
  );
  return `<div style="${S.tableWrap}">
<table style="${S.table}" cellpadding="0" cellspacing="0" border="0">
${h.trim()}
</table>
</div>`;
}

function blocks(html) {
  const parts = [];
  let rest = html.trim();
  if (!rest) return '';

  const stepPatterns = [
    [/^<h1[^>]*>([\s\S]*?)<\/h1>/, (c) => `<h1 style="${S.h1}">${inlineify(c)}</h1>`],
    [/^<h2[^>]*>([\s\S]*?)<\/h2>/, (c) => `<h2 style="${S.h2}">${inlineify(c)}</h2>`],
    [/^<h3[^>]*>([\s\S]*?)<\/h3>/, (c) => `<h3 style="${S.h3}">${inlineify(c)}</h3>`],
    [/^<h4[^>]*>([\s\S]*?)<\/h4>/, (c) => `<h4 style="${S.h4}">${inlineify(c)}</h4>`],
    [/^<p[^>]*>([\s\S]*?)<\/p>/, (c) => `<p style="${S.p}">${inlineify(c)}</p>`],
    [/^<blockquote[^>]*>([\s\S]*?)<\/blockquote>/, (c) => `<blockquote style="${S.blockquote}">${inlineify(c)}</blockquote>`],
    [/^<pre[^>]*><code>([\s\S]*?)<\/code><\/pre>/, (c) => `<pre style="${S.codeBlock}">${esc(decEsc(c))}</pre>`],
    [/^<ul[^>]*>([\s\S]*?)<\/ul>/, (c) => {
      const items = [];
      c.replace(/<li[^>]*>([\s\S]*?)<\/li>/g, (_, t) => { items.push(`<li style="${S.li}">${inlineify(t)}</li>`); });
      return `<ul style="${S.ul}">\n${items.join('\n')}\n</ul>`;
    }],
    [/^<ol[^>]*>([\s\S]*?)<\/ol>/, (c) => {
      const items = [];
      c.replace(/<li[^>]*>([\s\S]*?)<\/li>/g, (_, t) => { items.push(`<li style="${S.li}">${inlineify(t)}</li>`); });
      return `<ol style="${S.ol}">\n${items.join('\n')}\n</ol>`;
    }],
    [/^<hr[^>]*\/?>/, () => `<hr style="${S.hr}">`],
  ];

  while (rest) {
    rest = rest.replace(/^\s+/, '');
    if (!rest) break;
    let matched = false;
    for (const [re, fn] of stepPatterns) {
      const mm = re.exec(rest);
      if (mm) {
        parts.push(fn(mm[1]));
        rest = rest.slice(mm[0].length);
        matched = true;
        break;
      }
    }
    if (!matched) {
      // 未识别：原样保留（去掉外层空白）
      const nl = rest.indexOf('\n');
      if (nl === -1) { parts.push(rest); break; }
      // 保护：把不认识的一整段先跳过到下一个块标签
      const nextTag = rest.search(/\n(?=<(h1|h2|h3|h4|p|blockquote|pre|ul|ol|hr)\b)/);
      if (nextTag === -1) { parts.push(rest); break; }
      parts.push(rest.slice(0, nextTag));
      rest = rest.slice(nextTag + 1);
    }
  }
  return parts.join('\n');
}

// ---- CLI ----
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const input = process.argv[2];
  if (!input) {
    console.error('用法: node scripts/html2email_20261216.mjs <输入.html> [输出.html]');
    process.exit(2);
  }
  const src = fs.readFileSync(input, 'utf8');
  const html = renderEmailHtml(src);
  const outPath = process.argv[3] || input.replace(/\.html$/i, '.email.html');
  // 仓库约定文本文件一律 CRLF（.gitattributes: eol=crlf）；这里输出时统一归一化
  const crlfHtml = html.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  fs.writeFileSync(outPath, crlfHtml, 'utf8');
  console.log(`[html2email] ${input} → ${outPath}（${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KB）`);
}
