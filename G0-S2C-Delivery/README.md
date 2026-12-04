# G0 / S2-C 完整分发包（v1）

> 面向 Windows 系统管理员与变更审批人。本包为 PostgreSQL 17 服务故障自动恢复策略（S2-C）变更的**完整分发材料**，自包含、可离线查阅、可逐文件校验。

| 项目 | 内容 |
| --- | --- |
| 包名称 / 版本 | `G0-S2C-Delivery` / v1 |
| 生成日期 | 2026-12-04 08:40 (GMT+8, UTC+08:00) |
| 目录索引同步时间 | 2026-12-04 12:27 (GMT+8, UTC+08:00) |
| 变更编号 | G0 / S2-C |
| 主脚本 | `apply-s2c-failure-recovery.ps1`（包根目录，保持原文件名与原始字节） |
| 主脚本 SHA-256 | `B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5` |
| 提交审批口径 | **只用附件 A 的整文件哈希**（即上一行），C1/C2 为内部核对材料 |
| 申请回复截止时间 | `2026-12-07 12:00 (GMT+8, UTC+08:00)` |
| 当前状态 | 待执行：`sc.exe` 仍被安全策略程序黑名单拦截，S2-C 未生效 |
| 文件总数 | 22 个（含本 README 与 `MANIFEST.sha256`）；清单列 21 项（不含清单自身） |
| 编码 / 换行 | 新增 README / MANIFEST 为 UTF-8 无 BOM、LF；其余文件按**原始字节**复制，与项目根目录源文件完全一致 |

---

## 1. 目录结构

以下目录树按当前包内实际路径与完整文件名列示，共 22 个文件：

```text
G0-S2C-Delivery/
├── README.md
├── MANIFEST.sha256
├── apply-s2c-failure-recovery.ps1
├── 01-Application/
│   ├── G0-S2C_BlacklistUnblock-Request_apply-s2c-failure-recovery_b04ca192_20261204_v1.md
│   ├── G0-S2C_ScriptNotice_apply-s2c-failure-recovery_b04ca192_20261204_v1.md
│   └── G0-S2C_sc.exe程序黑名单放行申请说明_20261204_v1.docx
├── 02-AdminGuide/
│   ├── G0-S2C_AdminGuide-SOURCE_apply-s2c-failure-recovery_b04ca192_20261204_v1.md
│   ├── G0-S2C_AdminGuide_apply-s2c-failure-recovery_b04ca192_20261204_v1.md
│   └── G0-S2C_AdminGuide_apply-s2c-failure-recovery_b04ca192_20261204_v1.pdf
├── 03-Integrity/
│   ├── G0-S2C_BodyOnly-SHA256_apply-s2c-failure-recovery_e632d269_20261204_v1.md
│   ├── G0-S2C_C1-C2-Diff_apply-s2c-failure-recovery_6fcaa203_20261204_v1.md
│   ├── G0-S2C_HashChecklist_apply-s2c-failure-recovery_6fcaa203_20261204_v1.md
│   ├── G0-S2C_NoComments-SHA256_apply-s2c-failure-recovery_6fcaa203_20261204_v1.md
│   └── G0-S2C_ScriptFullText-SHA256_apply-s2c-failure-recovery_b04ca192_20261204_v1.md
└── 04-Verification/
    ├── C1-C2.sha256
    ├── C1.body
    ├── C2.body
    ├── export-md-to-pdf.py
    ├── generate-c1-c2.log
    ├── generate-c1-c2.py
    ├── reproduce-c1-c2.py
    └── verify-c1-sha256.py
```

命名规范：`<变更编号>_<材料类型>_<脚本名去扩展名>_<SHA256前8位>_<YYYYMMDD>_v<版本号>.<扩展名>`；包元数据、主脚本及 `04-Verification/` 工具与数据文件保留各自的既定名称。

---

## 2. 各文件归属与用途

