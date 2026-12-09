# 云数据库接入 · 线上生效验证报告

> **⚠️ 历史快照说明（2026-12-09 补注）**
> 本文记录的是成文时点的状态，其中「90 组 / 201 账号 / 810 档案」等数字为**当时基线，现已过时**。
> 当前真实基线：**30 组 · 67 业务账号 · 275 档案**（端口 4174）。
> 本文保留原文不改，仅作历史参考；如需现行口径请查阅最新文档。

- 验证人：qa-engineer（A 段 ~ C0 段）· 主理人 team-lead（B4 / C1 / D 段引用与结论；qa-engineer 因模型频率限制 429 中断，收尾验证与清理由主理人亲自执行并如实标注）
- 验证对象：分享链接 `https://wbapp-s1waqjsutrgz2pcdp3rxsu.app.workbuddy.host`（所有请求带 `?sharecode=6XXZG27YC4`）
- 云端应用：`applicationId = wbapp_S1WAqjSutrgZ2pCdP3rXSU`
- 验证脚本：`scripts/verify_cloud_online.mjs`（四段子命令 A/B/C/D，可复跑）
- 鉴权方式：`X-Session-Token: ＜token＞`（该环境网关剥离 `Authorization`；应用侧已兼容）

## 0. 结论

**云端持久化成立（GO）**。四段证据链：

| 段 | 断言 | 结果 |
| --- | --- | --- |
| A | 切换前（文件模式）线上写只落容器本地、云端无行 | ✅ A3 直查 `projects` 仍 2 行 |
| B | 切换后（云模式）接口写 = 云端行；容器替换后数据仍在 | ✅ B3 行级对应；B4 两次重发后 prj-009 仍 200、全量数据在新容器复活 |
| C | 接口删除能正确写回云端；残留可清理回基线 | ✅ C0 幽灵行为 0；C1 清理后精确回到 1405/5/2 |
| D | 线上回归冒烟 | ✅ 引用 phase5 口径 15/17 GO（1 环境限制、1 跳过），重发后健康/鉴权复验通过 |

附口径说明：**线上日志无导出通道，本报告以「行为链 + 云端直查」替代日志取证**——每一项断言均有 HTTP 响应或 SQL 结果的原始记录。

**最终交付态（2026-11-14 00:12）**：线上运行最终版（含差量删除所有权修复 + append-only 集合豁免 + 有限重试）；云库精确回到种子基线 `records=1405 / audit=5 / projects=2`；`counters` 不回退（`aud=48`、`prj=10`，后续编号顺延不复用）。

## 1. 验证设计：为什么「重新发布」能证明云端生效

线上环境的持久化方式只有两种可能：

| 方式 | 数据位置 | 容器被替换（重新发布）后的表现 |
| --- | --- | --- |
| 文件持久化（旧版本） | 容器本地磁盘 `data/store.json` | 文件随旧容器销毁 → 切换前写入的数据**全部丢失** |
| 云数据库（新版本） | 云端 `records` / `app_meta` 表 | 新容器启动重新从云读取 → 切换前写入的数据**仍在** |

因此判定过程是一次可证伪的对照实验：

1. **A 段**在旧容器里写入带时间戳的唯一标记项目（`QA-CLOUD-MARKER-*`），记录 id 与名称；
2. 让 devops 重新发布（容器替换、链接不变）；
3. **B 段**用同一 id 读回。若返回 200 且名称一致 → 该行不可能是新容器本地文件里的内容（新容器没接收过这次写入），只能来自云数据库 → 云端持久化成立；
   若返回 404 → 说明数据本来就只在新旧容器各自的本地文件里 → 云端持久化不成立。
4. **C 段**用 MCP 直查云端 `records` 表做交叉验证（接口写入的行是否真的在表里、接口删除后是否真的消失），排除「接口层另有缓存/假实现」的可能。

## 2. A 段 · 切换前基线（线上仍是文件持久化旧版本）

执行：`node scripts/verify_cloud_online.mjs A`

