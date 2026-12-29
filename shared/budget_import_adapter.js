/**
 * 图纸工程量受控导入适配层（T6 · 跨外部勾稽，立项 TC-T6-20261222-01，试点方案 A）
 *
 * 【背景 / 口径】
 *   权威源 = 图纸工程量（设计/预算系统导出 CSV/XLSX），填报人 = 造价工程师按预算书导入。
 *   本模块只做「CSV 文本 → measuredQty 行映射」的纯函数解析与计划，**不读文件、不联网、
 *   不读环境变量、不硬编码任何数据源、不写库**；真正落库由 engine 的受控端点在
 *   `execute:true` 时按本模块产出的 updates 就地只改 measuredQty（不碰 quantity/unitPrice/amount）。
 *
 * 【与 takeoff_adapter.js 同构的安全基线】
 *   1. 默认 `IMPORT_EXECUTE_DEFAULT = false`：不传 `execute:true` 一律返回
 *      `{ executed:false, reason:'IMPORT_DISABLED' }`，与现状 100% 相同（A4 / A7）。
 *   2. 数据源由调用方注入 `csvText`（T6 硬约束：不联网、不硬编码、不自造数据源）。
 *   3. 本模块是纯函数只读库模块，`check_script_sideeffects --shared` 判只读（A4）。
 *   4. 偏差口径与阈值统一复用 `shared/budget_items.js` 的 `ITEM_DEVIATION_THRESHOLD`（A5）。
 *
 * 【CSV 契约（英文契约版，A3）】
 *   表头：itemId,bookId,listKey,seq,name,unit,quantity,measuredQty,remark
 *   · itemId 为 budgetItems 主键（itemIdOf(bookId, listKey, seq) = bi-{bookId}-{listKey}-{seq:02d}）
 *   · measuredQty 为 ≥ 0 的有限数；留空 = 未量测（不追加 C13，不误当 0）
 *   · 只产出 { itemId, measuredQty } 更新，不碰金额字段
 */

import { ITEM_LIST_KEYS, ITEM_DEVIATION_THRESHOLD, itemIdOf } from './budget_items.js';

/** 默认开关 —— 恒定 false，不随环境变化；要导入只能每次显式传 execute:true */
export const IMPORT_EXECUTE_DEFAULT = false;

/** 适配器版本号 */
export const BUDGET_IMPORT_ADAPTER_VERSION = '1.0.0';

/** 数据源契约版本（供受控端点与调用方核对） */
export const BUDGET_IMPORT_CONTRACT_VERSION = '1.0.0';

/** 英文契约表头（与批量导入 CSV 模板逐字一致） */
export const BUDGET_IMPORT_CSV_HEADER = 'itemId,bookId,listKey,seq,name,unit,quantity,measuredQty,remark';

/** 解析 / 计划 / 执行的 reason 枚举 */
export const BUDGET_IMPORT_REASONS = Object.freeze({
  OK: 'OK',
  IMPORT_DISABLED: 'IMPORT_DISABLED',
  NO_SOURCE_DATA: 'NO_SOURCE_DATA',
  BAD_HEADER: 'BAD_HEADER',
  BAD_CSV_ROW: 'BAD_CSV_ROW',
  NOTHING_TO_UPDATE: 'NOTHING_TO_UPDATE',
});

/** CSV 单行解析（支持引号包裹与 "" 转义，纯字符串处理） */
function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      out.push(cur); cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/**
 * 解析英文契约 CSV 文本（纯函数，无 I/O）。
 * 入参：csvText（调用方注入的图纸工程量导出文本）
 * 出参：{ ok, reason, header, rows, errors }
 *   rows: [{ itemId, bookId, listKey, seq, name, unit, quantity, measuredQty|null, remark }]
 *   其中 measuredQty === null 表示该行「未量测」，不得当成 0 写入。
 */
