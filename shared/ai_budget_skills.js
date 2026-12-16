/**
 * AI 预算员技能注册表 + 预算问题意图路由（纯规则 · 无 LLM）
 *
 * 依据 docs/任务卡_S1_AI预算员技能注册与意图路由_20261216_v1.md §三、§五。
 *
 * 【本模块是什么】
 *   ① **技能注册表** AI_BUDGET_SKILLS：登记 4 个已装在 WorkBuddy 环境里的技能
 *      （id / 显示名 / 用途 / 触发关键词 / 优先级 / 调用示例命令 / 默认启用角色）。
 *   ② **意图路由纯函数** routeBudgetSkill(text)：给一句预算问题，确定性地回答
 *      「该用哪个技能 + 调用示例 + 从文本里能抠出的参数」。
 *
 * 【四条硬边界（任务卡 §1.3，写进代码以免后人误判能力）】
 *  ① **没有 LLM**：本模块**不回答问题**，只回答「该用哪个技能」。
 *     全仓零 LLM / 零 prompt，任何自然语言答案都会是幻觉，故 note 固定为
 *     「本结果仅路由，不回答问题」。
 *  ② **不执行技能**：`command` 只是**展示用命令行示例字符串**，本模块不 spawn、
 *     不写盘、不联网、不读环境变量、不读时钟（`check_script_sideeffects` 口径的只读模块）。
 *  ③ **不存本机绝对路径**：`skillDir` 只写到技能目录名，路径前缀由使用方
 *     （WorkBuddy 环境，如 `C:\Users\<user>\.workbuddy\skills\`）自行拼；
 *     后端进程不访问技能目录，命令示例里的 `<skills>` 就是那个前缀占位符。
 *  ④ **纯函数，不 import engine**（与 shared/budget_window.js 同一约定）：避免循环依赖，
 *     也不持有任何状态 —— 同一输入永远得到同一输出（派生的数组都是新对象）。
 *
 * 【路由规则（确定性，可单测）】
 *   1. 把文本归一化（全角 → 半角、小写、去掉全部空白）后做**子串**匹配，
 *      所以「GB 50857」与「GB50857」等价。
 *   2. **排序四级键**（F3，顺序不可换）：
 *      ① `budgetDomain`（预算本行在前）—— 「用 dsh 插件帮我生成造价清单」是预算问题，
 *         不能被句子里 2 个开发类关键词抢走；反过来「帮我写个 dsh 插件」预算域 0 命中，
 *         自然落到 dsh。
 *      ② 命中数（**按最小覆盖集计**：`单价分析` 命中就不再单算 `单价`，`清单编制`
 *         命中就不再单算 `清单`，否则换个措辞就翻盘）。
 *      ③ priority（注册表里的数值，越大越优先）。
 *      ④ id 字典序（只为确定性，不表达偏好）。
 *   3. **只返回一个**结果（不返回候选数组）；命中 0 条 → 返回 null
 *      （不瞎猜、不兜底 —— 「不是预算问题」必须能被如实地表达出来）。
 *   4. confidence（F2）：**至少命中 1 个强信号词**（BUDGET_SIGNAL_TERMS，造价专有词）
 *      且结果属预算本行 → 'high'；否则 'low'。
 *      泛词（WEAK_SIGNAL_TERMS：`清单` / `预算`）**不再单独决定 high** ——
 *      它们仍能让技能上桌（「搬家清单」照样路由到算量技能），但置信只能报 low；
 *      若把它们也当强信号，「搬家清单」「时间预算」这类非造价问题就会拿到 high。
 *      低优先级的开发/平台类技能（budgetDomain=false）永远不会报 high。
 */

/**
 * 路由结果固定附带的说明句（无 LLM：只路由，不回答）。
 * 端点层把它原样带进 200 响应里，避免调用方把路由结果当成答案。
 */
export const SKILL_ROUTE_NOTE = '本结果仅路由，不回答问题';

/** 注册表端点的口径说明（GET /api/v2/ai/skills 的 note） */
export const AI_BUDGET_SKILLS_NOTE =
  '无 LLM：本表只登记「有哪些技能可用、怎么调」，以及「预算问题该路由到哪个技能」；'
  + '不生成答案、不执行技能、不 spawn 进程、不联网。真正执行由外部 WorkBuddy / OpenOPC 完成。';

