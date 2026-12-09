/**
 * Date.parse 时区静态扫描器（engine.js / flow.js / app.js 三份复用）
 *
 * 【为什么需要】
 * `Date.parse('2026-12-06')` 按 ES 规范当 UTC，看着没事；但一旦入参带上时刻
 * （`'2026-12-06 08:00'`），**无后缀会被当成浏览器/容器的本地时区**，结果随部署漂移。
 * 本项目已经在这上面栽过：`fmtTime` 按 UTC 切片显示，3 处用户可见时间整差一天。
 *
 * 【规则不是一刀切】
 * 入参分两类，要求不同：
 *   ① 纯日期（'YYYY-MM-DD' 或已知纯日期字段）
 *        → 必须显式锚定，拼 `T00:00:00Z`
 *   ② 完整时间戳（this.now() / c.at / toISOString() 的产出）
 *        → 入参本身已带 Z，再要求加后缀反而是错的
 * 所以扫描器只做「能静态判定时才报错」，并给未知来源留人工复核通道。
 *
 * 【必须逐个表达式判断，不能按行】
 * 一行可能有两个调用：
 *     Date.parse(reg.codeExpiresAt) < Date.parse(this.now())
 * 按「整行 contains」判断时，第二处换成未知来源也能蒙混过关（实测发生过）。
 * 因此这里按括号配对把每个 `Date.parse(...)` 的入参单独抠出来。
 */
import fs from 'node:fs';

/**
 * 已知的纯日期字段名：出现这些名字却直接 parse，就是漏了锚定。
 *
 * 【判断标准是字段值的实际形态，不是名字像不像日期】
 * 下面这些被排除在外，因为它们是 toISOString() 产出的**完整时间戳**：
 *   · completedAt —— engine.js 里由 this.now() 写入
 *   · eligibleAt  —— flow.js 的 monthsAfter() 返回值
 *   · signedAt / sealedAt —— 签署与封存时刻，均为 this.now()
 * 把它们当纯日期会误报（实测踩过一次）。
 *
 * 反过来，只有「真的是 'YYYY-MM-DD'」的才该进来：
 *   · planStart / planEnd / actualStart / actualEnd —— progress 的计划/实际日期
 *   · until —— 质保到期日，由 addYears() 产出（纯日期）
 *   · date —— 每日归档的归档日
 *   · effectiveDate —— 档案生效日，engine.js:5241 由 at.slice(0,10) 产出
 */
export const PURE_DATE_FIELDS = [
  'planStart', 'planEnd', 'actualStart', 'actualEnd',
  'until', 'date', 'effectiveDate', 'weekStart', 'weekEnd', 'today',
];

/**
 * 各文件里「已知自带时区」的时间戳来源白名单。
 * 加新来源前请确认：该值确实由 toISOString() 或等价的带 Z 格式产出。
 */
export const TIMESTAMP_SOURCES = {
  'shared/engine.js': [
    'weekStartsAt',      // agentWeekCalls：已拼好 '...T00:00:00.000Z'
    'c.at',              // agentCalls 记录时间，后端生成即带 Z
    'at',                // 同上的局部别名
    'reg.codeExpiresAt', // 验证码过期时间，生成时 toISOString()
    'this.now()',        // 引擎时钟，toISOString()
    'nowIso',            // 调用方传入的时间戳
    // 登录锁定的到期时刻：registerLoginFailure() 里由
    // new Date(Date.now() + N*60*1000).toISOString() 产出，自带 Z
    'loginLockedUntil',
    // anchorIsoUtc() 的返回值：该函数**只做一件事**就是补 Z / 保留已有偏移，
    // 见 engine.js 内该函数的注释。是「显式锚定」的集中实现点。
    'anchorIsoUtc(',
    // 上次审计清理时刻：注册于 pruneAudit() 内 `this._auditPruneAt = at`，
    // 而 at = nowIso || this.now()，两者都是 toISOString() 产出，自带 Z。
    'this._auditPruneAt',
  ],
  'shared/flow.js': [
    'iso',          // monthsAfter 入参：completedAt / eligibleAt，均为 toISOString()
    'now',          // sealEligibility：nowIso || engine.now()，均带 Z
    'nowIso',
    'eligibleAt',   // monthsAfter 的产出，toISOString()
    'e',            // scanSealCandidates：monthsAfter(at, 3) 的产出
    'at',           // groups.completedAt / flowStates.completedAt，后端生成带 Z
  ],
  'server/index.js': [
    // 登录响应里的票据过期时间，由 engine 的 toISOString() 产出
    'data.expiresAt',
  ],
  'public/app.js': [
    // app.js 只有 fmtLocalDT / fmtLocalDate 内部的 Date.parse，
    // 入参 `s` 已在调用前用 isPureDate 判过，非纯日期才走到 Date.parse。
    's',
  ],
};

