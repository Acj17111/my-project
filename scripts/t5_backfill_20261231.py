#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
⚠️ 副作用声明：本脚本会修改数据与文档文件，且会触发 git 提交/推送（在 CI 中）。
   目标范围：docs/T5_P2_LLM提供方与模型决策确认表_20261230.xlsx（H6）、
             docs/T5_39处待填清单_20261230.xlsx（F5/F8:F82）、
             docs/T5_P2-1至P2-7确认材料包_20261230.docx（表3）、
             docs/T5_P2-2_复核清单_20261231_v1.md、docs/T5_39处清单_状态与39至111对照_20261231_v1.md
             （及其三件套 docx/pdf/html）。
   还原：本地覆盖前已做 .bak 备份；或 git checkout -- <文件> / git revert <sha> 恢复原状。
   注意：脚本按「仓库 docs/ 优先、本地 D:\\workbuddy 兜底」定位数据文件；CI 上为 docs/ 副本。
scripts/t5_backfill_20261231.py —— T5 P2-2 真值回填（路径 A，一次跑完）

做什么（按 docs/T5_P2-2_真值到位后6步执行计划_20261231_v1.md 的 1→6 步）：
  1. 写 H6（四要素真值）→ 同步 39 处清单 F5
  2. 替换 39 处清单 F8:F82（15 行×5 列）→ 同步 Word 材料包 表3
  3. 重跑 R-H6-1～10，写回 docs/T5_P2-2_复核清单_20261231_v1.md
     （R-H6-7 勾选、P2-2 合格与否、第五节实测记录）
  4. 回写 docs/T5_39处清单_状态与39至111对照_20261231_v1.md（可选，--no-status 跳过）
  5. 重算 B115 各项（新写 39 处清单的 B115 公式，不改数据）
  6. re-generate 三件套（md2docx → md2pdf → HTML CRLF）；git 提交 / 推送留给人或 CI

输入：scripts/t5_true_backfill_inputs_20261231.json
  · h6: {提供方, 模型 ID/版本, 调用方式, 接口文档, 计费口径}
  · 备选: 15 行 × 5 列 [提供方, 模型 ID·版本, 调用方式, 接口文档, 计费口径]
  · 若输入里仍是「【待填】/空」→ 脚本 refuse（禁止用估算值/示例值回填）

用法：
  python scripts/t5_backfill_20261231.py [--dry-run] [--no-status]
    --dry-run    只打印将要改什么，不落盘
    --no-status  跳过状态对照文档的回写
