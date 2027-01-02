#!/usr/bin/env node
/**
 * scripts/smoke_hunyuan_q5_20270102.mjs · Q5 冒烟：真实 fetch 适配器接线是否生效（只读）
 *
 * 依据 docs/真实fetch适配器_20270102_v1.md（Q5 冒烟）与 Q1/Q3 定稿：
 *   · 只做「配置体检 + 现场注入演示」两件事；**不写库、不改仓库、不推送、不落盘**
 *   · 本机未配真实凭据时：如实打印「未配置 → 不会注入 → 不会发起任何调用」，退出码 0
 *
 * 用法：
 *   node scripts/smoke_hunyuan_q5_20270102.mjs            # 只看 env 体检（零副作用）
 *   node scripts/smoke_hunyuan_q5_20270102.mjs --json     # 机器可读
 *   node scripts/smoke_hunyuan_q5_20270102.mjs --engine   # 另起隔离引擎，演示「env 齐备时注入成功」
 *
 * 退出码：0 = 体检完成（含「未配置」）；2 = 脚本异常。
 *   （另：--require-configured 时，若 env 不齐 → 退出码 3，方便脚本化判定「还不能冒烟」）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpsEngine } from '../shared/engine.js';
import { JsonStore } from '../shared/store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGV = process.argv.slice(2);
const AS_JSON = ARGV.includes('--json');
const WITH_ENGINE = ARGV.includes('--engine');
const REQUIRE_CONFIGURED = ARGV.includes('--require-configured');
const NAMES = { apiKey: 'HUNYUAN_API_KEY', secretId: 'HUNYUAN_SECRET_ID', secretKey: 'HUNYUAN_SECRET_KEY', endpoint: 'HUNYUAN_ENDPOINT' };

const out = { env: {}, verdict: '', injected: null, notes: [] };
for (const k of Object.values(NAMES)) {
  const v = process.env[k];
  out.env[k] = typeof v === 'string' && v.trim() ? `SET（len=${v.trim().length}）` : 'EMPTY';
}

const hasKey = out.env[NAMES.apiKey].startsWith('SET');
const hasEndpoint = out.env[NAMES.endpoint].startsWith('SET');
const hasPair = out.env[NAMES.secretId].startsWith('SET') && out.env[NAMES.secretKey].startsWith('SET');

if (!hasKey && !hasEndpoint && !hasPair) {
  out.verdict = 'NOT_CONFIGURED';
  out.notes.push('本机 env 里没有任何 HUNYUAN_* —— start() 不会注入、不会发起任何真实调用（默认关，符合预期）');
} else if (!hasKey) {
  out.verdict = 'MISCONFIGURED_NO_API_KEY';
  out.notes.push('有 env 但缺 HUNYUAN_API_KEY：按 Q3 定稿，适配器只会 Bearer apiKey → 注入不会生效（fail-closed）');
} else if (!hasEndpoint) {
  out.verdict = 'MISCONFIGURED_NO_ENDPOINT';
  out.notes.push('有 apiKey 但缺 HUNYUAN_ENDPOINT → 注入不会生效（缺端点，不会盲目打一个默认地址）');
} else {
  out.verdict = 'CONFIGURED_BUT_NOT_CALLED';
  out.notes.push('env 齐备：注入会生效；本脚本**不发起真实请求**（真实冒烟需明确窗口与费用确认）');
}

if (WITH_ENGINE) {
  // 隔离引擎 + 假 fetch：只演示「注入是否成功」，绝不联网
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_q5_smoke_'));
  try {
    const engine = new OpsEngine({ store: new JsonStore(dir) });
    const mod = await import('../server/index.js');
    const env = { ...process.env };
    const r = mod.applyHunyuanInjectionFromEnv(engine, {
      env,
      fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '[]' } }], usage: {} }), text: async () => '' }),
      logger: { log() {} },
    });
    out.injected = r.injected;
    out.notes.push('隔离引擎注入结果：' + JSON.stringify(r));
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

if (AS_JSON) {
  console.log(JSON.stringify(out, null, 1));
} else {
  console.log('Q5 冒烟体检（' + ROOT + '）');
  for (const [k, v] of Object.entries(out.env)) console.log('  ' + k.padEnd(20) + ' ' + v);
  console.log('  判定: ' + out.verdict);
  for (const n of out.notes) console.log('  · ' + n);
}
process.exit(REQUIRE_CONFIGURED && out.verdict !== 'CONFIGURED_BUT_NOT_CALLED' ? 3 : 0);
