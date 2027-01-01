# T-PDF-COVER-NONKEY 测试与结论报告

| 项 | 内容 |
|---|---|
| 日期 / 任务 | 2027-01-01 · T-PDF-COVER-NONKEY-20270101（md2pdf 封面区显示非键值段，独立任务） |
| 提交 | `1235181` → CI `6e34e41`；日志 `240d01f` → CI `3f0055e`；`HEAD = origin/main`，工作区干净 |
| 范围 | 仅 `scripts/md2pdf.py` + 新测试 + 3 份 PDF 重生成；`md2docx_batch.py` 一行未动（指纹 `879fcd…` 自证）；`S['quote']` / `flush_quote()` 未改 |

**结论：通过。** 两处修复已落地（`_extract_front` 入参不过滤空项、`in_front` 循环头统一判定）；**测试 5/5 + 8/8 全绿**；截图 5 份文档的封面生成结果与实测逐行一致（3 有 / 2 无）→ 无遗留问题，无需再改。

## 截图 5 份文档实测对照

| 文档 | 截图 | 实测 |
|---|---|---|
| `phase1_product_20261205_v1.md`（h1 后紧跟引用块） | ✅ 有（cover_note） | cover=True ✅ |
| `三档判定模式_可复用指南_20261207_v1.md` | ✅ 有 | cover=True ✅ |
| `预算窗口设计_预审结论_20261205_v1.md` | ✅ 有 | cover=True ✅ |
| `AI预算员_P2P3问题清单_20261210.md`（h1 后是表格） | ❌ 无（不误加） | cover=False ✅ |
| `5条未决文档清单_20261222_v1.md` | ❌ 无（不误加） | cover=False ✅ |

## 测试执行

| 测试文件 | 通过 | 覆盖 |
|---|---|---|
| `tests/test_md2pdf_cover_note_20270101.mjs` | **5/5** | A 封面区出现 / B quote 仍在不重复 / C 键值只进 cover_meta / D md2docx quote 指纹未变 / E 正文引用块不被误当元信息 |
| `tests/test_md2docx_front_meta_20270101.mjs` | **8/8** | 既有 A–E 回归（含 E 互不干扰、H 指纹锁定） |

反向验证：关掉封面区 → A/B/C 红；模拟「把 quote 搬走」→ B 红；恢复后 5/5 绿。

## 3 份 PDF 现状

| PDF | 页数 | 封面 p1 | 内容 |
|---|---|---|---|
| `phase1_product_20261205_v1.pdf` | 25 | ✅ | 现状提示 2 次（p1 封面 cover_note + p2 正文 quote） |
| `三档判定模式_可复用指南_20261207_v1.pdf` | 7 | ✅ | 封面 cover_note + 正文 quote |
| `预算窗口设计_预审结论_20261205_v1.pdf` | 4 | ✅ | 封面 cover_note + 正文 quote |

## 两处修复要点（`1235181` 已含）

1. **`_extract_front` 入参不过滤空项**：`' '.join(x.strip() for x in quote_buf)` → `>` 空行 join 后成双空格，`\s{2,}` 才能切出 part（实测 `phase1_product` 头部：过滤空项 parts=1 错 / 不过滤 parts=2 对）。
2. **`in_front` 循环头统一判定**：非 `>` / 非 `# ` / 非反引号行 → `in_front = False`；两处 `_extract_front` 调用都加 `in_front and not front_done`。

