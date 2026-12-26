# 项目长期记忆

> 过程细节见 `.workbuddy/memory/YYYY-MM-DD.md`。本文件只放**跨会话必须记住**的约定、事实与陷阱。
> 精简史：2026-12-12 → 2026-12-14 → 2026-12-25（29344 → 16.7KB）：欠账压成 5 行、删 GitHub 已闭环节、行尾节去冗。
> **本文件有注入上限（约 16.7KB 即会被截断）**，新增前先想能否替换而非追加。

---

## 〇、协作铁律：改动直接提交

**「以后有改动直接提交，不用等」（2026-12-13 用户明确要求）** —— 完成改动即 `git commit`。

| 情况 | 做法 |
|---|---|
| 常规改动（代码、文档、记忆） | **直接提交**，不必问 |
| 破坏性操作（`reset --hard`、`push -f`、删分支、改已推送历史） | **仍须先问** |
| 提交信息 | 写清改了什么、为什么，不留 `update`/`fix` 空话 |

只读操作不受限。⚠ 教训：2026-12-12 一次连提三条（`5efa43f`/`ed1c995`/`6670ffe`）后才被叫停。
**问题不在「提交」，在「一次提太多、没有说清」。**

**每步操作先出执行报告，确认后再写库（2026-12-26 用户要求）**：任何写操作（git commit/push、`output/post_push/*.json` 入库、`data/store.json`/CloudStore/4174 云端数据、停链）之前，必须先输出**完整执行报告**（要做什么 / 改哪些文件或提交 / 预期输出 / 风险），**经用户确认「可以」后才执行**；**未经确认不得自动停止当前链条或流程**；如确需停止，必须在报告中写明**原因**并**等待后续指令**。范围：入库与云端数据都算「写库」；粒度：批次先出整体执行报告，涉及写库/停链逐条确认。

**提交规范**：Conventional Commits，`type(scope): 中文描述`，首行 ≤72 字符。

**「以后每次改动都先跑一遍 `verify:injection`」（2026-12-25 用户明确要求）** —— 改动（含文档）提交/推送前先跑 `npm run verify:injection`（T4/T5 宿主注入接入后验证，S1–S7；期望 exit 0、全 PASS）。
- 用途：确认注入未被打断（注入进槽 + 异步声明 + 端点真 await + rejected 不崩 + 回滚 + 「注入 async 却忘声明」陷阱）。
- 若涉及注入/异步通道改动：改完必须重跑；`--quick` 只跑 S1–S2，**不算数**（验收级须完整模式）。
- 相关：`scripts/verify_injection_20261224.mjs`、`docs/T4T5宿主注入_接入验收步骤_20261225_v1.md`
- **已做成 pre-push 门禁（2026-12-25 用户要求「加吧，门禁加进 pre-push-check.sh」）**：`scripts/hooks/pre-push-check.sh` 第 8 组 injection，跑完整模式 `node scripts/verify_injection_20261224.mjs`，非 0 → exit 1 拦 push；与其他 7 组是两个独立 `node` 进程（`CODE` / `INJ_CODE` 分别判）。单独开关 `SKIP_INJECTION_CHECK=1` 只跳本组；`SKIP_POST_PUSH_CHECK=1` 整体跳过。默认闸口仍保留手动 `verify:injection` 要求，两者不互替。

---

## 一、数据基准与依赖

**服务是 cloud 模式**（`config/cloud.json`），权威数据在云端，**不是** `data/store.json`。

| 项 | 值 |
|---|---|
| `groups` | 30（PG-001~PG-030） |
| `groupAccounts` | 107 |
| `archives` | 274 |
| `users` | 6 |
| `sealedPackages` | 0 |

`data/store.json` 是 527 行种子态，与云端差约 1390 行，98% 是 `audit`/`sessions` 运行时痕迹，
业务差异仅 13 行 → 切回 file 模式会「看不到」这 13 行（不是损坏）。
对比工具 `scripts/diff_cloud_vs_local_20261207.mjs`。历史文档里的「90 组 / 201 账号 / 810 档案」**全部过时**。

**依赖**：唯一依赖 `@tencent-ai/workbuddy-cloud-sdk`，**锁 `0.1.4`（正式版）**。
不用 `^0.1.4` range；不升 `dev`（`latest`=正式，`dev`=每日构建）；
**判断版本第一步必须 `npm view <pkg> dist-tags`**，不得凭 package.json / 记忆推断。
`npm run check:deps[:offline]`，退出码 `0`健康 / `1`需处理 / `2`没跑起来。`time.created` 是首次发布时间。

