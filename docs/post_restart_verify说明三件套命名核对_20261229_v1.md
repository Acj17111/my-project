# post_restart_verify 说明文档三件套命名核对

| 项目 | 内容 |
|---|---|
| 文档编号 | CHK-20261229-01 |
| 核对日期 | 2026-12-29 |
| 核对对象 | `docs/post_restart_verify脚本与副作用说明_20261229_v1.{md,docx,pdf}` |
| 核对目的 | 确认本次新增说明文档的三件套文件名与仓库惯例一致 |
| 核对结论 | **一致，无需改名** |

---

## 一、结论

本次三件套三份文件**同一 stem、仅扩展名不同**，命名符合仓库三件套惯例 `名称_YYYYMMDD_vN`；
仓库 297 组三件套中 273 组带 `_vN` 后缀，本次即该常见形态。

---

## 二、本次三件套文件名

| 文件 | 大小 |
|---|---|
| `docs/post_restart_verify脚本与副作用说明_20261229_v1.md` | 4,733 B（93 行，CRLF） |
| `docs/post_restart_verify脚本与副作用说明_20261229_v1.docx` | 13,143 B |
| `docs/post_restart_verify脚本与副作用说明_20261229_v1.pdf` | 164,321 B（3 页） |

三份 stem 相同：`post_restart_verify脚本与副作用说明_20261229_v1`。

| 组成 | 含义 |
|---|---|
| `post_restart_verify脚本与副作用说明` | 主题词，与脚本名一致 |
| `_20261229` | 文档建立日期 |
| `_v1` | 第一版 |

---

## 三、与仓库其他三件套对照

| 统计项 | 数值 |
|---|---|
| `docs/` 文件总数 | 930 |
| 三件套组数（`.md` + `.docx` + `.pdf` 同 stem） | 297 |
| 其中带 `_vN` 后缀 | 273 / 297 |
| 不符合 `名称_YYYYMMDD_vN` 的历史特例 | 4 |
| 本次三件套同 base 的其他版本 | 0（无重名） |

4 组历史特例（与本次无关）：

| 文件 stem | 说明 |
|---|---|
| `任务卡_TC-RECT-20261210-01` | 带编号后缀（任务卡体系） |
| `屏22_AI调用记录存档_20261206-154100` | 带时间戳后缀 |
| `报告对比_ci-282b2c9_手工版vs标准版` | 带版本对比后缀 |
| `整改通知_RECT-20261210-01` | 带编号后缀（整改通知体系） |

---

## 四、核对方法

```python
import os, re
files = os.listdir('docs')
bases = {}
for f in files:
    stem, ext = os.path.splitext(f)
    bases.setdefault(stem, set()).add(ext)
three = sorted(k for k, v in bases.items() if {'.md', '.docx', '.pdf'} <= v)
pat = re.compile(r'^(.*?)_(\d{8})(?:_v(\d+))?$')
bad = [k for k in three if not pat.match(k)]
```

`three` = 同一 stem 同时具备 md/docx/pdf 的组；`bad` = 不符合 `名称_YYYYMMDD_vN` 的组。

---

## 五、入库记录

| 提交 | 内容 |
|---|---|
| `9107fcb` | docs: post_restart_verify 脚本与副作用说明 md（三件套之一） |
| `9adfff7` | docs: 补 post_restart_verify 说明 docx + pdf（三件套补齐） |
| `7b0d9c2` | ci: 入库 9adfff7 推送后校验报告（1 份） |

`HEAD = origin/main = 7b0d9c2`，工作区干净。