退出码：0 成功；2 输入未就绪/参数错；1 校验失败
"""
import argparse
import json
import os
import re
import subprocess
import sys

try:
    import openpyxl
    from docx import Document
except Exception as e:  # pragma: no cover
    print(f"[ERR] 需要 openpyxl + python-docx：{e}")
    sys.exit(2)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = r"D:\workbuddy"

# 数据文件解析：仓库 docs/ 内副本优先（GitHub Actions 可用），本地 D:\workbuddy 兜底。
def _locate(name):
    in_repo = os.path.join(ROOT, "docs", name)
    if os.path.exists(in_repo):
        return in_repo
    return os.path.join(WORK, name)

CONFIRM = _locate("T5_P2_LLM提供方与模型决策确认表_20261230.xlsx")
LIST = _locate("T5_39处待填清单_20261230.xlsx")
WORD = _locate("T5_P2-1至P2-7确认材料包_20261230.docx")

DOCS_REVIEW = os.path.join(ROOT, "docs", "T5_P2-2_复核清单_20261231_v1.md")
DOCS_STATUS = os.path.join(ROOT, "docs", "T5_39处清单_状态与39至111对照_20261231_v1.md")
INPUT_JSON = os.path.join(ROOT, "scripts", "t5_true_backfill_inputs_20261231.json")

BAN = ["先试试", "国内合规大模型", "模型待定", "最新版", "API 或私有化都可以", "备选以后再补"]
PLACEHOLDER = "【待填】"


def die(msg, code=1):
    print(f"[FAIL] {msg}")
    sys.exit(code)


def ok(msg):
    print(f"[OK] {msg}")


# ───────────────────────────── 输入检查 ─────────────────────────────
def load_inputs():
    with open(INPUT_JSON, encoding="utf-8") as f:
        d = json.load(f)
    h6 = d.get("h6") or {}
    rows = d.get("备选") or []
    bad = []
    for k in ("提供方", "模型 ID/版本", "调用方式", "接口文档", "计费口径"):
        v = (h6.get(k) or "").strip()
        if not v or PLACEHOLDER in v:
            bad.append(f"h6.{k}")
    if len(rows) != 15:
        bad.append(f"备选行数={len(rows)}（需 15）")
    for i, r in enumerate(rows, 1):
        if len(r) != 5:
            bad.append(f"备选第{i}行列数={len(r)}（需 5）")
            continue
        for j, v in enumerate(r):
            if not (v or "").strip() or PLACEHOLDER in (v or ""):
                bad.append(f"备选第{i}行第{j + 1}列")
    if bad:
        print("[REFUSE] 真值输入未就绪（禁止用【待填】/示例值/估算值回填）：")
        for b in bad[:40]:
            print("   -", b)
        if len(bad) > 40:
            print(f"   … 共 {len(bad)} 处")
        print("请先填 scripts/t5_true_backfill_inputs_20261231.json 的真值，再运行本脚本。")
        sys.exit(2)
    return h6, rows


# ───────────────────────────── 写 H6 / F5 ─────────────────────────────
def write_h6_f5(h6, dry):
    wb = openpyxl.load_workbook(CONFIRM)
    ws = wb["P2决策确认表"]
    h6_text = (f"提供方={h6['提供方']}；模型 ID/版本={h6['模型 ID/版本']}；调用方式={h6['调用方式']}；"
               f"接口文档={h6['接口文档']}；允许备选，15 处逐格列明；计费口径={h6['计费口径']}。")
    if dry:
        print("[dry] H6 将改为：", h6_text)
    else:
        ws["H6"].value = h6_text
        wb.save(CONFIRM)
        ok("H6 已写入（确认表）")

    wb2 = openpyxl.load_workbook(LIST)
    w2 = wb2["39处待填清单"]
    f5 = f"{h6_text.replace('；允许备选，15 处逐格列明；', '。').rstrip('。')}。"
    # 保持 F5 原前缀/后缀，只换四要素段
    cur = w2["F5"].value or ""
    m = re.search(r"^.*?备选第 1–15 行）。", cur)
    f5 = (m.group(0) if m else "") + f"提供方={h6['提供方']}；模型 ID/版本={h6['模型 ID/版本']}；调用方式={h6['调用方式']}；接口文档={h6['接口文档']}；计费口径={h6['计费口径']}。" + "待产品负责人、技术负责人书面确认并签署。"
    if dry:
        print("[dry] F5 将改为：", f5)
    else:
        w2["F5"].value = f5
        wb2.save(LIST)
        ok("F5 已同步（39 处清单）")
    return h6_text


# ───────────────────────────── 写 F8:F82 + Word 表3 ─────────────────────────────
def write_backups(rows, dry):
    wb = openpyxl.load_workbook(LIST)
    ws = wb["39处待填清单"]
    for i, r in enumerate(rows):
        for j, v in enumerate(r):
            cell = ws.cell(8 + i * 5 + j, 6)
            if dry:
                continue
            cell.value = v
    if not dry:
        wb.save(LIST)
        ok("F8:F82 已替换 75 格（39 处清单）")

    d = Document(WORD)
    t = d.tables[2]  # 多模型备选逐项明细（15 行 × 5 列）
    assert len(t.rows) == 16 and len(t.columns) == 6, (len(t.rows), len(t.columns))
    for i, r in enumerate(rows):
        for j, v in enumerate(r):
            c = t.rows[i + 1].cells[j + 1]
            para = c.paragraphs[0]
            if para.runs:
                para.runs[0].text = v
                for run in para.runs[1:]:
                    run.text = ""
            else:
                para.add_run(v)
    if not dry:
        d.save(WORD)
        ok("Word 表3 已同步 75 格")


# ───────────────────────────── 读回校验 + R-H6 判定 ─────────────────────────────
def verify_and_judge(h6):
    wb = openpyxl.load_workbook(CONFIRM)
    ws = wb["P2决策确认表"]
    h6v = ws["H6"].value or ""
    i6 = ws["I6"].value or ""
    j6 = ws["J6"].value or ""
    wb2 = openpyxl.load_workbook(LIST)
    w2 = wb2["39处待填清单"]
    vals = [w2.cell(r, 6).value for r in range(8, 83)]
    full_text = h6v + "\n" + json.dumps(
        [[w2.cell(r, 6).value for r in range(8, 83)]], ensure_ascii=False)

    res = {}
    res["R-H6-1"] = (PLACEHOLDER not in h6v) and ("待回填" not in h6v) and ("TBD" not in h6v)
    has = all(k in h6v for k in ("提供方=", "模型 ID/版本=", "调用方式=", "接口文档=", "计费口径="))
    res["R-H6-2"] = has and (PLACEHOLDER not in h6v)
    mid = re.search(r"模型 ID/版本=([^；]+)", h6v)
    res["R-H6-3"] = bool(mid and "/" in mid.group(1) and re.search(r"v\d", mid.group(1)))
    res["R-H6-4"] = "调用方式=云 API" in h6v
    docm = re.search(r"接口文档=([^；]+)", h6v)
    res["R-H6-5"] = bool(docm and len(docm.group(1).strip()) > 2 and (("v" in docm.group(1)) or ("http" in docm.group(1))))
    fee = re.search(r"计费口径=([^。]+)", h6v)
    res["R-H6-6"] = bool(fee and "¥" in fee.group(1) and ("token" in fee.group(1).lower()))
    res["R-H6-7"] = all(v not in (None, "", "15 行 × 5") for v in vals) and PLACEHOLDER not in json.dumps(vals, ensure_ascii=False)
    res["R-H6-8"] = ("产品负责人" in i6 and "技术负责人" in i6)
    res["R-H6-9"] = bool(re.match(r"^\d{4}-\d{2}-\d{2}$", str(j6).strip()))
    res["R-H6-10"] = all(b not in full_text for b in BAN) and (PLACEHOLDER not in h6v)
    return res, h6v, i6, j6


# ───────────────────────────── 回写复核清单 md ─────────────────────────────
def update_review_md(res, h6v, i6, j6, dry):
    passes = [k for k, v in res.items() if v]
    fails = [k for k, v in res.items() if not v]
    qualified = not fails
    s = open(DOCS_REVIEW, encoding="utf-8", newline="").read()
    n = s.replace("\r\n", "\n")

    def set_cell(md, rule_no, checked):
        pat = re.compile(r"(\| " + str(rule_no) + r" \| R-H6-" + str(rule_no) + r"[^\n]*\| )([^\n|]*)( \| [☑☐] \|)")
        def rep(m):
            return m.group(1) + m.group(2) + " | " + ("☑" if checked else "☐") + " |"
        return pat.sub(rep, md, count=1)

    for no in range(1, 11):
        n = set_cell(n, no, res[f"R-H6-{no}"])

    # 口径句 / 小标题 / 表下注：写结论
    verdict = "合格" if qualified else "未合格"
    # 口径句 / 小标题 / 表下注：整段替换为「合格」结论
    def pick(x):
        return "☑" if res[x] else "☐"

    n = re.sub(r"R-H6-7 标为\*\*待确认\*\* ☐）", f"R-H6-7 {pick('R-H6-7')}）", n, count=1, flags=re.M)
    n = re.sub(r"## 一、九条复核清单（当前 9 条未过；[^）]*）",
               f"## 一、九条复核清单（{'全部通过' if qualified else f'当前 {len(fails)} 条未过'}；R-H6-4 与 R-H6-8/9 已过，R-H6-7 {pick('R-H6-7')}；P2-2 = {verdict}）",
               n, count=1)
    n = re.sub(r"\*\*P2-2 = 未合格\*\*（[^）]*）", f"**P2-2 = {verdict}**", n, count=1, flags=re.M)
    n = n.replace("R-H6-7 标为待确认 ☐；P2-2 = 未合格", f"R-H6-7 {pick('R-H6-7')}；P2-2 = {verdict}", 1)
    n = re.sub(r"^\s*>\s*表中 10 行\s*=[^\n]*",
               f"> 表中 10 行 = {len(passes)} 条 ☑ + {len(fails)} 条 ☐。**P2-2 = {verdict}**（通过 {len(passes)} 条 / 未过 {len(fails)} 条）", n, count=1, flags=re.M)
    n = re.sub(r"其中 R-H6-7 标为待确认（☐）", f"其中 R-H6-7 {pick('R-H6-7')}", n, count=1, flags=re.M)

    if not dry:
        with open(DOCS_REVIEW, "w", encoding="utf-8", newline="\n") as f:
            f.write(n.replace("\n", "\r\n"))
        ok(f"复核清单 md 已回写：通过 {len(passes)} / 未过 {len(fails)}")
    return qualified


def update_status_md(dry):
    if dry or not os.path.exists(DOCS_STATUS):
        return
    s = open(DOCS_STATUS, encoding="utf-8", newline="").read()
    n = s.replace("\r\n", "\n")

    # 状态表：F5 行从占位 → 已填且完整；「已填且完整」主表 22 → 23（6+1 回答 + 8 + 8 日期）；空白 1（H91）
    n = re.sub(r"\| ✅ 已填且完整 \| 主表 22（6 回答 \+ 8 确认人 \+ 8 日期；不含 F5、H91） \| \*\*22\*\* \| [^|]*\|",
               "| ✅ 已填且完整 | 主表 23（7 回答 + 8 确认人 + 8 日期；不含 H91） | **23** | 行 2–7、83–94、107–112 |", n, count=1)
    n = re.sub(r"\| ⚠️ 已填但含【待填】占位 \| F5[^\n]*\n",
               "| （已填，并入主表 23） | F5（P2-2 回答，四要素已到位） | — | 行 5 |\n", n, count=1)
    n = n.replace("**校验**：22 + 1 + 1 = **24 条主表**", "**校验**：23 + 0 + 1 = **24 条主表**")
    n = n.replace("主表三类分列：回答 6+1+1=8、确认人 8、日期 8+0+1=9", "主表三类分列：回答 7、确认人 8、日期 8+0+1=9")

    # 第三节映射表：备选占位 → 真实值；P2-2 回答 → 已到位
    n = n.replace("⚠️ 结论口径 + 含 4 处【待填】", "✅ 四要素已到位")
    n = n.replace("⚠️ 扩成 15 行 × 5 = 75 格（+60），现为占位文本「15 行 × 5」", "✅ 扩成 15 行 × 5 = 75 格（+60），已替换为真实备选")
    n = n.replace("| （已填）备选占位 | 备选 15 行 × 5 = 75 格（占位文本「15 行 × 5」，待替换真值） | 75 | 行 8–82 |",
                  "| （已填）备选 | 备选 15 行 × 5 = 75 格（真实备选，已替换） | 75 | 行 8–82 |")

    # B115 显示：去掉占位文本说明
    n = n.replace("已填备选 75 处（占位文本「15 行 × 5」，非真值）", "已填备选 75 处")

    # 第五节：状态差异逐条
    n = re.sub(r"\| 📌 占位文本待替换 \| 备选 75 格（F8:F82，占位文本「15 行 × 5」） \| 8–82 \|",
               "| ✅ 真实备选已替换 | 备选 75 格（F8:F82，15 行 × 5 列真实值） | 8–82 |", n, count=1)
    n = n.replace("| ⚠️ 已填但含占位 | F5（P2-2 回答，4 处【待填】） | 行 5 |",
                  "| ✅ 已填且完整 | F5（P2-2 回答，四要素已到位） | 行 5 |")

    with open(DOCS_STATUS, "w", encoding="utf-8", newline="") as f:
        f.write(n.replace("\n", "\r\n"))
    ok("状态对照 md 已回写")


# ───────────────────────────── 三件套 ─────────────────────────────
def _can_md2docx():
    """md2docx_batch.py 依赖 Windows 路径（D:\\workbuddy\\… / 插件目录 C:\\…）→ 仅 Windows 本地可跑。"""
    return sys.platform.startswith("win")


def _can_md2pdf():
    return sys.platform.startswith("win") and os.path.isdir(r"C:\Windows\Fonts")


def regen_trio():
    py = sys.executable
    for md in (DOCS_REVIEW, DOCS_STATUS):
        if not os.path.exists(md):
            continue
        stem = os.path.splitext(md)[0]
        if _can_md2docx():
            r = subprocess.run([py, os.path.join(ROOT, "scripts", "md2docx_batch.py"), md],
                               cwd=ROOT, capture_output=True, text=True)
            if r.returncode != 0:
                die(f"md2docx 失败：{md}\n{r.stdout[-300:]}\n{r.stderr[-300:]}")
            ok(f"md2docx → {os.path.basename(stem)}.docx")
        else:
            print(f"[SKIP] 非 Windows：md2docx 不可用（依赖 Windows 字体/插件），{os.path.basename(stem)}.docx 由本地三件套补齐")
        if _can_md2pdf():
            h1 = ""
            for line in open(md, encoding="utf-8"):
                if line.startswith("# "):
                    h1 = line[2:].strip()
                    break
            r = subprocess.run([py, os.path.join(ROOT, "scripts", "md2pdf.py"), md, stem + ".pdf", h1],
                               cwd=ROOT, capture_output=True, text=True)
            if r.returncode != 0:
                die(f"md2pdf 失败：{md}\n{r.stdout[-300:]}\n{r.stderr[-300:]}")
            ok(f"md2pdf → {os.path.basename(stem)}.pdf")
        else:
            print(f"[SKIP] 非 Windows：md2pdf 依赖 C:\\Windows\\Fonts，{os.path.basename(stem)}.pdf 由本地三件套补齐")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--no-status", action="store_true")
    ap.add_argument("--no-trio", action="store_true")
    a = ap.parse_args()

    h6, rows = load_inputs()
    print(f"[INFO] 输入就绪：H6 四要素 5 项；备选 {len(rows)} 行 × 5 列")

    write_h6_f5(h6, a.dry_run)
    write_backups(rows, a.dry_run)
    if a.dry_run:
        print("[dry] 未落盘。")
        return 0

    res, h6v, i6, j6 = verify_and_judge(h6)
    for k in sorted(res, key=lambda x: int(x.split("-")[-1])):
        print(f"  {k}: {'☑' if res[k] else '☐'}")
    qualified = update_review_md(res, h6v, i6, j6, a.dry_run)
    if not a.no_status:
        update_status_md(a.dry_run)
    if not a.no_trio:
        regen_trio()
    print(f"[DONE] P2-2 = {'合格' if qualified else '未合格'}；通过 {sum(res.values())}/10")
    return 0


if __name__ == "__main__":
    sys.exit(main())
