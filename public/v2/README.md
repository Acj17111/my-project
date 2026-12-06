# public/v2 · 48 屏路由骨架（+ 屏 01/16 垂直切片）

本目录是**独立**的第二套前端，与旧的 `public/index.html` + `app.js` + `styles.css` 完全隔离，旧文件一行未改。

## 当前状态

| 屏 | 状态 | 接口 |
|---|---|---|
| 屏 01 登录与身份选择 | **已接真实数据** | `POST /api/auth/login` |
| 屏 03 我的 · 账号与权限 | **已接真实数据** | `GET /api/auth/me`、`GET /api/notifications` |
| 屏 04 项目组总览 | **已接真实数据** | `GET /api/groups/stats`、`GET /api/groups` |
| 屏 07 角色准入审核 | **已接真实数据** | `GET /api/admin/accounts`（67 条，**不是** `/api/admin/users` 的 6 条） |
| 屏 09 归档查核与一键清理 | **已接真实数据**（封存链路在隔离实例验证，4174 云端未执行） | `GET /api/archives/types`、`GET /api/archives?projectId=`、`POST /api/admin/archive/scan`、`POST /api/archive/seal/preview`、`POST /api/archive/seal`（**无 clean 端点**，封存=打包+清理） |
| 屏 10 项目组工作台 | **已接真实数据** | `GET /api/groups?projectId=`、`GET /api/v2/groups/{code}/members`、`GET /api/notifications`、`GET /api/flow/{projectId}` |
| 屏 11 组内成员与业主自聘 | **已接真实数据** | `GET /api/groups/{code}/members`、`GET /api/people/search?projectId=` |
| 屏 12 管理合同与平台租约 | **已接真实数据**（PMA 只读：写归口 ADMIN/OWNER） | `GET/POST /api/flow/contracts?type=project_contract`、`/{id}/sign` |
| 屏 13 在线交易与多方议价 | **已接真实数据**（PMA 恒空：C7 定向隔离；发送归口 DESIGN/ADMIN） | `GET/POST /api/flow/quotes`、`/{id}/(reply|negotiate|finalize)` |
| 屏 14 竣工归档申请 | **已接真实数据**（建档归 9 类写矩阵，PMA 提交走工单） | `GET /api/archives`、`POST /api/archives`、`POST /api/service/chat` |
| 屏 15 平台协同 · @工单 | **已接真实数据**（@ 只是正文文本，无 mentions 字段） | `GET/POST /api/service/chat`、`GET /api/notifications` |
| 屏 16 业主工作台 · AI 反馈 | **已接真实数据** | `GET /api/overview` |
| 屏 17 项目资料 · 版本锁定 | **已接真实数据** | `GET /api/archives?projectId=&type=drawings` |
| 屏 19 材料合约 · 分级解锁 | **已接真实数据**（未签=锁定态+「合约生效后可见」，签署后解锁脱敏手机号） | `GET /api/flow/contracts?type=material_contract`、`GET /api/v2/contracts/{id}/readonly`、`POST /api/v2/contracts/{id}/unlock` |
| 屏 21 项目交流 · @项目管理员 | **已接真实数据**（群消息走 v1 留言板：PMA/AI 恒 403，组内账号只读且为 0 条；私信/呼叫全角色可用） | `GET/POST /api/messages`、`GET/POST /api/dm/messages`、`POST /api/calls` |
| 屏 23 设计工作台 | **已接真实数据** | `archives` + `GET /api/changes?projectId={旧项目id}` + `progress` |
| 屏 24 监理验收工作台 | **已接真实数据** | `GET /api/progress?projectId={旧项目id}`、`archives?type=documents` |
| 屏 27 平台治理 · 审计与安全 | **已接真实数据** | `GET /api/admin/audit`（最新 100 条） |
| 屏 28 工程预算窗口 · 总览 | **已接真实数据** | `GET /api/v2/budget/windows?projectId=`、`/api/v2/budget/tiers` |
| 屏 29 三档预算方案与定档 | **已接真实数据（定档写入未上线）** | `GET /api/v2/budget/tiers` |
| 屏 33 报价清单拆分与查漏 | **已接真实数据**（真实库无 CONFIRMED 预算书 → 空态是常态；拆分 AI、发送 DESIGN） | `GET /api/v2/budget/books`、`POST /{id}/(split|unsplit)`、`POST /api/flow/quotes` |
| 屏 34 材料预算窗口 · 协商 | **已接真实数据**（金额按 `amountSource` 分口径，`segments=null` 时不画四段） | `GET /api/v2/budget/windows`、`GET/POST /api/flow/quotes`、`POST /{id}/negotiate` |
| 屏 35 材料合同 · AI 拟稿与签署 | **已接真实数据**（AI 资料员只读：建单/签署按 `archiveWriteRoles` 置灰；逐方 `signature` 到齐才生效） | `GET/POST /api/flow/contracts?type=material_contract`、`POST /api/v2/contracts/{id}/signature` |
| 屏 36 材料合同档案 · 只读 | **已接真实数据**（`downloadable` 恒 false → 不画下载按钮；`readonlyNotice` 显式展示） | `GET /api/v2/contracts/{id}/readonly`（**GET**，POST 返回 405）、`GET /api/flow/contracts?type=material_contract` |
| 屏 37 劳务预算窗口 · 协商 | **已接真实数据**（与屏 34 同一份实现，只换 `windowType`） | 同上 |
| 屏 38 劳务协议 · AI 拟稿与签署 | **已接真实数据**（与屏 35 同一份实现，只换 `type=labor_agreement`；应签方业主 + 施工方） | `GET/POST /api/flow/contracts?type=labor_agreement`、`POST /api/v2/contracts/{id}/signature` |
| 屏 39 劳务协议档案 · 只读 | **已接真实数据**（与屏 36 同一份实现，只换 `type`） | `GET /api/v2/contracts/{id}/readonly`、`GET /api/flow/contracts?type=labor_agreement` |
| 屏 40 开工流程与开工报告 | **已接真实数据**（C2 门禁 409 原文透传；报告归 CONTRACTOR/ADMIN、图纸归 ADMIN/DESIGN） | `GET /api/flow/{projectId}`、`GET/POST /api/flow/plans?kind=START_REPORT`、`POST /api/flow/start`、`POST /api/archives` |
| 屏 46 角色权限矩阵 | **已接真实数据** | `GET /api/v2/meta/permission-matrix` |
| 屏 47 文档签署与只读权限 | **已接真实数据**（签署记录读 `signatures[]`，**不读**顶层 `signerName`；水印/截屏/冻结标「未建模」） | `GET /api/flow/contracts?type=material_contract\|labor_agreement`、`GET /api/v2/contracts/{id}/readonly` |
| 屏 48 三色灯进度组件 | **纯前端组件展示**（无接口，示例值已标注） | — |
| 其余 17 屏 | 骨架（`.ph「待接入」`占位） | 见 `index.html` 每屏注释里的 `TODO: 接 …` |

