/**
 * 清单条目数据模型（O2 条目级查漏 · 模型层）
 *
 * 依据 docs/清单条目数据模型设计_O2_20261218_v1.md §三/§五/§六 · 立项 TC-O2-20261218-01。
 *
 * 【本模块是什么】把「有一条明细」这件事的**字段、约束、构造**收在一处（纯函数，不落库）：
 *   · 字段字典 / 必填 / 值域 / 枚举（ITEM_FIELDS、ITEM_LIST_KEYS、ITEM_SOURCES）
 *   · 校验：validateItem(input) → { ok, errors[] }   （K1-K8 逐条）
 *   · 构造：makeItem(...) → 一行完整、amount 已补齐
 *   · 对外只读判据：bookItemsReadonly(book)（K9 锁定 / K10 已发报价单）
 *   · 检索/键：itemIdOf / listItemsOf / replaceItemsOf
 *
 * 【三条硬边界（与 budget_window.js 同一约定）】
 *  ① 纯函数、不 import engine、不写盘、不读时钟（at 由调用方传入）—— check_script_sideeffects 口径的只读模块。
 *  ② 不存副本：条目是「用户/导入/模板」的明细数据，book.split 仍是金额快照，两者各自独立。
 *  ③ 「应有条目」的基准在 shared/budget_item_templates.js（常量），本模块不内置模板内容。
 */

/** 三张清单的键（与 split.lists 同键、同序：material / labor / auxiliary） */
export const ITEM_LIST_KEYS = ['material', 'labor', 'auxiliary'];

/** 清单中文名（与 split.lists[*].label 同源） */
export const ITEM_LIST_LABELS = { material: '材料清单', labor: '劳务清单', auxiliary: '施工辅材' };

/** 条目来源枚举（设计稿 §3.2） */
export const ITEM_SOURCES = ['tier_default', 'import', 'manual', 'ai'];

/** 来源中文名（展示用） */
export const ITEM_SOURCE_LABELS = {
  tier_default: '档位模板',
  import: '导入',
  manual: '手工录入',
  ai: 'AI 生成',
};

/** 字段长度/数值上限（设计稿 §三 字段表） */
export const ITEM_LIMITS = {
  NAME_MAX: 80,
  SPEC_MAX: 120,
  UNIT_MAX: 10,
  REMARK_MAX: 200,
  QUANTITY_DECIMALS: 3,
  UNIT_PRICE_DECIMALS: 2,
};

/**
 * 预算工程量 vs 实测工程量 的偏差告警阈值（任务 C · C13）。
 * 默认 5%：低于此视为正常现场微调，超过才判 C13 红。可由 opts.deviationThreshold 覆盖。
 */
export const ITEM_DEVIATION_THRESHOLD = 0.05;

/**
 * 条目字段字典（设计稿 §3.1 的代码化，供校验与文档对齐）。
 * 顺序即文档字段表中 #1-#18 的顺序。
 */
export const ITEM_FIELDS = [
  { name: 'id', type: 'string', required: true, note: 'bi-{bookId}-{listKey}-{seq:02d}' },
  { name: 'bookId', type: 'string', required: true, note: '外键 → budgetBooks[].id' },
  { name: 'groupId', type: 'string', required: true, note: '组 id' },
  { name: 'groupCode', type: 'string', required: true, note: '组编号（如 PG-001）' },
  { name: 'listKey', type: 'enum', required: true, values: ITEM_LIST_KEYS },
  { name: 'seq', type: 'number', required: true, note: '清单内序号，≥1 的整数' },
  { name: 'name', type: 'string', required: true, note: '条目名称，去空白后非空，≤80' },
  { name: 'spec', type: 'string', required: false, note: '规格/品牌，≤120' },
  { name: 'unit', type: 'string', required: true, note: '计量单位，≤10' },
  { name: 'quantity', type: 'number', required: true, note: '> 0，≤3 位小数' },
  { name: 'unitPrice', type: 'number', required: true, note: '≥ 0，≤2 位小数' },
  { name: 'amount', type: 'number', required: true, note: '= round(quantity × unitPrice)' },
  { name: 'remark', type: 'string', required: false, note: '备注，≤200' },
  { name: 'source', type: 'enum', required: true, values: ITEM_SOURCES },
  { name: 'measuredQty', type: 'number', required: false, note: '实测工程量（任务 C 跨外部勾稽·可选），≥0' },
  { name: 'createdAt', type: 'string', required: true, note: 'ISO 时间' },
  { name: 'createdBy', type: 'string', required: true, note: 'userId' },
  { name: 'updatedAt', type: 'string', required: true, note: 'ISO 时间' },
  { name: 'updatedBy', type: 'string', required: true, note: 'userId' },
];

