# Phase 1 主理人裁决记录 · v2 平台升级

> **⚠️ 历史快照说明（2026-12-09 补注）**
> 本文记录的是成文时点的状态，其中「90 组 / 201 账号 / 810 档案」等数字为**当时基线，现已过时**。
> 当前真实基线：**30 组 · 67 业务账号 · 275 档案**（端口 4174）。
> 本文保留原文不改，仅作历史参考；如需现行口径请查阅最新文档。

> 裁决人：高屋建（首席交付架构师）。裁决优先于成员专业产出原文；冲突时以本文件为准。
> 状态：D-01（兼容方向）待 system-architect 回传后补裁；其余裁决已生效，Phase 2 可据此开工。

## 已生效裁决

| 编号 | 冲突点 | 裁决 | 理由 |
|---|---|---|---|
| D-02 | 纪要第 14 条只定义「查看」，第 13 条却要求大量产出物，写权限口径缺失 | **采纳产品侧 W1~W5 最小集**：① ADMIN 对 9 类档案读写；② **写 ⊆ 读**，任何角色不得写入自己读=无的档案；③ 业务角色写需同时满足「业务归口角色 + 本项目组 `designatedMembers` 成员 + 携带正确 `projectId`」；④ 写操作沿用既有 `Idempotency-Key` + 审计 fail-closed；⑤ `acceptance` 生成/签署归 ADMIN 域。映射保持可配置，不写死在前端。 | 用户未给写口径时，最小权限原则是唯一不会破坏第 14 条读边界的解读；「写 ⊆ 读」保证任何写动作都不可能把无权限档案塞进可见链路。标【待确认 Q-04】。 |
| D-03 | 竣工验收单 `acceptance` 是否业主可见（业务直觉 vs 用户给定口径） | **维持仅 ADMIN 可读，不放宽**；业主只见「项目已竣工」状态，不见单据。同时在交付方案标【待确认】，注明若用户后续要求开放给业主，需单点改动矩阵 + 回归用例。 | 用户第 14 条逐角色列举时业主清单明确只有 8 类、不含竣工验收单；产品侧「不放宽」是唯一符合原文的解读。专家团不得替用户改需求。 |
| D-04 | 「12 步流程」与纪要第 13 条 10 个编号步骤的口径差 | **采用「10 主步 + 12 个可验收子状态」双层口径**：10 主步严格逐条对应用户原文语义，12 子状态用于状态机与验收断言；文档中必须给出两层映射表，不得丢任何原文动作。 | 用户原文是一段连续流程描述，编号是主理人转录时的切分，不是用户给定的步数硬指标；双层既保语义完整又给可测节点。 |
| D-05 | 90 项目组与账号池口径 | **采纳产品侧数字**：项目组 90（`PG-001~090`）、材料供应 25、施工人员 25、业主 90、设计 30、监理 30、内置管理员 1，合计 201 账号；每组 7 名指定成员（1 业主 + 1 设计 + 1 监理 + 2 材料 + 2 施工），`designatedMembers` **显式持久化落盘**而非运行时现算。 | 90 / 25 / 25 是用户硬指标，精确满足；其余账号数为产品侧在 A5 授权下的假设，1:1 业主便于「总价确认」唯一判定，30/30/25/25 轮转复用可验证「同账号跨组但组内隔离」。标【待确认 Q-03/Q-07】。 |
| D-06 | 首页「公司 Code / 验证入口」语义、报价清单档案归类、S-08~S-10 发起角色 | **采纳产品侧默认假设**，全部标【待确认】并在交付方案列出：公司 Code 为平台运营主体标识 + 项目组关联校验码；验证入口做「项目组编号 + 公司 Code」双因子只读核验（不暴露敏感字段）；报价清单归入定向消息 + `documents` 归档；S-08/S-09 由 CONTRACTOR 发起、SUPERVISOR/ADMIN 审核，S-10 由 ADMIN 推进（沿用既有「项目状态仅管理员推进」契约）。 | 用户未给这些细节，采纳可验证的默认实现比停工等待更合适；均需显式标注，不得伪装成用户确认过的需求。 |
| D-07 | A4 真实云凭证 / A6 上线时间、团队规模、预算、合规等级缺失 | **按「可插拔备份适配器 + 本地真实落盘 + 配置位」实现，文档明确标注未实际上云**；排期只给相对里程碑与人力假设，不给绝对日期。 | 不得虚构已上云、不得拍绝对工期。标【待确认】。 |
| D-08 | 管理员能否在普通消息列表看到他人私信 | **不能**。管理员「全部资料与全部流程」不等于「全部私信内容」；普通 `/api/messages` 列表对 ADMIN 同样只返回与本人收发相关的记录，他人私信仅以元数据形式进审计端点。 | 用户第 9 条「屏蔽第三方和非指定人员」是硬约束；A8 已在 Phase 0 冻结此口径。若把管理员设为可见方，隔离断言必然失败。 |

