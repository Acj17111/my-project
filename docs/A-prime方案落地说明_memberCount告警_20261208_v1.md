# A-prime（A′）方案落地说明：memberCount 缺失告警

| 项目 | 内容 |
|---|---|
| 落地时间 | 2026-12-08 18:50（GMT+8） |
| 提交 | `b6efb07` |
| 方案 | A-prime —— 保留兜底值，抽常量 + 加告警 |
| 改动文件 | 新增 `shared/member_count_warn.js`；改 `shared/auth.js`、`shared/engine.js` |
| 新增测试 | `tests/test_member_count_warn_v2.mjs`（11 条） |
| 测试结果 | 全量 670 项，失败 0 |

---

## 一、A-prime 要解决什么

原代码（`shared/auth.js:157`）：

```js
r.memberCount = r.memberCount == null ? 10 : r.memberCount; // M3：席位 7 → 10
```

| 问题 | A-prime 的处理 |
|---|---|
| ① 10 是散落魔数，席位改 11 时不会跟着变 | 收为 `LEGACY_MEMBER_FALLBACK` 常量，一处定义 |
| ② 缺失被静默伪装成正常值，无法监控 | 缺失时**必发告警**，进日志 + 进审计 |
| ③ 与 `engine.js:1114` 的 `\|\| 0` 口径冲突 | 告警内容记录 `fallback` 与 `actualValue`，差异在日志里可见 |

**A-prime 刻意不改返回值类型** —— 仍是 `number 10`。原因见第四节。

---

## 二、告警三要素

### 2.1 触发条件

```js
if (r.memberCount == null) { ... }   // shared/auth.js
```

| 情况 | 是否告警 | 说明 |
|---|---|---|
| `memberCount === null` | ✅ 告警 | 显式清空 |
| `memberCount === undefined` | ✅ 告警 | 字段缺失（迁移漏写） |
| `memberCount === 0` | ❌ 不告警 | 0 是合法值（空组），不是缺失 |
| `memberCount === 10` | ❌ 不告警 | 正常数据 |

**去重规则**：同一「组编号 + 场景」在 **10 分钟**内只投递一次。

```
key = `${groupKey}::${scene}`，Map 存在进程内存
```

**为什么必须去重**：一次列表请求处理 30 行，若每行都报，一次请求就是 30 条审计，把有效记录挤掉（`audit` 上限 500 条，`engine.js:1375`）。按组去重后，30 组各报一次仍可能偏多，但这是"首次必报"与"不刷屏"的折中——且实际只有**数据真缺失的组**才会报。

### 2.2 告警内容

`buildWarning()` 返回的结构：

| 字段 | 示例值 | 用途 |
|---|---|---|
| `action` | `MEMBER_COUNT_MISSING` | 日志/审计检索键 |
| `level` | `WARN` | 分级 |
| `groupKey` | `PG-001` / `(unknown)` | 定位到组；缺失时安全回退 |
| `resource` | `groups` | 哪个资源触发 |
| `role` | `OWNER` | 请求者角色 |
| `scene` | `shapeRecord` | 触发场景 |
| `fallback` | `10` | 实际兜底值（来自常量） |
| `actualValue` | `10` | 返回给调用方的值 |
| `source` | `shared/auth.js:shapeRecord` | **可追到代码位置** |
| `message` | 见下 | 人读 |
| `hint` | 见下 | 排查指引 |
| `at` | ISO 时间戳 | 何时发生 |

**message 示例**：

```
MEMBER_COUNT_MISSING：组 PG-001 的 memberCount 缺失，已按常量兜底为 10
（resource=groups role=OWNER）。兜底值不是真实人数，请检查该组的
groups / designatedMembers / groupMembers 三处数据。
```

**hint 内容**（排查顺序 + 修复动作）：

```
排查顺序：① 该组记录是否存在；② groups.memberCount 是否被某次迁移清空；
③ 该组席位字段（ownerId/designId/...）是否齐全。
修复后调用 engine.recalcMemberCount(code) 回填。
```

### 2.3 触发后的处理方式

| 处理 | 实现 |
|---|---|
| **返回值** | 仍为 `number 10`（来自常量），契约不变 |
| **兜底标记** | 额外加 `memberCountFallback = true`，让调用方区分「真实 10」与「兜底 10」 |
| **投递 1：审计** | `engine.js:shapeV2` 注入 `onMemberCountMissing` → `audit('MEMBER_COUNT_MISSING', null, groupKey, detail)` |
| **投递 2：日志** | 未注入回调时默认 `console.warn` |
| **容错** | 回调抛错被 `emitWarning` 内 try/catch 吞掉，不影响主流程 |

**审计为什么 `principal` 传 `null`**：这是**系统自身发现数据异常**，不是某个用户做的动作。传 null 后审计记为 `anonymous/PUBLIC`，`detail` 里写明 `resource`/`role`，避免污染「谁改了什么」的语义。

**审计 detail 只写精简信息**，不写整包 message：

