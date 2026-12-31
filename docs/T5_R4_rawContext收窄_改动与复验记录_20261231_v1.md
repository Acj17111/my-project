# T5 · R4 rawContext 收窄 · 改动与复验记录（2026-12-31）

> 归档日期：2026-12-31
> 用途：记录 R4（P2-5 ↔ 代码）复核发现问题 → 收窄 rawContext → 复验通过 → R4 改判 PASS 的全过程，含**回退操作与注意事项**，确保后续可安全回退。
> 结论：**已修复并复验通过**；提交 `d363d40`；R4 由 FAIL 改判 **PASS**；本轮未放行 S2/S3（G1 仍 false）。

## 一、改动的位置与内容

| 项 | 内容 |
|---|---|
| 涉及文件 | `shared/engine.js`（代码）、`tests/test_budget_ai_generate_v2.mjs`（测试） |
| 改动提交 | **`d363d40`**「feat(t5): narrow rawContext to P2-5 allowed fields (drop title/remark) + sync A3 test」 |
| 改动规模 | 2 files，+8 / −4 |
| 代码位置 | `shared/engine.js:8393` 的 `rawContext` 白名单（约 8390–8406 行） |

### 1.1 代码改动（`shared/engine.js`）

**删掉的 2 个键**（这是唯一实质改动）：

```diff
-          title: typeof book.title === 'string' ? book.title : '',
-          remark: typeof book.remark === 'string' ? book.remark : (typeof book.note === 'string' ? book.note : ''),
```

**新增 2 行注释**（说明依据）：

```diff
+        // 【P2-5 / R4 收窄】title（项目名称）与 remark（备注，可能含金额/单位）按 P2-5 列为禁止字段，
+        //   不放进取 LLM 的上下文（2026-12-31 R4 复核：rawContext 曾含两键 → 判 FAIL；此处移除）。
```

**改后 rawContext 的 10 个键**（与 P2-5「10 允许」逐一对齐）：
`bookId`、`groupCode`、`tierKey`、`windowType`、`area`、`listKeys`、`existingItems[].listKey`、`existingItems[].name`、`existingItems[].spec`、`existingItems[].unit`。

### 1.2 测试改动（`tests/test_budget_ai_generate_v2.mjs`，A3 端点用例）

| 改前 | 改后 |
|---|---|
| 断言 `s.includes('138****8000')` / `s.includes('4403**********1234')`（依赖 `bk.remark` 被 mask 后仍留在上下文 → 前提失效） | 删除这两条断言 |
| 未设 `bk.title` | 新增 `bk.title = '项目A-敏感标题'` |
| — | 新增三条断言：`'title' in received === false`、`'remark' in received === false`、`s.includes('项目A-敏感标题') === false` |

> 原有断言（`13800138000`/`13900139000`/`440301199001011234` 不出现在入参；`phone`/`contactPhone`/`idCard` 不在入参；白名单字段存在）**保持不变**。

## 二、改动的原因与预期效果

### 2.1 原因（为什么必须改）

| 依据 | 内容 |
|---|---|
| **P2-5 已定字段清单**（2026-12-31，安全/合规负责人 + 项目主理人确认） | rawContext **12 字段逐项勾选：10 允许 / 2 禁止**；禁止 = **title（项目名称）、remark（备注，可能含金额/单位）**，并写明「**已写收窄 rawContext**」 |
| **R4 判据**（P2-5 ↔ 代码） | 「逐字段核对 rawContext；**禁止字段须收窄 rawContext** 或改不出网；**不得以『已过 maskSensitive』判合格**」 |
| **代码实测（改前）** | ① `shared/engine.js:8393` rawContext **仍含 `title`、`remark`**；② `shared/ai_item_generator.js` 的 `SENSITIVE_KEY_RE` 只匹配 phone/mobile/tel/idcard/…/password/token/credential/bankcard/email —— **title、remark 不在内 → 不会被整键丢弃**；③ 所有字符串值只过 `maskSensitive = maskId(maskPhone(text))`（`shared/auth.js:98`，仅脱敏手机号/证件号）→ **项目名/备注原样送出** |
| **结论** | P2-5 的禁止字段仍在被送出 → 逐字段核对不通过 → 2026-12-31 复核判 **R4 = FAIL**（阻断清单 C6） |

### 2.2 预期效果

