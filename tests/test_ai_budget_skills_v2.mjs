/**
 * S1 · AI 预算员技能注册表 + 预算问题意图路由（无 LLM）契约测试
 *
 * 依据 docs/任务卡_S1_AI预算员技能注册与意图路由_20261216_v1.md §八 反例清单，
 * 逐条落断言（B 组注册表 / C 组路由 / 附带 A 组验收项）。
 *
 * 本文件锁住四件最容易走偏的事：
 *  R1 **不命中就是 null**：不是预算问题（「今天天气怎么样」）绝不兜底到某个技能 ——
 *     一旦兜底，屏上就会给出一个看起来权威、实则瞎猜的路由。
 *  R2 **只返回一个、且确定性**：命中多条技能时按「命中数 → priority → id」收敛到一条，
 *     同样的输入永远同样的输出（不返回候选数组，让调用方无从选择也就无从选错）。
 *  R3 **低优先级技能不报 high**：dsh / openopc 是开发与平台类技能，不属于预算本行，
 *     即使命中也不许把 confidence 说成 high。
 *  R4 **路由不是动作**：两条端点都只读 —— 不写 audit、不写 agentCalls
 *     （否则屏 22 的「本周调用」会被一次纯查询污染）。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  AI_BUDGET_SKILLS,
  AI_BUDGET_SKILLS_NOTE,
  BUDGET_SIGNAL_TERMS,
  SKILL_ROUTE_NOTE,
  WEAK_SIGNAL_TERMS,
  extractBudgetParams,
  routeBudgetSkill,
  skillRegistryView,
  skillView,
} from '../shared/ai_budget_skills.js';
import { IDEMPOTENCY_MAX, IDEMPOTENCY_NO_STORE_PATHS } from '../shared/engine.js';
import { mint, makeClockEngine, ROOT } from './helpers_v2.mjs';

const NOW = '2026-12-16T10:00:00.000Z';
const NOW_EXPIRES = '2099-01-01T00:00:00.000Z';
const SKILLS_PATH = '/api/v2/ai/skills';
const ROUTE_PATH = '/api/v2/ai/skills/route';
const TMP_DIRS = [];

/** 隔离引擎 + 四种角色 token（本卡两条端点都不要 projectId，故不建组上下文） */
function ready() {
  const h = makeClockEngine('ai_budget_skills_v2_', NOW, (d) => TMP_DIRS.push(d));
  const admin = mint(h.engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const ai = mint(h.engine, 'aib001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const sup = mint(h.engine, 'sup001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const owner = mint(h.engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  return { ...h, admin, ai, sup, owner };
}

function req(engine, method, p, body, token, extraHeaders = {}) {
  return engine.request({
    method, path: p, body: body || {}, query: {},
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
  });
}

const getSkills = (engine, token) => req(engine, 'GET', SKILLS_PATH, {}, token);
const postRoute = (engine, token, body) => req(engine, 'POST', ROUTE_PATH, body, token);

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

/* ==========================================================================
 * 一、纯函数层 · 注册表（A1 / A2 / B4）
 * ======================================================================== */

test('注册表 · 4 条技能，字段齐全，每条都声明 AI_BUDGET 默认启用（A1/A2/B4）', () => {
  assert.equal(AI_BUDGET_SKILLS.length, 4, '注册表必须是 4 条（造价稽核官 / 图纸算量 / dsh / openopc）');
  const ids = AI_BUDGET_SKILLS.map((s) => s.id);
  assert.deepEqual(ids, ['cost-auditor', 'drawing-takeoff-budget', 'dsh-plugin-developer', 'openopc-ai-company'],
    'id 与顺序固定，改它等于改路由结果');

  for (const s of AI_BUDGET_SKILLS) {
    // 任务卡 §3.1 要求「至少」这几个字段
    assert.equal(typeof s.id, 'string', `${s.id}.id`);
    assert.ok(s.id.length > 0);
    assert.equal(typeof s.name, 'string', `${s.id}.name`);
    assert.ok(s.name.length > 0, `${s.id}.name 不能为空`);
    assert.equal(typeof s.summary, 'string', `${s.id}.summary`);
    assert.ok(s.summary.length > 0, `${s.id}.summary 不能为空`);
    assert.ok(Array.isArray(s.keywords), `${s.id}.keywords 必须是数组`);
    assert.ok(s.keywords.length > 0, `${s.id}.keywords 不能为空数组`);
    for (const k of s.keywords) assert.equal(typeof k, 'string', `${s.id} 关键词必须都是字符串`);
    assert.equal(typeof s.priority, 'number', `${s.id}.priority 必须是数值（同分时用于分胜负）`);
    assert.equal(typeof s.command, 'string', `${s.id}.command`);
    assert.ok(s.command.length > 0, `${s.id}.command 不能为空（它是展示用调用示例）`);
    assert.equal(typeof s.note, 'string', `${s.id}.note`);
    // A2：默认启用角色显式声明，且含 AI_BUDGET
    assert.ok(Array.isArray(s.defaultForRoles), `${s.id}.defaultForRoles 必须显式声明`);
    assert.ok(s.defaultForRoles.includes('AI_BUDGET'), `${s.id} 必须对 AI_BUDGET 默认启用`);
  }
});

test('注册表 · 预算本行优先级高于开发/平台类（低优先级不进高置信）', () => {
  const byId = Object.fromEntries(AI_BUDGET_SKILLS.map((s) => [s.id, s]));
  const budget = [byId['cost-auditor'], byId['drawing-takeoff-budget']];
  const tooling = [byId['dsh-plugin-developer'], byId['openopc-ai-company']];
  for (const b of budget) {
    assert.equal(b.budgetDomain, true, `${b.id} 属于预算本行`);
    assert.equal(b.priorityLabel, '高');
    for (const t of tooling) {
      assert.ok(b.priority > t.priority, `${b.id} 的优先级必须高于 ${t.id}`);
    }
  }
  for (const t of tooling) {
    assert.equal(t.budgetDomain, false, `${t.id} 不属于预算本行（开发 / 平台类）`);
    assert.equal(t.priorityLabel, '低');
    assert.match(t.note, /非预算本行/, `${t.id}.note 必须写明「非预算本行」`);
  }
});

test('注册表 · command 只是展示串：不含本机绝对路径（路径前缀由 WorkBuddy 环境拼）', () => {
  for (const s of AI_BUDGET_SKILLS) {
    assert.ok(s.command.includes('<skills>'), `${s.id}.command 用 <skills> 占位符`);
    assert.equal(/[A-Za-z]:\\/.test(s.command), false, `${s.id}.command 不得出现 Windows 绝对路径`);
    assert.equal(s.command.includes('/Users/'), false, `${s.id}.command 不得出现 macOS 绝对路径`);
    assert.equal(s.command.includes('.workbuddy'), false, `${s.id}.command 不得写死 WorkBuddy 本机目录`);
    assert.equal(s.skillDir.includes('/'), false, `${s.id}.skillDir 只是目录名`);
    assert.equal(s.skillDir.includes('\\'), false, `${s.id}.skillDir 只是目录名`);
  }
});

test('注册表 · 泛词不入表（「钱」「价」不能当触发词，否则无关问题会被路由进预算技能）', () => {
  const all = AI_BUDGET_SKILLS.flatMap((s) => s.keywords);
  for (const vague of ['钱', '价', '费', '多少', '预算员', '工程']) {
    assert.equal(all.includes(vague), false, `「${vague}」太泛，不得直接作为触发关键词`);
  }
  // 强信号词表：造价专有词必须在（F2 把「预算」「清单」降级成弱信号，故不再要求它们在这里；
  // 但「造价 / 算量 / 图纸」这类造价专有词仍是 high 的门槛，一个都不能少）
  for (const term of ['造价', '算量', '工程量', '图纸', '单价', '核减', '审价', '结算',
    '稽核', '套额', '组价', '索赔', '分部分项', '项目特征', '计量单位']) {
    assert.ok(BUDGET_SIGNAL_TERMS.includes(term), `BUDGET_SIGNAL_TERMS 必须含「${term}」`);
  }
  // 弱信号（泛词）专门登记在 WEAK_SIGNAL_TERMS 里，不再混进强信号
  for (const weak of ['清单', '预算']) {
    assert.ok(WEAK_SIGNAL_TERMS.includes(weak), `「${weak}」应登记为弱信号词`);
    assert.equal(BUDGET_SIGNAL_TERMS.includes(weak), false,
      `「${weak}」是泛词，不得留在强信号表里（否则「搬家清单」会拿到 high）`);
  }
  assert.equal(BUDGET_SIGNAL_TERMS.filter((t) => WEAK_SIGNAL_TERMS.includes(t)).length, 0,
    '强 / 弱两个集合必须无交集，否则口径分裂');
  // 降级的是「置信门槛」，不是「命中词」：清单 / 预算 仍留在 drawing 的 keywords 里
  const drawing = AI_BUDGET_SKILLS.find((s) => s.id === 'drawing-takeoff-budget');
  for (const kw of ['清单', '预算']) {
    assert.ok(drawing.keywords.includes(kw), `「${kw}」必须仍在 keywords 里（删了「编个预算清单」就变 null）`);
  }
});

test('注册表 · skillView / skillRegistryView 返回的是副本，改它不影响模块常量', () => {
  const view = skillRegistryView();
  assert.equal(view.length, 4);
  view[0].keywords.push('__注入__');
  view[0].defaultForRoles.push('SUPPLIER');
  assert.equal(AI_BUDGET_SKILLS[0].keywords.includes('__注入__'), false, '视图必须是数组副本');
  assert.equal(AI_BUDGET_SKILLS[0].defaultForRoles.includes('SUPPLIER'), false);

  // 脏输入不炸：视图函数要能处理 null / 空对象
  const blank = skillView(null);
  assert.equal(blank.id, '');
  assert.deepEqual(blank.keywords, []);
  assert.deepEqual(blank.defaultForRoles, []);
  assert.equal(blank.priority, 0);
});

/* ==========================================================================
 * 二、纯函数层 · 路由（A3 / A4 / A5 / A6 / C1 / C2 / C3 / C5 / C6 / C7）
 * ======================================================================== */

test('C1 · «这个图纸要算一下工程量» → drawing-takeoff-budget', () => {
  const r = routeBudgetSkill('这个图纸要算一下工程量');
  assert.ok(r, '图纸 + 工程量 必须命中');
  assert.equal(r.skillId, 'drawing-takeoff-budget');
  assert.equal(r.skillName, '施工图纸审查与工程量计算及预算清单编制');
  assert.equal(r.confidence, 'high');
  assert.ok(r.matched.includes('图纸'), '命中依据要如实回传');
  assert.ok(r.matched.includes('工程量'));
  assert.equal(r.note, SKILL_ROUTE_NOTE, 'note 固定一句：本结果仅路由，不回答问题');
  assert.equal(r.note, '本结果仅路由，不回答问题');
  assert.equal(/答案|回答如下|结论是/.test(JSON.stringify(r)), false, '路由结果里不能出现自然语言答案');
  assert.ok(String(r.command).includes('takeoff.py'), 'command 是展示用调用示例');
});

test('C2 · «帮我审一下造价报价，核减多少» → cost-auditor', () => {
  const r = routeBudgetSkill('帮我审一下造价报价，核减多少');
  assert.ok(r);
  assert.equal(r.skillId, 'cost-auditor');
  assert.equal(r.skillName, '造价稽核官 CostAuditor（免费版）');
  assert.equal(r.confidence, 'high');
  assert.ok(r.matched.includes('造价'));
  assert.ok(r.matched.includes('核减'));
  assert.equal(r.note, SKILL_ROUTE_NOTE);
  assert.ok(String(r.command).includes('ca.py'));
});

test('C3 · «今天天气怎么样» → null（不瞎猜、不兜底）', () => {
  assert.equal(routeBudgetSkill('今天天气怎么样'), null);
  assert.equal(routeBudgetSkill('帮我写一首关于秋天的诗'), null);
  assert.equal(routeBudgetSkill('明天开会要带什么材料'), null, '「材料」是泛词，不该被算作预算问题');
});

test('A5 · 空文本 / 纯空白 / 非字符串 → null（纯函数层不抛错）', () => {
  const bad = ['', '   ', '\t\n', null, undefined, 0, 1, NaN, true, {}, [], () => {}, Symbol('x')];
  for (const v of bad) {
    assert.equal(routeBudgetSkill(v), null, `routeBudgetSkill(${String(typeof v)}) 必须是 null，不得抛错`);
  }
});

test('A6 · 只有低优先级技能命中时 confidence 只能是 low（不虚报 high）', () => {
  const dsh = routeBudgetSkill('帮我写个 DSH 插件，SkillsProvider 怎么用');
  assert.ok(dsh, 'dsh 技能本身是登记过的，命中是允许的');
  assert.equal(dsh.skillId, 'dsh-plugin-developer');
  assert.equal(dsh.confidence, 'low', '开发 / 平台类技能绝不许报 high');

  const opc = routeBudgetSkill('OpenOPC 的 287 个 AI 员工怎么编排');
  assert.ok(opc);
  assert.equal(opc.skillId, 'openopc-ai-company');
  assert.equal(opc.confidence, 'low');
});

test('C5 · 同时命中两个预算技能（图纸 + 造价）→ 只返回一个对象，且确定', () => {
  const text = '这份图纸的造价也帮我核一下';
  const r = routeBudgetSkill(text);
  assert.ok(r);
  assert.equal(Array.isArray(r), false, '只返回一个对象，不返回候选数组');
  assert.equal(typeof r.skillId, 'string');
  // 命中数：cost = 造价 + 核减? 无核减；drawing = 图纸
  // 同分（若都 1）则按 priority → 造价稽核官 priority 更高
  assert.equal(r.skillId, 'cost-auditor');
  // 同一输入重复调用必须得到同一结果（确定性）
  assert.deepEqual(routeBudgetSkill(text), r);
  assert.deepEqual(routeBudgetSkill(text).skillId, r.skillId);
  // 命中数更多的那个仍然赢：图纸 + 算量 + 工程量 + 清单 都命中 drawing
  const d = routeBudgetSkill('图纸算量：工程量清单怎么编');
  assert.equal(d.skillId, 'drawing-takeoff-budget', '命中数多的优先，不被 priority 硬压');
});

test('C6 · 很长的文本（约 1000 字）不报错、不 500，仍能命中', () => {
  const tail = '这个图纸要算一下工程量';
  const long = `${'请帮忙看看'.repeat(200)}${tail}${'。'.repeat(200)}`;
  assert.ok(long.length > 1000, `构造的文本应超过 1000 字，实际 ${long.length}`);
  const r = routeBudgetSkill(long);
  assert.ok(r);
  assert.equal(r.skillId, 'drawing-takeoff-budget');
  assert.equal(typeof r.confidence, 'string');
});

test('C7 · 大小写 / 全角符号不崩，仍按关键词匹配', () => {
  // 全角字母数字：ｄｓｈ / ＯｐｅｎＯＰＣ
  const dsh = routeBudgetSkill('帮我写个ｄｓｈ插件');
  assert.ok(dsh, '全角 dsh 也应命中（归一化后等价）');
  assert.equal(dsh.skillId, 'dsh-plugin-developer');

  const opc = routeBudgetSkill('ＯｐｅｎＯＰＣ　怎么部署');
  assert.ok(opc);
  assert.equal(opc.skillId, 'openopc-ai-company');

  // 大小写混写 + 无空格标准号
  const gb = routeBudgetSkill('按 gb50857 和 GB 50500 编清单');
  assert.ok(gb);
  assert.equal(gb.skillId, 'drawing-takeoff-budget');

  // 全角数字与标点：金额与面积解析要照样工作
  const full = routeBudgetSkill('造价核减：合同价１２０万元，面积 ３２０ 平方米，全角标点，能算吗');
  assert.ok(full);
  assert.equal(full.skillId, 'cost-auditor');
  assert.equal(full.params.area, 320);
  assert.equal(full.params.amount, 1200000, '万元换算成元');
});

/* ==========================================================================
 * 三、纯函数层 · params 解析与副作用约束（A7）
 * ======================================================================== */

test('params · 只解析文本里确实提到的数字，没提到就不给 0 默认值', () => {
  assert.deepEqual(extractBudgetParams('这个图纸要算一下工程量'), {}, '没提数字就是空对象，不许造 0');
  assert.deepEqual(extractBudgetParams(''), {});
  assert.deepEqual(extractBudgetParams(null), {});

  assert.equal(extractBudgetParams('面积 320 平方米').area, 320);
  assert.equal(extractBudgetParams('120平米，层高3米').area, 120);
  assert.equal(extractBudgetParams('长 120 米，宽 8 米，高 1.8 米').length, 120);
  assert.equal(extractBudgetParams('长 120 米，宽 8 米，高 1.8 米').width, 8);
  assert.equal(extractBudgetParams('长 120 米，宽 8 米，高 1.8 米').height, 1.8);
  assert.equal(extractBudgetParams('单价 900 元/㎡ 的综合单价').unitPrice, 900);
  assert.equal(extractBudgetParams('造价 98000 元').amount, 98000);
  assert.equal(extractBudgetParams('造价 12.5 万元').amount, 125000);

  // 路由结果里的 params 与独立调用同源（不是两套解析）
  const r = routeBudgetSkill('这个图纸 面积 320 平方米');
  assert.equal(r.params.area, 320);
  assert.deepEqual(r.params, extractBudgetParams('这个图纸 面积 320 平方米'));
});

/* --------------------------------------------------------------------------
 * F1 · 数字守卫：宁可漏解析，绝不静默产出错误数值
 *
 * QA 复验抓到的 5 类「错值」（错值比缺值危险得多：缺值调用方会去追问，错值会被当真）。
 * 每条用例的判据是同一个：**要么该键不存在，要么等于正确数值，绝不允许第三个答案**。
 * ------------------------------------------------------------------------ */

test('F1 · 千分位：`1,200 平方米` 读成 1200（不是被截断的 200）', () => {
  assert.equal(extractBudgetParams('面积 1,200 平方米').area, 1200, '千分位先归一化，1200 不得读成 200');
  assert.equal(extractBudgetParams('面积 1,234,567 平方米').area, 1234567, '多段千分位');
  assert.equal(extractBudgetParams('面积 12,345.6 平方米').area, 12345.6, '千分位 + 小数');
  assert.equal(extractBudgetParams('造价 12,345 元').amount, 12345);
  // 全角逗号（中文输入常态）：归一化后与半角一致
  assert.equal(extractBudgetParams('面积 1，200 平方米').area, 1200);

  // 还原不了的「千分位」一律只缺值，绝不变出别的数
  assert.equal('area' in extractBudgetParams('面积 1,2000 平方米'), false, '分组非法 → 缺值');
  assert.equal('area' in extractBudgetParams('面积 1200,200 平方米'), false, '首组 4 位不是千分位 → 缺值');
  assert.equal('area' in extractBudgetParams('面积 0,500 平方米'), false, '前导 0 分组 → 缺值');
});

test('F1 · 科学计数法：`1.5e3 平方米` 不得解析成 3（要么丢弃，要么正确）', () => {
  const p = extractBudgetParams('面积 1.5e3 平方米');
  assert.equal('area' in p, false, '科学计数法整段丢弃，绝不能从尾部 3 起匹配');
  assert.equal(extractBudgetParams('面积 1.5E3 平方米').area, undefined, '大写 E 同样丢弃');
  assert.equal(extractBudgetParams('造价 2e4 元').amount, undefined);
});

test('F1 · 负号：`造价 -5 万元` 不得变成 +50000（负数一律丢弃，绝不改造正数）', () => {
  const p = extractBudgetParams('造价 -5 万元');
  assert.equal('amount' in p, false, '带负号的金额丢弃，不得丢符号后当正数');
  assert.equal(extractBudgetParams('面积 -320 平方米').area, undefined);
  assert.equal(extractBudgetParams('长 -12 米').length, undefined);
  assert.equal(extractBudgetParams('造价 ＋5 万元').amount, undefined, '全角正号同样丢弃');
});

test('F1 · 上界：20 位天文数字丢弃（不截断成上限、不产出 1e21）', () => {
  const p = extractBudgetParams('面积 999999999999999999999 平方米');
  assert.equal('area' in p, false, '超 1e9 ㎡ 的尺寸丢弃');
  assert.equal(extractBudgetParams('长 1234567890123 米').length, undefined);
  assert.equal(extractBudgetParams('造价 99999999999999999999 元').amount, undefined);
  // 边界内仍照常解析（上界不是把正常值也砍掉）
  assert.equal(extractBudgetParams('面积 999999999 平方米').area, 999999999);
});

test('F1 · 复合动词：`增长 5 米` / `提高 10 米` / `加宽 5 米` 是增量，不是尺寸', () => {
  assert.equal('length' in extractBudgetParams('增长 5 米'), false, '「增长」是增量，不得当长度');
  assert.equal('height' in extractBudgetParams('提高 10 米'), false, '「提高」是增量，不得当高度');
  assert.equal('width' in extractBudgetParams('加宽 5 米'), false, '「加宽」是增量，不得当宽度');
  assert.equal('width' in extractBudgetParams('拓宽 5 米'), false);
  assert.equal('height' in extractBudgetParams('抬高 10 米'), false);
  assert.equal('thickness' in extractBudgetParams('加厚 5mm'), false);
  assert.equal('length' in extractBudgetParams('延长 12 米'), false);
  // 真实的尺寸词照样解析（守卫只拦「增量动词」，不拦「尺寸本身」）
  assert.equal(extractBudgetParams('总长 120 米').length, 120, '总长仍是长度');
  assert.equal(extractBudgetParams('层高 3 米').height, 3, '层高仍是高度');
  assert.equal(extractBudgetParams('最高 3 米').height, 3, '最高仍在描述同一尺寸的取值');
  assert.equal(extractBudgetParams('厚度 5mm').thickness, 5);
});

test('F1 · 空格分组：`1 200 平方米` 不得被截成 200', () => {
  assert.equal('area' in extractBudgetParams('面积 1 200 平方米'), false);
  assert.equal('length' in extractBudgetParams('长 1 200 米'), false);
});

test('F1 · 正常解析不受影响（回归锁）', () => {
  assert.deepEqual(extractBudgetParams('面积 320 平方米'), { area: 320 });
  assert.deepEqual(extractBudgetParams('120平米，层高3米'), { area: 120, height: 3 });
  assert.deepEqual(extractBudgetParams('长 120 米，宽 8 米，高 1.8 米'), { length: 120, width: 8, height: 1.8 });
  assert.deepEqual(extractBudgetParams('造价核减：合同价120万元 面积320平方米'),
    { area: 320, amount: 1200000 }, '万元换算仍生效');
  assert.deepEqual(extractBudgetParams('单价 900 元/㎡ 的综合单价'), { unitPrice: 900 });
  assert.deepEqual(extractBudgetParams('造价 98000 元'), { amount: 98000 });
  assert.deepEqual(extractBudgetParams('造价 12.5 万元'), { amount: 125000 });
  assert.deepEqual(extractBudgetParams('这个图纸要算一下工程量'), {});
  // 路由链路端到端也照旧（params 解析改了，路由结果不能跟着歪）
  const r = routeBudgetSkill('造价核减：合同价120万元 面积320平方米');
  assert.equal(r.skillId, 'cost-auditor');
  assert.deepEqual(r.params, { area: 320, amount: 1200000 });
});

/* --------------------------------------------------------------------------
 * F2 · 泛词降级：`清单` / `预算` 能让技能上桌，但拿不到 high
 *
 * 「搬家清单」「时间预算」不是造价问题。旧实现把它们当强信号 → confidence 虚报 high，
 * 等于让 AI 预算员对着一份搬家清单摆出权威姿态。这里锁住新的置信门槛。
 * ------------------------------------------------------------------------ */

test('F2 · 泛词单独命中：仍路由到 drawing，但 confidence 只能是 low', () => {
  const vagueTexts = [
    '帮我列个搬家清单', '待办清单模板', '会议纪要清单', '任务清单', '发货清单',
    '采购清单整理一下', '时间预算怎么排', '我的时间预算不够',
  ];
  for (const text of vagueTexts) {
    const r = routeBudgetSkill(text);
    assert.ok(r, `「${text}」仍应路由到算量技能（不丢真命中）`);
    assert.equal(r.skillId, 'drawing-takeoff-budget', `「${text}」的归属`);
    assert.equal(r.confidence, 'low', `「${text}」只含泛词，不得报 high`);
    assert.ok(r.matched.length > 0);
  }
});

test('F2 · 强信号词命中：图纸 / 造价 这类造价专有词仍是 high（门槛没有被抬高跑偏）', () => {
  const high = [
    ['这个图纸要算一下工程量', 'drawing-takeoff-budget'],
    ['帮我审一下造价报价，核减多少', 'cost-auditor'],
    ['按 GB 50857 编清单', 'drawing-takeoff-budget'],
    ['按 gb 50500 做清单', 'drawing-takeoff-budget'],
    ['工程量清单怎么编', 'drawing-takeoff-budget'],
    ['这份报价帮我做个单价分析', 'cost-auditor'],
  ];
  for (const [text, id] of high) {
    const r = routeBudgetSkill(text);
    assert.ok(r, `「${text}」必须命中`);
    assert.equal(r.skillId, id, `「${text}」归属`);
    assert.equal(r.confidence, 'high', `「${text}」含强信号词，应为 high`);
  }
  assert.equal(routeBudgetSkill('今天天气怎么样'), null, '不命中仍是 null，不受 F2 影响');
});

test('F2 · 强 / 弱信号分工：GB 规范号补进强信号，清单・预算只在弱信号', () => {
  // GB 50857 / GB 50500 是造价专有规范号，单独出现也该给 high
  assert.ok(BUDGET_SIGNAL_TERMS.includes('GB 50857'));
  assert.ok(BUDGET_SIGNAL_TERMS.includes('GB 50500'));
  const onlyGb = routeBudgetSkill('GB 50857');
  assert.ok(onlyGb, 'GB 规范号单独出现也要能路由到算量技能');
  assert.equal(onlyGb.skillId, 'drawing-takeoff-budget');
  assert.equal(onlyGb.confidence, 'high', '规范号是造价专有强信号');
  // 弱信号词单独出现 → low（强信号表里没有它，命中词里仍有它）
  const onlyBudget = routeBudgetSkill('预算');
  assert.ok(onlyBudget);
  assert.equal(onlyBudget.confidence, 'low');
  assert.deepEqual(onlyBudget.matched, ['预算']);
});

/* --------------------------------------------------------------------------
 * F3 · 排序：budgetDomain 一级键 + 重叠词最小覆盖集
 *
 * 旧实现「命中数多的先胜」，于是句子里出现 2 个开发类词就能把造价问题抢走；
 * 且 `单价`+`单价分析` 双计分，让同一个意思换个措辞就翻盘。
 * ------------------------------------------------------------------------ */

test('F3 · 预算问题不被开发类词抢走（dsh 2 个词压不死「造价」）', () => {
  const a = routeBudgetSkill('用 dsh 插件帮我生成造价清单');
  assert.ok(a, '这句话有造价，必须命中');
  const aSkill = AI_BUDGET_SKILLS.find((s) => s.id === a.skillId);
  assert.equal(aSkill.budgetDomain, true, '预算问题必须落到预算本行，不得落到 dsh');
  assert.notEqual(a.skillId, 'dsh-plugin-developer');
  assert.equal(a.skillId, 'cost-auditor', 'cost(造价) 与 drawing(清单) 各 1 命中 → 并列取 priority 10>9');
  assert.equal(a.confidence, 'high');

  const b = routeBudgetSkill('dsh 插件 cordis defineTool 预算怎么算');
  assert.ok(b);
  const bSkill = AI_BUDGET_SKILLS.find((s) => s.id === b.skillId);
  assert.equal(bSkill.budgetDomain, true, 'dsh 4 个词也不许抢走「预算」这个词的问题');
  assert.equal(b.skillId, 'drawing-takeoff-budget');
  assert.equal(b.confidence, 'low', '「预算」是弱信号 → low（与 F2 同一条门槛）');
});

test('F3 · 预算域 0 命中时，开发类技能照旧能路由（规则没有把 dsh 封死）', () => {
  const dsh = routeBudgetSkill('帮我写个 dsh 插件');
  assert.ok(dsh);
  assert.equal(dsh.skillId, 'dsh-plugin-developer');
  assert.equal(dsh.confidence, 'low');

  const opc = routeBudgetSkill('OpenOPC 的 287 个 AI 员工怎么编排');
  assert.ok(opc);
  assert.equal(opc.skillId, 'openopc-ai-company');
  assert.equal(opc.confidence, 'low');
});

test('F3 · 重叠关键词按最小覆盖集计分：`单价分析` 不再单算 `单价`，措辞不再翻盘', () => {
  // 修前：「单价 图纸 清单」→ drawing（2 vs 1）；「单价分析 图纸清单」→ cost（2=2 并列取 priority）→ 翻盘
  const a = routeBudgetSkill('单价 图纸 清单');
  const b = routeBudgetSkill('单价分析 图纸清单');
  assert.ok(a && b);
  assert.equal(a.skillId, 'drawing-takeoff-budget', '图纸+清单 = 2 命中，胜过 单价 1 命中');
  assert.equal(b.skillId, a.skillId, '同一个意思换个措辞，结果必须一致（不得翻盘）');
  assert.equal(b.confidence, a.confidence, '置信也一致');
  assert.equal(a.confidence, 'high', '两者都含强信号词');
  // 「单价分析」命中后，cost 侧只记 1 个信号（不是 单价 + 单价分析 两个）
  const costHit = routeBudgetSkill('帮我做单价分析');
  assert.equal(costHit.skillId, 'cost-auditor');
  assert.deepEqual(costHit.matched, ['单价分析'], '被更长命中词覆盖的短词不再重复列出');

  // 同理：`清单编制` 命中则不再单算 `清单`
  const c = routeBudgetSkill('清单编制怎么套定额');
  assert.equal(c.skillId, 'drawing-takeoff-budget');
  assert.deepEqual(c.matched, ['清单编制'], '清单 被 清单编制 覆盖，不重复计分');
});

test('F3 · 两键都不冲突时优先级顺序不变：命中数仍能分出高下（同域内）', () => {
  // 同域内：命中数多者胜 —— 这条旧规则没有被 budgetDomain 一级键顶掉
  const many = routeBudgetSkill('图纸算量 工程量 清单 分部分项');
  assert.equal(many.skillId, 'drawing-takeoff-budget');
  assert.ok(many.matched.length >= 4, `同域内仍按命中数取胜，实际 matched=${JSON.stringify(many.matched)}`);
  // 同域同分：仍按 priority（造价 10 > 算量 9）
  const tie = routeBudgetSkill('这份图纸的造价也帮我核一下');
  assert.equal(tie.skillId, 'cost-auditor', '同域同分取 priority 高者，与 F3 之前一致');
});

test('A7 · 路由纯函数无副作用：不改注册表、结果与调用次数无关', () => {
  const snap = JSON.stringify(AI_BUDGET_SKILLS);
  routeBudgetSkill('图纸算量 工程量清单');
  routeBudgetSkill('造价核减 审价');
  routeBudgetSkill('今天天气怎么样');
  assert.equal(JSON.stringify(AI_BUDGET_SKILLS), snap, '注册表常量不得被路由改动（含 keywords 追加）');
  // 纯函数：同样输入反复调用，结果逐字段一致（不读时钟、不累积状态）
  const a = routeBudgetSkill('图纸算量');
  const b = routeBudgetSkill('图纸算量');
  assert.deepEqual(a, b, '同样的输入必须得到同样的输出（纯函数）');
  assert.deepEqual(Object.keys(a).sort(),
    ['command', 'confidence', 'matched', 'note', 'params', 'skillId', 'skillName'],
    '结果字段集合固定，便于前端与外部编排器对齐');
  // 结果里不许出现任何时间字段（一旦读时钟就会漂）
  assert.equal(/at$|time|date|timestamp/i.test(Object.keys(a).join(',')), false, '路由结果不得带时间字段');
});

test('注册表 note 说明「无 LLM」（调用方拿它就知道这不是答案）', () => {
  assert.match(AI_BUDGET_SKILLS_NOTE, /无 LLM/);
  assert.match(AI_BUDGET_SKILLS_NOTE, /不执行/);
  assert.equal(SKILL_ROUTE_NOTE, '本结果仅路由，不回答问题');
});

/* ==========================================================================
 * 四、端点层 · GET /api/v2/ai/skills（B1 / B2 / B3 / B4 / B5）
 * ======================================================================== */

test('B1 · ADMIN 调 GET /api/v2/ai/skills → 200，4 条技能', () => {
  const { engine, admin } = ready();
  const r = getSkills(engine, admin.token);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const d = r.body.data;
  assert.equal(d.items.length, 4);
  assert.equal(d.total, 4, 'total 必须与 items.length 一致');
  assert.match(d.note, /无 LLM/);
  assert.match(d.note, /不执行/);
});

test('B2 · AI_BUDGET 调 → 200，且能读到 AI_BUDGET 默认启用标记', () => {
  const { engine, ai } = ready();
  const r = getSkills(engine, ai.token);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  for (const it of r.body.data.items) {
    assert.ok(it.defaultForRoles.includes('AI_BUDGET'), `${it.id} 必须声明 AI_BUDGET 默认启用`);
  }
});

test('B3 · SUPPLIER（非 AGENT_ROSTER_ROLES）→ 403 PERMISSION_DENIED', () => {
  const { engine, sup } = ready();
  const r = getSkills(engine, sup.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'PERMISSION_DENIED');

  // 同一个角色调路由端点同样 403（两条端点是同一道门）
  const r2 = postRoute(engine, sup.token, { text: '图纸算量' });
  assert.equal(r2.status, 403);
  assert.equal(r2.body.errCode, 'PERMISSION_DENIED');
});

test('B4 · 端点返回的每条都有 id/name/summary/keywords/priority/command/note', () => {
  const { engine, admin } = ready();
  const items = getSkills(engine, admin.token).body.data.items;
  for (const it of items) {
    for (const k of ['id', 'name', 'summary', 'keywords', 'priority', 'command', 'note']) {
      assert.ok(Object.prototype.hasOwnProperty.call(it, k), `${it.id} 缺字段 ${k}`);
    }
    assert.ok(Array.isArray(it.keywords) && it.keywords.length > 0);
    assert.equal(typeof it.priority, 'number');
  }
  // 端点返回的 should 与模块常量同源（不是端点里另抄一份）
  assert.deepEqual(items.map((x) => x.id), AI_BUDGET_SKILLS.map((x) => x.id));
});

test('B5 · 未登录调两条端点都 401 AUTH_REQUIRED', () => {
  const { engine } = ready();
  const r = getSkills(engine, null);
  assert.equal(r.status, 401);
  assert.equal(r.body.errCode, 'AUTH_REQUIRED');
  const r2 = postRoute(engine, null, { text: '图纸算量' });
  assert.equal(r2.status, 401);
  assert.equal(r2.body.errCode, 'AUTH_REQUIRED');
});

/* ==========================================================================
 * 五、端点层 · POST /api/v2/ai/skills/route（C1-C7 的端点形态 + 不写流水）
 * ======================================================================== */

test('C1/C2 端点 · 图纸算量 → drawing-takeoff-budget；造价核减 → cost-auditor（AI_BUDGET 可调）', () => {
  const { engine, ai } = ready();
  const a = postRoute(engine, ai.token, { text: '这个图纸要算一下工程量' });
  assert.equal(a.status, 200, JSON.stringify(a.body).slice(0, 200));
  assert.equal(a.body.data.routed.skillId, 'drawing-takeoff-budget');
  assert.equal(a.body.data.routed.note, SKILL_ROUTE_NOTE);

  const b = postRoute(engine, ai.token, { text: '帮我审一下造价报价，核减多少' });
  assert.equal(b.status, 200);
  assert.equal(b.body.data.routed.skillId, 'cost-auditor');
});

test('C3 端点 · 天气问题 → 200 且 routed 为 null（不是 404、不是兜底技能）', () => {
  const { engine, admin } = ready();
  const r = postRoute(engine, admin.token, { text: '今天天气怎么样' });
  assert.equal(r.status, 200, 'null 是合法结果，用 200 表达「已判定：不是预算问题」');
  assert.equal(r.body.data.routed, null);
  assert.deepEqual(Object.keys(r.body.data), ['routed'], '响应只有 routed 一个键，不给答案字段留位置');
});

test('C4 端点 · 空串 / 纯空白 / 数字 / null / 缺省 → 400 INVALID_PARAM（不得 500）', () => {
  const { engine, admin } = ready();
  const cases = [
    { text: '' }, { text: '   ' }, { text: 0 }, { text: 123 }, { text: null },
    { text: true }, { text: {} }, { text: [] }, {},
  ];
  for (const body of cases) {
    const r = postRoute(engine, admin.token, body);
    assert.equal(r.status, 400, `body=${JSON.stringify(body)} 应 400，实际 ${r.status}`);
    assert.equal(r.body.errCode, 'INVALID_PARAM');
  }
  // 缺 body 也不 500
  const noBody = engine.request({
    method: 'POST', path: ROUTE_PATH, body: undefined, query: {},
    headers: { authorization: `Bearer ${admin.token}` },
  });
  assert.equal(noBody.status, 400);
  assert.equal(noBody.body.errCode, 'INVALID_PARAM');
});

test('C5/C6/C7 端点 · 同时命中只给一条、1000 字不 500、全角大小写照常路由', () => {
  const { engine, owner } = ready();
  const multi = postRoute(engine, owner.token, { text: '这份图纸的造价也帮我核一下' });
  assert.equal(multi.status, 200);
  assert.equal(Array.isArray(multi.body.data.routed), false);
  assert.equal(multi.body.data.routed.skillId, 'cost-auditor');

  const long = `${'麻烦看一下'.repeat(200)}图纸算量${'。'.repeat(100)}`;
  const longRes = postRoute(engine, owner.token, { text: long });
  assert.equal(longRes.status, 200, '长文本不得 500');
  assert.equal(longRes.body.data.routed.skillId, 'drawing-takeoff-budget');

  const full = postRoute(engine, owner.token, { text: 'ｄｓｈ 插件怎么写' });
  assert.equal(full.status, 200);
  assert.equal(full.body.data.routed.skillId, 'dsh-plugin-developer');
  assert.equal(full.body.data.routed.confidence, 'low');
});

test('R4 · 两条端点都不写 audit、不写 agentCalls（路由不是「一次 AI 动作」）', () => {
  const { engine, admin, ai } = ready();
  const auditBefore = engine.d.audit.length;
  const callsBefore = engine.d.agentCalls.length;

  getSkills(engine, admin.token);
  getSkills(engine, ai.token);
  postRoute(engine, ai.token, { text: '这个图纸要算一下工程量' });
  postRoute(engine, ai.token, { text: '今天天气怎么样' });
  postRoute(engine, ai.token, {});                       // 400 分支同样不能写
  postRoute(engine, ai.token, { text: '' });

  assert.equal(engine.d.audit.length, auditBefore, '只读端点不得写审计流水');
  assert.equal(engine.d.agentCalls.length, callsBefore, '路由不得挤占屏 22 的调用次数');
  assert.equal(engine.d.agentCalls.length, 0, 'agentCalls 一条都不许有（seed 为空，路由不该生出记录）');
  // seed 只有一条 SYSTEM_INIT，两条端点不许再造出任何动作名
  assert.deepEqual(engine.d.audit.map((x) => x.action), ['SYSTEM_INIT']);
});

test('端点与纯函数同源：路由结果逐字段等于 routeBudgetSkill 的返回值', () => {
  const { engine, admin } = ready();
  for (const text of ['这个图纸要算一下工程量', '帮我审一下造价报价，核减多少', '今天天气怎么样']) {
    const r = postRoute(engine, admin.token, { text });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.routed, routeBudgetSkill(text), `端点结果必须就是纯函数的返回值：${text}`);
  }
});

/* ==========================================================================
 * 六、F4 · 幂等缓存容量治理（引擎层，与路由端点共用同一条幂等通道）
 *
 * 三段代码共同决定一件事：**幂等 Map 不能无限长，但重放语义不能变**。
 *  · F4-a 容量上限 IDEMPOTENCY_MAX（FIFO 淘汰最早插入的键）
 *  · F4-b 录制开关 IDEMPOTENCY_NO_STORE_PATHS（路由端点不参与幂等）
 * 两条都只影响「录不录 / 存几条」，**不改**命中判定顺序、不改 clone 深拷贝、
 * 不加 TTL、不动 reset/clear。
 * ======================================================================== */

/** 业务写端点（v1 资料创建）：只有 status < 400 的写请求才进幂等 Map */
function createMaterial(engine, token, name, key) {
  return req(engine, 'POST', '/api/materials',
    {
      projectId: 'prj-001', name, spec: '600×600', unit: '㎡', qty: 1,
      unitPrice: 100, supplier: '幂等缓存测试', status: '待下单',
    },
    token, key ? { 'idempotency-key': key } : {});
}

test('F4-A1 · 路由端点不参与幂等：同键连调两次都没有 idempotencyReplay，Map 大小仍为 0', () => {
  const { engine, ai } = ready();
  const key = 'route-idem-1';
  const body = { text: '这个图纸要算一下工程量' };
  const first = postRoute(engine, ai.token, body);
  const again = req(engine, 'POST', ROUTE_PATH, body, ai.token, { 'idempotency-key': key });
  const replay = req(engine, 'POST', ROUTE_PATH, body, ai.token, { 'idempotency-key': key });

  for (const [label, r] of [['首次', first], ['带键首次', again], ['带键第二次', replay]]) {
    assert.equal(r.status, 200, `${label} 应 200：${JSON.stringify(r.body).slice(0, 160)}`);
    assert.equal('idempotencyReplay' in r.body, false, `${label}响应体不得多出 idempotencyReplay`);
  }
  // 响应体逐字段一致（确定性纯函数 → 不缓存也不会给出不同结果）
  assert.deepEqual(again.body.data, first.body.data);
  assert.deepEqual(replay.body.data, first.body.data);
  assert.deepEqual(Object.keys(replay.body).sort(), ['data', 'ok', 'traceId'],
    '排除录制只影响「录不录」，响应体键集合必须与普通请求一模一样');
  // 关键：一个字都没写进 Map（无收益的缓存条目不该去挤真正要重放的写请求）
  assert.equal(engine.idempotency.size, 0, 'IDEMPOTENCY_NO_STORE_PATHS 命中的路径不得写入幂等 Map');
  // 400 分支同样不进 Map（status >= 400 本来就不缓存，此处锁住「排除后也不缓存」）
  postRoute(engine, ai.token, { text: '' });
  assert.equal(engine.idempotency.size, 0);
});

test('F4-A2 · 其它写端点的重放语义不变（排除只针对路由端点，不是把幂等关掉）', () => {
  const { engine, admin } = ready();
  const key = 'material-idem-1';
  const a = createMaterial(engine, admin.token, '幂等重放探针', key);
  assert.equal(a.status, 200, JSON.stringify(a.body).slice(0, 200));
  assert.equal(engine.idempotency.size, 1, '正常写端点仍进幂等 Map');
  assert.equal('idempotencyReplay' in a.body, false, '首次不标 idempotencyReplay');

  const b = createMaterial(engine, admin.token, '重放不该再建一条', key);
  assert.equal(b.status, 200);
  assert.equal(b.body.idempotencyReplay, true, '同键重放语义必须保持不变');
  assert.equal(engine.d.materials.filter((x) => x.name === '重放不该再建一条').length, 0,
    '重放是回放，不是又写了一次');
});

test('F4-A3 · 容量上限：灌满 IDEMPOTENCY_MAX + 50 个键后 size === IDEMPOTENCY_MAX，最早 50 个被淘汰、最新键仍可重放', () => {
  const { engine, admin } = ready();
  const MAX = IDEMPOTENCY_MAX;
  const total = MAX + 50;
  const keys = [];
  for (let i = 0; i < total; i += 1) {
    const key = `evict-${i}`;
    keys.push(key);
    const r = createMaterial(engine, admin.token, `幂等上限探针 ${i}`, key);
    assert.equal(r.status, 200, `第 ${i} 次写应成功：${JSON.stringify(r.body).slice(0, 160)}`);
  }

  assert.equal(engine.idempotency.size, MAX, `灌 ${total} 个键后 Map 必须停在上限 ${MAX}（单调增长已堵住）`);
  // FIFO：最先插入的 50 个被淘汰，第 51 个仍在（边界不多淘汰一个）
  for (let i = 0; i < 50; i += 1) {
    assert.equal(engine.idempotency.has(keys[i]), false, `${keys[i]} 是最早插入的键，应已被 FIFO 淘汰`);
  }
  assert.equal(engine.idempotency.has(keys[50]), true, '只淘汰到上限为止，第 51 个键不该被连坐');
  assert.equal(engine.idempotency.has(keys[total - 1]), true, '最新的键必须在');

  // 最新键仍可重放（走真实短路，而不是只剩 map 里一个死键）
  const replay = createMaterial(engine, admin.token, '最新键重放不落库', keys[total - 1]);
  assert.equal(replay.body.idempotencyReplay, true, '未淘汰的键重放行为必须与改前一致');
  assert.equal(engine.d.materials.filter((x) => x.name === '最新键重放不落库').length, 0);
  assert.equal(engine.idempotency.size, MAX, '重放不改 Map 大小');

  // 被淘汰的**最早键**回到普通请求语义（重新执行并重新入队，重新顶掉一个最老的键）
  const reRun = createMaterial(engine, admin.token, '淘汰后重跑会真写', keys[0]);
  assert.equal(reRun.status, 200);
  assert.equal('idempotencyReplay' in reRun.body, false, '已淘汰的键不再算「已有记录」，不得误标重放');
  assert.equal(engine.d.materials.filter((x) => x.name === '淘汰后重跑会真写').length, 1, '淘汰后重跑是真执行');
  assert.equal(engine.idempotency.size, MAX, '重新入队仍守住上限');
});

test('F4-A4 · 两个治理常量都是具名导出（不散落魔法数字），且取值在约定区间内', () => {
  assert.equal(typeof IDEMPOTENCY_MAX, 'number', 'IDEMPOTENCY_MAX 必须是具名数值常量');
  assert.ok(Number.isInteger(IDEMPOTENCY_MAX) && IDEMPOTENCY_MAX > 0, '须为正整数');
  assert.ok(IDEMPOTENCY_MAX < 1000, '上限本身不得成为新的内存面（必须 < 1000）');
  assert.deepEqual(IDEMPOTENCY_NO_STORE_PATHS, ['/api/v2/ai/skills/route', '/api/v2/ai/doc/ask'],
    '录制开关只排除「路由 + 问答」两条（确定性纯函数 + 不写流水 → 缓存无收益）');

  // 源码里不得再出现「绕过常量」的字面量上限：淘汰分支必须引用 IDEMPOTENCY_MAX
  const src = fs.readFileSync(path.join(ROOT, 'shared', 'engine.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(src.includes('this.idempotency.size >= IDEMPOTENCY_MAX'), '淘汰分支必须以上限常量为判据');
  assert.equal(/this\.idempotency\.size\s*>=?\s*\d+/.test(src), false, '不得用魔法数字当上限');
});

/* ==========================================================================
 * 七、F5 · 副作用检查器覆盖 shared/（--shared 增量模式）
 *
 * 这两条锁的是**检查器本身**：默认模式输出不变（B5）＋ `--shared` 真的扫到了
 * shared/ 并且把 ai_budget_skills.js 判成只读库模块（B1/B2）。
 * 反向验证（白名单外命中 → 退出码 1）由 QA 用探针目录做，见任务卡 B4。
 * ======================================================================== */

const SIDE_EFFECT_CHECKER = path.join(ROOT, 'scripts', 'check_script_sideeffects_20261210.mjs');

/** 跑副作用检查器（子进程），返回 { code, out } */
function runSideEffectChecker(args = []) {
  const r = spawnSync(process.execPath, [SIDE_EFFECT_CHECKER, ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000,
  });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

test('F5-B1/B2 · --shared 扫 shared/ 顶层库模块：退出码 0，ai_budget_skills.js 判 clean，报数可自证', () => {
  const { code, out } = runSideEffectChecker(['--shared']);
  assert.equal(code, 0, `--shared 应退出码 0（全部 clean 或白名单内），实际 ${code}\n${out.slice(0, 800)}`);
  assert.equal(/\n\s*✗/.test(out), false, `--shared 输出不得有 fail 项：\n${out.slice(0, 800)}`);
  assert.match(out, /✓\s+ai_budget_skills\.js\s+只读库模块（无写副作用）/,
    'ai_budget_skills.js 必须被判为 clean（这正是 F5 要证明的事）');

  // 报数自证：扫描数必须等于 shared/ 顶层 .js/.mjs 实际文件数（少扫了谁要看得见）
  const sharedFiles = fs.readdirSync(path.join(ROOT, 'shared'))
    .filter((n) => /\.(?:mjs|js)$/i.test(n) && !/_offline|_simulate/i.test(n));
  const m = out.match(
    /\[sideeffect-shared\] 汇总 扫描 (\d+) 个 \/ 有副作用 (\d+) 个 \/ 白名单 (\d+) 个 \/ 白名单外 (\d+) 个 \/ 只读 (\d+) 个/);
  assert.ok(m, `--shared 汇总行必须可解析（扫描数/有副作用数/白名单数三数可见）：\n${out.slice(-400)}`);
  const [, scanned, sideEffects, allowlisted, violations, clean] = m.map(Number);
  assert.equal(scanned, sharedFiles.length, '扫描数必须等于 shared/ 顶层文件数（不许静默少扫）');
  assert.equal(violations, 0, '白名单外命中必须为 0，否则退出码就不会是 0');
  assert.equal(allowlisted, sideEffects, '当前每个有副作用的库模块都在白名单内（allowlisted 不计 fail）');
  assert.equal(clean + sideEffects, scanned, '只读 + 有副作用 = 扫描数，报数必须自洽');
  assert.ok(allowlisted >= 7, `实测 7 个有副作用的既有库模块（engine/flow/store/cloud_store/budget_window/exit_alert/group_count_guard），实际 ${allowlisted}`);
  // P2-1：group_count_guard.js 有真实落盘（writeBaseline 的 fs.writeFileSync 第 178 行，路径经变量中转），
  // 旧的 fileWrite 判据认不出它 → 曾被报「只读库模块」。--shared 注入 fs 写判据后必须如实报 allowlisted。
  assert.match(out, /⚑\s+group_count_guard\.js\s+有写副作用，已登记白名单/,
    'group_count_guard.js 有 fs 落盘，必须如实报 allowlisted（不是 ✓ 只读）');
  assert.equal(out.includes('[sideeffect] 脚本'), false, '--shared 自成一段，不复用默认汇总行前缀');
});

/* ==========================================================================
 * 七点五、受控诊断端点 GET /api/admin/diagnostics（F4 观测口）
 *
 * `engine.idempotency.size` 原本只存在于进程内存，没有任何端点能读到 ——
 * 运维无法确认 F4 的上限与录制排除在「活进程」上真的生效。本端点只读、仅 ADMIN。
 * ======================================================================== */

test('F4-D1 · GET /api/admin/diagnostics：ADMIN 可读，返回 idempotency.{size,max,noStorePaths}', () => {
  const { engine, admin } = ready();
  // 空 Map
  const r0 = req(engine, 'GET', '/api/admin/diagnostics', {}, admin.token);
  assert.equal(r0.status, 200, JSON.stringify(r0.body).slice(0, 200));
  assert.equal(r0.body.data.idempotency.size, 0, '初始 size 应为 0');
  assert.equal(r0.body.data.idempotency.max, IDEMPOTENCY_MAX);
  assert.deepEqual(r0.body.data.idempotency.noStorePaths, IDEMPOTENCY_NO_STORE_PATHS);

  // route 端点不录制 → size 仍 0
  postRoute(engine, admin.token, { text: '图纸算量' });
  const r1 = req(engine, 'GET', '/api/admin/diagnostics', {}, admin.token);
  assert.equal(r1.body.data.idempotency.size, 0, '路由端点不写幂等 Map，size 必须仍为 0');

  // 普通写端点录制 → size 1
  createMaterial(engine, admin.token, '诊断端点探针', 'diag-probe-1');
  const r2 = req(engine, 'GET', '/api/admin/diagnostics', {}, admin.token);
  assert.equal(r2.body.data.idempotency.size, 1, '普通写端点录制后 size 应为 1');

  // 只读：诊断端点本身不得写 Map（多调几次 size 不变）
  req(engine, 'GET', '/api/admin/diagnostics', {}, admin.token);
  req(engine, 'GET', '/api/admin/diagnostics', {}, admin.token);
  assert.equal(engine.idempotency.size, 1, '读诊断不得改 Map');
});

test('F4-D2 · GET /api/admin/diagnostics 权限：非 ADMIN 一律 403（含 AI_BUDGET / OWNER），未登录 401', () => {
  const { engine, admin, ai, owner } = ready();
  for (const who of [ai, owner]) {
    const r = req(engine, 'GET', '/api/admin/diagnostics', {}, who.token);
    assert.equal(r.status, 403, `非 ADMIN 角色必须 403，实际 ${r.status}`);
  }
  const anon = req(engine, 'GET', '/api/admin/diagnostics', {}, null);
  assert.equal(anon.status, 401, '未登录应 401');
  // ADMIN 仍可读
  const ok = req(engine, 'GET', '/api/admin/diagnostics', {}, admin.token);
  assert.equal(ok.status, 200);
});

test('F4-D3 · 诊断端点不写 audit（只读快照，查看诊断不是一次业务动作）', () => {
  const { engine, admin } = ready();
  const before = engine.d.audit.length;
  req(engine, 'GET', '/api/admin/diagnostics', {}, admin.token);
  assert.equal(engine.d.audit.length, before, '诊断端点不得新增审计记录');
});

test('F5-B4 · --shared 反向验证：白名单外模块有 fs 写盘（路径经变量中转）→ 退出码 1', () => {
  // --shared 的 fs 写判据（SHARED_WRITE_PATTERNS）认的是「调了写盘就算」，不看路径字面量：
  // 变量中转的 `const tmp = f + ".tmp"; fs.writeFileSync(tmp, ...)` 必须被判有副作用。
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sideeffect_shared_probe_'));
  try {
    fs.writeFileSync(path.join(tmp, 'bad_write.js'),
      'const fs = require("node:fs");\nexport function w(f, v) { const t = f + ".tmp"; fs.writeFileSync(t, v); }\n', 'utf8');
    const { code, out } = runSideEffectChecker(['--shared', '--dir', tmp]);
    assert.equal(code, 1, `白名单外 fs 写盘模块必须让 --shared 退 1，实际 ${code}\n${out.slice(0, 800)}`);
    assert.match(out, /✗\s+bad_write\.js\s+有写副作用且不在白名单/);
    assert.match(out, /白名单外 1 个/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('F5-B5 · 默认模式（无参数）汇总行为「有副作用 16 / 合规 16」不变（不锁脚本总数）', () => {
  const { code, out } = runSideEffectChecker();
  assert.equal(code, 0, `默认模式应退出码 0，实际 ${code}\n${out.slice(0, 800)}`);
  // 只断言「有副作用 16」与「合规 16」不变 —— 脚本总数随后续新增脚本变化，不纳入断言（2026-12-18 起）。
  // 16 = 15 + t5_autoapply_20270102.mjs（2027-01-02 新增的自动生效守护，有副作用且声明合规）。
  assert.ok(out.includes('有副作用 16'), `汇总行「有副作用 16」必须与改前一致：\n${out.slice(-300)}`);
  assert.ok(out.includes('合规 16'), `汇总行「合规 16」必须与改前一致：\n${out.slice(-300)}`);
  assert.equal(out.includes('[sideeffect-shared]'), false, '默认模式不得混入 --shared 的输出');
});

test('权限口径与裁决一致：OWNER / ADMIN / AI_BUDGET 可调，两条端点同一道门', () => {
  const { engine, owner, admin, ai } = ready();
  for (const who of [owner, admin, ai]) {
    assert.equal(getSkills(engine, who.token).status, 200);
    assert.equal(postRoute(engine, who.token, { text: '图纸算量' }).status, 200);
  }
  // 路由端点仍是 POST（裁决 §2.3），用 GET 打不到（落到 404，不会误开一个查询口）
  const wrongMethod = req(engine, 'GET', ROUTE_PATH, {}, owner.token);
  assert.equal(wrongMethod.status, 404);
});