## D-01 补裁（架构侧回传后生效）

**裁决：采纳架构师建议「A+」= 方向 A（双层并存）+ 方向 C 的物理隔离思想 + `authorizeV2` 统一判定收口；否决方向 B（替换+映射），否决纯方向 C（全量复制）。**

- L0 冻结：v1 `MATRIX`、8 资源通用 CRUD、`shapeRecord` 旧分支、`scoped()` 一字不改，仅服务老端点 → 17 项回归零改动。
- L1 新增：v2 端点走新集合与 `ARCHIVE_MATRIX`（54 格单点实现），不新增 `/api/v2/*` 前缀。
- L2 叠加：仅 `POST /api/messages` 带 `toUserId`、`GET /api/messages?box=...`、单条命中 `directMessages` 三种触发条件，且**必须置于 `RESOURCES` 通用 CRUD 循环之前**；不带 `toUserId` 原样落 v1 留言板。
- 隔离：定向私信物理写入 `directMessages`，不进 v1 `messages` → D-08 由数据结构天然保证。
- 收口：所有 L1 端点强制经 `authorizeV2(engine, ctx, spec)`，禁止端点内散写可见性判断。

**理由**：方向 B 会推翻 17 项回归的路径/errCode/字段裁剪断言，须重写既有测试，违背硬约束；纯 C 需复制统一响应、幂等、审计 fail-closed、脱敏、认证门禁五套机制，与「单一 `engine.route()` 分发链」既有资产相悖。A+ 同时满足产品侧 5.6 五条不可让渡约束，且把「两套判定易漏放」这一核心风险收敛到单点。

## T-xx 待定项主理人裁决（Phase 2 按此执行）

