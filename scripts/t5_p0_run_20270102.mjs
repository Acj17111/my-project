#!/usr/bin/env node
/**
 * scripts/t5_p0_run_20270102.mjs · 方案 B 的 P0 链一键脚本（P0-1 → P0-5）
 *
 * 用途：你配好 env（或在 q5_env.txt 放两行）后，直接跑本脚本，按顺序做完并逐项报告。
 *
 *   node scripts/t5_p0_run_20270102.mjs              # 全链：P0-1..P0-5
 *   node scripts/t5_p0_run_20270102.mjs --json       # 机器可读
 *   node scripts/t5_p0_run_20270102.mjs --stopped    # 不重启 4174（P0-2/P0-3 用日志判断）
 *   node scripts/t5_p0_run_20270102.mjs --no-call    # 只做 P0-1..P0-3（不发真调用）
 *
 * 六步（对应 docs/方案B推进计划_20270102_v1.md 第四节）：
 *   P0-1  读 env（或 q5_env.txt）→ 打印 SET(len=N)（**不打印值**）→ 打印 --no-call 判定
 *   P0-2  node scripts/start_service.mjs --force 重启 4174 → 打印新 PID
 *   P0-3  读 logs/service.out.log：最后一段出现 `[T5] 混元注入：已注入（async:true）`
 *   P0-4  smoke 真实冒烟：1 条调用（≤¥0.05）→ 打 candidates / usage / cny
 *   P0-5  隔离引擎（临时 store）建书 → 三级审批 → items/generate {llm:true}
 *         → 验 generated:true / created≥1 / source:'ai' / 审计 BUDGET_ITEM_GENERATED
 *         ※ 用**隔离引擎**（临时 JsonStore，不写线上库）；注入的生成器用真实 fetch 适配器
 *
 * 边界：
 *   · 不读/不写仓库里的密钥：env 从 --env-file 或 q5_env.txt 读进本进程，不落盘、不打印值；
 *   · q5_env.txt 读到后不改它（是否删除由用户决定）；
 *   · 真实调用 1 次（P0-4）+ 1 次（P0-5 走端点）— 费用各 ≤¥0.05，合计 ≤¥0.10（P2-4 口径）。
 *
 * 退出码：0 全过；3 未配置（P0-1 阻断）；4 P0-3 注入日志缺失；5 P0-4 失败；6 P0-5 失败；2 异常
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { OpsEngine } from '../shared/engine.js';
import { JsonStore } from '../shared/store.js';
import { createHunyuanFetchCallFn, HUNYUAN_AUTH_SCHEME } from '../server/hunyuan_fetch_adapter.mjs';
import { createMeteredHunyuanGenerator, createCostMeter, computeCallCost, HUNYUAN_ENV_NAMES } from '../shared/ai_item_generator_host.js';

const ROOT = process.env.T5_P0_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGV = process.argv.slice(2);
const AS_JSON = ARGV.includes('--json');
const NO_CALL = ARGV.includes('--no-call');
const STOPPED = ARGV.includes('--stopped');
const ENV_FILE_ARG = ARGV.includes('--env-file') ? ARGV[ARGV.indexOf('--env-file') + 1] : '';
const Q5_FILE = path.join(ROOT, 'q5_env.txt');
const OUT_LOG = path.join(ROOT, 'logs', 'service.out.log');
const PID_FILE = path.join(ROOT, 'logs', 'service.pid');

const steps = [];
function rec(id, label, ok, detail) {
  steps.push({ id, label, ok, detail });
  if (!AS_JSON) console.log(`${ok === true ? '✓' : ok === false ? '✗' : '·'} ${id} ${label}  — ${detail}`);
}

/* ---------- 读 env 源：进程 env 优先，其次 q5_env.txt / --env-file（只读，不回显值） ---------- */
function loadEnvSource() {
  const fromProc = {
    endpoint: (process.env[HUNYUAN_ENV_NAMES.endpoint] || '').trim(),
    apiKey: (process.env[HUNYUAN_ENV_NAMES.apiKey] || '').trim(),
    model: (process.env[HUNYUAN_ENV_NAMES.model] || '').trim(),
  };
  if (fromProc.endpoint && fromProc.apiKey) return { source: 'process.env', ...fromProc };
  let file = ENV_FILE_ARG || Q5_FILE;
  if (!fs.existsSync(file)) {
    // 常见坑：记事本把文件名存成 q5_env.txt.txt（Windows 隐藏扩展名）、存到别处、
    // 或用别的名字（hunyuan_env.txt / q5 env.txt / q5_env.env / 带「副本」后缀 等）。
    // 这里**按名字模糊 + 按内容识别**两类线索，只提示、不自动改用（避免读错文件）。
    const cands = [];
    try {
      const dir = path.dirname(file);
      for (const f of fs.readdirSync(dir)) {
        const full = path.join(dir, f);
        if (full === file) continue;
        if (!fs.statSync(full).isFile()) continue;
        const byName = /^q5[\s._-]?env.*\.(txt|env)$/i.test(f) || /^(hunyuan|hunyuan_env|env)\.(txt|env)$/i.test(f);
        let byContent = false;
        if (!byName && /(\.txt|\.env|^env$|^q5)/i.test(f)) {
          try { byContent = /HUNYUAN_ENDPOINT\s*=|HUNYUAN_API_KEY\s*=/.test(fs.readFileSync(full, 'utf8').slice(0, 4096)); } catch { /* 二进制/不可读 → 跳过 */ }
        }
        if (byName || byContent) cands.push(f);
      }
    } catch { /* ignore */ }
    return { source: 'none', endpoint: '', apiKey: '', file, candidates: cands };
  }
  const txt = fs.readFileSync(file, 'utf8');
  // 逐行解析（不要用 `.+?` 跨行匹配：空值 `HUNYUAN_API_KEY=` 会匹配到下一行，被误判为有值）
  const vals = {};
  for (const ln of txt.split(/\r?\n/)) {
    const m = ln.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) vals[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
  }
  const get = (k) => (Object.prototype.hasOwnProperty.call(vals, k) ? vals[k] : '');
  return {
    source: file,
    endpoint: get(HUNYUAN_ENV_NAMES.endpoint),
    apiKey: get(HUNYUAN_ENV_NAMES.apiKey),
    model: get(HUNYUAN_ENV_NAMES.model),
    file,
    emptyKeys: Object.keys(vals).filter((k) => !vals[k]),
  };
}

