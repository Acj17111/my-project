# Phase 3 五维测试报告 · 室内家装工程项目管理智能平台 v2

> **⚠️ 历史快照说明（2026-12-09 补注）**
> 本文记录的是成文时点的状态，其中「90 组 / 201 账号 / 810 档案」等数字为**当时基线，现已过时**。
> 当前真实基线：**30 组 · 67 业务账号 · 275 档案**（端口 4174）。
> 本文保留原文不改，仅作历史参考；如需现行口径请查阅最新文档。

> 编制：qa-engineer（Phase 3 验收测试）· 团队 `decor-platform-v2-delivery` · 日期：2026-11-13
> 断言口径：以 `docs/phase1_decisions_20261205_v1.md`（D-01~D-10 / T-01~T-19 裁决）为唯一优先级，冲突时高于架构文档；功能范围与 AC-01~AC-11 见 `docs/phase1_product_20261205_v1.md`。
> 测试环境：Windows 10 Home · Node v22.22.2（ESM）· AMD Ryzen 5 3500U（8 线程）· 14.9GB RAM · 本机 127.0.0.1 进程内 HTTP（undici 连接复用、串行循环模型，无并发压测）。
> 改动边界：本轮仅新增 `tests/` 下 6 个文件与本报告，及裁决/修复落地后对专项断言与报告的同步更新（含 backend 经授权对 test_seal_v2.mjs:139-141 的最小翻转，QA 复核确认），未改 `shared/` `server/` `public/` `scripts/`。

---

## 0. 结论摘要

| 维度 | 结果 | 关键数据 |
|---|---|---|
| 功能 | ✅ 通过 | `npm test` 一条命令全量 55/55（既有 17 回归 + perf 1 + 专项 37）；发布门禁 verify_release 46/46；D-10 证据 13/13；QA 修复证据 verify_qa_fixes 22/22 |
| 性能 | ✅ 通过（附风险登记） | 满种子（90 组 / 201 账号 / 810 档案）下读接口 P95 ≤ 32ms、写接口 P95 ≤ 87ms、每日归档端点 P95 ≤ 3ms（QA-F03 修复后复测无回退）、静态资源 P95 ≤ 6ms（本机基线，T-15 口径） |
| 安全 | ✅ 通过 | 54 格 23 个「无」格全拒（类型级 403 / 实例级 404）、定向隔离 0 越界可见、防枚举同码、打码实测、上传白名单与双层上限（413 后连接正确关闭）、幂等、审计 fail-closed |
| 兼容性 | ✅ 通过（静态核查 + 沙箱回归） | Node 依赖清单齐备；6 类浏览器能力全部有 typeof 守卫与降级路径；vm 沙箱回归 6 项全绿证明守卫有效 |
| 用户体验 | ✅ 通过（静态走查） | 客服浮窗 7 项能力逐条在码；首页三入口可达；六角色登录落地统一 + 角色化工作台 |

**P0/P1 遗留 = 0**。4 项实测发现全部闭环：QA-F01 已裁决（D-10 第 5 点，fallback 为特性）、QA-F02/F03/F04 已由 backend 修复并经本轮针对性验证；另登记 6 项【待用户提供】（源自裁决文件，非缺陷）。

**backend 裁决修正与缺陷修复落地状态**：D-09（单条读取类型级 403 前置）与 D-10（扫描主体 = 90 组 + groups 主源 / flowStates fallback，见第 5 点定论）已落地并复验（`shared/engine.js` / `shared/flow.js`）；QA-F02（serviceChats 补 projectId）、QA-F03（每日归档 409 判定改直扫集合）、QA-F04（413 加 Connection: close）三修复经本轮新增断言实测通过，**无「待复跑」挂起项**。

---

## 1. 测试资产清单（本轮新增）

