/**
 * tests/test_extract_acl_claims_20261211.mjs
 * 权限断言提取器的判据单测
 *
 * ============================================================================
 * 一、为什么这个脚本必须单测
 * ============================================================================
 * 提取器的判据全是「词表 + 正则」。这类判据有两个典型失效方式：
 *
 *   ① **过宽**：把说明性文字也当断言 → 清单被稀释，没人愿意看
 *      实测第一版 1036 条 ASSERT 里 642 条（62%）是「打通的权限链路」这类叙述。
 *
 *   ② **过窄**：把真断言漏掉 → 清单看起来"没问题"，实际没覆盖
 *
 * 两种失效在「跑一遍看看」时都发现不了 —— 过宽只是数量多，过窄只是数量少，
 * 没有一个自然的标准告诉你看错了。所以必须用**固定样本**逐条断言三档归属。
 *
 * ============================================================================
 * 二、测什么 / 不测什么
 * ============================================================================
 * 测：classifyLine() 对每条样本给出的 tier（ASSERT / UNSURE / EXCLUDED）是否符合预期。
 * 不测：整篇扫描的汇总数字（那随文档增删而变，写死会天天红）。
 *
 * 样本全部来自 docs/ 里的**真实行**，不是编造的。编造的样本容易自行其是 ——
 * 测得再绿也不能说明真实文档处理得对。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  classifyLine,
  stripFalseStatus,
  scanFile,
} from '../scripts/extract_acl_claims_20261211.mjs';

const OUT = { inCodeBlock: false };
const IN = { inCodeBlock: true };

/** 便捷断言：tier 必须等于期望，失败时把理由打出来 */
function expectTier(line, tier, ctx = OUT, label = '') {
  const r = classifyLine(line, ctx);
  assert.equal(r.tier, tier,
    `${label ? `[${label}] ` : ''}期望 ${tier}，实际 ${r.tier}\n`
    + `  行：${line}\n`
    + `  理由：${r.reasons.join('；') || '(无)'}`);
  return r;
}

/* ==========================================================================
 * 第 1 组 · stripFalseStatus：行号里的 403 不是 HTTP 403
 * ======================================================================== */

test('第1组 · stripFalseStatus 抹掉「文件名:行号」', () => {
  // 实测本仓库有 63 处这类引用，不处理会产生 63 条假断言
  assert.equal(
    stripFalseStatus('| `shared/engine.js:4033` | session 实际写入位置 |'),
    '| `〈文件行号〉` | session 实际写入位置 |',
  );

  // 【这条曾经写成空断言】原写法是
  //   assert.ok(!/\b403\b/.test(stripFalseStatus(...) === undefined ? '' : ''));
  // 三元的两个分支都是 ''，恒真。是反向验证时"删掉抹除规则却不变红"才发现的。
  // 现在直接断言抹除后的字符串里确实没有独立的 403。
  const stripped = stripFalseStatus('见 engine.js:4033 第 403 行');
  // 行号里那个 403 必须被抹掉：
  assert.ok(!/engine\.js:4033/.test(stripped), `行号应被抹除，实际：${stripped}`);
  // 而句子里独立出现的 403 必须留下（那是真的状态码）：
  assert.ok(/\b403\b/.test(stripped),
    `独立的 403 不应被抹掉，否则会漏掉真断言。实际：${stripped}`);
  // 精确比对：抹完应只剩后面那个 403
  assert.equal(stripped, '见 〈文件行号〉 第 403 行');
});

test('第1组 · stripFalseStatus 抹掉 URL 版本号里的数字', () => {
  // /v403 不是 HTTP 403
  assert.ok(!/\b403\b/.test(stripFalseStatus('请求 /api/v403/users')));
  // 但 /v2 这种也要抹（否则 2 不是状态码，只是别被误当 200 系）
  assert.ok(stripFalseStatus('/api/v2/agents').includes('〈版本〉'));
});

test('第1组 · stripFalseStatus 不误伤真正的 403', () => {
  // 这是最关键的一条：抹除规则不能把真状态码也抹了
  assert.ok(/\b403\b/.test(stripFalseStatus('返回 403 PERMISSION_DENIED')));
  assert.ok(/\b409\b/.test(stripFalseStatus('| 窗口已锁定 | `409 WINDOW_LOCKED` |')));
});

/* ==========================================================================
 * 第 2 组 · 真断言必须进 ASSERT
 * ======================================================================== */

test('第2组 · 带状态码 + 角色的表格行 → ASSERT', () => {
  expectTier('| 席位不在本组 | `403 ESTIMATE_FORBIDDEN` |', 'ASSERT', OUT, '表格断言');
});

test('第2组 · 排他断定句「仅 X 可」→ ASSERT', () => {
  expectTier('| 写 `acceptance` | 仅 ADMIN（D-03 红线）|', 'ASSERT', OUT, '仅ADMIN');
});

