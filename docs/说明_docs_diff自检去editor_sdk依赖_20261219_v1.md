# 说明 · docs-diff 自检去 editor_sdk 依赖（diff 13134c5→1519f83）

| 项 | 内容 |
|---|---|
| 变更编号 | CHG-20261219-01 |
| 提交 | `9602227`、`be421d2`（diff 本体基线取 `1519f83`；已推送 `origin/main`） |
| 日期 | 2026-12-19 |
| 变更类型 | **测试脚本改造**（不改被测检查器判据、不改业务代码、不改 API） |
| 涉及文件 | 仅 `scripts/test_changed_docs_content.py` 一个文件（+152 / −33） |
| diff 产物 | `output/diff_oldSTUB_vs_HEAD_20261219.txt`（325 行 / 21,894 字节，CRLF）；使用说明同目录 `README.txt`（均已入库 `fac6962`） |
| 验证状态 | 44 夹具 / 126 断言 / 5 层全 PASS；`editor_sdk_port=1`（不可达）下全套自检 15/15 PASS；verify_all 24 项 PASS；pre-push 7/7 通过 |
| 向后兼容 | ✅ 完全兼容（测试脚本内部实现） |
| 需重启服务 | ❌ 不需要 |
| 三件套状态 | md ✅；pdf ✅（`md2pdf.py`）；docx ✅（**离线兜底** `md2docx_fallback_20261219.py`，不依赖 editor_sdk；editor_sdk 卡死期间 `md2docx_batch.py` 转换失败：`get_pool_status 超时`，故走兜底；`--dry` 门禁 PASS） |

---

## 一、一句话结论

把 docs-diff 自检脚本里「慢例走真实转换、进而依赖 editor_sdk」改成「慢例走桩转换器」，**自检判定语义、输出、退出码全部不变**，只是不再依赖 editor_sdk（此前偶发卡死 → 自检 BLOCK/ERROR 的根因）。

---

## 二、改动前后对比（看懂这 5 条就够）

| 维度 | 改前（`13134c5`） | 改后（`1519f83`） |
|---|---|---|
| 慢例驱动方式 | 真转换器 `md2docx_batch.py` → `convert_doc.py` → editor_sdk | 桩转换器 `SLOW_STUB_SOURCE` / `make_slow_stub()` |
| 慢例耗时 | 约 3 秒/份（5 条 ≈ 15 秒） | 毫秒级（全套自检 1m31s～1m35s，原 ~6min） |
| `editor_sdk` 不可达时 | 自检 BLOCK / ERROR（exit 2） | 正常 PASS（桩不碰 editor_sdk） |
| 慢例覆盖 | 5 条：PASS / FAIL / FAIL / WARN / PASS（实体豁免） | **同 5 条、同期望**（期望值未改） |
| 断言数量 | 44 夹具 / 125 断言 | 44 夹具 / **126 断言**（+1：L1 新增 AST 断言） |
| L1 门禁 | 要求 `md2docx_batch.py` 文件存在 | 只要求 `make_slow_stub` 可调用；**并新增 AST 断言**锁住「桩源码不得引用真转换器/editor_sdk」 |

**要点**：被测检查器 `check_changed_docs_content.py` 一行未改（diff 里没有它）；改的只有自检脚本 `test_changed_docs_content.py`。

---

## 三、diff 里 18 个 hunk 分成 5 组

| 组 | hunk 数 | 内容 |
|---|---|---|
| A 文件头说明/注释 | 8 个（L6/L37/L51/L69/L95/L111/L333 + L145 常量注释） | 「真实转换」→「桩转换器」；断言类 18→19 条；慢例 3→5 条；退出码说明；CONVERTER 注释改为「仅默认值/反向验证用」 |
| B 新增慢例桩 | 1 个（L381 +91） | `SLOW_STUB_SOURCE`（约 85 行） + `make_slow_stub()`；按 md 内容分发 5 种输出：`<url>`→缺失1/假标签；`<对应 cmd>`→缺失1（汉字尖括号）；`<br>`→缺失1 但 suspect=False（WARN）；`& $gh auth status`→缺失1 + `[C-1]` + 实体化 docx（实体豁免）；否则缺失 0 |
| C L1 门禁 | 1 个（L494 +26/−10） | 去掉「转换器文件存在」；改为「慢例桩可生成」；新增 AST 断言：收集 Name/Attribute/alias 标识符，不得含 `md2docx_batch` / `editor_sdk` / `convert_doc`（注释/docstring 提及不算） |
| D 慢例与确定性 | 5 个（L1032/L1135/L1175/L1203/L1264/L1275） | `layer2_slow_probes` / `layer4_conversion_determinism` 里 `mod.CONVERTER = 桩`；标题/注释同步；实体豁免慢例说明改为「仍经 check_one 的 docx 侧确认路径」 |
| E 夹具计数注释 | 1 个（L1387） | 断言类 18 → 19（夹具总数 = 19 + 词表 5 + 慢例 5 + 场景型 15 = 44） |

---

## 四、对测试的影响与需要复验的点

### 4.1 不受影响（无需回归）