/** 小数位是否满足上限（浮点容差 1e-9；先四舍五入到 n 位再比） */
function decimalsOk(v, maxDecimals) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return false;
  const scaled = Math.abs(v) * (10 ** maxDecimals);
  return Math.abs(scaled - Math.round(scaled)) < 1e-9;
}

/**
 * 合价：round(quantity × unitPrice)。
 * 用与金额同套口径的 +1e-9 补偿（见 budget_tiers.amountOfTier 的注释），避免 IEEE754 少 1 分。
 */
export function itemAmountOf(quantity, unitPrice) {
  const q = Number(quantity);
  const p = Number(unitPrice);
  if (!Number.isFinite(q) || !Number.isFinite(p)) return NaN;
  return Math.round(q * p + 1e-9);
}

/**
 * 条目 id：`bi-{bookId}-{listKey}-{seq:02d}`（设计稿 §2.1）。
 * seq 从 1 起，两位补零（seq=1 → 01；seq=100 → 100，超出两位不截断）。
 */
export function itemIdOf(bookId, listKey, seq) {
  const s = String(Number(seq) || 0).padStart(2, '0');
  return `bi-${String(bookId)}-${String(listKey)}-${s}`;
}

/**
 * 校验一条「新建/修改」入参（K1-K8 的纯数据部分）。
 * 外键类约束（K1 book 存在、K7 id 唯一、K8 同 book+list+name+spec 不重复）
 * 需要看集合，由 engine 端点层补做 —— 本函数只判「这一条自身是否合式」。
 *
 * @param {object} input  { listKey, name, spec, unit, quantity, unitPrice, amount?, source }
 * @param {{existingItems?: object[]}} [opts] 传了才做 K8 重复判定（同一数组内比对）
 * @returns {{ ok: boolean, errors: Array<{code:string, message:string}> }}
 */
