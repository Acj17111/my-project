#!/bin/sh
# 行尾约定校验 · CI 包装脚本
#
# 用途：在流水线里跑 `scripts/check_eol_convention.mjs`，并额外做两项
#       「本地能过、CI 却该炸」的守卫 —— 这两项是本脚本存在的理由：
#
#   ① 打印出 core.autocrlf 的实际取值:
#      开发机 core.autocrlf=true 时，即便 .gitattributes 写错，工作区
#      也可能碰巧是 CRLF，导致假阳性通过。CI 上一般 autocrlf=false，
#      是唯一能证伪 eol 属性的环境。
#      本脚本不据此判定成败（autocrlf=true 也可能是合法的本地环境），
#      只把它打进日志 —— 排查「本地过 / CI 不过」时这是首要线索。
#      若需要强制要求 autocrlf=false，用 --require-no-autocrlf。
#
#   ② 确认工作区确实完成了 checkout:
#      对裸仓库或部分 CI 的浅检出跑本检查没有意义（没有工作区文件）。
#
# 退出码（并入 git/CI 语义）：
#   0  通过
#   1  存在行尾违规 → CI 应失败
#   2  环境不满足（不在 git 仓库 / 无工作区 / node 不可用）→ 环境问题，不是代码问题
#
# 用法（两种写法等价；仓库索引已置 100755，可直接执行）：
#   ./scripts/ci_check_eol.sh                # 直接执行（chmod +x 已随仓库记录）
#   sh scripts/ci_check_eol.sh               # 默认：违规即失败
#   sh scripts/ci_check_eol.sh --strict      # 额外把「未声明 eol 属性」也算违规
#   sh scripts/ci_check_eol.sh --soft        # 只告警不失败（灰度期用）
#   # 或对脚本传入以下参数（两种入口都适用）
#   ./scripts/ci_check_eol.sh --strict
#   ./scripts/ci_check_eol.sh --soft
#   ./scripts/ci_check_eol.sh --require-no-autocrlf
#
# 兼容：
#   POSIX sh（dash / bash / busybox 均可）。不依赖 GNU 扩展。
#   不需要 npm —— 直接调 node，避免 CI 里 npm 版本差异引入噪音。

set -u

STRICT=""
SOFT=0
REQUIRE_NO_AUTOCRLF=0
for arg in "$@"; do
  case "$arg" in
    --strict) STRICT="--strict" ;;
    --soft)   SOFT=1 ;;
    --require-no-autocrlf) REQUIRE_NO_AUTOCRLF=1 ;;
    -h|--help)
      sed -n '2,34p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "[ci-eol] 未知参数: $arg（可用 --strict / --soft / --require-no-autocrlf / --help）" >&2
      exit 2
      ;;
  esac
done

# ── 前置 1：node 可用 ────────────────────────────────────────
if ! command -v node >/dev/null 2>&1; then
  echo "[ci-eol] 找不到 node，无法执行校验" >&2
  exit 2
fi

# ── 前置 2：在 git 仓库内 ────────────────────────────────────
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
if [ -z "$REPO_ROOT" ]; then
  echo "[ci-eol] 当前目录不是 git 仓库，无法校验行尾约定" >&2
  exit 2
fi

cd "$REPO_ROOT" || exit 2

# ── 前置 3：工作区已 checkout ────────────────────────────────
# 裸仓库没有工作区，ls-files --eol 的 w/ 列会不可靠
if [ "$(git rev-parse --is-bare-repository 2>/dev/null)" = "true" ]; then
  echo "[ci-eol] 当前是裸仓库，没有工作区可校验；请先 checkout" >&2
  exit 2
fi

if [ ! -f "scripts/check_eol_convention.mjs" ]; then
  echo "[ci-eol] 找不到 scripts/check_eol_convention.mjs" >&2
  exit 2
fi

# ── 环境信息（便于排查「本地过 / CI 不过」）────────────────
AUTOCRLF="$(git config core.autocrlf || echo '(未设置)')"
echo "[ci-eol] 环境信息"
echo "[ci-eol]   仓库        : $REPO_ROOT"
echo "[ci-eol]   HEAD        : $(git rev-parse --short HEAD 2>/dev/null)"
echo "[ci-eol]   core.autocrlf: $AUTOCRLF"
echo "[ci-eol]   node        : $(node -v)"
echo ""

# ── 可选守卫：要求 autocrlf=false ───────────────────────────
# 为什么需要：autocrlf=true 时，工作区行尾是「eol 属性 + autocrlf」共同决定的，
# 无法单独证伪 eol 属性是否写对。要真正验证约定，需在 autocrlf=false 下跑。
if [ "$REQUIRE_NO_AUTOCRLF" = "1" ]; then
  if [ "$AUTOCRLF" != "false" ]; then
    echo "[ci-eol] FAIL --require-no-autocrlf 已指定，但 core.autocrlf=$AUTOCRLF" >&2
    echo "[ci-eol]      请先执行: git config core.autocrlf false && 重新 checkout 工作区" >&2
    exit 2
  fi
  echo "[ci-eol] autocrlf=false 已确认，本次校验可单独证伪 eol 属性"
  echo ""
fi

# ── 主校验 ──────────────────────────────────────────────────
# 注意：用 `node 脚本` 而不是 `npm run check:eol`，避免 npm 日志污染输出，
# 也避免 CI 里 npm 不可用或版本差异。
node scripts/check_eol_convention.mjs $STRICT
CODE=$?

# ── 附加判据：w/lf 数量 ─────────────────────────────────────
# 与 check_eol_convention.mjs 的判据独立，用于交叉验证。
# 期望 4，均为按规则应保持 LF 的例外文件：
#   .gitattributes        属性文件自身（避免自己改自己）
#   dist/check-remotes    Linux/macOS 可执行脚本（shebang）
#   scripts/ci_check_eol.sh  本 CI 脚本自身（shebang，需可直接执行）
#   scripts/classify_http_errors_20261216.sh  抓包分类可执行入口（shebang）
# 注意 grep -c 在无匹配时返回 1 且输出 0，用 || true 规避 set -e 语义差异。
LF_COUNT="$(git ls-files --eol 2>/dev/null | grep -c 'w/lf' || true)"
EXPECT_LF=4

echo ""
echo "[ci-eol] w/lf 文件数: $LF_COUNT（期望 $EXPECT_LF）"
if [ "$LF_COUNT" != "$EXPECT_LF" ]; then
  echo "[ci-eol] ⚠ w/lf 数量与基线不符，当前 w/lf 的文件："
  git ls-files --eol 2>/dev/null | grep 'w/lf' | sed 's/^/[ci-eol]   /' || true
  if [ "$CODE" = "0" ]; then
    CODE=1
  fi
fi

# ── 结论 ────────────────────────────────────────────────────
echo ""
case "$CODE" in
  0)
    echo "[ci-eol] PASS 行尾约定全部符合"
    exit 0
    ;;
  2)
    echo "[ci-eol] ERROR 校验脚本自身未跑起来（见上方输出）"
    exit 2
    ;;
  *)
    if [ "$SOFT" = "1" ]; then
      echo "[ci-eol] WARN 存在行尾违规，但 --soft 模式不阻断（灰度期）"
      exit 0
    fi
    echo "[ci-eol] FAIL 存在行尾违规，CI 应失败"
    echo "[ci-eol] 修复：git add --renormalize <文件> 后重新检出；"
    echo "[ci-eol]       若仍不符，检查 .gitattributes 是否被后置规则覆盖"
    exit 1
    ;;
esac
