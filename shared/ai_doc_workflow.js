/**
 * shared/ai_doc_workflow.js · AI 资料员的两条定时工作流
 *
 * ============================================================================
 * 一、这个模块负责什么
 * ============================================================================
 * AI 资料员（AI_DOC）在两个时间节点各做一件事：
 *
 *   ┌─ 每周六 · 工程例会之后 ──────────────────────────────────┐
 *   │ 读交流窗口里「例会协定」→ 生成下周施工计划 + 材料到场计划   │
 *   │ 每天 08:30 把这两份计划推给指定对象，并文字提示需协调的相关方 │
 *   └──────────────────────────────────────────────────────┘
 *
 *   ┌─ 每天 18:30 ─────────────────────────────────────────┐
 *   │ 收集当天交流窗口内的相片与文字 → 汇总整理 → 归档到工程资料库 │
 *   └──────────────────────────────────────────────────────┘
 *
 * ============================================================================
 * 二、时间节点一览
 * ============================================================================
 *   周六        工程例会（业主 + 项目管理员 + 监理员在交流窗口协定）
 *   ↓
 *   周六晚      例会协定写入交流窗口（带 #周计划 标签）
 *   ↓
 *   周日~周五   每天 08:30 推送当天适用的周计划（含需协调提示）
 *   每天 18:30  收集当日交流内容 → 汇总 → 归档
 *
 * 【为什么 08:30 是「每天」而不是「每周一」】
 * 用户要求原文是「于每天早上 8 点 30 分推送给指定对象」。
 * 每天推的理由：计划可能因天气/材料延误而调整，每天早上一份当日适用的
 * 提醒比周一一封更实用。推送内容中的「今日待办」按当天日期裁剪。
 *
 * ============================================================================
 * 三、数据来源（全部复用现有集合，不新建存储）
 * ============================================================================
 *   交流窗口   directMessages（from/to/projectId/content/attachmentIds/createdAt）
 *   席位       designatedMembers（ownerId / projectAdminId / supervisorId / aiDocIds…）
 *   施工进度   progress（经 engine 的三色灯判定算完成度）
 *   档案库     archives（type='documents'）+ attachments
 *   每日归档   dailyArchives
 *
 * ============================================================================
 * 四、例会协定怎么被读到（解析规则）
 * ============================================================================
 * 不新建「例会议定」集合，而是从交流窗口解析 —— 代价是要求与会人按格式发言。
 *
 * 【解析规则】
 *   1. 只取最近一次周六 00:00 之后、本周六之前（即「本周例会」窗口内）的消息
 *   2. 只看 projectId 匹配、且发言人是该组 ownerId / projectAdminId / supervisorId
 *      三者之一的定向消息（或群内消息）
 *   3. 消息正文含 `#周计划` 标签才纳入解析
 *   4. 每行格式：`<工种> <施工项> <计划开始日> <计划完成日>`
 *      例：`水电 开槽布线 2026-12-14 2026-12-16`
 *   5. 解析失败的行不会丢弃，而是记入 `unparsed` 让人工复核
 *
 * 【为什么用标签而不是"整段自然语言"】
 * 自然语言解析在中文里歧义太多（"下周把水电做完"到底哪天开工？）。
 * 标签 + 固定列格式是可靠性与易用性的折中：与会人仍需按格式写，
 * 但比填表单快，且失败时可精确定位到哪一行。
 */

import { trafficLightOf } from './engine.js';

/* ==========================================================================
 * 常量
 * ======================================================================== */

/** 例会协定标签：消息正文含此标签才参与解析 */
export const WEEKLY_PLAN_TAG = '#周计划';

/** 推送时间（时:分，本地时区） */
export const PUSH_TIME = { hour: 8, minute: 30 };
/** 归档时间（时:分，本地时区） */
export const ARCHIVE_TIME = { hour: 18, minute: 30 };

/** 推送对象席位（默认值，可被指定对象的显式配置覆盖） */
export const DEFAULT_PUSH_SEATS = ['ownerId', 'projectAdminId', 'supervisorId', 'contractorIds'];

/**
 * 例会的参与角色（按用户要求：业主、项目管理员、监理员）
 * 只有这三者发的 #周计划 消息才会被采纳。
 */
export const MEETING_SEATS = ['ownerId', 'projectAdminId', 'supervisorId'];

