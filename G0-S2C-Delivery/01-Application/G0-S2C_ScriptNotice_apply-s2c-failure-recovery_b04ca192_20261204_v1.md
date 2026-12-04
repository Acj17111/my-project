# apply-s2c-failure-recovery.ps1 脚本说明（管理员）

> 适用对象：Windows 系统管理员、变更审批人。本文件为随申请一并提交的**脚本说明**，与《申请正文》《管理员使用说明》及附件 A–E 配套；分步操作与常见问题以《管理员使用说明》为准。

| 项目 | 内容 |
| --- | --- |
| 文档编号 | `G0-S2C_ScriptNotice_apply-s2c-failure-recovery_b04ca192_20261204_v1` |
| 版本 / 日期 | v1 / 2026-12-04（周五，GMT+8） |
| 变更编号 | G0 / S2-C |
| 关联脚本 | `apply-s2c-failure-recovery.ps1` |
| 关联脚本 SHA-256 | `B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5` |
| 申请回复截止时间 | `2026-12-07 12:00 (GMT+8, UTC+08:00)` |
| 当前状态 | 待执行：`sc.exe` 仍被安全策略程序黑名单拦截，S2-C 未生效 |
| 文档格式 | Markdown，UTF-8 无 BOM、LF 换行；可邮件分发，也可另导出 PDF |

---

## 0. 申请与变更时间

本次变更需管理员先完成 `sc.exe` 黑名单放行，回复截止时间与《申请正文》保持一致：

**申请回复截止时间：2026-12-07 12:00 (GMT+8, UTC+08:00)**

计算口径：自 2026-12-04（周五）起按 1 个工作日推算，排除周末（2026-12-05 周六、2026-12-06 周日）及法定节假日；2026 年 12 月无全体公民法定节假日、无调休放假日，故第 1 个工作日为 2026-12-07（周一）。

> 说明：上述为**回复截止时间**（是否可安排放行 / 预计处理窗口），不等于变更执行时间；实际执行 `-Apply` 需在取得审批与变更窗口后另行安排。

## 1. 脚本名称与标识

1. 文件名：`apply-s2c-failure-recovery.ps1`（Windows PowerShell 脚本，317 行）。
2. 存放位置：`D:\workbuddy\2026-11-13-19-31-51\`；单独导出的交付副本位于同级 `G0-S2C-Delivery\` 目录，两者字节一致。
3. SHA-256：`B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5`。执行前请用 `Get-FileHash -Algorithm SHA256` 核验，值不一致请勿执行。
4. 请勿修改该脚本任何字节（含注释、空格、换行）：脚本被附件 A–E 及 C1/C2 校验材料以哈希锁定，任何改动都会使全套校验失效。

## 2. 主要用途

1. 为 Windows 服务 `postgresql-17` 配置「异常退出后自动重启」的故障恢复策略：计数器重置周期 86400 秒，三次重启延迟依次为 5000 / 10000 / 30000 毫秒。
2. 解决服务异常退出后需人工介入的可用性风险；脚本内置**原策略备份、执行后复核、失败自动回滚**，使变更可审计、可回退。
3. 不修改数据库数据、不改变服务启动类型、不重启或停止服务、不修改安全策略本身。

## 3. 运行方式

统一在**已提权的 PowerShell** 中调用（先切换到脚本所在目录）：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apply-s2c-failure-recovery.ps1 <参数>
```

| 模式 | 参数 | 说明 |
| --- | --- | --- |
| 用法说明 | 无参数 | 打印四种用法后退出 `0` |
| 纯预览 | `-WhatIf` | 只打印将要执行的内容，**不调用外部命令、不写文件** |
| 只读验证 | `-VerifyOnly` | 查询并校验当前策略，`VERIFY=PASS`(0) / `VERIFY=FAIL`(1) |
| 正式执行 | `-Apply` | **唯一会修改系统配置的模式** |
| 显式回滚 | `-RollbackFile "<备份JSON路径>"` | 按备份恢复原策略 |

## 4. 环境依赖与前置条件

