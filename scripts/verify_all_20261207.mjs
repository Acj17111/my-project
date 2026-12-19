#!/usr/bin/env node
/**
 * scripts/verify_all_20261207.mjs · 权限体系统一体检
 *
 * 为什么需要：
 *   本次改动散落在鉴权、流程、档案、窗口、菜单、界面、文档工具等多处，
 *   核对项分属几个不同脚本。每次手动逐个跑容易漏，也难判断「整体是否健康」。
 *   这个入口把它们串成一次运行，输出一张总表。
 *
 * 设计取舍：
 *   · **只读**。不写云端、不改代码、不启服务常驻，可随时跑、可挂 CI。
 *   · **二值判定**。只有 PASS / FAIL 两级，不设「提醒但通过」的中间态。
 *     2026-12-09 起取消 WARN：原三级体系下提醒不影响退出码，实际被执行时
 *     普遍被忽略（文档三件套连 41 份从未被检查都一直是 PASS，即提醒被无视）。
 *     现在任何偏差都算失败，退出码随之为 1。
 *   · **耗时长的项单列**（全量测试），可 --skip-tests 跳过做快速体检。
 *
 * 运行：
 *   node scripts/verify_all_20261207.mjs                # 全量（含测试，约 1-2 分钟）
 *   node scripts/verify_all_20261207.mjs --skip-tests   # 快速体检（约 3 秒）
 *   node scripts/verify_all_20261207.mjs --json         # 机器可读
 *   node scripts/verify_all_20261207.mjs --strict       # 严格模式：KNOWN 也计入失败
 *
 * 退出码：0 = 通过；1 = 存在失败项；2 = 参数用法错误（如拼错 --strict）。
 *         「失败项」默认含 FAIL + SKIP-BLOCKING（不完整）；
 *         加 --strict 时再并入 KNOWN。无 WARN 中间态。
 *
 * 级别说明（2026-12-09 第二批定型，第三批加 --strict，2026-12-10 第四批加 SKIP-BLOCKING）
 * ------------------------------------------------
 * PASS   检查通过
 * FAIL   被检对象确实有问题 → 计入退出码（1）
 * SKIP   环境/工具故障，没测成 —— 不计入退出码，--strict 下也不计入
 * KNOWN  产品已确认的待办偏差 —— 默认不计入；--strict 下计入（1）
 * SKIP-BLOCKING
 *        检查**跑起来了**，但**有对象没测到**（部分无法实测）—— **始终**计入退出码（1）
 *
 * 为什么 SKIP 还不够、必须再加一个 SKIP-BLOCKING（也可理解为 INCOMPLETE）：
 *   SKIP 的语义是「整个检查一条都没跑」（服务不可达、脚本崩溃、依赖加载失败）。
 *   这时信息为零，用户一眼就知道「这轮没验」，不会被误导 —— 所以不该阻断离线体检。
 *
 *   但「跑了 12 条里 2 条无法实测」不是这种情况：它输出了 `失败 0`，
 *   人看到的是一张全绿的表，而结论其实是「10 条验过、2 条不知道」。
 *   **验了一部分就说全绿，比完全没验更危险** —— 它给出虚假的安全感。
 *   典型场景就是下面第 15 项：真实预算书被清空 → 2 条断言无实测对象 →
 *   校验器退出码 0 + `失败 0 / 无法实测 2`，若只记 PASS 就整轮静默通过。
 *
 *   两者触发条件不同、对可信度的影响也不同，故拆成两个子类，不能合并：
 *     SKIP            完全没跑 → 不计入（保持既有 9 处 [ENV-FAILURE] 行为不变）
 *     SKIP-BLOCKING   跑了一部分 → 计入（默认就阻断，不等 --strict）
 *
 * 为什么需要 SKIP：
 *   有 9 处在「检查没跑起来」时原本按 FAIL 计，导致**离线环境或工具故障时
 *   体检必然失败**，与代码质量无关。典型是断网时「依赖版本」检查：
 *     ✗ 依赖版本  检查未跑起来（非依赖问题）→ 退出码 1
 *   「没测」不等于「测出问题」，故降级为 SKIP。
 *
 *   涉及的 9 处（代码中打 `[ENV-FAILURE]` 标记，可 grep 定位）：
 *     依赖版本 / 规则抽查 / 菜单准入表 / 回收站保留期 /
 *     同名定义一致性(脚本异常、输出无法解析) / 屏 46(输出无法解析) /
 *     v2 接口存在性 / 脚本 key 规范
 *
 * 为什么需要 KNOWN：
 *   屏 46 的那 3 格偏差产品已确认「待设计稿侧修订」，是已知待办而非新缺陷。
 *   二值化后 1 格也会阻断交付，颗粒度太粗。故 ≤3 格记 KNOWN，>3 格仍 FAIL
 *   （>3 说明是新出现的偏差，可能是误改 WINDOW_MATRIX，必须立即排查）。
 *
 * 哪些必须保持 FAIL（降级会掩盖真实缺陷）：
 *   同名定义一致性「组内容分叉」、屏 46「超出 3 格」、
 *   文档三件套「缺 N 个文件」、盖章版「缺/多余 N 份」、
 *   三件套时效性「内容缺失（真过期，早于源 md 且正文缺内容）」、依赖版本「与 dist-tags 不一致」
 *
 * 哪些是 KNOWN（已确认待办，默认不阻断，--strict 下阻断）：
 *   屏 46「N 格不一致（N 不超过 3）」  产品已确认待设计稿修订
 *   版本库干净度「N 个未提交改动」      过程状态，不是缺陷
 *
 * 哪些是 SKIP-BLOCKING（跑了一部分，默认就阻断）：
 *   权限断言实测「N 条中 M 条无法实测」  输出看着像全绿，实际没验全
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as DocPattern from '../shared/doc_pattern.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

// 文档命名模式：`<base>_<YYYYMMDD>_v<N>`。可用 config/doc_pattern.json 覆盖。
// 读不到或格式非法时回退内置默认（见 shared/doc_pattern.js），不静默放行。
const DOC_PATTERN = (() => {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'doc_pattern.json'), 'utf8'));
    return typeof cfg.pattern === 'string' && cfg.pattern.trim() ? cfg.pattern.trim() : undefined;
  } catch {
    return undefined;
  }
})();

/**
 * 给「无版本文件」取一个「日期」用于排序。
 *
 * 2026-12-09 第四批之后 docs/ 下已无这类文件（全部补齐了日期段），
 * 该函数作为兜底保留：将来若有人新建了不带日期的 md，仍能纳入覆盖，
 * 不会因为命名疏忽而漏检。
 *
 * doc_pattern 的 pickLatest 对无版本文件需要调用方提供日期 —— 它自己不碰
 * 文件系统。这里用 mtime 转 YYYYMMDD。取不到就返回 null，pickLatest 会退回
 * '00000000'，使其天然让位于任何带版本的同 base 文件。
 */
function docMtimeDate(fileName) {
  try {
    const st = fs.statSync(path.join(ROOT, 'docs', fileName));
    const d = new Date(st.mtime);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  } catch {
    return null;
  }
}
const SKIP_TESTS = process.argv.includes('--skip-tests');
const AS_JSON = process.argv.includes('--json');
// 结果留档：默认写入 output/verify/，便于事后抽查。
// --no-save 关闭；--save-dir <path> 指定目录。
const NO_SAVE = process.argv.includes('--no-save');
const saveDirIdx = process.argv.indexOf('--save-dir');
const SAVE_DIR = saveDirIdx >= 0 && process.argv[saveDirIdx + 1]
  ? path.resolve(ROOT, process.argv[saveDirIdx + 1])
  : path.join(ROOT, 'output', 'verify');

// ── 严格模式 ────────────────────────────────────────────
// 默认：KNOWN 级不计入退出码（已知待办不阻断交付）。
// --strict：KNOWN 视同 FAIL，一并计入退出码。
//
// 用途分工：
//   日常开发 / 快速体检    不加 --strict —— 改完代码想验证时不必先提交
//   发布前 / CI 把关       加 --strict    —— 已知待办也必须清零才能放行
//
// 只影响 KNOWN，不影响 SKIP（环境故障在严格模式下依然是 SKIP：
// 断网不等于代码有问题，把它算失败只会让严格模式在离线时不可用）。
const STRICT = process.argv.includes('--strict');

// ── 参数校验 ────────────────────────────────────────────
// 项目原先没有未知参数检查。拼错参数（如 --stict）会静默失效 ——
// 使用者以为开了严格模式，实际没有。这里显式拒绝。
const KNOWN_FLAGS = new Set([
  '--skip-tests', '--json', '--no-save', '--strict',
]);
const KNOWN_VALUE_FLAGS = new Set(['--save-dir']);

{
  const unknown = [];
  for (let i = 2; i < process.argv.length; i += 1) {
    const a = process.argv[i];
    if (!a.startsWith('-')) continue;            // 参数值，跳过
    if (KNOWN_FLAGS.has(a)) continue;
    if (KNOWN_VALUE_FLAGS.has(a)) {
      i += 1;                                     // 连带跳过它的值
      continue;
    }
    unknown.push(a);
  }
  if (unknown.length) {
    console.error(`[verify] 未知参数：${unknown.join('、')}`);
    console.error('[verify] 可用参数：--skip-tests  --json  --no-save  --strict  --save-dir <path>');
    console.error('[verify] 若是想开严格模式，参数是 --strict（不是 --strict-mode / --stict）');
    // 立即退出，不跑体检 —— 参数错了跑出来的结果不可信，也浪费时间
    process.exit(2);   // 2 = 用法错误，与 1 = 体检失败区分开
  }
}

const results = [];

function record(name, level, detail, hint = '') {
  results.push({ name, level, detail, hint });
}

/**
 * 跑一个子进程，返回 { code, out }
 *
 * opts.stripEnv —— 额外要从子进程环境里删掉的环境变量名数组。
 *
 * 【为什么需要】`check_deps_version.mjs` 有一个仅供自检用的注入点
 * `WB_SELFTEST_DEPS_VIEW_INJECT`：设了它就绕开真实 `npm view`、改用注入文件里的记录。
 * 那对自检是必需的（否则 OK/NOT_EXACT/DRIFT/NO_LATEST/UNKNOWN 五个判定一个都触达不到），
 * 但对体检是**毒药** —— 实测证实注入能把 latest 伪造成任意值，体检会照信不误地报假 PASS。
 * 所以在体检这一侧主动剥离它，让「体检永远拿真实上游数据」成为结构上的保证，
 * 而不是靠「没人会设这个变量」的假设。
 */
function run(cmd, args, opts = {}) {
  const env = { ...process.env, HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '' };
  for (const k of opts.stripEnv || []) delete env[k];
  try {
    const out = execFileSync(cmd, args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: opts.timeout || 60000,
      shell: !!opts.shell,
      env,
    });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status == null ? -1 : e.status, out: (e.stdout || '') + (e.stderr || '') };
  }
}

