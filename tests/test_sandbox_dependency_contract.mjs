/**
 * tests/test_sandbox_dependency_contract.mjs
 * 自检沙箱「依赖契约」断言（D2，覆盖全部夹具）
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
 * `tests/test_smoke_service_preflight.mjs` 的 L2 已为**冒烟沙箱**建立契约。
 * 本文件为**自检沙箱**建立同类契约。
 *
 * ============================================================================
 * 二、为什么不能简单要求「依赖必须存在」
 * ============================================================================
 * 夹具里有探针刻意让依赖缺失（例如 same_defs 的 import_failure：
 * `omit: ["shared/flow.js"]` + `expect.exit = 2`），
 * 它测的就是「检查器遇到模块加载失败时能否正确报错」。
 *
 * 正确判据：**依赖要么被铺好，要么被显式 omit**，二者必居其一。
 * 「既没铺也没 omit」才是缺陷 —— 那说明是疏漏，不是设计。
 *
 * ============================================================================
 * 三、泛化到全部夹具（2026-12-11 第二轮）
 * ============================================================================
 * 第一版只覆盖 same_defs_probes.json，因为它有 `base.files` 这个明确的
 * 「所有探针共用的沙箱内容」字段。另外 5 个夹具没有 base，探针各自带 files，
 * 铺设方式也不同：
 *
 *   same_defs      base.files + probe.files，再按 probe.omit 删除
 *   comment_api    probe.files
 *   v2_api         probe.files + probe.html（写到固定路径 public/v2/index.html）
 *   deps_version   probe.files（值可以是对象，按 JSON 落盘）
 *   md_watch       不跑子进程，直接 import 检查器；probe.md 写到 <id>/probe.md
 *   docs_content   不跑子进程（断言部分直接 import），Python 侧自建临时目录
 *
 * 所以本文件**不强行统一夹具格式**（那要动 5 个夹具、风险大），
 * 而是按每个夹具的**实际形态**推导「沙箱里会有什么」。推导规则集中在
 * sandboxFilesOf() 一处，新增夹具时在那里补一个分支即可。
 *
 * ============================================================================
 * 四、为什么依赖清单不硬编码
 * ============================================================================
 * 硬编码 ['../shared/auth.js', '../shared/flow.js'] 的话，
 * 检查器新增 import 时这份清单不会跟着变，断言就失效了。
 * 所以每次跑都重新静态解析检查器源码。
 *
 * ============================================================================
 * 五、已知边界（诚实记录）
 * ============================================================================
 * 本断言只验证「路径有没有铺」，**不验证「铺的内容对不对」**。
 * 比如 base.files['shared/auth.js'] 被改成空文件，本断言照样通过，但检查器会崩。
 * 那个场景由各自检的夹具真实执行来覆盖（铺错了 → 断言全红）。
 *
 * 所以本文件是**补位**，不是**替代**。
 *
 * 【`omit` 合法性不归本文件管】
 * 真实执行时 `selftest_same_defs_20261211.mjs:223-226` 会在 omit 目标
 * 本来就不存在时抛「omit 目标本来就不存在」，把该探针的 L2 判红。
 * 那是执行层的检查，已覆盖，本文件**不重复实现**（否则职责混乱）。
 * 反向验证时试过往探针塞 shared/nonexistent.js，本断言不报 —— 这是**预期行为**。
 *
 * ============================================================================
 * 六、本判据的两个「看似漏检、实为正确」（反向验证中确认）
 * ============================================================================
 * 做反向验证时踩到两次，记录下来免得后人重复怀疑：
 *
 * ① 清空 import_failure 探针的 omit 后，断言仍然绿。
 *    看似漏检，实则正确：base.files 里本来就有 shared/flow.js，
 *    omit 一清空，该探针的沙箱里就**真的有** flow.js 了 → 依赖确实被铺好。
 *    变化的是「该探针不再测 import 失败」这个夹具语义，不是沙箱缺陷。
 *
 * ② 往探针塞 omit: ['shared/nonexistent.js']，断言仍然绿。
 *    看似漏检，实则是执行层的职责（见第五节）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE_DIR = path.join(ROOT, 'tests', 'fixtures');

/**
 * 静态解析一个 JS 文件里的**本地相对 import**。
 *
 * 只收 `.` 或 `..` 开头的路径 —— `node:` 前缀与裸包名（如 @tencent-ai/...）
 * 由 Node 自己解析，不需要沙箱提供。
 *
 * @param {string} fileAbs
 * @returns {string[]} 去重后的相对 import 路径
 */
function localImportsOf(fileAbs) {
  const src = fs.readFileSync(fileAbs, 'utf8');
  const out = new Set();
  for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) out.add(m[1]);
  for (const m of src.matchAll(/import\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g)) out.add(m[1]);
  return [...out];
}