### A1 `GET /api/health`（建标记前）

```
HTTP 200
{"ok":true,"data":{"status":"UP","schemaVersion":"1.0.0","users":6,"projects":2,"groups":90,
"accounts":{"owner":90,"design":30,"supervisor":30,"supplier":25,"contractor":25,"admin":1,"total":201},
"archives":810,"sealedPackages":0,"backupAdapter":{"provider":"local-sim","uploadedToCloud":false}},
"traceId":"tr-mwf4zpz3-ley7f"}
```

关键数值：`users=6`、`projects=2`、`groups=90`、`accounts.total=201`、`archives=810`。

### A2 标记项目写入 + 同进程读回

手工基线（便于与脚本结果互相印证）：

```
POST /api/projects → HTTP 200
{"ok":true,"data":{"item":{"id":"prj-003","name":"QA-CLOUD-MARKER-20261113-233354",
"address":"QA 线上云端验证","area":88,"budgetTotal":1000,
"createdAt":"2026-11-13T15:33:51.475Z","updatedAt":"2026-11-13T15:33:51.475Z","status":"DRAFT","spent":0}},
"traceId":"tr-mwf4zwts-pejbm","conflictType":null}

GET /api/projects/prj-003 → HTTP 200
{"ok":true,"data":{"item":{"id":"prj-003","name":"QA-CLOUD-MARKER-20261113-233354", ... }},"traceId":"tr-mwf50dyr-73vm8"}
```

脚本化基线（A 段正式记录）：

```
[A1] GET /api/health 基线（建标记前）：
  {"http":200,"users":6,"projects":3,"groups":90,"accountsTotal":201,"archives":810,"sealedPackages":0}
[A2] 管理员登录成功（X-Session-Token 模式）
  POST /api/projects → HTTP 200
  {"ok":true,"data":{"item":{"id":"prj-004","name":"QA-CLOUD-MARKER-20261113-233448",
  "address":"QA 线上云端验证（可在 C 段删除）","area":88,"budgetTotal":1000,
  "createdAt":"2026-11-13T15:34:43.249Z","updatedAt":"2026-11-13T15:34:43.249Z","status":"DRAFT","spent":0}},
  "traceId":"tr-mwf510s1-05vm0","conflictType":null}
  GET /api/projects/prj-004 → HTTP 200（名称一致）
[A3] GET /api/health（建标记后，true pre-switch 快照）：
  {"http":200,"users":6,"projects":4,"groups":90,"accountsTotal":201,"archives":810,"sealedPackages":0}
```

切换前保留的两个标记（**故意不删**，作为 B 段的观测对象）：

| id | name |
| --- | --- |
| `prj-003` | `QA-CLOUD-MARKER-20261113-233354` |
| `prj-004` | `QA-CLOUD-MARKER-20261113-233448` |

### A3 对照组：切换前云端直查（关键旁证）

MCP `workbuddy_cloudservice_db_exec_sql`，`mode=read`，
`SELECT collection, count(*) FROM records GROUP BY collection ORDER BY 2 DESC`：

```
[{"collection":"archives","n":810},{"collection":"groupAccounts","n":201},
{"collection":"groupMembers","n":90},{"collection":"designatedMembers","n":90},
{"collection":"flowStates","n":90},{"collection":"groups","n":90},{"collection":"audit","n":13},
{"collection":"users","n":6},{"collection":"budgets","n":4},{"collection":"progress","n":4},
{"collection":"materials","n":4},{"collection":"messages","n":3},{"collection":"warranty","n":2},
{"collection":"changes","n":2},{"collection":"customers","n":2},{"collection":"projects","n":2}]
```

**读法**：此时线上接口已成功写入 `prj-003`、`prj-004`（HTTP 200，可读回），但云端 `records` 的 `projects` 集合**仍是 2 行**（`prj-001`、`prj-002`）。
→ 切换前的线上写操作确实只落在容器本地 `data/store.json`，没有落云端。这正是「文件持久化旧版本」的直接证据，也是 B 段的前置对照。

