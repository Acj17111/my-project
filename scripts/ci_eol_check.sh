#!/bin/sh
# 行尾约定校验 · CI 自动执行入口（POSIX sh）
#
# 用途：在 CI 里运行项目的 check:eol 检查（scripts/check_eol_convention.mjs），
#       发现不符合项或检查命令以非零状态退出时，使 CI 失败并输出便于定位的错误信息。
#
# 设计目标：
#   ① 兼容常见 CI：GitHub Actions / GitLab CI / Jenkins / Azure Pipelines / 本地 shell 均可直接调用；
#      只依赖 POSIX sh + git + node（node 必需，git 必需；不依赖 npm / bash 扩展 / GNU 扩展）。
#   ② 非交互式：无任何 read / confirm / 颜色依赖（NO_COLOR 下自动关闭着色）。
#   ③ 正确传递退出码：
#        0  全部符合约定（通过）
#        1  检出违规（行尾与 .gitattributes 不符 / mixed / --strict 下未声明 eol）
#        2  环境或参数问题（不在 git 仓库 / 无工作区 / node 不可用 / 未知参数）
#   ④ 失败时输出清晰原因与具体文件：违规文件清单（逐文件给出「期望 vs 实际」）、
#      修复命令、以及排查线索（core.autocrlf、git 版本、node 版本）。
#
# 用法：
#   sh scripts/ci_eol_check.sh                 # 默认：全量检查，违规即失败
#   sh scripts/ci_eol_check.sh --strict        # 额外把「未声明 eol 属性」也算违规
#   sh scripts/ci_eol_check.sh --require-no-autocrlf
#                                              # 要求 core.autocrlf=false（默认不强求）
#   sh scripts/ci_eol_check.sh --soft          # 只告警不失败（灰度期）
#   sh scripts/ci_eol_check.sh --json          # 输出机器可读 JSON（失败仍以退出码表达）
#   sh scripts/ci_eol_check.sh --quiet         # 只输出结论行
#   sh scripts/ci_eol_check.sh --help          # 显示帮助
#
# 与 scripts/ci_check_eol.sh 的关系：
#   ci_check_eol.sh 是原有「本地/CI 通用」包装脚本（含 w/lf 基线、环境信息打印等）；
#   本脚本是面向 CI 的「增强入口」：失败时额外输出逐文件「期望 vs 实际」与修复命令、
#   支持 --json / --quiet / 非交互式输出，并明确区分环境问题(2)与代码问题(1)。
#   两者共用同一判据（check_eol_convention.mjs），不会出现结论分歧。

set -u

STRICT=0
SOFT=0
REQUIRE_NO_AUTOCRLF=0
AS_JSON=0
QUIET=0

for arg in "$@"; do
  case "$arg" in
    --strict) STRICT=1 ;;
    --soft) SOFT=1 ;;
    --require-no-autocrlf) REQUIRE_NO_AUTOCRLF=1 ;;
    --json) AS_JSON=1 ;;
    --quiet) QUIET=1 ;;
    -h|--help)
      sed -n '2,32p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "[ci-eol-check] 未知参数: $arg（可用 --strict / --soft / --require-no-autocrlf / --json / --quiet / --help）" >&2
      exit 2
      ;;
  esac
done

# ── 非交互式输出：不依赖 TTY，不使用 read/确认；NO_COLOR 约定关闭着色 ──
COLOR=0
if [ -t 1 ] && [ "${NO_COLOR:-}" = "" ] && [ "${TERM:-dumb}" != "dumb" ]; then
  COLOR=1
fi
say() {
  if [ "$QUIET" = "1" ]; then return 0; fi
  if [ "$COLOR" = "1" ]; then printf '%s\n' "$*"; else printf '%s\n' "$*"; fi
}
err() {
  if [ "$COLOR" = "1" ]; then printf '%s\n' "$*" >&2; else printf '%s\n' "$*" >&2; fi
}