function runNode(args, env) {
  return spawnSync(process.execPath, args, {
    cwd: ROOT, env: { ...process.env, ...(env || {}) }, encoding: 'utf8', timeout: 180000,
  });
}

async function main() {
  if (!AS_JSON) console.log('\n## T5 P0 链（P0-1 → P0-5）\n');

  /* ============ P0-1 env ============ */
  const src = loadEnvSource();
  const envForChild = { [HUNYUAN_ENV_NAMES.endpoint]: src.endpoint, [HUNYUAN_ENV_NAMES.apiKey]: src.apiKey, [HUNYUAN_ENV_NAMES.model]: src.model || '' };
  if (!src.endpoint || !src.apiKey) {
    const emptyHint = (src.emptyKeys && src.emptyKeys.length)
      ? `；以下键写了但值为空：${src.emptyKeys.join(', ')}（文件里有这一行，但等号右边是空的 → 请填真实值）`
      : '';
    const candHint = (src.candidates && src.candidates.length)
      ? `；发现疑似文件 ${src.candidates.join(', ')}（可能文件名多了 .txt / 用了别的名字 / 存到了此处，改名成 q5_env.txt 或用 --env-file 指定）`
      : '';
    rec('P0-1', 'env 设置', false,
      `未配置：ENDPOINT=${src.endpoint ? 'SET' : 'UNSET'}、API_KEY=${src.apiKey ? 'SET' : 'UNSET'}（来源 ${src.source}）；请贴两行或放 q5_env.txt 再跑${emptyHint}${candHint}`);
    if (src.source === 'none' && src.file) {
      rec('P0-1·文件', 'q5_env.txt 检查', null,
        `文件不存在：${src.file}（Windows 下若用记事本保存，注意是否变成 q5_env.txt.txt、用了别的名字、或存到了桌面/下载/文档；本检查只在 ${path.dirname(src.file)} 内按名+按内容找）`);
    }
    // 常见误存位置：桌面 / 下载 / 文档（只列文件名，不读内容、不打印值）
    try {
      const home = os.homedir();
      const spots = [path.join(home, 'Desktop'), path.join(home, 'Downloads'), path.join(home, 'Documents')];
      const hits = [];
      for (const d of spots) {
        try {
          if (!fs.existsSync(d)) continue;
          for (const f of fs.readdirSync(d)) {
            if (/q5.*env|hunyuan.*env|\.env$|env\.txt$/i.test(f)) hits.push(path.join(d, f));
          }
        } catch { /* ignore */ }
      }
      if (hits.length) rec('P0-1·位置', '常见目录发现疑似文件', null, `在桌面/下载/文档发现：${hits.join('；')}（把它移到项目根目录并改名 q5_env.txt，或用 --env-file 指定）`);
      else rec('P0-1·位置', '桌面/下载/文档', null, '未发现 env 类文件（桌面/下载/文档）');
    } catch { /* ignore */ }
    finish(3);
    return;
  }
  rec('P0-1', 'env 设置', true,
    `来源 ${src.source}；HUNYUAN_ENDPOINT SET(len=${src.endpoint.length})、HUNYUAN_API_KEY SET(len=${src.apiKey.length})（不打印值）；auth=${HUNYUAN_AUTH_SCHEME}`);

  // 用 --no-call 再确认一次（子进程读同一 env，看它判 CONFIGURED 还是 NOT_CONFIGURED）
  const SMOKE = path.join(ROOT, 'scripts', 'smoke_hunyuan_q5_real_20270102.mjs');
  const smokeNoCall = runNode([SMOKE, '--no-call'], envForChild);
  const noCallOut = (smokeNoCall.stdout || '') + (smokeNoCall.stderr || '');
  const noCallVerdict = (noCallOut.match(/判定\s+(\S+)/) || [])[1] || 'UNKNOWN';
  rec('P0-1b', '--no-call 判定', noCallVerdict === 'CONFIGURED_OK_NO_CALL' || noCallVerdict === 'CONFIGURED_BUT_NO_INJECTION_LOG',
    `verdict=${noCallVerdict}；injectLines=${(noCallOut.match(/log\.injectLines\s+(\d+)/) || [])[1] ?? '?'}`);

  /* ============ P0-2 重启 ============ */
  let newPid = null;
  if (!STOPPED) {
    const r = runNode([path.join(ROOT, 'scripts', 'start_service.mjs'), '--force'], envForChild);
    const out = (r.stdout || '') + (r.stderr || '');
    const m = out.match(/服务 PID\s+(\d+)/);
    newPid = m ? Number(m[1]) : null;
    rec('P0-2', '重启 4174', r.status === 0 && !!newPid,
      r.status === 0 ? `重启成功，新 PID=${newPid ?? '（未解析到）'}` : `重启失败 rc=${r.status}：${out.split('\n').slice(-3).join(' | ').slice(0, 200)}`);
    if (r.status !== 0) { finish(4); return; }
  } else {
    rec('P0-2', '重启 4174', null, '（--stopped 跳过重启；P0-3 将按现有日志判断）');
  }

  /* ============ P0-3 注入日志 ============ */
  let logText = '';
  try { logText = fs.readFileSync(OUT_LOG, 'utf8'); } catch { /* 无日志 */ }
  // 注意：`[T5] 混元注入` 行打在 `listening on` **之前**（applyHunyuanInjectionFromEnv 在
  // start() 里先做、listen 后做）→ 只从 listening 切会把它漏掉。取「最后一次 [启动] 行」
  // 与「最后一次 listening on」里更靠前的那个作起点（同一轮启动的整段）。
  const lastListen = logText.lastIndexOf('listening on');
  const lastBoot = logText.lastIndexOf('[启动]');
  const startIdx = Math.max(0, Math.min(lastBoot >= 0 ? lastBoot : logText.length, lastListen >= 0 ? lastListen : logText.length));
  const tail = logText.slice(startIdx);
  const injectLines = tail.split(/\r?\n/).filter((l) => l.includes('[T5]'));
  const hasInjected = injectLines.some((l) => l.includes('已注入'));
  rec('P0-3', '注入日志', hasInjected, `injectLines=${injectLines.length}；${injectLines.slice(0, 2).join(' | ').slice(0, 160) || '（无 [T5] 行）'}`);
  if (!hasInjected) { finish(4); return; }

  /* ============ P0-4 真实冒烟 ============ */
  if (NO_CALL) {
    rec('P0-4', '真实冒烟', null, '（--no-call 跳过）');
    rec('P0-5', '端点级测试书', null, '（--no-call 跳过）');
    finish(0);
    return;
  }
  const smoke = runNode([SMOKE], envForChild);
  const smokeOut = (smoke.stdout || '') + (smoke.stderr || '');
  const usageM = smokeOut.match(/usage\s+(\{[^}]*\})/);
  const cnyM = smokeOut.match(/cny\s+¥([0-9.]+)/);
  const verdictM = smokeOut.match(/判定\s+(\S+)/);
  rec('P0-4', '真实冒烟', smoke.status === 0 && verdictM && verdictM[1] === 'OK',
    smoke.status === 0 ? `verdict=${verdictM ? verdictM[1] : '?'}；model=${(process.env[HUNYUAN_ENV_NAMES.model] || 'hunyuan-turbo').trim()}；usage=${usageM ? usageM[1] : '?'}；cny=¥${cnyM ? cnyM[1] : '?'}；candidates 见输出` : `失败 rc=${smoke.status}：${smokeOut.split('\n').slice(-4).join(' | ').slice(0, 240)}`);
  if (smoke.status !== 0) { finish(5); return; }

  /* ============ P0-5 端点级（隔离引擎 + 真 fetch 生成器） ============ */
  const p5 = await runP05({ endpoint: src.endpoint, apiKey: src.apiKey });
  rec('P0-5', '端点级测试书', p5.ok, p5.detail);
  finish(p5.ok ? 0 : 6);
}

