/**
 * tests/test_sandbox_dependency_contract.mjs
 * 自检沙箱「依赖契约」断言（D2 核心）
 *
 * ============================================================================
 * 一、要防的具体缺陷
 * ============================================================================
 * 一个检查器新增了本地 import，而它对应自检的沙箱没铺那个路径，于是：
 *
 *   检查器在沙箱里跑 → MODULE_NOT_FOUND
 *     ↓
 *   自检的 L1 门禁把它判成「检查器自身不可用（exit 2）」
 *     ↓
 *   【报错指向错误】人以为检查器坏了，实际是沙箱缺文件
 *
 * 这个形态在冒烟沙箱真实发生过一次（2026-12-11，
 * 云端配置路径收口后 start_service.mjs 新增 import './lib/cloud_config.mjs'，
 * 而冒烟沙箱只复制了 start_service.mjs，缺 scripts/lib/）。
 * 当时的报错是「未能解析 JSON（exit 1）」—— 完全看不出是缺文件。
 *
 * `tests/test_smoke_service_preflight.mjs` 的 L2 已为**冒烟沙箱**建立了契约。
 * 本文件为**自检沙箱**建立同类契约，两者互补：
 *   · 冒烟沙箱  跑 start_service.mjs，依赖 scripts/lib/
 *   · 自检沙箱  跑 check_*.mjs，依赖 shared/ 夹具（每个探针内容不同）
 *
 * ============================================================================
 * 二、为什么不能简单要求「依赖必须存在」
 * ============================================================================
 * `same_defs_probes.json` 里有一个探针刻意让依赖缺失：
 *
 *   { "id": "import_failure", "omit": ["shared/flow.js"],
 *     "expect": { "exit": 2, "stderrContains": ["无法加载模块"] } }
 *
 * 它测的就是「检查器遇到模块加载失败时能否正确报错」。
 * 若断言写成「所有依赖都必须在沙箱里」，这个探针会误报。
 *
 * 正确判据：**依赖要么被铺好，要么被显式 omit**，二者必居其一。
 * 「既没铺也没 omit」才是缺陷 —— 那说明是疏漏，不是设计。
 *
 * ============================================================================
 * 三、为什么依赖清单不硬编码
 * ============================================================================
 * 硬编码 ['../shared/auth.js', '../shared/flow.js'] 的话，
 * 检查器新增 import 时这份清单不会跟着变，断言就失效了。
 * 所以每次跑都重新静态解析检查器源码，解析规则与
 * test_smoke_service_preflight.mjs 的 L2 保持一致（from + dynamic import）。
 *
 * ============================================================================
 * 四、已知边界（诚实记录）
 * ============================================================================
 * 本断言只验证「路径有没有铺」，**不验证「铺的内容对不对」**。
 * 比如 base.files['shared/auth.js'] 被改成一个空文件，本断言照样通过，
 * 但检查器会崩。那个场景由 verify:defs:selftest 的 19 个夹具真实执行来覆盖
 * （铺错了 → 197 条断言全红）。
 *
 * 所以本文件是**补位**，不是**替代**。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'same_defs_probes.json');

/**
 * 静态解析一个 JS 文件里的**本地相对 import**。
 *
 * 只收 `.` 或 `..` 开头的路径 —— `node:` 前缀与裸包名（如 @tencent-ai/...）
 * 由 Node 自己解析，不需要沙箱提供。
 *
 * 解析规则与 test_smoke_service_preflight.mjs 的 L2 一致：
 * 同时覆盖 `from './x'` 与动态 `import('./x')` 两种写法。
 * 两处规则若不一致，会出现「一边认为铺好了、另一边认为没铺」的分裂。
 *
 * @param {string} fileAbs 检查器绝对路径
 * @returns {string[]} 去重后的相对 import 路径，如 ['../shared/auth.js']
 */
function localImportsOf(fileAbs) {
  const src = fs.readFileSync(fileAbs, 'utf8');
  const out = new Set();
  for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) out.add(m[1]);
  for (const m of src.matchAll(/import\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g)) out.add(m[1]);
  return [...out];
}

/**
 * 把检查器里的相对 import 路径归一成沙箱内的相对路径。
 *
 * 检查器在沙箱里的落点是 `<tmp>/scripts/check_x.mjs`，
 * 所以它写的 `../shared/auth.js` 实际指向 `<tmp>/shared/auth.js`，
 * 归一后就是夹具里的键名 `shared/auth.js`。
 *
 * @param {string} rel 如 '../shared/auth.js'
 * @returns {string} 如 'shared/auth.js'
 */