| 对象 | 原因 |
|---|---|
| `check_changed_docs_content.py`（`check:docs-diff`） | 一行未改，判据/输出/退出码不变 |
| 5 条慢例的期望 | 夹具 `tests/fixtures/docs_content_probes.json` 未改，期望值逐条相同 |
| 其他自检（14 个） | 只改了本自检；`run_all_selftests` 仅把 `check_editor_sdk.mjs` 归入 `ONLINE_ONLY`（`1998272`，另一笔） |
| 业务代码 / API / 前端 | 未触碰 |

### 4.2 建议复验的 6 条（可直接执行的命令）

| # | 复验项 | 命令 | 期望 |
|---|---|---|---|
| 1 | docs-diff 自检全绿 | `python scripts/test_changed_docs_content.py` | `PASS 44 个夹具 / 126 条断言 / 5 层`，exit 0 |
| 2 | 断依赖实证（editor_sdk 不可达仍过） | `editor_sdk_port=1 EDITOR_SDK_PORT=1 node scripts/run_all_selftests_20261211.mjs` | 15/15 PASS（约 1m35s） |
| 3 | 全套自检（正常环境） | `node scripts/run_all_selftests_20261211.mjs` | 15/15 PASS（约 1m31s） |
| 4 | 综合体检 | `node scripts/verify_all_20261207.mjs --skip-tests` | 24 项 PASS |
| 5 | 行尾约定 | `node scripts/check_eol_convention.mjs` | 全部符合 `.gitattributes` |
| 6 | 单元测试 | `npm test` | 1309 项（1308 pass / 1 skip） |

### 4.3 反向验证（证明断言真的在起作用）

- 把桩的 `missing 0` 改成 `1` → 自检变红（exit 1），证明慢例断言有效；
- 在桩源码里加 `_ = md2docx_batch` → 自检 exit 1 且点名该标识符，证明「不依赖 editor_sdk」的 AST 断言有效；
- 两处验证后均已还原。

### 4.4 已知的 fail 情况（不是回归）

- `L2-d` 仍会 import 真转换器读 `EXCLUDE` 常量做一致性比对（`load_module(CONVERTER)`）——这是**静态读常量**，不调用转换、不碰 editor_sdk；若真转换器文件缺失，该项 block。这属于既有行为（改前即如此），不在本次改动范围。

---

## 五、diff 怎么用

- 产物：`output/diff_oldSTUB_vs_HEAD_20261219.txt`（全文即 patch，325 行 / 18 hunk / +152 −33，CRLF）
- 使用说明：`output/diff_oldSTUB_vs_HEAD_20261219.README.txt`
- 关键提醒（来自 README）：
  - 在**当前 HEAD（`1519f83`）**上正向 `git apply` 会失败 → 正常（改动已合入 HEAD）；
  - 反向校验：`git apply --check --reverse --ignore-whitespace output/diff_oldSTUB_vs_HEAD_20261219.txt` 返回 0；
  - 正向要验：先 `git worktree add <临时目录> 13134c5`，再 `cd <临时目录> && git apply --ignore-whitespace <file>`；
  - **CRLF 化后必须加 `--ignore-whitespace`**（否则检查失败）。

---

## 六、风险与遗留

| 风险 | 说明 | 处理 |
|---|---|---|
| 慢例不再走真转换 | 真转换链路（md2docx_batch / editor_sdk）在自检里不再被覆盖 | 自检定位是「检查器判据」回归，真转换有独立入口与 `md_watch --all` 覆盖；且 L2-d 仍静态比对转换器 EXCLUDE |
| 桩与真转换器行为漂移 | 桩按 md 内容硬编码 5 种输出 | 桩只服务 5 条固定夹具；若夹具新增/改动，需同步桩分支与期望 |
| 未来有人把慢例改回真转换 | 无人察觉 | 已加 AST 断言锁死（标识符不得出现 md2docx_batch / editor_sdk / convert_doc） |
| editor_sdk 自身抖动 | 本仓库环境问题，未修（用户明确暂不处理） | 已归入 `ONLINE_ONLY`（`1998272`）；自检已不依赖它 |

---

## 七、提交与产物清单

| 项 | 值 |
|---|---|
| 基线（旧 STUB_SOURCE） | `13134c5`（`docs(test): docstring 里 entity_diff_only 纯函数断言数改为 14 条`） |
| 去依赖改动 | `9602227`（`test(selftest): docs-diff 自检改为桩转换器驱动 —— 不再依赖 editor_sdk`） |
| 注释修正 + AST 断言 | `be421d2`（`fix(selftest): 修正慢例桩路径注释 + 固化「不依赖 editor_sdk」AST 断言`） |
| diff 导出时的 HEAD | `1519f83` |
| diff 本体 + README 入库 | `fac6962`（`docs(output): 入库 diff 本体（CRLF）+ README 补 --ignore-whitespace 说明`） |
| 当前 HEAD | `b029d88`（记忆记录，不含代码改动） |
| 实测自检输出 | `PASS 44 个夹具 / 126 条断言 / 5 层（L0 语法 · L1 门禁 · L2 逐夹具 · L3 汇总 · L4 确定性）` |

---

> 状态：**已完成**　·　提交 `9602227` + `be421d2`　·　验证：自检 44/126 PASS、editor_sdk_port=1 下 15/15 PASS、verify_all 24 项 PASS、pre-push 7/7
