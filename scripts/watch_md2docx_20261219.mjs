#!/usr/bin/env node
/**
 * scripts/watch_md2docx_20261219.mjs · 后台循环：等 editor_sdk 恢复后补 docx（连续成功才提醒）
 *
 * ============================================================================
 * 一、解决什么问题
 * ============================================================================
 * 2026-12-19 说明文档《docs-diff 自检去 editor_sdk 依赖》的 docx 因 editor_sdk 卡死
 * 未能生成（md ✅ / pdf ✅ / docx ⏳）。用户决定「不重启客户端，等它自己好再补」。
 * 本脚本就是这个「等」的后台循环：每轮执行一次「检查 + 处理」——
 *
 *     ① 探针  import { checkEditorSdk }（同模块内直接调用）—— 可用？（tools/list + get_pool_status 都 200 且 <1s）
 *     ② 转换  python scripts/md2docx_batch.py <目标md>  —— 生成 docs/<同名>.docx
 *     ③ 验收  **只信 md2docx_batch.py 自己的判定**：输出含「成功转换 1 个」即 ok
 *
 *   ⚠️ 【2026-12-19 修 · 判据对齐 md2docx_batch.py 的 f03f326】
 *      旧逻辑：ok = 输出含「成功转换 1 个」—— 而 md2docx_batch.py 旧版 ok 只看
 *        「docx 存在且 >2000 字节」。editor_sdk 卡死时 convert_doc rc=1，但 docs/ 里
 *        旧 docx 还在 → 输出仍报「成功转换 1 个」→ 本脚本照单全收，连续 2 轮
 *        「成功」→ 误触发 [REMIND] 并补一份没更新的旧 docx（f03f326 修的同一个坑）。
 *      现在：md2docx_batch.py 的 ok 已改为「convert_doc rc=0 + docx 本次新生成 +
 *        >2000 字节 + 覆盖率 ≥90%」，且**转换失败也 exit 0** 这一点没变（脚本无退出码
 *        逻辑），所以本脚本仍是「解析输出、不信 rc」—— 但解析到的那句话已经是新判据的产物。
 *      另：本轮还要求「输出含成功转换 1 个」且 conv.size > 2000（兜底，防输出被截断/串味）。
 *
 * ============================================================================
 * 二、触发条件：连续两次成功才提醒；失败重置计数；同一轮不重复触发
 * ============================================================================
 *   state.consecutiveSuccess    连续成功次数（成功 +1；失败清 0）
 *   state.totalSuccess          累计成功次数（只增不减）
 *   state.alertedForRound       已因哪一轮（round）的「连续第 2 次成功」触发过提醒
 *   state.lastRemindedDedupKey  提醒指纹（防同一文档/同一轮写两遍）
 *
 *   【提醒条件】本轮成功 且 consecutiveSuccess >= 2 且 alertedForRound !== round
 *      → 触发一次提醒（写 state.alert + 控制台一行 `[REMIND]`），并把 alertedForRound = round
 *      → 同一轮再次进入不会重复触发（幂等）
 *   【docx 只在连续 2 轮成功时补】普通轮次（含第 1 次成功轮）的转换产物判定后**立即删除**
 *      （runConvert 的 keepDocx=false）；docx 只在 triggerRemind（连续第 2 次成功）落盘。
 *      未满足连续 2 轮成功前，既不会 `[REMIND]` 也不会留下 docx。
 *   【为什么是「连续两次」】单次成功可能是 editor_sdk 抖动窗口（11:12 实测：探针 ✓ 后
 *      紧接着转换仍 timed out）。要求连续 2 轮（含转换落盘）都成功，才认为真恢复。
 *   【失败语义】本轮任一步失败 → consecutiveSuccess = 0；同时清掉 alertedForRound，
 *      这样恢复后再次连续成功 2 轮，会**再次**提醒（新一轮，不是永久静音）。
 *   【同一轮不重复】判定里同时看 alertedForRound === round 与 lastRemindedDedupKey，
 *      两道幂等闸；同一轮内无论被调用几次，提醒只落一次。
 *
 * ============================================================================
 * 三、提醒内容写进 docx
 * ============================================================================
 *   触发时：
 *     ① 更新目标 md 首表的「三件套状态」行为 docx ✅（原 ⏳ 待补 → 已补）
 *     ② 重跑 md2docx_batch，让 docx 反映更新后的 md
 *     ③ 在 docx 的 word/document.xml 末尾**追加一个提醒段落**（<w:p>），内容含：
 *        提醒时间 / 连续成功次数 / 探针耗时 / 产物大小
 *     ④ 重生成 pdf（md2pdf.py），保持三件套同源
 *     ⑤ 控制台打印 `[REMIND]`，state 里记 alert 对象
 *
 *   注意：③ 直接改 docx 的 document.xml 片段（zip 重打包，其余成员原样），追加标准
 *   w:p + w:r + w:t；文本做 XML 转义。段前带唯一标记 REMINDER_TAG 用于幂等。
 *
 * ============================================================================
 * 四、状态与日志（都在 logs/，已 .gitignore）
 * ============================================================================
 *   logs/md2docx-watch-state.json   状态（原子写：先 .tmp 再 rename）
 *   logs/md2docx-watch.jsonl        每轮一行结构化记录（ts/round/ok/reason/probeMs/...）
 *   logs/md2docx-watch.pid          运行中 PID
 *   logs/md2docx-watch.out.log      控制台输出（UTF-8）——**仅当把输出重定向到该文件时**才有
 *                                   （脚本本身不写 stdout 文件；直接用 shell 重定向即可：
 *                                    node scripts/watch_md2docx.mjs > logs/md2docx-watch.out.log 2>&1）
 *
 *   【PID 单例】启动时读 .pid：进程活着 → 打印「已在运行」并 exit 2。
 *   【--max-rounds】默认 0（不限）；测试/CI 可给 1..N，跑完自动退出。
 *   【--once】只跑一轮（等价 --max-rounds 1）。
 *
 * ============================================================================
 * 五、用法
 * ============================================================================
 *   node scripts/watch_md2docx_20261219.mjs                          # 前台循环，默认 30s 轮询
 *   node scripts/watch_md2docx_20261219.mjs --interval 30000 --max-rounds 20
 *   node scripts/watch_md2docx_20261219.mjs --once                   # 只跑一轮（调试）
 *   node scripts/watch_md2docx_20261219.mjs --status                 # 看状态
 *   node scripts/watch_md2docx_20261219.mjs --stop                   # 停（杀 PID 文件里的进程）
 *   node scripts/watch_md2docx_20261219.mjs --target docs/xxx.md     # 指定目标 md（默认 20261219 说明）
 *
 *   退出码：0 正常结束（--max-rounds 跑完）/ 1 参数或环境错误 / 2 已在运行
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkEditorSdk } from './check_editor_sdk.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LOGS = path.join(ROOT, 'logs');
const STATE_F = path.join(LOGS, 'md2docx-watch-state.json');
const JSONL_F = path.join(LOGS, 'md2docx-watch.jsonl');
const PID_F = path.join(LOGS, 'md2docx-watch.pid');

const DEFAULT_TARGET = 'docs/说明_docs_diff自检去editor_sdk依赖_20261219_v1.md';

/* ==========================================================================
 * 参数
 * ======================================================================== */

