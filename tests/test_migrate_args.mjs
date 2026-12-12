/**
 * tests/test_migrate_args.mjs · migrate_m3_seats.mjs 的参数校验
 *
 * 【为什么单独测参数】
 * 参数解析错不会报错，只会「静默用错值」。改造前的实现里：
 *   --interval=abc  → 静默退回 300 秒（用户以为设了）
 *   --interval=60x  → parseInt 得 60（非法值当合法）
 * 这类错误不会让任何功能测试变红，只能靠专门针对参数的用例守住。
 *
 * 【怎么测不执行 main】
 * 脚本顶层会调用 main()，直接 import 会真连云端。
 * 故用 fs 读源码 → 正则取出 parseIntervalArg 与其依赖常量 → 在 vm 里求值。
 * 这样测的是**真实源码**，不是复刻品。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC_PATH = path.join(ROOT, 'scripts', 'migrate_m3_seats.mjs');
// 行尾归一化：本用例用正则从源码里截取函数体，模式含 "\n}"，
// 源码在 eol=crlf 下是 "\r\n}" 会失配。读入后统一为 LF。
const SRC = fs.readFileSync(SRC_PATH, 'utf8').replace(/\r\n/g, '\n');

/** 从真实源码里取出常量 + parseIntervalArg，在隔离上下文里求值 */
function loadParser() {
  const consts = ['INTERVAL_MIN_SEC', 'INTERVAL_MAX_SEC', 'INTERVAL_DEFAULT_SEC', 'INTERVAL_ARG_PREFIX']
    .map((name) => {
      const m = SRC.match(new RegExp(`const ${name} = [^;]+;`));
      assert.ok(m, `源码里应能找到 ${name}`);
      return m[0];
    })
    .join('\n');

  const fnMatch = SRC.match(/function parseIntervalArg\(list\) \{[\s\S]*?\n\}/);
  assert.ok(fnMatch, '源码里应能找到 parseIntervalArg');
  assert.ok(fnMatch[0].includes('a === \'--interval\''), 'parseIntervalArg 内部引用不得取错');

  const code = `
    const BASELINE_ARG_PREFIX = '--baseline=';
    ${consts}
    ${fnMatch[0]}
    globalThis.__parse = parseIntervalArg;
    globalThis.__c = { INTERVAL_MIN_SEC, INTERVAL_MAX_SEC, INTERVAL_DEFAULT_SEC };
  `;
  const ctx = vm.createContext({});
  vm.runInContext(code, ctx);
  return { parse: ctx.__parse, c: ctx.__c };
}

const { parse, c } = loadParser();

/* ============================================================
 * 一、默认值
 * ============================================================ */

test('不传 --interval → 默认 300 秒，且 explicit=false', () => {
  const r = parse(['--watch-groups']);
  assert.equal(r.ok, true);
  assert.equal(r.sec, c.INTERVAL_DEFAULT_SEC);
  assert.equal(r.sec, 300);
  assert.equal(r.explicit, false, '未显式传时 explicit 必须为 false');
});

test('默认值常量与 --help 文本一致（300 秒 / 30..86400）', () => {
  assert.equal(c.INTERVAL_DEFAULT_SEC, 300);
  assert.equal(c.INTERVAL_MIN_SEC, 30);
  assert.equal(c.INTERVAL_MAX_SEC, 86400);
  // --help 里写的范围必须与常量一致，否则文档骗人
  const helpBlock = SRC.slice(SRC.indexOf('function printUsage'));
  assert.ok(helpBlock.includes('${INTERVAL_MIN_SEC} ~ ${INTERVAL_MAX_SEC}'), 'help 应引用常量而非硬编码');
});

/* ============================================================
 * 二、合法输入
 * ============================================================ */

test('合法值：30 / 300 / 600 / 86400 均通过，explicit=true', () => {
  for (const sec of [30, 300, 600, 86400]) {
    const r = parse([`--interval=${sec}`]);
    assert.equal(r.ok, true, `${sec} 应合法`);
    assert.equal(r.sec, sec);
    assert.equal(r.explicit, true);
  }
});

test('显式传 300 与不传要能区分（否则用户分不清参数生没生效）', () => {
  const a = parse([]);
  const b = parse(['--interval=300']);
  assert.equal(a.sec, b.sec, '值相同');
  assert.notEqual(a.explicit, b.explicit, 'explicit 必须不同');
});

/* ============================================================
 * 三、非法输入：一律报错，不静默回退
 * ============================================================ */