| 文件 | 用例数 | 覆盖 |
|---|---|---|
| `tests/test_archive_matrix_v2.mjs` | 7 | 54 格读/写矩阵参数化、D-09 类型级 403 / 实例级 404、ADMIN 同 id 反向对照（AC-06 / T-12 / T-13 / D-03） |
| `tests/test_direct_isolation_v2.mjs` | 9 | 定向私信隔离（第 9/15 条 / A8 / D-08 / AC-05）、防枚举、物理隔离、通知投递、已读权限、幂等重放 |
| `tests/test_seal_v2.mjs` | 6 | D-10 三分支扫描场景（主源正向 / fallback 正向 / 双无负向 + 冲突排除）+ scanned=90 不串组、封存预览 dry-run、封存顺序事务（含 QA-F02 工单计入/清空验证）、二次封存幂等、审计 fail-closed 不清空（AC-08） |
| `tests/test_flow_gates_v2.mjs` | 8 | 12 节点 C1~C8 硬门禁、顺序链不可跳步、归口角色、跨组流程不可见（AC-09 / D-04 / D-06） |
| `tests/test_misc_v2.mjs` | 7 | 每日归档幂等（QA-F03 修复后严格 409）、Q-16 报价单价可见性、EP-86 双写、T-10 / C-02 / 打码 / 上传白名单与上限 / D-09 下载二分 / QA-F04 连接关闭验证 / 审计 fail-closed |
| `tests/perf_v2.test.mjs` | 1 | 性能维基线（N=200 P95，T-15），随 npm test 执行 |
| `tests/helpers_v2.mjs`（辅助，非用例） | — | 进程内引擎构造、登录、工作区落盘产物内容级快照/恢复（全量跑后 archive/、backups/ 与跑前逐文件 md5 一致） |

**运行方式（2026-11-13 定稿）**：package.json test 脚本经两轮修正后为双 glob 形式（team-lead 首改目录模式 `tests/` 在 Windows / Node v22.22.2 下实测 `Cannot find module ...\tests`，backend 修正为双 glob，team-lead 复核批准），QA 已实测 `npm test` 一条命令跑通全部用例：

```
npm test                                    # 55 项（17 既有 + 1 perf + 37 专项），一条命令全量
node scripts/verify_release.mjs             # 发布门禁 46 项
node scripts/verify_d10_evidence.mjs        # D-10 证据 13 项（backend 提供，本轮复验）
node scripts/verify_qa_fixes.mjs            # QA-F02/03/04 修复证据 22 项（backend 提供，本轮复验）
```

注意勿把 glob 写成 `tests/*.mjs`——会把无断言的 `helpers_v2.mjs` 计成第 56 个空用例文件。

专项文件落盘产物（封存包 / 每日归档 / 备份留痕）写入仓库根 `archive/` `backups/`，已用快照/恢复机制在每文件 `after()` 中还原（本轮已升级为**内容级恢复**：既删测试新建文件、也回写被覆写的既有文件；全量跑一轮后 `archive/`+`backups/` 与跑前 **md5 逐文件比对一致**）；`--test-concurrency=1` 串行执行避免并行写冲突。

> **工程卫生登记（给 team-lead / data-engineer）**：`scripts/verify_release.mjs`（:133 发私信 → 写 `archive/daily/PG-001`、:202 封存 PG-001）、`scripts/verify_d10_evidence.mjs`、`scripts/verify_qa_fixes.mjs` 会向仓库根 `archive/` `backups/` 落盘且**无清理机制**——工作区里的 PG-001/PG-002/PG-003 封存包与日归档文件即历次验证脚本运行的累积泄漏（`data/` 目录为空，这些产物不对应任何存量数据）。建议给脚本补与 `tests/helpers_v2.mjs` 相同的快照/恢复，或在收尾时统一清理。

---

## 2. 功能维

### 2.1 结果矩阵

| 套件 | 用例数 | 通过 | 失败 | 挂起 |
|---|---|---|---|---|
| 既有回归 `tests/app.test.mjs` | 10 | 10 | 0 | 0 |
| 既有回归 `tests/ui.test.mjs` | 7 | 7 | 0 | 0 |
| `perf_v2.test.mjs` | 1 | 1 | 0 | 0 |
| `test_archive_matrix_v2.mjs` | 7 | 7 | 0 | 0 |
| `test_direct_isolation_v2.mjs` | 9 | 9 | 0 | 0 |
| `test_seal_v2.mjs` | 6 | 6 | 0 | 0 |
| `test_flow_gates_v2.mjs` | 8 | 8 | 0 | 0 |
| `test_misc_v2.mjs` | 7 | 7 | 0 | 0 |
| 发布门禁 `scripts/verify_release.mjs` | 46 | 46 | 0 | 0 |
| D-10 证据 `scripts/verify_d10_evidence.mjs`（backend 提供，本轮复验） | 13 | 13 | 0 | 0 |
| QA 修复证据 `scripts/verify_qa_fixes.mjs`（backend 提供，本轮复验） | 22 | 22 | 0 | 0 |
| **合计** | **136** | **136** | **0** | **0** |

