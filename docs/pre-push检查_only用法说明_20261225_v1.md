# `--only` 用法说明（pre-push 检查 · 按组执行）

| 项 | 内容 |
|---|---|
| 日期 | 2026-12-25 |
| 适用对象 | 需要**单独跑某一组**检查的同事（预检、排错、CI 复跑） |
| 脚本 | `scripts/ci_post_push_check.mjs`（统一入口） |
| 相关 | `scripts/hooks/pre-push-check.sh`（8 组门禁）、`scripts/verify_injection_20261224.mjs`（第 8 组，独立入口） |

---

## 一、`--only` 是什么

`--only` 用来**只跑指定的一组或几组**检查，不跑全部 7 组。

```bash
node scripts/ci_post_push_check.mjs --only eol
```

- 不写 `--only` 时：7 组全跑（默认行为）。
- 写了 `--only` 时：只跑你列的组，其余组不执行、不出现在输出里。
- 语法：`--only <id>` 或 `--only <id1>,<id2>,...`（**逗号分隔，不能有空格**）。

---

## 命令合集（整段复制）

> 下面这一整段就是本文档里出现的全部命令，按用途分好组。
> 复制时**整段带走**即可，不必先读正文；每条命令单独一行、可逐条单独执行。

```bash
# ─── 0. 先看帮助（不确定参数时） ───
node scripts/ci_post_push_check.mjs --help

# ─── 1. `--only` 四种写法 ───
node scripts/ci_post_push_check.mjs --only eol
node scripts/ci_post_push_check.mjs --only pushstate,eol
node scripts/ci_post_push_check.mjs --only eol --no-report
./scripts/pre-push-check-manual.sh --only eol,docs

# ─── 2. 7 个组 id 单组直跑 ───
node scripts/ci_post_push_check.mjs --only pushstate
node scripts/ci_post_push_check.mjs --only eol
node scripts/ci_post_push_check.mjs --only docs
node scripts/ci_post_push_check.mjs --only defs
node scripts/ci_post_push_check.mjs --only v2api
node scripts/ci_post_push_check.mjs --only comment
node scripts/ci_post_push_check.mjs --only sideeffect

# ─── 3. 常用组合（按场景） ───
node scripts/ci_post_push_check.mjs --only v2api,comment
node scripts/ci_post_push_check.mjs --no-report --only pushstate,eol,defs,v2api,comment,sideeffect
node scripts/ci_post_push_check.mjs --only eol --quiet
node scripts/ci_post_push_check.mjs --only eol --json

# ─── 4. 边界情况验证（结果看后面的「五、边界与坑」） ───
node scripts/ci_post_push_check.mjs --only eoll --no-report
node scripts/ci_post_push_check.mjs --only EOL --no-report
node scripts/ci_post_push_check.mjs --only --no-report
node scripts/ci_post_push_check.mjs --only eol,eol --no-report
node scripts/ci_post_push_check.mjs --only eol, docs --no-report
node scripts/ci_post_push_check.mjs --only "eol, docs" --no-report
node scripts/ci_post_push_check.mjs --only sideeffect,eol,comment --no-report

# ─── 5. 8 组门禁（前 7 组 + 第 8 组 injection） ───
node scripts/ci_post_push_check.mjs --no-report
node scripts/verify_injection_20261224.mjs
node scripts/ci_post_push_check.mjs --no-report && node scripts/verify_injection_20261224.mjs

# ─── 6. 排错流程：先单查失败组，修好跑全套 ───
node scripts/ci_post_push_check.mjs --only eol
node scripts/ci_post_push_check.mjs --no-report && node scripts/verify_injection_20261224.mjs

# ─── 7. 补齐遗漏的组（docs 的 6 组写法、其它组合） ───
node scripts/ci_post_push_check.mjs --only pushstate,eol,defs,v2api,comment,sideeffect
```

---

## 二、7 个组 id（可直接复制）

