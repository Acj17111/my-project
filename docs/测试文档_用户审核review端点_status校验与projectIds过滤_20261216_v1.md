# 测试文档 · 用户审核端点 `POST /api/admin/users/{id}/review`（status 校验 + projectIds 过滤）

| 项 | 内容 |
|---|---|
| 文档编号 | TD-20261216-01 |
| 创建日期 | 2026-12-16 |
| 测试文件 | `tests/test_user_review_v2.mjs`（17 条，`node --test` 格式） |
| 被测对象 | `shared/engine.js` 用户审核端点 `POST /api/admin/users/{id}/review` 的 `status` 校验（L7790–L7792）与 `projectIds` 过滤（L7794） |
| 测试类型 | 单元测试 · API 行为（隔离引擎直连，不经 HTTP 网关） |
| 用例数 | 17 条（status 校验 7 条 + projectIds 过滤 10 条） |
| 测试结果 | **17 / 17 通过，0 失败** |
| 运行命令 | `node --test --test-concurrency=1 tests/test_user_review_v2.mjs` |
| 纳入套件 | 已纳入 `npm test`（`tests/test_*.mjs` glob）；全量 1149 条中占 `ok 1064–1080` |

---

## 1. 测试目的

用单元测试把 `POST /api/admin/users/{id}/review`（管理员审核用户注册申请）的两处核心逻辑固定下来，防止后续改动回归：

1. **status 校验**（`shared/engine.js` L7790–L7792）：审核结果只接受 `APPROVED` / `REJECTED`（`toUpperCase` 归一化、大小写不敏感），其余一律 `400 INVALID_STATUS` 且不写任何字段。
2. **projectIds 过滤**（`shared/engine.js` L7794）：仅当「`status === 'APPROVED'` 且 `body.projectIds` 是数组」时，用 `d.projects` 过滤保留存在的项目 id（不存在的丢弃）；不满足前提则保持原 `projectIds` 不变。

被测代码原文：

```js
// shared/engine.js · POST /api/admin/users/{id}/review
const status = String(body.status || '').toUpperCase();
if (!['APPROVED', 'REJECTED'].includes(status)) return ctx.fail(400, 'INVALID_STATUS', '审核结果仅支持 APPROVED / REJECTED');
if (status === 'APPROVED' && Array.isArray(body.projectIds)) u.projectIds = body.projectIds.filter((x) => this.d.projects.some((p2) => p2.id === x));
```

---

## 2. 测试范围

### 2.1 在范围内

| 项 | 说明 |
|---|---|
| `status` 校验 | 合法值 `APPROVED`/`REJECTED`、大小写归一化、非法值、空/缺失/null/undefined/0 |
| 前置判定顺序 | 非 ADMIN → 403 `ADMIN_ONLY`；不存在用户 → 404 `NOT_FOUND`（均在 status 校验之前） |
| `projectIds` 过滤 | 合法 id 保留、不存在 id 过滤、混合、全不存在、空数组、非数组、重复 id、`REJECTED` 不写、前提组合、响应对象带 `projectIds` |

### 2.2 不在范围内

- HTTP 层（网关、Header、路由解析、请求体大小限制）
- 注册/登录流程（`/api/auth/register`、`/api/auth/login`）
- 其他 `/api/admin/*` 端点（`GET /api/admin/users`、`/users/{id}/suspend` 等）
- 前端展示（`public/app.js`、`public/v2/skeleton.js` 的审核交互）

---

## 3. 测试环境与执行方式

| 项 | 值 |
|---|---|
| 运行时 | Node.js v22.23.4（项目 `>=18`） |
| 测试框架 | `node:test` + `node:assert/strict` |
| 隔离方式 | `makeEngine('user_review_')` 建独立临时 `dataDir`（`OpsEngine` 自动 seed），**不碰 `data/store.json` 与工作区** |
| 身份 | `mint(engine,'admin').token`（ADMIN）、`mint(engine,'owner').token`（非 ADMIN 对照） |
| 夹具 | `d.users` 中的 `usr-design`（`designer`）作为被审核用户；`d.projects` 中 `prj-001`/`prj-002` 为合法 id |
| 清理 | `before` 与 `after` 用 `artifactSnapshot` / `artifactRestore` 兜住工作区落盘产物 |

**执行命令**

```bash
# 单独运行本文件
node --test --test-concurrency=1 tests/test_user_review_v2.mjs

# 全量（含本文件）
npm test
```

---

## 4. 测试用例与预期结果

### 4.1 一、status 校验（L7790–L7792）— 7 条

