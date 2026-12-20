#!/bin/sh
# ============================================================================
# pre-push 专用检查（推送到远端之前，阻断式）
# ============================================================================
#
# 与 scripts/hooks/merge-check.sh 的分工：
#   merge-check.sh       pre-merge-commit + pre-push 共用：docs/*.md 转换丢内容
#   pre-push-check.sh    仅 pre-push：本次推送改动的 6 组验收（见下表）
#
# 为什么 pre-push 比 pre-merge-commit 多这一层：
#   · pre-merge-commit 只拦「产生合并提交」的本地合并，`git push` 推上去的
#     既有提交（含直接 commit 后 push）不会经过它；
#   · pre-push 是本地最后一道闸 —— 推之前就能把问题挡在本机，不污染远端；
#   · 服务端还有 `.github/workflows/post-push.yml` 做一次同样的检查（推送后
#     红色反馈），但服务端发现时远端已被写入，所以本地先拦更有价值。
#
# ----------------------------------------------------------------------------
# 新增的 6 组检查：检查什么 / 失败怎么判（组 id 与 ci_post_push_check.mjs 一致）
# ----------------------------------------------------------------------------
#  1) pushstate  推送状态
#     检查：HEAD 是否可读、当前分支名、工作区是否干净（仅提示，不阻断）。
#     失败判定：`git rev-parse HEAD` 取不到值（仓库不完整 / 非 git 仓库）→ FAIL。
#  2) eol        行尾约定（增量）
#     检查：本次推送改动过的文本文件，逐个 `git ls-files --eol -- <f>`，看
#           工作区行尾 w/crlf|w/lf|w/-text|w/mixed 与 .gitattributes 的
#           eol=crlf / eol=lf 是否一致。
#     失败判定：w/mixed（混用）；或 eol=crlf 而 w 不是 w/crlf；或 eol=lf 而
#               w 不是 w/lf；或属性是 `text` 而未归一化（w/lf 但 attr 要求
#               crlf 同样命中）。全部满足才 PASS；本次无文本改动 → SKIP。
#  3) docs       文档内容（仅改动的 docs/*.md）
#     检查：调 scripts/check_changed_docs_content.py，比对改动前后 md 与
#           docx 的文本，看转换是否丢内容（裸尖括号被当 HTML 标签吞掉等）。
#     失败判定：脚本退出码非 0 且不是「环境不可用」→ FAIL；退出码 2 → SKIP。
#               WARN 不阻断。
#  4) defs       定义一致性
#     检查：调 scripts/check_same_defs_20261207.mjs，扫描仓库里同名常量
#           （两处同名但值不同 → 分叉）。
#     失败判定：脚本退出码非 0 → FAIL；脚本缺失 → SKIP；WARN 不阻断。
#  5) v2api      v2 接口存在性
#     检查：调 scripts/check_v2_api_20261207.mjs，核对前端声明的 v2 接口
#           在后端路由里是否都存在。
#     失败判定：脚本退出码非 0 → FAIL（前端声明了后端不存在的接口）；
#               脚本缺失 → SKIP。
#  6) comment    注释与实现一致性
#     检查：调 scripts/check_comment_api_20261207.mjs，核对注释里写的接口
#           路径与实际代码是否一致。
#     失败判定：脚本退出码非 0 → FAIL（注释里接口路径与实际不符）；
#               脚本缺失 → SKIP；退出码 0 即「全部一致」。
#  7) sideeffect 脚本副作用声明
#     检查：调 scripts/check_script_sideeffects_20261210.mjs，检查有写入
#           行为的脚本是否在文件头注释里声明了「副作用声明」与「还原路径」。
#     失败判定：脚本退出码非 0 → FAIL（有脚本写入了但没声明副作用/还原路径）；
#               检查器缺失 → SKIP。
#
# 注：上面列了 7 个 id，其中 `pushstate` 是「推送状态」的上下文检查，
# 与推送后校验同源；真正新增的 6 组为 eol / docs / defs / v2api / comment /
# sideeffect。脚本整体先跑 `--no-report`（钩子内不写报告文件，避免脏工作区）。
#
# ----------------------------------------------------------------------------
# 统一入口：scripts/ci_post_push_check.mjs
# ----------------------------------------------------------------------------
# 为什么不把 6 组逻辑抄进本脚本：
#   · 服务端 Actions（post-push.yml）用的就是同一个入口，抄一份必然漂移；
#   · 该脚本已支持 `--only`、`--quiet`、`--no-report`、退出码 0/1/2；
#   · 本脚本只负责「调用 + 翻译退出码 + 打印失败定位」。
#
# ----------------------------------------------------------------------------
# 退出码约定（git 靠这个阻止推送）
# ----------------------------------------------------------------------------
#   0  全部通过（含 SKIP），或本次无需检查
#   1  有一组 FAIL → git 中止本次推送
#   2  环境不可用（找不到 node / 检查器缺失）→ 视为失败（宁可拦住，不放行）
#     除非显式设置 SKIP_POST_PUSH_CHECK=1 才放行
#
# ----------------------------------------------------------------------------
# 跳过开关（紧急情况用，需显式设置；两类开关互不影响）
# ----------------------------------------------------------------------------
#   SKIP_DOC_MERGE_CHECK=1   跳过 merge-check.sh 的文档内容检查
#   SKIP_POST_PUSH_CHECK=1   跳过本文件这 6 组检查
# 例：SKIP_POST_PUSH_CHECK=1 git push
#
# 说明：本脚本由 install_merge_hook.py 以 newline='\n' 写入 .git/hooks/pre-push，
# 因此磁盘上是 LF。源文件按 .gitattributes 的 *.sh 规则是 CRLF，属预期，
# 不需要为它单独开 LF 豁免（它不是被直接执行的入口）。
# ============================================================================

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
if [ -z "$REPO_ROOT" ]; then
  echo "[pre-push] 不在 git 仓库内，跳过" >&2
  exit 0