| 组 id | 检查什么 | 实际执行的脚本 | 本次无改动/缺脚本时 |
|---|---|---|---|
| `pushstate` | 推送状态：`git rev-parse HEAD`、当前分支、工作区是否干净 | 无（脚本自己跑 git 命令） | 读不到 HEAD → FAIL |
| `eol` | 行尾约定（**增量**：本次改动的文本文件是否符合 `.gitattributes`） | 无（脚本自己跑 `git ls-files --eol`） | 本次无文本改动 → SKIP |
| `docs` | 文档内容：`docs/*.md` 转换后是否丢内容 | `scripts/check_changed_docs_content.py` | 未改 `docs/*.md`（或只改 `.docx`/`.pdf`）→ SKIP |
| `defs` | 定义一致性：同名常量是否分叉 | `scripts/check_same_defs_20261207.mjs` | 脚本缺失 → SKIP |
| `v2api` | v2 接口存在性：前端声明 ↔ 后端路由 | `scripts/check_v2_api_20261207.mjs` | 脚本缺失 → SKIP |
| `comment` | 注释与实现一致性：注释里的接口路径 ↔ 实际代码 | `scripts/check_comment_api_20261207.mjs` | 脚本缺失 → SKIP |
| `sideeffect` | 脚本副作用声明是否齐全 | `scripts/check_script_sideeffects_20261210.mjs` | 脚本缺失 → SKIP |

> **第 8 组 `injection` 不在 `--only` 里。** 它是独立脚本，直接跑：
> `node scripts/verify_injection_20261224.mjs`（或 `npm run verify:injection`）。

---

## 三、四种写法（直接照抄）

```bash
# 1) 只跑单组
node scripts/ci_post_push_check.mjs --only eol

# 2) 多组（逗号分隔，不能有空格）
node scripts/ci_post_push_check.mjs --only pushstate,eol

# 3) 加 --no-report：不写 output/post_push/*.json 报告，不脏工作区
node scripts/ci_post_push_check.mjs --only eol --no-report

# 4) 透传到手动入口（脚本本身也支持 --only）
./scripts/pre-push-check-manual.sh --only eol,docs
```

### 组合参数一览

| 参数 | 作用 |
|---|---|
| `--only <id,...>` | 只跑指定组 |
| `--no-report` | 不写报告文件（钩子里用的就是它，避免脏工作区） |
| `--json` | 输出机器可读 JSON（含 `results` 数组） |
| `--quiet` | 只出结论行，不打印每组明细 |
| `--base <sha>` | 指定比较基线（默认 `HEAD~1`）；补录报告时取**被补录提交的父**（`<S>^`），不要用上一个 `ci:` 补录提交 |
| `--after <sha>` | 指定「被描述提交」（配合 `--base`，用于补录历史提交的报告） |
| `--help` / `-h` | 打印脚本头注里的完整用法 |

---

## 四、常用组合（按场景挑）

| 场景 | 命令 |
|---|---|
| 只查行尾 | `node scripts/ci_post_push_check.mjs --only eol` |
| 只查文档 | `node scripts/ci_post_push_check.mjs --only docs` |
| 只查接口 | `node scripts/ci_post_push_check.mjs --only v2api` |
| 只查接口 + 注释 | `node scripts/ci_post_push_check.mjs --only v2api,comment` |
| 跳过 docs 的其余 6 组（等价 `SKIP_DOC_MERGE_CHECK=1`） | `node scripts/ci_post_push_check.mjs --no-report --only pushstate,eol,defs,v2api,comment,sideeffect` |
| 什么都不想细看，只要最终结论 | `node scripts/ci_post_push_check.mjs --only eol --quiet` |
| 只要 JSON（给别的脚本吃） | `node scripts/ci_post_push_check.mjs --only eol --json` |

---

## 五、边界与坑（实测确认）

| 情况 | 实际行为 |
|---|---|
| id 写错（如 `--only eoll`） | **不报错、退出码 0**，但输出「通过 0 / 失败 0 / 跳过 0」——只跑 0 组，看起来像通过，**必须看 results 条数** |
| id 大小写写错（如 `--only EOL`） | 同上（id 区分大小写，不匹配即 0 组） |
| `--only` 后没跟值（`--only` 在命令末尾） | `[FAIL] --only 后需要跟一个值`，退出码 **2** |
| id 重复（`--only eol,eol`） | 去重，只跑 1 次 |
| 多个 id | **按脚本内固定顺序**输出（pushstate→eol→docs→defs→v2api→comment→sideeffect），**不按你写的顺序** |
| 逗号后带空格且不加引号（`--only eol, docs`） | `docs` 变成多余参数 → 未知参数报错，退出码 2 |
| 逗号后带空格但加引号（`--only "eol, docs"`） | 可用，脚本会 trim（**推荐直接不加空格**） |

> ⚠ **最容易踩的坑**：id 拼错不会报错，而是「0 组全过」。跑完请核对输出里的「通过 N」，N 应等于你列的组数。

### 五·附：边界写法速查表（照着跑）