1. Windows（本机验证环境 Windows 10 10.0.19045）与 Windows PowerShell 5.1 及以上；依赖系统自带 `C:\Windows\System32\sc.exe` 与服务控制管理器。
2. **`sc.exe` 已从终端安全策略的程序黑名单中移除** —— 这是当前唯一未满足项，也是本次需管理员协助的唯一动作。
3. `-Apply` 与 `-RollbackFile` 需本地管理员（已提权）会话，脚本会自行校验，非提权直接拒绝。
4. 服务 `postgresql-17` 存在且为 `Running / Automatic`；5432 监听、数据库与业务链路正常。
5. 工作目录可写（用于生成备份与结果 JSON），并已取得变更窗口与审批单号。
6. 执行前完成脚本哈希核验。Python 3.6+ / `sha256sum` 仅用于随附材料完整性复核，非脚本运行必需。

## 5. 执行时注意事项

1. 建议顺序：哈希核验 → `-WhatIf` → 解除黑名单 → `-VerifyOnly` → `-Apply` → `sc.exe qfailure postgresql-17` 复核 → 再次 `-VerifyOnly`。
2. `-WhatIf` 不依赖 `sc.exe`，可在放行前先行预演；`-VerifyOnly` 与 `-Apply` 均会调用 `sc.exe`，须在放行后执行。
3. 黑名单拦截属于安全策略的明确禁止，**请勿绕过或采用任何等价替代方式**；被拦截时脚本会在写备份、改配置之前报错退出，不产生半完成状态。
4. `-Apply` 内部前置断言：非管理员、服务非 `Auto`、服务非 `Running` 时直接拒绝执行，避免误配。
5. 若输出 `=== S2-C RESULT: FAILED ===`（退出码 `1`），脚本已尝试自动回滚，**不要重复执行**；请保留控制台输出、备份 JSON 与结果报告后排查。
6. 原策略解析失败或含非 `RESTART` 动作时会提示 `AUTO_ROLLBACK_UNAVAILABLE`，需依据备份中的原始输出人工恢复。
7. 中文系统下 `qfailure` 显示「延迟 / 毫秒」属正常；请在变更窗口内操作并留存全部输出归档。
8. S2-C 验证通过前，请勿注册后续守护任务或放行后续阶段。

## 6. 可能产生的影响与输出结果

1. **系统影响范围**：仅修改 `postgresql-17` 服务的失败恢复动作（SCM 配置），即时生效；**不中断现有数据库连接、不停机、不改数据库内容与安全策略**。
2. **文件输出**（仅 `-Apply` 产生）：`postgresql-17-qfailure-before-<时间戳>.json`（原策略备份）、`S2-C-failure-recovery-result.json`（请求参数、服务状态、原策略、执行与复核结果、回滚记录）。`-WhatIf` 与默认模式不写任何文件。
3. **控制台关键输出**：`SERVICE=Running/Auto PID=…`、`BACKUP_FILE=…`、`ORIGINAL_RESTORABLE=…`、`APPLY_EXIT=0`、`=== POLICY AFTER APPLY ===`、`REPORT=…`、`=== S2-C RESULT: PASSED ===`；失败时另有 `FAILURE_REASON=…` / `ROLLBACK_EXIT=…`。
4. **退出码**：`0` = 成功；`1` = 执行或复核失败（已尝试自动回滚），或 `-VerifyOnly` 未通过。
5. **生效后可核验状态**：`sc.exe qfailure postgresql-17` 中 `RESET_PERIOD` 为 86400，三条 `RESTART` 延迟为 5000 / 10000 / 30000 毫秒。
6. **例外说明**：仅在后续另行申请窗口做故障注入（手工停止服务）时，才会出现约 5 秒级别的服务短暂中断，该操作不属于本脚本执行本身。

## 7. 配套材料

1. 申请正文：`G0-S2C_BlacklistUnblock-Request_apply-s2c-failure-recovery_b04ca192_20261204_v1.md`。
2. 管理员使用说明：`G0-S2C_AdminGuide_apply-s2c-failure-recovery_b04ca192_20261204_v1.pdf`（含 Markdown 源文件）。
3. 脚本全文与哈希：附件 A–E；脚本本体：`G0-S2C-Delivery\apply-s2c-failure-recovery.ps1`。
4. 完整性复核脚本：`verify-c1-sha256.py`、`reproduce-c1-c2.py`、`generate-c1-c2.py`。

---

**声明**：本文件仅为脚本说明。截至生成时 `sc.exe` 仍被程序黑名单拦截，S2-C 未生效；生成过程未执行 `apply-s2c-failure-recovery.ps1`、未调用 `sc.exe`、未修改服务配置或安全策略。
