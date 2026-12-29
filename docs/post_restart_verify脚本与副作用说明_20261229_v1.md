# post_restart_verify 脚本与副作用说明

| 项目 | 内容 |
|---|---|
| 文档编号 | TOOL-20261229-01 |
| 建立日期 | 2026-12-29 |
| 对应脚本 | `scripts/post_restart_verify_20261229.ps1` |
| 首次提交 | `ef769e3`（脚本入库）；`af6df5d`（第 4 步加 `--no-cache`，副作用声明同步更新） |
| 目的 | 把「WorkBuddy 重启后验证」脚本的用途、步骤、副作用与还原方式集中成一份可查阅的说明 |

---

## 一、这是什么

`post_restart_verify_20261229.ps1` 是 **WorkBuddy 重启后的验证脚本**：一次跑完 5 步，确认
editor_sdk / WorkBuddy-app 进程已换代、guard 看门狗在位、md2docx 链路可转。

---

## 二、怎么用

```powershell
# 基础版：只验证（不改任何东西）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\post_restart_verify_20261229.ps1

# 带 -FixGuard：如果 guard -Loop 没了，顺手起一个新的
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\post_restart_verify_20261229.ps1 -FixGuard
```

参数：`-FixGuard`（guard -Loop 不在时拉一个新实例）、`-Root`（仓库根，默认
`D:\workbuddy\2026-11-13-19-31-51`）。退出码：`0` 全通过；非 0 = 失败项数。

---

## 三、5 个步骤

| 步 | 内容 | 怎么判 |
|---|---|---|
| 1 | 探 editor_sdk | 跑 `node scripts/check_editor_sdk.mjs`，**按退出码**判（成功 0 / 失败 1） |
| 2 | 看进程换代 | 打印 `editor_sdk.exe` 与 `WorkBuddy-app.exe` 的 PID + 创建时间（重启后应是新 PID/新时间） |
| 3 | 看 guard -Loop | 列出 guard -Loop 进程；读 `logs/editor-sdk-guard-state.json` 的 runId / restarts；runId 仍是旧值 `b2c9b266` 会提示用 `-FixGuard` |
| 4 | 试转 1 份 md | 调 `md2docx_batch.py --no-cache` 转 `docs/48屏与API对照表_阶段0_20261204_v1.md`，看输出有无「转换失败」 |
| 5 | 汇总 | 输出 `PASS/FAIL` 计数；全过打印提示，否则列出需处理的 FAIL 行 |

---

## 四、副作用声明（⚠️ 部分有副作用）

| 触发条件 | 会发生什么 |
|---|---|
| `-FixGuard` | `Start-Process` 起一个新的 guard `-Loop`（`guard_editor_sdk.ps1 -Loop -Restart -Probe -IntervalSec 60`），后台常驻 |
| 第 4 步（**总是**会跑） | `md2docx_batch.py --no-cache` **强制重转** 1 份：rewrite `docs/48屏与API对照表_阶段0_20261204_v1.docx`、`output/md2docx/48屏与API对照表_阶段0_20261204_v1.html`、以及 `D:\cache\md2docx_cache.json` 里该条 |
| 都不触发时 | 只读（探针 + 进程列表） |

**⚠️ 第 4 步的 `--no-cache` 会留下未提交的 docx 改动**：该 docx 被 git 跟踪，每次运行都会
在 `git diff` 里显示为 modified。丢弃：

```bash
git checkout -- docs/48屏与API对照表_阶段0_20261204_v1.docx
```

**目标范围**：本机 editor_sdk / WorkBuddy-app 进程、`scripts/guard_editor_sdk.ps1`、`docs/` 下
1 份样本文档（48屏与API对照表）、`output/md2docx/` 对应 html、`D:\cache\md2docx_cache.json`；
不碰 `docs/*.md`、不碰 `data/`。

**还原**：
- 第 4 步改了 docx/html → `git checkout -- docs/48屏与API对照表_阶段0_20261204_v1.docx`（html 在 output/ 下，未跟踪）
- 若用 `-FixGuard` 起了 guard → `Stop-Process -Id <pid>` 停掉
- 缓存 → 重新提交新 docx 后（或再转一次）恢复一致

---

## 五、实现要点（为什么这么写）

| 要点 | 说明 |
|---|---|
| Python 绝对路径 | PowerShell 里 `python` 会解析到 WindowsApps 占位符（exit 9009）→ 显式探测 WorkBuddy 自带 python |
| 第 4 步用临时 py 文件 | 避开 PowerShell 中文输出/参数的编码坑：Python 自己 glob `docs/*.md`，结果写 ASCII 文件再读 |
| 探针按退出码判 | PowerShell 控制台 GBK 下中文匹配不可靠，改用 `$LASTEXITCODE` |
| 不用 `$env:TEMP` / 不调 `Remove-Item` | 沙箱里 `$env:TEMP` 可能为空；`Remove-Item` 会触 safe-delete wrapper |
| 文件行尾 | UTF-8 with BOM + CRLF（PowerShell 5.1 读无 BOM 中文会乱码；`.gitattributes` 的 `*.ps1` 是 CRLF） |

---

## 六、相关文件

| 文件 | 作用 |
|---|---|
| `scripts/post_restart_verify_20261229.ps1` | 本说明对应的脚本 |
| `scripts/guard_editor_sdk.ps1` | editor_sdk 看门狗（重启 editor_sdk；`-MaxRestarts` 用完有 30 分钟兜底，见 `3cafcb4`） |
| `scripts/verify_guard_maxrestarts_fallback_20261229.ps1` | guard 兜底逻辑的验证脚本（17 项全 PASS） |
| `scripts/check_editor_sdk.mjs` | editor_sdk 探针（步骤 1 调用） |
| `logs/editor-sdk-guard-state.json` | guard 状态（runId / restarts / lastRestartAt） |