export function parseMeasuredCsv(csvText) {
  if (typeof csvText !== 'string' || !csvText.trim()) {
    return { ok: false, reason: BUDGET_IMPORT_REASONS.NO_SOURCE_DATA, header: '', rows: [], errors: [] };
  }
  const text = csvText.replace(/^\uFEFF/, '');
  const lines = text.split(/\r\n|\n|\r/).filter((l) => l.trim() !== '');
  if (lines.length < 2) {
    return { ok: false, reason: BUDGET_IMPORT_REASONS.BAD_HEADER, header: lines[0] || '', rows: [], errors: ['CSV 只有表头、无数据行'] };
  }
  const header = splitCsvLine(lines[0]).map((s) => s.trim());
  const want = BUDGET_IMPORT_CSV_HEADER.split(',');
  if (header.length !== want.length || want.some((h, i) => header[i] !== h)) {
    return { ok: false, reason: BUDGET_IMPORT_REASONS.BAD_HEADER, header: header.join(','), rows: [],
      errors: [`表头须为 ${BUDGET_IMPORT_CSV_HEADER}`] };
  }
  const rows = [];
  const errors = [];
  const seen = new Set();
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    if (cells.length !== want.length) {
      errors.push(`第 ${i + 1} 行列数 ${cells.length} ≠ ${want.length}`);
      continue;
    }
    const [itemId, bookId, listKey, seqRaw, name, unit, quantityRaw, measuredRaw, remark] = cells.map((s) => s.trim());
    if (!itemId) { errors.push(`第 ${i + 1} 行 itemId 为空`); continue; }
    if (seen.has(itemId)) { errors.push(`第 ${i + 1} 行 itemId 重复：${itemId}`); continue; }
    seen.add(itemId);
    if (!BOOK_PREFIX_OK(bookId)) { errors.push(`第 ${i + 1} 行 bookId 为空`); continue; }
    if (!ITEM_LIST_KEYS.includes(listKey)) {
      errors.push(`第 ${i + 1} 行 listKey 非法：${listKey}`);
      continue;
    }
    const seq = Number(seqRaw);
    if (!Number.isInteger(seq) || seq < 1) { errors.push(`第 ${i + 1} 行 seq 非法：${seqRaw}`); continue; }
    const expectId = itemIdOf(bookId, listKey, seq);
    if (itemId !== expectId) {
      errors.push(`第 ${i + 1} 行 itemId 与行键不一致：${itemId} ≠ ${expectId}`);
      continue;
    }
    const quantity = quantityRaw === '' ? null : Number(quantityRaw);
    if (quantity !== null && (!Number.isFinite(quantity) || quantity <= 0)) {
      errors.push(`第 ${i + 1} 行 quantity 非法：${quantityRaw}`);
      continue;
    }
    let measuredQty = null;
    if (measuredRaw !== '') {
      measuredQty = Number(measuredRaw);
      if (!Number.isFinite(measuredQty) || measuredQty < 0) {
        errors.push(`第 ${i + 1} 行 measuredQty 非法：${measuredRaw}`);
        continue;
      }
    }
    rows.push({ itemId, bookId, listKey, seq, name, unit, quantity, measuredQty, remark });
  }
  return { ok: errors.length === 0, reason: errors.length ? BUDGET_IMPORT_REASONS.BAD_CSV_ROW : BUDGET_IMPORT_REASONS.OK,
    header: header.join(','), rows: errors.length ? [] : rows, errors };
}

function BOOK_PREFIX_OK(s) {
  return typeof s === 'string' && s.trim() !== '' && /^[A-Za-z0-9_-]+$/.test(s.trim());
}

/**
 * 行映射计划（纯函数，不写库）：CSV 行 → budgetItems 行的 measuredQty 更新清单。
 * 入参：rows（parseMeasuredCsv 产出）、items（目标预算书条目）、opts.deviationThreshold（可选覆盖）
 * 出参：{ applicable, reason, updates, skipped, measuredCount, deviations }
 *   updates: [{ itemId, measuredQty, beforeMeasuredQty }] —— 只含 measuredQty，不碰金额
 */