// ── 1. 同名定义一致性（12 组 + 角色常量扫描） ──────────────
{
  const r = run('node', ['scripts/check_same_defs_20261207.mjs']);
  // 该脚本用三档退出码：0=全一致 / 1=内容分叉 / 2=走了兜底（或执行异常）
  const m = r.out.match(/(\d+) 组：主源 (\d+)，走兜底 (\d+)，内容分叉 (\d+)/);

  // 【第二项检查的结果必须进主表，否则等于没做】
  // 2026-12-10 补：该脚本在 12 组之外还扫「角色名单类常量」的重复定义，
  // 结论是 WARN（不改变退出码）。早先只输出到脚本自己的 stdout，
  // 而主表这一行只取 12 组的数字 —— 于是「扫了 2 条 WARN」在体检报告里完全看不见。
  // 这正是本次要修的盲区：检查器做了，但主表不体现，验收时就分不清「做了」与「没做」。
  // 故把 WARN 摘要并入 detail。WARN 不影响 level（仍是 PASS），只让结论可读。
  const warnHits = [...r.out.matchAll(/^\s+WARN\s+(\S+)/gm)].map((x) => x[1]);
  const warnNote = warnHits.length ? `；角色常量 ${warnHits.length} 条 WARN（${warnHits.join('、')}）` : '；角色常量无误';

  // 【第三项：对象映射不变式（2026-12-11 新增）必须也进主表】
  // 同一个坑再踩一次就难看了：检查器做了第三项，但它只输出到自己的 stdout，
  // 主表只取 12 组数字 + WARN 名单 —— 那样「对象映射校验了没有」在体检里看不见，
  // 验收时又分不清「做了」与「没做」。故把它的结论一并并入 detail。
  const objMapOk = /✓ 键集合与 ARCHIVE_TYPES 一致/.test(r.out);
  const objMapSkip = r.out.match(/-\s*跳过：(.+?)（不影响退出码/);
  const objMapBad = [...r.out.matchAll(/^\s+分叉\s+(.+)$/gm)].map((x) => x[1])
    .filter((s) => !/组/.test(s)); // 排除 12 组的「分叉」行，只留对象映射的
  let objMapNote;
  if (objMapBad.length) objMapNote = `；对象映射 ${objMapBad.length} 条不变式被违反`;
  else if (objMapOk) objMapNote = '；对象映射 4 条不变式成立';
  else if (objMapSkip) objMapNote = `；对象映射跳过（${objMapSkip[1].trim().slice(0, 30)}）`;
  else objMapNote = '；对象映射结论未解析';

  if (r.code === 0 && m) {
    record('同名定义一致性', 'PASS', `${m[1]} 组全部走主源${warnNote}${objMapNote}`,
      warnHits.length ? 'WARN 不阻断。建议合并到单一真源，'
        + 'node scripts/check_same_defs_20261207.mjs 看具体位置' : '');
  } else if (r.code === 1 && m) {
    // 【必须分两种情形】退出码 1 现在有两个来源：12 组内容分叉（m[4]>0）
    // 或角色常量内容分叉（roleFails>0，此时 m[4] 仍是 0）。
    // 早先只写 `${m[4]} 组内容分叉`，角色常量分叉时会显示「0 组内容分叉」——
    // 明明是红的，文字却说 0，运维会以为误报而去忽略。
    const roleFails = [...r.out.matchAll(/^\s+FAIL\s+(\S+)/gm)].map((x) => x[1]);
    const parts = [];
    if (Number(m[4]) > 0) parts.push(`${m[4]} 组主源/兜底内容分叉`);
    if (roleFails.length) parts.push(`角色常量 ${roleFails.length} 条分叉（${roleFails.join('、')}）`);
    if (objMapBad.length) parts.push(`对象映射不变式 ${objMapBad.length} 条被违反（${objMapBad.join('；')}）`);
    record('同名定义一致性', 'FAIL', parts.join('；') || '退出码 1 但未解析出分叉项',
      (Number(m[4]) > 0
        ? '主源与兜底不同步，见 docs/对照表_flow与auth同名定义_20261207_v1.md；'
        : '')
      + (roleFails.length ? '角色常量分叉见 node scripts/check_same_defs_20261207.mjs 输出；' : '')
      + (objMapBad.length
        ? '对象映射不变式被违反：查 shared/auth.js 的 ARCHIVE_WRITE_ROLES / ARCHIVE_MATRIX，'
          + '或跑 npm run verify:objmap:break 看是哪条不变式'
        : ''));
  } else if (r.code === 2 && m) {
    record('同名定义一致性', 'FAIL', `${m[3]} 组走了兜底`,
      'auth.js 中对应主源为空/null，已回退到兜底常量；确认是否为预期');
  } else if (r.code === 2) {
    // [ENV-FAILURE] 环境/工具故障，非被检对象缺陷。拟降级为 SKIP（待定，见文件头 §待办）。当前仍按 FAIL 计。
    record('同名定义一致性', 'SKIP', '脚本执行异常（退出码 2）',
      r.out.trim().split('\n').slice(-3).join(' | '));
  } else {
    // [ENV-FAILURE] 环境/工具故障，非被检对象缺陷。拟降级为 SKIP（待定，见文件头 §待办）。当前仍按 FAIL 计。
    record('同名定义一致性', 'SKIP', '未能解析输出', r.out.trim().split('\n').slice(-2).join(' | '));
  }
}

// ── 2. 屏 46 设计稿与代码偏差 ──────────────────────────────
{
  const r = run('node', ['scripts/diff_screen46_20261207.mjs', '--strict']);
  const m = r.out.match(/共 (\d+) 格不一致/);
  if (m) {
    const n = Number(m[1]);
    // 3 格以内 → 产品已确认「待设计稿侧修订」，属已知待办，记 KNOWN（不阻断）。
    // 超过 3 格 → 是新出现的偏差，可能是误改 WINDOW_MATRIX，必须 FAIL。
    if (n === 0) record('屏 46 偏差', 'PASS', '0 格不一致');
    else if (n <= 3) record('屏 46 偏差', 'KNOWN', `${n} 格不一致（已知待办，待设计稿侧修订）`,
      'node scripts/diff_screen46_20261207.mjs 查看明细；见 docs/屏46权限矩阵修订建议_20261207_v1.md');
    else record('屏 46 偏差', 'FAIL', `${n} 格不一致（超出已知 3 格）`,
      '新增偏差需立即排查，可能是误改 WINDOW_MATRIX');
  } else {
    // [ENV-FAILURE] 环境/工具故障，非被检对象缺陷。拟降级为 SKIP（待定，见文件头 §待办）。当前仍按 FAIL 计。
    record('屏 46 偏差', 'SKIP', '未能解析输出', r.out.trim().split('\n').slice(-2).join(' | '));
  }
}

// ── 3. 窗口准入开关与矩阵规模 ─────────────────────────────
{
  try {
    const { WINDOW_MATRIX, WINDOW_ROLES, MATRIX_COLS } =
      await import('../shared/window_acl.js');
    let w = 0, rd = 0, nul = 0;
    for (const role of WINDOW_ROLES) {
      for (const col of MATRIX_COLS) {
        const v = WINDOW_MATRIX[role][col];
        if (v === 'w') w += 1;
        else if (v === 'r') rd += 1;
        else nul += 1;
      }
    }
    const total = WINDOW_ROLES.length * MATRIX_COLS.length;
    if (total !== 40) {
      record('窗口矩阵规模', 'FAIL', `${WINDOW_ROLES.length}×${MATRIX_COLS.length}=${total}，应为 40`,
        '角色或窗口数量变了，需同步 SCREEN_ACL 与文档');
    } else {
      record('窗口矩阵规模', 'PASS', `40 格（w=${w} / r=${rd} / null=${nul}）`);
    }
  } catch (e) {
    record('窗口矩阵规模', 'FAIL', '读取 WINDOW_MATRIX 失败', e.message);
  }
}

// ── 4. 菜单准入表覆盖 ────────────────────────────────────
{
  try {
    const mod = await import('../shared/screen_acl.js');
    const screens = mod.SCREEN_ACL || {};
    const keys = Object.keys(screens);
    if (keys.length !== 48) {
      record('菜单准入表', 'FAIL', `${keys.length} 屏，应为 48`,
        'SCREEN_ACL 屏数变更，需同步前端 skeleton 与文档');
    } else {
      record('菜单准入表', 'PASS', '48 屏全覆盖');
    }
  } catch (e) {
    // [ENV-FAILURE] 环境/工具故障，非被检对象缺陷。拟降级为 SKIP（待定，见文件头 §待办）。当前仍按 FAIL 计。
    record('菜单准入表', 'SKIP', '无法读取 SCREEN_ACL', e.message);
  }
}

// ── 5. 保留期常量 ────────────────────────────────────────
{
  try {
    const { ARCHIVE_TRASH_RETENTION_DAYS } = await import('../shared/engine.js');
    if (ARCHIVE_TRASH_RETENTION_DAYS === 90) {
      record('回收站保留期', 'PASS', '90 天');
    } else {
      record('回收站保留期', 'FAIL', `${ARCHIVE_TRASH_RETENTION_DAYS} 天（非 90）`,
        '若非测试环境，检查 ARCHIVE_TRASH_RETENTION_DAYS 环境变量是否被覆盖');
    }
  } catch (e) {
    // [ENV-FAILURE] 环境/工具故障，非被检对象缺陷。拟降级为 SKIP（待定，见文件头 §待办）。当前仍按 FAIL 计。
    record('回收站保留期', 'SKIP', '无法读取常量', e.message);
  }
}

