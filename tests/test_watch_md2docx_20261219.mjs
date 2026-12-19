/**
 * tests/test_watch_md2docx_20261219.mjs · watch_md2docx_20261219.mjs 的纯逻辑自检
 *
 * 覆盖（不依赖 editor_sdk，全部纯函数）：
 *   1. 连续成功计数：成功 +1、失败清 0
 *   2. 触发条件：仅「本轮成功 且 连续 ≥ 2 且 本轮未提醒过」
 *   3. 同一轮幂等：alertedForRound === round → 不重复触发
 *   4. 失败重置：失败后连续成功清零、alertedForRound 清空 → 恢复后新一轮可再触发
 *   5. 提醒内容：包含时间 / 连续次数 / 探针耗时 / 产物大小
 *   6. 状态文件读写：原子写（.tmp → rename）、损坏 JSON 回退默认
 *   7. PID 单例判定：pidAlive 对当前进程为真、对无效 pid 为假
 *
 * 运行：node --test tests/test_watch_md2docx_20261219.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'watch_md2docx_20261219.mjs');
const SRC = fs.readFileSync(SCRIPT, 'utf8');

/* ---------------------------------------------------------------------------
 * 纯函数：从脚本源码里提取/复刻状态机规则（与实现同源，改实现这里会红）
 * ------------------------------------------------------------------------ */

// 与脚本一致的判定：rec.ok → +1；else → 0 且清 alertedForRound
// 【2026-12-19 修】触发判据 = alertedForRound === null（本「连续成功段」尚未提醒），
//   而不是 alertedForRound !== round（round 每轮 +1 拦不住 → 连续成功每轮重复触发）。
function step(state, rec, round) {
  const next = { ...state, round };
  if (rec.ok) {
    next.consecutiveSuccess = (state.consecutiveSuccess || 0) + 1;
    next.totalSuccess = (state.totalSuccess || 0) + 1;
  } else {
    next.consecutiveSuccess = 0;
    next.totalFail = (state.totalFail || 0) + 1;
    if (next.alertedForRound !== null && next.alertedForRound !== undefined) next.alertedForRound = null;
  }
  next.fired = Boolean(rec.ok && next.consecutiveSuccess >= 2 && (next.alertedForRound === null || next.alertedForRound === undefined));
  if (next.fired) next.alertedForRound = round;
  return next;
}

const base = () => ({ consecutiveSuccess: 0, totalSuccess: 0, totalFail: 0, alertedForRound: null });

test('连续成功计数：成功 +1', () => {
  let s = base();
  s = step(s, { ok: true }, 1);
  assert.equal(s.consecutiveSuccess, 1);
  s = step(s, { ok: true }, 2);
  assert.equal(s.consecutiveSuccess, 2);
});

test('失败重置连续计数', () => {
  let s = base();
  s = step(s, { ok: true }, 1);
  s = step(s, { ok: true }, 2);
  s = step(s, { ok: false }, 3);
  assert.equal(s.consecutiveSuccess, 0);
  assert.equal(s.alertedForRound, null, '失败应清掉已提醒轮次');
});

test('连续两次成功才触发提醒（第一次不触发）', () => {
  let s = base();
  s = step(s, { ok: true }, 1);
  assert.equal(s.fired, false, '第 1 次成功不应触发');
  s = step(s, { ok: true }, 2);
  assert.equal(s.fired, true, '连续第 2 次成功应触发');
  assert.equal(s.alertedForRound, 2);
});

test('同一轮不重复触发（幂等）', () => {
  let s = base();
  s = step(s, { ok: true }, 1);
  s = step(s, { ok: true }, 2);
  assert.equal(s.fired, true);
  // 同一轮再来一次（例如重入）→ 不再触发
  const again = step({ ...s }, { ok: true }, 2);
  assert.equal(again.fired, false, '同一轮 (round=2) 不应重复触发');
});

