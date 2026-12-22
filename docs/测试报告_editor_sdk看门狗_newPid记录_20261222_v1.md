# 测试报告 · editor_sdk 看门狗 newPid 记录（含等待循环主动探测）

| 项 | 内容 |
|---|---|
| 日期 | 2026-12-22 20:31 |
| 对象 | `scripts/guard_editor_sdk.ps1` 的 `Restart-EditorSdk` / `Invoke-Round` |
| 关联提交 | `32df9f9`（newPid 记录）、`2409d49`（等待循环主动探测 39099）、`278b0dd`（WaitSec 60、失败不写 state） |
| 结论 | ✅ **通过**：newPid 写入 jsonl 且与真实进程 PID 一致；新进程可用 |

---

## 一、被测改动（简述）

1. **`278b0dd`**：`WaitSec` 20→60 秒；`restart-failed` 不再写 state（原：失败也写 → 冷却 10 分钟 + 消耗重启计数）。
2. **`2409d49`**：`Restart-EditorSdk` 等待循环里每 ~2 秒调一次 `Probe-Sdk`（node `check_editor_sdk.mjs --json` 探 39099）→ 触发 daemon 拉起新进程。
3. **`32df9f9`**：`Restart-EditorSdk` 返回 `[int]` 新 PID（失败 `$null`）；`restarted` 行新增 **`newPid`** 字段；`restart-failed` 行 `newPid = $null`。

---

## 二、测试过程（2026-12-22 20:28 ~ 20:31）

### 2.1 首次验证（20:28）

```
20:28:48 判定命中（by=thread）—— TID 11076 106.2% state=Running
20:28:48 重启 editor_sdk（旧 PID 26200）...
20:28:57 editor_sdk 探测成功（探针 ok）—— 新进程在位
20:28:58 editor_sdk 已重启：新 PID 1664
EXIT=0   耗时 11.9s
```

jsonl（第 96 行）：

```json
{"ts":"2026-12-22T12:28:58Z","local":"2026-12-22 20:28:58","result":"restarted",
 "pid":26200,"newPid":1664,"by":"thread",
 "busy":[{"Pid":26200,"Tid":11076,"ThreadState":2,"CpuDeltaSec":1.06,"Ratio":106.2}],"probe":""}
```

### 2.2 完整测试（20:30）

同一 session 循环 `-Restart`，第 1 轮即命中并重启成功：

```
20:30:43 判定命中（by=thread）—— TID 4660 92.2% state=Running
20:30:43 重启 editor_sdk（旧 PID 1664）...
20:30:52 editor_sdk 探测成功（探针 ok）—— 新进程在位
20:30:53 editor_sdk 已重启：新 PID 19680
EXIT=0
```

jsonl（第 100 行）：

```json
{"ts":"2026-12-22T12:30:53Z","local":"2026-12-22 20:30:53","result":"restarted",
 "pid":1664,"newPid":19680,"by":"thread",
 "busy":[{"Pid":1664,"Tid":4660,"ThreadState":2,"CpuDeltaSec":0.92,"Ratio":92.2}],"probe":""}
```

---

### 2.3 第二次完整测试（20:34，确认没漏）

```
20:34:04 判定命中（by=thread）—— TID 21728 104.7% state=Running
20:34:04 重启 editor_sdk（旧 PID 19680）...
20:34:13 editor_sdk 探测成功（探针 ok）—— 新进程在位
20:34:14 editor_sdk 已重启：新 PID 23608
EXIT=0
```

jsonl（第 102 行）：

```json
{"ts":"2026-12-22T12:34:14Z","local":"2026-12-22 20:34:14","result":"restarted",
 "pid":19680,"newPid":23608,"by":"thread",
 "busy":[{"Pid":19680,"Tid":21728,"ThreadState":2,"CpuDeltaSec":1.05,"Ratio":104.7}],"probe":""}
```

---

## 三、一致性核对（关键）

| 项 | 值 | 结果 |
|---|---|---|
| jsonl `newPid`（20:30 那次） | **19680** | — |
| 真实进程 `editor_sdk.exe` PID（tasklist） | **19680** | ✅ 一致 |
| jsonl `pid`（旧 PID） | 1664 | ✅ 与旧进程一致 |
| 新 PID 可用性 | `check_editor_sdk.mjs` → `✓ 可用`（tools/list 200 + get_pool_status 200，9ms） | ✅ |
| state | `restarts` 12→13、`lastRestartPid`=1664、`runId`=e23e4c1f | ✅ 更新 |
| **20:34 复测** jsonl `newPid` | **23608** | — |
| 20:34 真实进程 PID | **23608** | ✅ 一致 |
| 20:34 新 PID 可用性 | `check_editor_sdk.mjs` → `✓ 可用`（11ms） | ✅ |
| 20:34 state | `restarts` 13→14、`lastRestartPid`=19680、`runId`=af779c4b | ✅ 更新 |

**结论**：`newPid` 与真实重启后的进程 PID 完全一致；`pid` 记录的是被杀的旧 PID。**连续 2 次完整测试（20:30 / 20:34）均通过**（同时 20:28 那次也一致，共 3 条 newPid 记录）。

**结论**：`newPid` 与真实重启后的进程 PID 完全一致；`pid` 记录的是被杀的旧 PID。

---

## 四、jsonl 字段说明（新增）

| 字段 | 含义 | 示例 |
|---|---|---|
| `result` | `restarted` / `restart-failed` | `restarted` |
| `pid` | **旧** PID（被杀的那个） | `1664` |
| `newPid` | **新** PID（重启后起来的）；失败为 `null` | `19680` |
| `by` | 命中来源：`thread` / `thread+probe` / `probe` | `thread` |
| `busy` | 命中的空转线程详情（Tid/ThreadState/Ratio） | — |
| `probe` | 探针结论（`ok` / `FAIL:...` / `unavailable` / `''`） | `""`（未开 -Probe） |

---

## 五、历史数据（logs/editor-sdk-guard.jsonl 至今）

| result | 次数 |
|---|---:|
| busy-detected | 38 |
| healthy | 32 |
| busy-ignored | 10 |
| restarted | 9 |
| restart-failed | 6 |
| probe-failed | 3 |
| no-editor-sdk | 3 |
| **合计** | **101 行** |

含 `newPid` 的记录（本次新增字段后）：

| 时间 | result | pid（旧） | newPid（新） |
|---|---|---|---:|
| 20:28:58 | restarted | 26200 | 1664 |
| 20:30:53 | restarted | 1664 | 19680 |
| 20:34:14 | restarted | 19680 | 23608 |

---

## 六、遗留说明

1. **`-Probe` 模式的 60s 等待路径未直接测到**：需要「探针 FAIL（真卡死）」才会命中；当前 editor_sdk 健康、探针 ok → 只走 `busy-ignored`（高 CPU 但探针 ok 被抑制）或 `healthy`。
   代码上 `-Probe` 命中与 `thread` 命中**共用同一个 `Restart-EditorSdk`**（同一段等待循环），所以本次对等待循环的验证（20:28、20:30、20:34 三次）对其同样适用。
2. `newPid` 仅在本轮重启成功时写入；`restart-failed` 行为 `newPid = null`。

---

## 七、关联文件

- 脚本：`scripts/guard_editor_sdk.ps1`
- 日志：`logs/editor-sdk-guard.jsonl`（101 行）、`logs/editor-sdk-guard-state.json`
- 提交：`32df9f9`、`2409d49`、`278b0dd`
- 相关：`scripts/check_editor_sdk.mjs`（探针/可用性）、`scripts/check_editor_sdk_version_20261222.mjs`