/**
 * 把一行里所有 Date.parse(...) 的入参抠出来（按括号配对，支持嵌套）。
 * @returns {Array<{ arg: string, index: number }>}
 */
export function extractParseArgs(line) {
  const out = [];
  let idx = 0;
  while ((idx = line.indexOf('Date.parse', idx)) >= 0) {
    const open = line.indexOf('(', idx);
    if (open < 0) break;
    let depth = 0;
    let end = -1;
    for (let k = open; k < line.length; k += 1) {
      if (line[k] === '(') depth += 1;
      else if (line[k] === ')') { depth -= 1; if (depth === 0) { end = k; break; } }
    }
    const arg = end > 0 ? line.slice(open + 1, end).trim() : '';
    out.push({ arg, index: idx });
    idx = (end > 0 ? end : open) + 1;
  }
  return out;
}

/** 一行是不是纯注释（`//`、`/*`、` * `） */
export function isCommentLine(line) {
  return /^\s*(\/\*|\*|\/\/)/.test(line);
}

/** 入参是否已显式声明时区 */
export function hasExplicitZone(arg) {
  // T00:00:00Z / T00:00:00.000Z / 结尾 Z / ±HH:MM
  return /T00:00:00(\.\d+)?Z/.test(arg) || /\dZ['"`]|\.\d{3}Z/.test(arg) || /[+-]\d{2}:\d{2}/.test(arg);
}

/**
 * 扫描一个源文件里的 Date.parse，返回违规清单。
 *
 * @param {string} src   源文件内容
 * @param {string} key   TIMESTAMP_SOURCES 的键，如 'shared/engine.js'
 * @returns {{ offenders: string[], scanned: number }}
 *   offenders —— 违规描述（含行号与入参），空数组表示通过
 *   scanned   —— 实际扫描到的 Date.parse 处数（用于断言「真的扫到了东西」）
 */
export function scanDateParse(src, key) {
  const known = TIMESTAMP_SOURCES[key];
  if (!known) throw new Error(`scanDateParse: 未配置 TIMESTAMP_SOURCES['${key}']`);

  const offenders = [];
  let scanned = 0;

  src.split('\n').forEach((line, i) => {
    if (!/Date\.parse\s*\(/.test(line)) return;
    if (isCommentLine(line)) return;

    for (const { arg } of extractParseArgs(line)) {
      scanned += 1;

      // ① 已显式声明时区 → 通过
      if (hasExplicitZone(arg)) continue;

      // ② 入参是已知纯日期字段却没锚定 → 违规
      const pureHit = PURE_DATE_FIELDS.find((f) => new RegExp(`\\b${f}\\b`).test(arg));
      if (pureHit) {
        offenders.push(
          `${key}:${i + 1}  Date.parse(${arg})  —— 字段 ${pureHit} 是纯日期，须拼 T00:00:00Z`,
        );
        continue;
      }

      // ③ 入参来源不在白名单 → 交人工复核
      const knownHit = known.some((s) => arg.includes(s));
      if (!knownHit) {
        offenders.push(
          `${key}:${i + 1}  Date.parse(${arg})  —— 来源不在已知「自带时区」清单内，请复核`,
        );
      }
    }
  });

  return { offenders, scanned };
}

/** 便捷封装：直接从磁盘读路径扫描 */
export function scanDateParseFile(absPath, key = null) {
  const key2 = key || absPath.replace(/\\/g, '/').split('/').slice(-2).join('/');
  return scanDateParse(fs.readFileSync(absPath, 'utf8'), key2);
}
