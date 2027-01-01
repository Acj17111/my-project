# 室内家装工程项目管理智能平台 v2 · Phase 1 总体架构设计

> **⚠️ 历史快照说明（2026-12-09 补注）**
> 本文记录的是成文时点的状态，其中「90 组 / 201 账号 / 810 档案」等数字为**当时基线，现已过时**。
> 当前真实基线：**30 组 / 107 账号 / 270 档案**（端口 4174；2027-01-01 复核，12-04 后 M1 新增角色结果）。
> 本文保留原文不改，仅作历史参考；如需现行口径请查阅最新文档。

> **编制**：梁承宇（系统架构师） · 团队 `decor-platform-v2-delivery` **状态**：Phase 1 架构侧定稿（v1.3 · 已按主理人裁决收口）。**唯一裁决索引为 `docs/phase1_decisions_20261205_v1.md`，裁决优先于本文任何原表述**；其中 **D-01 已补裁生效（采纳 A+）、D-09 最终裁决（否决「按端点形态二分」，维持类型级 403 / 实例级 404）、Q-16（报价清单归类）与 Q-17（组级封存计时）已补裁**；T-01~T-18 全部裁决完毕，架构侧无需再等待补裁。 **唯一裁决索引**：`docs/phase1_decisions_20261205_v1.md`。**裁决优先于本文任何原表述**——本文与裁决冲突时一律以裁决文件为准；本文 §9 的「已裁决 T-xx」及所有「裁决前默认」措辞均为架构侧历史默认假设的记录，**已全部裁决、不再是待办项**（裁决见 `phase1_decisions_20261205_v1.md`「T-xx 待定项主理人裁决」）。

> Phase 2 实现与 Phase 3 用例一律按裁决执行，裁决链：`D-09 ＞ 本文任何表述 ＞ 成员默认假设`。 **唯一权威输入**：`docs/需求纪要_20261205_v1.md`（用户原始需求 1~15 条 + Phase 0 假设 A1~A8 + 既有基线契约） **对齐输入**：`docs/phase1_product_20261205_v1.md`（F-xx / S-xx / WF_xx / C-x / AC-xx / Q-xx / RK-xx；

> AC-06 已按 D-09 定稿）、`docs/phase1_decisions_20261205_v1.md`（D-01~D-09、T-xx 逐项裁决、Q-16/Q-17 补裁、A+ 接受条件、集成硬约束 1~3） **代码基线实测**：`shared/auth.js`、`shared/store.js`、`shared/engine.js`、`server/index.js`、`public/app.js`、`tests/app.test.mjs`、`tests/ui.test.mjs`、`package.json`、`public/index.html`、`public/styles.css` **文档定位**：本文是 Phase 2 三名工程成员（data / backend / frontend）与 Phase 3（qa）的**唯一共享输入**；§4 接口契约写到可直接编码粒度。 **纪律声明**：只做架构侧产出，不写实现代码（仅接口示例 JSON、伪代码、配置骨架），不改任何实现文件；不确定项一律标【已裁决】并给默认假设（裁决见 `phase1_decisions_20261205_v1.md`）；

> 性能/工期只给预算口径与相对顺序，不编造实测指标、不拍绝对日期。 **【现状提示 · 2026-12-06 追加：54 格已扩为 81 格】** 本文全篇按「**6 角色 × 9 类档案 = 54 格**」描述权限矩阵，这是 Phase 1 编制时（6 角色）的口径。 后续 **M1 角色扩展 6→9** 已实际落地（见 `docs/Spec_B_身份与窗口角色枚举_20261204_v1.md` 第 5 项 「`ARCHIVE_MATRIX` 6 角色列 → 9 角色列」），因此权限矩阵现为 **9 角色 × 9 类档案 = 81 格**。 **已实测确认**（`import { ARCHIVE_MATRIX } from "shared/auth.js"`）：类型 9、角色 9、合计 **81 格**， 其中可读 55 格、不可读（null）26 格。 阅读时请注意：文中所有「54 格」「6 角色」「31 r / 23 —」均为**当时口径**；

>  涉及权限判定实现时，一律以 `shared/auth.js` 的 `ARCHIVE_MATRIX` / `canArchive` / `authorizeV2` 为准。 正文数字保持原样不改 —— 本文件是 Phase 1 的架构决策记录。

---

## 0. 给 Phase 2 的执行纪律

### 0.1 依据与裁决优先级

发生冲突时，按以下顺序取值（高优先级覆盖低优先级）：

1. `docs/需求纪要_20261205_v1.md` 用户原始需求第 1~15 条 + 硬约束「既有 17 项回归全绿」
2. **`docs/phase1_decisions_20261205_v1.md`（唯一裁决索引，全部已生效）**：D-01（A+ 补裁）、D-02~D-08、**D-09（越权码场景级二分，含「最终裁决」否决按端点形态二分）**、Q-16/N-01 与 Q-17/N-02 补裁、T-01~T-18 逐项裁决、A+ 接受条件、集成硬约束 1~3。**裁决链：D-09 ＞ 本文任何表述 ＞ 成员默认假设。**
3. `docs/phase1_product_20261205_v1.md` 产品定义（F / S / WF / C / AC / RK / Q 编号体系）
4. 本文架构设计（API 契约、数据模型、模块边界）；§0.5 的 D-01 论证已被裁决采纳，保留作决策记录
5. 各成员实现细节

> **本文已全盘采纳**：D-01（A+ 兼容方向，已补裁）、D-02（写 ⊆ 读 W1~W5）、D-03（`acceptance` 仅 ADMIN）、D-04（10 主步 + 12 子状态双层）、D-05（90 组 / 201 账号 / 每组 7 名 `designatedMembers` 显式落盘）、D-06（首页双因子只读核验 / S-08~S-10 角色）、D-07（可插拔备份适配器、不虚构上云）、D-08（管理员普通列表不可见他人私信）、**D-09（越权码类型级 403 / 实例级 404 二分）**。产品侧 9 类档案资源 key（RK-01~09）与 WF_01~WF_12 枚举**原样采用**，不另造命名。**注意：D-06 中「报价清单归入定向消息 + `documents` 归档」的归类已由 Q-16/N-01 裁决显式修订**——完整清单只留 `quotes` 定向上下文、不进 9 类档案库 `documents`，EP-46 `archiveRef` 仅写脱敏摘要（详见 §4.9 / §5.1 / §6.4）；54 格矩阵一格不改。

### 0.2 文件边界冻结表（主理人冻结，逐字遵守）

| 成员 | 独写文件 / 目录 | 禁止 |
|---|---|---|
| `data-engineer` | `shared/store.js`、`shared/auth.js`、**新建** `shared/seed.js`、`data/` 目录 | 不得写 `engine.js` / `flow.js` / `server/` / `public/` / `tests/` / `archive/` / `backups/` |
| `backend-engineer` | `shared/engine.js`、**新建** `shared/flow.js`、`server/index.js`、**新建** `archive/`、`backups/` 目录 | 不得写 `auth.js` / `store.js` / `seed.js` / `data/` / `public/` / `tests/` |
| `frontend-engineer` | `public/index.html`、`public/styles.css`、`public/app.js`、`public/favicon.svg` | 不得写 `shared/` / `server/` / `data/` / `tests/` / `archive/` / `backups/` |
| `qa-engineer` | `tests/` 下**所有新增测试文件** + 测试报告 | 不得写实现文件；不得改写 `tests/app.test.mjs` / `tests/ui.test.mjs` |

> 任何成员需要边界外改动，**必须**通过 `SendMessage` 向 `team-lead` 提出，由主理人协调，不得自行跨边界写文件。§附录 C 给出跨文件导出契约，data 与 backend 必须严格按此对接。

### 0.3 契约优先级与依赖方向（禁止循环依赖）

```
server/index.js  ──→  shared/engine.js  ──→  shared/flow.js   ──→  shared/auth.js（只读常量/纯函数）
      │                     │                     └──→  (不 import engine.js)
      │                     ├──→  shared/auth.js（MATRIX / ARCHIVE_MATRIX / shapeRecord / 纯判定）
      │                     └──→  shared/store.js（JsonStore / clone / createSeed 再导出）
      └──→  shared/store.js ──→  shared/seed.js（createSeed 实现；store.js 必须再导出）
```

- **单向**：`server → engine → {flow, auth, store → seed}`；`flow.js` **禁止** `import engine.js`（避免循环）；`auth.js` / `store.js` / `seed.js` 不得依赖任何上层模块。
- `flow.js` 需要访问数据时，由 `engine.js` 以参数传入（`routeFlow(engine, ctx)`、`sealProject(engine, ctx, spec)`、`scanSealCandidates(d, now)`），`flow.js` 自身**不持有引擎状态**。
- 前端 `public/app.js` 保持单文件 IIFE + `globalThis.__OPS__` 导出，不引入 ESM `import`（`ui.test.mjs` 用 `vm.runInNewContext` 直接执行，不支持模块语法）。

### 0.4 关键裁决速览（A-01 ~ A-09）

| 编号 | 裁决 | 影响面 |
|---|---|---|
| **A-01** | **v1 契约兼容策略 = 扩展既有 `/api/*`，不新增 `/api/v2/*` 前缀**；采用「L0 冻结 + L1 新增 + L2 语义叠加 + 统一判定收口」 | 全部端点、17 项回归、三人并行 |
| **A-02** | **定向私信物理隔离到新集合 `directMessages`**，不写进 v1 `messages`；`/api/messages` POST 带 `toUserId` 时在通用 CRUD 循环**之前**委派到 v2（L2 叠加），不带则原样落 v1 留言板 | 解决「发送必带 toUserId」与 17 项回归的直接冲突；D-08 由数据结构天然保证 |
| **A-03** | **种子数据双轨**：`createSeed()` 的 v1 12 个键逐字节冻结（`users=6`、`materials=4`、`projects=2` 等被测试硬断言）；90 组 / 201 账号 / 7 名指定成员全部由新建 `shared/seed.js` 的 `createV2Seed()` 生成独立键，`engine` 构造与 `reset/import` 后经 `ensureV2Collections()` 幂等合并 | 解决「201 账号」与 `users.length===6` 的冲突；`/api/auth/login` + `principal()` 合并查找是唯一受控扩展点 |
| **A-04** | **附件上传 = base64-in-JSON + 路径白名单独立限额**（`/api/files/upload` 放宽到 8MB，其余 `/api/*` 仍 1MB）；**下载 = `server/index.js` 层二进制分流**，先经引擎内部授权再 `fs` 直读，禁止把 `filePath` 下发客户端 | 绕开 1MB 请求体上限与 `JSON.stringify(result.body)` 只能返回 JSON 的限制，且零新依赖 |
| **A-05** | **通知 = 前端短轮询 `GET /api/notifications`**（默认 5s），不引入 SSE / WebSocket；召唤 `POST /api/calls` 产生 `type=CALL` 通知，`flash:true + ring:true` 同条投递 | 零依赖、不改造 server 请求生命周期 |
| **A-06** | **云端备份 = 可插拔 `BackupAdapter` 接口 + `LocalBackupAdapter` 本地真实落盘**（`backups/cloud-sim/` + `backups/backup-index.jsonl`），返回体强制带 `provider:'local-sim'`、`uploadedToCloud:false` | 满足 A4 / D-07，不虚构已上云 |
| **A-07** | **`/api/flow/start` 不得绕过「项目状态机仅管理员推进」**：非 ADMIN 只生成开工报告 + 待推进申请；ADMIN 才可在同一请求内复用 v1 `transition` 校验逻辑推进 `DRAFT→ACTIVE` | C2 门禁 + v1 状态机契约同时成立 |
| **A-08** | **所有 v2 判定统一收口到 `authorizeV2(engine, ctx, spec)`**（`engine.js`），端点内禁止散写可见性判断；常量与纯判定从 `auth.js` 导入 | 解决产品侧方向 A「两套判定易漏放」的核心风险 |
| **A-09** | **前端所有新增浏览器能力必须 `typeof X !== 'undefined'` 守卫 + try/catch + 文本降级**，且不得出现在首屏 `render()` 顶层（主理人集成硬约束 1/2） | 6 项 `ui.test.mjs` 沙箱回归 |
| **A-10** | **封存以 90 个 `groups` 为扫描 / 计时 / 清空主体**（`groups.groupStatus` + `groups.completedAt`，每组独立），新增 **EP-86**（仅 ADMIN 的组级状态推进，复用 v1 `PROJECT_TRANSITIONS`）；`d.projects` 是 L0 冻结的 2 条演示项目且无 `completedAt`，**不作扫描 / 计时源**；清空仅 v2 集合、按 `projectId` 隔离、不触碰 L0 冻结 12 键与其它 89 组。**字段口径对齐裁决**：Q-17 早期的 `flowStates.completedAt` 表述已由 `phase1_decisions_20261205_v1.md`「补记」统一更正为 `groups.completedAt`，**以 EP-86 为唯一判据**，避免 Phase 3 按两个字段断言 | 用户第 12 条 / AC-08 / Q-17 / **裁决补记** |
| **A-11** | **流程单据 vs 静态档案库 = 两条独立可见性通道（Q-16 已裁决）**：`quotes/contracts/plans` **不受 54 格裁剪**，`unitPrice`/`totalAmount` 仅对「该报价单指定收发双方 + 本组 OWNER + ADMIN」可见；**完整清单只留 `quotes` 定向上下文，不进 9 类档案库的 `documents`**；EP-46 的 `archiveRef` 仅写脱敏摘要（清单名称 / 条目数 / 版本 / 时间，**禁止 unitPrice、totalAmount、收件人明细**）；`shapeRecord('quotes')` 只做脱敏不做金额置空；SUPPLIER/CONTRACTOR 仍不可读 `budget` 档案。**显式修订 D-06 归类，54 格矩阵一格不改** | **Q-16 / N-01 裁决** / S-05 / S-06 / 第 9 条屏蔽第三方 |
| **A-12** | **越权响应按权限层级二分（D-09；「按端点形态二分」已被裁决明确否决）**：**类型级**（54 格 ACL / `canArchive` 不通过）→ `403 PERMISSION_DENIED`；**实例级**（具体 id / 收发方 / 附件实例归属不通过）→ `404 NOT_FOUND`；**执行顺序必须先类型级再实例级**，不得颠倒 | **D-09** / N-03 / AC-05 / AC-06 / R-13 |

### 0.5 D-01 兼容方向：架构论证（已由主理人补裁采纳 A+，见 `phase1_decisions_20261205_v1.md`）

**结论：采纳「方向 A（双层并存）+ 方向 C（物理隔离）+ 统一判定收口」的组合，记为 A+；否决方向 B。**

| 维度 | A+ 做法 | 对产品侧 5.6 五条不可让渡约束的满足 |
|---|---|---|
| 旧层 | v1 `MATRIX`、8 资源通用 CRUD、`shapeRecord` 旧分支、`scoped()` 全部 **L0 冻结**，仅服务老端点 | 既有 17 项回归零改动 |
| 新层 | v2 全部新端点走 L1，使用 `ARCHIVE_MATRIX`（9×6=54 格，照抄产品 §5.2 / D-03） | 54 格单点实现，无「绕过 v2 的旧端点读到 `acceptance`」的路径（L0 端点根本不含 `archives` 集合） |
| 收口 | 新增 `authorizeV2(engine, ctx, spec)` 单一判定入口，所有 L1 端点强制调用 | 判定链 4.3 七步一处实现，避免两套判定漏放 |
| 隔离 | 定向私信写 `directMessages`（新集合），不写 v1 `messages` | D-08「管理员普通列表不可见他人私信」由**数据结构**保证，无需改 v1 `scoped()`；同组上下文（§4.4）在 `authorizeV2` 内以 `projectId` 为隔离维度，不取 `projectIds` 并集 |
| 同名异义 | v1 `warranty`（业务模块）/ `messages`（广播留言）与 v2 `archives.type==='warranty'`（工程维保档案）/ `directMessages`（定向私信）**物理分集合** | 无需重命名、无需重写旧断言 |

**否决方向 B（替换 + 映射）**：`messages` / `warranty` / `budgets` / `materials` 语义级改名会直接推翻 17 项回归的路径、`errCode` 与字段裁剪断言（`GET /api/budgets` 对 DESIGN 返回 403、`GET /api/materials` 对 DESIGN 的 `unitPrice=null` 等），须重写既有测试，违背「17 项全绿」硬约束，风险最高。
**否决纯方向 C（新建独立模块全量复制）**：需复制 `{ok,data,traceId}` 响应、`Idempotency-Key` 幂等、审计 fail-closed、脱敏、认证门禁五套机制，代码量与联调量最大，且与「单一 `engine.route()` 分发链」的既有资产相悖。

> **D-01 已由主理人补裁生效（采纳 A+，见 `phase1_decisions_20261205_v1.md`「D-01 补裁」）**，本节保留作决策记录；Phase 2 按 A+ 执行，架构侧无需再等待补裁。

---

## 1. 架构总览

### 1.1 一句话架构结论

> **在零外部依赖的 Node ESM 单进程内，以「冻结的 v1 路由链 + 新增的 v2 路由链共用同一套统一响应/幂等/审计/脱敏机制」为骨架，把 v1 单项目管控平台演进为 90 项目组 · 201 账号 · 9 类档案类型级 ACL · 定向私信物理隔离 · 10 主步 12 子状态流程 · 每日归档与竣工三个月封存的 PC/移动响应式单页平台；服务端 `authorizeV2` + `shapeRecord` 是唯一安全边界，前端隐藏仅体验层。**

### 1.2 系统上下文图

```mermaid
flowchart LR
  subgraph 客户端["客户端 · 浏览器（PC / 移动）"]
    U1["管理员 ADMIN"]
    U2["业主 OWNER"]
    U3["设计 DESIGN"]
    U4["监理 SUPERVISOR"]
    U5["材料供应 SUPPLIER ×25"]
    U6["施工人员 CONTRACTOR ×25"]
    V["访客 未登录"]
    SPA["原生 JS SPA · hash 路由 · 响应式"]
    SPEECH["Web Speech API 前端能力<br/>不支持则手动输入降级"]
    AUDIO["Web Audio / CSS 闪烁 / 标题闪<br/>召唤铃声与闪烁通知"]
  end

  subgraph 平台["室内家装工程项目管理智能平台 v2 · 单进程 Node ESM :4174"]
    HTTP["server/index.js<br/>静态托管 · 路径穿越防护 · 安全头 · 请求体限额"]
    ENGINE["shared/engine.js · OpsEngine<br/>统一响应 / 幂等 / 审计 fail-closed / authorizeV2"]
    FLOW["shared/flow.js<br/>12 子状态机 · 归档封存作业 · BackupAdapter"]
    AUTH["shared/auth.js<br/>MATRIX · ARCHIVE_MATRIX · shapeRecord · 脱敏"]
    STORE["shared/store.js + shared/seed.js<br/>JsonStore 原子写 + 备份 · v1/v2 双轨种子"]
  end

  subgraph 落盘["本地文件系统（真实落盘）"]
    DATA["data/store.json<br/>元数据与全部集合"]
    FILES["archive/files/<br/>附件实体"]
    DAILY["archive/daily/<br/>每日文字照片归档"]
    SEALED["archive/sealed/<br/>append-only 封存包"]
    BACKUPS["backups/cloud-sim/ + backup-index.jsonl<br/>本地模拟云端备份"]
  end

  EXT["真实对象存储 OSS/COS/S3<br/>【已裁决 T-01】仅预留适配器配置位<br/>本期未接入 · 不得虚构已上云"]
  LLM["大模型 / 智能体<br/>A2 明确禁止 · 架构上不调用"]

  V --> SPA
  U1 --> SPA
  U2 --> SPA
  U3 --> SPA
  U4 --> SPA
  U5 --> SPA
  U6 --> SPA
  SPA --> SPEECH
  SPA --> AUDIO
  SPA -->|"HTTP JSON / base64 附件 / 二进制下载"| HTTP
  HTTP --> ENGINE
  HTTP -->|"二进制下载分流"| FILES
  ENGINE --> FLOW
  ENGINE --> AUTH
  ENGINE --> STORE
  FLOW --> AUTH
  STORE --> DATA
  FLOW --> FILES
  FLOW --> DAILY
  FLOW --> SEALED
  FLOW -->|"BackupAdapter.put"| BACKUPS
  BACKUPS -.->|"配置位 · 未接入"| EXT
  LLM -.->|"禁止"| ENGINE
```

### 1.3 分层架构图

```mermaid
flowchart TB
  subgraph L1["① 接入层 · server/index.js（backend）"]
    S1["静态托管 / SPA 无扩展名回退 / 带扩展名缺失 404"]
    S2["safeStaticPath 目录穿越防护 + 安全响应头"]
    S3["readBody：1MB 通用 / 8MB 上传白名单"]
    S4["统一响应写出 + X-Trace-Id"]
    S5["GET /api/files/{id}/download 二进制分流"]
  end

  subgraph L2["② 应用层 · shared/engine.js（backend）"]
    R0["request()：traceId / principal / Idempotency-Key 重放 / 审计 fail-closed 422"]
    R1["L0 冻结路由：/api/health /meta /auth /overview /{8resource} /transition /shares /public/share /admin/*"]
    R2["L2 叠加路由：/api/messages 带 toUserId 时委派 v2（置于通用 CRUD 循环之前）"]
    R3["authorizeV2() 统一判定收口 · scopedV2() · canDirectMessage() · visibleGroups()"]
    R4["L1 新增路由：portal / groups / people / dm / notifications / calls / service / files / archives / flow / archive"]
    R5["routeFlow() 委派 → shared/flow.js"]
  end

  subgraph L3["③ 领域层"]
    D1["shared/flow.js（backend）<br/>WF_01~WF_12 子状态机 / 门禁 C1~C8<br/>每日归档 / 封存作业 / scanSealCandidates / BackupAdapter"]
    D2["shared/auth.js（data）<br/>MATRIX v1 完全冻结（不追加 v2 键）<br/>ARCHIVE_TYPES / ARCHIVE_MATRIX 54 格 / FLOW_STAGES<br/>can() / canArchive() / shapeRecord() 扩展 / maskSensitive()"]
  end

  subgraph L4["④ 基础设施层"]
    I1["shared/store.js（data）<br/>JsonStore 原子写 + store.backup.json<br/>createSeed 再导出 / ensureV2Collections"]
    I2["shared/seed.js（data）<br/>createSeed v1 冻结副本 + createV2Seed 90组201账号"]
    I3["data/store.json · archive/ · backups/（backend 落盘）"]
  end

  subgraph FE["⑤ 前端 · public/（frontend）"]
    F1["index.html · styles.css 响应式断点"]
    F2["app.js IIFE · __OPS__ 导出冻结 · hash 路由 PAGES"]
    F3["客服浮窗 / 语音守卫降级 / 附件 / 人员搜索 / 召唤通知"]
  end

  FE -->|"fetch /api/*"| L1
  L1 --> L2
  L2 --> L3
  L3 --> L4
  R5 --> D1
  R3 --> D2
  D1 --> I3
  I1 --> I3
```

### 1.4 模块划分表

| 模块 | 职责 | 所属文件 | 负责成员 |
|---|---|---|---|
| M-01 HTTP 接入 | 单端口监听、静态托管、路径穿越防护、安全头、请求体限额（含上传白名单）、二进制下载分流、`X-Trace-Id` | `server/index.js` | backend-engineer |
| M-02 请求内核 | `traceId` 生成、`principal()` 会话解析（合并 v2 账号池）、`Idempotency-Key` 重放、审计 fail-closed 422、统一 `{ok,data,traceId}` | `shared/engine.js` | backend-engineer |
| M-03 L0 冻结路由 | v1 全部端点原样保留（health/meta/auth/overview/8 资源 CRUD/transition/shares/public share/admin） | `shared/engine.js` | backend-engineer |
| M-04 v2 授权收口 | `authorizeV2()` / `visibleGroups()` / `visibleProjectIdsV2()` / `canDirectMessage()` / `scopedV2()` / `assertDesignatedMember()`；判定链 4.3 七步单点实现 | `shared/engine.js` | backend-engineer |
| M-05 v2 业务路由 | portal / groups / people / dm / notifications / calls / service / files / archives 全部 L1 端点 + `/api/messages` L2 叠加 | `shared/engine.js` | backend-engineer |
| M-06 流程状态机 | WF_01~WF_12 子状态迁移、C1~C8 门禁校验、`/api/flow/*` 与报价/合同/计划/开工领域逻辑 | `shared/flow.js` | backend-engineer |
| M-07 归档与封存作业 | 每日文字照片按 `projectId`+date 落盘、封存包 append-only 生成与清空、`scanSealCandidates`、封存顺序事务 | `shared/flow.js` | backend-engineer |
| M-08 备份适配器 | `BackupAdapter` 接口 + `LocalBackupAdapter` 本地真实落盘 + 配置位 + 调用留痕，诚实标注未上云 | `shared/flow.js` | backend-engineer |
| M-09 权限与脱敏 | `MATRIX`（v1 **完全冻结、不追加 v2 键**）、`ARCHIVE_TYPES`、`ARCHIVE_MATRIX`（v2 判定唯一来源）、`FLOW_STAGES`、`can()` / `canArchive()` / `shapeRecord()` 扩展、双打码、`publicUser()` | `shared/auth.js` | data-engineer |
| M-10 持久化 | `JsonStore` 原子写 + 备份、`createSeed` **再导出**、`ensureV2Collections()` 幂等合并、`snapshot/replace/reset` | `shared/store.js` | data-engineer |
| M-11 种子数据 | `createSeed()` v1 冻结副本（6 用户/2 项目/4 材料…）、`createV2Seed()`（90 组 / 201 账号 / `designatedMembers` 显式落盘 / 9 类档案演示数据） | `shared/seed.js`（新建） | data-engineer |
| M-12 数据目录 | `data/store.json` + `store.backup.json` | `data/` | data-engineer |
| M-13 归档目录 | `archive/files/`、`archive/daily/`、`archive/sealed/` | `archive/`（新建） | backend-engineer |
| M-14 备份目录 | `backups/cloud-sim/`、`backups/backup-index.jsonl` | `backups/`（新建） | backend-engineer |
| M-15 前端骨架 | 响应式断点、首页三入口 + 六角色入口、hash 路由 `PAGES`、`__OPS__` 导出冻结、既有文案契约 | `public/index.html`、`public/styles.css` | frontend-engineer |
| M-16 前端应用 | `app.js` IIFE + `api()` 封装（自动 `Idempotency-Key`）、客服浮窗、语音守卫降级、照片上传、文件下载、人员搜索、召唤/闪烁/铃声、档案/流程/归档页面 | `public/app.js` | frontend-engineer |
| M-17 图标 | 站点图标 | `public/favicon.svg` | frontend-engineer |
| M-18 五维测试 | 新增测试文件 + 报告；17 项既有回归保持全绿且不得改写 | `tests/`（新增）、测试报告 | qa-engineer |

### 1.5 核心链路说明

