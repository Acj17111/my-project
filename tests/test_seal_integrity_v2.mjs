/**
 * tests/test_seal_integrity_v2.mjs · D-S4 封存包完整性 + 封存范围 + 「已归档」前置封存
 *
 * 三条缺陷各配一条反例（回归）用例：
 *  ① 封存包无完整性摘要：manifest.json 落盘后谁都能改，改了检不出来。
 *     → 现在封存回执与 sealedPackages 索引里有 sha256，且等于**落盘字节**的 sha256；
 *       磁盘上改一个字节即与基线不一致（可检出）。
 *  ② 封存范围漏收：budgetBooks / budgetWindows / changes / warranty 不进包也不清空，原地残留。
 *     → 四者已进 SEAL_COLLECTIONS，且归属判定兼容三种 projectId 口径（PG-* / groupCode / prj-*）。
 *  ③ 「已归档」与封存脱钩：不封存也能 WARRANTY→CLOSED。
 *     → 未封存 409 SEAL_REQUIRED；封存后 200。
 *
 * 本文件只验证上述三条，不重复 test_seal_v2.mjs 已覆盖的封存主流程。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { SEALED_DIR, SEAL_COLLECTIONS } from '../shared/flow.js';
import { makeIsolatedEngine, mint, req, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';

// 会话 token 过期时间固定成远期值：不让测试结果取决于「今天是几号」
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';

// 封存落盘产物在仓库根的 archive/ 下（与 dataDir 无关）→ 测试前后快照/恢复工作区
let snap = null;
before(() => { snap = artifactSnapshot(); });
after(() => { artifactRestore(snap); });

/** 落盘字节的 SHA-256：判「包有没有被改过」只能看字节，不能看解析后的对象。 */
const sha256File = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

/** n 个月前的时间戳（封存资格判据是 groups.completedAt 满 3 个月） */
const monthsAgo = (n) => new Date(Date.now() - n * 30 * 24 * 3600 * 1000).toISOString();

/** 造一个已到封存资格的引擎：把目标组的组级竣工计时前拨 6 个月（completedAt 是唯一真值源） */
const engineWithEligible = (prefix, code) => {
  const engine = makeIsolatedEngine(prefix);
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const g = engine.d.groups.find((x) => x.code === code);
  assert.ok(g, `前置：种子里应有组 ${code}`);
  g.completedAt = monthsAgo(6);
  return { engine, admin, code };
};