fi

cd "$REPO_ROOT" || exit 0

if [ "$SKIP_POST_PUSH_CHECK" = "1" ]; then
  echo "[pre-push] 已通过 SKIP_POST_PUSH_CHECK=1 跳过 6 组检查" >&2
  exit 0
fi

CHECK_JS="scripts/ci_post_push_check.mjs"
if [ ! -f "$CHECK_JS" ]; then
  echo "[pre-push] 检查入口 $CHECK_JS 不存在，跳过" >&2
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "✗ pre-push 检查未通过：找不到 node，无法执行 6 组检查。"
  echo "  处理：安装 Node.js 后重试；或临时跳过（不建议）：SKIP_POST_PUSH_CHECK=1 git push"
  echo ""
  exit 1
fi

echo ""
echo "──────────────── pre-push 6 组检查（推送前）────────────────"

# SKIP_DOC_MERGE_CHECK=1 的向后兼容：
#   这个开关原本只用于跳过「文档内容检查」（pre-push 以前只做这一件事）。
#   现在那件事对应 6 组里的 docs 组，所以把它翻译成 --only 去掉 docs；
#   其余 5 组照跑。注意：pre-merge-commit 仍由 merge-check.sh 整体跳过。
if [ "$SKIP_DOC_MERGE_CHECK" = "1" ]; then
  echo "[pre-push] SKIP_DOC_MERGE_CHECK=1 → 跳过 docs 组，其余 5 组照跑" >&2
  node "$CHECK_JS" --no-report --only pushstate,eol,defs,v2api,comment,sideeffect
else
  node "$CHECK_JS" --no-report
fi
CODE=$?

if [ $CODE -eq 0 ]; then
  echo "✓ pre-push 检查通过"
  echo ""
  # ── 推送前检查通过后，顺手提交 docchk 缓存（若本次 docs 组改动了它）──
  # 背景：docs 组会调 check_changed_docs_content.py，把本次 docs 的校验结果写回
  #   output/docchk_cache.json（已入库的巡检缓存，2026-12-17 定）。不提交它，
  #   工作区会脏。这里在「检查通过（CODE=0）且缓存有改动」时自动 add + commit
  #   （不 push）；检查失败时不会走到这里（下面的 exit 1 分支）。
  if [ -n "$(git status --porcelain -- output/docchk_cache.json 2>/dev/null)" ]; then
    git add output/docchk_cache.json >/dev/null 2>&1 \
      && git commit -m "chore(cache): 文档巡检缓存更新（pre-push 自动提交）" >/dev/null 2>&1 \
      && echo "[pre-push] ✓ 已自动提交 output/docchk_cache.json（未推送，可在下次 push 时带上）" \
      || echo "[pre-push] ⚠ docchk_cache.json 自动提交失败（请手动检查），工作区未受影响"
  fi
  exit 0
fi

echo ""
if [ $CODE -eq 2 ]; then
  echo "✗ pre-push 检查环境不可用（退出码 2），已阻止本次推送。"
  echo "  可能原因：git 不可用 / 不在工作区 / 检查器缺失。"
else
  echo "✗ pre-push 检查未通过（退出码 $CODE），已阻止本次推送。"
fi
echo ""
echo "  失败定位：看上面被标 ✗ [FAIL] 的那一组及其修复指引。"
echo "  常见修复："
echo "    · eol         → git add --renormalize <文件> 后重新检出"
echo "    · docs        → 改 docs/*.md 里的可疑尖括号，再 python3 scripts/md2docx_batch.py <md>"
echo "    · defs        → 把两处同名常量统一到单一真源"
echo "    · v2api       → 补后端路由或删前端声明"
echo "    · comment     → 修正注释或代码，使两者一致"
echo "    · sideeffect  → 在脚本文件头补「副作用声明」与「还原路径」"
echo ""
echo "  临时跳过（不建议）：SKIP_POST_PUSH_CHECK=1 git push"
echo "  手动复跑同一套检查：node $CHECK_JS"
echo ""
exit 1