const ARGV = process.argv.slice(2);

function parseArgs(argv) {
  const o = { interval: 30000, maxRounds: 0, once: false, status: false, stop: false,
              target: DEFAULT_TARGET, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const bare = a.split('=')[0];
    const val = a.includes('=') ? a.split('=').slice(1).join('=') : null;
    if (bare === '--interval') { o.interval = Number(val !== null ? val : argv[++i]); }
    else if (bare === '--max-rounds') { o.maxRounds = Number(val !== null ? val : argv[++i]); }
    else if (bare === '--once') { o.once = true; }
    else if (bare === '--status') { o.status = true; }
    else if (bare === '--stop') { o.stop = true; }
    else if (bare === '--target') { o.target = val !== null ? val : argv[++i]; }
    else if (bare === '--help') { o.help = true; }
    else { console.error(`[md2docx-watch] 未知参数：${a}`); console.error('[md2docx-watch] 可用：--interval --max-rounds --once --status --stop --target --help'); process.exit(1); }
  }
  if (!Number.isFinite(o.interval) || o.interval < 2000) { console.error('[md2docx-watch] --interval 必须 ≥ 2000ms'); process.exit(1); }
  if (!Number.isFinite(o.maxRounds) || o.maxRounds < 0) { console.error('[md2docx-watch] --max-rounds 必须 ≥ 0'); process.exit(1); }
  return o;
}

const OPT = parseArgs(ARGV);

/* ==========================================================================
 * 小工具
 * ======================================================================== */

