# PostgreSQL 17 服务故障自动恢复（S2-C）管理员使用说明

> 适用对象：Windows 系统管理员、数据库运维、变更审批人。本文只覆盖 S2-C 这一项变更的执行与核对，不涉及业务系统操作。

| 项目 | 内容 |
| --- | --- |
| 文档编号 | `G0-S2C_AdminGuide_apply-s2c-failure-recovery_b04ca192_20261204_v1` |
| 版本 / 日期 | v1 / 2026-12-04（GMT+8） |
| 变更编号 | G0 / S2-C |
| 目标服务 | `postgresql-17`（PostgreSQL 17，Windows 服务） |
| 主脚本 | `D:\workbuddy\2026-11-13-19-31-51\apply-s2c-failure-recovery.ps1` |
| 主脚本 SHA-256 | `B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5` |
| 当前状态 | **待执行**：`sc.exe` 仍被安全策略程序黑名单拦截，S2-C 未生效 |
| 文档格式 | Markdown，UTF-8 无 BOM、LF 换行；可邮件分发，也可另导出 PDF / Word 打印 |

---

## 1. 功能概述

### 1.1 这份文档解决什么

1. 让管理员在**不猜测、不绕过安全策略**的前提下，完成 PostgreSQL 17 服务「异常退出后自动重启」的故障恢复策略配置。
2. 提供执行前后的完整性核验方法（脚本哈希、C1/C2 数据文件、校验清单），保证管理员拿到的脚本与审批材料是同一份。
3. 明确唯一阻塞点、前置条件、回滚路径和执行后的后续闭环事项。

### 1.2 本次变更做什么

1. 目标配置（由主脚本内部执行，管理员无需手敲）：

   ```text
   sc.exe failure postgresql-17 reset= 86400 actions= restart/5000/restart/10000/restart/30000
   ```

2. 参数含义：

   | 参数 | 值 | 含义 |
   | --- | --- | --- |
   | `reset` | `86400` 秒 | 失败计数在 24 小时后清零 |
   | `actions` | `restart/5000` | 第 1 次失败，5 秒后重启服务 |
   | | `restart/10000` | 第 2 次失败，10 秒后重启服务 |
   | | `restart/30000` | 第 3 次及以后，30 秒后重启服务 |

3. 效果：服务异常退出时由 Windows 服务控制管理器（SCM）自动拉起，不再依赖人工介入。

### 1.3 交付物清单

| 类别 | 文件 | 用途 |
| --- | --- | --- |
| 主脚本 | `apply-s2c-failure-recovery.ps1` | 备份 → 配置 → 复核 → 失败自动回滚 |
| 完整性材料 | 附件 A `...ScriptFullText-SHA256...b04ca192...v1.md` | 脚本全文 + 整文件 SHA-256（**提交审批用这一份**） |
| | 附件 B `...BodyOnly-SHA256...e632d269...v1.md` | 正文（去头部）哈希 |
| | 附件 C `...NoComments-SHA256...6fcaa203...v1.md` | C1/C2 去注释正文哈希 |
| | 附件 D `...C1-C2-Diff...6fcaa203...v1.md` | C1/C2 字节级差异定位 |
| | 附件 E `...HashChecklist...6fcaa203...v1.md` | C1/C2 六算法完整哈希核对清单 |
| 校验脚本 | `verify-c1-sha256.py` | 复现四个口径哈希并断言 |
| | `reproduce-c1-c2.py` | 一键复现 + 生成 + 校验清单 |
| | `generate-c1-c2.py` | 从 `.ps1` 直接生成 C1/C2 与清单，带日志与回滚 |
| 数据产物 | `C1.body`、`C2.body` | 去注释后的两段正文原始字节 |
| | `C1-C2.sha256` | `sha256sum -c` 校验清单 |
| | `generate-c1-c2.log` | 生成器运行日志 |

### 1.4 明确不做的事（安全边界）

1. 不执行源 `.ps1` 以外的任何业务脚本；三份 Python 校验脚本**只读**源文件，不执行它。
2. 不调用 `sc.exe` 以外的外部命令；在黑名单解除前，本文档的预览步骤也不会调用 `sc.exe`。
3. 不修改数据库数据、后端配置、现有服务启动类型或安全策略本身（解除黑名单由管理员在安全控制台完成）。
4. 不通过其他 shell、别名、编码命令或等价方式绕过程序黑名单拦截。