**链路 1 · 准入与门户**：访客 → 首页三入口（公司 Code 展示 / 项目搜索 / 双因子只读核验）→ `GET/POST /api/portal/verify`（`companyCode` + `groupCode`，不返回业务数据、不发放会话）→ 六角色入口 → `POST /api/auth/register`（PENDING）或 `POST /api/auth/login`（合并查 `users` + `groupAccounts`）→ `GET /api/auth/me` 拿 `groupIds` / `archiveTypes` / `flowStages` → 前端按角色渲染工作台（仅体验层）。

**链路 2 · 组内协作与定向私信（最高风险）**：A 在本组上下文选 B（候选集来自 `GET /api/people/search?projectId=PG-k&q=`，服务端只返回 `designatedMembers(PG-k) − 自己`）→ `POST /api/messages` 带 `toUserId`（或 `POST /api/dm/messages`）→ `authorizeV2` 执行判定链：上下文有效 → 发起者属指定成员 → 收件人属**同一** `projectId` 指定成员且 ≠ 自己 → 单向唯一 → 写 `directMessages`（不入 `messages`）→ 生成 `notifications(type=MESSAGE)` → 审计元数据留痕（内容脱敏）→ B 轮询 `GET /api/notifications` 拿到 `flash/ring` 标志 → 前端闪烁 + 铃声。C（同组其他成员）、D（跨组）、ADMIN（普通列表）一律查不到；越权读单条返回 **404 `NOT_FOUND`**（不泄露存在性）。

**链路 3 · 客服浮窗与附件**：任意已登录角色打开常驻浮窗 → 文字输入 / Web Speech（守卫失败降级手动）→ 可选照片经 `POST /api/files/upload`（base64，≤6MB 二进制）落 `archive/files/` + 元数据写 `attachments` → `POST /api/service/chat` 提交工单（规则式 FAQ 自动应答，**不调 LLM**）→ 后端同步把当日文字/照片写入 `dailyArchives` + `archive/daily/＜projectId＞/＜date＞/` 并触发 `BackupAdapter.put()` → 返回 `backup:{provider:'local-sim',uploadedToCloud:false}`。下载 `GET /api/files/{id}/download` 时，server 先调引擎内部授权（附件 `refType` 继承对应读矩阵 / 收发双方隔离），通过后才 `fs` 直读二进制。

**链路 4 · 九类档案**：`POST /api/archives`（写 ⊆ 读 + 归口角色 + 指定成员 + 正确 `projectId`）→ `POST /api/archives/{id}/files` 挂附件 → `POST /api/archives/{id}/archive` 归档动作 → 查询 `GET /api/archives?projectId=&type=` 先经 `canArchive(role, type)` 过滤 54 格，再经 `shapeRecord('archives', row, role)` 裁剪金额/联系方式/`diskKey` → 下载权限继承读矩阵（能下载 ⊆ 能查看）。`acceptance` 仅 ADMIN。

**链路 5 · 业务流程与封存**：`GET /api/flow/stages` 取 10 主步 + 12 子状态 → `POST /api/flow/{projectId}/step` 按顺序迁移 WF_01→…→WF_12，`shared/flow.js` 校验 C1（WF_05 业主总价确认未达成不得 WF_06）、C2（WF_12 开工报告未形成不得 DRAFT→ACTIVE）等门禁 → 报价清单 `POST /api/flow/quotes` 定向发送 → 回复/议价/定价/签署/回传 → 计划与开工报告 →

ADMIN 经 **EP-86** 推进**组级** `groups.groupStatus`（沿用 v1 迁移表、仅管理员）→ 竣工时把该组 `groupStatus` 推进到 `COMPLETED` 并写 `groups.completedAt`，**以此为唯一计时起点**（90 组各自独立，不读 L0 冻结的 `projects`）→ 启动扫描 `scanSealCandidates` 扫 90 个 `groups` 标记候选 → 管理员 `POST /api/archive/seal/preview` 预览 → `POST /api/archive/seal` 带 `confirm:'SEAL'` → **先写封存包并 flush → 写审计 → 再清空原集合并 flush**（任一步失败不清空）→ 普通端点读封存包返回 404/410。

```mermaid
sequenceDiagram
  autonumber
  participant A as 发起者 A（PG-k 指定成员）
  participant FE as 前端 SPA
  participant SV as server/index.js
  participant EN as engine.js / authorizeV2
  participant FL as flow.js
  participant ST as store.js / 落盘
  participant B as 收件者 B

  A->>FE: 从人员搜索选 B，输入文字/照片
  FE->>SV: POST /api/files/upload（base64, 8MB 白名单）
  SV->>EN: engine.request（统一响应/幂等/traceId）
  EN->>ST: 写 attachments 元数据 + archive/files 实体
  EN-->>FE: { item: { id, diskKey, ... } }
  FE->>SV: POST /api/messages { projectId:PG-k, toUserId:B, content, attachmentIds }
  SV->>EN: L2 叠加匹配（先于通用 CRUD 循环）
  EN->>EN: authorizeV2 判定链 7 步（同组/指定成员/单向）
  EN->>ST: 写 directMessages + notifications + audit（脱敏）
  EN->>FL: 同步当日归档（文字/照片按 PG-k + date）
  FL->>ST: 写 dailyArchives + archive/daily/ + BackupAdapter.put
  FL-->>EN: backup { provider:'local-sim', uploadedToCloud:false }
  EN-->>FE: { item, mode:'direct', notificationId, traceId }
  B->>FE: 轮询 GET /api/notifications（5s）
  FE->>SV: GET /api/notifications?since=...
  SV->>EN: 仅返回 to=B 的通知
  EN-->>FE: { items:[{ type:'CALL'|'MESSAGE', flash:true, ring:true }] }
  FE->>FE: CSS 闪烁 + Web Audio 铃声（能力守卫降级静音）
  Note over A,B: C（同组其他成员）/ D（跨组）/ ADMIN 普通列表查询均为 0 条或 404
```

### 1.6 目录与落盘布局

```
D:/workbuddy/2026-11-13-19-31-51/
├── server/index.js              # backend：接入层 + 下载二进制分流
├── shared/
│   ├── auth.js                  # data：MATRIX / ARCHIVE_MATRIX / shapeRecord / 脱敏
│   ├── store.js                 # data：JsonStore + createSeed 再导出 + ensureV2Collections
│   ├── seed.js                  # data【新建】：createSeed(v1冻结) + createV2Seed(90组/201账号)
│   ├── engine.js                # backend：OpsEngine 全部分发 + authorizeV2
│   └── flow.js                  # backend【新建】：12 子状态机 / 归档封存 / BackupAdapter
├── public/                      # frontend：4 个文件
├── data/                        # data：store.json + store.backup.json
├── archive/                     # backend【新建】
│   ├── files/                   #   附件实体（diskKey 安全命名）
│   ├── daily/<projectId>/<yyyy-mm-dd>/   # 每日文字 JSON + 照片
│   └── sealed/<projectId>/<sealId>/      # append-only 封存包 + manifest.json
├── backups/                     # backend【新建】
│   ├── cloud-sim/<yyyy-mm-dd>/<key>      # 本地模拟云端备份（真实落盘）
│   └── backup-index.jsonl                # 适配器调用留痕
├── tests/                       # qa：新增测试 + 报告（既有两文件不得改写）
└── docs/                        # 本文件等 Phase 1 产出
```

---

## 2. v1 契约兼容策略（硬约束）

### 2.1 决策：扩展既有 `/api/*`，**不新增 `/api/v2/*` 前缀**

**结论**：v2 全部能力落在**同一个 `OpsEngine.route()` 分发链**内，使用新资源路径（`/api/portal/*`、`/api/groups/*`、`/api/dm/*`、`/api/notifications`、`/api/calls`、`/api/service/*`、`/api/files/*`、`/api/archives/*`、`/api/flow/*`、`/api/archive/*`），**不引入 `/api/v2/*` 全量前缀**。

理由（五维）：

1. **回归安全**：17 项既有测试全部硬编码 `/api/*` 路径、`errCode`、响应结构、种子条数；新前缀对它们既无益也无害，却要求再维护一套 `request → principal → idempotency → audit → shapeRecord` 入口。
2. **机制复用**：统一 `{ok,data,traceId}`、`Idempotency-Key` 重放、审计 fail-closed 422、双打码、`shapeRecord` 裁剪、`public share` 白名单均已在 `engine.request()` / `server/index.js` 收口；同源扩展零复制，新前缀必然复制五套机制。
3. **语义一致**：用户需求是「对既有平台进行调整、优化并实现」（第 1 条），是同一平台演进，不是并行两套 API；前端 `api(method,url)` 封装也无需感知版本前缀。
4. **运维与团队**：1 名全栈 + 1 名测试（A6/Q-02）、单进程单端口、无网关；版本前缀带来的路由治理收益为零，成本为负。
5. **文件边界**：`engine.js` 由 backend 独写，新增前缀需要额外路由注册机制，跨 data/frontend 联调面扩大；同源扩展只需在 `route()` 内追加分支。

> 与 D-01 的关系：本决策等价于「方向 A 双层并存 + 方向 C 物理隔离 + 统一判定收口」，详见 §0.5。产品侧 5.6 的 A/B/C 三方向中，**否决 B、吸收 C 的隔离优点于 A**。

### 2.2 L0 冻结层清单（任何成员不得改写语义）

**A. 响应与机制（全部端点，含 v2 新端点）**

| 契约 | 口径 |
|---|---|
| 成功响应 | `{ ok:true, data, traceId }`，可追加 `columns` / `idempotencyReplay` 等额外字段 |
| 失败响应 | `{ ok:false, errCode, message, traceId }` |
| HTTP 头 | `X-Trace-Id: ＜traceId＞` + 既有 `SECURITY_HEADERS`（`nosniff` / `SAMEORIGIN` / `no-referrer` / `no-store` / `X-Policy-Version`） |
| 幂等 | 非 GET 且携带 `Idempotency-Key`，`status ＜ 400` 缓存结果；重放返回 `idempotencyReplay:true`。**v2 所有写端点继承此机制，不新开旁路** |
| 认证准入 | `PENDING` → 403 `CERTIFICATION_REQUIRED`；其余非 `APPROVED` → 403 `ACCOUNT_DISABLED`；停用回收会话 |
| 会话 | `Bearer ＜token＞`，12h 过期，`principal()` 校验 `status==='APPROVED'` |
| 字段裁剪 | `shapeRecord()` 为唯一安全边界，前端隐藏仅体验层 |
| 审计 | 写操作必留痕；`auditAvailable===false` 抛错 → `request()` 转 422 `AUDIT_WRITE_FAILED`（fail-closed） |
| 脱敏 | 手机号 `PHONE_RE`、证件号 `ID_RE`，**入库与下发两处** `maskSensitive()`；`publicUser()` 去 `passwordHash/passwordSalt` |
| 状态机 | `DRAFT→ACTIVE→COMPLETED→WARRANTY→CLOSED`（`COMPLETED` 可回 `ACTIVE`），**仅管理员推进** |
| 静态防护 | `safeStaticPath()` 目录穿越防护、SPA 无扩展名回退、带扩展名缺失资源如实 404 |
| 请求体 | 通用 `/api/*` 1MB 上限、非法 JSON → 400 `INVALID_JSON`、超限 → 413 `BODY_TOO_LARGE` |

**B. 端点（路径 / 方法 / errCode / 响应字段不得变）**

`/api/health`、`/api/meta`、`/api/auth/register|login|logout|me`、`/api/overview`、`/api/{projects,customers,progress,budgets,materials,changes,warranty,messages}` 的 GET/POST 与 `/{id}` 的 GET/PUT/DELETE、`/api/projects/{id}/transition`、`/api/shares`（GET/POST）、`/api/shares/{id}`（DELETE）、`/api/public/share/{token}`（GET）、`/api/admin/users|audit|export`（GET）、`/api/admin/users/{id}/review|suspend`、`/api/admin/import|reset|audit-toggle`（POST）。

**C. 种子数据硬断言（最易踩坑，`shared/seed.js` 必须逐字节保留）**

| 断言来源 | 硬约束 | 说明 |
|---|---|---|
| `app.test.mjs` reset 用例 | `e.d.users.length === 6` | `createSeed()` 返回 `users` 恰好 6 条，**不得**把 201 账号塞进 `users` |
| `app.test.mjs` reset 用例 | `e.d.materials.length === 4`（reset 后）/ `=== 5`（新增 1 条后） | 材料台账恰好 4 条 |
| `app.test.mjs` 项目隔离 | `newdesigner` 分配 `['prj-001']` 后 `GET /api/projects` 的 `total === 1` | `projects` 初始 2 条即可；**90 组不得进 `projects` 集合** |
| `app.test.mjs` 分享 | `prj-001.code === 'XM-2026-001'`、含 `滨江公寓 1202 全屋整装` | 项目主档字段不变 |
| `app.test.mjs` 裁剪 | `customers[0].phone` 打码后 `138****1234`；`materials[0].unitPrice` 为 number | **数组顺序不得变**，不得在头部插入新数据 |
| `app.test.mjs` 状态机 | `prj-002` 可 `DRAFT→ACTIVE`；`prj-001` 为 `ACTIVE` | 状态初值不变 |
| `ui.test.mjs` 沙箱 | `styles.css` 含 `Microsoft YaHei` / `#eaf2fb` / `#1e4f86` | CSS 变量与主色不得删改 |

**D. 前端文案与导出结构契约（`ui.test.mjs` 断言，frontend-engineer 必须保留）**

| 页面 | 必须保留的文案 / 结构 |
|---|---|
| `#/home` | `一个平台，串起项目、客户、进度、预算与材料`、`管理员使用后台功能`、`分享访问`；新增三入口与六角色入口为**追加**，不得删除上述文案 |
| `#/login` | `账号登录`、`演示账号` |
| `#/register` | `注册与认证申请`；不含 `value="ADMIN"` |
| `#/app/overview` | `平台桌面`、`＜svg `、`预算总额` |
| 8 个资源页 | `项目资料` / `客户管理` / `施工计划与进度` / `预算与成本` / `材料合约` / `工程变更` / `竣工与维保` / `协同消息`；且不含 `页面加载失败` |
| `#/app/messages` | `＜h3＞协同消息＜/h3＞`（该文案来自 `resourceHtml('messages')` 的 card head，不是 `PAGES.messages.label`） |
| `#/app/shares` | `生成只读分享`、`局域网内只读访问` |
| `#/app/admin` | `认证审核与账号管理`、`数据维护`、`最近审计` |
| 普通角色 overview | `当前角色无预算金额查看权限` |
| 普通角色 `#/app/admin` | `无权访问该页面` |
| 普通角色 `#/app/materials` | 不含 `新增` |
| `#/share/:token` | 项目名 `滨江公寓 1202 全屋整装`、`只读分享`，且不含 `13800001234` / `486000` |
| `globalThis.__OPS__` | 必须继续导出 `{ state, esc, fmtMoney, comboChart, RES, PAGES, tableHtml, formHtml, render, api }`；`esc('＜img src=x onerror="1"＞')`、`fmtMoney(null)`、`comboChart()` 输出 `＜svg `/`＜rect `/`＜polyline `、`tableHtml()` 转义 `＜script＞` 的纯函数行为不得变 |

### 2.3 L1 新增层 / L2 语义叠加层

| 层 | 范围 | 规则 |
|---|---|---|
| **L0 冻结** | §2.2 A/B/C/D | 除 §2.4 列出的四处受控扩展外，**一行不改** |
| **L1 新增** | `/api/portal/*`、`/api/groups/*`、`/api/people/*`、`/api/dm/*`、`/api/notifications`、`/api/calls`、`/api/service/*`、`/api/files/*`、`/api/archives/*`、`/api/flow/*`、`/api/archive/*`、`/api/admin/accounts|archive/scan|backup/jobs` | 新路径、新集合；**复用** L0 的统一响应/幂等/审计/脱敏/认证；判定一律经 `authorizeV2()` |
| **L2 语义叠加** | 仅 `POST /api/messages`（带 `toUserId`）、`GET /api/messages?box=inbox|sent`、`GET /api/messages/{id}`（id 属 `directMessages` 时） | **只在满足触发条件时**于通用 CRUD 循环之前委派 v2；不满足触发条件时原样落 v1，保证 17 项回归 |

> **L2 触发条件（backend-engineer 必须精确实现）**： - `POST /api/messages`：`body.toUserId` 存在且非空 → 定向私信（写 `directMessages`，返回 `data.item` + `mode:'direct'`，`content` 经 `maskSensitive()` 打码）；否则落 v1 `RESOURCES.messages` 分支。 - `GET /api/messages`：`query.box ∈ {inbox, sent}` → 定向收发箱（严格 `from===me` 或 `to===me`）；否则落 v1 留言板。 - `GET /api/messages/{id}`：`id` 在 `directMessages` 中命中 → 走定向可见性（非收发双方返回 **404 `NOT_FOUND`**）；否则落 v1 单条。

>  - `PUT` / `DELETE /api/messages/{id}`：**不叠加**，保持 v1（定向私信 append-only，标已读走 `PATCH /api/dm/messages/{id}`）。

### 2.4 四处受控扩展点（逐文件逐函数，除此以外 L0 不得改）

| # | 文件 | 函数 | 允许的改动 | 禁止 |
|---|---|---|---|---|
| X-01 | `shared/engine.js` | `POST /api/auth/login` | 在 `this.d.users.find(...)` **未命中时**追加 `groupAccounts` 回退查找（**跳过 `isBuiltinMirror:true` 的管理员镜像**，避免双管理员会话）；命中 v1 用户时逻辑**完全不变**。业务账号默认 `status:'APPROVED'`，会话写入可选 `accountSource:'pool'` 字段 | 不得改变 6 个 v1 演示账号的校验、`CERTIFICATION_REQUIRED` / `ACCOUNT_DISABLED` / `INVALID_CREDENTIALS` 行为与返回字段 |
| X-02 | `shared/engine.js` | `principal(ctx)` | `this.d.users.find(...)` 未命中时回退 `groupAccounts` 中的业务账号（**跳过 `isBuiltinMirror` 管理员镜像**）；会话过期 / `status!=='APPROVED'` 判定保持一致；返回对象追加 `groupIds`（由 `groupMembers` 派生） | 不得放宽 token / 过期 / 状态校验；不得改变重建引擎后 `Bearer x` → 401 的行为 |
| X-03 | `shared/engine.js` | `route(ctx)` | ① 在 `// ---------- 以下均需登录 ----------` 之前插入**公开** v2 端点（portal / intro / roles / faq）；② 在 `for (const [resource, def] of Object.entries(RESOURCES))` **循环之前**插入 L2 叠加与所有 `/api/messages/*`、`/api/dm/*` 匹配；③ 在通用 CRUD 循环之后、状态机之前插入其余 L1 端点；④ 在末尾 `return ctx.fail(404,'NOT_FOUND',...)` 之前插入 `routeFlow(this, ctx)` 委派 | **不得**把新集合加入 `RESOURCES`（会污染 v1 通用 CRUD 与幂等行为）；不得调整既有分支顺序；不得改变末尾 404 兜底文案 |
| X-04 | `server/index.js` | `readBody()` / `createAppServer()` | ① `readBody(req, limit)` 按 `pathname` 白名单传限额：`/api/files/upload` → 8MB，其余 1MB；② `MIME` 追加附件类型（`.pdf/.doc/.docx/.xls/.xlsx/.webp/.gif/.txt/.zip`）；③ 新增 `GET /api/files/{id}/download` 的**二进制分流**（见 §4.7 骨架）；④ `GET /api/health` 等响应头追加 `X-Trace-Id` 已存在，不改 | 不得移除 `safeStaticPath()` / SPA 回退 / 带扩展名 404；不得放宽非白名单端点的 1MB 上限；**不得把服务端 `filePath` 下发客户端** |

> 另：`shared/store.js` 必须**再导出** `createSeed`（当前 `engine.js` 第 3 行 `import { JsonStore, createSeed, clone } from './store.js'`）。若 data-engineer 把 `createSeed` 实现迁至 `shared/seed.js`，`store.js` 必须 `export { createSeed } from './seed.js'`，否则 **17 项回归全部因模块解析失败而挂**。此为跨边界硬依赖，见 §附录 C。

### 2.5 17 项回归逐条映射（qa-engineer 据此设计不破坏性验证）

| 既有测试 | 依赖的 L0 契约 | v2 改动是否触碰 |
|---|---|---|
| 静态资源、SPA 回退、目录穿越 | `server/index.js` `serveStatic` / `safeStaticPath` | 否（X-04 仅加下载分流，不改静态逻辑） |
| 健康检查、元信息、统一错误契约 | `/api/health`、`/api/meta`（`roles.length===6`、`projectStates.length===5`）、未登录未知接口 401 `AUTH_REQUIRED` | 仅**追加**字段，不改既有字段与长度 |
| 未登录与越权、ADMIN 后台 | `/api/projects` 401、`/api/admin/*` 的 `ADMIN_ONLY`、非管理员 DELETE 403 | 否 |
| 注册校验 / 管理员不可自助注册 / 待审核门禁 | `INVALID_USERNAME` / `WEAK_PASSWORD` / `ADMIN_SELF_REGISTER_FORBIDDEN` / `USERNAME_TAKEN` / `CERTIFICATION_REQUIRED` / 手机号注册即打码 / 无 `passwordHash` | 否（X-01 仅追加回退查找） |
| 审核通过后按项目隔离 | `/api/admin/users/{id}/review` 分配 `projectIds`、`GET /api/projects` `total===1`、`/api/projects/prj-002` 403 | 否（90 组不在 `projects` 集合） |
| 服务端字段裁剪 | `can(DESIGN,'budgets','r')===false`、`customers[0].phone`、`materials[0].unitPrice`、`overview.moneyVisible` | 否（`MATRIX` v1 键值冻结） |
| CRUD / 打码 / 幂等 / 持久化 | `POST /api/materials` 幂等重放、`POST /api/messages` 200 且双打码、重启回读、DELETE 404 | **L2 仅拦截带 `toUserId` 的 POST**，本用例不带 → 原样落 v1 |
| 项目状态机 | 409 `INVALID_TRANSITION`、仅管理员推进 | 否（A-07 保证 `/api/flow/start` 复用 v1 校验） |
| 只读分享 | `/api/public/share/:token` 脱敏、审计 `SHARE_VIEW`、吊销后 `SHARE_NOT_FOUND` | 否 |
| 管理员后台（停用/导入导出/重置/fail-closed） | `SUSPENDED` 回收会话、`CONFIRM_REQUIRED`、`AUDIT_WRITE_FAILED` 422、`audit-toggle` | 否（`reset()` 后重新合并 v2 集合，不改 v1 键） |
| 重置演示数据（独立目录） | `users.length===6`、`materials.length===4` | 否（A-03 双轨种子） |
| `ui.test.mjs` 6 项 | `__OPS__` 导出、`esc/fmtMoney/comboChart/tableHtml` 纯函数、前台三页与各资源页文案 | 否（追加页面，保留全部既有文案；A-09 能力守卫） |

### 2.6 路由顺序硬约束（backend-engineer 必读）

`engine.js` 的 `route()` 内，`for (const [resource, def] of Object.entries(RESOURCES))` 循环里含：

```
const one = p.match(new RegExp(`^/api/${resource}/([A-Za-z0-9_-]+)$`));
if (!one) continue;
const row = this.d[resource].find((x) => x.id === one[1]);
if (!row) return ctx.fail(404, 'NOT_FOUND', '记录不存在');
```

**该正则会把任何 `/api/messages/＜任意段＞` 当成留言板记录 id**。因此：

- 所有 `/api/messages?box=...` 的 L2 分支、`/api/dm/*`、`/api/messages/{id}` 的定向分支，以及一切形如 `/api/＜v1资源名＞/＜子路径＞` 的新端点，**必须在进入 `RESOURCES` 通用 CRUD 循环之前完成匹配并 `return`**；
- 建议 `route()` 顶部按顺序：`公开 v2 → v1 公开 → 认证 v1 → L2 叠加 → L1 全量 → 以下需登录 → v1 overview → v1 通用 CRUD → v1 状态机 → v1 分享 → v1 admin → routeFlow 委派 → 404`；
- `/api/archives`、`/api/groups` 等不在 `RESOURCES` 中，不会被循环截获，但为一致性仍统一前置匹配；
- 幂等、`principal`、审计、`traceId` 全部由 `request()` 统一处理，**任何 v2 端点不得自建响应对象绕过 `ctx.ok/ctx.fail`**。

### 2.7 前端 vm 沙箱兼容硬约束（主理人集成硬约束 1/2 细化）

`tests/ui.test.mjs` 用 `vm.runInNewContext(APP_JS, sandbox)` 加载 `public/app.js`，沙箱**仅**提供：

```
console, setTimeout, clearTimeout, URL, Blob, FormData, Event, Date, Math, JSON,
encodeURIComponent, decodeURIComponent, confirm, fetch,
document: { getElementById, querySelector:()=>null, querySelectorAll:()=>[], createElement, addEventListener },
window: { addEventListener, location }, location, localStorage,
navigator: { clipboard: { writeText } }
```

**未 mock 的能力（新增功能会用到）**：`SpeechRecognition` / `webkitSpeechRecognition`、`Audio` / `AudioContext`、`Notification`、`FileReader`、`matchMedia`、`IntersectionObserver`、`ResizeObserver`、`canvas`、`navigator.mediaDevices`、`requestAnimationFrame`、`performance`、以及 `document.createElement()` 返回的 mock **只有** `{ click(), set href, set download, style:{} }`（无 `innerHTML` / `appendChild` / `classList` / `setAttribute`）。

**强制规则（frontend-engineer）**：

1. 所有新增浏览器能力必须写成 `if (typeof X !== 'undefined' && ...) { try { ... } catch { /* 降级 */ } }`，**禁止在 IIFE 顶层或 `render()` 首屏路径直接 `new X()`**；
2. 语音按钮：无 `SpeechRecognition` → 隐藏/禁用并提示「当前浏览器不支持语音输入，请手动输入」，**文字输入始终可用且不阻断发送**；
3. 铃声：无 `AudioContext`/`Audio` → 静音降级，但**闪烁（CSS class + `document.title` 切换）仍可用**；
4. 照片上传：优先 `FormData`/`Blob`（沙箱已 mock）；`FileReader` 缺失时走 `input.files` 的 `arrayBuffer` 或提示手动选择，**不得抛未捕获异常**；
5. `document.querySelector()` 恒返回 `null`、`querySelectorAll()` 恒返回 `[]`、`closest()` 恒返回 `null`、`getAttribute()` 恒返回 `null` —— 新增 DOM 代码必须做空值防御；
6. `document.getElementById()` 返回的 mock 无 `classList` / `dataset` / `children`，新增代码用 `className` / `innerHTML` / `value` / `style` 这些**既有 mock 已支持的属性**；
7. 不得引入 ESM `import` / `export`、`fetch` 以外的新全局依赖；`app.js` 保持单 IIFE；`__OPS__` 导出对象**只增不删**既有键；
8. 首屏自启动 `render()` 在 `location.hash='#/home'` 下必须能纯字符串渲染完成，不触发任何新增能力初始化。

### 2.8 种子数据双轨方案（A-03 详述 · 解决 201 账号 vs `users===6`）