```
resource=groups role=OWNER fallback=10 source=shared/auth.js:shapeRecord
```

原因：`detail` 过大会挤掉有效审计记录。

---

## 三、实现结构

```
shared/member_count_warn.js        （新增，约 140 行）
  LEGACY_MEMBER_FALLBACK = 10
  WARN_ACTION / WARN_TTL_MS
  shouldWarn()      去重判断
  buildWarning()    组装载荷
  emitWarning()     投递（回调优先，否则 console.warn）
  warnIfMissing()   一步完成
  _resetWarnState() 测试用清空

shared/auth.js:shapeRecord
  if (r.memberCount == null) {
    warnIfMissing({...onWarn: ctx.onMemberCountMissing})
    r.memberCount = LEGACY_MEMBER_FALLBACK
    r.memberCountFallback = true
  }

shared/engine.js:shapeV2
  注入 onMemberCountMissing → this.audit(...)
```

**为什么把告警抽成独立模块**：`shapeRecord` 是纯脱敏函数，逐行调用的热路径，不该持有 `engine`、也不该直接写审计。抽出去后，`auth.js` 只负责「发现 + 按常量兜底」，告警的去重/投递/节流集中管。

---

## 四、为什么不返回 null（A-prime 与方案 A 的分界）

排查时逐行核对了前端消费点：

| 位置 | 代码 | 遇 null 的行为 |
|---|---|---|
| `public/app.js:2436` | `g.memberCount === undefined ? '—' : esc(...)` | 判的是 `undefined`，**null 会渲染成 "null" 字样** |
| `public/v2/skeleton.js:4127` | `Number(mb.memberCount) \|\| 0` | **null → 0，显示「0 人」** |

后者尤其严重：把「未知」错报成「确认为零」，**比显示 10 更糟**。

A-prime 保持 `number` 类型，前端零改动、契约零变更。若将来要改为 `null`（方案 A）或实时计算（方案 B），必须先把这两处前端修掉。

---

## 五、排查中修正的一个认知

**原先判断**：`/api/groups` 列表会走 `auth.js` 的兜底分支。

**实测不是**：`engine.js:2807` 的 `memberCount` 取自 `designatedIds().length || g.memberCount || 0`，数据缺失时会被**席位算出的真值覆盖**，根本进不到兜底。

**真正会走兜底的路径**：EP-14 **单条详情** `GET /api/groups/{code}`（`engine.js:2851`），它把整个组记录展开传给 `shapeV2`。

实测确认：

```
GET /api/groups/PG-001（业主，已清空 memberCount）
  memberCount = 10
  memberCountFallback = true
  审计告警 = 1 条
```

测试已改为打单条详情端点。

**这也意味着 P2-1 的实际影响面比原报告判断的小** —— 列表页不受影响，只有详情页会暴露兜底值。

---

## 六、验证

### 6.1 新增 11 条测试

| 类别 | 用例 |
|---|---|
| **触发条件** | 常量与动作名固定 |
| | 缺失才报（用 `warnIfMissing` 语义验证） |
| | 去重：TTL 内不重复、不同组各自报、超 TTL 重报 |
| **告警内容** | message/hint/source/fallback/组编号齐全 |
| | 缺失组编号安全回退为 `(unknown)` |
| **处理方式** | 回调调用一次，且回调抛错不影响主流程 |
| | 兜底值保持 `number 10` + 带 `memberCountFallback` |
| | **数据正常时不误报**（列表 30 行 + 详情逐条检查） |
| | 缺失时写审计，两次请求只 1 条（去重） |
| | ADMIN 不受影响（看到缺失本身，不触发告警） |
| **真实 HTTP** | 业主请求详情，返回 10 + 兜底标记 |

**「不误报」这条最关键**：30 组数据正常，若判断条件写成 `!== 10`，每次请求都会刷 30 条告警——**比没有告警更糟**。

### 6.2 反向验证（两次，均已还原）

| 破坏 | 结果 |
|---|---|
| 回退成旧写法（无告警、无标记） | **3 项红**（7/9/11） |
| 去掉去重判断 | **2 项红**（3/9） |

### 6.3 全量

```
npm test：670 项，失败 0（原 659 + 11）
```

---

## 七、A-prime 的遗留（下一步）

A-prime 是**过渡方案**，它让问题「可见」，但兜底值仍可能不等于真实人数。

| 遗留项 | 后续动作 |
|---|---|
| 兜底值可能不等于真实值 | 转方案 B：改为 `designatedIds().length` 实时计算 |
| 与 `engine.js:1114` 的 `\|\| 0` 仍不一致 | 方案 B 一并消除（两处都走同一口径） |
| 去重表在进程内存，重启即清空 | 可接受（重启后首次必报）；若需跨重启可落盘 |

---

**文档版本**：v1 · 2026-12-08
**关联**：`docs/memberCount字段排查报告_20261208_v1.md`、`docs/P2-1评估_魔数10改为null_20261208_v1.md`
