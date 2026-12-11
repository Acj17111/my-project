/**
 * tests/test_smoke_service_preflight.mjs
 * 冒烟脚本（scripts/smoke_service_preflight.mjs）自身的回归测试
 *
 * ============================================================================
 * 一、为什么需要这个文件（2026-12-11 补）
 * ============================================================================
 * 冒烟脚本本身**不在任何单测里**。它只在 `npm run smoke:serve` 与
 * `verify:quick` 第 12b 项被调用。于是出现过一次典型的「两边都没看住」：
 *
 *   云端配置路径收口后，start_service.mjs 新增 `import './lib/cloud_config.mjs'`，
 *   而冒烟脚本的沙箱只复制了 scripts/start_service.mjs + config/ + server/，
 *   缺 scripts/lib/ → 沙箱里 MODULE_NOT_FOUND → exit 1。
 *
 *   表现是「自检失败时计数一致」这一项红，提示「未能解析 JSON（exit 1）」——
 *   看起来像被测脚本的判据坏了，实际是**测试夹具漏了一个目录**。
 *
 *   `npm test` 发现不了（单测不覆盖冒烟脚本）；
 *   只有 `verify:quick` 会红。若有人只跑单测就提交，这个缺陷会漏过去。
 *
 * ============================================================================
 * 二、测什么（三类断言）
 * ============================================================================
 *   L1 结构：脚本可解析、导出的常量存在、沙箱依赖清单与真实 import 一致
 *   L2 契约：**沙箱必须复制 lib/** —— 这是本轮缺陷的直接回归断言
 *   L3 实跑：真的执行一次 smoke:serve，确认 9 项全过
 *
 * L2 是核心。它不依赖那次具体改动，而是建立一个通用判据：
 * **start_service.mjs 里 import 了什么相对路径的本地模块，沙箱就得按同样路径铺好。**
 * 将来 start_service 再 import 别的模块，这条断言会自动红，而不是等体检才发现。
 *
 * ============================================================================
 * 三、为什么 L2 用「静态解析 import」而不是「跑起来看崩不崩」
 * ============================================================================
 * 跑起来看崩不崩，需要 5~10 秒（要 spawn 一个 node 进程跑完整 preflight）。
 * 而静态解析是毫秒级的，且能**指名**缺哪个文件 —— 报错信息直接可行动。
 * 两者都保留：L2 静态快查，L3 实跑兜底。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LAUNCHER = path.join(ROOT, 'scripts', 'start_service.mjs');
const SMOKE = path.join(ROOT, 'scripts', 'smoke_service_preflight.mjs');

/* ==========================================================================
 * L1 · 结构：文件存在且可解析
 * ======================================================================== */

test('L1 冒烟脚本与被测启动器都存在', () => {
  assert.ok(fs.existsSync(SMOKE), `找不到冒烟脚本：${SMOKE}`);
  assert.ok(fs.existsSync(LAUNCHER), `找不到被测启动器：${LAUNCHER}`);
});