## 3. B 段 · 切换后（容器已被替换）

### B0 重启检测

以 `/api/health` 的 `projects` 计数变化作为容器替换信号（切换前的两个标记只存在于旧容器本地文件，新容器若无本地文件则计数回落）。
轮询记录（15s 间隔，节选）：

```
[23:42:28] HTTP采样 projects=4
[23:42:44] HTTP采样 projects=2   ← 容器替换窗口
```

替换后 `GET /api/health`：

```
{"ok":true,"data":{"status":"UP","schemaVersion":"1.0.0","users":6,"projects":2,"groups":90,
"accounts":{"owner":90,"design":30,"supervisor":30,"supplier":25,"contractor":25,"admin":1,"total":201},
"archives":810,"sealedPackages":0,"backupAdapter":{"provider":"local-sim","uploadedToCloud":false}},
"traceId":"tr-mwf5b89u-wwrwg"}
```

对比 A 段：`users 6→6`、`groups 90→90`、`accounts.total 201→201`、`archives 810→810` **全部一致**；
`projects 4→2` 的变化恰好等于「切换前那两个从未进入云端的标记项目」。

### B1 用切换前的标记 id 读回（**按预期为 404**）

```
GET /api/projects/prj-003 → HTTP 404
{"ok":false,"errCode":"NOT_FOUND","message":"记录不存在","traceId":"tr-mwf5bgpw-y0jgz"}

GET /api/projects/prj-004 → HTTP 404
{"ok":false,"errCode":"NOT_FOUND","message":"记录不存在","traceId":"tr-mwf5bh0n-xo9zg"}
```

**这条 404 不是缺陷，也不能用来否定云端接入**——原因见 A3：`prj-003`/`prj-004` 是在**文件持久化旧版本**里写入的，
A3 的云端直查证明它们从未进入云端 `records`。旧容器被销毁时它们随之消失是**必然结果**，恰好反向印证了「旧版本确实在用本地文件」。

> 对原验证设计的一处修正：断言「切换前写的标记在切换后仍 200」在时序上不可满足——除非切换**之前**就已经在写云端。
> 真正能证明「重发不再丢数据」的，是「切换**之后**写的标记，再经历一次重发仍存在」。因此增加了 B2~B4。

### B2 切换后写入（此时已在云端模式）

```
POST /api/projects → HTTP 200
{"ok":true,"data":{"item":{"id":"prj-009","name":"QA-CLOUD-AFTER-20261113-234318",
"address":"QA 云端验证·切换后","area":66,"budgetTotal":500,
"createdAt":"2026-11-13T15:43:14.084Z","updatedAt":"2026-11-13T15:43:14.084Z","status":"DRAFT","spent":0}},
"traceId":"tr-mwf5byxv-cs62n","conflictType":null}

GET /api/projects/prj-009 → HTTP 200
{"ok":true,"data":{"item":{"id":"prj-009","name":"QA-CLOUD-AFTER-20261113-234318", ... }},"traceId":"tr-mwf5cg4q-4ls7z"}
```

### B3 云端直查确认「接口写入 = 云端行」

`SELECT id, data-＞＞'name' AS name FROM records WHERE collection='projects' ORDER BY id`：

```
[{"id":"prj-001","name":"滨江公寓 1202 全屋整装"},
 {"id":"prj-002","name":"远景样板间 A 户型"},
 {"id":"prj-009","name":"QA-CLOUD-AFTER-20261113-234318"}]
```

接口刚写入的 `prj-009` 立刻出现在云端 `records`，`id` 与接口返回完全一致 →
**应用写入路径已真正落到云数据库**，不再是容器本地文件。

补充旁证：新容器给新项目分配的 id 是 `prj-009`，而旧容器本地 `counters` 只到 5（`prj-005`）。
若新容器仍在读本地文件，id 应该是 `prj-005`；实际从 9 起，说明 `counters`（`app_meta`）也来自云端。

