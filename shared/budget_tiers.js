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
    // 拆单占比（屏 33）：设计稿给的是每档一个定点，不是区间内任取。
    // 标准档 50/43/7 = 58,880 / 50,637 / 8,243（合计 117,760，见 §1.2.1）
    split: { material: 0.50, labor: 0.43, auxiliary: 0.07 },
    auxCount: 6,              // 辅材项数（设计稿「施工辅材 · 6 项」；counts 里没有这一项）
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
    split: { material: 0.55, labor: 0.38, auxiliary: 0.07 },
    auxCount: 6,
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
    split: { material: 0.55, labor: 0.38, auxiliary: 0.07 },
    auxCount: 8,
  },
};

/**
 * 锁定后拆成材料 / 劳务 / 辅材三张清单时的占比**区间**（§1.2）。
 *
 * 【注意：这是合法范围，不是计算依据】
 * 实际拆分取各档 `TIERS[k].split` 里的**定点值**，区间只用于校验「某档的定点是否越界」。
 * 曾经想按区间中值算，实测复现不出设计稿：标准档中值 0.525 × 117,760 = 61,824，
 * 而设计稿写的是 50% = 58,880。设计稿三档定点都落在区间内（材料 0.50 或 0.55、
 * 劳务 0.43 或 0.38），规律是「档位越高，主材占比越高、劳务占比越低」，辅材恒 7%。
 */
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
/* ─────────────────────────────────────────────────────────────────────────
 * 面积入参边界（M1 · 2026-12-16）—— 单一真源，engine 三处入口与纯函数层共用。
 *
 * 【为什么必须有上下限】面积是 amountTotal = round(unitPrice × area) 的唯一乘数，
 *   只判 area > 0 时：area=0.0001 → 0 元预算书（可被四步签成 CONFIRMED）、
 *   area=0.01 → 拆出 0 元辅材、area=true → 被 Number() 当 1㎡、area=100000 → 9,200 万合同。
 *   下限 1㎡ 防「0 元预算」，上限 5000㎡ 防「金额无界」。
 *
 * 【为什么只收 number】Number(true)===1、Number('128')===128、Number('')===0 —— 宽松转换
 *   会把布尔/字符串静默算成面积。入口按 `typeof area === 'number'` 拒绝，纯函数层同口径。
 *
 * 【为什么最多 2 位小数】3 位小数的半元边界会踩 IEEE754 误差（luxury 1.005 → 2311.4999…，
 *   Math.round 得 2311 少 1 元）。入口收敛到 2 位 + amountOfTier 的 +1e-9 补偿，双保险。
 *
 * 【裁决来源】AI 预算员审查意见 M1（2026-12-16），负责人确认：上限 5000、2 位小数、number only。
 */
export const AREA_MIN_M2 = 1;
export const AREA_MAX_M2 = 5000;
export const AREA_MAX_DECIMALS = 2;

/**
 * 面积入参校验。返回 null 表示合法；否则返回中文错误原因（engine 直接用于 400 message）。
 * 纯函数，不抛错 —— 抛错由调用方决定（入口层 → 400，纯函数层 → throw）。
 */
