# 改进说明 · pre-push docs 组：PDF-only 改动误触发全量 → 600s 超时

| 项 | 内容 |
|---|---|
| 日期 | 2026-12-22 |
| 触发事件 | 提交 `24724f8`（3 个 PDF）push 时 pre-push 结果 `通过 5 / 失败 0 / 跳过 2（602.1s）` |
| 现象 | `⊘ [SKIP] 文档内容 —— 全量扫描超时（>600s）—— 未跑完（缓存已逐份落盘，下次续跑），不当作通过也不阻断` |
| 涉及文件 | `scripts/ci_post_push_check.mjs` 的 `docs` 组（约 L259-300） |
| 严重度 | 低（不阻断、不算失败；但每次 PDF-only 提交白跑 ~10 分钟全量） |
| 状态 | 已补记备忘；**改进未实施** |

---

## 一、现象

提交 `24724f8` 改动的是 3 个 PDF（`docs/AI预算员操作说明_v3-v4合并_20261222_v1.pdf`、`docs/硬编码数据清单_20261222_v1.pdf`、`docs/给插件方的修复落地核查总结_20261222_v1.pdf`）。
推送时 pre-push 7 组结果：

```
⊘ [SKIP] 文档内容（改动的 docs/*.md，无改动时全量扫描） —— 全量扫描超时（>600s）—— 未跑完（缓存已逐份落盘，下次续跑），不当作通过也不阻断
✓ [PASS] 定义一致性 —— 5 处 WARN（不阻断）
✓ [PASS] v2 接口存在性 —— 75/75 匹配
✓ [PASS] 注释与实现一致性 —— 72/72 一致
✓ [PASS] 脚本副作用声明 —— 15 个有副作用，15 个合规
结论：✓ 通过（通过 5 / 失败 0 / 跳过 2，602.1s）
```

推送本身成功（`b51084d..24724f8  main -> main`）。

## 二、根因

`scripts/ci_post_push_check.mjs` 的 `docs` 组：

```js
const md = files.filter((f) => f.startsWith('docs/') && f.endsWith('.md'));
const timeoutSec = md.length ? 180 : 600;
if (!md.length) args.push('--all');          // 无 md 改动 → 全量
```

- 本次改动全是 **`.pdf`**，不是 `.md` → `md.length == 0` → **走 `--all` 全量**；
- 全量 199 份 × ~13s ≈ 10 分钟 → 超过 `timeoutSec = 600` → 超时 SKIP。

**问题**：PDF 是 md 渲染出来的，**md 本身没改**；但这条判据只看「有没有 `.md` 改动」，**没区分「只改了 docs 下的非 md 文件（如 PDF）」与「docs 完全没动」**——两者都落入 `--all` 全量分支。

## 三、影响

- **不阻断、不算失败**（超时只 SKIP），结论仍「通过」；
- 但每次 PDF-only 提交都会**白跑约 10 分钟全量**（每次 ~600s 被 timeout 打断），浪费 CI 时间；
- 上一次手工全量已确认结果：**199 份 → 通过 191 / 失败 0 / 需人工看 8**（8 份都是旧引擎 `${...}` 转写导致的 ERROR，失败数 0）。

## 四、改进方案（三选一，推荐 A）

### 方案 A（推荐）：docs 组只在「md 真的改了」时才跑；PDF-only 视为「文档未改」

```js
// 现判据：md.length == 0 → 全量
// 改进：精确区分「docs 下有 md 改动」vs「docs 下仅非 md 文件（pdf/docx）改动」
const md = files.filter((f) => f.startsWith('docs/') && f.endsWith('.md'));
const docsNonMd = files.filter((f) => f.startsWith('docs/') && !f.endsWith('.md'));
if (!md.length) {
  if (docsNonMd.length) {
    // 只改了 PDF/docx 等渲染产物，md 未动 → 文档内容未变 → 不做全量扫描
    return { level: 'SKIP', detail: '仅 docs/ 下非 .md 文件改动（md 未改），跳过文档内容全量扫描', fix: '' };
  }
  args.push('--all');   // docs 完全没动 → 才走全量兜底（沿用原逻辑）
}
```

- 语义：docs 改动只改渲染产物 ≠ 文档内容改动；内容检查认的是 md。
- 风险：若有人「绕过 md 直接改 docx/pdf」则不会被查——但这种情况本就该先改 md（项目约定 md 是源）。

### 方案 B：把 docs 组 timeout 从 600s 调大
- 简单但治标；每次 PDF-only 提交仍白跑 10 分钟。
- 不建议（时间成本不降）。

### 方案 C：PDF-only 提交时不走 pre-push docs 组（靠手跑 `--all`）
- 依赖人工记；不一致。

## 五、验收标准（实施 A 后）

1. 提交仅改 `docs/*.pdf`（不改 `.md`）→ push 时 docs 组返回 **SKIP「仅 docs/ 下非 .md 文件改动」**，不再跑全量（总耗时回到秒级）；
2. 提交改了 `docs/*.md` → docs 组照旧跑增量（`--base`）检查，行为不变；
3. 提交既不改 md 也不改 docs → 照旧走 `--all` 全量兜底（原行为保留）；
4. `pre-push 7 组` 其余 6 组不受影响。

## 六、关联

- 触发提交：`24724f8`
- 相关：`scripts/ci_post_push_check.mjs`（docs 组，L259-300）；记忆 `.workbuddy/memory/2026-12-22.md`（17:55 段）
- 最近一次全量：199 份 → 通过 191 / 失败 0 / 需人工看 8
