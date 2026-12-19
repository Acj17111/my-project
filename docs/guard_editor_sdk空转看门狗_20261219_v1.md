# guard_editor_sdk 空转看门狗：脚本说明与 2026-12-19 验证结果

| 项 | 内容 |
|---|---|
| 文档版本 | v1（2026-12-19） |
| 对象脚本 | `scripts/guard_editor_sdk.ps1`（提交 `bffba40`，2026-12-19 新增；271 行 / 13,772 字节；PowerShell；UTF-8 BOM；CRLF） |
| 文档形态 | 仅 md（docx / pdf 尚未生成，后续按仓库流程补） |
| 验证日期 | 2026-12-19 |
| 一句话结论 | editor_sdk 卡死的典型形态是「进程活着、某线程 100% 空转、所有 tools/call 卡死」；看门狗用 1000ms 线程 CPU 采样识别空转，默认只报不杀，加 `-Restart` 才只杀 `editor_sdk.exe` 并由 WorkBuddy daemon 自动拉起新 PID。实测：杀旧 PID 19272 → 新 PID 10628，探针 `ok=true`（11–21ms），watch 661/662 轮连续成功并补出 docx |
| 副作用 | 有（仅 `-Restart` 时）：强制结束 `editor_sdk.exe`，正在编辑的文档池 / 未保存改动会丢失；不杀 WorkBuddy 主进程、不写数据文件 |
| 事实来源 | 提交 `bffba40` 说明、`.workbuddy/memory/2026-12-18.md` 的「2026-12-19 17:4x editor_sdk 空转定位」小节、`logs/editor-sdk-guard.jsonl`、`logs/md2docx-watch.jsonl`；另含整理时的只读复核（见 6.1 的 V1、V7） |

> 阅读顺序：第二节看判据，第三节看怎么用，第四节看重启方式，第五节看副作用与还原，第六节看验证结果，第七节看修复的坑，第八节看限制，第九节看相关文件。

---

## 一、脚本用途：解决什么问题

### 1.1 卡死形态与根因链（2026-12-19 实测）

| 层级 | 现象 | 说明 |
|---|---|---|
| 进程层 | `editor_sdk.exe`（PID 19272）存活；线程 24088 `ThreadState=Running`、CPU≈100%；进程日志 0 行 | 线程在空转，且该进程从不写日志，靠日志发现不了 |
| HTTP 层 | `tools/list`、`initialize` 秒回 200，未知工具返回 -32602 也秒回 | 端口通、HTTP 服务活着，看起来「正常」 |
| 工具层 | 所有已知工具的 `tools/call` 全卡：`get_pool_status` 等超时 1003–1006ms，3 秒内 0 字节返回 | 工具处理路径的锁被空转线程占死 |
| 结论 | 重试、退避、换工具都救不了；唯一解是重启 editor_sdk 进程 | 所以需要「线程 CPU 采样」这种进程内判据，而不是只看进程在不在、端口通不通 |

### 1.2 脚本职责

`scripts/guard_editor_sdk.ps1` 是 editor_sdk 的「空转看门狗」：按轮次采样 `editor_sdk.exe` 各线程的 CPU 增量，命中空转判据即记录，并（仅在 `-Restart` 时）重启 editor_sdk，使其自愈。可单轮执行、可 `-Loop` 常驻，也可 `-Status` 只看当前状态。

## 二、检测判据（以脚本实现为准）

### 2.1 判据拆解

| 步骤 | 实现 | 脚本位置 |
|---|---|---|
| 找进程 | `Get-CimInstance Win32_Process` 按名字 `editor_sdk.exe` 找，不写死 PID；多个时取第一个 | L89–91、L177–184 |
| 线程采样 | `Get-Process` 读 `Threads` 的 `TotalProcessorTime.TotalSeconds`，间隔 `SampleMs`（默认 1000ms）前后各取一次，只统计两次都在的线程 | L93–106 |
| 计算占比 | `ratio = delta ÷ (SampleMs ÷ 1000) × 100`，四舍五入保留 1 位小数 | L107 |
| 命中条件 | `ratio ≥ 80` 即记入忙线程列表（默认窗口下相当于 delta ≥ 0.8s；脚本头部按「delta ≥ 900ms」举例） | L108–114 |
| 记录内容 | 每条忙线程记 `Pid / Tid / ThreadState / CpuDeltaSec / Ratio` | L109–113 |
| 判定 | 忙线程列表为空 → `healthy`；非空 → `busy-detected` | L195–205 |