> 下面 7 条是本节表格对应的**可复制命令**，按「怎么写 → 预期退出码 → 预期输出 → 是否正常」排好。
> 依序跑一遍，输出应当与「预期输出」列一致；不一致就说明脚本行为变了，需要回头验证。

| # | 命 令（直接复制） | 退出码 | 预期输出（只看结论行） | 是否正常 | 说明 |
|---|---|---|---|---|---|
| 1 | `node scripts/ci_post_push_check.mjs --only eoll --no-report` | **0** | `通过 0 / 失败 0 / 跳过 0` | ⚠ 异常但正常退出 | id 拼错**不报错**，等价「0 组全过」→ 必须看「通过 N」 |
| 2 | `node scripts/ci_post_push_check.mjs --only EOL --no-report` | **0** | `通过 0 / 失败 0 / 跳过 0` | ⚠ 异常但正常退出 | id 区分大小写，`EOL` ≠ `eol` |
| 3 | `node scripts/ci_post_push_check.mjs --only --no-report` | **2** | `[FAIL] --only 后需要跟一个值` | ✓ 预期报错 | `--only` 在命令末尾、无值 |
| 4 | `node scripts/ci_post_push_check.mjs --only eol,eol --no-report` | **0** | `通过 1 / 失败 0 / 跳过 0` | ✓ 正常 | 重复 id 自动去重，只跑 1 次 |
| 5 | `node scripts/ci_post_push_check.mjs --only eol, docs --no-report` | **2** | `[FAIL] 未知参数：docs` | ✓ 预期报错 | 逗号后空格未加引号 → `docs` 成多余参数 |
| 6 | `node scripts/ci_post_push_check.mjs --only "eol, docs" --no-report` | **0** | `通过 1 / 失败 0 / 跳过 1`（eol PASS，docs SKIP） | ✓ 正常 | 加引号后空格被 trim；**建议直接不加空格** |
| 7 | `node scripts/ci_post_push_check.mjs --only sideeffect,eol,comment --no-report` | **0** | `通过 3 / 失败 0 / 跳过 0`，顺序 `eol → comment → sideeffect` | ✓ 正常 | 输出**固定按脚本顺序**，不按书写顺序 |

**结果判读速查**

| 看到的输出 | 含义 | 下一步 |
|---|---|---|
| `通过 0 / 失败 0 / 跳过 0` | 0 组被执行（id 没匹配上） | 核对 id 拼写与大小写（见「二、7 个组 id」） |
| `通过 1 / 失败 0 / 跳过 1` | 1 组实际跑且 PASS，另 1 组 SKIP | SKIP 是预期（如 docs 没改），正常 |
| `[FAIL] --only 后需要跟一个值` | `--only` 缺参数 | 在 `--only` 后补上组 id |
| `[FAIL] 未知参数：xxx` | 有参数没被识别（多半是空格或拼写） | 去掉多余参数，或给整个 `--only` 值加引号 |
| 退出码 2 | 参数/环境问题 | 按提示修正后重跑 |

> 第 1、2 条是**故意写错**的：跑出来是退出码 0 且「通过 0」，属于预期内的陷阱演示，不代表脚本坏了。
> 日常只需跑正常写法（`--only eol`、`--only v2api,comment` 这类）。

---

## 六、退出码

| 退出码 | 含义 |
|---|---|
| 0 | 所选组全部通过（含 SKIP） |
| 1 | 所选组里有 FAIL（阻断项） |
| 2 | 参数/环境问题（未知参数、`--only` 缺值、无 node、不在 git 仓库） |

---

## 七、和 8 组门禁的关系

`--only` 只作用于前 7 组（`ci_post_push_check.mjs`）。完整的 8 组门禁（推送时自动跑）是：

```bash
# 前 7 组
node scripts/ci_post_push_check.mjs --no-report
# 第 8 组 injection（完整模式 S1–S7）
node scripts/verify_injection_20261224.mjs
```

两者串起来：

```bash
node scripts/ci_post_push_check.mjs --no-report && node scripts/verify_injection_20261224.mjs
```

`--only` 的典型用途是**排错时只跑失败的那一组**，确认修好了再跑全套：

```bash
# 先单查，失败的那组
node scripts/ci_post_push_check.mjs --only eol
# 修好后跑全套，再收尾
node scripts/ci_post_push_check.mjs --no-report && node scripts/verify_injection_20261224.mjs
```

---

**参考**：`scripts/ci_post_push_check.mjs`（头注 66 行含 `--only` 说明）、`scripts/hooks/pre-push-check.sh`（8 组门禁）、`scripts/verify_injection_20261224.mjs`
**生成时间**：2026-12-25