| 编号 | 裁决 |
|---|---|
| T-03 | **禁用 `application/zip`**（架构 §4.7 白名单含 zip 与 T-03 默认假设「zip 暂不允许」矛盾，以本裁决为准，安全优先，避免可执行/压缩包绕过）。单文件 ≤6MB 二进制 / base64 ≤8MB；MIME 白名单 = `image/png\|jpeg\|webp\|gif`、`application/pdf`、`application/msword`、`application/vnd.openxmlformats-officedocument.*`、`application/vnd.ms-excel`、`text/plain`；本期不引入 multipart。 |
| T-05 | v1 `projects` 两个演示项目保持 L0 冻结；90 组为 v2 独立业务上下文。`legacyProjectId` 仅建立 `PG-001 → prj-001`、`PG-002 → prj-002` 两条演示映射，其余为空。**封存计时以组级 `flowStates.completedAt` 为准，不得依赖 v1 `projects.status`**（否则 90 组共享 2 个状态会导致封存误触发）。 |
| T-09 | `/api/health.users` 保持 v1 语义 = 6；201 账号统计放新增 `accounts.total=201`。QA 按 `accounts` 断言，不按 `users`。 |
| T-10 | **非 ADMIN 不下发他人 userId 全量**：`GET /api/groups` 的 `items[].designatedMembers` 对非 ADMIN 必须省略或为 `null`，只给 `memberCount` + 本人角色摘要；成员明细只走 EP-15 且限本组指定成员。§4.5 EP-13 契约表中的 `designatedMembers:{...}` 仅对 ADMIN 成立。QA 须断言此点。 |
| T-13 | 采纳 D-02 W1~W5，并把 `ARCHIVE_WRITE_ROLES` 落为配置化常量，具体映射冻结如下（均满足「写 ⊆ 读」）：`ADMIN` 9 类全写；`OWNER` 仅 `project_contract`/`material_contract`/`labor_agreement`（签署）；`DESIGN` 仅 `drawings`/`documents`/`budget`；`SUPERVISOR` 仅 `documents`/`warranty`；`SUPPLIER` 仅 `material_contract`/`settlement`（回传）；`CONTRACTOR` 仅 `labor_agreement`/`settlement`（回传）；`acceptance` **仅 ADMIN** 可写。所有写另需满足「本组指定成员 + 正确 projectId + Idempotency-Key + 审计」。 |
| T-02 | 验证入口 = 公司 Code + 项目组编号双因子只读核验，短时效票据（300s）仅可用于脱敏摘要白名单，**不发放会话、不替代登录、不返回业务资料**；`shareToken` 为可选第三因子。 |
| T-04 | 200 个内置指定成员账号默认 `APPROVED`、不可自助注册（自助注册仍写 `users` 且 `PENDING`）；本期不提供改密；停用仅作用于 v1 `users` 演示账号。 |
| T-12 | 9 类档案每类至少 1 条演示数据，**含仅 ADMIN 可见的 `acceptance`**，以支撑 54 格参数化断言。 |
| T-15 | QA 报告须记录压测机配置（CPU/内存/Node 版本/并发模型）后给实测 P95，不得给无基线的绝对值承诺。 |
| T-16 | **本期不新增 CSP 响应头**（避免 `style-src` 误伤前端内联样式、破坏 6 项 UI 回归）；登记为后续安全加固项，写进交付方案风险清单。 |
| T-18 | EP-06 / EP-17 / EP-30 / EP-66 四个可选端点**纳入本期**。 |
| T-01/T-06/T-07/T-08/T-11/T-14/T-17 | 采纳架构侧默认假设：本地模拟备份且 `uploadedToCloud:false`、`lang='zh-CN'` 不支持即手动输入、5s 短轮询、本期禁止 LLM、客服工单并入 `serviceChats`、仅追加 `viewport-fit=cover` 不做 PWA、文档按 D-04 双层口径统一措辞。 |

## 主理人核验补充（架构侧抽样）

- §0.2 文件边界冻结表与 Phase 0 冻结口径一致；§0.3 依赖方向单向无环（`flow.js` 不 import `engine.js`）。✅
- §附录 C 跨文件导出契约给出 12 条硬约定，`store.js` 必须再导出 `createSeed`（否则 `engine.js` 现有 import 解析失败、17 项回归全挂）——已列为 Phase 2 第一优先级。✅
- §4.3~4.7 API 契约逐条给出 method/path/入参/出参/权限/错误码/幂等，可直接编码。✅
- 发现并裁决 1 处文档内部矛盾（T-03 zip 白名单，见上表）。⚠️
- 发现 1 处契约表述含糊（EP-13 非 ADMIN 的 `designatedMembers` 下发范围，已由 T-10 裁决收口）。⚠️

## 架构侧二次修订确认（集成阶段必查）

架构师在回传后主动修订了 `docs/phase1_architecture_20261205_v1.md`（1441 → 1443 行），主理人已抽样核验改净，以下三条并入集成验收清单：

| 编号 | 修订 | 集成核验项 |
|---|---|---|
| C-01 | **越权 errCode 收口**：54 格「无」格统一 403 `PERMISSION_DENIED`，`ARCHIVE_TYPE_FORBIDDEN` 废弃、细分原因仅可放 `data.reason` | grep 全库确认 `ARCHIVE_TYPE_FORBIDDEN` 不作为 errCode 下发；54 格参数化断言只认 `PERMISSION_DENIED` |
| C-02 | **能搜索 ⊆ 能查看**：EP-16 人员搜索结果只含成员身份信息（`userId/name/role/roleLabel/phone(masked)`），**不得携带任何档案内容或档案引用**，避免成为绕过 54 格的旁路 | 断言 EP-16 响应体不含 `archives`/`fileIds`/`archiveRef` 等键 |
| C-03 | **V-06 资源映射**：`progress → flowSteps`、`changes → plans + archives.type='documents'`、`customers → groups + groupMembers`；**不重命名/不替换 v1 资源** | 确认 `/api/{progress,changes,customers}` 旧端点仍可用且 17 项回归全绿 |