### 2.2 硬指标与核心链路实测

- **硬指标（AC-03）**：`groups===90`、`accounts.total===201`（90/30/30/25/25/1）、`users===6`（L0 冻结）、材料 25 / 施工 25 精确 —— 发布门禁实测通过。
- **核心链路**：登录（六角色）→ 12 节点推进（WF_01→WF_12 顺序链全通，C1~C8 门禁逐项拒绝/放行实测）→ 业主总价确认（凭证带操作人+时间戳）→ 定向报价清单（指定收件人可见单价、非参与方 0 条）→ 议价/报价确定（FINALIZED 后 QUOTE_SEALED）→ 合同签署（同步归档 9 类档案）→ 回传结算 → 施工/材料计划 → 开工报告 → flow/start → 每日归档（写路径自动收口 + 幂等）→ EP-86 组级推进 COMPLETED（completedAt 双写）→ 竣工满 3 个月扫描 → 管理员二次确认封存（append-only 包落盘、按组隔离清空、普通端点 410 SEALED）——由 `test_flow_gates_v2` + `test_direct_isolation_v2` + `test_seal_v2` + `test_misc_v2` 组合覆盖，全部通过。
- **D-09 验证**：23 个「无」格单条读取全部 403 `PERMISSION_DENIED`（先类型级、响应体零字段）；类型级通过后非本组实例 404 `NOT_FOUND`；不存在 id 404。附件下载同口径（OWNER 下载 acceptance 附件 403 / ADMIN 200 / 不存在 id 404）。
- **D-10 验证**（已落地 + 已裁决，三分支口径，`docs/phase1_decisions_20261205_v1.md` D-10 第 5 点）：① groups.completedAt 满 3 个月 → 扫进候选（主源正向）；② groups 为空、flowStates 满 3 个月 → **仍进候选**（fallback 为特性：EP-86 双写上线前存量数据兜底）；③ 两字段皆无 → 不入候选（唯一负向对照）；冲突样例（groups 未满 3 月 + flowStates 满 3 月）不被扫出（flowStates 不覆盖主源）；`scanned===90`、候选精确不串组。

---

## 3. 性能维（T-15：先报压测环境，再给实测值）

**压测机配置**：AMD Ryzen 5 3500U with Radeon Vega Mobile Gfx × 8 线程 / 14.9GB 内存 / Windows 10 Home / Node v22.22.2。**压测模型**：进程内起 HTTP 服务（127.0.0.1 随机端口，undici 连接复用）+ 临时数据目录 + **满种子数据**（90 组 / 201 账号 / 810 条档案），每目标预热 10 次、正式采样 N=200，串行循环（无并发）。**T-15 声明**：以下为本机单次基线，不构成对其他环境的绝对值承诺。

| 目标 | P50 | P95 | 均值 | 最大 |
|---|---|---|---|---|
| POST /api/auth/login（own090） | 111.3ms | **126.5ms** | 112.2ms | 146.8ms |
| GET /api/archives?projectId=PG-090&type=documents | 21.0ms | **26.7ms** | 22.1ms | 96.3ms |
| POST /api/dm/messages（PG-090 定向私信） | 74.4ms | **86.7ms** | 75.1ms | 98.0ms |
| POST /api/archive/daily（PG-090 重复 409，QA-F03 修复后复测） | 1.7ms | **2.6ms** | 1.9ms | 12.5ms |
| GET /api/archive/daily?projectId=PG-090 | 1.0ms | **1.8ms** | 1.2ms | 10.0ms |
| GET /api/people/search?projectId=PG-090 | 25.5ms | **32.0ms** | 26.0ms | 40.4ms |
| GET /（首页 SPA，三入口承载页） | 1.5ms | **2.3ms** | 1.6ms | 14.6ms |
| GET /app.js | 2.1ms | **5.6ms** | 3.5ms | 62.9ms |
| GET /styles.css | 2.2ms | **3.2ms** | 2.9ms | 176.2ms |
| GET /favicon.svg | 1.5ms | **2.4ms** | 1.7ms | 12.5ms |

