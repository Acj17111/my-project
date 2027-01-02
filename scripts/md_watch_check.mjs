#!/usr/bin/env node
/**
 * scripts/md_watch_check.mjs · Markdown 改动即时体检
 *
 * ============================================================================
 * 一、它做什么
 * ============================================================================
 * 监听 docs/ 下 .md 文件的改动（保存即触发），对**改动过的文件**跑一组
 * 结构/规范检查，把问题按「文件:行号」列出来，便于直接跳过去修。
 *
 * 与项目里已有的检查的分工：
 *
 *   脚本                          触发方式        查什么
 *   ────────────────────────────────────────────────────────────────────
 *   verify_all_20261207.mjs       手动/npm run     全项目 18 项体检
 *   hooks/merge-check.sh          git merge/push   合并前内容丢失
 *   本脚本                        文件保存        单文件结构规范（即时反馈）
 *
 * 三者互补：本脚本给的是「编辑时立刻知道哪里写坏了」，
 * 不等提交、不跑全量、不依赖服务。
 *
 * ============================================================================
 * 二、检查项（都对应本项目真实踩过的坑）
 * ============================================================================
 *   BARE-ANGLE   伪 HTML 标签（`<url>` `<file>` 等）
 *                本项目 3 次因它导致 docx 转换丢内容。必须改全角 〈〉。
 *                不误报：跳过代码块与行内代码里的真 HTML。
 *   FENCE        代码围栏未闭合 —— 会让后续全部内容被吞进代码块
 *   HEADING      标题层级跳跃（## 直接到 ####）—— 目录生成会错层
 *   TABLE        表格列数不一致 —— 渲染后列会错位
 *   LINK         相对链接/图片指向不存在的文件 —— 断链
 *   EMPTY-LINK   空链接 `![]()` / `[文字]()` —— 通常是占位没填
 *   TODO         遗留占位（TODO/FIXME/XXX）—— 提醒但不算错
 *
 * ============================================================================
 * 三、两种用法
 * ============================================================================
 *   一次性检查（CI / 提交前）
 *     node scripts/md_watch_check.mjs                    # 只查 git 改动过的 md
 *     node scripts/md_watch_check.mjs docs/a.md docs/b.md # 查指定文件
 *     node scripts/md_watch_check.mjs --all              # 查全部 120+ 份
 *     node scripts/md_watch_check.mjs --quiet            # 只输出有问题的
 *
 *   监听模式（编辑时自动跑）
 *     node scripts/md_watch_check.mjs --watch
 *     保存 docs/ 下任意 .md → 自动重查该文件 → 有问题立刻打印
 *
 * 退出码：0 无问题 / 1 有错误（WARN 不算）/ 2 用法或环境错误
 *
 * ============================================================================
 * 四、实现约束（踩过的坑，改代码前先读）
 * ============================================================================
 *   1. 中文路径：git 输出默认转义成 "\346\234\252..."，必须带
 *      -c core.quotepath=false，否则 endsWith('.md') 全部失配、静默不检查。
 *   2. 代码块必须先摘出来再检查。否则代码里的 `<div>` 会被当伪标签，
 *      示例里的 `![](x)` 会被当断链 —— 全是假阳性。
 *   3. 行号必须基于**原始文件**计算。摘出代码块后行号会错位，
 *      所以摘出时用等量换行占位，保证行号不变。
 *   4. 监听用轮询而非 inotify：Node 无内建文件监听跨平台能力，
 *      fs.watch 在 Windows 上对编辑器「先写临时文件再改名」的保存方式
 *      经常漏事件。轮询 500ms 代价可忽略且可靠。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DOCS = path.join(ROOT, 'docs');

const ARGV = process.argv.slice(2);
const FLAG = {
  watch: ARGV.includes('--watch'),
  all: ARGV.includes('--all'),
  quiet: ARGV.includes('--quiet'),
  json: ARGV.includes('--json'),
};
const EXPLICIT = ARGV.filter((a) => !a.startsWith('-'));

/* ==========================================================================
 * 检查实现
 * ======================================================================== */

/**
 * 把代码块和行内代码「挖空」，但保持行号不变。
 *
 * 做法：匹配到的片段替换成等量的换行符（有几行就留几个 \n），
 * 这样后续按行切分时行号与原文完全对齐。
 *
 * 不这么做的话：代码块里的 `<div>` 会被 BARE-ANGLE 判成伪标签，
 * 文档里作为示例写的 `![](xxx)` 会被判断链 —— 全是假阳性。
 */