test('第2组 · 「无 AI_DOC → 403」这种带箭头的结论 → ASSERT', () => {
  expectTier('- **写权限：`ARCHIVE_WRITE_ROLES` 全表无 AI_DOC → 403**', 'ASSERT', OUT, '白名单无=403');
});

test('第2组 · 白名单明确排除某角色 → ASSERT', () => {
  expectTier(
    "`canMoneyArchive()` 的白名单是 `['ADMIN','OWNER','DESIGN']` —— **AI_DOC 不在其中**。",
    'ASSERT', OUT, '白名单排除',
  );
});

test('第2组 · 带「应 403」的验证步骤 → ASSERT', () => {
  expectTier('1. **AI_DOC 跨组越权**：用 PG-001 席位账号归档 PG-002 的档案 → 应 403',
    'ASSERT', OUT, '验证步骤');
});

/* ==========================================================================
 * 第 3 组 · 说明性文字不能进 ASSERT（第一版的主要 bug）
 * ======================================================================== */

test('第3组 · 「打通了权限链路」是描述改动，不是断言', () => {
  const r = expectTier('| 本次改动 | 打通 AI 资料员的档案写权限链路（此前断裂） |',
    'EXCLUDED', OUT, '描述改动');
  assert.ok(/泛权限词/.test(r.reasons[0]),
    `理由应指出"只有泛权限词"，实际：${r.reasons[0]}`);
});

test('第3组 · 「为什么前置条件已满足」是解释设计，不是断言', () => {
  expectTier(
    '**为什么「写 ⊆ 读」的前置条件已满足**：`canWriteArchive` 首行强制写必须有读权限。',
    'EXCLUDED', OUT, '解释设计',
  );
});

test('第3组 · 「为什么不是 423」在解释编号分配，不是断言', () => {
  // 实测这条曾误进 ASSERT
  const r = expectTier(
    '> **为什么不是 423**：本项目 `423` 专用于 `ACCOUNT_LOCKED`（登录失败次数超限锁定），',
    'UNSURE', OUT, '解释编号',
  );
  assert.ok(/解释\/边界说明/.test(r.reasons.join('；')),
    `理由应点到"解释/边界说明"，实际：${r.reasons.join('；')}`);
});

test('第3组 · 「与本节职责无关」在划范围，不是断言', () => {
  expectTier(
    '| 未补 `MATRIX` | AI 角色对 `/api/budgets` 等仍 403。这属于 v1 旧体系，与本节职责无关 |',
    'UNSURE', OUT, '划范围',
  );
});

test('第3组 · 「仅供应商结算变更清单」讲覆盖范围，不是权限', () => {
  // 实测踩到：这条曾被判 ASSERT，因为「仅 + 供应商」命中了排他模式，
  // 但语境是"这份表格覆盖谁"，不是"谁能操作"
  const r = expectTier('| 要逐条勾选执行 | **XLSX**（仅供应商结算变更清单）|',
    'EXCLUDED', OUT, '范围语境');
  assert.ok(/范围\/统计语境/.test(r.reasons[0]), `理由应点到范围语境，实际：${r.reasons[0]}`);
});

test('第3组 · 「只有 11 个 / 一个端点都没有」是数量统计，不是权限', () => {
  // 实测踩到：这条曾被判 ASSERT，因为命中「只有 11 个」。
  // 句中有「能写入」，所以一开始的 hasActionWord 判断也被绕过 —— 加 isCountPhrase 才修好
  const r = expectTier(
    '> 123 个端点里，能写入"预算/合约以外业务对象"的专用端点只有 11 个。窗口、席位、档位——**一个端点都没有**。',
    'EXCLUDED', OUT, '数量统计');
  assert.ok(/数量统计/.test(r.reasons[0]), `理由应点到数量统计，实际：${r.reasons[0]}`);
});

test('第3组 · 但「仅 ADMIN」这类真排他要保住（避免修过头）', () => {
  // 上面两条是"收紧"，这条防止收紧过头把真断言也排掉
  expectTier('| 封存 | 封存仅 ADMIN |', 'ASSERT', OUT, '真排他保活');
  expectTier('| 写 acceptance | 仅 ADMIN（D-03 红线）|', 'ASSERT', OUT, '真排他保活2');
});

/* ==========================================================================
 * 第 4 组 · 代码块：只有含权限信号的才值得人看
 * ======================================================================== */

test('第4组 · 代码块内的普通 import → EXCLUDED（不是 UNSURE）', () => {
  // 第一版这里判 UNSURE，累计 4033 条，把清单淹了
  expectTier("import fs from 'node:fs';", 'EXCLUDED', IN, '块内import');
});

test('第4组 · 代码块内的 curl 命令 → EXCLUDED', () => {
  expectTier("curl -X POST http://127.0.0.1:4174/api/v2/budget/books -d '{}'",
    'EXCLUDED', IN, '块内curl无状态码');
});

test('第4组 · 代码块内的示例响应含 403 → UNSURE（值得人看）', () => {
  const r = expectTier('→ 403 ESTIMATE_FORBIDDEN（非本组 AI 预算员/设计）', 'UNSURE', IN, '块内示例响应');
  assert.ok(r.reasons.some((x) => /代码块内/.test(x)));
});