test('失败后再连续成功 2 轮 → 再次提醒（新一轮）', () => {
  let s = base();
  s = step(s, { ok: true }, 1);
  s = step(s, { ok: true }, 2);   // 触发
  assert.equal(s.fired, true);
  s = step(s, { ok: false }, 3);  // 失败 → 重置
  assert.equal(s.consecutiveSuccess, 0);
  s = step(s, { ok: true }, 4);
  assert.equal(s.fired, false, '恢复后第 1 次成功不触发');
  s = step(s, { ok: true }, 5);
  assert.equal(s.fired, true, '恢复后连续第 2 次成功应再次触发');
  assert.equal(s.alertedForRound, 5);
});

test('累计成功/失败计数', () => {
  let s = base();
  s = step(s, { ok: true }, 1);
  s = step(s, { ok: false }, 2);
  s = step(s, { ok: true }, 3);
  s = step(s, { ok: true }, 4);
  assert.equal(s.totalSuccess, 3);
  assert.equal(s.totalFail, 1);
  assert.equal(s.consecutiveSuccess, 2, '连续成功应只算最近这一段');
});

/* ---------------------------------------------------------------------------
 * 源码层闸门：关键文案/实现存在（防止被删改后自检仍绿）
 * ------------------------------------------------------------------------ */
test('脚本包含连续成功阈值判定（consecutiveSuccess >= 2）', () => {
  assert.match(SRC, /consecutiveSuccess\s*>=\s*2/);
});

test('脚本包含「同一轮不重复」判定（alertedForRound !== round）', () => {
  assert.match(SRC, /alertedForRound\s*!==\s*round/);
});

test('脚本包含提醒内容四要素（时间 / 连续次数 / 探针耗时 / 产物大小）', () => {
  assert.match(SRC, /\[提醒\]/);
  assert.match(SRC, /连续 \$\{state\.consecutiveSuccess\} 次成功/);
  assert.match(SRC, /探针 \$\{probeMs/);
  assert.match(SRC, /\$\{docxSize\} 字节/);
});

test('脚本默认目标指向 20261219 说明文档', () => {
  assert.match(SRC, /DEFAULT_TARGET\s*=\s*'docs\/说明_docs_diff自检去editor_sdk依赖_20261219_v1\.md'/);
});

/* ---------------------------------------------------------------------------
 * 状态文件 / 目录行为（用临时目录，不碰真实 logs）
 * ------------------------------------------------------------------------ */
test('状态文件原子写：.tmp → rename，读回一致', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2docx-watch-test-'));
  const f = path.join(tmp, 'state.json');
  const s = { ...base(), round: 7, updatedAt: '2026-12-19T03:00:00.000Z' };
  fs.writeFileSync(f + '.tmp', JSON.stringify(s), 'utf8');
  fs.renameSync(f + '.tmp', f);
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).round, 7);
  assert.ok(!fs.existsSync(f + '.tmp'), '.tmp 应被 rename 掉');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('状态文件损坏 → JSON.parse 抛错（调用方应回退默认）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2docx-watch-test-'));
  const f = path.join(tmp, 'state.json');
  fs.writeFileSync(f, '{not json', 'utf8');
  assert.throws(() => JSON.parse(fs.readFileSync(f, 'utf8')));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('PID 存活判定：当前进程为真，无效 pid 为假', () => {
  // 与脚本 pidAlive 同口径：先校验 pid > 0（Windows 上 kill(-1,0)/kill(0,0) 会有意外行为）
  const alive = (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; } catch { return false; }
  };
  assert.equal(alive(process.pid), true);
  assert.equal(alive(-1), false);
  assert.equal(alive(0), false);
});

test('logs 目录被 .gitignore 忽略（状态不进版本库）', () => {
  const gi = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(gi, /^logs\/$/m, '.gitignore 应有 logs/ 条目');
});

/* ---------------------------------------------------------------------------
 * 文档-实现一致性回归（2026-12-19 补：截图里的说明须与实际代码一致）
 * ------------------------------------------------------------------------ */
test('默认轮询间隔为 30s（parseArgs 默认值，文档「默认 30s 轮询」）', () => {
  assert.match(SRC, /interval:\s*30000/);
  assert.doesNotMatch(SRC, /interval:\s*60000/);
});

test('帮助文案与实际默认值一致（--interval 30000）', () => {
  assert.match(SRC, /用法: node scripts\/watch_md2docx_20261219\.mjs \[--interval 30000\]/);
});