### 2.2 关于 `ThreadState=Running`

- 实测命中线程 24088 的 `ThreadState` 为 `Running`（`-Status` 直接打印 `Running`；JSONL 中序列化为枚举数值 `2`，即 `Running`）。
- 需要如实说明：**脚本实现只按 `ratio ≥ 80` 过滤，`ThreadState` 仅记录、不作硬性过滤条件**；脚本头部注释把「且 ThreadState = Running」写作判据之一（L16–20），与代码口径略有差异（见 8.2）。正常等 I/O 的 `Wait` 线程不会持续吃满 CPU，因此实测上二者一致。

### 2.3 判定与动作矩阵

| 条件 | 动作 | 日志 result | 退出码 |
|---|---|---|---|
| 找不到 `editor_sdk.exe` | 打印「未发现 editor_sdk.exe（可能未启动）」，不动作 | `no-editor-sdk` | 0 |
| 忙线程为空 | 打印 healthy，不动作 | `healthy` | 0 |
| 忙线程非空，未加 `-Restart` | 只打印判定与 DryRun 提示，不杀进程 | `busy-detected` | 1 |
| 忙线程非空，加 `-Restart`，同一 PID 在 `CooldownMin` 内已重启过 | 打印「冷却中」，跳过 | 不追加 | 0 |
| 忙线程非空，加 `-Restart`，同一 `runId` 内重启次数已达 `MaxRestarts` | 打印「已达上限，不再重启」，跳过 | 不追加 | 0 |
| 忙线程非空，加 `-Restart`，通过冷却与上限检查 | `Stop-Process -Force` 旧 PID → 等新 PID 出现 | 成功 `restarted`；失败 `restart-failed` | 成功 0；失败 2 |

## 三、参数与用法

### 3.1 参数表

| 参数 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `-Loop` | 开关 | 关 | 常驻模式：每 `IntervalSec` 跑一轮；单轮异常被捕获后继续下一轮（L267–271） |
| `-Restart` | 开关 | 关 | 允许真的 `Stop-Process`；不加即 DryRun（只报不杀） |
| `-Status` | 开关 | 关 | 只采样一次并打印各 editor_sdk 进程状态与最近重启信息，然后退出；优先级高于 `-Loop` / `-Restart`（L249–260） |
| `-IntervalSec` | 整数 | 60 | 常驻模式的轮询间隔（秒） |
| `-SampleMs` | 整数 | 1000 | 线程 CPU 采样窗口（毫秒）；`ratio` 以该窗口为分母 |
| `-CooldownMin` | 整数 | 10 | 同一 PID 两次重启的最小间隔（分钟） |
| `-MaxRestarts` | 整数 | 3 | 同一 `runId`（同一运行实例）内最多重启次数，防死循环 |
| `-WaitSec` | 整数 | 20 | 杀后等待新 PID 出现的秒数（每 500ms 轮询一次） |
| `-Probe` | 开关 | 关 | 追加调用 `check_editor_sdk.mjs --json` 记录探针结果；仅附加到控制台输出与 `healthy` 行的 `probe` 字段，**不改变判定**（见 8.3） |

### 3.2 常用命令

```powershell
# 只看当前状态（采样一次，不写日志）
powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Status

# 跑一轮检测（默认 DryRun：只报不杀）
powershell -NoProfile -File scripts/guard_editor_sdk.ps1

# 真重启（先确认 DryRun 输出命中后再执行）
powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Restart

# 常驻：每 60s 一轮，允许重启
powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Loop -Restart -IntervalSec 60

# 探针复核（只读）
node scripts/check_editor_sdk.mjs --json
```

### 3.3 退出码

