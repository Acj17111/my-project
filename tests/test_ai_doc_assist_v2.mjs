/**
 * tests/test_ai_doc_assist_v2.mjs · AI 资料员辅助（无 LLM、只读）端点契约测试
 *
 * 守什么：
 *   ① 四个只读端点都挂上且只读（不写 audit / agentCalls / aiWorkflowRuns）
 *   ② 权限：仅 ADMIN/OWNER/PROJECT_ADMIN/AI_DOC；非本组成员 403；跨组拒绝
 *   ③ 只返回 visibleArchiveTypes(role) 内类型（AI_DOC 看不到 acceptance；金额被裁剪）
 *   ④ 检索：type/q/from/to/page/size 过滤 + 空结果如实返回
 *   ⑤ 摘要：typeCounts / statusCounts / dateRange / latest 都是真数据
 *   ⑥ 校验：ok=true 是常态；人为造脏数据 → 命中对应 code
 *   ⑦ 问答：命中档案 + 理由；未命中返回 null；空 text 400
 *   ⑧ 参数异常：缺 projectId 400；未登录 401；无效组 400
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { makeIsolatedEngine, mint, req } from './helpers_v2.mjs';
import {
  searchDocs, summarizeDocs, validateDocs, answerDocs, normalizeQuery,
  AI_DOC_ASSIST_NOTE, AI_DOC_ANSWER_NOTE,
} from '../shared/ai_doc_assist.js';
import { IDEMPOTENCY_NO_STORE_PATHS } from '../shared/engine.js';

const TMP_DIRS = [];
const NOW = '2026-12-18T10:00:00.000Z';

function ready() {
  const engine = makeIsolatedEngine('ai_doc_assist_v2_', NOW, (d) => TMP_DIRS.push(d));
  const T = { now: NOW, expiresAt: '2099-01-01T00:00:00.000Z', uniqueToken: true };
  const admin = mint(engine, 'admin', T);
  const owner = mint(engine, 'own001', T);   // PG-001 owner
  const owner2 = mint(engine, 'own002', T);  // PG-002 owner（跨组用例）
  const ai = mint(engine, 'aid001', T);      // PG-001 AI 资料员
  const sup = mint(engine, 'sup001', T);     // 监理（不在辅助白名单）
  const bgt = mint(engine, 'aib001', T);     // AI 预算员（不在辅助白名单）
  return { engine, admin, owner, owner2, ai, sup, bgt };
}

const GET = (engine, p, token, query) => req(engine, 'GET', p, {}, token ? token.token : null, query || {});
const POST = (engine, p, body, token) => req(engine, 'POST', p, body || {}, token ? token.token : null);

after(() => {
  for (const d of TMP_DIRS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
});

/* ==========================================================================
 * 组 1 · 纯函数：检索
 * ======================================================================== */

const DOCS = [
  { id: 'a1', projectId: 'PG-001', type: 'material_contract', title: '材料采购合同 A', note: '钢材 100 吨', status: 'ARCHIVED', createdAt: '2026-12-01T02:00:00.000Z', fileIds: ['f1'] },
  { id: 'a2', projectId: 'PG-001', type: 'documents', title: '施工组织设计', note: '含进度计划', status: 'DRAFT', createdAt: '2026-12-05T02:00:00.000Z', fileIds: [] },
  { id: 'a3', projectId: 'PG-001', type: 'drawings', title: '一层平面图', note: '建筑图', status: 'ARCHIVED', createdAt: '2026-12-10T02:00:00.000Z', fileIds: ['f3'] },
  { id: 'a4', projectId: 'PG-001', type: 'documents', title: '材料进场记录', note: '含钢筋', status: 'DRAFT', createdAt: '2026-12-12T02:00:00.000Z', fileIds: [] },
];

test('检索 / 按 type 过滤：只回该类型的行', () => {
  const r = searchDocs(DOCS, { type: 'documents' });
  assert.equal(r.total, 2);
  assert.ok(r.items.every((x) => x.type === 'documents'));
  const r2 = searchDocs(DOCS, { type: 'drawings' });
  assert.equal(r2.total, 1);
  assert.equal(r2.items[0].id, 'a3');
});

test('检索 / 关键词 q：命中 title 或 note（不区分大小写），空结果如实返回', () => {
  const r = searchDocs(DOCS, { q: '材料' });
  assert.equal(r.total, 2, '「材料」命中 material_contract 标题 + 材料进场记录标题');
  const r2 = searchDocs(DOCS, { q: '钢材' });
  assert.equal(r2.total, 1, '只在 note 里出现也要命中');
  assert.equal(r2.items[0].id, 'a1');
  const r3 = searchDocs(DOCS, { q: 'zzz不存在' });
  assert.equal(r3.total, 0);
  assert.deepEqual(r3.items, []);
});

