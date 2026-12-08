# `groups.memberCount` 外部直读排查报告

| 项目 | 内容 |
|---|---|
| 排查时间 | 2026-12-08 19:30（GMT+8） |
| 基线提交 | `3f4df1e`（方案 B 已落地） |
| 排查范围 | 全仓 `.js` / `.mjs`（排除 `node_modules`、`output/`、`logs/`） |
| 命中总数 | 187 处提及 `memberCount` |
| 结论 | **不存在「读 `groups.memberCount` 当作权威值」的外部直读**；但有 **3 类跨层直读**需登记，其中 1 类会绕过方案 B 的实时计算 |

---

## 一、先厘清：`memberCount` 有四个不同的归属

排查前必须区分——名字相同，但**不是同一个字段**：

| 归属 | 位置 | 谁写 | 谁读 |
|---|---|---|---|
| **① 组实体字段** | `d.groups[].memberCount` | `recalcMemberCount()`、建组、seed、迁移脚本 | `recalcMemberCount()` 自身 |
| ② 席位快照 | `d.designatedMembers[].memberCount` | 同上 | `recalcMemberCount()` |
| ③ 成员快照 | `d.groupMembers[].memberCount` | 同上 | `recalcMemberCount()` |
| ④ **API 响应字段** | `{ memberCount }`（JSON） | `liveMemberCount()` 实时算 | 前端 3 处展示 |

**本报告只针对 ①（`groups.memberCount`）**。前端读的是 ④，是 engine 算好后下发的，不是直读 ①。

---

## 二、内部访问（同模块内，合法）

### 2.1 `shared/engine.js` —— 唯一真正读 ① 的地方

| 位置 | 上下文 | 引用方式 | 性质 |
|---|---|---|---|
| **`engine.js:997`** | `recalcMemberCount()` 内部 | `if (g.memberCount !== n) { g.memberCount = n; ... }` | **内部读写**，比对后回写 |

**这是全仓唯一直接读取 `groups.memberCount` 的代码**，且它做的就是「把我算出的 n 与存量比一下，不同就改」，属于该字段的**维护者本身**。

### 2.2 已改为实时计算的四处（现在不读 ① 了）

| 位置 | 原写法 | 现状 |
|---|---|---|
| `engine.js:1230` | `g.memberCount \|\| 0` | `liveMemberCount(g.code)` |
| `engine.js:1406` | `designatedIds().length \|\| g.memberCount \|\| 0` | `liveMemberCount(code)` |
| `engine.js:2859` | `detail.length \|\| g.memberCount \|\| 0` | `liveMemberCount(g.code)` |
| `auth.js:shapeRecord` | `? 10 :` | `ctx.liveMemberCount()` |

`engine.js:934-936`、`1229`、`1405`、`2856` 中的 `g.memberCount` 字样**全在注释里**（说明历史写法），不是活代码。

### 2.3 `shared/seed.js` —— 只写不读

| 行 | 内容 |
|---|---|
| `242` | `memberCount: 10`（种子常量） |
| `285` / `298` | `memberCount: memberIds.length`（建种子组时） |

**三处全是写入**，无读取。

---

## 三、跨模块 / 跨层外部直读（需登记）

### 3.1 【最值得处理】`scripts/migrate_m3_seats.mjs` —— 绕过 engine 直连云端

| 项 | 内容 |
|---|---|
| **位置** | `scripts/migrate_m3_seats.mjs:309-310`、`326`、`334`、`336`、`484` |
| **引用方式** | `g.memberCount === SEATS_AFTER` / `groupPatches.push({ row: g, before: g.memberCount })` / `p.row.memberCount = SEATS_AFTER` |
| **数据来源** | 经 `CloudStore`（`:65` 导入）**直连云端**，不走 `OpsEngine` |
| **性质** | **跨层外部直读 + 直写** |

**它的实际逻辑**（`:306-311`、`:336`）：

```js
for (const g of data.groups) {
  if (g.memberCount === SEATS_AFTER) continue;   // 已经是 10 的跳过
  groupPatches.push({ row: g, before: g.memberCount });  // 其余全部收集
}
...
for (const p of plan.groupPatches) p.row.memberCount = SEATS_AFTER;  // 一律改成 10
```

**凡是 `memberCount ≠ 10` 的组，全部被强制改成 10。** `SEATS_AFTER` 来自「席位 7 → 10」的历史假设，不按实际席位算。

#### 实证：1 人组会被错标成 10 人

```
新建组 PG-031（仅项目管理员）  真实席位 = 1  groups.memberCount = 1
套用 ⑤ 逻辑后               groups.memberCount = 10   ← 被硬改
                           实际席位 = 1              ← 真实仍是 1
                           两者一致 = false
```

#### 影响范围：**只污染冗余字段，不影响接口**

实测确认方案 B 挡住了这个污染：

```
污染后 groups.memberCount = 10 | 真实席位 = 1
接口返回   memberCount = 1        ← 实时计算，未受污染影响
```

**所以危害是「数据不一致」而非「显示错误」**，严重度从 P2 降为 **P3**：

- 前端/接口：✅ 不受影响（走 `liveMemberCount`）
- 直接查库 / DBA 排查：❌ 会看到错误的 10，误导判断
- 若将来有人改回读存量字段：❌ 立刻变成真实的显示 bug

**建议**：
1. 给脚本加运行前置检查——检测到任一组的实际席位数 ≠ 10 时拒绝执行
2. 或在文件头标注「仅 M3 时期使用，之后禁止重跑」
3. 根本解法：把 `p.row.memberCount = SEATS_AFTER` 改为按实际席位写入