| 退出码 | 含义 |
|---|---|
| 0 | 正常：无需重启（healthy / no-editor-sdk）、已重启成功（restarted）、冷却或上限跳过、或 `-Status` 查看完毕 |
| 1 | 判定命中但未执行：`busy-detected` 且未加 `-Restart`（DryRun） |
| 2 | 重启失败（`restart-failed`）：`Stop-Process` 抛错，或 `WaitSec` 内未出现新 PID |

### 3.4 日志与状态文件

- `logs/editor-sdk-guard.jsonl`：每次判定追加一行压缩 JSON（`Append-Jsonl`，L131–134）。字段：

| 字段 | 说明 |
|---|---|
| `ts` | UTC 时间（ISO 8601，形如 `2026-12-19T09:46:15Z`） |
| `local` | 本机时间（`yyyy-MM-dd HH:mm:ss`） |
| `result` | `healthy` / `busy-detected` / `restarted` / `restart-failed` / `no-editor-sdk` |
| `pid` | 被判定（或被重启）的 editor_sdk 进程号 |
| `busy` | 忙线程数组，元素为 `Pid / Tid / ThreadState / CpuDeltaSec / Ratio`；healthy 时为空数组 |
| `probe` | 仅 `healthy` 行带此字段：未开 `-Probe` 时为空字符串 |

- `logs/editor-sdk-guard-state.json`：跨轮状态（`Read-State` / `Write-State`，L119–129），字段 `lastRestartAt`、`lastRestartPid`、`restarts`、`runId`。当前 `logs/` 下尚无此文件（首次 `-Restart` 写入后生成；读取缺省对象已含 `runId`）。
- 两个文件都在 `logs/` 下，`.gitignore` 第 54 行的 `logs/` 规则已忽略，不进版本库。
- `runId`：每次启动脚本生成 8 位随机串（L247），用于区分「本次运行」。

## 四、重启方式：只杀 editor_sdk，不杀 WorkBuddy 主进程

| 项 | 内容 |
|---|---|
| 守护关系 | WorkBuddy 的 daemon（TencentDocsEngine）守护 editor_sdk：其 spawn 记录见 `~/.workbuddy/logs/daemon.old.log` 的「spawning editor_sdk ... port=...」；杀掉 `editor_sdk.exe` 后由 daemon 自动拉起新进程 |
| 脚本动作 | `Restart-EditorSdk`（L149–173）：`Stop-Process -Id 旧PID -Force` → 每 500ms 查一次 `editor_sdk.exe`，直到出现进程号不等于旧 PID 的新进程，或超过 `WaitSec` |
| 只杀 editor_sdk | 杀的是按进程名找到的「被判定空转的那个 `editor_sdk.exe`」，代码中没有任何针对 WorkBuddy 主进程（`WorkBuddy-app.exe`）的停止动作 |
| 成功 | 新 PID 出现 → 追加 `restarted` 行，退出码 0 |
| 失败 | `Stop-Process` 抛错，或 `WaitSec` 内无新 PID → 提示「daemon 可能未自动拉起（需人工重启 WorkBuddy）」，追加 `restart-failed` 行，退出码 2；**不会**升级去杀主进程（杀主进程会丢当前会话，须人工批准） |
| 冷却 | 按 PID 判定：`lastRestartPid` 等于当前 PID 且距 `lastRestartAt` 不足 `CooldownMin` 分钟 → 跳过（L212–221） |
| 次数上限 | 仅当 `state.restarts ≥ MaxRestarts` 且 `state.runId` 等于本次 `runId` 时跳过（L223–227），即只在同一运行实例内生效（见 8.5） |
| 实测（2026-12-19） | 旧 PID 19272（父 21004，启动 14:04:29）→ 在等待窗口内 daemon 拉起新 PID 10628；整理时只读复核：10628 父进程 21004、创建时间 2026-12-19 17:46:30，与「daemon 自动拉起」吻合；探针 `ok=true`，`elapsedMs` 11–21ms |

## 五、副作用与还原

### 5.1 副作用