/**
 * 技能注册表（4 条，顺序：预算本行高优先在前，开发/平台类低优先在后）。
 *
 * 字段口径：
 *   · id              稳定键（端点与路由结果都用它）
 *   · name            显示名
 *   · summary         一句话用途
 *   · keywords        触发关键词（子串匹配；**泛词**「钱」「价」这类不入表，
 *                     否则会把无关问题路由到预算技能）
 *   · priority        数值越大越优先（排序**第 3 键**：budgetDomain → 命中数 → priority → id）
 *   · priorityLabel   优先级的展示用中文（'高' / '低'）
 *   · budgetDomain    是否属于预算本行（排序**第 1 键**；也决定 confidence 能否报 high）
 *   · skillDir        WorkBuddy 技能目录名（**只是目录名，不含本机绝对路径**）
 *   · command         调用示例命令行（**仅展示，不执行**；`<skills>` 是技能根目录占位符）
 *   · defaultForRoles 默认启用角色（AI 预算员默认可用；验收 A2 要求显式声明）
 *   · note            本条目的边界说明
 */
export const AI_BUDGET_SKILLS = [
  {
    id: 'cost-auditor',
    name: '造价稽核官 CostAuditor（免费版）',
    summary: '识图·套额·组价·审价核减·结算·索赔 九项能力本地免费调用',
    keywords: ['造价', '稽核', '套额', '组价', '核减', '审价', '单价', '单价分析', '结算', '索赔'],
    priority: 10,
    priorityLabel: '高',
    budgetDomain: true,
    skillDir: 'cn-cost-ref__skillhub',
    command: 'python <skills>/cn-cost-ref__skillhub/scripts/ca.py --help',
    defaultForRoles: ['AI_BUDGET'],
    note: '预算本行（高优先）：只登记与路由，不执行；费用数据与计价口径以技能自身为准。',
  },
  {
    id: 'drawing-takeoff-budget',
    name: '施工图纸审查与工程量计算及预算清单编制',
    summary: '读图纸→审图→算量→出清单（GB 50857-2013 / GB 50500-2013），输出 xlsx/csv/md',
    keywords: [
      '图纸', '算量', '工程量', '清单', '清单编制', '分部分项', '项目特征',
      '计量单位', '预算', 'GB 50857', 'GB 50500',
    ],
    priority: 9,
    priorityLabel: '高',
    budgetDomain: true,
    skillDir: 'drawing-takeoff-budget',
    command: 'python <skills>/drawing-takeoff-budget/scripts/takeoff.py \'{"type":"rect_volume","L":120,"W":8,"H":1.8}\'',
    defaultForRoles: ['AI_BUDGET'],
    note: '预算本行（高优先）：只登记与路由，不执行；清单编码与项目特征口径以技能自身为准。',
  },
  {
    id: 'dsh-plugin-developer',
    name: 'DeepSeek Harness 插件开发',
    summary: '指导 / 编写 dsh 插件与功能（Tool・Skill・systemPrompt・双端打包）',
    keywords: ['dsh', 'DeepSeek Harness', '插件', 'SkillProvider', 'defineTool', 'cordis'],
    priority: 2,
    priorityLabel: '低',
    budgetDomain: false,
    skillDir: 'dsh-plugin-developer',
    command: 'python <skills>/dsh-plugin-developer/scripts/scaffold_plugin.py --help',
    defaultForRoles: ['AI_BUDGET'],
    note: '非预算本行（开发 / 平台类），低优先级：仅登记与路由，不执行。',
  },
  {
    id: 'openopc-ai-company',
    name: 'AI 员工公司 · 287 开源员工免费编排',
    summary: '287 个开源 AI 员工编排（agency-agents / OpenOPC / Octop）',
    keywords: ['AI 员工', 'OpenOPC', 'agency-agents', 'Octop', '员工编排'],
    priority: 1,
    priorityLabel: '低',
    budgetDomain: false,
    skillDir: 'openopc-ai-company',
    command: 'bash <skills>/openopc-ai-company/scripts/setup.sh',
    defaultForRoles: ['AI_BUDGET'],
    note: '非预算本行（平台 / 编排类），低优先级：仅登记与路由，不执行。',
  },
];