export function invalidAreaReason(area) {
  if (typeof area !== 'number' || !Number.isFinite(area)) {
    return `area 必须为数字类型（单位 ㎡），当前为 ${JSON.stringify(area)}`;
  }
  if (area < AREA_MIN_M2 || area > AREA_MAX_M2) {
    return `area 须在 ${AREA_MIN_M2}~${AREA_MAX_M2} ㎡ 之间，当前为 ${area}`;
  }
  const dot = String(area).indexOf('.');
  if (dot >= 0 && String(area).length - dot - 1 > AREA_MAX_DECIMALS) {
    return `area 最多 ${AREA_MAX_DECIMALS} 位小数，当前为 ${area}`;
  }
  return null;
}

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
  const areaBad = invalidAreaReason(area);
  if (areaBad) {
    throw new Error(`面积非法：${JSON.stringify(area)}（${areaBad}）`);
  }
  const unitPrice = opts && opts.initial ? tier.unitPriceInitial : tier.unitPriceTarget;
  // +1e-9 补偿 IEEE754 误差：luxury 1.005 → 2300*1.005 = 2311.4999999999995，
  // 裸 Math.round 得 2311（少 1 元）；加 1e-9 后得 2312，普通值四舍五入结果不变。
  return Math.round(unitPrice * area + 1e-9);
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
  if (amountTotal <= 0) {
    throw new Error(`总额非法：${amountTotal}（必须为正，防 0 元预算书/0 元清单）`);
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

/**
 * 三清单金额拆分（屏 33「报价清单拆分」）—— 与 `splitSegments` 是**两套口径**，不要混用。
 *
 * 【为什么会存在两套】
 *   · `splitSegments` 四段（basic 14 / material 20 / labor 39 / other 27）回答「钱花在哪类成本上」，
 *     材料商拿到的钱里含安装、损耗、辅料，这些在四段里分散到了 basic 和 other；
 *   · 本函数的三清单（材料 50~55 / 劳务 38~43 / 辅材 7）回答「钱付给谁」。
 *   所以「主材 20%」与「材料清单 55%」同时成立，差 2.5 倍不是 bug。
 *   前端必须把两个口径的标题写清（「成本构成」vs「发包清单」），否则业主会认定算错。
 *
 * 【取整规则与四段一致】材料、劳务各自四舍五入，辅材用差额补齐：
 *   不变量 material + labor + auxiliary === amountTotal，恒成立。
 *   实测：标准档 117,760 → 58,880 / 50,637 / 8,243，三者之和精确等于总额。
 *
 * @param {number} amountTotal 预算书总额（元）
 * @param {string} tierKey 档位（用哪一档的定点占比）
 * @returns {{material:number, labor:number, auxiliary:number}}
 */
export function splitAmounts(amountTotal, tierKey) {
  if (typeof amountTotal !== 'number' || !Number.isFinite(amountTotal)) {
    throw new Error(`总额非法：${JSON.stringify(amountTotal)}`);
  }
  if (amountTotal <= 0) {
    throw new Error(`总额非法：${amountTotal}（必须为正，防 0 元清单）`);
  }
  const tier = tierOf(tierKey);
  const ratio = tier.split;
  if (!ratio) throw new Error(`档位 ${tierKey} 缺少拆分占比 split`);
  const total = Math.round(amountTotal);
  const material = Math.round(total * ratio.material);
  const labor = Math.round(total * ratio.labor);
  const auxiliary = total - material - labor;   // ← 差额补齐，不用 ratio.auxiliary 硬乘
  return { material, labor, auxiliary };
}

/**
 * 三清单的项数（屏 33 的「材料清单 · 42 项」）。
 * 材料/劳务项数取 `counts`，辅材项数取 `auxCount`（设计稿 6/6/8，counts 里没有这一项）。
 *
 * 【项数只用于展示与生成占位条目，不参与金额计算】
 * 金额永远来自 `splitAmounts`，不要用「总额 ÷ 项数」反推单价 —— 那会把取整误差
 * 平均摊到每一行，加回来对不上总额。
 */
export function splitCounts(tierKey) {
  const tier = tierOf(tierKey);
  return {
    material: tier.counts.material,
    labor: tier.counts.labor,
    auxiliary: tier.auxCount,
  };
}

/**
 * 三清单自洽性校验（屏 33 标题「报价清单拆分**与查漏**」里的查漏，轻量版）
 *
 * 【为什么叫「查漏」却只查自洽】当前拆分的 `book.split.lists[*]` 只有 `{ratio, amount, count}`，
 * 没有条目明细（见 splitAmounts 的注释：纯比例计算）。所以查不了「少了哪个条目」——
 * 那需要先建「清单条目」数据模型，属独立功能，本次不做。
 * 这里能查的是「钱和项有没有漏」：三张清单加起来必须等于整档总额，项数必须等于档位配置。
 * 差额对不上就说明有漏；对得上至少说明「拆分这一步没有丢钱」。
 *
 * 【为什么 C3/C4 要复算而不是直接信 amount】lists 里的 amount 是拆分那一刻算的，
 * 若之后档位常量被改过（历史上改过 unitPrice），旧 split 的 amount 会与新算法不一致。
 * 复算能发现这种「存量数据与当前算法漂移」—— 这类问题不会报错，只会在对账时吓人一跳。
 *
 * 【为什么返回 items 而不是只返回 ok】屏 33 要逐条显示「哪一项没过」。
 * 只给一个布尔值，运维只能看到红点却不知道是金额漏了还是项数漏了，等于没查。
 *
 * 【调用方注意】本函数是纯函数，不落库。派生数据一旦入库就会变成第二个真源
 * （与项目「不存副本」原则冲突），需要时现算即可 —— 4 条加法，代价可忽略。
 *
 * @param {object} split book.split（含 lists）
 * @param {object} book  预算书（取 amountTotal / tierKey）
 * @param {{items?: object[]}} [opts] 条目级查漏的原料（O2，可选）：
 *   opts.items = 本书的 budgetItems 行（[] 或未传 → 不追加 C9-C11，仍是 9 项）。
 *   【为什么是可选第三参而不是默认必出】C9-C11 依赖 budgetItems 集合（O2 新模型），
 *   现有 9 项是「只凭 split + book 就能算」的纯派生；把条目级查漏做成可选，
 *   不传 opts 的调用方（含既有 9 项断言测试）行为 100% 不变，传了才多 3 项。
 * @returns {{ok: boolean, items: Array<{code:string,label:string,ok:boolean,detail:string}>}}
 */
export function splitChecks(split, book, opts) {
  const items = [];
  const add = (code, label, ok, detail) => items.push({ code, label, ok, detail });

  if (!split || !split.lists || !book) {
    add('C0', '拆分数据完整性', false, '缺少 split.lists 或 book');
    return { ok: false, items };
  }

  const L = split.lists;
  // 金额字段缺失按 0 参与求和：这样「字段被手改没了」会表现成 C1 对不上，
  // 而不是让整个函数抛错、屏 33 只显示一句「复算失败」。
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

  // 三清单的键与中文名：C2b / C4 / C5 / C6 共用，声明在此处而不是各自就近声明。
  // 【为什么必须提到最前】`const` 有 TDZ：C2b 在 C4 之前执行，若 LIST_KEYS 仍留在 C4 处声明，
  // C2b 里访问它会抛 "Cannot access 'LIST_KEYS' before initialization"，
  // 整个 splitChecks 抛错 → 屏 33 只显示「复算失败」。声明位置前移，内容与顺序不变。
  const LIST_KEYS = ['material', 'labor', 'auxiliary'];
  const LIST_LABELS = { material: '材料', labor: '劳务', auxiliary: '辅材' };
  const m = num(L.material && L.material.amount);
  const l = num(L.labor && L.labor.amount);
  const a = num(L.auxiliary && L.auxiliary.amount);
  const total = num(book.amountTotal);

  // C1 三清单金额之和 === 整档总额（splitAmounts 的不变量：辅材用差额补齐）
  const sum = m + l + a;
  add('C1', '三清单金额之和 = 整档总额', sum === total,
    `${m} + ${l} + ${a} = ${sum}，总额 ${total}` + (sum === total ? '' : `（差 ${sum - total}）`));

  // C2 项数之和 === 档位配置总项数（项数只用于展示，但漏了同样是「漏」）
  let c2ok = true;
  let c2detail = '';
  try {
    const cnt = splitCounts(book.tierKey);
    const cs = num(L.material && L.material.count)
      + num(L.labor && L.labor.count)
      + num(L.auxiliary && L.auxiliary.count);
    const ct = cnt.material + cnt.labor + cnt.auxiliary;
    c2ok = cs === ct;
    c2detail = `清单 ${cs} 项，档位配置 ${ct} 项` + (c2ok ? '' : `（差 ${cs - ct}）`);
  } catch (e) {
    c2ok = false;
    c2detail = `档位 ${book.tierKey} 无法取项数配置：${e.message}`;
  }
  add('C2', '三清单项数之和 = 档位配置', c2ok, c2detail);

  // C2b 逐清单条数 === 档位配置（C2 只比**总和**，单项错了总和可能不变）
  //
  // 【为什么单列一项而不是塞进 C2】C2 的 detail 已有固定格式（「清单 N 项，档位配置 M 项」），
  // 混进来会让「总和不对」和「单项不对」两种问题共用一条报错，运维看不出是哪种。
  // 逐项比才能直接说「材料清单 37 项，应为 38」。
  //
  // 【堵的是什么盲区】材料少 1、辅材多 1 → 三项之和不变 → C1/C2/C3 全绿，
  // 「某张清单漏了一条」整体逃逸。这是三处盲区里最容易真实发生的一处
  // （项数来自 counts/auxCount，历史改过：luxury 的 auxCount 从 6 调成 8）。
  let c2bok = true;
  const c2bParts = [];
  // 逐项配置单独存变量：catch 分支下它保持 null，供后面拼 detail 时判空，
  // 绝不把 try 内的 `cnt` 直接拿到 try 外引用（那会在异常路径上抛 ReferenceError，
  // 把「本来只想报一项不过」变成「整屏复算失败」）。
  let perListCounts = null;
  try {
    perListCounts = splitCounts(book.tierKey);
    for (const k of LIST_KEYS) {
      const actual = num(L[k] && L[k].count);
      if (actual !== perListCounts[k]) {
        c2bParts.push(`${LIST_LABELS[k]} ${actual} 项，应为 ${perListCounts[k]}`);
      }
    }
  } catch (e) {
    perListCounts = null;
    c2bParts.push(`档位 ${book.tierKey} 无法取项数配置：${e.message}`);
  }
  c2bok = c2bParts.length === 0;
  add('C2b', '各清单项数 = 档位配置', c2bok,
    c2bok
      ? (perListCounts
        ? `材料 ${perListCounts.material} / 劳务 ${perListCounts.labor} / 辅材 ${perListCounts.auxiliary}`
        : '逐清单项数与档位配置一致')
      : c2bParts.join('；'));

  // C3 各清单金额与当前算法复算一致（发现存量数据与算法漂移）
  let c3ok = true;
  let c3detail = '';
  try {
    const re = splitAmounts(total, book.tierKey);
    const diff = [];
    if (re.material !== m) diff.push(`材料 ${m}→${re.material}`);
    if (re.labor !== l) diff.push(`劳务 ${l}→${re.labor}`);
    if (re.auxiliary !== a) diff.push(`辅材 ${a}→${re.auxiliary}`);
    c3ok = diff.length === 0;
    c3detail = c3ok ? '与当前算法一致' : `与当前算法不一致：${diff.join('，')}`;
  } catch (e) {
    c3ok = false;
    c3detail = `复算失败：${e.message}`;
  }
  add('C3', '各清单金额与当前算法一致', c3ok, c3detail);

  // C4 清单数量恰为 3 张（material / labor / auxiliary），不多不少
  //
  // 【2026-12-10 替换说明】原来的 C4 是「差额补齐落在辅材」，与 C3 完全等价：
  // C3 用 splitAmounts(total, tierKey) 复算三个金额，而 splitAmounts 内部就是
  //   rounded = Math.round(total); em = round(rounded*r.m); el = round(rounded*r.l); ea = rounded-em-el
  // 这四行 —— 旧 C4 把它们又原样抄了一遍，同一输入同一算术，必然同真同假。
  // 穷举 4380 组（三档 × 总额 0~20 万）实测分歧 0 次，且它的失败分支在原理上不可单独触发，
  // 导致：① 屏 33 写「4 项全部一致」，实际只有 3 个独立事实；② 这条的失败分支零测试覆盖。
  //
  // 换成「清单数量」后补上一个真实盲区：原来 C1 只把写死的三个键相加，
  // 若 lists 里多出第四张清单（带金额），那笔钱在 C1/C2/C3 里完全不可见 —— 四项全过。
  // 现在多出来的键会被点名报出。缺键同理（旧 C1 也抓得到，但报的是「金额对不上」，
  // 不如直接说「缺 auxiliary 清单」准确）。
  let c4ok = true;
  let c4detail = '';
  // LIST_KEYS 已在函数开头声明（C2b 也要用），此处直接复用，不重复声明。
  const actualKeys = Object.keys(L);
  const extraKeys = actualKeys.filter((k) => !LIST_KEYS.includes(k));
  const missingKeys = LIST_KEYS.filter((k) => !actualKeys.includes(k));
  c4ok = extraKeys.length === 0 && missingKeys.length === 0;
  if (c4ok) {
    c4detail = `恰为 3 张：${LIST_KEYS.join(' / ')}`;
  } else {
    const parts = [];
    if (missingKeys.length) parts.push(`缺 ${missingKeys.join('、')}`);
    if (extraKeys.length) parts.push(`多出 ${extraKeys.join('、')}（金额未计入 C1，可能是漏记或脏数据）`);
    c4detail = parts.join('；');
  }
  add('C4', '清单数量恰为 3 张', c4ok, c4detail);

  // C5 各清单 ratio 必须与档位配置逐项相等（±1e-9 容差）
  //
  // 【为什么必须有】ratio 存下来是给屏 33 显示「占比 X%」的（public/v2/skeleton.js:7193、:7739），
  // 但它从未被任何校验读过。档位常量 tier.split 历史上改过（unitPrice 也改过），
  // 旧 split 的 ratio 不会跟着变 —— 于是金额按新算法算、占比按旧比例显示，两者互相矛盾，
  // 而 C1/C2/C3 全都抓不到。这是唯一会「把错误数字显示给用户」的盲区。
  //
  // 【2026-12-10 修正：判据从「三项之和 = 1」改为「逐项等于档位配置」】
  // 初版只查和 = 1，这是**必要条件而非充分条件**，无法覆盖它自己声称要堵的场景：
  // 三档的 split 各自之和**恒为 1**（standard 0.50/0.43/0.07、deluxe 与 luxury 同为 0.55/0.38/0.07），
  // 所以「档位漂移 / 比例被换成另一档的比例」这类错法**和仍为 1**，初版必然放行。
  // 已实测复现：ratio 换成 deluxe 的 0.55/0.38/0.07、金额仍是 standard 算出的
  // 58880/50637/8243 → 初版 7 项全绿，而屏 33 会显示「材料占比 55%」、金额实际是 50%。
  // 逐项比对才能真正回答「这个占比是不是按当前档位算的」。
  //
  // 【容差用 1e-9 而不是严格 ===】ratio 是小数字面量，同档配置读同一常量本应严格相等，
  // 但为兼容历史上手写小数（以及将来可能引入的计算值），用 1e-9 容差；
  // 显示层只用到 1%（Math.round(r*100)），1e-9 远小于该精度，不会漏报有意义的偏差。
  // 取值走 num()，与 C1 同口径：非有限数按 0 计，让「字段被手改坏」表现为本项失败而不是抛错。
  let c5ok = true;
  const c5Parts = [];
  try {
    const want = tierOf(book.tierKey).split;
    for (const k of LIST_KEYS) {
      const got = num(L[k] && L[k].ratio);
      const exp = num(want[k]);
      if (Math.abs(got - exp) > 1e-9) {
        // 去掉浮点尾巴再展示：手改/相加出来的值常带 0.9299999999999999 这样的尾数，
        // 判据仍用原值（1e-9 容差），但运维读的是 detail，不该被尾数干扰。
        c5Parts.push(`${LIST_LABELS[k]} ${Number(got.toFixed(6))}，应为 ${Number(exp.toFixed(6))}`);
      }
    }
    c5ok = c5Parts.length === 0;
  } catch (e) {
    c5ok = false;
    c5Parts.push(`档位 ${book.tierKey} 无法取比例配置：${e.message}`);
  }
  add('C5', '各清单比例 = 档位配置', c5ok,
    c5ok
      ? `材料 ${L.material.ratio} / 劳务 ${L.labor.ratio} / 辅材 ${L.auxiliary.ratio}`
      : c5Parts.join('；'));

  // C6 三清单金额均须 > 0
  //
  // 【前置已双保险，但要补】前置有 area > 0（engine.js:6047 / :6284）与恒正 unitPrice
  // （920 / 1720 / 2300）双保险，API 层造不出负数金额；实际触发路径只有「手改 store」
  // 与「档位常量被改成 0 或负数」。成本一行，顺带补上 —— 但它是三处里触发概率最低的，
  // 不要把它当成主要防线。
  //
  // 【为什么用原始值判断而不是 num()】num 把非法值当 0，会把「字段缺失」和「金额为 0」
  // 混为一谈，而这里要报的正是「金额不是正数」，必须区分，否则运维不知道该去补字段还是查算法。
  let c6ok = true;
  const c6Parts = [];
  const c6NotNumber = [];
  for (const k of LIST_KEYS) {
    const v = L[k] && L[k].amount;
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      // 「不是数字」与「是数字但不是正数」是两种不同的毛病，运维要去的地方也不同，
      // 分开报：前者查字段有没有被写坏/漏写，后者查算法有没有算出 0 或负数。
      c6NotNumber.push(`${LIST_LABELS[k]} ${v === undefined ? '(缺失)' : JSON.stringify(v)}`);
    } else if (v <= 0) {
      c6Parts.push(`${LIST_LABELS[k]} ${v}`);
    }
  }
  c6ok = c6Parts.length === 0 && c6NotNumber.length === 0;
  const c6Bad = [];
  if (c6Parts.length) c6Bad.push(`非正数 ${c6Parts.join('、')}`);
  if (c6NotNumber.length) c6Bad.push(`非数字 ${c6NotNumber.join('、')}`);
  add('C6', '各清单金额均为正数', c6ok,
    c6ok ? '三张清单金额均 > 0' : c6Bad.join('；'));

  // C7 整书金额 = 档位目标价 × 面积（复算总额本身）
  //
  // 【与 C3 的分工，别当成重复】C3 复算的是「三清单金额 ↔ book.amountTotal」
  // （拆出来的三张清单是否与整档总额自洽，输入是 amountTotal）；
  // C7 复算的是「book.amountTotal ↔ tier.unitPriceTarget × book.area」
  // （整档总额本身是否还与档位/面积一致）。输入不同、失败方向不同：
  //   · C3 红 → 拆分失真（清单金额被改/算法漂移）
  //   · C7 红 → 总额失真（book.amountTotal 被手改，或 area 与金额脱节）
  // 只做 C3 的话，一份「amountTotal 被改成 99999、三张清单同步改平」的数据
  // 能让 C1/C3 全绿 —— 总额错了却查不出来。
  //
  // 【口径】复算走 amountOfTier（= round(unitPriceTarget × area)），与 POST /books
  // 生成 amountTotal 用的是同一个函数，绝不在校验里另写一份算术。
  // book.area 缺失/非正时无法复算 → 本项失败并点名（这正是 C8 要单独报的脏数据，
  // 两项都红是有意的：C8 说「面积本身不对」，C7 说「总额因此无法验证」）。
  let c7ok = true;
  let c7detail = '';
  try {
    const areaNum = Number(book.area);
    if (!Number.isFinite(areaNum) || areaNum <= 0) {
      c7ok = false;
      c7detail = `book.area=${JSON.stringify(book.area)} 非法（需为正数），无法复算总额`;
    } else {
      const expectTotal = amountOfTier(book.tierKey, areaNum);
      const actualTotal = Number(book.amountTotal);
      c7ok = Number.isFinite(actualTotal) && actualTotal === expectTotal;
      c7detail = c7ok
        ? `总额 ${actualTotal} = ${tierOf(book.tierKey).unitPriceTarget} × ${areaNum}`
        : `总额 ${Number.isFinite(actualTotal) ? actualTotal : JSON.stringify(book.amountTotal)}，`
          + `按 档位单价×面积 复算应为 ${expectTotal}`;
    }
  } catch (e) {
    c7ok = false;
    c7detail = `档位 ${book.tierKey} 无法复算总额：${e.message}`;
  }
  add('C7', '整书总额 = 档位单价 × 面积', c7ok, c7detail);

  // C8 面积必须为正数（防「面积 0 / 缺失，金额却不为 0」的脏数据）
  //
  // 【为什么单列而不是并进 C7】C7 失败时 detail 是「总额对不上」，
  // 运维会去查金额算法；而真实病因可能是 area 被写成 0 或字符串。
  // 分开报，C8 直接点名 area 的取值，人一眼知道去补哪个字段。
  // 用原始值判断（不经过 num()）：缺失 ≠ 0，消息里要区分。
  let c8ok = true;
  let c8detail = '';
  {
    const v = book.area;
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      c8ok = false;
      c8detail = `area ${v === undefined ? '(缺失)' : JSON.stringify(v)}（不是数字）`;
    } else if (v <= 0) {
      c8ok = false;
      c8detail = `area ${v}（非正数，需 > 0）`;
    } else {
      c8detail = `面积 ${v} ㎡`;
    }
  }
  add('C8', '预算面积 > 0', c8ok, c8detail);

  // C9-C11 条目级查漏（O2）：仅在调用方传入 opts.itemChecks（由 budget_items.itemChecks
  // 对 want/got 比对的结果）时追加 —— 不传就仍是 9 项（既有断言不变）。
  // 【为什么不在这里 import 模板/条目模块】budget_item_templates → budget_tiers 已有依赖，
  // 反向 import 会成环。改用 opts 注入（依赖倒置）：谁组装 checks 谁把条目级结论传进来。
  if (opts && Array.isArray(opts.itemChecks) && opts.itemChecks.length) {
    for (const it of opts.itemChecks) add(it.code, it.label, it.ok, it.detail);
  }

  return { ok: items.every((x) => x.ok), items };
}