function nowIso() { return new Date().toISOString(); }
function nowLocal() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_F, 'utf8'));
    if (s && typeof s === 'object') return s;
  } catch { /* 不存在或损坏 → 用默认 */ }
  return {
    startedAt: null, updatedAt: null, round: 0,
    consecutiveSuccess: 0, totalSuccess: 0, totalFail: 0,
    alertedForRound: null, lastRemindedDedupKey: null, alert: null,
    lastRound: null,
  };
}

function writeState(s) {
  s.updatedAt = nowIso();
  fs.mkdirSync(LOGS, { recursive: true });
  const tmp = STATE_F + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, STATE_F);
}

function appendJsonl(rec) {
  fs.mkdirSync(LOGS, { recursive: true });
  fs.appendFileSync(JSONL_F, JSON.stringify(rec) + '\n', 'utf8');
}

/* ==========================================================================
 * 一轮：探针 → 转换 → 验收
 * ======================================================================== */

/**
 * 探针：直接 import 的 checkEditorSdk()（不再 spawn 子进程）。
 *   异步函数（checkEditorSdk 返回 Promise）——
 *   checkEditorSdk() 永不抛错（超时/不可达以 {ok:false,...} 返回），这里再兜一层
 *   try/catch 防意外。
 * @returns {Promise<{ok:boolean, ms:(number|null), out:string}>}
 */
async function runProbe() {
  let r = null;
  try {
    r = await checkEditorSdk({ timeoutSec: 1 });
  } catch (e) {
    return { ok: false, ms: null, out: `✗ editor_sdk 探针异常: ${e && e.message ? e.message : String(e)}` };
  }
  if (!r || typeof r !== 'object') {
    return { ok: false, ms: null, out: '✗ editor_sdk 探针无返回' };
  }
  const ms = Number.isFinite(r.elapsedMs) ? Number(r.elapsedMs) : null;
  if (r.ok) {
    return {
      ok: true, ms,
      out: `✓ editor_sdk 可用（端口 ${r.port}）：tools/list 200 + get_pool_status 200（${ms}ms）`,
    };
  }
  return {
    ok: false, ms,
    out: `✗ editor_sdk 不可用（端口 ${r.port}）：${r.reason || 'unknown'}`,
  };
}

/**
 * 转换：调用 md2docx_batch.py，产出 docs/<同名>.docx。
 *   keepDocx=false 时（默认）——转换只用于「本轮是否成功」的判定；成功后立刻删掉产物，
 *   保证「未满足连续 2 轮成功前不补 docx」。docx 的最终落盘只发生在 triggerRemind（连续 2 轮成功）。
 *   keepDocx=true —— 触发轮才保留（triggerRemind 里重转后保留）。
 */