**冲突事实**：`app.test.mjs` 的 reset 用例直接断言 `e.d.users.length === 6` 与 `e.d.materials.length === 4`；而 D-05 要求 90 项目组 + 201 账号（业主 90 / 设计 30 / 监理 30 / 材料 25 / 施工 25 / 管理员 1）。若把 201 账号写进 `users`，17 项回归立即失败。

**裁决**：`createSeed()` 返回的 v1 12 个键（`users, sessions, customers, projects, progress, budgets, materials, changes, warranty, messages, shares, audit, counters`）**逐字节冻结**；v2 数据全部作为**新增键**由 `createV2Seed()` 生成，经 `ensureV2Collections(d)` 幂等合并（只增不覆盖）：

```
// 伪代码 · shared/store.js（data-engineer）
export { createSeed } from './seed.js';          // 必须再导出，供 engine.js 现有 import 使用
export function ensureV2Collections(d) {
  const v2 = createV2Seed();                     // 来自 shared/seed.js
  for (const [k, v] of Object.entries(v2)) {
    if (!Object.prototype.hasOwnProperty.call(d, k)) d[k] = v;   // 只填补缺失键
  }
  return d;
}
```

```
// 伪代码 · shared/engine.js（backend-engineer）
constructor(...) {
  this.store = new JsonStore(dataDir, createSeed);
  this.d = ensureV2Collections(this.store.load());   // 构造后合并
  this.idx = buildRuntimeIndex(this.d);             // 运行时索引，不落盘
  ...
}
// reset() / import() / replace() 之后必须重新调用 ensureV2Collections + buildRuntimeIndex
```

**v2 新增键**：`groups`(90) / `groupMembers`(90 组 × `designatedMembers` 显式落盘) / `groupAccounts`(**201 条**：200 业务账号 + 1 条 `usr-admin` 只读镜像引用) / `archives` / `directMessages` / `notifications` / `calls` / `serviceChats` / `attachments` / `flowSteps` / `quotes` / `contracts` / `plans` / `dailyArchives` / `sealedPackages` / `portalTickets` / `flowStates` / `backupJobs`。

**管理员唯一性与 201 账号集合口径（按主理人对 data-engineer 的派发裁决）**：`groupAccounts` **共 201 条** = 200 个内置指定成员业务账号 + **第 201 条 `usr-admin` 只读镜像引用**（`id`/`username` 与 v1 一致、`source:'users'`、`isBuiltinMirror:true`）。该镜像**不新建第二个管理员、不参与登录合并查找**（X-01/X-02 只回退查 200 个业务账号），`accounts.total===201` 硬指标与 `/api/health.accounts.admin=1` 由该镜像计入。**v1 `users` 仍恰好 6 条**，17 项回归的 `users.length===6` 与「ADMIN 不可自助注册 / 不可停用」契约均不破坏。架构侧原「`groupAccounts` 中不含管理员、200 条」表述作废；D-05 的 `ADM-001` 即映射到该镜像。

**账号编号**：`groupAccounts[].code` 采用产品侧编号 `OWN-001~090` / `DES-001~030` / `SUP-001~030` / `MAT-001~025` / `CON-001~025`；`id` 采用内部 `gacct-*` 前缀（由 `newId` 生成或种子固定）。`username` 全局唯一，与 v1 6 个演示账号不冲突（建议前缀 `own`/`des`/`sup`/`mat`/`con`）。

**登录与会话**：X-01 / X-02 合并查找 `users` + `groupAccounts` 中的 **200 个业务账号**（`isBuiltinMirror:true` 的管理员镜像**不参与**回退查找，避免双管理员会话）；业务账号默认 `APPROVED`（内置指定成员，免审核），但**新注册仍写 `users` 且 `PENDING`**，注册审核链路完全不变；自助注册账号不计入 `accounts.total===201`（T-04 已裁决）。

**演示与验收**：`/api/health` 追加 `groups:90` 与 `accounts:{owner:90,design:30,supervisor:30,supplier:25,contractor:25,admin:1,total:201}`；`GET /api/admin/accounts` 返回 201 账号总览（含 `source:'users'|'pool'`、`groupIds`），供 AC-03 断言。`/api/admin/users` **保持返回 `d.users.map(publicUser)`（6 条）不变**，仅可追加 `groupAccountCount` 字段。

### 2.9 同名异义与物理隔离表

| 标识 | v1（L0，冻结） | v2（L1，新增） | 隔离方式 |
|---|---|---|---|
| `warranty` | `/api/warranty` 业务模块「竣工与维保」台账（`RESOURCES.warranty`） | `archives.type === 'warranty'`「工程维保」档案（RK-08，仅 ADMIN/OWNER/SUPERVISOR 可读） | 不同集合 + 不同端点；`shapeRecord('archives',...)` 与 `shapeRecord('warranty',...)` 独立分支 |
| `messages` | `/api/messages` 按 `projectId` 广播留言板（`RESOURCES.messages`） | `directMessages` 集合（定向私信） + `/api/dm/*` + L2 叠加 | **物理分集合**；v1 `scoped('messages')` 永远不含私信，D-08 天然成立 |
| `budgets` | `/api/budgets` 预算台账（v1 `MATRIX` 控制读、`shapeRecord` 隐藏 `planned/actual`） | `archives.type === 'budget'`「工程预算」档案（RK-06，ADMIN/OWNER/DESIGN 可读） | 不同集合；v2 用 `ARCHIVE_MATRIX` |
| `materials` | `/api/materials` 材料台账（`unitPrice` 按角色裁剪） | `archives.type === 'material_contract'`（RK-02） | 不同集合 |
| `projects` | `/api/projects` 项目主档（2 条演示 + 状态机） | `groups` 90 个项目组（`PG-001~090`），通过 `groupId` 关联 | v1 状态机仍作用于 `projects`；v2 流程作用于 `groups` + `flowStates`；关联字段 `groups.legacyProjectId` 可空【T-05 已按 N-02 收口】；**`projects` 不作 90 组的扫描 / 计时 / 清空源（N-02）** |
| `progress` / `changes` / `customers`（**V-06 映射**） | v1 三个业务模块 `/api/{progress,changes,customers}`（L0 冻结，仍在 `RESOURCES`） | v2 不设同名资源：`progress` → `flowSteps`（流程节点）、`changes` → `plans` / `archives.type='documents'`（工程资料）、`customers` → `groups` + `groupMembers`（项目主数据 / 指定成员） | **不重命名、不替换 v1 资源**，映射只发生在 v2 新集合与新端点；17 项回归对旧端点的断言不变（回应产品 §5.5 V-06） |

---

## 3. 技术选型

### 3.1 选型对比表

| 领域 | 主选方案 | 备选（被否决） | 否决原因 | 适用前提 |
|---|---|---|---|---|
| 运行时 | Node.js v22.22.2 ESM，零 npm 依赖 | Node 18 + 兼容层 | 基线已按 ≥18 编写，实测环境 v22；无需降级兼容层 | 本地开发/交付机为 Node ≥18 |
| HTTP 框架 | 原生 `node:http` + 手写 `route()` 分发 | Express / Fastify / Koa | 引入 npm 依赖违背硬约束；`createAppServer(engine)` 已被 17 项测试直接实例化；单端口 ≤20 并发原生足够 | 单进程、路由规模 ≤100 条 |
| 持久化 | `JsonStore` 原子写（tmp + rename）+ `store.backup.json` | SQLite(`better-sqlite3`) / LevelDB / lowdb | 原生编译链或 npm 依赖；90 组 + 千级记录 JSON 常驻内存足够；备份/快照/导入导出已有实现 | 数据文件 ＜10MB、单进程写、无多实例并发 |
| 数据模型 | v1 键冻结 + v2 独立键（`ensureV2Collections` 幂等合并） | 全量重构 `store.json` schema v2 + 迁移脚本 | 会推翻 17 项回归的 `users/materials` 条数与顺序断言；本轮无历史数据迁移需求 | 演示数据可重置、无生产存量 |
| 前端 | 原生 JS SPA（单 IIFE + hash 路由 + 手写 SVG 图表） | React/Vue + Vite 构建链 | 引入 `node_modules` 与构建步骤；`ui.test.mjs` 用 `vm.runInNewContext` 直接执行 `app.js`，ESM/JSX 会直接失败 | 11→N 个页面、无 SSR / 复杂状态机需求 |
| 样式 | 原生 CSS + CSS 变量 + media query 断点 | Tailwind / Sass / CSS-in-JS | 需构建链；`ui.test.mjs` 断言 `Microsoft YaHei` / `#eaf2fb` / `#1e4f86` 必须存在于 `styles.css` 源文本 | 一套代码适配 PC/移动 |
| 认证会话 | 内存 `sessions` Map + 随 store 落盘、Bearer token、12h | JWT / Redis / cookie-session | 引入依赖；单进程本地运行无需分布式会话；v1 停用回收会话已被测试断言 | 单实例、无水平扩展 |
| 通知推送 | 前端短轮询 `GET /api/notifications`（默认 5s） | SSE（`text/event-stream`）/ WebSocket(`ws`) | 需改造 `server/index.js` 的一次性 request→response 生命周期、连接管理、心跳与断线重连；零依赖下 WS 需自实现握手帧；本地低并发下 5s 延迟可接受 | 通知实时性要求 ≤5s、连接数 ≤50 |
| 语音转文字 | 浏览器 Web Speech API（`webkitSpeechRecognition`）+ 手动输入降级 | 云端 ASR / Whisper / LLM | A2 明确禁止；需外部凭证与网络；成本与隐私不可控；方言支持【已裁决 T-06】（采纳默认假设） | Chrome/Edge/Android 可用；Safari/FF 走降级 |
| 在线客服 | 规则式工单 + 静态 FAQ 关键词匹配（`serviceChats` + `WAITING_HUMAN`） | LLM 智能体 / 第三方客服 SaaS | A2 明确禁止编排智能体；需外部调用与成本控制；零依赖可预测性优先 | 用户只要「在线客服浮窗」可收发 |
| 文件上传 | **base64-in-JSON** + `/api/files/upload` 路径白名单放宽至 8MB（≈6MB 二进制） | multipart 自研解析器 / `formidable` | multipart 需自写边界解析（违背最小改动）、或引入 npm 依赖；base64 方案复用现有 `readBody` 的 `JSON.parse`，`engine.request()` 完全不改 | 单文件 ≤6MB、低频上传、本地磁盘 |
| 文件下载 | `server/index.js` 二进制分流 + 引擎内部授权 + `safeStaticPath()` 二次校验 | 把 base64 塞进 `{ok,data}` JSON 返回 / 直链静态目录 | 大文件 JSON 膨胀 33% 且要整体驻留内存；直链静态目录会绕过权限校验（违反「下载 ⊆ 查看」） | 需按读矩阵逐次鉴权 |
| 云端备份 | 可插拔 `BackupAdapter` + `LocalBackupAdapter` 真实写 `backups/cloud-sim/` + 配置位 | 直连 S3/OSS/COS SDK | 无凭证，且 D-07 禁止虚构已上云；SDK 引入依赖 | 拿到真实凭证后仅替换适配器实现，不动调用方 |
| 图表 | 手写 SVG（`comboChart` 既有纯函数） | ECharts / Chart.js / D3 | CDN 或 npm 依赖；`ui.test.mjs` 断言 `comboChart()` 输出 `＜svg /＜rect /＜polyline ` | 柱线组合、无交互钻取 |
| 测试 | `node:test` + `node:assert` + `vm` 沙箱（既有 17 项 + 新增） | Jest / Vitest / Playwright | 引入依赖与浏览器下载；既有 17 项回归必须原样保留 | 五维测试用原生脚本 + 手写报告 |
| 可观测性 | `traceId` 响应体 + `X-Trace-Id` 头 + `audit` 集合 + `/api/admin/audit` | OpenTelemetry / 日志采集栈 | 引入依赖与外部服务；本地单进程无采集端 | 单机排障、审计留痕 |

### 3.2 三个被否决方案的展开论证

**否决方案 ①：引入 Express + SQLite（`better-sqlite3`）重构后端**
- 收益：路由中间件、参数校验、事务、SQL 索引，90 组规模查询更规范。
- 成本：`better-sqlite3` 为原生模块，需 node-gyp / 预编译二进制，直接破坏「零外部依赖、不引入构建链」硬约束；Express 引入 30+ 传递依赖；`createAppServer(engine)` 与 `engine.request({method,path,query,body,headers})` 的纯函数式测试接口要整体重写，17 项回归全部失效；SQL 迁移还要重写 `snapshot/import/reset` 与审计 fail-closed 语义。
- 结论：在 90 组 / 千级记录 / 单进程 / 本地单端口的约束下，JSON 常驻内存 + 运行时索引（§5.3）已能满足 §7.3 性能预算，收益不足以抵消回归与依赖成本。**触发重评条件**见 §8.1。

**否决方案 ②：引入 React/Vue + Vite 构建链重写前端**
- 收益：组件化、状态管理、生态控件，多页面开发体验更好。
- 成本：`node_modules` + 构建产物 + dev server，破坏零依赖与「本地单端口直接托管 `public/`」形态；`tests/ui.test.mjs` 用 `vm.runInNewContext(fs.readFileSync('public/app.js'))` 直接执行源码，任何 ESM `import` / JSX / `document` 之外的编译期注入都会让沙箱抛错，6 项前端回归立即失败；同时 §2.2 D 的 `__OPS__` 导出契约要重写。
- 结论：本期页面以「表格 + 表单 + 浮窗 + 列表」为主，无复杂跨页状态，原生 IIFE 足够。**A-09 能力守卫**比框架更关键。

**否决方案 ③：接入真实对象存储 SDK + SSE 实时通知**
- 收益：F-14 变成「真上云」、通知毫秒级。
- 成本：真实云凭证/桶/区域未提供（Q-01 / T-01），D-07 明确「不得虚构已上云」；SDK 引入依赖；SSE 需把 `server/index.js` 从「一请求一响应」改造成长连接管理（心跳、断线、背压、连接表），并让 `engine.request()` 支持流式写出，改动面覆盖接入层与请求内核，回归风险高。
- 结论：以 `BackupAdapter` 接口 + 本地真实落盘 + 配置位交付，保留未来一行替换的扩展点；通知用 5s 轮询，PM 的 AC-04 只要求「召唤能触发闪烁+铃声且仅投递指定成员」，不要求实时性。【已裁决 T-07】（采纳默认假设：5s 短轮询）

### 3.3 大模型调用：本期 N/A 与未来闸门

**本期结论**：A2 / D-06 / 产品 §10 明确**不做 LLM 编排、不做服务端 ASR、不调 agent-app-engineer**；语音转文字是浏览器前端能力。因此**不存在模型调用的超时/重试/降级/成本控制需求**，架构上以「不引入任何外部 HTTP 客户端与模型 SDK」作为硬边界。

**若未来引入（架构闸门，本期不实现）**：必须新增独立 `ModelAdapter`（可插拔、`timeout ≤ 8s`、指数退避重试 ≤2 次、熔断降级为规则式应答）、按 `traceId` 记录每次调用的 `promptTokens/completionTokens/估算费用` 到审计、设置日/月预算闸门（超限返回 429 `MODEL_BUDGET_EXCEEDED` 并降级）、密钥走环境变量而非 `store.json`、且**不得**让模型参与 §6 的权限判定与 §5.5 的封存清空决策（安全与合规动作必须确定性代码）。【已裁决 T-08】（本期禁止 LLM）

---

## 4. 接口契约（唯一共享输入 · 可直接编码）

### 4.1 通用约定

| 项 | 口径 |
|---|---|
| Base | 同源 `/api/*`，无版本前缀（§2.1） |
| 请求头 | `Content-Type: application/json`；登录后 `Authorization: Bearer ＜token＞`；**所有非 GET 写操作携带 `Idempotency-Key`**（前端 `api()` 已自动生成） |
| 成功 | `200` + `{ ok:true, data, traceId }`，列表可追加 `columns`；重放追加 `idempotencyReplay:true` |
| 失败 | `{ ok:false, errCode, message, traceId }`，HTTP 状态见各表；`X-Trace-Id` 头始终存在 |
| 时间 | ISO 8601 字符串（`new Date().toISOString()`），日期字段 `YYYY-MM-DD`；前端 `fmtDate` 取前 10 位 |
| 分页 | `page`（默认 1，最小 1）、`size`（默认 20，**最大 100**）；返回 `{ items, total, page, size }`。v1 通用 CRUD 保持其既有 `size` 默认 50 / 最大 200 不变 |
| 检索 `q` | 大小写不敏感子串匹配；**必须落在可见集合之后过滤**（防越权枚举）；`q` 为空时列表端点按默认排序返回，`/api/portal/projects/search` 例外（要求 `q.length ＞= 2`） |
| 排序 | 默认按 `code` / `createdAt` 升序或 `createdAt` 降序，保证分页稳定；不得依赖数组插入顺序做业务判定 |
| ID | `newId(prefix, counters)` 生成 `prefix-001` 形式；v2 业务编号另用 `PG-001~090` / `OWN-*` 等 `code` 字段（种子固定） |
| 脱敏 | 所有返回用户手机号/证件号必须 `maskSensitive()`；消息/客服/档案 `content` 类文本入库即打码；响应体不含 `passwordHash` / `passwordSalt` / `diskKey`（服务端内部路径）/ `filePath` |
| 权限 | 服务端 `authorizeV2()` + `shapeRecord()` 唯一边界；前端隐藏仅体验层；**D-09 场景级二分（「按端点形态二分」已被裁决否决）：类型级（54 格 ACL / `canArchive` 不通过）→ 403 `PERMISSION_DENIED`；实例级（具体 id / 收发方 / 附件实例归属不通过）→ 404 `NOT_FOUND`；越权写 → 403。执行顺序必须先类型级再实例级，不得颠倒** |
| 同步/异步 | **全部同步**（无消息队列）。`daily` 归档 / `seal` 封存 / `scan` 扫描标记为「同步作业式」（允许 ＞1s，前端需 loading + 幂等键）；通知为「同步拉取 + 前端 5s 轮询」 |
| 幂等 | 「是」= 强制建议携带（防重复投递/重复归档/重复封存）；「v1」= 沿用既有通用机制；「—」= GET 不适用 |
| 审计 | 所有写操作 `audit(action, p, target, detail)`，`detail` 经 `maskSensitive()`；审计失败 → 422 `AUDIT_WRITE_FAILED` |

### 4.2 错误码字典（全表，v1 部分一字不改）

| errCode | HTTP | 含义 | 来源 |
|---|---|---|---|
| `AUTH_REQUIRED` | 401 | 未登录 / 会话失效 | v1 |
| `INVALID_CREDENTIALS` | 401 | 用户名或密码错误 | v1 |
| `ADMIN_SELF_REGISTER_FORBIDDEN` | 403 | 管理员不可自助注册 | v1 |
| `CERTIFICATION_REQUIRED` | 403 | `PENDING` 待审核 | v1 |
| `ACCOUNT_DISABLED` | 403 | 停用/驳回 | v1 |
| `PERMISSION_DENIED` | 403 | **类型级**权限不通过：角色无权限 / 54 格「无」格（`canArchive` 不通过，**含列表、单条、下载的类型前置判定**）/ 越权写（D-09）；类型级 403 只表明「无权访问此类档案」，不泄露实例存在性 | v1 + v2 |
| `ADMIN_ONLY` | 403 | 仅管理员 | v1 |
| `PROJECT_OUT_OF_SCOPE` | 403 | 跨项目 / 越出可见范围 | v1 + v2 |
| `INVALID_USERNAME` / `INVALID_NAME` / `INVALID_ROLE` / `WEAK_PASSWORD` / `USERNAME_TAKEN` | 400 / 409 | 注册校验 | v1 |
| `MISSING_FIELD` | 400 | 缺少必填字段 | v1 + v2 |
| `INVALID_STATUS` / `INVALID_STATE` / `INVALID_TRANSITION` | 400 / 409 | 审核 / 状态机 | v1 |
| `CONFIRM_REQUIRED` | 400 | 重置 / 封存缺二次确认文本 | v1 + v2 |
| `NOT_FOUND` | 404 | **实例级**判定不通过（类型级已通过）：记录 id 不存在、非收发方读单条私信、他人 `fileId` 的实例归属校验失败；不泄露实例存在性（D-09） | v1 + v2 |
| `SHARE_NOT_FOUND` / `PROJECT_NOT_FOUND` / `ADMIN_IMMUTABLE` / `INVALID_SNAPSHOT` | 404 / 409 / 400 | 分享 / 项目管理 | v1 |
| `AUDIT_WRITE_FAILED` | 422 | 审计写失败 fail-closed | v1 |
| `INVALID_JSON` / `BODY_TOO_LARGE` | 400 / 413 | 请求体 | v1（server 层） |
| ~~`ARCHIVE_TYPE_FORBIDDEN`~~（已收口） | — | **不再作为 errCode 下发**：54 格「无」格统一返回 403 `PERMISSION_DENIED`，对齐产品 §5.2 硬约束与主理人兼容清单；细分原因仅可放 `data.reason` | 已废弃 |
| `NOT_GROUP_MEMBER` | 403 | 发起者或收件人非该 `projectId` 指定成员 / 跨组 | v2 |
| `TOUSER_REQUIRED` | 400 | 定向私信缺 `toUserId` | v2 |
| `SELF_MESSAGE_FORBIDDEN` | 400 | 收件人不能是自己 | v2 |
| `SCOPE_REQUIRED` | 400 | 缺 `projectId` / `groupId` 上下文（人员搜索、档案检索） | v2 |
| `INVALID_QUERY` | 400 | 检索词过短 / 参数非法 | v2 |
| `INVALID_COMPANY_CODE` / `INVALID_ACCESS_CODE` | 401 / 400 | 门户双因子核验失败 | v2 |
| `RATE_LIMITED` | 429 | 门户核验 / 召唤 / 客服频次超限 | v2 |
| `INVALID_BOX` / `INVALID_FLOW_ACTION` / `INVALID_FLOW_STEP` | 400 / 409 | 收发箱 / 流程动作非法 | v2 |
| `FLOW_STEP_FORBIDDEN` | 403 | 非该步归口角色 | v2 |
| `FLOW_STAGE_NOT_READY` | 409 | 违反 C1~C8 门禁（含未总价确认、未开工报告） | v2 |
| `QUOTE_SEALED` | 409 | 报价已定价后仍议价 | v2 |
| `DUPLICATE_ARCHIVE` / `INVALID_ARCHIVE_STATE` | 409 | 档案重复 / 状态不允许归档 | v2 |
| `INVALID_BASE64` / `FILE_TOO_LARGE` / `UNSUPPORTED_MEDIA_TYPE` | 400 / 413 / 415 | 附件上传 | v2 |
| `DAILY_ARCHIVE_EXISTS` | 409 | 同项目同日重复归档（未带幂等键） | v2 |
| `SEAL_NOT_ELIGIBLE` / `SEAL_ALREADY_DONE` / `SEAL_WRITE_FAILED` | 409 / 500 | 封存资格 / 重复 / 写包失败 | v2 |
| `SEALED` | 410 | 项目已封存，原资料不可通过普通端点读取 | v2 |
| `MODEL_BUDGET_EXCEEDED` | 429 | 未来模型闸门预留（本期不触发） | 预留 |

### 4.3 首页三入口 + 六角色入口（EP-01 ~ EP-06）

> **验证入口设计口径（对齐 D-06 / Q-11）**：验证入口 = **「公司 Code + 项目组编号」双因子只读核验**，**不是登录、不发放会话、不替代 `/api/auth/login`、不返回任何业务资料**。核验通过仅发放 `portalTickets` 中一条短时效（默认 300s）只读票据，`scope=['PORTAL_GROUP_READONLY']`，仅可用于 `GET /api/portal/company-code` / `GET /api/portal/projects/search` / `GET /api/groups/{id}` 的**脱敏摘要**白名单；**任何业务端点、`/api/auth/*`、`/api/admin/*` 均不接受该票据**。公司 Code = 平台运营主体标识 + 项目组关联校验码（D-06）。【已裁决 T-02：公司 Code 校验 + 项目组编号双因子，shareToken 可选第三因子；不发放会话、不替代登录、不返回业务资料】

| # | API | 方法 | 入参 | 出参 `data` | 权限 | 同步/异步 | 错误码 | 幂等 |
|---|---|---|---|---|---|---|---|---|
| EP-01 | `/api/portal/company-code` | GET | — | `{ companyCode, displayName, hint, codeType:'PLATFORM_OPERATOR', groupCodePattern:'PG-\\d{3}', note:'只读展示，可复制' }` | 公开（可带 `ticket`） | 同步 | `RATE_LIMITED` | — |
| EP-02 | `/api/portal/projects/search` | GET | `q`(必填，`len＞=2`)、`companyCode`(必填)、`ticket?`、`page`、`size`(≤10) | `{ items:[{ groupCode, name, statusLabel, region }], total, page, size, truncated, notice:'仅返回脱敏摘要，明细请登录' }` | 公开 + 公司 Code 校验；**不接受空 `q` 枚举 90 组** | 同步 | `INVALID_QUERY` / `INVALID_COMPANY_CODE` / `RATE_LIMITED` | — |
| EP-03 | `/api/portal/verify` | GET | — | `{ requiredFields:['companyCode','groupCode'], optionalFields:['shareToken'], ticketTtlSeconds:300, scope:['PORTAL_GROUP_READONLY'], note:'只读核验，不替代登录，不下发业务数据' }` | 公开 | 同步 | `RATE_LIMITED` | — |
| EP-04 | `/api/portal/verify` | POST | `{ companyCode, groupCode, shareToken? }` | `{ verified:true, ticket, expiresAt, scope, group:{ code, name, statusLabel, memberCount, region }, notice }`；**不含成员明细/联系方式/金额/档案** | 公开 + 双因子校验 | 同步 | `MISSING_FIELD` / `INVALID_COMPANY_CODE` / `PROJECT_NOT_FOUND` / `INVALID_ACCESS_CODE` / `RATE_LIMITED` | 建议 |
| EP-05 | `/api/portal/roles` | GET | — | `{ items:[{ key, label, entryRoute, registerAllowed, description }], total:6 }`（6 角色入口元数据） | 公开 | 同步 | — | — |
| EP-06 | `/api/portal/intro` | GET | — | `{ sections:[{ key,title,body }] }`（平台介绍）；**前端可静态渲染，此端点可选** | 公开 | 同步 | — | — |

> 实现约束：EP-01~EP-06 必须置于 `route()` 的 `if (!ctx.p) return ctx.fail(401,'AUTH_REQUIRED',...)` **之前**（公开区）。`portalTickets` 票据校验失败按匿名处理，不报错但返回最小摘要。

### 4.4 认证（EP-07 ~ EP-12，v1 兼容 + 六角色入口扩展）

