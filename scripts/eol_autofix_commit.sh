#!/usr/bin/env bash
# eol_autofix_commit.sh — 改完文件后：自动检查 eol → 修复 → 提交（默认不 push）
#
# ============ 它解决什么问题 ============
# 本仓 .gitattributes 约定：文本文件 eol=crlf（*.sh/*.py/*.slide 例外 eol=lf）。
# 但 eol 属性只影响「检出后落盘格式」，不改变仓库 blob —— 所以编辑器/Python 文本模式
# 把文件存成 LF 时，`git status` 可能完全干净，直到 `git push` 被 pre-push 行尾检查
# （scripts/ci_post_push_check.mjs 的 eol 组）拦下才知道踩坑（2026-12-21 踩过：
# scripts/enable_bluetooth_on_boot_20261221.ps1）。
#
# 本脚本把这套流程固化：改完代码 → 跑一次 → 本次改动的文件逐个核 eol → 不合就修
# → 复检 → 提交。不用再记「git ls-files --eol 的 w/ 列为准」。
#
# ============ 复用的既有实现（不重复造轮子）============
#   scripts/scan_eol.py --fix --apply   逐文件修工作区行尾（含 BOM/UTF-16 处理）
#   scripts/ci_post_push_check.mjs      eol 组判据（与 pre-push 钩子同源）
#   git ls-files --eol                  最终确认用（只看 w/ 列）
#
# ============ 用法 ============
#   ./scripts/eol_autofix_commit.sh                       # 检查+修复本次改动并提交
#   ./scripts/eol_autofix_commit.sh -m "fix: 文案修改"    # 指定提交信息
#   ./scripts/eol_autofix_commit.sh --dry-run            # 只检查/展示将修复什么，不写盘不提交
#   ./scripts/eol_autofix_commit.sh --no-commit          # 只检查+修复，不提交（自己再 commit）
#   ./scripts/eol_autofix_commit.sh --base <ref>         # 指定比较基线（默认 HEAD）
#   ./scripts/eol_autofix_commit.sh --all                # 检查全部已跟踪文件（不只本次改动）
#   ./scripts/eol_autofix_commit.sh --file a.ps1,b.md    # 只处理指定文件
#   ./scripts/eol_autofix_commit.sh -h | --help
#
# ============ 语义与安全 ============
#   · 默认只处理「本次改动」的已跟踪文本文件（`git diff --name-only HEAD` +
#     `git diff --cached --name-only` 的并集），不会顺手动其它文件。
#   · 修复只改工作区行尾（+ 必要时保留 UTF-8 BOM）；内容零变化。
#   · eol 修复本身不产生内容提交（blob 按 LF 归一化），所以若「只有行尾变了、
#     没有内容改动」，本脚本不会制造空提交，而是提示你：内容改了应先 --no-commit
#     再 commit，或直接 commit（git 会自动带上行尾）。
#   · 未跟踪（untracked）的文件不处理（它们不受 .gitattributes 约束），
#     除非用 --file 显式指定。
#
# ============ 退出码 ============
#   0  通过（全部合规，或已修复并通过）/ 已提交
#   1  有无法自动修复的违规（mixed / 未知属性 / --dry-run 下有违规）
#   2  参数/环境问题（不在 git 仓库 / 缺 node / 缺 python）
#
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
cd "$ROOT" || exit 2

BASE="HEAD"
DRY=0
NO_COMMIT=0
ALL=0
FILES=""
MSG=""
EXTRA=()

usage() {
  sed -n '2,50p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage ;;
    --dry-run) DRY=1; shift ;;
    --no-commit) NO_COMMIT=1; shift ;;
    --all) ALL=1; shift ;;
    --base) BASE="${2:-}"; shift 2 ;;
    -m) MSG="${2:-}"; shift 2 ;;
    --file)
      FILES="${2:-}"
      if [ -z "$FILES" ]; then echo "错误：--file 后需要跟逗号分隔的文件列表" >&2; exit 2; fi
      shift 2 ;;
    *) EXTRA+=("$1"); shift ;;
  esac
done

if [ ! -f "scripts/ci_post_push_check.mjs" ] || [ ! -f "scripts/scan_eol.py" ]; then
  echo "[eol-autofix] 找不到 scripts/ci_post_push_check.mjs 或 scripts/scan_eol.py（是否在仓库根？）" >&2
  exit 2
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[eol-autofix] 找不到 node" >&2; exit 2
fi
PY=python3
command -v python3 >/dev/null 2>&1 || PY=python
if ! command -v "$PY" >/dev/null 2>&1; then
  echo "[eol-autofix] 找不到 python / python3" >&2; exit 2
