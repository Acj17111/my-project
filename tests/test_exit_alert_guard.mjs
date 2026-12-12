/**
 * tests/test_exit_alert_guard.mjs · 告警模块的架构护栏
 *
 * 【为什么单独一个文件】
 * 这是「防止回退」的守护测试，与被测行为本身无关，单独成文件更清晰：
 * 一旦它变红，说明有人动了 brief 的取值链设计，而不是功能出错。
 *
 * 【守什么】
 * brief 的取值链曾出过两次问题：
 *   ① 早期 brief 回退到 detail → 退出码 2 出现 brief === detail（提交 5228d5d 修复）
 *   ② 更早用空字符串收尾      → 可能产生空值，退化成空去重 key（提交 bb44612 修复）
 * 两次都是在「顺手加个兜底」的语境下引入的。
 * 行为断言只覆盖已知输入，这里再加源码静态检查，直接禁止这两种写法回来。
 *
 * 【底线】
 * brief = stderr 真实错误行 → 该退出码 summary → title
 * 不含 detail，不含空字符串。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT_ALERT_MAP, buildExitAlert } from '../shared/exit_alert.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 行尾归一化：本用例用正则匹配源码文本形状，源码在 eol=crlf 下会是 \r\n，
// 使 ",\n" 之类的字面模式失配。读入后统一为 LF，与本仓 eol 约定解耦。
const ALERT_SRC = fs
  .readFileSync(path.join(HERE, '..', 'shared', 'exit_alert.js'), 'utf8')
  .replace(/\r\n/g, '\n');

/** 取出 buildExitAlert 里 brief 的赋值表达式（右值部分） */
function briefAssignExpr() {
  const m = ALERT_SRC.match(/brief:\s*brief\s*\|\|[\s\S]{0,120}?,\n/);
  assert.ok(m, '应能在源码里找到 brief 的赋值表达式');
  return m[0];
}

/* ============================================================
 * 一、取值链形状
 * ============================================================ */

test('护栏：brief 取值链必须是 stderr → summary → title', () => {
  const expr = briefAssignExpr();
  assert.ok(expr.includes('def.summary'), `取值链必须包含 summary，实际：${expr.trim()}`);
  assert.ok(expr.includes('def.title'), `取值链必须以 title 收尾，实际：${expr.trim()}`);
});

test('护栏：brief 取值链不得包含 detail', () => {
  const expr = briefAssignExpr();
  assert.ok(!expr.includes('def.detail'), `取值链混入了 detail，实际：${expr.trim()}`);
});

test("护栏：brief 不得用空字符串收尾（禁止 || ''）", () => {
  const expr = briefAssignExpr();
  assert.ok(
    !/\|\|\s*''/.test(expr),
    `brief 不得用空字符串兜底，实际：${expr.trim()}`,
  );
});

test('护栏：源码中不存在 brief 回退到 def.detail 的赋值', () => {
  const bad = /brief:\s*[^,\n]*\|\|\s*def\.detail/;
  assert.ok(
    !bad.test(ALERT_SRC),
    '检测到 brief 回退到 def.detail —— 这是 5228d5d 修掉的缺陷，不得回退',
  );
});

/* ============================================================
 * 二、映射表完整性
 * ============================================================ */

test('护栏：每个退出码都必须有非空 summary 与 detail', () => {
  const entries = Object.entries(EXIT_ALERT_MAP);
  assert.ok(entries.length >= 4, '映射表至少应覆盖 0/1/2/3');

  for (const [code, def] of entries) {
    assert.equal(typeof def.summary, 'string', `退出码 ${code} 缺少 summary 字段`);
    assert.ok(def.summary.trim().length > 0, `退出码 ${code} 的 summary 不能为空`);
    assert.equal(typeof def.detail, 'string', `退出码 ${code} 缺少 detail 字段`);
    assert.ok(def.detail.trim().length > 0, `退出码 ${code} 的 detail 不能为空`);
  }
});

test('护栏：summary 与 detail 对所有退出码都必须不同', () => {
  for (const [code, def] of Object.entries(EXIT_ALERT_MAP)) {
    assert.notEqual(def.summary, def.detail, `退出码 ${code} 的 summary 与 detail 相同，分层失效`);
  }
});

test('护栏：summary 应比 detail 短（一句话 vs 展开说明）', () => {
  for (const [code, def] of Object.entries(EXIT_ALERT_MAP)) {
    assert.ok(
      def.summary.length < def.detail.length,
      `退出码 ${code} 的 summary(${def.summary.length}) 应短于 detail(${def.detail.length})`,
    );
  }
});

/* ============================================================
 * 三、组合矩阵：brief 永不为空、永不等于 detail
 * ============================================================ */

test('护栏：任何退出码 + 任何 stderr 组合下，brief 非空且不等于 detail', () => {
  const tails = ['', '[失败] 真实错误', '\n\n', '   \n  ', '[中止] x\n[失败] y'];
  const codes = [0, 1, 2, 3, 42, 137];

  for (const code of codes) {
    for (const tail of tails) {
      const a = buildExitAlert({ scriptName: 'x.mjs', code, stderrTail: tail });
      const tag = `code=${code} tail=${JSON.stringify(tail)}`;
      assert.equal(typeof a.brief, 'string', `${tag}：brief 应为字符串`);
      assert.ok(a.brief.length > 0, `${tag}：brief 不得为空`);
      assert.notEqual(a.brief, a.detail, `${tag}：brief 不得等于 detail`);
    }
  }
});

test('护栏：注入空 summary 时 brief 落到 title，仍不等于 detail', () => {
  const a = buildExitAlert({
    scriptName: 'x.mjs',
    code: 97,
    stderrTail: '',
    definition: { level: 'WARN', notify: true, title: '仅存标题', summary: '', detail: '展开说明' },
  });
  assert.equal(a.brief, '仅存标题');
  assert.notEqual(a.brief, a.detail);
});

/* ============================================================
 * 四、A′ 时期的兜底常量不得回流到 brief
 * ============================================================ */

test('护栏：LEGACY_MEMBER_FALLBACK 只属于 memberCount 兜底，不得出现在告警 brief 链', () => {
  const expr = briefAssignExpr();
  assert.ok(!expr.includes('LEGACY_MEMBER_FALLBACK'), `brief 链混入了 A-prime 时期的兜底常量：${expr.trim()}`);
});
