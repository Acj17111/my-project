/**
 * 清单条目模板（O2 条目级查漏 · 「应有条目」基准）
 *
 * 依据 docs/清单条目数据模型设计_O2_20261218_v1.md §四。
 *
 * 【本模块是什么】三档 × 三清单的「应有条目」参考集（常量，不入库）。
 *   条目级查漏要回答「缺了哪条」，必须先有基准；基准就是这里的 ITEM_TEMPLATES。
 *
 * 【为什么是常量文件、不入库】与 budget_tiers.js 同一理由：
 *   ① 条目模板是业务规则（档位的标准配置），不是运营数据；
 *   ② 入库就产生「谁能改模板」的授权面，连带权限/审计改造；
 *   ③ 常量随代码发布，零迁移成本、可测可回滚。
 *
 * 【内容分期（P2 采纳：结构先行、内容后填）】
 *   本文件先落**结构 + 占位条目**（name 用「{档位}{清单} #NN」占位，spec 空，
 *   quantity/unitPrice 取 0/1 等占位值），条数严格等于 splitCounts(tierKey)。
 *   真实条目内容（name/spec/unit/quantity/unitPrice）由业务方后续提供，替换占位即可，
 *   **不改本文件的结构与函数签名**。
 *
 * 【与 splitCounts 的关系】模板条数必须等于 splitCounts(tierKey)（standard 38/16/6、
 *   deluxe 42/18/6、luxury 46/20/8）—— 这是 C2b「逐清单项数=档位配置」的基准；
 *   模板条数若与它漂移，C9 与 C2b 会互相打架。tests 里用断言锁死这个等式。
 *
 * 【纯函数、不 import engine、不读时钟】与 shared/budget_items.js 同一约定。
 */

import { TIERS } from './budget_tiers.js';
import { ITEM_LIST_KEYS, ITEM_LIST_LABELS } from './budget_items.js';

/**
 * 各档「应有条目」占位模板（结构先行）。
 *
 * 每条字段与 budget_items.js 的 ITEM_FIELDS 一致（去掉 id/bookId/groupId/groupCode/seq/
 * source/createdAt/createdBy/updatedAt/updatedBy 这些「落库时才生成」的字段）：
 *   { name, spec, unit, quantity, unitPrice }
 */
function placeholderItems(tierKey, listKey, count) {
  const out = [];
  const label = ITEM_LIST_LABELS[listKey] || listKey;
  for (let i = 1; i <= count; i += 1) {
    out.push({
      name: `${TIERS[tierKey].label}${label} #${String(i).padStart(2, '0')}`,
      spec: '',
      unit: '项',
      quantity: 1,
      unitPrice: 0,
    });
  }
  return out;
}

/**
 * 三档 × 三清单的应有条目模板。
 * 条数由 TIERS[tierKey] 的 counts（material/labor）与 auxCount 推导 —— 不手写数字，
 * 避免两处各写一份后漂移。
 */
export const ITEM_TEMPLATES = (() => {
  const out = {};
  for (const tierKey of Object.keys(TIERS)) {
    const t = TIERS[tierKey];
    out[tierKey] = {
      material: placeholderItems(tierKey, 'material', t.counts.material),
      labor: placeholderItems(tierKey, 'labor', t.counts.labor),
      auxiliary: placeholderItems(tierKey, 'auxiliary', t.auxCount),
    };
  }
  return out;
})();

/** 模板条目条数（供测试与查漏对账）：{ tierKey: { material, labor, auxiliary } } */
export function templateCounts(tierKey) {
  const tpl = ITEM_TEMPLATES[tierKey];
  if (!tpl) return null;
  return {
    material: tpl.material.length,
    labor: tpl.labor.length,
    auxiliary: tpl.auxiliary.length,
  };
}

/** 取某档某清单的应有条目（未知档位/清单返回空数组，不抛错） */
export function templateItemsOf(tierKey, listKey) {
  const tpl = ITEM_TEMPLATES[tierKey];
  if (!tpl || !tpl[listKey]) return [];
  return tpl[listKey].map((x) => ({ ...x }));
}

