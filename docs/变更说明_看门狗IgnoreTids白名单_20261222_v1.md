# 变更说明 · 看门狗 `-IgnoreTids` 白名单（提交 `de84916`）

| 项 | 内容 |
|---|---|
| 变更日期 | 2026-12-22（22:0x 改代码 → 22:33 提交并推送） |
| 提交 | `de84916` · `feat(guard): 加 -IgnoreTids 白名单，命中线程从主判据剔除并记 ignoredTids；文档补 2.5 用法` |
| 推送 | `b2f73b1..de84916  main -> main`（origin/main 已同步） |
| 变更类型 | **功能新增**（看门狗加 -IgnoreTids 白名单）＋ 文档同步（看门狗说明补 2.5 节） |
| 变更规模 | 4 个文件，+127 / −16 行（脚本 +65 / −8；文档 md +60 / −8；docx / pdf 重新生成） |
| 向后兼容 | ✅ 默认不传 `-IgnoreTids` 时行为与改前完全一致（实测验过：无参数 `-Status` 仍显示 `TID 24340 104.7% Running`） |
| 副作用 | 无新增：白名单只改「判定输入端」，不杀进程、不改 state、不新增文件 |
| 一句话结论 | 给看门狗加线程级 TID 白名单：把已知的「空转噪声线程」从主判据剔除，剔除结果记 jsonl 的 `ignoredTids`；不传参数即完全回到旧行为 |

---

## 一、改了什么（按文件）

### 1.1 `scripts/guard_editor_sdk.ps1`（+65 / −8）

| # | 改动 | 说明 |
|---|---|---|
| ① | 新增参数 `[string[]]$IgnoreTids` | 逗号分隔的 TID 列表（也接受分号/空格、多次传参）；不传/空 = 关闭 |
| ② | 新增 `Resolve-IgnoreTids`（启动时解析） | 拆词 → 只留正整数 → 去重排序；非法值（`abc` / `0` / 负数）立即 `throw`，退出码 1，不进入检测 |
| ③ | `Invoke-Round` 采样后剔除 | `$rawBusy` 拆成 `$ignored`（白名单命中）与 `$busy`（剩余）；**只对 `$busy` 判主判据** |
| ④ | 新增 jsonl 字段 `ignoredTids` | `[{"Tid":24340,"Ratio":90}]`，只在有线程被剔除时出现；healthy / busy-ignored / busy-detected / restarted / restart-failed 行都会带 |
| ⑤ | 控制台后缀 | `…无空转线程（healthy） ignoredTids=TID 24340 90%` |
| ⑥ | `-Status` 分支 | 白名单线程不计入空转判定，附注 `（白名单忽略：TID 24340 101.9%）` |
| ⑦ | 头注释 + 用法示例 | 新增「-IgnoreTids 白名单」小节（背景/规则/边界/用法）与一条命令示例 |
| ⑧ | 修一个过程中暴露的坑 | `$ignoredField` 原用 `@($ignored \| ForEach-Object {...})` 构造——**单元素时 PowerShell 会展开成 PSCustomObject**，`.Count` 取不到、`Add-Member` 静默不生效；改为 `foreach` 累加显式数组，`Add-Member` 处统一 `@($ignoredField)` |

### 1.2 `docs/guard_editor_sdk空转看门狗_20261219_v1.md`（+60 / −8）

| 位置 | 内容 |
|---|---|
| 2.5 节（新增） | `-IgnoreTids` 白名单：背景（PID 23608 的 TID 24340 长期占核；30 次采样 healthy 22 / busy-ignored 8，8 条全是它）、规则表、边界 4 条、实测对照表 7 行、踩坑记录 |
| 3.1 参数表 | 新增 `-IgnoreTids` 一行 |
| 3.2 常用命令 | 新增白名单示例（`-Status` / `-Probe -Restart` / 多值 `"24340,3300"`） |
| 3.4 日志字段 | `busy` 补「经白名单剔除后的剩余线程」；新增 `ignoredTids` 字段说明 |
| 6.1 验证表 | 新增 V23–V26（命中剔除 / 不匹配与关闭不变 / 与 -Probe 组合 / 非法值与 -Status） |
| 第八节限制 | 新增第 19 条：线程级白名单不是进程免疫、TID 重启后会变、去掉参数即回原判定 |
| 头部与文末 | 文档版本注明 2026-12-22 补 2.5；对象脚本提交链补 `278b0dd`/`2409d49`/`32df9f9` 与本次；文末状态改 V1–V26；阅读顺序加 2.5；相关文件表补 `ignoredTids` |

### 1.3 `docs/guard_editor_sdk空转看门狗_20261219_v1.docx` / `.pdf`

- 按 md 重新生成（`md2docx_batch.py`：标题绑定 29/29、目录域 True、缺失 0、覆盖 112%；`md2pdf.py` 重新出 PDF）。
- 体积：docx 46,416 → 52,183 字节；pdf 443,190 → 473,769 字节。

---

## 二、实测验证明细（对应文档 6.1 的 V23–V26）