| 项 | 说明 |
|---|---|
| 进程 | **有副作用**：仅 `-Restart` 且判定命中时，强制结束 `editor_sdk.exe`；随后由 daemon 拉起新进程 |
| 数据 / 会话 | 正在编辑的文档（打开的文档池 / 未保存改动）会丢失——只对「已空转卡死、任何工具都调不动」的进程执行；卡死期间它本来也无法保存 |
| 不触碰 | 不碰数据文件；不写 `docs/` 或 `data/`；不杀 WorkBuddy 主进程（`WorkBuddy-app.exe`）；不改源码 |
| 本地产物 | 追加写 `logs/editor-sdk-guard.jsonl`，写 `logs/editor-sdk-guard-state.json`（均在 `logs/`，已被 `.gitignore` 忽略） |
| 只读操作 | 不带 `-Restart` 的单轮 / `-Loop` / `-Status` / `-Probe`（探针为只读 HTTP 探测）：只读进程信息，不杀进程、不改任何状态；`-Status` 不写日志 |

### 5.2 还原

| 场景 | 做法 |
|---|---|
| 进程被重启 | 无需还原：重启即恢复（新 PID 由 daemon 拉起） |
| 不想再让看门狗运行 | 结束 `-Loop` 进程即可（脚本不注册计划任务、不驻留） |
| 曾按脚本头部约定注册过名为 `EditorSdkGuard` 的计划任务 | `schtasks /Delete /TN "EditorSdkGuard" /F`（脚本注释 L48 给出的回退命令；本次整理环境无法查询该任务是否存在） |
| 回退脚本本身 | `git rm scripts/guard_editor_sdk.ps1` 后提交（该脚本未被其它代码引用） |
| 清理本地日志 | 删除 `logs/editor-sdk-guard.jsonl` 与 `logs/editor-sdk-guard-state.json`（非版本库文件，可随时删） |

## 六、验证结果（2026-12-19 实测）

### 6.1 总览

| 编号 | 验证项 | 命令或方式 | 实测结果 | 判定 | 证据来源 |
|---|---|---|---|---|---|
| V1 | 脚本静态检查 | 行数 / 字节 / BOM / PowerShell 语法解析 | 271 行、13,772 字节、UTF-8 BOM（`ef bb bf`）、解析无语法错误 | 通过 | 整理时只读复核 |
| V2 | 状态采样 | `guard_editor_sdk.ps1 -Status` | `editor_sdk PID 19272（父 21004，启动 12/19/2026 14:04:29）：TID 24088 104.7% Running` | 命中空转 | 实测输出 |
| V3 | DryRun（不带 `-Restart`） | `guard_editor_sdk.ps1` | 输出「检出空转线程：TID 24088 100% state=Running」与「DryRun（未加 -Restart）—— 判定命中但不杀进程」；退出码 1；PID 19272 未被结束 | 符合预期 | 实测输出 |
| V4 | 真重启（`-Restart`） | `guard_editor_sdk.ps1 -Restart` | 杀旧 PID 19272 → daemon 自动拉起新 PID 10628 | 通过 | 实测；整理时 `Win32_Process` 复核：PID 10628 父 21004、启动 17:46:30 |
| V5 | 重启后探针 | `node scripts/check_editor_sdk.mjs --json` | `ok=true`、`port=39099`、`elapsedMs` 11–21ms | 通过 | 实测输出 |
| V6 | 看门狗日志 | `logs/editor-sdk-guard.jsonl` | 共 3 行：`busy-detected`（19272，ratio 100）、`busy-detected`（19272，ratio 106.2）、`healthy`（10628） | 与实测一致 | 日志原文（6.3） |
| V7 | 进程现状 | `Get-CimInstance Win32_Process` 过滤 `editor_sdk.exe` | 仅 PID 10628，父 21004，创建时间 2026-12-19 17:46:30 | 与 V4 吻合 | 整理时只读复核 |
| V8 | watch 恢复触发 | `logs/md2docx-watch.jsonl` 第 661/662 轮 | 两轮连续成功 → 触发 `[REMIND]`，正式链路补出 docx | 通过 | 日志（6.4） |
| V9 | md 丢段连带修复 | `md2docx_batch.py` 正式链路 | md 表格单元格里的逻辑与（两个和号连写）、全等（三个等号连写）写法导致 `convert_doc` verify 丢段（`[C-1] 内容缺失 1/244`）；改写单元格文本后「缺失 0、覆盖 116%」，docx 补出（29,048 字节） | 通过 | 提交 `bffba40` 说明、记忆小节 |
| V10 | 综合体检 | `node scripts/verify_all_20261207.mjs --skip-tests` | 24 项 PASS | 通过 | 提交 `bffba40` 说明 |
| V11 | 行尾约定 | `node scripts/check_eol_convention.mjs` | 全部符合 `.gitattributes` | 通过 | 提交 `bffba40` 说明 |
| V12 | 推送前检查 | pre-push 钩子 7 组 | 7/7 PASS | 通过 | 提交 `bffba40` 说明 |
| V13 | 二次空转与看门狗自愈（18:14） | `guard_editor_sdk.ps1 -Status` → `-Restart` | 新 PID 10628 再次空转（TID 2424，ratio 101.6%）；`-Restart` 重启 → daemon 拉起 19984 → 探针 `ok=true`（9ms）；`restarted` 行与 state 文件首次成功写出 | 通过（runId 修复闭环） | `logs/editor-sdk-guard.jsonl` 第 4–5 行、state 文件 |
| V14 | 新文档三件套（本文档） | `md2docx_batch.py` + `md2pdf.py` | 标题绑定 26/26、目录域 True、缺失 0、覆盖 114% | 通过 | 实测输出 |