function normalizeToSandboxPath(rel) {
  return rel.replace(/^\.\.\//, '').replace(/^\.\//, '');
}

test('D2 每个探针：检查器的本地依赖要么被铺好，要么被显式 omit', () => {
  assert.ok(fs.existsSync(FIXTURE), `找不到夹具：${FIXTURE}`);

  const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const probes = fixture.probes || [];

  // 夹具顶层声明了它对应哪个检查器（单个夹具 = 单个检查器，不需要逐探针映射）
  const checkerRel = fixture.checker;
  assert.ok(checkerRel, '夹具缺少顶层 checker 字段，无法确定被测检查器');

  const checkerAbs = path.join(ROOT, checkerRel);
  assert.ok(fs.existsSync(checkerAbs), `找不到被测检查器：${checkerRel}`);

  // 静态解析该检查器的本地依赖 —— 不硬编码，检查器改了自动跟上
  const deps = localImportsOf(checkerAbs).map(normalizeToSandboxPath);

  // 依赖为空说明解析规则可能过时了，或检查器确实无依赖。
  // 后者是合法的，但本文件的存在意义就是「有依赖时验证契约」，
  // 所以这里只记录、不失败。
  if (deps.length === 0) {
    assert.ok(true, `检查器 ${checkerRel} 当前无本地相对 import，本断言无事可做`);
    return;
  }

  // 逐个探针验证
  //
  // 【为什么按依赖聚合而不是按探针列】同一份 base.files 被所有探针共享，
  // 所以「base 里漏了 auth.js」会让 19 个探针同时命中。逐个列出会刷 19 行
  // 完全相同的噪音，把真正的结论（缺的是 auth.js）淹掉。
  // 按依赖聚合后，报错形如：
  //   shared/auth.js —— 19 个探针里都没铺
  // 一眼能看出改一处（base.files）就能修好。
  const missingByDep = new Map();   // dep -> { probes: [], sample: 沙箱实际内容 }
  const patchProblems = [];

  for (const probe of probes) {
    const probeId = probe.id || '(无 id)';

    // 复刻 selftest_same_defs_20261211.mjs 里 materialize() 的逻辑：
    //   files = { ...base.files, ...probe.files }
    //   再按 probe.omit 删除
    //
    // 【为什么不 import materialize】那是被测自检脚本的内部函数，未导出；
    // 直接复刻更简单，且这段逻辑本身很稳定（三个操作：合并、patch、omit）。
    const laid = new Set([
      ...Object.keys(fixture.base?.files || {}),
      ...Object.keys(probe.files || {}),
    ]);
    const omitted = probe.omit || [];
    for (const o of omitted) laid.delete(o);

    // patch 的目标必须已被提供，materialize 里有同样校验；
    // 这里顺带确认一下，避免夹具自身写错导致断言静默失效。
    for (const patchTarget of Object.keys(probe.patch || {})) {
      if (!laid.has(patchTarget)) {
        patchProblems.push(`  · 探针 ${probeId}：patch 目标 ${patchTarget} 不在沙箱文件集里 —— 夹具自身写错了`);
      }
    }

    for (const dep of deps) {
      const isLaid = laid.has(dep);
      const isOmitted = omitted.includes(dep);

      // 核心判据：铺好 或 显式 omit，二者必居其一
      if (!isLaid && !isOmitted) {
        if (!missingByDep.has(dep)) {
          missingByDep.set(dep, { probes: [], sample: [...laid] });
        }
        missingByDep.get(dep).probes.push(probeId);
      }
    }
  }

  const depReports = [...missingByDep.entries()].map(([dep, info]) => {
    const all = info.probes.length === probes.length;
    const scope = all
      ? `全部 ${probes.length} 个探针都没铺到（说明缺在 base.files，改一处即可）`
      : `${info.probes.length}/${probes.length} 个探针没铺到（缺在个别探针的 files）`;
    return `  · ${dep} —— ${scope}\n`
      + `    未铺设的探针：${all ? '(全部)' : info.probes.join(', ')}\n`
      + `    该探针沙箱实际会有：${info.sample.join(', ') || '(空)'}`;
  });

  assert.deepEqual([...depReports, ...patchProblems], [],
    `自检沙箱依赖契约被破坏（检查器：${checkerRel}）\n`
    + `检查器的本地依赖：${deps.join(', ')}\n\n`
    + [...depReports, ...patchProblems].join('\n') + '\n\n'
    + '  【后果】检查器在沙箱里 MODULE_NOT_FOUND，而自检 L1 会把它判成\n'
    + '         「检查器自身不可用（exit 2）」—— 报错指向错误，会让人去查检查器而不是沙箱。\n'
    + '  【修法】在夹具的 base.files 或该探针的 files 里补上缺失路径；\n'
    + '         若本探针就是要测「缺文件」，则把它加进该探针的 omit，\n'
    + '         并在 expect 里写明 exit 2 + 期望的错误文案。');
});
