# memberCount 字段全部代码路径排查报告

| 项目 | 内容 |
|---|---|
| 排查时间 | 2026-12-08 18:22（GMT+8） |
| 排查范围 | 全仓 `memberCount` 出现位置（`shared/`、`server/`、`public/`、`scripts/`、`tests/`） |
| 排查方法 | 静态定位 + 构造实例实测复现 |
| 结论 | 发现 **5 处需关注**，其中 **2 处为实质缺陷**（可复现），**1 处为设计风险**，**2 处为语义模糊** |

---

## 一、memberCount 的数据结构全景

理解下面的问题，必须先看清 `memberCount` **不是单一字段**，而是在 4 个位置各存一份：

| # | 位置 | 写入者 | 用途 |
|---|---|---|---|
| ① | `groups[].memberCount` | 建组端点 / 迁移脚本 | 列表页展示（API 直接下发） |
| ② | `designatedMembers[].memberCount` | 建组端点 / 迁移脚本 | 组级席位快照 |
| ③ | `groupMembers[].memberCount` | 建组端点 / 迁移脚本 | 成员视图快照 |
| ④ | `groupMembers[].designatedMembers`（内嵌对象） | 建组端点 / 迁移脚本 | **运行时索引的真实来源** |

**运行时计算规则**（`engine.js:905` `designatedIds()`）：

对 8 类席位字段计数并去重 —— `ownerId` / `designId` / `supervisorId` / `projectAdminId` 各 1，`supplierIds` / `contractorIds` / `aiBudgetIds` / `aiDocIds` 为数组计数，末尾对 `userId` 去重。

**当前 30 组实测**：①②③④ 四处**完全一致**（0/30 不一致），`memberCount` 恒为 10。

---

## 二、问题清单

### 【P1-1】`groupMembers.designatedMembers` 缺少 `memberIds` 字段

| 项 | 内容 |
|---|---|
| **位置** | `shared/engine.js:2124-2128`（`gmRow.designatedMembers` 对象字面量） |
| **现象** | 该对象有 `ownerId`/`designId`/`supervisorId`/`supplierIds`/`contractorIds`/`projectAdminId`/`aiBudgetIds`/`aiDocIds`，**唯独没有 `memberIds`**。而同级 `dmRow`（`:2117`）有 `memberIds` |
| **为何严重** | `engine.js:796` 把 `gm.designatedMembers` 存入 `idx.membersByProjectId`，它是 `designatedIds()` 的**首选数据源**。`designatedIds()` 在无 `_flat` 时读 `dm.memberIds`（`:918`），字段缺失即读不到 |
| **实测复现** | 新建组 PG-031（`pma001`）→ `gm.designatedMembers 有 memberIds? = false` |
| **实际影响** | 当前之所以没出错，是因为 8 类席位字段仍能算出人数。但**一旦后续按 `memberIds` 增删成员**（该字段是成员快照的权威载体），运行时计数就会与 `memberIds` 脱节 |
| **为什么现有测试没抓到** | `test_group_lifecycle_v2.mjs:125` 只断言 `g.memberCount === 1`（读的是 `groups` 上的值），没有校验 `gmRow.designatedMembers` 的键完整性 |
| **建议** | 在 `gmRow.designatedMembers` 内补 `memberIds: memberIds.slice()`；或改为 `designatedMembers: { ...dmRow }` 直接复用，避免两处结构各自维护 |

---

### 【P1-2】建组后若席位变更，`groups.memberCount` 不会同步更新

| 项 | 内容 |
|---|---|
| **位置** | `shared/engine.js:2093`（建组时写 `memberCount: memberIds.length`） |
| **现象** | 建组时按 `memberIds.length` 写入，但**代码库中不存在任何"席位变更后回写 `groups.memberCount`"的路径** |
| **证据** | 全仓搜 `supplierIds =` / `contractorIds =` / `designId =` / `aiBudgetIds =` 均**无命中** —— 即席位分配写入端点尚不存在 |
| **实测复现** | 建组得 `memberCount=1`；手动给 `gm.designatedMembers` 补 owner + design 后：<br>`运行时 designatedIds = 3`，但 `groups.memberCount 仍为 1` |
| **实际影响** | ① 30 组因迁移脚本一次性对齐，问题被掩盖；② 组一旦扩容，API 列表页（读 `groups.memberCount`）与运行时计数（读席位字段）**会给出不同数字**；③ 新增"席位分配"功能时会立刻踩中 |
| **建议** | 抽出唯一的 `recalcMemberCount(groupCode)` 函数，所有席位写操作结束时调用；或把 `groups.memberCount` 降级为纯缓存，读取时一律走 `designatedIds().length` |

---

### 【P2-1】`auth.js` 对缺失 memberCount 默认填 10，会掩盖数据缺失

| 项 | 内容 |
|---|---|
| **位置** | `shared/auth.js:157` —— `r.memberCount = r.memberCount == null ? 10 : r.memberCount;` |
| **现象** | 非 ADMIN 角色读 `/api/groups` 时，若该组 `memberCount` 为 `null`/`undefined`，**直接填 10**（注释写"M3：席位 7 → 10"） |
| **实测复现** | 清空 PG-001 的 `memberCount` 后，业主视角读到 **`memberCount = 10`**（而非缺失或 0） |
| **实际影响** | ① 数据缺失被伪装成正常值，**监控与排查无法发现**；② 该默认值是硬编码 10，**与席位规则解耦** —— 若将来席位改成 11 或 9，这里不会随之变化，非管理员会长期看到错误的 10；③ 非管理员同时 `membersVisible=false`，**无法自行校验**这个数字 |
| **加重因素** | `engine.js:1114` 对同一缺失值用的是 `|| 0`（兜底为 **0**）。两处**默认值相反**（0 vs 10），同一份坏数据在不同端点会显示不同结果 |
| **建议** | 不要给魔数兜底。缺失时应显式返回 `null` 并在前端显示"—"，或直接按 `designatedIds().length` 实时计算后再下发 |