/**
 * P0-5：临时 JsonStore 起隔离 OpsEngine（不碰线上 data/store.json），注入 metered 生成器
 * （真实 fetch 适配器），建书 → 三级审批 → items/generate {llm:true}，核对落库与审计。
 */
async function runP05({ endpoint, apiKey }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't5_p0_'));
  try {
    const engine = new OpsEngine({ store: new JsonStore(dir) });
    const meter = createCostMeter();
    // 模型名：HUNYUAN_MODEL（TokenHub 的标识，如 hy4/hy3）缺省 hunyuan-turbo（老平台默认）
    const model = (process.env[HUNYUAN_ENV_NAMES.model] || '').trim() || 'hunyuan-turbo';
    const callFn = createHunyuanFetchCallFn({ endpoint, fetchFn: globalThis.fetch, model, timeoutMs: 60000 });
    const gen = createMeteredHunyuanGenerator({ credentials: { apiKey }, callFn, meter, monthKey: () => new Date().toISOString().slice(0, 7) });
    const inj = engine.setAiItemGenerator(gen, { async: true });
    if (!inj || !inj.ok) return { ok: false, detail: `注入失败：${JSON.stringify(inj)}` };

    const EXPIRES = '2099-01-01T00:00:00.000Z';
    const mint = (username) => {
      const acc = (engine.d.groupAccounts || []).find((a) => a.username === username) || (engine.d.users || []).find((u) => u.username === username);
      if (!acc) throw new Error(`seed 里缺账号 ${username}`);
      const token = `tok-${username}-p0`;
      engine.d.sessions[token] = { userId: acc.id, createdAt: new Date().toISOString(), expiresAt: EXPIRES };
      return { token, acc };
    };
    const POST = (p, body, token) => engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
    const own = mint('own001'); const aib = mint('aib001'); const des = mint('des001'); const pma = mint('pma001');

    POST('/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: 128 }, own.token);
    POST('/api/v2/budget/window/PG-001/estimate', {}, aib.token);
    const made = POST('/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib.token);
    const book = made && made.body && made.body.data && made.body.data.book;
    if (!book) return { ok: false, detail: `建书失败：${JSON.stringify(made && made.body).slice(0, 200)}` };

    const a1 = POST(`/api/v2/budget/books/${book.id}/approve`, { step: 'design' }, des.token);
    const a2 = POST(`/api/v2/budget/books/${book.id}/approve`, { step: 'manager' }, pma.token);
    const a3 = POST(`/api/v2/budget/books/${book.id}/approve`, { step: 'owner' }, own.token);
    const approveStatus = [a1, a2, a3].map((x) => (x && x.status) || '?').join('/');

    const pending = POST(`/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
    const res = typeof pending.then === 'function' ? await pending : pending;
    const data = (res && res.body && res.body.data) || {};
    const items = (engine.d.budgetItems || []).filter((x) => x && String(x.bookId) === String(book.id));
    const aiItems = items.filter((x) => x.source === 'ai');
    const audits = (engine.d.audit || []).filter((x) => x && String(x.action) === 'BUDGET_ITEM_GENERATED');
    const snap = meter.snapshot();
    const ok = res.status === 200 && data.generated === true && Number(data.created) >= 1 && aiItems.length >= 1 && audits.length >= 1;
    return {
      ok,
      detail: `status=${res.status}；generated=${data.generated}；created=${data.created}；source:'ai' 条目=${aiItems.length}；审计 BUDGET_ITEM_GENERATED=${audits.length}；审批=${approveStatus}；meter calls=${snap.calls} totalCny=¥${snap.totalCny}（隔离引擎，未写线上库）`,
      data, bookId: book.id,
    };
  } catch (e) {
    return { ok: false, detail: `异常：${e && e.message}` };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function finish(code) {
  if (AS_JSON) console.log(JSON.stringify({ ok: code === 0, steps }, null, 1));
  else console.log(`\n结论：${code === 0 ? '✓ 全部通过' : '✗ 未通过（退出码 ' + code + '）'}`);
  process.exit(code);
}

main().catch((e) => { console.error('异常：' + (e && e.message)); process.exit(2); });