**主理人确认**：D-01 已在本文档「D-01 补裁」章节生效（采纳 A+），T-01~T-18 全部裁决完毕写入「T-xx 待定项主理人裁决」，Phase 2 派发单已按裁决下发，架构侧无需再等待补裁。

## Phase 1 二次复核补裁（产品侧 v1.1 发现的三项）

> 来源：`scenario-product-manager` 精读架构文档后的 N-01/N-02/N-03。主理人已逐条对照架构原文核验，N-01 / N-02 属实且**会让用户硬需求失效**，必须裁决；N-03 已由架构师自行收口（见 C-01）。

### Q-17 / N-02 裁决：封存扫描主体必须是 90 个 v2 项目组（**修订 §5.5 ④ 与 §4.10**）

**事实**：`docs/phase1_architecture_20261205_v1.md` §5.5 ④ 的伪代码为
`scanSealCandidates(d, now) { return d.projects.filter(p =＞ p.status === 'COMPLETED' && monthsSince(p.completedAt, now) ＞= 3).map(p =＞ p.id); }`；
§4.10 也写「计时起点 = 项目主状态进入 `COMPLETED` 的时间戳」。但 v1 `d.projects` 只有 2 条演示记录、**种子里没有 `completedAt` 字段**，90 个 v2 项目组根本不在这个集合里。照抄将导致「竣工三个月后封存归档」对 90 组全部不可触发，用户第 12 条完全落空。

**裁决**（T-05 的强制细化，优先于架构 §4.10 与 §5.5 ④ 的 v1 表述）：
1. `scanSealCandidates(d, now)` **必须遍历 `d.groups`（90 条 `PG-001~PG-090`）**，以每条组对应的 `flowStates.completedAt`（**组级独立计时**）判定 `monthsSince(completedAt, now) ＞= 3`，返回组 code 列表；
2. `sealProject` 的资格校验、`POST /api/archive/seal/preview` 的 `eligible/completedAt/eligibleAt` 同样取组级 `completedAt`，**不得依赖 v1 `d.projects.status`**（90 组共享 2 个演示项目状态会误触发 / 漏触发）；
3. 清空动作按 `projectId`（组 code）隔离，只清**该组**的 v2 集合，不动其他 89 组、不动 v1 冻结集合；
4. 封存顺序事务（先写包 → 审计 → 再清空 → 写索引，失败不清空）与 append-only 语义不变。

### Q-16 / N-01 裁决：报价清单是定向流程单据，不是 `budget` 档案（**修订 D-06 的归类**）

**事实**：架构 §5.1 把 `quotes` 标为「金额按 `budget` 读矩阵裁剪」、§6.4 写「9 类档案金额类按 `budget` 读矩阵置 `null`」；若套到 `quotes`，材料供应 / 施工人员对 `budget` 恰为「无」，被指定的收件人读不到 `unitPrice`，用户第 13 条 S-05「发送工程量报价清单」与 S-06「回复业主 / 互相议价 / 报价确定」直接断链。此外 EP-46 的 `archiveRef:{type:'documents', id}` 把清单归档进 `documents`（9 类档案中**全员可读**的一类），会把单价泄露给设计 / 监理等第三方，反而违反第 9 条「屏蔽第三方」。