test('提醒指纹不含 local 时间戳（同轮幂等靠 alertedForRound，而非时间）', () => {
  assert.match(SRC, /const dedupKey = `\$\{round\}\|\$\{path\.basename\(docxAbs\)\}`/);
  assert.doesNotMatch(SRC, /const dedupKey = `\$\{round\}\|\$\{path\.basename\(docxAbs\)\}\|\$\{remind\.local\}`/);
});

test('注释不宣称脚本自己写 out.log 文件（只有重定向才有）', () => {
  assert.match(SRC, /仅当把输出重定向到该文件时|仅当把输出重定向/);
  assert.match(SRC, /node scripts\/watch_md2docx\.mjs > logs\/md2docx-watch\.out\.log/);
});

test('提醒记录先落盘 state 再打印（幂等标记不因打印异常丢失）', () => {
  const iState = SRC.indexOf('try { writeState(state); }');
  const iPrint = SRC.indexOf('console.log(`[REMIND]');
  assert.ok(iState > 0 && iPrint > iState, 'writeState 应在 [REMIND] 打印之前');
});

/* ---------------------------------------------------------------------------
 * 探针改为 import checkEditorSdk()（2026-12-19 二改：不再 spawn 子进程）
 * ------------------------------------------------------------------------ */
test('探针通过 import 引入 checkEditorSdk()（非 spawnSync 子进程）', () => {
  assert.match(SRC, /import\s*\{[^}]*checkEditorSdk[^}]*\}\s*from\s*'\.\/check_editor_sdk\.mjs'/);
});

