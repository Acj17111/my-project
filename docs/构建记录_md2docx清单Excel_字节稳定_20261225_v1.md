# 构建记录 · md2docx html 清单 Excel 时间戳固定与字节稳定（2026-12-25）

| 项 | 内容 |
|---|---|
| 日期 | 2026-12-25 20:57 ~ 21:31（GMT+8） |
| 对象 | `scripts/export_md2docx_html_excel_20261225.py`、`docs/md2docx_html清单_20261225_v1.xlsx` |
| 提交 | `10402c4`（首次构建）→ `f0995a3`（内容哈希）→ `09af266`（固定时间戳）→ `16581ad`（改用首次构建时间）→ `14638de`（ci 补录） |
| 结论 | ✅ **已达成**：同一份内容重复运行输出字节完全一致；`FIXED_TS/FIXED_ISO` 已改用首次构建时间；手动复跑输出 `unchanged`，文件未重写 |

---

## 一、为什么做这件事

导出脚本每次重跑都会重写 xlsx，即使 237 行数据一个字节都没变，也产生一次 `git diff`（「内容一致、仅重打包」的伪 diff）。目标是：

1. 内容没变 → 不重写文件、不产生提交；
2. 真的重写时，文件元数据也不带「本次运行时刻」，而是**首次构建时间**；
3. 每次手动跑一遍即可判定 `unchanged` 还是 `saved`。

## 二、根因（实测）

openpyxl 保存 xlsx 时有三个地方写入「当前时刻」：

| # | 位置 | 表现 |
|---|---|---|
| ① | `docProps/core.xml` 的 `<dcterms:modified>` | `save_workbook` 强制设为 `datetime.now()` |
| ② | `docProps/core.xml` 的 `<dcterms:created>` | `DocumentProperties.created` 默认也是 `now()` |
| ③ | zip 各条目的 `date_time` | `zipfile.writestr` 默认用保存那一刻的本地时间 |

因此「先算内容哈希、再决定是否写盘」在 ① 未处理前仍会误判：内容没变但 core.xml 变了。

## 三、修复步骤（三次提交，逐层收敛）

### 3.1 第一步 `f0995a3`：写入前比对内容哈希

新增 `_content_hash(path)`：解压全部条目，**跳过 `docProps/core.xml`**，只按「条目名 + 内容字节」算 SHA-1；与内存中重新打包的结果比较，一致就打印 `unchanged` 并返回，不写盘。

### 3.2 第二步 `09af266`：固定 core.xml 与 zip 时间戳（根治）

不再靠「跳过」规避，而是让输出本身稳定：`wb.save()` 只写到内存 `BytesIO`，随后 `_rebuild_stable_zips()` 重打包：

- `docProps/core.xml` 的 `created` / `modified` 用正则替换成固定 ISO 串 `FIXED_ISO`；
- 每个 zip 条目用 `zipfile.ZipInfo(n, date_time=FIXED_TS)` 写入；
- 之后直接做**字节比对** `new_bytes == 旧文件`，一致即 `unchanged`。

此版先把 `FIXED_TS = (2026,1,1,0,0,0)`、`FIXED_ISO = '2026-01-01T00:00:00Z'` 当一次性基准。

### 3.3 第三步 `16581ad`：改用「首次构建时间」

一次性基准不够准确，改为这份清单**首次生成那一刻**（提交 `10402c4`，本地 `2026-12-25 20:57:18 +0800` = UTC `12:57:18Z`）：

```python
FIXED_TS  = (2026, 12, 25, 20, 57, 18)   # zip 条目 date_time（本地时间）
FIXED_ISO = '2026-12-25T12:57:18Z'        # core.xml 的 created/modified（UTC ISO）
```

两者表示同一时刻（本地时间 vs UTC），xlsx 同步重出（36093 → 36097 B）。

## 四、验证

### 4.1 连续运行两次

| 次序 | 输出 | 说明 |
|---|---|---|
| 首次 | `saved: ... (237 行，37 个类型)` | 重出写入（36097 B） |
| 再次 | `unchanged: ... — 字节一致，未重写` | 字节完全相同，未写盘 |

### 4.2 手动复跑（21:29 第三次）

```
$ python scripts/export_md2docx_html_excel_20261225.py
unchanged: D:\workbuddy\2026-11-13-19-31-51\docs\md2docx_html清单_20261225_v1.xlsx  (237 行，37 个类型) — 字节一致，未重写
```

### 4.3 产物内容核对

- 大小 36097 B，sha256 前 16 位 `9dfc0c28ddde6cb2`，10 个 zip 条目，`testzip()` 返回 `None`（CRC 全部通过）；
- `core.xml`：`dcterms:created` 与 `dcterms:modified` 均为 `2026-12-25T12:57:18Z`；
- 所有 zip 条目 `date_time` 集合 = `{(2026, 12, 25, 20, 57, 18)}`；
- 两个工作表：`总览`（240 行 × 9 列，A2 冻结）、`按类型分列`（45 行 × 37 列，A2 冻结）；前几行为 `00_交付文档总目录…`、`30个项目组清单…` 等，与 237 个 html 一致。

### 4.4 门禁与落库

- 推送后门禁 `gate_all` 6/6 全过（补录合规 141 条 / 0 有问题）；
- `HEAD == origin/main == 14638de`，工作区干净；每次推送后均生成 `output/post_push/ci-<sha>.json` 并入库。

## 五、以后怎么用

```bash
cd /d/workbuddy/2026-11-13-19-31-51
python scripts/export_md2docx_html_excel_20261225.py
```

- 输出 `unchanged` → 字节一致，未重写，**无需提交**；
- 输出 `saved` → 内容确实变化，按正常流程 `git add` 该 xlsx（如同时改了脚本一并加）→ `git commit` → `git push`，推送后照常跑 `ci_post_push_check` 与 `ci_report_loop` 补录报告。

## 六、注意事项

- 固定值是写死在导出脚本里的常量，只对这份清单生效；**新建别的 xlsx 清单**要在各自脚本里另行固定首次构建时间，不会自动沿用。
- `md2docx_batch.py` 的 docx 产物另有一套兼容/固定逻辑（C5/C7 后处理等），与本事无关，互不影响。
- `output/` 被 `.gitignore` 忽略；补录产物 `output/post_push/ci-*.json` 用 `git add -f` 入库。
- `core.xml` 时间永远是首次构建时间 `2026-12-25T12:57:18Z`，不会随提交时间变化，这是预期行为。
