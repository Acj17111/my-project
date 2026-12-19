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

## 八、watch 恢复后的完整流程（editor_sdk 恢复 → 触发 → 状态确认 → 功能恢复）

> 本节只描述**后台循环** `scripts/watch_md2docx_20261219.mjs` 在 editor_sdk 真正恢复后的行为，
> 不涉及自检脚本本身。所有步骤、字段、日志均以该脚本当前实现为准。

### 8.1 背景与前提

- watch 进程：`node scripts/watch_md2docx_20261219.mjs`，30s 一轮，PID 写在 `logs/md2docx-watch.pid`。
- 当前快照：PID 10980 / 第 597–612 轮 / `consecutiveSuccess=0` / `totalFail≈596`，
  说明 editor_sdk 卡死期间每轮都在「探针失败」上结束。
- **判据**：watch 只信 `md2docx_batch.py` 的输出（`成功转换 1 个`）与产物大小，
  不等价于「editor_sdk 探针通了」。editor_sdk 卡死时该判据始终失败，
  所以 watch **不会**与离线兜底（`md2docx_fallback_20261219.py`）冲突。
- docx 兜底产物已落盘（13899 字节 / 覆盖率 116%），watch 若之后成功重转会**覆盖**它，
  属预期行为（见 8.6）。

### 8.2 时间线：从恢复触发到功能恢复

| 阶段 | 触发 | 系统动作 | 状态变化 | 日志 / 产物 |
|---|---|---|---|---|
| ① 恢复触发 | 任意一轮探针 `checkEditorSdk()` 返回 ok（端口 39099，tools/list 200 + get_pool_status 200 且 <1s） | 进入本轮 `oneRound`：探针通过 → 继续跑 ② | `consecutiveSuccess` 0 → 1；`totalSuccess` +1 | `md2docx-watch.jsonl` 该轮 `ok:true`、`probeMs` 为真实耗时 |
| ② 第 2 轮确认 | 30s 后下一轮探针仍 ok 且转换成功 | `rec.ok && consecutiveSuccess>=2 && alertedForRound===null` 成立 → 调 `triggerRemind(round, probeMs, docxSize)` | `consecutiveSuccess` 1 → 2；`totalSuccess` +1 | `[REMIND] ...` 控制台一行；`state.alert` 对象写入；`alertedForRound = 本轮 round`；`lastRemindedDedupKey = "<round>|<docx>"` |
| ③ 补 docx（正式链路） | 同 ② | `runConvert(mdAbs, { keepDocx:true })` → `md2docx_batch.py` 走 `convert_doc.py` → editor_sdk 真转换，「成功转换 1 个」才 ok | 触发轮产物**不删**（keepDocx=true）；非触发轮才删产物 | `docs/说明_docs_diff自检去editor_sdk依赖_20261219_v1.docx` 被**覆盖**为新内容（mtime/size 变） |
| ④ 加提醒段落 | 同 ② | `appendReminderToDocx` 往 `word/document.xml` 末尾追加 `<w:p>`，锚 `md2docx-watch-reminder` 幂等标记 | docx 内容含一行 `[提醒] 时间…连续 N 次成功…探针 ms…字节` | 该段只在 docx 里，不进 md；重复触发会被幂等标记挡住 |
| ⑤ 更新 md 状态行 | 同 ② | `updateMdStatusRow`：把首表 `docx ⏳ 待补…` 改成 `docx ✅（已补 · 时间 · 连续 N 次成功）` | md 首表第 14 行状态翻转 | 已改过（无 ⏳）则 `mdChanged=false`，不重复改 |
| ⑥ 重生成 pdf | 同 ② | `runPdf` → `md2pdf.py`；判据为「**本次新生成**」（拍 mtime/size 前后对比） | `state.alert.pdfOk` 记录成败，失败写 `pdfError` | pdf mtime 变新；与 md 同源 |
| ⑦ 落盘与打印 | 同 ② | 先 `writeState`（.tmp → rename 原子写）再 `console.log('[REMIND]')` | `state.updatedAt` 刷新；`state.lastRound.fired=true` | 顺序保证：即便打印抛错，已提醒标记已持久化，同轮不会二次触发 |
| ⑧ 后续轮次 | 下一轮起 | `docxAlreadyDelivered()` 为 true → 普通成功轮 `keepDocx=true`，**不再删 docx** | `consecutiveSuccess` 继续 +1，但 `alertedForRound` 非 null → 不再触发 | 维持「连续 N 轮成功但只提醒一次」的语义 |