test('检索 / 日期区间 from/to：按 createdAt 日期比较（含边界）', () => {
  const r = searchDocs(DOCS, { from: '2026-12-05', to: '2026-12-10' });
  assert.equal(r.total, 2, '12-05 与 12-10 均含');
  assert.deepEqual(r.items.map((x) => x.id).sort(), ['a2', 'a3']);
  const r2 = searchDocs(DOCS, { from: '2026-12-11' });
  assert.equal(r2.total, 1);
  assert.equal(r2.items[0].id, 'a4');
});

test('检索 / 排序与分页：createdAt 降序，page/size 生效', () => {
  const r = searchDocs(DOCS, { page: 1, size: 2 });
  assert.equal(r.total, 4, 'total 是过滤后总数，不是本页条数');
  assert.equal(r.items.length, 2);
  assert.deepEqual(r.items.map((x) => x.id), ['a4', 'a3'], '新建在前');
  const p2 = searchDocs(DOCS, { page: 2, size: 2 });
  assert.deepEqual(p2.items.map((x) => x.id), ['a2', 'a1']);
  assert.equal(p2.page, 2);
  assert.equal(p2.size, 2);
});

test('检索 / 已软删（deletedAt）不出现', () => {
  const withDel = DOCS.concat([{ id: 'd1', type: 'documents', title: '删掉的', deletedAt: '2026-12-01T00:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z' }]);
  const r = searchDocs(withDel, {});
  assert.equal(r.total, 4);
  assert.ok(!r.items.some((x) => x.id === 'd1'));
});

test('检索 / 空数组与非法入参不抛错', () => {
  assert.deepEqual(searchDocs([], {}), { items: [], total: 0, page: 1, size: 20 });
  assert.equal(searchDocs(null, { q: 'x' }).total, 0);
});

/* ==========================================================================
 * 组 2 · 纯函数：摘要 / 校验 / 问答
 * ======================================================================== */

test('摘要 / 汇总：typeCounts / statusCounts / dateRange / latest', () => {
  const s = summarizeDocs(DOCS, {});
  assert.equal(s.total, 4);
  assert.deepEqual(s.typeCounts, { material_contract: 1, documents: 2, drawings: 1 });
  assert.deepEqual(s.statusCounts, { ARCHIVED: 2, DRAFT: 2 });
  assert.deepEqual(s.dateRange, { from: '2026-12-01', to: '2026-12-12' });
  assert.equal(s.latest.length, 4, '4 条不足 5 条，全部列入');
  assert.equal(s.note, AI_DOC_ASSIST_NOTE);
});

test('摘要 / 空数据：total=0、counts 为空、dateRange 空串', () => {
  const s = summarizeDocs([], {});
  assert.equal(s.total, 0);
  assert.deepEqual(s.typeCounts, {});
  assert.deepEqual(s.dateRange, { from: '', to: '' });
  assert.deepEqual(s.latest, []);
});

test('校验 / 干净数据：ok=true、issues=0', () => {
  const r = validateDocs(DOCS);
  assert.equal(r.ok, true);
  assert.equal(r.checked, 4);
  assert.equal(r.issues.length, 0);
});

test('校验 / 脏数据：缺字段 / 未知类型 / 未知状态 / 日期非法 / 重复标题 逐项报 code', () => {
  const dirty = [
    { id: 'x1', projectId: 'PG-001', type: 'documents', status: 'DRAFT', createdAt: '2026-12-01T00:00:00.000Z' }, // 缺 title
    { id: 'x2', projectId: 'PG-001', type: 'not_a_type', title: 't', status: 'DRAFT', createdAt: '2026-12-01T00:00:00.000Z' },
    { id: 'x3', projectId: 'PG-001', type: 'documents', title: 't3', status: 'WHAT', createdAt: '2026-12-01T00:00:00.000Z' },
    { id: 'x4', projectId: 'PG-001', type: 'documents', title: 't4', status: 'DRAFT', createdAt: 'not-a-date' },
    { id: 'x5', projectId: 'PG-001', type: 'documents', title: 'dup', status: 'DRAFT', createdAt: '2026-12-01T00:00:00.000Z', version: 'V1.0' },
    { id: 'x6', projectId: 'PG-001', type: 'documents', title: 'dup', status: 'DRAFT', createdAt: '2026-12-02T00:00:00.000Z', version: 'V1.0' },
  ];
  const r = validateDocs(dirty);
  assert.equal(r.ok, false);
  const codes = r.issues.map((x) => x.code);
  for (const c of ['MISSING_FIELD', 'UNKNOWN_TYPE', 'UNKNOWN_STATUS', 'INVALID_DATE', 'DUP_TITLE']) {
    assert.ok(codes.includes(c), `应命中 ${c}，实际 ${codes.join(',')}`);
  }
  const dup = r.issues.find((x) => x.code === 'DUP_TITLE');
  assert.equal(dup.docId, 'x6', '重复项报在后出现的那条上');
});

