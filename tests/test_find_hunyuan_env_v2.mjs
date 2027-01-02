/**
 * tests/test_find_hunyuan_env_v2.mjs · 只读排查脚本 find_hunyuan_env_20270102.mjs 的回归
 *
 * 覆盖：
 *   1  什么都没有（未配置）→ 退出码 1、判定 NOT_FOUND、提示里含 git status 盲区提醒
 *   2  有 q5_env.txt（沙箱）→ 退出码 0、FOUND、files 里有它
 *   3  绝不打印 key 全文（掩码只有末 4 位 / len）
 *   4  进程 env 有值 → FOUND（用子进程 env 传 HUNYUAN_API_KEY）
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = path.join(ROOT, 'scripts', 'find_hunyuan_env_20270102.mjs');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_find_hunyuan_'));
after(() => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch { /* ignore */ } });

function run(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, T5_P0_ROOT: SANDBOX, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve({ status: null, out }); }, 30000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ status: code, out }); });
  });
}

test('1 · 未配置 → 退出码 1、NOT_FOUND、含 git status 盲区提醒', async () => {
  const r = await run([]);
  assert.equal(r.status, 1);
  assert.match(r.out, /NOT_FOUND/);
  assert.match(r.out, /git status 看不到/);
});

test('2 · 沙箱有 q5_env.txt → 退出码 0、FOUND、files 列出它', async () => {
  const p = path.join(SANDBOX, 'q5_env.txt');
  fs.writeFileSync(p, 'HUNYUAN_ENDPOINT=https://tokenhub.tencentmaas.com/v1/chat/completions\nHUNYUAN_API_KEY=sk-abcdefghijklmnop1234\nHUNYUAN_MODEL=hy4\n', 'utf8');
  const r = await run(['--json']);
  assert.equal(r.status, 0);
  const j = JSON.parse(r.out);
  assert.equal(j.verdict, 'FOUND');
  assert.ok(j.files.some((f) => f.path === p));
  fs.rmSync(p, { force: true });
});

test('3 · 输出里绝不出现 key 全文（只有掩码/len）', async () => {
  const p = path.join(SANDBOX, 'q5_env.txt');
  fs.writeFileSync(p, 'HUNYUAN_API_KEY=sk-abcdefghijklmnop1234\n', 'utf8');
  const r = await run([]);
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.out, /abcdefghijklmnop1234/);
  fs.rmSync(p, { force: true });
});

test('4 · 进程 env 有值 → FOUND（子进程 env 传入）', async () => {
  const r = await run([], { HUNYUAN_API_KEY: 'sk-abcdefghijklmnop1234' });
  assert.equal(r.status, 0);
  assert.match(r.out, /FOUND/);
  assert.doesNotMatch(r.out, /abcdefghijklmnop1234/);
});
