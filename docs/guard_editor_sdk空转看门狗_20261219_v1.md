# guard_editor_sdk 空转看门狗：脚本说明与 2026-12-19 验证结果

| 项 | 内容 |
|---|---|
| 文档版本 | v1（2026-12-19；2026-12-22 补 2.5 `-IgnoreTids` 白名单） |
| 对象脚本 | `scripts/guard_editor_sdk.ps1`（提交 `bffba40` 新增、`2d38582` 注释对齐、`5731c43` 纳入 -Probe、`9704227` 补误命中抑制、`278b0dd`/`2409d49`/`32df9f9` 看门狗三处修复、2026-12-22 加 `-IgnoreTids` 白名单；CRLF；UTF-8 BOM） |
| 文档形态 | md + docx + pdf 三件套（md 为源，docx/pdf 由 `md2docx_batch.py` / `md2pdf.py` 生成） |
| 验证日期 | 2026-12-19 |
| 一句话结论 | editor_sdk 卡死的典型形态是「进程活着、某线程 100% 空转、所有 tools/call 卡死」；看门狗用 1000ms 线程 CPU 采样识别空转（主判据），并可用 `-Probe` 追加探针失败判据（辅判据，任一命中即算命中）；`-Probe` 下「线程高占用但探针 ok」会被抑制（`busy-ignored`，不判命中），默认只报不杀，加 `-Restart` 才只杀 `editor_sdk.exe` 并由 WorkBuddy daemon 自动拉起新 PID。实测：杀旧 PID 19272 → 新 PID 10628，探针 `ok=true`（11–21ms），watch 661/662 轮连续成功并补出 docx |
| 副作用 | 有（仅 `-Restart` 时）：强制结束 `editor_sdk.exe`，正在编辑的文档池 / 未保存改动会丢失；不杀 WorkBuddy 主进程、不写数据文件 |
| 事实来源 | 提交 `bffba40` 说明、`.workbuddy/memory/2026-12-18.md` 的「2026-12-19 17:4x editor_sdk 空转定位」小节、`logs/editor-sdk-guard.jsonl`、`logs/md2docx-watch.jsonl`；另含整理时的只读复核（见 6.1 的 V1、V7） |

> 阅读顺序：第二节看判据（2.5 是 2026-12-22 新增的 `-IgnoreTids` 白名单），第三节看怎么用，第四节看重启方式，第五节看副作用与还原，第六节看验证结果，第七节看修复的坑，第八节看限制，第九节看相关文件。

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
| 找进程 | `Get-CimInstance Win32_Process` 按名字 `editor_sdk.exe` 找，不写死 PID；多个时取第一个 | L117–119、L231 |
| 线程采样 | `Get-Process` 读 `Threads` 的 `TotalProcessorTime.TotalSeconds`，间隔 `SampleMs`（默认 1000ms）前后各取一次，只统计两次都在的线程 | L121–145 |
| 计算占比 | `ratio = delta ÷ (SampleMs ÷ 1000) × 100`，四舍五入保留 1 位小数 | L135 |
| 命中条件 | `ratio ≥ 80` 即记入忙线程列表（默认窗口下相当于 delta ≥ 0.8s；脚本头部按「delta ≥ 900ms」举例） | L136–141 |
| 记录内容 | 每条忙线程记 `Pid / Tid / ThreadState / CpuDeltaSec / Ratio` | L137–141 |
| 探针（辅判据，`-Probe` 开时） | `Probe-Sdk` 调 `node check_editor_sdk.mjs --json`，读 stdout 的 JSON → `ok`；`ok=false` 即判「探针失败」命中 | L164–194、L239–251 |
| 判定 | 主判据（忙线程非空）或 辅判据（探针失败）任一命中 → 命中；都未命中 → `healthy` | L253–280 |

### 2.2 关于 `ThreadState=Running`

- 实测命中线程 24088 的 `ThreadState` 为 `Running`（`-Status` 直接打印 `Running`；JSONL 中序列化为枚举数值 `2`，即 `Running`）。
- 需要如实说明：**脚本实现只按 `ratio ≥ 80` 过滤，`ThreadState` 仅记录、不作硬性过滤条件**；脚本头部注释（L20–24）已按此口径写明「ThreadState 仅记录」，与此一致。正常等 I/O 的 `Wait` 线程不会持续吃满 CPU，因此实测上二者一致。

### 2.3 `-Probe` 辅判据（探针失败）

**判定条件**（仅 `-Probe` 开启时生效；默认关）

| 探针结果 | 判定 | `probe` 字段 | 说明 |
|---|---|---|---|
| `ok=true` | 该判据不命中 | `ok` | 探针通过：`tools/list` 200 且 `tools/call get_pool_status` 200（< 1s） |
| `ok=false` | **判命中** | `FAIL:原因（reason 文本）` | 探针失败：`tools/call` 超时/不可达等情况（`check_editor_sdk.mjs` 自身已做 2 次短重试 150/300ms + 1 次长退避 3000ms，约 8s 窗口后仍失败才回 `ok=false`，不是一次抖动即判） |
| 探针跑不了 | 该判据不命中（不阻塞主判据） | `unavailable` | 找不到 `node`、找不到 `check_editor_sdk.mjs`、或输出不是可解析的 JSON |
| 未开 `-Probe` | 该判据不存在 | 空字符串 `""` | 行为与旧版完全一致 |

- 判定结果为「命中」时，即使本轮**没采到**空转线程也会触发（`result=probe-failed`）——用于补主判据的盲区：**空转发生在采样窗口之外**（采样瞬间线程恰好被换出/未完成调度）。
- 探针读的是 `check_editor_sdk.mjs --json` 的 **stdout JSON**（`ok` 字段）；stderr 的重试日志只丢弃、不当作失败依据。

**与其他判据的关系**

| 关系 | 说明 |
|---|---|
| 逻辑关系 | **或**：主判据（线程空转）∨ 辅判据（探针失败）任一命中 → 本轮命中 |
| 后续流程 | 命中后走**同一套**流程：DryRun（不加 `-Restart` 只报，exit 1）→ 冷却（同 PID 在 `-CooldownMin` 内不重复）→ 上限（同 `runId` 内 `-MaxRestarts`）→ 重启 |
| 命中来源 | jsonl 的 `by` 字段标明：`thread`（仅线程）/ `probe`（仅探针）/ `thread+probe`（两者都中）；`result` 保持既有枚举：线程命中 `busy-detected`，**仅**探针命中 `probe-failed` |
| 与 `-Restart` | 互不影响：`-Probe` 只决定「判不判命中」，`-Restart` 只决定「命中后杀不杀」 |
| 关闭方式 | 不传 `-Probe` 即完全回到主判据单判据（旧行为） |
| 误命中抑制 | `-Probe` 下「线程忙 + 探针 ok」不判命中（`busy-ignored`）——见 2.4 |