test('问答 / 命中：返回单一档案 + 命中词 + 理由；未命中返回 null', () => {
  const hit = answerDocs(DOCS, '材料 合同');
  assert.ok(hit, '应命中');
  assert.equal(hit.docId, 'a1');
  assert.deepEqual(hit.matched, ['材料', '合同']);
  assert.match(hit.reason, /标题/);
  assert.match(hit.reason, /材料/);
  assert.equal(hit.type, 'material_contract');

  // 整句无标点（含命中的词）也能命中：整句 + 词都作检索词
  const hit2 = answerDocs(DOCS, '材料采购合同');
  assert.ok(hit2, '整句含命中词应能命中');
  assert.equal(hit2.docId, 'a1');

  assert.equal(answerDocs(DOCS, 'zzz不存在'), null, '零命中必须 null（不瞎猜）');
  assert.equal(answerDocs(DOCS, ''), null, '空文本 null');
  assert.equal(answerDocs([], '材料'), null, '空数据 null');
});

test('问答 / 打分：标题权重 > 备注 > 类型；多词命中数优先', () => {
  // 「材料」同时命中 a1 标题、a4 标题；再加「钢材」只命中 a1 备注 → a1 胜
  const hit = answerDocs(DOCS, '材料 钢材');
  assert.ok(hit);
  assert.equal(hit.docId, 'a1');
  assert.ok(hit.matched.includes('材料') && hit.matched.includes('钢材'));
  assert.match(hit.reason, /备注/);
});

test('问答 / 归一化：全角与空白不影响命中', () => {
  assert.equal(normalizeQuery(' 材料 合同 '), '材料合同');
  const hit = answerDocs(DOCS, '材料 合同');
  assert.ok(hit);
  const hit2 = answerDocs(DOCS, ' 材料  合同 ');
  assert.deepEqual(hit2.matched, hit.matched);
  // 全角写法等价
  const hit3 = answerDocs(DOCS, '材料　合同');
  assert.ok(hit3);
  assert.equal(hit3.docId, hit.docId);
});

test('常量 / 口径说明固定写明「无 LLM」', () => {
  assert.match(AI_DOC_ASSIST_NOTE, /无 LLM/);
  assert.match(AI_DOC_ANSWER_NOTE, /不生成答案/);
});

/* ==========================================================================
 * 组 3 · 端点层
 * ======================================================================== */

test('端点 / AI_DOC 调 4 个端点均 200（PG-001）', () => {
  const { engine, ai } = ready();
  const r1 = GET(engine, '/api/v2/ai/doc/search', ai, { projectId: 'PG-001' });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.ok(r1.body.data.total > 0, '种子 PG-001 应有档案');
  assert.ok(Array.isArray(r1.body.data.allowedTypes));
  const r2 = GET(engine, '/api/v2/ai/doc/summary', ai, { projectId: 'PG-001' });
  assert.equal(r2.status, 200);
  assert.equal(typeof r2.body.data.total, 'number');
  const r3 = GET(engine, '/api/v2/ai/doc/validate', ai, { projectId: 'PG-001' });
  assert.equal(r3.status, 200);
  assert.equal(r3.body.data.ok, true, '种子数据应为干净（ok=true）');
  const r4 = POST(engine, '/api/v2/ai/doc/ask', { projectId: 'PG-001', text: '材料合同' }, ai);
  assert.equal(r4.status, 200);
  assert.ok(r4.body.data.routed, '应命中一条档案');
});