function runConvert(targetAbs, { keepDocx = false } = {}) {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const r = spawnSync(py, [path.join(HERE, 'md2docx_batch.py'), targetAbs], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
  const okMes = /成功转换\s*1\s*个/.test(out);
  const docxAbs = targetAbs.replace(/\.md$/i, '.docx');
  let size = null;
  try { size = fs.statSync(docxAbs).size; } catch { /* 未生成 */ }
  if (!keepDocx && size !== null) {
    // 非触发轮：不留 docx（失败轮/第 1 次成功轮都把产物删掉，满足「未达连续 2 轮成功不补 docx」）
    try { fs.unlinkSync(docxAbs); } catch { /* 删不掉就留着，但不算成功（size 仍返回） */ }
  }
  return { rc: r.status, ok: okMes, out, size };
}

/**
 * 本轮是否已补过 docx（已触发过提醒）—— 是则**不能**在普通成功轮把 docx 删掉。
 * 2026-12-19 实测 bug：触发轮保留 docx 后，下一轮 fired=false 仍走 keepDocx:false →
 * 把刚补好的 docx unlink 掉（round 296 之后 docx 消失）。故 keepDocx = 已触发过 || 保留参数。
 */
function docxAlreadyDelivered() {
  // 一旦触发过提醒（state.alert 已写），docx 就视为「已交付」——此后**永远不删**，
  // 即使随后失败把 alertedForRound 清回 null（2026-12-19 18:0x 实测：中途抖动一次后
  // 失败重置 → alertedForRound=null → docxAlreadyDelivered()=false → 成功轮把刚补好的
  // docx 删掉，verify_all「文档三件套」缺 1 个文件）。alert 一旦写入不会清空，故用它判定。
  return state.alert !== null && state.alert !== undefined;
}

function docxPathOf(targetAbs) {
  return targetAbs.replace(/\.md$/i, '.docx');
}

async function oneRound(opt) {
  const targetAbs = path.isAbsolute(opt.target) ? opt.target : path.join(ROOT, opt.target);
  const startedAt = nowIso();

  // ① 探针
  const probe = await runProbe();
  if (!probe.ok) {
    return { ok: false, reason: 'editor_sdk 不可用: ' + probe.out.split('\n')[0], probeMs: probe.ms,
             startedAt, finishedAt: nowIso(), docxSize: null };
  }

  // ② 转换（仅用于判定本轮是否成功；keepDocx=false → 产物在判定后立即删除）
  //    「未满足连续 2 轮成功前不补 docx」——docx 只在 triggerRemind（连续 2 轮成功）落盘。
  // keepDocx 条件：
  //   · 已触发过提醒（alert 已写）→ 保留 docx（否则后续轮会把它删掉——2026-12-19 实测 bug）
  //   · 未触发 → 不保留（第 1 次成功轮/失败轮都不补 docx，符合「未达连续 2 轮成功不补 docx」）
  const conv = runConvert(targetAbs, { keepDocx: docxAlreadyDelivered() });
  if (!conv.ok) {
    return { ok: false, reason: '转换失败: ' + (conv.out.split('\n').slice(-2).join(' ') || `rc=${conv.rc}`),
             probeMs: probe.ms, startedAt, finishedAt: nowIso(), docxSize: null };
  }

  // ③ 验收（2026-12-19 修 · 与 md2docx_batch.py f03f326 对齐）：
  //   conv.ok 已经是「md2docx_batch.py 新判据（rc=0 + 本次新生成 + >2000 + cover≥90%）」
  //   的产物；这里只再兜一道产物大小（防输出被截断/串味），不再自行判「旧文件也算」。
  const size = conv.size;
  if (size === null || size <= 2000) {
    return { ok: false, reason: `产物异常（docx ${size === null ? '不存在' : size + ' 字节'}）`,
             probeMs: probe.ms, startedAt, finishedAt: nowIso(), docxSize: size };
  }
  return { ok: true, reason: 'ok', probeMs: probe.ms, startedAt, finishedAt: nowIso(), docxSize: size };
}

/* ==========================================================================
 * 提醒：写 docx（追加段落）+ 更新首表状态行 + 重生成 pdf
 * ======================================================================== */

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 在 docx 的 word/document.xml 末尾追加一个提醒段落（zip 重打包，带幂等标记）。 */
const REMINDER_TAG = 'md2docx-watch-reminder';

function appendReminderToDocx(docxAbs, sentence) {
  const py = `
import sys, zipfile, os
docx = sys.argv[1]
text = sys.argv[2]
tag = sys.argv[3]
tmp = docx + '.tmp'
with zipfile.ZipFile(docx) as z:
    names = z.namelist()
    data = {n: z.read(n) for n in names}
xml = data.get('word/document.xml', b'').decode('utf-8')
if tag not in xml:
    para = ('<w:p><w:r><w:t xml:space="preserve">' + tag + ' ' + text + '</w:t></w:r></w:p>')
    if '</w:body>' in xml:
        xml = xml.replace('</w:body>', para + '</w:body>', 1)
    else:
        xml = xml.replace('</w:document>', para + '</w:document>', 1)
    data['word/document.xml'] = xml.encode('utf-8')
with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as zo:
    for n in names:
        zo.writestr(n, data[n])
os.replace(tmp, docx)
print('appended')
`;
  const r = spawnSync('python', ['-c', py, docxAbs, sentence, REMINDER_TAG], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000,
  });
  if (r.status !== 0) throw new Error(`appendReminder 失败：${(r.stderr || r.stdout || '').slice(0, 300)}`);
  return (r.stdout || '').trim();
}

/** 更新 md 首表的「三件套状态」行：把 docx ⏳ 待补 改成 docx ✅（已补） */
function updateMdStatusRow(mdAbs, remind) {
  let text = fs.readFileSync(mdAbs, 'utf8');
  const before = text;
  text = text.replace(/docx\s*⏳\s*待补[^|]*/m, `docx ✅（已补 · ${remind.local} · 连续 ${remind.consecutive} 次成功）`);
  if (text !== before) fs.writeFileSync(mdAbs, text, 'utf8');
  return text !== before;
}

