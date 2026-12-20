// AI 预算员 · 三档三清单全量核对（C1–C13）
// 用法：node output/AI预算员_三档三清单核对脚本_20261220_v1.mjs   （任意 cwd 均可）
// 数据来源：shared/budget_item_templates.js（三档×三清单的条目模板）
// 口径：按 128㎡ 基准面积（TIERS.*.baseArea）构造 book.split（splitAmounts/splitCounts），
//       用 renderTemplateItems 生成条目（source=tier_default），跑 splitChecksWithItems。
// 不改任何业务文件，只读计算 + 输出报告到脚本同目录的「三档三清单核对结果」json。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));   // output/
const ROOT = path.resolve(HERE, '..');                       // 仓库根（output 的上一级）
const imp = async (p) => import(pathToFileURL(path.join(ROOT, p)).href);

const bt = await imp('shared/budget_tiers.js');
const bit = await imp('shared/budget_item_templates.js');

const AREA = 128; // 基准面积（TIERS.*.baseArea），仅供核对展示口径
// generatedAt 默认不写（重跑不会因时间戳变化让已入库 JSON 变 M）；
// 需要留痕时显式传环境变量 CHECK_STAMP=1 才会写入。
const out = { area: AREA, tiers: {} };
if (process.env.CHECK_STAMP === '1') out.generatedAt = new Date().toISOString();

for (const tierKey of bt.TIER_KEYS) {
  const tier = bt.tierOf(tierKey);
  const total = bt.amountOfTier(tierKey, AREA);       // 目标价 × 面积
  const amts = bt.splitAmounts(total, tierKey);
  const cnt = bt.splitCounts(tierKey);
  const items = bit.renderTemplateItems(tierKey, {
    bookId: `bb-CHECK-${tierKey}`, groupId: 'g-check', groupCode: 'PG-CHECK',
    now: new Date().toISOString(), by: 'check', source: 'tier_default',
  });

  // 构造 split（与引擎 split 同结构）
  const split = { tierKey, amountTotal: total, lists: {} };
  for (const lk of ['material', 'labor', 'auxiliary']) {
    split.lists[lk] = {
      key: lk, label: bit.ITEM_LIST_LABELS?.[lk] || lk,
      ratio: tier.split[lk], amount: amts[lk], count: cnt[lk], sentQuoteIds: [],
    };
  }
  const book = { id: `bb-CHECK-${tierKey}`, tierKey, amountTotal: total, area: AREA };

  const checks = bit.splitChecksWithItems(split, book, items);
  const itemCodes = checks.items.map((x) => x.code);
  const fail = checks.items.filter((x) => !x.ok);

  // 每清单的条目合计（取整口径，即 itemAmountOf 的 Σ）
  const byList = {};
  for (const lk of ['material', 'labor', 'auxiliary']) {
    const rows = items.filter((x) => x.listKey === lk);
    const sum = rows.reduce((a, x) => a + (x.amount || 0), 0);
    byList[lk] = { count: rows.length, itemSum: sum, listAmount: amts[lk], diff: sum - amts[lk] };
  }

  out.tiers[tierKey] = {
    label: tier.label,
    amountTotal: total,
    unitPriceTarget: tier.unitPriceTarget,
    split: tier.split,
    counts: cnt,
    byList,
    checks: { ok: checks.ok, itemCount: checks.items.length, failCount: fail.length,
      fails: fail.map((x) => ({ code: x.code, detail: x.detail })) },
    itemCodes,
  };
}

// 写文件强制 CRLF（`.gitattributes` 要求 *.json 为 eol=crlf；JSON.stringify 默认 LF）
const jsonText = JSON.stringify(out, null, 1).replace(/\n/g, '\r\n');
fs.writeFileSync(path.join(HERE, 'AI预算员_三档三清单核对结果_20261220_v1.json'), jsonText, 'utf8');
console.log(jsonText);