---

## 二、服务运维

```bash
npm run serve          # 启动器，detached spawn，12 项预检
npm run serve:status   # 判定「进程/端口/PID 文件三者一致」
npm run serve:stop     # 只停 logs/service.pid 记录的进程
npm run serve:check    # 只预检，零副作用
npm run smoke:serve    # 冒烟 9 项
```

`detached: true` + `stdio: ['ignore',fd,fd]` + `child.unref()` **三件齐备**才是真脱离。
不要用 Bash 的 `(node ... &)`；代理变量四个全清再启动。

**启动机制已统一（2026-12-11）**：手工启动与开机自启共用 `scripts/start_service.mjs`，
PID 统一 `logs/service.pid`。计划任务 `Backend-HTTP-Autostart-Ensure` → `start-backend-via-launcher.ps1` → 同一启动器。
⚠ `register-backend-autostart-task.ps1` 默认 `$TargetScript` 曾指向旧脚本，重跑会把机制改回旧的（已修）。

**端到端验证**：`serve:stop` → `Start-ScheduledTask` → 等 25s 看日志 `RESULT=PASS` →
`serve:status` 三者一致 → `ls logs/*.pid` **只能有 `service.pid`**。`logs/pg-autostart-task.log` 属 PostgreSQL 任务，不要清。

**改云端数据后必须重启服务**才生效（曾因此误判「修复失败」）。

**账号**：`admin` 与业务账号的口令均不在此记录，统一取 `shared/seed.js` 第 147、148 行的两个常量（业务账号常量、管理员常量）；如需核对请直接读该文件，勿把口令抄进文档。

---

## 三、权限体系：三套矩阵 + 一条开关

| 组件 | 位置 | 角色数 | 作用端点 |
|---|---|---|---|
| `MATRIX`（旧资源矩阵） | `auth.js:23` | 5 | `RESOURCES` 通用 CRUD（`engine.js:5329` 起） |
| `ARCHIVE_MATRIX`（档案 81 格） | `auth.js:236` | 9 | 所有档案类端点（`authorizeV2` 第 ⑦ 步） |
| `WINDOW_MATRIX`（窗口 40 格） | `window_acl.js:73` | 8 | 3 窗口 + 2 资源（第 ⑧ 步，需 `spec.window`） |

旧 `MATRIX` 与 `WINDOW_MATRIX` **不叠加**（无交集）。真正叠加在 `authorizeV2` 内：**`canWindow` ∧ `canArchive`**。

**`policyFlags.windowAcl`**：代码默认 `false`（`engine.js:757`），改 `true` 会让 6 个测试变红
（它们锁定「监理/设计可读材料清单」这类启用后被收紧的行为）。**决定：默认值不动，只改云端值。** 云端当前 `true`。
启停 `node scripts/enable_window_acl_20261207.mjs [--apply|--disable]`。

窗口矩阵现状 `w=20 / r=12 / null=8`，与屏 46 设计稿 0 格不一致；启用后实际新增 403 仅 3 处
（设计师/监理员/劳务施工 失去 `/api/materials`）。

设计稿在 `temp_20261201_01/index.html`，**已纳入独立 git 仓库**
（`C:/Users/Administrator/Documents/Trae-CN/temp_20261201_01`，只跟踪 index.html + styles.css，LF）。

### 3.1 接入窗口准入的端点（15 个）

`949be14`（8 主）+ `624b424`（6 子路径 + 1 签署回传）。

- **按路径固定列**（`windowOf`）：materials→`mat_budget`、progress/archive.daily/flow.plans→`build_log`、flow.quotes→`eng_budget`
- **按 type 动态**（`windowForArchiveType`）：`/api/archives`、`/api/flow/contracts`、`/api/v2/contracts/{id}/*`
- **子路径端点**：

```
POST /api/archives/{id}/files          挂附件
POST /api/archives/{id}/archive        归档
GET|DELETE /api/archives/{id}          单条读/删
GET  /api/v2/contracts/{id}/readonly   ← 是 /api/v2/ 不是 /api/flow/
POST /api/v2/contracts/{id}/signature  ← 三个 action 共用正则，hit[2] 分流
POST /api/v2/contracts/{id}/unlock
POST /api/flow/contracts/{id}/(sign|return)
```