test('第4组 · 代码块内有端点无状态码 → UNSURE（可能是请求示例）', () => {
  expectTier('POST /api/v2/budget/window/PG-001/estimate', 'UNSURE', IN, '块内端点');
});

/* ==========================================================================
 * 第 5 组 · 历史 / 待办语境必须降档
 * ======================================================================== */

test('第5组 · 「已更正」的旧结论 → UNSURE', () => {
  const r = expectTier('| `GET /api/v2/agents` 无角色限制（2026-12-10 14:40 已更正：实测 403）|',
    'UNSURE', OUT, '已更正');
  assert.ok(r.reasons.some((x) => /历史\/更正语/.test(x)));
});

test('第5组 · 「待办」里的权限描述 → UNSURE', () => {
  expectTier('| 待办：补齐 AI_DOC 对 documents 的写权限，当前返回 403 |', 'UNSURE', OUT, '待办');
});

/* ==========================================================================
 * 第 6 组 · 边界：不该炸、不该静默
 * ======================================================================== */

test('第6组 · 空行 / 分隔线 / 标题 → EXCLUDED', () => {
  expectTier('', 'EXCLUDED', OUT, '空行');
  expectTier('──────', 'EXCLUDED', OUT, '分隔线');
  expectTier('## 五、权限小结', 'EXCLUDED', OUT, '标题');
});

test('第6组 · 只有状态码没有主体 → UNSURE（不硬判成断言）', () => {
  const r = expectTier('| 组不存在 | `404 GROUP_NOT_FOUND` |', 'UNSURE', OUT, '无主体');
  assert.ok(r.reasons.some((x) => /未指明主体/.test(x)));
});

test('第6组 · 任何输入都不抛异常', () => {
  const weird = [
    '\u0000\u0001', '   ', '\t\t', '```', '~~~js',
    '权限'.repeat(500),
    '|'.repeat(100),
    '```\n403\n```',
  ];
  for (const w of weird) {
    assert.doesNotThrow(() => classifyLine(w, OUT), `输入：${JSON.stringify(w.slice(0, 20))}`);
    assert.doesNotThrow(() => classifyLine(w, IN), `（块内）输入：${JSON.stringify(w.slice(0, 20))}`);
  }
});

/* ==========================================================================
 * 第 7 组 · scanFile 的代码块状态机
 * ======================================================================== */

test('第7组 · 代码块开合能被正确跟踪', () => {
  // 注意：这里用顶部静态 import 的 fs，不能在同步回调里 await import()
  // —— node:test 的 test() 回调是同步的，里面写 await 会 SyntaxError。
  const tmp = new URL('./.tmp_fence_test.md', import.meta.url);
  fs.writeFileSync(tmp, [
    '## 标题',
    '正文 403 PERMISSION_DENIED',
    '```js',
    'const x = 1;',
    '```',
    '再正文 403 ESTIMATE_FORBIDDEN',
  ].join('\n'), 'utf8');
  try {
    const { lines } = scanFile(fileURLToPath(tmp), 'tmp.md');
    const body1 = lines.find((l) => l.line === 2);
    const inBlock = lines.find((l) => l.line === 4);
    const body2 = lines.find((l) => l.line === 6);
    assert.equal(body1.tier, 'ASSERT', '块外正文应是 ASSERT');
    assert.equal(inBlock.tier, 'EXCLUDED', '块内普通代码应是 EXCLUDED');
    assert.equal(body2.tier, 'ASSERT', '闭合后的正文应恢复 ASSERT');
  } finally {
    fs.unlinkSync(fileURLToPath(tmp));
  }
});

/* ==========================================================================
 * 第 8 组 · 反向验证：判据真的在起作用
 * ======================================================================== */

test('第8组 · 反向验证：把断定语换成泛词，必须从 ASSERT 掉下来', () => {
  // 这条是"判据不是永真"的证明
  const strong = classifyLine('| 写 acceptance | 仅 ADMIN（红线）|', OUT);
  assert.equal(strong.tier, 'ASSERT', '前提：带排他断定的应是 ASSERT');

  const weak = classifyLine('| 写 acceptance | 有权限问题，需评估 |', OUT);
  assert.notEqual(weak.tier, 'ASSERT',
    `去掉排他断定后不应仍是 ASSERT，实际 ${weak.tier}`);
});

test('第8组 · 反向验证：给断言补上状态码，必须升到 ASSERT', () => {
  const before = classifyLine('| 席位不在本组 | 需要检查 |', OUT);
  assert.notEqual(before.tier, 'ASSERT', '前提：无状态码无断定时不应是 ASSERT');

  const after = classifyLine('| 席位不在本组 | `403 ESTIMATE_FORBIDDEN` |', OUT);
  assert.equal(after.tier, 'ASSERT', '补上状态码+errCode 后应是 ASSERT');
});
