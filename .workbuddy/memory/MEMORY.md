# 项目长期记忆

> 过程细节见 `.workbuddy/memory/YYYY-MM-DD.md`。本文件只放**跨会话必须记住**的约定、事实与陷阱。
> 精简史：2026-12-12 → 2026-12-14 → 2026-12-25 → 2026-12-26（29846 → 15673 B，二次压：三/四/五/六/七/八/九/十/十二/十三/十四/十五/十六 各压到要点，删冗余过程）。
> **本文件有注入上限（约 16.7KB 即会被截断）**，新增前先想能否替换而非追加。

---

## 〇、协作铁律

- **改动即提交**（2026-12-13）：常规改动直接 `git commit`；破坏性操作（`reset --hard`、`push -f`、删分支、改已推送历史）**须先问**；提交信息写清改了什么/为什么。⚠ 一次连提三条被叫停过：问题在「一次提太多没说清」。
- **每步写操作先出执行报告、经用户确认「可以」再执行**（2026-12-26）：范围=git commit/push、`output/post_push/*.json` 入库、`store.json`/CloudStore/4174 云端数据、停链；报告含要做什么/改哪些文件或提交/预期输出/风险；**未经确认不得擅自停链**，确需停止须写明原因并等后续指令；批次先出整体报告，写库/停链逐条确认。
- **提交规范**：Conventional Commits，`type(scope): 中文描述`，首行 ≤72 字符。
- **每次改动先跑 `verify:injection`**（2026-12-25）：`npm run verify:injection`（S1–S7，exit 0 全 PASS）；`--quick` 只跑 S1–S2 不算数；已做成 pre-push 第 8 组（`scripts/hooks/pre-push-check.sh`，非 0 拦 push；`SKIP_INJECTION_CHECK=1` 跳本组）。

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
npm run serve / serve:status / serve:stop / serve:check / smoke:serve
```
`detached: true` + `stdio: ['ignore',fd,fd]` + `child.unref()` 三件齐备才是真脱离（不要 Bash `(node ... &)`；清代理变量再启动）。
**启动机制已统一**：手工与自启共用 `scripts/start_service.mjs`，PID 统一 `logs/service.pid`；自启任务 `Backend-HTTP-Autostart-Ensure`。⚠ 重跑 `register-backend-autostart-task.ps1` 曾把机制改回旧的。
**端到端验证**：`serve:stop` → `Start-ScheduledTask` → 等 25s 看 `RESULT=PASS` → `serve:status` 三者一致 → `logs/*.pid` 只能有 `service.pid`。
**改云端数据后必须重启服务**才生效。**账号**：口令不记录，见 `shared/seed.js` 第 147/148 行。

---

## 三、权限体系：三套矩阵 + 一条开关

`MATRIX`（auth.js:23，5 角色，旧资源 CRUD）/ `ARCHIVE_MATRIX`（auth.js:236，档案 81 格，9 角色，authorizeV2 第 ⑦ 步）/ `WINDOW_MATRIX`（window_acl.js:73，窗口 40 格，8 角色，第 ⑧ 步，需 `spec.window`）。
旧 MATRIX 与 WINDOW_MATRIX 不叠加；真正叠加 `canWindow ∧ canArchive`。
**`policyFlags.windowAcl`**：代码默认 false（engine.js:757，改 true 6 个测试变红）→ **只改云端值**（当前 true）；启停 `node scripts/enable_window_acl_20261207.mjs`。
**新增端点**：传 `type` 必须配 `window`。**错误码**：`PERMISSION_DENIED`=档案层、`WINDOW_ACCESS_DENIED`=窗口层、`ADMIN_ONLY`=职责限制、`SCOPE_REQUIRED`=缺 projectId。`DELETE /archives/{id}` 是 ADMIN_ONLY → `windowAction` 保持三元 `GET?'r':'w'`。
> 端点清单/11 条裁决差异见 git 历史（949be14/624b424/CONFLICTS）；设计稿在独立仓库 `temp_20261201_01`。

---

## 四、菜单级准入（48 屏 × 角色）

**准入表放服务端**（`shared/screen_acl.js` → `GET /api/v2/meta/my-screens`，按当前角色下发），前端各存一份必漂移；**只返回自己角色的**。
**三条原则**：① 工作台不能用窗口宽判（必须显式白名单）② 角色合法性先于 grant 判定 ③ 菜单不得比后端更严（屏 46 标「平台治理」但无 `authorizeV2` → 全员可进；要收紧须改后端）。
**分布**：业主 32 / 项管 27 / 供应商 17 / 设计师 17 / 劳务施工 13 / 监理员 12 / AI预算员 19 / AI资料员 20 / 管理员 48。
**`go()` 不做准入校验**（手改 hash 仍渲染，后端 403）——前端拦不住、也不该冒充安全边界。

---

## 五、档案软删除与回收站

**单一读取入口**：读档案一律 `this.activeArchives()`（filter `!x.deletedAt`），不直接 filter `d.archives`。
**三个坑**：① 不要在 `idx` 上建（`new OpsEngine` 后立刻查，`idx` 未 build → 查空）② `GET /api/archives/trash` 路由须早于 `^/api/archives/([\w-]+)$` ③ 附件判定故意不加 `deletedAt`。
**行为**：读已删 404；删后重建同名成功；恢复未删 409 `NOT_DELETED`；恢复超期 410 `RETENTION_EXPIRED`；health `archives` 只算活跃另有 `trashArchives`。
**保留期 90 天**（`ARCHIVE_TRASH_RETENTION_DAYS`，`engine.js:78`）三处同口径：`purgeExpiredArchives` / `GET /trash` 过滤 / `restore` 返 410（②③ 实时算，不依赖①是否执行）。
**清理级联**：删 `attachments` 中 `refType='archives'` 关联 + 写 `ARCHIVE_PURGE` 审计。**触发**：启动时清理（`server/index.js` 的 `start()`，失败不阻止启动）+ `purge_archive_trash_20261207.mjs`（默认 dry-run，**服务在跑时有覆盖风险，优先停服执行**）。长期不重启只占空间、不会重新可见。

---

## 六、测试方法论

- **权限测试要能区分「代码写没写」**：矩阵可能无分歧 → **篡改矩阵法**（临时 set null 断言 `WINDOW_ACCESS_DENIED`，参考 `tests/test_window_acl_subpaths_v2.mjs`）。
- **写完测试必须反向验证**（临时破坏被测代码，确认测试真的会红）。
- **提交前必跑 `npm run selftest`**（`run_all_selftests_20261211.mjs`）；`verify_all` 第 24 项：自检失败 FAIL、仅覆盖率缺口 KNOWN；新写 `cmd:selftest`；覆盖率 11/11。
- 写自检脚本两坑：`runOne()` 里 `args[0]` 是 `'node'`（要 `const [cmd,...rest]=item.args; rest[0]`）；`/tmp/` 在 Windows Node 看不到 → 桩放项目内 `output/`。
- **全量 `npm test`** ≈ 4 分 34 秒 / 1041 项；无 timeout 包装；`test_online_smoke` 实际排第 42 位 → **用 readdirSync().sort() 推顺序是错的**。
- 带 `g` 的正则，所有 exec 调用点必须用同一字符串。

---

## 七、判据陷阱：工具没报错 ≠ 结论成立

**规则**：任何「查不到/输出为空/看起来卡住 → 判定某状态」必须先确认判据覆盖目标；**列全量再筛**。

| 现象 | 真相 |
|---|---|
| `Get-ScheduledTask "*pg*"` 空 → 任务不存在 | 实名 `PostgreSQL17-Autostart-Ensure`（`pg` 不在末尾） |
| `git diff --name-only` 中文路径失配 | 缺 `-c core.quotepath=false` |
| `git status` 干净/显示 M | 假信号；看 blob hash |
| 端口检测报「空闲」 | 只 bind 127.0.0.1 而服务 bind 0.0.0.0 |
| `ls -1` 说「备份少 2 个」 | 不显示 `.` 开头文件 |
| 33/36 文件「挂死」118s | 是我自己 `timeout` 截断，非死锁 |
| U 盘「未检测到」 | `Win32_LogicalDisk DriveType==2` 不可靠 → 用 `Get-Disk \| Where BusType -eq 'USB'` |

- **补录报告 `--base` 取被补录提交的父 `<S>^`**（2026-12-25）：取错会跨提交 → `verify_ci_backfill` ③ FAIL；`files` 必须与 `git show --name-status <S>` 一致。
- **CI 报告循环默认续链 + `--no-check` 停链 + 自指保护（2026-12-26）**：`CHECK = !ARGS.includes('--no-check')`；若本轮入库提交的改动**只有** `output/post_push/ci-*.json`（自指轮）→ 跳过生成下一份、链条自动停；业务提交仍续链。**重启三步**：`ci_post_push_check.mjs` → `ci_report_loop.mjs` → `verify_ci_backfill.mjs --commit <入库提交>`。详见 `docs/操作手册_CI报告循环重启_20261226_v1.md`。
- **推送前自动生成 ci 报告**：`pre-push-check.sh` 8组PASS后 `ci_post_push_check --base HEAD^ --after HEAD` → `ci-<HEAD>.json`（不入库；自指轮跳；`SKIP_AUTO_REPORT=1`；改源 `install_merge_hook.py`）。
- **同一 `--after` 重复跑不再另存（报告 body 确定化，2026-12-26）**：落盘报告**不写 `elapsedSec`**（`--json`/step summary 仍保留）；`pushstate.detail` 只写「工作区干净 / 工作区有未提交改动（仅提示，不计入报告指纹）」、不写未提交改动个数。二者都是每次运行会变的噪声，留着会让 `pick()` 判「内容不同」而另存 `ci-<sha>.<stamp>.json`。
- **把外部超时当成程序挂死（2026-12-14 事故）**：整齐停在同一时间点 = 超时特征（先怀疑超时）；「CPU 停滞」可能是子进程累计；**疑似挂死先给足时间跑一次再二分**；写了注释也不等于成立。

---

## 八、脚本清单（`scripts/`）

| 脚本 | 用途 |
|---|---|
| `start_service.mjs` / `service_status.mjs` / `stop_service.mjs` | 启动器(12 项预检) / 三者一致判定 / 按 PID 停 |
| `lib/service_pid.mjs` | **service.pid 唯一读取入口，纯只读禁止加写**（4 调用方） |
| `smoke_service_preflight.mjs` | 启动器冒烟 9 项 |
| `diff_cloud_vs_local_20261207.mjs` | 云端 vs 本地差异（只读） |
| `enable_window_acl_20261207.mjs` / `purge_archive_trash_20261207.mjs` / `fix_cloud_project_ids_20261207.mjs` / `cleanup_test_groups_20261205.mjs` | 启停 windowAcl / 清超期已删 / 补 projectIds / 删测试组（均默认 dry-run） |
| `push_to_github.mjs` | 推送 GitHub（--repo/--branch/--retries/--timeout/--dry-run/--ask/--force） |

**动云端**：`CloudStore` 直连 + `flush()` + 新连接复核。**不要用 `/api/admin/import`**（`store.replace()` 全量重写，412KB 会静默杀进程）。

---

## 九、脚本副作用检查（M-2，verify_all 第 23 项）

`npm run check:sideeffect`（md5 `225b1753`）+ `:selftest`；当前 脚本 103 / 有副作用 15 / 合规 15 / 缺失 0。
**判据要点**（改前必读文件头⑧⑨）：写请求认任何写动词字面量；强隔离标记只在去注释+去字符串源码上匹配；`liveHits` 并入 evidence 不静默 clean；③ 目标范围用分句否定；② 不认元词只认具体还原动作。
**明确不做**：同行 host 排除已撤（会被当挡箭牌）；已知缺口 5 条记档不修（`Number('4174')`、`4_174`/`0x104e`、URL 相距>6 行、`writeFileSync('output/store.json')` 误报、`appendFileSync` 漏判）；**判据已停止收敛**。
**护栏在 CI**：QA 48 条 fixture 已并入（49 条探针），md5 变了不等于行为变了（实跑全吻合）。运维：新脚本有副作用不写声明→体检红是设计意图；扫实时 `scripts/` 排查偶发不一致先看文件有没有动。

---

## 十、文档三件套与转换陷阱

`docs/*.md` 必须配 `.docx` + `.pdf`：`python3 scripts/md2docx_batch.py docs/xxx.md`；`python3 scripts/md2pdf.py docs/xxx.md docs/xxx.pdf "标题"`（三参数）。Python 用 `C:/Users/Administrator/.workbuddy/binaries/python/versions/3.13.12/python.exe`。
**丢内容两因**：`<br>` 被当 HTML 剥 → 表格内换行用全角 `｜`；尖括号占位符被当标签剥 → **占位符包反引号**（生效的是 `RE_ANY_TAG`）。时效性只比 mtime → 策略 `mtime = min(git 最后提交时间, 交付件 mtime)`。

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

文本文件检出 CRLF；`.gitattributes` 自身与 Linux 可执行脚本保持 LF（3 条 eol=lf 例外须放 crlf 规则后；12 条 binary）。
- `eol` 只影响检出、不改 blob；`git ls-files --eol` 前列带 `i/` `w/` 前缀要剥。shebang+CRLF Linux 必炸（本机 Git Bash 测不出）。本地验证用 `git clone "file:///…"`。**git 不替新写入补 CRLF**。
- **写入侧铁律**：新写/整篇改写后提交前确认工作区 w/crlf（先归一 LF 再转 CRLF，避免 `\r\r\n`）；收尾跑 `npm run check:eol`。
- **行尾敏感源码**（17 文件 24 处）：readFileSync 后按 `\n` 验证的，读入点统一 `.replace(/\r\n/g,'\n')`。
- 配套：`scripts/check_eol_convention.mjs`、`scripts/ci_check_eol.sh`、`.github/workflows/eol.yml`。
- **改 `.gitignore` 后重新导出本地副本（2026-12-26 约定）**：改完 `.gitignore` 立即 `cp .gitignore output/预览_gitignore完整内容_20261226_v1.txt` 覆盖同名文件（与 `.gitignore` 逐字节一致；被 `output/*` 忽略、不进版本库，仅本地下载副本）。

---

## 十三、Git 与工具环境陷阱

- **PowerShell 5.1 中文编码**：UTF-8 无 BOM 被按 GBK 解析 → 含中文 `.ps1` 先加 UTF-8 BOM 再检查语法；从 Bash 调 `powershell.exe` 被拦 → 用 PowerShell 工具；`wsl.exe` 被双重拦截不得重试
- **代理**：`http_proxy=127.0.0.1:1663` 转发 GitHub 报 `CONNECT tunnel failed 502` → 绕过直连正常
- **`git status` 假脏**：索引 stat 缓存陈旧 + dev/ino 为 0 → `git update-index --add --remove -- <file>`
- `git add --renormalize --dry-run` 不能用于统计；`git log --pretty=format:%h` 不能放进 Bash 的 `node -e`（`%` 被吃）→ 用 execFileSync
- **Windows 进程树**：`shell:true` 时 `child.pid` 是 `cmd.exe` 壳，杀树用 `taskkill /T /F` 且须先杀树再抛错

---

## 十四、配置项模式：`policyFlags`（只增不覆盖）

**约定**：新增可配置业务阈值一律挂 `store.data.policyFlags.<name>`，**不覆盖、不迁移历史数据**；读取侧给默认值，写入侧只校验合法性（不写默认值）。**0 是合法值**（如 `amberWindowDays=0` 表示关闭预警，不是「未配置」）。
**范例 `amberWindowDays`**：常量 `engine.js:782` → 写入校验 `rebuildV2`（非法 throw）→ 读取 `amberWindowDaysOf`（非法/缺失回落默认不抛）→ 注入 `amberWindowDays` 参数 → 消费 `left <= amberDays`。**读、判分离**：`trafficLightOf` 保持纯函数，配置经 `opts` 注入可独立单测。

---

## 十五、已知欠账（只列仍未闭环）

| # | 项 | 状态 |
|---|---|---|
| 5 | 回收站清理依赖重启 | ⚠ 无常驻定时器 |
| 6 | 回收站无「永久删除」/「批量恢复」 | ⚠ 需产品确认 |
| 17 | `PUT /archives/{id}`、sign、signature 缺判别性断言 | ⚠ 只有有权/无权二分 |
| 19 | 非 Windows 实测未做 | ⚠ wsl 双重拦截 |
| 20 | `docs/GitHub推送排查记录_20261212.docx` 有未提交改动 | ⚠ 约定不动 |

> 其余 15 条已闭环；教训：`check_same_defs` 12 组比对已退化为恒真（b876532），恢复降级能力应启动即失败。

---

## 十六、WPS 迁移兼容检查（2026-12-25 全部完成）

- **检查器** `scripts/check_wps_compat_20261225.mjs`（只读，C1–C8 8 项）。
- **结果** 219 PASS / 0 WARN / 0 FAIL。**关键做法**：md_to_docx_simple_20261222.py 重生成 + C5 放宽（tblLayout=fixed 也算固定列宽）+ 两个测试 docx 改 XML 加 Heading 1。
- **报告** `docs/WPS迁移兼容检查报告_20261225_v1.*`、`docs/WPS迁移兼容检查_复跑命令与提交链_20261225_v1.*`。

---
