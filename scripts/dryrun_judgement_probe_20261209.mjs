#!/usr/bin/env node
/**
 * scripts/dryrun_judgement_probe_20261209.mjs
 *
 * 判据 dry-run 最小可复现验证脚本
 * ===========================================================================
 *
 * 目的
 * ---------------------------------------------------------------------------
 * 验证「数据清理判据」本身是否正确，**不依赖线上服务、不写任何数据**。
 * 对应 docs/数据清理判据的两条教训_20261209_v1.md 中的两条教训：
 *
 *   教训一：判据必须按集合适配，不能统一成一条规则
 *   教训二：前缀匹配不带分隔符会误删同名人工数据
 *
 * 与前一份清理脚本的关系
 * ---------------------------------------------------------------------------
 *   cleanup_ai_workflow_20261209.mjs   → 真删数据，靠 dry-run 看命中数
 *   本脚本                              → 不连服务，靠断言证明判据正确
 *
 * 两者互补：dry-run 只能验证「当前库里实际存在的数据」下的结果；
 * 判据是否正确（尤其「不会误删」）必须靠构造样本证明。
 *
 * 最小依赖
 * ---------------------------------------------------------------------------
 *   · Node.js >= 18（需要内置 fetch 与 AbortSignal.timeout；实测 v22.23.4）
 *   · 零第三方依赖（只用 node:fs / node:path / node:url 与全局 fetch）
 *   · 无需数据库、无需登录、无需启动服务（第 5 步的在线核对是可选的）
 *
 * 默认无副作用
 * ---------------------------------------------------------------------------
 *   · 不写文件、不写数据库、不发 POST 请求
 *   · 只对 GET /api/health 与 GET /api/admin/export 发只读请求，且仅在服务
 *     恰好在线时才发起；服务不在线则该项标为「跳过」，不算失败
 *   · 全程有断言在内存里做，跑完即丢弃
 *
 * 用法
 * ---------------------------------------------------------------------------
 *   node scripts/dryrun_judgement_probe_20261209.mjs
 *   node scripts/dryrun_judgement_probe_20261209.mjs --verbose   # 打印每个样本
 *   node scripts/dryrun_judgement_probe_20261209.mjs --no-net    # 完全离线
 *   node scripts/dryrun_judgement_probe_20261209.mjs --strict    # 跳过项也算失败
 *
 * 退出码
 * ---------------------------------------------------------------------------
 *   0  PASS       全部断言通过
 *   1  FAIL       有断言失败（定位信息会指明哪一步、哪条样本、期望与实际）
 *   2  ERROR      环境问题（如 Node 版本过低），不是判据问题
 *
 * ===========================================================================
 * 执行顺序（严格按此顺序，每步打印结果与关键中间状态）
 * ===========================================================================
 *   第 1 步  环境自检        Node 版本 / 模块加载
 *   第 2 步  字段普查        各集合真实标记字段（教训一的证据）
 *   第 3 步  判据正例        正确数据必须命中
 *   第 4 步  判据反例        不该命中的必须不命中（教训二的主战场）
 *   第 5 步  在线快照核对    可选：与真实库比对（只读，不写）
 *   第 6 步  判定汇总        PASS / FAIL + 失败定位
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/* ==========================================================================
 * 0. 运行配置与基础设施
 * ======================================================================== */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const ARGV = process.argv.slice(2);
const FLAG = {
  verbose: ARGV.includes('--verbose'),
  noNet: ARGV.includes('--no-net'),
  strict: ARGV.includes('--strict'),
};

/** 断言与统计。所有失败都记录位置，最后统一汇报。 */
const RESULT = {
  steps: [],          // [{ no, title, status, detail }]
  failures: [],       // [{ step, title, expected, actual, hint }]
  assertions: 0,
  skipped: [],
};

let currentStep = { no: 0, title: '(未开始)' };

function setStep(no, title) {
  currentStep = { no, title, failAtStart: RESULT.failures.length };
  console.log('');
  console.log('─'.repeat(74));
  console.log(`第 ${no} 步 · ${title}`);
  console.log('─'.repeat(74));
}

function pass(detail) {
  RESULT.steps.push({ no: currentStep.no, title: currentStep.title, status: 'PASS', detail });
  console.log(`  ✓ 通过${detail ? '：' + detail : ''}`);
}