### 1.5 当前进度与唯一阻塞

| 项目 | 状态 |
| --- | --- |
| `postgresql-17` = `Running` / `Automatic` | 已完成并验证 |
| 5432 监听、`pg_isready` = 0、8300 health `UP` | 已完成并验证 |
| S4 真实重启后数据库由 SCM 自动恢复 | 已验证通过 |
| **S2-C 故障恢复策略** | **未配置 —— `sc.exe` 被程序黑名单拦截** |
| P3 后端守护注册、P4 / 4A 放行 | 未开始；S2-C 完成前不得进行 |
| G0 闭环 | 未完全闭环 |

---

## 2. 使用前准备

### 2.1 环境要求

| 项 | 要求 | 说明 |
| --- | --- | --- |
| 操作系统 | Windows（本机验证环境：Windows 10 10.0.19045） | 依赖 Windows 服务控制管理器与 `sc.exe` |
| PowerShell | 5.1 及以上 | 主脚本使用 `CmdletBinding`、`Get-CimInstance` |
| `sc.exe` | `C:\Windows\System32\sc.exe` | 系统自带，当前被安全策略拦截 |
| Python | 3.6+（**可选**） | 仅用于第 3.8 节完整性复核，仅标准库 |
| `sha256sum` | Git Bash / WSL / GNU coreutils（**可选**） | 缺失时校验脚本自动回退到内部校验 |
| 工作目录 | `D:\workbuddy\2026-11-13-19-31-51\` | 脚本、备份、报告默认落在此目录 |

### 2.2 权限要求

1. **本地管理员（已提权）**：`-Apply` 与 `-RollbackFile` 会在脚本内校验管理员角色，非提权会话直接报错退出。
2. **安全策略管理权限**：在安全控制台将 `sc.exe` 移出程序黑名单（本次唯一需要管理员额外操作的动作）。
3. **文件系统权限**：对工作目录有读权限；`-Apply` 需要写权限以生成备份 JSON 与结果报告。
4. **变更审批权限**：按贵司流程取得变更窗口与审批单号后再执行 `-Apply`。

### 2.3 前置检查清单

依次确认，任一项不满足请先处理再继续：

1. `sc.exe` 已从程序黑名单移除 —— **当前未满足**，见 3.1。
2. 服务状态为 `Running / Automatic`：

   ```powershell
   Get-CimInstance Win32_Service -Filter "Name='postgresql-17'" |
       Select-Object Name, State, StartMode, StartName, ProcessId
   ```

   预期：`State=Running`、`StartMode=Auto`。
3. 端口与数据库可用：`pg_isready` 退出码 0、5432 处于监听、业务 8300 health 为 `UP`。
4. 变更审批已通过，且已记录操作时间窗口与操作人。
5. 备份目录可写：`-Apply` 会自动生成 `postgresql-17-qfailure-before-<时间戳>.json`，无需手工导出原策略。
6. 已确认回滚路径可用：备份文件 `postgresql-17-qfailure-before-<时间戳>.json` 会在执行时生成。

### 2.4 脚本完整性核验（执行前必做）

1. 在管理员 PowerShell 中运行：

   ```powershell
   (Get-FileHash -Algorithm SHA256 -LiteralPath 'D:\workbuddy\2026-11-13-19-31-51\apply-s2c-failure-recovery.ps1').Hash
   ```

2. 预期输出（大写）：

   ```text
   B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5
   ```

3. 若不一致：**立即停止**，不要用该脚本继续；常见原因是另存时写入 BOM、改成 CRLF 或编码被转为 GBK。取原始文件重新核验。
4. 四种哈希口径互不等价，提交审批只用「整文件」口径：

   | 口径 | 剥离范围 | SHA-256 |
   | --- | --- | --- |
   | A 整文件（**审批口径**） | 无 | `B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5` |
   | B 正文 | 第 1–12 行头部 | `E632D2694F657528E9A07702CF09C2E73D34C5CE4B1681F67F345B47CF0FCD4B` |
   | C1 去注释正文 | 第 13 行起，删整行注释 | `6FCAA2034CB4217653730E9B608C0D12B322D08E704FFB75638DA22A85C326A6` |
   | C2 去注释正文 | 第 14 行起，删整行注释 | `D929086FC183220960533FC4B36E6AECD61B48A43EC410D71C77B01627CA2899` |

### 2.5 回滚与变更控制

1. `-Apply` 会先把**原策略**保存为带时间戳的 JSON 备份，再执行配置。
2. 配置失败或复核不通过时，脚本**自动回滚**到原策略（若原策略可解析）；不可自动回滚时会打印 `AUTO_ROLLBACK_UNAVAILABLE`，需按备份中的原始输出人工恢复。
3. 事后也可显式回滚：

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\workbuddy\2026-11-13-19-31-51\apply-s2c-failure-recovery.ps1" -RollbackFile "<备份JSON完整路径>"
   ```