| # | 归属 | 文件（完整名） | 用途 |
| --- | --- | --- | --- |
| 1 | 包元数据 | `README.md` | 包索引、目录结构、归属、校验与使用顺序 |
| 2 | 包元数据 | `MANIFEST.sha256` | 全包逐文件 SHA-256 清单，`sha256sum -c` 可直接校验 |
| 3 | 主脚本 | `apply-s2c-failure-recovery.ps1` | 备份原策略 → 配置 → 复核 → 失败自动回滚；**唯一会修改系统配置的文件** |
| 4 | 申请材料 | `G0-S2C_BlacklistUnblock-Request_apply-s2c-failure-recovery_b04ca192_20261204_v1.md` | **申请正文**：移出 `sc.exe` 黑名单，含事项、理由、随附材料与回复截止时间 |
| 5 | 申请材料 | `G0-S2C_ScriptNotice_apply-s2c-failure-recovery_b04ca192_20261204_v1.md` | **脚本说明**：名称、用途、运行方式、前置条件、注意事项、影响与输出；含同一截止时间 |
| 6 | 申请材料 | `G0-S2C_sc.exe程序黑名单放行申请说明_20261204_v1.docx` | 可直接提交管理员的正式 Word 申请说明，含申请事由、请求事项、背景、时间要求与落款占位符 |
| 7 | 使用说明 | `G0-S2C_AdminGuide_apply-s2c-failure-recovery_b04ca192_20261204_v1.md` | 冻结 v1 母版：5 大节 / 9 步操作 / 12 条 FAQ / 6 个附录 |
| 8 | 使用说明 | `G0-S2C_AdminGuide_apply-s2c-failure-recovery_b04ca192_20261204_v1.pdf` | 9 页 A4 打印成品，含 10 个书签，可直接分发或打印 |
| 9 | 使用说明 | `G0-S2C_AdminGuide-SOURCE_apply-s2c-failure-recovery_b04ca192_20261204_v1.md` | 可编辑源文件；改后可用 `export-md-to-pdf.py` 重新导入生成 PDF |
| 10 | 完整性材料 | `G0-S2C_ScriptFullText-SHA256_apply-s2c-failure-recovery_b04ca192_20261204_v1.md` | 附件 A：脚本全文 + 整文件哈希与计算范围（**审批以此为准**） |
| 11 | 完整性材料 | `G0-S2C_BodyOnly-SHA256_apply-s2c-failure-recovery_e632d269_20261204_v1.md` | 附件 B：去头部正文哈希口径 |
| 12 | 完整性材料 | `G0-S2C_NoComments-SHA256_apply-s2c-failure-recovery_6fcaa203_20261204_v1.md` | 附件 C：C1/C2 去注释正文口径 |
| 13 | 完整性材料 | `G0-S2C_C1-C2-Diff_apply-s2c-failure-recovery_6fcaa203_20261204_v1.md` | 附件 D：C1/C2 字节级差异定位与原因排查 |
| 14 | 完整性材料 | `G0-S2C_HashChecklist_apply-s2c-failure-recovery_6fcaa203_20261204_v1.md` | 附件 E：C1/C2 六算法完整哈希核对清单 |
| 15 | 校验工具 | `verify-c1-sha256.py` | 只读复现 A/B/C1/C2 四口径并断言 |
| 16 | 校验工具 | `reproduce-c1-c2.py` | 一键复现 C1/C2 + 生成 + 校验清单（幂等） |
| 17 | 校验工具 | `generate-c1-c2.py` | 从 `.ps1` 直接生成 C1/C2 与清单，带日志、原子写入与回滚 |
| 18 | 校验工具 | `export-md-to-pdf.py` | Markdown → PDF 可复现导出（需 reportlab / pypdf / pypdfium2） |
| 19 | 数据产物 | `C1.body` | 去注释正文数据片段（10,621 字节），**不是可执行脚本** |
| 20 | 数据产物 | `C2.body` | 去注释正文数据片段（10,589 字节），**不是可执行脚本** |
| 21 | 数据产物 | `C1-C2.sha256` | `C1.body` / `C2.body` 的局部 `sha256sum -c` 清单 |
| 22 | 运行日志 | `generate-c1-c2.log` | 生成器运行日志，含推导行号、四口径哈希、原子写入与校验结果，可作审计补充 |

---

## 3. 最终交付物清单（按分发用途）