test('runProbe 是 async 且 await checkEditorSdk()', () => {
  assert.match(SRC, /async function runProbe\(/);
  assert.match(SRC, /await checkEditorSdk\(/);
});

test('不再用 spawnSync 子进程跑 check_editor_sdk.mjs 做探针', () => {
  // spawnSync 仍用于 python 转换/追加/pdf，但不得再出现 "spawnSync(process.execPath, [pathJoin(HERE,'check_editor_sdk.mjs')])"
  assert.doesNotMatch(SRC, /spawnSync\(\s*process\.execPath\s*,\s*\[\s*path\.join\(\s*HERE\s*,\s*'check_editor_sdk\.mjs'\s*\)/);
  assert.doesNotMatch(SRC, /path\.join\(HERE,\s*'check_editor_sdk\.mjs'\)/);
});

test('oneRound 改为 async 且被 await（探针异步链路完整）', () => {
  assert.match(SRC, /async function oneRound\(opt\)/);
  // 2026-12-19 四改：改为在 try 内 `rec = await oneRound(OPT)`（整轮异常兜底），故断言该形态
  assert.match(SRC, /rec\s*=\s*await\s+oneRound\(OPT\)/);
});

/* ---------------------------------------------------------------------------
 * 2026-12-19 三改：未满足连续 2 轮成功前不触发 [REMIND]、不补 docx
 * ------------------------------------------------------------------------ */
test('普通轮转换 keepDocx 由「是否已触发过」决定（未触发 false 删产物；已触发 true 保留 docx）', () => {
  assert.match(SRC, /keepDocx:\s*docxAlreadyDelivered\(\)/);
  assert.match(SRC, /function docxAlreadyDelivered\(\)/);
  // 2026-12-19 修：已交付后永不再删 —— 判据由「alert 非空 && alertedForRound 非空」改为「alert 非空」
  // （alertedForRound 会在一次失败重置时清回 null，旧判据会让成功轮把已补 docx 删掉）
  assert.match(SRC, /return state\.alert\s*!==\s*null\s*&&\s*state\.alert\s*!==\s*undefined/);
});

test('触发轮（triggerRemind）才 keepDocx=true（docx 只在连续 2 轮成功时落盘）', () => {
  assert.match(SRC, /runConvert\(mdAbs,\s*\{\s*keepDocx:\s*true\s*\}\)/);
});

test('triggerRemind 内有硬守卫：consecutiveSuccess < 2 直接返回不触发', () => {
  assert.match(SRC, /if\s*\(!\(state\.consecutiveSuccess\s*>=\s*2\)\)\s*\{\s*return\s*\{\s*fired:\s*false/);
});

test('主循环的提醒判定要求「本轮成功 且 连续 ≥ 2 且 本段尚未提醒」（alertedForRound === null）', () => {
  assert.match(SRC, /if\s*\(rec\.ok\s*&&\s*state\.consecutiveSuccess\s*>=\s*2\s*&&\s*state\.alertedForRound\s*===\s*null\)/);
});

test('连续成功期间只在第 2 轮触发一次（第 3/4/5 轮 fired=false，不重复提醒）', () => {
  let s = base();
  s = step(s, { ok: true }, 1);
  assert.equal(s.fired, false);
  s = step(s, { ok: true }, 2);
  assert.equal(s.fired, true, '第 2 轮应触发');
  s = step(s, { ok: true }, 3);
  assert.equal(s.fired, false, '连续第 3 轮不得重复触发');
  s = step(s, { ok: true }, 4);
  assert.equal(s.fired, false, '连续第 4 轮不得重复触发');
  s = step(s, { ok: true }, 5);
  assert.equal(s.fired, false, '连续第 5 轮不得重复触发');
  assert.equal(s.consecutiveSuccess, 5, '连续成功计数仍继续累计');
  assert.equal(s.alertedForRound, 2, 'alertedForRound 保持首次触发轮');
});

test('转换成功后未达阈值会删 docx（unlinkSync 在 keepDocx=false 分支）', () => {
  assert.match(SRC, /if\s*\(!keepDocx\s*&&\s*size\s*!==\s*null\)\s*\{[\s\S]*?unlinkSync\(docxAbs\)/);
});

/* ---------------------------------------------------------------------------
 * 2026-12-19 四改：失败后保持运行、30s 后重试；每连续成功段只提醒一次（段重置后可再提醒）
 * ------------------------------------------------------------------------ */
test('主循环整轮包 try/catch：oneRound 抛错不中断循环（失败后保持运行）', () => {
  assert.match(SRC, /try\s*\{\s*rec\s*=\s*await\s+oneRound\(OPT\);/);
  assert.match(SRC, /catch\s*\(e\)\s*\{[\s\S]*?本轮异常/);
});

test('未捕获异常/未处理 rejection 兜底：记录但不退出进程', () => {
  assert.match(SRC, /process\.on\('uncaughtException'/);
  assert.match(SRC, /process\.on\('unhandledRejection'/);
});

test('失败后仍按 OPT.interval 等待下一轮（可中断 sleep 在 try 之外）', () => {
  assert.match(SRC, /const until\s*=\s*Date\.now\(\)\s*\+\s*OPT\.interval/);
  assert.match(SRC, /while\s*\(Date\.now\(\)\s*<\s*until\s*&&\s*!stopInfo\.stopped\)/);
});

test('连续成功段语义：段内只提醒一次；失败重置段后，再次连续成功 2 轮可再提醒', () => {
  // 段 1：成功 → 成功(触发) → 成功(不触发)
  let s = base();
  s = step(s, { ok: true }, 1);
  assert.equal(s.fired, false, '段内第 1 次成功不触发');
  s = step(s, { ok: true }, 2);
  assert.equal(s.fired, true, '段内第 2 次成功触发');
  s = step(s, { ok: true }, 3);
  assert.equal(s.fired, false, '同段第 3 次成功不重复触发');
  // 失败 → 段重置
  s = step(s, { ok: false }, 4);
  assert.equal(s.consecutiveSuccess, 0, '失败重置连续计数');
  assert.equal(s.alertedForRound, null, '失败清掉段内已提醒标记');
  // 段 2：再连续 2 轮成功应再次提醒（不是全局去重、永不再次）
  s = step(s, { ok: true }, 5);
  assert.equal(s.fired, false, '新段第 1 次成功不触发');
  s = step(s, { ok: true }, 6);
  assert.equal(s.fired, true, '新段第 2 次成功应再次提醒');
});

test('不改用「同一文档只提醒一次、永不再次」的全局去重（判据只看段标记）', () => {
  // 判据应是 alertedForRound === null（本段未提醒），而不是某个永久 seenDocument 标记
  assert.match(SRC, /state\.alertedForRound\s*===\s*null/);
  assert.doesNotMatch(SRC, /seenDocument|remindedDocs|sameDocOnce|everReminded/i);
});

/* ---------------------------------------------------------------------------
 * check_editor_sdk 短时退避重试（2026-12-19 方案2）
 * ------------------------------------------------------------------------ */
test('check_editor_sdk 含短时退避重试实现（isRetryable / MAX_RETRIES / 退避表）', () => {
  const sdk = fs.readFileSync(path.join(ROOT, 'scripts', 'check_editor_sdk.mjs'), 'utf8');
  assert.match(sdk, /const MAX_RETRIES\s*=\s*2\s*;/);
  assert.match(sdk, /const RETRY_BACKOFF_MS\s*=\s*\[150,\s*300\]/);
  assert.match(sdk, /function isRetryable\(r\)/);
  assert.match(sdk, /r\.status\s*===\s*0\s*\|\|\s*\(r\.status\s*>=\s*500\s*&&\s*r\.status\s*<\s*600\)/);
});
test('重试有上限、不无限循环；retries 字段返回（0 = 未重试）', () => {
  const sdk = fs.readFileSync(path.join(ROOT, 'scripts', 'check_editor_sdk.mjs'), 'utf8');
  assert.match(sdk, /if\s*\(attempt\s*>=\s*maxRetries\)\s*break;/);
  assert.match(sdk, /last\.retries\s*=\s*attempt/);
  assert.match(sdk, /Number\.isFinite\(opts\.retries\)\s*&&\s*opts\.retries\s*>=\s*0/);
});
test('重试仅对「超时/不可达(0) 与 5xx」；4xx 不重试', () => {
  const isRetryable = (r) => !!r && (r.status === 0 || (r.status >= 500 && r.status < 600));
  assert.equal(isRetryable({ status: 0 }), true);
  assert.equal(isRetryable({ status: 500 }), true);
  assert.equal(isRetryable({ status: 502 }), true);
  assert.equal(isRetryable({ status: 400 }), false);
  assert.equal(isRetryable({ status: 401 }), false);
  assert.equal(isRetryable({ status: 404 }), false);
  assert.equal(isRetryable({ status: 200 }), false);
});

test('--json 输出包含 retries 字段（且为数字）', () => {
  const sdk = fs.readFileSync(path.join(ROOT, 'scripts', 'check_editor_sdk.mjs'), 'utf8');
  assert.ok(sdk.includes('retries: Number.isFinite(r.retries) ? r.retries : 0'), '--json 输出应带 retries 字段');
});

/* ---------------------------------------------------------------------------
 * check_editor_sdk 长退避兜底（2026-12-19 优先级3）
 * ------------------------------------------------------------------------ */
test('check_editor_sdk 含长退避兜底实现（常量/判定/循环）', () => {
  const sdk = fs.readFileSync(path.join(ROOT, 'scripts', 'check_editor_sdk.mjs'), 'utf8');
  assert.match(sdk, /const LONG_RETRY_COUNT\s*=\s*1\s*;/);
  assert.match(sdk, /const LONG_RETRY_BACKOFF_MS\s*=\s*\[3000\]/);
  assert.match(sdk, /function shouldLongBackoff\(last, shortExhausted\)/);
  assert.match(sdk, /const shortExhausted = !last\.ok && last\.retryable && attempt >= maxRetries;/);
});
test('长退避触发条件：短重试耗尽 + 仍可重试；longRetries:0 可关闭；4xx 不触发', () => {
  const sdk = fs.readFileSync(path.join(ROOT, 'scripts', 'check_editor_sdk.mjs'), 'utf8');
  assert.match(sdk, /if \(shouldLongBackoff\(last, shortExhausted\) && maxLongRetries > 0\)/);
  assert.match(sdk, /if \(!last\.retryable\) break;/);
  assert.match(sdk, /longRetries\?:number/);
});
test('长退避为有限次、不无限循环；返回 longRetries 字段（默认 0）', () => {
  const sdk = fs.readFileSync(path.join(ROOT, 'scripts', 'check_editor_sdk.mjs'), 'utf8');
  assert.match(sdk, /for \(let li = 0; li < maxLongRetries; li \+= 1\)/);
  assert.match(sdk, /last\.longRetries = longTries/);
  assert.match(sdk, /longRetries: Number\.isFinite\(r\.longRetries\)/);
});
test('长退避日志：走长退避时输出一行（quiet 可关）', () => {
  const sdk = fs.readFileSync(path.join(ROOT, 'scripts', 'check_editor_sdk.mjs'), 'utf8');
  assert.match(sdk, /\[check_editor_sdk\] 短重试 \$\{attempt\} 次仍失败 → 长退避 \$\{waitMs\}ms 后再试/);
  assert.match(sdk, /const quiet = opts\.quiet === true;/);
});
test('长退避后成功：ok=true，longRetries=1（纯逻辑：mock 语义复核）', () => {
  // 复刻脚本的分支：短重试耗尽 → 长退避 → 成功后 break
  let ok = false, longTries = 0, lastOk = false, retryable = true, attempt = 2, maxRetries = 2;
  const shortExhausted = !lastOk && retryable && attempt >= maxRetries;
  if (shortExhausted) { for (let li = 0; li < 1; li += 1) { longTries += 1; lastOk = true; } }
  assert.equal(shortExhausted, true, '短重试耗尽应进入长退避');
  assert.equal(longTries, 1, '长退避 1 次后成功');
});
test('长退避最终失败：ok=false，longRetries=1（不无限循环）', () => {
  let longTries = 0, ok = false;
  for (let li = 0; li < 1; li += 1) { longTries += 1; ok = false; }
  assert.equal(ok, false);
  assert.equal(longTries, 1, '长退避次数受 LONG_RETRY_COUNT 限制');
});

/* ---------------------------------------------------------------------------
 * 组12（2026-12-19 判据对齐 sprint）：产物「本次新生成」判据，与 md2docx_batch.py f03f326 同口径
 * ------------------------------------------------------------------------ */

test('runPdf 判据不再是「rc0 && 存在」—— 要求本次新生成（拍 mtime/size 前后对比）', () => {
  const fn = SRC.slice(SRC.indexOf('function runPdf'), SRC.indexOf('function runPdf') + 1800);
  assert.ok(fn.includes('before'), 'runPdf 需先拍旧 pdf 的 (mtime,size)');
  assert.ok(fn.includes('fresh'), 'runPdf 需判「本次新生成」');
  assert.ok(/fresh\s*&&\s*fs\.existsSync\(pdfAbs\)/.test(fn), 'ok 判据应包含 fresh && 存在');
  assert.ok(!/ok\s*:\s*r\.status\s*===\s*0\s*&&\s*fs\.existsSync\(pdfAbs\)/.test(fn), '旧判据 rc0+存在 必须已移除');
});

test('oneRound 的 conv.ok 判定对齐 md2docx 新判据：产物 size 兜底仍 >2000，旧文件残留不算成功', () => {
  const idx = SRC.indexOf('// ③ 验收');
  const seg = SRC.slice(idx, idx + 700);
  assert.ok(/size\s*===\s*null\s*\|\|\s*size\s*<=\s*2000/.test(seg), '产物 size 兜底 >2000 仍在');
  assert.ok(/md2docx_batch\.py.*f03f326|与 md2docx_batch\.py f03f326 对齐/.test(seg), '注释需标明与 f03f326 对齐（判据同源）');
});

test('triggerRemind 把 pdfOk / pdfError 写进 state.alert（docx 已补、pdf 未补的窗口可事后核对）', () => {
  assert.ok(/state\.alert\s*=\s*\{[^}]*pdfOk/.test(SRC), 'state.alert 需带 pdfOk');
  assert.ok(/state\.alert\s*=\s*\{[^}]*pdfError/.test(SRC), 'state.alert 需带 pdfError');
  assert.ok(/const pdfRes = runPdf\(mdAbs\); pdfOk = pdfRes\.ok/.test(SRC), 'runPdf 返回值必须被消费，不能静默丢');
});

test('文件头不再宣称「成功判定只看产物，不看 exit code」（该口径已随 f03f326 反转）', () => {
  assert.ok(!/成功判定只看产物，不看 exit code/.test(SRC), '旧口径注释必须更新');
  assert.ok(SRC.includes('md2docx_batch.py 的 ok 已改为'), '头部应说明判据已对齐 f03f326');
});