4. 建议在低峰变更窗口执行，保留控制台完整输出与 `S2-C-failure-recovery-result.json` 作为审计凭据。

---

## 3. 详细操作步骤

> 所有命令均在**已提权的 PowerShell** 中执行。命令中不包含 `-Confirm`，脚本本身无交互提示。

### 3.1 步骤一：解除 `sc.exe` 程序黑名单（管理员在安全控制台完成）

1. 打开贵司终端安全 / 命令安全控制台，进入程序黑名单（Program Blacklist）配置页。
2. 将 `C:\Windows\System32\sc.exe` 移出黑名单；如 `apply-s2c-failure-recovery.ps1` 或 PowerShell 调用链也在名单内，一并放行。
3. 按最小范围原则限定：仅本次变更窗口、仅该主机、仅该操作账号。
4. 验证放行是否生效：

   ```powershell
   sc.exe qc postgresql-17
   ```

   预期：正常返回服务配置；若仍提示 `PROGRAM BLOCKED BY SECURITY POLICY`，说明未生效，回到第 1 步。
5. 放行前可继续做 3.3 的纯预览（该步骤不调用 `sc.exe`）；**不得**在仍被拦截时尝试 `-Apply` 或任何等价绕过。

### 3.2 步骤二：进入工作目录并确认脚本版本

1. 切换目录：

   ```powershell
   Set-Location 'D:\workbuddy\2026-11-13-19-31-51'
   ```

2. 按 2.4 复核脚本 SHA-256，确认与审批材料一致。
3. 不带参数运行一次，确认脚本可加载并查看用法：

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apply-s2c-failure-recovery.ps1
   ```

   预期：输出 `No action selected. Use one of:` 及 4 行用法说明，退出码 `0`。

### 3.3 步骤三：纯预览 `-WhatIf`（不调用 `sc.exe`、不写任何文件）

1. 执行：

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apply-s2c-failure-recovery.ps1 -WhatIf
   ```

2. 预期输出要点：`[WHATIF] S2-C failure recovery configuration preview`、目标 `reset=86400`、目标 `actions=restart/5000/restart/10000/restart/30000`、末尾 `[WHATIF] No external command is invoked and no file is written.`
3. 该步骤在黑名单解除前也可安全执行，用于确认脚本语法与参数无误。
4. 若出现执行策略相关报错，确认命令中带 `-ExecutionPolicy Bypass`，且用的是 `-File` 形式。

### 3.4 步骤四：只读验证 `-VerifyOnly`（依赖 `sc.exe qfailure`）

1. 执行：

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apply-s2c-failure-recovery.ps1 -VerifyOnly
   ```

2. 预期：`=== VERIFY ONLY ===`、当前策略原文、`RESET_VISIBLE=...`、`DELAYS_MATCHED=...`；当前尚未配置时输出 `VERIFY=FAIL`（属**预期结果**），退出码 `1`。
3. 注意：该模式会调用 `sc.exe qfailure`，因此**必须在 3.1 放行完成后**执行；若被拦截，先回到 3.1。
4. 此步骤只读，不写备份、不改配置，用于确认查询链路通畅。

### 3.5 步骤五：正式执行 `-Apply`

1. 确认 3.1–3.4 均已完成，且处于变更窗口内。
2. 执行：

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apply-s2c-failure-recovery.ps1 -Apply
   ```

