import { readFileSync } from "node:fs";

const CSV = "D:/workbuddy/2026-11-13-19-31-51/.sheet-materials/20261228_185659/run_all_rows.csv";
const raw = readFileSync(CSV, "utf8").replace(/^\uFEFF/, "");
const lines = raw.split(/\r?\n/).filter((l) => l.trim() !== "");
const data = lines.slice(1).map((l) => {
  const cols = l.split(",");
  return { idx: Number(cols[0]), name: cols[1], path: cols[2], result: cols[3], src: cols[4] };
});

const lastRow = 1 + data.length; // 表头第1行，数据第2行起
const header = ["序号", "文件名", "路径", "结果", "来源"];

const rows = [
  header.map((h) => ({ v: h, style: "th" })),
  ...data.map((d) => [
    { v: d.idx, style: "idx" },
    { v: d.name, style: "td" },
    { v: d.path, style: "td" },
    { v: d.result, style: "center" },
    { v: d.src, style: "center" },
  ]),
];

export default {
  sheets: [
    {
      name: "全量校验结果",
      rows,
      styles: {
        th: {
          bold: true, fill: "#4472C4", color: "#FFFFFF",
          align: "center", valign: "center", border: "thin",
        },
        td: { valign: "center", border: { bottom: "hair" } },
        idx: { align: "center", valign: "center", format: "0", border: { bottom: "hair" } },
        center: { align: "center", valign: "center", border: { bottom: "hair" } },
      },
      freeze: { rows: 1, cols: 1 },
      filter: `A1:E${lastRow}`,
      columns: { A: 7, B: 52, C: 60, D: 10, E: 10 },
      conditionalFormats: [
        { range: `D2:D${lastRow}`, op: "==", value: "PASS", style: { fill: "#C6EFCE", color: "#006100" } },
        { range: `D2:D${lastRow}`, op: "!=", value: "PASS", style: { fill: "#FFC7CE", color: "#9C0006" } },
      ],
    },
  ],
};
