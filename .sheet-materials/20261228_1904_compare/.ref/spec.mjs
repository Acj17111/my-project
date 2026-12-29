import { readFileSync } from "node:fs";

const CSV = "D:/workbuddy/2026-11-13-19-31-51/.sheet-materials/20261228_1904_compare/compare291.csv";
const raw = readFileSync(CSV, "utf8").replace(/^\uFEFF/, "");
const lines = raw.split(/\r?\n/).filter((l) => l.trim() !== "");
const data = lines.slice(1).map((l) => {
  const c = l.split(",");
  return { idx: Number(c[0]), name: c[1], in290: c[2], in283: c[3], keyOk: c[4], shaOk: c[5], status: c[6] };
});

const lastRow = 1 + data.length; // 292
const header = ["序号", "文件名", "在290清单", "在283清单", "key与当前脚本一致", "docx_sha1与当前一致", "当前状态"];

const rows = [
  header.map((h) => ({ v: h, style: "th" })),
  ...data.map((d) => [
    { v: d.idx, style: "idx" },
    { v: d.name, style: "td" },
    { v: d.in290, style: "c" },
    { v: d.in283, style: "c" },
    { v: d.keyOk, style: "c" },
    { v: d.shaOk, style: "c" },
    { v: d.status, style: "td" },
  ]),
  [], // 293 空行
  [{ v: "汇总", style: "sumh" }, { v: "条数", style: "sumh" }, { v: "口径", style: "sumh" }],
  [{ v: "两者都在（290+283）", style: "sum" }, { f: `=COUNTIFS(C2:C${lastRow},"是",D2:D${lastRow},"是")`, style: "sum" }, { v: "同时在 290 清单与 283 清单中", style: "sum" }],
  [{ v: "仅 290 不在 283", style: "sum" }, { f: `=COUNTIFS(C2:C${lastRow},"是",D2:D${lastRow},"否")`, style: "sum" }, { v: "单独重转后 docx_sha1 已一致的那 7 份", style: "sum" }],
  [{ v: "两清单都不在", style: "sum" }, { f: `=COUNTIFS(C2:C${lastRow},"否",D2:D${lastRow},"否")`, style: "sum" }, { v: "31917f7，key 一直有效", style: "sum" }],
  [{ v: "合计", style: "sum" }, { f: `=SUM(B${lastRow + 3}:B${lastRow + 5})`, style: "sum" }, { v: "应 = 缓存总条数 291", style: "sum" }],
];

export default {
  sheets: [
    {
      name: "对照表",
      rows,
      styles: {
        th: { bold: true, fill: "#4472C4", color: "#FFFFFF", align: "center", valign: "center", border: "thin" },
        td: { valign: "center", border: { bottom: "hair" } },
        idx: { align: "center", valign: "center", format: "0", border: { bottom: "hair" } },
        c: { align: "center", valign: "center", border: { bottom: "hair" } },
        sumh: { bold: true, fill: "#D9E2F3", align: "center", valign: "center", border: "thin" },
        sum: { valign: "center", border: "thin", format: "0" },
      },
      freeze: { rows: 1, cols: 1 },
      filter: `A1:G${lastRow}`,
      columns: { A: 7, B: 52, C: 11, D: 11, E: 18, F: 20, G: 22 },
      conditionalFormats: [
        { range: `C2:C${lastRow}`, op: "==", value: "是", style: { fill: "#E2EFDA", color: "#375623" } },
        { range: `D2:D${lastRow}`, op: "==", value: "是", style: { fill: "#E2EFDA", color: "#375623" } },
        { range: `G2:G${lastRow}`, op: "==", value: "有效（key+sha 均一致）", style: { fill: "#C6EFCE", color: "#006100" } },
      ],
    },
  ],
};