/* ==========================================================================
 * 预算健康卡（屏 32 / 33）—— 只读派生汇总，不落库、不写审计、不引 LLM
 *
 * 【为什么单独一个纯函数而不放进 splitChecks】
 *   splitChecks 只回答「三清单与整档总额对不对得上」（9 项）；
 *   健康卡要回答的是「这本书整体健康吗」—— 把 ① 查漏结果、② 三清单之和 vs 总额
 *   （谁在对账、差多少）、③ 初估 vs 实稿偏差（复用 estimate_deviation_warn 的
 *   calcDeviation 与 8% 阈值）、④ 可读告警 四块汇总成一张卡给业主/预算员看。
 *   两者关注点不同，硬塞进 splitChecks 会让「查漏 9 项」的语义被污染。
 *
 * 【铁律】
 *   · 派生数据不落库：health 只在响应里现算，绝不写进 book。落库就会变成第二个真源。
 *   · 不写审计：偏差告警仍只在出稿端点（POST /books）由 warnIfDeviation 触发；
 *     健康卡是只读视图，不重复投递告警。
 *   · 阈值同源：8% 来自 estimate_deviation_warn.DEVIATION_THRESHOLD，不在这里另写 0.08。
 * ========================================================================== */

/** 健康卡总级别中文标签（只用于前端兜底/测试断言，展示文案由前端定稿） */
export const HEALTH_LEVELS = {
  OK: '健康',
  ATTENTION: '留意',
  WARN: '警告',
  BLOCKED: '异常',
};