## 访问方式

```
http://127.0.0.1:4174/v2/index.html        ← 必须是这个地址
```

> ⚠️ **不要用 `/v2/` 或 `/v2`**：`server/index.js` 的 `serveStatic` 对目录不做 index 解析，会落到
> 「无扩展名 → 回退 `public/index.html`」分支，打出来的是**旧单页**（HTTP 200 但内容不对）。
> 这是既有行为，本目录不改 `server/`。

## 文件

| 文件 | 职责 |
|---|---|
| `index.html` | 48 个 `<section class="unit" data-screen="NN" data-api="…">`，每屏含屏号/标题/角色 + 布局区块 |
| `screens.css` | 从 UI 套件提取的设计令牌与通用组件（390×844 屏框、card/tag/btn/banner/tier/steps/field…） |
| `skeleton.js` | ESM 入口：hash 路由 `#/s01`~`#/s48` + 翻页 + 屏级进入钩子（登录/取数） |
| `api.js` | 统一 API 客户端：token 读写、`api(path, opts)`、401 回登录、角色→落地屏映射、金额格式化 |

## 接下一屏的标准动作

1. 在 `index.html` 里把该屏要填的位置写成 `<span data-ov="key">待接入</span>`（列表用容器 `data-ov-rows="key"`）；
2. 在 `skeleton.js` 的 `enter(no, el)` 里加一个分支，写 `loadXxx(el)`；
3. 数据到位前先渲染「加载中…」（用 `.ph-load`），失败渲染「加载失败 + 重试」；
4. 需要登录的屏，把屏号加进 `AUTH_SCREENS`（未登录会被守卫打回 `#/s01`）；
5. **金额一律走 `fmtMoney(value, moneyVisible)`**，后端已按权限裁剪，前端不要自己算、不要自己判断角色。