---

### 【P3-1】`engine.js:1114` 用 `|| 0` 吞掉 undefined

| 项 | 内容 |
|---|---|
| **位置** | `shared/engine.js:1114` —— `memberCount: g.memberCount || 0,` |
| **现象** | `undefined` / `null` / `0` 三种情况都被折叠为 `0` |
| **影响** | 语义丢失。"该组确实 0 人"与"该组人数未记录"在返回中无法区分 |
| **与 P2-1 的冲突** | 同是缺失，建组流程视图给 `0`，`/api/groups` 给 `10` |
| **建议** | 改为 `memberCount: g.memberCount ?? null`，或统一改为实时计算 |

---

### 【P3-2】`engine.js:1287` 三重兜底链语义模糊

| 项 | 内容 |
|---|---|
| **位置** | `shared/engine.js:1287`（只读核验票据返回）—— `memberCount: this.designatedIds(code).length \|\| g.memberCount \|\| 0` |
| **现象** | `designatedIds().length` 为 0 时会静默落到 `g.memberCount`，再落到 `0` |
| **影响** | 若该组**真的 0 人**，会去读可能过期的 `g.memberCount`；若两者都有值但不同，**优先用运行时值**（方向是对的），但读者无法从代码看出这是有意为之 |
| **建议** | 去掉 `|| g.memberCount` 这一层，运行时能算就以运行时为准；空组应明确返回 0 |

---

## 三、汇总表

| 编号 | 位置 | 类型 | 严重度 | 是否可复现 |
|---|---|---|---|---|
| P1-1 | `engine.js:2124-2128` | 结构缺失（`gmRow.designatedMembers` 无 `memberIds`） | **P1** | 是 |
| P1-2 | `engine.js:2093` | 写入路径缺失（席位变更不回写） | **P1** | 是（构造后） |
| P2-1 | `auth.js:157` | 魔数默认值掩盖缺失，且与 `engine.js:1114` 相反 | **P2** | 是 |
| P3-1 | `engine.js:1114` | `\|\| 0` 吞掉 undefined，语义丢失 | P3 | 是 |
| P3-2 | `engine.js:1287` | 三重兜底链语义模糊 | P3 | 代码可读性 |

---

## 四、当前数据状态（重要前提）

**现有 30 组没有问题。** 实测 ①②③④ 四处完全一致：

```
graphs.memberCount = designatedMembers.memberCount
                   = groupMembers.memberCount
                   = groupMembers.designatedMembers 计算值
                   = 10（全部 30 组）
不一致组数：0 / 30
```

原因：`scripts/migrate_m3_seats.mjs` 以白名单方式**一次性对齐**了 `groups` / `designatedMembers` / `groupMembers` 三处（`:85-87`）。

**所以这些问题目前是"潜在缺陷"，不是"现存错误"。** 它们会在以下场景被触发：

1. 新增"席位分配 / 成员增删"端点时（直接命中 P1-2）
2. 新建组后扩容时（命中 P1-1 + P1-2）
3. 数据迁移或洗数据导致某组 `memberCount` 丢失时（命中 P2-1，会静默显示 10）

---

## 五、复现命令

三处问题已封装为一个可重复运行的脚本，全部在临时目录内构造，不触碰 `data/store.json` 与云端数据：

```bash
node scripts/verify_membercount_20261208.mjs
```

实测输出（2026-12-08 18:25）：

```
=== P1-1：新建组的 groupMembers.designatedMembers 缺少 memberIds ===
  新组 PG-031｜groups.memberCount=1
  gm.designatedMembers 键: ownerId,designId,supervisorId,supplierIds,contractorIds,projectAdminId,aiBudgetIds,aiDocIds
  [确认] dmRow 有 memberIds
  [确认] gmRow.designatedMembers 缺 memberIds（缺陷）

=== P1-2：席位变更后 groups.memberCount 不跟随 ===
  建组时 groups.memberCount = 1
  补 2 个席位后：运行时 designatedIds = 3，groups.memberCount 仍 = 1
  [确认] 运行时计数随席位变化
  [确认] groups.memberCount 未跟随（缺陷）

=== P2-1：auth.js 对缺失 memberCount 默认填 10 ===
  原 memberCount = 10，已清空
  业主视角读到 memberCount = 10
  业主视角 membersVisible = false
  [确认] 清空后业主仍读到 10（掩盖缺失）
  [确认] 业主无法自查（membersVisible=false）

=== 结果：确认 6 项，未复现 0 项 ===
```

**6 项全部确认，0 项未复现。** 三处问题均可稳定重现。

---

## 六、排查边界

| 项 | 状态 |
|---|---|
| `shared/` 与 `server/` 内全部 `memberCount` 路径 | ✅ 已逐一核对 |
| `public/` 前端读取点 | ✅ 已核对（3 处，均为展示，不写入） |
| `scripts/migrate_m3_seats.mjs` | ✅ 已核对（迁移脚本，一次性对齐，正确） |
| 席位分配端点 | ⚠️ **尚不存在**，故 P1-2 无法在当前 API 上完整复现，靠构造数据验证 |

---

**报告版本**：v1 · 2026-12-08
**相关文件**：`shared/auth.js`、`shared/engine.js`、`scripts/migrate_m3_seats.mjs`、`tests/test_group_lifecycle_v2.mjs`