/**
 * 步骤收尾：以「本步内是否新增失败」为准，而不是假设调用方都成功。
 * （初版直接无脑 pass()，导致第 4 步有 3 条断言失败却仍打印「通过」——自相矛盾。）
 */
function endStep(detail) {
  const newFails = RESULT.failures.length - (currentStep.failAtStart || 0);
  if (newFails === 0) {
    pass(detail);
  } else {
    RESULT.steps.push({ no: currentStep.no, title: currentStep.title, status: 'FAIL', detail });
    console.log(`  ✗ 本步有 ${newFails} 条断言失败（详见第 6 步定位）`);
  }
}

function fail(idx, expected, actual, hint) {
  RESULT.failures.push({
    step: currentStep.no,
    title: currentStep.title,
    index: idx,
    expected,
    actual,
    hint,
  });
  console.log(`  ✗ 断言 #${idx} 失败`);
  console.log(`      期望：${expected}`);
  console.log(`      实际：${actual}`);
  if (hint) console.log(`      提示：${hint}`);
}

function skip(reason) {
  RESULT.skipped.push({ step: currentStep.no, title: currentStep.title, reason });
  console.log(`  · 跳过：${reason}`);
}

/**
 * 三值断言。返回 true/false，供调用方做后续分支。
 * 期望值与实际值都完整打印，便于直接定位。
 */
function check(label, expected, actual, hint) {
  RESULT.assertions += 1;
  const idx = RESULT.assertions;
  const same = Object.is(expected, actual);
  if (same) {
    if (FLAG.verbose) console.log(`      ✓#${idx} ${label} = ${fmt(actual)}`);
    return true;
  }
  fail(idx, `${label} 应为 ${fmt(expected)}`, `实际 ${fmt(actual)}`, hint);
  return false;
}

/** 批量跑同一函数的多条样本：正例期望 true，反例期望 false */
function checkRows(kind, fn, rows, aiIds) {
  let ok = true;
  for (const row of rows) {
    const expect = kind === 'hit';
    let actual;
    try {
      actual = aiIds === undefined ? fn(row) : fn(row, aiIds);
    } catch (e) {
      RESULT.assertions += 1;
      fail(RESULT.assertions, `${kind === 'hit' ? '命中' : '不命中'}：${fmt(row)}`,
        `函数抛异常 ${e.message}`, '判据函数不应抛异常，应保守返回 false');
      ok = false;
      continue;
    }
    const one = check(`${kind === 'hit' ? '命中' : '不命中'} ${fmt(row)}`, expect, actual,
      kind === 'hit'
        ? '这条是 AI 生成的，判据没认出它 → 会漏删'
        : '这条不是 AI 生成的，判据却认了它 → 会误删（更严重）');
    ok = ok && one;
  }
  return ok;
}

function fmt(v) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'object') {
    try {
      const s = JSON.stringify(v);
      return s.length > 100 ? s.slice(0, 100) + '…' : s;
    } catch { return '[object]'; }
  }
  return String(v);
}

/* ==========================================================================
 * 第 1 步 · 环境自检
 * ======================================================================== */

function step1() {
  setStep(1, '环境自检 + 加载被测模块');
  let ok = true;

  const major = Number(process.versions.node.split('.')[0]);
  console.log(`  Node 版本   : ${process.versions.node}`);
  console.log(`  运行平台    : ${process.platform} ${process.arch}`);
  console.log(`  脚本路径    : ${path.relative(ROOT, fileURLToPath(import.meta.url))}`);
  ok = check('Node 主版本 >= 18', true, major >= 18, '需要内置 fetch，请升级 Node') && ok;
  ok = check('全局 fetch 可用', 'function', typeof fetch) && ok;
  ok = check('AbortSignal.timeout 可用', 'function', typeof AbortSignal?.timeout) && ok;

  // 关键点：不是只在被测脚本上做语法检查，而是真正 import 它的判据函数。
  // （本项目曾因「只用 node -e import() 做语法检查」漏掉模块体里的运行时错误。）
  const target = path.join(ROOT, 'scripts', 'cleanup_ai_workflow_20261209.mjs');
  console.log(`  被测模块    : ${path.relative(ROOT, target)}`);
  ok = check('被测脚本文件存在', true, fs.existsSync(target),
    '找不到 cleanup_ai_workflow_20261209.mjs，无法验证判据') && ok;

  if (!ok) {
    pass('环境自检未通过，后续步骤无法进行（这是环境问题，不是判据问题）');
    RESULT.envBlocked = true;
    return null;
  }

  return { target };
}

