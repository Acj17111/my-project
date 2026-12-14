#!/usr/bin/env node
/**
 * scripts/verify_membercount_20261208.mjs
 * 复现 memberCount 排查报告（docs/memberCount字段排查报告_20261208_v1.md）中的三处问题。
 *
 * 全部在临时目录内构造，不触碰 data/store.json 与云端数据。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server/index.js';
import { OpsEngine } from '../shared/engine.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const ADMIN = { username: 'admin', password: ADMIN_PASSWORD };
const PMA = 'pma001';

const mk = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mc_'));
  const e = new OpsEngine({ dataDir: d });
  return { d, e };
};

const login = (e, cred) => {
  const r = e.request({
    method: 'POST', path: '/api/auth/login',
    body: cred, headers: {},
  });
  return r.body.data.token;
};

let pass = 0; let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  [确认] ${name}`); }
  else { fail++; console.log(`  [未复现] ${name}${detail ? '  ' + detail : ''}`); }
};

/* ---------- P1-1 ---------- */
console.log('\n=== P1-1：新建组的 groupMembers.designatedMembers 缺少 memberIds ===');
{
  const { d, e } = mk();
  const tk = login(e, ADMIN);
  const r = e.request({
    method: 'POST', path: '/api/v2/admin/groups',
    body: { region: '复现区', projectAdminId: PMA },
    headers: { authorization: 'Bearer ' + tk, 'idempotency-key': 'mc-p11' },
  });
  if (r.status !== 200) {
    console.log('  建组失败:', r.status, r.body.errCode);
  } else {
    const code = r.body.data.group.code;
    const gm = e.d.groupMembers.find((x) => x.groupCode === code);
    const dm = e.d.designatedMembers.find((x) => x.groupCode === code);
    console.log(`  新组 ${code}｜groups.memberCount=${r.body.data.group.memberCount}`);
    console.log(`  gm.designatedMembers 键: ${Object.keys(gm.designatedMembers).join(',')}`);
    check('dmRow 有 memberIds', 'memberIds' in dm);
    check('gmRow.designatedMembers 缺 memberIds（缺陷）', !('memberIds' in gm.designatedMembers));
  }
  fs.rmSync(d, { recursive: true, force: true });
}

/* ---------- P1-2 ---------- */
console.log('\n=== P1-2：席位变更后 groups.memberCount 不跟随 ===');
{
  const { d, e } = mk();
  const tk = login(e, ADMIN);
  const r = e.request({
    method: 'POST', path: '/api/v2/admin/groups',
    body: { region: '复现区', projectAdminId: PMA },
    headers: { authorization: 'Bearer ' + tk, 'idempotency-key': 'mc-p12' },
  });
  const code = r.body.data.group.code;
  const g = e.d.groups.find((x) => x.code === code);
  const gm = e.d.groupMembers.find((x) => x.groupCode === code);
  const before = g.memberCount;

  /* 模拟后续分配席位：补业主与设计 */
  gm.designatedMembers.ownerId = 'gacct-own-001';
  gm.designatedMembers.designId = 'gacct-des-001';
  e.buildRuntimeIndex();

  const runtime = e.designatedIds(code).length;
  console.log(`  建组时 groups.memberCount = ${before}`);
  console.log(`  补 2 个席位后：运行时 designatedIds = ${runtime}，groups.memberCount 仍 = ${g.memberCount}`);
  check('运行时计数随席位变化', runtime === before + 2);
  check('groups.memberCount 未跟随（缺陷）', g.memberCount === before);
  fs.rmSync(d, { recursive: true, force: true });
}

/* ---------- P2-1 ---------- */
console.log('\n=== P2-1：auth.js 对缺失 memberCount 默认填 10 ===');
{
  const { d, e } = mk();
  const g = e.d.groups.find((x) => x.code === 'PG-001');
  const dm = e.d.designatedMembers.find((x) => x.groupCode === 'PG-001');
  const orig = g.memberCount;
  g.memberCount = undefined;
  if (dm) dm.memberCount = undefined;

  const srv = createAppServer(e);
  const port = await new Promise((res) => srv.listen(0, '127.0.0.1', () => res(srv.address().port)));
  const base = `http://127.0.0.1:${port}`;

  const asOwner = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'own001', password: DEMO_PASSWORD }),
  });
  const otk = (await asOwner.json()).data.token;
  const og = await fetch(base + '/api/groups?page=1&size=30', { headers: { authorization: 'Bearer ' + otk } });
  const oj = await og.json();
  const orow = oj.data.items.find((x) => x.code === 'PG-001');

  console.log(`  原 memberCount = ${orig}，已清空`);
  console.log(`  业主视角读到 memberCount = ${orow ? orow.memberCount : '未找到'}`);
  console.log(`  业主视角 membersVisible = ${orow ? orow.membersVisible : '-'}`);
  check('清空后业主仍读到 10（掩盖缺失）', orow && orow.memberCount === 10);
  check('业主无法自查（membersVisible=false）', orow && orow.membersVisible === false);

  srv.close();
  fs.rmSync(d, { recursive: true, force: true });
}

console.log(`\n=== 结果：确认 ${pass} 项，未复现 ${fail} 项 ===`);
process.exit(fail === 0 ? 0 : 1);
