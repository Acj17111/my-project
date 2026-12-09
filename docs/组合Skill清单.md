# 组合 Skill 清单 · 室内家装工程项目管理智能平台 v2（公网可分享版）

> 编制：主理人（team-lead）· 团队 `decor-platform-v2-launch` · 定稿：2026-11-13
> 本版取代 2026-11-12 版（该版面向「仅本地运行」，公网发布与托管后端两个环节未启用）。本版对应用户本轮诉求：**可运营、可直接分享给他人访问使用的网站型网页应用**，公网发布环节已实际启用。
> 术语：需求中的「Skillg」按 **Skill（技能包）** 理解。

---

## 一、结论

完成「账号注册登录与角色权限 + 项目/客户/进度/预算/材料管理 + 前台与管理员后台 + 数据维护/状态跟踪/分享访问」并**发布为公网可分享链接**，需要 **7 个核心 Skill 组成主链** + **1 个并联 Skill（`cloud-service`）**、**4 个配套 Skill 并行**、**5 个可选扩展 Skill** 按需追加。

主链 7 个已全部实际启用（`ui-ux-pro-max` 与 `modern-web-app` 以规范与思路承接，未走其脚手架）；**`cloud-service` 已于 v2.2 启用**，云数据库接手全部业务数据持久化——起因是文件持久化在「重新发布」时会随容器重置，而业务数据必须跨发布存活。云文件存储与云账号认证按平台约束与授权模型未接入，理由见交付方案 §9.6。

**线上分享链接**：`https://wbapp-s1waqjsutrgz2pcdp3rxsu.app.workbuddy.host/?sharecode=6XXZG27YC4`（访问需带 sharecode 参数）
**上线验收**：线上 17 项 15 通过 / 0 失败 / 1 环境限制 / 1 跳过 → GO（明细见 `docs/phase5_online_acceptance.md`）

---

## 二、主链：7 个核心 Skill（按执行顺序）

| # | Skill | 职责 | 覆盖范围 | 组合关系 | 本轮状态 |
|---|---|---|---|---|---|
| 1 | `indoor-decoration-platform`（家装平台业务包） | 业务规则基线：六角色、12 管理模块、权限与闭环口径 | 角色准入、资料可见矩阵、流程门禁、封存口径 | 作为业务输入 → 驱动 2 / 3 / 4 | ✅ 已有，作为口径基线（本轮沿用其 12 模块与权限规则） |
| 2 | `ui-ux-pro-max` | 视觉系统与设计令牌 | 配色、字体、图表版式、响应式断点 | 输出 → 输入 3 | ◐ 内置未显式调用；规范已体现于 `public/styles.css` |
| 3 | `modern-web-app` | 前后台页面骨架与交互体系 | 着陆页、注册登录、六角色工作台、管理员后台、hash 路由 | 消费 2；调用 4 的接口 | ◐ 内置未用脚手架；由零依赖原生 SPA（`public/app.js`，2200+ 行）承接，思路一致 |
| 4 | `nodejs-dev` | 运行时、启动脚本、端口/网卡绑定、环境体检、回归 | 单端口 HTTP 服务、`PORT`/`HOST`、npm scripts、静态托管 | 承接 3，产出可启动入口交付给 5 | ✅ 启用：解决发布必需的 `0.0.0.0` 绑定与 `PORT` 注入（`server/index.js`） |
| 4b | `cloud-service` | 托管后端：云数据库（+可选认证/文件存储/LLM） | 环境开通、建表与 RLS、数据迁移、服务端 SDK 接入 | 与 4 并联：`publicConfig` → 服务端适配层；`applicationId` 必须与 5 共用 | ✅ **已启用**：云数据库接手全部业务数据持久化（`records`/`app_meta`，1405 行），文件存储与认证按约束未接入（见交付方案 §9.6） |
| 5 | **`发布为应用`（sites）** | 公网发布、可分享链接、重新发布、下线 | 部署 Node 单端口服务；生成 sharecode 分享链接；覆盖式重发 | 依赖 4 的可启动入口；如启用云服务则须复用其 `applicationId` | ✅ **已启用并发布成功**（http-service 形态，客服网关 sharecode 校验） |
| 6 | `agent-browser` | 线上端到端验证（真实浏览器） | 登录、越权、CRUD 回读、移动视口、分享页可达 | 在 5 之后对线上地址运行 | ◐ 未启用；以 `node:test` + 线上 HTTP 冒烟（`tests/test_online_smoke.mjs`）替代，真实浏览器验证列为环境限制 |
| 7 | `commit` | 变更分组与提交规范 | 版本收口、分组提交 | 最后执行 | ✅ 工作区已是 Git 仓库，可执行 |

