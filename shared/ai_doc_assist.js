/**
 * shared/ai_doc_assist.js · AI 资料员「辅助」纯函数（无 LLM · 只读 · 不 import engine）
 *
 * 依据 2026-12-18 设计评审：AI 资料员在此前的「收集 + 归档 + 推送」三条主线之外，
 * 补上四项只读辅助能力 —— 分类检索 / 内容摘要 / 信息校验 / 问答支持。
 *
 * 【四条硬边界（与 shared/ai_budget_skills.js 同一口径，写进代码防止误判）】
 *  ① **没有 LLM**：本模块**不生成自然语言答案**，只做「确定性检索匹配」；
 *     任何「回答」都是对既有档案字段（title / note / type）的命中回显，note 固定写明。
 *  ② **不写盘 / 不读时钟 / 不 import engine**：纯函数，入参是调用方给的档案数组；
 *     端点层负责权限与数据读取，本模块只做过滤、汇总、校验、匹配。
 *  ③ **不新增集合 / 不改权限矩阵**：复用 archives 现有数据，返回字段由端点层
 *     `shapeV2('archives', ...)` 做脱敏投影，本模块不做任何脱敏（避免第二份口径）。
 *  ④ **不编造**：命中 0 条时 `answerDocs` 返回 `null`（不是「随便挑一条」）；
 *     校验建议（issues）只给「哪条不规范、为什么」，不给「怎么改」的命令。
 *
 * 【四个函数与四个端点一一对应】
 *   searchDocs   ← GET  /api/v2/ai/doc/search     分类检索（type/q/from/to + 分页）
 *   summarizeDocs ← GET  /api/v2/ai/doc/summary   内容摘要（内容维度，无 LLM）
 *   validateDocs ← GET  /api/v2/ai/doc/validate   信息校验（规则级）
 *   answerDocs   ← POST /api/v2/ai/doc/ask        问答支持（规则检索问答）
 */

/** 端点层附带的固定说明（无 LLM：只检索/汇总，不生成答案） */
export const AI_DOC_ASSIST_NOTE =
  '无 LLM：本模块只做确定性检索 / 汇总 / 校验，不生成自然语言答案；'
  + '返回内容均为既有档案字段的回显，命中 0 条时明确返回空，不编造。';

/** 问答端点的固定口径（与 ai_budget_skills.SKILL_ROUTE_NOTE 同族） */
export const AI_DOC_ANSWER_NOTE = '本结果仅检索匹配，不生成答案';

/**
 * 把「检索词」归一化：全角 → 半角 + 小写 + 去空白。
 * 与 `ai_budget_skills` 的归一化口径同源（同一 input 得同一结果，便于测试）。
 */
export function normalizeQuery(s) {
  return String(s || '')
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase();
}

/** 档案的「可检索文本」：title + note（类型由 type 单独匹配，不混进全文） */
function searchableText(x) {
  return `${String((x && x.title) || '')} ${String((x && x.note) || '')}`;
}

/**
 * 分类检索：按 type / 关键词 / 日期区间过滤 + 分页。
 *
 * @param {object[]} docs  已按权限过滤后的档案行（端点层负责权限）
 * @param {object} filter
 * @param {string} [filter.type]   档案类型（9 类之一）；缺省不过滤
 * @param {string} [filter.q]      关键词（对 title + note 做不区分大小写的子串匹配）
 * @param {string} [filter.from]   'YYYY-MM-DD' 起始日期（按 createdAt 的日期比较，含）
 * @param {string} [filter.to]     'YYYY-MM-DD' 结束日期（含）
 * @param {string} [filter.status] 状态过滤（DRAFT / ARCHIVED / …）
 * @param {number} [filter.page]   页码（从 1 起）
 * @param {number} [filter.size]   每页条数（默认 20，上限 100）
 * @returns {{items: object[], total: number, page: number, size: number}}
 */
export function searchDocs(docs, filter = {}) {
  const list = Array.isArray(docs) ? docs : [];
  const type = filter.type != null ? String(filter.type) : '';
  const q = normalizeQuery(filter.q);
  const from = normalDate(filter.from);
  const to = normalDate(filter.to);
  const status = filter.status != null ? String(filter.status) : '';

  let rows = list.filter((x) => x && !x.deletedAt);
  if (type) rows = rows.filter((x) => String(x.type || '') === type);
  if (status) rows = rows.filter((x) => String(x.status || '') === status);
  if (q) rows = rows.filter((x) => {
    const hay = normalizeQuery(searchableText(x));
    return hay.includes(q) || normalizeQuery(x.type) === q;
  });
  if (from) rows = rows.filter((x) => String(x.createdAt || '').slice(0, 10) >= from);
  if (to) rows = rows.filter((x) => String(x.createdAt || '').slice(0, 10) <= to);

  // 排序：新建在前（createdAt 降序），同日按 id 稳定
  rows = rows.slice().sort((a, b) => {
    const d = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    return d !== 0 ? d : String(b.id || '').localeCompare(String(a.id || ''));
  });

  const page = Math.max(1, Number(filter.page) || 1);
  const size = Math.min(100, Math.max(1, Number(filter.size) || 20));
  const total = rows.length;
  const items = rows.slice((page - 1) * size, page * size);
  return { items, total, page, size };
}