test('L1 两个脚本语法均可解析（node --check）', () => {
  for (const f of [SMOKE, LAUNCHER]) {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${path.basename(f)} 语法错误：${(r.stderr || '').trim().split('\n')[0]}`);
  }
});

test('L1 冒烟脚本沙箱里准备了 scripts/lib/（本轮缺陷的直接回归）', () => {
  const src = fs.readFileSync(SMOKE, 'utf8');
  // 判据：源码里必须出现对 scripts/lib 的**准备动作**。
  //
  // 【为什么不只认 fs.cpSync】2026-12-11 第二次踩到：
  // 把 fs.cpSync 换成封装的 copyDirInto(src, dst, why) 之后，
  // 原先只匹配 `cpSync(...)` 的正则就失配了 —— 功能是对的（L3 实跑绿），
  // 但 L1/L2 变红。检测规则绑死 API 名，就会被「换个写法」这种正常重构误伤。
  //
  // 现在改为认「目录名 'lib' 出现在一个文件操作调用里」，覆盖：
  //   fs.cpSync(..., 'lib', ...) / copyDirInto(..., 'lib', ...) /
  //   fs.mkdirSync(..., 'lib') / 任意 (src, dst, why) 形式的封装
  const inFileOpCall = (dirName) => {
    const esc = dirName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // ① 直接 API：cpSync / copyFileSync / mkdirSync 的括号内出现 'lib'
    const direct = new RegExp(`(?:cpSync|copyDirInto|copyFileInto|mkdirSync|ensureDir)\\s*\\([^)]*['"]${esc}['"]`);
    // ② 封装函数：(..., <任意内容含 'lib' 字符串>, ...) —— 允许第三参 why
    const wrapped = new RegExp(`(?:copyDirInto|ensureDir|copyFileInto)\\s*\\([\\s\\S]{0,300}?['"]${esc}['"]`);
    return direct.test(src) || wrapped.test(src);
  };

  assert.ok(inFileOpCall('lib'),
    '冒烟脚本的沙箱里没有准备 scripts/lib/ ——\n'
    + '  start_service.mjs import 了 ./lib/cloud_config.mjs，缺这个目录会 MODULE_NOT_FOUND，\n'
    + '  表现为「自检失败时计数一致」变红且提示「未能解析 JSON（exit 1）」。\n'
    + '  修法：在 runPositiveControl() 的沙箱准备段调用 copyDirInto(ROOT/scripts/lib → sandbox/scripts/lib)。');
});

/* ==========================================================================
 * L2 · 契约：start_service 的相对 import，沙箱必须按同样路径铺好
 *
 * 这条断言是本文件的核心价值。它不针对某一次改动，而是建立一条通用规则。
 * ======================================================================== */

test('L2 start_service 的每个本地相对 import，冒烟沙箱都能满足', () => {
  const src = fs.readFileSync(LAUNCHER, 'utf8');

  // 抠出所有 `from './xxx'` 与 `from '../xxx'`
  // 只关心**本地相对路径**：node: 前缀与裸包名（@tencent-ai/...）不需要沙箱提供
  const rels = new Set();
  for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
    rels.add(m[1]);
  }
  // 同时看动态 import
  for (const m of src.matchAll(/import\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
    rels.add(m[1]);
  }

  assert.ok(rels.size > 0, '没能从 start_service.mjs 解析出任何本地相对 import —— 解析规则可能过时了');

  const smokeSrc = fs.readFileSync(SMOKE, 'utf8');

  // 逐个检查：该 import 的目录/文件，在冒烟脚本里是否有对应的复制动作
  const missing = [];
  for (const rel of rels) {
    // './lib/cloud_config.mjs' → 期望沙箱里有 scripts/lib
    // '../shared/x.js'         → 期望沙箱里有 shared/
    const norm = rel.replace(/^\.\//, '').replace(/^\.\.\//, '');
    const topDir = norm.split('/')[0];        // 'lib' 或 'shared'
    const isFile = norm === topDir;           // 直接 import 文件（如 '../shared/x.js' 的 topDir 是 'shared'）

    // 判据：冒烟脚本里出现对这个目录名的**准备动作**。
    //
    // 【为什么不绑死 fs.cpSync】见 L1 里的注释：换成封装函数后，
    // 只匹配 `cpSync(` 的正则会失配，把正常重构误判成缺陷。
    // 这里认「目录名出现在任一文件操作调用的参数里」，覆盖直接 API 与封装两种写法。
    const esc = topDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // ① 直接 API：ensureDir(sandbox, 'lib') / fs.mkdirSync(..., 'lib')
    const directApi = new RegExp(`(?:cpSync|mkdirSync|copyDirInto|copyFileInto|ensureDir)\\s*\\([^)]*['"]${esc}['"]`).test(smokeSrc);
    // ② 封装函数带第三参（why）：copyDirInto(src, dst, '...lib...') —— 允许跨行
    const wrappedCall = new RegExp(`(?:copyDirInto|ensureDir)\\s*\\([\\s\\S]{0,300}?['"]${esc}['"]`).test(smokeSrc);

    if (!directApi && !wrappedCall) {
      missing.push({ rel, need: topDir, isFile });
    }
  }

  assert.deepEqual(missing, [],
    '冒烟沙箱缺少 start_service 依赖的路径：\n'
    + missing.map((x) => `  · import '${x.rel}' → 沙箱里没有 ${x.need}${x.isFile ? '（文件或目录）' : '/'}`).join('\n')
    + '\n  修法：在 runPositiveControl() 的沙箱准备段补上对应的 mkdirSync / cpSync。\n'
    + '  【为什么要这条断言】沙箱依赖清单是手写的隐式契约，新增 import 时极易漏掉；\n'
    + '  漏掉的后果是冒烟测试红，而报错信息（未能解析 JSON / exit 1）看起来像被测脚本坏了。');
});

test('L2 沙箱里会写入一份故意做坏的配置（cloud.json 无 publishableKey）', () => {
  const src = fs.readFileSync(SMOKE, 'utf8');
  // 这是「自检失败时计数一致」这个用例的前提：配置必然 FAIL，才能验 exit 3 与 fail>0
  assert.match(src, /config['"],\s*['"]cloud\.json/,
    '冒烟脚本没有在沙箱里写 config/cloud.json —— 「自检失败时计数一致」用例就失去前提了');
});

/* ==========================================================================
 * L3 · 实跑：真的执行一次冒烟，确认 9 项全过
 *
 * 为什么 L2 静态检查之后还要跑一次：
 *   静态只能验「有没有复制」，验不了「复制了但内容不对 / 路径拼错」。
 *   实测一次约 5~10 秒，作为兜底可接受。
 * ======================================================================== */

test('L3 实跑冒烟测试，9 项全部通过', () => {
  const r = spawnSync(process.execPath, [SMOKE], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 180000,
    env: {
      ...process.env,
      // 清代理：与项目其它脚本同口径，避免本地请求走代理
      HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '',
    },
  });

  const out = `${r.stdout || ''}${r.stderr || ''}`;

  assert.equal(typeof r.status, 'number',
    `冒烟脚本被信号终止：${r.signal || '(unknown)'}\n输出尾部：\n${out.slice(-800)}`);

  // 冒烟脚本自身退出码：0 = 全过 / 1 = 有失败项
  assert.equal(r.status, 0,
    `冒烟测试未全过（exit ${r.status}）\n`
    + '  这是 **冒烟脚本自己** 报告失败，不是本测试的判断。\n'
    + `输出尾部：\n${out.split('\n').slice(-12).join('\n')}`);

  // 双重确认：结论行必须写着 9 项全过
  assert.match(out, /结论：PASS\s+9\s+项\s+失败\s+0/,
    '冒烟脚本退出码是 0，但输出里没有「结论：PASS 9 项 失败 0」—— 结论行格式可能变了，\n'
    + '而 verify_all 第 12b 项靠这一行解析结果。\n'
    + `实际输出尾部：\n${out.split('\n').slice(-10).join('\n')}`);

  // 「自检失败时计数一致」是本轮缺陷的直接受害者，单独点名确认它绿了
  assert.match(out, /✓\s*自检失败时计数一致/,
    '「自检失败时计数一致」这一项没有通过 —— 这正是沙箱缺 scripts/lib/ 时的表现。\n'
    + `相关输出：\n${(out.match(/自检失败时计数一致[\s\S]{0,200}/) || ['(未找到该行)'])[0]}`);
});