**新增端点必查**：传了 `type` 就必须配对传 `window`，否则档案层先拦、窗口层跳过，errCode 会因角色不同而不一致。

### 3.2 错误码语义

| errCode | 含义 | 排查方向 |
|---|---|---|
| `PERMISSION_DENIED` | **档案层**无权限 | `ARCHIVE_MATRIX` |
| `WINDOW_ACCESS_DENIED` | **窗口层**进不了 | `WINDOW_MATRIX` |
| `ADMIN_ONLY` | **职责限制**，设计如此 | 不是权限问题 |
| `SCOPE_REQUIRED` | 缺 `projectId` | 调用方漏传 |

`DELETE /api/archives/{id}` 是 `ADMIN_ONLY`（EP-41），前置使窗口层在该分支不可达 ——
`windowAction` 必须保持三元 `method==='GET'?'r':'w'`，不可简化为常量。

---

## 四、菜单级准入（48 屏 × 角色）

| 文件 | 作用 |
|---|---|
| `shared/screen_acl.js` | 48 屏准入表 + `canEnterScreen` / `screensOf` |
| `GET /api/v2/meta/my-screens` | 按当前角色下发可进屏列表 |
| `public/v2/skeleton.js` | 按白名单过滤 jump 下拉、跳过无权屏前进/后退 |

**准入表放服务端**：按 `WINDOW_MATRIX` 推导，前端各存一份必然漂移。**只返回自己角色的**。

### 三条设计原则（均踩过坑）

① **工作台不能用窗口宽判**。屏 10/23/24/25/26 初版写 `window:xxx` 过宽（屏 10 八个角色全进）。
工作台 = 该角色操作首页，不是数据窗口，必须显式白名单。
② **角色合法性先于 grant 判定**（`{all:true}` 曾放行任意字符串）。
③ **菜单不得比后端更严**。屏 46 设计稿标「平台治理」，但 `GET /api/v2/meta/permission-matrix`
无任何 `authorizeV2`（`engine.js:4150`）→ 选全员可进。若确需仅管理员，**应改后端而不是只改菜单**。

**分布**：业主 32 / 项管 27 / 供应商 17 / 设计师 17 / 劳务施工 13 / 监理员 12 / AI预算员 19 / AI资料员 20 / 管理员 48。

`CONFLICTS` 记 11 条与设计稿差异的裁决（屏 36/39 依 Spec_B §六 加 PM、屏 26 靠菜单排掉供应商、屏 23 由 `window:drawings` 改为 `roles:[DESIGN]`）。

**`go()` 不做准入校验** —— 手改 hash 仍渲染（后端 403）。**故意如此：前端拦不住，也不该冒充安全边界。**

---

## 五、档案软删除与回收站

**单一读取入口**：新增任何读档案的代码一律走 `this.activeArchives()`（filter `!x.deletedAt`），不要直接 filter `d.archives`。

**三个坑**：
① **不要建在 `idx` 上** —— 有路径 `new OpsEngine` 后立刻查询，尚未 `buildRuntimeIndex`，`idx` 上 `undefined` → 查空。每次按需计算。
② **路由顺序** —— `GET /api/archives/trash` 必须早于 `^/api/archives/([\w-]+)$`，否则 `trash` 被当 id。
③ **附件判定故意不加 `deletedAt`**（`engine.js:1019/1052`）—— 已删档案的附件仍需正确归属。

| 端点 | 用途 |
|---|---|
| `GET /api/archives/trash?projectId=` | 回收站（按删除时间倒序） |
| `POST /api/archives/{id}/restore` | 恢复（ADMIN_ONLY，否则「能恢复不能删」不对称） |

| 场景 | 行为 |
|---|---|
| 读已删档案 | **404**（对调用方「不存在」，不是 403） |
| 删后重建同名 | **成功**（已删的不占唯一性） |
| 恢复未删档案 | **409 `NOT_DELETED`** |
| 恢复超保留期 | **410 `RETENTION_EXPIRED`** |
| health 统计 | `archives` 只算活跃，另有 `trashArchives` |