# ── 前置 1：node 可用 ────────────────────────────────────────
if ! command -v node >/dev/null 2>&1; then
  err "[ci-eol-check] ERROR 找不到 node，无法执行行尾校验"
  exit 2
fi

# ── 前置 2：在 git 仓库内 ────────────────────────────────────
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "$REPO_ROOT" ]; then
  err "[ci-eol-check] ERROR 当前目录不是 git 仓库，无法校验行尾约定"
  exit 2
fi

cd "$REPO_ROOT" || { err "[ci-eol-check] ERROR 无法切换到仓库根目录: $REPO_ROOT"; exit 2; }

# ── 前置 3：工作区已检出（裸仓库没有工作区，行尾检查无意义）──
if [ "$(git rev-parse --is-bare-repository 2>/dev/null || true)" = "true" ]; then
  err "[ci-eol-check] ERROR 当前是裸仓库，没有工作区可校验；请先 checkout"
  exit 2
fi

if [ ! -f "scripts/check_eol_convention.mjs" ]; then
  err "[ci-eol-check] ERROR 找不到 scripts/check_eol_convention.mjs"
  exit 2
fi

# ── 环境信息（排查「本地过 / CI 不过」的首要线索）────────────
AUTOCRLF="$(git config core.autocrlf 2>/dev/null || echo '(未设置)')"
HEAD_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo '(未知)')"
NODE_VER="$(node -v 2>/dev/null || echo '(未知)')"
GIT_VER="$(git --version 2>/dev/null || echo '(未知)')"

if [ "$AS_JSON" = "0" ] && [ "$QUIET" = "0" ]; then
  say "[ci-eol-check] 环境信息"
  say "[ci-eol-check]   仓库         : $REPO_ROOT"
  say "[ci-eol-check]   HEAD         : $HEAD_SHA"
  say "[ci-eol-check]   core.autocrlf: $AUTOCRLF"
  say "[ci-eol-check]   node         : $NODE_VER"
  say "[ci-eol-check]   git          : $GIT_VER"
  say ""
fi

# ── 可选守卫：要求 core.autocrlf=false ───────────────────────
# autocrlf=true 时，工作区行尾由「eol 属性 + autocrlf」共同决定，无法单独证伪 eol 属性是否写对。
if [ "$REQUIRE_NO_AUTOCRLF" = "1" ] && [ "$AUTOCRLF" != "false" ]; then
  err "[ci-eol-check] ERROR --require-no-autocrlf 已指定，但 core.autocrlf=$AUTOCRLF"
  err "[ci-eol-check]       请先执行: git config core.autocrlf false && git checkout-index -f -a"
  exit 2
fi

# ── 主校验：调用项目的 check:eol（check_eol_convention.mjs）───
EXTRA=""
if [ "$STRICT" = "1" ]; then EXTRA="$EXTRA --strict"; fi

# JSON 模式下把检测器输出原样转为 JSON 到 stdout；否则走人类可读输出
if [ "$AS_JSON" = "1" ]; then
  # 输出 JSON 到 stdout；stderr 丢弃（避免污染 JSON）。不写临时文件。
  # shellcheck disable=SC2086
  JSON_OUT="$(node scripts/check_eol_convention.mjs --json $EXTRA 2>/dev/null)"
  CODE=$?
  if [ -n "$JSON_OUT" ]; then
    printf '%s\n' "$JSON_OUT"
  else
    printf '{"ok":false,"error":"检测器未产出 JSON 输出（退出码 %s）"}\n' "$CODE"
  fi
  # 结果汇总到 stderr（不污染 stdout 的 JSON）
  if [ "$CODE" = "0" ]; then
    err "[ci-eol-check] PASS 行尾约定全部符合"
    exit 0
  elif [ "$CODE" = "2" ]; then
    err "[ci-eol-check] ERROR 校验脚本自身未跑起来（见 stderr）"
    exit 2
  else
    if [ "$SOFT" = "1" ]; then
      err "[ci-eol-check] WARN 存在行尾违规，但 --soft 模式不阻断"
      exit 0
    fi
    err "[ci-eol-check] FAIL 存在行尾违规"
    exit 1
  fi