---

## 两个已经踩过的坑（批量复制 46 屏时一定会再遇到）

### 坑 1：自写的选择器辅助函数参数顺序反了 → 事件绑定静默失效

`skeleton.js` 里的辅助函数是：

```js
// 注意参数顺序：选择器在前、根节点在后（与文件内所有调用一致）
const $ = function (sel, root) { return root ? root.querySelector(sel) : null; };
```

**现象**：路由、翻页、跳转下拉、屏标题全部正常，但屏上的按钮点了没反应；控制台看不到报错；
`window.onerror` 也抓不到（因为异常发生在模块最后一行 `onRoute()` 里，属于模块求值期异常）。

**原因**：如果把它写成 `function (root, sel)`，那么 `$('#s01-roles', el)` 里的 `root` 就是字符串
`'#s01-roles'`，执行 `root.querySelector` 直接抛 `TypeError: root.querySelector is not a function`，
`bindLogin()` 提前中断，而 `loginBound` 已经被置 `true`，于是**后续再也不重试绑定**。

**排查姿势**（比看截图有效得多）：用 CDP 订阅 `Runtime.exceptionThrown` 再操作页面：

```js
await send('Runtime.enable');
// 监听 Runtime.exceptionThrown 事件，能看到完整堆栈（含文件行号）
```

**结论**：新增屏的交互后，先确认「异常数为 0」再谈视觉。

### 坑 2：自建 mock / 静态服务没发 `Cache-Control: no-store` → 浏览器缓存住旧 module

**现象**：改了 `skeleton.js`，刷新页面却仍跑旧逻辑；改了没生效，反复怀疑代码。

**原因**：ES module 会被 HTTP 缓存命中，`?v=` 也没加，浏览器直接复用旧字节。
真实服务 `server/index.js` 的 `SECURITY_HEADERS` 已经带了 `Cache-Control: no-store`，**线上无此问题**；
但任何自己起的 mock / 静态服务都要显式补上：

```js
res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
```

排查时也可在无头浏览器里强制关缓存：
`Network.enable` → `Network.setCacheDisabled({cacheDisabled:true})`，或用全新的 `--user-data-dir` 启动。

---

## 已知缺口（不是 bug，是本目录之外的欠账）

- 屏 01「当前项目组上下文」卡仍是 3 个「待接入」：缺「当前项目组 + 席位数」端点（见 `docs/48屏与API对照表_阶段0_20261204_v1.md` 屏 01）。
- 屏 16「AI 自动反馈」卡片挂橙色「无模型·占位」标签：AI 反馈模型后端不存在，目前用 `kpi.materials / kpi.active` 计数占位，**不要把材料数当成 AI 反馈条数**。
- 屏 01 的九类身份卡选中只高亮，不决定权限：实际落地屏与所有按钮能力一律以登录返回的 `user.role` 为准。（M1 已补齐 `PROJECT_ADMIN / AI_BUDGET / AI_DOC` 三类账号，均可正常登录；本目录 21/33/34/37/40 五屏即按这三类角色实测。）

## 一条口径约定：`unit-role` 不等于角色枚举

每屏的 `unit-role`（如屏 43 的「劳务施工人员」、屏 04–08 的「平台系统管理员」、屏 03 的「通用」、屏 01 的「9 类身份」）是**屏级设计标注**，取自 48 屏套件原文，用于「套件 ↔ 骨架」逐屏核对，**不要为了追平后端枚举去改它**。

- 运行时展示用户身份，一律取 API 的 `roles[].label` / `user.role` 对应 label（屏 46 就是这么做的 → 显示「施工劳务员」）。
- 两者语义层级不同，不冲突：屏 46 走枚举（运行时）→「施工劳务员」；屏 43 走标注（设计锚点）→「劳务施工人员」。口径由 acl-analyst 裁定（枚举值改、屏级标注不改）。
- 反例警示：若为了枚举改名去动 `unit-role`，则屏 04–08 的「平台系统管理员」等一批标注都得跟着改，会制造无底洞，并在未来核对套件时产生假差异。
- **例外**：某屏若把 `unit-role` 升级成「您的角色」这类运行时展示，那一刻必须改用 API label，不能再留静态字符串。