**保留期 90 天三处判定必须同口径**（`ARCHIVE_TRASH_RETENTION_DAYS`，`engine.js:78`，可环境变量覆盖）：
① `purgeExpiredArchives` 否则集合只增不减；② `GET /trash` 过滤超期，否则「已过期却还能看见」；
③ `restore` 超期返 410，否则「列表看不到、却能靠 id 恢复」。②③ 实时计算，不依赖①是否执行。

**清理时两件级联**：删 `attachments` 里 `refType='archives'` 的关联（否则孤儿）+ 写 `ARCHIVE_PURGE` 审计（含条数与全部 id，是唯一追查依据）。

**触发**（无常驻定时器）：启动时清理（`server/index.js` 的 `start()`，`listen` 之前，失败不阻止启动）
+ `purge_archive_trash_20261207.mjs`（默认 dry-run）。**服务在跑时有覆盖风险，优先停服执行**。
**诚实边界**：长期不重启则过期记录占空间，但**不会重新变成可见档案**。

---

## 六、测试方法论

**① 权限测试要能区分「代码写没写」**。窗口层与档案层可能完全一致（分歧组合 0），
「有权 200 / 无权 403」无法区分端点是否传了 `window` → **篡改矩阵法**：临时把某格设 `null`
制造分歧，断言 `WINDOW_ACCESS_DENIED`。参考 `tests/test_window_acl_subpaths_v2.mjs`。

**② 写完测试必须反向验证**：临时破坏被测代码，确认测试真的会红。两次返工都因没做这步。

**③ 提交前必跑**：`npm run selftest`（`scripts/run_all_selftests_20261211.mjs`，退出码 `0`全过 / `1`有 FAIL / `2`脚本自身跑不起来）。
`verify_all` 第 24 项两级判定：自检失败→FAIL 阻断；仅覆盖率缺口→KNOWN 不阻断。
命名约定：新写用 `cmd:selftest`，兼容 `cmd:self` / `selftest:cmd`。覆盖率 **11/11（100%）**，117 夹具 / 628 断言。
公共沙箱 `tests/helpers/sandbox_checker.mjs`、`tests/helpers/route_sandbox.mjs`。
**带 `g` 的正则，所有 exec 调用点必须用同一字符串**（曾只改首处漏循环内那处 → 假 FAIL）。

**写自检脚本两个坑**：
- `runOne()` 里 `args[0]` 会拿到 `'node'` → 必须 `const [cmd, ...rest] = item.args; rest[0]`
- Windows 下 `/tmp/` 是 Git Bash 虚拟路径，Node 看不到 → 桩文件放项目内 `output/`

**全量测试**：`npm test` = `node --test --test-concurrency=1 "tests/*.test.mjs" "tests/test_*.mjs"`，
**无 timeout 包装**，正常 **约 4 分 34 秒 / 1041 项**。两个 glob 分别展开，3 个 `*.test.mjs`（app/perf_v2/ui）排最前，
`test_online_smoke` 实际第 42 位 —— **用 `readdirSync().sort()` 推顺序是错的，据此二分无意义**。

---

## 七、判据陷阱：工具没报错 ≠ 结论成立

**规则**：任何「查不到 / 输出为空 / 看起来卡住 → 判定某状态」的推理，必须先确认判据覆盖目标。前置动作是**列全量再筛**。

### 实例清单

| 现象 | 真相 |
|---|---|
| `Get-ScheduledTask "*pg*"` 返回空 → 「任务不存在」 | 实名 `PostgreSQL17-Autostart-Ensure`，`pg` 不在末尾；任务一直 Ready |
| `git diff --name-only` 中文路径全失配 | 缺 `-c core.quotepath=false` |
| `git status` 干净 / 显示 M | 都是假信号，**判断是否真变看 blob hash** |
| 端口检测报「空闲」 | 只 bind `127.0.0.1` 而服务 bind `0.0.0.0` → 假成功 |
| `ls -1` 说「备份少 2 个」 | 不显示 `.` 开头文件 |
| 33/36 文件都「挂死」在 118s | 是**我自己 `timeout` 命令**的截断，不是死锁，见下 |
| U 盘「未检测到」 | `Win32_LogicalDisk DriveType==2` 不可靠（本机四盘全报 `Network`）。**正确判据**：`Get-Disk | Where BusType -eq 'USB'` 找物理盘 → `Get-Partition` 取盘符。`F:` 是 SSK SHE088 移动硬盘分区 |

