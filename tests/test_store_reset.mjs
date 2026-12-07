/**
 * JsonStore.reset() 的完整性测试
 *
 * 【守的是什么】默认 seedFactory 是 createSeed（v1 种子，15 个键，没有 groups）。
 * 若 reset() 只调 seedFactory，会产出「残缺库」：npm run reset:demo 之后
 * 30 个项目组、107 个组账号、flowStates 全部消失，而脚本只打印 v1 的
 * users/projects/materials，看不出丢了东西。
 *
 * CloudStore.reset() 一直有 ensureV2Collections 这一步，本地模式漏了——
 * 两套存储行为不一致，正是本项目反复吃亏的「同一口径两处实现」。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore, createSeed } from '../shared/store.js';
import { createV2Seed } from '../shared/seed.js';

const DIRS = [];
function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store_reset_'));
  DIRS.push(dir);
  const st = new JsonStore(dir);
  st.load();
  return st;
}
process.on('exit', () => {
  for (const d of DIRS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
});

test('reset · 按默认 seedFactory 重置后仍含全部 v2 集合', () => {
  const st = tmpStore();
  // 先破坏数据，确认 reset 真的重建
  st.data.groups = [];
  st.reset();

  const d = st.data;
  const v2 = createV2Seed();
  // 数量与 createV2Seed 的实测值对齐（不写死 30/107，避免种子演进后测试失效）
  assert.equal((d.groups || []).length, v2.groups.length, 'groups 数量应与 v2 种子一致');
  assert.ok((d.groups || []).length > 0, 'groups 不能为空');
  assert.equal((d.groupAccounts || []).length, (v2.groupAccounts || []).length);
  assert.equal((d.flowStates || []).length, (v2.flowStates || []).length);
  assert.equal((d.groupMembers || []).length, (v2.groupMembers || []).length);
  assert.equal((d.designatedMembers || []).length, (v2.designatedMembers || []).length);
});

test('reset · v1 集合也照常重建（没有因为补 v2 而丢 v1）', () => {
  const st = tmpStore();
  st.data.users = [];
  st.reset();
  const v1 = createSeed();
  assert.equal((st.data.users || []).length, v1.users.length);
  assert.equal((st.data.projects || []).length, v1.projects.length);
  assert.equal((st.data.materials || []).length, v1.materials.length);
});

test('reset · ensureV2Collections 幂等：种子里已有 v2 键时不会重复覆盖', () => {
  const st = tmpStore();
  st.reset();
  const first = JSON.stringify(st.data.groups);
  st.reset();
  assert.equal(JSON.stringify(st.data.groups), first, '连续两次 reset 结果应一致');
});

test('reset · 落盘内容与内存一致（flush 生效，重启不会回到残缺库）', () => {
  const st = tmpStore();
  st.reset();
  const onDisk = JSON.parse(fs.readFileSync(st.file, 'utf8'));
  assert.equal((onDisk.groups || []).length, (st.data.groups || []).length);
  assert.ok((onDisk.groups || []).length > 0);
});