/** '../shared/auth.js' → 'shared/auth.js'（归一成沙箱内相对路径） */
function normalizeToSandboxPath(rel) {
  return rel.replace(/^\.\.\//, '').replace(/^\.\//, '');
}

/**
 * 按夹具的**实际形态**推导「某个探针执行时，沙箱里会有什么文件」。
 *
 * 【为什么每个夹具要单独一个分支】它们的铺设逻辑真不一样（见文件头第三节）。
 * 统一格式改造要动 5 个夹具，风险远大于在这里多写几个 if。
 *
 * @param {string} fixtureName 夹具文件名（不含 .json）
 * @param {object} fixture 夹具内容
 * @param {object} probe 单个探针
 * @returns {{laid: Set<string>, omitted: string[], layouts: string[]} | null}
 *    laid    该探针执行时沙箱里的相对路径集合
 *    omitted 显式声明要缺失的路径
 *    layouts 每个分支的说明（同一批断言里附上，便于核对推导是否合理）
 *    null    表示该夹具**不经过沙箱**，本断言无从验证
 */
function sandboxFilesOf(fixtureName, fixture, probe) {
  const files = new Set();
  const omitted = probe.omit || [];

  switch (fixtureName) {
    case 'same_defs_probes': {
      // base.files（所有探针共用）+ probe.files，再按 probe.omit 删除
      for (const k of Object.keys(fixture.base?.files || {})) files.add(k);
      for (const k of Object.keys(probe.files || {})) files.add(k);
      for (const o of omitted) files.delete(o);
      return { laid: files, omitted, layouts: ['base.files + probe.files - probe.omit'] };
    }

    case 'comment_api_probes': {
      // selftest_comment_api: for (rel of probe.files) sb.write(rel, body)
      for (const k of Object.keys(probe.files || {})) files.add(k);
      return { laid: files, omitted, layouts: ['probe.files'] };
    }

    case 'v2_api_probes': {
      // selftest_v2_api: probe.files，另外 probe.html 固定写到 public/v2/index.html
      for (const k of Object.keys(probe.files || {})) files.add(k);
      if (typeof probe.html === 'string') files.add('public/v2/index.html');
      return { laid: files, omitted, layouts: ['probe.files + probe.html → public/v2/index.html'] };
    }

    case 'deps_version_probes': {
      // selftest_deps_version: probe.files（值可为对象，按 JSON 落盘）
      for (const k of Object.keys(probe.files || {})) files.add(k);
      return { laid: files, omitted, layouts: ['probe.files（对象值按 JSON 落盘）'] };
    }

    case 'md_watch_probes': {
      // selftest_md_watch 不 spawn 子进程 —— 直接 import checkFile()，
      // probe.md 是**内容输入**不是沙箱文件。所以没有"沙箱缺文件"这个失效模式。
      return null;
    }

    case 'docs_content_probes': {
      // 断言类探针直接 import 函数；转换类探针由 Python 侧自建临时目录，
      // 且被检脚本 check_changed_docs_content.py 只有标准库依赖。
      return null;
    }

    case 'sideeffect_selftest_probes': {
      // 该夹具没有顶层 checker 字段（被测的是副作用检查器，由另一套机制驱动），
      // 且探针是「一个文件一段正文」，不涉及模块 import。
      return null;
    }

    default:
      return null;
  }
}

/**
 * 该夹具是否走「沙箱子进程」路径。
 * 只有走这条路的夹具，才存在"沙箱缺依赖 → MODULE_NOT_FOUND → 误判成检查器坏了"这个失效模式。
 */
function isSandboxSpawned(fixtureName) {
  return ['same_defs_probes', 'comment_api_probes', 'v2_api_probes', 'deps_version_probes']
    .includes(fixtureName);
}

test('D2 全部夹具：检查器的本地依赖要么被铺好，要么被显式 omit', () => {
  assert.ok(fs.existsSync(FIXTURE_DIR), `找不到夹具目录：${FIXTURE_DIR}`);

  const allFixtures = fs.readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.json')).sort();

  const checked = [];    // 实际做了依赖校验的夹具
  const skipped = [];    // 跳过的夹具及原因
  const problems = [];   // 问题清单

  for (const fname of allFixtures) {
    const base = fname.replace(/\.json$/, '');
    const fixture = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, fname), 'utf8'));

    // 没有 checker 字段的夹具不适用（被测对象不是检查器脚本）
    if (!fixture.checker) {
      skipped.push(`${base}（无顶层 checker 字段）`);
      continue;
    }

    // 不经过沙箱子进程的夹具，不存在"沙箱缺依赖"这个失效模式
    if (!isSandboxSpawned(base)) {
      skipped.push(`${base}（不 spawn 子进程，无沙箱依赖问题）`);
      continue;
    }

    const checkerAbs = path.join(ROOT, fixture.checker);
    if (!fs.existsSync(checkerAbs)) {
      problems.push(`  · ${base}：夹具声明的 checker ${fixture.checker} 不存在`);
      continue;
    }

    // 静态解析检查器的本地依赖 —— 不硬编码
    const deps = localImportsOf(checkerAbs).map(normalizeToSandboxPath);

    const probes = fixture.probes || [];
    if (probes.length === 0) {
      skipped.push(`${base}（夹具无探针）`);
      continue;
    }

    if (deps.length === 0) {
      // 检查器无本地依赖 → 天然安全，但没有可验证的东西
      checked.push({ base, checker: fixture.checker, deps: [], probes: probes.length });
      continue;
    }

    // 有依赖 → 逐探针验证契约
    const missingByDep = new Map();   // dep -> { probes: [] }
    const omitNoCrash = [];           // omit 了依赖、但 expect 没写崩 → 夹具自相矛盾
    const layoutsSeen = new Set();

    for (const probe of probes) {
      const info = sandboxFilesOf(base, fixture, probe);
      if (!info) {
        problems.push(`  · ${base} / 探针 ${probe.id || '(无 id)'}：无法推导沙箱内容（sandboxFilesOf 缺分支？）`);
        continue;
      }
      info.layouts.forEach((l) => layoutsSeen.add(l));

      for (const dep of deps) {
        const isLaid = info.laid.has(dep);
        const isOmitted = info.omitted.includes(dep);

        // 判据：铺好 or 显式 omit，二者必居其一
        if (!isLaid && !isOmitted) {
          if (!missingByDep.has(dep)) missingByDep.set(dep, { probes: [], sample: [...info.laid] });
          missingByDep.get(dep).probes.push(probe.id || '(无 id)');
        }

        // 附加判据：omit 一个检查器真正依赖的文件，必然导致模块加载失败。
        // 该探针的 expect 必须体现「崩溃/不可用」（exit=2 或 error 含 module 字样）。
        // 否则夹具自相矛盾：一边删掉依赖，一边期望它正常跑完。
        if (isOmitted && !isLaid) {
          const expect = probe.expect || {};
          // 夹具的 expect 字段形态不统一：有的用 error，有的用 stderrContains 数组，
          // 有的用 summary: null（表示没有汇总输出，即崩在半路）。三种都要认，
          // 否则真实夹具改坏时会漏检（实测踩过：只认 error/stderr 时 stderrContains 全漏）。
          const crashText = [expect.error, expect.stderr, expect.stderrContains, expect.stdoutContains]
            .flat()
            .filter((x) => typeof x === 'string')
            .join(' ');
          const crashed = expect.exit === 2
            || /module|import|Cannot find|ERR_MODULE|加载模块|无法加载|找不到/i.test(crashText);
          if (!crashed) {
            omitNoCrash.push(
              `  · ${base} / 探针 ${probe.id || '(无 id)'}：omit 了依赖 ${dep}，`
              + `但 expect 未体现崩溃（expect.exit=${JSON.stringify(expect.exit)}，`
              + `expect 文案字段=${JSON.stringify(crashText.trim()) || '(空)'}）`,
            );
          }
        }
      }
    }

    problems.push(...omitNoCrash);

    for (const [dep, info] of missingByDep) {
      const all = info.probes.length === probes.length;
      problems.push(
        `  · ${base}：依赖 ${dep} ${all
          ? `全部 ${probes.length} 个探针都没铺到`
          : `${info.probes.length}/${probes.length} 个探针没铺到（${info.probes.join(', ')}）`}\n`
        + `    推导规则：${[...layoutsSeen].join(' / ')}\n`
        + `    该探针沙箱实际会有：${info.sample.join(', ') || '(空)'}`,
      );
    }

    checked.push({ base, checker: fixture.checker, deps, probes: probes.length });
  }

  // 汇总：把「检查了什么」也报出来，避免"静默跳过" —— 这是本项目一贯的原则
  const summary = checked
    .map((c) => `  ✓ ${c.base}（${c.checker}）依赖 ${c.deps.length} 个，${c.probes} 个探针`)
    .join('\n');

  const skipSummary = skipped.length
    ? '\n跳过（不适用）：\n' + skipped.map((s) => `  - ${s}`).join('\n')
    : '';

  assert.deepEqual(problems, [],
    '自检沙箱依赖契约被破坏：\n\n'
    + problems.join('\n') + '\n\n'
    + '已检查：\n' + summary + skipSummary + '\n\n'
    + '  【后果】检查器在沙箱里 MODULE_NOT_FOUND，而自检 L1 会把它判成\n'
    + '         「检查器自身不可用（exit 2）」—— 报错指向错误，会让人去查检查器而不是沙箱。\n'
    + '  【修法】在夹具里补上缺失路径（base.files / probe.files）；\n'
    + '         若本探针就是要测「缺文件」，则把它加进该探针的 omit，\n'
    + '         并在 expect 里写明 exit 2 + 期望的错误文案。\n'
    + '  【新增夹具时】若它走沙箱子进程且检查器有本地 import，\n'
    + '         需要在 sandboxFilesOf() 里补一个分支，否则会报「无法推导沙箱内容」。');

  // 至少要有 1 个真正验证了依赖的夹具，否则本断言退化成永真
  assert.ok(checked.some((c) => c.deps.length > 0),
    '没有任何夹具真正验证到依赖契约 —— 断言退化成永真，检查 localImportsOf() 的解析规则是否过时');
});