### 6.2 关键输出摘录

（`-Status`）

```
editor_sdk PID 19272（父 21004，启动 12/19/2026 14:04:29）：TID 24088 104.7% Running
```

（DryRun，不带 `-Restart`；`[guard]` 后带本机时间戳，此处从略；进程退出码 1）

```
[guard] 检出空转线程：TID 24088 100% state=Running
[guard] DryRun（未加 -Restart）—— 判定命中但不杀进程。加 -Restart 才会真重启。
```

（`-Restart` 后探针；`elapsedMs` 多次实测在 11–21ms 之间；`--json` 其余字段为 `listStatus / callStatus / retries / longRetries / reason`）

```
{"ok":true,"port":39099,"elapsedMs":11,...}
```

### 6.3 看门狗日志摘录（`logs/editor-sdk-guard.jsonl` 全文 5 行）

```jsonl
{"ts":"2026-12-19T09:46:15Z","local":"2026-12-19 17:46:15","result":"busy-detected","pid":19272,"busy":[{"Pid":19272,"Tid":24088,"ThreadState":2,"CpuDeltaSec":1,"Ratio":100}]}
{"ts":"2026-12-19T09:46:22Z","local":"2026-12-19 17:46:22","result":"busy-detected","pid":19272,"busy":[{"Pid":19272,"Tid":24088,"ThreadState":2,"CpuDeltaSec":1.06,"Ratio":106.2}]}
{"ts":"2026-12-19T09:46:44Z","local":"2026-12-19 17:46:44","result":"healthy","pid":10628,"busy":[],"probe":""}
{"ts":"2026-12-19T10:14:20Z","local":"2026-12-19 18:14:20","result":"busy-detected","pid":10628,"busy":[{"Pid":10628,"Tid":2424,"ThreadState":2,"CpuDeltaSec":1.02,"Ratio":101.6}]}
{"ts":"2026-12-19T10:14:28Z","local":"2026-12-19 18:14:28","result":"restarted","pid":10628,"busy":[{"Pid":10628,"Tid":2424,"ThreadState":2,"CpuDeltaSec":1.02,"Ratio":101.6}]}
```

| 时刻（local） | result | pid | 读法 |
|---|---|---|---|
| 17:46:15 | `busy-detected` | 19272 | 线程 24088：`ThreadState=2`（Running），1s 采样窗口内 CPU 增量 1.00s，ratio 100% |
| 17:46:22 | `busy-detected` | 19272 | 同线程 24088：CPU 增量 1.06s（计时误差等使 ratio 略超 100%），ratio 106.2% |
| 17:46:44 | `healthy` | 10628 | 新 PID 10628 无忙线程；未开 `-Probe`，`probe` 为空字符串 |
| 18:14:20 | `busy-detected` | 10628 | 新 PID 10628 上线约 28 分钟后再次空转：TID 2424，ratio 101.6%（`ThreadState=2`） |
| 18:14:28 | `restarted` | 10628 | 修复 runId 后首次真重启：旧 10628 → daemon 拉起 19984；state 文件同期写出 |