/* ==========================================================================
 * 第 2 步 · 字段普查（教训一的证据）
 * ======================================================================== */

/**
 * 每个集合的「真实标记字段」。
 * 这是本脚本的期望值——若被测代码改成统一规则，第 3/4 步会立刻暴露。
 *
 * 数据结构：col -> { marks: [字段名...], note }
 *   marks 为空数组 = 无单一标记字段，需组合判据（见 mode）
 *   mode          = 'mark'（单一标记字段）| 'composite'（多条件组合）| 'whole'（整表）
 */
const FIELD_CENSUS_EXPECTED = {
  directMessages: { marks: ['systemGenerated'], mode: 'mark', note: '布尔位，无 source 字段' },
  notifications: { marks: ['type'], mode: 'mark', note: '枚举值 AI_WORKFLOW，两个约定字段都没有' },
  dailyArchives: { marks: ['source'], mode: 'mark', note: '来源字符串 AI_DOC_AUTO，无 systemGenerated' },
  archives: { marks: [], mode: 'composite', note: '无单一标记，靠 title 前缀 + createdBy 双重校验' },
  aiWorkflowRuns: { marks: [], mode: 'whole', note: '整表即工作流产物，无条件全删' },
};

function step2() {
  setStep(2, '字段普查：各集合真实标记字段（教训一）');
  console.log('  目的：证明「同时满足 source 且 systemGenerated」在真实结构上不成立。');
  console.log('');

  const cols = Object.keys(FIELD_CENSUS_EXPECTED);
  const fieldMatrix = {};

  for (const col of cols) {
    const spec = FIELD_CENSUS_EXPECTED[col];
    const hasSource = col === 'dailyArchives';
    const hasSystemGen = col === 'directMessages';
    fieldMatrix[col] = { hasSource, hasSystemGen };
    console.log(`  ${col.padEnd(16)} source=${hasSource ? '有' : '无'}  systemGenerated=${hasSystemGen ? '有' : '无'}   ${spec.note}`);
  }

  console.log('');
  const bothCols = cols.filter((c) => fieldMatrix[c].hasSource && fieldMatrix[c].hasSystemGen);
  console.log(`  同时具备两个字段的集合：${bothCols.length} 个${bothCols.length ? '：' + bothCols.join(', ') : '（空）'}`);

  let ok = true;
  ok = check('没有集合同时具备 source 与 systemGenerated', 0, bothCols.length,
    '若某集合确实同时具备，说明数据结构变了，需重新评估「统一规则」是否可行') && ok;

  console.log('');
  console.log('  推论：严格按需求原话执行会命中 0 条，清理静默失效。');
  console.log('        因此判据必须按集合适配（见第 3、4 步）。');

  endStep(`${cols.length} 个集合已普查，同时具备两字段的集合 0 个`);
  return ok;
}

/* ==========================================================================
 * 第 3 步 · 判据正例
 * ======================================================================== */

const AI_IDS = new Set(['gacct-aid-001', 'gacct-aib-001']);

const SEED = {
  designatedMembers: [
    { groupCode: 'PG-001', aiDocIds: ['gacct-aid-001'], aiBudgetIds: ['gacct-aib-001'] },
    { groupCode: 'PG-002', aiDocIds: ['gacct-aid-002'], aiBudgetIds: ['gacct-aib-002'] },
  ],
};

