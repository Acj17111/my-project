/**
 * tests/test_dedup_acl_claims_20261211.mjs
 * 断言去重的归一化与分组单测
 *
 * ============================================================================
 * 为什么必须测
 * ============================================================================
 * 去重的输出是**数字**（唯一 532 条 / 去掉 89 条）。数字错了不会有任何异常，
 * 只是结论跟着错。开发中已经踩过一个典型：
 *
 *   `严格: normalizeStrict` 直接传函数引用，而循环传的是 claim 对象，
 *   于是 String(claim) = "[object Object]"，143 条全落进同一个 key，
 *   报告显示「唯一 1 条 / 可去掉 142 条」。
 *
 * 这个 bug **不报错、数字也整齐**，只看输出根本发现不了。
 * 只能靠「拿一条真的进去，断言归一结果里有原文内容」来抓。
 *
 * 所以本文件的重点是两条：
 *   ① 归一化器接到的必须是文本，且输出里保留原文语义内容
 *   ② 不同的句子不能被归一成同一个 key（否则分组永远只有 1 组）
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  normalizeStrict,
  normalizeLoose,
  fingerprintOf,
  themeOfText,
  verifiabilityOf,
} from '../scripts/dedup_acl_claims_20261211.mjs';

/* ==========================================================================
 * 第 1 组 · 归一化必须保留内容（防止退化成空串 / [object Object]）
 * ======================================================================== */

test('第1组 · 归一化后必须含原文的实质内容', () => {
  const text = '| 类型无写权限 | `403 PERMISSION_DENIED` |';
  const n = normalizeStrict(text);
  assert.ok(n.includes('类型无写权限'), `归一结果丢了正文：${JSON.stringify(n)}`);
  assert.ok(n.includes('403'), `归一结果丢了状态码：${JSON.stringify(n)}`);
  assert.ok(!n.includes('[object'), `传入了对象而不是文本：${n}`);
});

test('第1组 · 只有 markdown 记号的行不能归一成空串（回归）', () => {
  // 这个 bug 让 143 条塌成 1 条 —— 行首 `-` 被当成列表记号删掉后剩空串，
  // 所有这类行共享同一个空 key。
  const cases = ['-', '--', '|', '---', '- -', '>', '**'];
  for (const c of cases) {
    assert.notEqual(normalizeStrict(c), '', `"${c}" 归一成了空串，会导致错误合并`);
  }
});

test('第1组 · 普通列表项仍能被去重判定为相同', () => {
  // 去掉行首 `- ` 是为了让「- 甲」与「- 甲」一致；但内容必须留着
  const a = normalizeStrict('- 屏 34/37 明写"仅 业主 可见"');
  const b = normalizeStrict('- 屏 34/37 明写"仅 业主 可见"');
  assert.equal(a, b);
  assert.ok(a.includes('屏34/37'), `丢了内容：${a}`);
});

/* ==========================================================================
 * 第 2 组 · 不同句子不能被合并
 * ======================================================================== */

test('第2组 · 明显不同的两句话必须归一出不同 key', () => {
  const a = normalizeStrict('| 类型无写权限 | `403 PERMISSION_DENIED` |');
  const b = normalizeStrict('| 档案已封存 | `409 INVALID_ARCHIVE_STATE` |');
  assert.notEqual(a, b, '两句不同的断言被归一成同一个 key，去重结果会失真');
});

test('第2组 · 一批不同输入必须产生多个 key（反向验证）', () => {
  // 若归一化器有 bug（如接到对象、或清空规则过猛），这里会只剩 1 个 key
  const inputs = [
    '| 类型无写权限 | `403 PERMISSION_DENIED` |',
    '| 席地不在本组 | `403 PERMISSION_DENIED` |',
    '| 组已停组 | `403 GROUP_SUSPENDED` |',
    '| 窗口已锁定 | `409 WINDOW_LOCKED` |',
  ];
  const keys = new Set(inputs.map((t) => normalizeStrict(t)));
  assert.equal(keys.size, inputs.length,
    `4 条不同输入应产生 4 个 key，实际 ${keys.size} 个：${JSON.stringify([...keys])}`);
});

/* ==========================================================================
 * 第 3 组 · 真正重复的必须被合并
 * ======================================================================== */

test('第3组 · 仅空白差异的同一句必须合并', () => {
  assert.equal(
    normalizeStrict('**现象**：`403 PERMISSION_DENIED`'),
    normalizeStrict('**现象**：`403  PERMISSION_DENIED`'),
  );
});

test('第3组 · 宽松口径合并「括号备注不同」的同句', () => {
  const a = '**权限原文**（`engine.js:5383`）：「仅本组 AI 预算员可拆分/撤回清单」';
  const b = '**权限原文**（`engine.js:6646`）：「仅本组 AI 预算员可拆分/撤回清单」';
  // 严格口径下不同（括号内容不同）
  assert.notEqual(normalizeStrict(a), normalizeStrict(b));
  // 宽松口径下应相同（去掉括号与行号引用）
  assert.equal(normalizeLoose(a), normalizeLoose(b),
    `宽松口径应合并这两句，实际：\n  ${normalizeLoose(a)}\n  ${normalizeLoose(b)}`);
});

test('第3组 · 但宽松口径不能把实质不同的话合并', () => {
  const a = '仅 AI 预算员可拆分（`engine.js:100`）';
  const b = '仅业主可作废（`engine.js:200`）';
  assert.notEqual(normalizeLoose(a), normalizeLoose(b),
    '宽松口径过度合并了：这是两条不同的权限规则');
});

