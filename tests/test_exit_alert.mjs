/**
 * tests/test_exit_alert.mjs · 按退出码告警
 *
 * 守四件事：
 *   ① 映射正确：0 不告警，1/2/3 分级正确，未知码 CRITICAL
 *   ② 内容完整：脚本名 / 退出码 / 时间 / 简要错误信息都在
 *   ③ 去重有效：同 key 在 TTL 内只发一次；换 brief 视为新问题
 *   ④ 旁路安全：告警出错不影响退出码
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EXIT_ALERT_MAP, ALERT_DEDUPE_TTL_MS,
  resolveExitAlert, buildExitAlert, shouldSendAlert, deliverAlert,
} from '../shared/exit_alert.js';

const TMP = [];
const tmpDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'exit_alert_'));
  TMP.push(d);
  return d;
};

after(() => { for (const d of TMP) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } } });

/* ============================================================
 * 一、退出码映射
 * ============================================================ */

test('0 = 成功：不告警（notify=false）', () => {
  const r = resolveExitAlert(0);
  assert.equal(r.level, 'OK');
  assert.equal(r.notify, false);
  assert.equal(r.code, 0);
});

test('1 = 连接失败/参数错误：ERROR 且告警', () => {
  const r = resolveExitAlert(1);
  assert.equal(r.level, 'ERROR');
  assert.equal(r.notify, true);
  assert.ok(r.detail.includes('云') || r.detail.includes('参数'));
});

test('2 = 组数已变化：WARN 且告警', () => {
  const r = resolveExitAlert(2);
  assert.equal(r.level, 'WARN');
  assert.equal(r.notify, true);
  assert.ok(r.detail.includes('30 组'), '应提醒规格常量按 30 组写死');
});

test('3 = 数据异常：ERROR 且告警', () => {
  const r = resolveExitAlert(3);
  assert.equal(r.level, 'ERROR');
  assert.equal(r.notify, true);
});

test('未知退出码 → CRITICAL（说明脚本本身出问题）', () => {
  for (const c of [4, 9, 137, -1, 'abc']) {
    const r = resolveExitAlert(c);
    assert.equal(r.level, 'CRITICAL', `${c} 应为 CRITICAL`);
    assert.equal(r.notify, true);
  }
});

test('映射表覆盖脚本实际用到的全部退出码', () => {
  /* migrate_m3_seats.mjs 监测模式 return 0/1/2/3 —— 四个都必须在表里 */
  for (const c of [0, 1, 2, 3]) {
    assert.ok(Object.prototype.hasOwnProperty.call(EXIT_ALERT_MAP, c), `缺少退出码 ${c} 的映射`);
  }
});

/* ============================================================
 * 二、告警内容
 * ============================================================ */

test('告警含脚本名 / 退出码 / 时间 / 简要错误信息', () => {
  const at = '2026-12-08T12:00:00.000Z';
  const a = buildExitAlert({ scriptName: 'migrate_m3_seats.mjs', code: 1, stderrTail: '[失败] 无法读取云端：ECONNREFUSED', at });

  assert.equal(a.script, 'migrate_m3_seats.mjs');
  assert.equal(a.exitCode, 1);
  assert.equal(a.at, at);
  assert.equal(a.level, 'ERROR');
  assert.ok(a.brief.includes('ECONNREFUSED'), `brief 应含真实错误，实际：${a.brief}`);
});

test('brief 优先取带标记的错误行，而非最后一行杂音', () => {
  const tail = [
    '=== 项目组数监测 ===',
    '载入云端全量（分页）... ',
    '[失败] 无法读取云端：timeout',
    'some trailing noise',
  ].join('\n');
  const a = buildExitAlert({ scriptName: 'x.mjs', code: 1, stderrTail: tail });
  assert.ok(a.brief.includes('timeout'), a.brief);
  assert.ok(!a.brief.includes('trailing noise'), '不该取到无关尾行');
});

test('brief 去掉方括号前缀，且长度受控', () => {
  const a = buildExitAlert({ scriptName: 'x.mjs', code: 1, stderrTail: '[参数错误] --interval 的值必须是十进制正整数' });
  assert.ok(!a.brief.startsWith('['), '应去掉 [参数错误] 前缀');
  assert.ok(a.brief.length <= 200);
});

test('无 stderr 时 brief 回退到 summary，不为空且不等于 detail', () => {
  const a = buildExitAlert({ scriptName: 'x.mjs', code: 3, stderrTail: '' });
  assert.ok(a.brief.length > 0, 'brief 不应为空');
  assert.notEqual(a.brief, a.detail, 'brief 与 detail 必须承担不同职责，不能相同');
});

