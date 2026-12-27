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
# ----------------------------------------------------------------------------
# 第 8 组（2026-12-25 新增）：injection —— T4/T5 宿主注入接入后验证
# ----------------------------------------------------------------------------
#  8) injection  T4/T5 宿主注入是否仍然生效（默认关通道、异步声明、收束、回滚）
#     检查：调 scripts/verify_injection_20261224.mjs（**完整模式** S1–S7，
#           不是 --quick；--quick 只跑 S1/S2，不算数）。
#     失败判定：脚本退出码非 0 → FAIL（注入没生效 / 端点没 await / reject 崩了 /
#               注入了 async 却忘声明 / 回滚不彻底）；脚本缺失 → SKIP。
#     为什么放进 pre-push：用户 2026-12-25 明确要求「以后每次改动都先跑一遍
#           verify:injection」，这里是同一份脚本的自动闸门 —— 忘了手动跑也不会漏。
#     复位：本组跑完后脚本只读不写仓库（隔离临时引擎，结束自动清理）；
#           上次没跑成功时可直接手动复跑 `npm run verify:injection`。
#     跳过（不建议）：SKIP_POST_PUSH_CHECK=1 git push（与其余检查同开关）。
#
# 注：上面列了 8 个 id，其中 `pushstate` 是「推送状态」的上下文检查，
# 与推送后校验同源；真正新增的 6 组为 eol / docs / defs / v2api / comment /
# sideeffect；injection 为 2026-12-25 新增的第 8 组。脚本整体先跑
# `--no-report`（钩子内不写报告文件，避免脏工作区）。
#
# ----------------------------------------------------------------------------
# 统一入口：scripts/ci_post_push_check.mjs
# ----------------------------------------------------------------------------
# 为什么不把 6 组逻辑抄进本脚本：
#   · 服务端 Actions（post-push.yml）用的就是同一个入口，抄一份必然漂移；
#   · 该脚本已支持 `--only`、`--quiet`、`--no-report`、退出码 0/1/2；
#   · 本脚本只负责「调用 + 翻译退出码 + 打印失败定位」。
#   · 第 8 组 injection 独立入口：scripts/verify_injection_20261224.mjs
#     （用户 2026-12-25 要求「每次改动先跑 verify:injection」，本次接入同源）。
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
#   SKIP_POST_PUSH_CHECK=1   跳过本文件这 8 组检查
#   SKIP_INJECTION_CHECK=1   只跳过第 8 组 injection（其余 7 组照拦）
# 例：SKIP_POST_PUSH_CHECK=1 git push
#   SKIP_AUTO_REPORT=1       跳过「推送前自动生成 ci 报告」那一步（其余 8 组照跑）
#   AUTO_REPORT_FORCE=1      即使自指轮（只改 ci-*.json）也生成报告（默认跳过）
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
  echo "[pre-push] 已通过 SKIP_POST_PUSH_CHECK=1 跳过 8 组检查" >&2
  exit 0
fi

CHECK_JS="scripts/ci_post_push_check.mjs"
if [ ! -f "$CHECK_JS" ]; then
  echo "[pre-push] 检查入口 $CHECK_JS 不存在，跳过" >&2
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "✗ pre-push 检查未通过：找不到 node，无法执行 8 组检查。"
  echo "  处理：安装 Node.js 后重试；或临时跳过（不建议）：SKIP_POST_PUSH_CHECK=1 git push"
  echo ""
  exit 1
fi

echo ""
echo "──────────────── pre-push 8 组检查（推送前）────────────────"

# SKIP_DOC_MERGE_CHECK=1 的向后兼容：
#   这个开关原本只用于跳过「文档内容检查」（pre-push 以前只做这一件事）。
#   现在那件事对应 6 组里的 docs 组，所以把它翻译成 --only 去掉 docs；
#   其余 5 组照跑。注意：pre-merge-commit 仍由 merge-check.sh 整体跳过。
if [ "$SKIP_DOC_MERGE_CHECK" = "1" ]; then
  echo "[pre-push] SKIP_DOC_MERGE_CHECK=1 → 跳过 docs 组，其余 5 组（+injection）照跑" >&2
  node "$CHECK_JS" --no-report --only pushstate,eol,defs,v2api,comment,sideeffect
else
  node "$CHECK_JS" --no-report
fi
CODE=$?