### 2.4 误命中抑制：`-Probe` 下的「高 CPU 但探针 ok」

**识别条件**（三条全满足才抑制；任一不满足即照常判命中）

| # | 条件 | 判定依据 |
|---|---|---|
| ① | 开了 `-Probe` | `probe` 字段非空（不是 `""`） |
| ② | 主判据命中：线程忙 | 忙线程列表非空（`ratio ≥ 80`） |
| ③ | 辅判据未命中：探针 `ok` | `probe = ok`（`tools/list` 200 且 `tools/call get_pool_status` 200，均 < 1s） |

**触发特征**（19:00–19:01 实测）

| 特征 | 实测样例 |
|---|---|
| CPU 占比在 80–110% 区间**阵发**波动（不是持续一条 100%）：同一 PID 相邻轮次时 `healthy` 时命中 | `TID 24508 104.7% state=Running probe=ok`；`TID 24508 81.2% state=Wait probe=ok` |
| `ThreadState` 多为 `Running`，偶见 `Wait`（采样毛刺） | 见上：同线程两态都出现过，故不作过滤条件（同 2.2） |
| 探针 `ok=true`、`elapsedMs` 正常（8–20ms 级） | `{"ok":true,...,"elapsedMs":11,...}` |
| 与「真卡死」的差别：真卡死时探针 `FAIL` | 18:45:38 `thread+probe`、18:45:50 `probe`（见 6.3） |

**需要排除的干扰因素**（这些**不抑制**，仍按原判命中）

| 干扰 | 为什么不能据此抑制 |
|---|---|
| 探针 `FAIL:原因（reason 文本）` | 工具调用真的被卡住（锁被占死）→ 属真卡死，照旧判 `busy-detected`（`by=thread+probe`） |
| 探针 `unavailable` | 探针没跑起来（无 node / 无脚本 / 输出非 JSON），**不是**「服务正常」的证据 → 按线程判命中（`by=thread`） |
| 未开 `-Probe` | 没有探针结论 → 无抑制，维持单线程判据（旧行为） |
| 仅探针失败命中（`busy=[]`） | 没有高 CPU 可抑制 → 照旧 `probe-failed`（`by=probe`） |
| `healthy`（`busy=[]` + 探针 `ok`） | 本来就不命中，不涉及抑制 |

**判定结果**

| result | 含义 | 退出码 |
|---|---|---|
| `busy-ignored` | 线程高占用但探针 ok → 视为正常重负载，**不判命中、不重启** | 0 |

- 日志行写 `result=busy-ignored`，并保留 `by=thread`、`probe=ok`、`busy` 原文（证据可查）；控制台输出「抑制命中：线程高占用（…）但探针 ok —— 视为正常重负载，不判命中」
- 抑制只发生在 `-Probe` 下；不传 `-Probe` 时行为与旧版完全一致

### 2.5 `-IgnoreTids` 白名单（2026-12-22 新增）

**背景（实测）**：editor_sdk PID 23608 的 TID 24340 长期占满近一核（累计 CpuSec 1882s，进程总 1899s；状态 `Running↔Wait` 反复切换、`WaitReason=Unknown`），但 39099 探针一直 `ok`。第二轮巡检 15 轮中它命中 1 次被抑制为 `busy-ignored`；整个 PID 生命周期 30 次采样里 `healthy 22 / busy-ignored 8`，**每一条 busy-ignored 都是同一个 TID 24340**（Ratio 93.8–104.7）。同一线程反复命中又在抑制后被丢弃，等于给日志造噪声，也容易被误读成「是不是该重启」。

**规则**：在**采样命中集合**（`Get-BusyThreads` 的输出）里，把 `Tid` 属于白名单的线程剔除，只对剩余线程判定主判据。

| 项 | 说明 |
|---|---|
| 参数 | `-IgnoreTids 24340`（单个）或 `-IgnoreTids "24340,3300"`（逗号分隔；也接受分号/空格分隔、多次传参） |
| 解析校验 | 启动时解析为去掉重复的正整数列表；含非正整数（如 `abc`、`0`、`-1`）立即报错退出：`IgnoreTids 含非法值 'abc'（须为正整数 TID，逗号分隔）`（退出码 1，未进入检测） |
| 不传 / 传空 | 关闭白名单，行为与改前完全一致 |
| 剔除后集合为空 | 本轮走 `healthy`（`result=healthy`、`busy=[]`），**不写** `busy-detected`，也不依赖 probe |
| 剔除后仍有其他忙线程 | 照常判命中（`busy` 只含剩余线程），`ignoredTids` 字段同时记录被剔除的线程 |
| jsonl 字段 | 新增 `ignoredTids`：`[{"Tid":24340,"Ratio":90}]`（只在有线程被剔除时出现；healthy / busy-ignored / busy-detected / restarted / restart-failed 行都带） |
| 控制台 | 命中剔除时后缀打印 ` ignoredTids=TID 24340 90%` |
| `-Status` | 白名单线程不计入空闲判定，并附注 `（白名单忽略：TID 24340 101.9%）` |

**边界（重要）**

| # | 边界 | 说明 |
|---|---|---|
| ① | 白名单是**线程级**的 | 只免去「这个 TID 把窗口占满」这一条；同一进程若还有别的线程占满、或探针 FAIL，仍照常判命中/重启——白名单不会让「整个进程免疫」 |
| ② | 只影响「命中判定」的输入端 | `busy-ignored` 抑制与 restart（冷却/上限/杀进程）流程不变 |
| ③ | 不持久化进 state | 是调用参数，换参数即换语义，便于每次巡检临时指定；`-Loop` 时每轮用同一份白名单 |
| ④ | 不做 TID 迭代提醒 | TID 在进程重启后会变（24340 只属于 PID 23608），重启后的新进程若出现新的空转线程，不会自动进入白名单——需重新用 `-Status` 看 TID 再传；若怀疑白名单线程本身是卡死根源，去掉参数即可恢复原判定 |