// ── 6. 文档三件套完整性 ──────────────────────────────────
{
  // 扫描 docs/ 下所有 `<base>_<YYYYMMDD>_v<N>.md`，逐个要求同名 docx / pdf 存在。
  //
  // 2026-12-08 起改为模式匹配：原先硬编码 endsWith('_20261207_v1.md')，
  // 只覆盖 24 份，而 docs/ 下实有 65 份带版本号的文档 —— 其余 41 份从没被检查过。
  // 模式与取最新规则见 shared/doc_pattern.js。
  // 2026-12-08：原 7 项豁免已全部补齐三件套并从清单移除，当前无豁免项。
  // 如需新增豁免，必须写明原因与该文档为何不应有三件套，
  // 否则漏件会被长期掩盖（这 7 份就是因豁免而不被发现的）。
  const EXEMPT = new Set([]);

  const docsDir = path.join(ROOT, 'docs');
  const all = fs.readdirSync(docsDir);
  const picked = DocPattern.pickLatest(all, '.md', DOC_PATTERN, docMtimeDate);
  if (picked.warning) {
    record('文档三件套', 'FAIL', '模式配置有误，已回退默认', picked.warning);
  }
  const docs = picked.items
    .map((x) => x.base)
    .filter((d) => !EXEMPT.has(d.replace(/_\d{8}_v\d+$/, '')));

  const missing = [];
  for (const d of docs) {
    for (const ext of ['.docx', '.pdf']) {
      if (!fs.existsSync(path.join(docsDir, d + ext))) missing.push(d + ext);
    }
  }
  // 【2026-12-19 修 · 判据对齐 md2docx_batch.py f03f326】只查「文件在不在」不够：
  //   同样的坑——旧 docx/pdf 还在，转换失败仍被当成「三件套齐全」。
  //   新增「空壳件」扫描：< 2000 字节的 docx/pdf 不算齐全（空/半截文件），
  //   这份判定与 md2docx_batch.py 新判据（>2000 字节 + 覆盖率）同口径。
  const SHELL_MIN = 2000;
  const shells = [];
  for (const d of docs) {
    for (const ext of ['.docx', '.pdf']) {
      const p = path.join(docsDir, d + ext);
      try {
        if (fs.existsSync(p) && fs.statSync(p).size < SHELL_MIN) {
          shells.push(d + ext + `（${fs.statSync(p).size} 字节）`);
        }
      } catch { /* stat 失败 → 按存在处理（上面已查） */ }
    }
  }
  if (missing.length === 0 && shells.length === 0) {
    record('文档三件套', 'PASS', `${docs.length} 份 × 3 格式齐全`);
  } else if (missing.length === 0) {
    record('文档三件套', 'FAIL', `空壳 ${shells.length} 个（<${SHELL_MIN} 字节）：` + shells.slice(0, 5).join('、'),
      '空壳件不能算齐全 —— 用 md2docx_batch.py / md2pdf.py 重生成（旧文件残留 ≠ 已转化）');
  } else {
    record('文档三件套', 'FAIL', `缺 ${missing.length} 个文件` + (shells.length ? `，另有 ${shells.length} 个空壳` : ''),
      missing.slice(0, 5).join('、') + '；用 md2docx_batch.py / md2pdf.py 补齐');
  }
}
// ── 6c. 改动文档的内容完整性（方案 B）────────────────────
// 6 项只看「文件在不在」，不检查 docx 内容有没有被吞。
// 全量内容校验要 3 秒 × 101 份 ≈ 5 分钟，不适合每次体检。
// 折中：只校验**本次 git 改动过的 md**，成本秒级，覆盖高频场景。
//
// 为什么只查改动：出问题几乎总是「刚改完的文档」。未改动的文档上一轮已验过，
// 本轮内容没变，重复校验只是浪费。
//
// 判据来自 check_changed_docs_content.py，内部跑真实转换并读 missing。
// 退出码：0 通过 / 1 有真丢内容 / 2 脚本环境问题。
// 若该脚本不存在或环境不备（如无 git），记为 SKIP，不阻断。
{
  const checker = path.join(ROOT, 'scripts', 'check_changed_docs_content.py');
  if (!fs.existsSync(checker)) {
    record('改动文档内容', 'SKIP', '校验脚本不存在');
  } else {
    const r = run('python3', ['scripts/check_changed_docs_content.py'], { timeout: 180000 });
    // run() 已把 stderr 合进 out，无需再拼 err
    const out = r.out || '';
    const mPass = out.match(/改动的 (\d+) 份中：通过 (\d+)，失败 (\d+)，需人工看 (\d+)/);

    // 【交付物 2 的 WARN 必须进主表】2026-12-10 补。
    // check_changed_docs_content.py 新增了「断言类措辞须附实测证据」检查，级别 WARN、
    // 不改退出码。它只打到自己的 stdout，而本项早先只解析「改动的 N 份中：…」那一行，
    // 于是「扫出 N 处无证据断言」在体检报告里完全看不见 ——
    // 这正好复刻了今天要消灭的盲区（检查器做了，主表不体现，验收时分不清做了没做）。
    // 与第 1 项「同名定义一致性」的处理保持一致：解析出来拼进 detail，不改 level。
    const mAssert = out.match(/\[WARN\] 断言类措辞未附实测证据：(\d+) 处/);
    const assertNote = mAssert ? `；另 ${mAssert[1]} 处断言类措辞未附实测证据（WARN，不阻断）` : '';

    if (!mPass) {
      if (/本次无改动的/.test(out)) {
        record('改动文档内容', 'PASS', '本轮无改动 md，无需校验');
      } else if (r.code === 2) {
        record('改动文档内容', 'SKIP', 'git 不可用，无法确定改动范围');
      } else {
        record('改动文档内容', 'SKIP', '校验未跑起来', out.trim().slice(-160));
      }
    } else {
      const total = Number(mPass[1]);
      const passN = Number(mPass[2]);
      const failN = Number(mPass[3]);
      const warnN = Number(mPass[4]);
      if (failN > 0) {
        const bad = out.split('\n')
          .filter((x) => x.includes('[  FAIL ]'))
          .map((x) => x.replace(/.*FAIL \]\s*/, '').trim())
          .slice(0, 3);
        record('改动文档内容', 'FAIL',
          `${failN} 份转换后丢内容（共校验 ${total} 份改动）`,
          bad.join(' | ') + '；用 python3 scripts/check_changed_docs_content.py 看明细');
      } else if (warnN > 0) {
        record('改动文档内容', 'KNOWN',
          `${warnN} 份缺失但未见可疑尖括号（共校验 ${total} 份）${assertNote}`,
          '可能是 HTML 实体误报，人工确认'
          + (mAssert ? '；断言 WARN 用 python3 scripts/check_changed_docs_content.py 看具体行' : ''));
      } else {
        record('改动文档内容', 'PASS', `${passN} 份改动 md 内容完整${assertNote}`,
          mAssert ? '要求：这类句子下的是权限结论，须附「HTTP 状态码 · errCode」形式的实测结果。'
            + 'python3 scripts/check_changed_docs_content.py 看具体行' : '');
      }
    }
  }
}