/**
 * 预算**强信号词**（造价专有词）：命中它们才敢说 `confidence: 'high'`。
 *
 * 收录口径：**只有在本行里才有意义、放到日常句子里几乎不会出现的词**。
 *   · 造价 / 算量 / 工程量 / 图纸 / 单价 / 核减 / 审价 / 结算 / 稽核 / 套额 / 组价 / 索赔
 *   · 分部分项 / 项目特征 / 计量单位（清单计价规范的专有字段名）
 *   · GB 50857 / GB 50500（清单计价规范号 —— 造价专有，不是泛词；
 *     此前它俩只作 drawing 的 keywords 不在强信号表里，导致「GB 50857 编清单」只能报 low，
 *     与「规范号就是造价语境」的事实不符，故补入）
 *
 * 刻意**不收**：「钱」「价」「费」这类泛词（会把「这个多少钱」判成预算问题），
 * 以及「清单」「预算」—— 见 WEAK_SIGNAL_TERMS。
 */
export const BUDGET_SIGNAL_TERMS = [
  '造价', '算量', '工程量', '图纸', '单价', '核减', '审价', '结算',
  '稽核', '套额', '组价', '索赔', '分部分项', '项目特征', '计量单位',
  'GB 50857', 'GB 50500',
];

/**
 * 预算**弱信号词**（泛词）：能让预算技能上桌，但**不单独决定 `confidence: 'high'`**。
 *
 * 为什么降级：「清单」「预算」在日常语境里到处都是 ——
 * 「搬家清单」「待办清单模板」「会议纪要清单」「时间预算怎么排」都不是造价问题，
 * 却被判成 high，等于让 AI 预算员对着一份搬家清单摆出权威姿态。
 *
 * 注意：它们**仍然留在技能 keywords 里**（没有从 keywords 删掉）——
 * 删了会让「编个预算清单」变成 null，丢真命中；这里只调 confidence 门槛。
 *
 * 导出用途：口径表。测试据此断言「强/弱两集合无交集」「清单・预算不在强信号里」。
 */
export const WEAK_SIGNAL_TERMS = ['清单', '预算'];

/** 单个技能的只读视图（浅拷贝 + 数组拷贝，避免把模块常量的引用透给调用方） */
export function skillView(skill) {
  const s = skill && typeof skill === 'object' ? skill : {};
  return {
    id: s.id || '',
    name: s.name || '',
    summary: s.summary || '',
    keywords: Array.isArray(s.keywords) ? s.keywords.slice() : [],
    priority: typeof s.priority === 'number' ? s.priority : 0,
    priorityLabel: s.priorityLabel || '',
    budgetDomain: s.budgetDomain === true,
    skillDir: s.skillDir || '',
    command: s.command || '',
    defaultForRoles: Array.isArray(s.defaultForRoles) ? s.defaultForRoles.slice() : [],
    note: s.note || '',
  };
}

/** 注册表的只读视图（端点 GET /api/v2/ai/skills 的 items 直接用它） */
export function skillRegistryView() {
  return AI_BUDGET_SKILLS.map(skillView);
}

/**
 * 文本归一化：全角 → 半角、小写。
 * 全角数字/字母（Ａ-Ｚ／ａ-ｚ／０-９）与全角标点在 U+FF01–U+FF5E 区间，
 * 统一减去 0xFEE0 即得对应半角；全角空格单独处理。
 * 目的：输入法切到全角时（「１２米」「ＤＳＨ」）不至于失效，也不抛错。
 *
 * @param {string} text 任意字符串
 * @returns {string} 归一化后的字符串（非字符串输入返回空串）
 */
function normalizeText(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, ' ')
    .toLowerCase();
}

/**
 * 去掉全部空白字符：让「GB 50857」与「GB50857」「gb 50857」等价。
 * @param {string} s
 * @returns {string}
 */
function compact(s) {
  return String(s == null ? '' : s).replace(/\s+/g, '');
}

/**
 * 单条技能命中了哪些关键词（子串匹配，返回原样关键词，便于展示给调用方）。
 *
 * @param {{keywords?: string[]}} skill
 * @param {string} haystack 已归一化 + 去空白的文本
 * @returns {string[]} 命中的关键词数组（空数组 = 未命中）
 */
function matchedKeywordsOf(skill, haystack) {
  const out = [];
  const list = Array.isArray(skill && skill.keywords) ? skill.keywords : [];
  for (const kw of list) {
    const needle = compact(normalizeText(kw));
    if (needle && haystack.includes(needle)) out.push(kw);
  }
  return out;
}