### 3.2 `public/v2/skeleton.js` —— 读 API 响应，非读实体

| 位置 | 上下文 | 引用方式 | 实质 |
|---|---|---|---|
| `2272` | `getCtx()` 组装页面上下文 | `memberCount: g.memberCount` | 读 `GET /api/groups` 响应 |
| `2501` | 组列表行渲染 | `g.memberCount + ' 席'` | 同上 |
| `4127` | 屏 10 工作台 KPI | `Number(mb.memberCount) \|\| 0` | 读 `GET /api/v2/groups/{code}/members` 响应 |

**这三处读的是 API 响应字段 ④，不是数据库里的 ①。** 由于 engine 已改为实时计算，它们拿到的必然是真实席位值。

**但仍有一个隐患**：`skeleton.js:4127` 的 `Number(mb.memberCount) || 0` —— 若响应里没有该字段（例如后端改契约），会静默显示「0 人」而非报错。这是**前端对未知的降级**，不是直读问题，但值得登记。

### 3.3 `public/app.js` —— 读 API 响应，非读实体

| 位置 | 上下文 | 引用方式 | 实质 |
|---|---|---|---|
| `1826` | v1 组列表 | `x.memberCount !== null && !== undefined ? ... : '仅数量'` | 读 `/api/groups` 响应 |
| `2187` | 组详情提示条 | `g.memberCount !== undefined ? ... : (m.total \|\| 0)` | 读 EP-14 响应；**缺字段时回退到 `m.total`** |
| `2436` | 只读核验结果表 | `g.memberCount === undefined ? '—' : g.memberCount` | 读核验票据响应（`engine.js:1406`） |

**注意 `2187` 的兜底**：`m.total || 0` —— 若 `memberCount` 缺失，会显示成员明细的 `total`（那是「明细条数」，语义上恰好等价，但属于隐式依赖）。

### 3.4 测试与验证脚本

| 文件 | 性质 |
|---|---|
| `tests/test_group_lifecycle_v2.mjs:125` 等 30 处 | 测试断言，读 `engine.d.groups` 或 API 响应 |
| `tests/test_member_count_live_v2.mjs`（26 处） | 方案 B 专项：**故意污染 ① 后断言不读它** |
| `tests/test_member_count_warn_v2.mjs`（25 处） | A′ 告警机制测试 |
| `scripts/verify_membercount_20261208.mjs:75` | 复现脚本，直接操作 `engine.d.groups` |

**这些是「刻意直读」的验证工具**——它们读 ① 正是为了证明生产代码不读它。属合法用途。

---

## 四、汇总表

| 编号 | 文件:行 | 读取对象 | 归属 | 类别 | 影响 |
|---|---|---|---|---|---|
| — | `engine.js:997` | `groups.memberCount` | ① | **内部** | 无（字段维护者自身） |
| **E-1** | `migrate_m3_seats.mjs:309,310,326,334,336,484` | `groups.memberCount` | ① | **跨层外部直读写** | **P3**：会把非 10 人的组硬写成 10，污染冗余字段；接口不受影响（已实测） |
| E-2 | `skeleton.js:2272,2501,4127` | API 响应 | ④ | 跨层（前端） | 值正确；`4127` 缺字段时静默显示 0 |
| E-3 | `app.js:1826,2187,2436` | API 响应 | ④ | 跨层（前端） | 值正确；`2187` 缺字段时回退 `m.total` |
| E-4 | `seed.js:242,285,298` | — | ①②③ | 只写 | 无 |
| E-5 | tests / verify 脚本 | `groups.memberCount` | ① | 测试直读 | 合法（用于证明不依赖） |

---

## 五、结论

**核心结论：生产代码中不存在「把 `groups.memberCount` 当权威值读取」的外部直读。**

理由：

1. `groups.memberCount` 现在只有 `recalcMemberCount()` 自己读（`engine.js:997`），且只用于比对后回写
2. 所有对外暴露的 `memberCount` 都经 `liveMemberCount()` 实时算出
3. 前端 3 个文件共 6 处读取，读的都是 **API 响应**，不是数据库字段

**唯一需要处理的外部直读是 E-1（迁移脚本）**：

- 它经 `CloudStore` 直连云端，把 `groups.memberCount` 硬写成常量 10
- 该常量源于「席位 7 → 10」的历史假设，**不按实际席位算**
- 已实测：1 人组跑该脚本会被标成 10 人，与真实席位不一致

**但危害被方案 B 挡住了**：

```
污染后 groups.memberCount = 10 | 真实席位 = 1
接口返回   memberCount = 1        ← 实时计算，不受影响
```

所以定性为 **P3（数据不一致）**，不是显示 bug：

- 接口/前端 ✅ 不受影响
- 直接查库 / DBA 排查 ❌ 会看到错误的 10
- 若将来有人改回读存量字段 ❌ 立刻变成真实 bug

**建议**：给 `migrate_m3_seats.mjs` 加运行前置检查（检测到实际席位 ≠ 10 时拒绝执行），或把 `p.row.memberCount = SEATS_AFTER` 改为按实际席位写入。

---

## 六、排查边界

| 项 | 状态 |
|---|---|
| `shared/`、`server/`、`public/`、`scripts/`、`tests/` 全部 `.js`/`.mjs` | ✅ 已扫 |
| `docs/` 内的 `.md` 提及 | 未计入（文档非代码） |
| `data/store.json` 内的实际数据 | 未计入（数据非代码） |
| 运行时通过 `eval` / 动态属性名读取 | 无此类代码，已确认 |

---

**报告版本**：v1 · 2026-12-08
**关联**：`docs/方案B落地说明_memberCount实时计算_20261208_v1.md`
