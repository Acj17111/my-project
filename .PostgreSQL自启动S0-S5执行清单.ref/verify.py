import openpyxl

P = r"D:\workbuddy\2026-11-13-19-31-51\PostgreSQL自启动S0-S5执行清单.xlsx"
wb = openpyxl.load_workbook(P)
print("SHEETS:", wb.sheetnames)
print("TITLE:", wb.properties.title)

ws = wb["执行清单"]
print("MAIN_DIMS:", ws.max_row, "x", ws.max_column)
print("MAIN_FILTER:", ws.auto_filter.ref)
print("MAIN_FREEZE:", ws.freeze_panes)
print("MAIN_HEADER_BOLD:", ws["A1"].font.bold, "FILL:", ws["A1"].fill.fgColor.rgb)
print("MAIN_WIDTHS:", {k: round(v.width, 1) for k, v in ws.column_dimensions.items()})
print("MAIN_DV:", [(str(dv.sqref), dv.formula1) for dv in ws.data_validations.dataValidation])
print("MAIN_CF_RANGES:", len(list(ws.conditional_formatting)))
stages = {}
for r in range(2, ws.max_row + 1):
    s = ws.cell(row=r, column=2).value
    stages[s] = stages.get(s, 0) + 1
print("STAGE_COUNTS:", stages)
print("STATUS_SET:", sorted({ws.cell(row=r, column=8).value for r in range(2, ws.max_row + 1)}))
print("WRAP_LONG_COLS:", [(c, ws[f"{c}2"].alignment.wrap_text) for c in ("E", "K", "L")])

ov = wb["阶段总览"]
print("OV_FILTER:", ov.auto_filter.ref, "OV_FREEZE:", ov.freeze_panes)
print("OV_FORMULA_C3:", ov["C2"].value)
print("OV_FORMULA_E2:", ov["E2"].value)
print("OV_FORMULA_E8:", ov["E8"].value)

wbv = openpyxl.load_workbook(P, data_only=True)
ovv = wbv["阶段总览"]
print("CACHED_COUNTS:", [ovv.cell(row=r, column=3).value for r in range(2, 9)])
print("CACHED_DONE:", [ovv.cell(row=r, column=4).value for r in range(2, 9)])
print("CACHED_RATES:", [ovv.cell(row=r, column=5).value for r in range(2, 9)])

info = wb["填写说明"]
print("INFO_DIMS:", info.max_row, "x", info.max_column)
print("OK")