1. **给管理员先看（3 份）**：申请正文、脚本说明、正式 Word 申请说明 —— 均在 `01-Application/`；三份申请材料中，两份 Markdown 均标注 `申请回复截止时间：2026-12-07 12:00 (GMT+8, UTC+08:00)`，Word 说明含相同的审核回复截止口径。
2. **照着操作（3 份）**：`02-AdminGuide/` 的 md 母版、PDF 打印件、SOURCE 可编辑源文件。
3. **提交审批 / 哈希核验（5 份）**：`03-Integrity/` 附件 A–E；**提交审批只用附件 A**。
4. **实际执行（1 份）**：包根目录 `apply-s2c-failure-recovery.ps1`（SHA-256 `B04CA192…D90DA5`）。
5. **复现与自检（8 份）**：`04-Verification/` 的 4 个 Python 脚本、2 个数据片段、1 个局部清单、1 份日志。
6. **包自身（2 份）**：`README.md`、`MANIFEST.sha256`。

以上合计 22 份，与实际文件总数一致。

---

## 4. 完整性校验

在包根目录执行（Git Bash / WSL / GNU coreutils）：

```bash
cd G0-S2C-Delivery
sha256sum -c MANIFEST.sha256
```

预期：21 行全部 `OK`，退出码 `0`；静默判断可用 `sha256sum -c --status MANIFEST.sha256; echo $?`。
Windows 原生逐文件核验：

```powershell
(Get-FileHash -Algorithm SHA256 -LiteralPath '.\apply-s2c-failure-recovery.ps1').Hash
# 预期 B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5
```

局部清单（`C1.body` / `C2.body` 与清单同目录，故须在该目录运行）：

```bash
cd 04-Verification
sha256sum -c C1-C2.sha256
# 预期 C1.body: OK / C2.body: OK
```

> Git Bash 的 `sha256sum` 输出可能带 `*` 二进制标记，哈希值相同，-c 两种格式均可识别；比对时忽略大小写（`sha256sum` 小写 / `Get-FileHash` 大写）。

---

## 5. 建议使用顺序

1. 先按第 4 节校验整包完整性，确认 21 项全部 `OK`。
2. 阅读 `01-Application/` 的申请正文、脚本说明与正式 Word 申请说明，明确需协助事项、理由与回复截止时间。
3. 按 `02-AdminGuide/` 的使用说明执行：解除 `sc.exe` 黑名单 → 脚本哈希核验 → `-WhatIf` → `-VerifyOnly` → `-Apply` → `sc.exe qfailure` 复核 → 再次 `-VerifyOnly`。
4. 需要核对哈希口径时查 `03-Integrity/`；需要复现 C1/C2 或重导 PDF 时用 `04-Verification/`。
5. S2-C 验证通过前，不得注册 P3 守护或放行 P4 / 4A。

---

## 6. 注意事项

1. **路径说明**：包内文档出现的 `D:\workbuddy\2026-11-13-19-31-51\...` 为生成环境的绝对路径；管理员将包解压到任意目录后，一律以**包内相对路径**为准。主脚本文件名与字节保持不变。
2. **不要修改主脚本任何字节**（含注释、空格、换行）：附件 A–E 及 C1/C2 均以哈希锁定，任何改动都会使全套校验材料失效。
3. **提交审批只用附件 A 的整文件哈希**；A / B / C1 / C2 四种口径互不等价，混用会导致对不上。
4. `C1.body` / `C2.body` 是数据片段，不是可执行的 PowerShell 脚本，请勿运行。
5. 前 3 个 Python 脚本仅依赖 Python 3.6+ 标准库；`export-md-to-pdf.py` 另需 `reportlab`、`pypdf`、`pypdfium2`。所有 Python 脚本**只读**主脚本，不执行它、不调用 `sc.exe`。
6. 黑名单拦截是安全策略的明确禁止，**不得绕过或采用任何等价替代方式**；被拦截时脚本会在写备份前报错退出，不产生半完成状态。
7. `MANIFEST.sha256` 不包含自身；包内任一文件变更后须重新生成清单并递增包版本。

---

## 7. 声明

本包仅为申请、说明与校验材料。截至生成时 `sc.exe` 仍被程序黑名单拦截，S2-C 未生效；打包过程采用字节级复制，**未执行主脚本、未调用 `sc.exe`、未修改服务配置或安全策略**，项目根目录的源文件均未改动。