### 组合关系链

```mermaid
flowchart LR
  A[1 业务基线<br/>indoor-decoration-platform] --> B[2 视觉系统<br/>ui-ux-pro-max]
  A --> C[4 服务与启动<br/>nodejs-dev]
  A -.可选.-> D[cloud-service<br/>托管后端]
  B --> E[3 页面实现<br/>modern-web-app]
  C --> E
  D -.applicationId.-> F[5 公网发布<br/>发布为应用]
  E --> F
  C --> F
  F --> G[6 端到端验证<br/>agent-browser]
  G --> H[7 版本收口<br/>commit]
```

**三个强耦合点**：
1. **4 → 5**：发布沙箱要求服务监听 `$PORT` 且绑定 `0.0.0.0`；绑定错为 `127.0.0.1` 会导致线上 502/不可达。本轮已修正。
2. **3 → 5**：发布是**覆盖式**，`public/` 的前端改动必须重新发布才会上线；且发布快照含 `data/store.json`，**重新发布会用本地快照覆盖线上运行期数据**。
3. **D → 5（本轮未触发）**：若启用 `cloud-service`，发布必须复用同一 `applicationId`，否则域名变化会导致云登录 Origin 校验失败。

---

## 三、配套 Skill（与主链并行）

| Skill | 职责 | 覆盖范围 | 组合关系 | 本轮状态 |
|---|---|---|---|---|
| `smart-charts` | 组合图表生成 | 进度/预算/材料/变更可视化 | 数据来自业务集合，嵌入 3 | ◐ 内置；本轮用 `public/app.js` 的纯 SVG `comboChart()` 实现，零依赖 |
| `workbuddy-docx` | 交付文档 Word 化 | 交付方案、验收报告排版 | 消费 1/6/7 的 Markdown 产出 | ○ 可选；本轮交付为 Markdown（可直接复制） |
| `workbuddy-sheet-generation` / `xlsx` | 预算表、报价清单、结算台账导出 Excel | 工程量清单、报价比对、结算汇总 | 数据取自 9 类档案中的预算/结算 | ○ 可选扩展，见第四节 |
| `workbuddy-pdf` / `pdf` | 竣工验收单、图纸 PDF 解析与摘要 | 档案读取、图纸关键信息提取 | 消费档案附件，供审核 | ○ 可选扩展，见第四节 |

---

## 四、可选扩展 Skill（按业务深化追加）

| Skill | 职责 | 覆盖范围 | 组合关系 |
|---|---|---|---|
| `cost-auditor`（造价稽核官） | 识图 · 套额 · 组价 · 审价 | 预算表复核、报价清单审价、结算争议核量 | 在流程 WF_04（预算表）与 WF_07（议价）之间插入审价环节，输出回写 `budget`/`settlement` 档案 |
| `workbuddy-sheet-generation` | 报价清单与结算台账生成 xlsx | 工程量清单、材料/劳务分项报价 | 由 WF_06 定向发送时附带导出文件 |
| `library`（资料库） | 交付物云端托管与分享 | 交付方案、测试报告、运营看板 | 把 6/7 的文档与看板发布为可分享页面，与 5 的应用链接互补 |
| `mini-program-development` | 微信小程序端 | 移动端原生体验（业主查进度、拍照上传） | 复用同一套 REST 接口；与 5 的网页版并行存在，非替代 |
| `python` | 数据校验、批量导入、报表脚本 | 30 组种子生成校验、历史数据迁移 | 离线辅助，不写入项目依赖 |

---

## 五、端到端组合链路（本项目实际走通的路径）

```
业务基线(indoor-decoration-platform)
  → 前端实现(modern-web-app 思路 + ui-ux-pro-max 规范)
  → 服务与启动(nodejs-dev：PORT + 0.0.0.0)
  → 公网发布(发布为应用：sharecode 分享链接)
  → 线上验收(node:test 冒烟 + QA 手工抽样；agent-browser 为可选增强)
  → 文档交付(workbuddy-docx 可选：交付方案/验收报告 Word 化)
```

关键交付物对应关系：