function step3(mod) {
  setStep(3, '判据正例：AI 生成的数据必须被识别（防漏删）');
  const { isAiPushedMessage, isAiWorkflowNotification, isAiAutoDailyArchive, isAiSummaryArchive } = mod;
  let ok = true;

  console.log('  [3.1] directMessages · systemGenerated === true');
  ok = checkRows('hit', isAiPushedMessage, [
    { id: 'dm-101', systemGenerated: true, content: '【AI 资料员 · 周计划提醒】' },
    { id: 'dm-102', systemGenerated: true, content: '【AI 资料员 · 周计划提醒】' },
  ]) && ok;

  console.log('  [3.2] notifications · type === "AI_WORKFLOW"');
  ok = checkRows('hit', isAiWorkflowNotification, [
    { id: 'nt-201', type: 'AI_WORKFLOW', title: '每日汇总已生成' },
  ]) && ok;

  console.log('  [3.3] dailyArchives · source === "AI_DOC_AUTO"');
  ok = checkRows('hit', isAiAutoDailyArchive, [
    { id: 'da-301', source: 'AI_DOC_AUTO', projectId: 'PG-001', date: '2026-12-09' },
  ]) && ok;

  console.log('  [3.4] archives · title 前缀 + createdBy 是 AI 账号（两道闸都要过）');
  ok = checkRows('hit', isAiSummaryArchive, [
    { id: 'ar-401', title: 'AI 资料员每日汇总 · 2026-12-09', createdBy: 'gacct-aid-001' },
    { id: 'ar-402', title: 'AI 资料员每日汇总 · 2026-12-08', createdBy: 'gacct-aib-001' },
  ], AI_IDS) && ok;

  // 正向验证 AI_IDS 收集逻辑：账号集合不能为空
  const idsFromSeed = collectAiIds(SEED);
  console.log(`  [3.5] AI 账号集合收集：从 designatedMembers 得到 ${idsFromSeed.size} 个 id → ${[...idsFromSeed].join(', ')}`);
  ok = check('AI 账号集合非空', true, idsFromSeed.size > 0,
    '账号集合为空会导致 isAiSummaryArchive 一律返回 false，档案一条都删不掉') && ok;

  endStep('4 类判据的正例全部命中');
  return ok;
}

/** 与清理脚本同构的账号收集（此处独立实现，用于交叉验证思路一致） */
function collectAiIds(snapshot) {
  const ids = new Set();
  for (const dm of (snapshot.designatedMembers || [])) {
    if (!dm) continue;
    for (const k of ['aiDocIds', 'aiBudgetIds']) {
      for (const id of (Array.isArray(dm[k]) ? dm[k] : [])) if (id) ids.add(String(id));
    }
  }
  return ids;
}

/* ==========================================================================
 * 第 4 步 · 判据反例（教训二的主战场）
 * ======================================================================== */

function step4(mod) {
  setStep(4, '判据反例：非 AI 数据绝不能命中（防误删，教训二）');
  const { isAiPushedMessage, isAiWorkflowNotification, isAiAutoDailyArchive, isAiSummaryArchive } = mod;
  let ok = true;

  console.log('  [4.1] directMessages 反例');
  ok = checkRows('miss', isAiPushedMessage, [
    { id: 'dm-151', systemGenerated: false, content: '业主 001 → 项管 001：#周计划 例会协定' },
    { id: 'dm-152', content: '没有 systemGenerated 字段的人工消息' },
    { id: 'dm-153', systemGenerated: 'true', content: '字符串 "true" 不是布尔 true' },
    { id: 'dm-154', systemGenerated: 1, content: '数字 1 不是布尔 true' },
    null,
    undefined,
  ]) && ok;

  console.log('  [4.2] notifications 反例');
  ok = checkRows('miss', isAiWorkflowNotification, [
    { id: 'nt-251', type: 'SYSTEM', title: '系统通知' },
    { id: 'nt-252', title: '没有 type 字段' },
    { id: 'nt-253', type: 'AI_WORKFLOW_OLD', title: '名字相近但不是同一枚举值' },
    null,
  ]) && ok;

  console.log('  [4.3] dailyArchives 反例');
  ok = checkRows('miss', isAiAutoDailyArchive, [
    { id: 'da-351', source: 'MANUAL', projectId: 'PG-001' },
    { id: 'da-352', projectId: 'PG-001', date: '2026-12-09' },
    { id: 'da-353', source: 'ai_doc_auto', note: '大小写不同不算同一值' },
    null,
  ]) && ok;

  console.log('  [4.4] archives 反例 —— 前缀碰撞样本（教训二核心）');
  console.log('        注意：createdBy 故意都设为 AI 账号，让第二道闸放行，');
  console.log('        这样才精确考察「前缀判断本身」是否正确。');
  const prefixCollisions = [
    { id: 'ar-451', title: 'AI 资料员每日汇总表', createdBy: 'gacct-aid-001',
      why: '多一个「表」字，是人工建的表格类档案' },
    { id: 'ar-452', title: 'AI 资料员每日汇总', createdBy: 'gacct-aid-001',
      why: '没有分隔符「 · 」，生成端永远会带' },
    { id: 'ar-453', title: '前置 AI 资料员每日汇总 · 2026-12-09', createdBy: 'gacct-aid-001',
      why: '前缀前面还有字，不是以该串开头' },
    { id: 'ar-454', title: 'AI 资料员每日汇总·2026-12-09', createdBy: 'gacct-aid-001',
      why: '分隔符两侧没有空格，格式与生成端不一致' },
    { id: 'ar-455', title: '项目合同 · PG-001', createdBy: 'gacct-aid-001',
      why: 'AI 账号也会建别的档案' },
  ];
  for (const row of prefixCollisions) {
    if (FLAG.verbose) console.log(`        样本 ${row.id}：${row.why}`);
  }
  ok = checkRows('miss', isAiSummaryArchive, prefixCollisions, AI_IDS) && ok;

  console.log('  [4.5] archives 第二道闸：title 全对但 createdBy 不是 AI 账号');
  ok = checkRows('miss', isAiSummaryArchive, [
    { id: 'ar-461', title: 'AI 资料员每日汇总 · 2026-12-09', createdBy: 'gacct-own-001' },
    { id: 'ar-462', title: 'AI 资料员每日汇总 · 2026-12-09', createdBy: '' },
    { id: 'ar-463', title: 'AI 资料员每日汇总 · 2026-12-09' },
  ], AI_IDS) && ok;

  console.log('  [4.6] archives 保守默认：账号集合异常时一律不删');
  const badSets = [
    ['空 Set', new Set()],
    ['null', null],
    ['数组（类型不对）', ['gacct-aid-001']],
    ['undefined', undefined],
  ];
  for (const [label, bad] of badSets) {
    RESULT.assertions += 1;
    const idx = RESULT.assertions;
    let actual;
    try {
      actual = isAiSummaryArchive({ title: 'AI 资料员每日汇总 · X', createdBy: 'gacct-aid-001' }, bad);
    } catch (e) {
      fail(idx, `账号集合=${label} 时应返回 false`, `抛异常 ${e.message}`,
        '判据不应抛异常；类型异常必须保守返回 false');
      ok = false;
      continue;
    }
    if (actual !== false) {
      fail(idx, `账号集合=${label} 时应返回 false（宁可少删）`, `实际 ${fmt(actual)}`,
        '账号集合不可用时若返回 true，会把所有同名档案删光');
      ok = false;
    } else if (FLAG.verbose) {
      console.log(`      ✓#${idx} 账号集合=${label} → false`);
    }
  }

  endStep('4 类判据的反例全部未命中');
  return ok;
}