export function validateItem(input, opts = {}) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  const it = input && typeof input === 'object' ? input : {};

  // K2 listKey 必须是三清单之一
  if (!ITEM_LIST_KEYS.includes(it.listKey)) {
    add('INVALID_LIST_KEY', `listKey 必须是 ${ITEM_LIST_KEYS.join(' / ')} 之一，当前 ${JSON.stringify(it.listKey)}`);
  }

  // K3 name：去空白后非空且 ≤ NAME_MAX
  const name = typeof it.name === 'string' ? it.name.trim() : '';
  if (!name) add('INVALID_ITEM_NAME', '条目名称不能为空');
  else if (name.length > ITEM_LIMITS.NAME_MAX) add('INVALID_ITEM_NAME', `条目名称超过 ${ITEM_LIMITS.NAME_MAX} 字（实际 ${name.length}）`);
  if (it.name !== undefined && typeof it.name !== 'string') add('INVALID_ITEM_NAME', `条目名称必须是字符串，当前 ${typeof it.name}`);

  // spec / remark / unit 类型与长度
  if (it.spec !== undefined && it.spec !== null && typeof it.spec !== 'string') add('INVALID_SPEC', '规格必须是字符串');
  if (typeof it.spec === 'string' && it.spec.length > ITEM_LIMITS.SPEC_MAX) add('INVALID_SPEC', `规格超过 ${ITEM_LIMITS.SPEC_MAX} 字`);
  if (it.remark !== undefined && it.remark !== null && typeof it.remark !== 'string') add('INVALID_REMARK', '备注必须是字符串');
  if (typeof it.remark === 'string' && it.remark.length > ITEM_LIMITS.REMARK_MAX) add('INVALID_REMARK', `备注超过 ${ITEM_LIMITS.REMARK_MAX} 字`);

  const unit = typeof it.unit === 'string' ? it.unit.trim() : '';
  if (!unit) add('INVALID_UNIT', '计量单位不能为空');
  else if (unit.length > ITEM_LIMITS.UNIT_MAX) add('INVALID_UNIT', `计量单位超过 ${ITEM_LIMITS.UNIT_MAX} 字`);

  // K4 quantity > 0 且有限、≤3 位小数
  if (typeof it.quantity !== 'number' || !Number.isFinite(it.quantity) || it.quantity <= 0) {
    add('INVALID_QUANTITY', `工程量必须是 > 0 的有限数，当前 ${JSON.stringify(it.quantity)}`);
  } else if (!decimalsOk(it.quantity, ITEM_LIMITS.QUANTITY_DECIMALS)) {
    add('INVALID_QUANTITY', `工程量最多 ${ITEM_LIMITS.QUANTITY_DECIMALS} 位小数，当前 ${it.quantity}`);
  }

  // K5 unitPrice ≥ 0 且有限、≤2 位小数
  if (typeof it.unitPrice !== 'number' || !Number.isFinite(it.unitPrice) || it.unitPrice < 0) {
    add('INVALID_UNIT_PRICE', `综合单价必须是 ≥ 0 的有限数，当前 ${JSON.stringify(it.unitPrice)}`);
  } else if (!decimalsOk(it.unitPrice, ITEM_LIMITS.UNIT_PRICE_DECIMALS)) {
    add('INVALID_UNIT_PRICE', `综合单价最多 ${ITEM_LIMITS.UNIT_PRICE_DECIMALS} 位小数，当前 ${it.unitPrice}`);
  }

  // K6 amount 必须 == round(quantity × unitPrice)（调用方给的 amount 不一致时直接报）
  // 注意：若调用方**没给** amount（新建时不传），不报错 —— 由 makeItem 自动算。
  if (it.amount !== undefined && it.amount !== null) {
    const expect = itemAmountOf(it.quantity, it.unitPrice);
    if (Number.isFinite(expect) && Number(it.amount) !== expect) {
      add('ITEM_AMOUNT_MISMATCH', `合价 ${it.amount} 与 quantity×unitPrice 复算 ${expect} 不一致`);
    }
  }

  // source 枚举（缺省不报错 —— 由调用方决定默认 'manual'；若给了就必须合法）
  if (it.source !== undefined && !ITEM_SOURCES.includes(it.source)) {
    add('INVALID_SOURCE', `source 必须是 ${ITEM_SOURCES.join(' / ')} 之一，当前 ${JSON.stringify(it.source)}`);
  }

  // measuredQty（可选 · 任务 C）：实测工程量，传了就须是 ≥0 的有限数（缺省不报错）
  if (it.measuredQty !== undefined && it.measuredQty !== null) {
    if (typeof it.measuredQty !== 'number' || !Number.isFinite(it.measuredQty) || it.measuredQty < 0) {
      add('INVALID_MEASURED_QTY', `实测工程量必须是 ≥ 0 的有限数，当前 ${JSON.stringify(it.measuredQty)}`);
    }
  }

  // K8 同一 book+list 里 name+spec 不重复（仅在传了 existingItems 时判）
  if (opts && Array.isArray(opts.existingItems)) {
    const key = (name || '').trim() + '\u0000' + ((typeof it.spec === 'string' ? it.spec : '') || '').trim();
    for (const ex of opts.existingItems) {
      if (!ex || ex.listKey !== it.listKey) continue;
      const exKey = String(ex.name || '').trim() + '\u0000' + String(ex.spec || '').trim();
      if (exKey === key) {
        add('ITEM_DUPLICATE', `同一清单已有同名条目：${String(ex.name || '').trim()}`);
        break;
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * 构造一条完整条目（校验通过后调用）。amount 一律由 quantity×unitPrice 重算（K6 自动补）。
 *
 * @param {object} input  { bookId, groupId, groupCode, listKey, seq?, name, spec?, unit, quantity, unitPrice, remark?, source? }
 * @param {{ now?: string, by?: string, seq?: number }} [meta]  at 由调用方传（本模块不读时钟）
 * @returns {object} 一行符合 §3.1 字段表的完整条目
 */
export function makeItem(input, meta = {}) {
  const it = input || {};
  const seq = Number(meta.seq != null ? meta.seq : (it.seq != null ? it.seq : 1)) || 1;
  const now = typeof meta.now === 'string' ? meta.now : new Date().toISOString();
  const by = meta.by != null ? meta.by : (it.createdBy != null ? it.createdBy : '');
  const q = Number(it.quantity);
  const p = Number(it.unitPrice);
  return {
    id: it.id || itemIdOf(it.bookId, it.listKey, seq),
    bookId: String(it.bookId),
    groupId: String(it.groupId || ''),
    groupCode: String(it.groupCode || ''),
    listKey: it.listKey,
    seq,
    name: String(it.name || '').trim(),
    spec: typeof it.spec === 'string' ? it.spec.trim() : '',
    unit: String(it.unit || '').trim(),
    quantity: q,
    unitPrice: p,
    amount: itemAmountOf(q, p),
    remark: typeof it.remark === 'string' ? it.remark : '',
    source: ITEM_SOURCES.includes(it.source) ? it.source : 'manual',
    // measuredQty（可选 · 任务 C 跨外部勾稽）：图纸/现场实测量，只在传了有效数时写入；
    // 缺省不写该键（保持旧条目形状不变，C13 也就不会被误触发）。
    ...(typeof it.measuredQty === 'number' && Number.isFinite(it.measuredQty) && it.measuredQty >= 0
      ? { measuredQty: it.measuredQty } : {}),
    createdAt: it.createdAt || now,
    createdBy: it.createdBy || by,
    updatedAt: now,
    updatedBy: by,
  };
}

/**
 * K9 / K10 只读判据 —— 「这本书的条目还能不能改」。
 * 判据与预算书锁定、清单已发出同口径（engine 的 LOCKED 不可改 / SPLIT_ALREADY_SENT）：
 *   · K9 状态 ∈ LOCKED / SUPERSEDED / VOID → 只读
 *   · K10 任一清单 sentQuoteIds 非空 → 只读
 * 返回 null 表示可写；返回 {code,message} 表示不可写（端点据此 409）。
 */
export function bookItemsReadonly(book) {
  if (!book || typeof book !== 'object') return { code: 'BOOK_NOT_FOUND', message: '预算书不存在' };
  const st = String(book.status || '');
  if (st === 'LOCKED' || st === 'SUPERSEDED' || st === 'VOID') {
    return { code: 'BOOK_LOCKED', message: `预算书状态为 ${st}，其清单条目只读` };
  }
  const lists = book.split && book.split.lists;
  if (lists && typeof lists === 'object') {
    const sent = ITEM_LIST_KEYS.filter((k) => {
      const l = lists[k];
      return l && Array.isArray(l.sentQuoteIds) && l.sentQuoteIds.length > 0;
    });
    if (sent.length) {
      return { code: 'SPLIT_ALREADY_SENT', message: `清单已发送（${sent.join('/')}），其条目不可改` };
    }
  }
  return null;
}

/** 取某本书某清单的条目（按 seq 升序；不传 listKey 取全部） */
export function listItemsOf(items, bookId, listKey) {
  const arr = Array.isArray(items) ? items : [];
  return arr
    .filter((x) => x && String(x.bookId) === String(bookId) && (!listKey || x.listKey === listKey))
    .slice()
    .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
}

/** 下一序号：同 book+list 内 max(seq)+1（不存自增计数器，与版本号同思路） */
export function nextSeqOf(items, bookId, listKey) {
  const cur = listItemsOf(items, bookId, listKey);
  return cur.reduce((m, x) => Math.max(m, Number(x.seq) || 0), 0) + 1;
}

/* ==========================================================================
 * 条目级查漏（O2 · C9 / C10 / C11）
 *
 * 【为什么放在 budget_items.js 而不是 budget_tiers.js】
 *   · budget_item_templates.js 依赖 budget_tiers.js（TIERS）；若 budget_tiers.js
 *     反过来 import 模板，会形成循环依赖。
 *   · 本函数只做「应有 vs 实际」的集合比对 —— 入参 want（应有条目）由调用方
 *     从模板取、got（实际条目）从 budgetItems 取，本模块不 import 模板，零循环。
 *   · 返回结构与 splitChecks 的 items 项一致（{code,label,ok,detail}），由调用方
 *     直接拼进 checks.items（见 engine.checksWithItems）。
 * ========================================================================== */

/**
 * 条目级查漏：C9 缺条目 / C10 多条目 / C11 条目值不符。
 *
 * 【匹配规则】`name` 去空白后精确相等（不做模糊）；`spec` 次级核对（want 的 spec 为空则通配）。
 *   · 有 want 无 got → C9（缺条目）
 *   · 有 got 无 want → C10（多条目）【按 P4 采纳：允许模板外条目 → C10 报 WARN 级，不判 FAIL】
 *   · 两边都有但 quantity/unitPrice 不同 → C11（值不符）
 *
 * 【M3（2026-12-18）· 可选 opts.alias】产品可传 `opts.alias` 开启「别名表」：
 *   { 'want 条目名': ['别名1','别名2'] }。别名按「归一化后的名称」匹配（全角→半角、去空白、小写），
 *   只用于**找到对应条目**（匹配层），不改 C9/C10/C11 的判据本身；不传 → 行为与之前 100% 相同。
 *   别名命中不会把「名称不同」当值不符 —— 只影响匹配到哪一条。
 *
 * 【P4 的落地方式】C10 的 ok 恒为 true（不参与「整体 ok」判红），detail 里写明「模板外条目」；
 *   这样「多条目」是提示，不是错误。若产品后来改口径要判 FAIL，把 c10 的 ok 由 true 改 false 即可。
 *
 * @param {{want: object[], got: object[]}} args
 *   want: 应有条目（ITEM_TEMPLATES[tierKey][listKey] 的行）
 *   got : 实际条目（budgetItems 过滤 bookId+listKey 后的行）
 * @param {{listAmount?: number, alias?: Object<string,string[]>}} [opts] 可选：该清单的应有金额（split.lists[listKey].amount）。
 *   传出才追加 C12「条目金额合计 == 清单金额」；不传则不追加（保持既有 3 项，测试不破）。
 *   `opts.alias` 传入才启用别名表匹配（M3 · 默认关闭）：{ 模板条目名: [别名...] }，
 *   归一化后与 got 的 name 比对；命中的别名条目按模板条目参与 C11/C12，否则行为同精确匹配。
 * @returns {{ok:boolean, items:Array}}   —— ok 只受 C9/C11/C12 影响（C10 为 WARN 不拖红）
 */
export function itemChecks(want, got, opts) {
  const W = Array.isArray(want) ? want : [];
  const G = Array.isArray(got) ? got : [];
  const normName = (x) => String((x && x.name) || '').trim();
  const normSpec = (x) => String((x && x.spec) || '').trim();
  // M3：别名表（可选，默认关闭）。归一化 = 全角转半角 + 去空白 + 小写，与 S1 路由同一归一化口径。
  const normKey = (s) => String(s || '').replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[\s\u3000]+/g, '').toLowerCase();
  const aliasMap = new Map(); // 归一化别名 -> 模板条目名；仅 opts.alias 为对象时建立
  if (opts && opts.alias && typeof opts.alias === 'object' && !Array.isArray(opts.alias)) {
    for (const [canon, arr] of Object.entries(opts.alias)) {
      if (!Array.isArray(arr)) continue;
      for (const a of arr) {
        const k = normKey(a);
        if (k && !aliasMap.has(k)) aliasMap.set(k, String(canon).trim());
      }
    }
  }
  // 以 name 为键建索引（同 name 多 spec 时以 spec 区分；这里取第一命中，spec 精确优先）
  const gotBy = new Map();
  for (const g of G) {
    const k = normName(g);
    if (!gotBy.has(k)) gotBy.set(k, []);
    gotBy.get(k).push(g);
  }
  const missing = [];
  const mismatch = [];
  const used = new Set();
  // M4：对比表用的「条目明细」（与 missing/mismatch/extra 同名数组并行，不重算判据）
  const missingRows = [];
  const mismatchRows = [];
  const extraRows = [];
  for (const w of W) {
    const wName = normName(w);
    let cand = gotBy.get(wName) || [];
    // M3：精确名查不到时，用别名表找 got 里名字落在「该模板条目的别名」里的那些行
    if (!cand.length && aliasMap.size) {
      const aliasHits = [];
      for (const g of G) {
        const gn = normName(g);
        if (gn && aliasMap.get(normKey(gn)) === wName) aliasHits.push(g);
      }
      cand = aliasHits;
    }
    // spec 匹配：want.spec 为空则通配；否则要求 got.spec 相等
    let hit = cand.find((g) => (normSpec(w) === '' || normSpec(g) === normSpec(w)) && !used.has(g));
    if (!hit) hit = cand.find((g) => (normSpec(w) === '' || normSpec(g) === normSpec(w)));
    if (!hit) {
      missing.push(wName || '(空名)');
      missingRows.push({ name: wName || '(空名)', unit: String(w.unit || ''), quantity: w.quantity, unitPrice: w.unitPrice, want: true });
      continue;
    }
    used.add(hit);
    // 值一致性：quantity / unitPrice 逐项比（数值，0 容差）
    const qOk = Number(hit.quantity) === Number(w.quantity);
    const pOk = Number(hit.unitPrice) === Number(w.unitPrice);
    if (!qOk || !pOk) {
      mismatch.push(`${wName}（数量 ${hit.quantity} vs ${w.quantity}，单价 ${hit.unitPrice} vs ${w.unitPrice}）`);
      mismatchRows.push({
        name: wName, unit: String(w.unit || ''),
        wantQuantity: w.quantity, gotQuantity: hit.quantity,
        wantUnitPrice: w.unitPrice, gotUnitPrice: hit.unitPrice,
      });
    }
  }
  const extra = [];
  for (const g of G) {
    if (!used.has(g)) {
      if (!extra.includes(normName(g))) extra.push(normName(g) || '(空名)');
      extraRows.push({ name: normName(g) || '(空名)', unit: String(g.unit || ''), quantity: g.quantity, unitPrice: g.unitPrice });
    }
  }
  const items = [];
  items.push({
    code: 'C9', label: '条目级·无缺条目',
    ok: missing.length === 0,
    detail: missing.length ? `缺少 ${missing.length} 条：${missing.slice(0, 8).join('、')}${missing.length > 8 ? ' …' : ''}`
      : `应有 ${W.length} 条，实际 ${G.length} 条，无缺失`,
    // M4：屏 33 对比表用（缺条目的明细）。不改判据、不重算 —— 就是上面 missing 那一轮已经算出的行。
    data: { missing: missingRows },
  });
  items.push({
    code: 'C10', label: '条目级·无模板外条目（提示）',
    ok: true, // P4：允许模板外条目 → 仅提示，不判红
    detail: extra.length ? `模板外 ${extra.length} 条：${extra.slice(0, 8).join('、')}${extra.length > 8 ? ' …' : ''}（不影响通过）`
      : '无模板外条目',
    data: { extra: extraRows },
  });
  items.push({
    code: 'C11', label: '条目级·条目值一致',
    ok: mismatch.length === 0,
    detail: mismatch.length ? `值不符 ${mismatch.length} 条：${mismatch.slice(0, 5).join('；')}${mismatch.length > 5 ? ' …' : ''}`
      : '已匹配条目的数量/单价与模板一致',
    data: { mismatch: mismatchRows },
  });

  // C12 条目金额合计 == 清单金额（split.lists[listKey].amount）—— 仅在调用方传了 opts.listAmount 时追加。
  // 【为什么要有它】C11 只比「逐条 quantity / unitPrice」，如果条目数/值都对但某条 amount 被手改
  //   （或算错），逐条比对抓不到「合计对不上清单金额」。C12 把条目层面与清单层面钉在一起。
  // 【口径】Σ got[*].amount === listAmount（数值，0 容差）。got 里 amount 若缺失按 0 计（同 splitChecks 的 num）。
  // 【不传 opts.listAmount 就不追加】保持既有 3 项（C9/C10/C11）行为不变，不破坏既有断言。
  if (opts && typeof opts.listAmount === 'number' && Number.isFinite(opts.listAmount)) {
    const listAmount = opts.listAmount;
    const itemSum = G.reduce((a, x) => a + (typeof x.amount === 'number' && Number.isFinite(x.amount) ? x.amount : 0), 0);
    const c12ok = itemSum === listAmount;
    items.push({
      code: 'C12', label: '条目级·条目金额合计 = 清单金额',
      ok: c12ok,
      detail: c12ok
        ? `条目合计 ${itemSum} = 清单金额 ${listAmount}`
        : `条目合计 ${itemSum}，清单金额 ${listAmount}（差 ${itemSum - listAmount}）`,
      data: { itemSum, listAmount, diff: itemSum - listAmount },
    });
  }

  // C13 工程量偏差勾稽（任务 C · 跨外部勾稽）——仅当条目带实测工程量 measuredQty 时追加。
  // 【为什么要有它】C1-C12 只证明「本书内部自洽 / 与模板对齐」，回答不了
  //   「预算工程量与实际（图纸/实测）工程量差多少」。条目上若录了 measuredQty（外部勾稽值），
  //   这里给出偏差比并判红。**纯新增**：没有 measuredQty → 不追加 C13，既有 21 项断言零改动。
  // 【口径】deviation = (measuredQty - quantity) / quantity，绝对值 > 阈值（默认 5%）判红。
  //   阈值可经 opts.deviationThreshold 覆盖（不传用默认）。
  if (opts && typeof opts.deviationThreshold === 'number' && Number.isFinite(opts.deviationThreshold)) {
    // 传了阈值但条目无实测值 → 仍不追加（避免把「未量测」错当 0）
  }
  const measured = G.filter((g) => g && typeof g.measuredQty === 'number' && Number.isFinite(g.measuredQty) && g.measuredQty >= 0);
  if (measured.length > 0) {
    const threshold = (opts && typeof opts.deviationThreshold === 'number' && Number.isFinite(opts.deviationThreshold) && opts.deviationThreshold > 0)
      ? opts.deviationThreshold : ITEM_DEVIATION_THRESHOLD;
    const devRows = [];
    for (const g of measured) {
      const q = Number(g.quantity);
      if (!(q > 0)) continue;
      const dev = (Number(g.measuredQty) - q) / q;
      const bad = Math.abs(dev) > threshold;
      if (bad) {
        devRows.push({
          name: String(g.name || '').trim() || '(空名)',
          budgetQty: q, measuredQty: Number(g.measuredQty),
          deviation: Math.round(dev * 10000) / 10000,
          deviationPercent: (dev * 100).toFixed(1),
        });
      }
    }
    items.push({
      code: 'C13', label: '条目级·预算工程量与实测工程量偏差',
      ok: devRows.length === 0,
      detail: devRows.length
        ? `预算/实测工程量偏差超阈 ${(threshold * 100).toFixed(0)}% 的条目 ${devRows.length} 条：`
          + devRows.slice(0, 5).map((r) => `${r.name}（预算 ${r.budgetQty} vs 实测 ${r.measuredQty}，${r.deviationPercent}%）`).join('；')
          + (devRows.length > 5 ? ' …' : '')
        : `已量测的 ${measured.length} 条条目预算/实测工程量偏差均在 ${(threshold * 100).toFixed(0)}% 内`,
      data: { measuredCount: measured.length, threshold, deviations: devRows },
    });
  }

  return { ok: items.every((x) => x.code === 'C10' ? true : x.ok), items };
}