/**
 * 文本里有没有预算**强信号词**（决定 confidence 能否报 high）。
 * 只认 BUDGET_SIGNAL_TERMS；「清单」「预算」这类弱信号单出现时**不算**（F2）。
 * @param {string} haystack 已归一化 + 去空白的文本
 * @returns {boolean}
 */
function hasBudgetSignal(haystack) {
  for (const term of BUDGET_SIGNAL_TERMS) {
    const needle = compact(normalizeText(term));
    if (needle && haystack.includes(needle)) return true;
  }
  return false;
}

/**
 * 命中关键词的**最小覆盖集**（F3：长词覆盖短词，避免重叠词双计分）。
 *
 * 例：文本「单价分析」会同时命中 `单价` 与 `单价分析` —— 那是**一个**信号，不是两个；
 *     照旧双计分的话，「单价分析 图纸清单」会因为 2=2 并列而被 priority 判给 cost，
 *     而「单价 图纸 清单」却是 drawing —— 同一个意思换个措辞就翻盘。
 * 规则：若已命中的某个更长关键词**包含**当前这个词，则当前词不单独计分。
 *     逐技能独立计算（不同技能之间的关键词互不影响）。
 *
 * @param {string[]} matched 原始命中的关键词（原样文本）
 * @returns {string[]} 去重后的最小覆盖集（保留原样关键词，顺序沿用入参）
 */
function minimalCoverOf(matched) {
  const items = (Array.isArray(matched) ? matched : []).map((kw) => ({
    kw,
    needle: compact(normalizeText(kw)),
  }));
  return items
    .filter((item) => !items.some((other) => other !== item
      && other.needle.length > item.needle.length
      && other.needle.includes(item.needle)))
    .map((item) => item.kw);
}

/**
 * 数值字面量的**守卫写法**（F1：宁可漏解析，也绝不静默产出错误数值）。
 *
 * 为什么不能直接 `(\d+(?:\.\d+)?)`：那样会把「看起来像数字的片段」当成数字，
 * 静默给出一个**错的**值 —— 错值比缺值危险得多（缺值调用方会去追问，错值会被当真）：
 *
 *   | 输入            | 裸正则结果 | 错在哪                                   |
 *   |-----------------|-----------|------------------------------------------|
 *   | `1,200 平方米`  | 200       | 千分位被截断，1200 读成 200              |
 *   | `1.5e3 平方米`  | 3         | 科学计数法从尾部 `3` 起匹配              |
 *   | `-5 万元`       | 50000     | 负号丢弃，负数变正                       |
 *   | `1 200 平方米`  | 200       | 空格分组同样被截成 200                   |
 *
 * 守卫三条（前后各一层，命中不了就不产出该参数）：
 *  ① 前不能紧邻 `数字 . , e E + -`  —— 拦住千分位尾巴 / 小数点后段 / 科学计数法指数 /
 *     带符号的数（预算量没有负数，带符号的一律丢弃，改造正数是不允许的错）。
 *  ② 前后都不能是「空白 + 数字」    —— 拦住 `1 200` 这类空格分组的**两段**：
 *     前有「数字+空白」说明本段是续写（`200`），后有「空白+数字」说明本段还没写完（`1`）。
 *     少了后面这一半，`长 1 200 米` 会因为「长」的单位可省略而读出 length=1。
 *  ③ 后不能紧邻 `数字 . , e E %`   —— 拦住只取到长数字前缀，也避免把百分比当数量。
 *
 * 千分位另有一步**先归一化**（见 normalizeThousands）：`1,200` 是用户明确写出的 1200，
 * 直接丢弃反而漏解析，所以先还原成 `1200` 再走守卫；还原不了（分组非法，如 `1,2000`）
 * 就会被守卫拦下，不会变成别的数字。
 */
const NUM_LEAD = '(?<![\\d.,eE+\\-])(?<!\\d\\s+)';
const NUM_TAIL = '(?![\\d.,eE%])(?!\\s+\\d)';
const NUM_SRC = NUM_LEAD + '(\\d+(?:\\.\\d+)?)' + NUM_TAIL;