**裁决**：
1. **`quotes` 是定向流程单据，不属于 `budget` 档案，不受 54 格读矩阵裁剪**。其 `items[].unitPrice` / `totalAmount` 仅对「该报价单的**指定收发双方** + 本组 OWNER + ADMIN」可见；非参与方、同组其他成员、跨组成员一律不下发（保持第 9 条单向隔离）。金额裁剪不得调用 `canArchive(role,'budget')`。
2. **显式修订 D-06 中「报价清单归入定向消息 + `documents` 归档」的归类**：完整清单（含单价）**只保留在 `quotes` 定向上下文**，**不进 9 类档案库的 `documents`**。EP-46 的 `archiveRef:{type:'documents', id}` 只允许写入**脱敏摘要**（清单名称、条目数量、版本、生成时间；**禁止含 `unitPrice`、`totalAmount`、收件人明细**），用于流程留痕，不构成绕过 54 格或定向隔离的旁路。
3. `GET /api/flow/quotes`、`POST /api/flow/quotes/{id}/reply|negotiate|finalize` 一律按上述口径；`shapeRecord` 的 v2 分支对 `resource==='quotes'` 只做手机号/证件号脱敏，不做金额置空。
4. **54 格矩阵本身一格不改**（D-03 仍生效，`budget` 仍仅 ADMIN/OWNER/DESIGN 可读）；本裁决只是把「定向流程单据」与「9 类档案库」两个不同作用域切开，不是放宽权限。

### T-04 补充裁决

`accounts.total === 201` **只统计 `groupAccounts` 中的内置指定成员账号**；自助注册写入 v1 `users` 的 `PENDING` 账号**不计入**该硬指标池（否则 QA 断言会随测试注册行为漂移）。若确需限定"每个项目组最多 1 名业主"，由 `designatedMembers` 的 1:1 绑定保证（D-05），不引入额外全局唯一约束以免影响跨组复用场景。

### 产品侧三条提醒的处理

- 「T-10 不得借 AC-03 验收之名对非 ADMIN 下发全量成员列表」→ **维持 T-10 原裁决**，AC-03 的 201 账号断言由 `GET /api/health` + ADMIN 域的 `/api/admin/accounts` 满足，不放宽。
- 「T-12 夹具必须 9 类齐全含 `acceptance`」→ 已在 T-12 裁决内，并写入 data-engineer 派发单。
- 「N-03 errCode 分裂」→ 架构师已统一为 403 `PERMISSION_DENIED`，主理人核验见 C-01。

### 执行安排

这两条修正**已在主理人集成核验清单中置顶**。为避免打断 Phase 2 三名成员正在进行的编码（唤醒后可能丢失原任务上下文），修正指令将在各成员回报完成、进入 idle 后由主理人精确下发（附文件路径、函数名、错误原文与裁决口径），并在集成阶段逐项实测：① 90 组均能进入封存候选且按组隔离清空；② 指定供应商/施工人员能读到报价单价，第三方读不到；③ `documents` 归档摘要不含任何金额字段。

## D-09 裁决：越权返回码的场景级二分规则（N-03 收口）

**冲突事实**（主理人已逐行核验）：`docs/phase1_architecture_20261205_v1.md` §6.5 同一张表中，第一行写「角色无权限 / 54 格『无』格 / **下载 ⊆ 查看失败** → 403 `PERMISSION_DENIED`」，第四行写「**越权读单条私信 / 附件 / 档案** → 404 `NOT_FOUND`」。同一个「无」格档案的附件下载同时命中两行，Phase 3 参数化用例（尤其 R-13「对 23 个『无』格档案附件逐一断言」）会在 403 与 404 之间分裂。C-01 只解决了 errCode **名称**收口，未解决 **场景**分工。

**裁决（采纳产品侧 AC-06 定稿，升格为主理人裁决，优先于架构 §6.5 现有表述）**：

| 层级 | 判定内容 | 返回 | 典型场景 |
|---|---|---|---|
| **类型级**（54 格 ACL） | `canArchive(role, type)` 不通过 | **403 `PERMISSION_DENIED`** | `GET /api/archives?type=acceptance` 由业务角色发起；业务角色下载 `acceptance` 类型附件；列表/搜索/下载的类型前置判定 |
| **实例级**（具体 id / 收发方 / 附件实例） | 类型权限通过，但该实例不在本人可见范围 | **404 `NOT_FOUND`**（不泄露存在性） | 非收发方读单条私信 `dm-011`；他人 `fileId` 的实例归属校验；记录 id 不存在 |
| 跨项目组 / 越出可见范围 | 组上下文不通过 | `403 PROJECT_OUT_OF_SCOPE` / `NOT_GROUP_MEMBER` | 沿用 v1，不变 |
| 已封存项目资料 | 封存后普通端点读取 | `410 SEALED` 或 `404 NOT_FOUND` | 不变 |