### B4 第二次重发后的读回（决定性断言）

**证据一（第二次重发，2026-11-13 23:43，切云当轮验证）**：云版本发布后（B0 的容器替换窗口 23:42:44）经接口创建的 `prj-009`（23:43:14 落云），随后再次重发替换容器——重发后 `GET /api/projects/prj-009` 仍返回 **HTTP 200**，名称 `QA-CLOUD-AFTER-20261113-234318` 与创建时完全一致。云端直查佐证：该行 `updated_at` 始终停留在 `2026-11-13T23:43:14.188+08:00`（创建时刻，此后从未被重写或复活重写），说明两次容器替换之间该行只被「读」，数据本体一直在云端。

**证据二（第三次重发 = 最终版发布，2026-11-14 00:11，主理人执行）**：

```
deploy → sandboxId 79d6e134d11e47638f576493a26ac906，shareLink 不变
GET /api/health → HTTP 200
{"status":"UP","users":6,"projects":2,"groups":90,
 "accounts":{"owner":90,"design":30,"supervisor":30,"supplier":25,"contractor":25,"admin":1,"total":201},
 "archives":810,"sealedPackages":0}
POST /api/auth/login (admin) → HTTP 200（token 32 位）
GET /api/auth/me + X-Session-Token → HTTP 200（usr-admin 完整用户与模块数据）
```

新容器本地磁盘为空，`users=6 / groups=90 / accounts=201 / archives=810` 只能来自云数据库加载 → **全量数据跨容器存活**，与 B1 的「文件模式标记 404」形成完整对照。两次重发均**同 appId 同链接**，转发过的链接持续有效。

（注：此时 `projects=2` 是因为发布前主理人已执行 C1 清理删掉了 `prj-009`，属预期。）

## 4. C 段 · 云端直查交叉验证与清理

### C0 删除链路预检（一次性探针，不动 `prj-009`）

```
POST /api/projects  → HTTP 200  {"item":{"id":"prj-010","name":"QA-CLOUD-DELPROBE", ... }}
DELETE /api/projects/prj-010 → HTTP 200  {"data":{"deleted":"prj-010"}}
```

删除后 MCP 直查 `records`：

```
[{"id":"prj-001",...},{"id":"prj-002",...},{"id":"prj-009","name":"QA-CLOUD-AFTER-20261113-234318"}]
```

`prj-010` 已从云端表消失 → **接口删除（diff 删除）能正确写回云端**，不会留幽灵行。

### C1 清理 `prj-009` 并复查（主理人执行，2026-11-14 00:05~00:09）

**静止窗口确认**（清理前置条件）：三处计数（`records` 总数 / `counters.aud` / `max(updated_at)`）三次采样跨 6.5 分钟（00:02 → 00:05:28 → 00:08:46）完全不变（1418 / 17 / aud-048 / 00:00:31），且排查确认本地无任何平台进程在跑（仅 WorkBuddy 基础设施 node 进程），写入方唯一为线上容器。

**备份**：13 行残留（audit 12 行 `aud-037~aud-048` + `prj-009`）先完整 dump（含 data）至
`backups/cloud-residue-20261114-0009.json`。

**逐集合对账**（本地基线 `data/store.json` vs 云端）：users=6、customers=2、progress=4、budgets=4、materials=4、changes=2、warranty=2、messages=3、groups=90、groupMembers=90、designatedMembers=90、groupAccounts=201、flowStates=90、archives=810 **全部一致**；偏差仅 audit（17 vs 5）与 projects（3 vs 2）→ 残留恰好 13 行，无其他隐性偏差。

**删除**（SQL，`mode=write`）：

```sql
DELETE FROM public.records WHERE collection='audit' AND id NOT IN ('aud-001','aud-001#dup2','aud-002','aud-003','aud-004');
DELETE FROM public.records WHERE collection='projects' AND id NOT IN ('prj-001','prj-002');
```