| # | API | 方法 | 入参 | 出参 `data` | 权限 | 同步/异步 | 错误码 | 幂等 |
|---|---|---|---|---|---|---|---|---|
| EP-07 | `/api/auth/register` | POST | `{ username, name, password, role, phone?, credential?, groupCode? }`（`groupCode` 为 v2 可选扩展：申请加入指定组，仅记录意向不改 `PENDING` 语义） | `{ user: publicUser(u), notice }`，`status:'PENDING'` | 公开；`role!=='ADMIN'` | 同步 | v1 六个注册错误码 | v1 |
| EP-08 | `/api/auth/login` | POST | `{ username, password }` | v1 字段不变：`{ token, expiresAt, user, isAdmin, modules }`；**追加** `groupIds:[PG-k...]`、`roleEntry`、`archiveTypes:[...]`（该角色可见的 9 类子集） | 公开；合并查 `users` + `groupAccounts`（X-01） | 同步 | `INVALID_CREDENTIALS` / `CERTIFICATION_REQUIRED` / `ACCOUNT_DISABLED` | v1 |
| EP-09 | `/api/auth/logout` | POST | — | `{ loggedOut:true }` | 登录 | 同步 | `AUTH_REQUIRED` | v1 |
| EP-10 | `/api/auth/me` | GET | — | v1 字段不变：`{ user, modules, policyVersion }`；**追加** `groupIds`、`archiveTypes`、`flowStages` | 登录 | 同步 | `AUTH_REQUIRED` | — |
| EP-11 | `/api/health` | GET | — | v1 字段不变：`{ status:'UP', schemaVersion, users, projects }`；**追加** `groups:90`、`accounts:{owner:90,design:30,supervisor:30,supplier:25,contractor:25,admin:1,total:201}`、`archives`、`sealedPackages`、`backupAdapter:{provider,uploadedToCloud:false}` | 公开 | 同步 | — | — |
| EP-12 | `/api/meta` | GET | — | v1 字段与长度不变（`roles.length===6`、`projectStates.length===5`）；**追加** `archiveTypes`(9)、`flowStages`(10 主步 + 12 子状态)、`groupCount:90`、`portalEntries` | 公开 | 同步 | — | — |

> EP-11 / EP-12 只**追加键**，绝不可删改既有键或改变 `roles` / `projectStates` 数组长度（17 项回归断言）。`users` 字段仍为 v1 `d.users.length`（6），201 账号统计放 `accounts`，避免语义混淆【已裁决 T-09】（/api/health.users 保持 v1 语义=6；201 放 accounts）

### 4.5 项目组与人员搜索（EP-13 ~ EP-17，90 组分页口径）

**分页与检索口径**：
- `GET /api/groups`：`page` 默认 1、`size` 默认 20 / 最大 100；返回 `{items,total,page,size,columns}`；**服务端先按可见性收窄再分页**（`ADMIN` → 全部 90；其他角色 → 仅 `groupMembers` 中 `designatedMembers` 含 `me` 的组），随后在可见集合内做 `q` / `status` / `region` 过滤；默认按 `code` 升序保证翻页稳定。
- **禁止**一次性下发 90 组全量；`size＞100` 钳制为 100；`q` 匹配 `code / name / region / legacyProjectId`，大小写不敏感。
- **隔离维度 = `projectId`（即 `groupCode`，如 `PG-002`）上下文，不是账号全局 `groupIds` 并集**（产品 §4.4 易错点）。所有协作类端点必须同时携带 `projectId` 与 `toUserId`，`authorizeV2` 按 `designatedMembers(projectId)` 判定，禁止用 `user.projectIds` 取并集。
- 人员搜索候选集 = `designatedMembers(projectId) − 自己`，且必须带 `projectId` 或 `groupId`；不得返回全平台 201 账号、不得跨组。
- **人员搜索与读矩阵的关系（产品 §5.2 硬约束 4）**：EP-16 仅返回成员身份信息（`userId/name/role/roleLabel/phone(masked)`），**不含任何档案内容或档案引用**；若未来结果需携带档案引用，必须先经 `canArchive(role, type)` 过滤，保证「能搜索 ⊆ 能查看」，不得成为绕过 54 格的旁路。

| # | API | 方法 | 入参 | 出参 `data` | 权限 | 同步/异步 | 错误码 | 幂等 |
|---|---|---|---|---|---|---|---|---|
| EP-13 | `/api/groups` | GET | `page,size,q,status,region,projectId` | `{ items:[{ id,code,name,region,status,statusLabel,legacyProjectId,memberCount,designatedMembers:{ownerId,designId,supervisorId,supplierIds,contractorIds},createdAt }], total, page, size, columns }`（**`designatedMembers` 仅对 ADMIN 成立；对非 ADMIN 必须省略或为 `null`，只给 `memberCount` + 本人角色摘要（T-10 已裁决，QA 须断言此点）**；成员明细只走 EP-15 且限本组指定成员，不得借 AC-03「每组可完整枚举」之名放宽） | 登录；按可见组收窄 | 同步 | `AUTH_REQUIRED` / `INVALID_QUERY` | — |
| EP-14 | `/api/groups/{id}` | GET | path `id`（`PG-xxx` 或内部 id） | `{ item:{ ...group, members:[{userId,name,role,roleLabel,groupRole,phone(masked)}] } }` | 登录 + 该组指定成员或 ADMIN | 同步 | `AUTH_REQUIRED` / `PROJECT_OUT_OF_SCOPE` / `NOT_FOUND` | — |
| EP-15 | `/api/groups/{id}/members` | GET | `q,role,page,size` | `{ items:[{ userId,name,role,roleLabel,groupRole,phone(masked) }], total, page, size }` | 登录 + 该组指定成员或 ADMIN；**仅本组成员** | 同步 | `AUTH_REQUIRED` / `PROJECT_OUT_OF_SCOPE` / `NOT_FOUND` | — |
| EP-16 | `/api/people/search` | GET | `q`、`projectId` 或 `groupId`（**必填其一**）、`role?`、`page,size` | `{ items:[{ userId,name,role,roleLabel,groupCode,phone(masked) }], total, page, size, hint:'候选集=本项目组指定成员−自己' }` | 登录；仅返回与调用者**同组**的指定成员 | 同步 | `SCOPE_REQUIRED` / `INVALID_QUERY` / `NOT_GROUP_MEMBER` / `RATE_LIMITED` | — |
| EP-17 | `/api/groups/stats` | GET | — | `{ total:90, byStatus:{...}, myGroups, byRole:{...} }`（可选/建议端点） | 登录 | 同步 | `AUTH_REQUIRED` | — |

> **组级主状态（N-02）**：`groups.groupStatus` / `groups.completedAt` 是封存计时唯一来源，由 **EP-86**（仅 ADMIN）推进；v1 `/api/projects/{id}/transition`（EP-73）只作用于 2 条演示项目，**不作用于 90 组**。前端「项目组状态」应读 `GET /api/groups` 返回的 `groupStatus`，不得读 `projects.status`。

### 4.6 定向消息 / 通知 / 召唤（EP-18 ~ EP-27）

> **隔离硬判定（A-02 / A-08 / D-08 / 产品 §4.3 判定链 7 步）**：所有定向端点经 `authorizeV2` 顺序执行：① `projectId` 存在且属 90 组 → ② 发起者 `∈ designatedMembers(projectId)` → ③ `toUserId ∈ designatedMembers(projectId)` 且 ≠ 自己 → ④ 双方属**同一** `projectId`（跨组拒绝）→ ⑤ 单向唯一、不广播不抄送 → ⑥ 结果集过滤 `from===me` 或 `to===me`（**ADMIN 无例外**）→ ⑦ 审计留元数据（内容脱敏）。任一不满足 fail-closed 拒绝。**越权读单条私信属实例级 → 404 `NOT_FOUND`**（D-09，不泄露消息存在性）；若失败原因是类型级权限则仍按 403。

>  **A+ 接受条件（裁决文件「A+ 接受条件」，Phase 2 前端必守）**：① 六角色 **F-12 定向发送界面必须强制携带 `toUserId`**，不得提供「不带收件人」入口；② v1 广播留言板（`POST /api/messages` 不带 `toUserId` 的 L2 回落）**仅作为 17 项回归的 L0 兼容路径保留，不得成为私信旁路**；③ S-05 工程量报价清单等敏感件**必须走定向通道**（EP-46 `toUserIds` 指定收件人，C7），不得落留言板；④ **广播能力不进六角色新私信界面 / 客服浮窗、不进本期验收范围**，前端不得提供群发 / 抄送 / 全组广播入口；⑤ 集成核验须断言「新前端无任何不带 `toUserId` 的发送入口」。**兼容端点保留 ≠ 新界面暴露。**

| # | API | 方法 | 入参 | 出参 `data` | 权限 | 同步/异步 | 错误码 | 幂等 |
|---|---|---|---|---|---|---|---|---|
| EP-18 | `/api/messages` | GET | 无 `box` → **v1 留言板**（原样）；`box=inbox\|sent` → 定向收发箱（可加 `projectId,q,page,size,unreadOnly`） | v1：`{items,total,page,size}`；定向：`{ items:[{id,from,to,fromName,toName,projectId,content(masked),attachmentIds,createdAt,readAt}], total, page, size, unreadCount, box }` | 登录；定向箱严格 `from=me` 或 `to=me`；**ADMIN 普通列表同样只返回与本人收发相关记录（D-08）** | 同步 | `AUTH_REQUIRED` / `INVALID_BOX` | — |
| EP-19 | `/api/messages` | POST | `{ projectId, content, toUserId?, attachmentIds? }`；**带 `toUserId` = 定向私信（L2 委派至 `directMessages`）**；不带 = v1 留言板（17 项回归路径） | 定向：`{ item:{id,from,to,projectId,content(masked),createdAt}, mode:'direct', notificationId }`；v1：`{ item: shapeRecord('messages',...) }` | 登录 + 定向模式走 7 步判定链 | 同步（写私信 + 生成通知 + 当日归档） | `MISSING_FIELD` / `TOUSER_REQUIRED` / `NOT_GROUP_MEMBER` / `PROJECT_OUT_OF_SCOPE` / `NOT_FOUND`（收件人不存在→404）/ `AUDIT_WRITE_FAILED` | 是（强制） |
| EP-20 | `/api/messages/{id}` | GET | path `id` | `id` 命中 `directMessages` → `{ item }` 且经收发可见性；否则落 v1 单条 `{ item: shapeRecord('messages',...) }` | 登录 + 可见性；**非收发双方 → 404 `NOT_FOUND`** | 同步 | `NOT_FOUND` / `PROJECT_OUT_OF_SCOPE` | — |
| EP-21 | `/api/dm/messages` | GET | `box=inbox\|sent`(默认 inbox)、`projectId?,q?,page,size,unreadOnly?` | 同 EP-18 定向分支（**EP-18 的等价别名端点**） | 同 EP-18 | 同步 | 同 EP-18 | — |
| EP-22 | `/api/dm/messages` | POST | `{ toUserId`(**必填**)`, projectId, content, attachmentIds? }` | 同 EP-19 定向分支；**此端点强制 `toUserId`，不接受留言板回落** | 登录 + 7 步判定链 | 同步 | `TOUSER_REQUIRED` / `SELF_MESSAGE_FORBIDDEN` / `NOT_GROUP_MEMBER` / `NOT_FOUND` | 是（强制） |
| EP-23 | `/api/dm/messages/{id}` | PATCH | `{ read:true }`（或 `GET` 单条） | `{ item:{...,readAt} }` | 登录 + **仅收件人**可标已读；GET 仅收发双方 | 同步 | `NOT_FOUND` / `PERMISSION_DENIED` | 是 |
| EP-24 | `/api/notifications` | GET | `since?`(ISO)、`type?`、`page,size` | `{ items:[{ id,type:'MESSAGE'\|'CALL'\|'SUMMON'\|'FLOW'\|'ARCHIVE'\|'SYSTEM', title, body(masked), fromUserId, projectId, refId, flash, ring, createdAt, consumedAt }], total, unreadCount, serverTime, pollIntervalMs:5000 }` | 登录；**仅本人** | 同步拉取 + 前端 5s 轮询 | `AUTH_REQUIRED` | — |
| EP-25 | `/api/notifications/ack` | POST | `{ ids:[...] }` | `{ acked:[...], remaining }` | 登录；仅能 ack 本人通知 | 同步 | `MISSING_FIELD` / `NOT_FOUND` | 是 |
| EP-26 | `/api/calls` | POST | `{ toUserId, projectId, kind:'SUMMON'\|'CALL', note? }` | `{ call:{id,from,to,projectId,kind,createdAt}, notificationId, flash:true, ring:true, notice:'已向指定成员发起召唤' }` | 登录 + 7 步判定链（同组指定成员） | 同步 | `MISSING_FIELD` / `NOT_GROUP_MEMBER` / `NOT_FOUND` / `RATE_LIMITED` | 是（强制） |
| EP-27 | `/api/calls` | GET | `projectId?,direction=in\|out,page,size` | `{ items,total,page,size }`（仅本人收发） | 登录；仅本人 | 同步 | `AUTH_REQUIRED` | — |

> **实现约束**：EP-18/19/20 的 L2 分支与 EP-21/22/23 必须在 `RESOURCES` 通用 CRUD 循环**之前**匹配（§2.6）。EP-19 不带 `toUserId` 时**必须**原样落 v1 分支，否则 17 项回归的 `POST /api/messages`（手机号/证件号双打码断言）失败。召唤（EP-26）与闪烁铃声（EP-24 的 `flash`+`ring`）为同一通知链路两个动作，合并计 1 项但分别可测（产品 F-11）。

### 4.7 客服浮窗 / 附件上传下载（EP-28 ~ EP-33）

> **上传设计口径（A-04）**：`POST /api/files/upload` 使用 **base64-in-JSON**，复用现有 `readBody` 的 `JSON.parse`；`server/index.js` 按路径白名单把该端点限额放宽到 **8MB**（≈6MB 二进制），其余 `/api/*` 仍 1MB。允许 MIME 白名单：`image/png|jpeg|webp|gif`、`application/pdf`、`application/msword`、`application/vnd.openxmlformats-officedocument.*`、`application/vnd.ms-excel`、`text/plain`；单文件 ≤6MB；`base64` 必须可通过 `Buffer.from(...,'base64')` 回环校验长度。**`application/zip` 已由 T-03 裁决禁用**（安全优先，避免可执行 / 压缩包绕过），不得加入白名单；

> 白名单以 `phase1_decisions_20261205_v1.md` T-03 为准。 **下载权限（F-09 / D-09）**：`能下载 ⊆ 能查看`，且**必须先类型级、再实例级**（裁决链：`authorizeFileDownload` 内部先按 `attachments.refType` 找到档案类型并跑 `canArchive`，再判实例归属）。按 `refType` 分流：`archives` → `canArchive(role, archive.type)`（54 格，**不通过即 403**，含 `acceptance` 等业务角色「无」格的附件下载）；`directMessages` → 收发双方；`serviceChats` → 工单本人 / ADMIN；`dailyArchives` → 项目可见范围；`contracts|quotes|plans` → 流程参与方（定向判定，不套用档案 54 格）；已归档为 `archives` 记录的按 54 格。

> **类型级通过但实例归属不通过（他人 `fileId`、id 不存在）→ 404 `NOT_FOUND`**（与「文件不存在」响应一致，不泄露实例存在性）。两者不矛盾，顺序不得颠倒。

**server 层二进制分流骨架（伪代码，backend-engineer）**：

```
// server/index.js · createAppServer 内，pathname.startsWith('/api/') 分支之前
if (req.method === 'GET' && /^\/api\/files\/[A-Za-z0-9_-]+\/download$/.test(pathname)) {
  const fileId = pathname.split('/')[3];
  // ① 引擎内部授权（不作为对外 HTTP 路由暴露，避免下发 filePath）
  const auth = engine.authorizeFileDownload(fileId, extractToken(req.headers));
  if (!auth.ok) { writeJson(res, auth.status, { ok:false, errCode:'NOT_FOUND', message:'文件不存在', traceId }); return; }
  // ② diskKey 为服务端生成的安全文件名，二次校验不得越出 FILE_DIR
  const disk = safeStaticPath(FILE_DIR, '/' + auth.diskKey);
  if (!disk) { writeJson(res, 404, { ok:false, errCode:'NOT_FOUND', ... }); return; }
  // ③ 二进制直读，Content-Disposition 用经过转义的 fileName
  res.writeHead(200, { ...SECURITY_HEADERS,
    'Content-Type': auth.mime,
    'Content-Disposition': 'attachment; filename="' + encodeURIComponent(auth.fileName) + '"',
    'Content-Length': auth.size, 'X-Trace-Id': auth.traceId });
  fs.createReadStream(disk).pipe(res);
  return;
}
```

| # | API | 方法 | 入参 | 出参 `data` | 权限 | 同步/异步 | 错误码 | 幂等 |
|---|---|---|---|---|---|---|---|---|
| EP-28 | `/api/service/chat` | GET | `ticketId?,page,size` | `{ ticket:{id,status,createdAt,ownerId}, items:[{ id,role:'USER'\|'BOT'\|'ADMIN',content(masked),attachmentIds,createdAt }], total,page,size }` | 登录；仅本人 `ticket`（ADMIN 可带 `ticketId` 查全部） | 同步 | `AUTH_REQUIRED` / `NOT_FOUND` / `PERMISSION_DENIED` | — |
| EP-29 | `/api/service/chat` | POST | `{ ticketId?, content, attachmentIds?, projectId? }` | `{ message:{...}, reply:{ content, ruleKey, auto:true }, ticket:{id,status:'AUTO_REPLIED'\|'WAITING_HUMAN'}, notice:'规则式应答，未调用大模型' }` | 登录（六角色一致，能力不裁剪） | 同步（规则式，无外部调用）；**同时触发当日归档** | `MISSING_FIELD` / `FILE_TOO_LARGE` / `UNSUPPORTED_MEDIA_TYPE` / `AUDIT_WRITE_FAILED` / `RATE_LIMITED` | 是（强制） |
| EP-30 | `/api/service/faq` | GET | — | `{ items:[{ key,question,answer }] }`（静态规则库，可前端内置） | 公开 | 同步 | — | — |
| EP-31 | `/api/files/upload` | POST | `{ fileName, mime, size, base64, projectId, category:'PHOTO'\|'DOC'\|'ARCHIVE'\|'CHAT'\|'DAILY', refType?, refId? }` | `{ item:{ id,fileName,mime,size,ownerId,projectId,category,refType,refId,createdAt }, notice }`；**不含 `diskKey`/`filePath`** | 登录 + `projectId` 在可见组范围 | 同步（写盘） | `MISSING_FIELD` / `INVALID_BASE64` / `FILE_TOO_LARGE` / `UNSUPPORTED_MEDIA_TYPE` / `PROJECT_OUT_OF_SCOPE` / `AUDIT_WRITE_FAILED` | 是（强制） |
| EP-32 | `/api/files/{id}` | GET | path `id` | `{ item:{ id,fileName,mime,size,ownerId,projectId,category,refType,refId,createdAt,downloadable } }` | 登录 + 可见性（同下载判定） | 同步 | `NOT_FOUND` | — |
| EP-33 | `/api/files/{id}/download` | GET | path `id` | **二进制流**（非 `{ok,data}` 包装）；`Content-Type` / `Content-Disposition` / `Content-Length` / `X-Trace-Id` | 登录 + **D-09 两步判定：先按 `refType` 跑类型级 `canArchive`，再判实例归属** | 同步 | `PERMISSION_DENIED`（类型级「无」格 → 403）/ `NOT_FOUND`（实例级：他人 `fileId`、id 不存在 → 404） | — |

### 4.8 9 类档案（EP-34 ~ EP-41）

**9 个 `type` 枚举值（原样采用产品 RK-01~09，小写下划线）**：

| # | `type` | 中文名（纪要第 11 条） |
|---|---|---|
| RK-01 | `project_contract` | 项目合同 |
| RK-02 | `material_contract` | 材料合同 |
| RK-03 | `labor_agreement` | 劳务协议 |
| RK-04 | `drawings` | 工程图纸 |
| RK-05 | `documents` | 工程资料 |
| RK-06 | `budget` | 工程预算 |
| RK-07 | `settlement` | 工程结算 |
| RK-08 | `warranty` | 工程维保（与 v1 `/api/warranty` 同名异义，见 §2.9） |
| RK-09 | `acceptance` | 竣工验收单（**仅 ADMIN**，D-03） |

> 读矩阵 54 格见 §6.2；所有 `GET` 必须先 `canArchive(role, type)` 再 `shapeRecord('archives', row, role)`；**D-09 场景级二分（「按端点形态二分」已被裁决否决）**：**类型级**（54 格「无」格 / `canArchive` 不通过，含列表 EP-35、单条 EP-36、下载 EP-33 的类型前置判定）一律 **403 `PERMISSION_DENIED` 且响应体不含该档案任何字段**；**实例级**（类型级通过后，具体 id 不存在或实例不属本人可见范围）才 **404 `NOT_FOUND`**（与「记录不存在」一致）。**执行顺序必须先类型级再实例级**；AC-06 反向对照：先 ADMIN 同 id 读到 → 再业务角色得 **403**。errCode 已按产品 §5.2 统一收口，不再使用细分码。写权限按 D-02 W1~W5（写 ⊆ 读 + 归口角色 + `designatedMembers` + 正确 `projectId`）。

| # | API | 方法 | 入参 | 出参 `data` | 权限 | 同步/异步 | 错误码 | 幂等 |
|---|---|---|---|---|---|---|---|---|
| EP-34 | `/api/archives/types` | GET | — | `{ total:9, items:[{ type,label,visible }], allowedTypes:[...] }`（`visible` 按当前角色） | 登录 | 同步 | `AUTH_REQUIRED` | — |
| EP-35 | `/api/archives` | GET | `projectId`(**必填**)、`type?`、`q?`、`status?`、`page,size` | `{ items:[{ id,projectId,type,typeLabel,title,version,status,fileIds,createdBy,createdAt,sealed:false }], total,page,size,allowedTypes }` | 登录 + 54 格过滤 + 项目可见范围；**已封存项目 → 410 `SEALED`** | 同步 | `SCOPE_REQUIRED` / `PERMISSION_DENIED` / `PROJECT_OUT_OF_SCOPE` / `SEALED` | — |
| EP-36 | `/api/archives/{id}` | GET | path `id` | `{ item }`（含 `fileIds` 元数据，**无 `diskKey`/`filePath`**） | 登录 + **先类型级 `canArchive`（「无」格 403）→ 再实例级归属（404）** + 项目范围（D-09） | 同步 | `PERMISSION_DENIED`（类型级）/ `NOT_FOUND`（实例级）/ `SEALED` | — |
| EP-37 | `/api/archives` | POST | `{ projectId, type, title, version?, effectiveDate?, note?, fileIds? }` | `{ item }` | 登录 + 写 ⊆ 读 + 归口角色 + 指定成员 + `projectId` | 同步 | `MISSING_FIELD` / `PERMISSION_DENIED` / `DUPLICATE_ARCHIVE` / `AUDIT_WRITE_FAILED` | 是（强制） |
| EP-38 | `/api/archives/{id}` | PUT | `{ title?, version?, status?, note? }` | `{ item }` | 登录 + 该档案可写（同 EP-37） | 同步 | `NOT_FOUND` / `PERMISSION_DENIED` / `INVALID_ARCHIVE_STATE` | 是 |
| EP-39 | `/api/archives/{id}/files` | POST | `{ fileIds:[] }` | `{ item }`（挂载附件，附件 `refType='archives'`） | 登录 + 该档案可写 | 同步 | `NOT_FOUND` / `PERMISSION_DENIED` / `UNSUPPORTED_MEDIA_TYPE` | 是 |
| EP-40 | `/api/archives/{id}/archive` | POST | `{ note? }` | `{ item:{...,status:'ARCHIVED'}, backup:{ provider:'local-sim', uploadedToCloud:false, key, at, ok } }` | 登录 + 可写；归档动作触发 `BackupAdapter.put()` | 同步（作业式） | `NOT_FOUND` / `PERMISSION_DENIED` / `INVALID_ARCHIVE_STATE` / `AUDIT_WRITE_FAILED` | 是（强制） |
| EP-41 | `/api/archives/{id}` | DELETE | — | `{ deleted:id }` | **仅 ADMIN**；已封存项目禁止 | 同步 | `ADMIN_ONLY` / `NOT_FOUND` / `SEALED` | 是 |

### 4.9 业务流程（EP-42 ~ EP-57，D-04 双层口径）

**两层映射表（严格不丢任何纪要第 13 条原文动作）**：

| 主步（S） | 纪要原文动作 | 子状态（WF） | 门禁 |
|---|---|---|---|
| S-01 | 业主与设计协商投入预算 | `WF_01_BUDGET_NEGOTIATION` | — |
| S-02 | 调整并确认符合业主方案的施工图纸 | `WF_02_DRAWING_CONFIRMED` | — |
| S-03 | 录入施工地址/楼层/位置/垂直运输信息，并同步工程预算 | `WF_03_SITE_INFO_SYNCED` | — |
| S-04a | 审图、列清单、计算工程量、套单价、生成预算表 | `WF_04_BUDGET_TABLE_READY` | — |
| S-04b | **业主总价确认** | `WF_05_OWNER_PRICE_CONFIRMED` | **C1** |
| S-05 | 向**指定**材料供应/施工人员发送工程量报价清单 | `WF_06_QUOTE_SENT` | C1 / C3 / C7 |
| S-06a | 回复业主、互相议价 | `WF_07_NEGOTIATING` | — |
| S-06b | 报价确定、合同协议签署 | `WF_08_CONTRACT_SIGNED` | C4 |
| S-07 | 回传材料合同、劳务协议和工程结算 | `WF_09_SETTLEMENT_RETURNED` | C5 |
| S-08 | 依据施工图编写施工计划表、施工方案 | `WF_10_PLAN_READY` | C6（依赖 S-02） |
| S-09 | 按施工计划表核实材料工程量并制定材料计划表 | `WF_11_MATERIAL_PLAN_READY` | C6（依赖 WF_10） |
| S-10 | 形成项目开工报告后启动项目工程 | `WF_12_START_REPORT_READY` | **C2**（DRAFT→ACTIVE 仅 ADMIN） |

> 项目主状态机（v1，冻结）`DRAFT→ACTIVE→COMPLETED→WARRANTY→CLOSED` **不被子状态替代**；`WF_12` 达成后由 ADMIN 推进 `DRAFT→ACTIVE`（A-07）。子状态 `flowStates` 集合按 `projectId` 存一份，`flowSteps` 存逐步流水（含操作人、时间戳、产出物引用、审计 id）。门禁 C1~C8 在 `shared/flow.js` 内集中校验，违反时返回 `FLOW_STAGE_NOT_READY`(409) 并写审计拒绝留痕、状态不迁移。 **报价清单可见性（Q-16 / N-01 已裁决，见 `phase1_decisions_20261205_v1.md`）**：`quotes` **是定向流程单据、不属于 `budget` 档案、不受 54 格读矩阵裁剪**。EP-45~48 的 `items[].unitPrice` 与 `totalAmount` 仅对「**该报价单指定收发双方 + 本组 OWNER + ADMIN**」可见；

> 非参与方 / 同组其他成员 / 跨组成员整单不可见（列表 0 条、单条按实例级 404）。`shapeRecord('quotes')` 只做脱敏、不做金额置空，**金额裁剪不得调用 `canArchive(role,'budget')`**。**EP-46 的 `archiveRef` 仅写脱敏摘要**（清单名称 / 条目数 / 版本 / 时间，禁止 `unitPrice`/`totalAmount`/收件人明细），完整清单只留 `quotes` 定向上下文、**不进 9 类档案库的 `documents`**（显式修订 D-06 归类，防止全员可读的 `documents` 把单价泄露给第三方、违反第 9 条）。SUPPLIER/CONTRACTOR 仍不能通过 `/api/archives?type=budget` 读工程预算档案；**54 格矩阵一格不改**。详见 §6.4 两条通道原则与 §5.1 `quotes` 行。