**实测（2026-12-22 22:0x–22:1x，PID 23608）**

| 场景 | 命令 | 结果 |
|---|---|---|
| 无白名单 | `guard_editor_sdk.ps1`（命中时） | `busy-detected`、`busy=[24340]`、`exit 1`（与改前一致） |
| 白名单命中 | `-IgnoreTids 24340` | `result=healthy`、`busy=[]`、`ignoredTids=[{"Tid":24340,"Ratio":90}]`；控制台 `无空转线程（healthy） ignoredTids=TID 24340 90%` |
| 白名单不匹配 | `-IgnoreTids 999999` | 照旧命中：`busy-detected`、`busy=[24340]`（该次 100.6% Running） |
| `-Probe` + 白名单不匹配 | `-IgnoreTids 999999 -Probe` | 照旧被抑制：`busy-ignored`、`by=thread`、`probe=ok` |
| `-Probe -Restart` + 白名单命中 | `-IgnoreTids 24340 -Probe -Restart` | `healthy`、`probe=ok`、无重启动作、`exit 0` |
| `-Status` | `-IgnoreTids 24340 -Status` | `healthy（白名单忽略：TID 24340 101.9%）` |
| 非法值 | `-IgnoreTids abc` | 启动报错、`exit 1` |
| 不传 | `guard_editor_sdk.ps1 -Status` | `TID 24340 104.7% Running`（旧行为不变） |

**踩过的坑（已修）**：`$ignoredField` 最初用 `@($ignored | ForEach-Object {...})` 构造——**单元素时 PowerShell 会把数组展开成一个 `PSCustomObject`**，其 `.Count` 取不到、`Add-Member` 随后静默不生效，导致 jsonl 一直写不出 `ignoredTids`、控制台也没有后缀。现已改为 `foreach` 累加显式数组，并在 `Add-Member` 处统一 `@($ignoredField)` 包裹。

### 2.6 判定与动作矩阵

| 条件 | 动作 | 日志 result | 退出码 |
|---|---|---|---|
| 找不到 `editor_sdk.exe` | 打印「未发现 editor_sdk.exe（可能未启动）」，不动作 | `no-editor-sdk` | 0 |
| 忙线程为空（且 `-Probe` 未开、或探针 `ok`、或探针 `unavailable`） | 打印 healthy，不动作 | `healthy` | 0 |
| 线程忙 + `-Probe` 开 + 探针 `ok` | 打印「抑制命中」，不动作（视为正常重负载，见 2.4） | `busy-ignored`（`by=thread`、`probe=ok`） | 0 |
| 仅探针失败命中（忙线程为空 + `-Probe` 探针 `ok=false`） | 与线程命中同样处理（DryRun / 重启） | `probe-failed`（`by=probe`） | 1（DryRun）/ 0 或 2（`-Restart`） |
| 忙线程非空（未抑制：未开 `-Probe` / 探针 `FAIL` / `unavailable`），未加 `-Restart` | 只打印判定与 DryRun 提示，不杀进程 | `busy-detected`（`by=thread` 或 `thread+probe`） | 1 |
| 命中且加 `-Restart`，同一 PID 在 `CooldownMin` 内已重启过 | 打印「冷却中」，跳过 | 不追加 | 0 |
| 命中且加 `-Restart`，同一 `runId` 内重启次数已达 `MaxRestarts` | 打印「已达上限，不再重启」，跳过 | 不追加 | 0 |
| 命中且加 `-Restart`，通过冷却与上限检查 | `Stop-Process -Force` 旧 PID → 等新 PID 出现 | 成功 `restarted`；失败 `restart-failed` | 成功 0；失败 2 |

## 三、参数与用法

### 3.1 参数表

| 参数 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `-Loop` | 开关 | 关 | 常驻模式：每 `IntervalSec` 跑一轮；单轮异常被捕获后继续下一轮（L343–346） |
| `-Restart` | 开关 | 关 | 允许真的 `Stop-Process`；不加即 DryRun（只报不杀） |
| `-Status` | 开关 | 关 | 只采样一次并打印各 editor_sdk 进程状态与最近重启信息，然后退出；优先级高于 `-Loop` / `-Restart`（L324–336） |
| `-IntervalSec` | 整数 | 60 | 常驻模式的轮询间隔（秒） |
| `-SampleMs` | 整数 | 1000 | 线程 CPU 采样窗口（毫秒）；`ratio` 以该窗口为分母 |
| `-CooldownMin` | 整数 | 10 | 同一 PID 两次重启的最小间隔（分钟） |
| `-MaxRestarts` | 整数 | 3 | 同一 `runId`（同一运行实例）内最多重启次数，防死循环 |
| `-WaitSec` | 整数 | 20 | 杀后等待新 PID 出现的秒数（每 500ms 轮询一次） |
| `-Probe` | 开关 | 关 | 启用**辅判据**：每轮调 `check_editor_sdk.mjs --json`，`ok=false` 即判命中（`probe-failed`）；`unavailable`（探针跑不了）不判命中；线程忙但探针 `ok` 时抑制命中（`busy-ignored`）。详见 2.3 / 2.4 |
| `-IgnoreTids` | 字符串数组（逗号分隔） | 空（关） | **TID 白名单**（2026-12-22 加）：命中集合里属于这些 TID 的线程从主判据剔除，只对剩余线程判定；被剔除的记入 jsonl 的 `ignoredTids`。线程级、只影响判定输入端，不持久化。详见 2.5 |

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

# 开探针辅判据（DryRun：只报不杀；探针失败也判命中）
powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Probe

# 常驻 + 探针辅判据 + 允许重启
powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Loop -Restart -Probe -IntervalSec 60

# TID 白名单：把已知空转噪声线程排除在主判据外（2026-12-22 加）
powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Status -IgnoreTids 24340
powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Probe -Restart -IgnoreTids 24340
# 多个 TID（逗号分隔）
powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Probe -Restart -IgnoreTids "24340,3300"

