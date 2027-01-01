# 项目长期记忆（精简版 · 2027-01-02 体检整改）

> 详版（被压缩掉的历史细节）：`.workbuddy/MEMORY_原版_20270102.md`；过程细节见 `.workbuddy/memory/YYYY-MM-DD.md`。
> 体检口径上限 3000 字符：本文件只放**跨会话必须记住**的铁律与陷阱，新增前先想能否替换而非追加。

## 〇、协作铁律

- [2027-01-02] **改动即提交**（12-13）：常规改动直接 commit；破坏性操作（reset --hard / push -f / 删分支 / 改已推送历史）**须先问**。#约定
- [2027-01-02] **写操作先出报告、经用户确认「可以」再执行**（12-26）：commit/push、ci 报告入库、云端数据、停链。#约定
- [2027-01-02] **提交规范**：Conventional Commits `type(scope): 中文描述`，首行 ≤72 字符。#约定
- [2027-01-02] **每次改动先跑 `verify:injection`**（S1–S7，`--quick` 不算）；pre-push 第 8 组已兜底。#约定

## 一、数据基准

- [2027-01-02] 服务是 **cloud 模式**（`config/cloud.json`），权威数据在云端不是 `data/store.json`；30 组 / 107 账号 / 274 档案。#事实
- [2027-01-02] 唯一依赖 `@tencent-ai/workbuddy-cloud-sdk` 锁 **0.1.4**（正式版）；判断版本先 `npm view <pkg> dist-tags`。#约定

## 二、关键判据陷阱（工具没报错 ≠ 结论成立）

- [2027-01-02] 先确认判据覆盖目标、**列全量再筛**；`git status` 干净是假信号看 blob hash；中文路径要 `-c core.quotepath=false`。#踩坑
- [2027-01-02] CI 补录 `--base` 取被补录提交父 `<S>^`；ci 报告入库走 **`git pb origin main`**；报告 body 确定化（不写 elapsedSec）。#踩坑
- [2027-01-02] 外部超时≠程序挂死：整齐停在同一时间点先怀疑超时，先给足时间再二分。#踩坑

## 三、测试与质量

- [2027-01-02] 写完测试必须**反向验证**（临时破坏被测代码确认会红）；提交前跑 `npm run selftest`。#约定
- [2027-01-02] 行尾：文本默认 CRLF；`.sh/.py/.slide` 是 LF 例外；改完跑 `npm run check:eol`。#约定

## 四、文档三件套

- [2027-01-02] `docs/*.md` 配 `.docx`+`.pdf`（md2docx_batch / md2pdf）；`<br>` 用全角 `｜`；占位符包反引号；三件套提交走两步。#约定

## 五、权限（要点）

- [2027-01-02] 三套矩阵：MATRIX / ARCHIVE_MATRIX / WINDOW_MATRIX；`policyFlags.windowAcl` 只改云端值（当前 true）。#事实
- [2027-01-02] 错误码：PERMISSION_DENIED=档案层 / WINDOW_ACCESS_DENIED=窗口层 / ADMIN_ONLY=职责限制 / SCOPE_REQUIRED。#事实

## 六、已知未闭环

- [2027-01-02] 回收站清理依赖重启（无常驻定时器）；无「永久删除/批量恢复」；`PUT /archives` 等缺判别性断言；非 Windows 实测未做。#事实

> 历史完整版：`.workbuddy/MEMORY_原版_20270102.md`（15.5KB，含脚本清单、EOL 细则、WPS 迁移等全部细节）。本精简版 2027-01-02 由记忆体检整改生成（原 9716 字符 → ≤3000）。