fi
if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "[eol-autofix] 当前目录不是 git 仓库" >&2; exit 2
fi

# ── 提交函数（bash 必须在调用前定义）────────────────────────────────
do_commit() {
  if [ -n "$MSG" ]; then
    git commit -m "$MSG"
    rc=$?
  else
    # 默认信息：自动列出改动文件
    CHANGED="$(git diff --cached --name-only | head -5 | tr '\n' ' ')"
    git commit -m "chore(eol): 自动检查并规范化行尾（${CHANGED% }）" 2>/dev/null || git commit -m "chore(eol): 自动检查并规范化行尾"
    rc=$?
  fi
  if [ "$rc" -eq 0 ]; then
    echo ""
    echo "✓ 已提交：$(git log --oneline -1)"
  else
    echo "✗ 提交失败（rc=$rc），请检查 git 状态"
  fi
  return "$rc"
}

# ── 1) 确定要检查的已跟踪文本文件 ───────────────────────────────────
LIST_ARGS=()
if [ -n "$FILES" ]; then
  # 用户显式指定：按逗号拆，逐个确认存在
  IFS=',' read -ra _arr <<< "$FILES"
  for f in "${_arr[@]}"; do
    [ -z "$f" ] && continue
    LIST_ARGS+=("$f")
  done
elif [ "$ALL" = "1" ]; then
  LIST_ARGS=("--all")
else
  # 本次改动：工作区未暂存 + 已暂存 的并集（相对 HEAD）
  while IFS= read -r f; do [ -n "$f" ] && LIST_ARGS+=("$f"); done < <(
    git -c core.quotepath=false diff --name-only "$BASE" 2>/dev/null
  )
  while IFS= read -r f; do [ -n "$f" ] && LIST_ARGS+=("$f"); done < <(
    git -c core.quotepath=false diff --cached --name-only "$BASE" 2>/dev/null
  )
  # 去重
  if [ "${#LIST_ARGS[@]}" -gt 0 ]; then
    mapfile -t LIST_ARGS < <(printf '%s\n' "${LIST_ARGS[@]}" | awk '!seen[$0]++')
  fi
fi

if [ "$ALL" = "1" ]; then
  TARGET_DESC="全部已跟踪文件"
else
  if [ "${#LIST_ARGS[@]}" -eq 0 ]; then
    echo "[eol-autofix] 没有发现本次改动的文件（相对 $BASE）—— 无需处理。"
    echo "              若刚改完文件还没暂存，请先 git add 或改用 --file <文件>。"
    exit 0
  fi
  TARGET_DESC="本次改动 ${#LIST_ARGS[@]} 个文件"
fi

echo ""
echo "──────────────── eol 自动检查与修复（$TARGET_DESC，基线 $BASE）────────────────"

# ── 2) 逐文件核对 eol 状态（git ls-files --eol，与 pre-push 判据同源）──
# 输出格式: `i/lf  w/crlf  attr/text eol=crlf	path`
BAD_FILES=()
CONFORM_FILES=()
if [ "$ALL" = "1" ]; then
  # 全量：直接走 check_eol_convention.mjs（与 CI 判据同源）
  JSON_OUT="$(node scripts/check_eol_convention.mjs --json 2>/dev/null || true)"
  if printf '%s' "$JSON_OUT" | grep -q '"violations"'; then
    echo "$JSON_OUT" | "$PY" -c "
import sys, json
d = json.load(sys.stdin)
vs = d.get('violations') or []
for v in vs:
    print(v.get('rel',''))
" > /tmp/_eol_bad.txt 2>/dev/null || true
    while IFS= read -r f; do [ -n "$f" ] && BAD_FILES+=("$f"); done < /tmp/_eol_bad.txt
    rm -f /tmp/_eol_bad.txt
  fi
