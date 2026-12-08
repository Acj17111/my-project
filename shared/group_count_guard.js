/**
 * shared/group_count_guard.js · 项目组数变化监测
 *
 * 【要解决的问题】
 * migrate_m3_seats.mjs 的规格常量是按「30 组」写死的：
 *   ROLE_PLAN.PROJECT_ADMIN = 30
 *   groupIndex() 里 k > 30 直接抛「组序号越界」
 *   aiGroupsOf() 里 k <= 30 决定每个 AI 账号服务哪些组
 *   verifyState() 里 dmRows.length === 30 / groups.length === 30
 *
 * 一旦云端组数不再是 30（新建了组、或删了组），这套脚本要么直接崩，
 * 要么给出错误结论。而组数是会变的 —— 平台本来就支持「建空置组」。
 *
 * 所以需要一个独立的监测器：定期看组数有没有变，变了就明确告知，
 * 而不是等到迁移跑到一半才炸。
 *
 * 【设计原则】
 *   1. 纯函数：比较逻辑不碰网络、不碰文件，可单测。
 *   2. 单向依赖：本模块不认识迁移脚本，迁移脚本依赖本模块。
 *   3. 状态落盘：基线存文件，进程重启后仍能判断「有没有变」。
 *   4. 只读：监测本身绝不写云端。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 监测结果分类 */
export const CHANGE = {
  FIRST_RUN: 'FIRST_RUN',      // 首次运行：无基线，建立基线
  UNCHANGED: 'UNCHANGED',      // 组数与基线一致
  ADDED: 'ADDED',              // 组数增加
  REMOVED: 'REMOVED',          // 组数减少
  REORDERED: 'REORDERED',      // 数量不变但组编号集合变了（换组）
  ERROR: 'ERROR',              // 无法判定（数据异常）
};

/**
 * 从 groups 数组提取组编号集合。
 * @param {Array} groups 云端 groups 集合
 * @returns {{codes:string[], duplicates:string[], malformed:any[]}}
 */
export function extractGroupCodes(groups) {
  const list = Array.isArray(groups) ? groups : [];
  const codes = [];
  const seen = new Set();
  const duplicates = [];
  const malformed = [];

  for (const g of list) {
    const raw = g && g.code;
    if (raw == null || String(raw).trim() === '') {
      malformed.push(g);
      continue;
    }
    const code = String(raw).trim();
    if (seen.has(code)) duplicates.push(code);
    seen.add(code);
    codes.push(code);
  }
  return { codes, duplicates, malformed };
}

/**
 * 比较当前组数与基线。
 *
 * 边界情况都在这里处理，调用方不用重复判断：
 *   · baseline 为 null / 无 groups → FIRST_RUN
 *   · 当前数据异常（duplicates / malformed）→ ERROR（不更新基线，避免污染）
 *   · 数量与集合都一致 → UNCHANGED
 *   · 只增不减 → ADDED
 *   · 只减不增 → REMOVED
 *   · 有增有减 → 也报 REMOVED 优先（因为减少更危险，需要人工确认）
 *   · 数量相同但集合不同 → REORDERED
 *
 * @param {object|null} baseline 基线快照
 * @param {Array} groups 当前 groups
 * @returns {object} 判定结果，含 added / removed 明细
 */
export function diffGroupCount(baseline, groups) {
  const cur = extractGroupCodes(groups);

  // 数据异常优先报告：重复编号或空编号说明数据本身有问题，先修数据
  if (cur.duplicates.length || cur.malformed.length) {
    return {
      change: CHANGE.ERROR,
      previousCount: baseline && Number.isFinite(baseline.count) ? baseline.count : null,
      currentCount: cur.codes.length,
      added: [],
      removed: [],
      duplicates: cur.duplicates,
      malformedCount: cur.malformed.length,
      message: `云端 groups 数据异常：重复编号 ${cur.duplicates.length} 个${cur.duplicates.length ? '（' + cur.duplicates.slice(0, 5).join(',') + '）' : ''}；`
        + `缺少编号 ${cur.malformed.length} 条。请先修复数据，监测器不做判定。`,
    };
  }

  // 首次运行：没有基线，建立它
  if (!baseline || !Array.isArray(baseline.codes) || !Number.isFinite(baseline.count)) {
    return {
      change: CHANGE.FIRST_RUN,
      previousCount: null,
      currentCount: cur.codes.length,
      added: [],
      removed: [],
      message: `首次运行，已记录基线：${cur.codes.length} 组（${cur.codes[0] || '—'} ~ ${cur.codes[cur.codes.length - 1] || '—'}）`,
    };
  }

  const prevSet = new Set(baseline.codes);
  const curSet = new Set(cur.codes);
  const added = cur.codes.filter((c) => !prevSet.has(c));
  const removed = baseline.codes.filter((c) => !curSet.has(c));

  if (added.length === 0 && removed.length === 0) {
    return {
      change: CHANGE.UNCHANGED,
      previousCount: baseline.count,
      currentCount: cur.codes.length,
      added: [], removed: [],
      message: `组数未变：${cur.codes.length} 组`,
    };
  }

  // 有减 → 报 REMOVED（哪怕同时有增）：减少更危险，需要人工确认
  if (removed.length > 0) {
    // 数量恰好持平时（换组），措辞不能说「减少 N → N」——读起来自相矛盾
    const head = baseline.count === cur.codes.length
      ? `组编号变化（数量持平 ${cur.codes.length} 组，但成员换了）`
      : `组数减少：${baseline.count} → ${cur.codes.length}`;
    return {
      change: CHANGE.REMOVED,
      previousCount: baseline.count,
      currentCount: cur.codes.length,
      added, removed,
      message: `${head}，移除 ${removed.length} 组（${removed.slice(0, 8).join(',')}${removed.length > 8 ? '…' : ''}）`
        + (added.length ? `；同时新增 ${added.length} 组（${added.slice(0, 8).join(',')}${added.length > 8 ? '…' : ''}）` : ''),
    };
  }

  // 纯新增
  return {
    change: CHANGE.ADDED,
    previousCount: baseline.count,
    currentCount: cur.codes.length,
    added, removed: [],
    message: `组数增加：${baseline.count} → ${cur.codes.length}，新增 ${added.length} 组（${added.slice(0, 8).join(',')}${added.length > 8 ? '…' : ''}）`,
  };
}

