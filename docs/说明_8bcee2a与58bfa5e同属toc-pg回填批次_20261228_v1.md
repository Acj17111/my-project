# 说明 · `8bcee2a` 与 `58bfa5e` 同属 toc-pg 回填批次（2026-12-28）

| 项 | 内容 |
|---|---|
| 变更日期 | 2026-12-28 |
| 主题 | 两次已推送提交（`8bcee2a`、`58bfa5e`）的 html 改动同源：都是目录 `toc-pg` 页码回填 |
| 结论 | **两份提交同属 toc-pg 回填批次**；性质相同、先后不同，不合并、不改写历史（方案 A） |
| 涉及提交 | `8bcee2a`（12-27 15:28）、`58bfa5e`（12-28 06:34） |
| 是否改 git 历史 | 否（两个提交都在 `origin/main`，中间隔 26 个提交；squash 需强推并改写 33 个提交 → 不做） |
| 当前状态 | `HEAD = origin/main = 062038a`；工作区干净；待入库 0 份 |

---

## 一、一句话结论

`8bcee2a`（5 个 html）与 `58bfa5e`（8 个 html + 282 个 docx）里涉及 html 的改动**是同一类**：

- 改动内容都是目录条目末尾追加页码 span：`<li><a href="#section-N">标题</a>` → `<li><a href="#section-N">标题</a><span class="toc-pg">1</span></li>`；
- 两份提交的 html 差异行逐条核对后，**非 `toc-pg` 的变化行为 0**（见 §三 验证）；
- 二者区别只在时间与范围：`8bcee2a` 是 12-27 的"补 5 份"，`58bfa5e` 是 12-28 的"全量重转 282 docx + 8 html"。

## 二、两次提交的改动清单

### `8bcee2a`（2026-12-27 15:28:25）

标题：`docs: 补齐 5 份 md2docx 中间 HTML（toc-pg 页码，与 ad21591 docx 同源）`

| html | 改动 |
|---|---|
| `48屏真实浏览器渲染验证报告_20261208_v1.html` | 18+ / 18− |
| `57席编制明细_从48屏反推_20261207_v1.html` | 27+ / 27− |
| `P2-1评估_魔数10改为null_20261208_v1.html` | 9+ / 9− |
| `phase1_decisions_20261205_v1.html` | 19+ / 19− |
| `反向验证_固定动作与检查清单_20261211.html` | 18+ / 18− |

合计 5 个文件、+91 / −91。

### `58bfa5e`（2026-12-28 06:34:06）

标题：`docs: 全量重转 282 份 docx 与 8 份 md2docx HTML（预热缓存对齐，B 方案）`

| html | 改动 |
|---|---|
| `48屏真实浏览器渲染验证报告_20261208_v1.html` | 18+ / 18− |
| `57席编制明细_从48屏反推_20261207_v1.html` | 27+ / 27− |
| `T6阻塞说明_P2P4_20261225_v1.html` | 16+ / 16− |
| `WPS主链8提交清单_20261225_v1.html` | 5+ / 5− |
| `变更说明_md2docx目录回填页码_20261223_v1.html` | 7+ / 7− |
| `补推记录_ff36f42_20261226_v1.html` | 5+ / 5− |
| `门禁检查摘要_20261225_v1.html` | 4+ / 4− |
| `门禁检查汇报_20261225_v1.html` | 5+ / 5− |

合计 290 个文件 = 282 个 `docs/*.docx` + 8 个 `output/md2docx/*.html`，+87 / −87（文本行全在 html）。

### 交集与独有

| 类别 | 文件 |
|---|---|
| 两次都改（2 份） | `48屏真实浏览器渲染验证报告`、`57席编制明细_从48屏反推` |
| 仅 `8bcee2a`（3 份） | `P2-1评估_魔数10改为null`、`phase1_decisions`、`反向验证_固定动作与检查清单` |
| 仅 `58bfa5e`（6 份 html） | `T6阻塞说明_P2P4`、`WPS主链8提交清单`、`变更说明_md2docx目录回填页码`、`补推记录_ff36f42`、`门禁检查摘要`、`门禁检查汇报` |

## 三、验证（为什么说是同一批次）

| 验证 | 方法 | 结果 |
|---|---|---|
| `8bcee2a` html 改动性质 | `git show 8bcee2a -- 'output/md2docx/*.html'` 过滤非 toc-pg 行 | 无（除 `toc-pg` 与 `</li>` 旧行外 0 行其它变化） |
| `58bfa5e` html 改动性质 | 同上 | 0 行其它变化 |
| 逐提交行数 | `git show --numstat` | `8bcee2a` 5 文件 +91/−91；`58bfa5e` 290 文件 +87/−87 |
| 对应补录报告 | `output/post_push/ci-8bcee2a.json`、`ci-58bfa5e.json` | 均为 `pass 6 / fail 0 / skip 1`（docs 组按预期 SKIP） |
| 拓扑关系 | `git merge-base --is-ancestor 8bcee2a 58bfa5e` | `8bcee2a` 为 `58bfa5e` 祖先（先 8bcee2a、后 58bfa5e） |
| 中间提交 | `git rev-list --count 8bcee2a..58bfa5e` | 26 个提交（到 HEAD 33 个，含 17 个 `ci:` 报告提交） |

## 四、为什么不合并

- 两个提交都已推送到 `origin/main`；git 无法把**不相邻**的两个已推送提交直接合成一个。
- 合并只能靠 **squash + 强推**：要改写 `8bcee2a..58bfa5e` 的 26 个提交（连同 8bcee2a 共 33 个到 HEAD），其中 17 个是 `ci-*.json` 报告提交（文件名里的 sha 也会全对不上）。
- 属于「改写已推送历史」的破坏性操作 → 按协作铁律须用户明确确认；本次用户选择 **方案 A：不动历史**。

## 五、状态与参考

- 当前：`HEAD = origin/main = 062038a`，工作区干净，待入库报告 0 份。
- 查看证据：
  - `git show --numstat 8bcee2a -- 'output/md2docx/*.html'`
  - `git show --numstat 58bfa5e -- 'output/md2docx/*.html'`
  - `git merge-base --is-ancestor 8bcee2a 58bfa5e && echo ancestor`
  - `git rev-list --count 8bcee2a..HEAD`