1. 送入 LLM 的 `rawContext` 只含 **10 个允许字段**；`title`、`remark` 不再被发送（不进上下文、不落库、不进审计 detail 的 llm 上下文）；
2. R4 判据「禁止字段须收窄 rawContext」**满足** → R4 可判 **PASS**；
3. 既有行为不被破坏：默认关基线 `AI_ITEM_GENERATE_DEFAULT = false` 不变；脱敏链 `maskAiItemContext`（敏感键整键丢弃 + 字符串过 maskSensitive + 拿不到 mask → MASK_UNAVAILABLE fail-closed）不变；审计口径（仅写 `BUDGET_ITEM_GENERATED`、不写 `agentCalls`）不变。

## 三、复验步骤与结果

| # | 步骤 | 命令 / 动作 | 结果 |
|---:|---|---|---|
| 1 | 语法检查 | `node --check shared/engine.js` | ✅ 通过 |
| 2 | 结构核对 | `sed -n '8393,8408p' shared/engine.js`（确认 rawContext 只剩 10 键、无 title/remark） | ✅ 10 键 = 10 允许 |
| 3 | 键名确认 | 运行 `grep -n "title\|remark" shared/engine.js`（rawContext 块内无输出） | ✅ 该块已无两键 |
| 4 | 测试基线（改前） | `node tests/test_budget_ai_generate_v2.mjs` | 17/17 通过（基线） |
| 5 | 测试（改后、未改用例） | 同上 | 16 过 / 1 失败（A3 端点用例：断言 `s.includes('138****8000')` 失败 —— 因 remark 整键移除，前提失效；**非回归**） |
| 6 | 同步改 A3 用例 | 改 `tests/test_budget_ai_generate_v2.mjs`（见 1.2） | 语法通过 |
| 7 | **测试（改后 + 新用例）** | `node tests/test_budget_ai_generate_v2.mjs` | ✅ **`# tests 17 / # pass 17 / # fail 0`** |
| 8 | 行尾约定 | `node scripts/check_eol_convention.mjs --strict` | ✅ 全部符合 |
| 9 | 手工验证（调试脚本） | 复现端点调用：把手机号/证件号塞进 `bk.remark`、`bk.title` → 送生成器上下文键 = `bookId/groupCode/tierKey/windowType/area/listKeys/existingItems` | ✅ `title in ctx = false`、`remark in ctx = false`、原始手机号不泄露 |
| 10 | 提交与推送 | `git commit` → `d363d40`；`git push origin main` | ✅ `016e512..d363d40` |
| 11 | CI 补录 | `node scripts/ci_auto_backfill.mjs` | ✅ `dcc13c1`，结论「✓ 补录合规」 |
| 12 | R4 重判 | 阻断清单 C6：FAIL → **PASS**；B9 汇总：通过 1 → **通过 2** / 共 7（FAIL 3、BLOCKED 2） | ✅ 已写回 |
| 13 | 文档同步 | `docs/T5_39处清单_状态与39至111对照_20261231_v1.md`（三件套 `a9a2c70` + md `7e2eed3`，CI `58cef6f`） | ✅ |

### 3.1 复验中发现的一个坑（供后续参考）

最初想「把敏感值塞进允许字段 `windowType` 以保留脱敏断言」，结果该端点返回 **400**：`windowType` 在引擎里是**枚举校验**（`eng_budget` / `mat_budget` / `labor_budget`），塞手机号即非法值（`INVALID_WINDOW_TYPE`）。最终的处理：**脱敏断言不依赖具体字段**（保留「原始敏感值不得出现在入参」+ 敏感键不在入参），**禁字段断言直接验 `title`/`remark` 两键不在上下文**。

## 四、回退操作步骤（如何安全回退）

### 4.1 场景 A：只回退代码（保留 R4 的判定与文档）

```bash
cd D:/workbuddy/2026-11-13-19-31-51
# ① 用 revert 生成反向提交（保留历史，不改写历史 —— 合规要求「历史记录不得伪造」）
git revert --no-edit d363d40
# ② 此行会同时回退 shared/engine.js 与 tests/test_budget_ai_generate_v2.mjs（回归到 title/remark 在 rawContext 的状态）
# ③ 复核
node --check shared/engine.js
node tests/test_budget_ai_generate_v2.mjs     # 期望：17/17（回到改动前的用例语义）
git push origin main
node scripts/ci_auto_backfill.mjs
```
> ⚠️ 回退代码后 **R4 的判据再次不满足**（title/remark 又会被送出）→ 必须把阻断清单 **C6 从 PASS 改回 FAIL**，并同步文档（见 4.2）。**不可只回退代码不改 R4 结论**。