3. 预期关键输出（按出现顺序）：

   ```text
   SERVICE=Running/Auto PID=<进程号>
   BACKUP_FILE=D:\...\postgresql-17-qfailure-before-<时间戳>.json
   ORIGINAL_RESTORABLE=<True 或 False>
   APPLY_EXIT=0
   === POLICY AFTER APPLY ===
   REPORT=D:\...\S2-C-failure-recovery-result.json
   === S2-C RESULT: PASSED ===
   ```

   退出码 `0`。
4. 若输出 `FAILURE_REASON=...` / `ROLLBACK_EXIT=...` / `=== S2-C RESULT: FAILED ===`（退出码 `1`）：脚本已尝试自动回滚，**不要重复执行**；保留控制台输出与报告，按第 4 节排查后再申请重试。
5. 脚本内部前置断言：非管理员、服务非 `Auto`、服务非 `Running` 时直接拒绝执行，避免误配。

### 3.6 步骤六：复核配置生效

1. 查询故障恢复策略：

   ```powershell
   sc.exe qfailure postgresql-17
   ```

2. 预期：`RESET_PERIOD` 为 `86400`，三条 `RESTART` 动作的延迟依次为 `5000` / `10000` / `30000` 毫秒。中文系统显示为「延迟 / 毫秒」，属正常。
3. 再次只读验证：

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apply-s2c-failure-recovery.ps1 -VerifyOnly
   ```

   预期：`RESET_VISIBLE=True`、`DELAYS_MATCHED=True`、`VERIFY=PASS`，退出码 `0`。
4. 确认服务与业务仍正常：`Get-Service postgresql-17`、`pg_isready`、8300 health 检查。
5. 归档：`S2-C-failure-recovery-result.json`、备份 JSON、控制台输出，随变更单留存。

### 3.7 步骤七（可选）：重启与故障注入验证

1. 真实重启后确认数据库由 SCM 自动恢复（本项在 S4 已验证通过，不必重复）。
2. 如需验证故障恢复动作，须另行申请窗口：手工停止服务后观察是否在 5 秒内自动重启，并确认 5432 与业务链路恢复。
3. 8300 后端曾出现重启后未自动恢复，已手工补起；该项属于后续 P3 守护范围，不在本次 S2-C 内。

### 3.8 步骤八（可选）：核对 C1/C2 数据文件与清单

1. 生成 / 复现三份产物并查看日志：

   ```bash
   python generate-c1-c2.py
   python reproduce-c1-c2.py
   python verify-c1-sha256.py
   ```

2. 校验清单：

   ```bash
   sha256sum -c C1-C2.sha256
   ```

   预期：`C1.body: OK`、`C2.body: OK`，退出码 `0`。
3. 预期哈希：C1 = `6fcaa2034cb4217653730e9b608c0d12b322d08e704ffb75638da22a85c326a6`，C2 = `d929086fc183220960533fc4b36e6aecd61b48a43ec410d71c77b01627ca2899`（`sha256sum` 输出小写，`Get-FileHash` 输出大写，比对时忽略大小写）。
4. 生成器日志 `generate-c1-c2.log` 记录推导行号、四口径哈希、原子写入与校验结果，可作为审计补充。

### 3.9 步骤九：后续闭环（本次不做）

1. S2-C 通过后再注册 P3 后端守护（`DecorCloudBackendGuard`）。
2. 完成 P3-05 / P3-07 验证与故障注入后，方可讨论 P4 / 4A 放行。
3. 上述任一步骤完成前，G0 仍视为未完全闭环。

---

## 4. 常见问题与注意事项

### 4.1 常见问题

| 编号 | 现象 | 原因 | 处理 |
| --- | --- | --- | --- |
| Q1 | `PROGRAM BLOCKED BY SECURITY POLICY` | `sc.exe` 在程序黑名单内 | 按 3.1 由管理员移出黑名单；**不要**改用其他 shell、别名或编码命令绕过 |
| Q2 | 脚本无法加载 / 提示执行策略限制 | 默认 ExecutionPolicy 拦截 | 使用 `powershell.exe -ExecutionPolicy Bypass -File <脚本>` |
| Q3 | `-VerifyOnly` 也失败 | 该模式会调用 `sc.exe qfailure` | 先完成 3.1；`-WhatIf` 不依赖 `sc.exe`，可先做 |
| Q4 | `requires an elevated Administrator PowerShell session` | 会话未提权 | 以「以管理员身份运行」重新打开终端 |
| Q5 | `Refusing S2-C: service StartMode is ...` / `State is ...` | 服务不是 `Auto` / `Running` | 先恢复服务状态（可用 `set-postgresql17-autostart.ps1`），再执行 |
| Q6 | `Start-Service` 失败、启动即退出 | 历史曾出现陈旧 `postmaster.pid` 与 `NETWORK SERVICE` 缺 RX 权限 | 该问题已在上一阶段处理并验证；如复现，先备份后检查 `C:\pgsql` ACL 与 `postmaster.pid`，勿直接删除数据目录文件 |
| Q7 | 本地算出的哈希与文档不一致 | BOM / CRLF / GBK 编码 / 末尾 LF 缺失 / 四种口径混用 | 取原始 `.ps1` 字节；按 2.4 的口径表选对值；运行 `verify-c1-sha256.py` 定位 |
| Q8 | `sha256sum` 输出带 `*`（如 `*C1.body`） | Git Bash 默认二进制模式标记 | 正常现象，哈希值相同，`-c` 两种格式均识别 |
| Q9 | 审批该提交哪个哈希 | 口径混淆 | **只提交附件 A 的整文件哈希** `B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5`；C1/C2 为内部核对材料，不作为审批口径 |
| Q10 | 担心 Python 脚本改动系统 | 不明确脚本行为 | 三个 Python 脚本只读源 `.ps1`，不执行它、不调用 `sc.exe`、不改服务与安全策略 |
| Q11 | 如何回滚 | 配置后需撤销 | 优先用脚本自动回滚；或按 2.5 用 `-RollbackFile <备份JSON>` 显式恢复 |
| Q12 | 重启后 8300 未自动起来 | 后端守护未注册（P3 未完成） | 属后续事项；本次 S2-C 只负责数据库服务的故障恢复 |

### 4.2 注意事项（编号列表）

1. 黑名单拦截是**安全策略的明确禁止**，不得尝试等价绕过；本次变更在管理员放行前保持「未执行、无半完成态」。
2. 不要修改 `apply-s2c-failure-recovery.ps1` 的任何字节（含注释、空格、换行）；任何改动都会使 SHA-256 失效，需重新计算并递增材料版本。
3. `C1.body` / `C2.body` 是**数据片段**，不是可执行的 PowerShell 脚本，请勿直接运行。
4. 执行 `-Apply` 前务必确认备份路径可写；执行后保留备份 JSON、结果报告与控制台输出。
5. S2-C 完成前不得注册 P3 守护、不得放行 P4 / 4A，避免闸门顺序错乱。
6. 中文系统下 `sc.exe qfailure` 输出「延迟 / 毫秒」属正常，脚本已兼容中英文与繁体输出。

---

## 5. 附录

### 5.1 附录 A：命令速查

| 目的 | 命令 |
| --- | --- |
| 查服务状态 | `Get-CimInstance Win32_Service -Filter "Name='postgresql-17'" \| Select-Object Name,State,StartMode,StartName` |
| 核脚本哈希 | `(Get-FileHash -Algorithm SHA256 -LiteralPath 'D:\workbuddy\2026-11-13-19-31-51\apply-s2c-failure-recovery.ps1').Hash` |
| 纯预览 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apply-s2c-failure-recovery.ps1 -WhatIf` |
| 只读验证 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apply-s2c-failure-recovery.ps1 -VerifyOnly` |
| 正式执行 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apply-s2c-failure-recovery.ps1 -Apply` |
| 查故障恢复策略 | `sc.exe qfailure postgresql-17` |
| 显式回滚 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apply-s2c-failure-recovery.ps1 -RollbackFile "<备份JSON>"` |
| 生成 C1/C2 | `python generate-c1-c2.py` |
| 校验清单 | `sha256sum -c C1-C2.sha256` |

### 5.2 附录 B：哈希口径对照（完整值，SHA-256）

| 口径 | 大写 | 小写 |
| --- | --- | --- |
| A 整文件 | `B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5` | `b04ca192d6535006e02f81a3b9dd998e3b007da8a5fa9cd79f6125e1a3d90da5` |
| B 正文 | `E632D2694F657528E9A07702CF09C2E73D34C5CE4B1681F67F345B47CF0FCD4B` | `e632d2694f657528e9a07702cf09c2e73d34c5ce4b1681f67f345b47cf0fcd4b` |
| C1 去注释正文（含第 13 行） | `6FCAA2034CB4217653730E9B608C0D12B322D08E704FFB75638DA22A85C326A6` | `6fcaa2034cb4217653730e9b608c0d12b322d08e704ffb75638da22a85c326a6` |
| C2 去注释正文（不含第 13 行） | `D929086FC183220960533FC4B36E6AECD61B48A43EC410D71C77B01627CA2899` | `d929086fc183220960533fc4b36e6aecd61b48a43ec410d71c77b01627ca2899` |

文件大小参照：A = 11,140 字节 / 317 行；B = 10,683 / 305；C1 = 10,621 / 304；C2 = 10,589 / 303。

### 5.3 附录 C：退出码速查

| 对象 | 退出码 | 含义 |
| --- | --- | --- |
| 主脚本 `-Apply` | `0` | `S2-C RESULT: PASSED` |
| | `1` | 失败（已尝试自动回滚）或 `-VerifyOnly` 未通过 |
| | 其他 | 前置断言失败 / 异常，见控制台错误 |
| `generate-c1-c2.py` | `0` | 生成并校验通过 |
| | `2 / 3 / 4` | 输入错误 / 字节条件不符 / 结构推导失败 |
| | `5 / 6 / 7` | 写入失败 / 校验失败 / 未预期异常 |

### 5.4 附录 D：配套材料索引

1. 申请材料：`G0-S2C_ScriptFullText-SHA256_apply-s2c-failure-recovery_b04ca192_20261204_v1.md`（附件 A，含脚本全文与哈希计算范围说明）。
2. 正文口径：`...BodyOnly-SHA256_...e632d269_20261204_v1.md`（附件 B）。
3. 去注释口径：`...NoComments-SHA256_...6fcaa203_20261204_v1.md`（附件 C）。
4. 差异定位：`...C1-C2-Diff_...6fcaa203_20261204_v1.md`（附件 D）。
5. 完整哈希清单：`...HashChecklist_...6fcaa203_20261204_v1.md`（附件 E）。
6. 命名规范：`<变更编号>_<材料类型>_<脚本名去扩展名>_<SHA256前8位>_<YYYYMMDD>_v<版本号>.<扩展名>`；本文档名中 `b04ca192` 为主脚本整文件哈希前 8 位。哈希前缀不同即视为不同版本材料，不得复用旧版申请。

### 5.5 附录 E：黑名单解除申请模板（供运维方提交）

> 主题：申请将 `sc.exe` 移出程序黑名单

您好！

因数据库服务运维配置需要，恳请协助将 `C:\Windows\System32\sc.exe`（Windows 系统自带的服务控制命令行工具）从当前终端安全策略的程序黑名单中移除。

目前该程序在执行服务故障恢复配置时被拦截，提示「PROGRAM BLOCKED BY SECURITY POLICY」，导致无法为 PostgreSQL 17 服务配置「异常退出后自动重启」策略，服务异常时只能人工介入，存在可用性风险。

申请理由：一是该程序为操作系统自带标准运维工具，应属策略误判或白名单缺失；二是用途仅为配置服务故障恢复参数，属正常业务运维需要，不涉及提权、横向访问或数据外发；三是使用范围可限定在本次变更窗口内，可提供脚本全文、文件哈希、执行时间与操作日志，全程接受审计。

如需补充材料、缩小放行范围或走变更审批流程，我这边随时配合。麻烦您了，非常感谢！

### 5.6 附录 F：版本记录

| 版本 | 日期 | 说明 |
| --- | --- | --- |
| v1 | 2026-12-04 | 初版；整合 S2-C 主脚本、附件 A–E、C1/C2 生成与校验脚本、当前阻塞状态与回滚路径 |

---

**声明**：本文档仅为使用说明。截至生成时，S2-C 仍因 `sc.exe` 程序黑名单**未执行**，服务与数据库状态保持原状；文档生成过程未执行主脚本、未调用 `sc.exe`、未修改服务配置或安全策略。