const badCases = [
  ['--interval=abc', '非数字'],
  ['--interval=60x', '数字后带后缀（旧实现会误判为 60）'],
  ['--interval=1.5', '小数'],
  ['--interval=-5', '负数'],
  ['--interval=+60', '带正号'],
  ['--interval=1e3', '科学计数法'],
  ['--interval=', '空值'],
  ['--interval', '缺值'],
  ['--interval= 60', '前导空格'],
];

for (const [arg, why] of badCases) {
  test(`非法输入被拒绝：${arg}（${why}）`, () => {
    const r = parse([arg]);
    assert.equal(r.ok, false, `${arg} 应被拒绝`);
    assert.ok(typeof r.error === 'string' && r.error.length > 0, '应给出错误文本');
    assert.ok(!r.sec || r.ok === false, '被拒绝时不应给出可用 sec');
  });
}

test('低于下限：29 报错，且提示改用 --once', () => {
  const r = parse(['--interval=29']);
  assert.equal(r.ok, false);
  assert.ok(r.error.includes('不能小于'), r.error);
  assert.ok(r.error.includes('--once'), '应提示一次性检测的替代方案');
});

test('高于上限：86401 报错，且提示 cron', () => {
  const r = parse(['--interval=86401']);
  assert.equal(r.ok, false);
  assert.ok(r.error.includes('不能大于'), r.error);
  assert.ok(r.error.includes('cron'), '应提示 cron 替代方案');
});

test('重复指定：报错并列出全部出现', () => {
  const r = parse(['--interval=300', '--interval=600']);
  assert.equal(r.ok, false);
  assert.ok(r.error.includes('只能指定一次'), r.error);
  assert.ok(r.error.includes('300') && r.error.includes('600'), '应列出两个值');
});

test('错误信息必须包含修正指引（示例或建议），不能只骂不教', () => {
  const samples = ['--interval=abc', '--interval=10', '--interval=999999', '--interval'];
  for (const s of samples) {
    const r = parse([s]);
    assert.equal(r.ok, false);
    assert.ok(
      r.error.includes('示例') || r.error.includes('例如') || r.error.includes('请用') || r.error.includes('建议') || r.error.includes('请改'),
      `${s} 的错误信息应给出修正指引，实际：${r.error}`,
    );
  }
});

/* ============================================================
 * 四、不影响其他参数
 * ============================================================ */

test('其他参数不影响 --interval 解析', () => {
  const r = parse(['--watch-groups', '--once', '--baseline=output/x.json', '--interval=600']);
  assert.equal(r.ok, true);
  assert.equal(r.sec, 600);
});

test('--interval 出现在任意位置都能识别', () => {
  for (const arr of [
    ['--interval=600', '--watch-groups'],
    ['--watch-groups', '--interval=600'],
    ['--once', '--interval=600', '--watch-groups'],
  ]) {
    const r = parse(arr);
    assert.equal(r.ok, true);
    assert.equal(r.sec, 600);
  }
});

test('只有 --watch-groups 时不误判为有 --interval', () => {
  const r = parse(['--watch-groups', '--once']);
  assert.equal(r.ok, true);
  assert.equal(r.explicit, false);
});

/* ============================================================
 * 五、main() 的校验顺序
 * ============================================================ */

test('main() 中参数校验在监测与迁移之前，且 --help 优先', () => {
  const mainBody = SRC.slice(SRC.indexOf('async function main()'));
  const iHelp = mainBody.indexOf('if (HELP)');
  const iArg = mainBody.indexOf('if (ARG_ERROR)');
  const iWatch = mainBody.indexOf('if (WATCH_GROUPS)');
  const iVerify = mainBody.indexOf('if (VERIFY_ONLY)');

  assert.ok(iHelp >= 0 && iArg > iHelp, 'HELP 应在 ARG_ERROR 之前（--help 不该被参数错误挡住）');
  assert.ok(iArg > 0 && iWatch > iArg, '参数校验应在监测模式之前');
  assert.ok(iWatch > 0 && iVerify > iWatch, '监测模式应在迁移模式之前（两者互斥）');
});

test('参数错误时返回退出码 1', () => {
  const mainBody = SRC.slice(SRC.indexOf('async function main()'));
  const block = mainBody.slice(mainBody.indexOf('if (ARG_ERROR)'), mainBody.indexOf('if (WATCH_GROUPS)'));
  assert.ok(block.includes('return 1'), '参数错误分支应 return 1');
  assert.ok(block.includes('--help'), '应提示用户查看 --help');
});