/* ==========================================================================
 * 工具函数
 * ======================================================================== */

/** 'YYYY-MM-DD'（UTC 切片，避免容器时区漂移） */
function dateOnly(v) {
  const s = String(v || '');
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

/**
 * 'YYYY-MM-DD'（本地/业务日切片，与调度器 dateKey 同源）
 *
 * 【为什么与 dateOnly 并存，而不是改 dateOnly】
 *   dateOnly 是 UTC 切片，供例会协定解析 / 周计划铺开 / 材料到场推算等 10+ 处
 *   纯日期运算使用，UTC 语义是有意设计（避免容器时区漂移，engine.js:848-858
 *   明确要求一行不改）。但「当日交流窗口」的日期口径由 server/index.js 的调度器
 *   按本地 getter 生成 dateKey，isDue() 的 8:30 / 18:30 也是本地时间；
 *   UTC+8 的 00:00–08:00 之间，消息 ISO 的日期是前一天，UTC 切片会把这批
 *   消息算到前一天 → 当日汇总系统性漏归档。
 *   因此只把「消息属于哪个业务日」这一处判定改用本地切片，其余日期运算不动。
 *
 * @param {string} v ISO 时间戳或 'YYYY-MM-DD'
 * @returns {string} 本地时区的 'YYYY-MM-DD'；无法解析返回 ''
 */
export function localDateOnly(v) {
  const s = String(v || '');
  // 纯日期串不做时区换算（dateKey 本身就是业务日，含时区反而会漂一天）
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return '';
  const dt = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

/** 两个 'YYYY-MM-DD' 之间相差的天数（b - a），非法输入返回 null */
function daysBetween(a, b) {
  const ta = Date.parse(`${dateOnly(a)}T00:00:00Z`);
  const tb = Date.parse(`${dateOnly(b)}T00:00:00Z`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
  return Math.round((tb - ta) / 86400000);
}

/** 某天是周几（0=周日 … 6=周六）；非法返回 -1 */
function weekdayOf(dateStr) {
  const t = Date.parse(`${dateOnly(dateStr)}T00:00:00Z`);
  if (!Number.isFinite(t)) return -1;
  return new Date(t).getUTCDay();
}

/** 取某个日期所在周的周六（作为「本周例会日」） */
function saturdayOf(dateStr) {
  const d = dateOnly(dateStr);
  if (!d) return '';
  const wd = weekdayOf(d);            // 0..6
  const delta = (6 - wd + 7) % 7;     // 距离本周六的天数
  return addDays(d, delta);
}

/** 日期加天数，返回 'YYYY-MM-DD' */
function addDays(dateStr, n) {
  const t = Date.parse(`${dateOnly(dateStr)}T00:00:00Z`);
  if (!Number.isFinite(t)) return '';
  return new Date(t + n * 86400000).toISOString().slice(0, 10);
}

/* ==========================================================================
 * 一、例会协定解析
 * ======================================================================== */

/**
 * 从交流窗口解析本周例会的周计划协定。
 *
 * @param {object} args
 * @param {string} args.groupCode        项目组编号，如 'PG-001'
 * @param {object[]} args.messages       directMessages 全量
 * @param {object} args.dm               designatedMembers 中该组的席位行
 * @param {string} args.today            'YYYY-MM-DD'，用于定位本周例会
 * @returns {{
 *   groupCode: string,
 *   meetingDate: string,          本周六日期
 *   windowStart: string,          解析窗口起点（上周六）
 *   items: Array<{trade, task, startDate, endDate, sourceMsgId, by}>,
 *   unparsed: Array<{msgId, by, line, reason}>,
 *   contributors: string[]        参与协定的席位名（owner/projectAdmin/supervisor）
 * }}
 */
export function parseWeeklyMeetingPlan({ groupCode, messages, dm, today }) {
  const out = {
    groupCode,
    meetingDate: '',
    windowStart: '',
    items: [],
    unparsed: [],
    contributors: [],
  };
  if (!groupCode || !Array.isArray(messages) || !dm) return out;

  const todayStr = dateOnly(today);
  if (!todayStr) return out;

  // 本周六（例会日）；若今天就是周六，就是今天
  const thisSat = saturdayOf(todayStr);
  const prevSat = addDays(thisSat, -7);
  out.meetingDate = thisSat;
  // 解析窗口：上一个周六 00:00 ~ 本周六 23:59 —— 覆盖周日晚到周六晚的协定
  out.windowStart = prevSat;

  // 允许发言的席位 → userId 集合
  const seatUserIds = new Set();
  const seatName = new Map();
  for (const seat of MEETING_SEATS) {
    const v = dm[seat];
    if (Array.isArray(v)) {
      for (const id of v) { if (id) { seatUserIds.add(String(id)); seatName.set(String(id), seat); } }
    } else if (v) {
      seatUserIds.add(String(v));
      seatName.set(String(v), seat);
    }
  }

  const startMs = Date.parse(`${prevSat}T00:00:00Z`);
  const endMs = Date.parse(`${thisSat}T23:59:59Z`);

  for (const msg of messages) {
    if (!msg) continue;
    if (String(msg.projectId || '') !== String(groupCode)) continue;

    const by = String(msg.from || msg.fromUserId || '');
    if (!seatUserIds.has(by)) continue;         // 只有三方发的才采纳

    const atMs = Date.parse(String(msg.createdAt || ''));
    if (!Number.isFinite(atMs) || atMs < startMs || atMs > endMs) continue;

    const content = String(msg.content || '');
    if (!content.includes(WEEKLY_PLAN_TAG)) continue;

    // 记录贡献者（去重）
    const seat = seatName.get(by) || by;
    if (!out.contributors.includes(seat)) out.contributors.push(seat);

    // 逐行解析：<工种> <施工项> <开始日> <完成日>
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.replace(WEEKLY_PLAN_TAG, '').trim();
      if (!line) continue;

      // 工种 / 施工项 / 两个日期；施工项允许含空格，故用贪婪匹配到倒数两个日期
      const m = /^(\S+)\s+(.+?)\s+(\d{4}-\d{2}-\d{2})\s+(\d{4}-\d{2}-\d{2})$/.exec(line);
      if (!m) {
        out.unparsed.push({ msgId: msg.id, by: seat, line, reason: '格式不符（应为：工种 施工项 开始日 完成日）' });
        continue;
      }
      const [, trade, task, s, e] = m;
      if (daysBetween(s, e) === null || daysBetween(s, e) < 0) {
        out.unparsed.push({ msgId: msg.id, by: seat, line, reason: '完成日早于开始日' });
        continue;
      }
      out.items.push({
        trade, task, startDate: s, endDate: e,
        sourceMsgId: msg.id, by: seat,
      });
    }
  }

  return out;
}

/* ==========================================================================
 * 二、周施工计划图表数据
 * ======================================================================== */

/**
 * 生成「周施工计划图表」数据（按天铺开的甘特式结构）。
 *
 * @param {object} args
 * @param {object} args.plan       parseWeeklyMeetingPlan 的返回值
 * @param {string} args.today      'YYYY-MM-DD'
 * @param {number} [args.amberWindowDays]  临期预警窗口（天）。可选：
 *   不传则回退 engine 的 AMBER_WINDOW_DAYS_DEFAULT（7），保持向后兼容。
 *   由调用方（OpsEngine.runDailyPlanPush）用 amberWindowDaysOf(this) 取值传入 ——
 *   本模块只消费数字，不自行读 policyFlags，避免出现第二份配置读取逻辑。
 * @returns {{
 *   groupCode: string,
 *   weekStart: string, weekEnd: string,
 *   days: string[],                本周 7 天日期
 *   rows: Array<{trade, task, startDate, endDate, spanDays, status, light}>,
 *   todayItems: Array<...>,        今天应做的项
 *   summary: {total, today, ongoing, upcoming, overdue}
 * }}
 */
export function buildWeeklyPlanChart({ plan, today, amberWindowDays }) {
  const todayStr = dateOnly(today);
  const thisSat = plan && plan.meetingDate ? plan.meetingDate : saturdayOf(todayStr);
  // 计划周：例会次日起 7 天（周日~周六）
  const weekStart = addDays(thisSat, 1);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const weekEnd = days[6];

  const items = (plan && Array.isArray(plan.items)) ? plan.items : [];
  const rows = items.map((it) => {
    const span = daysBetween(it.startDate, it.endDate);
    // 三色灯：沿用 engine 的唯一判定，不自造规则
    //   light 由「已过天数 / 总天数」推算进度百分比后交给 trafficLightOf
    // 【关键：percent 是「计划进度」，不是「时间流逝比例」】
    // 初版把「已过天数 / 总天数」当 percent，导致过期项算出 100 →
    // trafficLightOf 判 DONE/GREY（当成已完成）。实测发现：
    // 一个 12-01~12-03 的项今天 12-09 还没做，却显示灰色「已完成」。
    //
    // 正确做法：例会生成的是**计划**，没有实际完成度可依。
    //   · 计划结束日已过 → percent 给 50（<100）→ trafficLightOf 判 RED 逾期
    //   · 其余           → percent 保持 0 → 由 planEnd 决定 RED/AMBER/GREEN
    // 真实完成度应来自 progress 集合，此处不臆造。
    const endPassed = it.endDate < todayStr;
    const percent = endPassed ? 50 : 0;
    // 沿用 engine 的唯一定义：trafficLightOf({percent, planEnd}, today)
    // 返回 { status, light }；light ∈ GREY/RED/AMBER/GREEN
    // 临期窗口由调用方传入（不传则 engine 内部回退默认 7 天）。
    const traffic = trafficLightOf({ percent, planEnd: it.endDate }, todayStr, { amberWindowDays });

    let status = 'upcoming';
    if (it.startDate <= todayStr && it.endDate >= todayStr) status = 'ongoing';
    else if (it.startDate > todayStr) status = 'upcoming';
    else if (it.endDate < todayStr) status = 'overdue';

    return {
      ...it,
      spanDays: Number.isFinite(span) ? span + 1 : 0,
      percent,
      light: traffic.light,
      trafficStatus: traffic.status,
      status,
    };
  });

  const todayItems = rows.filter((r) => r.status === 'ongoing');
  const summary = {
    total: rows.length,
    today: todayItems.length,
    ongoing: rows.filter((r) => r.status === 'ongoing').length,
    upcoming: rows.filter((r) => r.status === 'upcoming').length,
    overdue: rows.filter((r) => r.status === 'overdue').length,
  };

  return {
    groupCode: plan ? plan.groupCode : '',
    weekStart, weekEnd, days,
    rows, todayItems, summary,
  };
}

/* ==========================================================================
 * 三、周材料到场计划图表数据
 * ======================================================================== */

/**
 * 从周施工计划推导「材料到场计划」：每个施工项提前 N 天备料。
 *
 * 【为什么按施工项推而不是另存一份材料计划】
 * 用户原文只要求「据此制作周材料到场计划图表」——「据此」= 依据施工计划。
 * 另存一份就需要与会人再录一遍材料，与「由 AI 资料员据此制作」不符。
 *
 * 备料提前量按工种给默认值（水电 3 天、泥瓦 2 天、木工 2 天、油漆 1 天、其他 1 天），
 * 因为不同工种的进场材料配送周期不同。可用 MATERIAL_LEAD_DAYS 覆盖。
 */
export const MATERIAL_LEAD_DAYS = {
  水电: 3, 泥瓦: 2, 木工: 2, 油漆: 1, 安装: 1, 其他: 1,
};

/**
 * 生成材料到场计划。
 *
 * @param {object} args
 * @param {object} args.plan   parseWeeklyMeetingPlan 返回值
 * @param {string} args.today  'YYYY-MM-DD'
 * @param {number} [args.amberWindowDays]  临期预警窗口（天）。可选，缺省回退 engine 默认 7；
 *   与会人可在 policyFlags.amberWindowDays 里覆盖，取值由调用方传入。
 * @returns {{
 *   rows: Array<{trade, task, materialDay, workStart, leadDays, light, status}>,
 *   todayRows: Array<...>,
 *   summary: {total, today, overdue, upcoming}
 * }}
 */
export function buildMaterialArrivalChart({ plan, today, amberWindowDays }) {
  const todayStr = dateOnly(today);
  const items = (plan && Array.isArray(plan.items)) ? plan.items : [];

  const rows = items.map((it) => {
    const lead = MATERIAL_LEAD_DAYS[it.trade] ?? MATERIAL_LEAD_DAYS['其他'];
    const materialDay = addDays(it.startDate, -lead);
    const diff = daysBetween(todayStr, materialDay);   // 正=还没到；0=今天；负=已过

    let status = 'upcoming';
    if (diff === 0) status = 'today';
    else if (diff < 0) status = 'overdue';

    // 灯色沿用 trafficLightOf，不另造规则。实测过的判定链（见 engine.js:716）：
    //   percent>=100            → GREY（完成）
    //   planEnd 已过 且 percent<100 → RED（逾期）
    //   planEnd-今天 ≤N 天 且 percent<80 → AMBER（临期；N 可配置，默认 7）
    //   其余                    → GREEN
    //
    // 【材料场景怎么映射】
    //   · 今天该到（status=today）→ percent 给 100 → GREY「已到备料日、进入执行」
    //   · 已逾期（planEnd 已过）   → percent 给 50（<100）→ RED
    //   · 明天到（差 1 天）        → percent 给 50（<80 且临期）→ AMBER
    //   · 后天及以后               → percent 给 90（≥80）→ GREEN
    // 关键：临期判定同时要求「≤N 天」和「percent<80」，所以 percent 必须真的压在 80 以下
    // 才会变黄 —— 初版给了 90，导致「明天到」被错判成绿灯（实测发现）。
    let percent;
    if (status === 'today') percent = 100;
    else if (status === 'overdue') percent = 50;
    else percent = (Number.isFinite(diff) && diff <= 1) ? 50 : 90;

    const traffic = trafficLightOf({ percent, planEnd: materialDay }, todayStr, { amberWindowDays });

    return {
      trade: it.trade, task: it.task,
      materialDay, workStart: it.startDate, leadDays: lead,
      light: traffic.light, trafficStatus: traffic.status, status,
    };
  });

  const todayRows = rows.filter((r) => r.status === 'today');
  return {
    rows, todayRows,
    summary: {
      total: rows.length,
      today: todayRows.length,
      overdue: rows.filter((r) => r.status === 'overdue').length,
      upcoming: rows.filter((r) => r.status === 'upcoming').length,
    },
  };
}

/* ==========================================================================
 * 四、需协调相关方的文字提示
 * ======================================================================== */

/**
 * 生成「需协调相关方」的纯文字提示。
 *
 * 【为什么必须是文字而不是只给图表】
 * 用户明确要求「并以文字方式提示需要协调的相关方」。
 * 图表的灯色只能表达"紧不紧"，说不清"该找谁"——而这正是要协调的部分。
 *
 * @param {object} args
 * @param {object} args.weeklyChart   周施工计划
 * @param {object} args.materialChart 材料到场计划
 * @returns {string[]} 每条一句，可直接拼进消息正文
 */
export function buildCoordinationNotes({ weeklyChart, materialChart }) {
  const notes = [];
  if (!weeklyChart) return notes;

  // ① 今日施工项 → 提示施工相关方
  const today = weeklyChart.todayItems || [];
  if (today.length) {
    const trades = [...new Set(today.map((x) => x.trade))];
    notes.push(`今日施工 ${today.length} 项（${trades.join('、')}），请施工方确认人员与场地就绪。`);
  }

  // ② 材料今日到场 → 提示供应商 + 业主签收
  const matToday = (materialChart && materialChart.todayRows) || [];
  if (matToday.length) {
    const list = matToday.map((x) => `${x.trade}${x.task}`).join('、');
    notes.push(`今日材料到场 ${matToday.length} 项（${list}），请供应商按时送达，业主/监理现场签收。`);
  }

  // ③ 材料备料期已过但施工未开始 → 预警
  const matOverdue = (materialChart && materialChart.rows || []).filter((x) => x.status === 'overdue');
  if (matOverdue.length) {
    const list = matOverdue.slice(0, 3).map((x) => `${x.trade}${x.task}`).join('、');
    const more = matOverdue.length > 3 ? ` 等 ${matOverdue.length} 项` : '';
    notes.push(`备料日已过但未确认到场：${list}${more}，请供应商立即反馈到货时间。`);
  }

  // ④ 施工项已逾期 → 提示项目管理员
  const overdue = (weeklyChart.rows || []).filter((x) => x.status === 'overdue');
  if (overdue.length) {
    const list = overdue.slice(0, 3).map((x) => `${x.trade}${x.task}`).join('、');
    const more = overdue.length > 3 ? ` 等 ${overdue.length} 项` : '';
    notes.push(`施工项已逾期：${list}${more}，请项目管理员核实并调整下周计划。`);
  }

  if (!notes.length) {
    notes.push('今日无待协调事项。');
  }
  return notes;
}

/* ==========================================================================
 * 五、每日汇总归档
 * ======================================================================== */

/**
 * 汇总某天交流窗口内的相片与文字，产出归档条目。
 *
 * @param {object} args
 * @param {string} args.groupCode
 * @param {string} args.day       'YYYY-MM-DD'
 * @param {object[]} args.messages directMessages 全量
 * @param {object[]} args.attachments attachments 全量
 * @returns {{
 *   groupCode, day,
 *   messageCount, photoCount, textCount,
 *   photoFileIds: string[],
 *   texts: Array<{by, at, content}>,
 *   isEmpty: boolean,
 *   missingAttachments: string[]   引用存在但附件记录缺失的 id（用于排查）
 * }}
 */
export function summarizeDailyWindow({ groupCode, day, messages, attachments }) {
  const d = dateOnly(day);
  const out = {
    groupCode, day: d,
    messageCount: 0, photoCount: 0, textCount: 0,
    photoFileIds: [], texts: [],
    isEmpty: true, missingAttachments: [],
  };
  if (!d || !Array.isArray(messages)) return out;

  const attById = new Map(
    (Array.isArray(attachments) ? attachments : [])
      .filter((a) => a && a.id)
      .map((a) => [String(a.id), a]),
  );

  for (const msg of messages) {
    if (!msg) continue;
    if (String(msg.projectId || '') !== String(groupCode)) continue;

    // 按「消息创建时间的本地/业务日」判断是否属于当天。
    //   day 是调度器按本地 getter 生成的 dateKey；此处必须同源，否则 UTC+8
    //   00:00–08:00 发的消息（ISO 记为前一天）会被算进前一天而漏归档。
    //   其余日期运算仍走 dateOnly（UTC），不改动其语义。
    if (localDateOnly(msg.createdAt) !== d) continue;

    out.messageCount += 1;

    const text = String(msg.content || '').trim();
    if (text) {
      out.textCount += 1;
      out.texts.push({
        by: String(msg.fromName || msg.from || ''),
        at: String(msg.createdAt || ''),
        content: text,
      });
    }

    const ids = Array.isArray(msg.attachmentIds) ? msg.attachmentIds : [];
    for (const fid of ids) {
      const key = String(fid);
      if (out.photoFileIds.includes(key)) continue;      // 去重
      const att = attById.get(key);
      if (!att) {
        out.missingAttachments.push(key);                // 引用存在但记录缺失
        continue;
      }
      // 只收图片类（photo / image / 有 imageMime 的）
      const kind = String(att.kind || att.type || '').toLowerCase();
      const mime = String(att.mime || att.contentType || '').toLowerCase();
      if (kind === 'photo' || kind === 'image' || mime.startsWith('image/')) {
        out.photoFileIds.push(key);
        out.photoCount += 1;
      }
    }
  }

  out.isEmpty = out.messageCount === 0;
  return out;
}

/* ==========================================================================
 * 六、时间判定（交给调度器用）
 * ======================================================================== */

/**
 * 判断「现在是否到了该触发某件事的时刻」。
 *
 * 【为什么用「分钟窗口」而不是「精确等于」】
 * setInterval 有漂移，不可能正好在 08:30:00.000 触发。
 * 判定条件：当前时刻 ≥ 目标时刻，且同一分钟内尚未触发过。
 * 去重由调用方记录的 `lastRunDate` 保证。
 *
 * @param {string} nowIso     当前时间（ISO）
 * @param {{hour:number, minute:number}} target 目标时刻（本地时区）
 * @param {string} lastRunDate 上次触发日期 'YYYY-MM-DD'，同日不再触发
 * @returns {{due: boolean, dateKey: string}}
 */
export function isDue(nowIso, target, lastRunDate) {
  const now = new Date(nowIso);
  if (Number.isNaN(now.getTime())) return { due: false, dateKey: '' };

  // 本地时区的日期键（用户定义的 8:30 / 18:30 是本地时间）
  const y = now.getFullYear();
  const mo = String(now.getMonth() + 1).padStart(2, '0');
  const da = String(now.getDate()).padStart(2, '0');
  const dateKey = `${y}-${mo}-${da}`;

  if (lastRunDate === dateKey) return { due: false, dateKey };

  const targetToday = new Date(y, now.getMonth(), now.getDate(), target.hour, target.minute, 0, 0);
  return { due: now.getTime() >= targetToday.getTime(), dateKey };
}
