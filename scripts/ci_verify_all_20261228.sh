#!/bin/sh
# ============================================================================
# scripts/ci_verify_all_20261228.sh · 一键只读复核（待入库报告 / 推送后校验 / 补录合规 / 本地远端一致）
# ============================================================================
#
# ============ 副作用声明（只读） ============
# 本脚本**只读**：不写仓库文件、不提交、不推送、不改云端、不写 output/post_push/*.json。
#   ① node scripts/ci_auto_backfill.mjs --dry-run   —— 预演模式，明确不动 git、不写报告
#   ② git status --porcelain output/post_push/      —— 只读查询
#   ③ node scripts/ci_post_push_check.mjs --no-report —— 带 --no-report 不写报告文件
#   ④ node scripts/verify_ci_backfill.mjs --commit <sha> —— 只读核对（git show / rev-parse）
#   ⑤ node scripts/verify_ci_backfill.mjs --all     —— 只读核对
#   ⑥ git rev-parse / git status                    —— 只读查询
# 还原路径：无（本脚本不产生任何写入）。
#
# ============ 用法 ============
#   sh scripts/ci_verify_all_20261228.sh                          # 跑 ①②③⑤⑥
#   sh scripts/ci_verify_all_20261228.sh --commit 2e3dc85 28cee66 # 额外跑 ④（每个 sha 一条）
#   sh scripts/ci_verify_all_20261228.sh --skip-all               # 跳过 ⑤（全量较慢，约 3 分钟）
#   sh scripts/ci_verify_all_20261228.sh --json                   # 只输出每项结果行（机器可读）
#   sh scripts/ci_verify_all_20261228.sh --allow-bad d6557ff      # ⑤ 白名单（默认就是 d6557ff）
#   sh scripts/ci_verify_all_20261228.sh --no-allow-bad           # 严格模式：⑤ 任何「有问题」都判 FAIL
#   sh scripts/ci_verify_all_20261228.sh -h | --help
#
#  ⑤ 白名单（3 条已知历史遗留，均报告自身 fail 0、仅结构性比对红）：
#     d6557ff（ci-fd52466 时间戳副本，第④）、6e5d673（ci-fb6e082 连推补生成，第④）、
#     10d0f5c（ci-939538c 单提交范围 before 空，第③）；其余任何「有问题」仍判 FAIL。
#
# ============ 注意 ============
#   · 必须带 `node scripts/` 前缀和 `.mjs` 后缀（scripts 不在 PATH 上）；
#   · verify_ci_backfill 的 --commit 只收**一个** sha，多个提交请写多条（本脚本循环处理）；
#   · ⑤ --all 是逐条核对全部 ci-*.json，较慢（实测 ~3 分钟），赶时间可加 --skip-all。
#
# ============ 退出码 ============
#   0  全部通过（或有未跟踪文件这类仅提示项）
#   1  有失败项（见每项 [FAIL]）
#   2  用法或环境错误（不在 git 仓库 / 未知参数）
# ============================================================================

set -u

JSON=0
SKIP_ALL=0
COMMITS=""
# ⑤ 全量复核白名单：这些补录提交的「有问题」是已知历史遗留（重跑第④项会随 HEAD 前进而变红），不计失败。
#   默认三条已知历史遗留：
#     · d6557ff —— ci-fd52466 时间戳副本报告（pushstate sha 与报告名 sha 不一致）
#     · 6e5d673 —— ci-fb6e082 连推补生成报告（生成时 HEAD 已到 501b4ff，第④项 pushstate 记的是运行时 HEAD，必红）
#     · 10d0f5c —— ci-939538c 单提交范围报告（before 为空 → files=[]，第③项与真实改动比对必红；报告自身 fail 0）
#   可用 --allow-bad <sha...> 覆盖；--no-allow-bad 清空（严格模式，任何「有问题」都判 FAIL）。
ALLOW_BAD="d6557ff 6e5d673 10d0f5c"
ALLOW_BAD_SET=0

while [ $# -gt 0 ]; do
  case "$1" in
    --json) JSON=1; shift ;;
    --skip-all) SKIP_ALL=1; shift ;;
    --commit)
      shift
      while [ $# -gt 0 ] && [ "${1#--}" = "$1" ]; do
        COMMITS="$COMMITS $1"
        shift
      done
      ;;
    --allow-bad)
      shift
      ALLOW_BAD=""
      while [ $# -gt 0 ] && [ "${1#--}" = "$1" ]; do
        ALLOW_BAD="$ALLOW_BAD $1"
        shift
      done
      ;;
    --no-allow-bad)
      ALLOW_BAD=""; ALLOW_BAD_SET=1; shift
      ;;
    -h|--help)
      sed -n '2,40p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "✗ 未知参数：$1（用 --help 查看用法）" >&2
      exit 2
      ;;
  esac
done

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "$REPO_ROOT" ]; then
  echo "✗ 不在 git 仓库内" >&2
  exit 2
fi
cd "$REPO_ROOT" || exit 2

PASS=0
FAIL=0

pass() { PASS=$((PASS+1)); [ "$JSON" -eq 1 ] || echo "  [PASS] $1"; [ "$JSON" -eq 1 ] && echo "PASS|$1"; }
fail() { FAIL=$((FAIL+1)); [ "$JSON" -eq 1 ] || echo "  [FAIL] $1"; [ "$JSON" -eq 1 ] && echo "FAIL|$1"; }
info() { [ "$JSON" -eq 1 ] && echo "INFO|$1" || echo "  [INFO] $1"; }