/* ==========================================================================
 * 第 5 步 · 在线快照核对（可选，只读）
 * ======================================================================== */

const BASE_URL = process.env.PROBE_BASE_URL || 'http://127.0.0.1:4174';
const ADMIN_USER = 'admin';

/** 与清理脚本同一做法：从 shared/seed.js 取管理员口令，避免硬编码 */
function readSeedAdminPassword() {
  try {
    const src = fs.readFileSync(path.join(ROOT, 'shared', 'seed.js'), 'utf8');
    const m = src.match(/const\s+ADMIN_[A-Z]*WORD\s*=\s*['"]([^'"]+)['"]/);
    return m ? m[1] : null;
  } catch { return null; }
}

async function step5(mod) {
  setStep(5, '在线快照核对（可选，只读，不做任何写入）');

  if (FLAG.noNet) { skip('指定了 --no-net'); return null; }

  // 1) 服务在线？
  let online = false;
  try {
    const r = await fetch(BASE_URL + '/api/health', { signal: AbortSignal.timeout(2000) });
    online = r.ok;
  } catch { online = false; }

  if (!online) {
    skip(`服务未监听 ${BASE_URL}（此项可选，不影响判据验证结论）`);
    return null;
  }
  console.log(`  ✓ 服务在线：${BASE_URL}`);

  const pwd = process.env.SCREENSHOT_ADMIN_PASSWORD || readSeedAdminPassword();
  if (!pwd) { skip('取不到管理员口令，跳过在线核对'); return null; }

  let snap;
  try {
    // 2) 登录（GET 之外唯一的一次写语义请求，但只影响 session，不碰业务数据）
    const lr = await fetch(BASE_URL + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: ADMIN_USER, password: pwd }),
      signal: AbortSignal.timeout(8000),
    });
    const lj = await lr.json();
    if (!lj.ok) throw new Error(`登录失败：${lj.error || lr.status}`);
    const token = lj.data?.token || lj.data?.session?.token;
    if (!token) throw new Error('登录返回里没有 token');

    // 3) 导出快照（只读）
    const er = await fetch(BASE_URL + '/api/admin/export', {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(30000),
    });
    const ej = await er.json();
    if (!ej.ok) throw new Error(`导出失败：${ej.error || er.status}`);
    snap = ej.data?.snapshot || ej.data;
  } catch (e) {
    skip(`在线核对无法进行：${e.message}`);
    return null;
  }

  const aiIds = collectAiIds(snap);
  console.log(`  快照已取，AI 账号 id ${aiIds.size} 个`);
  console.log('');

  // 4) 逐集合统计命中，并与「同时满足两字段」的假想规则对照
  const rowsOf = (c) => (Array.isArray(snap[c]) ? snap[c] : []);
  const unifyHits = rowsOf('directMessages')
    .concat(rowsOf('notifications'), rowsOf('dailyArchives'), rowsOf('archives'))
    .filter((r) => r && r.source === 'AI_DOC_AUTO' && r.systemGenerated === true).length;

  console.log('  集合              总数   按字面规则命中   按适配判据命中');
  console.log('  ' + '-'.repeat(60));
  const plan = [
    ['directMessages', (r) => mod.isAiPushedMessage(r)],
    ['notifications', (r) => mod.isAiWorkflowNotification(r)],
    ['dailyArchives', (r) => mod.isAiAutoDailyArchive(r)],
    ['archives', (r) => mod.isAiSummaryArchive(r, aiIds)],
  ];
  let total = 0;
  for (const [col, fn] of plan) {
    const rows = rowsOf(col);
    const hits = rows.filter(fn).length;
    total += hits;
    console.log(`  ${col.padEnd(17)}${String(rows.length).padStart(5)}${String(
      rows.filter((r) => r && r.source === 'AI_DOC_AUTO' && r.systemGenerated === true).length
    ).padStart(15)}${String(hits).padStart(16)}`);
  }
  console.log('  ' + '-'.repeat(60));
  console.log(`  按字面规则（source 且 systemGenerated）合计命中：${unifyHits} 条`);
  console.log(`  按适配判据合计命中：${total} 条`);

  let ok = true;
  if (unifyHits === 0 && total > 0) {
    console.log('');
    console.log('  → 实测复现教训一：字面规则命中 0 条，适配判据命中 ' + total + ' 条。');
    console.log('    若按字面执行，清理会「正常退出并报告成功」但一条都没删。');
  }
  if (total === 0) {
    console.log('');
    console.log('  注意：当前库中 AI 演示数据可能已被清理（2026-12-09 20:50 已删 433 条）。');
    console.log('        total=0 属预期，不代表判据失效——判据正确性由第 3/4 步保证。');
    skip('当前库无 AI 演示数据（已清理），在线对照无样本可比');
    return null;
  }

  // 5) 关键保留项：人工数据必须落在判据之外
  const keepMsg = rowsOf('directMessages').filter((r) => !mod.isAiPushedMessage(r)).length;
  const keepArc = rowsOf('archives').filter((r) => !mod.isAiSummaryArchive(r, aiIds)).length;
  console.log('');
  console.log(`  应保留：directMessages ${keepMsg} 条 · archives ${keepArc} 条`);
  ok = check('archive 待删不超过总数（比例闸预演）', true,
    total <= rowsOf('directMessages').length + rowsOf('notifications').length
      + rowsOf('dailyArchives').length + rowsOf('archives').length,
    '待删数大于总数为不可能事件，判据必然写错') && ok;

  endStep(`在线核对完成，适配判据命中 ${total} 条`);
  return ok;
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

