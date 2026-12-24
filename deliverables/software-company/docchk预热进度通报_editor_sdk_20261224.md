# docs 内容检查预热（docchk）进度通报 · 致 editor_sdk

> 生成时间：2026-12-24 09:48（GMT+8）
> 用途：进度通报与协作约定（转发给 editor_sdk / 相关协作方）
> 数据来源：`tmp_loop.log`、`tmp_serial.log`、`output/docchk_cache.json`

## 一、当前进度

- **缓存条数：56 / 217**（核对时间 09:47–09:48）。
- 后台 loop 任务正在运行：本轮（round 0）于 09:41:08 启动，预算 25 分钟，日志写入 `tmp_loop.log`。
- 待处理：161 份。

## 二、连续 SKIP 未落缓存的原因

- 在 editor_sdk 不稳定期间，部分文档 `check_one` 的 `convert_doc` 转换失败，`missing=None`。
- 按现行判定，**`missing=None` 不写进 `output/docchk_cache.json`**：这条记录不会算成功，也不会污染缓存。
- 因此出现 `[SKIP] 重试 1 次仍 missing=None（留给下一轮）`。
- 已出现过的 SKIP 文档（如 `output目录排除版本管理方案_20261220_v1.md`、`S0-S5重跑结果与问题清单_20261204_v1.md`）会在**下一轮再次扫描重试**，不是永久失败。

## 三、loop 后台任务的运行方式

1. **每轮**：自动调用 `tmp_preheat_serial.py`，逐份扫描「尚未进入缓存」的 docs。
   - 每份先探针 editor_sdk；不可用则调 guard 重启后再试。
   - 单份失败重试 1 次；仍失败就跳过，留给下一轮。
2. **每轮结束（或 25 分钟预算到点）**：向 `tmp_loop.log` 写一行（轮次、缓存条数、本轮摘要）。
3. **到达 217 份**：loop 自动停止；之后统一整理发送 **217 份汇总**（成功/跳过清单、耗时、缓存条数、遗留项）。
4. **连续 3 轮零增长**：在 `tmp_loop.log` 写告警 `!! 连续 N 轮零增长（停在 X/217），请人工检查 editor_sdk 稳定性`；不会自杀，继续等 editor_sdk 恢复后推进。

## 四、中途查询进度（三处）

| 位置 | 内容 |
|---|---|
| `tmp_loop.log` | 每轮开始/结束、缓存条数、零增长告警 |
| `tmp_serial.log` | 每份文档 `[OK]` / `[RETRY]` / `[SKIP]` 明细（带时间戳） |
| `output/docchk_cache.json` | 已落缓存条数（`len(json)`），即进度计数 |

## 五、待协作事项

- editor_sdk 仍周期性卡死（guard 日志约每 60–100 秒一次 `busy-detected`：线程空转 + `get_pool_status` 超时），这是当前进度慢的直接原因。
- 建议在方便时**重启一次 WorkBuddy**（宿主级）以恢复 editor_sdk 的稳定状态；重启不影响后台 loop（loop 不依赖 WorkBuddy 窗口）。
- 期间不要跑 `--all`（会撞卡），等 217 份补齐后再统一 `--all` 验证。

---
（本文件由会话生成，可截取转发；进度数字为 2026-12-24 09:48 快照。）
