# agentRosterView 逻辑分析 · 是否构成缺陷

| 项 | 内容 |
|---|---|
| 分析对象 | `shared/engine.js:3006` `agentRosterView` |
| 涉及两点 | ① 遍历全部 10 个 AI 账号、未按角色过滤 ② `summary` 的「全平台名册」口径与 `totalSeatSlots = seats.size × 2 = 60` |
| 日期 | 2026-12-10 17:45 |
| **结论** | **① 不是缺陷（符合设计意图）；② 计算正确但存在一个未被触发的边界风险** |
| 建议 | **不修改 ①；② 建议加 1 行防御（可选，非阻断）** |

---

## 一、先厘清：这段代码服务谁

在判断「要不要按角色过滤」之前，必须先确认这个端点的**服务对象**。

### 1.1 端点的实际门禁

```js
// engine.js:310
const AGENT_ROSTER_ROLES = ['OWNER', 'PROJECT_ADMIN', 'ADMIN'];

// engine.js:5345
if (!AGENT_ROSTER_ROLES.includes(ctx.p.role)) {
  return fail(403, 'PERMISSION_DENIED', '仅业主 / 项目管理员 / 平台管理员可查看智能体名册');
}
```

**实测**：`GET /api/v2/agents`（aib001 身份）→ `403 PERMISSION_DENIED`

### 1.2 关键推论

**只有管理者能调用这个端点。** 三类角色都不是「AI 自己」：

| 角色 | 与 AI 的关系 |
|---|---|
| OWNER | 看自家项目组的 AI 干了多少活 |
| PROJECT_ADMIN | 管理 AI 席位的分配 |
| ADMIN | 平台治理 |

**所以「遍历全部 10 个账号」不是漏洞，而是需求本身** —— 管理者就是要看全平台的名册。

**如果按 `ctx.p.role` 过滤，会得到什么？** OWNER 不是 AI 角色，按角色过滤会返回**空列表**。这个端点就废了。

---

## 二、逐条判断

### 2.1 「遍历全部 10 个 AI 账号、未按角色过滤」—— **不是缺陷**

| 维度 | 判断 |
|---|---|
| 数据范围 | ✅ **符合设计意图**。管理员需要全平台视图 |
| 权限控制 | ✅ **已由门禁完成**，不在数据层再过滤一遍 |
| 越权风险 | ✅ 无。三类角色本就是「能看全平台」的角色 |
| 是否应改成「按角色过滤」 | ❌ **不应改**。改后 OWNER 会得到空列表 |

**但要区分一件事**：这里「不按角色过滤」指的是**不按调用者角色裁剪**。

这与「AI 能否看自己的记录」是**两个不同的问题**：
- 当前：AI 根本进不来（403）→ 无泄露
- 若将来放开 AI：**必须**加按角色裁剪，否则 AI 会看到全平台（见 `docs/三项待确认_实现建议_20261210.md` 方案 B）

**所以：现在不改是对的；将来放开时必改。**

### 2.2 「summary 是全平台名册口径」—— **说明准确，不是缺陷**

原注释（`:3061-3063`）：

```js
// summary 仍是名册的 4 个有依据的键，不往里塞调用次数 —— 它是「全平台名册」口径，
// 与「本周」这种时间窗指标分开，避免读的人把 10 和某个周数字混为一谈。
```

**实测 summary**：

```json
{"total":10, "byRole":{"AI_BUDGET":5,"AI_DOC":5}, "groupsWithSeat":30, "totalSeatSlots":60}
```

| 键 | 值 | 语义 | 是否自洽 |
|---|---|---|---|
| `total` | 10 | 全平台 AI 账号数 | ✅ 与 items.length 一致 |
| `byRole` | 5 / 5 | 按角色分组 | ✅ 5+5=10 |
| `groupsWithSeat` | 30 | 至少一类 AI 席位在任的组数 | ✅ 实测满编 30 |
| `totalSeatSlots` | 60 | 编制容量 | ✅ 见 2.3 |

**这条注释的价值在于区分两种数字**：`summary.total = 10`（账号数）vs `weekCalls.total`（调用次数）。不分开的话，读的人容易把「10 个 AI」和「本周 27 次调用」混为一谈。

**判断**：说明准确、有实际作用，**不是缺陷**。