else
  for f in "${LIST_ARGS[@]}"; do
    if [ ! -e "$f" ]; then
      # 文件被删了：跳过（不在本次修复范围）
      continue
    fi
    line="$(git ls-files --eol -- "$f" 2>/dev/null | head -1)"
    if [ -z "$line" ]; then
      # 未跟踪文件：不受 .gitattributes 约束，仅提示
      echo "  [skip] $f  （未跟踪，不受 eol 属性约束）"
      continue
    fi
    # 解析: w 列 + attr
    wcol="$(printf '%s' "$line" | awk '{print $2}')"   # e.g. w/crlf / w/lf / w/-text / w/mixed
    attr="$(printf '%s' "$line" | sed 's/.*attr//')"
    w="${wcol#w/}"
    if [ "$w" = "-text" ]; then
      continue   # 二进制
    fi
    if [ "$w" = "mixed" ]; then
      BAD_FILES+=("$f")
      echo "  [BAD]  $f  (w/mixed，CRLF 与 LF 混用)"
      continue
    fi
    if printf '%s' "$attr" | grep -q "eol=crlf"; then
      want="crlf"
    elif printf '%s' "$attr" | grep -q "eol=lf"; then
      want="lf"
    else
      want=""   # 属性未声明：不强制
    fi
    if [ -n "$want" ] && [ "$w" != "$want" ]; then
      BAD_FILES+=("$f")
      echo "  [BAD]  $f  (期望 w/$want，实际 w/$w)"
    else
      CONFORM_FILES+=("$f")
    fi
  done
fi

if [ "${#BAD_FILES[@]}" -eq 0 ]; then
  echo "✓ eol 全部合规（${#CONFORM_FILES[@]} 个文件检查通过）"
  # 若本次有内容改动且想提交：直接提交（不强制）
  if [ "$NO_COMMIT" = "1" ] || [ "$DRY" = "1" ]; then
    echo "（--no-commit / --dry-run，不提交）"
    exit 0
  fi
  # 没有可提交内容（只是行尾/无改动）→ 不造空提交
  if git diff --quiet && git diff --cached --quiet; then
    echo "（没有可提交的内容改动，不制造空提交）"
    exit 0
  fi
  do_commit
  exit $?
fi

# ── 3) 修复 ─────────────────────────────────────────────────────────
echo ""
echo "发现 ${#BAD_FILES[@]} 个行尾不符/混用的文件："

if [ "$DRY" = "1" ]; then
  echo "（--dry-run：不写盘、不提交）以下文件将被修复："
  for f in "${BAD_FILES[@]}"; do echo "    $f"; done
  exit 1
fi

# 用 scan_eol.py --fix --apply 逐文件修（保留 BOM 与内容）。
# 注意：scan_eol.py 修复成功也会返回 rc=1（沿用「扫描发现不匹配」的语义），
# 不能拿 rc 判成败 —— 所以这里不看 rc，改由下面「复检」判定是否真修好。
for f in "${BAD_FILES[@]}"; do
  "$PY" scripts/scan_eol.py --fix --apply "$f" >/dev/null 2>&1 || true
done

# ── 4) 复检 ─────────────────────────────────────────────────────────
echo ""
REMAIN=0
FIXED=0
for f in "${BAD_FILES[@]}"; do
  line="$(git ls-files --eol -- "$f" 2>/dev/null | head -1)"
  wcol="$(printf '%s' "$line" | awk '{print $2}')"
  w="${wcol#w/}"
  attr="$(printf '%s' "$line" | sed 's/.*attr//')"
  if [ "$w" = "-text" ]; then continue; fi
  if printf '%s' "$attr" | grep -q "eol=crlf"; then want="crlf";
  elif printf '%s' "$attr" | grep -q "eol=lf"; then want="lf";
  else want=""; fi
  if [ "$w" = "mixed" ] || { [ -n "$want" ] && [ "$w" != "$want" ]; }; then
    echo "  ✗ 仍未修复：$f  (w/$w)"
    REMAIN=$((REMAIN+1))
  else
    FIXED=$((FIXED+1))
  fi
done

if [ "$REMAIN" -gt 0 ]; then
  echo "✗ 有 $REMAIN 个文件无法自动修复（mixed 或未声明属性），请手工处理后再提交"
  exit 1
fi

echo "✓ 复检通过：$FIXED / ${#BAD_FILES[@]} 个文件行尾已转为合规"

# 修复可能改了工作区内容（行尾）—— 需要 add 让索引更新（若 blob 未变则无差异）
for f in "${BAD_FILES[@]}"; do
  git add -- "$f" 2>/dev/null || true
done

# ── 5) 提交 ─────────────────────────────────────────────────────────
if [ "$NO_COMMIT" = "1" ]; then
  echo "（--no-commit：已修复并 add，未提交）"
  exit 0
fi

if git diff --cached --quiet; then
  echo "（行尾修复未产生内容变化 / 无暂存内容，不制造空提交）"
  echo "  若你改了内容，请先 git add 再 commit。"
  exit 0
fi

do_commit
exit $?
