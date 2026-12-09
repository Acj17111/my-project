/**
 * shared/doc_content_check.js · 三件套内容一致性判据（共享实现）
 *
 * 为什么需要它
 * ===========================================================================
 * `verify_all` 原有一项「三件套时效性」只比 mtime。实测它有四种失效：
 *   ① 假 PASS：`git archive` / `clone` 不保留 mtime，三件全等于提交时间 → 恒真
 *   ② 假 PASS：偏差 ≤ 2000ms 被 TOLERANCE_MS 吞掉
 *   ③ 假 FAIL：md 被 touch 但内容未变、超 2 秒
 *   ④ 真 FAIL：生成后 md 又改（本轮真实发生过 4 次，前 3 次污染了入库产物）
 * 结论：mtime 既不能证明一致、也不能证明不一致。真判据只能是内容比对。
 *
 * 本模块提供内容判据。设计红线（均由实测踩出，改实现前请先读）
 * ===========================================================================
 *   1. 只判「存在性（≥1）」，禁止判「次数相等」。
 *      实测反例：同一份同源文档，`误豁免` md=2/docx=3；PDF 页眉会重复标题
 *      （「加固建议③」md 1 次 / pdf 9 次）。次数天然对不上。
 *   2. 归一化必须去空白与 markdown 标记。漏剥 `>` 会把 blockquote 整段判成缺失
 *      （架构师实测踩过）；未剥标记时探测得 99/174 行假缺失。
 *   3. docx 抽取必须按 `</w:p>` 聚合再去标签。
 *      **真实机制是「跨段误拼接导致假阳性」，不是「少计」**（2026-12-10 实测更正）：
 *      Word 的 `</w:p>` 段落边界在去标签后会消失，上一段末尾与下一段开头
 *      直接相连，凭空造出一个文档里不存在的字符串。
 *      构造验证：`第一段结尾` + `第二段开头` → 裸抽取得到
 *      `第一段结尾第二段开头`（假存在），聚合后正确分隔。
 *      对判据的影响是**把缺失误判为存在**（放行缺陷），比少计更危险。
 *      注：本仓库现有 121 份 docx 实测未出现该误拼接（0 处），
 *      但生成器行为不可控，聚合是必须的防御，不能因当前无实例而省略。
 *   4. 锚点必须取自「本次差异」，不能是文件里长期存在的标题。
 *      历史锚点在旧产物里通常已存在，判「存在」必然通过 → 假 PASS。
 *
 * 与 scripts/extract_docx_text.py 的分工
 * ===========================================================================
 * 文本抽取交给 python（zipfile + pypdf，Node 无内建能力），本模块负责：
 *   抽锚点 → 调抽取器 → 归一化 → 存在性判定
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const EXTRACTOR = path.join(ROOT, 'scripts', 'extract_docx_text.py');

/**
 * 归一化：去空白、去 markdown 标记、去中英文括号引号。
 * 与 scripts/freeze_doc.py 的 norm() 保持一致；两处改动需同步。
 */
export function norm(s) {
  return String(s).replace(/[\s`*#>|\-「」『』（）()[\]【】：:,.]/g, '');
}

/** 调 python 抽取 docx / pdf 的正文文本。失败返回 null（不抛，由调用方决定降级策略）。 */
export function extractText(filePath) {
  try {
    return execFileSync('python3', [EXTRACTOR, filePath], {
      encoding: 'utf-8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120000,
    });
  } catch {
    return null;
  }
}

/**
 * 从 md 里抽锚点。
 *
 * 优先取「相对上一版本新增的长短语」；无法取到差异时（例如没有 git、
 * 或文件是新加的）退化为二级标题，并把 strong 置为 false 提示调用方：
 * **弱锚点只能证明「文件能生成」，不能证明「产物是新版」**。
 *
 * @returns {{ anchors: string[], strong: boolean }}
 */
export function pickAnchors(mdRel, { max = 6 } = {}) {
  const abs = path.join(ROOT, mdRel);
  let md;
  try {
    md = fs.readFileSync(abs, 'utf-8');
  } catch {
    return { anchors: [], strong: false };
  }

  // 取本次 diff 新增行里的中文长短语
  let added = [];
  try {
    const out = execFileSync('git', ['diff', 'HEAD', '--', mdRel], {
      cwd: ROOT, encoding: 'utf-8', maxBuffer: 32 * 1024 * 1024,
    });
    added = out.split('\n')
      .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
      .map((l) => l.slice(1).replace(/^[\s>#*\-|]+/, ''));
  } catch {
    added = [];
  }

  const cands = [];
  for (const line of added) {
    for (const m of line.matchAll(/[\u4e00-\u9fff][\u4e00-\u9fff0-9，。、；：…]{5,}/g)) {
      const t = m[0].replace(/[，。、；：]+$/, '');
      if (norm(t).length >= 6) cands.push(t);
    }
  }

  // 去重（互相包含的只留最长），上限 max 个
  const uniq = [];
  for (const a of cands.sort((x, y) => y.length - x.length)) {
    if (!uniq.some((u) => norm(u).includes(norm(a)) || norm(a).includes(norm(u)))) {
      uniq.push(a);
    }
    if (uniq.length >= max) break;
  }
  if (uniq.length) return { anchors: uniq, strong: true };

  // 退化：二级标题（弱锚点）
  const heads = [...md.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim()).slice(0, max);
  return { anchors: heads, strong: false };
}

/**
 * 校验一份文档的三件内容是否同源。
 *
 * @returns {{ checked:number, missing:string[], anchors:string[], strong:boolean,
 *             unavailable:boolean }}
 *   unavailable=true 表示三件不齐或抽取器不可用，调用方应跳过而非判失败。
 */
export function checkTriplet(mdRel) {
  const abs = path.join(ROOT, mdRel);
  const stem = abs.replace(/\.md$/, '');
  const docx = stem + '.docx';
  const pdf = stem + '.pdf';

  if (!fs.existsSync(abs) || !fs.existsSync(docx) || !fs.existsSync(pdf)) {
    return { checked: 0, missing: [], anchors: [], strong: false, unavailable: true };
  }

  const { anchors, strong } = pickAnchors(mdRel);
  if (!anchors.length) {
    return { checked: 0, missing: [], anchors: [], strong, unavailable: true };
  }

  const mdText = fs.readFileSync(abs, 'utf-8');   // md 直接读，无需 python
  const docxText = extractText(docx);
  const pdfText = extractText(pdf);
  if (docxText === null || pdfText === null) {
    return { checked: 0, missing: [], anchors, strong, unavailable: true };
  }

  const M = norm(mdText);
  const D = norm(docxText);
  const P = norm(pdfText);

  const missing = [];
  for (const a of anchors) {
    const na = norm(a);
    if (!na) continue;
    // 只判存在性：三件里任何一件找不到就算缺失
    if (!M.includes(na) || !D.includes(na) || !P.includes(na)) {
      const which = [];
      if (!M.includes(na)) which.push('md');
      if (!D.includes(na)) which.push('docx');
      if (!P.includes(na)) which.push('pdf');
      missing.push(`${a.slice(0, 24)}…（缺于 ${which.join('/')}）`);
    }
  }

  return { checked: anchors.length, missing, anchors, strong, unavailable: false };
}
