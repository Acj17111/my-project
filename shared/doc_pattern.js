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
 * 「快照类」文件名的正则白名单（2026-12-14 新增）。
 *
 * ## 为什么需要这份名单
 *
 * 原实现在 ② 分支写的是 `if (/\d{8}/.test(base)) continue;` ——
 * 只要 base 里出现 8 位日期就当成快照排除。这条判断的来源是一份文件的形态：
 *
 *     屏22_AI调用记录存档_20261206-154100   （带时分秒，同目录还有同名 .csv）
 *
 * 但**「含日期」不等于「快照」**。2026-12-10 起，项目大量使用
 * `变更说明_xxx_20261210` / `检查器自检判据说明_xxx_20261211` 这种
 * 「有日期、无 _vN」的命名写**在用文档**。实测后果：
 *
 *   - `docs/` 154 份 md，被这条规则排除 23 份；
 *   - 这 23 份里有 **2 份是真的缺 docx/pdf**（`变更说明_取证脚本修正_20261210`
 *     等），但从未出现在体检结果里；
 *   - verify:quick 一直打印「✓ 文档三件套 126 份 × 3 格式齐全」，
 *     而实际是 154 份、有缺口。
 *
 * ## 修正原则
 *
 * 从「含日期即排除」改为「**只有明确列为快照的才排除**」。
 * 判据是「这份文件本质是某一时刻的留档快照，不会再修订」，
 * 而不是「文件名里有日期」。前者只有人知道，所以显式列。
 *
 * 反向验证记录：把下面这份从名单里拿掉，`npm run verify:quick` 的
 * 「文档三件套」会从「缺 2 个文件」变成「缺 3 个文件」—— 说明它确实
 * 只该排除自己那 1 份。把整条规则改成白名单后，三件套份数从 126 升到 151，
 * 并如实报出那 2 份缺口。
 */
const SNAPSHOT_PATTERNS = [
  // 屏 22 AI 调用记录的历史留档：带时分秒（-154100），与同名 .csv 配对，
  // 是某次导出的快照，不会有 docx/pdf，也不应再修订。
  /^屏22_AI调用记录存档_\d{8}-\d+$/,
];

/** base 是否属于「快照留档」（按上面的显式白名单判断，不看是否含日期） */
function isSnapshot(base) {
  return SNAPSHOT_PATTERNS.some((re) => re.test(base));
}

/**
 * 「带版本号样式」的 base：末段是 `_v<数字>`。
 *
 * 仅用于 ② 分支：带版本号样式却不匹配当前模式的，不应被当作「无版本 v1」
 * 收进来（否则自定义模式形同虚设 —— 不匹配的文件全从 ② 混进来）。
 * 判据只看结尾形状、不看日期，与「是否含 8 位日期」无关：
 * 真正无版本的在用文档（如 `变更说明_xxx_20261210`）末段是日期，不受影响。
 */
const VERSION_TAIL = /_v\d+$/;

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

    // ② 无版本后缀：视为「无版本 v1」，但三类除外 ——
    //    快照留档（显式白名单，见 SNAPSHOT_PATTERNS）、非交付文档（README 等）、
    //    以及「带版本号样式但不匹配当前模式」的文件名（见下方 VERSION_TAIL）。
    //    注意：**不能**用「含 8 位日期」当快照判据 —— 2026-12-10 起大量在用
    //    文档就是「有日期、无 _vN」形式，那样会把 23 份在用文档一起吃掉。
    if (isSnapshot(base)) continue;

    // 带版本号样式（末段 _v<数字>）却不匹配当前模式 → 排除，不当作「无版本 v1」。
    // 为什么需要这一条：2026-12-14 改掉「含日期即快照」之后，自定义模式下
    // 不匹配的版本文件（如模式只认 2026120* 时的 b_20251111_v1）会跌进 ②
    // 被当成无版本文件收进来 —— 自定义模式因此失效（pickLatest 的返回与
    // 默认模式完全一样）。而真正的无版本在用文档（变更说明_xxx_20261210）
    // 不匹配任何模式时，末段是日期而不是 _vN，不受这条影响。
    // 判据只看「是否有 _v<数字> 结尾」，不看日期：与默认模式 / 自定义模式无关。
    if (VERSION_TAIL.test(base)) continue;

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