/**
 * 计算「三清单金额之和 ↔ 整档总额」的汇总（对账视角，不是逐项校验）。
 *
 * @param {object} split book.split（可空：未拆的书无此块）
 * @param {object} book  预算书（取 amountTotal）
 * @returns {{ok:boolean, bookTotal:number, listSum:number, delta:number, hasLists:boolean}}
 *   hasLists=false 时 listSum 为 0、delta 为 -bookTotal（表示「没有清单可对」）；
 *   调用方据此区分「未拆分」与「拆了但金额对不上」。
 */
function checksTotalOf(split, book) {
  const bookTotal = Number(book && book.amountTotal);
  const total = Number.isFinite(bookTotal) ? bookTotal : 0;
  const lists = split && split.lists && typeof split.lists === 'object' ? split.lists : null;
  if (!lists) {
    return { ok: false, bookTotal: total, listSum: 0, delta: -total, hasLists: false };
  }
  const sumOf = (k) => {
    const v = lists[k] && lists[k].amount;
    return (typeof v === 'number' && Number.isFinite(v)) ? v : 0;
  };
  const listSum = sumOf('material') + sumOf('labor') + sumOf('auxiliary');
  return { ok: listSum === total, bookTotal: total, listSum, delta: listSum - total, hasLists: true };
}

