# 方案 B 落地说明：memberCount 实时计算，兜底值彻底移除

| 项目 | 内容 |
|---|---|
| 落地时间 | 2026-12-08 19:05（GMT+8） |
| 提交 | `ddbabeb` |
| 方案 | B —— 实时计算，不依赖任何默认值或后备值 |
| 改动文件 | `shared/engine.js`、`shared/auth.js` |
| 新增测试 | `tests/test_member_count_live_v2.mjs`（12 条）+ 改造 A′ 文件 3 条 |
| 测试结果 | 全量 682 项，失败 0（1 skip 为原有跳过项） |

---

## 一、修改范围

### 1.1 新增唯一计数入口

```js
// shared/engine.js
liveMemberCount(projectId) {
  if (projectId == null || projectId === '') return 0;
  const n = this.designatedIds(String(projectId)).length;
  return Number.isFinite(n) && n >= 0 ? n : 0;
}
```

**全系统「组里有几个人」只认这一个函数。**

### 1.2 四处兜底逐一替换

| 位置 | 原写法 | 现写法 |
|---|---|---|
| `engine.js:1230` `groupLifecycleView` | `g.memberCount \|\| 0` | `this.liveMemberCount(g.code)` |
| `engine.js:1404` 只读核验票据 | `designatedIds(code).length \|\| g.memberCount \|\| 0`（**三重兜底**） | `this.liveMemberCount(code)` |
| `engine.js:2857` EP-13 列表 | `detail.length \|\| g.memberCount \|\| 0` | `this.liveMemberCount(g.code)` |
| `engine.js:1332` members 视图 | `members.length` | `this.liveMemberCount(code)` |
| `auth.js:shapeRecord` | `r.memberCount == null ? 10 : r.memberCount` | `ctx.liveMemberCount(groupKey)` |

### 1.3 注入点

`engine.shapeV2` 向 `shapeRecord` 注入实时计算器：

```js
r = shapeRecord(resource, row, role, {
  principalRole: role,
  liveMemberCount: (code) => this.liveMemberCount(code),
  onMemberCountMissing: (w) => { /* 降级告警，见 3.3 */ },
});
```

**为什么必须注入**：`shapeRecord` 是纯脱敏函数，不持有 engine、拿不到索引。若把计数逻辑硬编进去，就会出现**第二份实现**——正是本次要消除的问题。

---

## 二、触发时机与数据来源

### 2.1 触发时机

**每次组装组数据响应时调用**，具体为：

| 时机 | 调用方 |
|---|---|
| 响应装配（`shapeV2`） | EP-13 列表、EP-14 详情、只读核验票据 |
| 端点内直接调用 | `groupLifecycleView`（建组/激活/提交）、members 视图 |
| 写入后回填 | `recalcMemberCount()`（P1-2 修复时引入，内部亦走同一口径） |

**不做缓存**。计数是「8 类席位字符串拼接 + 去重」，30 组 × 10 人的量级下开销可忽略；缓存会引入一致性风险（席位变更后缓存失效时机难保证）。

### 2.2 数据来源链

```
idx.membersByProjectId
  ↑ buildRuntimeIndex() 从 groupMembers 构建
    （缺失时回退 designatedMembers 顶层行，engine.js:794-806）
  ↓
designatedIds(projectId)
  展开 8 类席位：ownerId / designId / supervisorId / projectAdminId（各 1）
              supplierIds / contractorIds / aiBudgetIds / aiDocIds（数组）
              ＋ memberIds（成员快照）
  末尾按 userId 去重
  ↓
length = memberCount
```

**关键性质**：这条链与**权限判定**（`isDesignated`）同源。因此不会出现「数字说 10 人、权限只认 8 人」这类自相矛盾——这是方案 B 相比读存量字段的额外收益。

### 2.3 为什么不需要读 `groups.memberCount` 了

`groups.memberCount` 现在是**纯冗余字段**：

- 读：所有读取点已改为实时计算
- 写：仍由 `recalcMemberCount()` 维护（P1-2 引入），供直接查库/DBA 排查时参考

保留写入而不删字段，是为了**兼容已有数据与外部对 `data/store.json` 的直读**。若将来确认无外部依赖，可考虑移除该字段与 `recalcMemberCount()`。

---

## 三、如何证明兜底值已完全移除

### 3.1 核心难点

**只测「正常数据」是测不出来的**：

```
存量字段 = 10，实时计算 = 10
→ 无论实现读哪个，结果都是 10
→ 删掉兜底、保留兜底，测试都通过
```

所以必须构造**存量与实时值分裂**的场景。

### 3.2 采用的两种手法

#### 手法 1：清空存量（wipeStored）

```js
groups.memberCount = undefined
designatedMembers.memberCount = undefined
groupMembers.memberCount = undefined
```

断言：**仍返回真实席位数**。

若实现还在读存量 → 会得到 `undefined` 或落到某个兜底常数。

#### 手法 2：污染存量（poisonStored）

```js
三处 memberCount 全部改成 999
```

断言：**返回真实席位数，且不等于 999**。

这个手法更强——`999` 是个绝不会与真实值巧合的数字，一旦出现在响应里就直接暴露。

#### 手法 3：全组扫查

把 **30 组的存量全部污染成 999**，然后遍历列表逐条断言：