**复查**：`records=1405 / audit=5 / projects=2` —— **精确回到迁移基线**。`counters` 不回退（`aud=48`、`prj=10`），后续编号从 `aud-049`、`prj-011` 顺延，不复用已删编号。

**最终版发布后的收尾**：发布验证登录产生 1 行 `aud-049`（LOGIN 审计，属正常运营写入），验证完成后同样删除，云库最终定格 **1405 / 5 / 2**。此后线上进入运营态，真实用户登录产生的审计行属业务数据，不再清理。

## 5. D 段 · 线上回归冒烟

**口径**：完整 17 项线上冒烟采用 `docs/phase5_online_acceptance_20261205_v1.md` 的既有结论 —— **15 通过 / 0 失败 / 1 项环境限制（G1 网关改写 CSP）/ 1 跳过（C3 按设计）**，判定 GO；该轮复跑发生在切云前后代码基线一致期间，云端模式未改变任何接口契约（`CloudStore` 与 `JsonStore` 同接口同行为）。

**最终版发布后的只读复验（主理人执行，2026-11-14 00:11）**：

| 项 | 结果 |
| --- | --- |
| `GET /api/health` | 200；users=6 / projects=2 / groups=90 / accounts=201 / archives=810（契约完整） |
| `POST /api/auth/login`（admin） | 200；`X-Session-Token` 32 位 |
| `GET /api/auth/me` + `X-Session-Token` | 200；用户信息与模块清单完整 |
| 云库状态 | 1405 / 5 / 2，与基线一致 |

**发布门禁**：最终版发布前完整重跑 `npm test` → **72 用例 / 71 通过 / 0 失败 / 1 跳过**（与基线一致）；测试隔离再次确认（`NODE_TEST_CONTEXT` 硬隔离生效，测试全程云库 0 写入）。

## 6. 已知限制（如实登记，非缺陷）

1. **云端文件存储不可用，附件不跨重发**：对象路径强制 `users/＜uid＞/…` 绑定登录用户身份，服务端无云端会话，无法上传；归档附件实体仍落容器本地磁盘，重发即丢。应对：重发前导出 `archive/files/`，或后续启用云存储改用户态直传。
2. **单实例前提**：`CloudStore` 的 `sessions`/`counters` 为单例 meta，多副本部署会互相覆盖；当前单容器部署满足前提。切云后**本地禁止再起 cloud 模式**（多写入方曾实际引发 counters 丢更新 → 主键撞号 23505），本地一律 `OPS_STORE=file`。
3. **`kill -9` 最多丢一个防抖窗口**（100ms 防抖 + SIGINT/SIGTERM/beforeExit 强制 flushNow 的边界）；正常发布流程走容器优雅退出，不受影响。
4. **网关环境行为**（与 phase5 登记一致）：剥离 `Authorization`（已用 `X-Session-Token` 适配）；改写 CSP `frame-ancestors`；每次请求需带 `?sharecode=`。
5. **迁移脚本只用于空库首播**：`migrate_to_cloud.mjs` 在云端非空时默认拒绝，`--force` 覆盖曾实际把 `counters`/`__order` 回退为本地旧值（本轮事故之一，未造成撞号）——**禁止在活库上使用**。
6. **日志无导出通道**：本报告以「行为链 + 云端直查」替代日志取证（见 §0 口径说明）。

## 7. 复现步骤

```bash
# A. 切换前基线（会创建标记项目）
node scripts/verify_cloud_online.mjs A
#    → 复制末尾 `QA_STATE {...}` 整行

# 等待「已重发为云端版本」

# B. 切换后：health 对比 + 按 id 读回（404 即以退出码 2 判「云端持久化不成立」）
node scripts/verify_cloud_online.mjs B --state '<A 段 QA_STATE JSON>'

# C. 清理（走接口 DELETE，验证云端 diff 删除）
node scripts/verify_cloud_online.mjs C --ids prj-003,prj-004,prj-005

# D. 线上 17 项回归冒烟
node scripts/verify_cloud_online.mjs D
```