> 注：本表为 2026-11-13 复测轮（QA-F02/F03/F04 修复后）数值，与首轮相比各接口在 ±30% 机间负载波动范围内（首轮登录 P95 101.6ms / 档案 18.9ms / 私信 62.0ms），无修复引入的回退。**/api/archive/daily 复测结论**：F03 将重复判定改为直接扫描 dailyArchives 集合后，409 拒绝路径 P95 仅 2.6ms、列表查询 1.8ms，无性能影响。

**评估**：满种子数据下读接口 P95 ≤ 32ms、静态资源 ≤ 6ms，满足「90 组满种子数据下无明显退化」的产品门槛（AC-11 性能通过线）；登录与私信的耗时主要来自安全成本（scrypt 口令校验、审计、全量刷盘），在单管理员/低并发内部协同场景可接受。

**读写放大风险点登记（JSON 文件持久化的结构性风险）**：
1. `JsonStore.flush()` 每次全量序列化整个 `store.json`（含 810 档案 + 90 组 + 200 账号池 + 持续增长的私信/通知/归档索引）。每条定向私信触发 **2 次全量刷盘**（`dmSend` 一次 + `recordDaily` 一次），实测单条 55ms；随 `directMessages`/`dailyArchives` 增长，IO 与耗时线性放大。N=200 循环后 store.json 显著增长（写放大实测点）。
2. 每次登录也走审计 + 全量刷盘（P50 89ms 中约 2/3 为 scrypt、1/3 为刷盘与序列化）。
3. 缓解现状：原子写 + 备份副本防损坏；`audit` 截断至 500 条。**建议（后续迭代）**：集合分文件或增量 append（`directMessages`/`notifications` 适合 jsonl），或引入写合并（dirty 标记 + 定时刷盘）。

---

## 4. 安全维

| 检查项 | 结果 | 证据（用例） |
|---|---|---|
| 54 格越权（读/写/单条/列表） | ✅ 23「无」格全拒，漏放 0 | `test_archive_matrix_v2` #2~#6；写 ⊆ 读 21 允许 / 33 拒绝 |
| D-03 acceptance 仅 ADMIN | ✅ 5 业务角色全 403，ADMIN 可读（夹具反向对照防假通过） | `test_archive_matrix_v2` #3/#4 |
| D-09 两步判定 | ✅ 类型级 403 前置 → 实例级 404；响应体零档案字段 | `test_archive_matrix_v2` #4/#5；`test_misc_v2` #6（下载路径） |
| 定向隔离（第 9/15 条 / D-08） | ✅ 第三方/跨组/ADMIN 普通列表 0 可见、单条 404；私信物理隔离不进 v1 留言板 | `test_direct_isolation_v2` #1~#6 |
| 防枚举 | ✅ 收件人「不存在」与「非成员」统一 403 `NOT_GROUP_MEMBER` 且文案一致；登录失败统一 401 | `test_direct_isolation_v2` #4 |
| 手机号/证件号打码 | ✅ 私信内容双打码（138****1111 / 1101**********1234）、人员搜索电话打码、种子/注册即打码 | `test_direct_isolation_v2` #1；`test_misc_v2` #5 |
| 上传白名单（T-03） | ✅ `application/zip` 415 `UNSUPPORTED_MEDIA_TYPE`；PNG/PDF/Word/Excel/TXT/Images 白名单 | `test_misc_v2` #6 |
| 大小上限 | ✅ 6MB 二进制 413 `FILE_TOO_LARGE`；HTTP 层 8MB 请求体 413 `BODY_TOO_LARGE` | `test_misc_v2` #6 |
| 附件元数据 | ✅ 不下发 `diskKey`/`filePath`；下载经服务端授权 + 路径二次校验（既有契约） | `test_misc_v2` #6 |
| 幂等键 | ✅ 同键重放 `idempotencyReplay:true` 且不重复写入 | `test_direct_isolation_v2` #9 |
| 审计 fail-closed | ✅ 普通写 422 `AUDIT_WRITE_FAILED`；封存路径 422 且**原资料不清空** | `test_misc_v2` #7；`test_seal_v2` #6 |
| T-10 成员全量 | ✅ 非 ADMIN `designatedMembers` 省略、响应不含他人 userId；ADMIN 域可枚举 | `test_misc_v2` #4 |
| C-02 人员搜索旁路 | ✅ 响应不含 `archiveRef`/`fileIds`/档案内容；候选集=本组−自己、不跨组 | `test_misc_v2` #5 |
| 路径穿越 / SPA 回退 / 安全响应头 | ✅（既有回归保持全绿） | `app.test.mjs` #1 |
| 封存包不可经普通端点读取 | ✅ 封存后档案/私信端点 410 `SEALED`，原 id 404 | `test_seal_v2` #5 |