| # | API | 方法 | 入参 | 出参 `data` | 权限 | 同步/异步 | 错误码 | 幂等 |
|---|---|---|---|---|---|---|---|---|
| EP-42 | `/api/flow/stages` | GET | — | `{ mainSteps:[{ key:'S-01'..'S-10', label, actions, ownerRoles, artifacts }], totalMain:10, subStages:[{ key:'WF_01_...'..'WF_12_...', order, mainStep, guard, ownerRoles, requiredArtifacts }], totalSub:12, guards:['C1'..'C8'] }` | 公开（或登录） | 同步 | — | — |
| EP-43 | `/api/flow/{projectId}` | GET | path `projectId` | `{ projectId, currentStage, currentOrder, steps:[{ stageKey,status,startedAt,completedAt,by,artifacts }], percent, canAdvance, nextStage, guardsPassed }` | 登录 + 项目可见范围 | 同步 | `AUTH_REQUIRED` / `PROJECT_OUT_OF_SCOPE` / `NOT_FOUND` | — |
| EP-44 | `/api/flow/{projectId}/step` | POST | `{ action:'COMPLETE'\|'ADVANCE'\|'REOPEN', stageKey, artifacts?, note? }` | `{ step, currentStage, nextStage, flowCompleted, guardsChecked }` | 登录 + 该 WF 步归口角色（产品 §5.4）+ 指定成员 + `projectId`；门禁由 `flow.js` 校验 | 同步 | `MISSING_FIELD` / `INVALID_FLOW_ACTION` / `INVALID_FLOW_STEP` / `FLOW_STEP_FORBIDDEN` / `FLOW_STAGE_NOT_READY` / `AUDIT_WRITE_FAILED` | 是（强制） |
| EP-45 | `/api/flow/quotes` | GET | `projectId,status?,toUserId?,page,size` | `{ items:[{ id,projectId,from,toUserIds,items:[{name,spec,unit,qty,unitPrice,note}],status,round,createdAt }], total,page,size }` | 登录 + 项目范围 + **仅发送方/被指定收件方/ADMIN/OWNER** | 同步 | `PROJECT_OUT_OF_SCOPE` / `NOT_FOUND` | — |
| EP-46 | `/api/flow/quotes` | POST | `{ projectId, toUserIds:[...]`(必填，指定供应/施工人员)`, items:[{ name,spec,unit,qty,unitPrice?,note }], note? }` | `{ quote, notifications:[...], archiveRef:{ type:'documents', id, summary:{ listName, itemCount, version, generatedAt } } }`（**Q-16 显式修订 D-06 归类**：`archiveRef` 仅写**脱敏摘要**用于流程留痕，**禁止含 `unitPrice`/`totalAmount`/收件人明细**；完整清单只留在 `quotes` 定向上下文，**不进 9 类档案库的 `documents`**，否则全员可读的 `documents` 会把单价泄露给第三方、违反第 9 条） | 登录（DESIGN / ADMIN 代业主方）+ 7 步判定链 + **C1 门禁（WF_05 已达成）**；单价仅指定收发双方 + 本组 OWNER + ADMIN 可见 | 同步 | `MISSING_FIELD` / `NOT_GROUP_MEMBER` / `FLOW_STAGE_NOT_READY` / `PERMISSION_DENIED` / `AUDIT_WRITE_FAILED` | 是（强制） |
| EP-47 | `/api/flow/quotes/{id}/reply` | POST | `{ content, toUserId? }` | `{ reply }`（定向，回复业主） | 登录 + 该报价收发双方 | 同步 | `NOT_FOUND` / `PERMISSION_DENIED` / `QUOTE_SEALED` | 是 |
| EP-48 | `/api/flow/quotes/{id}/negotiate` | POST | `{ round, items?:[{ itemId,unitPrice }], content? }` | `{ quote, round, negotiation }` | 登录 + 参与方（SUPPLIER/CONTRACTOR/OWNER） | 同步 | `NOT_FOUND` / `PERMISSION_DENIED` / `QUOTE_SEALED` | 是 |
| EP-49 | `/api/flow/quotes/{id}/finalize` | POST | `{ confirmed:true, totalAmount, comment? }` | `{ quote:{...,status:'FINALIZED'}, ownerPriceConfirmed:{ confirmedBy, confirmedAt }, nextStage:'WF_06_QUOTE_SENT' }` | **OWNER**（本组业主）或 ADMIN | 同步 | `NOT_FOUND` / `PERMISSION_DENIED` / `QUOTE_SEALED` / `FLOW_STAGE_NOT_READY` | 是（强制） |
| EP-50 | `/api/flow/contracts` | GET | `projectId,type?,status?,page,size` | `{ items:[{ id,projectId,type,title,amount?,partyUserIds,fileIds,status,signAt,createdAt }], total,page,size }` | 登录 + 类型可见性复用 54 格 + 项目范围 | 同步 | `PERMISSION_DENIED` / `PROJECT_OUT_OF_SCOPE` | — |
| EP-51 | `/api/flow/contracts` | POST | `{ projectId, type:'project_contract'\|'material_contract'\|'labor_agreement'\|'settlement', quoteId?, title, amount?, partyUserIds:[], fileIds? }` | `{ contract }` | 登录 + 归口角色 + 指定成员 + `projectId` + 写 ⊆ 读 | 同步 | `MISSING_FIELD` / `PERMISSION_DENIED` / `FLOW_STAGE_NOT_READY` / `AUDIT_WRITE_FAILED` | 是 |
| EP-52 | `/api/flow/contracts/{id}/sign` | POST | `{ signed:true, signerName?, fileId? }` | `{ contract:{...,status:'SIGNED',signedAt}, archiveId }`（同步写对应 9 类档案 + 触发 WF_08） | 登录 + 签署方（OWNER / SUPPLIER / CONTRACTOR）| 同步 | `NOT_FOUND` / `PERMISSION_DENIED` / `FLOW_STAGE_NOT_READY` | 是（强制） |
| EP-53 | `/api/flow/contracts/{id}/return` | POST | `{ fileIds:[], note? }` | `{ contract, archiveIds:[] }`（回传材料合同/劳务协议/工程结算 → 3 类档案入库，触发 WF_09；DESIGN/SUPERVISOR 对 `settlement` 仍不可见） | 登录 + SUPPLIER / CONTRACTOR | 同步 | `NOT_FOUND` / `PERMISSION_DENIED` / `FLOW_STAGE_NOT_READY` | 是 |
| EP-54 | `/api/flow/plans` | GET | `projectId,kind?,page,size` | `{ items:[{ id,projectId,kind,title,version,content?,fileIds,status,createdBy,createdAt }], total,page,size }` | 登录 + 项目范围（`documents` 全员可读） | 同步 | `PROJECT_OUT_OF_SCOPE` / `NOT_FOUND` | — |
| EP-55 | `/api/flow/plans` | POST | `{ projectId, kind:'CONSTRUCTION_SCHEDULE'\|'CONSTRUCTION_SCHEME'\|'MATERIAL_PLAN'\|'START_REPORT', title, content?, items?, fileIds? }` | `{ plan }` | 登录 + D-06：S-08/S-09 由 CONTRACTOR 发起、SUPERVISOR/ADMIN 审核；`START_REPORT` 由 CONTRACTOR/ADMIN 汇总 | 同步 | `MISSING_FIELD` / `INVALID_FLOW_ACTION` / `PERMISSION_DENIED` / `FLOW_STAGE_NOT_READY` | 是 |
| EP-56 | `/api/flow/plans/{id}` | PUT | `{ title?,content?,items?,fileIds?,version? }` | `{ plan }` | 登录 + 可写（同上） | 同步 | `NOT_FOUND` / `PERMISSION_DENIED` | 是 |
| EP-57 | `/api/flow/start` | POST | `{ projectId, startReportId?, confirm:'START' }` | `{ startReport, projectStatus, transitioned:boolean, transitionPending:boolean, notice }`；**非 ADMIN 时 `transitionPending:true`，不推进状态** | OWNER / CONTRACTOR / ADMIN；**状态推进仅 ADMIN**（A-07，复用 v1 `transition` 校验，不新写状态机） | 同步 | `CONFIRM_REQUIRED` / `FLOW_STAGE_NOT_READY` / `PERMISSION_DENIED` / `INVALID_TRANSITION` / `AUDIT_WRITE_FAILED` | 是（强制） |

### 4.10 每日归档 / 封存 / 云端备份（EP-58 ~ EP-66、EP-86）

> **每日归档覆盖率 100% 的实现保障（F-13 / AC-07）**：不依赖前端主动调用。后端在 `POST /api/service/chat`、`POST /api/messages`（含定向）、`POST /api/files/upload`（`category='PHOTO'|'DAILY'`）等写入路径**统一收口**调用 `flow.recordDaily(engine, ctx, {projectId, texts, photoFileIds})`，按 `projectId` + `date` 幂等追加到 `dailyArchives` 与 `archive/daily/＜projectId＞/＜yyyy-mm-dd＞/`（文字 JSON + 照片实体引用/复制），并触发 `BackupAdapter.put()`；EP-59 提供显式补归档与查询。

>  **封存顺序事务（A7 / D-07 / AC-08）**：`POST /api/archive/seal` 必须严格按 `① 校验资格+confirm → ② 生成 manifest + 写封存包到 archive/sealed/ 并 flush → ③ 写审计（失败即 422，且**不执行清空**）→ ④ 清空该项目原业务资料集合并 flush → ⑤ 写封存索引` 顺序；任一步异常立即中止且**不清空**。封存包 append-only，普通业务端点读取返回 `404 NOT_FOUND` 或 `410 SEALED`，仅 `/api/archive/index` 与审计端点可见。计时起点 = **组级 `groups.completedAt`**（管理员经 EP-86 把该组 `groupStatus` 推进到 `COMPLETED` 时写入），**每组独立、不因 `legacyProjectId` 复用而串组**；启动扫描 `scanSealCandidates(d, now)` + 管理员二次确认。

>  **N-02 修正（产品侧核对 / Q-17，Phase 2 必读）**：扫描主体是 **90 个 v2 `groups`**，**不是** L0 冻结的 `d.projects`（仅 2 条演示项目，且 v1 `RESOURCES.projects` 无 `completedAt` 字段，`monthsSince(undefined, now)` 为 NaN → 90 组永远不会被列为候选）。`projects` **仅作兼容演示映射，不作扫描 / 计时 / 清空源**。清空严格按 `projectId`（`PG-xxx`）隔离：只清 v2 集合中该组的数据，**绝不触碰 L0 冻结的 12 个键**（`users/sessions/customers/projects/progress/budgets/materials/changes/warranty/messages/shares/audit/counters），也不误伤其它 89 组。

> 组级状态由 **EP-86**（仅 ADMIN）推进，复用 v1 `PROJECT_TRANSITIONS` 校验表，不新增状态机、不破坏 L0 契约。 **字段口径对齐（以裁决文件「补记」为准）**：`phase1_decisions_20261205_v1.md` Q-17 裁决早期的「`flowStates.completedAt`」表述，已由「补记：架构侧 EP-86 与 Q-16 的确认」**统一更正为 `groups.completedAt`**（同一语义：组级、每组独立、不依赖 v1 `projects`），**以 EP-86 为唯一判据**。`flowStates` 仅存 12 个流程子状态，`flowSteps.completedAt` 是流程步完成时间，二者**均不得**作为封存计时源，避免 Phase 3 按两个字段断言。

| # | API | 方法 | 入参 | 出参 `data` | 权限 | 同步/异步 | 错误码 | 幂等 |
|---|---|---|---|---|---|---|---|---|
| EP-58 | `/api/archive/daily` | GET | `projectId,dateFrom?,dateTo?,page,size` | `{ items:[{ id,projectId,date,textCount,photoCount,diskKey,backupRef,createdAt }], total,page,size }` | 登录 + 项目可见范围 | 同步 | `SCOPE_REQUIRED` / `PROJECT_OUT_OF_SCOPE` | — |
| EP-59 | `/api/archive/daily` | POST | `{ projectId, date:'YYYY-MM-DD', texts:[{ content,at? }], photoFileIds:[], note? }` | `{ archive:{ id,projectId,date,textCount,photoCount }, backup:{ provider:'local-sim', uploadedToCloud:false, key, at, ok }, notice:'已本地真实落盘；未真实上云' }` | 登录 + 项目范围 + 指定成员 | 同步作业式 | `MISSING_FIELD` / `DAILY_ARCHIVE_EXISTS` / `FILE_TOO_LARGE` / `UNSUPPORTED_MEDIA_TYPE` / `AUDIT_WRITE_FAILED` | 是（**强制**，按 `projectId+date` 去重） |
| EP-60 | `/api/archive/seal/preview` | POST | `{ projectId }` | `{ eligible, reason（ELIGIBLE / NOT_YET_3_MONTHS / NO_COMPLETED_AT / INVALID_COMPLETED_AT / SEAL_ALREADY_DONE）, groupStatus, completedAt（取自 groups.completedAt）, eligibleAt, wouldClear:{ archives,attachments,dailyArchives,quotes,contracts,plans,flowSteps,flowStates,directMessages }（**仅 v2 集合、按 projectId 隔离**）, untouchedL0Keys:['users','sessions','customers','projects','progress','budgets','materials','changes','warranty','messages','shares','audit','counters'], estimatedBytes, notice:'dry-run，不执行任何写操作；L0 冻结集合不在清空范围' }` | **ADMIN** | 同步（只读） | `ADMIN_ONLY` / `NOT_FOUND` / `SEAL_NOT_ELIGIBLE` | — |
| EP-61 | `/api/archive/seal` | POST | `{ projectId, confirm:'SEAL' }` | `{ seal:{ id,projectId,sealedAt,manifestKey,packageBytes,itemCount,types:[9类] }, backup:{ provider:'local-sim', uploadedToCloud:false, key, at }, cleared:{...}, auditId, notice }` | **ADMIN 仅** + 二次确认 | 同步作业式 | `CONFIRM_REQUIRED` / `ADMIN_ONLY` / `NOT_FOUND` / `SEAL_NOT_ELIGIBLE` / `SEAL_ALREADY_DONE` / `SEAL_WRITE_FAILED` / `AUDIT_WRITE_FAILED` | 是（**强制**） |
| EP-62 | `/api/archive/index` | GET | `projectId?,page,size` | `{ items:[{ sealId,projectId,projectCode,sealedAt,packageBytes,itemCount,types,backupRef,auditTrail }], total,page,size }`；非 ADMIN 仅返回本人组摘要、**不含内容** | 登录（ADMIN 全部 / 其余本组摘要） | 同步 | `AUTH_REQUIRED` / `NOT_FOUND` | — |
| EP-63 | `/api/archive/backup/status` | GET | — | `{ provider:'local-sim', configured:false, uploadedToCloud:false, lastBackupAt, lastKey, pendingCount, note:'未配置真实对象存储凭证，本期未真实上云', configKeys:['BACKUP_ADAPTER','BACKUP_BUCKET','BACKUP_REGION'] }` | **ADMIN** | 同步 | `ADMIN_ONLY` | — |
| EP-64 | `/api/admin/archive/scan` | POST | `{ dryRun?:true }` | `{ scanned, candidates:[projectId], sealed:[], skipped:[{ projectId,reason }] }` | **ADMIN** | 同步作业式 | `ADMIN_ONLY` / `AUDIT_WRITE_FAILED` | 是 |
| EP-65 | `/api/admin/accounts` | GET | `role?,page,size` | `{ items:[{ id,code,username,name,role,roleLabel,source:'users'\|'pool',status,groupIds }], total:201, byRole:{...},page,size }`（AC-03 断言用；手机号打码） | **ADMIN** | 同步 | `ADMIN_ONLY` | — |
| EP-66 | `/api/admin/backup/jobs` | GET | `page,size` | `{ items:[{ id,at,provider,key,ok,trigger }], total,page,size }`（可选/建议） | **ADMIN** | 同步 | `ADMIN_ONLY` | — |
| EP-86 | `/api/admin/groups/{id}/transition` | POST | `{ to }`（`to ∈ PROJECT_STATES`；`id` 为 `PG-xxx` 或组内部 id） | `{ item:{ id, code, groupStatus, statusLabel, completedAt?, sealedAt? } }`；当 `to==='COMPLETED'` 写 `groups.completedAt = now()` 作为该组封存计时起点 | **仅 ADMIN**；复用 v1 `PROJECT_TRANSITIONS` 校验表，不新增状态机 | 同步 | `ADMIN_ONLY` / `NOT_FOUND` / `INVALID_STATE` / `INVALID_TRANSITION` / `PERMISSION_DENIED` / `AUDIT_WRITE_FAILED` | v1 |

> **为何需要 EP-86（N-02 / Q-17）**：90 个项目组在 `groups` 集合，而 v1 `/api/projects/{id}/transition`（EP-73）只作用于 L0 冻结的 2 条 `projects`。若不提供组级状态推进，90 组永远无法进入 `COMPLETED`，用户第 12 条「竣工三个月封存」与 AC-08 不可执行。该端点**不改变 EP-73 的任何行为**，仅在 `groups` 上复用同一张迁移表；`scanSealCandidates` 以 `groups.groupStatus` + `groups.completedAt` 为唯一判据。组级状态推进写 `GROUP_TRANSITION` 审计。

**BackupAdapter 接口骨架（伪代码，`shared/flow.js`）**：

```
// 接口（可插拔）
interface BackupAdapter {
  name: string;                       // 'local-sim'
  configured: boolean;                // 本期 false
  put(key, payload, meta) -> { provider, key, at, ok, uploadedToCloud }
}
// 本地模拟实现：真实写 backups/cloud-sim/<yyyy-mm-dd>/<key>，追加 backups/backup-index.jsonl
// 配置位（环境变量 / store 配置键，不硬编码凭证）：
//   BACKUP_ADAPTER=local-sim | s3 | oss | cos
//   BACKUP_BUCKET / BACKUP_REGION / BACKUP_ENDPOINT   【已裁决 T-01：本期不真实上云，provider:local-sim】
// 所有返回体强制带 uploadedToCloud:false 与 provider:'local-sim'；禁止出现「已上云」表述
// 备份失败不阻断主写入（沿用 store.js「备份失败不阻断」策略），但写 backupJobs 留痕并在 status 反映
```

### 4.11 兼容保留端点（EP-67 ~ EP-85，L0 冻结，语义一字不改）

| # | API | 方法 | 入参 | 出参 `data` | 权限 | 同步/异步 | 错误码 | 幂等 |
|---|---|---|---|---|---|---|---|---|
| EP-67 | `/api/overview` | GET | — | v1 KPI + 图表聚合（`moneyVisible` 按 `can(role,'budgets','r')`） | 登录 | 同步 | `AUTH_REQUIRED` | — |
| EP-68 | `/api/{resource}` | GET | `projectId?,status?,q?,page,size`（`size` 默认 50 / max 200） | `{ items,total,page,size }` + `columns`，经 `scoped()` + `shapeRecord()` | 登录 + `can(role,resource,'r')` | 同步 | `AUTH_REQUIRED` / `PERMISSION_DENIED` | — |
| EP-69 | `/api/{resource}` | POST | 各资源 `def.required` 字段 | `{ item: shapeRecord(...) }` + `conflictType:null` | 登录 + `can(...,'w')` + `projectId` 在 `projectIds` | 同步 | `MISSING_FIELD` / `PROJECT_OUT_OF_SCOPE` / `PERMISSION_DENIED` / `AUDIT_WRITE_FAILED` | v1 |
| EP-70 | `/api/{resource}/{id}` | GET | path `id` | `{ item: shapeRecord(...) }` | 登录 + 范围校验 | 同步 | `NOT_FOUND` / `PROJECT_OUT_OF_SCOPE` | — |
| EP-71 | `/api/{resource}/{id}` | PUT | 白名单字段 patch | `{ item }` | 登录 + `can(...,'w')` | 同步 | `NOT_FOUND` / `PERMISSION_DENIED` | v1 |
| EP-72 | `/api/{resource}/{id}` | DELETE | — | `{ deleted:id }` | 登录 + `can(...,'d')` | 同步 | `NOT_FOUND` / `PERMISSION_DENIED` | v1 |
| EP-73 | `/api/projects/{id}/transition` | POST | `{ to }` | `{ item:{...,statusLabel} }` | **仅 ADMIN** | 同步 | `PERMISSION_DENIED` / `INVALID_STATE` / `INVALID_TRANSITION` / `NOT_FOUND` | v1 |
| EP-74 | `/api/shares` | GET | — | `{ items,total }` | 登录（ADMIN 全部 / 其余本人创建） | 同步 | `AUTH_REQUIRED` | — |
| EP-75 | `/api/shares` | POST | `{ projectId,scope,expiresInHours }` | `{ share,url,notice }` | 登录 + 项目范围 | 同步 | `NOT_FOUND` / `PROJECT_OUT_OF_SCOPE` | v1 |
| EP-76 | `/api/shares/{id}` | DELETE | — | `{ revoked:id }` | 登录 + 创建人或 ADMIN | 同步 | `NOT_FOUND` / `PERMISSION_DENIED` | v1 |
| EP-77 | `/api/public/share/{token}` | GET | path `token` | `{ project,notice }`（脱敏，不含 `budgetTotal/phone/unitPrice`） | 公开 | 同步 | `SHARE_NOT_FOUND` / `PROJECT_NOT_FOUND` | — |
| EP-78 | `/api/admin/users` | GET | — | `{ items: d.users.map(publicUser), total, audit }`；**可追加** `groupAccountCount`，`items` 仍为 6 条 | ADMIN | 同步 | `AUTH_REQUIRED` / `ADMIN_ONLY` | — |
| EP-79 | `/api/admin/users/{id}/review` | POST | `{ status, projectIds? }` | `{ user: publicUser(u) }` | ADMIN | 同步 | `NOT_FOUND` / `INVALID_STATUS` | v1 |
| EP-80 | `/api/admin/users/{id}/suspend` | POST | `{ suspended }` | `{ user }` + 回收会话 | ADMIN | 同步 | `NOT_FOUND` / `ADMIN_IMMUTABLE` | v1 |
| EP-81 | `/api/admin/audit` | GET | — | `{ items,total }`（最近 100 条） | ADMIN | 同步 | `ADMIN_ONLY` | — |
| EP-82 | `/api/admin/export` | GET | — | `{ snapshot, exportedAt }` | ADMIN | 同步 | `ADMIN_ONLY` | — |
| EP-83 | `/api/admin/import` | POST | `{ snapshot }` | `{ imported,users,projects }`；**导入后必须重新 `ensureV2Collections` + 重建索引** | ADMIN | 同步 | `INVALID_SNAPSHOT` | v1 |
| EP-84 | `/api/admin/reset` | POST | `{ confirm:'RESET' }` | `{ reset,users:6,projects:2 }`；**重置后必须重新合并 v2 集合（90 组等须恢复）** | ADMIN | 同步 | `CONFIRM_REQUIRED` | v1 |
| EP-85 | `/api/admin/audit-toggle` | POST | `{ available }` | `{ auditAvailable }` | ADMIN | 同步 | `ADMIN_ONLY` | v1 |

> `{resource}` ∈ `projects, customers, progress, budgets, materials, changes, warranty, messages`（8 个，**不得加入 v2 新集合**）。EP-83 / EP-84 的「重新合并 v2 集合」属 X-03 允许的受控扩展，不改变 v1 返回值。

### 4.12 关键端点示例 JSON

**① `POST /api/portal/verify`（EP-04，D-06 双因子只读核验）**

```json
// 请求
{ "companyCode": "DECOR-HZ-2026", "groupCode": "PG-002" }
// 200 data
{
  "verified": true,
  "ticket": "ptk-8f3c...",
  "expiresAt": "2026-11-13T20:05:00.000Z",
  "scope": ["PORTAL_GROUP_READONLY"],
  "group": { "code": "PG-002", "name": "滨江公寓 3 栋 1202 项目组", "statusLabel": "施工中", "memberCount": 7, "region": "杭州·滨江" },
  "notice": "只读核验通过：本票据不替代登录，不下发任何业务资料"
}
```

**② `POST /api/messages`（EP-19，定向私信；不带 `toUserId` 时回落 v1 留言板）**

```json
// 请求（定向）
{ "projectId": "PG-002", "toUserId": "gacct-mat-007", "content": "请联系 13800001234 确认瓷砖到场", "attachmentIds": ["att-018"] }
// 200 data（content 已双打码）
{
  "item": { "id": "dm-011", "from": "gacct-des-002", "to": "gacct-mat-007", "projectId": "PG-002",
            "content": "请联系 138****1234 确认瓷砖到场", "attachmentIds": ["att-018"],
            "createdAt": "2026-11-13T19:40:00.000Z" },
  "mode": "direct",
  "notificationId": "ntf-031"
}
// 第三方 / 跨组 / ADMIN 普通列表查询 → { items: [], total: 0 }
// 越权 GET /api/messages/dm-011 → 404 NOT_FOUND（不泄露存在性）
```

**③ `POST /api/files/upload`（EP-31）与 `GET /api/files/{id}/download`（EP-33）**

```json
// 上传请求（8MB 白名单内，base64）
{ "fileName": "现场照片.png", "mime": "image/png", "size": 245760,
  "base64": "iVBORw0KGgo...", "projectId": "PG-002", "category": "PHOTO", "refType": "dailyArchives" }
// 200 data
{ "item": { "id": "att-018", "fileName": "现场照片.png", "mime": "image/png", "size": 245760,
            "ownerId": "gacct-des-002", "projectId": "PG-002", "category": "PHOTO",
            "refType": "dailyArchives", "refId": null, "createdAt": "..." },
  "notice": "已落盘；下载需通过权限校验" }
// 下载响应：HTTP 200 + 二进制流 + Content-Disposition: attachment; filename="%E7%8E%B0%E5%9C%BA%E7%85%A7%E7%89%87.png"
// 越权下载 → 404 { ok:false, errCode:"NOT_FOUND", message:"文件不存在", traceId:"..." }
```

**④ `POST /api/archive/daily`（EP-59，诚实标注未上云）**

```json
{ "projectId": "PG-002", "date": "2026-11-13",
  "texts": [{ "content": "水电点位复核完成" }], "photoFileIds": ["att-018"] }
// 200 data
{ "archive": { "id": "day-009", "projectId": "PG-002", "date": "2026-11-13", "textCount": 1, "photoCount": 1 },
  "backup": { "provider": "local-sim", "uploadedToCloud": false,
              "key": "2026-11-13/PG-002/day-009.json", "at": "...", "ok": true },
  "notice": "已本地真实落盘；未真实上云" }