/* --------------------------- 基线持久化 --------------------------- */

/**
 * 读取基线文件。文件不存在 / 损坏都返回 null（视作首次运行）。
 * 损坏时不抛错 —— 监测器不该因为一个坏文件就整体罢工。
 */
export function readBaseline(file) {
  try {
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, 'utf8');
    const j = JSON.parse(raw);
    if (!j || !Array.isArray(j.codes) || !Number.isFinite(j.count)) return null;
    return j;
  } catch {
    return null;
  }
}

/** 原子写基线：先写临时文件再 rename，避免半截文件 */
export function writeBaseline(file, groups) {
  const { codes } = extractGroupCodes(groups);
  const snapshot = {
    count: codes.length,
    codes: codes.slice().sort(),
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return snapshot;
}

/* --------------------------- 定期轮询 --------------------------- */

/**
 * 启动一个定时监测循环。
 *
 * 【为什么用串行 await 而不是 setInterval】
 * setInterval 在上一次回调没跑完时会叠加，云存储请求慢的时候会堆请求。
 * 这里改成「跑完 → 睡 → 再跑」，天然不会重入。
 *
 * @param {object} p
 * @param {Function} p.probe         () => Promise<Array>，返回当前 groups
 * @param {number}   p.intervalMs    轮询间隔
 * @param {Function} p.onChange      (diff) => void|Promise，检测到变化时调用
 * @param {Function} [p.onUnchanged] (diff) => void，未变化时调用（可选，节流用）
 * @param {Function} [p.onError]     (err) => void，单次探测失败时调用（不终止循环）
 * @param {Function} [p.shouldContinue] 每轮结束后调用；返回 false 则退出循环（可选）
 * @returns {Promise<void>}          在 shouldContinue 返回 false 后 resolve
 */
export async function watchGroupCount({ probe, intervalMs, onChange, onUnchanged, onError, shouldContinue }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let baseline = null;

  while (true) {
    try {
      const groups = await probe();
      const diff = diffGroupCount(baseline, groups);

      if (diff.change === CHANGE.ERROR) {
        /* 错误数据不覆盖基线：否则一次异常读取就把好基线毁掉，
           下一轮反而会误判为「组数大幅变化」。 */
        if (onError) onError(new Error(diff.message));
      } else {
        /* 回调签名为 (diff, groups)：调用方需要原始 groups 来更新基线文件。
           只传 diff 的话，调用方还得再拷一份代码去提取编号。 */
        if (diff.change === CHANGE.FIRST_RUN || diff.change === CHANGE.UNCHANGED) {
          baseline = { count: diff.currentCount, codes: extractGroupCodes(groups).codes.slice().sort() };
          if (onUnchanged) onUnchanged(diff, groups);
        } else {
          if (onChange) await onChange(diff, groups);
          /* 变化处理完后基线才前移：若 onChange 抛错，基线不动，
             下一轮还会再报一次 —— 宁可重复告警，也不要静默丢掉变化。 */
          baseline = { count: diff.currentCount, codes: extractGroupCodes(groups).codes.slice().sort() };
        }
      }
    } catch (e) {
      // 单次探测失败不影响后续轮询（网络抖动是常态）
      if (onError) onError(e);
    }

    /* 是否继续：只看 shouldContinue。
       间隔只决定「继续前睡多久」，不再兼任「跑几轮」的开关 ——
       原先 if (intervalMs>0) sleep else return 的写法，
       会让 intervalMs=0 直接吞掉 shouldContinue 的判断，
       导致「跑两轮」的调用方永远只拿到第一轮。 */
    if (shouldContinue && !shouldContinue()) return;
    if (intervalMs > 0) await sleep(intervalMs);
  }
}
