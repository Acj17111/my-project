# 新端点接入规范 · window_acl

> 阶段 1 M2 配套。定义「新端点如何接入 window_acl」的**唯一权威规则**，
> 供所有后续实现者（backend-engineer / acl-analyst / 未来的 M3 端点）遵循。
> 依据：`shared/window_acl.js` 真实实现 + Spec A §六/§七 + Spec B。

---

## 一、核心概念（一句话）

`window_acl` 提供的是**判定原语**，**不自动拦截任何东西**。拦截发生在 `engine.js authorizeV2` 第 8 步，但**前提是调用方显式传入 `spec.window`**。

```
调用方（路由 handler）→ 设置 spec.window + spec.windowAction → authorizeV2 第 8 步 → canWindow 判定
```

**谁负责传 `spec.window`**：每个新端点的路由定义处。旧端点不传 → 第 8 步不触发 → 零影响（这是并存策略的根基）。

---

## 二、接入三要素（每个新端点必须做）

### 1. 给路由 spec 加 `window` 字段

```js
// 在 engine.js / flow.js 的路由 spec 对象里
{
  window: 'eng_budget',   // 用 windowOf() 得到的列 key，或显式指定
  windowAction: 'r',      // 可选，默认取 spec.action；窗口层操作
}
```

### 2. 用 `windowOf()` 决定列（或显式指定）

```js
import * as WindowACL from './window_acl.js';
const col = WindowACL.windowOf(p);   // p 是 pathname，如 '/api/flow/quotes'
```

**⚠️ 关键约束（M2 已暴露的 bug，必读）**：
`windowOf` 是**精确 token 匹配**——把 pathname 去掉 `/api/` 前缀后整串查 `WINDOW_OF` 表。
所以 `WINDOW_OF` 表里的 key **必须与实际 pathname 严格对齐**，包括 `flow/` 前缀：
- ❌ 错误表项：`quotes: 'eng_budget'`（但真实路径是 `/api/flow/quotes`，token 是 `flow/quotes`，查不到）
- ✅ 正确表项：`flow/quotes: 'eng_budget'`（或让 windowOf 同时兼容带/不带 flow 前缀的两套 key）

### 3. 窗口层操作 `windowAction`

| 值 | 含义 | canWindow 判定 |
|---|---|---|
| `r` | 窗口内读 | cell 为 `r` 或 `w` 都放行（写⊇读） |
| `w` | 窗口内写 | 仅 cell 为 `w` 放行 |

默认：不传 `windowAction` 时取 `spec.action`（若 action 是 POST/PUT/DELETE 语义，需显式给 `w`）。

---

## 三、两层 AND 关系（必须理解，否则误判）

```
最终放行 = 窗口层 canWindow(role, col, windowAction)
          AND 档案层 canArchive(role, type) / canWriteArchive(role, type)
          AND 席位层 windowSeatAllows(role, windowKey)   // M3 起
```

**典型案例（AI_DOC）**：窗口层「5 列全 w」，但 `canWriteArchive` 仍拦（AI 写走 pendingConfirm）。所以「窗口层放行」≠「能写档案」。**不可只测窗口层就下结论。**

---

## 四、哪些端点要接入、哪些不要

### 必须接（预算窗口域，M3 起新建）
- `eng_budget`：`/api/flow/quotes`（工程量报价）、`/api/budgets`、档案 type=`budget`/`project_contract`
- `mat_budget`：`/api/materials`、档案 type=`material_contract`
- `labor_budget`：档案 type=`labor_agreement`/`settlement`
- `drawings`：档案 type=`drawings`（版本锁定）
- `build_log`：`/api/progress`、`/api/flow/plans`、`/api/archive/daily`

### 不要接（返回 null，继续走 isDesignated/MATRIX）
`groups`/`projects`/`groupMembers`/`people`/`shares`/`dm`/`calls`/`notifications`/`serviceChats`/`attachments`(非档案)/`overview`/`health`/`meta`/`admin` —— 这些**不属于窗口矩阵**（Spec A §六），不要强行塞进 windowOf。

---

## 五、接入时的四条铁律

1. **flag 未开时零影响**：`policyFlags.windowAcl === false` 时第 8 步直接跳过。任何新端点接入后，先确认 flag 默认关时行为不变。
2. **fail-closed**：未知列、未知角色、未知窗口 key，一律返回 false（拒绝），不返回「不确定」。
3. **ADMIN 短路**：`canWindow('ADMIN', ...)` 恒 true（与 auth.js can/canArchive 一致）。不用给 ADMIN 单独判。
4. **越权不返回明文**：窗口鉴权失败返回 `403 WINDOW_ACCESS_DENIED`，错误信息里**不含**目标数据内容（Spec C-10 隔离要求）。

---

## 六、给 acl-analyst 的必改清单（本规范落地的 M2 修正）

1. **修 windowOf 的 flow/ 前缀 bug**：`WINDOW_OF` 表当前 key 是 `quotes`/`plans` 等，但真实 pathname 是 `/api/flow/quotes`。要么表里补 `flow/quotes`、`flow/plans`、`flow/contracts` 三个 key，要么让 `windowOf` 做「去掉 flow/ 前缀后再查」的归一化。**必须选一种并补测试**。
2. **确认所有预算档案 type 的映射**：`budget`/`project_contract`/`material_contract`/`labor_agreement`/`settlement`/`drawings` 这些是**档案 type**，不是 pathname。`windowOf` 只吃 pathname，所以档案类鉴权**不走 windowOf 的 pathname 映射**，而是由路由 spec 显式给 `window`（因为一个 `/api/archives` 端点要按 `type` 分到不同窗口）。这一点要在实现里写清楚，避免误以为 `windowOf('/api/archives')` 能自动分流。
3. **补一个 `windowForArchiveType(type)` 帮助函数**（或等价映射）：把档案 type → 窗口列，供 `/api/archives` 这种单端点按 type 分窗口时用。这是 windowOf 覆盖不了的场景。

---

## 七、验收标准（M2 修正后需满足）

| 项 | 验收 |
|---|---|
| `windowOf('/api/flow/quotes')` | 返回 `eng_budget`（不再是 null） |
| `windowOf('/api/flow/plans')` | 返回 `build_log` |
| `windowForArchiveType('material_contract')` | 返回 `mat_budget` |
| `windowOf('/api/groups')` | 返回 `null`（不接） |
| flag 关 + 传 spec.window | 通过，零影响 |
| 未知列 | fail-closed 返回 false |

---

*规范制定：团队 lead。依据 window_acl.js 真实实现（2026-12-05 核实）+ Spec A/B。*