```

**⑤ `POST /api/flow/{projectId}/step`（EP-44，C1 门禁拒绝示例）**

```json
// 请求（WF_05 未达成时尝试 WF_06）
{ "action": "ADVANCE", "stageKey": "WF_06_QUOTE_SENT", "artifacts": [] }
// 409
{ "ok": false, "errCode": "FLOW_STAGE_NOT_READY",
  "message": "C1 未满足：业主总价确认（WF_05）未完成，不得发送工程量报价清单", "traceId": "tr-..." }
```

**⑥ `POST /api/archive/seal`（EP-61）**

```json
// 请求
{ "projectId": "PG-002", "confirm": "SEAL" }
// 200 data
{ "seal": { "id": "seal-003", "projectId": "PG-002", "sealedAt": "...",
            "manifestKey": "PG-002/seal-003/manifest.json", "packageBytes": 482133,
            "itemCount": 63, "types": ["project_contract","material_contract","labor_agreement","drawings","documents","budget","settlement","warranty","acceptance"] },
  "backup": { "provider": "local-sim", "uploadedToCloud": false, "key": "...", "at": "...", "ok": true },
  "cleared": { "archives": 21, "attachments": 34, "dailyArchives": 12, "quotes": 3, "contracts": 4, "plans": 5, "flowSteps": 12 },
  "auditId": "aud-188", "notice": "封存包 append-only；普通业务端点已不可读取原资料" }
```

### 4.13 端点统计与索引

| 分组 | 编号 | 行数 | 性质 |
|---|---|---|---|
| 首页三入口 + 六角色入口 | EP-01 ~ EP-06 | 6 | v2 新增（EP-06 可选） |
| 认证（v1 兼容 + 扩展） | EP-07 ~ EP-12 | 6 | L0 受控扩展 |
| 项目组与人员搜索 | EP-13 ~ EP-17 | 5 | v2 新增（EP-17 可选） |
| 定向消息 / 通知 / 召唤 | EP-18 ~ EP-27 | 10 | L2 叠加 3 + v2 新增 7 |
| 客服浮窗 / 附件 | EP-28 ~ EP-33 | 6 | v2 新增（EP-30 可选） |
| 9 类档案 | EP-34 ~ EP-41 | 8 | v2 新增 |
| 业务流程（10 主步 + 12 子状态） | EP-42 ~ EP-57 | 16 | v2 新增 |
| 归档封存 / 云端备份 | EP-58 ~ EP-66、EP-86 | 10 | v2 新增（EP-66 可选；EP-86 为 N-02 组级状态推进） |
| 兼容保留（v1） | EP-67 ~ EP-85 | 19 | **L0 冻结** |
| **合计** | **EP-01 ~ EP-86** | **86 条 API 行** | 19 冻结 + 6 受控扩展 + 61 新增/叠加 |

> 覆盖主理人清单全部条目：三入口 ✓、认证 ✓、项目组 90 分页检索 ✓、定向消息/通知/召唤 ✓、客服/附件上传下载 ✓、9 类档案 ✓、flow stages/step/quotes/contracts/plans/start ✓、archive daily/seal/index ✓、overview/通用 CRUD/transition/shares/admin ✓。

---

## 5. 数据模型概览

> 仅给集合分工、关键字段与检索方向；**详细建模、种子生成、索引实现由 data-engineer 落盘**（`shared/seed.js` / `shared/auth.js` / `shared/store.js`）。所有集合为 `data/store.json` 顶层键（数组或对象），随 `JsonStore` 原子写整体持久化。

### 5.1 集合总表

| 集合 | 归属 | 关键字段 | 索引 / 检索方式 | 经 `shapeRecord` | 备注 |
|---|---|---|---|---|---|
| `users` | data · **L0 冻结** | `id, username, passwordSalt, passwordHash, name, role, status, phone, credential, projectIds[], createdAt, reviewedAt, reviewer` | `idx.usersByUsername`（Map）；登录线性 find | `publicUser()`（去哈希 + 手机打码） | **必须恰好 6 条**，不得混入 201 账号 |
| `sessions` | data · 对象 | `token → { userId, createdAt, expiresAt, accountSource? }` | `d.sessions[token]` O(1) | 否 | 随 store 落盘；`accountSource:'pool'` 为 X-02 受控追加 |
| `counters` | data · 对象（**非数组集合**） | `prefix → number` | 直接读写 | 否 | `newId(prefix, counters)` 用；v2 新前缀需在此登记 |
| `audit` | data · L0 | `id, action, principalId, role, target, detail(masked), createdAt` | 数组尾插，上限 500 条滚动 | 否 | fail-closed；v2 追加 20+ action（§7.4） |
| `customers` / `projects` / `progress` / `budgets` / `materials` / `changes` / `warranty` / `messages` / `shares` | data · **L0 冻结** | 沿用 v1 `RESOURCES` 定义 | `scoped()` 按 `projectIds` 过滤 + `q` 子串 | 是（v1 四分支） | 条数 / 顺序 / 字段值不得变；v2 集合**不得**加入 `RESOURCES` |
| `groups` | data · v2 | `id, code('PG-001~090'), name, region, status, statusLabel, **groupStatus**(DRAFT/ACTIVE/COMPLETED/WARRANTY/CLOSED，组级主状态), **completedAt**(进入 COMPLETED 的时间戳), sealedAt?, sealedPackageId?, ownerGroupId?, legacyProjectId?, createdAt` | `idx.groupsByCode` / `idx.groupsByProjectId`（Map）；分页前按可见组收窄；`scanSealCandidates` 扫此集合 | 是（v2 摘要分支） | **恰好 90 条**；不进 `projects` 集合；**组级状态 / 竣工时间戳的权威源**，每组独立计时；v1 `projects.status` 不作 90 组的扫描 / 计时源（N-02） |
| `groupMembers` | data · v2 | `id, groupId, projectId, designatedMembers:{ ownerId, designId, supervisorId, supplierIds:[2], contractorIds:[2] }, memberCount:7, createdAt` | `idx.membersByProjectId` / `idx.membersByUser: Map＜userId, projectId[]＞` | 是（非 ADMIN 不下发他人 userId 全量【T-10】） | **`designatedMembers` 显式落盘**（D-05），非运行时现算；隔离维度 = `projectId` |
| `groupAccounts` | data · v2 | `id, code('OWN-*'/'DES-*'/'SUP-*'/'MAT-*'/'CON-*'), username, passwordSalt, passwordHash, name, role, status:'APPROVED', phone(masked), credential(masked), groupIds[], source?, isBuiltinMirror?, createdAt` | `idx.accountsByUsername` / `idx.accountsByRole` / `idx.accountsByCode` | `publicUser()` | **201 条** = 200 业务账号（90+30+30+25+25）+ 1 条 `usr-admin` **只读镜像**（`id`/`username` 同 v1、`source:'users'`、`isBuiltinMirror:true`）；**镜像不参与登录合并查找**；`accounts.total===201` 硬指标不变，v1 `users` 仍 6 条 |
| `archives` | data · v2 | `id, projectId, type(9枚举), title, version, status('DRAFT'/'ARCHIVED'/'SEALED'), fileIds[], effectiveDate, note, amount?, createdBy, createdAt, updatedAt` | `idx.archivesByProjectType: Map＜projectId\|type, archives[]＞`；`q` 在 `canArchive` 过滤后 | **是（v2 新增分支，见 §5.4）** | 54 格读矩阵 + 写 ⊆ 读；`acceptance` 仅 ADMIN |
| `attachments` | data · v2 | `id, fileName, mime, size, diskKey, ownerId, projectId, category, refType, refId, createdAt` | `idx.attachmentsById` / `idx.filesByOwner` / `idx.filesByRef` | 是（**不下发 `diskKey`**） | 元数据在 store，实体在 `archive/files/`（backend 落盘） |
| `directMessages` | data · v2 | `id, from, to, fromName, toName, projectId, content(masked), attachmentIds[], createdAt, readAt, traceId` | `idx.dmByParticipants: Map＜from\|to\|projectId, dm[]＞`；列表按 `from===me` 或 `to===me` 过滤 | 是（沿用 `messages` 脱敏分支） | **物理隔离**，不进 `messages`；append-only（仅 PATCH 标已读） |
| `notifications` | data · v2 | `id, toUserId, type, title, body(masked), fromUserId, projectId, refId, flash, ring, createdAt, consumedAt` | `idx.notificationsByUser`；轮询按 `since` + `consumedAt` | 是（文本脱敏） | 前端 5s 轮询；`type=CALL` 同时 `flash+ring` |
| `calls` | data · v2 | `id, from, to, projectId, kind, note, notificationId, createdAt` | `idx.callsByUser` | 否 | 仅本人收发可查 |
| `serviceChats` | data · v2 | `id, ticketId, ownerId, role('USER'/'BOT'/'ADMIN'), content(masked), attachmentIds[], ruleKey?, createdAt` | `idx.chatByTicket` | 是（文本脱敏） | 规则式应答，无 LLM；工单 `status` 存 `serviceTickets`（或并入本集合首条）【已裁决 T-11】（客服工单并入 serviceChats） |
| `flowStates` | data · v2 | `id, projectId, currentStage(WF_xx), currentOrder, percent, ownerPriceConfirmed:{by,at}, startReportId, updatedAt` | `idx.flowByProject` | 是（按 54 格裁剪产出物引用） | **仅存 12 个流程子状态**；组级主状态权威源是 `groups.groupStatus`（EP-86 推进）、`completedAt` 在 `groups` 上；v1 `projects.status` 仅作用于 2 条演示项目，**不作 90 组的扫描 / 计时源**（N-02） |
| `flowSteps` | data · v2 | `id, projectId, stageKey, status, startedAt, completedAt, by, artifacts[], guardsChecked[], auditId, note` | `idx.flowStepsByProject` + 按 `createdAt` 排序 | 是 | 逐步流水，不可跳步（此处 `completedAt` 是流程步完成时间，**不是组级竣工时间**，不可混用） |
| `quotes` | data · v2 | `id, projectId, from, toUserIds[], items:[{name,spec,unit,qty,unitPrice,note}], status, round, totalAmount?, ownerPriceConfirmed?, createdAt, finalizedAt` | `idx.quotesByProject` / `idx.quotesByParticipant` | **定向流程单据，不属于 `budget` 档案、不受 54 格读矩阵裁剪（Q-16 已裁决）**：`items[].unitPrice` 与 `totalAmount` 仅对「该报价单**指定收发双方** + 本组 OWNER + ADMIN」可见，非参与方 / 同组其他成员 / 跨组成员一律不下发；**金额裁剪不得调用 `canArchive(role,'budget')`**；`shapeRecord('quotes')` 只做手机号 / 证件号脱敏，**不做金额置空** | **完整清单（含单价）只留 `quotes` 定向上下文，不进 9 类档案库的 `documents`**（Q-16 显式修订 D-06 归类）；EP-46 `archiveRef` 仅写脱敏摘要；54 格矩阵一格不改 |
| `contracts` | data · v2 | `id, projectId, type(4类), quoteId?, title, amount?, partyUserIds[], fileIds[], status, signedAt, createdAt` | `idx.contractsByProject` / `byType` | **流程单据口径**：参与方（`partyUserIds` / 签署方 / 归口角色）可见 `amount` 与 `fileIds`；**归档成 `archives` 记录后**才按 54 格 | 签署/回传联动 `archives` 入库；同受 §6.4「两条独立可见性通道」原则约束 |
| `plans` | data · v2 | `id, projectId, kind(4种), title, version, content, items?, fileIds[], status, createdBy, createdAt` | `idx.plansByProjectKind` | 是 | `kind=START_REPORT` 为 C2 门禁凭证 |
| `dailyArchives` | data · v2 | `id, projectId, date, textCount, photoCount, texts:[{content(masked),at}], photoFileIds[], diskKey, backupRef, createdAt` | `idx.dailyByProjectDate: Map＜projectId\|date, day＞`（幂等去重键） | 是 | 实体在 `archive/daily/＜projectId＞/＜date＞/`；**每次文字/照片写入自动收口归档** |
| `sealedPackages` | data · v2 | `id(sealId), projectId, projectCode, sealedAt, completedAt, manifestKey, packageBytes, itemCount, types[], backupRef, auditTrail[], clearedCounts{}` | `idx.sealedByProject` | 是（非 ADMIN 仅摘要） | append-only；**普通业务端点不可读**；`archive/sealed/` 落盘 |
| `portalTickets` | data · v2 | `id, ticket, companyCode(hash/掩码), groupCode, scope[], issuedAt, expiresAt, consumedAt` | `idx.ticketsByToken` | 否 | 短时效 300s；**不可用于业务端点鉴权** |
| `backupJobs` | data · v2 | `id, at, provider, key, ok, trigger('DAILY'/'ARCHIVE'/'SEAL'/'SCAN'), payloadBytes` | 数组尾插 + `backups/backup-index.jsonl` 双留痕 | 否 | `LocalBackupAdapter.put()` 每次调用写一条 |

> 主理人清单 17 个集合（users / groups / groupMembers / projects / archives / messages / notifications / attachments / flowSteps / quotes / contracts / plans / dailyArchives / sealedPackages / audit / sessions / counters）**全部覆盖**；上表以「L0 冻结」+「v2 新增」区分，并补充 `directMessages` / `calls` / `serviceChats` / `flowStates` / `groupAccounts` / `portalTickets` / `backupJobs` 等必要集合。`sessions` 与 `counters` 为对象 map 而非数组，已标注。

### 5.2 90 组 / 201 账号种子口径（A-03 / D-05）

| 对象 | 数量 | `code` 范围 | 落盘位置 |
|---|---|---|---|
| 项目组 | 90 | `PG-001` ~ `PG-090` | `groups` |
| 项目组指定成员关系 | 90（每组 7 名） | `designatedMembers` 显式落盘 | `groupMembers` |
| 业主账号 | 90 | `OWN-001` ~ `OWN-090`（1 组 1 业主，1:1） | `groupAccounts` |
| 设计账号 | 30 | `DES-001` ~ `DES-030`（轮转复用） | `groupAccounts` |
| 监理账号 | 30 | `SUP-001` ~ `SUP-030`（轮转复用） | `groupAccounts` |
| 材料供应商账号 | **25（硬指标）** | `MAT-001` ~ `MAT-025`（轮转复用） | `groupAccounts` |
| 施工人员账号 | **25（硬指标）** | `CON-001` ~ `CON-025`（轮转复用） | `groupAccounts` |
| 管理员 | 1（内置） | `ADM-001` **映射到 v1 `usr-admin`** | `users`（唯一真值，6 条不变）+ `groupAccounts` 内 1 条**只读镜像引用**（`isBuiltinMirror:true`，不参与登录） |
| 业务账号合计 / 全部账号 | 200 / **201** | — | — |

> **集合口径（按主理人对 data-engineer 的派发裁决）**：`groupAccounts` 集合**物理 201 条**（200 业务账号 + 1 条管理员只读镜像），与上表「业务账号合计 200 / 全部账号 201」及 `accounts.total===201` 硬指标同时成立；镜像 `id`/`username` 与 v1 一致、`source:'users'`，**不新建第二个管理员、不参与 X-01/X-02 登录合并查找**。v1 `users` 仍恰好 6 条。

分配公式（产品 §4.2，种子生成时计算、**结果显式落盘**）：

```
designatedMembers(PG-k) = {
  ownerId:      OWN-k,
  designId:     DES-((k-1) mod 30) + 1,
  supervisorId: SUP-((k-1) mod 30) + 1,
  supplierIds:  [ MAT-((k-1) mod 25) + 1, MAT-(k mod 25) + 1 ],
  contractorIds:[ CON-((k-1) mod 25) + 1, CON-(k mod 25) + 1 ]
}
```

**9 类档案演示数据**：每个项目组至少覆盖其角色可见的档案类型，全平台 9 类均有记录（含仅 ADMIN 可见的 `acceptance`），供 AC-06 的 54 格参数化测试直接断言【已裁决 T-12：9 类每类至少 1 条，含仅 ADMIN 可见的 acceptance】。

### 5.3 运行时索引（不落盘，每次 load / reset / import / replace 后重建）

```
buildRuntimeIndex(d) → {
  usersByUsername, accountsByUsername, accountsByRole, accountsByCode,
  groupsByCode, groupsByProjectId,
  membersByProjectId, membersByUser,          // visibleGroups / 7 步判定链
  archivesByProjectType, attachmentsById, filesByRef,
  dmByParticipants, notificationsByUser, callsByUser, chatByTicket,
  flowByProject, flowStepsByProject, quotesByProject, quotesByParticipant,
  contractsByProject, plansByProjectKind,
  dailyByProjectDate, sealedByProject, ticketsByToken
}
```

- 索引为**运行时派生**，**不写入 `store.json`**，避免快照/导入导出携带派生状态（v1 `snapshot()` 契约不变）。
- 90 组 / 千级记录下线性扫描已足够，索引主要服务于 `authorizeV2` 的 O(1) 归属判定与「先收窄再分页」的确定性，避免每次请求重复 `JSON.stringify` 全表扫描。
- `ensureV2Collections()` 与 `buildRuntimeIndex()` 必须在 `constructor` / `reset` / `import` / `replace` 之后**成对调用**（X-03 / EP-83 / EP-84）。

### 5.4 `shapeRecord` 扩展到 9 类档案（伪代码骨架，data-engineer）

```
// shared/auth.js —— v1 四分支保持一字不改，仅在末尾追加 v2 分支
export function shapeRecord(resource, row, role, ctx = {}) {
  const r = { ...row };
  /* ---- 以下 v1 分支冻结，不得改写 ---- */
  if (resource === 'customers' && role !== 'ADMIN') { ... }
  if (resource === 'budgets' && role !== 'ADMIN' && role !== 'OWNER') { ... }
  if (resource === 'materials' && !['ADMIN','OWNER','SUPPLIER'].includes(role)) { ... }
  if (resource === 'messages') r.content = maskSensitive(r.content);
  /* ---- v2 新增分支 ---- */
  if (resource === 'directMessages') {
    r.content = maskSensitive(r.content);
    // 可见性由 authorizeV2 前置保证；此处仅做字段级收尾
  }
  if (resource === 'archives') {
    // ① 类型级可见性在 route 层用 canArchive(role, r.type) 前置拦截，返回 403；
    //    此处不静默置空，避免暴露档案存在性
    if (!canArchive(role, r.type)) return null;      // 调用方丢弃该行
    // ② 金额类：budget / settlement / *_contract 的 amount / planned / actual / unitPrice
    //    仅 ADMIN / OWNER 及该类型读矩阵授权角色可见，其余置 null 并标 masked
    if (['budget','settlement','project_contract','material_contract','labor_agreement'].includes(r.type)) {
      if (!canMoney(r.type, role)) { r.amount = null; r.planned = null; r.actual = null; r.masked = true; }
    }
    // ③ 联系方式 / 证件类文本双打码
    if (r.note) r.note = maskSensitive(r.note);
    // ④ 服务端内部结构绝不下发
    delete r.diskKey; delete r.filePath; delete r.manifestPath;
  }
  if (resource === 'attachments') { delete r.diskKey; delete r.filePath; }
  if (resource === 'groups' || resource === 'groupMembers') {
    // 非 ADMIN 不下发他人 userId 全量，仅返回 memberCount 与本人角色摘要【T-10】
  }
  if (resource === 'serviceChats' || resource === 'notifications') {
    if (r.content) r.content = maskSensitive(r.content);
    if (r.body) r.body = maskSensitive(r.body);
  }
  return r;
}
```

> **关键**：「无」格（23 格）必须在 **route 层** 用 `canArchive()` 做**类型级前置拦截 → 403 `PERMISSION_DENIED`（统一收口），响应体不含该档案任何字段**；类型级通过后**再做实例级归属判定，不通过才 404 `NOT_FOUND`**（D-09 / AC-06）。**顺序不得颠倒**，否则「无」格会被误报成 404、让 23 格参数化断言假通过或被误判为「夹具无数据」；`shapeRecord` 返回 `null` 仅作二次防御，不得作为唯一手段。

### 5.5 关键判定与作业伪代码（backend-engineer）

```
// ① 统一授权收口（shared/engine.js）——所有 L1 端点必须调用，禁止散写
function authorizeV2(engine, ctx, spec) {
  // spec: { projectId, toUserId?, resource, action:'r'|'w', type?, needDesignatedMember }
  const p = ctx.p; if (!p) return ctx.fail(401,'AUTH_REQUIRED','请先登录');
  const projectId = spec.projectId;
  if (projectId && !engine.idx.groupsByProjectId.has(projectId)) return ctx.fail(400,'SCOPE_REQUIRED','项目组上下文无效');
  // 判定链 7 步（产品 §4.3）：上下文 → 发起者归属 → 收件人归属 → 同组 → 单向 → 结果集 → 审计
  const dm = engine.idx.membersByProjectId.get(projectId);
  if (spec.needDesignatedMember && !isDesignated(dm, p.userId)) return ctx.fail(403,'NOT_GROUP_MEMBER','非本项目组指定成员');
  if (spec.toUserId) {
    if (spec.toUserId === p.userId) return ctx.fail(400,'SELF_MESSAGE_FORBIDDEN','不能向自己发送');
    if (!isDesignated(dm, spec.toUserId)) return ctx.fail(403,'NOT_GROUP_MEMBER','收件人非同组指定成员（或不存在）');
  }
  // 9 类档案：54 格类型级 ACL
  if (spec.type && !canArchive(p.role, spec.type)) return ctx.fail(403,'PERMISSION_DENIED','无权访问该类档案');
  // v1 旧资源仍走 can()；v2 资源走自身规则（管理员无「私信可见」例外）
  return null; // 通过
}
function canDirectMessage(p, dm, projectId) {   // 供 EP-19/22/26 复用
  return isDesignated(dm,p.userId) && isDesignated(dm,dm.toUserId) && sameProject(projectId);
}
function scopedV2(engine, ctx, collection, query) {
  // 先按 visibleGroups / 收发双方 / 54 格收窄，再做 q 过滤，最后分页切片
}

// ② 每日归档（shared/flow.js）——写文字/照片时统一收口，保证覆盖率 100%
function recordDaily(engine, ctx, { projectId, texts, photoFileIds }) {
  const date = engine.now().slice(0,10);
  const key = projectId + '|' + date;
  if (engine.idx.dailyByProjectDate.has(key)) return engine.idx.dailyByProjectDate.get(key); // 幂等
  writeDailyDisk(projectId, date, texts, photoFileIds);        // archive/daily/... 真实落盘
  const backup = getBackupAdapter().put(key, payload, meta);   // provider:'local-sim', uploadedToCloud:false
  engine.d.dailyArchives.push(day); engine.d.backupJobs.push(job);
  engine.audit('DAILY_ARCHIVE', ctx.p, projectId, `${date} 文字${texts.length}/照片${photoFileIds.length}`);
  engine.flush();
}

// ③ 封存顺序事务（shared/flow.js）——任一步失败不清空
function sealProject(engine, ctx, projectId) {          // projectId = PG-xxx（组级）
  assertAdmin(ctx);
  const g = engine.idx.groupsByCode.get(projectId);
  assertEligible(g, ctx.body);       // g.groupStatus==='COMPLETED' && g.completedAt 满 3 个月
                                     // && !g.sealedAt && confirm==='SEAL'
  const manifest = buildManifest(engine.d, projectId); // 仅收集 projectId===PG-xxx 的 v2 集合
  const seal = writeSealedPackage(projectId, manifest);// archive/sealed/PG-xxx/seal-N/ append-only
  engine.flush();                                      // ① 先落包
  engine.audit('ARCHIVE_SEAL', ctx.p, projectId, '封存包已生成');
  engine.flush();                                      // ② 审计成功才继续（失败抛 422，不清空）
  clearV2ProjectCollections(engine.d, projectId);      // ③ 仅清 v2 集合中该 projectId 的行
  // 绝不触碰 L0 冻结 12 键（users/sessions/customers/projects/progress/budgets/
  // materials/changes/warranty/messages/shares/audit/counters），也不误伤其它 89 组
  g.sealedAt = engine.now(); g.sealedPackageId = seal.id;
  engine.d.sealedPackages.push(seal); engine.flush();  // ④ 写索引
  getBackupAdapter().put(seal.id, manifest, meta);
}

// ④ 启动扫描（shared/flow.js，纯函数，不 import engine.js）
// N-02：扫描主体 = 90 个 v2 groups。d.projects 是 L0 冻结的 2 条演示项目，
// 且 RESOURCES.projects 无 completedAt 字段，绝不可作为扫描 / 计时源。
function scanSealCandidates(d, now) {
  return (d.groups || [])
    .filter(g => g.groupStatus === 'COMPLETED'
              && g.completedAt                    // 缺失直接跳过，避免 monthsSince(undefined) → NaN
              && !g.sealedAt
              && monthsSince(g.completedAt, now) >= 3)
    .map(g => g.code);                           // 返回 projectId = PG-xxx，按组独立计时
}
```

---

## 6. 角色权限实现口径

### 6.1 `MATRIX` v2 结构建议（`shared/auth.js`，data-engineer 落盘）

**原则（D-01 补裁「L0 冻结优先」，按主理人对 data-engineer 的派发裁决收口）**：v1 `MATRIX` 的 5 个角色键与 8 个资源值**完全冻结、一字不改、不追加任何 v2 资源键、保持非导出 `const`**；`can()` 与 `shapeRecord` 旧分支**仅服务 L0 老端点**。v2 判定**一律**走 `ARCHIVE_MATRIX` + `canArchive()` + `authorizeV2()` 单点，**禁止用 `can()` 判 v2 资源**，避免旧端点绕过新边界（data-engineer 已按此实现并通过 17/17 回归）。`ADMIN` 在 `can()` 中恒 `true` 的行为不变，但**私信可见性例外**由 `authorizeV2` 单独处理（D-08）。

```
// shared/auth.js
const MATRIX = { /* v1 5 角色 × 8 资源，一字不改；保持非导出，仅服务 L0 老端点 */ };
export function can(role, resource, action) { /* v1 实现不动 */ }

