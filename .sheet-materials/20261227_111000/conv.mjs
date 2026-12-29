import fs from 'node:fs';
const src = process.argv[2];
const outDir = process.argv[3];
const raw = fs.readFileSync(src, 'utf8').replace(/^\uFEFF/, '');
const lines = raw.split(/\r?\n/).filter(l => l.length > 0);
const header = lines[0].split('\t');
const rows = lines.slice(1).map(l => l.split('\t'));
const recs = rows.map(r => ({
  seq: Number(r[0]),
  commit: r[1],
  time: r[2],
  title: r[3],
  files: r[4],
}));
const res = { header, total: recs.length, recs };
fs.writeFileSync(outDir + '/records.json', JSON.stringify(res, null, 1), 'utf8');
console.log('rows', recs.length, 'header', header.join('|'));
const lenOk = rows.every(r => r.length === 5);
console.log('all5cols', lenOk);
const badTime = recs.filter(x => !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(x.time));
console.log('badTime', badTime.length, badTime.slice(0,3));
const multi = recs.filter(x => x.files.includes(','));
console.log('multiFiles', multi.length, multi.slice(0,2));
const titles = {};
recs.forEach(x => titles[x.title] = (titles[x.title]||0)+1);
console.log('distinctTitles', Object.keys(titles).length);
console.log('top', Object.entries(titles).sort((a,b)=>b[1]-a[1]).slice(0,8));
const commits = new Set(recs.map(x=>x.commit));
console.log('distinctCommits', commits.size);
const days = {};
recs.forEach(x => { const d = x.time.slice(0,10); days[d]=(days[d]||0)+1; });
console.log('days', days);
const filesSet = new Set(recs.map(x=>x.files));
console.log('distinctFiles', filesSet.size, 'maxFilesLen', Math.max(...recs.map(x=>x.files.length)), 'maxTitleLen', Math.max(...recs.map(x=>x.title.length)));