/**
 * 「尺寸词」前的负向断言：`增长`/`提高`/`加宽` 这类是**增量**不是**尺寸**，不得当参数。
 * 逐维度列出，避免一刀切把「总长 / 净长 / 层高 / 最高」这些真实尺寸词也拦掉。
 *   长：增、提、加、延、变（增长 / 延长 / 加长）
 *   宽：加、拓、放、增、提、变（加宽 / 拓宽 / 放宽）
 *   高：提、增、升、抬、变（提高 / 增高 / 升高 / 抬高）
 *   厚：加、增、变（加厚 / 增厚 / 变厚）
 * 反面（**故意不拦**）：最宽 / 最高 / 较厚 / 净长 / 层高 —— 它们仍在描述同一个尺寸的取值。
 */
const DIM_LEN_GUARD = '(?<![增提加延变])';
const DIM_WID_GUARD = '(?<![加拓放增提变])';
const DIM_HGT_GUARD = '(?<![提增升抬变])';
const DIM_THK_GUARD = '(?<![加增变])';

/** 各参数的量级上限：超过就**丢弃**（不截断、不夹逼）。1e9 ㎡ / 1e12 元 足够真人写不到。 */
const MAX_SIZE = 1e9;
const MAX_MONEY = 1e12;

/**
 * 从文本里抠参数：能解析多少算多少，不猜、不补默认值。
 * 只认带单位的显式数字（面积 / 体积 / 长宽高厚 / 综合单价 / 金额），
 * 这样「算一下这个图纸」不会凭空造出 area = 0。**刻意不给 0 默认值**：
 * 0 与「没提」在预算上不是一回事。
 */
const PARAM_PATTERNS = [
  { key: 'area', re: new RegExp(NUM_SRC + '\\s*(?:平方米|平米|平方(?!米)|㎡|m2)'), max: MAX_SIZE },
  { key: 'volume', re: new RegExp(NUM_SRC + '\\s*(?:立方米|立方(?!米)|m3)'), max: MAX_SIZE },
  { key: 'unitPrice', re: new RegExp(NUM_SRC + '\\s*元\\s*(?:\\/|每)\\s*(?:平方米|平米|平方|㎡|m2)'), max: MAX_MONEY },
  { key: 'amount', re: new RegExp(NUM_SRC + '\\s*(万元|元)(?!\\s*\\/|\\s*每)'), max: MAX_MONEY },
  { key: 'length', re: new RegExp(DIM_LEN_GUARD + '长(?:度)?\\s*(?:为|是|=)?\\s*' + NUM_SRC + '\\s*(?:米|m|毫米|mm)?'), max: MAX_SIZE },
  { key: 'width', re: new RegExp(DIM_WID_GUARD + '宽(?:度)?\\s*(?:为|是|=)?\\s*' + NUM_SRC + '\\s*(?:米|m|毫米|mm)?'), max: MAX_SIZE },
  { key: 'height', re: new RegExp(DIM_HGT_GUARD + '高(?:度)?\\s*(?:为|是|=)?\\s*' + NUM_SRC + '\\s*(?:米|m|毫米|mm)?'), max: MAX_SIZE },
  { key: 'thickness', re: new RegExp(DIM_THK_GUARD + '厚度?\\s*(?:为|是|=)?\\s*' + NUM_SRC + '\\s*(?:毫米|mm|厘米|cm|米|m)?'), max: MAX_SIZE },
];

/**
 * 千分位归一化：`1,200` → `1200`、`1,234,567` → `1234567`。
 *
 * 【只认合法分组，不乱删逗号】整段必须是「1~3 位起始数 + 一个及以上 `,ddd`」且后面不接数字：
 *   · `1,200 平方米`   → 还原 1200（真千分位）
 *   · `1200,200 平方米` → **不还原**（首组 4 位，不是合法千分位）→ 随后被守卫整段拦下，不产出该参数
 *   · `1,2000`         → 不还原 → 守卫拦下
 *   · `0,500`          → 不还原（首组不允许前导 0 的多位写法）→ 守卫拦下
 * 这样「还原不了的千分位」只会变成**缺值**，不会变成另一个数。
 *
 * 注意：全角逗号 `，` 在 normalizeText 里已转成 `,`，所以「面积 1，200 平方米」
 * 与「面积 1,200 平方米」行为一致（都还原成 1200）—— 这是中文输入下的实际写法。
 *
 * @param {string} s 已归一化（全角→半角、小写）的文本
 * @returns {string} 千分位去掉逗号后的文本
 */