# ── 第 8 组 injection（2026-12-25 新增）：T4/T5 宿主注入接入后验证 ──
#   用户要求：每次改动先跑一遍 verify:injection -> 这里做成自动闸门。
#   用完整模式（S1–S7）；--quick 只跑 S1/S2，不算数。
#   脚本缺失 → 跳过（与其他检查器的 SKIP 约定一致）。
#   单独开关 SKIP_INJECTION_CHECK=1 可只跳过本组，其余 7 组照拦。
INJ_JS="scripts/verify_injection_20261224.mjs"
INJ_CODE=0
if [ "$SKIP_INJECTION_CHECK" = "1" ]; then
  echo ""
  echo "[pre-push] SKIP_INJECTION_CHECK=1 → 跳过 injection 组" >&2
elif [ -f "$INJ_JS" ]; then
  echo ""
  echo "──────────────── [8/8] injection · T4/T5 宿主注入接入后验证（完整模式 S1–S7）────────────────"
  node "$INJ_JS"
  INJ_CODE=$?
else
  echo ""
  echo "[pre-push] injection 检查脚本 $INJ_JS 不存在，跳过" >&2
fi

if [ $CODE -eq 0 ] && [ $INJ_CODE -eq 0 ]; then
  echo "✓ pre-push 检查通过"
  echo ""
  # ── 推送前自动生成 ci 报告（2026-12-26 新增 · A 方案）──
  #   git 没有 post-push 钩子，这里在「8 组全 PASS、即将放行推送」时
  #   生成这次提交的 output/post_push/ci-<S>.json；只生成、不入库（写库另走确认）。
  #   自指保护：若 HEAD 的改动全为 output/post_push/ci-*.json（只是在入库上一份
  #   ci 报告），跳过生成，避免「入库→生成→再入库」无限滚。
  #   SKIP_AUTO_REPORT=1 可跳过本步；AUTO_REPORT_FORCE=1 让自指轮也生成（默认跳过）。
  if [ "$SKIP_AUTO_REPORT" != "1" ] && [ -f scripts/ci_post_push_check.mjs ]; then
    AUTO_SHA=$(git rev-parse --short HEAD 2>/dev/null || true)
    if [ -n "$AUTO_SHA" ]; then
      AUTO_TOUCHED=$(git show --name-only --format= HEAD 2>/dev/null)
      AUTO_SELFREF=1
      if [ -z "$AUTO_TOUCHED" ]; then
        AUTO_SELFREF=0
      else
        for _f in $AUTO_TOUCHED; do
          case "$_f" in
            output/post_push/ci-*.json) ;;
            *) AUTO_SELFREF=0; break ;;
          esac
        done
      fi
      if [ "$AUTO_SELFREF" = "1" ] && [ "$AUTO_REPORT_FORCE" != "1" ]; then
        echo "✓ 自指轮（仅入库 ci 报告）→ 跳过自动生成 ci-${AUTO_SHA}.json"
      else
        node scripts/ci_post_push_check.mjs --base "${AUTO_SHA}^" --after "$AUTO_SHA" >/dev/null 2>&1 || true
        if [ -f "output/post_push/ci-${AUTO_SHA}.json" ]; then
          echo "✓ 已自动生成 output/post_push/ci-${AUTO_SHA}.json（推送前，幂等）"
        fi
      fi
    fi
  fi
  exit 0
fi

echo ""
if [ $CODE -eq 2 ]; then
  echo "✗ pre-push 检查环境不可用（退出码 2），已阻止本次推送。"
  echo "  可能原因：git 不可用 / 不在工作区 / 检查器缺失。"
elif [ $CODE -ne 0 ]; then
  echo "✗ pre-push 检查未通过（退出码 $CODE），已阻止本次推送。"
fi
if [ $INJ_CODE -ne 0 ]; then
  echo "✗ injection 组未通过（退出码 $INJ_CODE）：T4/T5 宿主注入接入验证有 WARN/FAIL，已阻止本次推送。"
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
echo "    · injection   → 注入未生效 / 端点没 await / rejected 崩 / 注入 async 忘声明 → 看上方 ⚠️ 行；手动复跑：npm run verify:injection"
echo ""
echo "  临时跳过（不建议）：SKIP_POST_PUSH_CHECK=1 git push"
echo "  只跳过 injection：SKIP_INJECTION_CHECK=1 git push"
echo "  强制自指轮也生成报告：AUTO_REPORT_FORCE=1 git push"
echo "  手动复跑同一套检查：node $CHECK_JS  &&  npm run verify:injection"
echo ""
exit 1
