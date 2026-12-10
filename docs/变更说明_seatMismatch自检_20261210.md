# 变更说明 · 名册席位占位自检（seatMismatch）

| 项 | 内容 |
|---|---|
| 变更编号 | CHG-20261210-05 |
| 提交 | `5b57bd4` |
| 日期 | 2026-12-10 18:05 |
| 变更类型 | 新增观测能力（**不改变任何既有计算**） |
| 影响范围 | `GET /api/v2/agents` 的 `summary` 字段 |
| 向后兼容 | ✅ **完全兼容**。对齐时不输出新键，既有消费方无感 |
| 需团队做什么 | 无需改动代码。若将来 `summary` 出现 `seatMismatch`，说明席位数据有缺陷，需排查 |

---

## 一、这次改了什么（一句话版）

给 AI 智能体名册的 `summary` 加了一个**自检告警**：当「实际席位占位」与「编制容量」对不上时，显式多给一个 `seatMismatch` 字段，把原本**静默**的数据缺陷变成**可观测**的。

**4 行代码，不动任何既有计算。**

---

## 二、为什么要改：一个静默的风险

### 2.1 「编制容量」是怎么算的

```js
// engine.js:3059
const totalSeatSlots = seats.size * AGENT_SEAT_TYPES.length;   // 组数 × 2 类席位
```

`seats` 来自 `agentSeatSnapshot()`，它遍历 `d.groups` 每组写一条，所以 `seats.size` **严格等于组数**。

**当前实测**：30 组 × 2 = **60 个席位槽**。

### 2.2 数据链路里有一个去重

`agentSeatSnapshot` 通过 `designatedIds()` 取席位，而这个函数末尾（`engine.js:1143`）：

```js
return out.filter((v, i, a) => v.userId && a.findIndex(x => x.userId === v.userId) === i);
```

**它按 `userId` 去重。**

### 2.3 于是会出现这个情况

如果一个账号**同时占**同组的 `aiBudgetIds` 和 `aiDocIds`：

| 环节 | 结果 |
|---|---|
| `designatedIds` 返回 | 只保留第一条（role 为 `AI_BUDGET` 那条） |
| 该组的 `aiDocIds` | 变成 **空数组** |
| 实际占位总数 | **59** |
| `totalSeatSlots` | 仍是 **60**（按组数×2 算，不受影响） |

**问题在于它是静默的**：不报错、不崩溃、日志里没有任何痕迹。`totalSeatSlots` 显示 60，看起来完全合理，但实际只有 59 个人在任。

### 2.4 当前是否会触发

**不会。** 实测确认：

```
跨类型重复的组数: 0
```

原因：种子数据里 5 个 `AI_BUDGET` 账号（`gacct-aib-00x`）与 5 个 `AI_DOC` 账号（`gacct-aid-00x`）是**完全分离的两批 id**，没有交叉。

**但这个状态可以被造出来**：
- 管理后台手工改席位
- 迁移/修复脚本
- 将来若出现「一个 AI 兼任预算员 + 资料员」的产品需求

---

## 三、具体改动

**文件**：`shared/engine.js`（+18 / -1）
**位置**：`agentRosterView` 内，`totalSeatSlots` 计算之后

```diff
  const totalSeatSlots = seats.size * AGENT_SEAT_TYPES.length;

+ // 【席位占位自检】名义上实际占位应等于 totalSeatSlots，但有一个已知边界：
+ // agentSeatSnapshot 走 designatedIds，而它在 :1143 按 userId 去重 ——
+ // 若某个账号同时占同组的 aiBudgetIds 与 aiDocIds，只会保留第一条，
+ // 该组另一类席位变空，于是实际占位 < 编制容量，而 totalSeatSlots 仍是 组数×2。
+ // 当前数据未触发（5 个 aib 账号与 5 个 aid 账号完全分离），但该状态一旦出现是**静默的**：
+ // 不报错、不崩溃，只是 totalSeatSlots 看起来合理却是假的。
+ // 故这里如实算一遍实际占位，对不上就在 summary 里显式多给一个 seatMismatch，
+ // 把「静默」变成「可观测」。正常情况（对齐）不输出该键，不改变既有 summary 形状。
+ let actualSeats = 0;
+ for (const s of seats.values()) actualSeats += s.aiBudgetIds.length + s.aiDocIds.length;
+
  const data = {
    items,
    summary: {
-     total: items.length, byRole, groupsWithSeat, totalSeatSlots,
+     total: items.length, byRole, groupsWithSeat, totalSeatSlots,
+     // 唯一例外是 seatMismatch：它不是新指标，而是「上面那 4 个键之间不自洽」的告警，
+     // 只在真的对不上时才出现。
+     ...(actualSeats !== totalSeatSlots ? { seatMismatch: totalSeatSlots - actualSeats } : {}),
    },
```

### 3.1 为什么用条件展开 `...(...)` 而不是永远给 `0`

**对齐时（正常情况）不输出该键。**

如果永远输出 `seatMismatch: 0`：
- 前端/脚本若按「字段存在即告警」判断，会误报
- `summary` 的键集合会变成动态的（4 个 vs 5 个），消费方需要额外处理
- 更重要的是：**正常数据也带告警字段，等于没告警**

条件展开让「有缺陷」成为可检测的信号，而不污染正常路径。

### 3.2 为什么不直接改 `agentSeatSnapshot`

它是名册的核心数据源，改它会连带影响：