fi

# shellcheck disable=SC2086
if [ "$QUIET" = "1" ]; then
  node scripts/check_eol_convention.mjs $EXTRA >/dev/null 2>&1
else
  node scripts/check_eol_convention.mjs $EXTRA
fi
CODE=$?

# ── 失败时：额外输出可定位的逐文件「期望 vs 实际」与修复命令 ──
if [ "$CODE" != "0" ] && [ "$CODE" != "2" ]; then
  # 用 --json 拿结构化违规明细（同一判据，避免与主校验结论分歧）
  # shellcheck disable=SC2086
  DETAIL_JSON="$(node scripts/check_eol_convention.mjs --json $EXTRA 2>/dev/null || true)"
  if [ -n "$DETAIL_JSON" ]; then
    if [ "$QUIET" = "0" ]; then
      echo ""
      echo "[ci-eol-check] 违规明细（逐文件：期望 vs 实际）"
      node -e '
        const fs = require("fs");
        let raw = "";
        process.stdin.on("data", (d) => raw += d);
        process.stdin.on("end", () => {
          const lineStats = (rel) => {
            try {
              const buf = fs.readFileSync(rel);
              let crlf = 0, lf = 0, firstCrlf = -1, firstLf = -1;
              let line = 0;
              for (let i = 0; i < buf.length; i++) {
                if (buf[i] === 10) {
                  line++;
                  if (i > 0 && buf[i - 1] === 13) { crlf++; if (firstCrlf < 0) firstCrlf = line; }
                  else { lf++; if (firstLf < 0) firstLf = line; }
                }
              }
              return { crlf, lf, firstCrlf, firstLf };
            } catch (e) {
              return null;
            }
          };
          try {
            const j = JSON.parse(raw);
            const list = j.violations || [];
            for (const v of list) {
              console.log("  - " + v.rel);
              console.log("      " + (v.detail || "") + (v.kind ? " [" + v.kind + "]" : ""));
              const st = lineStats(v.rel);
              if (st) {
                let s2 = "      行尾统计: CRLF " + st.crlf + " 行, LF " + st.lf + " 行";
                if (st.firstLf > 0) s2 += " | 首个 LF 在第 " + st.firstLf + " 行";
                if (st.firstCrlf > 0 && st.firstCrlf !== st.firstLf) s2 += " | 首个 CRLF 在第 " + st.firstCrlf + " 行";
                console.log(s2);
              }
            }
            if (list.length === 0) console.log("  (无违规明细)");
          } catch (e) {
            console.log("  (解析明细失败: " + e.message + ")");
          }
        });
      ' <<EOF
$DETAIL_JSON
EOF
    fi
  fi

  if [ "$SOFT" = "1" ]; then
    err "[ci-eol-check] WARN 存在行尾违规，但 --soft 模式不阻断（灰度期）"
    exit 0
  fi

  err ""
  err "[ci-eol-check] FAIL 存在行尾违规，CI 将失败"
  err "[ci-eol-check] 修复方式："
  err "[ci-eol-check]   1) git add --renormalize <文件>"
  err "[ci-eol-check]   2) git checkout-index -f -a   # 重新检出，eol 属性重新生效"
  err "[ci-eol-check]   3) 若仍不符，检查 .gitattributes 是否被后置规则覆盖"
  err "[ci-eol-check] 排查线索：core.autocrlf=$AUTOCRLF（若为 true，本地可能假阳性通过）"
  exit 1
fi

if [ "$CODE" = "2" ]; then
  err "[ci-eol-check] ERROR 校验脚本自身未跑起来（见上方输出）"
  exit 2
fi

if [ "$QUIET" = "1" ]; then
  printf '%s
' "[ci-eol-check] PASS 行尾约定全部符合"
else
  say ""
  say "[ci-eol-check] PASS 行尾约定全部符合"
fi
exit 0