function maskCode(text) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  // 围栏代码块 ``` 或 ~~~
  let out = text.replace(/(^|\n)(```|~~~)[\s\S]*?\n\2[^\n]*/g, (m) => {
    const head = m.startsWith('\n') ? '\n' : '';
    return head + blank(m.slice(head.length));
  });
  // 行内代码 `xxx`（不跨行）
  out = out.replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
  return out;
}

/** 检查 1：伪 HTML 标签。未配对的 <字母...> 会被 docx 转换当成标签吞掉。 */
function checkBareAngle(lines) {
  const issues = [];
  // 已知的合法用法白名单：这些是真正的 HTML，文档里有意写的不算错
  const ALLOW = new Set(['w:p', 'w:t', 'w:r', 'br', 'b', 'i', 'u', 'code', 'pre']);
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/<([a-zA-Z][a-zA-Z0-9:_-]{0,20})>/g)) {
      const tag = m[1];
      if (ALLOW.has(tag)) continue;
      issues.push({
        line: i + 1,
        col: m.index + 1,
        code: 'BARE-ANGLE',
        level: 'ERROR',
        msg: `伪 HTML 标签 <${tag}>，docx 转换会吞掉它`,
        fix: `改成全角 〈${tag}〉，或包进反引号 \`<${tag}>\``,
      });
    }
  });
  return issues;
}