**补录报告范围取错（2026-12-25）**：多提交推送后用 `--base <上次补录提交> --after <S>` 生成报告，range 会横跨前面提交（本次多带出 `c1c1bf5` 改的 `docs/5条未决…md`），`verify_ci_backfill` ③ 报 `报告 files 与 S 实际改动一致` FAIL。**规则：`--base` 取被补录提交的父（`<S>^`，或直接不带参数走默认 `HEAD~1..HEAD`），不要用上一个 `ci:` 补录提交当 base**；报告 `files` 必须与 `git show --name-status <S>` 完全一致。**本次补录提交**：`0e8489b`（入库 `2da8f2b` 的报告，修正 `files` 为 7 个后 amend + `--force-with-lease`，原 `0b14561` 作废）→ `6f02822`（入库 `5a6aba4` 的教训补记报告）。

**CI 报告循环默认续链，`--no-check` 停链 + 自指保护（2026-12-26）**：`ci_report_loop` 默认行为为「入库 + 推送 → **自动生成下一份** `ci-<新HEAD>.json`」（`CHECK = !ARGS.includes('--no-check')`）；要入库即停链时加 `--no-check`。**自指保护（2026-12-26 方向 1）**：若本轮入库提交的改动**只有** `output/post_push/ci-*.json`（只是入库上一份 ci 报告、非业务改动），脚本跳过生成下一份并打印「检测到本轮仅入库 ci 报告（自指轮）…链条自动停止」；正常业务提交仍续链。**规则：直接 `node scripts/ci_report_loop.mjs` 会续链（工作区留一份 `?? ci-<新HEAD>.json`），但纯自指轮会自动停；最后一轮也可加 `--no-check` 收尾（待入库 0 份、工作区干净）**。**重启三步**：`ci_post_push_check.mjs` 生成报告 → `ci_report_loop.mjs` 入库（要停链加 `--no-check`）→ `verify_ci_backfill.mjs --commit <入库提交>` 核对（六步全 ✓）。详见 `docs/操作手册_CI报告循环重启_20261226_v1.md`、`docs/报告链默认流程说明_20261223_v1.md`。**示例**：`c314eef` → 报告 `ci-c314eef.json` → 入库 `b017f5c` → 待入库（无）。

**把外部超时当成程序挂死（2026-12-14 重要事故）**：为「`test_online_smoke` 挂死」做了 40+ 次二分，全错。
三个判据错误：① 不同规模都整齐停在**同一时间点** = 超时上限特征，真死锁耗时会参差 —— **先怀疑超时，再怀疑死锁**；
② 「CPU 停滞 2.1s」可能是**子进程**的累计 CPU，不是 runner 的；③ 文件顺序推错（见 §六），二分从根上不成立。
**规则：疑似挂死，第一步是给足时间跑一次，不是立刻二分。**
佐证：`tests/test_misc_v2.mjs:291` 的「413 后 keep-alive 须先断开」注释是正确建议，但**不是本次原因**（探测日志 `before close` 紧跟 `closed`）。**写了注释也不等于成立。**

---

## 八、脚本清单（`scripts/`）

| 脚本 | 用途 | 安全 |
|---|---|---|
| `start_service.mjs` | 启动器（12 项预检 + 失败归因 + detached） | 写 `logs/service.pid`；`--preflight` 零副作用 |
| `service_status.mjs` | 判定「进程/端口/PID 三者一致」 | 只读 |
| `stop_service.mjs` | 按 PID 文件停止 | 不做全端口扫杀 |
| `lib/service_pid.mjs` | **service.pid 唯一读取入口** | **纯只读，禁止加写操作**。4 调用方：observe/status/heartbeat/stop |
| `smoke_service_preflight.mjs` | 启动器冒烟 9 项 | 零副作用 |
| `diff_cloud_vs_local_20261207.mjs` | 云端 vs 本地逐集合差异 | 只读 |
| `enable_window_acl_20261207.mjs` | 启停 `windowAcl` | 默认 dry-run |
| `purge_archive_trash_20261207.mjs` | 清除超期已删档案 | 默认 dry-run；服务在跑有覆盖风险 |
| `fix_cloud_project_ids_20261207.mjs` | 补清 `projectIds` 悬空引用 | 默认 dry-run |
| `cleanup_test_groups_20261205.mjs` | 删测试组 | 默认 dry-run，目标不存在主动中止 |
| `push_to_github.mjs` | 推送到 GitHub（`--repo/--branch/--retries/--timeout/--dry-run/--ask/--force`） | 读 `GH_PUSH_TOKEN`/`GITHUB_TOKEN`，退出码 0/1/2/3 |