> 说明（更新于 18:14 二次实测）：17:46 的 3 行中没有 `result=restarted` 行，与「state 缺 `runId` 字段」的坑吻合（见 7.2）——重启成功后写 state 时抛错，未及追加 `restarted` 行、也未写出 state 文件。补 `runId` 后，18:14 再次实测复现了完整闭环：`busy-detected` → `restarted` 行入库 → `logs/editor-sdk-guard-state.json` 写出（`lastRestartPid=10628`、`restarts=1`、`runId=5e3694f5`）→ 新 PID 19984 上线 → 探针 `ok=true`（9ms）。

### 6.4 连带结果：editor_sdk 恢复后 watch 连续成功、正式链路补出 docx

`logs/md2docx-watch.jsonl` 与 `logs/md2docx-watch-state.json` 摘录：

| 轮次 | 时间（local） | ok | probeMs | docxSize | consecutive | fired | 说明 |
|---|---|---|---|---|---|---|---|
| 660 | 17:50:09 | false | 1015 | 无 | 0 | false | `get_pool_status` 超时（超 1s，1015ms），恢复初期仍有抖动 |
| 661 | 17:51:04 | true | 6 | 29047 | 1 | false | 连续成功第 1 轮 |
| 662 | 17:51:48 | true | 6 | 29048 | 2 | true | 连续成功第 2 轮，触发 `[REMIND]`，正式链路补出 docx |
| 663 | 17:53:30 | true | 37 | 29048 | 3 | false | 之后保持成功，不重复提醒 |

- watch 判据是「连续 2 轮成功」：单轮 ok 只记 `consecutive=1`，第 2 轮 ok 才触发提醒并重转 docx（`fired=true`）。660 轮仍超时失败，说明新 PID 10628 起来后到稳定可用之间还有抖动；661/662 连续两轮成功才触发提醒——恢复的起点是 17:46:30 看门狗重启后 daemon 拉起的新 PID 10628。
- 补 docx 时发现并修复：md 表格单元格里的逻辑与（两个和号连写）、全等（三个等号连写）写法会让 `convert_doc` 的 verify 丢段（`[C-1] 内容缺失 1/244`）；改写单元格文本后「缺失 0、覆盖 116%」，docx 由正式链路（`md2docx_batch.py` → `convert_doc.py` → editor_sdk）补出，29,048 字节。这也是本文档写作时刻意避开这两类写法与裸尖括号的原因。
- 同日关联说明见 `docs/说明_docs_diff自检去editor_sdk依赖_20261219_v1.md` 第八节「watch 恢复后的完整流程」。

## 七、本次修复的 2 个坑

### 7.1 `$Pid` 是 PowerShell 只读自动变量

- 现象：函数参数最初命名为 `$Pid`，而 PowerShell 中 `$PID` 是只读自动变量（当前进程号），赋值即报错。
- 修复：参数改名——`Get-BusyThreads` 用 `$ProcId`（L94），`Restart-EditorSdk` 用 `$OldPid`（L150，`Stop-Process -Id $OldPid` 于 L153）；全文不再对 `$Pid` 赋值（整理时复核：脚本中已无 `$Pid` 引用）。
- 复核：整理时用 PowerShell 语法解析器只读检查，无语法错误（V1）。

### 7.2 state 对象缺 `runId` 字段

- 现象：`logs/editor-sdk-guard-state.json` 的 state 对象没有 `runId` 字段时，`$state.runId = $script:runId`（L233）在 `$ErrorActionPreference = 'Stop'` 下抛错，导致重启成功后写 state 与追加 `restarted` 日志行的代码（L233–239）走不到。
- 修复：`Read-State` 的缺省对象补齐 `runId = $null`（L123）——无 state 文件或读取失败时，返回含 4 个字段的完整对象。
- 残留边界：若磁盘上已存在**缺 `runId` 的旧格式 state 文件**，`Read-State` 会原样返回它，L233 仍会抛错；当前 `logs/` 下没有该文件。遇此情况删除 `logs/editor-sdk-guard-state.json` 即可（见 8.8）。

