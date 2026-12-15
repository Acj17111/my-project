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

## 已归档（2026-12-15，从仓库根目录迁入）

以下三个脚本原先散落在仓库根目录（且被 `.gitignore` 按文件名排除、从未入库），
2026-12-15 统一迁入本目录归档。三者都是**一次性本地工具**，不是日常运维/体检工具，
不被任何脚本、`package.json` 或测试引用。

| 脚本 | 原位置 | 作用 | 备注 |
|---|---|---|---|
| `pack_repo.sh` | 根目录 `pack_repo.sh` | 打包整个仓库（排除 `output/`、`node_modules/`、`.workbuddy/`、`logs/`），产物落在仓库上级目录，名 `<仓库名>_YYYYMMDD_HHMMSS.tar.gz` | 产物见 `*.tar.gz` 规则：仓库外，不入库 |
| `copy_to_usb.ps1` | 根目录 `copy_to_usb.ps1` | 把指定 tar.gz 拷贝到 U 盘并用 MD5 核验（源/目标路径写死为 2026-12-12 那次打出的包） | 一次性使用；路径常量是当时那次操作的值 |
| `push_to_github.ps1` | 根目录 `push_to_github.ps1` | 用 `gh` CLI 建 Private 仓库并推送（读剪贴板里的 PAT，7 步自检） | 功能已被 `scripts/push_to_github.mjs` 覆盖；保留作为「当时怎么做的」记录 |

**为什么归档而不是删除**：它们记录了 2026-12-12 首次推 GitHub / 打包传 U 盘那次操作的方式；
里面写死了当时的路径、MD5、仓库名，重跑不会生效，但作为排查记录有参考价值。

**为什么移到 `scripts/_oneoff/`**：这是仓库既定的一次性脚本归档位置（见上文规则与
`fix_project_ids_20261207.mjs` 先例）；`scripts/check_script_sideeffects_20261210.mjs`
把 `scripts/_oneoff/` 列为排除项，归档后不再被副作用检查器扫描。

**`.gitignore` 同步**：三条按文件名匹配的规则（`push_to_github.ps1`、`pack_repo.sh`、
`copy_to_usb.ps1`）改为根锚定 `/push_to_github.ps1`、`/pack_repo.sh`、`/copy_to_usb.ps1`，
使其只匹配「万一又被放回根目录」的同名文件，不再误伤本目录下的归档件。
注意：三条规则目前仍把「根目录同名文件」忽略，这是有意的——它们本来就是一次性本地工具。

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

# 2026-12-15 归档的三个本地工具（路径已变，多为一次性写死值，重跑前先看脚本头部）：
sh scripts/_oneoff/pack_repo.sh                # 打包到上级目录下 *.tar.gz
scripts/_oneoff/copy_to_usb.ps1                # 拷到 U 盘（源/目标写死，需在 Windows 上跑）
scripts/_oneoff/push_to_github.ps1             # 用 gh 建库并推送（读剪贴板，需在 Windows 上跑）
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
