/**
 * tests/test_fill_hun_env_v2.mjs · fill_hun_env_20270102.mjs 的回归
 *
 * 覆盖：
 *   1  合法 key（--key）→ 写入、其余行保留、生成 .bak、不回显全文
 *   2  stdin 管道喂 key → 同样写入
 *   3  拒绝占位 key（含 PLACEHOLDER）
 *   4  拒绝太短/非 sk- 形态
 *   5  只改目标文件；q5_env.txt 不被碰（用沙箱文件，不碰真实仓库）
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = path.join(ROOT, 'scripts', 'fill_hun_env_20270102.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_fill_hun_'));
after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

function makeEnvFile(name) {
  const p = path.join(TMP, name);
  fs.writeFileSync(p, 'HUNYUAN_ENDPOINT=https://tokenhub.tencentmaas.com/v1/chat/completions\nHUNYUAN_API_KEY=sk-PLACEHOLDER-hun-env\nHUNYUAN_MODEL=hy4\n', 'utf8');
  return p;
}
function run(args, input) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, input: input ?? undefined, encoding: 'utf8', timeout: 20000 });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

test('1 · 合法 key（--key）：写入 + 其余行保留 + 有 .bak + 不回显全文', () => {
  const p = makeEnvFile('a.env');
  const r = run(['--file', p, '--key', 'sk-abcdefghijklmnop1234']);
  assert.equal(r.status, 0);
  assert.match(r.out, /SET\(len=23\)/);
  assert.doesNotMatch(r.out, /abcdefghijklmnop1234/);
  const txt = fs.readFileSync(p, 'utf8');
  assert.match(txt, /HUNYUAN_API_KEY=sk-abcdefghijklmnop1234/);
  assert.ok(txt.includes('HUNYUAN_ENDPOINT=https://tokenhub.tencentmaas.com/v1/chat/completions'));
  assert.match(txt, /HUNYUAN_MODEL=hy4/);
  assert.ok(fs.existsSync(p + '.bak'));
});

test('2 · stdin 管道喂 key 同样写入', () => {
  const p = makeEnvFile('b.env');
  const r = run(['--file', p], 'sk-zzzzzzzzzzzzzzzzzzzz\n');
  assert.equal(r.status, 0);
  assert.match(fs.readFileSync(p, 'utf8'), /HUNYUAN_API_KEY=sk-zzzzzzzzzzzzzzzzzzzz/);
});

test('3 · 拒绝占位 key', () => {
  const p = makeEnvFile('c.env');
  const r = run(['--file', p, '--key', 'sk-PLACEHOLDER-hun-env']);
  assert.equal(r.status, 3);
  assert.match(r.out, /占位 key/);
  assert.match(fs.readFileSync(p, 'utf8'), /HUNYUAN_API_KEY=sk-PLACEHOLDER-hun-env/);
});

test('4 · 拒绝太短/非 sk- 形态', () => {
  const p = makeEnvFile('d.env');
  assert.equal(run(['--file', p, '--key', 'sk-abc']).status, 3);
  assert.equal(run(['--file', p, '--key', 'not-a-key-at-all']).status, 3);
});

test('4b · --check-only：占位 key → 退出码 3 且不写文件；合法 key → 退出码 0', () => {
  const p = makeEnvFile('co.env');
  const before = fs.readFileSync(p, 'utf8');
  const r1 = run(['--file', p, '--check-only']);
  assert.equal(r1.status, 3);
  assert.match(r1.out, /占位 key/);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--check-only 不得改文件');

  const ok = path.join(TMP, 'co2.env');
  fs.writeFileSync(ok, 'HUNYUAN_API_KEY=sk-abcdefghijklmnop1234\n', 'utf8');
  const r2 = run(['--file', ok, '--check-only']);
  assert.equal(r2.status, 0);
  assert.match(r2.out, /是真值形态/);
  assert.doesNotMatch(r2.out, /abcdefghijklmnop1234/);
});

test('5 · 只改目标文件：同目录另一个 env 文件不受影响', () => {
  const p = makeEnvFile('e.env');
  const other = path.join(TMP, 'q5_env.txt');
  fs.writeFileSync(other, 'HUNYUAN_API_KEY=\n', 'utf8');
  const r = run(['--file', p, '--key', 'sk-abcdefghijklmnop1234']);
  assert.equal(r.status, 0);
  assert.equal(fs.readFileSync(other, 'utf8'), 'HUNYUAN_API_KEY=\n');
});
