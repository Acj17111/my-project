import openpyxl

P = r"D:\workbuddy\2026-11-13-19-31-51\PostgreSQL自启动S0-S5任务分组汇总表.xlsx"
wb = openpyxl.load_workbook(P)
print("SHEETS:", wb.sheetnames)
print("TITLE:", wb.properties.title)

ws = wb["任务分组清单"]
print("MAIN_DIMS:", ws.max_row, "x", ws.max_column)
print("MAIN_HEADERS:", [ws.cell(row=1, column=c).value for c in range(1, 13)])
print("MAIN_FILTER:", ws.auto_filter.ref, "FREEZE:", ws.freeze_panes)
print("MAIN_HEADER_BOLD:", ws["A1"].font.bold, "FILL:", ws["A1"].fill.fgColor.rgb)
print("MAIN_WIDTHS:", {k: round(v.width, 1) for k, v in ws.column_dimensions.items()})
print("MAIN_DV:", [(str(dv.sqref), dv.formula1) for dv in ws.data_validations.dataValidation])
print("MAIN_CF_RULES:", sum(len(x) for _, x in [(i, r) for i, r in enumerate(ws.conditional_formatting)]) if False else len(list(ws.conditional_formatting)))
print("MAIN_WRAP:", [(c, ws[f"{c}2"].alignment.wrap_text) for c in ("E", "K", "L")])

stages = [ws.cell(row=r, column=2).value for r in range(2, 29)]
print("STAGE_ORDER_OK:", stages == sorted(stages))
from collections import Counter
print("STAGE_COUNTS:", dict(Counter(stages)))
print("STATUS_SET:", sorted({ws.cell(row=r, column=8).value for r in range(2, 29)}))
print("TIME_SET:", sorted({ws.cell(row=r, column=7).value for r in range(2, 29)}))
print("NOTE_FILLED:", all(ws.cell(row=r, column=5).value for r in range(2, 29)))
print("CMD_FILLED:", all(ws.cell(row=r, column=11).value for r in range(2, 29)))
print("SAMPLE_NOTE_E2:", ws["E2"].value[:40])
print("SAMPLE_CMD_K2:", ws["K2"].value[:60])

sm = wb["阶段汇总"]
print("SM_FILTER:", sm.auto_filter.ref, "FREEZE:", sm.freeze_panes)
print("SM_HEADERS:", [sm.cell(row=1, column=c).value for c in range(1, 13)])
print("SM_C2:", sm["C2"].value)
print("SM_H2:", sm["H2"].value)
print("SM_H8:", sm["H8"].value)

wbv = openpyxl.load_workbook(P, data_only=True)
sv = wbv["阶段汇总"]
print("CACHED_TASKS:", [sv.cell(row=r, column=3).value for r in range(2, 9)])
print("CACHED_NOTSTARTED:", [sv.cell(row=r, column=4).value for r in range(2, 9)])
print("CACHED_DONE:", [sv.cell(row=r, column=6).value for r in range(2, 9)])
print("CACHED_RATES:", [sv.cell(row=r, column=8).value for r in range(2, 9)])

info = wb["填写说明"]
print("INFO_DIMS:", info.max_row, "x", info.max_column)
print("OK")