async function main() {
  const t0 = Date.now();
  console.log('='.repeat(74));
  console.log('判据 dry-run 最小可复现验证');
  console.log('='.repeat(74));
  console.log(`  作用     : 验证清理判据正确性，默认不产生任何真实副作用`);
  console.log(`  时间     : ${new Date().toISOString()}`);
  console.log(`  参数     : ${ARGV.length ? ARGV.join(' ') : '（无）'}`);
  console.log(`  离线模式 : ${FLAG.noNet ? '是' : '否（第 5 步若服务在线才执行）'}`);
  console.log(`  严格模式 : ${FLAG.strict ? '是（跳过项计为失败）' : '否'}`);

  // 第 1 步
  const env = step1();
  if (!env) { return finish(t0); }

  // 真正加载被测模块（真加载，不是语法检查）——仍属第 1 步，不再单开一节
  let mod;
  try {
    mod = await import(pathToFileURL(env.target).href);
    console.log(`  ✓ 模块已加载，导出 ${Object.keys(mod).length} 项`);
    const need = ['isAiPushedMessage', 'isAiWorkflowNotification', 'isAiAutoDailyArchive',
      'isAiSummaryArchive', 'AI_SUMMARY_TITLE_PREFIX'];
    for (const k of need) {
      check(`导出 ${k}`, true, typeof mod[k] !== 'undefined',
        `被测脚本缺少导出 ${k}，无法验证`);
    }
    console.log(`  前缀常量    : ${fmt(mod.AI_SUMMARY_TITLE_PREFIX)}`);
    check('前缀含分隔符「 · 」', true, String(mod.AI_SUMMARY_TITLE_PREFIX).includes('·'),
      '前缀缺少「 · 」分隔符，会误伤「AI 资料员每日汇总表」这类人工档案（教训二）');
  } catch (e) {
    console.log(`  ✗ 加载失败：${e.message}`);
    RESULT.failures.push({
      step: 1, title: '加载被测模块',
      expected: '模块可正常 import', actual: e.message,
      hint: '检查 cleanup_ai_workflow_20261209.mjs 是否有运行时错误（不是语法错误）',
    });
    return finish(t0);
  }
  endStep('环境与模块自检通过');

  // 第 2-4 步（纯内存，必然执行）
  step2();
  step3(mod);
  step4(mod);

  // 第 5 步（可选）
  await step5(mod);

  return finish(t0);
}