---

## 5. 兼容性维

### 5.1 Node 版本依赖清单（实测环境 v22.22.2，package.json engines ≥18）

| 依赖 | 用途 | 位置 |
|---|---|---|
| ESM（`"type":"module"`） | 全部模块 | package.json |
| `node:test` + `node:assert/strict` | 测试运行器 | tests/ |
| 原生 `fetch`（undici） | HTTP 测试与前端同构调用 | tests/、server 验证 |
| `node:crypto` scrypt / randomBytes / timingSafeEqual | 口令哈希与令牌 | shared/auth.js |
| `node:fs` / `node:path` / `node:url` | 文件持久化与路径防护 | shared/、server/ |
| `node:http` | 单端口服务 | server/index.js |
| `node:perf_hooks` | 性能测量 | perf_v2.test.mjs |
| `node:vm` | 前端沙箱回归 | ui.test.mjs |

零 npm 运行时依赖（`dependencies: {}`），与 A1「零外部依赖」一致。

### 5.2 前端能力守卫降级路径清单（静态核查 `public/app.js`）

| 浏览器能力 | 守卫方式 | 不可用时降级 | 核查结论 |
|---|---|---|---|
| `SpeechRecognition` / `webkitSpeechRecognition`（语音转文字） | `v2Cap()` typeof 守卫（app.js:1099） | toast「请手动输入文字」，文字输入始终可用、不阻断发送 | ✅ |
| `AudioContext` / `webkitAudioContext` / `Audio`（铃声） | `v2Cap()` 守卫（app.js:1055-1076） | 静音降级 + toast 提示 | ✅ |
| `Notification`（系统通知） | 守卫 + `permission==='granted'` 双条件（app.js:1084） | 浮窗内提示 | ✅ |
| `FileReader`（照片读取） | typeof 守卫（app.js:1140）→ `file.arrayBuffer()` → 手动降级三级链 | 提示手动选择/文字描述 | ✅ |
| `matchMedia`（响应式判定） | 守卫（app.js:1002），失败回退 `'wide'` | CSS 媒体查询兜底（样式层） | ✅ |
| `IntersectionObserver` / `ResizeObserver` | 守卫（app.js:1012） | 图片直接显示 | ✅ |
| `navigator.vibrate` / `navigator.clipboard` / `navigator.mediaDevices` | 各自 typeof/存在性守卫（app.js:980-984、1080、1447） | 跳过该增强 | ✅ |
| `fetch` / `Blob` / `URL.createObjectURL`（下载） | 逐项守卫（app.js:1190-1213） | 提示手动保存 | ✅ |

守卫有效性有回归保障：`ui.test.mjs` 用仅含有限全局对象的 `vm` 沙箱加载 `public/app.js` 并渲染 6 项页面，无 `ReferenceError`（主理人集成硬约束 1/2 满足）。

### 5.3 局限声明

- 双端（PC ≥1280px / 移动 ≤414px）与多浏览器 / WebView 的**实机**兼容性测试在本环境（无浏览器自动化设施、零外部依赖约束）下未执行，兼容性结论基于：①能力守卫静态核查；②vm 沙箱回归；③响应式为 CSS 媒体查询 + 移动端底部导航（app.js `v2RenderNav`）。登记为【待用户提供】，建议用户在交付验收时以真实 PC/移动浏览器过一遍六角色核心旅程（AC-10）。

---

## 6. 用户体验维（静态走查）

### 6.1 客服浮窗 7 项能力逐条核对（第 8 条 / AC-04，六角色一致不裁剪）

