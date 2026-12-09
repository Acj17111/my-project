/**
 * 文档命名模式匹配（共享模块）
 *
 * 背景：原先三处硬编码 f.endsWith('_20261207_v1.md')，导致其它日期的文档
 * 完全没被体检覆盖 —— 实测 docs/ 下有 65 份带版本号的 md，检查只看到 24 份。
 *
 * 本模块只做一件事：给定一批文件名，按配置的模式挑出「当前有效」的那些，
 * 并返回其 base（去掉日期版本后缀的部分）。
 *
 * ## 匹配范围
 * 两档，按先后顺序：
 *
 *   ① **带版本后缀**：`<base>_<YYYYMMDD>_v<N>` —— 严格按模式匹配。
 *   ② **无版本后缀**：`<base>` 且 base 里**不含 8 位日期** —— 视为该 base 的
 *      无版本 v1，日期取 `dateFallback`（调用方传入文件 mtime），ver 记 0。
 *
 * ② 是 2026-12-09 补的。原设计写「无日期版本后缀的一律不匹配，它们不是交付
 * 文档」，但实测推翻了这个假设：docs/ 下有 11 份**在用文档**没有日期段
 * （phase1_architecture、需求纪要、使用说明 等），它们因此从未被体检覆盖。
 *
 * 为什么用「base 含 8 位日期」做排除条件：
 *   像 `屏22_AI调用记录存档_20261206-154100` 这类带时间戳的存档，
 *   虽然也没有 `_vN`，但含 8 位日期，属快照而非在用文档，不应常规检查。
 *   同理 `XX_20261208_v1` 若因故未匹配上，也因含日期而被排除，
 *   避免把旧版误判成「无版本 v1」。
 *
 * ② 与 ① 若同 base 冲突（如 `试用说明` 与 `使用说明_20261205_v1`），
 * 按日期与 ver 比较取大者；ver 0 意味着无版本文件天然让位于带版本文件。
 *
 * ## 优先级
 * 同一个 base 可能有多个版本（如 _20261207_v1 与 _20261208_v2）。
 * 规则：**按日期、再按版本号取最大者**，一个 base 只保留一份最新。
 * 这样旧版本不会因为「文件还在」而被要求必须有三件套。
 *
 * ## 未匹配时的回退
 * 模式本身若配置错误（写成非法正则），构造时抛错 → 调用方捕获后
 * 退回内置默认模式，并打印警告。绝不因配置写错而静默放行全部文档。
 */

/** 内置默认模式：任意 8 位日期 + v 序号，其它扩展名由调用方拼接 */
export const DEFAULT_PATTERN = '^.+_(?<date>\\d{8})_v(?<ver>\\d+)$';

/**
 * 无版本文件的排除名单（按 base 精确匹配，不含扩展名）。
 *
 * 这批文件从来不是交付文档，不需要三件套。无版本文件纳入检测后
 * （2026-12-09）必须显式排除，否则它们会被要求配 docx/pdf。
 */
const UNVERSIONED_EXCLUDE = new Set([
  'README',
  'CHANGELOG',
  'LICENSE',
]);

/**
 * 把模式字符串编译为 { test(base), parse(base) }。
 * @param {string} pattern 正则源码（不含扩展名与开头的主文件名点号）
 */
export function compilePattern(pattern) {
  const re = new RegExp(pattern);
  return {
    re,
    /** @returns {{date:string, ver:number}|null} */
    parse(base) {
      const m = base.match(new RegExp('^' + re.source + '$'));
      if (!m || !m.groups || !m.groups.date) return null;
      return { date: m.groups.date, ver: Number(m.groups.ver || 0) };
    },
  };
}

/**
 * 从文件名列表里挑出当前有效的文档。
 *
 * @param {string[]} files  目录下的文件名（含扩展名）
 * @param {string} ext      目标扩展名，如 '.md'
 * @param {string} [pattern] 覆盖默认模式；不传则用 DEFAULT_PATTERN
 * @returns {{ ok: boolean, items: Array<{base:string, date:string, ver:number}>, warning?: string }}
 *   items 按 base 去重，每 base 取最新；ok=false 表示模式不可用、已回退
 */
export function pickLatest(files, ext, pattern, dateFallback) {
  let compiled;
  let warning;
  try {
    compiled = compilePattern(pattern || DEFAULT_PATTERN);
  } catch (e) {
    // 配置写错：回退默认，但要让人知道，不能静默
    compiled = compilePattern(DEFAULT_PATTERN);
    warning = `模式非法（${e.message}），已回退默认`;
  }

  const byBase = new Map();

  for (const f of files) {
    if (!f.toLowerCase().endsWith(ext.toLowerCase())) continue;
    const base = f.slice(0, f.length - ext.length);
    const v = compiled.parse(base);

    if (v) {
      // ① 带版本后缀：按原逻辑，取 base 去日期部分
      const stripped = base.replace(/_\d{8}_v\d+$/, '');
      const prev = byBase.get(stripped);
      if (!prev || v.date > prev.date || (v.date === prev.date && v.ver > prev.ver)) {
        byBase.set(stripped, { base, date: v.date, ver: v.ver });
      }
      continue;
    }

    // ② 无版本后缀：base 不含 8 位日期才视为「无版本 v1」
    //    含日期的（如 屏22_AI调用记录存档_20261206-154100）属快照，排除
    if (/\d{8}/.test(base)) continue;

    // 非交付文档（README 之类）显式排除，否则会被要求配三件套
    if (UNVERSIONED_EXCLUDE.has(base)) continue;

    // 日期用调用方给的 mtime（YYYYMMDD），拿不到就记 '00000000'，
    // 这样它会天然让位于任何带版本的同 base 文件。
    let date = '00000000';
    if (typeof dateFallback === 'function') {
      const d = dateFallback(base + ext);
      if (d) date = String(d);
    }
    const prev = byBase.get(base);
    if (!prev || date > prev.date) {
      byBase.set(base, { base, date, ver: 0, unversioned: true });
    }
  }
  return { ok: !warning, items: [...byBase.values()], warning };
}

/**
 * 便捷：判断单个文件名是否匹配模式（用于「只要后缀」的场景）。
 */
export function matches(file, ext, pattern) {
  if (!file.toLowerCase().endsWith(ext.toLowerCase())) return false;
  const base = file.slice(0, file.length - ext.length);
  try {
    return compilePattern(pattern || DEFAULT_PATTERN).parse(base) !== null;
  } catch {
    return compilePattern(DEFAULT_PATTERN).parse(base) !== null;
  }
}
