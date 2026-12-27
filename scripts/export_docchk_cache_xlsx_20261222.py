# -*- coding: utf-8 -*-
"""把 output/docchk_cache.json（docs 内容检查全量扫描缓存）导成 xlsx 明细。"""
import json, io, os
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

# 【2026-12-27】缓存已移出仓库：优先 DOCCHK_CACHE_PATH 环境变量，否则 <系统临时目录>/docchk_cache.json；
#   旧位置 output/docchk_cache.json 仅作历史兼容（存在时仍可读）。
import tempfile as _tempfile
_CANDS = [
    os.environ.get("DOCCHK_CACHE_PATH"),
    os.path.join(_tempfile.gettempdir(), "docchk_cache.json"),
    os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "output", "docchk_cache.json"),
]
SRC = next((p for p in _CANDS if p and os.path.exists(p)), _CANDS[-1])
OUT = "output/docs内容检查_192条明细_20261222_v1.xlsx"

d = json.load(io.open(SRC, encoding="utf-8"))

def classify(r):
    if r.get("err"):
        return "ERROR"
    m = r.get("missing", 0)
    if m == 0:
        return "PASS"
    if r.get("suspect"):
        return "FAIL"
    if r.get("entity_ok"):
        return "PASS(实体豁免)"
    return "WARN(需人工看)"

rows = []
for k, v in d.items():
    r = v.get("r", {})
    rows.append({
        "path": r.get("path", k),
        "missing": r.get("missing"),
        "suspect": r.get("suspect"),
        "err": r.get("err"),
        "entity_ok": r.get("entity_ok"),
        "entity_feats": r.get("entity_feats"),
        "entity_detail": r.get("entity_detail", ""),
        "entity_note": r.get("entity_note", ""),
        "class": classify(r),
        "sig": v.get("sig", ""),
    })

# 排序：WARN → 实体豁免 → PASS → ERROR/FAIL
# lint: allow-nonascii-keys — 分类标签即数据（与 classify() 返回值一致）
order = {"WARN(需人工看)": 0, "PASS(实体豁免)": 1, "FAIL": 2, "ERROR": 2, "PASS": 3}
rows.sort(key=lambda x: (order.get(x["class"], 9), -(x["missing"] or 0), x["path"]))

wb = Workbook()
ws = wb.active
ws.title = "docs检查明细"

BLUE = PatternFill("solid", fgColor="4472C4")
YELLOW = PatternFill("solid", fgColor="FFF2CC")
GREEN = PatternFill("solid", fgColor="E2EFDA")
ORANGE = PatternFill("solid", fgColor="FCE4D6")
GRAY = PatternFill("solid", fgColor="F2F2F2")
THIN = Border(*[Side(style="thin", color="B7C3D6")] * 4)
C = Alignment(horizontal="center", vertical="center")
L = Alignment(horizontal="left", vertical="center", wrap_text=True)

ws.merge_cells("A1:K1")
ws["A1"] = "docs 内容检查 · 全量扫描 192 条明细（来源 output/docchk_cache.json）"
ws["A1"].font = Font(bold=True, size=13, color="1F3864")
ws["A1"].fill = PatternFill("solid", fgColor="D9E2F3")
ws["A1"].alignment = Alignment(horizontal="left", vertical="center")

hdr = ["#", "文档路径", "missing", "suspect", "err", "entity_ok", "entity_feats", "entity_detail", "分类", "sig", "备注"]
for i, h in enumerate(hdr, 1):
    c = ws.cell(2, i, h)
    c.font = Font(bold=True, color="FFFFFF")
    c.fill = BLUE; c.alignment = C; c.border = THIN

for i, r in enumerate(rows, 1):
    row = i + 2
    ws.cell(row, 1, i).alignment = C
    ws.cell(row, 2, r["path"]).alignment = L
    ws.cell(row, 3, r["missing"]).alignment = C
    ws.cell(row, 4, str(r["suspect"])).alignment = C
    ws.cell(row, 5, "" if not r["err"] else str(r["err"])).alignment = C
    ws.cell(row, 6, str(bool(r["entity_ok"]))).alignment = C
    ws.cell(row, 7, r["entity_feats"]).alignment = C
    ws.cell(row, 8, r["entity_detail"] or "").alignment = L
    ws.cell(row, 9, r["class"]).alignment = C
    ws.cell(row, 10, r["sig"]).alignment = L
    ws.cell(row, 11, r["entity_note"] or "").alignment = L
    for col in range(1, 12):
        ws.cell(row, col).border = THIN
    cls = r["class"]
    if cls.startswith("WARN"):
        ws.cell(row, 9).fill = ORANGE; ws.cell(row, 9).font = Font(bold=True, color="9C6500")
    elif cls == "PASS(实体豁免)":
        ws.cell(row, 9).fill = GREEN
    elif cls == "PASS":
        ws.cell(row, 9).fill = GRAY

widths = {"A": 5, "B": 58, "C": 9, "D": 9, "E": 6, "F": 10, "G": 11, "H": 46, "I": 14, "J": 30, "K": 10}
for k, v in widths.items():
    ws.column_dimensions[k].width = v
ws.freeze_panes = "A3"

# 汇总表
ws2 = wb.create_sheet("统计")
ws2.merge_cells("A1:C1")
ws2["A1"] = "192 条分类统计"
ws2["A1"].font = Font(bold=True, size=12, color="1F3864")
from collections import Counter
cnt = Counter(r["class"] for r in rows)
hdr2 = ["分类", "条数", "说明"]
for i, h in enumerate(hdr2, 1):
    c = ws2.cell(2, i, h); c.font = Font(bold=True, color="FFFFFF"); c.fill = BLUE; c.alignment = C; c.border = THIN
desc = {  # lint: allow-nonascii-keys — 分类标签即数据
    "WARN(需人工看)": "missing>0 且无法归因、docx 侧也读不出 → 需人工确认（非阻断）",
    "PASS(实体豁免)": "missing>0 但差异全可归因为 HTML 实体、docx 侧确认内容仍在",
    "PASS": "missing=0，内容完整",
    "FAIL": "存在裸尖括号嫌疑（本批 0 条）",
    "ERROR": "转换未完成（本批 0 条）",
}
r0 = 3
for i, (cls, n) in enumerate(sorted(cnt.items(), key=lambda x: order.get(x[0], 9)), 0):
    r = r0 + i
    ws2.cell(r, 1, cls).alignment = C
    ws2.cell(r, 2, n).alignment = C
    ws2.cell(r, 3, desc.get(cls, "")).alignment = L
    for col in range(1, 4): ws2.cell(r, col).border = THIN
ws2.cell(r0 + len(cnt), 1, "合计").font = Font(bold=True)
ws2.cell(r0 + len(cnt), 2, len(rows)).font = Font(bold=True)
ws2.column_dimensions["A"] = ws2.column_dimensions["A"]; ws2.column_dimensions["A"].width = 18
ws2.column_dimensions["B"].width = 10
ws2.column_dimensions["C"].width = 62

wb.save(OUT)
print("saved:", OUT)
print("rows:", len(rows), "|", dict(cnt))