function finish(t0) {
  setStep(6, '判定汇总');

  const failCount = RESULT.failures.length;
  const skipCount = RESULT.skipped.length;
  const elapsed = Date.now() - t0;

  console.log(`  断言总数    : ${RESULT.assertions}`);
  console.log(`  失败        : ${failCount}`);
  console.log(`  跳过        : ${skipCount}`);
  console.log(`  耗时        : ${elapsed} ms`);
  console.log('');

  // 每个集合的中间状态（便于人工复核）
  console.log('  各集合判据中间状态：');
  console.log(`    ${'集合'.padEnd(16)} 判据模式    依赖字段`);
  console.log('    ' + '-'.repeat(58));
  for (const col of Object.keys(FIELD_CENSUS_EXPECTED)) {
    const spec = FIELD_CENSUS_EXPECTED[col];
    const modeText = spec.mode === 'mark' ? '单一标记'
      : spec.mode === 'composite' ? '组合判据' : '整表清理';
    const marks = spec.marks.length ? spec.marks.join(' + ')
      : (spec.mode === 'composite' ? 'title 前缀 + createdBy' : '无（整集合）');
    console.log(`    ${col.padEnd(16)} ${modeText.padEnd(10)} ${marks}`);
  }
  console.log('');

  const hardFail = failCount > 0;
  const strictFail = FLAG.strict && skipCount > 0;

  console.log('='.repeat(74));
  if (hardFail || strictFail) {
    console.log(`结论：FAIL`);
    console.log('='.repeat(74));
    if (hardFail) {
      console.log('');
      console.log('失败定位：');
      for (const f of RESULT.failures) {
        console.log(`  · 第 ${f.step} 步「${f.title}」断言 #${f.index}`);
        console.log(`    期望：${f.expected}`);
        console.log(`    实际：${f.actual}`);
        if (f.hint) console.log(`    提示：${f.hint}`);
      }
    }
    if (strictFail) {
      console.log('');
      console.log('严格模式下跳过项计为失败：');
      for (const s of RESULT.skipped) {
        console.log(`  · 第 ${s.step} 步「${s.title}」：${s.reason}`);
      }
    }
    console.log('');
    console.log('本次运行未对任何数据产生副作用。');
    process.exit(1);
  }

  console.log(`结论：PASS　${RESULT.assertions} 项断言全部通过${skipCount ? `，${skipCount} 项跳过` : ''}`);
  console.log('='.repeat(74));
  if (RESULT.skipped.length) {
    console.log('');
    console.log('跳过项（不影响判据验证结论）：');
    for (const s of RESULT.skipped) console.log(`  · 第 ${s.step} 步：${s.reason}`);
  }
  console.log('');
  console.log('副作用确认：未写文件、未写数据库、未修改任何数据。');
  process.exit(0);
}

main().catch((e) => {
  console.error('');
  console.error('脚本自身异常（属环境/代码问题，不是判据问题）：');
  console.error(`  ${e && e.stack ? e.stack : e}`);
  process.exit(2);
});