**执行顺序（硬约束）**：附件下载 / 单条读取必须**先做类型级 `canArchive` 判定（不通过即 403）→ 再做实例级归属判定（不通过 404）**，不得颠倒，否则「无」格会被误报成 404，让 23 个「无」格的参数化断言假通过或分裂。

**反向对照（防假通过，写入 Phase 3 用例）**：对每个「无」格，先以 ADMIN 用同一 `id` 读到该记录（证明数据确实存在），再以业务角色读同一 `id` 得到 **403**；排除「因夹具无数据而 404」被误判为权限生效。R-13 对 23 个「无」格档案附件**逐一断言 403**（不是 404）。夹具必须 9 类齐全含 `acceptance`（T-12）。

## A+ 接受条件（产品侧 §12.5 提出，主理人采纳）

1. 六角色 **F-12 定向发送界面必须强制携带 `toUserId`**；v1 广播留言板（`/api/messages` 不带 `toUserId` 的 L2 回落）**仅作为 17 项回归的 L0 兼容路径保留，不得成为私信旁路**；S-05 工程量报价清单**必须走定向通道**（EP-46 `toUserIds` 指定收件人）。
2. **广播能力不进六角色新私信界面 / 客服浮窗，也不进本期验收范围**；前端不得提供群发、抄送、全组广播入口。
3. 与既有 L2 叠加裁决不冲突：兼容端点保留 ≠ 新界面暴露；集成核验时须断言「新前端无任何不带 `toUserId` 的发送入口」。

## Phase 1 收口声明

- **D-01 已补裁并生效**（采纳 A+，见本文档「D-01 补裁」章节）；**N-01 / N-02 已裁决**（见「Phase 1 二次复核补裁」）；**N-03 已由 D-09 收口**；T-01~T-18 已全部裁决。产品侧与架构侧无需再等待补裁，也不必再为这三项重复发出提醒。
- 架构文档中残留的旧表述（§5.1 `quotes` 金额裁剪、§5.5 ④ 扫描伪代码、§4.10 计时口径、§6.5 403/404 场景）由 system-architect 按本裁决统一修订；**以 `docs/phase1_decisions_20261205_v1.md` 为准**，Phase 2 实现与 Phase 3 用例一律按裁决执行。
- 产品侧 §12.5 的三项遗留（D-01 补裁、N-01、N-02/N-03）至此全部闭环，Phase 4 汇编时以本裁决文件为唯一裁决索引。

## D-09 最终裁决：否决「按端点形态二分」，维持「按权限层级二分」

**冲突事实**：system-architect 在 N-03 修订中把越权码统一为「**集合 / 列表 / 搜索越权 → 403；单条 / 下载越权 → 404，且与『记录不存在』响应完全一致**」，并写入 §6.4、EP-33、§7.3、R-13、§附录 B。这与已生效的 **D-09（类型级 403 / 实例级 404）** 及产品侧已定稿的 **AC-06** 直接冲突：同一个业务角色下载 `acceptance` 类型附件，架构新稿要求 404，D-09 / AC-06 要求 403，Phase 3 参数化用例无法同时成立。

**裁决：维持 D-09，否决「按端点形态二分」**。附件下载 / 单条读取必须按**权限层级**分两步判定：
1. **先做类型级 `canArchive(role, archive.type)`**：54 格「无」格不通过 → **403 `PERMISSION_DENIED`**，响应体不含该档案任何字段；
2. 类型级通过后，**再做实例级归属判定**（具体 id 不存在、非收发方、附件实例不属于本人可见范围）→ **404 `NOT_FOUND`**（不泄露存在性）；
3. 跨组 / 越出可见范围仍 `403 PROJECT_OUT_OF_SCOPE` / `NOT_GROUP_MEMBER`；已封存资料 `410 SEALED` 或 404。