### 8.3 恢复确认清单（按顺序核对，可据此排查）

| # | 看什么 | 期望 | 没看到怎么办 |
|---|---|---|---|
| 1 | `node scripts/watch_md2docx_20261219.mjs --status` | `round` 在涨、`consecutiveSuccess` 能到 2 | `consecutiveSuccess` 一直 0 → 探针仍失败，先看 `lastRound.reason` |
| 2 | `logs/md2docx-watch.jsonl` 最近几行 | 出现连续两行 `ok:true` 且 `probeMs` 为真实值（几十 ms 量级） | 只有一行 ok 又回 false → **抖动窗口**，计数会被清零（见 8.4） |
| 3 | 控制台 / out.log | 出现 `[REMIND] [提醒] …` 一行 | 没出现：看 `state.alertedForRound` 是否已有值（已有=本段已提醒过） |
| 4 | `state.alert` | 内含 `ts/local/round/consecutive/probeMs/docxSize/sentence/mdChanged/pdfOk/pdfError` | `pdfOk=false` → 看 `pdfError`；docx 已补但 pdf 未补的窗口 |
| 5 | `docs/…v1.md` 首表 | `三件套状态` 行：`docx ✅（已补 · 时间 · 连续 N 次成功）` | 仍是 ⏳ → `mdChanged=false`（可能已是 ✅）或更新 md 抛错，看 stderr |
| 6 | `docs/…v1.docx` | mtime 变新、体积变化、正文含 `[提醒]` 段 | 仍是兜底产物（mtime=17:19）→ 正式链路重转失败，看控制台「提醒前重转 docx 失败」 |
| 7 | `docs/…v1.pdf` | mtime 变新 | 同上，看 `state.alert.pdfError` |
| 8 | `node scripts/verify_all_20261207.mjs --skip-tests` | 24 项 PASS（文档三件套 176×3 齐全） | 若 FAIL 先看 fail 项名，再回到 1–7 定位 |

### 8.4 异常处理（恢复过程中的失败路径）

| 异常 | 在哪一步 | 系统如何处理 | 对状态的影响 | 注意 |
|---|---|---|---|---|
| 探针偶发成功又失败（抖动） | ① | 该轮 `rec.ok=false` → `consecutiveSuccess=0`，**并清空 `alertedForRound`** | 计数归零、本段提醒标记清空；恢复后需**重新连续 2 轮**才可再触发 | 这正是「连续 2 轮」的意义：单次成功不算恢复 |
| 探针通过但转换失败 | ② | `rec.ok=false`（`convert_doc` 失败/旧 docx 残留）→ 同「抖动」处理，计数清零 | 不触发提醒、不补 docx | 说明 editor_sdk 还没真恢复（阈值效应） |
| `triggerRemind` 内部抛错 | ② | 主循环 `try/catch` 包住，记 `[md2docx-watch] 提醒处理异常`；该轮 `row.fired=false` | 计数已 +1，但不写 alert | 下一轮 `alertedForRound` 仍 null 且 consecutive≥2 → 会**再次**尝试触发 |
| 重转 docx 失败（触发轮） | ③ | `try/catch` + `if (!c.ok) console.error('提醒前重转 docx 失败')` | 不删已有 docx；提醒流程继续 | 若 docx 是兜底产物，此时**不会被覆盖**——以控制台这一行为准 |
| 追加提醒段落失败 | ④ | `catch` 记 `追加 docx 提醒失败`；流程继续 | docx 不含 `[提醒]` 段 | 提醒的 `sentence` 仍写进 `state.alert.sentence`，可事后补 |
| 更新 md 失败 | ⑤ | `catch` 记 `更新 md 失败`；`mdChanged=false` | md 首表保持原样 | 手工改首表行即可对齐 |
| pdf 重生成失败 / 判为「非本次新生成」 | ⑥ | `state.alert.pdfOk=false`、`pdfError` 记原因；打日志 | 不影响 docx 与提醒判定 | 判据要求「本次新生成」，与 md2docx f03f326 同口径 |
| 写 state 失败 | ⑦ | `catch` 记 `写 state 失败`；继续打印 | 内存里已提醒，磁盘可能未落 | 先落盘再打印本就为防这一路，写失败属磁盘/权限问题 |
| 整轮任意步骤抛错 | 每轮外层 | `try/catch` 包整轮 → 记 `[md2docx-watch] 本轮异常（不退出，30s 后重试）`；`consecutiveSuccess=0` | 不中断循环 | 进程保持运行 |
| 未捕获异常 / 未处理 rejection | 进程级 | `uncaughtException` / `unhandledRejection` 钩子记日志，**不退出** | 继续下一轮 | 只在日志可见，不改变计数逻辑 |
| 已有另一实例在跑 | 启动时 | 读 PID 文件发现存活且 ≠ 自己 → `exit 2` | 本次不启动 | PID 单例保护 |