### 2.3 `totalSeatSlots = seats.size × 2 = 60` —— **计算正确，但有一个未触发的边界风险**

#### 2.3.1 算式本身正确

`seats.size` 来自 `agentSeatSnapshot()`：

```js
// engine.js:2899-2911
agentSeatSnapshot() {
  const out = new Map();
  for (const g of this.d.groups) {        // ← 遍历全部组
    out.set(code, seats);                  // ← 每组一条
  }
  return out;
}
```

**所以 `seats.size` 严格等于组数**，`× 2`（`AGENT_SEAT_TYPES = ['aiBudgetIds','aiDocIds']`）= 编制容量。

**实测核对**：

```
组数 30 → totalSeatSlots = 30 × 2 = 60
实际在任：aiBudgetIds 30 个 + aiDocIds 30 个 = 60
→ 恰好满编，算式与事实一致
```

#### 2.3.2 「编制容量 vs 在任人数」的语义是正确的

注释说：

> `totalSeatSlots` 是「编制容量」而非「在任人数」：全组数 × 2 类席位。
> 30 组 × 2 = 60，与 `groupsWithSeat` 一起看才能暴露「有组缺席位」。

**验证**：这个设计是合理的 —— 容量固定 60，`groupsWithSeat` 随空缺下降，两者之差就是「缺几个组的席位」。

**当前 30 组满编，所以两个数都是 30/60，看不出差异**。但设计意图是对的。

#### 2.3.3 ⚠️ 发现的边界风险：`designatedIds` 按 userId 去重会吞跨类型席位

**这是本次分析唯一的实质发现。**

`agentSeatSnapshot` 通过 `designatedIds(code)` 取席位：

```js
// engine.js:1137-1138
for (const u of (dm.aiBudgetIds || [])) push(u, 'AI_BUDGET', 'aib');
for (const u of (dm.aiDocIds || [])) push(u, 'AI_DOC', 'aid');

// engine.js:1143 —— 关键
return out.filter((v, i, a) => v.userId && a.findIndex((x) => x.userId === v.userId) === i);
```

**`:1143` 按 `userId` 去重。** 如果一个账号同时占 `aiBudgetIds` 和 `aiDocIds`：

- `designatedIds` 只保留**第一条**（role 为 `AI_BUDGET`）
- `agentSeatSnapshot` 里该组的 `aiDocIds` 变成**空数组**
- 但 `totalSeatSlots` 仍按 `30 × 2 = 60` 计算 → **容量与实际在任不符**

**实测构造验证**：

```
PG-001: aiBudgetIds=['same-user'], aiDocIds=['same-user']
→ designatedIds 返回中 same-user 只出现一次（AI_BUDGET 那条）
→ 该组 aiDocIds = []
→ totalSeatSlots 仍算 2组×2类=4，实际只有 3 个席位占位
```

**当前数据是否触发？未触发。**

```
跨类型重复的组数: 0
→ 当前数据未触发该风险
```

**为什么现在不触发**：`groupAccounts` 里 5 个 `AI_BUDGET` 账号和 5 个 `AI_DOC` 账号是**完全分离的两批 id**（`gacct-aib-00x` vs `gacct-aid-00x`），没有交叉。

**风险等级**：低。但**非零**：
- 数据可被手工修改（管理员后台、迁移脚本）
- 若将来出现「一个 AI 兼任预算员和资料员」的产品需求，会立即触发
- 触发后表现是**静默的**：`totalSeatSlots` 仍显示 60，但实际席位少了，不会报错

---

## 三、结论与建议

### 3.1 结论表

| 分析点 | 是否构成缺陷 | 结论 |
|---|---|---|
| 遍历全部 10 个 AI 账号 | **否** | 符合「全平台名册」设计意图。管理者端点本就需要全平台视图 |
| 不按 `ctx.p.role` 过滤 | **否** | 按角色过滤会让 OWNER 得到空列表，端点即失效 |
| summary「全平台名册」口径 | **否** | 说明准确，且用于区分「账号数」与「调用次数」两个不同指标 |
| `totalSeatSlots = seats.size × 2` | **否** | 算式正确，语义（编制容量）与注释一致 |
| **`designatedIds` 按 userId 去重** | **是潜在风险** | 同账号占两类席位时会吞掉一个席位，容量虚高且静默无感 |