/* ==========================================================================
 * 第 4 组 · 指纹口径
 * ======================================================================== */

test('第4组 · 指纹含状态码与错误码', () => {
  const f = fingerprintOf({ text: '仅本组业主可锁定预算书', status: '403', errCode: 'BOOK_LOCK_FORBIDDEN' });
  assert.ok(f.startsWith('403|BOOK_LOCK_FORBIDDEN|'), `指纹格式不对：${f}`);
});

test('第4组 · 不同错误码的指纹必须不同', () => {
  const a = fingerprintOf({ text: '仅本组业主可锁定', status: '403', errCode: 'BOOK_LOCK_FORBIDDEN' });
  const b = fingerprintOf({ text: '仅本组业主可作废', status: '403', errCode: 'BOOK_VOID_FORBIDDEN' });
  assert.notEqual(a, b);
});

test('第4组 · 指纹对中文前缀敏感（不是只看错误码）', () => {
  const a = fingerprintOf({ text: '仅本组业主可锁定预算书', status: '403', errCode: 'PERMISSION_DENIED' });
  const b = fingerprintOf({ text: '所有成员都能查看清单内容', status: '403', errCode: 'PERMISSION_DENIED' });
  assert.notEqual(a, b, '同错误码不同结论不该被指纹合并');
});

/* ==========================================================================
 * 第 5 组 · 主题归类
 * ======================================================================== */

test('第5组 · 主题归类的几个固定样本', () => {
  assert.equal(themeOfText('封存仅 ADMIN'), '封存 / 归档清理');
  assert.equal(themeOfText('验收通过后质保 5 年'), '验收 / 质保');
  assert.equal(themeOfText('WINDOW_ACCESS_DENIED'), '窗口准入 WINDOW_MATRIX');
  assert.equal(themeOfText('席位不在本组'), '席位 / designatedMembers');
  assert.equal(themeOfText('完全不相关的一句话'), '其它（未归类）');
});

/* ==========================================================================
 * 第 6 组 · 可验证性粗分
 * ======================================================================== */

test('第6组 · 有错误码+角色的归 A 类', () => {
  assert.ok(verifiabilityOf({
    text: '仅本组业主可锁定预算书', status: '403', errCode: 'BOOK_LOCK_FORBIDDEN', roles: ['OWNER'],
  }).startsWith('A'));
});

test('第6组 · 有错误码无角色的归 B 类', () => {
  assert.ok(verifiabilityOf({
    text: '| 类型无写权限 | `403 PERMISSION_DENIED` |', status: '403', errCode: 'PERMISSION_DENIED', roles: [],
  }).startsWith('B'));
});

test('第6组 · 设计原则类归 D 类（无可发请求）', () => {
  assert.ok(verifiabilityOf({
    text: '菜单不得比后端更严，需保持一致', status: null, errCode: null, roles: [],
  }).startsWith('D'));
});

test('第6组 · 错误码排查说明归 C 类（不是断言）', () => {
  assert.ok(verifiabilityOf({
    text: '| `PERMISSION_DENIED` | 档案层无权 | 查档案类型是否在 8 类内 |',
    status: null, errCode: 'PERMISSION_DENIED', roles: [],
  }).startsWith('C'));
});

/* ==========================================================================
 * 第 8 组 · main() 的接线：归一化器必须收到 text 而不是整个 claim
 *
 * 【为什么单独一组】开发中踩过的 bug 就在这里：
 *   `严格: normalizeStrict` 直接传函数引用，循环里传的是 claim 对象，
 *   String(claim) = "[object Object]" → 所有断言塌成一个 key，
 *   报告显示「唯一 1 条」。而第 1~7 组只测了函数本身，测不到这个接线错误
 *   —— 反向验证时「改回传对象，单测却全绿」才发现的。
 *
 * 所以必须端到端跑一次 main()，断言它输出的唯一数远大于 1。
 * ======================================================================== */

test('第8组 · main() 端到端：多个不同断言必须产生多个唯一 key', () => {
  // 直接跑真实脚本的子进程，读它末行的「唯一 N 条」。
  // 这样能覆盖 main() 里的接线（归一化器收到的是 text 还是 claim），
  // 而不只是测函数本身。
  const out = execFileSync('node', ['scripts/dedup_acl_claims_20261211.mjs'], {
    encoding: 'utf8', cwd: process.cwd(),
  });
  const m = out.match(/严格\s+唯一\s+(\d+)\s+条/);
  assert.ok(m, `输出里找不到「严格 唯一 N 条」：\n${out.slice(0, 400)}`);
  const unique = Number(m[1]);
  // 仓库里 621 条断言，若接线错了会塌成 1 条或很少几条
  assert.ok(unique > 100,
    `唯一数只有 ${unique} 条 —— 归一化器很可能收到了 claim 对象（[object Object]）而不是 text`);
});


test('第7组 · 各种怪输入都不抛异常', () => {
  const weird = ['', ' ', '\u0000', '-', '|||', '```', '中文'.repeat(500)];
  for (const w of weird) {
    assert.doesNotThrow(() => normalizeStrict(w));
    assert.doesNotThrow(() => normalizeLoose(w));
    assert.doesNotThrow(() => themeOfText(w));
  }
  assert.doesNotThrow(() => fingerprintOf({ text: '' }));
  assert.doesNotThrow(() => verifiabilityOf({ text: '', status: null, errCode: null, roles: [] }));
});