## 八、已知限制与注意事项

1. **判据只看单窗口 CPU 占比，可能误报正常重负载**：单线程短时重计算（如文档转换、排版）也会让 `ratio ≥ 80`。应先用 `-Status` 或默认 DryRun 确认；排查中还发现新 PID 10628 上出现过另一个高占用线程 TID 2424，但探针全部 `ok`、并非卡死——说明「高 CPU 线程」不等于「卡死」，重启前应结合 `check_editor_sdk.mjs --json` 的 `ok` 判断。脚本本身不会自动跑探针做二次确认。
2. **`ThreadState=Running` 仅记录、未作为过滤条件**：脚本头部注释（L16–20）写的是「ratio≈100% 且 ThreadState=Running」两条同时成立；实际代码（L108）只判 `ratio ≥ 80`。阅读与使用请以代码口径为准。
3. **`-Probe` 不是触发判据**：头部注释（L21–22）称 `--probe` 时探针超时「就算没采到空转线程也判卡死」；实际 `Probe-Sdk`（L136–147）的结果只拼进控制台输出（L203）与 `healthy` 行的 `probe` 字段（L196），`busy` 为空时仍判 healthy 并返回 0，不会因探针失败而重启；`busy-detected` 日志行也不含 `probe` 字段。找不到 `node` 或 `check_editor_sdk.mjs` 时静默跳过。
4. **没有 `-DryRun` 这个参数**：头部注释里的 `--DryRun`、`--probe`、`--CooldownMin` 等是说明性写法；PowerShell 实际参数是单横线（`-Restart`、`-Probe`、`-CooldownMin` 等），DryRun 是「不加 `-Restart`」的默认行为；传 `-DryRun` 会因脚本没有该参数而报参数绑定错误。
5. **`MaxRestarts` 只在同一运行实例内生效**：`state.restarts` 跨运行累计、不复位；上限判断带 `state.runId -eq $script:runId` 条件（L224），而每次启动都是新 `runId`（L247）。因此它只拦得住 `-Loop` 常驻进程内的连续重启；单次调用每次都会重新判定。`-Status` 里的「累计 N 次」也是累计值。
6. **冷却按 PID 判定**：冷却是「同一 PID 在 `CooldownMin` 内不重复重启」；重启后是新 PID，若新 PID 又被判空转，会立即重启（不拦），这是有意的。另外冷却与上限跳过时退出码为 0，与 healthy 相同——需看日志或控制台输出区分。
7. **重启失败时 state 仍会更新，且不升级处理**：只要执行到 `Restart-EditorSdk`，无论成败都写 `lastRestartAt / lastRestartPid / restarts+1`（L230–234）；失败只记 `restart-failed`、退出码 2，需人工重启 WorkBuddy（会丢当前会话）。
8. **旧格式 state 文件会触发异常**：见 7.2；无 state 文件时走缺省对象，正常。单次模式下 `Invoke-Round` 外没有 try/catch，写 state 抛错会直接终止进程；`-Loop` 模式有 try/catch 包裹（L269），只丢本轮。
9. **无单例保护**：同时跑多个 `-Loop` 或多个 `-Restart` 会各自判定、各自写日志，甚至重复杀进程；同一时间只应保留一个常驻实例。
10. **多进程时只看第一个**：`Get-EditorSdk` 返回多个 `editor_sdk.exe` 时，单轮判定取第一个；`-Status` 会逐个显示。
11. **平台与编码**：仅适用于 Windows + PowerShell 5.1 及以上；脚本为 UTF-8 **带 BOM**（PS 5.1 解析中文注释所必需）、CRLF。后续修改请保持 BOM 与 CRLF，不要存成无 BOM UTF-8。
12. **日志不入库**：`logs/` 被 `.gitignore` 忽略，`editor-sdk-guard.jsonl` 与 state 文件只在本机；本文档的摘录是当时的证据留存。看门狗本身不清理旧日志，长期 `-Loop` 需自行轮转。
13. **看门狗不治本**：它只做「检测 + 重启」，不修 editor_sdk 自身的空转缺陷；根因在 WorkBuddy 侧 editor_sdk 进程，不在本仓库代码内。
14. **editor_sdk 恢复后仍会再次空转**：18:14 实测新 PID 10628 上线约 28 分钟后再次出现空转线程（TID 2424）——同一进程版本的「空转」可复现，看门狗需常驻（`-Loop -Restart`）才拦得住；单次重启只是临时恢复。
15. **watch 在失败重置后会删已补的 docx（已修）**：`watch_md2docx` 的 `docxAlreadyDelivered()` 原判据「`alert` 非空 且 `alertedForRound` 非空」——一次失败会把 `alertedForRound` 清回 null，于是成功轮 `keepDocx=false` 把已补 docx 删掉（18:0x 实测 `verify_all` 报缺 1 个文件）。已改为「只要 `alert` 非空就永不再删」并重启 watch 生效；本节成文后该修复已提交（见提交信息）。