test('所有退出码：无 stderr 时 brief 与 detail 都必须不同', () => {
  /* 这是本文件最重要的一条 —— 修的就是「brief === detail」这个缺陷。
     退出码 2 走正常业务分支、不写 stderr，最容易触发该问题。 */
  for (const code of [0, 1, 2, 3, 4, 9, 137]) {
    const a = buildExitAlert({ scriptName: 'x.mjs', code, stderrTail: '' });
    assert.notEqual(
      a.brief, a.detail,
      `导出码 ${code} 的 brief 与 detail 相同（均为「${a.brief}」），信息层级丢失`,
    );
  }
});

/* ---- brief 取值链：三档分支逐一覆盖，且不得有「空字符串兜底」 ---- */

test('brief 分支①：有 stderr → 用真实错误行（优先级最高）', () => {
  const a = buildExitAlert({
    scriptName: 'x.mjs', code: 1,
    stderrTail: '[失败] 无法读取云端：ECONNREFUSED',
  });
  assert.equal(a.brief, '无法读取云端：ECONNREFUSED', '应取 stderr 中的错误行（已去掉方括号前缀）');
});

test('brief 分支①：有 stderr 时即便 summary 存在，也优先用 stderr', () => {
  const a = buildExitAlert({
    scriptName: 'x.mjs', code: 2,
    stderrTail: '[中止] 检测到组数减少 PG-031',
  });
  assert.ok(a.brief.includes('PG-031'), '真实错误行应压过通用 summary');
  assert.notEqual(a.brief, '云端项目组数量与基线不再一致', '不应回退到 summary');
});

test('brief 分支②：无 stderr → 用该退出码的 summary', () => {
  const a = buildExitAlert({ scriptName: 'x.mjs', code: 2, stderrTail: '' });
  assert.equal(a.brief, '云端项目组数量与基线不再一致', '应使用码 2 的 summary');
  assert.notEqual(a.brief, a.detail, 'summary 与 detail 必须是不同内容');
});

test('brief 分支②：每个退出码无 stderr 时都取到非空 summary', () => {
  for (const code of [0, 1, 2, 3]) {
    const a = buildExitAlert({ scriptName: 'x.mjs', code, stderrTail: '' });
    assert.ok(a.brief.length > 0, `退出码 ${code} 的 brief 不应为空`);
    assert.ok(!a.brief.includes('\n'), 'brief 必须是单行');
  }
});

test('brief 分支③：无 stderr 且 summary 为空 → 回退到 title', () => {
  const a = buildExitAlert({
    scriptName: 'x.mjs', code: 99, stderrTail: '',
    definition: { level: 'WARN', notify: true, title: '自定义标题', summary: '', detail: '展开说明内容' },
  });
  assert.equal(a.brief, '自定义标题', 'summary 为空时应回退到 title');
  assert.equal(a.exitCode, 99, '注入定义时 exitCode 仍应保留');
});

test('brief 永不为空字符串、永不为 undefined —— 不存在空值兜底', () => {
  /* 这是「移除 || '' 兜底」的核心验证：
     无论哪种组合，brief 都必须是一个有内容的字符串。 */
  const cases = [
    { stderrTail: '[失败] 真实错误', code: 1 },
    { stderrTail: '', code: 1 },
    { stderrTail: '', code: 2 },
    { stderrTail: '', code: 3 },
    { stderrTail: '', code: 0 },
    { stderrTail: '', code: 137 },
    { stderrTail: '\n\n   \n', code: 2 },
    {
      stderrTail: '', code: 99,
      definition: { level: 'WARN', notify: true, title: '仅剩标题', summary: '', detail: '' },
    },
  ];

  for (const c of cases) {
    const a = buildExitAlert({ scriptName: 'x.mjs', ...c });
    assert.equal(typeof a.brief, 'string', `code=${c.code} 的 brief 应为字符串`);
    assert.notEqual(a.brief, '', `code=${c.code} 的 brief 不得为空字符串`);
    assert.ok(a.brief.length > 0, `code=${c.code} 的 brief 应有内容`);
  }
});

test('brief 分支③：detail 也为空时仍不影响 brief 的可用性', () => {
  const a = buildExitAlert({
    scriptName: 'x.mjs', code: 98, stderrTail: '',
    definition: { level: 'WARN', notify: true, title: '兜底标题', summary: '', detail: '' },
  });
  assert.equal(a.brief, '兜底标题');
  assert.equal(a.detail, '');
});