### 8.5 状态字段变化一览

| 字段 | 初始（卡死期） | 恢复第 1 轮 | 恢复第 2 轮（触发） | 之后每轮 |
|---|---|---|---|---|
| `round` | 612 | 613 | 614 | 递增 |
| `consecutiveSuccess` | 0 | 1 | 2 | 继续 +1 |
| `totalSuccess` | 16 | 17 | 18 | 递增 |
| `totalFail` | 596 | 596 | 596 | 不变（失败才 +1） |
| `alertedForRound` | `null` | `null` | **= 614** | 保持不变（非 null） |
| `lastRemindedDedupKey` | `null` | `null` | `"614|说明_…v1.docx"` | 不变 |
| `alert` | `null` | `null` | 含 `sentence/mdChanged/pdfOk/pdfError` 的对象 | 不变 |
| `lastRound.fired` | `false` | `false` | **`true`** | `false`（不再触发） |

> 说明：失败时 `alertedForRound` 会被清回 `null`（见 8.4 第一行），
> 所以「恢复 → 又挂 → 再恢复」会出现**第二次**提醒，这是设计内的（每段连续成功各提醒一次）。

### 8.6 注意事项

1. **兜底产物会被覆盖**：`docs/…v1.docx` 现为离线兜底生成（13899 字节，17:19）。
   editor_sdk 恢复后 watch 触发时 `runConvert(..., keepDocx:true)` 会用正式链路重转并**覆盖**，
   内容是同一份 md、版式换成 `convert_doc` 的产物，属预期。
2. **watch 不判「editor_sdk 可用」只判「转换成功」**：探针通了但 `md2docx_batch.py` 仍失败
   （如 editor_sdk 半恢复：list 200 但 call 超时）时，该轮仍记失败、计数清零——不会误报恢复。
3. **提醒只写 docx，不写 md**：`[提醒]` 段只在 docx 的 `word/document.xml`；md 只有首表状态行改动。
   若之后有人把 md 重新转 docx，提醒段会随 docx 重生成而消失（正常，提醒是一次性的）。
4. **同一段连续成功只触发一次**：判据是 `alertedForRound === null`，不是 `!== round`
   （旧写法曾导致连续成功每轮重复触发，已修，见 commit `a5f3d40`）。
5. **watch 不负责兜底**：离线兜底是手工/一次性动作，watch 不会调用 `md2docx_fallback_20261219.py`。
6. **进程随重启退出**：WorkBuddy 主进程重启会带走 watch（实测过），重启后需重新拉起
   `node scripts/watch_md2docx_20261219.mjs`（默认 30s 轮询、目标为本文档）。

### 8.7 一次完整恢复的标准序列（示意）

```
17:40:10 第 613 轮  探针 ok（12ms）  转换 ok（成功转换 1 个）  → consecutiveSuccess=1  [✓ 成功（连续 1）]
17:40:40 第 614 轮  探针 ok（11ms）  转换 ok（成功转换 1 个）  → consecutiveSuccess=2
          → 触发提醒：md 首表 ✅ / docx 重转覆盖 / 追加 [提醒] 段 / pdf 重生成
          → [REMIND] [提醒] 2026-12-19 17:40:40：editor_sdk 已恢复，docx 已补生成（连续 2 次成功 · 探针 11ms · xx 字节）
          → state.alertedForRound=614，fired=true
17:41:10 第 615 轮  探针 ok  转换 ok  → consecutiveSuccess=3，alertedForRound 非 null → fired=false（不重复提醒）
```

---

## 九、提交与产物清单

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