### 3.2 是否需要修改

| 项 | 建议 |
|---|---|
| **遍历逻辑** | ❌ **不要改** |
| **summary 口径** | ❌ **不要改** |
| **`totalSeatSlots` 算式** | ❌ **不要改** |
| **跨类型席位去重** | ⚠️ **可选加防御**（见 3.3） |

### 3.3 可选修复：加一行防御

**位置**：`shared/engine.js:2899` `agentSeatSnapshot` 里（`:3059` 是 totalSeatSlots 计算处，`:3065` 是 summary 组装）

**改法**：从 `designatedIds` 改为直接读 `dm` 的两个字段，绕开 `:1143` 的按 userId 去重。

```js
agentSeatSnapshot() {
  const out = new Map();
  for (const g of (Array.isArray(this.d.groups) ? this.d.groups : [])) {
    const code = String(g.code);
    // 【为什么不走 designatedIds】它按 userId 去重（:1143），一个账号同时占
    // aiBudgetIds 与 aiDocIds 时只保留第一条，导致该组另一类席位变空 ——
    // totalSeatSlots 仍按「组数×2」算，容量会虚高且静默无感。
    // 席位统计要的是「占位计数」不是「成员去重」，故这里直接读原始字段。
    const dm = ... // 取该组的 designatedMembers 行
    out.set(code, {
      aiBudgetIds: (dm && Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : []).map(String),
      aiDocIds:    (dm && Array.isArray(dm.aiDocIds)    ? dm.aiDocIds    : []).map(String),
    });
  }
  return out;
}
```

**收益**：消除「同账号双席导致容量虚高」的静默风险。

**成本**：约 8 行。但要处理 `designatedMembers` 两种落盘形态（扁平 / `groupMembers[i].designatedMembers`），实际可用现成的 `budget_window.js` 里的 `designatedOfGroup` 思路。

**风险**：改动 `agentSeatSnapshot` 会影响：
- `agentRosterView` 的 `groupCodes` / `groupCount`
- `groupsWithSeat` / `totalSeatSlots`
- **`AI 席位名册` 的全部展示**

需跑 `test_agents_roster_v2`（16 项）+ `test_agent_calls_v2`（29 项）回归。

### 3.4 我的建议：**暂不改，但要记录**

理由三条：

1. **当前零触发**（跨类型重复组数 = 0）
2. **改动面不小** —— `agentSeatSnapshot` 是名册的核心数据源，改它要重跑 45 项测试
3. **风险不是「错」而是「静默」** —— 若真触发，`totalSeatSlots` 会与实际席位对不上，但**不会报错、不会崩溃**，只是数字看起来合理却是假的

**替代方案（成本更低）**：不改 `agentSeatSnapshot`，只在 `agentRosterView` 里加一条**自检断言**——如果「实际席位占位总数 ≠ totalSeatSlots」，在 summary 里多给一个 `seatMismatch` 字段暴露出来：

```js
// 实际占位（去重后可能少于容量）
let actualSeats = 0;
for (const s of seats.values()) actualSeats += s.aiBudgetIds.length + s.aiDocIds.length;
const totalSeatSlots = seats.size * AGENT_SEAT_TYPES.length;
// 若有组存在「同账号占两类席位」，actualSeats 会小于 totalSeatSlots —— 如实暴露而不是静默
summary: { total, byRole, groupsWithSeat, totalSeatSlots,
  ...(actualSeats !== totalSeatSlots ? { seatMismatch: totalSeatSlots - actualSeats } : {}) }
```

**这个方案只加 4 行，不改任何既有计算，且把「静默」变成「显式」。** 我更推荐这个。

---

## 四、附：你问题中的三处措辞需要修正

| 你的表述 | 修正 |
|---|---|
| 「第 2996 行」 | 实际是 **3006 行**（`:2996` 是 `agentCallView` 的结尾） |
| 「未按角色过滤」 | 准确说是「**未按调用者角色裁剪数据范围**」。这是设计意图，不是遗漏 |
| 「座位数偏差」 | 当前**没有偏差**（30×2=60，实际在任也是 60）。偏差只在「同账号占两类席位」这一**未触发**的边界下才会出现 |

---

**分析时间**：2026-12-10 17:45
**全部数据本次实测**（`data/store.json` + 线上 API）
**未修改任何代码**