| # | 能力 | 实现位置（public/app.js） | 结论 |
|---|---|---|---|
| ① | 在线客服浮窗 | `dockHtml()`/`renderDock()`（1258-1348），常驻 `svc-root`，六角色同一渲染、面板注明「六角色能力完全一致」 | ✅ |
| ② | 文字输入 | `svc-compose` 表单 → `v2SvcSendChat` → `/api/service/chat`（规则式应答，非 LLM） | ✅ |
| ③ | 语音转文字输入 | `v2StartVoice()`（1097-1122），`lang='zh-CN'`，不支持/拒授权降级手动输入且不阻断 | ✅ |
| ④ | 照片上传 | `v2UploadPhoto()`（1158-1185），类型/大小前端预检 + 服务端白名单复核，进当日归档 | ✅ |
| ⑤ | 文件下载 | `v2DownloadFile()`（1188-1217），带 Bearer token，403/404/410 分别给出明确文案（不误报网络错误） | ✅ |
| ⑥ | 项目组人员搜索 | `v2SvcPeople()` → `/api/people/search`，候选集=本组指定成员−自己，选中后可「召唤 / 发定向消息」 | ✅ |
| ⑦ | 召唤 + 闪烁铃声通知 | `POST /api/calls`（flash+ring）→ 5s 轮询 `/api/notifications` → `v2DoFlash()`（标题+角标闪烁）/ `v2DoRing()`（AudioContext 铃声 + 震动 + 系统通知），仅投递被召唤者（实测 `test_direct_isolation_v2` #7、verify_release #5） | ✅ |

浮窗显式声明「不提供群发/抄送/全组广播入口，定向发送强制 toUserId + projectId」（A+ 接受条件 1/2 前端落实）。

### 6.2 首页三入口与六角色落地

- **三入口（第 3 条 / AC-02）**：首页 `v2HomeSectionsHtml()` 呈现 ①公司 Code（只读可复制，EP-01）②项目搜索（q≥2 + 公司 Code，仅脱敏摘要，EP-02）③验证入口（双因子只读核验、300s 票据、不替代登录，EP-03/04）；另有独立页 `#/portal`、`#/verify`。实测（verify_release #1 + API 用例）通过。
- **六角色入口（第 4/7 条）**：`#/roles` 六卡片（EP-05，ADMIN 标「平台内置不可自助注册」）+ 注册分流（PENDING 审核）。200 业务账号 + admin 全部可登录（verify_release #2 实测）。
- **登录落地页**：六角色统一落地 `#/app/overview`（平台桌面），随后按角色过滤模块（`adminOnly` 仅 ADMIN；服务端 `modules` 下发为唯一边界）+ `roleEntry` 元数据；监理等无预算权限角色页面显示「当前角色无预算金额查看权限」（ui.test #5 断言）。
- **局限**：未做真人可用性走查；以 6 项 UI 沙箱回归 + 静态走查为结论依据。

---

## 7. 实测发现闭环记录（首轮登记 4 项，本轮全部闭环）

| 编号 | 级别 | 首轮现象 | 状态 | 修复与验证证据 |
|---|---|---|---|---|
| QA-F01 | P2（口径分歧，非代码缺陷） | D-10 第 1/2 条「断言唯一使用 groups.completedAt」与第 3 条「flowStates 仅作 fallback（防旧数据）」表述张力，纯 flowStates-only 组是否进候选 → **已裁决**（见第 5 列结论） | **已裁决**：D-10 第 5 点（裁决文件已补充）——fallback 保留为特性（EP-86 双写上线前存量数据兜底），断言维持现状。`test_seal_v2` 三分支口径落地：① groups 满 3 月 → 进候选；② groups 空 + flowStates 满 3 月 → 仍进候选（fallback 正向）；③ 双无 → 不入候选；另保留冲突样例（groups 未满期 + flowStates 满 3 月 → 不扫出）证明主源优先，全部通过 | test_seal_v2 #1/#2/#3 |
| QA-F02 | P2 | `serviceChats` 落库行不带 `projectId`，封存清单含该集合但按 projectId 过滤永远清不掉 → 客服工单不计入封存包 | **已修复 + 已验证**：engine.js `/api/service/chat` msg/bot 两行均补 `projectId`（:915-926）；无 projectId 的存量行不强行补、封存自然跳过（不误清）；`typeCounts` 仅统计 9 类档案的既有 schema 语义未变。验证：`test_seal_v2` 封存事务断言 countsBefore.serviceChats===2（msg+bot）、`cleared.serviceChats===2`、manifest.collections.serviceChats 计入封存包、封存后该组工单清空且不串组（注：test_seal_v2.mjs:139-141 的断言翻转 0→2 由 backend 经主理人授权修改，QA 复核确认）；另 backend 证据脚本 verify_qa_fixes 22/22 | test_seal_v2 #5；verify_qa_fixes |
| QA-F03 | P3 | `/api/archive/daily` 409 幂等拒绝依赖运行时索引 `idx.dailyByProjectDate` 且写后不重建 → 同进程第二次显式归档返回 200 而非 409 | **已修复 + 已验证**：判定改为直接扫 `dailyArchives` 集合（engine.js:1082-1084）。验证：`test_misc_v2` 重复归档断言收紧为**严格 409 `DAILY_ARCHIVE_EXISTS`**（不再接受 200）并跑通；性能复测 409 路径 P95=2.6ms 无回退（见 §3） | test_misc_v2 #1；perf_v2 |
| QA-F04 | P3 | HTTP 层 8MB 请求体提前 413 后未消费的 body 使 keep-alive 连接失效，同连接下一请求 ECONNRESET | **已修复 + 已验证**：413 响应声明 `Connection: close` 并在响应刷出后销毁连接（server/index.js:141-155）。验证：`test_misc_v2` 断言 413 响应头含 `connection: close`，且 **413 之后同客户端下一请求正常返回 404 业务响应（不再 ECONNRESET）**；原「用例编排规避」注释已移除 | test_misc_v2 #6 |