| 场景 | 命令 | 结果 |
|---|---|---|
| 无白名单 | `guard_editor_sdk.ps1`（命中时） | `busy-detected`、`busy=[24340]`、`exit 1`（与改前一致） |
| 白名单命中 | `-IgnoreTids 24340` | `result=healthy`、`busy=[]`、`ignoredTids=[{"Tid":24340,"Ratio":90}]`、`exit 0` |
| 白名单不匹配 | `-IgnoreTids 999999` | 照旧命中：`busy-detected`、`busy=[24340]`（该次 100.6% Running） |
| `-Probe` + 白名单不匹配 | `-IgnoreTids 999999 -Probe` | 照旧被抑制：`busy-ignored`、`by=thread`、`probe=ok` |
| `-Probe -Restart` + 白名单命中 | `-IgnoreTids 24340 -Probe -Restart` | `healthy`、`probe=ok`、无重启动作、`exit 0` |
| `-Status` | `-Status -IgnoreTids 24340` | `healthy（白名单忽略：TID 24340 101.9%）` |
| 非法值 | `-IgnoreTids abc` | 启动报错：`IgnoreTids 含非法值 'abc'（须为正整数 TID，逗号分隔）`、`exit 1` |
| 不传（回归） | `guard_editor_sdk.ps1 -Status` | `TID 24340 104.7% Running`（旧行为不变） |

---

## 三、本次 pre-push 的 5 处 WARN 是什么

**结论：这 5 处 WARN 不是本次改动引入的，也不需要本次处理。** 它们来自 `ci_post_push_check` 的第 4 组「定义一致性」（`scripts/check_same_defs_20261207.mjs`），是**存量问题**，定位在 `shared/` 与 `public/v2/skeleton.js`，与本次只改 `scripts/guard_editor_sdk.ps1` 无关。

### 3.1 预推送 7 组检查结果（推送时输出）

```
✓ [PASS] 推送状态 —— main @ de84916；工作区干净
✓ [PASS] 行尾约定（增量） —— 2 个本次改动文本文件全部符合
✓ [PASS] 文档内容（改动的 docs/*.md，无改动时全量扫描） —— 通过 1，失败 0，需人工看 0
✓ [PASS] 定义一致性 —— 5 处 WARN（不阻断）
✓ [PASS] v2 接口存在性 —— 75/75 匹配
✓ [PASS] 注释与实现一致性 —— 72/72 一致
✓ [PASS] 脚本副作用声明 —— 15 个有副作用，15 个合规
结论：✓ 通过（通过 7 / 失败 0 / 跳过 0，2.9s）
```

### 3.2 WARN 明细（`node scripts/check_same_defs_20261207.mjs` 输出，推送后复跑一致）

扫描范围：28 个文件，找到 29 个角色名单常量，其中重复 4 组；`WARN` 计数为 5 是因为其中一组出现两行（`SIGNER_ROLES` 在同文件两处），即 4 组重复声明。

| # | 常量 | 出现位置 | 判定 | 建议 |
|---|---|---|---|---|
| 1 | `LIST_KEYS` | `shared/budget_tiers.js:311` / `shared/flow.js:800` / `public/v2/skeleton.js:7205` | 内容相同 | 建议合并到单一真源 |
| 2 | `AGENT_ROSTER_ROLES` | `shared/engine.js:422` / `public/v2/skeleton.js:13283` | 内容相同 | 建议合并到单一真源 |
| 3 | `ACCEPTANCE_SIGN_ROLES` | `shared/engine.js:1140` / `public/v2/skeleton.js:12915` | 内容相同 | 建议合并到单一真源 |
| 4 | `SIGNER_ROLES` | `shared/engine.js:3218` / `shared/engine.js:3310` | 内容相同 | 建议合并到单一真源 |

- 检查器自己的说明：「以上为 WARN，不阻断（退出码不受影响）；合并成单一导出常量的决策属业务代码改造，不在本检查的职责范围。」
- 另有 4 个「未校验」项（`ARCHIVE_WRITE_ROLES` / `ARCHIVE_READ_ROLES` / `TIER_KEYS` 等别名或计算得出），属于「跳过 / 略过」，不计入 WARN。
- 12 组主源比对：一致 12 组，走兜底 0，内容分叉 0 → **没有内容不一致**，只是「同一份内容存在多处声明」。
- 同日之前几次推送（如 `b2f73b1` 之前）该组同样是 5 处 WARN，属存量、非本次回归。

### 3.3 要不要处理

| 选项 | 说明 |
|---|---|
| 不处理（本次） | 现状：不阻断、不影响功能；本次改动与这些文件无交集 |
| 另开任务处理 | 把 4 组重复常量收敛到单一导出（`shared/` 或 `public/v2/skeleton.js` 引用同一份），属业务代码改造，需要单独评审与回归 |
| 临时降噪 | 不建议：会掩盖将来真正的「内容分叉」FAIL |

---

## 四、回滚方式

| 范围 | 命令 |
|---|---|
| 整体回滚（推荐） | `git revert de84916`（脚本 + 文档三件套一起回滚，一次提交撤销） |
| 仅关掉白名单 | 调用时不传 `-IgnoreTids` 即可，无需改代码 |
| 恢复文档 | `git checkout b2f73b1 -- docs/guard_editor_sdk空转看门狗_20261219_v1.md`（docx/pdf 同理，之后需重跑 `md2docx_batch.py` / `md2pdf.py`） |

---

## 五、相关文件

| 路径 | 角色 | 版本库 |
|---|---|---|
| `scripts/guard_editor_sdk.ps1` | 看门狗本体（本次加 `-IgnoreTids`） | 已入库（`de84916`） |
| `scripts/check_same_defs_20261207.mjs` | 定义一致性检查（本次 WARN 的来源脚本） | 已入库 |
| `scripts/ci_post_push_check.mjs` | pre-push 7 组检查入口 | 已入库 |
| `docs/guard_editor_sdk空转看门狗_20261219_v1.md` / `.docx` / `.pdf` | 看门狗说明（本次补 2.5） | 已入库（`de84916`） |
| `logs/editor-sdk-guard.jsonl` | 看门狗日志（含 `ignoredTids` 实测行） | 本地，已忽略 |