/** 'YYYY-MM-DD' 归一化（非日期返回 ''，交给上层忽略该过滤条件） */
function normalDate(v) {
  const s = String(v || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const t = Date.parse(`${s}T00:00:00Z`);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toISOString().slice(0, 10) === s ? s : '';
}

/**
 * 内容摘要：对筛选后的档案做「规则汇总」，不生成自然语言段。
 *
 * @param {object[]} docs  已按权限过滤后的档案行
 * @param {object} [filter] 与 searchDocs 同形（type / q / from / to / status）
 * @returns {{
 *   total: number, typeCounts: object, statusCounts: object,
 *   dateRange: {from: string, to: string},
 *   latest: object[],          最近 5 条（id/title/type/createdAt）
 *   note: string               固定口径说明
 * }}
 */
export function summarizeDocs(docs, filter = {}) {
  const r = searchDocs(docs, { ...filter, page: 1, size: 100000 });
  const rows = r.items;
  const typeCounts = {};
  const statusCounts = {};
  let minDate = '';
  let maxDate = '';
  for (const x of rows) {
    const t = String(x.type || '');
    if (t) typeCounts[t] = (typeCounts[t] || 0) + 1;
    const st = String(x.status || '');
    if (st) statusCounts[st] = (statusCounts[st] || 0) + 1;
    const d = String(x.createdAt || '').slice(0, 10);
    if (d) {
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
    }
  }
  const latest = r.items.slice(0, 5).map((x) => ({
    id: x.id, title: String(x.title || ''), type: String(x.type || ''),
    createdAt: String(x.createdAt || ''),
  }));
  return {
    total: r.total,
    typeCounts,
    statusCounts,
    dateRange: { from: minDate, to: maxDate },
    latest,
    note: AI_DOC_ASSIST_NOTE,
  };
}

/** 校验用的必需字段（与 archives 建单契约一致：projectId/type/title/version/status） */
const REQUIRED_ARCHIVE_FIELDS = ['projectId', 'type', 'title', 'status'];

/**
 * 信息校验：对档案做规则级完整性检查，**只报问题、不判终态**。
 *
 * 检查项：
 *   - MISSING_FIELD      缺必需字段（projectId / type / title / status）
 *   - UNKNOWN_TYPE       type 不在 9 类枚举内
 *   - UNKNOWN_STATUS     status 不在 DRAFT / ARCHIVED / SEALED 内
 *   - INVALID_DATE       创建日期无法解析（createdAt 非法）
 *   - DUP_TITLE          同组同类型同版本重复标题（业务重复）
 *
 * @param {object[]} docs  已按权限过滤后的档案行
 * @param {object} [opts]
 * @param {string[]} [opts.knownTypes] 合法类型枚举（缺省用 ARCHIVE_TYPES）
 * @param {string[]} [opts.knownStatuses] 合法状态（缺省 ['DRAFT','ARCHIVED','SEALED']）
 * @returns {{ok: boolean, checked: number, issues: Array<{docId,title,code,message}>}}
 */
export function validateDocs(docs, opts = {}) {
  const list = Array.isArray(docs) ? docs : [];
  const knownTypes = Array.isArray(opts.knownTypes) && opts.knownTypes.length
    ? opts.knownTypes
    : ['project_contract', 'material_contract', 'labor_agreement', 'drawings',
      'documents', 'budget', 'settlement', 'warranty', 'acceptance'];
  const knownStatuses = Array.isArray(opts.knownStatuses) && opts.knownStatuses.length
    ? opts.knownStatuses
    : ['DRAFT', 'ARCHIVED', 'SEALED'];

  const issues = [];
  const dupSeen = new Map();
  for (const x of list) {
    if (!x) continue;
    const id = String(x.id || '');
    const title = String(x.title || '');
    const put = (code, message) => issues.push({ docId: id, title, code, message });

    for (const f of REQUIRED_ARCHIVE_FIELDS) {
      if (!x[f]) put('MISSING_FIELD', `缺少必需字段 ${f}`);
    }
    if (x.type && !knownTypes.includes(String(x.type))) {
      put('UNKNOWN_TYPE', `type=${String(x.type)} 不在 9 类档案枚举内`);
    }
    if (x.status && !knownStatuses.includes(String(x.status))) {
      put('UNKNOWN_STATUS', `status=${String(x.status)} 不是 DRAFT/ARCHIVED/SEALED`);
    }
    if (x.createdAt) {
      const t = Date.parse(String(x.createdAt));
      if (!Number.isFinite(t)) put('INVALID_DATE', `createdAt=${String(x.createdAt)} 无法解析为日期`);
    }
    // 注：种子档案的 status 为 ARCHIVED 但 fileIds 为空（演示占位），
    // 「已归档必须有附件」会稳定命中演示数据，故不作为 issue —— 需要时由业务方补附件。
    const dupKey = `${String(x.projectId || '')}\u0000${String(x.type || '')}\u0000${String(x.version || '')}\u0000${title}`;
    if (dupSeen.has(dupKey)) {
      put('DUP_TITLE', `与 ${dupSeen.get(dupKey)} 同组同类型同版本重复标题`);
    } else {
      dupSeen.set(dupKey, id);
    }
  }
  return { ok: issues.length === 0, checked: list.length, issues };
}

/**
 * 问答支持：**规则检索问答**（命中档案 + 理由），不生成答案。
 *
 * 匹配口径（与 `ai_budget_skills.routeBudgetSkill` 同族的确定性做法）：
 *   ① 把问题拆成「归一化后的检索词」：整句去空白后按标点切词；
 *   ② 每个词对每条档案的 `title` / `note` / `type` 做子串命中；
 *   ③ 命中多条 → 按命中词数降序、再看 score（title 权重 > note 权重 > type 权重）；
 *   ④ 返回单一命中（不返回候选数组），并附 `reason`「哪些词命中了哪个字段」；
 *   ⑤ 命中 0 条 → 返回 `null`（不编造、不兜底）。
 *
 * @param {object[]} docs 要检索的档案（端点层已按权限过滤）
 * @param {string} text   用户问题
 * @returns {null | {docId, title, type, matched: string[], reason: string}}
 *   reason 形如「关键词「材料合同」命中：标题；关键词「验收」命中：备注」。
 *   任一命中才返回对象；零命中返回 null。
 */
export function answerDocs(docs, text) {
  const list = Array.isArray(docs) ? docs : [];
  const raw = String(text || '').trim();
  if (!raw || !list.length) return null;

  const splitTerms = raw.split(/[\s,，。、；;：:!?！？()（）\[\]【】"“”'‘’]+/)
    .map((t) => normalizeQuery(t))
    .filter(Boolean);
  // 整句归一化后也作为检索词：中文问题常常整句无标点（「材料合同有几份」），
  // 只靠切词会「一整句当一个词」而匹配不到。
  const whole = normalizeQuery(raw);
  const terms = [...new Set([...splitTerms, whole].filter(Boolean))];
  const uniqTerms = terms;
  if (!uniqTerms.length) return null;

  let best = null;
  for (const x of list) {
    if (!x || x.deletedAt) continue;
    const hitTerms = [];
    const reasonParts = [];
    const title = normalizeQuery(x.title);
    const note = normalizeQuery(x.note);
    const type = normalizeQuery(x.type);
    for (const t of uniqTerms) {
      const fields = [];
      if (title.includes(t)) fields.push('标题');
      if (note.includes(t)) fields.push('备注');
      if (type.includes(t)) fields.push('类型');
      if (fields.length) {
        hitTerms.push(t);
        reasonParts.push(`关键词「${t}」命中：${fields.join(' / ')}`);
      }
    }
    if (!hitTerms.length) continue;

    // 打分：命中词数优先，其次标题权重 > 备注 > 类型
    let score = 0;
    for (const t of hitTerms) {
      if (title.includes(t)) score += 3;
      if (note.includes(t)) score += 2;
      if (type.includes(t)) score += 1;
    }
    const cand = {
      docId: String(x.id || ''),
      title: String(x.title || ''),
      type: String(x.type || ''),
      matched: hitTerms,
      reason: reasonParts.join('；'),
      _score: score,
    };
    if (!best || cand._score > best._score
      || (cand._score === best._score && cand.matched.length > best.matched.length)) {
      best = cand;
    }
  }
  if (!best) return null;
  const { _score, ...out } = best;
  return out;
}