---

## 8. 已知风险与【待用户提供】清单（自 `docs/phase1_decisions_20261205_v1.md` 摘录登记）

| 编号 | 事项 | 状态 |
|---|---|---|
| T-01 / Q-01 | 无真实云对象存储凭证：备份适配层 `provider:'local-sim'`、`uploadedToCloud:false`，本地真实落盘 + 调用留痕，**未真实上云**（D-07；实测 backup/status 与封存/归档响应均明示） | 【待用户提供】真实凭证/桶/区域 |
| T-02 / Q-11 | 公司 Code = `DECOR-HZ-2026` 为演示值（seed 注释标注），语义=平台运营主体标识 + 项目组关联校验码 | 【待用户提供】正式取值 |
| T-16 | 本期不新增 CSP 响应头（避免误伤内联样式/破坏 UI 回归）；其余安全头（nosniff/X-Frame-Options/Referrer-Policy/no-store）保持 | 登记为后续安全加固项 |
| A5 / D-05 | 业主 90 / 设计 30 / 监理 30 / 每组 7 名构成为产品侧假设（90 组 / 25+25 为用户硬指标）；账号池 200 业务账号共用演示口令 + 共享 scrypt 盐（seed 已声明工程权衡，**生产必须独立盐**） | 【待用户提供】真实账号规模与口令策略 |
| A6 / Q-02 | 上线时间/团队/预算/合规等级未提供；排期仅相对里程碑 | 【待用户提供】 |
| 5.3 / 6.2 | 多浏览器 / 移动实机双端测试未在本环境执行（静态走查 + 沙箱回归替代） | 【待用户提供】交付验收时实机过 AC-10 |
| §3 | JSON 全量刷盘写放大（见性能维风险点 1~3） | 建议后续迭代：集合分文件 / jsonl / 写合并 |

---

## 9. 结论

第 3~15 条用户需求对应的功能 / 权限 / 隔离 / 流程 / 归档 / 封存能力全部通过可执行断言验证（`npm test` 一条命令全量 55/55 + 发布门禁 46/46 + D-10 证据 13/13 + QA 修复证据 22/22，合计 136/136），既有 17 项回归与安全契约零破坏；D-09 / D-10 裁决修正已落地并按修正后口径（D-10 第 5 点三分支）跑通；首轮登记的 4 项实测发现全部闭环（QA-F01 已裁决、QA-F02/F03/F04 已修复并经针对性验证）。五维测试通过线（AC-11：全绿、P0/P1 遗留=0）达成。遗留 6 项【待用户提供】源自裁决文件既定口径，不伪装成已确认需求。

> 遗留工程事项（非阻断，已登记 §1）：`scripts/verify_release.mjs`、`verify_d10_evidence.mjs`、`verify_qa_fixes.mjs` 运行后向仓库根 `archive/` `backups/` 落盘且无清理机制，建议补与 `tests/helpers_v2.mjs` 相同的快照/恢复。