export function planMeasuredImport(rows, items, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  const byId = new Map();
  for (const it of list) if (it && it.id != null) byId.set(String(it.id), it);
  const updates = [];
  const skipped = [];
  const seen = new Set();
  for (const r of (Array.isArray(rows) ? rows : [])) {
    const itemId = r && r.itemId != null ? String(r.itemId) : '';
    if (!itemId) { skipped.push({ itemId: '', reason: 'INVALID_ITEM_ID' }); continue; }
    if (seen.has(itemId)) { skipped.push({ itemId, reason: 'DUPLICATE_ITEM' }); continue; }
    seen.add(itemId);
    const mq = r && r.measuredQty;
    if (mq === null || mq === undefined || mq === '') {
      skipped.push({ itemId, reason: 'UNMEASURED' });
      continue;
    }
    if (typeof mq !== 'number' || !Number.isFinite(mq) || mq < 0) {
      skipped.push({ itemId, reason: 'INVALID_MEASURED_QTY' });
      continue;
    }
    const row = byId.get(itemId);
    if (!row) { skipped.push({ itemId, reason: 'ITEM_NOT_FOUND' }); continue; }
    const before = (typeof row.measuredQty === 'number' && Number.isFinite(row.measuredQty)) ? row.measuredQty : null;
    if (before !== null && before === mq) { skipped.push({ itemId, reason: 'UNCHANGED' }); continue; }
    updates.push({ itemId, measuredQty: mq, beforeMeasuredQty: before });
  }
  const threshold = (opts && typeof opts.deviationThreshold === 'number' && Number.isFinite(opts.deviationThreshold) && opts.deviationThreshold > 0)
    ? opts.deviationThreshold : ITEM_DEVIATION_THRESHOLD;
  // 口径统一：deviation = (measuredQty - quantity) / quantity，绝对值 > 阈值判红
  const deviations = [];
  const byIdAfter = new Map(byId);
  for (const u of updates) byIdAfter.set(u.itemId, { ...byIdAfter.get(u.itemId), measuredQty: u.measuredQty });
  let measuredCount = 0;
  for (const it of byIdAfter.values()) {
    if (!it || typeof it.measuredQty !== 'number' || !Number.isFinite(it.measuredQty) || it.measuredQty < 0) continue;
    measuredCount++;
    const q = Number(it.quantity);
    if (!(q > 0)) continue;
    const dev = (it.measuredQty - q) / q;
    if (Math.abs(dev) > threshold) {
      deviations.push({ itemId: String(it.id), name: String(it.name || ''), budgetQty: q,
        measuredQty: it.measuredQty, deviationPercent: (dev * 100).toFixed(1) });
    }
  }
  return {
    applicable: updates.length > 0,
    reason: updates.length ? BUDGET_IMPORT_REASONS.OK : BUDGET_IMPORT_REASONS.NOTHING_TO_UPDATE,
    updates, skipped, measuredCount, threshold, deviations,
  };
}

/**
 * 受控导入执行入口（纯函数，不写库）：默认不执行，须显式 execute:true + 调用方注入 csvText。
 * 出参：{ executed, reason, rows?, plan?, errors? }
 * 真正落库由 engine 端点按 plan.updates 就地只改 measuredQty 并写审计。
 */
export function executeMeasuredImport({ csvText, items, execute = IMPORT_EXECUTE_DEFAULT, opts = {} } = {}) {
  if (execute !== true) {
    return { executed: false, reason: BUDGET_IMPORT_REASONS.IMPORT_DISABLED, updates: [], skipped: [] };
  }
  const parsed = parseMeasuredCsv(csvText);
  if (!parsed.ok) {
    return { executed: false, reason: parsed.reason, errors: parsed.errors, updates: [], skipped: [] };
  }
  const plan = planMeasuredImport(parsed.rows, items, opts);
  return {
    executed: true,
    reason: BUDGET_IMPORT_REASONS.OK,
    rows: parsed.rows,
    plan,
    updates: plan.updates,
    skipped: plan.skipped,
  };
}
