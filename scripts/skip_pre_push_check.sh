#!/bin/sh
# ============================================================================
# scripts/skip_pre_push_check.sh · 一键「跳过指定几组」检查的 push 包装
# ============================================================================
#
# 背景：pre-push 钩子（scripts/hooks/pre-push-check.sh）自带的环境变量只能
#   · SKIP_POST_PUSH_CHECK=1  跳过全部 8 组
#   · SKIP_INJECTION_CHECK=1  只跳过第 8 组 injection
#   · SKIP_DOC_MERGE_CHECK=1  只跳过 docs 组
# 想跳「任意几组」只能手写环境变量 / 手拼 --only，很绕。本脚本把这一步包起来。
#
# ============ 8 组检查 id（与 ci_post_push_check.mjs / 钩子一致）============
#   1 pushstate  2 eol  3 docs  4 defs  5 v2api  6 comment  7 sideeffect
#   8 injection（第 8 组；由钩子单独跑 verify_injection_20261224.mjs，不进 ci-*.json）
#
# ============ 用法 ============
#   ./scripts/skip_pre_push_check.sh --skip docs,eol git push origin main
#   ./scripts/skip_pre_push_check.sh --skip injection git push origin main
#   ./scripts/skip_pre_push_check.sh --skip docs,eol,comment --dry-run git push origin main   # 只打印
#   ./scripts/skip_pre_push_check.sh --skip all git push origin main     # 等价 SKIP_POST_PUSH_CHECK=1
#   ./scripts/skip_pre_push_check.sh --list                              # 列出可用组 id
#
# 参数：
#   --skip <ids>   要跳过的组，逗号分隔；all = 跳过全部 8 组
#   --base <ref>   比较基线（默认 HEAD~1），传给 ci_post_push_check --base
#   --dry-run      只打印将要执行的环境变量与命令（不 push、不写报告）
#   --list         列出 8 个组 id
#   -h, --help     帮助
#   之后（或 -- 之后）的所有参数原样交给 `git push`（如 origin main）。
#
# ============ 行为 ============
#   · 跳过 injection → 设 SKIP_INJECTION_CHECK=1（钩子认）
#   · 跳过 docs      → 设 SKIP_DOC_MERGE_CHECK=1（钩子认）
#   · 跳过全部 8 组  → 设 SKIP_POST_PUSH_CHECK=1
#   · 跳过其余组（1/2/4/5/6/7）：钩子没有逐组开关，改为
#       先手动跑 `ci_post_push_check --no-report --base <base> --only <剩余组>`（不含 injection），
#       预跑 FAIL 就阻止推送；通过后再以 SKIP 环境变量放行 push（避免钩子重跑被跳过组）。
#       剩余组里若还有未跳过的 eol 等，钩子被 SKIP 后不会再查——所以预跑里已覆盖除 injection 外全部剩余组；
#       injection 若未跳过，须单独确认（见下）。
#   · injection 未在跳过列表里时，本脚本会先单独跑 `verify_injection_20261224.mjs` 确认；
#     除非你在 --skip 里写了 injection（即已明确跳过它）。
#
# ============ 退出码 ============
#   0  全部成功（预跑全过 + push 成功）
#   1  --only 预跑或 injection 预检有 FAIL（阻止 push）
#   2  用法/环境错误（不在仓库、无 node、未知组 id）
#
# ============ ⚠️ 副作用声明 ============
#   ⚠️ 会修改 git 远端（执行 git push）；--dry-run 时不改任何东西。
#   还原路径：push 前先记下原 HEAD；如需回滚，用 git reset --hard <原 HEAD> 恢复本地，
#   已推送的提交需 git revert <提交> 再 push 还原（不 force，保留历史）。
#   目标范围：仅当前仓库的远端分支（git push 的目标），不改工作区文件、不写 data/。
#
# 注：本脚本只是 git push 的包装（不碰 pre-push 钩子本身）；钩子的 8 组一个不少，
#     只是按你的要求临时跳过指定几组。
# ============================================================================

set -u

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "$REPO_ROOT" ]; then
  echo "[skip-pre-push] 不在 git 仓库内" >&2
  exit 2
fi
cd "$REPO_ROOT" || exit 2

ALL_GROUPS="pushstate eol docs defs v2api comment sideeffect injection"

usage() {
  sed -n '2,57p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}

SKIP_IDS=""
BASE="HEAD~1"
DRY=0
LIST=0
# 剩余参数（原样交给 git push），逐项追加到位置参数里
set -- "$@"   # no-op，保持 $@ 原状
PUSH_COUNT=0
PUSH_ARGS=""

# 第一遍：解析本脚本自己的选项，其余参数拼成 PUSH_ARGS
while [ $# -gt 0 ]; do
  case "$1" in
    --skip) SKIP_IDS="${2:-}"; shift 2 ;;
    --base) BASE="${2:-}"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --list) LIST=1; shift ;;
    -h|--help) usage ;;
    --) shift
        while [ $# -gt 0 ]; do
          if [ -z "$PUSH_ARGS" ]; then PUSH_ARGS="$1"; else PUSH_ARGS="$PUSH_ARGS $1"; fi
          shift
        done
        break ;;
    *) if [ -z "$PUSH_ARGS" ]; then PUSH_ARGS="$1"; else PUSH_ARGS="$PUSH_ARGS $1"; fi; shift ;;
  esac
done

if [ "$LIST" = "1" ]; then
  echo "可用组 id（--skip 逗号分隔，all = 全部 8 组）："
  for g in $ALL_GROUPS; do echo "  - $g"; done
  exit 0
