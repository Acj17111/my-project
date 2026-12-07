# 一次性脚本归档

本目录存放**已完成使命的一次性修复脚本**。不删除，因为它们是「当时数据出过什么问题、怎么修的」的记录。

---

## 归档规则

| 条件 | 说明 |
|---|---|
| 只执行过一次 | 不是日常运维或体检工具 |
| 目标数据已修复 | 重跑只会输出「无残留」 |
| 不被 `package.json` 引用 | 没有 npm script 依赖它 |
| 不被其他代码 import | 独立可执行文件 |

**判断依据**：跑一次 dry-run（不带 `--apply`），若输出「无残留」且目标数据已验证干净，即可归档。

---

## 已归档

### `fix_project_ids_20261207.mjs`

| 项 | 内容 |
|---|---|
| 归档日期 | 2026-12-07 |
| 作用 | 清理**本地** `data/store.json` 里 `groupAccounts.projectIds` 的已删测试组引用（PG-031~PG-037） |
| 起因 | `cleanup_test_groups_20261205.mjs` 只摘了 `groupIds`，漏了 `projectIds` |
| 执行结果 | 已完成，当前本地悬空引用 **0 处** |
| 为什么归档 | 与 `scripts/fix_cloud_project_ids_20261207.mjs` 功能重叠，但**数据源不同**（本地文件 vs 云端） |

**为什么不合并成一个脚本**：

两者读取的数据源完全不同（一个读 `data/store.json` 文件，一个用 `CloudStore` 读云端），
写入路径也不同（`fs.writeFileSync` vs `flush`）。合并需要抽象出一层适配，
而这只是一次性修复，抽象成本高于收益。

**也没删除**：它记录了「本地版当时怎么改的」——如果将来发现本地数据又被写脏，
可以直接回看它的写入逻辑（备份 → 逐条改 → 复核）。

---

## 保留在 `scripts/` 的同族脚本

| 脚本 | 为什么不归档 |
|---|---|
| `fix_cloud_project_ids_20261207.mjs` | 云端版，长期记忆与多份文档引用它作为「云端数据修复」的标准工具 |
| `cleanup_test_groups_20261205.mjs` | 被 4 处文档引用，是测试组清理的标准做法记录 |
| `repair_budget_currentbook_20261205.mjs` | 预算书修复，被长期记忆引用 |
| `migrate_m3_seats.mjs` | M3 席位迁移，被长期记忆引用 |

**判断标准不是「是否一次性」，而是「是否还被引用为操作依据」。**

---

## 如何重新启用

脚本仍在版本库中，直接执行即可（路径变了）：

```bash
node scripts/_oneoff/fix_project_ids_20261207.mjs           # 预览
node scripts/_oneoff/fix_project_ids_20261207.mjs --apply   # 写入
```

**这里踩过一个坑，已修正**：

脚本原本在 `scripts/` 下，用 `new URL('../data/', import.meta.url)` 定位数据目录。
移入 `scripts/_oneoff/` 后，该表达式变成指向 `scripts/data/`，实测报错：

```
✗ 找不到 D://workbuddy//...//scripts//data//store.json
```

已改为 `new URL('../../data/', import.meta.url)`，并实测确认可正常运行
（输出「待清 projectIds 的账号 0 个」，与归档前一致）。

**教训**：归档带相对路径的脚本，移完必须真跑一次。
只看代码看不出问题——`'../data/'` 在两种目录深度下语法都合法，只有执行才暴露。

---

**文档版本**：v1 · 2026-12-07