**动云端数据的姿势**：`CloudStore` 直连 + `flush()` + 新建连接复核。
**不要用 `/api/admin/import`** —— 走 `store.replace()` 全量重写，实测 412KB 会静默杀进程。

---

## 九、脚本副作用检查（M-2，verify_all 第 23 项）

`npm run check:sideeffect`（定稿 md5 `225b1753`）+ `npm run check:sideeffect:selftest`。
当前：脚本 103 / 有副作用 15 / 合规 15 / 缺失 0（2026-12-25）。

### 判据要点（改之前必读文件头 ⑧⑨ 节）

- 写请求认**任何写动词字面量**，不只 `method:`（项目大量用 `api('POST', …)`）
- 强隔离标记只在**去注释 + 去字符串**的源码上匹配（否则一句日志文案就能买到豁免）
- `liveHits` 并入 evidence —— CDP/登录 URL 顶掉业务写时会**列出来**，不静默 clean
- ③ 目标范围用**分句否定**（只切中文标点），不是整行否定
- ② 不认元词（`还原命令`/`重置`/`--apply`），只认具体还原动作

### 明确不做的事（别去"修"）

- **同行 host 排除已整段撤掉**（回退过一次把 d/e 打回）。同行任何 host 都能当挡箭牌，能静默放行真写 4174 的脚本
- 已知缺口 5 条记档不修：`Number('4174')`、`4_174`/`0x104e`/`4000+174`、URL 与调用相距 >6 行、
  `writeFileSync('output/store.json')` 误报、`appendFileSync` 漏判
- **判据已停止收敛** —— 继续追的代价是把已堵的 11 条改坏

**回退护栏在 CI（`8f864b0`）**：QA 48 条 fixture 已并入，现 49 条探针。检查器 md5 从 `bbe08566` 变 `225b1753`，
但实跑 **48 条期望全吻合**。**md5 变了不等于行为变了**，要不要翻期望必须实跑比对。

两个运维事实：① 新脚本有副作用不写 ①②③ → 体检红，是设计意图不是故障；② 扫实时 `scripts/`，排查「偶发不一致」先看文件有没有动。

---

## 十、文档三件套与转换陷阱

所有 `docs/*.md` 都要配 `.docx` + `.pdf`，`verify_all` 检查齐全性、时效性、内容一致性。

```bash
python3 scripts/md2docx_batch.py docs/xxx.md                # 生成 docx（门禁 + 内容校验）
python3 scripts/md2pdf.py docs/xxx.md docs/xxx.pdf "标题"    # 必须三个参数，漏传 IndexError
```

Python 必须用真解释器 `C:/Users/Administrator/.workbuddy/binaries/python/versions/3.13.12/python.exe`
（`node scripts/xxx.py` 会报 `ERR_UNKNOWN_FILE_EXTENSION`）。

**转换丢内容两个根因**：
1. **`<br>` 被当 HTML 标签剥掉** → 表格内换行改用全角 `｜`
2. **尖括号占位符**（`<对应 cmd>`）被当标签剥掉。体检只报 `缺失 N` 时先查这个。
   - ⚠ **真正生效的是 `RE_ANY_TAG`，`ANGLE_HINT` 已是孤儿常量**
   - 最稳写法：**占位符一律包反引号**（`` `<对应 cmd>` ``）
   - `RE_ANY_TAG` ASCII 分支不收空格（否则 `<div class="x">` 绕过白名单），汉字分支允许空格

**时效性检查**（`verify_all:547`）只比 mtime，改文件刷新 mtime 会打翻。
正确策略：**`mtime = min(git 最后提交时间, 交付件 mtime)`**（用 `max()` 会造出新偏差）。

---

## 十一、体检体系

**24 项，失败 0，已知待办 1**。

```bash
npm run verify        # 全量（含测试）
npm run verify:quick  # 跳过测试
npm run verify:last   # 查最近一次留档
npm run selftest      # 反向验证统一入口
```

