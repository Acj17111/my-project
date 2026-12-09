/**
 * tests/test_instance_lease_v2.mjs · 单实例探测（登录锁定计数的多实例边界）
 *
 * ## 为什么需要这组测试
 * 登录失败计数是「读-改-写」，无原子性保障。多实例下攻击者把请求
 * 分散到不同实例，每个实例各计一部分，永远到不了阈值 ——
 * 锁定保护看似生效、实际形同虚设（详见 shared/engine.js 注释）。
 *
 * 改不成原子操作，至少要让系统不「静默地」跑在多实例下。
 * 本文件验证探测逻辑本身正确，且不会误伤正常的重启/测试场景。
 */
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OpsEngine } from '../shared/engine.js';

let t;
let dir;
let engine;

const mkEngine = (at = t) => new OpsEngine({ dataDir: dir, now: () => new Date(at).toISOString() });

before(() => {
  t = Date.parse('2026-12-09T10:00:00.000Z');
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_lease_'));
});

after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  // 每个用例清掉标记，从干净状态开始
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  engine = mkEngine();
});


/* ==========================================================================
 * 组 1 · 探测逻辑
 * ======================================================================== */

test('组1-1 首次启动：无标记 → 认领成功', () => {
  const r = engine.assertSingleInstance({ instanceId: 'A' });
  assert.equal(r.single, true);
  assert.equal(r.otherInstanceId, null);
  assert.match(r.reason, /认领/);
});

test('组1-2 探测后写入标记（instanceId + heartbeatAt）', () => {
  engine.assertSingleInstance({ instanceId: 'A' });
  const lease = engine.d._instanceLease;
  assert.ok(lease, '应写入 _instanceLease');
  assert.equal(lease.instanceId, 'A');
  assert.equal(lease.heartbeatAt, new Date(t).toISOString());
});

test('组1-3 同一实例重复探测：幂等，不算冲突', () => {
  // 目的：防止「自己和自己冲突」的误报。
  engine.assertSingleInstance({ instanceId: 'A' });
  const r = engine.assertSingleInstance({ instanceId: 'A' });
  assert.equal(r.single, true, '同 id 不应判定为多实例');
});

test('组1-4 另一实例心跳有效 → 判定多实例', () => {
  // 目的：这是核心场景 —— 两个进程共用一份存储。
  engine.assertSingleInstance({ instanceId: 'A' });
  engine.flush();

  const t2 = t + 3000; // 3 秒后
  const e2 = mkEngine(t2);
  const r = e2.assertSingleInstance({ instanceId: 'B' });

  assert.equal(r.single, false, '应判定为多实例并存');
  assert.equal(r.otherInstanceId, 'A');
  assert.match(r.reason, /多实例/);
});

test('组1-5 对方心跳已过 TTL → 视为已退出，认领成功', () => {
  // 目的：正常重启不能永久误报。上一个进程退出后心跳停止，
  // 超过 TTL 即视为已死。
  engine.assertSingleInstance({ instanceId: 'A' });
  engine.flush();

  const t2 = t + 120 * 1000; // 120 秒 > 默认 90 秒
  const e2 = mkEngine(t2);
  const r = e2.assertSingleInstance({ instanceId: 'B' });

  assert.equal(r.single, true, '心跳过期应可认领');
  assert.equal(r.otherInstanceId, null);
});

test('组1-6 自定义 TTL 生效', () => {
  // 目的：TTL 可配置，测试与不同部署节奏需要。
  engine.assertSingleInstance({ instanceId: 'A' });
  engine.flush();

  const t2 = t + 10 * 1000; // 10 秒
  const e2 = mkEngine(t2);

  // TTL = 5 秒 → 10 秒前的心跳已过期
  const rShort = e2.assertSingleInstance({ instanceId: 'B', instanceTtlMs: 5000 });
  assert.equal(rShort.single, true, 'TTL=5s 时 10s 前的心跳应视为过期');

  // 重置后再用 TTL = 60 秒 → 同样 10 秒前的心跳仍有效
  engine.assertSingleInstance({ instanceId: 'A' });
  engine.flush();
  const e3 = mkEngine(t2);
  const rLong = e3.assertSingleInstance({ instanceId: 'C', instanceTtlMs: 60000 });
  assert.equal(rLong.single, false, 'TTL=60s 时 10s 前的心跳仍应判定有效');
});

test('组1-7 心跳时间无法解析 → 视为已过期（保守放行）', () => {
  // 目的：脏数据不应把系统永久锁在「多实例」判定里。
  engine.d._instanceLease = { instanceId: 'X', heartbeatAt: 'not-a-date' };
  const r = engine.assertSingleInstance({ instanceId: 'A' });
  assert.equal(r.single, true, '无法解析的心跳应视为过期，允许认领');
});

test('组1-8 标记缺少 instanceId → 视为无主，可认领', () => {
  engine.d._instanceLease = { heartbeatAt: new Date(t).toISOString() };
  const r = engine.assertSingleInstance({ instanceId: 'A' });
  assert.equal(r.single, true);
});

test('组1-9 认领后标记更新为最新实例（租约归最新心跳者）', () => {
  // 目的：明确语义 —— 租约不是「首次持有者永久占有」。
  engine.d._instanceLease = { instanceId: 'A', heartbeatAt: new Date(t - 5000).toISOString() };
  const r = engine.assertSingleInstance({ instanceId: 'B' });
  assert.equal(r.single, false, '应报告与 A 并存');
  assert.equal(engine.d._instanceLease.instanceId, 'B', '标记应更新为 B');
});


