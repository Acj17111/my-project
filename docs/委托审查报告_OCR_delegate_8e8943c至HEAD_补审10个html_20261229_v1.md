# 委托审查（OCR delegate）补审报告：10 个 html

| 项目 | 内容 |
|---|---|
| 文档编号 | RPT-20261229-02 |
| 审查日期 | 2026-12-29 |
| 审查范围 | `8e8943c^..HEAD`（merge-base `d4dcaf0`，含 `8e8943c`、`1a3909f`、`09747c9` 三笔） |
| 审查方式 | OCR（open-code-review）delegate 模式 + 人工补审 10 个 gitignore 排除的 html |
| 工具版本 | ocr v1.15.5，skill `open-code-review-delegate` 1.0.0 |
| 结论 | **10 个 html 补审 0 条 findings** |

---

## 一、一句话结论

范围内 **50 个改动文件**，OCR 可审 6 个（ci 报告 JSON，0 条 findings），
**被 gitignore 排除的 10 个 `output/md2docx/*.html` 已人工补审**：
0 条 findings，全部为改名 / 旧名引用替换 / toc-pg 清理 / 目录嵌套修复的预期产物。

---

## 二、OCR 判定与排除原因

```
$ ocr delegate preview --format json --from 8e8943c^ --to HEAD
mode: range   from: 8e8943c^ (=d4dcaf0)   to: HEAD   merge_base: d4dcaf0
total_files 50 | reviewable 6 | excluded 44 | +251 / -150
excluded: binary 18 · unsupported_ext 16 · gitignore 10
```

| 类别 | 数量 | 说明 |
|---|---|---|
| reviewable | 6 | `output/post_push/*.json` 等 6 个 ci 报告；规则只有「json-keys 拼写」一条 → 0 findings |
| gitignore | 10 | **本报告补审对象**：`output/md2docx/*.html`，被 `.gitignore:26` 的 `output/*` 命中 |
| unsupported_ext | 16 | `.md` / `.txt`，规则不覆盖 |
| binary | 18 | `.docx` / `.pdf` |

> gitignore 命中原因：`output/*` 规则仍在，这些 html 是 tracked-but-ignored（`git ls-files` 可见但 `check-ignore --no-index` 命中 `output/*`）。OCR delegate 模式对 gitignore 排除无强制包含开关（`--exclude` 只能叠加排除）。

---

## 三、10 个 html 逐文件结论

| # | 文件 | 变更状态 | 改动构成 | 结论 |
|---|---|---|---|---|
| 1 | `任务卡_TC-RECT_20261210_v1.html` | renamed R099 | 改名 + 旧名引用替换 + `.toc-list ul` CSS + toc 结构修正 | 无缺陷 |
| 2 | `屏22_AI调用记录存档_20261206_v1.html` | renamed R100 | 纯改名（旧/新 blob 相同） | 无缺陷 |
| 3 | `报告对比_ci-282b2c9_20261229_v1.html` | renamed R100 | 纯改名（旧/新 blob 相同） | 无缺陷 |
| 4 | `整改通知_RECT_20261210_v1.html` | renamed R100 | 纯改名（旧/新 blob 相同） | 无缺陷 |
| 5 | `WPS219份docx章节清单_20261225_v1.html` | modified | `.toc-list ul` CSS + 3 处旧文件名替换 | 无缺陷 |
| 6 | `任务状态说明_M3交付物3_20261210.html` | modified | toc-pg 清理 + 1 处旧文件名替换 | 无缺陷 |
| 7 | `变更说明_M3体检补强_20261210.html` | modified | toc-pg 清理 + 1 处关联引用替换 | 无缺陷 |
| 8 | `变更说明_脚本副作用检查M2_20261210.html` | modified | toc-pg 清理 + toc 嵌套结构修复 + 1 处关联替换 + CSS | 无缺陷 |
| 9 | `复盘_三次规格与判断错误_20261210.html` | modified | toc-pg 清理 + toc 嵌套结构修复 + 1 处引用替换 + CSS | 无缺陷 |
| 10 | `未覆盖文档审计报告_14份_20261209_v1.html` | modified | toc-pg 清理 + 1 处旧文件名替换 | 无缺陷 |

---

## 四、补审核验方法（可复现）

### 4.1 语义归一比较

把 6 个 modified html 的旧版（`d4dcaf0`）与新版（`HEAD`）做 4 步归一后逐行比较：

1. 去掉 `<span class="toc-pg">N</span>`；
2. 4 组旧文件名替换为 `_v1` 新名（任务卡 / 整改通知 / 屏22 / 报告对比）；
3. 把 `<li><a>X</a></li>\n<li><ol class="toc-list">…</ol></li>`（空 li 包 ol 的旧结构）
   折叠成 `<li><a>X</a>\n<ol>…</ol>\n</li>`；
4. 补 `.toc-list ul` 两条 CSS 规则。

**结果：6 个 modified html 全部归一后 `old == new`（逐行相等，diff 行数 0）。**

### 4.2 其余校验

| 校验项 | 结果 |
|---|---|
| R100 纯改名（屏22 / 报告对比 / 整改通知） | 旧 blob 与新 blob sha 完全一致（`same_blob=YES`） |
| 行尾（10 个全量） | 全部 CRLF（508 / 242 / 198 / 458 / … 逐文件 CRLF 数 == LF 数） |
| 锚点完整性 | `<a href="#...">` 全部能找到对应 `id`（broken = 0） |
| 旧名残留 | 旧**文件名** 0 残留；`RECT-20261210-01` 仅作为**正文编号**保留（title、封面、任务卡编号、关联提交、通知编号），属刻意保留 |
| CSS / 资源引用 | 无断裂 |

---

## 五、发现的风险（观察项，非缺陷）

1. **`output/*` gitignore 规则让 OCR 看不到 html**：这 10 个文件虽已被 git 跟踪，但 OCR 按 gitignore 一律排除。今后若想让 OCR 审 html，需要给 `output/md2docx/` 加反向规则（`!output/md2docx/`）或改 OCR 配置 —— 当前未改动。
2. **命名一致性**：4 个 renamed html 已是 `_v1` 新名，与 docs/ 下三件套一致。
3. **未覆盖范围**：16 个 md/txt 与 18 个 docx/pdf 不在 OCR 规则覆盖范围（unsupported_ext / binary），本报告未审内容。

---

## 六、复现命令

```bash
# preview（看可审 / 排除清单）
ocr delegate preview --format json --from 8e8943c^ --to HEAD

# 规则组（6 个可审 json）
ocr delegate rule --format json --from 8e8943c^ --to HEAD \
  output/post_push/archive/ci-3f4675f.json output/post_push/ci-1a3909f.json \
  output/post_push/ci-299c107.json output/post_push/ci-3bccee1.json \
  output/post_push/ci-58bfa5e.json output/post_push/ci-ad21591.json

# diff（mode=range → merge_base..to）
git --no-pager diff --no-ext-diff --no-textconv --no-color d4dcaf0..HEAD -- "<path>"
```

---

## 七、一句话给群里

> 用 OCR delegate 模式对 `8e8943c^..HEAD` 做了一遍代码审查：可审 6 个 ci 报告 JSON（0 条 findings）；被 gitignore 排除的 10 个 html 已人工补审，全部为改名/旧名引用替换/toc-pg 清理的预期产物，语义归一后逐行相等，0 条 findings。无需要修复项。