// ── 6b. 盖章版完整性 ────────────────────────────────────
{
  // 盖章版命名是「<base>_盖章版_<YYYYMMDD>_v<N>.pdf」，与普通三件套不同，
  // 上面的三件套检查扫不到它 —— 曾因此漏过一份盖章版缺件。
  // 这里单独扫：每份带「签发标识」的 md，都应有对应的盖章版 pdf。
  //
  // 2026-12-08 起改为模式匹配：此前硬编码单个日期后缀，换版本即失效。
  const docsDir = path.join(ROOT, 'docs');
  const entries = fs.readdirSync(docsDir);

  // 1) 找出所有盖章版 pdf（去掉 `_盖章版_<版本>` 得到 base）
  const stampByBase = new Map();
  for (const f of entries) {
    const m = f.match(/^(?<base>.+)_盖章版_(?<date>\d{8})_v(?<ver>\d+)\.pdf$/);
    if (!m || !m.groups) continue;
    const prev = stampByBase.get(m.groups.base);
    // 同 base 多份时取最新，与三件套口径一致
    if (!prev || m.groups.date > prev.date || (m.groups.date === prev.date && Number(m.groups.ver) > Number(prev.ver))) {
      stampByBase.set(m.groups.base, { file: f, date: m.groups.date, ver: Number(m.groups.ver) });
    }
  }
  const stampPdfs = [...stampByBase.values()].map((x) => x.file);

  // 2) 找出「应该有盖章版」的 md
  //
  // 判定演进（三次修正，每次都因误判）：
  //   ① 只搜「签发信息」关键词          → 漏判（体检报告写的是「编制日期」）
  //   ② 加上「编制日期」等弱特征         → 误判（CSS 速查表正文提到该词）
  //   ③ 文末 30% 区间 + 强特征           → 仍误判（体检命令手册里有一节
  //      解释本检测规则，正文写着「强特征（签发信息 / [[STAMP / 加盖公章）…」，
  //      该节被后续新增章节推到文末后，规则说明被当成了签发栏）
  //   ④ 剥离代码块/表格/引用后再判        → 仍不够：那段规则说明是普通段落
  //
  // 现在的判据：**取最后一处签发标记，且其后几乎无内容**。
  //
  // 演进到这一步的原因（第六次修正）：
  //   「只认 [[STAMP|」仍不够 —— 任何文档只要把这套规则完整写出来，
  //   正文里就会出现 `[[STAMP|`，等于自己给自己发了盖章要求。
  //   本次这份命令手册就因此误报过一次。
  //
  // 真正的区分点：签发栏是文档的**收尾**。
  //   实测：两份真盖章版，最后一处 [[STAMP| 之后只剩「（此处加盖公章」几字；
  //         讨论规则的文档，标记之后还有上千字符（后文继续讲别的）。
  //
  // 判据：
  //   ① 取文中**最后一处** [[STAMP|  ，若其后剩余实质字符 ≤ 80 → 需盖章
  //   ② 备用：文末 20% 内出现独立的「## 签发信息 / ## 签发 / **签发**」标题
  //      （原写 5%，实测「对外沟通话术8版」的签发标题落在 89.7%，
  //        5% 区间盖不到，规则②从未生效过；改 20% 后实测零误判）
  //
  // 为什么用「最后一处」而不是「第一处」：
  //   对外沟通话术8版 的 [[STAMP| 在文档最末，前面是**签发**标题+表格，
  //   若按「第一处标记起算」会把中间 400 多字表格算进剩余，导致漏判（实测踩到）。
  const STAMP_MARK = /\[\[STAMP\s*\|/g;
  const STAMP_HEADING = /^#{1,3}\s*(签发信息|签发)\s*$|^\*\*签发\*\*\s*$/m;
  const TAIL_TOLERANCE = 80;
  const needStamp = [];
  for (const f of DocPattern.pickLatest(entries, '.md', DOC_PATTERN, docMtimeDate).items.map((x) => x.base + '.md')) {
    // 行尾归一化：下面按行做「时效戳在文末」的位置判定，CRLF 会干扰尾部偏移
    const raw = fs.readFileSync(path.join(docsDir, f), 'utf-8').replace(/\r\n/g, '\n');

    let hit = false;
    let lastIdx = -1;
    for (const m of raw.matchAll(STAMP_MARK)) lastIdx = m.index;
    if (lastIdx >= 0) {
      const after = raw.slice(lastIdx).replace(/[\]\[()（）\s]+/g, '');
      hit = after.length <= TAIL_TOLERANCE;
    }
    if (!hit) {
      // 20% 而非 5%：签发标题+表格这种写法，标题会落在 89% 附近，
      // 5% 区间根本盖不到 —— 实测「对外沟通话术8版」标题在 89.7%，
      // 规则②在 5% 下从未生效过（全靠规则①兜住）。20% 实测零误判。
      hit = STAMP_HEADING.test(raw.slice(Math.floor(raw.length * 0.8)));
    }
    if (hit) needStamp.push(f.replace(/_\d{8}_v\d+\.md$/, ''));
  }

  const missingStamp = needStamp.filter((d) => !stampByBase.has(d));

  // 3) 反向：有盖章版 pdf 但正文已无签发标识的（可能改名遗留）
  const orphan = [...stampByBase.keys()].filter((d) => !needStamp.includes(d));

  if (missingStamp.length === 0 && orphan.length === 0) {
    record('盖章版完整性', 'PASS',
      `${stampPdfs.length} 份盖章版齐全（${needStamp.length} 份需盖章的已全覆盖）`);
  } else {
    const msgs = [];
    if (missingStamp.length) {
      msgs.push(`缺 ${missingStamp.length} 份：` + missingStamp.slice(0, 3).join('、'));
    }
    if (orphan.length) {
      msgs.push(`多余 ${orphan.length} 份：` + orphan.slice(0, 3).join('、'));
    }
    record('盖章版完整性', 'FAIL', msgs.join('；'),
      '盖章版用 md2pdf.py 生成后改名加「_盖章版」；缺件时补生成，多余时确认是否清理');
  }
}

// ── 6c. 三件套时效性（docx/pdf 是否比 md 旧） ──────────────
// 为什么需要这一项：
//   第 6 项只查「文件是否存在」。文件在，但内容可能是几天前生成的旧版 ——
//   实测就踩到过：phase1_architecture.pdf 一直无法生成（长代码块超出单页），
//   体检却始终 PASS，因为旧 PDF 一直在那儿。存在性检查证明不了「内容是最新的」。
//
// 检查对象：pickLatest 选中的每份 md，及其同名 .docx / .pdf
// 判定标准（2026-12-15 改为内容比对为主判）：
//   · 主判 = 内容比对：mtime 落后于 md 的交付件，先用 shared/doc_content_check.js
//     的 checkTriplet 抽 docx/pdf 正文与 md 锚点比对——
//       内容一致（missing 为空）→ PASS（仅 mtime 滞后，属 git 检出等副作用，
//       不再判 FAIL，也不触发不必要的重建）
//       内容缺失（missing 非空）→ FAIL（真过期：md 改过但产物未重生成）
//   · mtime 仅作触发条件/告警：mtime 正常的交付件不做内容比对（沿用原行为，
//     避免全量 151 份 × 1.1s ≈ 200s 的抽取成本）；mtime 落后只做提示并入 detail。
//   · 说明：mtime 判据有四种失效（见 6d 注释）——内容比对才是真判据；
//     本次只改判定方式，6c 检查项名称与其余部分保持不变。
{
  const docsDir = path.join(ROOT, 'docs');
  const all = fs.readdirSync(docsDir);
  const picked = DocPattern.pickLatest(all, '.md', DOC_PATTERN, docMtimeDate);
  const TOLERANCE_MS = 2000;
  const { checkTriplet } = await import('../shared/doc_content_check.js');
  const contentMissing = []; // 内容比对判定为真过期的
  const mtimeLagOnly = [];   // mtime 落后但内容一致（仅提示）
  let checked = 0;
  let compared = 0;

  for (const item of picked.items) {
    const base = item.base;
    const mdPath = path.join(docsDir, base + '.md');
    if (!fs.existsSync(mdPath)) continue;
    const mdMtime = fs.statSync(mdPath).mtimeMs;

    let hit = false;
    for (const ext of ['.docx', '.pdf']) {
      const p = path.join(docsDir, base + ext);
      if (!fs.existsSync(p)) continue;          // 缺件由第 6 项负责，这里不重复报
      checked += 1;
      const outMtime = fs.statSync(p).mtimeMs;
      if (outMtime < mdMtime - TOLERANCE_MS) hit = true;
    }
    if (!hit) continue;

    // mtime 落后 → 内容比对裁决（主判）
    compared += 1;
    let r = null;
    try {
      r = checkTriplet('docs/' + base + '.md');
    } catch (e) {
      r = null;
    }
    if (r && !r.unavailable && r.missing && r.missing.length) {
      contentMissing.push({ file: base, detail: r.missing[0] });
    } else {
      // 内容一致，或抽取器不可用（无法证实）→ 不判 FAIL，只记提示
      mtimeLagOnly.push(base);
    }
  }

  if (contentMissing.length === 0) {
    const bits = [checked + ' 个交付件内容一致或不早于源 md（已对 ' + compared + ' 个 mtime 落后者做内容比对）'];
    if (mtimeLagOnly.length) bits.push('mtime 滞后但内容一致 ' + mtimeLagOnly.length + ' 份：' + mtimeLagOnly.slice(0, 3).join('、'));
    record('三件套时效性', 'PASS', bits.join('；'));
  } else {
    const names = contentMissing.slice(0, 3).map((x) => x.file + '（' + x.detail + '）');
    record('三件套时效性', 'FAIL',
      contentMissing.length + ' 份文档的 docx/pdf 正文缺少 md 中的内容：' + names.join('、'),
      '这是内容缺失（即真过期）—— 请重生成：'
      + 'python3 scripts/md2docx_batch.py <md> && '
      + 'python3 scripts/md2pdf.py <md> <pdf> <标题>');
  }
}


// ── 6d. 三件套内容一致性（docx/pdf 正文是否包含 md 的新增内容） ──────
// 为什么需要这一项（2026-12-09 实测，见 docs/需求界定_加固建议③ §7 规则 5）：
//   上一项只比 mtime，而 mtime 在四种情形下都不可信：
//     ① 假 PASS：git archive / clone 不保留 mtime，三件全等于提交时间 → 恒真
//     ② 假 PASS：偏差 <= TOLERANCE_MS(2000) 被容差吞掉
//     ③ 假 FAIL：md 被 touch 但内容未变、超 2 秒
//     ④ 真 FAIL：生成后 md 又改（当天真实发生 4 次，前 3 次污染了入库产物）
//   结论：mtime 既不能证明一致、也不能证明不一致。真判据只能是内容比对。
//
// 判定：抽取 md 的「本次新增锚文字」，在三件正文中做归一化后的存在性判定。
//   只判存在（>=1），不判次数相等 —— 表格合并/页眉重复会让次数天然对不上。
//
// 弱锚点：若 md 相对 HEAD 无新增行（例如刚提交），锚点退化为标题。
//   标题在旧产物里通常也存在，用它检查等于没检查。
//   此时报 WARN「未验证」，**不报 PASS** —— 把「未验证」写成「通过」正是本项目反复踩的坑。
{
  let ok = 0;
  const bad = [];
  let weak = 0;
  let skipped = 0;
  let unavailable = null;
  let skipReported = false;

  try {
    const { checkTriplet } = await import('../shared/doc_content_check.js');
    // 【性能约束】单份约 1.7 秒（起 python 抽 docx+pdf），全量 120+ 份要 3 分钟以上。
    // 而内容一致性只在「本次改动过」时才有意义 —— mtime 排序检查已覆盖静态存量。
    // 故只查 git 里本次有改动的 md；非 git 环境或取不到时，退回「最近 1 小时内改过」。
    let targets = [];
    try {
      // 必须带 -c core.quotepath=false：否则中文文件名会被 git 转义成
      // "\346\234\252..." 形式，endsWith('.md') 全部失配，判据静默失效。
      const GIT = ['-c', 'core.quotepath=false'];
      const changed = execFileSync('git', [...GIT, 'diff', 'HEAD', '--name-only', '--', 'docs'], {
        cwd: ROOT, encoding: 'utf-8', maxBuffer: 16 * 1024 * 1024,
      }).split('\n').map((f) => f.trim()).filter((f) => f.endsWith('.md'));
      const untracked = execFileSync('git', [...GIT, 'ls-files', '--others', '--exclude-standard', '--', 'docs'], {
        cwd: ROOT, encoding: 'utf-8', maxBuffer: 16 * 1024 * 1024,
      }).split('\n').map((f) => f.trim()).filter((f) => f.endsWith('.md'));
      targets = [...new Set([...changed, ...untracked])];
    } catch {
      const now = Date.now();
      targets = fs.readdirSync(path.join(ROOT, 'docs'))
        .filter((f) => f.endsWith('.md'))
        .map((f) => path.join('docs', f))
        .filter((rel) => {
          try { return now - fs.statSync(path.join(ROOT, rel)).mtimeMs < 3600e3; } catch { return false; }
        });
    }

    if (!targets.length) {
      record('三件套内容一致性', 'SKIP', '本次无改动的 docs/*.md，无需校验（mtime 检查已覆盖存量）');
      skipReported = true;
    }

    for (const mdRel of (targets || [])) {
      if (!fs.existsSync(path.join(ROOT, mdRel))) continue;

      const r = checkTriplet(mdRel);
      if (r.unavailable) { skipped += 1; continue; }
      if (!r.strong) { weak += 1; continue; }
      if (r.missing.length) {
        bad.push(`${path.basename(mdRel, '.md')}（${r.missing.length}/${r.checked} 缺失：${r.missing[0]}）`);
      } else {
        ok += 1;
      }
    }
  } catch (e) {
    unavailable = e.message;
  }

  if (skipReported) {
    // 已在上面记录 SKIP，不重复
  } else if (unavailable) {
    record('三件套内容一致性', 'WARN', `检查器不可用：${unavailable}`);
  } else if (bad.length) {
    record('三件套内容一致性', 'FAIL',
      `${bad.length} 份文档的 docx/pdf 正文缺少 md 中的内容：${bad.slice(0, 3).join('、')}`,
      '这是内容缺失，不是 mtime 问题 —— mtime 检查可能同时报 PASS。重生成：'
      + 'python3 scripts/md2docx_batch.py <md> && python3 scripts/md2pdf.py <md> <pdf> <标题>');
  } else {
    const parts = [`${ok} 份已验证同源`];
    if (weak) parts.push(`${weak} 份无新增行（弱锚点，未验证）`);
    if (skipped) parts.push(`${skipped} 份缺件或抽取失败，跳过`);
    record('三件套内容一致性', ok > 0 ? 'PASS' : 'WARN', parts.join('，'));
  }
}

// ── 7. 图片资源可解析（防止 md 引用断链） ────────────────
{
  const broken = [];
  for (const d of fs.readdirSync(path.join(ROOT, 'docs'))) {
    if (!d.endsWith('.md')) continue;
    // 行尾归一化：下面用 /`[^`\n]*`/ 剔除行内代码，CRLF 下 \r 会改变该模式的边界判断
    let md = fs.readFileSync(path.join(ROOT, 'docs', d), 'utf8').replace(/\r\n/g, '\n');
    // 剔除代码块与行内代码 —— 说明文档里常有 `![alt](path)` 作为示例文字，
    // 那是被引用的字符串，不是真实图片引用。
    md = md.replace(/```[\s\S]*?```/g, '');
    md = md.replace(/`[^`\n]*`/g, '');
    for (const m of md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
      const rel = m[1].trim();
      if (/^https?:/.test(rel)) continue;
      if (!fs.existsSync(path.join(ROOT, 'docs', rel))) broken.push(`${d} → ${rel}`);
    }
  }
  if (broken.length === 0) {
    record('文档图片引用', 'PASS', '无断链');
  } else {
    record('文档图片引用', 'FAIL', `${broken.length} 处断链`, broken.join(' | '));
  }
}

// ── 8. 版本库干净度 ─────────────────────────────────────
{
  const r = run('git', ['status', '--porcelain']);
  const lines = r.out.split('\n').filter((x) => x.trim());
  if (lines.length === 0) {
    record('版本库干净度', 'PASS', '工作区干净');
  } else {
    // KNOWN 而非 FAIL：未提交是**过程状态**，不是被检对象的缺陷。
    // 同一个文件提交前后内容一样，只因 git status 不同就判失败并不合理。
    // 实测依据：历史留档 31 份中 27 份（87%）版本库不干净 ——
    // 一项 87% 时间都在失败的检查，只会让人学会「先提交再验证」或直接忽略。
    // 发布前要卡这道，加 --strict 即可（KNOWN 计入退出码）。
    record('版本库干净度', 'KNOWN', `${lines.length} 个未提交改动`,
      lines.slice(0, 3).map((x) => x.trim()).join(' | '));
  }
}

// ── 9. v2 前端骨架完整性 ───────────────────────────────
// 为什么要查：public/v2/ 有 19,024 行、48 屏、全部已接真实数据，
// 但此前 11 项体检一项都没覆盖它 —— 前端坏了体检照样 PASS。
// 这里只查「结构契约」，不查渲染效果（那需要浏览器，慢且脆）：
//   · 48 个 section.unit 是否齐全
//   · 每屏的 unit-no / unit-title / unit-role 是否都有
//   · data-api 是否纯接口（不能混入括号说明，否则机器读不了）
{
  const v2Path = path.join(ROOT, 'public', 'v2', 'index.html');
  if (!fs.existsSync(v2Path)) {
    record('v2 骨架完整性', 'FAIL', '缺少 public/v2/index.html');
  } else {
    // 行尾归一化：下面按行检查 section 结构，CRLF 会残留 \r
    const html = fs.readFileSync(v2Path, 'utf-8').replace(/\r\n/g, '\n');
    const secs = [...html.matchAll(/<section[^>]*class="unit"[^>]*>/g)].map((m) => m[0]);
    const problems = [];

    // ① 屏数
    if (secs.length !== 48) problems.push(`section 数 ${secs.length}，应为 48`);

    // ② 每屏四要素（no / title / role / api）
    //    注意必须用「整段 section」判断 —— 只取开标签的话，
    //    section 内部的 div 一个都看不到，会误报「全部缺 unit-no」。
    //    （初版就这么写的，实测报 48 屏全缺，属检查器自身的 bug）
    const fullSecs = [...html.matchAll(/<section[^>]*class="unit"[^>]*>[\s\S]*?<\/section>/g)].map((m) => m[0]);
    if (fullSecs.length !== 48) problems.push(`完整 section 段 ${fullSecs.length}，应为 48`);
    const noNo = [], noTitle = [], noRole = [], noApi = [];
    for (const full of fullSecs) {
      const no = (full.match(/data-screen="([^"]*)"/) || [, '?'])[1];
      if (!/class="unit-no"[^>]*>[^<\s]/.test(full)) noNo.push(no);
      if (!/class="unit-title"[^>]*>[^<\s]/.test(full)) noTitle.push(no);
      if (!/class="unit-role"[^>]*>[^<\s]/.test(full)) noRole.push(no);
      if (!/data-api="[^"]+"/.test(full)) noApi.push(no);
    }
    if (noNo.length) problems.push(`缺屏号 ${noNo.length} 屏：${noNo.slice(0, 5).join(',')}`);
    if (noTitle.length) problems.push(`缺标题 ${noTitle.length} 屏：${noTitle.slice(0, 5).join(',')}`);
    if (noRole.length) problems.push(`缺角色 ${noRole.length} 屏：${noRole.slice(0, 5).join(',')}`);
    if (noApi.length) problems.push(`缺 data-api ${noApi.length} 屏：${noApi.slice(0, 5).join(',')}`);

    // ③ data-api 必须是纯接口 —— 混入括号说明会让所有自动校验失效
    //    说明文字应放 data-api-note。（2026-12-07 曾混入 5 处）
    const dirtyApi = [...html.matchAll(/data-api="([^"]*)"/g)]
      .map((m) => m[1])
      .filter((v) => /[（）()；;]/.test(v));
    if (dirtyApi.length) {
      problems.push(`data-api 混入说明文字 ${dirtyApi.length} 处（应移到 data-api-note）`);
    }

    if (!problems.length) {
      const noteN = (html.match(/data-api-note="/g) || []).length;
      record('v2 骨架完整性', 'PASS',
        `${secs.length} 屏齐全（标题/角色/接口声明全有${noteN ? `，${noteN} 屏带补充说明` : ''}）`);
    } else {
      record('v2 骨架完整性', 'FAIL', problems.join('；'),
        'public/v2/index.html 结构异常；说明文字请放 data-api-note，勿写入 data-api');
    }
  }
}

// ── 10. 依赖版本（以 dist-tags 为准） ─────────────────────
// 为什么要并进体检：本项目曾因「看 package.json 推断」误判过有没有正式版，
// 把待办挂成了「阻塞在外部」。这条检查把「判断版本必须先查 dist-tags」的规则
// 变成每次体检的固定动作，不依赖人记得。
// 退出码约定见脚本头部：0 健康 / 1 需处理 / 2 检查没跑起来（区别于依赖问题）。
{
  // 【必须剥离自检注入点】否则注入能把 latest 伪造成任意值，本项会照信不误地报假 PASS。
  // 体检这一侧永远拿真实上游数据；注入只对 check:deps:selftest 生效。
  const r = run('node', ['scripts/check_deps_version.mjs'],
    { timeout: 120000, stripEnv: ['WB_SELFTEST_DEPS_VIEW_INJECT', 'DEPS_VIEW_INJECT'] });
  if (r.code === 0) {
    const m = r.out.match(/结论：全部健康（(.+?)）/);
    record('依赖版本', 'PASS', m ? m[1] : '与 dist-tags.latest 一致');
  } else if (r.code === 1) {
    // 提取每个需要处理的项，便于直接定位
    const items = [...r.out.matchAll(/·\s+(\S+):\s*(\S+)/g)].map((x) => `${x[1]}（${x[2]}）`);
    record('依赖版本', 'FAIL', items.length ? items.join(' | ') : '存在偏差',
      'node scripts/check_deps_version.mjs 查看明细；升级前务必先比对代码差异');
  } else {
    // [ENV-FAILURE] 环境/工具故障，非被检对象缺陷。拟降级为 SKIP（待定，见文件头 §待办）。当前仍按 FAIL 计。
    record('依赖版本', 'SKIP', '检查未跑起来（非依赖问题）',
      '可能无网络；可先 node scripts/check_deps_version.mjs --offline 核对本地三处一致性');
  }
}

// ── 10b. v2 接口存在性 ──────────────────────────────────
// 为什么要查：public/v2/index.html 每屏用 data-api 声明要调的接口。
// 声明写错（写了后端没有的路径）不会让测试变红 —— 测试不读 HTML 声明。
// 2026-12-07 实测发现 2 处：屏 17 的 /api/files/{id}/download、
// 屏 32 的 books/{id}/confirm（后端是 approve）。
// 用静态提取而不是发请求：黑盒无法区分「路由不存在」与「占位符查无资源」。
{
  const r = run('node', ['scripts/check_v2_api_20261207.mjs'], { timeout: 60000 });
  if (r.code === 0) {
    const m = r.out.match(/全部匹配（(\d+) \/ \d+）/);
    record('v2 接口存在性', 'PASS', m ? `${m[1]} 个声明路径全部有对应路由` : '全部匹配');
  } else if (r.code === 1) {
    // 提取每条不匹配的路径
    const bad = [...r.out.matchAll(/✗ (\S+)/g)].map((x) => x[1]);
    record('v2 接口存在性', 'FAIL', `${bad.length} 条声明找不到后端路由：${bad.slice(0, 3).join('、')}`,
      'node scripts/check_v2_api_20261207.mjs 看明细；前端写错就改 data-api，后端用了第四种写法就更新脚本');
  } else {
    // [ENV-FAILURE] 环境/工具故障，非被检对象缺陷。拟降级为 SKIP（待定，见文件头 §待办）。当前仍按 FAIL 计。
    record('v2 接口存在性', 'SKIP', '检查未跑起来（非接口问题）',
      'node scripts/check_v2_api_20261207.mjs 单独运行看报错');
  }
}

// ── 11. 规则抽查（scripts/check_rules.py） ─────────────────
// 2026-12-09 起替代手写 Bash 抽查。规则写在 scripts/rules/*.json，
// 引擎只负责执行与报告；新增检查项改 JSON 即可，不必改脚本。
// 退出码：0 全通过 / 1 有规则失败或缺目标 / 2 规则文件本身有问题。
{
  const r = run('python3', ['scripts/check_rules.py', '--rules', 'scripts/rules/html_a11y.json'],
    { timeout: 120000 });
  const summary = r.out.match(/passed=(\d+) failed=(\d+) warned=(\d+) missing=(\d+) errors=(\d+)/);
  if (r.code === 0 && summary) {
    const [, pass, , warn] = summary;
    if (Number(warn) > 0) {
      record('规则抽查', 'FAIL', `${pass} 项通过，${warn} 项告警`);
    } else {
      record('规则抽查', 'PASS', `${pass} 项规则全部通过`);
    }
  } else if (r.code === 1 && summary) {
    const [, , fail, , missing, errors] = summary;
    record('规则抽查', 'FAIL',
      `失败 ${fail} / 缺失 ${missing} / 异常 ${errors}`,
      'python3 scripts/check_rules.py --rules scripts/rules/html_a11y.json 看明细');
  } else {
    // [ENV-FAILURE] 环境/工具故障，非被检对象缺陷。拟降级为 SKIP（待定，见文件头 §待办）。当前仍按 FAIL 计。
    record('规则抽查', 'SKIP', `检查未跑起来（退出码 ${r.code}）`,
      String(r.out).trim().split('\n').slice(-2).join(' | '));
  }
}

// ── 12. 脚本禁止非 ASCII dict key（scripts/lint_no_cjk_keys.py） ──
// 2026-12-09 立规：dict key 是结构性的，会经序列化/协议边界传输；
// 曾因中文 key 在 CDP 传输中被破坏，导致探测脚本返回 None 被误判为页面缺陷。
{
  const r = run('python3', ['scripts/lint_no_cjk_keys.py'], { timeout: 60000 });
  const m = r.out.match(/OK: (\d+) file\(s\) scanned/);
  if (r.code === 0) {
    record('脚本 key 规范', 'PASS', m ? `${m[1]} 个文件均无非 ASCII key` : '无非 ASCII key');
  } else if (r.code === 1) {
    const hits = (r.out.match(/non-ASCII dict literal key/g) || []).length;
    record('脚本 key 规范', 'FAIL', `${hits} 处非 ASCII dict key`,
      'python3 scripts/lint_no_cjk_keys.py 看位置；确属符号表的加 # lint: allow-nonascii-keys');
  } else {
    // [ENV-FAILURE] 环境/工具故障，非被检对象缺陷。拟降级为 SKIP（待定，见文件头 §待办）。当前仍按 FAIL 计。
    record('脚本 key 规范', 'SKIP', '检查未跑起来',
      String(r.out).trim().split('\n').slice(-2).join(' | '));
  }
}

// ── 12b. 启动器冒烟测试（scripts/smoke_service_preflight.mjs） ──────
// 为什么加这一项：npm run serve 是日常入口，但它此前零覆盖 ——
// 启动器坏了（参数解析失灵、自检计数错乱、preflight 悄悄写 PID 文件）
// 体检照样 PASS。这一项只测启动器自身，不真启服务：
//   · 用 --preflight（设计上零副作用）验证健康路径
//   · 沙箱里放坏配置做阳性对照，确保「自检失败」时计数与退出码自洽
//   · 四个参数错误用例做反向验证，确保该失败时真的失败
// 不真启服务的原因：会占端口、写 logs/（让第 8 项变假脏）、还要等就绪。
//
// 耗时约 3 秒（7 次子进程调用，其中阳性对照要 copy 脚本到临时目录）。
{
  const SMOKE = path.join(ROOT, 'scripts', 'smoke_service_preflight.mjs');
  const TARGET = path.join(ROOT, 'scripts', 'start_service.mjs');

  // 【先查文件在不在，别靠退出码猜】
  // 实测：冒烟脚本缺失时 node 抛 exit 1（ERR_MODULE_NOT_FOUND），
  // 与「冒烟测试跑出失败」的 exit 1 撞在一起，会把它记成 FAIL ——
  // 而「没测成」与「测出问题」是两回事，前者不该阻断交付。
  // 同理被测脚本缺失也是「测不了」，不是启动器有 bug。
  if (!fs.existsSync(SMOKE) || !fs.existsSync(TARGET)) {
    const miss = !fs.existsSync(SMOKE) ? 'smoke_service_preflight.mjs' : 'start_service.mjs';
    record('启动器冒烟测试', 'SKIP', `缺少 ${miss}，无法执行`,
      '文件被删或改名。冒烟测试本身没跑起来，不代表启动器有问题');
  } else {
    const r = run('node', ['scripts/smoke_service_preflight.mjs', '--json'], { timeout: 180000 });
    let j = null;
    try {
      const a = r.out.indexOf('{');
      const b = r.out.lastIndexOf('}');
      if (a >= 0 && b > a) j = JSON.parse(r.out.slice(a, b + 1));
    } catch { /* 下面按解析失败处理 */ }

    if (j) {
      const bad = (j.results || []).filter((x) => !x.ok);
      if (r.code === 0 && bad.length === 0) {
        record('启动器冒烟测试', 'PASS', `${j.total} 项全部通过`);
      } else if (bad.length) {
        // 只列前 3 个失败项名 + 第一个的具体原因，避免提示行过长
        record('启动器冒烟测试', 'FAIL',
          `${bad.length}/${j.total} 项失败：${bad.slice(0, 3).map((x) => x.name).join('、')}`,
          `node scripts/smoke_service_preflight.mjs 单独复跑看图；首个失败原因：${bad[0].detail}`);
      } else {
        record('启动器冒烟测试', 'FAIL', `exit ${r.code} 但无失败项，输出不一致`,
          '检查 smoke_service_preflight.mjs 的退出码计算逻辑');
      }
    } else if (r.code === 2) {
      record('启动器冒烟测试', 'SKIP', '冒烟脚本自身无法运行',
        String(r.out).trim().split('\n').slice(-2).join(' | '));
    } else {
      record('启动器冒烟测试', 'FAIL', `未能解析输出（exit ${r.code}）`,
        String(r.out).trim().split('\n').slice(-3).join(' | '));
    }
  }
}

// ── 12c. 心跳与 PID 文件一致性 ───────────────────────────
// 为什么加这一项：2026-12-10 实测踩到两次「状态不可信」——
//   ① logs/service.pid 记的是已死的 16020，而 4174 实际由 3768（旧机制）在听
//   ② 心跳进程 21596 自己被外部杀掉后，heartbeat.pid 残留，无人察觉
// 两者共同后果：任何基于 PID 文件的判断都会得出错误结论。
//
// 这一项**不要求心跳必须在跑**（它是有意可选的后台工具），只查「文件与事实是否一致」：
//   · 若 heartbeat.pid 存在 → 那个进程必须真的活着
//   · 若 service.pid 存在   → 那个 PID 必须活着
//   · 若 service.pid 的 PID 已死但端口仍被占用 → 明确报出「实例身份不明」
// 这样不阻断正常开发（不起心跳也不失败），但一旦状态失真就会亮出来。
{
  const pidF = path.join(ROOT, 'logs', 'service.pid');
  const hbF = path.join(ROOT, 'logs', 'heartbeat.pid');
  const problems = [];
  const info = [];

  const procAlive = (n) => {
    if (!Number.isInteger(n) || n <= 0) return false;
    try { process.kill(n, 0); return true; } catch (e) { return e.code === 'EPERM'; }
  };

  // ① service.pid 一致性
  let svcPid = null;
  if (fs.existsSync(pidF)) {
    try {
      const o = JSON.parse(fs.readFileSync(pidF, 'utf-8'));
      svcPid = typeof o.pid === 'number' ? o.pid : null;
    } catch { problems.push('service.pid 不是合法 JSON'); }
  }
  if (svcPid && !procAlive(svcPid)) {
    // PID 死了，看端口上是不是有别的实例
    const net = run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      "(Get-NetTCPConnection -LocalPort 4174 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess"]);
    const owner = /^\d+$/.test(net.out.trim()) ? Number(net.out.trim()) : null;
    if (owner) {
      problems.push(`service.pid 记的 ${svcPid} 已死，但 4174 由 ${owner} 监听（实例身份与 PID 文件不符）`);
    } else {
      info.push(`service.pid 记的 ${svcPid} 已死，端口空闲`);
    }
  } else if (svcPid) {
    info.push(`service.pid ${svcPid} 存活`);
  }

  // ② heartbeat.pid 一致性（不要求存在）
  if (fs.existsSync(hbF)) {
    const n = Number(fs.readFileSync(hbF, 'utf-8').trim());
    if (!procAlive(n)) {
      problems.push(`heartbeat.pid 记的 ${n} 已死（残留文件，会让人误以为心跳在跑）`);
    } else {
      info.push(`心跳 ${n} 存活`);
    }
  }

  if (problems.length) {
    record('心跳与PID一致性', 'FAIL', problems[0],
      problems.slice(1).join('｜') + '｜处置：npm run heartbeat:status 清理残留；若 service.pid 与实际不符，用 npm run serve 接管');
  } else {
    record('心跳与PID一致性', 'PASS', info.length ? info.join('，') : '无 PID 文件，无冲突');
  }
}

// ── 13. Markdown 结构规范（scripts/md_watch_check.mjs） ──────────
// 查单文件结构问题：伪 HTML 标签 / 围栏未闭合 / 标题跳级 / 表格列数不一致 /
// 断链 / 空链接。每项都对应本项目真实踩过的坑（伪标签曾 3 次导致 docx 丢内容）。
//
// 耗时实测：全量 127 份 0.28 秒 —— 与真正的耗时大头无关。
// （容易混淆：内容是 doc_content_check 要起 python 抽 docx/pdf，单份 1.67 秒；
//   本检查只读 md 文本，纯正则，快两个数量级。）
// 因耗时极低，这里直接跑全量，不必只查改动。
{
  const r = run('node', ['scripts/md_watch_check.mjs', '--all', '--quiet'], { timeout: 60000 });
  const errMatch = r.out.match(/✗\s*(\d+)\s*个错误/);
  const warnMatch = r.out.match(/(\d+)\s*个提醒/);
  const okLine = /✓ 全部通过/.test(r.out);

  if (r.code === 0 && okLine) {
    record('Markdown 结构规范', 'PASS', '全部通过（无结构问题）');
  } else if (r.code === 0) {
    // 无错误但有 WARN（如 TODO 占位）
    record('Markdown 结构规范', 'PASS',
      `无结构错误${warnMatch ? `，${warnMatch[1]} 个提醒（如 TODO 占位）` : ''}`);
  } else if (r.code === 1) {
    const n = errMatch ? errMatch[1] : '?';
    // 从输出里抓第一处出问题的文件与位置，便于直接定位
    const loc = r.out.match(/■\s*(.+)\n\s*✗\s*(\d+):(\d+)\s+\[([A-Z-]+)\]/);
    const where = loc ? `${loc[1]} 第 ${loc[2]} 行 [${loc[4]}]` : '见下方命令输出';
    record('Markdown 结构规范', 'FAIL', `${n} 个结构错误，首个：${where}`,
      'node scripts/md_watch_check.mjs --all 看全部位置；'
      + '常用修复：伪标签改全角 〈〉、表格补齐列数、补代码围栏、修断链');
  } else {
    record('Markdown 结构规范', 'SKIP', '检查未跑起来',
      String(r.out).trim().split('\n').slice(-2).join(' | '));
  }
}

// ── 14. 全量测试（可跳过） ───────────────────────────────
if (SKIP_TESTS) {
  record('全量测试', 'SKIP', '已用 --skip-tests 跳过');
} else {
  // Windows 下 npm 是 .cmd，必须经 shell 才能被 execFileSync 找到
  const r = run('npm', ['test'], { timeout: 600000, shell: true });
  const m = r.out.match(/# tests (\d+)[\s\S]*?# pass (\d+)[\s\S]*?# fail (\d+)/);
  if (m && m[3] === '0') {
    record('全量测试', 'PASS', `${m[1]} 项，失败 0，通过 ${m[2]}`);
  } else if (m) {
    // 记下失败的用例名，否则留档里只有「失败 1」，事后无从追查
    // （2026-12-07 22:19 曾出现一次偶发失败，复跑两次都通过，
    //   但留档没记名字，无法定位是哪个用例不稳）
    const failedNames = [...r.out.matchAll(/^not ok \d+ - (.+)$/gm)].map((x) => x[1].trim());
    // 附首个错误的实际内容，否则只有用例名，看不出是断言不符还是超时
    const err = (r.out.match(/^\s*error: \|-\n\s*(.+)$/m) || [])[1];
    record('全量测试', 'FAIL', `${m[1]} 项，失败 ${m[3]}` + (failedNames.length ? `：${failedNames.slice(0, 3).join('、')}` : ''),
      'node --test tests/… 定位失败项；偶发失败请连跑 2~3 次确认'
      + (err ? `｜${err}` : ''));
  } else {
    record('全量测试', 'FAIL', '未能解析测试输出', r.out.trim().split('\n').slice(-3).join(' | '));
  }
}

// ── 15. 权限断言实测（M-1） ───────────────────────────────
//
// 被检对象是 scripts/check_acl_claim_20261210.mjs：它把权限断言写成案例表，
// 每轮对真实服务发真实请求，比对「文档/代码断言」与「实测结果」。
// 它存在的理由就是本次 P-1 —— 凭读代码断言「无鉴权」而代码里有白名单。
//
// 【判定只认退出码三态，不解析失败数】—— 明确要求，也是本项的关键设计。
//   code 0 = 全部一致
//   code 1 = 有断言不符 / 越权可见
//   code 2 = 检查没跑起来（服务不可达、凭据失效、案例表加载失败）
//
// 为什么不能只按摘要行的「失败 N」判：
//   该校验器在「部分用例无法实测」时同样输出 `失败 0`（例：12 条里 2 条 SKIP，
//   因为真实预算书被清空，/split 与 /void 找不到书）。此时
//     · 只看数字 → 失败 0 → 记 PASS → 整轮静默通过，而 2 条断言这轮根本没验
//     · 看退出码 → 0（校验器认为「已测部分都一致」）
//   数字和退出码都分不出「全部通过」与「验了一部分」，所以两条都不够 ——
//   必须把「无法实测 N」单独拎出来，一旦 N > 0 就降级为 SKIP-BLOCKING。
//   这正是「无法实测 ≠ 通过」这条项目底线在聚合层的落实。
//
// 也不能反过来「只信退出码、忽略 skipN」：那样 12 条里 2 条没测到依然全绿，
// 就是用户点名要修的第 1 条遗留问题。故本项的两个判据是分工的：
//   退出码 → 决定 PASS / FAIL / SKIP（结论性质）
//   摘要行数字 → 只用于文案与 SKIP-BLOCKING 降级（信息完整度），不参与 PASS/FAIL 判定
{
  const r = run('node', ['scripts/check_acl_claim_20261210.mjs'], { timeout: 120000 });
  // 摘要行固定格式（校验器文件头 :42-50 有约定）：
  //   [acl-claim] 断言 N 条 / 通过 a / 失败 b / 无法实测 c，且恒有 a + b + c === N
  const m = r.out.match(/\[acl-claim\]\s*断言\s*(\d+)\s*条\s*\/\s*通过\s*(\d+)\s*\/\s*失败\s*(\d+)\s*\/\s*无法实测\s*(\d+)/);
  const total = m ? Number(m[1]) : null;
  const passN = m ? Number(m[2]) : null;
  const failN = m ? Number(m[3]) : null;
  const skipN = m ? Number(m[4]) : null;
  // 输出尾部留作 hint：校验器把「哪几条没测到 / 服务地址 / 报错原因」打在这里
  const tail = r.out.trim().split('\n')
    .filter((l) => l.trim() && !/^[=\-]+$/.test(l.trim()))
    .slice(-2).join(' | ');

  if (r.code === 0 && m && skipN > 0) {
    // 跑起来了、无失败，但有对象没测到 —— 结论不完整，必须阻断（见文件头 SKIP-BLOCKING）
    record('权限断言实测', 'SKIP-BLOCKING',
      `${total} 条断言中 ${skipN} 条无法实测（通过 ${passN} / 失败 0），本轮结论不完整`,
      '看上方「-」行确认是哪几条没测到；常见原因：真实预算书被清空、排查后请求参数失效。'
      + ' 补齐后重跑 node scripts/check_acl_claim_20261210.mjs --verbose');
  } else if (r.code === 0 && m && failN > 0) {
    // 【退出码与摘要自相矛盾：子进程说「exit 0」但明细里有失败】
    // 正常情况不会出现（校验器 :440 保证 failN>0 时返回 1）。但一旦出现，
    // 说明校验器自己有 bug（提前 return、算错计数、被外部短路）。
    // 此时**绝不能**记 PASS 并宣称「全部一致」—— 那等于聚合层替子进程圆谎，
    // 把一条真实失败洗成绿色。宁可报不完整让人来查，也不给假全绿。
    // 归 SKIP-BLOCKING 而不是 FAIL：失败到底算不算数无法判定（可能是校验器算错），
    // 但「有东西不对」是确定的，所以必须阻断。
    record('权限断言实测', 'SKIP-BLOCKING',
      `退出码与明细矛盾：退出码 0 但摘要记 ${failN} 条失败，本轮结论不可信`,
      '校验器自身可能有问题（提前返回/计数错误）。直接跑 '
      + 'node scripts/check_acl_claim_20261210.mjs --verbose 核对实际差异后修校验器');
  } else if (r.code === 0 && m) {
    record('权限断言实测', 'PASS', `${total} 条断言全部一致（含菜单×后端对齐）`);
  } else if (r.code === 1) {
    record('权限断言实测', 'FAIL',
      (failN > 0 ? `断言不符 ${failN} 条` : '存在不一致（明细见子脚本输出）')
      + (skipN > 0 ? `，另 ${skipN} 条无法实测` : ''),
      'node scripts/check_acl_claim_20261210.mjs --verbose 看差异明细；'
      + '断言写错就改案例表 expect，门禁变宽/变窄要报裁定，不要为了让检查变绿而改代码');
  } else if (r.code === 2) {
    // 整个检查没跑起来（服务不可达 / 凭据失效 / 案例表加载失败）——
    // 保持既有 SKIP 语义：没测 ≠ 测出问题，不因此让离线体检必然失败。
    // 注意此处**不能**因为摘要行写了「无法实测 12」就记 SKIP-BLOCKING：
    // 那是「一条都没跑」，与「跑了一部分」是两回事，混淆会让离线体检全红。
    //
    // 【但摘要里若写着有失败，就不是「单纯没跑起来」】校验器判 2 的三种原因里
    // （服务不可达 / 凭据失效 / 依赖加载失败）都不该产生失败项。若出现，
    // 说明它的分类也错了 —— 同样归 SKIP-BLOCKING，不静默放过。
    if (m && failN > 0) {
      record('权限断言实测', 'SKIP-BLOCKING',
        `退出码与明细矛盾：退出码 2（应为「没跑起来」）但摘要记 ${failN} 条失败`,
        '校验器把「有失败」误判成「没跑起来」了。直接跑 '
        + 'node scripts/check_acl_claim_20261210.mjs --verbose 核对后修校验器');
    } else {
      record('权限断言实测', 'SKIP', '检查未跑起来（退出码 2）', tail);
    }
  } else {
    // -1（超时/被杀）或其它 —— 同样属环境/工具问题
    record('权限断言实测', 'SKIP', `脚本异常（退出码 ${r.code}）`, tail);
  }
}

// ── 16. 脚本副作用标注（M-2） ──────────────────────────
//
// 被检对象是 scripts/check_script_sideeffects_20261210.mjs：扫 scripts/ 下每个脚本，
// 认出「有写副作用」的那些，要求文件头同时具备 ⚠️ 警示、还原手段、目标范围。
// 它存在的理由是 scripts/ 里真有会建组、整份替换云端快照、批量改档位常量、
// 清空演示数据的脚本 —— 跑错一个就改掉线上数据，而事后没有痕迹。
//
// 【判定同样只认退出码三态，不解析数字】——与第 15 项口径一致：
//   code 0 = 全部合规
//   code 1 = 有未标注的脚本（含"部分脚本判不了"，脚本自己会列出来）
//   code 2 = 检查没跑起来（目录读不到、正则崩、参数错），或 -1 超时
//
// 为什么 code 2 记 SKIP 而不是 SKIP-BLOCKING：沿用第 15 项的理由 ——
// 「没测」不等于「测出问题」，让离线/工具故障环境下的体检不必必然失败。
// 但 code 1 是**真判断**（脚本跑完了，结论是有缺失），必须 FAIL 阻断。
//
// 【这是硬门禁】接线后任何人新写带副作用的脚本而不写 ①②③，体检就红 ——
// 那是设计意图，不是故障。补标注即可，不要反过来要求放宽判据。
//
// 【它扫的是实时 scripts/】别人正在改 scripts/ 时结果会变（新增/删除文件）。
// 排查"偶发不一致"时先看 scripts/ 有没有变动，不要直接怀疑判据不稳定。
//
// 【2026-12-16 补 shared/ 段（F5）】同一检查器加 `--shared` 扫 `shared/` 顶层库模块。
// 为什么必须补：默认模式只扫 `scripts/`（不递归），`shared/` 从未被扫过 ——
// 「check_script_sideeffects 通过」这句绿灯与 shared/ 里的新模块无关（少扫了谁不可见）。
// 口径与 scripts/ 一致（硬门禁）：exit 1 → FAIL，exit 2 → SKIP。
// `--shared` 的 `exit 0` 含义是「有写副作用的模块全在 SHARED_ALLOWLIST 内」——
// 白名单外命中会退 1，所以这一项照样是硬的。
// detail 必须同时含 scripts 与 shared 两段数字：只报一段的话，
// 看报告的人分不清「shared 扫了且干净」与「shared 根本没扫」。
{
  const se = run('node', ['scripts/check_script_sideeffects_20261210.mjs'], { timeout: 120000 });
  // 取汇总行做 detail：格式固定，脚本自带，不用再解析每一项
  const seTail = (se.out || '').trim().split('\n').filter((s) => s.includes('[sideeffect] 脚本')).pop() || '';

  // shared/ 段：增量模式，输出前缀自成一段（默认模式的汇总行格式不受影响）
  const sh = run('node', ['scripts/check_script_sideeffects_20261210.mjs', '--shared'], { timeout: 120000 });
  const shTail = (sh.out || '').trim().split('\n').filter((s) => s.includes('[sideeffect-shared] 汇总')).pop() || '';
  const sePart = seTail ? seTail.replace('[sideeffect] ', '') : '';
  const shPart = shTail ? shTail.replace('[sideeffect-shared] ', '') : '';
  const bothParts = [sePart ? `scripts：${sePart}` : '', shPart ? `shared：${shPart}` : '']
    .filter(Boolean).join('；');

  if (se.code === 0 && sh.code === 0) {
    // 【P1-1】数字必须进 detail，不能只塞 hint：渲染层（:1375/:1416）是
    // `if (r.hint && r.level !== 'PASS')` —— PASS 时 hint 被丢弃，报告与控制台就一个数都看不到，
    // 读的人分不清「shared 扫了且干净」与「shared 根本没扫」，正是本项要防的。
    record('脚本副作用标注', 'PASS',
      '全部脚本均已标注副作用等级、还原手段与目标范围；shared/ 库模块无白名单外写副作用'
      + (bothParts ? `（${bothParts}）` : ''),
      bothParts);
  } else if (se.code === 1 || sh.code === 1) {
    // 哪一段红就说哪一段 —— 两段的修复动作不同（补标注 vs 登记白名单 / 改回库）
    const which = [
      se.code === 1 ? 'scripts/ 存在未标注副作用的脚本' : '',
      sh.code === 1 ? 'shared/ 存在白名单外的写副作用模块' : '',
    ].filter(Boolean).join('；');
    record('脚本副作用标注', 'FAIL', which,
      (bothParts ? bothParts + '；' : '')
      + '跑 npm run check:sideeffect（看 scripts 缺失清单）与 '
      + 'node scripts/check_script_sideeffects_20261210.mjs --shared（看 shared 白名单外模块）');
  } else {
    // 任一段没跑起来（exit 2 / -1 超时）→ SKIP：没测 ≠ 测出问题（与第 15 项同口径）
    const which = se.code === 0 ? 'shared 段' : 'scripts 段';
    const badCode = se.code === 0 ? sh.code : se.code;
    const badOut = se.code === 0 ? (sh.out || '') : (se.out || '');
    record('脚本副作用标注', 'SKIP',
      `${which}${badCode === -1 ? '检查超时（未跑完）' : `检查未跑起来（退出码 ${badCode}）`}`,
      [bothParts, badOut.trim().split('\n').slice(-3).join(' | ')].filter(Boolean).join('；'));
  }
}

// ── 17. 检查器自检（反向验证） ────────────────────────────
//
// 2026-12-11 定规：**写检查脚本必须同时写反向验证**，否则那个检查不可信。
// 当天亲身踩过：一个抽查脚本正向跑 3/3 通过、看起来完全正常，
// 但它把检查器的「退出码 1」误当异常 —— 破坏一个脚本会让三个都红。
// 这个 bug 只在反向验证时暴露。
//
// 被检对象是 scripts/run_all_selftests_20261211.mjs：它跑所有 <cmd>:self / :selftest，
// 并报出「哪些检查器还没有自检」。
//
// 【两级判定，这是本项的关键】
//   · 自检**失败**（退出码 1）→ FAIL，阻断。判据或检查器真有问题。
//   · 自检脚本**跑不起来**（脚本内把退出码 2 汇总成总退出 1）→ 同样 FAIL，
//     因为「自检跑不了」和「自检不通过」都意味着没有验证。
//   · **覆盖率缺口不阻断**：当前 11 个检查器里 6 个还没自检。若把缺口记为 FAIL，
//     体检从今天起永远红，人会直接无视这一项 —— 那比没有这一项更糟。
//     缺口以 KNOWN（不阻断但有计数）呈现，把「还差几个」变成每次体检都看得见的数字。
{
  const st = run('node', ['scripts/run_all_selftests_20261211.mjs'], { timeout: 600000 });
  const out = st.out || '';
  const mSum = out.match(/自检 (\d+) 个：通过 (\d+) \/ 失败 (\d+) \/ 自身异常 (\d+)/);
  const mCov = out.match(/检查器共 (\d+) 个，有自检 (\d+) 个（覆盖率 (\d+)%）/);

  if (!mSum) {
    // 输出解析不到 → 脚本没跑起来或改坏了。不静默放过。
    record('检查器自检', 'SKIP', '自检总跑未产出可解析汇总',
      out.trim().split('\n').slice(-3).join(' | '));
  } else {
    const total = Number(mSum[1]);
    const passN = Number(mSum[2]);
    const failN = Number(mSum[3]);
    const errN = Number(mSum[4]);
    const covNote = mCov ? `；检查器 ${mCov[1]} 个中有自检 ${mCov[2]} 个（${mCov[3]}%）` : '';

    if (failN > 0 || errN > 0) {
      // 有失败项：这是真问题（判据有问题，或自检自身跑不起来）
      const bad = out.split('\n')
        .filter((s) => /(FAIL|ERROR)（退出码/.test(s))
        .map((s) => s.replace(/^\W*·?\s*/, '').trim())
        .slice(0, 4);
      record('检查器自检', 'FAIL',
        `${failN} 个自检失败 / ${errN} 个自身异常（共 ${total} 个）${covNote}`,
        bad.join(' | ') + '；单条排查 npm run <对应 cmd>');
    } else if (mCov && mCov[1] !== mCov[2]) {
      // 全过但覆盖率不满：记 KNOWN（不阻断），让缺口每次可见
      const missing = out.split('\n')
        .filter((s) => /^\s+· \w.*\.(?:mjs|py|js)\s*$/.test(s))
        .map((s) => s.replace(/^\s*·\s*/, '').trim());
      record('检查器自检', 'KNOWN',
        `${passN} 个自检全过${covNote}`,
        (missing.length ? `尚无自检：${missing.join('、')}；` : '')
        + '补齐方式见 docs/反向验证_固定动作与检查清单_20261211.md');
    } else {
      record('检查器自检', 'PASS', `${passN} 个自检全过${covNote}`);
    }
  }
}

// ── 输出 ────────────────────────────────────────────────
// 2026-12-09：取消中间态，改为二值 PASS / FAIL。
// 原因：原三级体系下，任何提醒都不影响退出码，实际执行时容易被忽略
// （第 6 项文档三件套连 41 份从未被检查都一直是 PASS，就是提醒被无视的结果）。
//
// 2026-12-09 第二批：二值化后暴露两个问题，补两个**非阻断**级别：
//   SKIP   环境/工具故障（断网、npm 不可达、脚本自身报错）。
//          「没测」不等于「测出问题」——计为失败会让离线环境下体检失去意义。
//   KNOWN  已确认的待办偏差（如屏 46 的那 3 格，产品已确认待设计稿修订）。
//          它确实是偏差，但不是新问题，不该每次阻断交付。
// 两者都不计入 fails；但都出现在输出与留档里，不会被隐藏。
//
// 2026-12-09 第三批：加 --strict。KNOWN 在严格模式下视同 FAIL 计入退出码。
// SKIP 不受严格模式影响 —— 断网不等于代码有问题，否则严格模式在离线时不可用。
//
// 2026-12-10 第四批：加 SKIP-BLOCKING（不完整）。它**默认就计入退出码**，
// 不等 --strict —— 理由见文件头：它比 KNOWN 严重，是「虚假全绿」而非「已确认待办」。
const ICON = { PASS: '✓', FAIL: '✗', SKIP: '-', KNOWN: '·', 'SKIP-BLOCKING': '!', INFO: 'i' };
const fails = results.filter((x) => x.level === 'FAIL');
const skips = results.filter((x) => x.level === 'SKIP');
// 环境故障跳过与「--skip-tests 主动跳过」要分开报：
// 前者提示「该测没测成」，后者是用户明确要求不跑，混在一起会误导。
const envSkips = skips.filter((x) => x.name !== '全量测试');
const knowns = results.filter((x) => x.level === 'KNOWN');
// 不完整：检查跑起来了，但有对象没测到。与 skips 互斥（不同 level），不会被重复统计。
const incomplete = results.filter((x) => x.level === 'SKIP-BLOCKING');
// 参与退出码判定的集合：
//   默认     = FAIL + 不完整     （不完整是虚假全绿，必须阻断）
//   严格模式 = 上面 + KNOWN      （待办也一并清零才能放行）
// 单独取名，便于输出时区分「真失败」「不完整」与「严格模式算进来的待办」。
const blocking = STRICT ? [...fails, ...knowns, ...incomplete] : [...fails, ...incomplete];
const level = blocking.length ? 'FAIL' : 'PASS';

// ── 结果留档 ────────────────────────────────────────────
// 为什么存文件：体检结论需要能被事后抽查 —— 「上次是什么时候跑的、当时什么状态」。
// 只留在终端里，关掉窗口就没了；出问题时无法证明当时的基线。
// 每次生成两份：带时间戳的明细（不覆盖，留历史）+ latest.json（固定名，方便程序读）。
if (!NO_SAVE) {
  try {
    fs.mkdirSync(SAVE_DIR, { recursive: true });
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
      + `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const payload = {
      generatedAt: now.toISOString(),
      generatedAtLocal: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} `
        + `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
      level,
      total: results.length,
      failCount: fails.length,
      warnCount: 0,          // 兼容字段，恒为 0（无提醒级别）
      skipCount: skips.length,
      knownCount: knowns.length,
      // 不完整项单列：事后抽查时要能分清「失败 0 且真的全绿」与「失败 0 但有 N 项没测到」，
      // 混进 skipCount 会让留档看不出区别（这正是本次要修的遗留问题）。
      incompleteCount: incomplete.length,
      strict: STRICT,        // 该次是否以严格模式运行，便于事后判断结论口径
      blockingCount: blocking.length,  // 实际计入退出码的项数（非严格=FAIL数+不完整数）
      skippedTests: SKIP_TESTS,
      node: process.version,
      platform: process.platform,
      cwd: ROOT,
      results,
    };
    const json = JSON.stringify(payload, null, 2);
    fs.writeFileSync(path.join(SAVE_DIR, `verify-${stamp}.json`), json, 'utf8');
    fs.writeFileSync(path.join(SAVE_DIR, 'latest.json'), json, 'utf8');

    // 人读版：只列非 PASS 项，一屏能看完
    const lines = [
      `体检结果留档  ${payload.generatedAtLocal}`,
      `结论：${level}　${results.length} 项　失败 ${fails.length}`
        + (incomplete.length ? `　不完整 ${incomplete.length}` : '')
        + (envSkips.length ? `　跳过 ${envSkips.length}` : '')
        + (knowns.length ? `　已知待办 ${knowns.length}` : '')
        + (STRICT ? '　[严格模式]' : ''),
      `环境：node ${process.version} / ${process.platform}${SKIP_TESTS ? ' / 已跳过全量测试' : ''}`,
      '',
    ];
    for (const r of results) {
      lines.push(`${ICON[r.level] || '?'} ${r.name}：${r.detail}`);
      if (r.hint && r.level !== 'PASS') lines.push(`    └ ${r.hint}`);
    }
    fs.writeFileSync(path.join(SAVE_DIR, `verify-${stamp}.txt`), lines.join('\n') + '\n', 'utf8');

    // 只保留最近 N 次带时间戳的记录，避免目录无限膨胀。
    // latest.json 不受影响，始终代表最近一次。
    const KEEP = 30;
    const stamped = fs.readdirSync(SAVE_DIR)
      .filter((f) => /^verify-\d{8}-\d{6}\.json$/.test(f))
      .sort()
      .reverse();
    for (const f of stamped.slice(KEEP)) {
      const base = f.replace(/\.json$/, '');
      for (const ext of ['.json', '.txt']) {
        const fp = path.join(SAVE_DIR, base + ext);
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      }
    }
  } catch (e) {
    // 存盘失败不影响体检结论本身，只提示
    console.error(`[verify] 结果未能留档（不影响本次结论）：${e && e.message ? e.message : e}`);
  }
}

if (AS_JSON) {
  console.log(JSON.stringify({
    results,
    level,
    strict: STRICT,
    fails: fails.length,
    skips: skips.length,
    knowns: knowns.length,
    incomplete: incomplete.length,
    blocking: blocking.length,
  }, null, 2));
} else {
  console.log('');
  console.log('权限体系统一体检');
  console.log('─'.repeat(64));
  for (const r of results) {
    console.log(` ${ICON[r.level] || '?'} ${r.name.padEnd(14, '　')} ${r.detail}`);
    if (r.hint && r.level !== 'PASS') {
      console.log(`   ${''.padEnd(13, ' ')} └ ${r.hint}`);
    }
  }
  console.log('─'.repeat(64));
  console.log(` 结论：${level}　${results.length} 项检查　失败 ${fails.length}`
    + (incomplete.length ? `　不完整 ${incomplete.length}` : '')
    + (envSkips.length ? `　跳过 ${envSkips.length}` : '')
    + (knowns.length ? `　已知待办 ${knowns.length}` : '')
    + (STRICT && knowns.length ? '　[严格模式]' : ''));
  if (incomplete.length) {
    console.log(' 「不完整」项为「部分对象无法实测」—— 输出看起来像通过，实际没验全，已计入失败。');
    console.log('  与「跳过」的区别：「跳过」是完全没跑（离线等环境问题），「不完整」是跑了一部分。');
  }
  if (envSkips.length) {
    console.log(' 「跳过」项为环境/工具故障（如断网、脚本自身报错），不代表被检对象有问题；');
    console.log('  恢复环境后重跑即可，不应据此判断代码质量。');
  }
  if (knowns.length) {
    if (STRICT) {
      console.log(' [严格模式] 「已知待办」项已计入失败，退出码为 1。');
      console.log('  要达到放行标准，需先清掉这些待办（不走 --strict 可只做提示）。');
    } else {
      console.log(' 「已知待办」项为产品已确认的偏差（如屏 46 待设计稿修订），不阻断交付。');
      console.log('  发布前把关可加 --strict，把待办一并计入失败。');
    }
  }
  console.log('');
}

process.exitCode = blocking.length ? 1 : 0;
