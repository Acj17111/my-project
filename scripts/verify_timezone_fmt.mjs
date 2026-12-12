/**
 * 时区口径验证脚本（一次性核对用，可重复运行）
 *
 * 从 public/v2/skeleton.js 里**真实抽取** fmtLocalDT / fmtLocalDate / fmtDate 的实现
 * 来跑，而不是复制一份 —— 复制会漂移，测的就不是线上那份代码了。
 *
 * 覆盖四类边界：
 *   ① 跨日：UTC 16:30 → 本地次日 00:30
 *   ② 跨年：UTC 12-31 20:00 → 本地次年 01-01 04:00
 *   ③ 纯日期不被偏移：'2026-11-02' 必须原样返回
 *   ④ 脏数据：不产出 Invalid Date / undefined / NaN
 */
import fs from 'node:fs';

// 行尾归一化：下面按 \n 切行后逐行正则匹配，CRLF 会残留 \r
const JS = fs.readFileSync('public/v2/skeleton.js', 'utf8').replace(/\r\n/g, '\n');

/** 从源码里按大括号配对抽出一个具名函数的完整文本 */
function pickFn(name) {
  const start = JS.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`找不到函数 ${name}`);
  const s = JS.slice(start);
  let depth = 0;
  let begun = false;
  for (let k = 0; k < s.length; k += 1) {
    if (s[k] === '{') { depth += 1; begun = true; }
    else if (s[k] === '}') {
      depth -= 1;
      if (begun && depth === 0) return s.slice(0, k + 1);
    }
  }
  throw new Error(`函数 ${name} 括号不配对`);
}

const src = [
  'const pad2 = function (n) { return (n < 10 ? "0" : "") + n; };',
  // fmtDate 原实现（new Function 里不能直接用源码里的箭头/模板，这里等价重写）
  'function fmtDate(v) { const s = String(v || ""); return /^\\d{4}-\\d{2}-\\d{2}/.test(s) ? s.slice(0, 10) : "—"; }',
  pickFn('fmtLocalDT'),
  pickFn('fmtLocalDate'),
  'return { fmtLocalDT, fmtLocalDate, fmtDate };',
].join('\n');

const F = new Function(src)();

const pad = (n) => String(n).padStart(2, '0');
/** 期望值用「本地时区构造」独立算出来，避免与被测实现同源 */
function expectLocal(iso, withTime) {
  const d = new Date(iso);
  const ymd = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return withTime ? `${ymd} ${pad(d.getHours())}:${pad(d.getMinutes())}` : ymd;
}

const CASES = [
  { v: '2026-12-06T07:37:47.282Z', tag: '普通时间戳', time: true },
  { v: '2026-12-06T16:30:00.000Z', tag: '跨日：UTC 16:30 → 本地次日 00:30', time: true },
  { v: '2026-12-06T23:50:00.000Z', tag: '跨日：UTC 23:50 → 本地次日 07:50', time: true },
  { v: '2026-12-31T20:00:00.000Z', tag: '跨年：UTC 12-31 20:00 → 本地次年', time: true },
  { v: '2026-11-03T01:00:00.000Z', tag: '质保创建时刻', time: true },
];

let fail = 0;
const ok = (cond, msg, extra) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  → ' + (extra ?? '')}`);
  if (!cond) fail += 1;
};

console.log('=== 一、时间戳 → 本地时区（fmtLocalDT / fmtLocalDate）===');
for (const c of CASES) {
  const gotDT = F.fmtLocalDT(c.v);
  const gotD = F.fmtLocalDate(c.v);
  const expDT = expectLocal(c.v, true);
  const expD = expectLocal(c.v, false);
  ok(gotDT === expDT, `${c.tag} · fmtLocalDT`, `期望 ${expDT}，实际 ${gotDT}`);
  ok(gotD === expD, `${c.tag} · fmtLocalDate`, `期望 ${expD}，实际 ${gotD}`);
}

console.log('');
console.log('=== 二、跨日 / 跨年必须真的发生偏移（防「改了等于没改」）===');
const d1 = F.fmtLocalDate('2026-12-06T16:30:00.000Z');
ok(d1 === '2026-12-07', 'UTC 12-06 16:30 的本地日期是 12-07（不是 12-06）', d1);
const y1 = F.fmtLocalDate('2026-12-31T20:00:00.000Z');
ok(y1 === '2027-01-01', 'UTC 12-31 20:00 的本地日期是 2027-01-01（年份真的变了）', y1);
ok(F.fmtLocalDT('2026-12-31T20:00:00.000Z').startsWith('2027-01-01'), 'fmtLocalDT 同样跨年', F.fmtLocalDT('2026-12-31T20:00:00.000Z'));