| 交付物 | 承载 Skill | 文件 |
|---|---|---|
| 可运行应用 | modern-web-app + nodejs-dev | `server/`、`shared/`、`public/` |
| 公网分享链接 | 发布为应用 | `https://wbapp-…/?sharecode=6XXZG27YC4` |
| 交付方案 | 主理人汇编（可经 workbuddy-docx 美化） | `docs/项目交付方案_20261204_v1.md` |
| 五维测试报告 | qa-engineer + node:test | `docs/phase3_test_report.md` |
| 线上验收记录 | qa-engineer + 发布为应用 | `docs/phase5_online_acceptance.md` |
| 组合 Skill 清单 | 主理人 | 本文件 |

---

## 六、本轮实际使用披露（如实）

| 项 | 实际情况 |
|---|---|
| 显式挂载的 Skill | `发布为应用`（sites）用于公网部署、`cloud-service` 用于云数据库接入；其余为内置能力按需使用 |
| 云服务 | **已启用**（`wbapp_S1WAqjSutrgZ2pCdP3rXSU`，`billingStatus: normal`、`provisionStatus: assigned`）；已用模块：Database；未用：Storage（平台要求绑定登录用户路径）、Auth（六角色模型无法表达） |
| 公网发布 | **已启用**，形态 `http-service`，`verified: true`，sharecode 网关校验 |
| 依赖 | `@tencent-ai/workbuddy-cloud-sdk`（云端模式必需）；本地文件模式仍为 Node 内置模块 + 前端原生 JS + SVG |
| 持久化 | **云数据库**（`records`/`app_meta`，1405 行）；本地文件模式保留为离线开发与回退路径 |
| 验证 | 本地 `npm test` 72 项 + 发布门禁 46 + D-10 证据 13 + QA 修复证据 22；线上 17 项冒烟；云端持久化跨容器验证（见 `docs/cloud_integration_report.md`） |
| 办公文档 | 全部输出 Markdown 可复制文本，未生成 docx/xlsx/pdf |

---

## 七、云端持久化实施记录（已完成，替代原「切换计划」）

原计划（启用 `cloud-service` → 替换 `JsonStore` → 同 `applicationId` 重发 → `agent-browser` 回归）已按此落地，实际做法与差异如下：

1. **启用**：`inspect` → `activate`（`reuse` 复用已发布应用），取得 `publicConfig`；`publishableKey` 仅放服务端 `config/cloud.json`，不下发前端。
2. **建表**：`records(collection,id,data jsonb)` + `app_meta(key,value jsonb)`，走 MCP 执行 DDL，脚本留档 `scripts/schema_cloud.sql`。
3. **迁移**：`scripts/migrate_to_cloud.mjs` 首播 32 集合 / 1405 行，逐行比对零差异；脚本自带闸门（云端非空需 `--force`），防止活库被回退。
4. **替换持久层**：新增 `shared/cloud_store.js` 与 `JsonStore` 同接口，引擎业务逻辑零改动；写回按行 diff、单写队列串行、100ms 防抖 + 退出护栏。
5. **重发**：同一 `applicationId` 覆盖发布，链接不变；实测「容器替换后业务数据存活」。
6. **回归**：本地 72 项 + 门禁 46 全绿；线上 17 项冒烟；测试进程强制文件模式，避免写入共享云库。

**与原计划的差异**：未使用 `agent-browser`（环境无浏览器二进制），改用 HTTP 级线上冒烟 + MCP 直查云表交叉验证；云文件存储与云账号认证未接入（原因见交付方案 §9.6）。

**收尾定稿（2026-11-14）**：

- 修复差量删除数据安全缺陷：所有权删除（加载基线 ∪ 本进程写入）+ `audit`/`sealedPackages` 只增豁免 + 有限重试（`shared/cloud_store.js`）；
- 事故复盘（如实登记）：① 测试进程曾写生产云库（已加 `NODE_TEST_CONTEXT` 硬隔离）；② 旧差量语义误删 4 行审计（不可恢复，催生上述修复）；③ 活库误跑 `migrate --force` 回退 counters（明确禁止，闸门保留）；④ 多写入方 counters 丢更新撞主键（确立「线上是唯一写入方」，本地禁 cloud 模式）；
- 残留清理：静止窗口三处计数三次采样跨 6.5 分钟确认后，13 行测试痕迹（备份于 `backups/cloud-residue-20261114-0009.json`）清回种子基线 **1405 / audit=5 / projects=2**，counters 不回退；
- 最终版发布：同 `applicationId` 同链接重发（含全部修复），发布前后 `npm test` 72/71/0/1、`/api/health` 与 `X-Session-Token` 鉴权复验通过；完整证据链见 `docs/cloud_integration_report.md`。