结果留档 `output/verify/`（`verify-<ts>.json/.txt` + `latest.json`，上限 30 份，`latest.json` 不删）。
**为什么留档**：终端输出关窗即失，出问题无法证明当时基线。工作区干净时「三件套内容一致性」显示 `-`，属正常。

---

## 十二、行尾（EOL）约定

**约定：文本文件检出时用 CRLF，`.gitattributes` 自身与 Linux 可执行脚本保持 LF。**
共 37 条：20 crlf / 3 lf / 12 binary / 2 linguist。

- **3 条 `eol=lf` 例外**（**必须放在所有 crlf 规则之后**，后者覆盖前者）：
  `dist/check-remotes`、`scripts/ci_check_eol.sh`、`.gitattributes`
- **12 条 `binary`**：docx pdf xlsx xls png jpg jpeg gif ico zip genie exe

### 关键事实

1. **`eol` 只影响检出落盘，不改仓库 blob（永远 LF）**。461 文件转 CRLF 后 `git add -A` 只暂存 1 个文件，**不是漏提交**。
2. **shebang + CRLF 陷阱**：`#!/bin/sh\r` 在原生 Linux 报 `bad interpreter`，
   但 **Git Bash(MSYS) 有容错，本机测不出来** —— 唯一未实测的风险点。
3. **`git ls-files --eol` 前两列带 `i/` `w/` 前缀**，解析必须剥掉，否则全量误报。
4. **`.gitattributes` 必须给自己开 eol=lf 例外**，否则在 `autocrlf=true` 机器上被转 CRLF。
5. **`git clone /本地路径` 不走属性过滤器**，本地验证必须 `git clone "file:///绝对路径"`。
6. **git 不替新写入的文件补 CRLF，只转检出**（`core.autocrlf=true` 已系统级开启，仅做检出/提交归一化）。
   ⇒ **工作区行尾由写入方决定**。

### 写入侧铁律（2026-12-14 立规）

**新增/整篇改写文本文件后，提交前必须确认工作区是 CRLF**（Write 工具产出 LF；`git add --renormalize` 后无法通过提交纠正，只能写入时写对）。

一键规范：读入 → `.replace(b'\r\n',b'\n').replace(b'\r',b'\n')` → 写回 `.replace(b'\n',b'\r\n')`（先归一为 LF 再转 CRLF，避免 `\r\r\n`）。
判定 `git -c core.quotepath=false ls-files --eol <文件>` 看第 2 列 **w/crlf**（`attr/` 只是声明不算数）；收尾必跑 `npm run check:eol`。

**配套**：`scripts/check_eol_convention.mjs`（只读，`--json/--list/--strict`）、`scripts/ci_check_eol.sh`、
`.github/workflows/eol.yml`（**刻意不加 paths 过滤**）。`npm run check:eol[:strict|:json]`。当前 `w/crlf 470 / w/lf 3 / 0 mixed`。

**行尾敏感源码**（17 文件 24 处，`dfc23bd`）：一批检查器 `readFileSync` 后按 `/,\n/`、`split('\n')` 验证形状，CRLF 必失配。
**修法：读入点统一 `.replace(/\r\n/g, '\n')`**，不要逐个改正则。新增同类检查器必须照此处理。

---

## 十三、Git 与工具环境陷阱

- **PowerShell 5.1 中文编码**：UTF-8 **无 BOM** 会被按 GBK 解析 → 乱码 + 假语法错误。
  含中文的 `.ps1` **必须先加 UTF-8 BOM，再检查语法**，顺序不能反。
- **从 Bash 调 `powershell.exe` 被安全规则拦截**；应用 PowerShell 工具。
- **`wsl.exe` 被双重拦截**（Program Blacklist + command safety deny），不得重试或规避。
- **代理**：`http_proxy=http://127.0.0.1:1663` 转发 GitHub 报 `CONNECT tunnel failed 502`；绕过代理直连正常。
- **`git status` 假脏**：索引 stat 缓存陈旧 + 沙箱 `dev/ino` 为 0 → 用 `git update-index --add --remove -- <file>`。
- **`git add --renormalize --dry-run` 不能用于统计**（列出全部已跟踪文件）。
- **`git log --pretty=format:%h` 不能放进 Bash 的 `node -e` 字符串**（`%` 被吃）→ 用 `execFileSync` + arg 数组。
- **Windows 进程树**：`shell:true` 时 `child.pid` 是 `cmd.exe` 壳（`threads=1`、`cpu≈0`），
  杀树要 `taskkill /T /F`，且必须**先杀树再抛错**，否则孙进程变孤儿。