test('brief 三档分支的取值互斥：不该同时命中多个来源', () => {
  /* stderr 优先 → summary → title。用三个能区分的输入验证互斥关系。 */
  const withStderr = buildExitAlert({ scriptName: 'x.mjs', code: 2, stderrTail: '[中止] 特定错误串' });
  const withSummary = buildExitAlert({ scriptName: 'x.mjs', code: 2, stderrTail: '' });
  const withTitle = buildExitAlert({
    scriptName: 'x.mjs', code: 2, stderrTail: '',
    definition: { level: 'WARN', notify: true, title: '唯一标题', summary: '', detail: 'd' },
  });

  assert.ok(withStderr.brief.includes('特定错误串'));
  assert.equal(withSummary.brief, '云端项目组数量与基线不再一致');
  assert.equal(withTitle.brief, '唯一标题');

  const set = new Set([withStderr.brief, withSummary.brief, withTitle.brief]);
  assert.equal(set.size, 3, '三种来源应产生三个不同结果');
});

test('brief 是精炼概括（短），detail 是展开说明（长）', () => {
  for (const code of [1, 2, 3]) {
    const a = buildExitAlert({ scriptName: 'x.mjs', code, stderrTail: '' });
    assert.ok(a.brief.length <= 60, `退出码 ${code} 的 brief 应简短（实际 ${a.brief.length} 字）`);
    assert.ok(
      a.detail.length > a.brief.length,
      `退出码 ${code} 的 detail 应比 brief 更详细（brief ${a.brief.length} 字 / detail ${a.detail.length} 字）`,
    );
  }
});

test('detail 应含可操作的排查指引，而非空泛描述', () => {
  const a1 = buildExitAlert({ scriptName: 'x.mjs', code: 1, stderrTail: '' });
  assert.ok(a1.detail.includes('代理') || a1.detail.includes('cloud.json'), '退出码 1 应指向具体排查点');

  const a2 = buildExitAlert({ scriptName: 'x.mjs', code: 2, stderrTail: '' });
  assert.ok(a2.detail.includes('30'), '退出码 2 应说明规格常量按 30 组写死');
  assert.ok(a2.detail.includes('group-count-changes.ndjson'), '应指向变更明细文件');

  const a3 = buildExitAlert({ scriptName: 'x.mjs', code: 3, stderrTail: '' });
  assert.ok(a3.detail.includes('重复') || a3.detail.includes('code'), '退出码 3 应说明具体数据问题');
});

test('有 stderr 时 brief 用真实错误行，detail 仍是该退出码的展开说明', () => {
  const a = buildExitAlert({
    scriptName: 'x.mjs', code: 1,
    stderrTail: '[失败] 无法读取云端：ECONNREFUSED',
  });
  assert.ok(a.brief.includes('ECONNREFUSED'), 'brief 应为真实错误');
  assert.ok(!a.detail.includes('ECONNREFUSED'), 'detail 不该混入本次偶发信息');
  assert.ok(a.detail.includes('代理') || a.detail.includes('cloud.json'), 'detail 仍是通用排查指引');
  assert.notEqual(a.brief, a.detail);
});

test('shouldNotify 与映射一致', () => {
  assert.equal(buildExitAlert({ scriptName: 'x', code: 0 }).shouldNotify, false);
  for (const c of [1, 2, 3, 99]) {
    assert.equal(buildExitAlert({ scriptName: 'x', code: c }).shouldNotify, true, `${c} 应告警`);
  }
});

/* ============================================================
 * 三、去重
 * ============================================================ */

test('退出码 0 直接跳过，不写状态', () => {
  const dir = tmpDir();
  const st = path.join(dir, 'st.json');
  const alert = buildExitAlert({ scriptName: 'x.mjs', code: 0 });
  const r = shouldSendAlert({ stateFile: st, alert });
  assert.equal(r.send, false);
  assert.ok(r.reason.includes('无需告警'));
  assert.equal(fs.existsSync(st), false, '不应创建状态文件');
});

test('首次发；TTL 内再发同一告警被抑制', () => {
  const dir = tmpDir();
  const st = path.join(dir, 'st.json');
  const alert = buildExitAlert({ scriptName: 'x.mjs', code: 2, stderrTail: '[变化] 组数增加' });
  const t0 = 1_000_000;

  const a = shouldSendAlert({ stateFile: st, alert, now: t0 });
  assert.equal(a.send, true, '首次应发');

  const b = shouldSendAlert({ stateFile: st, alert, now: t0 + 60_000 });
  assert.equal(b.send, false, 'TTL 内应抑制');
  assert.ok(b.reason.includes('静默期'));

  const c = shouldSendAlert({ stateFile: st, alert, now: t0 + ALERT_DEDUPE_TTL_MS + 1 });
  assert.equal(c.send, true, '超过 TTL 应重发');
});