function normalizeThousands(s) {
  return String(s == null ? '' : s)
    .replace(/(?<![\d.,])[1-9]\d{0,2}(?:,\d{3})+(?!\d)/g, (seg) => seg.replace(/,/g, ''));
}

/**
 * 从文本里解析参数（纯字符串处理，不读盘、不联网）。
 *
 * 归一化 → 千分位还原 → 逐键用带守卫的正则匹配 → 上界校验。
 * 任一环节不满足就**不产出该键**（宁可漏解析，绝不猜、绝不截断、绝不夹逼）。
 *
 * @param {string} text 原文（内部会先归一化）
 * @returns {Object} 只含「文本里确实提到且能确定数值」的键；什么都没解析到就是 {}
 */
export function extractBudgetParams(text) {
  const params = {};
  const norm = normalizeThousands(normalizeText(text));
  if (!norm) return params;
  for (const { key, re, max } of PARAM_PATTERNS) {
    if (Object.prototype.hasOwnProperty.call(params, key)) continue;
    const m = norm.match(re);
    if (!m) continue;
    let value = Number(m[1]);
    if (!Number.isFinite(value)) continue;
    // 金额带「万元」时换算成元；其余单位一律按文本字面数字记录（不做单位换算的臆测）
    if (key === 'amount' && m[2] === '万元') value *= 10000;
    // 上界：超限丢弃。不截断成 MAX（那是造数据），也不保留 1e21 这种无意义量级
    if (value > max) continue;
    params[key] = value;
  }
  return params;
}

/**
 * 预算问题意图路由（**纯函数**：不读时钟 / 不读环境 / 不写盘 / 不联网）。
 *
 * 判定顺序（确定性，与数组顺序无关）：
 *   ① 非字符串 / 空串 / 纯空白 → null（不抛错）
 *   ② 逐技能统计命中关键词（按最小覆盖集），0 条命中 → null（**不兜底**：不是预算问题就是 null）
 *   ③ 排序四级键：budgetDomain（预算本行优先）→ 命中数 → priority → id 字典序
 *   ④ 只返回一个结果对象，不返回候选数组
 *
 * @param {string} text 用户问题原文
 * @returns {null | {
 *   skillId: string, skillName: string, matched: string[],
 *   confidence: 'high'|'low', command: string, params: Object, note: string,
 * }} 命中时返回结构化路由结果；不命中返回 null
 */
export function routeBudgetSkill(text) {
  if (typeof text !== 'string') return null;
  const raw = text.trim();
  if (!raw) return null;
  const haystack = compact(normalizeText(raw));
  if (!haystack) return null;

  const hits = [];
  for (const skill of AI_BUDGET_SKILLS) {
    // 最小覆盖集：重叠词不双计分（`单价分析` 命中就不再单算 `单价`）
    const matched = minimalCoverOf(matchedKeywordsOf(skill, haystack));
    if (matched.length > 0) hits.push({ skill, matched });
  }
  if (hits.length === 0) return null;

  hits.sort((a, b) => {
    // ① budgetDomain 是一级键：预算问题先归预算本行，
    //    句子里出现几个 dsh/插件 这类开发词也不该把造价问题抢走。
    const da = a.skill.budgetDomain === true ? 1 : 0;
    const db = b.skill.budgetDomain === true ? 1 : 0;
    if (db !== da) return db - da;
    // ② 同域内命中数多者胜（按最小覆盖集计）
    if (b.matched.length !== a.matched.length) return b.matched.length - a.matched.length;
    // ③ 仍同分取 priority 高者 ④ 再并列取 id 字典序（只为确定性）
    const pa = typeof a.skill.priority === 'number' ? a.skill.priority : 0;
    const pb = typeof b.skill.priority === 'number' ? b.skill.priority : 0;
    if (pb !== pa) return pb - pa;
    return String(a.skill.id).localeCompare(String(b.skill.id));
  });

  const winner = hits[0];
  // confidence 只看「有没有强信号词」+「结果是否预算本行」，与排序键无关。
  // 弱信号（清单 / 预算）单独出现时只能 low（F2）。
  const high = winner.skill.budgetDomain === true && hasBudgetSignal(haystack);
  return {
    skillId: winner.skill.id,
    skillName: winner.skill.name,
    matched: winner.matched.slice(),
    confidence: high ? 'high' : 'low',
    command: winner.skill.command,
    params: extractBudgetParams(raw),
    note: SKILL_ROUTE_NOTE,
  };
}
