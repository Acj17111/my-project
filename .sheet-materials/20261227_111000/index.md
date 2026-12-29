# 素材索引（自指轮清单 Excel 版）

任务：把 `output/预览_自指轮清单_origin-main_20261227_v1.tsv` 导出为格式更友好的 Excel（`output/预览_自指轮清单_origin-main_20261227_v1.xlsx`）。

| 文件 | 来源 | 内容 | 写法说明 |
|---|---|---|---|
| `records.json` | `output/预览_自指轮清单_origin-main_20261227_v1.tsv` 全量逐行解析（由 `conv.mjs` 生成） | 307 条自指轮提交：`seq` 序号（1..307，新→旧）、`commit` 提交 sha（7 位）、`time` 提交时间 `YYYY-MM-DD HH:mm:ss`、`title` 提交标题、`files` 改的文件（逗号分隔，8 条含 2 个文件） | 原样保留，未改数值/文本；`time` 按日期时间写入单元格（`{d}` 字面量），格式 `yyyy-mm-dd hh:mm:ss` |
| `categories.json` | 由 `title` 按规则归类（`build_categories.mjs`） | 7 个提交类型，顺序即汇总表行序：入库报告（ci: 入库）246 / 补录报告（ci: 补录）55 / 新增报告（chore(ci)）2 / 报告修正 / 换版 1 / 报告补充说明 1 / 回滚（Revert）1 / 其他 1（标题为 `e572ca7` 的那条） | 标题原样仍保留在明细 E 列 |

生成脚本：`.output/预览_自指轮清单_origin-main_20261227_v1.ref/spec.mjs`（合计 = 315 个文件，来自 307 条提交；明细 F 列「改的文件数」为公式计数）。