| 受影响字段 | 用途 |
|---|---|
| `items[].groupCodes` | 每个 AI 服务哪些组 |
| `items[].groupCount` | 服务组数 |
| `summary.groupsWithSeat` | 有席位的组数 |
| `summary.totalSeatSlots` | 编制容量 |

**需重跑 45 项相关测试**，风险面远大于「加一个观测点」。

本次方案只加观测，不动计算 —— 达到「缺陷可见」的目的，同时把风险控制在最小。

---

## 四、测试

**文件**：`tests/test_agents_roster_v2.mjs`（+34 行，16 → **17 项**）

### 4.1 为什么必须手工构造

种子数据不触发这个缺陷（跨类型重复组数 = 0），所以**必须手工造出缺陷**，否则这段防御代码等于没被人验证过。

### 4.2 用例断言三件事

| # | 断言 | 意义 |
|---|---|---|
| 1 | 基线满编时 `seatMismatch` **不存在** | 对齐时不输出，否则正常数据也带告警 |
| 2 | 构造缺陷后 `seatMismatch === 1` | 防御确实生效 |
| 3 | 此时 `totalSeatSlots` **仍是 60** | 证明是「容量与实际不符」，不是「数字变小了」 |

第 3 条是关键：如果只断言「出现了 seatMismatch」，无法区分「容量对但占位少」与「容量算错了」。

### 4.3 构造方式（**这里有个坑，值得记录**）

```js
// ✅ 正确：改索引
const row = e.idx.membersByProjectId.get('PG-001');
row.aiDocIds = [row.aiBudgetIds[0]];

// ❌ 错误：改原始集合
e.d.designatedMembers.find(r => r.groupCode === 'PG-001').aiDocIds = [...];
```

**为什么改原始集合无效**：`designatedIds()` 从 **`idx.membersByProjectId`** 读（索引做了归一化），`agentSeatSnapshot` 走的是索引，不是原始集合。

我第一版测试就是改错了地方，导致 `seatMismatch` 没出现，**看起来像防御失效**。查下去才发现是构造方式的问题，不是代码的问题。

> **给后续维护者的提醒**：本项目多处数据有「原始集合 + idx 索引」两份。写测试要确认被测代码读哪一份，否则会得出「代码写错了」的错误结论。

---

## 五、验证结果

### 5.1 正常路径（线上满编）

```json
summary: {"total":10,"byRole":{"AI_BUDGET":5,"AI_DOC":5},"groupsWithSeat":30,"totalSeatSlots":60}
seatMismatch 存在? 否   ← 正确：满编不该有告警
```

**`summary` 的形状与改动前完全一致**，既有消费方无感。

### 5.2 异常路径（手工构造缺陷）

```json
summary: {"total":10,...,"totalSeatSlots":60,"seatMismatch":1}
```

`totalSeatSlots` 仍是 60，差值为 1 —— 与实际占位 59 完全对应。

### 5.3 反向验证

**移除 `seatMismatch` 输出 → 新用例必须红 → 恢复后全绿**

```
not ok 17 - agents · 同账号占两类席位时，summary 必须显式给出 seatMismatch（而不是静默虚高）
# pass 16  # fail 1
```

恢复后 `# pass 17 / # fail 0`，`grep TEMP-REVERSE` 无残留。

### 5.4 回归

| 项 | 结果 |
|---|---|
| `test_agents_roster_v2` | **17 项全绿**（16 → 17） |
| `test_agent_calls_v2` | 29 项全绿 |
| `test_screen_acl_v2` | 11 项全绿 |
| `test_budget_split_v2` | 18 项全绿 |
| **全量测试** | **955 项通过，失败 0** |
| `npm run verify` | **PASS 22 项，失败 0** |
| `check:v2api` | 75 / 75 |
| 服务 | 运行中 PID 19992，健康 UP |

---

## 六、各相关方的行动项

### 开发
- 无需改代码。
- 提醒：**写测试若要构造席位缺陷，改 `idx.membersByProjectId` 而不是 `d.designatedMembers`**（见 4.3）。

### 前端
- `summary` 新增 `seatMismatch` 为**可选键**。当前不需要展示，也不必处理。
- 若将来要在屏 22 展示，语义是：**「编制容量比实际在任多出 N 个」**，通常意味着有组的两类 AI 席位被同一个账号占用。

### 运维 / 数据
- 若某天 `GET /api/v2/agents` 的 `summary` 出现 `seatMismatch`，说明**席位数据有缺陷**，需要检查是否有账号同时被配到同组的 `aiBudgetIds` 与 `aiDocIds`。

### 需知悉
- 本次**没有改动** `totalSeatSlots` 的计算方式，也没有改动 `agentSeatSnapshot`。只是加了一个自检。

---

## 七、这条变更的定位

**它不是修 bug，而是加仪表。**

现状是「没有问题」（跨类型重复组数 = 0），但问题的形态是**静默的** —— 一旦发生，没有任何信号。这次改动让信号出现。

| | 改之前 | 改之后 |
|---|---|---|
| 数据对齐 | `totalSeatSlots: 60` | `totalSeatSlots: 60`（无变化） |
| 数据有缺陷 | `totalSeatSlots: 60`（**假的，无任何提示**） | `totalSeatSlots: 60, seatMismatch: 1`（**显式暴露**） |

---

**变更生成**：2026-12-10 18:05
**关联分析**：`docs/分析_agentRosterView口径_20261210.md`（该文档结论：遍历逻辑与 summary 口径均**不是缺陷**，只有跨类型去重这一未触发的边界值得防）
**代码改动**：`shared/engine.js` +18/−1 · `tests/test_agents_roster_v2.mjs` +34