test('端点 / 权限：SUPERVISOR / AI_BUDGET 被拒 403', () => {
  const { engine, sup, bgt } = ready();
  for (const who of [sup, bgt]) {
    const r = GET(engine, '/api/v2/ai/doc/search', who, { projectId: 'PG-001' });
    assert.equal(r.status, 403, `${who.token} 应 403`);
    assert.equal(r.body.errCode, 'PERMISSION_DENIED');
  }
  const ask = POST(engine, '/api/v2/ai/doc/ask', { projectId: 'PG-001', text: '材料' }, sup);
  assert.equal(ask.status, 403);
});

test('端点 / 跨组：own002 的 token 查 PG-001 → 403 PROJECT_OUT_OF_SCOPE', () => {
  const { engine, owner2 } = ready();
  const r = GET(engine, '/api/v2/ai/doc/search', owner2, { projectId: 'PG-001' });
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'PROJECT_OUT_OF_SCOPE');
});

test('端点 / 参数异常：缺 projectId → 400；无效组 → 400；未登录 → 401；空 text → 400', () => {
  const { engine, ai } = ready();
  const noPid = GET(engine, '/api/v2/ai/doc/search', ai, {});
  assert.equal(noPid.status, 400);
  assert.equal(noPid.body.errCode, 'SCOPE_REQUIRED');
  const badGrp = GET(engine, '/api/v2/ai/doc/search', ai, { projectId: 'PG-999' });
  assert.equal(badGrp.status, 400);
  assert.equal(badGrp.body.errCode, 'SCOPE_REQUIRED');
  const noAuth = GET(engine, '/api/v2/ai/doc/search', null, { projectId: 'PG-001' });
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.body.errCode, 'AUTH_REQUIRED');
  const emptyText = POST(engine, '/api/v2/ai/doc/ask', { projectId: 'PG-001', text: '   ' }, ai);
  assert.equal(emptyText.status, 400);
  assert.equal(emptyText.body.errCode, 'INVALID_PARAM');
});

test('端点 / 类型越权：AI_DOC 查 acceptance（不可见类型）→ 403', () => {
  const { engine, ai } = ready();
  const r = GET(engine, '/api/v2/ai/doc/search', ai, { projectId: 'PG-001', type: 'acceptance' });
  assert.equal(r.status, 403, 'acceptance 仅 ADMIN 可读，AI_DOC 传 type 应被拒');
});

test('端点 / 金额裁剪：AI_DOC 看不到 budget 类档案金额（masked=true）', () => {
  const { engine, ai } = ready();
  const r = GET(engine, '/api/v2/ai/doc/search', ai, { projectId: 'PG-001', type: 'budget' });
  assert.equal(r.status, 200);
  const b = r.body.data.items[0];
  assert.ok(b, 'PG-001 应有 budget 档案');
  assert.equal(b.amount, null, 'AI_DOC 金额必须被裁空');
  assert.equal(b.masked, true, '应标记已脱敏');
});

test('端点 / 检索空结果：q 无命中 → 200 且 total=0（不是 404）', () => {
  const { engine, ai } = ready();
  const r = GET(engine, '/api/v2/ai/doc/search', ai, { projectId: 'PG-001', q: 'zzz无此词' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.total, 0);
  assert.deepEqual(r.body.data.items, []);
});

test('端点 / 只读：4 个端点不写 audit / agentCalls / aiWorkflowRuns', () => {
  const { engine, ai } = ready();
  const auditBefore = (engine.d.audit || []).length;
  const callsBefore = (engine.d.agentCalls || []).length;
  const runsBefore = (engine.d.aiWorkflowRuns || []).length;
  GET(engine, '/api/v2/ai/doc/search', ai, { projectId: 'PG-001' });
  GET(engine, '/api/v2/ai/doc/summary', ai, { projectId: 'PG-001' });
  GET(engine, '/api/v2/ai/doc/validate', ai, { projectId: 'PG-001' });
  POST(engine, '/api/v2/ai/doc/ask', { projectId: 'PG-001', text: '材料' }, ai);
  assert.equal((engine.d.audit || []).length, auditBefore, 'audit 不应新增');
  assert.equal((engine.d.agentCalls || []).length, callsBefore, 'agentCalls 不应新增');
  assert.equal((engine.d.aiWorkflowRuns || []).length, runsBefore, 'aiWorkflowRuns 不应新增');
});

test('幂等 / /api/v2/ai/doc/ask 列入 IDEMPOTENCY_NO_STORE_PATHS（纯函数不缓存）', () => {
  assert.ok(IDEMPOTENCY_NO_STORE_PATHS.includes('/api/v2/ai/doc/ask'),
    `实际：${IDEMPOTENCY_NO_STORE_PATHS.join(',')}`);
});