test('同一退出码但不同错误信息 → 视为新问题，应发', () => {
  const dir = tmpDir();
  const st = path.join(dir, 'st.json');
  const t0 = 1_000_000;

  const a1 = buildExitAlert({ scriptName: 'x.mjs', code: 1, stderrTail: '[失败] 连接超时' });
  const a2 = buildExitAlert({ scriptName: 'x.mjs', code: 1, stderrTail: '[参数错误] --interval=abc' });

  assert.equal(shouldSendAlert({ stateFile: st, alert: a1, now: t0 }).send, true);
  assert.equal(shouldSendAlert({ stateFile: st, alert: a2, now: t0 + 1000 }).send, true, '错误内容不同，不该被去重吞掉');
});

test('不同脚本同名告警互不影响', () => {
  const dir = tmpDir();
  const st = path.join(dir, 'st.json');
  const t0 = 1_000_000;
  const a1 = buildExitAlert({ scriptName: 'a.mjs', code: 2, stderrTail: '[x] 同' });
  const a2 = buildExitAlert({ scriptName: 'b.mjs', code: 2, stderrTail: '[x] 同' });
  assert.equal(shouldSendAlert({ stateFile: st, alert: a1, now: t0 }).send, true);
  assert.equal(shouldSendAlert({ stateFile: st, alert: a2, now: t0 }).send, true, '不同脚本应各自告警');
});

test('状态文件损坏 → 退化为「每次都发」，不漏报', () => {
  const dir = tmpDir();
  const st = path.join(dir, 'st.json');
  fs.writeFileSync(st, 'not json {{{', 'utf8');
  const alert = buildExitAlert({ scriptName: 'x.mjs', code: 2, stderrTail: '[变化]' });
  const r = shouldSendAlert({ stateFile: st, alert, now: 1_000_000 });
  assert.equal(r.send, true, '损坏时应放行而非抑制');
});

test('状态文件不会无限增长：过期条目被清理', () => {
  const dir = tmpDir();
  const st = path.join(dir, 'st.json');
  const t0 = 1_000_000;
  shouldSendAlert({ stateFile: st, alert: buildExitAlert({ scriptName: 'x', code: 2, stderrTail: 'A' }), now: t0 });
  shouldSendAlert({ stateFile: st, alert: buildExitAlert({ scriptName: 'x', code: 2, stderrTail: 'B' }), now: t0 + 1000 });

  /* 4 倍 TTL 之后，旧条目应被清掉 */
  shouldSendAlert({ stateFile: st, alert: buildExitAlert({ scriptName: 'x', code: 2, stderrTail: 'C' }), now: t0 + ALERT_DEDUPE_TTL_MS * 4 + 5000 });
  const state = JSON.parse(fs.readFileSync(st, 'utf8'));
  assert.ok(Object.keys(state).length <= 2, `过期条目应被清理，实际剩 ${Object.keys(state).length} 条`);
});

/* ============================================================
 * 四、投递
 * ============================================================ */

test('无任何通知配置时，至少写归档文件，且不报错', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'alerts.ndjson');
  const alert = buildExitAlert({ scriptName: 'x.mjs', code: 2, stderrTail: '[变化]' });
  const r = await deliverAlert({ alert, alertFile: file, env: {} });

  assert.deepEqual(r.channels, ['file']);
  assert.equal(r.ok, true);
  // 归一化行尾：归档文件由本程序写入，行尾为 \n；此处防御 CRLF 环境或平台差异
  const lines = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).exitCode, 2);
});

test('告警永久归档：多次投递追加而非覆盖', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'alerts.ndjson');
  for (const code of [2, 3]) {
    await deliverAlert({ alert: buildExitAlert({ scriptName: 'x.mjs', code, stderrTail: '[x]' }), alertFile: file, env: {} });
  }
  // 归一化行尾：归档文件由本程序写入，行尾为 \n；此处防御 CRLF 环境或平台差异
  const lines = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim().split('\n');
  assert.equal(lines.length, 2, '应追加两条');
});

test('webhook 配置非法/不可达时，不影响归档文件已写入', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'alerts.ndjson');
  const alert = buildExitAlert({ scriptName: 'x.mjs', code: 2, stderrTail: '[x]' });
  const r = await deliverAlert({ alert, alertFile: file, env: { ALERT_WEBHOOK_URL: 'http://127.0.0.1:1/none' } });
  assert.ok(r.channels.includes('file'), '归档通道必须成功');
  assert.equal(fs.existsSync(file), true);
});