fi

if [ -z "$SKIP_IDS" ]; then
  echo "[skip-pre-push] 需要 --skip <组id,...>（用 --list 查看可选值；参数写法见 --help）" >&2
  exit 2
fi

# 校验 --skip 并把逗号分隔摊成空格
SKIP_MATCHED=""
for id in $(echo "$SKIP_IDS" | tr ',' ' '); do
  if [ "$id" = "all" ]; then
    SKIP_MATCHED="$ALL_GROUPS"
    break
  fi
  ok=0
  for g in $ALL_GROUPS; do [ "$g" = "$id" ] && ok=1; done
  if [ "$ok" = "0" ]; then
    echo "[skip-pre-push] 未知组 id：$id（用 --list 查看可选值）" >&2
    exit 2
  fi
  case " $SKIP_MATCHED " in *" $id "*) ;; *) SKIP_MATCHED="$SKIP_MATCHED $id" ;; esac
done
SKIP_MATCHED="${SKIP_MATCHED# }"

# 拆分：钩子环境变量组 / 手动预跑组
SKIP_INJ=0
SKIP_DOCS=0
MANUAL=""
for g in $ALL_GROUPS; do
  case " $SKIP_MATCHED " in
    *" $g "*)
      case "$g" in
        injection) SKIP_INJ=1 ;;
        docs) SKIP_DOCS=1 ;;
        *) MANUAL="$MANUAL $g" ;;
      esac
      ;;
  esac
done
MANUAL="${MANUAL# }"

IS_ALL=0
[ "$SKIP_MATCHED" = "$ALL_GROUPS" ] && IS_ALL=1

# 要手动预跑的「剩余组」（除 injection 外的补集）
REMAIN=""
for g in $ALL_GROUPS; do
  case "$g" in injection) continue ;; esac
  case " $SKIP_MATCHED " in *" $g "*) ;; *) REMAIN="$REMAIN,$g" ;; esac
done
REMAIN="${REMAIN#,}"

# 钩子认的环境变量（跳过项之外的组由 SKIP_POST_PUSH_CHECK 放行）
if [ "$IS_ALL" = "1" ]; then
  ENV_PREFIX="SKIP_POST_PUSH_CHECK=1"
else
  ENV_PREFIX=""
  [ "$SKIP_INJ" = "1" ] && ENV_PREFIX="SKIP_INJECTION_CHECK=1"
  [ "$SKIP_DOCS" = "1" ] && { if [ -n "$ENV_PREFIX" ]; then ENV_PREFIX="$ENV_PREFIX SKIP_DOC_MERGE_CHECK=1"; else ENV_PREFIX="SKIP_DOC_MERGE_CHECK=1"; fi; }
fi

echo "[skip-pre-push] 跳过：$SKIP_MATCHED"
if [ -n "$MANUAL" ]; then
  echo "[skip-pre-push] 其中 $MANUAL 钩子无专用开关 → 先手动预跑剩余组，再以 SKIP 放行推送"
fi
if [ "$IS_ALL" = "0" ] && [ -n "$REMAIN" ]; then
  echo "[skip-pre-push] 预跑剩余组：--only $REMAIN（--base $BASE）"
  if [ "$DRY" = "1" ]; then
    echo "  node scripts/ci_post_push_check.mjs --no-report --base $BASE --only $REMAIN"
  else
    if ! node scripts/ci_post_push_check.mjs --no-report --base "$BASE" --only "$REMAIN" >/dev/null 2>&1; then
      echo "[skip-pre-push] ✗ 剩余组预跑有 FAIL，已阻止推送（看上面输出）" >&2
      node scripts/ci_post_push_check.mjs --no-report --base "$BASE" --only "$REMAIN" 2>&1 | tail -15
      exit 1
    fi
    echo "[skip-pre-push] ✓ 剩余组全部通过"
  fi
fi

# injection 未跳过时单独确认（它与前 7 组是两条独立路径）
if [ "$SKIP_INJ" = "0" ] && [ "$IS_ALL" = "0" ]; then
  echo "[skip-pre-push] injection 未跳过 → 预检 verify_injection_20261224.mjs"
  if [ "$DRY" = "1" ]; then
    echo "  node scripts/verify_injection_20261224.mjs"
  else
    if ! node scripts/verify_injection_20261224.mjs >/dev/null 2>&1; then
      echo "[skip-pre-push] ✗ injection 预检 FAIL，已阻止推送" >&2
      node scripts/verify_injection_20261224.mjs 2>&1 | tail -15
      exit 1
    fi
    echo "[skip-pre-push] ✓ injection 通过"
  fi
fi

# 没有剩余组时（已跳过全部）不需要预跑
if [ -n "$ENV_PREFIX" ]; then echo "[skip-pre-push] 将执行：$ENV_PREFIX $PUSH_ARGS"; else echo "[skip-pre-push] 将执行：$PUSH_ARGS"; fi
if [ "$DRY" = "1" ]; then
  exit 0
fi

if [ -n "$ENV_PREFIX" ]; then echo "[skip-pre-push] 执行：$ENV_PREFIX $PUSH_ARGS"; else echo "[skip-pre-push] 执行：$PUSH_ARGS"; fi
if [ -n "$ENV_PREFIX" ]; then
  # shellcheck disable=SC2086
  env $ENV_PREFIX $PUSH_ARGS
  exit $?
else
  # shellcheck disable=SC2086
  $PUSH_ARGS
  exit $?
fi
