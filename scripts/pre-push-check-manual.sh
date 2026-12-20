#!/usr/bin/env bash
# pre-push-check-manual.sh — 手动跑「pre-push 7 组检查」，推送前先过一遍
#
# ============ 它是什么 ============
# 和 git 钩子 scripts/hooks/pre-push-check.sh 是同一套 7 组检查（同源：都调
# scripts/ci_post_push_check.mjs），但这是**手动入口**——不必真的 git push 也能跑。
#
# 与既有入口的分工（不重复造轮子）：
#   · scripts/hooks/pre-push-check.sh   git push 时由钩子自动跑（阻断式）
#   · scripts/push_with_check.sh        推完之后自动跑「推送后检查」（--no-push 可只检查）
#   · scripts/ci_post_push_check.mjs    统一入口（CI / 钩子 / 手动都调它）
#   · 本脚本                            手动预跑：默认查「待推送的全部改动」（origin/main..HEAD）
#
# ============ 7 组检查（id 与 ci_post_push_check.mjs 的 CHECKS 一致）============
#   1. pushstate  推送状态（HEAD / 分支 / 工作区是否干净）
#   2. eol        行尾约定（增量：本次改动文本文件 vs .gitattributes）
#   3. docs       文档内容（改动的 docs/*.md 转换后是否丢内容）
#   4. defs       定义一致性（同名常量是否分叉）
#   5. v2api      v2 接口存在性（前端声明 vs 后端路由）
#   6. comment    注释与实现一致性
#   7. sideeffect 脚本副作用声明
#
# ============ 用法 ============
#   ./scripts/pre-push-check-manual.sh                  # 默认：查 origin/main..HEAD（待推送）
#   ./scripts/pre-push-check-manual.sh --base HEAD~3    # 指定基线
#   ./scripts/pre-push-check-manual.sh --all            # 全量（相当于 origin/main 很远之前）
#   ./scripts/pre-push-check-manual.sh --only eol,docs  # 只跑指定组
#   ./scripts/pre-push-check-manual.sh --json           # 机器可读 JSON（透传）
#   ./scripts/pre-push-check-manual.sh -h               # 帮助
#
# 退出码：
#   0  全部通过（含 SKIP）
#   1  有阻断项失败（ci_post_push_check 返回 1）
#   2  参数/环境问题（不在 git 仓库 / 无 node / 检查器缺失）
#
# 说明：本脚本只读（不 push / 不 commit / 不改代码）；跑的是 --no-report 版，
#       不会写 output/post_push/*.json 报告、不会脏工作区。

set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
cd "$ROOT" || exit 2

CHECK_JS="scripts/ci_post_push_check.mjs"
BASE="origin/main"
ONLY=""
JSON=""
EXTRA=""

usage() {
  sed -n '2,45p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage ;;
    --base) BASE="${2:-}"; shift 2 ;;
    --all) BASE=""; shift ;;
    --only) ONLY="${2:-}"; shift 2 ;;
    --json) JSON="--json"; shift ;;
    *) EXTRA="$EXTRA $1"; shift ;;
  esac
done

# 基本环境检查
if [ ! -f "$CHECK_JS" ]; then
  echo "[pre-push-manual] 找不到统一入口 $CHECK_JS（是否在仓库根？）" >&2
  exit 2
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[pre-push-manual] 找不到 node，无法执行 7 组检查" >&2
  exit 2
fi
if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "[pre-push-manual] 当前目录不是 git 仓库" >&2
  exit 2
fi

echo ""
echo "──────────────── pre-push 7 组检查（手动，范围：${BASE:-全量}..HEAD）────────────────"

ARGS="--no-report"
[ -n "$BASE" ] && ARGS="$ARGS --base $BASE"
[ -n "$ONLY" ] && ARGS="$ARGS --only $ONLY"
[ -n "$JSON" ] && ARGS="$ARGS $JSON"
ARGS="$ARGS $EXTRA"

# shellcheck disable=SC2086
node "$CHECK_JS" $ARGS
CODE=$?

echo ""
if [ "$CODE" -eq 0 ]; then
  echo "✓ 检查通过（可 push）"
elif [ "$CODE" -eq 2 ]; then
  echo "✗ 环境/参数问题（退出码 2），检查未完成" >&2
else
  echo "✗ 有阻断项失败（退出码 $CODE）" >&2
  echo "  修复看上面被标 ✗ [FAIL] 的组："
  echo "    · eol        → git add --renormalize <文件> 后重新检出"
  echo "    · docs       → 改 docs/*.md 里的可疑尖括号，再 md2docx_batch.py <md>"
  echo "    · defs       → 统一同名常量到单一真源"
  echo "    · v2api      → 补后端路由或删前端声明"
  echo "    · comment    → 修正注释或代码使一致"
  echo "    · sideeffect → 脚本文件头补「副作用声明」「还原路径」"
fi
echo "  手动复跑：node scripts/ci_post_push_check.mjs ${BASE:+--base $BASE}"
exit $CODE
