import fs from 'node:fs';
const res = JSON.parse(fs.readFileSync(new URL('./records.json', import.meta.url), 'utf8'));
const classify = (t) => {
  if (/^Revert /i.test(t)) return '回滚（Revert）';
  if (/^ci: 入库 .+推送后校验报告/.test(t)) return '入库报告（ci: 入库）';
  if (/^ci: 补录 .+推送后校验报告/.test(t)) return '补录报告（ci: 补录）';
  if (/^chore\(ci\): 新增 .+推送后校验报告/.test(t)) return '新增报告（chore(ci)）';
  if (/commitNote/.test(t)) return '报告补充说明';
  if (/^chore\(ci-post-push\)/.test(t)) return '报告修正 / 换版';
  return '其他';
};
const cnt = {};
for (const x of res.recs) { const c = classify(x.title); cnt[c] = (cnt[c] || 0) + 1; }
console.log(cnt);
const other = res.recs.filter(x => classify(x.title) === '其他');
console.log('other:', other.map(x => x.title));