[ "$JSON" -eq 1 ] || echo ""
[ "$JSON" -eq 1 ] || echo "════════ 一键只读复核（ci_verify_all）════════"

# ── ① 待入库 ci 报告（--dry-run，不动 git）──
OUT1="$(node scripts/ci_auto_backfill.mjs --dry-run 2>&1)"; C1=$?
N1="$(printf '%s\n' "$OUT1" | grep -oE '待入库报告（[0-9]+ 份）' | head -1)"
if [ "$C1" -eq 0 ]; then
  if printf '%s\n' "$OUT1" | grep -q '待入库报告（0 份）'; then
    pass "① 待入库 ci 报告：0 份（没有待入库报告）"
  else
    info "① 待入库 ci 报告：${N1:-有报告待入库}"
  fi
else
  fail "① 待入库 ci 报告：ci_auto_backfill --dry-run 退出码 $C1"
fi

# ── ② output/post_push/ 未跟踪文件 ──
OUT2="$(git status --porcelain output/post_push/ 2>&1)"
if [ -z "$OUT2" ]; then
  pass "② output/post_push/ 未跟踪：0 个"
else
  info "② output/post_push/ 有未跟踪：$(printf '%s\n' "$OUT2" | wc -l | tr -d ' ') 个"
fi

# ── ③ 推送后校验（HEAD~1..HEAD，不写报告）──
OUT3="$(node scripts/ci_post_push_check.mjs --no-report 2>&1)"; C3=$?
S3="$(printf '%s\n' "$OUT3" | grep -oE '通过 [0-9]+ / 失败 [0-9]+ / 跳过 [0-9]+' | head -1)"
if [ "$C3" -eq 0 ]; then
  pass "③ 推送后校验（HEAD~1..HEAD）：${S3:-通过}"
else
  fail "③ 推送后校验：退出码 $C3"
fi

# ── ④ 指定提交的六步核对（可选，每 sha 一条）──
if [ -n "$COMMITS" ]; then
  for sha in $COMMITS; do
    OUT4="$(node scripts/verify_ci_backfill.mjs --commit "$sha" 2>&1)"; C4=$?
    if [ "$C4" -eq 0 ]; then
      pass "④ 六步核对 $sha：补录合规"
    else
      fail "④ 六步核对 $sha：退出码 $C4"
    fi
  done
fi

# ── ⑤ 全量补录复核（--all，较慢）──
#   白名单：ALLOW_BAD 里的补录提交，其「有问题」是已知历史遗留（不计失败）；
#   其它任何「有问题」仍判 FAIL。白名单外的失败会列出提交号，便于定位。
if [ "$SKIP_ALL" -eq 1 ]; then
  info "⑤ 全量补录复核：已跳过（--skip-all）"
else
  OUT5="$(node scripts/verify_ci_backfill.mjs --all 2>&1)"; C5=$?
  N5="$(printf '%s\n' "$OUT5" | grep -c '补录合规')"
  BAD5="$(printf '%s\n' "$OUT5" | grep -c '有问题')"
  if [ "$C5" -eq 0 ]; then
    pass "⑤ 全量补录复核（--all）：${N5} 条合规，${BAD5} 条有问题"
  else
    # 从输出里取「有问题」的补录提交号：每条块标题行是「## CI 补录核对 · <sha>（补录 <S>）」
    #   用 POSIX awk（不依赖 gawk 的 match(..., array)）
    BAD_SHAS="$(printf '%s\n' "$OUT5" | awk '
      /^## CI 补录核对 · / { line=$0; sub(/^.*· /, "", line); sub(/（.*$/, "", line); sha=line; next }
      /^结论：✗ 有问题/ { if (sha != "") print sha }
    ')"
    NOT_ALLOWED=""
    for s in $BAD_SHAS; do
      case " $ALLOW_BAD " in
        *" $s "*) : ;;
        *) NOT_ALLOWED="$NOT_ALLOWED $s" ;;
      esac
    done
    if [ -z "$NOT_ALLOWED" ] && [ -n "$BAD_SHAS" ]; then
      pass "⑤ 全量补录复核（--all）：${N5} 条合规；${BAD5} 条有问题均为已知白名单（$(echo $BAD_SHAS | tr '\n' ' ')），不计失败"
    else
      fail "⑤ 全量补录复核（--all）：退出码 $C5（${BAD5} 条有问题；非白名单：${NOT_ALLOWED:-$(echo $BAD_SHAS)}）"
    fi
  fi
fi

# ── ⑥ 本地/远端一致 + 工作区 ──
HEAD_SHA="$(git rev-parse --short HEAD 2>/dev/null)"
ORIG_SHA="$(git rev-parse --short origin/main 2>/dev/null)"
if [ "$HEAD_SHA" = "$ORIG_SHA" ] && [ -n "$HEAD_SHA" ]; then
  pass "⑥ 本地/远端一致：HEAD = origin/main = $HEAD_SHA"
else
  fail "⑥ 本地/远端不一致：HEAD=$HEAD_SHA origin/main=$ORIG_SHA"
fi
DIRTY="$(git status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
if [ "$DIRTY" -eq 0 ]; then
  pass "⑥ 工作区干净（0 个改动）"
else
  info "⑥ 工作区有 $DIRTY 个未提交/未跟踪项（仅提示，不计失败）"
fi

[ "$JSON" -eq 1 ] || echo ""
[ "$JSON" -eq 1 ] || echo "════════ 结论：通过 $PASS / 失败 $FAIL ════════"
if [ "$FAIL" -eq 0 ]; then
  exit 0
else
  exit 1
fi