---

## 十四、配置项模式：`policyFlags`（只增不覆盖）

**约定**：新增可配置业务阈值一律挂 `store.data.policyFlags.<name>`，**不覆盖、不迁移历史数据**；
读取侧给默认值，写入侧只做合法性校验（不写默认值，保持「未配置」可区分）。

**范例 `amberWindowDays`**（临期预警窗口天数，默认 7）：

| 层 | 位置 | 行为 |
|---|---|---|
| 常量 | `engine.js:782` | `AMBER_WINDOW_DAYS_DEFAULT = 7` |
| 写入校验 | `engine.js:1038-1043`（`rebuildV2`） | `!Number.isFinite(v) \|\| v < 0` → **throw**；不写默认值 |
| 读取 | `engine.js:796` `amberWindowDaysOf(engine)` | 非法/缺失 → 回落默认，**不抛** |
| 注入 | `engine.js:2212/2213/3793/3843` | 作为 `amberWindowDays` 参数 / `opts` 传入 |
| 传递 | `ai_doc_workflow.js:251/343` → `:278/:374` | 透传给 `trafficLightOf` |
| 消费 | `engine.js:~843` | `left <= amberDays`（`left = daysBetween(today, end)`） |

**为什么读、判分离**：`trafficLightOf` 保持纯函数（不读 `this`、不读模块状态），配置通过 `opts` 注入 → 可独立单测。
**0 表示关闭预警**（`left <= 0` 只在当天命中），是合法值，不是「未配置」。

---

## 十五、已知欠账（只列仍未闭环）

| # | 项 | 状态 |
|---|---|---|
| 5 | 回收站清理依赖重启 | ⚠ 无常驻定时器，需外部调脚本补跑 |
| 6 | 回收站无「永久删除」与「批量恢复」按钮 | ⚠ 需产品确认 |
| 17 | `PUT /archives/{id}`、`POST sign`、`POST signature` 缺**判别性**断言 | ⚠ 现只有「有权/无权」二分，无法区分端点是否真传了 `window` |
| 19 | 非 Windows 实测未做 | ⚠ `wsl.exe` 双重拦截、docker/podman 未装 |
| 20 | `docs/GitHub推送排查记录_20261212.docx` 有未提交改动 | ⚠ 双方约定不动 |

> 其余 15 条（1–4、7–16、18）已 ✅ 闭环，细节见 git 历史与当日日志，不再占篇幅。
> 教训摘要：`check_same_defs` 的 12 组比对已退化为恒真（`b876532`）——要恢复降级能力不要重抄常量，应启动即失败。

---

## 十六、WPS 迁移兼容检查（2026-12-25 全部完成）

**背景**：219 份 docx 要迁到 WPS，先做兼容检查与清理。

- **检查器**：`scripts/check_wps_compat_20261225.mjs`（只读、零依赖，8 项 C1–C8：文件完整性 / A4 / 页边距 / 字体 / 表格固定列宽 / TOC+PAGE+NUMPAGES+书签 / Heading 样式 / 图片）。用法：全量无参、--list、--json、或传文件；退出码 0 通过 / 1 FAIL / 2 环境。
- **结果**：219 PASS / 0 WARN / 0 FAIL（初检 3 PASS / 216 WARN）。
- **关键做法**：md_to_docx_simple_20261222.py 重生成（A4 + 17mm + 浅灰表头 + 按内容列宽 + 目录页 TOC 域 + 页脚 PAGE/NUMPAGES + Heading 1/2/3）；C5 判据放宽为「tblLayout=fixed 也算固定列宽」（原只认 tblGrid 非均分，2 列表格内容等宽被误报）；两个无 md 的测试 docx（_angtest/_at）直接改 XML 加 Heading 1。
- **报告**：docs/WPS迁移兼容检查报告_20261225_v1.*、docs/WPS迁移兼容检查_复跑命令与提交链_20261225_v1.*（三件套）。
- **提交链**：71a5e82（脚本）→ a4cb1a9（试转3）→ 299c107（批量210）→ ce867c9（C5 放宽）→ 61b2dd2（P3-14）→ 69ef341（测试docx）→ 959a159（报告）→ 341fd1e（复跑命令与提交链）；每步都有 ci: 补录。
