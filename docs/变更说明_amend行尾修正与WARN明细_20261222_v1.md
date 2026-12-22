# 变更说明 · amend 行尾修正与 pre-push 5 处 WARN 明细（`1970891` → `67608e5`）

| 项 | 内容 |
|---|---|
| 文档日期 | 2026-12-22 |
| 涉及提交 | 修正前 `1970891`（本地，未推送）→ 修正后 `67608e5`（已推送 `origin/main`） |
| 推送范围 | `de84916..67608e5  main -> main` |
| 变更类型 | **提交修正**（工作区行尾 LF → CRLF，使 pre-push 行尾组转 PASS）＋ 附录 WARN 明细 |
| 提交内容 | 3 个文件、+126 行，**文件内容与 amend 前逐字节一致**（只差 126 个 `\r`） |
| 触发原因 | pre-push「行尾约定（增量）」FAIL：`docs/变更说明_看门狗IgnoreTids白名单_20261222_v1.md（期望 w/crlf 实为 w/lf）` |
| 一句话结论 | 只是把新 md 的工作区行尾转成 CRLF 再 `git add` 覆盖同一条提交；提交号从 `1970891` 变为 `67608e5`，提交信息与文件内容都没改；第二次 push 7 组全过（其中 5 处 WARN 为存量、不阻断） |

---

## 一、amend 前后对照

### 1.1 提交对象对比

| 项 | amend 前 `1970891` | amend 后 `67608e5` |
|---|---|---|
| tree 哈希 | `53e3ad77e9c65060c3484d811d7dde54caab7147` | `53e3ad77e9c65060c3484d811d7dde54caab7147`（**完全相同**） |
| parent | `de849168d85c6342173956f7a05e0707d69e7c0e` | 同 |
| author | 陈超强 `<1368104238@qq.com>`，2026-12-22 22:38:36 +0800 | 同（author 时间未变） |
| committer 时间 | 22:38:36 | 22:39:48（amend 时刷新） |
| 提交信息 | `docs: 新增 -IgnoreTids 白名单变更说明（de84916 改动与 pre-push 5 处 WARN 明细）` | **完全一致** |
| 文件数 / 增删 | 3 个文件 / +126 | 相同 |
| 可访问性 | 仅 reflog（`HEAD@{1}`） | 分支 `main` 与 `origin/main` 均指向它 |

### 1.2 行尾这一项（amend 真正的改动点）

| 检查点 | amend 前 | amend 后 |
|---|---|---|
| 工作区 md 字节 | 9,025 字节：CRLF 0 行、纯 LF 126 行 | 9,151 字节：CRLF 126 行、纯 LF 0 行 |
| `git ls-files --eol` | `i/lf  w/lf  attr/text eol=crlf` | `i/lf  w/crlf  attr/text eol=crlf` |
| pre-push 行尾组 | **FAIL**：`期望 w/crlf 实为 w/lf` | **PASS** |
| 索引内存储 | `i/lf`（git 按 `.gitattributes` 规范化，文本入库永远 LF） | `i/lf`（不变，正常） |
| 文件内容 | — | 与 amend 前任一字节相同（blob 内容对比 `same=True`，仅多了 126 个 `\r`） |

**结论**：amend 只做了「把工作区副本转成 CRLF → `git add` → 覆盖同一条提交」。提交里的文件内容（blob）没变，变的是 commit 对象编号与 committer 时间；`1970891` 自此不再被任何分支引用（只在 reflog 留痕）。

### 1.3 操作步骤（对应命令）

1. `git push origin main` → 被 pre-push 拦截，行尾组 FAIL（其余 6 组 PASS）。
2. 把 `docs/变更说明_看门狗IgnoreTids白名单_20261222_v1.md` 的 LF 转 CRLF（`python` 读→`\n`→`\r\n`→写回，`newline=''`）。
3. `git add` 该 md → `node scripts/check_eol_convention.mjs` 全量通过（682 个文本文件中 w/crlf 601、w/lf 81，符合 `.gitattributes`）。
4. `git commit --amend --no-edit` → 提交号 `1970891` → `67608e5`，信息不变。
5. `git push origin main` → 7/7 PASS，`de84916..67608e5`。

---

## 二、首次 push 的 7 组结果（失败那次）

```
✓ [PASS] 推送状态 —— main @ 1970891；工作区干净
✗ [FAIL] 行尾约定（增量） —— 1 个文件行尾不符：
          · docs/变更说明_看门狗IgnoreTids白名单_20261222_v1.md（期望 w/crlf 实为 w/lf）
✓ [PASS] 文档内容 —— 通过 1，失败 0，需人工看 0
✓ [PASS] 定义一致性 —— 5 处 WARN（不阻断）
✓ [PASS] v2 接口存在性 —— 75/75 匹配
✓ [PASS] 注释与实现一致性 —— 72/72 一致
✓ [PASS] 脚本副作用声明 —— 15 个有副作用，15 个合规
结论：✗ 1 项阻断失败（通过 6 / 失败 1 / 跳过 0，2.8s）
```

## 三、amend 后 push 的 7 组结果（通过那次）