**理由（含被否决方案及代价）**：
- 按端点形态二分会让**同一个类型级权限**在 `/api/archives?type=acceptance`（403）与 `/api/files/{id}/download`（404）返回不同码，前端错误提示与 QA 断言都要按端点分别分支，语义不自洽；
- 一律 404 时，若 T-12 夹具漏了某类档案，业务角色请求同样返回 404，容易被误判为「权限生效」，虽可用反向对照补救，但把「权限不足」与「夹具缺数据」混成同一响应，可观测性差；
- 产品 §8 AC-06 已按 D-09 定稿（含「档案附件下载须先做类型级判定」与「ADMIN 同 id 读到的反向对照」），`docs/phase1_decisions_20261205_v1.md` 的 D-09 已生效；改回 404 需同时推翻产品文档、裁决文件与 Phase 3 用例三处，改动面与返工风险更大；
- 本平台是内部工程协同系统（非公网高对抗场景），类型级 403 不会泄露具体文件是否存在，只表明「该角色无权访问此类档案」，不违背不泄露实例存在性的初衷。

**执行要求**：`docs/phase1_architecture_20261205_v1.md` 中 §6.4「9 类档案『无』格（单条 / 下载）→ 404」、EP-33 错误码列、§7.3 安全口径、R-13、§附录 B 检查清单，一律改为「**类型级 403 → 实例级 404**」两步口径；R-13 明确「qa 对 23 个『无』格档案附件逐一断言 **403**，并用 ADMIN 同 id 反向对照」。`GET /api/files/{他人id}/download`（类型权限通过、实例不属本人）仍断言 404，两者不矛盾。

**裁决链**：D-09 ＞ 架构文档任何表述 ＞ 成员默认假设。`authorizeFileDownload(fileId, token)` 内部必须先按 `attachments.refType` 找到档案类型并跑 `canArchive`，再判实例归属。

## 补记：架构侧 EP-86 与 Q-16 的确认

- **EP-86 `POST /api/admin/groups/{id}/transition`**（仅 ADMIN，复用 v1 `PROJECT_TRANSITIONS`，写 `groups.completedAt`）**予以采纳**，API 契约由 85 条增至 86 条。它把「组级独立计时」落成可执行端点，是 Q-17 / N-02 裁决的正确落地形式；主理人 Q-17 裁决中「`flowStates.completedAt`」的表述**统一更正为 `groups.completedAt`**（同一语义：组级、每组独立、不依赖 v1 `projects`），以架构 EP-86 为唯一判据，避免 Phase 3 按两个字段断言。
- **Q-16 / T-19**：报价清单 `unitPrice` **不受 `budget` 读矩阵裁剪**，见「Q-16 / N-01 裁决」；架构侧「流程单据 vs 静态档案库两条独立可见性通道」的表述与该裁决一致，予以确认。`quotes/contracts/plans` 对定向参与方不裁剪金额，`archives` 归档后仍按 54 格，SUPPLIER/CONTRACTOR 仍不可读 `budget` 档案。
- **D-01 早已补裁生效**（A+），Q-16 已裁，架构侧无需再等待主理人补裁。

## D-10 裁决：封存扫描主体与计时真值源（最终收口，消除「两个字段」歧义）

**背景**：Q-17 原文写「遍历 `d.groups`」、补记写「`groups.completedAt` 唯一判据」，而 backend 实现是「`flowStates` 90 条主源 + EP-86 双写 `groups.completedAt` fallback」。`flowStates` 与 `groups` 各 90 条一一对应、结果等价，但「双真值源」正是补记要避免的——Phase 3 会按两个字段写断言造成分裂。