### 4.2 场景 B：文档与判定一起回退（推荐与 A 同时做）

| 对象 | 回退动作 |
|---|---|
| `T5_B分支_R1-R6阻断问题清单_20261230.xlsx` | C6 改回 **FAIL**、D6/E6/I6 换回 2026-12-31 复核时的 FAIL 文本；B9 汇总改回「通过 1 / 共 7；FAIL 4、BLOCKED 2；G1=false」 |
| `docs/T5_39处清单_状态与39至111对照_20261231_v1.md` | R4 判定行改回 **FAIL**；首节判定行备注改回 `R4=FAIL` |
| 备份文件 | 该 xlsx 在用 `revert` 之前已留备份：`D:/workbuddy/T5_B分支_R1-R6阻断问题清单_20261230.xlsx.bak-20261231-1535`（**回退前的状态**，含 R4=FAIL 版本） |
| 文档三件套 | 改完 md 后跑 `node scripts/doc_trio_publish.mjs docs/T5_39处清单_状态与39至111对照_20261231_v1.md --commit` 重生成并提交 |

### 4.3 场景 C：只回退文档（代码保留收窄）

不建议（代码已收窄、判定写 FAIL 会与事实不符）；若必须，按 4.2 改判定文本，并在 E 列注明「代码已收窄，判定文本待复核」。

## 五、回退注意事项

1. **用 `git revert d363d40`，不要 `git reset --hard` / 改历史**——合规要求历史记录不可追溯修改；revert 会留下反向提交，谁在何时为何回退有据可查。
2. **回退后必须重跑测试**：`node tests/test_budget_ai_generate_v2.mjs`；若回到改动前的测试（含 `138****8000` 断言），应 17/17 通过；若混用两版用例会失败。
3. **回退后 R4 必须同步改回 FAIL**（阻断清单 C6 + 文档），否则出现「代码把禁止字段送出、判定却写 PASS」的事实不一致。
4. **回退不会改变门禁**：G1 本就 false（G0/R1/R2/R5/R6 未过），回退只是让 R4 回到 FAIL；**无论回退与否，都仍不得放行 S2/S3**。
5. **禁止把 title/remark 加回 rawContext**：R4 判据是「禁止字段须收窄 rawContext 或改不出网」；`maskSensitive` 只能掩手机号/证件号，**不能替代字段禁止**——若把禁止字段加回，R4 应回退为 FAIL（阻断清单已写此约束）。
6. **保留的记录**：本次改动提交 `d363d40`、CI 报告 `dcc13c1`；文档提交 `a9a2c70` / `7e2eed3` / `58cef6f` 均在 git 历史中，回退时不删这些记录。
7. **若回退涉及已发布产物**：代码回退后需按既定发布流程重新构建/部署，并通知技术负责人；默认关基线 `AI_ITEM_GENERATE_DEFAULT=false` 与「未注入即 fail-closed」不受本改动影响，回退后仍保持。

## 六、依据

- P2-5 字段清单：`D:/workbuddy/T5_P2_LLM提供方与模型决策确认表_20261230.xlsx` `P2决策确认表` H9（10 允许 / 2 禁止：title、remark；「已写收窄 rawContext」）；清单 `T5_39处待填清单_20261230.xlsx` 行 95–106
- 判定规则：`docs/T5_H6判定规则_20261230_v1.md`（R4 口径见态「逐字段核对 rawContext…禁止字段须收窄 rawContext 或改不出网」）
- 阻断清单：`D:/workbuddy/T5_B分支_R1-R6阻断问题清单_20261230.xlsx` 第 6 行（R4）
- 代码：`shared/engine.js:8393`（rawContext）、`shared/ai_item_generator.js`（SENSITIVE_KEY_RE / maskAiItemContext）、`shared/auth.js:98`（maskSensitive）
- 测试：`tests/test_budget_ai_generate_v2.mjs`（A3 端点用例）
- 提交：`d363d40`（改动）、`dcc13c1`（CI）、`a9a2c70` / `7e2eed3` / `58cef6f`（文档同步）