```
✓ [PASS] 推送状态 —— main @ 67608e5；工作区干净
✓ [PASS] 行尾约定（增量） —— 1 个本次改动文本文件全部符合
✓ [PASS] 文档内容 —— 通过 1，失败 0，需人工看 0
✓ [PASS] 定义一致性 —— 5 处 WARN（不阻断）
✓ [PASS] v2 接口存在性 —— 75/75 匹配
✓ [PASS] 注释与实现一致性 —— 72/72 一致
✓ [PASS] 脚本副作用声明 —— 15 个有副作用，15 个合规
结论：✓ 通过（通过 7 / 失败 0 / 跳过 0，18.9s）
```

---

## 四、5 处 WARN 明细

**来源**：pre-push 第 4 组「定义一致性」→ `scripts/check_same_defs_20261207.mjs`。
**性质**：存量问题，与本次只新增一份 docs 变更说明无关；扫描对象是 `shared/` 与 `public/v2/skeleton.js`，推送前后结果一致（推送后复跑同样 5 处）。

### 4.1 重复声明清单

| # | 常量 | 出现位置 | 判定 | 建议 |
|---|---|---|---|---|
| 1 | `LIST_KEYS` | `shared/budget_tiers.js:311` / `shared/flow.js:800` / `public/v2/skeleton.js:7205` | 内容相同 | 建议合并到单一真源 |
| 2 | `AGENT_ROSTER_ROLES` | `shared/engine.js:422` / `public/v2/skeleton.js:13283` | 内容相同 | 建议合并到单一真源 |
| 3 | `ACCEPTANCE_SIGN_ROLES` | `shared/engine.js:1140` / `public/v2/skeleton.js:12915` | 内容相同 | 建议合并到单一真源 |
| 4 | `SIGNER_ROLES` | `shared/engine.js:3218` / `shared/engine.js:3310` | 内容相同 | 建议合并到单一真源 |

- 实数 **4 组**重复声明；WARN 计数为 5 是因为 `SIGNER_ROLES` 在两处出现、行被计两次。
- 扫描范围：28 个文件，找到 29 个角色名单常量，其中重复 4 组。
- 主源比对：**一致 12 组 / 走兜底 0 / 内容分叉 0** → 没有内容不一致，只是「同一份内容有多处声明」。
- 另有 4 个「跳过 / 略过」项（不计入 WARN）：`ARCHIVE_WRITE_ROLES`（`shared/auth.js:321`，对象映射真源，由「对象映射不变式」校验）、`ARCHIVE_READ_ROLES`（`shared/auth.js:310`，`reduce()` 得出）、`TIER_KEYS`（`shared/budget_tiers.js:85`，`Object.keys()` 得出）、`ARCHIVE_WRITE_ROLES`（`shared/flow.js:76`，别名引用）。
- 对象映射不变式：`ARCHIVE_WRITE_ROLES / ARCHIVE_MATRIX` 4 条不变式 ✓（键集合与 `ARCHIVE_TYPES` 一致、角色均合法、acceptance 仅 ADMIN、写 ⊆ 读）。

### 4.2 检查器口径

> 以上为 WARN，不阻断（退出码不受影响）。合并成单一导出常量的决策属业务代码改造，不在本检查的职责范围。

### 4.3 要不要处理

| 选项 | 说明 |
|---|---|
| 不处理（本次） | 不阻断、不影响功能；本次改动与这些文件无交集 |
| 另开任务处理 | 把 4 组重复常量收敛到单一导出（`shared/` 或 `public/v2/skeleton.js` 引用同一份），属业务代码改造，需单独评审与回归 |
| 临时降噪 | 不建议：会掩盖将来真正的「内容分叉」FAIL |

---

## 五、回滚方式

| 范围 | 命令 |
|---|---|
| 撤回本次变更说明提交 | `git revert 67608e5`（三件套一起回滚） |
| 仅撤回行尾修正（回到 LF 工作区） | 无需改提交：把该 md 用 LF 覆盖写回即可（索引内本是 `i/lf`，仅工作区变了） |
| 撤回白名单功能（上一条提交） | `git revert de84916` |
| 仅关掉白名单 | 调用时不传 `-IgnoreTids`，无需改代码 |

---

## 六、相关文件

| 路径 | 角色 | 版本库 |
|---|---|---|
| `docs/变更说明_看门狗IgnoreTids白名单_20261222_v1.md` / `.docx` / `.pdf` | 本次 amend 修正的对象（`de84916` 改动与 WARN 明细的变更说明） | 已入库（`67608e5`） |
| `docs/变更说明_amend行尾修正与WARN明细_20261222_v1.md` | 本文档 | 新增（待提交） |
| `scripts/guard_editor_sdk.ps1` | 看门狗本体（`-IgnoreTids`，`de84916`） | 已入库 |
| `scripts/check_same_defs_20261207.mjs` | 定义一致性检查（WARN 来源） | 已入库 |
| `scripts/ci_post_push_check.mjs` | pre-push 7 组检查入口 | 已入库 |
| `.gitattributes` | 行尾约定（`*.md text eol=crlf`） | 已入库 |

---

> 状态：已整理（md + docx + pdf 三件套）· 证据：`git cat-file -p 1970891/67608e5`、`git ls-files --eol`、两次 push 输出、`node scripts/check_same_defs_20261207.mjs` 输出
