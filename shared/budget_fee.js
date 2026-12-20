/**
 * 预算取费（AI 预算员 · 取费域）—— 设计稿 DESIGN-BUDGET-FEE-20261220-01
 *
 * 【本模块是什么】
 *   预算取费的三件事：① 取费项/费率常量 `FEE_RATES`；② 纯函数 `computeFeeBreakdown`；
 *   ③ 只读派生快照（`feeBreakdown`）—— 挂在预算书上，**不改** amountTotal / 两套拆分。
 *
 * 【为什么是常量文件、不入库】（与 budget_tiers.js 同理由）
 *   ① 取费项与费率是业务规则，不是运营数据；② 入库就产生「谁能改费率」的授权面；
 *   ③ 常量随代码发布，零迁移成本、可回滚；④ 费率是合同依据，常量能防运行期被意外改写。
 *
 * 【设计原则（设计稿 §二）】
 *   P1 取费不影响既有两套口径：amountTotal / splitSegments / splitAmounts 保持不变；
 *   P2 取费是「派生追加」：feeTotal = Σ取费项，grandTotal = amountTotal + feeTotal；
 *   P3 取费只读派生，不落独立条目（budgetItems 不加取费行）；
 *   P4 不引入 LLM（纯常量 + 纯函数）。
 *
 * 【与四段/三清单两套口径的关系】
 *   四段（basic/material/labor/other）回答「钱花在哪类成本」；
 *   三清单（material/labor/auxiliary）回答「钱付给谁」；
 *   本模块的取费回答「除直接成本外还要交哪些费用」——**在直接成本之上另加**，不改那两套。
 *
 * 【取整规则】沿用预算金额同一风格：各项 `round(x + 1e-9)`（防 IEEE754 少 1 分）。
 *   取费合计 `feeTotal` = 四项之和；`grandTotal` = amountTotal + feeTotal。
 */

/** 取费项（收费项目）键（顺序即展示顺序） */
export const FEE_KEYS = ['management', 'profit', 'fee', 'tax'];

/** 取费项中文名 */
export const FEE_LABELS = {
  management: '管理费',
  profit: '利润',
  fee: '规费',
  tax: '税金',
};

/**
 * 取费费率（按档位，常量）。
 *
 * 默认值（设计稿 §3.1，业务确认前先按建议值）：
 *   管理费 5% / 利润 7% / 规费 2% / 税金 9%
 *
 * 基数（设计稿 §3.2）：
 *   management / profit / fee 的基数 = 直接成本 amountTotal
 *   tax 的基数 = amountTotal + management + profit（累加型）
 *
 * 三档目前同费率（设计稿 Q2：分档位可后续再加——结构上已按 tierKey 索引，加档改常量即可）。
 */
export const FEE_RATES = {
  standard: { management: 0.05, profit: 0.07, fee: 0.02, tax: 0.09 },
  deluxe: { management: 0.05, profit: 0.07, fee: 0.02, tax: 0.09 },
  luxury: { management: 0.05, profit: 0.07, fee: 0.02, tax: 0.09 },
};

/** 按档位取费率；未知档位抛错（与 tierOf 同风格：不静默给 0） */
export function feeRatesOf(tierKey) {
  const r = FEE_RATES[tierKey];
  if (!r) throw new Error(`档位 ${JSON.stringify(tierKey)} 没有取费费率配置`);
  return r;
}

/**
 * 取费基数口径（设计稿 §4.2 / §3.2）。
 *   management / profit / fee 的基数 = 直接成本 amountTotal（direct_cost）
 *   tax 的基数 = amountTotal + management + profit（direct_plus_overhead，累加型）
 * 由 computeFeeBreakdown 原样回传：`rateBasis` 四项各自标注，前端/下游不用猜。
 */
export const FEE_BASE_BASIS = {
  management: 'direct_cost',
  profit: 'direct_cost',
  fee: 'direct_cost',
  tax: 'direct_plus_overhead',
};

/** 取整：与预算金额同一套 +1e-9 补偿（防 IEEE754 少 1 分） */
function roundMoney(x) {
  return Math.round(x + 1e-9);
}

/**
 * 计算取费明细（纯函数，不落库、不读时钟、不 import engine）。
 *
 * @param {number} amountTotal 直接成本总额（= 单价 × 面积，来自 budget_tiers.amountOfTier）
 * @param {string} tierKey 档位（决定费率）
 * @returns {{management:number, profit:number, fee:number, tax:number,
 *            feeTotal:number, grandTotal:number,
 *            rateBasis:{management:string, profit:string, fee:string, tax:string}}}
 * @throws {Error} amountTotal 非法（非正有限数）或 tierKey 未知
 */
export function computeFeeBreakdown(amountTotal, tierKey) {
  if (typeof amountTotal !== 'number' || !Number.isFinite(amountTotal) || amountTotal <= 0) {
    throw new Error(`总额非法：${JSON.stringify(amountTotal)}（必须为正，防 0 元取费）`);
  }
  const r = feeRatesOf(tierKey);
  const total = Math.round(amountTotal);
  const management = roundMoney(total * r.management);
  const profit = roundMoney(total * r.profit);
  const fee = roundMoney(total * r.fee);
  // 税金基数：直接成本 + 管理费 + 利润（累加型，设计稿 §3.2）——口径见 FEE_BASE_BASIS
  const tax = roundMoney((total + management + profit) * r.tax);

  const feeTotal = management + profit + fee + tax;
  const grandTotal = total + feeTotal;

  return {
    management, profit, fee, tax,
    feeTotal, grandTotal,
    // 四项各自标注基数口径（不再只有 tax 一项）：值取自 FEE_BASE_BASIS，与计算逻辑同源
    rateBasis: {
      management: FEE_BASE_BASIS.management,
      profit: FEE_BASE_BASIS.profit,
      fee: FEE_BASE_BASIS.fee,
      tax: FEE_BASE_BASIS.tax,
    },
  };
}