**裁决（采纳架构师 A 路径 + 精度放宽）**：
1. **扫描主体 = `d.groups`（90 条）**；判定链与 Phase 3 断言**唯一**使用 `groups.completedAt`；
2. EP-86 组级推进到 `COMPLETED` 时**双写** `groups.completedAt` 与 `flowStates.completedAt` 被允许保留（值一致），但 `flowStates.completedAt` 只是**兼容落点，不参与任何判定与断言**；强制移除双写属过度约束，不做；
3. `getCompletedAt` / `scanSealCandidates` 主源切换为 `groups.completedAt`，`flowStates.completedAt` 仅作 fallback（不删除，防旧数据）；
4. Phase 3 断言口径：① `scanned===90` 只证明遍历，必须另有「至少 1 组竣工满 3 个月成为候选」的断言（如把 PG-001 的 `completedAt` 置为 130 天前，断言 `candidates=['PG-001']` 且不串组）；② 计时字段只断 `groups.completedAt`。
5. **补充定论（2026-11-13，消除派发歧义）**：第 3 点的 fallback 语义 = **groups.completedAt 为空时，flowStates.completedAt 满期的组仍进候选**（防 EP-86 双写上线前的存量数据漏扫）。这是特性不是缺陷，Phase 3 应按三分支写断言：① groups 主源满期 → 候选；② 仅 flowStates 满期（groups 无值）→ 仍候选（fallback 正向断言）；③ 两字段皆无 → 不入候选（唯一负向对照）。

**同时确认（D-09 单条读取）**：`GET /api/archives/{id}` 对 54 格「无」格（如业务角色读 `acceptance` 单条、记录确实存在）必须返回 **403 `PERMISSION_DENIED`**（类型级前置）；404 仅用于「类型级已通过后的实例级」（id 不存在、非本组、非收发方）。backend 报的「单条 404」是其 `spec.single` 分支沿用了架构旧表述，已认领修正，修正后 Phase 3 按 D-09 四分支写用例：
- 业务角色读「无」格类型**列表/搜索/单条** → 403 `PERMISSION_DENIED`
- 业务角色**下载「无」格类型附件** → 403 `PERMISSION_DENIED`
- 类型级通过但 id 不存在 / 他人实例 / 非收发方 → 404 `NOT_FOUND`
- 类型级通过且属本人 → 200

## 主理人核验记录（抽样，防止成员自报偏差）

- 已逐格核对 `docs/phase1_product_20261205_v1.md` §5.2 的 9×6=54 格：与需求纪要_20261205_v1第 14 条原文逐行一致，31 `r` / 23 `—`，`acceptance` 5 个业务角色全为 `—`，未放宽。✅
- 已核对 §4.1 硬指标：项目组 90、材料 25、施工 25 精确；账号合计 201 的算术为 90+30+30+25+25=200 +1 管理员 = 201。✅
- 已核对 §0.2 需求追溯表：第 3~15 条均映射到 F-xx / AC-xx，无缩减。✅
- 已核对 §4.3 判定链 7 步与 §4.4「账号跨组复用 ≠ 跨组可见」边界：与 A8 一致，且显式指出「按 `projectIds` 取并集」是常见实现错误，Phase 2/3 须重点断言。✅

## 集成硬约束（主理人实测补充，非成员产出）

1. 既有 `tests/ui.test.mjs` 用 `vm` 沙箱加载 `public/app.js`，沙箱仅提供有限 DOM/全局对象（console、setTimeout、URL、Blob、FormData、Event、Date、Math、JSON、encodeURIComponent、confirm、fetch、document.getElementById/querySelector/querySelectorAll/createElement/addEventListener、window.addEventListener、location、localStorage、navigator.clipboard）。
2. 因此新增的语音识别（`SpeechRecognition`/`webkitSpeechRecognition`）、铃声（`Audio`/`AudioContext`）、通知（`Notification`）、照片上传（`FileReader`/`camera`）、`matchMedia` 等浏览器能力，**必须做 `typeof X !== 'undefined'` 能力守卫并保留文字输入/静音降级**，否则 6 项前端回归会直接抛 `ReferenceError`。
3. 既有测试依赖的端点与 errCode 已被提取为兼容清单（`/api/health`、`/api/meta`、`/api/auth/*`、`/api/overview`、`/api/{projects,customers,budgets,materials,messages,changes,warranty}`、`/api/projects/{id}/transition`、`/api/shares`、`/api/public/share/*`、`/api/admin/*`；`CERTIFICATION_REQUIRED`、`AUDIT_WRITE_FAILED`、`PERMISSION_DENIED`、`INVALID_TRANSITION` 等），Phase 2 不得改写其语义。