/**
 * 把模板渲染成可落库的条目行（「模板变量」在此填充）。
 *
 * 模板变量（调用方传入，未传则取默认）：
 *   · bookId    必填 —— 条目挂哪本预算书（决定 id 前缀）
 *   · groupId   必填 —— 组 id
 *   · groupCode 必填 —— 组编号（PG-001）
 *   · now       ISO 时间（本模块不读时钟，由调用方给）
 *   · by        userId（createdBy/updatedBy）
 *   · source    默认 'tier_default'（模板生成）—— 也可传 'manual' 等
 *
 * 返回：按 material/labor/auxiliary 各一组、seq 从 01 起的完整条目数组。
 * 渲染规则：模板条目里的 name/spec/unit/quantity/unitPrice 原样带入；
 *           amount 由 budget_items.makeItem 复算（不信任模板里的 amount，模板也没有）。
 */
export function renderTemplateItems(tierKey, vars = {}) {
  const { ITEM_MAKE } = vars; // 允许注入 makeItem（避免循环依赖），不传则用内置的简单实现
  const bookId = String(vars.bookId || '');
  const out = [];
  const tpl = ITEM_TEMPLATES[tierKey];
  if (!tpl) return out;
  for (const listKey of ITEM_LIST_KEYS) {
    const list = tpl[listKey] || [];
    for (let i = 0; i < list.length; i += 1) {
      const t = list[i];
      const seq = i + 1;
      const q = Number(t.quantity);
      const p = Number(t.unitPrice);
      out.push({
        id: `bi-${bookId}-${listKey}-${String(seq).padStart(2, '0')}`,
        bookId,
        groupId: String(vars.groupId || ''),
        groupCode: String(vars.groupCode || ''),
        listKey,
        seq,
        name: String(t.name || '').trim(),
        spec: typeof t.spec === 'string' ? t.spec.trim() : '',
        unit: String(t.unit || '').trim(),
        quantity: q,
        unitPrice: p,
        amount: Math.round(q * p + 1e-9),
        remark: '',
        source: vars.source || 'tier_default',
        createdAt: vars.now || '',
        createdBy: vars.by || '',
        updatedAt: vars.now || '',
        updatedBy: vars.by || '',
      });
    }
  }
  return out;
}

/* ==========================================================================
 * 组装入口：把「条目级查漏」接进 splitChecks（供 engine 调用）
 *
 * 【为什么放在本模块】本模块已 import budget_tiers.js（TIERS）与 budget_items.js，
 * 再引 splitChecks 不新增依赖环（budget_tiers 不 import 本模块）。
 * ========================================================================== */

import { splitChecks as _splitChecks } from './budget_tiers.js';
import { itemChecks as _itemChecks } from './budget_items.js';

/**
 * 带条目级查漏的 splitChecks：C1-C8（+C2b）9 项 + C9-C11 3 项。
 *
 * @param {object} split  book.split
 * @param {object} book   预算书
 * @param {object[]} items  本书的 budgetItems 行（未传/空 → 不追加 C9-C11，等同 splitChecks）
 * @returns {{ok:boolean, items:Array}}
 */
export function splitChecksWithItems(split, book, items) {
  const base = _splitChecks(split, book);
  if (!Array.isArray(items) || !items.length) return base;
  const tierKey = (book && book.tierKey) || (split && split.tierKey) || '';
  const extra = [];
  for (const listKey of ITEM_LIST_KEYS) {
    const want = templateItemsOf(tierKey, listKey);
    if (!want.length) continue;
    const got = items.filter((x) => x && x.listKey === listKey);
    const c = _itemChecks(want, got);
    // 加 listKey 前缀，避免三张清单的 C9/C10/C11 同名 code 打架
    for (const it of c.items) {
      extra.push({
        code: `${it.code}:${listKey}`,
        label: it.label,
        ok: it.ok,
        detail: `[${ITEM_LIST_LABELS[listKey]}] ${it.detail}`,
      });
    }
  }
  if (!extra.length) return base;
  return { ok: base.ok && extra.every((x) => x.ok), items: base.items.concat(extra) };
}