# 探针复核（只读）
node scripts/check_editor_sdk.mjs --json
```

### 3.3 退出码

| 退出码 | 含义 |
|---|---|
| 0 | 正常：无需重启（healthy / no-editor-sdk / busy-ignored）、已重启成功（restarted）、冷却或上限跳过、或 `-Status` 查看完毕 |
| 1 | 判定命中但未执行：`busy-detected` 或 `probe-failed`，且未加 `-Restart`（DryRun） |
| 2 | 重启失败（`restart-failed`）：`Stop-Process` 抛错，或 `WaitSec` 内未出现新 PID |

### 3.4 日志与状态文件

- `logs/editor-sdk-guard.jsonl`：每次判定追加一行压缩 JSON（`Append-Jsonl`，L159–162）。字段：

| 字段 | 说明 |
|---|---|
| `ts` | UTC 时间（ISO 8601，形如 `2026-12-19T09:46:15Z`） |
| `local` | 本机时间（`yyyy-MM-dd HH:mm:ss`） |
| `result` | `healthy` / `busy-ignored` / `busy-detected` / `probe-failed` / `restarted` / `restart-failed` / `no-editor-sdk` |
| `pid` | 被判定（或被重启）的 editor_sdk 进程号 |
| `by` | 仅命中相关行带：`thread`（线程命中）/ `probe`（仅探针命中）/ `thread+probe`（两者都中） |
| `busy` | 忙线程数组，元素为 `Pid / Tid / ThreadState / CpuDeltaSec / Ratio`；healthy 时为空数组。**经 `-IgnoreTids` 剔除后的剩余线程** |
| `probe` | 探针结果：`ok` / `FAIL:原因（reason 文本）` / `unavailable`；未开 `-Probe` 时为空字符串 `""` |
| `ignoredTids` | 仅当 `-IgnoreTids` 有线程被剔除时出现：`[{"Tid":24340,"Ratio":90}]`（`Tid` + 被剔除时的采样占比）；用于事后核对白名单确实生效 |

- `logs/editor-sdk-guard-state.json`：跨轮状态（`Read-State` / `Write-State`，L147–157），字段 `lastRestartAt`、`lastRestartPid`、`restarts`、`runId`。当前 `logs/` 下尚无此文件（首次 `-Restart` 写入后生成；读取缺省对象已含 `runId`）。
- 两个文件都在 `logs/` 下，`.gitignore` 第 54 行的 `logs/` 规则已忽略，不进版本库。
- `runId`：每次启动脚本生成 8 位随机串（L322），用于区分「本次运行」。

## 四、重启方式：只杀 editor_sdk，不杀 WorkBuddy 主进程

| 项 | 内容 |
|---|---|
| 守护关系 | WorkBuddy 的 daemon（TencentDocsEngine）守护 editor_sdk：其 spawn 记录见 `~/.workbuddy/logs/daemon.old.log` 的「spawning editor_sdk ... port=...」；杀掉 `editor_sdk.exe` 后由 daemon 自动拉起新进程 |
| 脚本动作 | `Restart-EditorSdk`（L196–220）：`Stop-Process -Id 旧PID -Force` → 每 500ms 查一次 `editor_sdk.exe`，直到出现进程号不等于旧 PID 的新进程，或超过 `WaitSec` |
| 只杀 editor_sdk | 杀的是按进程名找到的「被判定空转的那个 `editor_sdk.exe`」，代码中没有任何针对 WorkBuddy 主进程（`WorkBuddy-app.exe`）的停止动作 |
| 成功 | 新 PID 出现 → 追加 `restarted` 行，退出码 0 |
| 失败 | `Stop-Process` 抛错，或 `WaitSec` 内无新 PID → 提示「daemon 可能未自动拉起（需人工重启 WorkBuddy）」，追加 `restart-failed` 行，退出码 2；**不会**升级去杀主进程（杀主进程会丢当前会话，须人工批准） |
| 冷却 | 按 PID 判定：`lastRestartPid` 等于当前 PID 且距 `lastRestartAt` 不足 `CooldownMin` 分钟 → 跳过（L287–297） |
| 次数上限 | 仅当 `state.restarts ≥ MaxRestarts` 且 `state.runId` 等于本次 `runId` 时跳过（L298–303），即只在同一运行实例内生效（见 8.5） |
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
| 曾按脚本头部约定注册过名为 `EditorSdkGuard` 的计划任务 | `schtasks /Delete /TN "EditorSdkGuard" /F`（脚本注释 L75–76 给出的回退命令；本次整理环境无法查询该任务是否存在） |
| 回退脚本本身 | `git rm scripts/guard_editor_sdk.ps1` 后提交（该脚本未被其它代码引用） |
| 清理本地日志 | 删除 `logs/editor-sdk-guard.jsonl` 与 `logs/editor-sdk-guard-state.json`（非版本库文件，可随时删） |

## 六、验证结果（2026-12-19 实测）

### 6.1 总览

| 编号 | 验证项 | 命令或方式 | 实测结果 | 判定 | 证据来源 |
|---|---|---|---|---|---|
| V1 | 脚本静态检查 | 行数 / 字节 / BOM / PowerShell 语法解析 | 首次整理时 271 行、13,772 字节；纳入 `-Probe` 后 323 行、17,897 字节；补误命中抑制后 346 行、20,042 字节；UTF-8 BOM（`ef bb bf`）、解析 0 错 | 通过 | 只读复核 |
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
| V15 | `-Probe` 辅判据（线程命中 + 探针 ok） | `guard_editor_sdk.ps1 -Probe` | `判定命中（by=thread）—— 检出空转线程：TID 29144 104.7% state=Running probe=ok`；exit 1（DryRun） | 通过 | 实测输出；jsonl `by=thread` |
| V16 | `-Probe` 辅判据（探针失败、线程也命中） | `editor_sdk_port=1` + `-Probe` | `判定命中（by=thread+probe）—— … probe=FAIL:tools/list 超时/不可达（1ms）`；jsonl `by=thread+probe` | 通过 | 实测输出 |
| V17 | `-Probe` 辅判据（仅探针失败） | `editor_sdk_port=1` + `-Probe -SampleMs 400` | `判定命中（by=probe）—— 探针失败（-Probe 辅判据）：FAIL:tools/list 超时/不可达（2ms）`；jsonl `result=probe-failed`、`by=probe`、`busy=[]` | 通过 | 实测输出；jsonl 行见 6.3 |
| V18 | `-Probe` 关闭时行为不变 | `guard_editor_sdk.ps1`（不带 `-Probe`） | 仍输出 `无空转线程（healthy）`，无 `probe=` 后缀；exit 0 | 通过 | 实测输出（18:44:00） |
| V19 | 本版文档三件套重生成 | `md2docx_batch.py` + `md2pdf.py` | 标题绑定 27/27、目录域 True、缺失 0、覆盖 113% | 通过 | 实测输出 |
| V20 | 误命中抑制（线程忙 + 探针 ok） | `guard_editor_sdk.ps1 -Probe` | 输出「抑制命中：线程高占用（TID 24508 104.7% state=Running）但探针 ok —— 视为正常重负载，不判命中」；exit 0；jsonl `result=busy-ignored`、`by=thread`、`probe=ok`、`busy` 1 条 | 通过 | 实测（19:01:17 / 19:01:19） |
| V21 | 抑制不生效的三条路径 | 未开 `-Probe`；`editor_sdk_port=1 -Probe` | 未开 `-Probe` → `busy-detected`（`by=thread`）exit 1；探针 FAIL → `probe-failed`（`by=probe`）/ `busy-detected`（`by=thread+probe`）exit 1 | 通过 | 实测（19:01:35–19:01:56） |
| V22 | 本版文档三件套重生成 | `md2docx_batch.py` + `md2pdf.py` | 标题绑定 28/28、目录域 True、缺失 0、覆盖 112% | 通过 | 实测输出 |
| V23 | `-IgnoreTids` 白名单命中剔除 | `guard_editor_sdk.ps1 -IgnoreTids 24340`（PID 23608） | `result=healthy`、`busy=[]`、`ignoredTids=[{"Tid":24340,"Ratio":90}]`；控制台 `无空转线程（healthy） ignoredTids=TID 24340 90%`；exit 0 | 通过 | 实测（22:17:19 jsonl 行） |
| V24 | `-IgnoreTids` 不匹配 / 关闭时行为不变 | `-IgnoreTids 999999`；不带参数 | 不匹配：照旧 `busy-detected`、`busy=[24340]`、exit 1；不带参数：`-Status` 仍显示 `TID 24340 104.7% Running` | 通过 | 实测（22:17:52 jsonl 行、22:1x `-Status`） |
| V25 | `-IgnoreTids` 与 `-Probe` 组合 | `-IgnoreTids 999999 -Probe`；`-IgnoreTids 24340 -Probe -Restart` | 前者照旧 `busy-ignored`（`by=thread`、`probe=ok`）；后者 `healthy`、`probe=ok`、无重启、exit 0 | 通过 | 实测（22:18:04 jsonl 行） |
| V26 | `-IgnoreTids` 非法值与 `-Status` | `-IgnoreTids abc`；`-Status -IgnoreTids 24340` | 非法值启动报错 exit 1；`-Status` 显示 `healthy（白名单忽略：TID 24340 101.9%）` | 通过 | 实测输出 |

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

（`-Probe` 辅判据的三种命中形态，18:44–18:46 实测；进程退出码 DryRun 下均为 1）

```
[guard] 2026-12-19 18:44:02 判定命中（by=thread）—— 检出空转线程：TID 29144 104.7% state=Running probe=ok
[guard] 2026-12-19 18:45:38 判定命中（by=thread+probe）—— 检出空转线程：TID 29144 103.1% state=Running probe=FAIL:tools/list 超时/不可达（1ms）
[guard] 2026-12-19 18:45:50 判定命中（by=probe）—— 探针失败（-Probe 辅判据）：FAIL:tools/list 超时/不可达（2ms） probe=FAIL:tools/list 超时/不可达（2ms）
```

（`-Probe` 未命中或关闭时）

```
[guard] 2026-12-19 18:44:00 editor_sdk PID 19944 无空转线程（healthy）          ← 未开 -Probe，无 probe 后缀
[guard] 2026-12-19 18:46:16 editor_sdk PID 19944 无空转线程（healthy） probe=ok  ← 开 -Probe，探针 ok 不命中
```

### 6.3 看门狗日志摘录（`logs/editor-sdk-guard.jsonl`，节选）

> 说明：该日志是本地文件（`logs/` 已忽略），随每次 `-Probe` / `-Restart` 实测继续追加；此处只保留关键行，非全文。18:43 之后的 `by` / `probe` 字段为纳入 `-Probe` 辅判据后的新形态；19:01 的 `busy-ignored` 行为「误命中抑制」加入后的新形态（见 2.4）。

```jsonl
{"ts":"2026-12-19T09:46:15Z","local":"2026-12-19 17:46:15","result":"busy-detected","pid":19272,"busy":[{"Pid":19272,"Tid":24088,"ThreadState":2,"CpuDeltaSec":1,"Ratio":100}]}
{"ts":"2026-12-19T09:46:22Z","local":"2026-12-19 17:46:22","result":"busy-detected","pid":19272,"busy":[{"Pid":19272,"Tid":24088,"ThreadState":2,"CpuDeltaSec":1.06,"Ratio":106.2}]}
{"ts":"2026-12-19T09:46:44Z","local":"2026-12-19 17:46:44","result":"healthy","pid":10628,"busy":[],"probe":""}
{"ts":"2026-12-19T10:14:20Z","local":"2026-12-19 18:14:20","result":"busy-detected","pid":10628,"busy":[{"Pid":10628,"Tid":2424,"ThreadState":2,"CpuDeltaSec":1.02,"Ratio":101.6}]}
{"ts":"2026-12-19T10:14:28Z","local":"2026-12-19 18:14:28","result":"restarted","pid":10628,"busy":[{"Pid":10628,"Tid":2424,"ThreadState":2,"CpuDeltaSec":1.02,"Ratio":101.6}]}
{"ts":"2026-12-19T10:44:00Z","local":"2026-12-19 18:44:00","result":"healthy","pid":19944,"busy":[],"probe":""}
{"ts":"2026-12-19T10:45:33Z","local":"2026-12-19 18:45:33","result":"busy-detected","pid":19944,"by":"thread","busy":[{"Pid":19944,"Tid":29144,"ThreadState":2,"CpuDeltaSec":1.05,"Ratio":104.7}],"probe":"ok"}
{"ts":"2026-12-19T10:45:38Z","local":"2026-12-19 18:45:38","result":"busy-detected","pid":19944,"by":"thread+probe","busy":[{"Pid":19944,"Tid":29144,"ThreadState":2,"CpuDeltaSec":1.03,"Ratio":103.1}],"probe":"FAIL:tools/list 超时/不可达（1ms）"}
{"ts":"2026-12-19T10:45:50Z","local":"2026-12-19 18:45:50","result":"probe-failed","pid":19944,"by":"probe","busy":[],"probe":"FAIL:tools/list 超时/不可达（2ms）"}
{"ts":"2026-12-19T10:46:08Z","local":"2026-12-19 18:46:08","result":"healthy","pid":19944,"busy":[],"probe":"ok"}
{"ts":"2026-12-19T10:46:18Z","local":"2026-12-19 18:46:18","result":"busy-detected","pid":19944,"by":"thread","busy":[{"Pid":19944,"Tid":29144,"ThreadState":2,"CpuDeltaSec":1.06,"Ratio":106.2}],"probe":"ok"}
{"ts":"2026-12-19T10:46:44Z","local":"2026-12-19 18:46:44","result":"restart-failed","pid":19944,"by":"thread","busy":[{"Pid":19944,"Tid":29144,"ThreadState":2,"CpuDeltaSec":1.06,"Ratio":106.2}],"probe":"ok"}
{"ts":"2026-12-19T11:01:17Z","local":"2026-12-19 19:01:17","result":"busy-ignored","pid":26852,"by":"thread","busy":[{"Pid":26852,"Tid":24508,"ThreadState":2,"CpuDeltaSec":1.05,"Ratio":104.7}],"probe":"ok"}
{"ts":"2026-12-19T11:01:19Z","local":"2026-12-19 19:01:19","result":"busy-ignored","pid":26852,"by":"thread","busy":[{"Pid":26852,"Tid":24508,"ThreadState":5,"CpuDeltaSec":0.81,"Ratio":81.2}],"probe":"ok"}
{"ts":"2026-12-19T11:01:35Z","local":"2026-12-19 19:01:35","result":"busy-detected","pid":26852,"by":"thread","busy":[{"Pid":26852,"Tid":24508,"ThreadState":2,"CpuDeltaSec":1.06,"Ratio":106.2}],"probe":""}
{"ts":"2026-12-19T11:01:41Z","local":"2026-12-19 19:01:41","result":"probe-failed","pid":26852,"by":"probe","busy":[],"probe":"FAIL:tools/list 超时/不可达（1ms）"}
{"ts":"2026-12-19T11:01:46Z","local":"2026-12-19 19:01:46","result":"busy-detected","pid":26852,"by":"thread+probe","busy":[{"Pid":26852,"Tid":24508,"ThreadState":2,"CpuDeltaSec":1.09,"Ratio":109.4}],"probe":"FAIL:tools/list 超时/不可达（0ms）"}
```

| 时刻（local） | result | pid | 读法 |
|---|---|---|---|
| 17:46:15 | `busy-detected` | 19272 | 线程 24088：`ThreadState=2`（Running），1s 采样窗口内 CPU 增量 1.00s，ratio 100% |
| 17:46:22 | `busy-detected` | 19272 | 同线程 24088：CPU 增量 1.06s（计时误差等使 ratio 略超 100%），ratio 106.2% |
| 17:46:44 | `healthy` | 10628 | 新 PID 10628 无忙线程；未开 `-Probe`，`probe` 为空字符串 |
| 18:14:20 | `busy-detected` | 10628 | 新 PID 10628 上线约 28 分钟后再次空转：TID 2424，ratio 101.6%（`ThreadState=2`） |
| 18:14:28 | `restarted` | 10628 | 修复 runId 后首次真重启：旧 10628 → daemon 拉起 19984；state 文件同期写出 |
| 18:44:00 | `healthy` | 19944 | 未开 `-Probe` 的默认轮：无忙线程、`probe` 为空字符串（V18） |
| 18:45:33 | `busy-detected` | 19944 | 开 `-Probe`：线程命中、探针 ok → `by=thread`、`probe=ok`（V15） |
| 18:45:38 | `busy-detected` | 19944 | 线程命中 + 探针失败（端口指到 1 强制失败）→ `by=thread+probe`（V16） |
| 18:45:50 | `probe-failed` | 19944 | 线程未命中（`busy=[]`）+ 探针失败 → 仅辅判据命中，`by=probe`（V17） |
| 18:46:08 | `healthy` | 19944 | 开 `-Probe` 且探针 ok、线程未命中 → `probe=ok`，不命中 |
| 18:46:18 | `busy-detected` | 19944 | `-Restart -Probe` 实测：线程命中（103.1→106.2%），`probe=ok` |
| 18:46:44 | `restart-failed` | 19944 | 该次重启：daemon 在 `-WaitSec 25` 内未拉起新 PID → 记失败（exit 2）；**随后 18:47:41 daemon 仍拉起 PID 26852**（延迟约 83s，见 8.16） |
| 19:01:17 | `busy-ignored` | 26852 | **误命中抑制**：TID 24508 104.7% + `probe=ok` → 不判命中、exit 0（V20） |
| 19:01:19 | `busy-ignored` | 26852 | 同线程 `ThreadState=5`（Wait）81.2% + `probe=ok` → 抑制（Wait 毛刺亦触发抑制） |
| 19:01:35 | `busy-detected` | 26852 | 未开 `-Probe`（`probe=""`）+ 线程 106.2% → 照旧命中（不抑制，V21） |
| 19:01:41 | `probe-failed` | 26852 | 探针 FAIL（端口指 1）+ `busy=[]` → 辅判据命中（不受抑制影响） |
| 19:01:46 | `busy-detected` | 26852 | 探针 FAIL + 线程 109.4% → `by=thread+probe`，**不**抑制（探针失败=真卡死） |

> 说明（更新于 18:14 二次实测）：17:46 的 3 行中没有 `result=restarted` 行，与「state 缺 `runId` 字段」的坑吻合（见 7.2）——重启成功后写 state 时抛错，未及追加 `restarted` 行、也未写出 state 文件。补 `runId` 后，18:14 再次实测复现了完整闭环：`busy-detected` → `restarted` 行入库 → `logs/editor-sdk-guard-state.json` 写出（`lastRestartPid=10628`、`restarts=1`、`runId=5e3694f5`）→ 新 PID 19984 上线 → 探针 `ok=true`（9ms）。
>
> 18:46 这次 `restart-failed` 说明了另一件事：`-WaitSec`（默认 20s）只是**本进程的等待上限**，不是「daemon 不会拉起」的结论——daemon 实际在 18:47:41 拉起了 PID 26852（延迟约 83 秒），之后探针 `ok=true`（8–10ms）。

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
- 修复：参数改名——`Get-BusyThreads` 用 `$ProcId`（L122），`Restart-EditorSdk` 用 `$OldPid`（L197，`Stop-Process -Id $OldPid` 于 L200）；全文不再对 `$Pid` 赋值（整理时复核：脚本中已无 `$Pid` 引用）。
- 复核：整理时用 PowerShell 语法解析器只读检查，无语法错误（V1）。

### 7.2 state 对象缺 `runId` 字段

- 现象：`logs/editor-sdk-guard-state.json` 的 state 对象没有 `runId` 字段时，`$state.runId = $script:runId`（L308）在 `$ErrorActionPreference = 'Stop'` 下抛错，导致重启成功后写 state 与追加 `restarted` 日志行的代码（L305–318）走不到。
- 修复：`Read-State` 的缺省对象补齐 `runId = $null`（L151）——无 state 文件或读取失败时，返回含 4 个字段的完整对象。
- 残留边界：若磁盘上已存在**缺 `runId` 的旧格式 state 文件**，`Read-State` 会原样返回它，L308 仍会抛错；当前 `logs/` 下没有该文件。遇此情况删除 `logs/editor-sdk-guard-state.json` 即可（见 8.8）。

## 八、已知限制与注意事项

1. **判据只看单窗口 CPU 占比，可能误报正常重负载**：单线程短时重计算（如文档转换、排版）也会让 `ratio ≥ 80`。应先用 `-Status` 或默认 DryRun 确认；排查中还发现新 PID 10628 上出现过另一个高占用线程 TID 2424，但探针全部 `ok`、并非卡死——说明「高 CPU 线程」不等于「卡死」，重启前应结合 `check_editor_sdk.mjs --json` 的 `ok` 判断。**现在可选 `-Probe` 把探针纳入判据（见 2.3）**：不传时仍是线程单判据；传了则「线程命中 或 探针失败」任一命中即算命中。
2. **`ThreadState=Running` 仅记录、未作为过滤条件**：脚本头部注释（L20–24）已按代码口径写明「只按 ratio 过滤、ThreadState 仅记录」；实际代码（L136–141）只判 `ratio ≥ 80`。阅读与使用请以代码口径为准。
3. **`-Probe` 已成为辅判据，但只影响「判命中」**：`-Probe` 时探针 `ok=false` 即判命中（`probe-failed`），与线程命中同走 DryRun / 冷却 / 上限 / 重启；`probe=unavailable`（找不到 `node` / 找不到 `check_editor_sdk.mjs` / 输出无法解析）**不判命中**，此时只有主判据生效。不传 `-Probe` 时旧行为完全不变（`probe` 字段为空字符串）。
4. **没有 `-DryRun` 这个参数**：头部注释里的 `--DryRun`、`--probe`、`--CooldownMin` 等是说明性写法；PowerShell 实际参数是单横线（`-Restart`、`-Probe`、`-CooldownMin` 等），DryRun 是「不加 `-Restart`」的默认行为；传 `-DryRun` 会因脚本没有该参数而报参数绑定错误。
5. **`MaxRestarts` 只在同一运行实例内生效**：`state.restarts` 跨运行累计、不复位；上限判断带 `state.runId -eq $script:runId` 条件（L299），而每次启动都是新 `runId`（L322）。因此它只拦得住 `-Loop` 常驻进程内的连续重启；单次调用每次都会重新判定。`-Status` 里的「累计 N 次」也是累计值。
6. **冷却按 PID 判定**：冷却是「同一 PID 在 `CooldownMin` 内不重复重启」；重启后是新 PID，若新 PID 又被判空转，会立即重启（不拦），这是有意的。另外冷却与上限跳过时退出码为 0，与 healthy 相同——需看日志或控制台输出区分。
7. **重启失败时 state 仍会更新，且不升级处理**：只要执行到 `Restart-EditorSdk`，无论成败都写 `lastRestartAt / lastRestartPid / restarts+1`（L305–310）；失败只记 `restart-failed`、退出码 2，需人工重启 WorkBuddy（会丢当前会话）。
8. **旧格式 state 文件会触发异常**：见 7.2；无 state 文件时走缺省对象，正常。单次模式下 `Invoke-Round` 外没有 try/catch，写 state 抛错会直接终止进程；`-Loop` 模式有 try/catch 包裹（L344），只丢本轮。
9. **无单例保护**：同时跑多个 `-Loop` 或多个 `-Restart` 会各自判定、各自写日志，甚至重复杀进程；同一时间只应保留一个常驻实例。
10. **多进程时只看第一个**：`Get-EditorSdk` 返回多个 `editor_sdk.exe` 时，单轮判定取第一个；`-Status` 会逐个显示。
11. **平台与编码**：仅适用于 Windows + PowerShell 5.1 及以上；脚本为 UTF-8 **带 BOM**（PS 5.1 解析中文注释所必需）、CRLF。后续修改请保持 BOM 与 CRLF，不要存成无 BOM UTF-8。
12. **日志不入库**：`logs/` 被 `.gitignore` 忽略，`editor-sdk-guard.jsonl` 与 state 文件只在本机；本文档的摘录是当时的证据留存。看门狗本身不清理旧日志，长期 `-Loop` 需自行轮转。
13. **看门狗不治本**：它只做「检测 + 重启」，不修 editor_sdk 自身的空转缺陷；根因在 WorkBuddy 侧 editor_sdk 进程，不在本仓库代码内。
14. **editor_sdk 恢复后仍会再次空转**：18:14 实测新 PID 10628 上线约 28 分钟后再次出现空转线程（TID 2424）——同一进程版本的「空转」可复现，看门狗需常驻（`-Loop -Restart`）才拦得住；单次重启只是临时恢复。
15. **watch 在失败重置后会删已补的 docx（已修）**：`watch_md2docx` 的 `docxAlreadyDelivered()` 原判据「`alert` 非空 且 `alertedForRound` 非空」——一次失败会把 `alertedForRound` 清回 null，于是成功轮 `keepDocx=false` 把已补 docx 删掉（18:0x 实测 `verify_all` 报缺 1 个文件）。已改为「只要 `alert` 非空就永不再删」并重启 watch 生效；本节成文后该修复已提交（见提交信息）。
16. **`-WaitSec` 只是本进程的等待上限：`restart-failed` 不等于 daemon 不会拉起**：18:46:18 本次 `-Restart -Probe` 杀掉 19944 后，`-WaitSec 25` 内没等到新 PID → 记 `restart-failed`、exit 2；但 daemon 在 **18:47:41** 拉起了 PID 26852（延迟约 83 秒），之后探针 `ok=true`（8–10ms）。历史延迟：8s（17:46）、15s（18:28）、83s（18:47）。所以看到 `restart-failed` 先等 1–2 分钟再复查进程/探针，不要立刻重复 `-Restart`（旧 PID 已死，重跑只会变成「找不到 editor_sdk」）。另外 `restart-failed` 后 state 仍记了 `lastRestartPid=19944`、`restarts+1`（见第 7 条），新 PID 26852 与旧 PID 不同，冷却不拦。
17. **`-Probe` 读探针 JSON 需要正确的编码**：`check_editor_sdk.mjs` 输出 UTF-8；PS 5.1 默认按控制台代码页（汉字 Windows 为 GBK）解码原生命令输出，中文 `reason` 会被拆坏、连带吞掉 JSON 引号导致解析失败 → 被误判成 `unavailable`（18:44 实测踩到）。已在 `Probe-Sdk` 内临时把 `[Console]::OutputEncoding` 切 UTF-8、读完即恢复（L176–186）。若以后在不同运行环境（无控制台/重定向）看到 `probe=unavailable`，先单独跑 `node scripts/check_editor_sdk.mjs --json` 确认输出是否为合法 JSON。
18. **误命中抑制不是「白名单」，有真实代价**：`-Probe` 下「线程忙 + 探针 ok」会被判 `busy-ignored` 而不重启。若 editor_sdk 处于「探针能通、但某个具体工具已卡」的半坏状态，且线程恰好高占用，则会被抑制、看门狗不会动手——此时应看 `-Status` 与 `busy-ignored` 行（`busy` 原文仍在日志里），必要时手动 `check_editor_sdk.mjs --json` 或加 `-Restart` 一次重启。抑制按**单轮**判定，没有「连续 N 轮才抑制」的次数门槛；若需要更保守，可只开主判据（不传 `-Probe`）。
19. **`-IgnoreTids` 是线程级白名单，不是「进程免疫」**：只免去「这个 TID 把窗口占满」这一条。同一进程若还有别的线程占满、或探针 FAIL，仍照常判命中/重启；`busy-ignored` 抑制与 restart 流程不受影响。TID 在进程重启后会变（24340 只属于 PID 23608），新进程若出现新的空转线程不会自动进名单——需重新用 `-Status` 看 TID 再传；若怀疑白名单线程本身是卡死根源，去掉参数即恢复原判定。详见 2.5。

## 九、相关文件清单

| 路径 | 角色 | 版本库 |
|---|---|---|
| `scripts/guard_editor_sdk.ps1` | 看门狗本体（UTF-8 BOM / CRLF；`bffba40` 新增 → `2d38582` 注释对齐 → `5731c43` 纳入 `-Probe` 辅判据 → `9704227` 补误命中抑制 → `278b0dd` / `2409d49` / `32df9f9` 修复 → 2026-12-22 加 `-IgnoreTids` 白名单） | 已入库 |
| `scripts/check_editor_sdk.mjs` | editor_sdk 只读探针：`tools/list` 与 `tools/call get_pool_status` 都 200 才算可用；默认 1s 超时，短退避 150/300ms、长退避 3000ms；`--json` 输出 `ok / port / elapsedMs / listStatus / callStatus / retries / longRetries / reason` | 已入库 |
| `scripts/watch_md2docx_20261219.mjs` | md 转 docx 的 30s 轮询 watch：探针通过并连续 2 轮成功即触发 `[REMIND]` 并走正式链路补 docx | 已入库 |
| `scripts/md2docx_batch.py` | 正式转换入口：md → HTML → 调插件 `convert_doc.py`（经 editor_sdk）生成 docx；成功判据为 `convert_doc` 退出码 0 且 docx 为本次新生成 | 已入库 |
| `scripts/verify_all_20261207.mjs` | 综合体检；`--skip-tests` 为 24 项 PASS 的入口 | 已入库 |
| `scripts/check_eol_convention.mjs` | 行尾约定校验（对照 `.gitattributes`） | 已入库 |
| `scripts/hooks/pre-push-check.sh` | pre-push 检查（7 组：pushstate / eol / docs / defs / v2api / comment / sideeffect） | 已入库 |
| `logs/editor-sdk-guard.jsonl` | 看门狗判定日志（关键行见 6.3 摘录；含 `by` / `probe` / `ignoredTids` 字段） | 本地，已忽略 |
| `logs/editor-sdk-guard-state.json` | 看门狗冷却与重启计数状态（脚本运行时生成；现有 `lastRestartPid` / `restarts` / `runId`） | 本地，已忽略 |
| `logs/md2docx-watch.jsonl`、`logs/md2docx-watch-state.json` | watch 轮次日志与状态（第 660–663 轮证据，见 6.4） | 本地，已忽略 |
| `.workbuddy/memory/2026-12-18.md` | 排查记忆；含「2026-12-19 17:4x editor_sdk 空转定位（TID 24088）+ guard_editor_sdk.ps1 看门狗」小节 | 已入库（`bffba40`） |
| `docs/说明_docs_diff自检去editor_sdk依赖_20261219_v1.md` | 同日关联说明：第八节「watch 恢复后的完整流程」 | 已入库 |
| `.gitattributes` | 行尾约定：`*.md text eol=crlf`、`*.ps1 text eol=crlf` | 已入库 |
| `.gitignore` | 第 54 行 `logs/`，看门狗日志与状态文件不入库 | 已入库 |

---

> 状态：已完成（md + docx + pdf 三件套）· 验证：V1–V26 如 6.1 所列 · 脚本提交：`bffba40`（新增）、`2d38582`（注释对齐）、`5731c43`（`-Probe` 纳入判据）、`9704227`（误命中抑制）、`278b0dd` / `2409d49` / `32df9f9`（看门狗修复）、2026-12-22（`-IgnoreTids` 白名单）