/** 检查 2：代码围栏必须成对闭合。未闭合会把后续全文吞进代码块。 */
function checkFence(lines) {
  const issues = [];
  let open = null;
  lines.forEach((line, i) => {
    const m = line.match(/^(```|~~~)/);
    if (!m) return;
    if (open === null) {
      open = { line: i + 1, marker: m[1] };
    } else if (m[1] === open.marker) {
      open = null;
    }
    // 不同类型标记交替出现不算错误，忽略
  });
  if (open) {
    issues.push({
      line: open.line,
      col: 1,
      code: 'FENCE',
      level: 'ERROR',
      msg: `代码围栏 ${open.marker} 未闭合，后续内容会被整段吞进代码块`,
      fix: '在文档末尾或合适位置补一行相同的围栏标记',
    });
  }
  return issues;
}

/** 检查 3：标题层级跳跃。目录按层级生成，跳级会错层。 */
function checkHeading(lines) {
  const issues = [];
  let prev = 0;
  lines.forEach((line, i) => {
    const m = line.match(/^(#{1,6})\s+\S/);
    if (!m) return;
    const lv = m[1].length;
    // 只允许「不深于上一层 +1」；首个标题若是 ## 也允许（文档常无 # 标题）
    if (prev > 0 && lv > prev + 1) {
      issues.push({
        line: i + 1,
        col: 1,
        code: 'HEADING',
        level: 'ERROR',
        msg: `标题从 H${prev} 直接跳到 H${lv}（跳级）`,
        fix: `补一个 H${prev + 1} 中间层，或把此标题降为 H${prev + 1}`,
      });
    }
    prev = lv;
  });
  return issues;
}

/** 检查 4：表格列数不一致。渲染后列会错位。 */
function checkTable(lines) {
  const issues = [];
  let base = null;
  let baseLine = 0;
  let inTable = false;

  // 列数统计必须先把转义的 \| 换成占位符，否则单元格内的竖线会被当成列分隔符。
  // 实测：`eng_budget` \| `mat_budget` \| `labor_budget` 会被数成 5 列（实际 4 列），
  // 一跑就报一堆假错误，脚本立刻失去可信度。
  const PIPE = '\u0000PIPE\u0000';
  const cols = (s) => s
    .trim()                            // 【必须先 trim】行尾一个空格会让下面的 $ 失配，
                                       // 实测「… | 始终 | 」多一个空格被算成多 1 列（假阳性）
    .replace(/\\\|/g, PIPE)          // 再保护转义竖线
    .replace(/^\||\|$/g, '')          // 去掉首尾包围竖线
    .split('|')
    .length;

  // 同理：分隔行判定也要先保护，否则 \| 会干扰 [\s:|-] 匹配
  const isSep = (s) => /^\s*\|[\s:|-]+\|\s*$/.test(s.trim().replace(/\\\|/g, PIPE));

  lines.forEach((line, i) => {
    const isRow = /^\s*\|.*\|\s*$/.test(line);
    if (!isRow) {
      inTable = false;
      base = null;
      return;
    }
    // 分隔行 |---|---| 不参与列数基准
    if (isSep(line)) {
      if (base === null) { base = cols(line); baseLine = i + 1; }
      return;
    }
    const n = cols(line);
    if (!inTable) {
      if (base === null) { base = n; baseLine = i + 1; }
      inTable = true;
    } else if (base !== null && n !== base) {
      issues.push({
        line: i + 1,
        col: 1,
        code: 'TABLE',
        level: 'ERROR',
        msg: `表格列数 ${n}，与表头（第 ${baseLine} 行）的 ${base} 列不一致`,
        fix: `补齐或删掉多余的 |，使这一行也是 ${base} 列`,
      });
    }
  });
  return issues;
}

/** 检查 5/6：相对链接与空链接 */
function checkLinks(lines, mdPath) {
  const issues = [];
  const dir = path.dirname(mdPath);

  lines.forEach((line, i) => {
    // 图片 ![alt](src) 与 链接 [text](href)
    for (const m of line.matchAll(/!?\[([^\]]*)\]\(([^)]*)\)/g)) {
      const [whole, text, hrefRaw] = m;
      const col = m.index + 1;
      const href = hrefRaw.trim();

      // 空链接
      if (!href) {
        issues.push({
          line: i + 1, col, code: 'EMPTY-LINK', level: 'ERROR',
          msg: `空链接${whole.startsWith('!') ? '（图片）' : ''}：${whole.slice(0, 30)}`,
          fix: '填入真实路径；若是示例文字，包进反引号让它不被当链接',
        });
        continue;
      }
      // 外链、锚点、协议不算
      if (/^(https?:|mailto:|tel:|#|data:)/i.test(href)) continue;
      // 去掉 #锚点 与 查询串
      const rel = href.split('#')[0].split('?')[0];
      if (!rel) continue;
      // 绝对路径按仓库根解释，相对路径按 md 所在目录解释
      const target = rel.startsWith('/')
        ? path.join(ROOT, rel.slice(1))
        : path.resolve(dir, rel);
      let ok = false;
      try { ok = fs.existsSync(target); } catch { ok = false; }
      if (!ok) {
        issues.push({
          line: i + 1, col, code: 'LINK', level: 'ERROR',
          msg: `链接指向不存在的文件：${rel}`,
          fix: '修正路径；若是示例文字，包进反引号',
        });
      }
    }
  });
  return issues;
}

/** 检查 7：遗留占位。只提醒，不算错误。 */
/**
 * 检查 7：遗留占位。
 *
 * 【窄判据，2026-12-10 收紧】只在「看起来真的是待办占位」时才报。
 *
 * 原实现只做 `\b(TODO|FIXME|XXX)\b` 纯文本匹配，首次全量跑出 6 个提示，
 * 逐条核对**全部是误报**，根源是中文文档里这些词有大量非占位用法：
 *
 *   「已封禁 · 错误码 XXX」        → XXX 是文案占位符，是设计的一部分
 *   「有无 TODO/待补占位」         → 在**讨论** TODO，不是 TODO 本身
 *   「### 3.2 TODO / FIXME：全是业务枚举」→ 章节标题，讲的就是「这些不是 TODO」
 *   「搜到的 `TODO` 全部是进度状态值」→ 反引号引用，作为被讨论的对象
 *   「真正的 `TODO` / `FIXME` / `HACK` 注释：0 处」→ 结论句
 *
 * 而本项目实际情况：md 里真占位 0 个；代码里唯一一个 `TODO:` 是
 * `progress: { TODO: '待开始' }`，是业务枚举。也就是说宽判据在本项目
 * 只会产生噪音，而噪音会让整条检查失去可信度（参考本项目「假 PASS」教训）。
 *
 * 收紧后的判据（任一命中才算）：
 *   ① 行首 `/`、`#`、`-`、`*` 等注释/清单标记后紧跟关键词（`// TODO:` 形态）
 *   ② 关键词紧跟冒号（`TODO: 补测试`）
 *   ③ 关键词被中文/英文引号包裹且行内无其他说明（`「TODO」` 这种纯占位）
 * 被反引号包裹的（`` `TODO` ``）一律不报 —— 那是引用，不是占位。
 */
function checkTodo(lines) {
  const issues = [];
  const RE = [
    // ① 注释/清单形式：// TODO: xxx  |  - TODO: xxx  |  * FIXME xxx
    //    注意排除 markdown 标题（### 开头）——标题里的 TODO 通常是在讨论它
    { re: /^\s*(?:\/\/|\*|-)\s+(TODO|FIXME)\s*[:：]\s*\S/, why: '注释/清单形式' },
    // ② 独立成句的占位：行首 TODO: xxx（排除标题行）
    { re: /^\s*(TODO|FIXME)\s*[:：]\s*\S/, why: '行首占位' },
  ];
  lines.forEach((line, i) => {
    // 被反引号包裹 = 在引用这个词，不是占位
    const stripped = line.replace(/`[^`]*`/g, '');
    // markdown 标题行不查 —— 标题里出现 TODO 通常是在讨论它（如「3.2 TODO/FIXME：全是业务枚举」）
    if (/^\s*#{1,6}\s/.test(stripped)) return;
    for (const { re, why } of RE) {
      const m = stripped.match(re);
      if (!m) continue;
      issues.push({
        line: i + 1,
        col: m.index + 1,
        code: 'TODO',
        level: 'WARN',
        msg: `疑似遗留占位 ${m[1]}（${why}）`,
        fix: '交付前确认是否已处理完',
      });
      break;   // 一行只报一次
    }
  });
  return issues;
}

/** 对一份 md 跑全部检查。返回按行号排序的问题列表。 */
export function checkFile(mdPath) {
  let raw;
  try {
    // 行尾归一化：下面按 \n 切行计算行号与列号，CRLF 会残留 \r 并让列号偏移
    raw = fs.readFileSync(mdPath, 'utf-8').replace(/\r\n/g, '\n');
  } catch (e) {
    return [{ line: 0, col: 0, code: 'READ', level: 'ERROR', msg: `无法读取：${e.message}`, fix: '确认文件存在且有权限' }];
  }
  const lines = raw.split('\n');
  const masked = maskCode(raw).split('\n');
  // 行号对齐：maskCode 保持换行数，理论上等长；不等时以较短者为准，避免越界
  const N = Math.min(lines.length, masked.length);

  const issues = [
    ...checkBareAngle(masked.slice(0, N)),
    ...checkFence(lines),        // 围栏要查原文（maskCode 已把它挖空）
    ...checkHeading(masked.slice(0, N)),
    ...checkTable(masked.slice(0, N)),
    ...checkLinks(masked.slice(0, N), mdPath),
    ...checkTodo(lines),
  ];
  return issues.sort((a, b) => a.line - b.line || a.col - b.col);
}

/* ==========================================================================
 * 文件选择
 * ======================================================================== */

/** 取 git 里改动过（含未跟踪）的 md。中文路径必须关 quotepath，否则静默为空。 */
function changedMd() {
  const GIT = ['-c', 'core.quotepath=false'];
  const run = (args) => {
    try {
      return execFileSync('git', [...GIT, ...args], { cwd: ROOT, encoding: 'utf-8', maxBuffer: 32 * 1024 * 1024 })
        .split('\n').map((s) => s.trim()).filter((s) => s.endsWith('.md'));
    } catch { return []; }
  };
  const a = run(['diff', 'HEAD', '--name-only', '--', 'docs']);
  const b = run(['ls-files', '--others', '--exclude-standard', '--', 'docs']);
  // 删除（或改名）的 md：git diff --name-only 仍会列出它，但工作区已无该文件 →
  // 读它会 ENOENT（2027-01-02 实测，删掉 docs/Q5全链验证记录 后 md_watch 报错）。
  // 这里按「工作区是否存在」过滤：已删的不参与体检（没有内容可检）。
  const exists = (f) => { try { return fs.existsSync(path.join(ROOT, f)); } catch { return false; } };
  return [...new Set([...a, ...b])].filter(exists);
}

function allMd() {
  return fs.readdirSync(DOCS).filter((f) => f.endsWith('.md')).map((f) => path.join('docs', f));
}

function resolveTargets() {
  if (EXPLICIT.length) return EXPLICIT.map((p) => p.replace(/\\/g, '/'));
  if (FLAG.all) return allMd();
  const c = changedMd();
  return c.length ? c : [];
}

/* ==========================================================================
 * 输出
 * ======================================================================== */

const C = {
  reset: '\x1b[0m', red: '\x1b[31m', yellow: '\x1b[33m',
  green: '\x1b[32m', dim: '\x1b[2m', bold: '\x1b[1m', cyan: '\x1b[36m',
};
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (s, k) => (useColor ? C[k] + s + C.reset : s);

function printResults(results) {
  const withIssues = results.filter((r) => r.issues.length > 0);
  const errs = results.reduce((n, r) => n + r.issues.filter((x) => x.level === 'ERROR').length, 0);
  const warns = results.reduce((n, r) => n + r.issues.filter((x) => x.level === 'WARN').length, 0);

  if (FLAG.json) {
    console.log(JSON.stringify({ results, errs, warns }, null, 2));
    return { errs, warns };
  }

  if (!FLAG.quiet) {
    console.log(c(`\n检查 ${results.length} 份 md`, 'dim'));
  }

  for (const r of withIssues) {
    console.log('');
    console.log(c(`■ ${r.rel}`, 'bold'));
    for (const it of r.issues) {
      const tag = it.level === 'ERROR' ? c('✗', 'red') : c('!', 'yellow');
      const loc = `${String(it.line).padStart(4)}:${String(it.col).padStart(3)}`;
      console.log(`  ${tag} ${c(loc, 'cyan')}  ${c(`[${it.code}]`, 'dim')} ${it.msg}`);
      if (it.fix) console.log(`         ${c('→ ' + it.fix, 'dim')}`);
    }
  }

  console.log('');
  if (errs === 0 && warns === 0) {
    console.log(c(`✓ 全部通过（${results.length} 份，无问题）`, 'green'));
  } else {
    const parts = [];
    if (errs) parts.push(c(`${errs} 个错误`, 'red'));
    if (warns) parts.push(c(`${warns} 个提醒`, 'yellow'));
    console.log(`${errs ? '✗' : '!'} ${parts.join('，')}，涉及 ${withIssues.length} 份文件`);
  }
  return { errs, warns };
}

function runOnce(targets) {
  const results = targets.map((rel) => ({
    rel,
    issues: checkFile(path.isAbsolute(rel) ? rel : path.join(ROOT, rel)),
  }));
  return printResults(results);
}

/* ==========================================================================
 * 监听模式
 * ======================================================================== */

function watch() {
  console.log(c('监听 docs/*.md 改动（Ctrl+C 退出）', 'bold'));
  console.log(c('保存文件即触发检查；只查刚改的那一个，秒级反馈。', 'dim'));

  const mtimes = new Map();
  const stat = (f) => {
    try { return fs.statSync(f).mtimeMs; } catch { return 0; }
  };
  for (const f of fs.readdirSync(DOCS).filter((x) => x.endsWith('.md'))) {
    mtimes.set(f, stat(path.join(DOCS, f)));
  }

  console.log(c(`已记录 ${mtimes.size} 份文件的基线时间。\n`, 'dim'));

  let timer = null;
  const poll = () => {
    const now = fs.readdirSync(DOCS).filter((x) => x.endsWith('.md'));
    const touched = [];
    for (const f of now) {
      const p = path.join(DOCS, f);
      const t = stat(p);
      if (mtimes.get(f) !== t) { mtimes.set(f, t); touched.push(f); }
    }
    if (touched.length) {
      if (timer) clearTimeout(timer);
      // 编辑器保存常分几步写，等 200ms 静默后再查，避免查中间态
      timer = setTimeout(() => {
        clear();
        console.log(c(`\n── ${new Date().toLocaleTimeString()} · ${touched.join(', ')}`, 'cyan'));
        runOnce(touched.map((f) => path.join('docs', f)));
        process.stdout.write(c('\n继续监听… ', 'dim'));
      }, 200);
    }
  };

  const clear = () => (useColor ? process.stdout.write('\x1b[2J\x1b[H') : null);
  setInterval(poll, 500);
}

/* ==========================================================================
 * main
 * ======================================================================== */

function main() {
  if (FLAG.watch) { watch(); return; }

  const targets = resolveTargets();
  if (!targets.length) {
    if (!FLAG.quiet) {
      console.log(c('本次没有改动的 docs/*.md，无需检查。', 'dim'));
      console.log(c('要检查全部：node scripts/md_watch_check.mjs --all', 'dim'));
    }
    process.exit(0);
  }
  const { errs } = runOnce(targets);
  process.exit(errs > 0 ? 1 : 0);
}

// 仅在被直接执行时跑（便于测试 import checkFile）
const isMain = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