/** 走真实封存端点（不伪造 sealedPackages 行），返回 { seal, rec, manifestPath, manifest } */
const sealAndRead = (engine, admin, code) => {
  const r = req(engine, 'POST', '/api/archive/seal', { projectId: code, confirm: 'SEAL' }, admin.token);
  assert.equal(r.status, 200, `封存应成功：${JSON.stringify(r.body).slice(0, 300)}`);
  const seal = r.body.data.seal;
  const rec = (engine.d.sealedPackages || []).find((s) => s.projectId === code);
  assert.ok(rec, '封存索引必须留下记录');
  const manifestPath = path.join(SEALED_DIR, seal.manifestKey);
  assert.ok(fs.existsSync(manifestPath), `封存包应落盘：${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  return { seal, rec, manifestPath, manifest };
};

/* ============================================================
 * ① 完整性摘要：封存包含 sha256，且与落盘字节复算一致
 * ============================================================ */
test('D-S4 / 封存包带 sha256 摘要：等于落盘字节复算值，索引与回执同值', () => {
  const { engine, admin, code } = engineWithEligible('seal_hash_', 'PG-028');
  const { seal, rec, manifestPath, manifest } = sealAndRead(engine, admin, code);

  // 摘要形态：标准 SHA-256 十六进制
  assert.match(seal.sha256, /^[0-9a-f]{64}$/, `回执应带 64 位十六进制摘要，实得 ${seal.sha256}`);
  assert.match(rec.sha256, /^[0-9a-f]{64}$/, '封存索引记录应带同一摘要');

  // 核心不变量：摘要 === 落盘字节复算值（不是「摘要算完又改了内容」的假绑定）
  const onDisk = sha256File(manifestPath);
  assert.equal(onDisk, seal.sha256, '落盘字节的 sha256 必须等于接口回执里的摘要');
  assert.equal(rec.sha256, onDisk, 'sealedPackages 里的摘要基线必须等于落盘字节摘要');

  // 摘要不写进 manifest 自身：写进去就成「哈希覆盖自己」的循环（见 flow.js writeSealedPackage 注释）
  assert.equal(manifest.sha256, undefined, 'sha256 不落进 manifest 自身，避免自指循环');
  assert.equal(manifest.sealId, seal.id, 'manifest 里的 sealId 与封存号一致');
  assert.equal(typeof manifest.itemCount, 'number', 'manifest 的 itemCount 仍是数值');

  // 审计留痕也带摘要：事后只翻审计也能对账
  const audits = engine.d.audit.filter((a) => a.action === 'ARCHIVE_SEAL');
  assert.equal(audits.length, 1, '应有一条 ARCHIVE_SEAL 审计');
  assert.ok(String(audits[0].detail).includes(seal.sha256), '审计 detail 应含 sha256');
});

/* ============================================================
 * ① 反例：manifest 被篡改后能检出
 * ============================================================ */
test('D-S4 / 反例：manifest 被改一个字段 → 复算摘要与基线不一致（篡改可检出）', () => {
  const { engine, admin, code } = engineWithEligible('seal_tamper_', 'PG-029');
  const { seal, rec, manifestPath } = sealAndRead(engine, admin, code);

  const baseline = sha256File(manifestPath);
  assert.equal(baseline, seal.sha256, '前置：封存后落盘字节与基线一致');

  // 篡改：把 manifest 里的 appendOnly 从 true 改成 false（只动内容，不动文件名/路径）
  const original = fs.readFileSync(manifestPath, 'utf8');
  const tampered = original.replace('"appendOnly": true', '"appendOnly": false');
  assert.notEqual(tampered, original, '前置：确认确实改到了一个字段');
  fs.writeFileSync(manifestPath, tampered, 'utf8');

  // 篡改后的复算值必然偏离基线 → 能被检出
  const afterTamper = sha256File(manifestPath);
  assert.notEqual(afterTamper, baseline, '内容变了，落盘字节摘要必然变');
  assert.notEqual(afterTamper, seal.sha256, '与回执基线不符 → 篡改可检出');
  assert.notEqual(afterTamper, rec.sha256, '与封存索引基线不符 → 篡改可检出');

  // 只改一个字符也必须检出（防「按 JSON 解析后比较」这种放过格式级篡改的弱校验）
  fs.writeFileSync(manifestPath, original, 'utf8');
  assert.equal(sha256File(manifestPath), seal.sha256, '还原后摘要回到基线（判据不依赖时钟/随机）');
  const oneByte = `${original.slice(0, -1)} `; // 末尾补一个空格
  fs.writeFileSync(manifestPath, oneByte, 'utf8');
  assert.notEqual(sha256File(manifestPath), seal.sha256, '只差一个字节也应检出');
  fs.writeFileSync(manifestPath, original, 'utf8');
});

/* ============================================================
 * ② 封存范围：4 个集合进清单、进包、并被清空（且不串组）
 * ============================================================ */
test('D-S4 / SEAL_COLLECTIONS 含 budgetBooks/budgetWindows/changes/warranty，封存时进包并清空', () => {
  const NEW_COLS = ['budgetBooks', 'budgetWindows', 'changes', 'warranty'];
  for (const c of NEW_COLS) {
    assert.ok(SEAL_COLLECTIONS.includes(c), `SEAL_COLLECTIONS 必须含 ${c}`);
  }

  // 用 PG-001：它是绑定了 legacyProjectId=prj-001 的组，正好覆盖 v1 遗留口径
  const { engine, admin, code } = engineWithEligible('seal_scope_', 'PG-001');
  assert.equal(code, 'PG-001');
  const d = engine.d;
  for (const c of NEW_COLS) if (!Array.isArray(d[c])) d[c] = [];

  const g = d.groups.find((x) => x.code === 'PG-001');
  assert.equal(g.legacyProjectId, 'prj-001', '前置：PG-001 的遗留项目 id 是 prj-001');

  // 清空前的存量（种子里 changes/warranty 已有 prj-001 的行，断言用「存量 + 新增」而不是写死数字）
  const seedCount = Object.fromEntries(NEW_COLS.map((c) => [c, d[c].length]));

  // 三种归属口径各造一行：
  //   budgetWindows / budgetBooks → 只有 groupCode（无 projectId）
  //   changes / warranty          → projectId = prj-001（v1 遗留口径）
  d.budgetWindows.push({ id: 'bw-PG-001-eng_budget', groupId: g.id, groupCode: 'PG-001', windowType: 'eng_budget', status: 'DRAFT', tierKey: null, currentBookId: null, area: null, createdAt: monthsAgo(1), updatedAt: monthsAgo(1) });
  d.budgetBooks.push({ id: 'bb-PG-001-eng_budget-1', groupId: g.id, groupCode: 'PG-001', windowType: 'eng_budget', bookNo: 'YS-2026-001-v1', version: 1, status: 'DRAFT', area: 100, amountTotal: 1000, createdAt: monthsAgo(1) });
  d.changes.push({ id: 'chg-ds4-001', projectId: 'prj-001', title: 'D-S4 变更夹具', reason: '回归', deltaAmount: 1, deltaDays: 0, status: '已批准', createdAt: monthsAgo(1) });
  d.warranty.push({ id: 'war-ds4-001', projectId: 'prj-001', item: 'D-S4 维保夹具', until: '2099-01-01', status: '维保中', createdAt: monthsAgo(1) });

  // 他组同字段行：清空必须按组隔离，不能把 PG-002（prj-002）的一起清掉
  d.budgetWindows.push({ id: 'bw-PG-002-eng_budget', groupId: 'grp-002', groupCode: 'PG-002', windowType: 'eng_budget', status: 'DRAFT' });
  d.budgetBooks.push({ id: 'bb-PG-002-eng_budget-1', groupId: 'grp-002', groupCode: 'PG-002', windowType: 'eng_budget', version: 1, status: 'DRAFT' });
  d.changes.push({ id: 'chg-ds4-002', projectId: 'prj-002', title: '他组变更夹具', deltaAmount: 1 });
  d.warranty.push({ id: 'war-ds4-002', projectId: 'prj-002', item: '他组维保夹具', until: '2099-01-01' });

  // 预览口径必须与实际清空同源（formerly engine.wouldClearCounts 自己抄了一份集合数组）
  const preview = engine.wouldClearCounts('PG-001');
  for (const c of NEW_COLS) {
    assert.equal(preview[c], seedCount[c] + 1, `预览 wouldClearCounts.${c} 应含本组新增行`);
  }

  const { rec, manifest } = sealAndRead(engine, admin, code);

  // 进包：4 个集合都出现在 manifest.collections 里，且各自带上了本组新增行
  for (const c of NEW_COLS) {
    assert.ok(Array.isArray(manifest.collections[c]), `manifest.collections.${c} 应存在`);
    assert.equal(manifest.collections[c].length, seedCount[c] + 1, `封存包应含 ${c} 的全部本组行`);
  }
  assert.ok(manifest.collections.warranty.some((x) => x.id === 'war-ds4-001'), 'warranty 行（prj-001 口径）应进包');
  assert.ok(manifest.collections.changes.some((x) => x.id === 'chg-ds4-001'), 'changes 行（prj-001 口径）应进包');
  assert.ok(manifest.collections.budgetBooks.some((x) => x.id === 'bb-PG-001-eng_budget-1'), 'budgetBooks 行（groupCode 口径）应进包');
  assert.ok(manifest.collections.budgetWindows.some((x) => x.id === 'bw-PG-001-eng_budget'), 'budgetWindows 行（groupCode 口径）应进包');
  assert.ok(!manifest.collections.warranty.some((x) => x.id === 'war-ds4-002'), '他组 warranty 不得进包');

  // 清空：本组的行被清干净，他组的行原样保留
  assert.equal(d.warranty.filter((x) => String(x.projectId) === 'prj-001').length, 0, '封存后 prj-001 的维保行应清空');
  assert.equal(d.changes.filter((x) => String(x.projectId) === 'prj-001').length, 0, '封存后 prj-001 的变更行应清空');
  assert.equal(d.budgetWindows.filter((x) => String(x.groupCode) === 'PG-001').length, 0, '封存后 PG-001 的预算窗口应清空');
  assert.equal(d.budgetBooks.filter((x) => String(x.groupCode) === 'PG-001').length, 0, '封存后 PG-001 的预算书应清空');

  assert.equal(d.warranty.filter((x) => String(x.projectId) === 'prj-002').length, 1, '他组维保行不受影响');
  assert.equal(d.changes.filter((x) => String(x.projectId) === 'prj-002').length, 1, '他组变更行不受影响');
  assert.equal(d.budgetWindows.filter((x) => String(x.groupCode) === 'PG-002').length, 1, '他组预算窗口不受影响');
  assert.equal(d.budgetBooks.filter((x) => String(x.groupCode) === 'PG-002').length, 1, '他组预算书不受影响');

  // 清空条数与预览一致（同一个归属判定，不会「预览说清 2 条、实际清了 1 条」）
  for (const c of NEW_COLS) {
    assert.equal(rec.clearedCounts[c], preview[c], `实际清空条数应等于预览值（${c}）`);
  }
});

/* ============================================================
 * ③ 「已归档」前置封存：未封存 409 SEAL_REQUIRED；封存后 200
 * ============================================================ */
test('D-S4 / transition(to=CLOSED)：未封存 409 SEAL_REQUIRED，封存后 200', () => {
  const engine = makeIsolatedEngine('seal_close_');
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });

  // 挑一个 ACTIVE 组，**用真实端点**把它推到 WARRANTY：PROJECT_TRANSITIONS.WARRANTY 只允许 CLOSED，
  // 正好是「已归档」这条边。不直接改字段 —— 种子 30 个组都只有 status、没有 groupStatus，
  // 端点写入 groupStatus 才是生产路径，手改字段会让夹具与真实状态形状不一致。
  const g0 = engine.d.groups.find((x) => String(x.groupStatus || x.status) === 'ACTIVE');
  assert.ok(g0, '前置：种子里应有 ACTIVE 组');
  const code = g0.code;

  const post = (c, to) => req(engine, 'POST', `/api/admin/groups/${c}/transition`, { to }, admin.token);

  assert.equal(post(code, 'COMPLETED').status, 200, 'ACTIVE→COMPLETED 应成功');
  assert.equal(post(code, 'WARRANTY').status, 200, 'COMPLETED→WARRANTY 应成功');
  assert.equal(engine.d.groups.find((x) => x.code === code).groupStatus, 'WARRANTY', '前置：组应已在 WARRANTY');

  // ① 未封存 → 409 SEAL_REQUIRED（不再放行「既没封存又把组标成已归档」）
  const blocked = post(code, 'CLOSED');
  assert.equal(blocked.status, 409, `未封存转 CLOSED 应 409：${JSON.stringify(blocked.body).slice(0, 200)}`);
  assert.equal(blocked.body.errCode, 'SEAL_REQUIRED', `错误码应为 SEAL_REQUIRED，实得 ${blocked.body.errCode}`);
  const stillWarranty = engine.d.groups.find((x) => x.code === code);
  assert.notEqual(String(stillWarranty.groupStatus || stillWarranty.status), 'CLOSED', '被拒后状态不得变更');
  assert.ok(!(engine.d.sealedPackages || []).some((s) => s.projectId === code), '被拒后不应凭空多出封存记录');

  // ② 非法边仍先报状态机冲突，不要被说成「缺封存」（诊断信息不能错位）
  const activeGroup = engine.d.groups.find((x) => String(x.groupStatus || x.status) === 'ACTIVE' && x.code !== code);
  assert.ok(activeGroup, '前置：种子里应有 ACTIVE 组');
  const jump = post(activeGroup.code, 'CLOSED');
  assert.equal(jump.status, 409, 'ACTIVE 直接跳 CLOSED 应 409');
  assert.equal(jump.body.errCode, 'INVALID_TRANSITION', '非法边应先报 INVALID_TRANSITION，而不是 SEAL_REQUIRED');

  // ③ 补封存（真实封存端点）后再转 → 200，且真的落到 CLOSED / 「已归档」
  //    封存资格 = groups.completedAt 满 3 个月，把组级竣工计时前拨（completedAt 是唯一真值源）
  engine.d.groups.find((x) => x.code === code).completedAt = monthsAgo(6);
  const sealedRes = req(engine, 'POST', '/api/archive/seal', { projectId: code, confirm: 'SEAL' }, admin.token);
  assert.equal(sealedRes.status, 200, `封存应成功：${JSON.stringify(sealedRes.body).slice(0, 300)}`);
  assert.ok(engine.d.groups.find((x) => x.code === code).sealedPackageId, '封存后组应回写 sealedPackageId');

  const allowed = post(code, 'CLOSED');
  assert.equal(allowed.status, 200, `已封存后 WARRANTY→CLOSED 应成功：${JSON.stringify(allowed.body).slice(0, 300)}`);
  assert.equal(allowed.body.data.from, 'WARRANTY');
  assert.equal(allowed.body.data.to, 'CLOSED');
  const closed = engine.d.groups.find((x) => x.code === code);
  assert.equal(closed.groupStatus, 'CLOSED');
  assert.equal(closed.status, 'CLOSED');

  // ④ 终态不可再转：封存过的终态组做非法转移仍是 409 INVALID_TRANSITION（不是 410 SEALED）
  for (const to of ['ACTIVE', 'COMPLETED', 'WARRANTY']) {
    const r = post(code, to);
    assert.equal(r.status, 409, `CLOSED→${to} 应 409`);
    assert.equal(r.body.errCode, 'INVALID_TRANSITION', `CLOSED→${to} 应为终态冲突，实得 ${r.body.errCode}`);
  }
});

/* ============================================================
 * ③ 补充：封存流程自身对「无 groupStatus」的组回填 CLOSED
 *    （既有行为，flow.js sealProject 的 `grp.groupStatus || 'CLOSED'`）
 *    方向与上面那条不冲突：上面禁的是「没封存就归档」，这里是「已封存才归档」。
 *    显式锁住，避免日后误改成「封存后组仍停在 WARRANTY 且无人能推进」的死角。
 * ============================================================ */
test('D-S4 / 封存流程内：组原本没有 groupStatus 时，封存后落 CLOSED（已封存才归档，方向不违背）', () => {
  const { engine, admin, code } = engineWithEligible('seal_autoclose_', 'PG-009');
  const before = engine.d.groups.find((x) => x.code === code);
  assert.equal(before.groupStatus, undefined, '前置：种子组没有 groupStatus 字段');

  const r = req(engine, 'POST', '/api/archive/seal', { projectId: code, confirm: 'SEAL' }, admin.token);
  assert.equal(r.status, 200, `封存应成功：${JSON.stringify(r.body).slice(0, 300)}`);

  const after = engine.d.groups.find((x) => x.code === code);
  assert.ok(after.sealedPackageId, '封存后组应回写 sealedPackageId');
  assert.equal(after.groupStatus, 'CLOSED', '封存事务内回填 groupStatus=CLOSED（有封存包背书，合规）');
  // 反向不变量：此时组确实在 sealedPackages 里 —— 「已归档」与封存一致
  assert.ok((engine.d.sealedPackages || []).some((s) => s.projectId === code), '「已归档」必须能在封存索引里找到对应记录');
});