/* ==========================================================================
 * 组 2 · 不误伤正常场景
 * ======================================================================== */

test('组2-1 文件模式（无 store）不触碰 flush，不报错', () => {
  // 目的：测试环境每个用例造一个引擎，走的是文件模式。
  // 探测必须可用，且不能因「没有云端 store」而抛异常。
  const r = engine.assertSingleInstance({ instanceId: 'A' });
  assert.equal(r.single, true);
});

test('组2-2 多引擎实例各自独立 dataDir → 互不影响', () => {
  // 目的：测试里常见「同时存在多个引擎」，但彼此数据隔离，
  // 不应互相判定为多实例。
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_lease2_'));
  try {
    const e1 = new OpsEngine({ dataDir: dir, now: () => new Date(t).toISOString() });
    const e2 = new OpsEngine({ dataDir: d2, now: () => new Date(t).toISOString() });
    const r1 = e1.assertSingleInstance({ instanceId: 'A' });
    const r2 = e2.assertSingleInstance({ instanceId: 'B' });
    assert.equal(r1.single, true, '独立存储的 A 应正常');
    assert.equal(r2.single, true, '独立存储的 B 也应正常，不应看到 A');
  } finally {
    fs.rmSync(d2, { recursive: true, force: true });
  }
});

test('组2-3 标记不进入公开用户数据（不泄露到前端）', () => {
  // 目的：_instanceLease 存在 d 的顶层 meta，不应被当成业务集合下发。
  engine.assertSingleInstance({ instanceId: 'A' });
  assert.equal(engine.d._instanceLease.instanceId, 'A');
  // 它不在任何用户/账号对象上 —— 用「账号对象无此字段」间接确认
  const u = (engine.d.users || [])[0];
  if (u) assert.equal(Object.prototype.hasOwnProperty.call(u, '_instanceLease'), false);
});

/* ==========================================================================
 * 组 3 · 同机重启 vs 跨机多实例（快速重启不误报）
 * ======================================================================== */

test('组3-1 标记写入 pid 与 host', () => {
  // 目的：这两个字段是「区分同机重启与跨机多实例」的依据。
  engine.assertSingleInstance({ instanceId: 'A' });
  const lease = engine.d._instanceLease;
  assert.equal(typeof lease.pid, 'number', '应记录 pid');
  assert.equal(lease.pid, process.pid, 'pid 应为当前进程');
  assert.equal(lease.host, os.hostname(), '应记录主机名');
});

test('组3-2 同机 + PID 已不存在 → 视为已退出，不告警', () => {
  // 目的：这是「快速重启」场景。实测过不加这条判断时，
  // 停服后 17 秒内重启必定刷一条「多实例并存」——
  // 而每次部署都是这个模式，告警会变成噪音。
  engine.assertSingleInstance({ instanceId: 'old' });
  engine.d._instanceLease.pid = 999999;          // 几乎必不存在的 PID
  engine.d._instanceLease.host = os.hostname();  // 同机
  engine.flush();

  const e2 = mkEngine(t + 17000);   // 17 秒后（TTL 内）
  const r = e2.assertSingleInstance({ instanceId: 'new' });

  assert.equal(r.single, true, '同机已死进程不应判为多实例');
  assert.equal(r.otherInstanceId, null);
});

test('组3-3 跨机 + 心跳有效 → 仍告警', () => {
  // 目的：不能因为加了同机判断就把真正的多实例部署漏掉。
  engine.assertSingleInstance({ instanceId: 'remote' });
  engine.d._instanceLease.host = 'another-server';  // 不同主机
  engine.d._instanceLease.pid = 12345;
  engine.flush();

  const e2 = mkEngine(t + 5000);
  const r = e2.assertSingleInstance({ instanceId: 'self' });

  assert.equal(r.single, false, '跨机多实例必须告警');
  assert.equal(r.otherInstanceId, 'remote');
});

test('组3-4 同机 + PID 仍存活 → 告警（真的有两个进程）', () => {
  // 目的：同机判断不能一刀切「同机就放行」——
  // 同机上跑两个进程共用一份存储，同样是多实例。
  engine.assertSingleInstance({ instanceId: 'sibling' });
  engine.d._instanceLease.pid = process.pid;     // 用一个确定存活的 PID（自己）
  engine.d._instanceLease.host = os.hostname();
  engine.flush();

  const e2 = mkEngine(t + 5000);
  // 注意：这里 selfId 必须不同，否则会被「同 id 不算冲突」先放行
  const r = e2.assertSingleInstance({ instanceId: 'another-proc' });

  assert.equal(r.single, false, '同机但 PID 存活，应判为多实例');
});

test('组3-5 标记缺 pid/host（旧版本写的）→ 退化为按 TTL 判断', () => {
  // 目的：升级兼容。老标记没有这两个字段，不能因此崩溃或永远放行。
  engine.d._instanceLease = {
    instanceId: 'legacy',
    heartbeatAt: new Date(t - 3000).toISOString(),
    // 无 pid / host
  };
  const r = engine.assertSingleInstance({ instanceId: 'A' });
  assert.equal(r.single, false, '无 pid/host 时应按心跳 TTL 判定（3s < 90s → 告警）');
});
