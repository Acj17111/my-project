# acl_claims json 入库 · 提交记录（b0a0ef8..088c473）

| 项 | 内容 |
|---|---|
| 文档日期 | 2026-12-29 |
| 范围 | `git log b0a0ef8..088c473`（2 笔提交） |
| 主题 | 入库 `output/acl_claims_20261211.json`（extract_acl_claims 产物）+ 补录 ci 报告 |
| 结论 | 2 笔提交：1 笔正文入库 + 1 笔 ci 报告补录；工作区干净，已推送 `origin/main` |

---

## 一、提交链（按时间正序）

| 顺序 | 提交 | 时间 | 类型 | 内容 |
|---|---|---|---|---|
| 1 | `8b405de` | 15:45:53 | 正文 | chore(output): 入库 acl_claims_20261211.json（extract_acl_claims 产物，CRLF）（1 file，+19,860） |
| 2 | `088c473` | 15:50:15 | ci 补录 | ci: 入库 8b405de 推送后校验报告（1 份）（1 file，+84） |

> 起点 `b0a0ef8`（上一轮 ci 报告提交），终点 `088c473`（当前 HEAD）。

---

## 二、每笔提交详情

### 2.1 `8b405de`（正文入库）

```
commit 8b405de1c8dbd984db7ad50f95a62578fec33490
Author: 陈超强 <1368104238@qq.com>
Date:   2026-12-29 15:45:53 +0800

    chore(output): 入库 acl_claims_20261211.json（extract_acl_claims 产物，CRLF）

 output/acl_claims_20261211.json | 19860 ++++++++++++++++++++++++++++++++++++++
 1 file changed, 19860 insertions(+)
```

- 该文件被 `.gitignore:26` 的 `output/*` 规则忽略，本次用 `git add -f` 强制入库
- 入库前由 LF 转 CRLF（19,860/19,860），`json.loads` 校验合法

### 2.2 `088c473`（ci 报告补录）

```
commit 088c473d56dd98f545a0cbf04dca7eb241993050
Author: 陈超强 <1368104238@qq.com>
Date:   2026-12-29 15:50:15 +0800

    ci: 入库 8b405de 推送后校验报告（1 份）

 output/post_push/ci-8b405de.json | 84 ++++++++++++++++++++++++++++++++++++++++
 1 file changed, 84 insertions(+)
```

- 自指轮（仅入库 ci 报告）→ 钩子跳过自动生成新的 ci 报告（无 `ci-088c473.json`）

---

## 三、ci-8b405de.json 校验结果（8b405de 推送前生成）

| 组 | 结果 | 详情 |
|---|---|---|
| pushstate | PASS | main @ 8b405de；被描述提交 8b405de；工作区干净 |
| eol | PASS | 1 个本次改动文本文件全部符合 |
| docs | SKIP | 本次改动不在 docs/ 下（1 个非文档目录文件）：文档目录内容未动，跳过（预期行为，非失败） |
| defs | PASS | 无分叉 |
| v2api | PASS | 75/75 匹配 |
| comment | PASS | 72/72 一致 |
| sideeffect | PASS | 15 个有副作用，15 个合规 |
| injection（第 8 组，独立） | PASS | S1–S7 全过（T4/T5 注入） |

汇总：`{pass: 6, fail: 0, skip: 1, blockingFail: 0}`，`ok: true`；`files: [output/acl_claims_20261211.json]`。

---

## 四、最终状态

```
HEAD = origin/main = 088c473
工作区干净（git status 无输出）
最近提交：088c473 ci → 8b405de acl_claims 入库 → b0a0ef8 ci
```