| 编号 | 测试名称 | 输入 / 操作 | 预期结果 | 行号 |
|---|---|---|---|---|
| ① | status 校验 · APPROVED 通过：200，状态写入 APPROVED | `status:'APPROVED'`（先把 `u.status='PENDING'`） | 200；`u.status='APPROVED'`；响应 `user.status='APPROVED'` | L55 |
| ② | status 校验 · REJECTED 通过：200，状态写入 REJECTED | `status:'REJECTED'` | 200；`u.status='REJECTED'` | L64 |
| ③ | status 校验 · 小写 approved / rejected 被 toUpperCase 归一化后放行 | `approved` / `rejected` / `Approved` / `rEjected` | 4/4 均 200；`u.status` 归一化为 `APPROVED`/`REJECTED` | L72 |
| ④ | status 校验 · 非法值（PENDING/DELETE/数字等）→ 400 INVALID_STATUS，且不写状态 | `'PENDING'`/`'DELETE'`/`'APPROVE'`/`'1'`/`123`/`true`/`'APPROVED '` | 每个 → 400 `INVALID_STATUS`；`u.status` 保持 `PENDING` 不被改写 | L81 |
| ⑤ | status 校验 · 空 / 缺失 / null / undefined → 400 INVALID_STATUS | `{}` / `{status:''}` / `{status:null}` / `{status:undefined}` / `{status:0}` | 5/5 均 400 `INVALID_STATUS`；`u.status` 保持 `PENDING` | L92 |
| ⑥ | status 校验 · 非 ADMIN 调 review → 403 ADMIN_ONLY（前置权限先于 status 判定） | 用 OWNER 的 token 调 review | 403 `ADMIN_ONLY`；`u.status` 保持 `PENDING` | L107 |
| ⑦ | status 校验 · 不存在的用户 → 404 NOT_FOUND（在 status 校验之前） | 用户 id = `usr-not-exist` | 404 `NOT_FOUND` | L116 |

### 4.2 二、projectIds 过滤（L7794）— 10 条

| 编号 | 测试名称 | 输入 / 操作 | 预期结果 | 行号 |
|---|---|---|---|---|
| ⑧ | filter · APPROVED + 合法 id：保留在 d.projects 里的 id | `projectIds: ['prj-001']` | 200；`u.projectIds=['prj-001']`；响应 `user.projectIds` 一致 | L126 |
| ⑨ | filter · 不存在的 id 被过滤掉：projectIds 只保留 d.projects 中有的 | `projectIds: ['prj-001','prj-not-exist','PG-999']` | 200；只留 `['prj-001']` | L135 |
| ⑩ | filter · 混合存在/不存在：存在的保留、不存在的删除 | `projectIds: ['prj-001','nope-1','prj-002','nope-2']` | 200；只留 `['prj-001','prj-002']` | L143 |
| ⑪ | filter · 全部不存在 → projectIds 变空数组 | `projectIds: ['nope-1','nope-2']` | 200；`u.projectIds=[]` | L150 |
| ⑫ | filter · 空数组 → projectIds 置空（APPROVED + 是数组 → 执行 filter，结果 []） | `projectIds: []` | 200；`u.projectIds=[]` | L158 |
| ⑬ | filter · 非数组（字符串/null/缺省）→ 不执行 filter，projectIds 保持原值 | `'prj-001'` / `null` / 缺省 / `123` / `{a:1}` | 每个 200；`u.projectIds` 保持原值 `['prj-001']` | L166 |
| ⑭ | filter · 重复 id：filter 不去重，重复项保留 | `projectIds: ['prj-001','prj-001']` | 200；`u.projectIds=['prj-001','prj-001']`（不去重） | L178 |
| ⑮ | filter · REJECTED + projectIds → 不执行 filter，projectIds 不变 | `status:'REJECTED'` + `projectIds:['prj-002','nope-x']` | 200；`u.projectIds` 保持原值 `['prj-001']` | L185 |
| ⑯ | filter · 执行 filter 的前提：status=APPROVED 且 projectIds 为数组（缺任一不写） | ①`REJECTED`+数组；②`APPROVED`+字符串；③`APPROVED`+数组 | ①不写（`['prj-001']`）②不写（`['prj-001']`）③写 `['prj-002']` | L193 |
| ⑰ | filter · 返回的 user 对象带 projectIds（publicUser 展开） | `APPROVED` + `projectIds:['prj-002']` | 200；`body.data.user.projectIds === ['prj-002']` | L214 |

### 4.3 汇总

| 分类 | 条数 | 通过 |
|---|---|---|
| 一、status 校验 | 7 | 7 |
| 二、projectIds 过滤 | 10 | 10 |
| **合计** | **17** | **17** |

---

## 5. 维护说明

- **改动被测逻辑时**：同步更新本文件第 4 节的用例表与 `tests/test_user_review_v2.mjs` 对应断言；两处编号 ①–⑰ 一一对应。
- **新增用例**：在对应分类下追加（status 校验归第一类、projectIds 过滤归第二类），编号顺延，并补到本表。
- **断言消息可区分性**：第 ⑤ 条对 `{ status: undefined }` 的断言消息用 `body={} (status=undefined)` 标注（`JSON.stringify` 会丢弃 undefined 键，与 `{}` 显示相同），便于失败时定位。
- **隔离性**：所有用例跑在 `makeEngine` 临时 `dataDir`，不会改 `data/store.json`；`artifactSnapshot/Restore` 兜住工作区落盘。
- **纳入测试范围**：本文件命名 `tests/test_user_review_v2.mjs` 命中 `npm test` 的 `tests/test_*.mjs` glob，全量执行时自动纳入（当前全量 1149 条，本文件 17 条位于 `ok 1064–1080`）。

---

## 附录 A · 文件清单

| 文件 | 说明 |
|---|---|
| `tests/test_user_review_v2.mjs` | 本测试文档对应的 17 条单元测试 |
| `shared/engine.js` | 被测实现（L7790–L7792 status 校验、L7794 projectIds 过滤） |
| `tests/helpers_v2.mjs` | 测试辅助（`makeEngine` / `req` / `mint` / `artifactSnapshot` / `artifactRestore`） |
| `docs/测试文档_用户审核review端点_status校验与projectIds过滤_20261216_v1.md` | 本文件 |
