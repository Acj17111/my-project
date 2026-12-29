# acl_claims json 入库 · 提交记录（b0a0ef8..HEAD）

| 项 | 内容 |
|---|---|
| 文档日期 | 2026-12-29 |
| 范围 | `git log b0a0ef8..HEAD`（生成时点 2026-12-29 16:10，HEAD = `b951be6`；5 笔提交） |
| 主题 | 入库 `output/acl_claims_20261211.json`（extract_acl_claims 产物）+ 补录 ci 报告 |
| 结论 | 5 笔提交：1 笔正文入库 + 1 笔 ci 报告补录 + 3 笔本记录三件套入库与 ci 补录；工作区干净，已推送 `origin/main` |

---

## 一、提交链（按时间正序）

| 顺序 | 提交 | 时间 | 类型 | 内容 |
|---|---|---|---|---|
| 1 | `8b405de` | 15:45:53 | 正文 | chore(output): 入库 acl_claims_20261211.json（extract_acl_claims 产物，CRLF）（1 file，+19,860） |
| 2 | `088c473` | 15:50:15 | ci 补录 | ci: 入库 8b405de 推送后校验报告（1 份）（1 file，+84） |
| 3 | `463a93c` | 16:02:09 | 正文 | docs: 新增 acl_claims 入库提交记录 md（b0a0ef8..088c473 两笔）（1 file，+81） |
| 4 | `1600864` | 16:03:06 | 三件套 | docs: 补 acl_claims 入库提交记录 docx + pdf（三件套补齐）（2 files，二进制） |
| 5 | `b951be6` | 16:04:10 | ci 补录 | ci: 入库 1600864 推送后校验报告（1 份）（1 file，+85） |

> 起点 `b0a0ef8`（上一轮 ci 报告提交），终点 `HEAD`（生成时点 = `b951be6`，即当前 HEAD）。范围以 HEAD 为终点并记录生成时点值；其后本记录自身的修改提交继续推进 HEAD，不回溯纳入本范围。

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

### 2.3 `463a93c` / `1600864` / `b951be6`（本记录自身入库，范围终点 HEAD 前）

```
commit 463a93c008c098b590438bf8ad83eae08c1bf4b8
Date:   2026-12-29 16:02:09 +0800
    docs: 新增 acl_claims 入库提交记录 md（b0a0ef8..088c473 两笔）
 docs/acl_claims入库提交记录_20261229_v1.md | 81 ++++++++++++++++++++++++++
 1 file changed, 81 insertions(+)

commit 1600864529b9ae2009b14443d205a257d1a9d6f6
Date:   2026-12-29 16:03:06 +0800
    docs: 补 acl_claims 入库提交记录 docx + pdf（三件套补齐）
 docs/acl_claims入库提交记录_20261229_v1.docx | Bin 0 -> 11625 bytes
 docs/acl_claims入库提交记录_20261229_v1.pdf  | Bin 0 -> 112288 bytes
 2 files changed, 0 insertions(+), 0 deletions(-)

commit b951be6a28519c2f1ada0a9dad11c4b2509c31dc
Date:   2026-12-29 16:04:10 +0800
    ci: 入库 1600864 推送后校验报告（1 份）
 output/post_push/ci-1600864.json | 85 ++++++++++++++++++++++++++++++++++++
 1 file changed, 85 insertions(+)
```

- 三笔按「md 先 → docx/pdf 后 → push → 补录 ci 报告」流程落库；`ci-1600864.json` 结果：`{pass: 5, fail: 0, skip: 2, blockingFail: 0}`，`ok: true`（eol/docs 两组因改动均为二进制而 SKIP，属预期）。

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
HEAD = origin/main = b951be6（生成时点 2026-12-29 16:10）
工作区干净（git status 无输出）
最近提交：b951be6 ci → 1600864 三件套 → 463a93c md → 088c473 ci → 8b405de acl_claims 入库 → b0a0ef8 ci
```

> 时点说明：上表为生成时点（16:10）的状态，HEAD 以符号写入记录范围并同时标注该时点值 `b951be6`；本记录自身的修改提交会继续推进 HEAD，属正常自指轮，不改写本记录的范围口径。