## 九、相关文件清单

| 路径 | 角色 | 版本库 |
|---|---|---|
| `scripts/guard_editor_sdk.ps1` | 看门狗本体（271 行 / 13,772 字节 / UTF-8 BOM / CRLF；提交 `bffba40`，2026-12-19 新增） | 已入库 |
| `scripts/check_editor_sdk.mjs` | editor_sdk 只读探针：`tools/list` 与 `tools/call get_pool_status` 都 200 才算可用；默认 1s 超时，短退避 150/300ms、长退避 3000ms；`--json` 输出 `ok / port / elapsedMs / listStatus / callStatus / retries / longRetries / reason` | 已入库 |
| `scripts/watch_md2docx_20261219.mjs` | md 转 docx 的 30s 轮询 watch：探针通过并连续 2 轮成功即触发 `[REMIND]` 并走正式链路补 docx | 已入库 |
| `scripts/md2docx_batch.py` | 正式转换入口：md → HTML → 调插件 `convert_doc.py`（经 editor_sdk）生成 docx；成功判据为 `convert_doc` 退出码 0 且 docx 为本次新生成 | 已入库 |
| `scripts/verify_all_20261207.mjs` | 综合体检；`--skip-tests` 为 24 项 PASS 的入口 | 已入库 |
| `scripts/check_eol_convention.mjs` | 行尾约定校验（对照 `.gitattributes`） | 已入库 |
| `scripts/hooks/pre-push-check.sh` | pre-push 检查（7 组：pushstate / eol / docs / defs / v2api / comment / sideeffect） | 已入库 |
| `logs/editor-sdk-guard.jsonl` | 看门狗判定日志（实测 3 行，见 6.3） | 本地，已忽略 |
| `logs/editor-sdk-guard-state.json` | 看门狗冷却与重启计数状态（脚本运行时生成；当前不存在） | 本地，已忽略 |
| `logs/md2docx-watch.jsonl`、`logs/md2docx-watch-state.json` | watch 轮次日志与状态（第 660–663 轮证据，见 6.4） | 本地，已忽略 |
| `.workbuddy/memory/2026-12-18.md` | 排查记忆；含「2026-12-19 17:4x editor_sdk 空转定位（TID 24088）+ guard_editor_sdk.ps1 看门狗」小节 | 已入库（`bffba40`） |
| `docs/说明_docs_diff自检去editor_sdk依赖_20261219_v1.md` | 同日关联说明：第八节「watch 恢复后的完整流程」 | 已入库 |
| `.gitattributes` | 行尾约定：`*.md text eol=crlf`、`*.ps1 text eol=crlf` | 已入库 |
| `.gitignore` | 第 54 行 `logs/`，看门狗日志与状态文件不入库 | 已入库 |

---

> 状态：已完成（仅 md；docx / pdf 待后续按仓库流程生成）· 验证：V1–V12 如 6.1 所列 · 脚本提交：`bffba40` · 本文档尚未提交，由主理人统一提交。