console.log('');
console.log('=== 三、纯日期绝不能被偏移（B 组 8 处依赖这一点）===');
for (const pd of ['2026-11-02', '2026-10-20', '2026-12-20', '2031-11-03']) {
  ok(F.fmtLocalDate(pd) === pd, `纯日期 ${pd} 原样返回（fmtLocalDate）`, F.fmtLocalDate(pd));
  ok(F.fmtLocalDT(pd) === pd, `纯日期 ${pd} 原样返回（fmtLocalDT）`, F.fmtLocalDT(pd));
  ok(F.fmtDate(pd) === pd, `纯日期 ${pd} 原样返回（fmtDate，B 组仍在用）`, F.fmtDate(pd));
}

console.log('');
console.log('=== 四、脏数据不产出 Invalid Date / undefined / NaN ===');
const DIRTY = ['', null, undefined, 'not-a-date', '2026-13-45T99:99Z', '   ', '12345',
  '2026-11-03T01:00:00.000Z（手改尾巴）'];
for (const v of DIRTY) {
  const a = F.fmtLocalDT(v);
  const b = F.fmtLocalDate(v);
  const bad = (x) => /Invalid|undefined|null|NaN/.test(String(x));
  ok(!bad(a) && !bad(b), `脏值 ${JSON.stringify(v)} → 不产出 Invalid/undefined/NaN`, `${a} / ${b}`);
  ok(typeof a === 'string' && typeof b === 'string', `脏值 ${JSON.stringify(v)} → 仍返回字符串`, `${typeof a}/${typeof b}`);
}
ok(F.fmtLocalDT('') === '—' && F.fmtLocalDate('') === '—', '空值显示「—」（与全站空态一致）', `${F.fmtLocalDT('')}/${F.fmtLocalDate('')}`);

console.log('');
console.log('=== 五、静态：31 处 fmtDT 已全部替换、B 组纯日期全数保留 ===');
const dtCalls = (JS.match(/\bfmtDT\s*\(/g) || []).length;
ok(dtCalls === 1, `fmtDT 只剩 1 处（函数定义本身），实际 ${dtCalls}`, dtCalls);

// 只统计「真实调用」：排除注释行与函数定义行
const codeLines = JS.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l) && !/function\s+fmtDate\s*\(/.test(l));
const dateCallLines = codeLines.filter((l) => /\bfmtDate\s*\(/.test(l));
const B_FIELDS = /\b(planEnd|planStart|until)\b/;
const bGroup = dateCallLines.filter((l) => B_FIELDS.test(l));
// B 组：c.planEnd(×2 屏43/44)、n.planStart + n.planEnd(屏44 一行两个)、it.until(屏20) = 5 处
const bCount = bGroup.reduce((a, l) => a + (l.match(/\bfmtDate\s*\(/g) || []).length, 0);
ok(bCount === 5, `B 组纯日期调用恰好 5 处（planEnd×2 / planStart / planEnd / until），实际 ${bCount}`, bCount);
ok(bGroup.length === 4, `B 组分布在 4 行，实际 ${bGroup.length}`, bGroup.length);
const totalFmtDate = dateCallLines.reduce((a, l) => a + (l.match(/\bfmtDate\s*\(/g) || []).length, 0);
ok(totalFmtDate === 12, `fmtDate 真实调用共 12 处（内部 7 + B 组 5），实际 ${totalFmtDate}`, totalFmtDate);

const localDTCalls = (JS.match(/\bfmtLocalDT\s*\(/g) || []).length;
const localDCalls = (JS.match(/\bfmtLocalDate\s*\(/g) || []).length;
ok(localDTCalls === 32, `fmtLocalDT 共 32 处（31 调用 + 1 定义），实际 ${localDTCalls}`, localDTCalls);
ok(localDCalls === 14, `fmtLocalDate 共 14 处（13 调用 + 1 定义），实际 ${localDCalls}`, localDCalls);
// 反向兜住：时间戳绝不能再塞进 fmtDate
ok(!/\bfmtDate\s*\(\s*[a-zA-Z_$][\w$]*\.(createdAt|updatedAt|signedAt|completedAt|eligibleAt|decidedAt|activatedAt|submittedAt)\b/.test(JS),
  'fmtDate 不再接收任何 *At 时间戳字段（防回退）');

console.log('');
console.log(fail === 0 ? `全部通过（0 失败）` : `有 ${fail} 项失败`);
process.exit(fail === 0 ? 0 : 1);
