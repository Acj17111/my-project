/**
 * 三档预算常量（工程预算窗口域 · 28–33 六屏）
 *
 * 【为什么是常量文件，不入库】见 docs/预算窗口数据模型设计_20261205_v1.md §1.1：
 *   ① 三档是业务规则（设计稿写死的档位定义），不是运营数据；
 *   ② 一旦入库就产生「谁能改档位价格」的授权面，连带管理员权限/审计/审批流改造；
 *   ③ 常量随代码发布，零迁移成本、零回滚脚本；
 *   ④ 预算金额是合同依据，常量能防止运行期被意外改写。
 *   代价：运营调价需改代码发版。将来若要开放调价，再升级为「常量作默认值 + 可覆盖集合」。
 *
 * 【单价才是原始数据，总价是派生值】§1.3
 *   设计稿里六个总价（125,440 / 117,760 / 230,400 / 220,160 / 313,600 / 294,400）
 *   全部严格等于「单价 × 128」——说明 128㎡ 只是基准面积的展示口径，
 *   真实算价一律 `unitPrice × area`（area 取项目实际面积）。
 *   baseArea 只用于界面提示「参考面积 128㎡」，**不参与计算**。
 *
 * 【取整规则】§1.4
 *   四段按占比拆分必然出现小数，各自四舍五入会导致「四段之和 ≠ 总额」（实测多 1 元）。
 *   故：前三段四舍五入，第四段 other 用「总额 − 前三段」差额补齐。
 *   不变量：basic + material + labor + other === amountTotal，恒成立。
 */

export const TIERS = {
  standard: {
    key: 'standard',
    label: '标准档',
    order: 1,
    unitPriceTarget: 920,     // 目标单价（元/㎡），最终总价用这个
    unitPriceInitial: 980,    // AI 初估单价（元/㎡），初估总价用这个
    baseArea: 128,            // 基准面积（㎡）—— 仅供展示「参考面积」，不参与计算
    counts: { material: 38, labor: 16, drawings: 12 },  // 报价项数
    segments: {               // 四段占比（合计必须 = 1）
      basic: 0.14,            // 基础
      material: 0.20,         // 主材
      labor: 0.39,            // 施工
      other: 0.27,            // 其他
    },
  },
  deluxe: {
    key: 'deluxe',
    label: '精致档',
    order: 2,
    unitPriceTarget: 1720,
    unitPriceInitial: 1800,
    baseArea: 128,
    counts: { material: 42, labor: 18, drawings: 12 },
    segments: { basic: 0.14, material: 0.20, labor: 0.39, other: 0.27 },
  },
  luxury: {
    key: 'luxury',
    label: '奢华档',
    order: 3,
    unitPriceTarget: 2300,
    unitPriceInitial: 2450,
    baseArea: 128,
    counts: { material: 46, labor: 20, drawings: 14 },
    segments: { basic: 0.14, material: 0.20, labor: 0.39, other: 0.27 },
  },
};

/** 锁定后拆成材料 / 劳务 / 辅材三张清单时的占比区间（§1.2） */
export const SPLIT_RATIO = {
  material: [0.50, 0.55],   // 材料占比区间
  labor: [0.38, 0.43],      // 劳务占比区间
  auxiliary: 0.07,          // 辅材固定占比
};

/** ['standard', 'deluxe', 'luxury']（按 TIERS 定义顺序，即档位由低到高） */
export const TIER_KEYS = Object.keys(TIERS);

/** 四段的固定顺序，供表格/清单渲染与遍历使用，避免各处各写一遍字面量 */
export const SEGMENT_KEYS = ['basic', 'material', 'labor', 'other'];

/** 段位中文名（与设计稿一致） */
export const SEGMENT_LABELS = {
  basic: '基础',
  material: '主材',
  labor: '施工',
  other: '其他',
};

/**
 * 取档位定义。未知 tierKey 一律抛错 —— 绝不静默返回 0 或 undefined，
 * 否则预算金额会被算成 0 而一路写进合同（这类静默失败最难排查）。
 */
export function tierOf(tierKey) {
  const t = TIERS[tierKey];
  if (!t) {
    throw new Error(`未知档位 tierKey=${JSON.stringify(tierKey)}，可选值：${TIER_KEYS.join(' / ')}`);
  }
  return t;
}

/**
 * 按面积算某档金额（元，整数）。
 *
 * @param {string} tierKey  'standard' | 'deluxe' | 'luxury'
 * @param {number} area     项目实际面积（㎡），必须为正有限数
 * @param {{initial?: boolean}} [opts] initial=true 用 AI 初估单价，默认用目标单价
 * @returns {number} 金额（元）
 *
 * 说明：area 为非整数时按「元」四舍五入到整数，保证下游 splitSegments 的
 * 差额补齐恒等式成立；整数面积（如 128）结果与「单价 × 面积」逐位一致。
 */
export function amountOfTier(tierKey, area, opts = {}) {
  const tier = tierOf(tierKey);
  if (typeof area !== 'number' || !Number.isFinite(area) || area <= 0) {
    throw new Error(`面积非法：${JSON.stringify(area)}（需为正的有限数字，单位 ㎡）`);
  }
  const unitPrice = opts && opts.initial ? tier.unitPriceInitial : tier.unitPriceTarget;
  return Math.round(unitPrice * area);
}

/**
 * 四段金额拆分（§1.4 统一取整规则）。
 *
 * 前三段四舍五入，第四段 other 用差额补齐 —— 这样
 * `basic + material + labor + other === amountTotal` 恒成立，
 * 不会出现「四段之和比总额多 1 元」导致合同金额对不上账。
 *
 * @param {number} amountTotal 总额（元）
 * @param {{basic:number,material:number,labor:number,other:number}} segments 四段占比
 * @returns {{basic:number,material:number,labor:number,other:number}}
 */
export function splitSegments(amountTotal, segments) {
  if (typeof amountTotal !== 'number' || !Number.isFinite(amountTotal)) {
    throw new Error(`总额非法：${JSON.stringify(amountTotal)}`);
  }
  if (!segments || typeof segments !== 'object') {
    throw new Error('缺少四段占比 segments');
  }
  const total = Math.round(amountTotal);
  const basic = Math.round(total * segments.basic);
  const material = Math.round(total * segments.material);
  const labor = Math.round(total * segments.labor);
  const other = total - basic - material - labor;   // ← 差额补齐，不是四舍五入
  return { basic, material, labor, other };
}

/**
 * 便捷组合：某档 × 某面积 → 总额 + 四段。
 * 把「算总额」与「按该档占比拆分」绑在一起，避免调用方拿 A 档的总额配 B 档的占比。
 *
 * @returns {{amountTotal:number, unitPrice:number, segments:object}}
 */
export function splitTier(tierKey, area, opts = {}) {
  const tier = tierOf(tierKey);
  const unitPrice = opts && opts.initial ? tier.unitPriceInitial : tier.unitPriceTarget;
  const amountTotal = amountOfTier(tierKey, area, opts);
  return { amountTotal, unitPrice, segments: splitSegments(amountTotal, tier.segments) };
}