```js
for (const row of items) {
  assert.equal(row.memberCount, designatedIds(row.code).length);
  assert.notEqual(row.memberCount, 999);   // 读到被污染的存量就会是 999
}
```

#### 手法 4：造不同人数的组

既有 30 组都是 10 人，若实现里还有 `?? 10` 兜底，「刚好等于 10」会让问题隐形。

故新建 **2 人组**（仅项目管理员）与 **3 人组**（项目管理员 + 业主），断言它们分别显示 2 和 3——**兜底 10 立刻显形**。

### 3.3 唯一保留的常数与它的不可达性

`auth.js` 仍保留一处 `LEGACY_MEMBER_FALLBACK`，位于降级分支：

```js
const liveCount = ctx && typeof ctx.liveMemberCount === 'function' ? ctx.liveMemberCount : null;
if (liveCount) {
  r.memberCount = liveCount(groupKey);   // 正常链路
} else {
  warnIfMissing({...});                   // 降级分支
  r.memberCount = LEGACY_MEMBER_FALLBACK;
  r.memberCountFallback = true;
}
```

**它只在「绕过 `engine.shapeV2` 直接调 `shapeRecord`」时生效** —— 那是接入错误。

engine 内另有 4 处直接调 `shapeRecord`（`:1486` 通用列表、`:5724`/`:5740`/`:5750` 通用 CRUD）。它们走 `RESOURCES` 循环，而 **`RESOURCES` 不含 `groups`/`groupMembers`/`designatedMembers`**，故不会命中 groups 分支。

实测确认：

```
GET /api/groups           → 200（走专用端点）
GET /api/groupMembers     → 404（不在 RESOURCES）
GET /api/designatedMembers→ 404（不在 RESOURCES）
```

**已加测试守住这个前提**：若将来有人把 groups 类资源加进 `RESOURCES`，该测试立刻报警——因为那时降级分支会变成活代码，魔数 10 会重新出现。

**为什么不干脆删掉降级分支**：删掉后若真有人绕过 engine，`memberCount` 会是 `undefined`，前端 `skeleton.js:4127` 的 `Number(x) || 0` 会显示「0 人」——**把未知错报成确认为零，比告警更糟**。保留为「可观测的降级」是更安全的选择。

---

## 四、验证结果

### 4.1 新增 12 条测试

| 类别 | 用例 |
|---|---|
| **计数入口** | 与 `designatedIds` 同源，永不返回 null/undefined |
| | 边界输入（null/`''`/不存在/0/false）→ 0，不抛错 |
| | **存量改成 999 也不影响结果** |
| **各端点** | EP-13 列表：存量清空后仍为真实席位 |
| | EP-14 详情：同上 |
| | members 视图：与 seats 自洽 |
| | 建组视图：新组 = 实际席位数 |
| **全组扫查** | 30 组存量全部污染成 999，逐条断言真实值 |
| | **2 人组 / 3 人组不得显示 10** |
| **真实 HTTP** | 污染存量后两次请求结果稳定且为真值 |
| **告警** | 正常链路不产生 `MEMBER_COUNT_MISSING` |
| **守住不可达** | `RESOURCES` 不得包含 groups 类资源 |

### 4.2 反向验证（三次）

| 破坏方式 | 结果 |
|---|---|
| `liveMemberCount` 改为「优先读存量」 | **3 项红** |
| `auth.js` 停用实时计算（退回兜底） | **6 项红** |
| 第一次尝试：`designatedIds().length \|\| g.memberCount` | **未抓到** |

**第三次没抓到的原因值得记录**：`designatedIds().length` 恒 ＞ 0，`||` 右侧**永远不被求值**，注入的兜底是死代码。

换成「优先读存量」后立刻生效。这说明——**破坏点必须能真正改变输出，否则反向验证本身是无效的**。

### 4.3 全量

```
npm test：682 项，失败 0（1 skip 为原有跳过项）
```

---

## 五、A′ → B 的对照

| | A′ | B |
|---|---|---|
| 缺失时返回 | 常量 10 | **真实席位数** |
| 是否读存量 | 是 | **否** |
| `memberCountFallback` 标记 | 有 | **无（已清掉）** |
| 告警 | 每次缺失必报 | 正常链路 **0 告警**（降级分支才有） |
| 契约 | `number` | `number`（**不变**） |
| 前端改动 | 无 | **无** |
| 与 `engine.js` 其他兜底的一致性 | 冲突（0 vs 10） | **统一（同一入口）** |

---

## 六、遗留

| 项 | 说明 |
|---|---|
| `groups.memberCount` 字段仍在 | 已降级为冗余字段，仅 `recalcMemberCount()` 维护；确认无外部直读后可移除 |
| 降级分支仍在 | 依靠「`RESOURCES` 不含 groups」保证不可达，已加测试守护 |
| 无缓存 | 当前规模可忽略；若将来单页 100 组 × 50 人，可加按请求的缓存 |

---

**文档版本**：v1 · 2026-12-08
**关联**：
- `docs/memberCount字段排查报告_20261208_v1.md`
- `docs/P2-1评估_魔数10改为null_20261208_v1.md`
- `docs/A-prime方案落地说明_memberCount告警_20261208_v1.md`