// ---- v2 新增导出（独立于 MATRIX；所有 L1 端点经 authorizeV2() 调用，见附录 C）----
export const ARCHIVE_TYPES = ['project_contract','material_contract','labor_agreement','drawings','documents','budget','settlement','warranty','acceptance'];
export const ARCHIVE_LABELS = { project_contract:'项目合同', /* ... */ acceptance:'竣工验收单' };
export const ARCHIVE_MATRIX = { /* 见 §6.2，54 格 */ };
export const FLOW_MAIN_STEPS = [ /* S-01..S-10 + 动作/角色/产物 */ ];
export const FLOW_SUB_STAGES = [ /* WF_01..WF_12 + order/guard/ownerRoles/requiredArtifacts */ ];
export const FLOW_GUARDS = [ /* C1..C8 */ ];
export const ROLE_ENTRIES = [ /* 六角色入口元数据，EP-05 */ ];
export function canArchive(role, type) { return role === 'ADMIN' || (ARCHIVE_MATRIX[role]||[]).includes(type); }
export function visibleArchiveTypes(role) { return role === 'ADMIN' ? ARCHIVE_TYPES : (ARCHIVE_MATRIX[role]||[]); }
export function canWriteArchive(role, type) { return canArchive(role,type) && ARCHIVE_WRITE_ROLES[type].includes(role); } // 写 ⊆ 读
```

> **重要**：`engine.js` 现有 `import { ROLES, PUBLIC_ROLES, ROLE_LABELS, PROJECT_STATES, PROJECT_STATE_LABELS, PROJECT_TRANSITIONS, can, hashPassword, verifyPassword, newToken, newId, maskSensitive, publicUser, shapeRecord } from './auth.js'` 的**每一个导出必须继续存在且签名不变**；v2 只允许新增 `ARCHIVE_*` / `FLOW_*` / `canArchive()` 等**独立导出**，**不得把 `MATRIX` 改为导出或追加 v2 键**（D-01 L0 冻结）。

### 6.2 `ARCHIVE_MATRIX` 54 格（照抄产品 §5.2 / 需求第 14 条 / D-03，**禁止放宽**）

| `type` \ 角色 | ADMIN | OWNER | DESIGN | SUPERVISOR | SUPPLIER | CONTRACTOR |
|---|---|---|---|---|---|---|
| `project_contract` 项目合同 | `r` | `r` | — | — | — | — |
| `material_contract` 材料合同 | `r` | `r` | — | — | `r` | — |
| `labor_agreement` 劳务协议 | `r` | `r` | — | — | — | `r` |
| `drawings` 工程图纸 | `r` | `r` | `r` | `r` | `r` | `r` |
| `documents` 工程资料 | `r` | `r` | `r` | `r` | `r` | `r` |
| `budget` 工程预算 | `r` | `r` | `r` | — | — | — |
| `settlement` 工程结算 | `r` | `r` | — | — | `r` | `r` |
| `warranty` 工程维保 | `r` | `r` | — | `r` | — | — |
| `acceptance` 竣工验收单 | `r` | **—** | **—** | **—** | **—** | **—** |

- 合计 54 格：`r` = 31、`—` = 23；**D-09 按权限层级二分（「按端点形态二分」已被裁决否决）**：**类型级**（`canArchive` 不通过，含列表 / 搜索 / 单条 / 下载的类型前置判定）→ `403 PERMISSION_DENIED` 且响应体不含该档案任何字段；**实例级**（类型级通过后，具体 id / 收发方 / 附件实例归属不通过）→ `404 NOT_FOUND`（与「记录不存在」一致，不泄露实例存在性）。**执行顺序必须先类型级再实例级，不得颠倒**。qa-engineer 对每个「无」格做反向对照：先 ADMIN 用同一 `id` 读到该记录（证明数据存在），再以业务角色读同一 `id` 得 **403**；R-13 对 23 个「无」格档案附件逐一断言 **403**（不是 404），排除「因夹具无数据而 404」被误判为权限生效。
- **`acceptance` 仅 ADMIN**（D-03），5 个业务角色全 `—`，最易被误放宽，qa-engineer 须做参数化断言。
- **流程参与 ≠ 资料可见**：监理审核材料计划（S-09）不获得 `budget` / `settlement` / 合同查看权；S-07 回传 `settlement` 后 DESIGN / SUPERVISOR 仍不可见。**但流程单据本身对定向参与方的可见性见 §6.4「两条独立可见性通道」（Q-16 已裁决），不受此条限制**。
- **能下载 ⊆ 能查看**（F-09 / D-09）：EP-33 附件下载按 `refType` 继承本矩阵（流程单据附件走定向参与方判定）；**类型级「无」格附件下载 → 403**，只有类型级通过但实例归属不通过（他人 `fileId`）才 → `404 NOT_FOUND`。

### 6.3 写权限 W1~W5（D-02，最小集，保持可配置）

| 编号 | 规则 | 架构落点 |
|---|---|---|
| W1 | ADMIN 对 9 类档案读写 | `canWriteArchive('ADMIN', type) === true` |
| W2 | **写 ⊆ 读**：任何角色不得写入自己「读 = 无」的档案 | `canWriteArchive()` 首行调用 `canArchive()`；不通过直接 403 |
| W3 | 业务角色写 = 「业务归口角色 + 本组 `designatedMembers` 成员 + 携带正确 `projectId`」三者同时成立 | `authorizeV2()` 内 `needDesignatedMember:true` + `projectId` 上下文校验 |
| W4 | 写操作沿用 `Idempotency-Key` + 审计 fail-closed，不新开旁路 | 全部 EP-37/38/39/40/41/46/51/52/53/55/56/57 标「是」 |
| W5 | `acceptance` 生成/签署归 ADMIN 域；业务角色只见「已竣工」状态不见单据 | `ARCHIVE_WRITE_ROLES.acceptance = ['ADMIN']`；`shapeRecord` 对非 ADMIN 丢弃该行 |

> **T-13 已裁决**（`phase1_decisions_20261205_v1.md`）：`ARCHIVE_WRITE_ROLES` 落为**配置化常量**，具体映射冻结为——`ADMIN` 9 类全写；`OWNER` 仅 `project_contract`/`material_contract`/`labor_agreement`（签署）；`DESIGN` 仅 `drawings`/`documents`/`budget`；`SUPERVISOR` 仅 `documents`/`warranty`；`SUPPLIER` 仅 `material_contract`/`settlement`（回传）；`CONTRACTOR` 仅 `labor_agreement`/`settlement`（回传）；`acceptance` **仅 ADMIN** 可写。所有写另需满足「本组指定成员 + 正确 `projectId` + `Idempotency-Key` + 审计」，且满足写 ⊆ 读（W1~W5）。**不得写死在前端。**

### 6.4 服务端字段裁剪口径

| 场景 | 裁剪 | 边界 |
|---|---|---|
| v1 四分支 | `customers` 电话/邮箱、`budgets` 金额、`materials` 单价、`messages` 文本脱敏 | **L0 冻结，不改** |
| 9 类档案「无」格（**类型级**：列表 / 搜索 / 单条 / 下载的类型前置判定） | **整行不下发** + **`403 PERMISSION_DENIED`** | route 层 `canArchive()` 前置；D-09，**不得**因是单条 / 下载就改判 404 |
| **实例级**判定不通过（类型级已通过） | `404 NOT_FOUND`，与「记录不存在」响应完全一致 | 具体 id / 收发方 / 附件实例归属；D-09，不泄露实例存在性 |
| 9 类档案金额类（**仅 `archives` 集合**） | `amount/planned/actual/unitPrice` 按 `budget` 读矩阵置 `null` + `masked:true` | `shapeRecord('archives')`；**不适用于流程单据** |
| 流程单据 `quotes` / `contracts` / `plans` | **不裁剪 `unitPrice` / `totalAmount` / `amount`**；整行可见性由 `authorizeV2` 定向参与方判定 | `authorizeV2` + `scopedV2`，见下方「两条独立可见性通道」 |
| 用户/人员 | `phone` 打码、`credential` 打码、去 `passwordHash/passwordSalt` | `publicUser()` + `maskSensitive()` |
| 私信 / 通知 / 客服文本 | 入库与下发双打码 | `maskSensitive()` |
| 附件 / 封存 | 绝不下发 `diskKey` / `filePath` / `manifestPath`；仅返回 `id` 供 EP-33 走内部授权 | `shapeRecord('attachments')` + server 分流 |
| 项目组 | 非 ADMIN 不下发他人 `userId` 全量（仅 `memberCount` + 本人角色摘要）【T-10】 | `shapeRecord('groups')`；成员明细走 EP-15/16 且限当前 `projectId` 上下文 |
| 封存索引 | 非 ADMIN 仅摘要，不含内容 | `shapeRecord('sealedPackages')` |

> **两条独立可见性通道（Q-16 / N-01 已裁决，见 `phase1_decisions_20261205_v1.md`）**：用户第 14 条约束的是**档案库里静态 `archives` 记录**的可见范围；`quotes` / `contracts` / `plans` 是**定向流程单据**，可见性由「定向收件人 / 参与方 + 本组 `projectId` 上下文」判定，**不受 54 格读矩阵裁剪**。二者不得互相套用： ① **不得**用 54 格把被 `toUserIds` 指定的供应商 / 施工人员的报价 `unitPrice` 置 `null`（否则 S-05 / S-06 不可执行）；`shapeRecord('quotes')` 只做脱敏、不做金额置空，**金额裁剪不得调用 `canArchive(role,'budget')`**；单价仅「指定收发双方 + 本组 OWNER + ADMIN」可见；

> ② **不得**用「参与过流程」为由，让 SUPPLIER / CONTRACTOR 通过 `/api/archives?type=budget` 读到 `budget` 工程预算档案（该格仍为「无」，类型级 403）；

> ③ **显式修订 D-06 归类**：完整清单（含单价）只保留在 `quotes` 定向上下文，**不进 9 类档案库的 `documents`**；EP-46 的 `archiveRef:{type:'documents'}` 仅允许写**脱敏摘要**（清单名称 / 条目数 / 版本 / 时间，**禁止 `unitPrice`、`totalAmount`、收件人明细**）用于流程留痕，不构成绕过 54 格或第 9 条定向隔离的旁路；
> ④ 同一产出物**归档为 `archives` 记录后**才切换到 54 格判定；**54 格矩阵本身一格不改**（D-03 仍生效，`budget` 仍仅 ADMIN/OWNER/DESIGN 可读）。
> 本原则为**已生效裁决**，非「裁决前默认」；`shapeRecord` 的 v2 分支对 `resource==='quotes'` 只做手机号 / 证件号脱敏。

### 6.5 统一越权 errCode（D-09 场景级二分）与 404 不泄露实例存在性（D-08）

| 场景 | 返回 | 理由 |
|---|---|---|
| **类型级**：角色无权限 / 54 格「无」格（`canArchive` 不通过，**含列表 / 搜索 / 单条 / 下载的类型前置判定**）/ 越权写 | **`403 PERMISSION_DENIED`**（统一收口，对齐产品 §5.2）；非该流程步归口角色用 `403 FLOW_STEP_FORBIDDEN` | **D-09**；明确拒绝、可观测；「无」格响应体不含该档案任何字段；类型级 403 只表明「无权访问此类档案」，不泄露实例存在性 |
| **实例级**：类型级通过后，具体 id 不存在 / 非收发方 / 附件实例归属不通过 | **`404 NOT_FOUND`** | **D-09**；与「记录不存在」响应完全一致，不泄露实例存在性；`GET /api/files/{他人id}/download` 仍断言 404 |
| 跨项目组 / 越出可见范围 | `403 PROJECT_OUT_OF_SCOPE`（v1 沿用） / `NOT_GROUP_MEMBER` | 沿用既有 errCode，减少前端分支 |
| 收件人不存在 / 非指定成员（发送类） | `403 NOT_GROUP_MEMBER`（不区分「不存在」与「非成员」） | 防账号枚举 |
| **实例级：越权读单条私信 / 通知、附件实例** | **`404 NOT_FOUND`** | **不泄露资源存在性**（AC-05 / D-08）；**档案类型级「无」格不属于此行，见第一行 403** |
| 管理员普通私信列表 | 返回 `items:[]`（0 条）或仅与本人收发相关记录 | D-08；他人私信仅以元数据进 `/api/admin/audit` |
| 未登录未知接口 | `401 AUTH_REQUIRED`（v1 行为，不暴露接口清单） | 17 项回归断言 |
| 已封存项目资料 | `410 SEALED` 或 `404 NOT_FOUND` | 封存包不可通过普通业务端点读取 |
| 审计写失败 | `422 AUDIT_WRITE_FAILED` | fail-closed（v1） |

> **执行顺序硬约束（D-09 / 裁决链：`D-09 ＞ 本文任何表述 ＞ 成员默认假设`）**：附件下载 / 单条读取必须**先做类型级 `canArchive` 判定（不通过即 403）→ 再做实例级归属判定（不通过 404）**，不得颠倒，否则「无」格会被误报成 404、让 23 格参数化断言假通过。`authorizeFileDownload(fileId, token)` 内部须先按 `attachments.refType` 找到档案类型并跑 `canArchive`，再判实例归属。**反向对照**：对每个「无」格先以 ADMIN 用同一 `id` 读到该记录（证明数据存在），再以业务角色读同一 `id` 得 **403**；R-13 对 23 个「无」格档案附件逐一断言 **403**（不是 404）。夹具须 9 类齐全含 `acceptance`（T-12）。

---

## 7. 非功能性设计

### 7.1 响应式断点表（frontend-engineer）

| 断点 | 视口 | 布局 | 导航 | 浮窗 | 表格 |
|---|---|---|---|---|---|
| 移动 | `≤ 600px`（AC-10 重点验证 `≤ 414px`） | 单列、`padding: 0 4vw`、字号 ≥14px、点击区 ≥44px | 底部固定 Tab / 顶部汉堡抽屉，替代 218px 侧栏 | 全宽底部抽屉，输入框 sticky | 横向滚动容器 `.table-wrap`，**禁止整页横向溢出** |
| 平板 | `601px ~ 1024px` | 双列卡片、`.form-row` 保持 2 列或降为 1 列 | 可折叠侧栏（抽屉） | 右下角悬浮气泡 + 半屏面板 | 横向滚动 |
| PC | `≥ 1025px`（AC-10 验证 `≥ 1280px`） | 侧栏 218px + 多列卡片 / `.chart-grid` | 常驻左侧栏（v1 既有） | 右下角固定气泡 | 完整表格 |

- 保留 v1 CSS 变量与断言色值：`--blue-50:#eaf2fb`、`--blue-600:#1e4f86`、`Microsoft YaHei`（`ui.test.mjs` 断言源文本）。
- `index.html` 已有 `＜meta name="viewport" content="width=device-width, initial-scale=1"＞`，不得删除；建议追加 `viewport-fit=cover` 处理刘海屏【已裁决 T-14：仅追加 viewport-fit=cover，不做 PWA】。
- 新增媒体查询**只追加**，不改写既有规则，避免 6 项前端回归的 SVG / 文案断言受影响。

### 7.2 浏览器 / 视口兼容矩阵

| 平台 | 版本下限 | Web Speech API | 铃声 `AudioContext` | 通知闪烁 | 照片上传 | 说明 |
|---|---|---|---|---|---|---|
| Chrome / Edge（Windows / macOS） | ≥ 110 | ✅ `webkitSpeechRecognition` | ✅ | ✅ | ✅ | 主验证平台 |
| Android Chrome / 微信 X5 WebView | ≥ 110 | ✅（部分需用户授权） | ✅（需用户手势后解锁） | ✅ | ✅ | 移动端主验证；授权拒绝走手动输入 |
| iOS Safari / 微信 WKWebView | ≥ 16 | ⚠️ 部分支持 / 不稳定 | ✅（需手势解锁） | ✅ | ✅ | 语音按「不支持」处理，降级手动 |
| Firefox（桌面 / 移动） | ≥ 110 | ❌ 不支持 | ✅ | ✅ | ✅ | **必须**降级手动文字输入，不阻断发送（Q-10 / AC-04） |
| 微信内置浏览器（老版本 X5） | 视宿主 | ❌ | ⚠️ | ✅ | ⚠️ | 能力守卫 + 静音降级 + 提示 |
| 本地 `127.0.0.1:4174` / 局域网 `HOST=0.0.0.0` | — | — | — | — | — | A3；不做公网发布 |

> **兼容总原则（A-09）**：能力探测 `typeof X !== 'undefined'` + try/catch + 文字输入/静音降级；**任何能力缺失都不得阻断「发送消息 / 提交工单 / 完成核心旅程」**。qa-engineer 的兼容性维度须覆盖「禁用 Web Speech」「禁用 Audio」两种模拟（沙箱天然不 mock，见 §2.7）。

### 7.3 非功能性目标表（性能 / 可用性 / 安全 / 成本 四项必填）

| 维度 | 目标 | 实现手段 | 验证方式 |
|---|---|---|---|
| **性能** | 首屏 FCP ≤ 1.0s（本机冷启动、零依赖资源 ≤ 300KB）；接口 P95 ≤ 50ms（本地单并发、store 常驻内存）；`GET /api/groups` 在 90 组满种子下 ≤ 30ms 且**分页切片**；20 并发无 5xx；附件上传 6MB ≤ 2s；归档/封存作业允许 ＞1s 但不占前台预算 | 运行时索引（§5.3）避免全表 `JSON.stringify` 扫描；「先按可见性收窄 → 再 `q` 过滤 → 再 `slice` 分页」；`JsonStore` 原子写 + 附件实体独立落盘（不进 `store.json`）；`fs.createReadStream` 流式下载；无构建链资源体积小 | qa-engineer 用 `node --test` + 原生 `fetch` 并发脚本测 P95 / 20 并发；`GET /api/groups?page=1&size=20` 断言 `items.length＜=20` 且 `total＜=90`；【已裁决 T-15：压测机基线配置，本文不编造实测值】 |
| **可用性** | Web Speech 不支持/拒绝授权 → 手动输入且不阻断发送；断网/服务不可达 → 明确 toast 提示而非白屏；审计 fail-closed 时写操作 422 且读操作仍可用；备份适配器失败不阻断主写入；封存误操作可 `preview` dry-run 且在清空前中止 | A-09 能力守卫 + try/catch；前端 `api()` 统一 `catch` → toast「网络不可用，请检查本地服务」；`audit()` fail-closed 既有机制；`BackupAdapter.put()` 异常捕获并写 `backupJobs(ok:false)`；封存顺序事务（§5.5） | 兼容性测试模拟能力缺失；`audit-toggle(false)` 后断言 422 且 GET 仍 200；断网模拟；封存失败注入断言原集合未被清空 |
| **安全** | 越权 0 漏放（54 格 23 个「无」格）；私信越界可见 0 条；注入 / XSS / 路径穿越 0 可利用；敏感字段入库+下发双打码；会话停用即时失效 | `authorizeV2` 统一收口 + `shapeRecord` 唯一边界；参数白名单 `pick()`（无 SQL/无 eval）；前端 `esc()` 转义 + `X-Content-Type-Options:nosniff`；下载 `safeStaticPath()` 二次校验 + `diskKey` 安全命名；`maskSensitive()` + `publicUser()`；`sessions` 停用回收；**D-09：类型级 403 / 实例级 404，先类型级再实例级** | AC-05 / AC-06 参数化越权（**23 个「无」格档案附件逐一断言 403**，含「先 ADMIN 同 id 读到 → 再业务角色被拒得 403」反向对照）；XSS 载荷断言被 `esc()`；`/%2e%2e%2f` 穿越断言 403/404；`GET /api/files/{他人id}/download`（类型级通过、实例不属本人）断言 **404**；脱敏断言（既有 17 项已覆盖） |
| **成本** | 外部服务费用 = 0（无云、无 LLM、无 CDN、无 npm 付费依赖）；本地磁盘：演示数据 `store.json` ＜10MB（附件实体独立落盘）+ 附件/归档/封存/备份合计估计 ＜500MB | 零 npm 依赖；`LocalBackupAdapter` 本地模拟；附件实体不写 `store.json`；封存后清空原集合释放空间；`audit` 上限 500 条滚动、`idempotency` Map 定期清理（技术债 §8.4） | `package.json` `dependencies:{}` 断言；`du` 检查目录体积；`GET /api/archive/backup/status` 断言 `uploadedToCloud:false`（不虚构上云）；【已裁决 T-01：本期不真实上云（provider:local-sim）；未来接对象存储/LLM 另评估费用】 |

### 7.4 可观测性（traceId / 审计）

- **traceId**：`request()` 生成 `tr-＜base36时间＞-＜随机＞`，写入响应体与 `X-Trace-Id` 头（v1 已有）；v2 所有端点**不得**绕过 `ctx.ok/ctx.fail`；`directMessages` / `dailyArchives` / `sealedPackages` / `backupJobs` 记录 `traceId` 便于串联。
- **审计 action 扩展**（在 v1 `SYSTEM_INIT / USER_REGISTER / LOGIN / ... / SHARE_* / PROJECT_TRANSITION` 之外新增）：`PORTAL_VERIFY`、`GROUP_VIEW`、`PEOPLE_SEARCH`、`DM_SEND`、`DM_READ`、`CALL_SUMMON`、`NOTIFY_ACK`、`SERVICE_CHAT`、`FILE_UPLOAD`、`FILE_DOWNLOAD`、`ARCHIVE_VIEW`、`ARCHIVE_CREATE`、`ARCHIVE_ATTACH`、`ARCHIVE_ACTION`、`QUOTE_SEND`、`QUOTE_REPLY`、`QUOTE_NEGOTIATE`、`QUOTE_FINALIZE`、`CONTRACT_SIGN`、`CONTRACT_RETURN`、`PLAN_CREATE`、`FLOW_STEP_ADVANCE`、`FLOW_GUARD_REJECT`、`DAILY_ARCHIVE`、`BACKUP_PUT`、`ARCHIVE_SEAL`、`ARCHIVE_SCAN`、`SEALED_READ_DENIED`、`GROUP_TRANSITION`（EP-86 组级状态推进，N-02）。
- **审计内容**：定向消息只留元数据（from/to/projectId/时间/traceId），**内容仍按既有契约脱敏**；审计端点仅 ADMIN（v1 `/api/admin/audit`），符合「管理员仅审计留痕」（A8 / D-08）。
- **健康检查**：EP-11 `/api/health` 追加 90 组 / 201 账号 / 封包数 / 备份适配器状态，供 AC-03 与排障。
- **T-16 已裁决：本期不新增 `Content-Security-Policy` 响应头**（避免 `style-src` 误伤前端内联样式、破坏 6 项 UI 回归）；登记为后续安全加固项并写入交付方案风险清单。架构侧原「建议新增」表述作废。

### 7.5 性能预算与 90 组分页口径补充

| 项 | 预算口径 | 备注 |
|---|---|---|
| `store.json` | ＜10MB | 附件/照片/封存包实体全部独立落盘，仅元数据入库 |
| `GET /api/groups` | 先收窄可见组 → `q/status/region` 过滤 → `slice`；`size` 默认 20 / max 100 | 禁止一次下发 90 组；禁止在过滤前分页 |
| `GET /api/people/search` | 候选集 ≤ 7（本组指定成员 − 自己），O(1) | 不得扫 201 账号全表 |
| `GET /api/archives` | `idx.archivesByProjectType` 命中后按 `canArchive` 过滤，再分页 | 54 格过滤在下发前 |
| `GET /api/dm/messages` | `idx.dmByParticipants` 命中，仅收发双方 | 不做全表 `from/to` 扫描 |
| 写操作 | 单次 `flush()` = 一次 `JSON.stringify` + 原子 rename | 高频写（客服/消息）注意 `store.json` 增长；列为技术债 §8.4 |
| 通知轮询 | 5s / 客户端，`since` 增量 | 20 客户端 ≈ 4 QPS，可忽略 |

---

## 8. 演进路径、成本/工期假设与风险

### 8.1 演进路径（现在 → 用户量/数据量翻 10 倍）

| 触发条件 | 演进动作 | 成本估计（相对） |
|---|---|---|
| 当前（90 组 / 201 账号 / 单进程 / 本地单端口） | 本文 A+ 架构：JSON 单文件 + 运行时索引 + 附件独立落盘 + 5s 轮询 + 本地模拟备份 | 基线（本期） |
| `store.json` ＞10MB 或单次 `flush` P95 ＞100ms | 按 `projectId` 拆分为 `data/shards/＜PG-xxx＞.json`，`JsonStore` 改为分片读写 + 全局索引文件；`snapshot/import/export` 适配分片 | 中（不改 API 契约，仅基础设施层） |
| 项目组 ＞900 或账号 ＞2000，或 `q` 全文检索成为高频 | 引入倒排索引（内存）或**重评 SQLite**（此时才允许打破零依赖约束，需主理人 + 用户重新评审 A1） | 高（打破硬约束，须重新裁决） |
| 并发 ＞50 或多实例部署 | 会话外置（文件/Redis）、幂等 Map 外置、附件落盘加锁或改对象存储、`JsonStore` 加文件锁 | 高 |
| 通知实时性要求 ＜1s 或客户端 ＞200 | 5s 轮询 → SSE（Node 原生 `text/event-stream`）/ WebSocket；改造 `server/index.js` 请求生命周期与连接表 | 中高 |
| 附件总量 ＞50GB 或需要跨设备访问 | `LocalBackupAdapter` → 真实 S3/OSS/COS 适配器（**仅替换实现，不动调用方**），补 `BACKUP_*` 凭证与合规评估 | 中（依赖 T-01 凭证） |
| 需要公网发布 / 多租户 | 补域名、TLS、反向代理、WAF、认证加固、合规评估（A3 明确本期不做） | 高 |
| 需要 LLM 能力 | 按 §3.3 闸门新增 `ModelAdapter`（超时/重试/降级/预算/审计），**不得**让模型参与权限与封存判定 | 中高 |
| 需要多管理员 / 分级授权 | 引入 `ADMIN_ROLE` 子级与授权表，重新评审 D-05 / D-08 | 中 |

> 演进原则：**先加索引/分片、再换存储、最后才打破零依赖约束**；每一次打破 A1 都必须回到主理人 + 用户重新裁决，不得由工程成员自行决定。

### 8.2 成本 / 工期假设（只给相对顺序，不拍绝对日期）

**假设前提**（A6 / Q-02 / D-07）：1 名全栈 + 1 名测试；4 个 Phase 顺序推进；Phase 2 三人按冻结文件边界并行；无公网发布、无云凭证、无外部合规认证要求；本地单端口交付。

| 相对里程碑 | 内容 | 关键依赖 |
|---|---|---|
| M1（已完成） | 需求定义 + 产品定义 + 主理人裁决 + **本文架构契约冻结** | `需求纪要_20261205_v1.md` → `phase1_product_20261205_v1.md` → `phase1_decisions_20261205_v1.md` → 本文；D-01 补裁 |
| M2-a（先行） | **data 侧契约先落**：`shared/seed.js` / `auth.js` 导出清单 / `store.js` 再导出 + `ensureV2Collections` | backend 依赖 §附录 C 的导出签名；**data 未完成前 backend 不得硬编码 v2 常量名** |
| M2-b | backend 实现 `engine.js`（L2/L1 路由 + `authorizeV2`）、`flow.js`（12 子状态 / 归档封存 / 适配器）、`server/index.js`（限额 + 下载分流） | 依赖 M2-a；frontend 依赖 §4 契约（可并行按契约 mock 开发） |
| M2-c | frontend 实现响应式 + 首页三入口 / 六角色入口 + 浮窗 7 项能力（A-09 守卫） + 档案/流程/归档页面 | 依赖 §4 契约与 §2.2 D 文案契约 |
| M3 | qa 五维测试：**先跑 17 项回归全绿**，再补新增用例（54 格参数化 / 隔离 / 门禁 / 封存 / 兼容 / 性能） | 依赖 M2-a/b/c；不得改写既有两文件 |
| M4 | 汇编《项目交付方案》+ 集成验收（AC-01~AC-11） | 依赖 M3 报告 |

**成本口径**：外部服务费用 = 0（§7.3）；唯一成本为人力与本地磁盘；若未来接真实对象存储 / LLM，将产生按量费用并需另评估（T-01 / T-08）。**不给绝对日期、不给人日数字**（Q-02）。

### 8.3 风险清单（风险 / 概率 / 影响 / 应对）