/**
 * 预算健康卡 —— 纯函数，现算，不落库、不写审计。
 *
 * @param {object} book   预算书（含 amountTotal / tierKey / area / split）
 * @param {object} [opts]
 * @param {number|null} [opts.estimateTotal] 窗口 estimate 快照的 amountTotal（初估总额）；
 *                        不给 / 非正数 = 没做过初估（不伪造数字）
 * @param {number} [opts.threshold] 偏差阈值，缺省 0.08（调用方传 estimate_deviation_warn 的常量）
 * @param {Function} [opts.calcDeviation] 偏差计算函数（缺省内置同口径实现，形参 (est, book)）
 * @returns {{
 *   level: 'OK'|'ATTENTION'|'WARN'|'BLOCKED',
 *   levelLabel: string,
 *   checks: {ok:boolean, items:Array<{code:string,label:string,ok:boolean,detail:string}>}|null,
 *   total: {ok:boolean, bookTotal:number, listSum:number, delta:number, hasLists:boolean},
 *   deviation: {has:boolean, estimateTotal:number|null, bookTotal:number, percent:number|null,
 *               threshold:number, ok:boolean, direction:'low'|'high'|'same'|null},
 *   warnings: Array<{code:string, level:string, message:string}>,
 * }}
 */
export function budgetHealth(book, opts = {}) {
  const threshold = Number.isFinite(Number(opts.threshold)) && Number(opts.threshold) > 0
    ? Number(opts.threshold) : 0.08;   // 与 estimate_deviation_warn.DEVIATION_THRESHOLD 同值；调用方可显式传
  const calcDev = typeof opts.calcDeviation === 'function' ? opts.calcDeviation : defaultCalcDeviation;
  const warnings = [];

  const bookTotal = Number(book && book.amountTotal);
  const bt = Number.isFinite(bookTotal) ? bookTotal : 0;

  // ① 查漏（9 项）—— 复用 splitChecks 原结果，绝不重算一份
  // O2：调用方可传 opts.itemChecks（条目级 C9-C11 的结论）→ 一并并入 checks.items，
  // 保证 health.checks 与 GET /books 的 checks 同口径（都含条目级）。
  let checks = null;
  if (book && book.split) {
    try {
      checks = splitChecks(book.split, book,
        Array.isArray(opts.itemChecks) && opts.itemChecks.length ? { itemChecks: opts.itemChecks } : undefined);
    } catch {
      checks = { ok: false, items: [{ code: 'C0', label: '查漏计算异常', ok: false, detail: 'splitChecks 抛错，详见服务端日志' }] };
    }
  }

  // ② 三清单之和 vs 整档总额
  const total = checksTotalOf(book && book.split, book);

  // ③ 初估 vs 实稿偏差（复用 8% 阈值；estimate 缺失 → has:false，不伪造）
  const estimateGiven = opts.estimateTotal != null && Number.isFinite(Number(opts.estimateTotal)) && Number(opts.estimateTotal) > 0;
  const estimateTotal = estimateGiven ? Number(opts.estimateTotal) : null;
  let deviation;
  if (!estimateGiven) {
    deviation = { has: false, estimateTotal: null, bookTotal: bt, percent: null, threshold, ok: true, direction: null };
  } else {
    const d = calcDev(estimateTotal, bt);
    const ok = d === null ? true : Math.abs(d) <= threshold;
    deviation = {
      has: true, estimateTotal, bookTotal: bt,
      percent: d === null ? null : Number((d * 100).toFixed(1)),
      threshold, ok,
      direction: d === null ? null : (d > 0 ? 'high' : (d < 0 ? 'low' : 'same')),
    };
    if (d !== null && !ok) {
      warnings.push({
        code: 'W_DEVIATION', level: 'WARN',
        message: `初估 vs 实稿偏差 ${Math.abs(d * 100).toFixed(1)}%（${d > 0 ? '高于' : '低于'}初估），超过阈值 ${(threshold * 100).toFixed(0)}%`,
      });
    }
  }

  // ④ 告警汇总（来自 checks 的失败项 + total 不自洽 + deviation 超阈 + 未拆/未初估）
  if (!checks) {
    warnings.push({ code: 'W_NO_SPLIT', level: 'ATTENTION', message: '预算书尚未拆分，查漏未运行（先拆分三张清单）' });
  } else {
    for (const it of (Array.isArray(checks.items) ? checks.items : [])) {
      if (!it.ok) {
        warnings.push({ code: `W_${it.code}`, level: 'BLOCKED', message: `${it.code} ${it.label}：${it.detail}` });
      }
    }
  }
  if (total.hasLists && !total.ok) {
    warnings.push({
      code: 'W_TOTAL', level: 'BLOCKED',
      message: `三清单金额之和 ${total.listSum} 与整档总额 ${total.bookTotal} 差 ${total.delta}`,
    });
  }

  // 级别：任意 BLOCKED → BLOCKED；有 WARN → WARN；仅 ATTENTION → ATTENTION；否则 OK。
  // 【注意】deviation 超阈只有 WARN 级，不把它抬成 BLOCKED —— 初估与实稿本就不该相等
  //（初估用 initial 单价 980/1800/2450，实稿用 target 920/1720/2300，固有差距 4~6%），
  // 超 8% 是「值得看一眼」而不是「数据错了」。
  const hasBlocked = warnings.some((w) => w.level === 'BLOCKED');
  const hasWarn = warnings.some((w) => w.level === 'WARN');
  const hasAttention = warnings.some((w) => w.level === 'ATTENTION');
  const level = hasBlocked ? 'BLOCKED' : (hasWarn ? 'WARN' : (hasAttention ? 'ATTENTION' : 'OK'));

  return {
    level,
    levelLabel: HEALTH_LEVELS[level],
    checks,
    total,
    deviation,
    warnings,
  };
}

/** 偏差同口径兜底实现：与 estimate_deviation_warn.calcDeviation 一致（(实稿-初估)/初估，保留符号） */
function defaultCalcDeviation(estimateTotal, bookTotal) {
  const e = Number(estimateTotal);
  const b = Number(bookTotal);
  if (!Number.isFinite(e) || !Number.isFinite(b) || e <= 0) return null;
  return (b - e) / e;
}