function runPdf(mdAbs) {
  const pdfAbs = mdAbs.replace(/\.md$/i, '.pdf');
  // 【2026-12-19 修 · 判据对齐 md2docx_batch.py f03f326】
  //   旧逻辑：ok = rc===0 && 文件存在 —— 与 md2docx 旧判据同病：md2pdf.py 失败时若
  //   旧 pdf 还在，照样判成功（md2pdf.py 的 main() 用被吃的异常退出，rc 未必非 0）。
  //   现在：要求「本次新生成」——转换前拍 (mtime_ns,size)，转换后对比；内容有变才算成功。
  //   （pdf 由 reportlab 重新构建，mtime/size 必变；只有没动过才会相等）
  let before = null;
  try { if (fs.existsSync(pdfAbs)) { const s = fs.statSync(pdfAbs); before = `${s.mtimeMs}:${s.size}`; } } catch { /* 无旧件 */ }
  const r = spawnSync('python', [path.join(HERE, 'md2pdf.py'), mdAbs, pdfAbs], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000,
  });
  let fresh = false;
  try {
    if (fs.existsSync(pdfAbs)) {
      const s = fs.statSync(pdfAbs);
      fresh = before === null || `${s.mtimeMs}:${s.size}` !== before;
    }
  } catch { /* 未生成 */ }
  const okPdf = r.status === 0 && fresh && fs.existsSync(pdfAbs);
  return { ok: okPdf, rc: r.status, fresh,
    out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

function printStatus() {
  const s = readState();
  console.log('[md2docx-watch] 状态：');
  console.log(JSON.stringify(s, null, 2));
  try {
    const pid = parseInt(fs.readFileSync(PID_F, 'utf8').trim(), 10);
    console.log(`[md2docx-watch] PID 文件：${pid}（${pidAlive(pid) ? '存活' : '已退出'}）`);
  } catch { console.log('[md2docx-watch] PID 文件：无'); }
}

function stopIt() {
  let pid = null;
  try { pid = parseInt(fs.readFileSync(PID_F, 'utf8').trim(), 10); } catch { /* */ }
  if (!pid || !pidAlive(pid)) { console.log('[md2docx-watch] 没有运行中的实例（PID 文件缺失或进程已退出）'); return 0; }
  try { process.kill(pid, 'SIGTERM'); } catch { try { process.kill(pid); } catch { /* */ } }
  console.log(`[md2docx-watch] 已发 SIGTERM → PID ${pid}`);
  return 0;
}

if (OPT.help) {
  console.log('用法: node scripts/watch_md2docx_20261219.mjs [--interval 30000] [--max-rounds N] [--once] [--status] [--stop] [--target docs/xxx.md]');
  process.exit(0);
}
if (OPT.status) { printStatus(); process.exit(0); }
if (OPT.stop) { process.exit(stopIt()); }
if (OPT.once) OPT.maxRounds = 1;

// PID 单例：另一个实例在跑就退出
fs.mkdirSync(LOGS, { recursive: true });
try {
  const oldPid = parseInt(fs.readFileSync(PID_F, 'utf8').trim(), 10);
  if (pidAlive(oldPid) && oldPid !== process.pid) {
    console.error(`[md2docx-watch] 已有实例在运行（PID ${oldPid}），退出。--status 可查看状态，--stop 可停止。`);
    process.exit(2);
  }
} catch { /* 无 PID 文件 → 正常启动 */ }
fs.writeFileSync(PID_F, String(process.pid), 'utf8');

// 状态初始化
const state = readState();
if (!state.startedAt) state.startedAt = nowIso();
if (typeof state.round !== 'number') state.round = 0;
if (typeof state.consecutiveSuccess !== 'number') state.consecutiveSuccess = 0;
if (typeof state.totalSuccess !== 'number') state.totalSuccess = 0;
if (typeof state.totalFail !== 'number') state.totalFail = 0;
if (state.alertedForRound === undefined) state.alertedForRound = null;

console.log(`[md2docx-watch] 启动：PID ${process.pid}，目标 ${OPT.target}，轮询 ${OPT.interval}ms，最多 ${OPT.maxRounds || '不限'} 轮`);
console.log(`[md2docx-watch] 规则：连续成功 ≥ 2 轮触发提醒；失败重置连续计数；同一轮不重复提醒`);

/* ---------- 提醒触发 ---------- */

function triggerRemind(round, probeMs, docxSize) {
  const mdAbs = path.isAbsolute(OPT.target) ? OPT.target : path.join(ROOT, OPT.target);
  const docxAbs = docxPathOf(mdAbs);
  const local = nowLocal();
  const remind = {
    ts: nowIso(), local, round,
    consecutive: state.consecutiveSuccess,
    probeMs, docxSize,
    docx: path.relative(ROOT, docxAbs).replace(/\\/g, '/'),
  };

  // 硬性守卫：未满足「连续 ≥ 2 轮成功」一律不触发（函数层再拦一次，防止被别处调用绕过主循环判定）
  if (!(state.consecutiveSuccess >= 2)) {
    return { fired: false, reason: 'not-consecutive-2' };
  }

  // 幂等双保险：同一「连续成功段」只提醒一次（alertedForRound !== null 说明本段已提醒过；
  //   失败时主循环会把它清回 null，于是恢复后的新一轮连续成功可以再次提醒）。
  //   ⚠️ 曾用 `alertedForRound === round` 拦重 —— round 每轮 +1 根本拦不住（实测 287→291 连续 fired）。
  //   lastRemindedDedupKey 仅作可读日志/外部核对用。
  const dedupKey = `${round}|${path.basename(docxAbs)}`;
  if (state.alertedForRound !== null || state.lastRemindedDedupKey === dedupKey) {
    return { fired: false, reason: 'duplicate' };
  }

  // ① 更新 md 首表状态行（只改一次，已是 ✅ 不动）
  let mdChanged = false;
  try { mdChanged = updateMdStatusRow(mdAbs, remind); } catch (e) { console.error('[md2docx-watch] 更新 md 失败：', e.message); }

  // ② 让 docx 反映改后的 md（不改也重转一次确保 docx 最新）——**keepDocx=true：触发轮才保留 docx**
  try {
    const c = runConvert(mdAbs, { keepDocx: true });
    if (!c.ok) console.error('[md2docx-watch] 提醒前重转 docx 失败：', c.out.split('\n').slice(-2).join(' '));
  } catch (e) { console.error('[md2docx-watch] 提醒前重转 docx 异常：', e.message); }

  // ③ 往 docx 追加提醒段落
  const sentence = `[提醒] ${local}：editor_sdk 已恢复，docx 已补生成（连续 ${state.consecutiveSuccess} 次成功 · 探针 ${probeMs ?? '?'}ms · ${docxSize} 字节）`;
  try { appendReminderToDocx(docxAbs, xmlEscape(sentence)); }
  catch (e) { console.error('[md2docx-watch] 追加 docx 提醒失败：', e.message); }

  // ④ 重生成 pdf（保持与 md 一致）
  //    【2026-12-19】此处**不能**静默吞掉失败的返回值 —— 与 md2docx 判据对齐的修复：
  //    以前 runPdf 判 ok=rc0&&存在，失败也当成功；现在 okPdf 要求「本次新生成」，
  //    失败要把告警写进 state.alert.pdfError，便于事后核对（docx 已补、pdf 未补的窗口）。
  let pdfOk = false;
  let pdfErr = null;
  try { const pdfRes = runPdf(mdAbs); pdfOk = pdfRes.ok; if (!pdfOk) pdfErr = pdfRes.out.slice(-200) || `rc=${pdfRes.rc}`; }
  catch (e) { pdfErr = e && e.message ? e.message : String(e); console.error('[md2docx-watch] 重生成 pdf 异常：', pdfErr); }
  if (!pdfOk) console.error('[md2docx-watch] pdf 未按预期重生成（判据：本次新生成）——', pdfErr || 'unknown');

  // ⑤ 记录（先落盘再打印：若 print 抛错/进程意外退出，已提醒轮次也已持久化，
  //    下一次同轮重入不会再触发第二次提醒）
  state.alertedForRound = round;
  state.lastRemindedDedupKey = dedupKey;
  state.alert = { ...remind, sentence, mdChanged, pdfOk, pdfError: pdfErr };
  try { writeState(state); } catch (e) { console.error('[md2docx-watch] 写 state 失败：', e.message); }
  console.log(`[REMIND] ${sentence}`);
  return { fired: true };
}

/* ---------- 主循环 ---------- */

const startRound = state.round || 0;
let round = startRound;
const stopInfo = { stopped: false };
process.on('SIGINT', () => { stopInfo.stopped = true; console.log('\n[md2docx-watch] 收 SIGINT，退出本轮后停止'); });
process.on('SIGTERM', () => { stopInfo.stopped = true; });
// 兜底：未捕获异常/未处理 rejection 一律记录但不退出进程，保持「失败后服务仍运行」。
process.on('uncaughtException', (e) => { console.error('[md2docx-watch] uncaughtException（保持运行，等待下一轮）：', e && e.stack ? e.stack : e); });
process.on('unhandledRejection', (e) => { console.error('[md2docx-watch] unhandledRejection（保持运行，等待下一轮）：', e && e.stack ? e.stack : e); });

while (!stopInfo.stopped) {
  round += 1;
  state.round = round;
  // 整轮包 try/catch：oneRound/状态更新/写盘任何一步抛错都不中断循环，
  // 记为「本轮失败」→ 计数清零 → 继续按 30s 节奏重试（失败后服务保持运行）。
  let rec;
  try {
    rec = await oneRound(OPT);
  } catch (e) {
    rec = { ok: false, reason: '本轮异常: ' + (e && e.message ? e.message : String(e)), probeMs: null,
            startedAt: nowIso(), finishedAt: nowIso(), docxSize: null };
    console.error('[md2docx-watch] 本轮异常（不退出，30s 后重试）：', e && e.stack ? e.stack : e);
  }
  const row = {
    ts: nowIso(), local: nowLocal(), round, ok: rec.ok,
    reason: rec.reason, probeMs: rec.probeMs, docxSize: rec.docxSize,
    consecutive: null, fired: false,
  };

  if (rec.ok) {
    state.consecutiveSuccess += 1;
    state.totalSuccess += 1;
  } else {
    state.consecutiveSuccess = 0;
    state.totalFail += 1;
    // 失败 → 重置「已提醒轮次」，让恢复后的新一轮连续成功可以再次提醒
    if (state.alertedForRound !== null) {
      console.log(`[md2docx-watch] 失败 → 重置连续计数（原已提醒轮次 ${state.alertedForRound}）`);
      state.alertedForRound = null;
    }
  }
  row.consecutive = state.consecutiveSuccess;

  // 提醒判定：仅当「本轮成功 且 连续成功 ≥ 2 且 还没为这一次「连续成功段」提醒过」
  //   ⚠️ 不能用 alertedForRound !== round 作判据——round 每轮都 +1，触发后
  //   alertedForRound=旧round，下一轮 round 变了条件又成立 → 连续成功每轮都重复触发
  //   （2026-12-19 实测：round 287/288/289/290/291 连续 fired=true）。
  //   正确判据：alertedForRound === null（本段尚未提醒）——失败时会把它清回 null，
  //   于是「失败 → 恢复 → 再连续 2 轮」会重新提醒一次；连续成功期间只提醒第一次。
  if (rec.ok && state.consecutiveSuccess >= 2 && state.alertedForRound === null) {
    try {
      const r = triggerRemind(round, rec.probeMs, rec.docxSize);
      row.fired = r.fired;
    } catch (e) {
      console.error('[md2docx-watch] 提醒处理异常：', e.message);
    }
  }

  state.lastRound = { ...row };
  appendJsonl(row);
  writeState(state);

  const tag = rec.ok ? `✓ 成功（连续 ${state.consecutiveSuccess}）` : `✗ 失败（${rec.reason}）`;
  console.log(`[${row.local}] 第 ${round} 轮 ${tag}${row.fired ? '  → 已触发提醒' : ''}`);

  // 轮数限制按「本次启动跑了几轮」算（循环起始 round 可能不是 1：
  //   state.round 是累计轮次，续跑时会接着上次的号）
  if (OPT.maxRounds > 0 && (round - startRound) >= OPT.maxRounds) break;
  if (stopInfo.stopped) break;
  // 可中断 sleep
  const until = Date.now() + OPT.interval;
  while (Date.now() < until && !stopInfo.stopped) {
    await new Promise((r) => setTimeout(r, Math.min(500, until - Date.now())));
  }
}

// 收尾：只有自己写的 PID 文件才删
try {
  const cur = parseInt(fs.readFileSync(PID_F, 'utf8').trim(), 10);
  if (cur === process.pid) fs.unlinkSync(PID_F);
} catch { /* */ }
writeState(state);
console.log(`[md2docx-watch] 结束（本次共跑 ${round - startRound} 轮）`);
process.exit(0);