| # | 风险 | 概率 | 影响 | 应对 |
|---|---|---|---|---|
| R-01 | 17 项既有回归被 v2 改动破坏（尤其 `users===6` / `materials===4` / `POST /api/messages` 双打码 / `__OPS__` 导出） | 中 | **高** | A-01/A-03 L0 冻结 + 四处受控扩展点（X-01~X-04）；每次改动先跑 `npm test`；qa 把 17 项回归作为 M3 第一道门 |
| R-02 | 「定向消息必带 `toUserId`」与 v1 `POST /api/messages` 无 `toUserId` 断言直接冲突 | **高** | **高** | A-02 双模式 L2 叠加 + `directMessages` 物理隔离；`POST /api/dm/messages` 作为强制语义正式端点；契约表 EP-18~23 明确触发条件 |
| R-03 | 1MB 请求体上限挡住照片上传；`JSON.stringify(result.body)` 无法返回二进制 | **高** | 中 | A-04 路径白名单 8MB + base64-in-JSON；server 层下载二进制分流 + `safeStaticPath` 二次校验 |
| R-04 | 201 账号 / 90 组种子撑破 `users===6` 等种子硬断言 | **高** | **高** | A-03 双轨种子（`createV2Seed` 独立键 + `ensureV2Collections` 幂等合并）；ADMIN 映射 `usr-admin` 不新建 |
| R-05 | `createSeed` 迁至 `seed.js` 后 `engine.js` 的 `import { createSeed } from './store.js'` 失败 → 17 项全挂 | 中 | **高** | `store.js` 必须 `export { createSeed } from './seed.js'`（§2.4 / 附录 C）；data 与 backend 联调前先验证模块解析 |
| R-06 | 「12 步」与纪要 10 个编号步骤口径不一致 | 中 | 中 | 已由 **D-04** 裁决「10 主步 + 12 子状态」双层；§4.9 给两层映射表，不丢任何原文动作；【T-17】仅需主理人确认正式表述 |
| R-07 | Web Speech / Audio / FileReader 在 Safari、Firefox、vm 沙箱不可用 → 首屏 `ReferenceError` | **高** | **高** | A-09 能力守卫 + try/catch + 文字/静音降级；不得在 `render()` 顶层初始化；主理人集成硬约束 1/2 已明确 |
| R-08 | 云端备份被误解为「已上云」 | 中 | **高** | A-06 / D-07：`BackupAdapter` 返回强制 `provider:'local-sim'`、`uploadedToCloud:false`；EP-63 / 文档 / UI 三处明示；AC-07 只验调用留痕 |
| R-09 | 封存作业误清空 / 顺序错误导致数据不可恢复 | 低 | **高** | §5.5 顺序事务（先落包 flush → 审计成功 → 才清空）；`confirm:'SEAL'` + EP-60 dry-run preview + 仅 ADMIN；审计失败抛 422 且不清空；封存包 append-only；**N-02：扫描 / 计时源为 90 个 `groups`，清空仅 v2 集合且按 `projectId` 隔离、不触碰 L0 冻结 12 键与其它 89 组** |
| R-10 | 定向私信越权 / 管理员普通列表可见他人私信 / 跨组串消息 | 中 | **高** | A-08 `authorizeV2` 单点判定链 7 步；隔离维度 = `projectId` 上下文（**不取 `groupIds` 并集**，产品 §4.4 易错点）；越权读 404；qa 对 C/D/ADMIN 三类主体做参数化断言 |
| R-11 | 项目组/人员搜索被用作 201 账号全局枚举 | 中 | 中 | EP-16 强制 `projectId`/`groupId` + 候选集 = 本组指定成员 − 自己；EP-02 公开搜索要求 `q＞=2` + 公司 Code + `size＜=10` + 仅脱敏摘要 |
| R-12 | 新端点被 `RESOURCES` 通用 CRUD 循环的 `one` 正则当成记录 id 截获 → 404 | **高** | 中 | §2.6 路由顺序硬约束：所有 L1/L2 匹配置于循环之前；backend 需为 `/api/messages/*` 等写专门测试 |
| R-13 | 附件下载绕过读矩阵（能下载 ⊋ 能查看） | 中 | **高** | EP-33 按 `refType` **先跑 `canArchive` 继承 54 格、再判实例归属**；`diskKey` 不下发；**D-09：类型级「无」格 403 / 实例级 404，执行顺序不得颠倒**；**qa 对 23 个「无」格档案附件逐一断言 403**（不是 404），并用 ADMIN 同 `id` 反向对照防「夹具无数据」假通过；`GET /api/files/{他人id}/download`（类型级通过、实例不属本人）仍断言 404 |
| R-14 | `acceptance` 被「业务直觉」误放宽给业主 | 中 | **高** | D-03 已裁决不放宽；`ARCHIVE_MATRIX` 常量单点；qa 参数化断言 5 个业务角色全 `—`；变更需用户重新给口径（Q-05） |
| R-15 | `store.json` 随附件/消息增长导致写放大、P95 退化 | 中 | 中 | 附件实体独立落盘（§1.6）；`audit` 500 条滚动；运行时索引；§8.1 分片触发条件 |
| R-16 | 同名异义（`warranty` / `messages` / `budgets` / `materials`）导致权限串线 | 中 | 中 | §2.9 物理分集合 + 不同端点；`shapeRecord` 按 `resource` 分支隔离；qa 对 v1 端点断言不受 v2 矩阵影响 |
| R-17 | `/api/flow/start` 绕过「仅管理员推进状态机」 | 中 | 中 | A-07：非 ADMIN 只生成开工报告 + `transitionPending:true`；ADMIN 复用 v1 `transition` 校验，不新写状态机 |
| R-18 | `Idempotency-Key` Map 与 `portalTickets` 无过期清理，长期运行内存增长 | 低 | 低 | 列为技术债 §8.4；本期单进程短时演示可接受；演进时外置 + TTL |

### 8.4 技术债登记与重构优先级

| 优先级 | 技术债 | 触发重构条件 |
|---|---|---|
| P1 | `Idempotency-Key` Map 无 TTL / 无上限（v1 既有） | 长时运行或并发 ＞50 |
| P1 | `portalTickets` / `sessions` 无定时清理（仅靠过期判定） | 票据量 ＞1000 |
| P2 | `JsonStore.flush()` 每次全量 `JSON.stringify` | `store.json` ＞10MB 或 flush P95 ＞100ms（§8.1 分片） |
| P2 | 201 账号以 `groupAccounts`(201 条，含 1 条 `usr-admin` 只读镜像) 与 v1 `users`(6) 双集合表示，登录需对 200 个业务账号合并查找（镜像不参与） | 若用户确认可重构 seed 与回归基线，考虑统一账号集合 |
| P3 | 通知 5s 轮询 | 实时性要求 ＜1s（§8.1 SSE） |
| P3 | `LocalBackupAdapter` 为模拟实现 | 拿到真实云凭证（T-01） |
| P3 | 前端单 IIFE 文件随页面增长膨胀 | 页面数 ＞25 或需复杂状态管理（重评前端框架，须重新裁决 A1） |

---

## 9. 裁决事项的历史记录（已全部裁决）

> **本节不再是待办清单**：T-01~T-18 已由 `docs/phase1_decisions_20261205_v1.md`「T-xx 待定项主理人裁决」全部裁决，T-19 已由 Q-16/N-01 裁决，D-01 已补裁生效、N-03 已由 D-09 收口。下表「架构侧默认假设」与「裁决状态」列仅记录当时口径与最终索引，**实现与用例一律以裁决文件为准**；凡与裁决不一致处，裁决优先。编号 `T-xx` 与产品 `Q-xx` / 主理人 `D-xx` 的映射保留以备追溯。

| 编号 | 事项 | 对应 | 影响面 | 架构侧默认假设（历史记录，裁决优先） | 裁决状态 / 索引 |
|---|---|---|---|---|---|
| T-01 | 真实对象存储凭证 / 桶 / 区域 / endpoint | Q-01 / D-07 | EP-40/59/61/63、`BackupAdapter` | 仅本地模拟 `local-sim` 真实落盘 + 配置位 `BACKUP_ADAPTER/BACKUP_BUCKET/BACKUP_REGION/BACKUP_ENDPOINT`；所有返回 `uploadedToCloud:false`，**不虚构已上云** | 用户 / 主理人 |
| T-02 | 公司 Code 取值、验证入口是否需要第三因子（访问口令 / 只读分享令牌）、验证通过后前端跳转目标 | Q-11 / D-06 | EP-01/03/04 | 公司 Code 为平台运营主体标识 + 项目组关联校验码（种子固定 `DECOR-HZ-2026` 仅为演示值）；双因子 = `companyCode + groupCode`；`shareToken` 为可选第三因子；核验通过后前端停留在只读摘要页，引导去登录 | 主理人（必要时用户） |
| T-03 | 附件单文件大小上限、MIME 白名单、是否允许 zip、是否改用 multipart | A-04 | EP-31 / `server/index.js` | 单文件 ≤6MB 二进制（base64 ≤8MB）；白名单见 §4.7；本期**不**引入 multipart；**`application/zip` 已裁决禁用**（安全优先，避免可执行 / 压缩包绕过） | **已裁决（T-03）** |
| T-04 | `groupAccounts` 是否允许自助注册 / 修改密码 / 被停用 | D-05 / X-01 | 登录链路、AC-03 | 200 个内置指定成员账号默认 `APPROVED`、不可自助注册；**自助注册账号写入 `users` 且 `PENDING`，须管理员审核并显式指派，不得自动成为任何组 `designatedMembers`、不得计入 `accounts.total===201` 硬指标池**（否则 AC-03 被破坏）；本期不提供改密；停用仅作用于 `users` 演示账号 | 主理人 |
| T-05 | `groups.legacyProjectId` 与 v1 `projects` 的映射关系（90 组 vs 2 个演示项目） | §2.9 / §5.1 / **N-02 / Q-17** | 状态机、封存计时、AC-08 | **已按 N-02 收口**：封存**按组独立计时**（`groups.groupStatus` + `groups.completedAt`，经 EP-86 推进）、扫描主体为 90 个 `groups`、清空按 `projectId` 隔离且只清 v2 集合；v1 `prj-001/002` **仅作演示映射，不作计时 / 扫描 / 清空源**，不触碰 L0 冻结 12 键，不因 `legacyProjectId` 复用而串组 | 已收口（产品核对确认） |
| T-06 | 语音转文字方言 / 识别语言参数 | Q-10 / A2 | 兼容性维度 | `lang='zh-CN'`；不做方言优化、不做服务端 ASR；不支持即手动输入 | 主理人 |
| T-07 | 通知是否允许改用 SSE / WebSocket | §3.1 / A-05 | EP-24 / server 生命周期 | 本期 5s 短轮询；实时性 ＜1s 需求出现后再评估（§8.1） | 主理人 |
| T-08 | 未来是否引入 LLM / 智能体 | A2 / §3.3 | 架构闸门 | 本期禁止；若引入须补 `ModelAdapter` + 超时/重试/降级/预算/审计，且不得参与权限与封存判定 | 用户 / 主理人 |
| T-09 | `/api/health.users` 语义（6 个 v1 用户 vs 201 账号） | EP-11 / AC-03 | 验收断言 | `users` 保持 v1 的 6；201 账号统计放 `accounts` 新字段；QA 按 `accounts.total===201` 断言 | 主理人 + qa |
| T-10 | `/api/groups` 是否对非 ADMIN 下发完整 `designatedMembers` userId 列表 | EP-13/14/15 / §6.4 | 人员搜索、隔离断言 | 默认**不下发全量**（仅 `memberCount` + 本人角色摘要）；成员明细走 EP-15 且限本组成员。若 QA 断言需要完整列表，由主理人裁决放宽【影响枚举风险】 | 主理人 + qa |
| T-11 | 客服工单 `serviceTickets` 是否独立成集合 | EP-28/29 | 数据模型 | 本期并入 `serviceChats` 首条记录或派生 `ticketId` 索引，不新增集合；若工单状态复杂再拆 | data-engineer |
| T-12 | 9 类档案演示数据每类条数 / 是否每组全覆盖 | AC-06 / §5.2 | 种子、参数化测试 | **AC-06 夹具组必须 9 类齐全（含 `acceptance`），且 ADMIN 能读到 `acceptance` ≥1 条**；否则 23 个「无」格无法区分「权限拒绝」与「本就无数据」，越权断言会假通过。每类至少 1 条，并须提供「先 ADMIN 同 id 读到 → 再业务角色被拒」的反向对照夹具（产品 12.4 立场） | 主理人 + qa |
| T-13 | 「哪些角色可写哪些档案」的具体映射 | Q-04 / D-02 / W1~W5 | EP-37/38/39/40/41/46/51/52/53 | 按 W1~W5 最小集；`ARCHIVE_WRITE_ROLES` 配置化常量，不写死前端 | 主理人（必要时用户） |
| T-14 | `viewport-fit=cover` / 刘海屏安全区 / 是否需 PWA manifest | §7.1 / A3 | 移动兼容性 | 仅追加 `viewport-fit=cover`；不做 PWA / 独立 App | 主理人 |
| T-15 | 性能压测机基线配置（CPU / 内存 / Node 版本 / 并发模型） | §7.3 / AC-11 | 性能阈值是否可验收 | 本文只给预算口径与相对门槛，不给实测绝对值；QA 在报告中记录本机配置后给出实测 P95 | 主理人 + qa |
| T-16 | 是否新增 `Content-Security-Policy` 响应头 | §7.4 | 安全加固 / 前端内联脚本 | **本期不新增 CSP**（避免 `style-src` 误伤前端内联样式、破坏 6 项 UI 回归），登记为后续安全加固项；架构侧原「建议新增」表述作废 | **已裁决（T-16）** |
| T-17 | 「10 主步 + 12 子状态」的正式文档表述 | Q-06 / **D-04 已裁决** | 交付方案措辞 | 按 D-04 双层口径，§4.9 已给映射表；仅需主理人在《项目交付方案》统一措辞，不需技术变更 | 主理人 |
| T-18 | EP-06 / EP-17 / EP-30 / EP-66 四个「可选」端点是否纳入本期硬验收 | §4.13 | 工期 / 用例数 | **四个可选端点已裁决纳入本期**，不再作为可选；架构侧原「若不纳入则替代」表述作废 | **已裁决（T-18）** |
| T-19 | 报价清单流程单据的 `unitPrice` / `totalAmount` 是否受 `budget` 读矩阵裁剪 | **Q-16 / N-01 已裁决**（`phase1_decisions_20261205_v1.md`） | S-05 / S-06、EP-45~48、54 格 | **已裁决，不再是待办项（裁决优先于本文任何早期默认措辞）**：`quotes` 不受 54 格裁剪、不属于 `budget` 档案；单价仅「指定收发双方 + 本组 OWNER + ADMIN」可见；完整清单只留 `quotes` 定向上下文、**不进 9 类档案库 `documents`**；EP-46 `archiveRef` 仅脱敏摘要且禁含金额与收件人明细；`shapeRecord('quotes')` 只脱敏不置空；SUPPLIER/CONTRACTOR 仍不可读 `budget` 档案；**54 格矩阵一格不改**。本文 §5.1 / §4.9 / §6.4 / EP-46 已按裁决落地 | **已裁决（主理人）** |

---

## 附录 A：枚举常量总表（供 data-engineer 落盘）

| 常量 | 值 | 用途 |
|---|---|---|
| `ROLES` | `ADMIN, OWNER, DESIGN, SUPERVISOR, SUPPLIER, CONTRACTOR`（v1 不动） | 六角色 |
| `ARCHIVE_TYPES` | `project_contract, material_contract, labor_agreement, drawings, documents, budget, settlement, warranty, acceptance` | 9 类档案 `type`（EP-34/35） |
| `ARCHIVE_MATRIX` | 见 §6.2（54 格，31 `r` / 23 `—`） | `canArchive()` |
| `FLOW_MAIN_STEPS` | `S-01` ~ `S-10` | 10 主步（EP-42） |
| `FLOW_SUB_STAGES` | `WF_01_BUDGET_NEGOTIATION` → `WF_02_DRAWING_CONFIRMED` → `WF_03_SITE_INFO_SYNCED` → `WF_04_BUDGET_TABLE_READY` → `WF_05_OWNER_PRICE_CONFIRMED` → `WF_06_QUOTE_SENT` → `WF_07_NEGOTIATING` → `WF_08_CONTRACT_SIGNED` → `WF_09_SETTLEMENT_RETURNED` → `WF_10_PLAN_READY` → `WF_11_MATERIAL_PLAN_READY` → `WF_12_START_REPORT_READY` | 12 子状态（D-04） |
| `FLOW_GUARDS` | `C1`~`C8`（产品 §6.3） | 流程门禁 |
| `PROJECT_STATES` / `PROJECT_TRANSITIONS` | v1 不动 | 项目主状态机 |
| `NOTIFICATION_TYPES` | `MESSAGE, CALL, SUMMON, FLOW, ARCHIVE, SYSTEM` | EP-24 |
| `ATTACHMENT_CATEGORIES` | `PHOTO, DOC, ARCHIVE, CHAT, DAILY` | EP-31 |
| `PLAN_KINDS` | `CONSTRUCTION_SCHEDULE, CONSTRUCTION_SCHEME, MATERIAL_PLAN, START_REPORT` | EP-55 |
| `CONTRACT_TYPES` | `project_contract, material_contract, labor_agreement, settlement` | EP-51 |
| `BACKUP_PROVIDER` | `local-sim`（本期唯一） | EP-63 |
| 审计 action | 见 §7.4（新增 25 个 + v1 全部） | 可观测性 |
| 错误码 | 见 §4.2（v1 不动 + v2 新增 27 个） | 统一契约 |

## 附录 B：Phase 2 按成员交付检查清单

**data-engineer**
- [ ] `shared/seed.js`：`createSeed()` v1 12 键逐字节冻结（`users=6`/`materials=4`/`projects=2`/顺序不变）；`createV2Seed()` 生成 90 组 / 200 账号 / `designatedMembers` 显式落盘 / 9 类档案演示数据
- [ ] `shared/store.js`：**再导出 `createSeed`**；`ensureV2Collections(d)` 幂等只增不覆盖；`snapshot/replace/reset` 语义不变
- [ ] `shared/auth.js`：v1 `MATRIX`/`can()`/`shapeRecord` 四分支一字不改；**新增导出** §6.1 全部常量与 `canArchive/visibleArchiveTypes/canWriteArchive`；`shapeRecord` 按 §5.4 追加 v2 分支
- [ ] `data/`：`store.json` + `store.backup.json`；不得写入 `archive/` / `backups/`
- [ ] 提供 §附录 C 的导出签名给 backend（通过 SendMessage）

**backend-engineer**
- [ ] `shared/engine.js`：X-01/X-02/X-03 四处受控扩展；L2 叠加触发条件精确；**所有 L1 端点置于 `RESOURCES` 通用 CRUD 循环之前**；`authorizeV2` 统一收口；`routeFlow` 委派；`reset/import` 后重建索引
- [ ] `shared/flow.js`：12 子状态机 + C1~C8；`recordDaily`；`sealProject` 顺序事务；**`scanSealCandidates` 扫 90 个 `groups`（不是 `d.projects`），按 `groups.completedAt` 独立计时，清空仅 v2 集合、按 `projectId` 隔离、不误伤 L0 冻结 12 键与其它 89 组（N-02 / Q-17）**；`BackupAdapter` + `LocalBackupAdapter`（`uploadedToCloud:false`）；**不 import engine.js**
- [ ] `shared/engine.js`：实现 **EP-86** 组级状态推进（仅 ADMIN，复用 `PROJECT_TRANSITIONS`，写 `groups.groupStatus` / `completedAt` / `GROUP_TRANSITION` 审计）；`groups` 种子须带 `groupStatus` 与 `completedAt` 可写字段
- [ ] `server/index.js`：X-04（8MB 白名单 / MIME / 二进制下载分流 / `safeStaticPath` 二次校验）；静态防护与 SPA 回退不改
- [ ] `archive/` 与 `backups/` 真实落盘；`backup-index.jsonl` 留痕
- [ ] 每个写端点走 `Idempotency-Key` + `audit()`；**D-09：类型级（`canArchive` 不通过）403 `PERMISSION_DENIED`、实例级（具体 id / 收发方 / 附件实例）404 `NOT_FOUND`，执行顺序必须先类型级再实例级**；`authorizeFileDownload` 内部按 `refType` 先跑 `canArchive` 再判归属；qa 须对 23 个「无」格档案附件逐一断言 **403** 并做 ADMIN 同 `id` 反向对照

**frontend-engineer**
- [ ] 保留 §2.2 D 全部既有文案与 `__OPS__` 导出；追加首页三入口 / 六角色入口 / 浮窗 7 项 / 档案 / 流程 / 归档页面
- [ ] A-09 能力守卫（`SpeechRecognition`/`Audio`/`FileReader`/`matchMedia` 等）+ 文字/静音降级；不得在 `render()` 顶层初始化新能力
- [ ] 响应式三档断点（§7.1）；保留 CSS 断言色值与字体
- [ ] `api()` 自动带 `Idempotency-Key`；断网 toast：`网络不可用，请检查本地服务`
- [ ] 通知 5s 轮询 + `flash`/`ring` 分别触发（能力守卫降级）

**qa-engineer**
- [ ] **先跑既有 17 项全绿**，不改写 `tests/app.test.mjs` / `tests/ui.test.mjs`
- [ ] 新增：54 格参数化越权（含 `acceptance` 5 角色全 `—`）、定向隔离（C/D/ADMIN 三类主体）、C1/C2 门禁、封存顺序与失败不清空、附件下载 ⊆ 查看、幂等重放、审计 fail-closed、双打码、路径穿越、90 组分页、Web Speech 降级、PC/移动视口
- [ ] 五维报告（功能/性能/安全/兼容性/用户体验），记录压测机配置（T-15），不给无基线绝对值

## 附录 C：跨文件导出契约（data ↔ backend ↔ frontend 硬约定）

| 提供方 | 导出 | 签名 / 结构 | 消费方 | 破坏后果 |
|---|---|---|---|---|
| `shared/seed.js` | `createSeed` | `() =＞ object`（v1 12 键，冻结） | `store.js`（再导出） | 17 项回归全挂 |
| `shared/seed.js` | `createV2Seed` | `() =＞ object`（v2 新键） | `store.js` | 90 组 / 201 账号缺失 |
| `shared/store.js` | `JsonStore`, `createSeed`, `clone` | 与 v1 **完全一致**；追加 `ensureV2Collections` | `engine.js` | `import` 解析失败 |
| `shared/auth.js` | v1 全部 13 个导出 | 签名不变 | `engine.js` / `store.js` | 17 项回归全挂 |
| `shared/auth.js` | `ARCHIVE_TYPES`, `ARCHIVE_LABELS`, `ARCHIVE_MATRIX`, `FLOW_MAIN_STEPS`, `FLOW_SUB_STAGES`, `FLOW_GUARDS`, `ROLE_ENTRIES`, `ARCHIVE_WRITE_ROLES` | 常量数组/对象，见附录 A / §6.1 | `engine.js` / `flow.js` / 前端 EP-05/12/34/42 | v2 端点无法判定 |
| `shared/auth.js` | `canArchive`, `visibleArchiveTypes`, `canWriteArchive` | `(role, type) =＞ boolean` | `engine.js` / `flow.js` | 54 格漏放 |
| `shared/auth.js` | `shapeRecord` | `(resource, row, role, ctx?) =＞ object\|null`，v1 四分支冻结 + §5.4 v2 分支 | `engine.js` | 字段裁剪失效 / 越权泄露 |
| `shared/engine.js` | `OpsEngine.request({ method, path, query, body, headers })` | 返回 `{ status, body }`，`body` 为统一响应 | `server/index.js` / `tests/app.test.mjs` | 17 项回归全挂 |
| `shared/engine.js` | `authorizeFileDownload(fileId, token)` | `({ ok, status, errCode, traceId, diskKey, fileName, mime, size })`，**仅服务端内部调用，不注册为 HTTP 路由**；**内部必须先按 `attachments.refType` 找到档案类型并跑 `canArchive`（类型级不通过 → 403），再判实例归属（不通过 → 404），D-09 顺序不可颠倒** | `server/index.js`（EP-33 分流） | 下载越权 / `filePath` 泄露 / 层级顺序颠倒 |
| `shared/flow.js` | `routeFlow(engine, ctx)` | 返回 `ctx.ok/ctx.fail` 结果或 `null` 表示未匹配 | `engine.js` | 流程/归档端点 404 |
| `shared/flow.js` | `recordDaily(engine, ctx, spec)` / `sealProject(engine, ctx, projectId)` / `scanSealCandidates(d, now)` / `getBackupAdapter()` | 均为接收 `engine`/`d` 参数的函数，**不持有引擎状态、不 import engine.js** | `engine.js` | 循环依赖 / 封存顺序错误 |
| `server/index.js` | `createAppServer(engine)` / `start(opts)` | 与 v1 完全一致 | `tests/*.test.mjs` | 17 项回归全挂 |
| `public/app.js` | `globalThis.__OPS__` | `{ state, esc, fmtMoney, comboChart, RES, PAGES, tableHtml, formHtml, render, api }`，**只增不删** | `tests/ui.test.mjs`（vm 沙箱） | 6 项前端回归全挂 |

> **联调顺序硬约定**：`data-engineer` 先按本表落盘并回传导出签名 → `backend-engineer` 才按签名编码；任何导出名/结构变更必须 `SendMessage` 通知 `team-lead` 与对方成员，不得单方面修改。`frontend-engineer` 仅依赖 §4 的 HTTP 契约（不 import `shared/`），`qa-engineer` 仅依赖 §4 + §2.2 的回归清单。

---

> **交付声明**：本文逐条承接 `docs/需求纪要_20261205_v1.md` 第 1~15 条与 A1~A8，并以 `docs/phase1_decisions_20261205_v1.md` 为**唯一裁决索引**（D-01 已补裁采纳 A+、D-02~D-09 生效、Q-16/Q-17 补裁、T-01~T-18 全部裁决、A+ 接受条件）。§4 共 86 条 API 行（含 Q-17 落地的 EP-86 组级状态推进端点），覆盖主理人清单全部端点与文件边界冻结表；§2 明确「扩展既有 `/api/*`、不新增 `/api/v2/*` 前缀」及 17 项回归不可破坏清单。

> 已按裁决完成三项收口：**Q-17/N-02**（封存以 90 个 `groups` 为扫描 / 计时 / 清空主体，`groups.completedAt` 为唯一判据，按 `projectId` 隔离清空、不动 L0 冻结集合与其它 89 组）、**Q-16/N-01**（`quotes` 为定向流程单据不受 54 格裁剪，完整清单不进 `documents`，EP-46 `archiveRef` 仅脱敏摘要，54 格一格不改）、**D-09/N-03**（越权码按权限层级二分：类型级 403 / 实例级 404，先类型级再实例级，R-13 对 23 个「无」格附件断言 403）。本文 §9 的【已裁决 T-xx】与所有「裁决前默认」措辞均为架构侧历史默认假设的记录，**已全部裁决、不再是待办项**，实现与用例一律按裁决执行。未写代码、未改任何实现文件、未引入外部依赖；性能与工期只给预算口径与相对顺序，不编造实测指标、不拍绝对日期。
