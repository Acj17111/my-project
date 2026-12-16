#!/usr/bin/env bash
# classify_http_errors_20261216.sh — 按 errCode 区分 415 / 413 的抓包分类脚本（可执行入口）
#
# 用途：把抓包结果（JSON 数组 / JSON Lines / HAR）按 errCode 分类为
#       415 / 413 / OTHER / MISSING_ERRCODE / PARSE_ERROR 五类，并输出汇总。
#       核心逻辑在 scripts/classify_http_errors_20261216.py，本文件只是可直接
#       执行的薄包装：定位 Python 解释器 → 原样转发全部参数 → 透传退出码。
#
# 直接运行：
#   ./scripts/classify_http_errors_20261216.sh packets.json
#   ./scripts/classify_http_errors_20261216.sh packets.json --json
#   cat packets.json | ./scripts/classify_http_errors_20261216.sh --file - --quiet
#   ./scripts/classify_http_errors_20261216.sh --help
#
# 退出码（与 .py 一致）：
#   0  全部识别（415/413/OTHER）
#   1  存在 MISSING_ERRCODE 或 PARSE_ERROR（需要人工看）
#   2  参数 / 文件错误，或本机缺少可用的 Python
#
# 兼容：
#   bash 3.2+（macOS 自带）/ bash 4+ / Git Bash / WSL。本文件必须保持 LF 行尾
#   （shebang 若带 \r 会被内核当成解释器路径的一部分）；行尾约定见 .gitattributes。
#   可用 CLASSIFY_PYTHON=/path/to/python 覆盖解释器自动探测。

set -u

# ── 定位脚本自身所在目录（允许从任意工作目录调用）──────────────────
# 用 readlink -f 解析符号链接；BusyBox/macOS 旧版可能不支持 -f，退回纯 shell 取目录。
resolve_dir() {
  local target="$1"
  if command -v readlink >/dev/null 2>&1; then
    local resolved
    resolved="$(readlink -f "$target" 2>/dev/null || true)"
    if [ -n "$resolved" ]; then
      target="$resolved"
    fi
  fi
  case "$target" in
    */*) printf '%s\n' "${target%/*}";;
    *)   printf '%s\n' ".";;
  esac
}

SCRIPT_DIR="$(resolve_dir "$0")"
PY_SCRIPT="$SCRIPT_DIR/classify_http_errors_20261216.py"

if [ ! -f "$PY_SCRIPT" ]; then
  echo "[classify-http-errors] 找不到核心脚本: $PY_SCRIPT" >&2
  exit 2
fi

# ── 挑选 Python 解释器 ──────────────────────────────────────────
# 顺序：CLASSIFY_PYTHON 显式指定 → python3 → python。
# 跳过 Windows 应用商店占位符（执行返回 9009 且不输出真实版本号）。
find_python() {
  local cand
  for cand in "${CLASSIFY_PYTHON:-}" python3 python; do
    [ -n "$cand" ] || continue
    if command -v "$cand" >/dev/null 2>&1; then
      # 能报出版本才算真可用（占位符会失败）
      if "$cand" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 7) else 1)' >/dev/null 2>&1; then
        printf '%s\n' "$cand"
        return 0
      fi
    fi
  done
  return 1
}

PYTHON="$(find_python || true)"
if [ -z "${PYTHON:-}" ]; then
  echo "[classify-http-errors] 找不到可用的 Python 3.7+ 解释器（尝试了 CLASSIFY_PYTHON / python3 / python）" >&2
  exit 2
fi

# ── 原样转发全部参数，并透传退出码 ───────────────────────────────
"$PYTHON" "$PY_SCRIPT" "$@"
exit $?
