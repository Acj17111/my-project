# 验证报告 · editor_sdk 看门狗重启后「真的起来」确认（2026-12-24）

| 项 | 内容 |
|---|---|
| 日期 | 2026-12-24 17:35 ~ 17:38（GMT+8） |
| 对象 | `scripts/guard_editor_sdk.ps1`（`-Loop -Restart -Probe -IntervalSec 60`）+ 计划任务 `EditorSdk-Guard-Autostart` |
| 关联 | `aae1c9b`（曾去掉 `-Restart`，只检测不重启）→ `6d96805`（恢复 `-Restart` 自动重启） |
| 结论 | ✅ **通过**：guard 检出空转后自动重启 editor_sdk 成功，新 PID 13188 稳定可用 |

---

## 一、背景

guard 是 editor_sdk 的看门狗：每 60s 采样线程 CPU，命中空转（ratio ≥ 80% 且 Running）或探针失败就重启 editor_sdk。

「重启成功」不能只看杀掉了旧进程——要确认 **editor_sdk 真的被拉起、真的可用、能稳定住**。本次就是跑一遍完整的确认。

判定「起来了」需要四层证据（缺一不可）：

| 步骤 | 看什么 | 通过标准 |
|---|---|---|
| ① guard 日志 `restarted` | `newPid` 非 null | 不是 `restart-failed` |
| ② 探针 | `tools/list` + `get_pool_status` 都 200 且 <1s | 真可用（不是进程在但调用全卡） |
| ③ 后续 `healthy` | `pid == newPid`、`busy: []`，连续 ≥2 轮 | 稳定 |
| ④ 进程 | `editor_sdk.exe` PID == newPid、StartTime 对得上 | 进程实存 |

---

## 二、实测过程（2026-12-24 17:35 ~ 17:38）

### 2.1 时间线（正好抓到一次真实重启）

```
17:35:33  busy-detected  pid=33932        ← guard 检出空转线程
17:35:40  restarted      pid=33932 → newPid=13188   ← 自动重启成功（7 秒内）
17:36:41  healthy        pid=13188        ← 下一轮 healthy
17:37:42  healthy        pid=13188        ← 再下一轮仍 healthy，busy=[]
17:38:49  ✓ 探针可用（tools/list 200 + get_pool_status 200，23ms）
```

对应 jsonl 原文（`logs/editor-sdk-guard.jsonl`）：

```json
{"ts":"...09:35:33Z","local":"2026-12-24 17:35:33","result":"busy-detected","pid":33932,"by":"thread",...}
{"ts":"...09:35:40Z","local":"2026-12-24 17:35:40","result":"restarted","pid":33932,"newPid":13188,"by":"thread",...}
{"ts":"...09:36:41Z","local":"2026-12-24 17:36:41","result":"healthy","pid":13188,"busy":[],"probe":"unavailable"}
{"ts":"...09:37:42Z","local":"2026-12-24 17:37:42","result":"healthy","pid":13188,"busy":[],"probe":"unavailable"}
```

### 2.2 四层证据逐项核对

| 步骤 | 结果 |
|---|---|
| ① `restarted` 事件 | ✅ `newPid=13188`（非 null）——重启确实拿到了新 PID |
| ② 探针 | ✅ `✓ editor_sdk 可用（端口 39099）：tools/list 200 + get_pool_status 200（23ms）` |
| ③ 后续 healthy | ✅ 17:36:41 与 17:37:42 两轮 `healthy pid=13188 busy=[]` |
| ④ 进程 | ✅ `editor_sdk.exe  PID 13188`（StartTime 与重启时刻一致） |

---

## 三、结论

- guard（`-Loop -Restart -Probe -IntervalSec 60`）在 17:35 检出 editor_sdk 空转后**自动重启成功**，新进程 **PID 13188** 正常起来；
- 探针 `tools/list` + `get_pool_status` 都 200、23ms —— **功能可用**（非「进程在但调用全卡」）；
- 重启后连续 **2 轮 `healthy`**、`busy: []` —— **稳定**；
- 进程 PID 与 `newPid` 一致。

即：**「guard 卡死重启后 editor_sdk 真的起来」四层确认全部通过。当前 editor_sdk = PID 13188，健康运行中。**

---

## 四、附：判定要点（下次复核照此）

1. **看 `restarted` 的 `newPid` 非空**，别只看 result=restarted；
2. **探针必须两项都 200 且 <1s**（`tools/list` 200 但 `tools/call` 超时 = 假活，历史上出现过）；
3. **下一轮起连续 `healthy` 且 pid==newPid、busy=[]** 才算稳定；若下一轮又 `busy-detected`，说明新进程也不稳；
4. 进程 PID 与 `newPid` 对得上；
5. 注意冷却/上限：`10 分钟内已重启过 PID xxx（冷却中）`、`本次运行已重启 3 次（上限 3），不再重启` —— 这两条出现时说明当段不会自动恢复。
