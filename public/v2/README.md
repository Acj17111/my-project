# public/v2 · 48 屏路由骨架（+ 屏 01/16 垂直切片）

本目录是**独立**的第二套前端，与旧的 `public/index.html` + `app.js` + `styles.css` 完全隔离，旧文件一行未改。

## 当前状态

| 屏 | 状态 | 接口 |
|---|---|---|
| 屏 01 登录与身份选择 | **已接真实数据** | `POST /api/auth/login` |
| 屏 02 项目管理员激活与项目注册 | **已接真实数据**（三步进度 100% 由 `GET /api/groups` 的 `registration` 推导，前端不存状态） | `GET /api/auth/me`、`GET /api/groups`、`GET /api/v2/group/registration`、`POST /api/v2/group/registration` |
| 屏 03 我的 · 账号与权限 | **已接真实数据** | `GET /api/auth/me`、`GET /api/notifications` |
| 屏 04 项目组总览 | **已接真实数据** | `GET /api/groups/stats`、`GET /api/groups` |
| 屏 05 新建空置项目组 | **已接真实数据** | `POST /api/v2/admin/groups` |
| 屏 06 立项资料审核 | **已接真实数据** | `POST /api/v2/admin/groups/{code}/review` |
| 屏 07 角色准入审核 | **已接真实数据** | `GET /api/admin/accounts`（账号池全集，随角色扩展增长；**不是** `/api/admin/users` 固定的 6 条 v1 冻结账号） |
| 屏 08 项目启动运行 | **已接真实数据** | `POST /api/v2/admin/groups/{code}/transition`（`to:"ACTIVE"`） |
| 屏 09 归档查核与一键清理 | **已接真实数据**（封存链路在隔离实例验证，4174 云端未执行） | `GET /api/archives/types`、`GET /api/archives?projectId=`、`POST /api/admin/archive/scan`、`POST /api/archive/seal/preview`、`POST /api/archive/seal`（**无 clean 端点**，封存=打包+清理） |
| 屏 10 项目组工作台 | **已接真实数据** | `GET /api/groups?projectId=`、`GET /api/v2/groups/{code}/members`、`GET /api/notifications`、`GET /api/flow/{projectId}` |
| 屏 11 组内成员与业主自聘 | **已接真实数据** | `GET /api/groups/{code}/members`、`GET /api/people/search?projectId=` |
| 屏 12 管理合同与平台租约 | **已接真实数据**（PMA 只读：写归口 ADMIN/OWNER） | `GET/POST /api/flow/contracts?type=project_contract`、`/{id}/sign` |
| 屏 13 在线交易与多方议价 | **已接真实数据**（PMA 恒空：C7 定向隔离；发送归口 DESIGN/ADMIN） | `GET/POST /api/flow/quotes`、`/{id}/(reply|negotiate|finalize)` |
| 屏 14 竣工归档申请 | **已接真实数据**（建档归 9 类写矩阵，PMA 提交走工单） | `GET /api/archives`、`POST /api/archives`、`POST /api/service/chat` |
| 屏 15 平台协同 · @工单 | **已接真实数据**（@ 只是正文文本，无 mentions 字段） | `GET/POST /api/service/chat`、`GET /api/notifications` |
| 屏 16 业主工作台 · AI 反馈 | **已接真实数据** | `GET /api/overview` |
| 屏 17 项目资料 · 版本锁定 | **已接真实数据** | `GET /api/archives?projectId=&type=drawings` |
| 屏 18 施工计划与 AI 偏差 | **已接真实数据**（偏差=actualEnd>planEnd 或逾期未完成，按后端字段现算，**不造偏差分**；AI 归因标「规则判定」） | `GET /api/progress?projectId=`、`PUT /api/progress/{id}`（监理核定/退回）、`GET /api/changes?projectId=` |
| 屏 19 材料合约 · 分级解锁 | **已接真实数据**（未签=锁定态+「合约生效后可见」，签署后解锁脱敏手机号） | `GET /api/flow/contracts?type=material_contract`、`GET /api/v2/contracts/{id}/readonly`、`POST /api/v2/contracts/{id}/unlock` |
| 屏 20 竣工验收 · 质保起算 | **已接真实数据**（`status`/`statusLabel` 是后端按 `daysLeft` 重算的展示态；两种 409 文案分开；签署后回读组状态变「已竣工」；**不调** `archives?type=acceptance`（仅 ADMIN 可读，冻结裁决 D-03/Q-05），签署结果只取 POST 返回值） | `GET /api/warranty?projectId=`、`POST /api/v2/acceptance/sign`、`POST /api/files/upload` |
| 屏 21 项目交流 · @项目管理员 | **已接真实数据**（群消息走 v1 留言板：PMA/AI 恒 403，组内账号只读且为 0 条；私信/呼叫全角色可用） | `GET/POST /api/messages`、`GET/POST /api/dm/messages`、`POST /api/calls` |
| 屏 22 AI 智能体中心 | **已接真实数据（名册真 + 本周调用真、两项指标标「未建模」）**：「常驻智能体 10」取 `summary.total`；「本周调用」取 `weekCalls.total`（**一次 AI 初估 = 一次调用**，UTC 周一 00:00 起算，重复初估也计入），名册逐条另显 `weekCalls` 次数；「自动反馈率 / 待确认建议」仍取后端 `notModeled` 的两个词、值显示「未建模」（**不填 0、不填「—」、不编数字**）；席位 `groupsWithSeat 30` 与 `totalSeatSlots 60` 成对显示并解释「60 是席位槽不是智能体数」；`actions` 返回真实调用记录（**执行者 ≠ 触发者**），空集 → 只显示后端 `note`，**不画空表格**；**不放「确认建议」按钮**（`POST /{id}/confirm` 未实现，自然 404）；排序由后端给，前端不重排 | `GET /api/v2/agents[?projectId=]`、`GET /api/v2/agents/actions[?agentId=&projectId=]`、`POST /api/v2/budget/window/{code}/estimate`（埋点侧） |
| 屏 23 设计工作台 | **已接真实数据** | `archives` + `GET /api/changes?projectId={旧项目id}` + `progress` |
| 屏 24 监理验收工作台 | **已接真实数据** | `GET /api/progress?projectId={旧项目id}`、`archives?type=documents` |
| 屏 25 材料供应工作台 | **已接真实数据**（只读清单；`unitPrice/amount` 为 null 时显示「—」**不是 0**，`totalAmount` 为 null 显示「无权查看」） | `GET /api/materials?projectId=` |
| 屏 26 现场施工工作台 | **已接真实数据**（PUT 只改本组节点；`→DONE` 强制 100、`DONE 退回` 降到 99 一律**提交后回读**，前端不算） | `GET /api/progress?projectId=`、`PUT /api/progress/{id}` |
| 屏 27 平台治理 · 审计与安全 | **已接真实数据** | `GET /api/admin/audit`（最新 100 条） |
| 屏 28 工程预算窗口 · 总览 | **已接真实数据** | `GET /api/v2/budget/windows?projectId=`、`/api/v2/budget/tiers` |
| 屏 29 三档预算方案与定档 | **已接真实数据（定档写入未上线）** | `GET /api/v2/budget/tiers` |
| 屏 30 设计提资与 AI 初估 | **已接真实数据**（初估单价 980/1800/2450 ≠ 定档目标价 920/1720/2300，屏上并排列出；未定档 / 已确认窗口按钮置灰并说明前置；`changed:false` 提示「数值未变化」而非「已重新计算」） | `POST /api/v2/budget/window/{code}/estimate`、`GET /api/v2/budget/windows`、`GET /api/v2/budget/tiers`、`GET /api/archives?type=drawings`、`GET/POST /api/flow/plans`、`POST /api/files/upload` |
| 屏 31 四方商议 · 方案迭代 | **已接真实数据**（迭代不改生效金额：生效行恒为档位×面积，迭代表只列每轮提议 + 与生效金额差额；每轮追加不去重；`unitPrice` 正数 / `note` ≥2 字前端先挡） | `POST /api/v2/budget/window/{code}/iterations`、`POST /api/flow/quotes/{id}/negotiate`、`GET /api/changes`、`GET /api/flow/quotes` |
| 屏 32 工程预算书确认 | **已接真实数据** | `/api/v2/budget/books`、`.../approve` |
| 屏 33 报价清单拆分与查漏 | **已接真实数据**（真实库无 CONFIRMED 预算书 → 空态是常态；拆分 AI、发送 DESIGN） | `GET /api/v2/budget/books`、`POST /{id}/(split|unsplit)`、`POST /api/flow/quotes` |
| 屏 34 材料预算窗口 · 协商 | **已接真实数据**（金额按 `amountSource` 分口径，`segments=null` 时不画四段） | `GET /api/v2/budget/windows`、`GET/POST /api/flow/quotes`、`POST /{id}/negotiate` |
| 屏 35 材料合同 · AI 拟稿与签署 | **已接真实数据**（AI 资料员只读：建单/签署按 `archiveWriteRoles` 置灰；逐方 `signature` 到齐才生效） | `GET/POST /api/flow/contracts?type=material_contract`、`POST /api/v2/contracts/{id}/signature` |
| 屏 36 材料合同档案 · 只读 | **已接真实数据**（`downloadable` 恒 false → 不画下载按钮；`readonlyNotice` 显式展示） | `GET /api/v2/contracts/{id}/readonly`（**GET**，POST 返回 405）、`GET /api/flow/contracts?type=material_contract` |
| 屏 37 劳务预算窗口 · 协商 | **已接真实数据**（与屏 34 同一份实现，只换 `windowType`） | 同上 |
| 屏 38 劳务协议 · AI 拟稿与签署 | **已接真实数据**（与屏 35 同一份实现，只换 `type=labor_agreement`；应签方业主 + 施工方） | `GET/POST /api/flow/contracts?type=labor_agreement`、`POST /api/v2/contracts/{id}/signature` |
| 屏 39 劳务协议档案 · 只读 | **已接真实数据**（与屏 36 同一份实现，只换 `type`） | `GET /api/v2/contracts/{id}/readonly`、`GET /api/flow/contracts?type=labor_agreement` |
| 屏 40 开工流程与开工报告 | **已接真实数据**（C2 门禁 409 原文透传；报告归 CONTRACTOR/ADMIN、图纸归 ADMIN/DESIGN） | `GET /api/flow/{projectId}`、`GET/POST /api/flow/plans?kind=START_REPORT`、`POST /api/flow/start`、`POST /api/archives` |
| 屏 41 未签约 · 停组与禁登 | **已接真实数据**（PMA 视角停组/恢复置灰 + 「停组由平台管理员执行」；两维度显示「施工中 · 已停组」；停组期间用一次真实读请求把 403 `GROUP_SUSPENDED` 摆出来） | `POST /api/v2/group/{code}/(suspend|resume)`（仅 ADMIN）、`GET /api/flow/contracts?type=labor_agreement`、`GET /api/groups/{code}` |
| 屏 42 材料到场 · 拍照与签收 | **已接真实数据**（状态机只给「下一格」按钮，跳格 409 原文透传；`ACCEPTED` 只有业主/管理员可点，供应商看到「等待业主验收」；照片 `category=PHOTO` ≤6MB） | `GET /api/materials?projectId=`、`PUT /api/materials/{id}`、`POST /api/files/upload` |
| 屏 43 施工日报 · 三色灯卡片 | **已接真实数据**（四色灯 GREEN/AMBER/RED/**GREY=已完成**；进卡 = 本周相交 ∪ 逾期遗留，前端不二次过滤；`AHEAD`/`NOT_STARTED` 当前不产出、界面不虚构；日报 `POST /api/archive/daily` 同日重复 409 原文透传） | `GET /api/v2/group/{code}/week-cards`、`PUT /api/progress/{id}`、`POST /api/archive/daily`、`GET /api/progress?projectId=`、`POST /api/files/upload` |
| 屏 44 周进度看板 · 三色灯 | **已接真实数据**（必须带 `projectId`，缺了 400 `SCOPE_REQUIRED`；与屏 43 共用后端 `trafficLightOf`，前端只展示 `worstLight`/`lights` 不重算；overview 对本角色可见范围 0 时如实说明，不当成「没进度」） | `GET /api/v2/progress/traffic-light?projectId=`、`GET /api/v2/group/{code}/week-cards`、`GET /api/overview`、`GET /api/progress?projectId=` |
| 屏 45 监理现场与设计变更 | **已接真实数据**（驳回空意见前端先挡 + 后端 `DECISION_NOTE_REQUIRED`；已审批单据按钮消失、只留结论与意见；改单仅提出人本人且待审批） | `GET/POST /api/changes`、`PUT /api/changes/{id}`、`POST /api/v2/changes/{id}/flow`、`GET /api/progress?projectId=` |
| 屏 46 角色权限矩阵 | **已接真实数据** | `GET /api/v2/meta/permission-matrix` |
| 屏 47 文档签署与只读权限 | **已接真实数据**（签署记录读 `signatures[]`，**不读**顶层 `signerName`；水印/截屏/冻结标「未建模」） | `GET /api/flow/contracts?type=material_contract\|labor_agreement`、`GET /api/v2/contracts/{id}/readonly` |
| 屏 48 三色灯进度组件 | **纯前端组件展示**（无接口，示例值已标注） | — |

**统计：48 屏 = 46 屏已接业务接口 + 屏 01 开屏页 + 屏 48 三色灯组件展示。**

> 口径说明：屏 01 是登录前的开屏引导，不调业务接口，所以不计入「已接接口」；
> 屏 48 是纯前端组件演示。其余 46 屏（02–47）都接的是真实接口。
下表按「接口已在本目录落地」逐屏列出。全部 48 屏均已列出，无遗漏。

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

### `data-api` 的写法约定

`data-api` 是**机器可读的接口契约**，由体检脚本 `npm run verify` 解析。
必须只放 `METHOD /path`，多条用「、」分隔：

```html
<!-- 正确 -->
data-api="GET /api/archives?projectId=、POST /api/archives"

<!-- 错误：说明文字混进 data-api，体检会报 FAIL -->
data-api="GET /api/v2/contracts/{id}/readonly（GET，不是 POST）"
```

需要补充说明时，另开 `data-api-note` 属性：

```html
data-api="GET /api/v2/meta/permission-matrix"
data-api-note="现无窗口维度；仅有 5×8 资源矩阵 + 9×6 档案矩阵"
```

**为什么严格**：`data-api` 一旦混入说明，所有自动校验（接口存在性、屏-接口对照）
都无法解析，等于把这个契约废掉。2026-12-07 曾混入 5 处，已全部迁到 `data-api-note`。

---

## 接下一屏的标准动作

1. 在 `index.html` 里把该屏要填的位置写成 `<span data-ov="key">待接入</span>`（列表用容器 `data-ov-rows="key"`）；
2. 在 `skeleton.js` 的 `enter(no, el)` 里加一个分支，写 `loadXxx(el)`；
3. 数据到位前先渲染「加载中…」（用 `.ph-load`），失败渲染「加载失败 + 重试」；
4. 需要登录的屏，把屏号加进 `AUTH_SCREENS`（未登录会被守卫打回 `#/s01`）；
5. **金额一律走 `fmtMoney(value, moneyVisible)`**，后端已按权限裁剪，前端不要自己算、不要自己判断角色。


## 屏 30/31/41/43/44 五条必须知道的口径（本批新增）

1. **初估 ≠ 定档价**：`estimate` 用 `unitPriceInitial`（980 / 1800 / 2450），`GET /budget/windows` 与预算书用
   `unitPriceTarget`（920 / 1720 / 2300）。屏 30 把两个单价与差额并排显示，避免把两个数混成一个。
2. **初估不改窗口状态**：`estimate` / `iterations` 只写 `w.estimate` / `w.iterations`，`amountTotal` 永远来自
   「档位 × 面积」。屏 31 因此把「当前生效金额」独立成行，迭代表只给「某轮提议 + 差额」。
3. **迭代只在 POST 响应里下发**：`GET /budget/windows` 不含 `iterations`，刷新后无法回放历史轮次。
   屏 31 在表格下方照实说明（会用「提交后按轮次列出」），**不补假数据**。
4. **停组写 `groupStatus`、不动 `status`**：屏 41 显示「施工中 · 已停组」两个维度。`suspend`/`resume` 仅 ADMIN，
   PMA 视角两个按钮置灰并写明「停组由平台管理员执行」；停组期间写操作 403 `GROUP_SUSPENDED`，
   屏 41 用一次真实读请求（week-cards）把该错误码摆出来，解释「点了没反应」。
5. **四色灯 GREY = 已完成**：不进红黄绿统计。进卡规则 = 本周相交 ∪ 逾期遗留（逾期越久越要看得见），
   卡片数可能大于「本周计划」，前端不再按周过滤。`AHEAD` / `NOT_STARTED` 判据未定、后端不产出，界面不虚构。
   屏 43 / 44 的灯色同源（后端 `trafficLightOf`），同一节点两屏必然一致。

两条数据现实（演示时会遇到）：

- 只有 PG-001 / PG-002 绑了 `legacyProjectId`，其余组 week-cards 返回空 `cards` → 空态文案用
  **「本项目组未绑定旧工程账套」**，不写「暂无数据」。
- PG-001 的 `eng_budget` 窗口在云端是 `CONFIRMED`：此时 estimate / iterations 都会 409 `WINDOW_LOCKED`，
  屏 30/31 显示「已确认，需业主发起重议才能再议」——这是设计意图，不是故障。

---

## 屏 22 的四条硬口径

1. **有源的指标显示真实数，没源的仍写「未建模」，不许填 0。** 4 个 KPI 里「常驻智能体」取
   `summary.total`(10)、「本周调用」取 `weekCalls.total` —— 后者由
   `POST /api/v2/budget/window/{code}/estimate` **成功**时落一条 `agentCalls` 记录，
   **一次 AI 初估 = 一次调用**：`changed:false` 的重复初估也算（AI 确实又算了一遍），
   失败路径不记，Idempotency-Key 重放由引擎层短路不重复记；周界复用 `weekWindowOf` 的
   UTC 周一，不另造一套算法。「自动反馈率」「待确认建议」仍连定义都不存在，后端
   `notModeled` 只剩这两个词，屏上值一律 **未建模**：填 0 会被读成「这周真的一次都没调」，
   填「—」会被读成还在加载。
2. **执行者 ≠ 触发者。** 调用记录的 `agentId` 是本组 `aiBudgetIds` 席位上的 AI 预算员
   （不是点按钮的人），`triggeredBy` / `triggeredByRole` 单独存；席位空缺记 `null` 并计入
   `weekCalls.unattributed`，绝不拿触发者顶替。审计 `BUDGET_ESTIMATE` 按内容去重防刷屏，
   调用记录按次数如实计 —— 两者**故意不同步**，不要「顺手统一」。
3. **席位两个数必须成对出现。** `groupsWithSeat`(30) = 有 AI 在任的组数，`totalSeatSlots`(60) = 编制容量
   （组数 × 2 类席位）。单看 60 会被读成「60 个智能体」，而常驻智能体只有 10 个。屏上另用
   「各 AI 服务组数合计」做自洽核对：合计 = 60 表示没有空席位槽，少了就是有空槽。
4. **`actions` 有真实数据，`confirm` 仍不存在。** `GET /api/v2/agents/actions` 从 `agentCalls`
   读，支持 `?agentId=` / `?projectId=` 过滤、按 `at` 倒序；空集表示「还没人发起过初估」，
   只贴 note，不画空表格、不拿 audit 的人工操作凑行；`POST /api/v2/agents/{id}/confirm` 后端
   没实现（系统没有「建议」概念），所以屏上**没有**「确认建议」按钮 —— 摆一个点了 404 的按钮就是骗人。

另：名册的 `groupCodes` 只由后端从 `designatedMembers` 反查，前端不得改用账号上的 `groupIds` 快照
（那是种子落盘的轮转结果，席位增删后会漂移）；排序也是后端定（role → code），前端不重排。

---

## 屏 20 的三条硬口径（本批新增）

1. **维保状态按天数重算，不读存量字段**：`warranty.status` 落盘恒为「维保中」，响应里的
   `status`/`statusLabel` 是后端按 `daysLeft` 现算的展示态（`<0` 已过期 / `0–90` 即将到期 / `>90` 维保中）。
   前端只按 `status` 上色、取 `statusLabel` 做文案，**不建第二张中英映射**、不按分项名猜。
2. **两个 409 文案必须分开**：`ACCEPTANCE_ALREADY_SIGNED`（已签，带签署时间）与
   `NOT_IN_CONSTRUCTION`（组不在施工中）。签署本身会把组推到 `COMPLETED`，所以后端把「已签署」
   判在「非施工中」之前——屏上不要合并成一句「不能签署」。
3. **不要用档案列表显示验收单**：`ARCHIVE_MATRIX.acceptance` 仅 ADMIN 可读（冻结裁决 D-03/Q-05），
   业主/监理调 `GET /api/archives?type=acceptance` 会稳定 403。屏 20 的签署结果只取
   `POST /api/v2/acceptance/sign` 返回值；「历史上是否签过」只能由 409 推断。
   屏上已写明「验收单归档后仅平台管理员可查阅」，不让用户点了没反应。

另：后端只有「一次签署」，**没有四方签认子状态模型**（谁已签/谁待签未建模），
所以屏 20 不显示「2/4 已签」「必备资料 5/6」这类无落点的计数。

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

## 施工域（屏 18/25/26/42/45）两条必须知道的数据现实

1. **只有 PG-001、PG-002 有 `legacyProjectId`**，而 progress / materials / changes 的存量数据全挂在 `prj-001`。
   所以这五屏**只在 PG-001 下有内容**，其余 28 组是空态、写操作会被后端 400 `SCOPE_REQUIRED` 拒绝。
2. **空态必须分两种，文案不许合并**：
   - 结构上没有 → 「本项目组未绑定旧工程账套，施工数据不可用」（`legacyProjectId` 为空）；
   - 有账套但没录 → 「账套 prj-001 已绑定，但还没有进度节点 / 材料记录 / 变更单」。
   写成「暂无数据」会让人以为是没录，实际是结构上就没绑。

三个子域的状态一律显示后端下发的 `statusLabel`（中文），**前端不建中英映射表**：存量 status 落盘是中文、
写侧只收英文枚举，映射只在 `shared/engine.js` 的 `V1_STATUS_LABELS` 一处实现。

## 一条口径约定：`unit-role` 不等于角色枚举

每屏的 `unit-role`（如屏 43 的「劳务施工人员」、屏 04–08 的「平台系统管理员」、屏 03 的「通用」、屏 01 的「9 类身份」）是**屏级设计标注**，取自 48 屏套件原文，用于「套件 ↔ 骨架」逐屏核对，**不要为了追平后端枚举去改它**。

- 运行时展示用户身份，一律取 API 的 `roles[].label` / `user.role` 对应 label（屏 46 就是这么做的 → 显示「施工劳务员」）。
- 两者语义层级不同，不冲突：屏 46 走枚举（运行时）→「施工劳务员」；屏 43 走标注（设计锚点）→「劳务施工人员」。口径由 acl-analyst 裁定（枚举值改、屏级标注不改）。
- 反例警示：若为了枚举改名去动 `unit-role`，则屏 04–08 的「平台系统管理员」等一批标注都得跟着改，会制造无底洞，并在未来核对套件时产生假差异。
- **例外**：某屏若把 `unit-role` 升级成「您的角色」这类运行时展示，那一刻必须改用 API label，不能再留静态字符串。
