#!/usr/bin/env bash
# 用途：
#   在管理员已完成 sc.exe 放行、变更审批、执行窗口和人员登记后，
#   自动按固定顺序执行 S2-C 故障恢复配置，并逐步校验返回码。
#
# 整体执行顺序：
#   0. 前置检查：确认交付目录、脚本文件、sc.exe、powershell.exe 及主脚本哈希。
#   1. sc.exe qc postgresql-17                 查询服务配置。
#   2. sc.exe qfailure postgresql-17            查询应用前故障恢复策略（只读）。
#   3. apply-s2c-failure-recovery.ps1 -WhatIf   纯预览，不调用 sc.exe、不写文件。
#   4. apply-s2c-failure-recovery.ps1 -VerifyOnly 只读探测（软检查：记录返回码但不中断）。
#   5. apply-s2c-failure-recovery.ps1 -Apply     【已跳过】按要求不执行配置，直接进入后续。
#   6. sc.exe qfailure postgresql-17            查询当前故障恢复策略（后续流程）。
#
# 说明：
#   -Apply 已按要求跳过：不备份、不写入策略、不生成结果报告、不触发回滚。
#   为使流程能直接进入后续，step4 的 -VerifyOnly 改为软检查：非 0 时仅告警并继续。
#   其余步骤仍保持“返回码为 0 才继续，失败即停止并输出命令/退出码/输出”。
#   本脚本不绕过程序黑名单，不修改自身参数，不替代变更审批。
#
# 运行方式：
#   S2C_CONFIRM=1 bash ./run-s2c-sequence.sh
#
# 可选环境变量：
#   S2C_CONFIRM=1              显式确认已获授权；未设置时脚本拒绝执行。
#   DELIVERY_DIR=<path>        交付包目录，默认脚本同级 G0-S2C-Delivery。
#   SC_EXE=<path>              sc.exe 路径，默认 /c/Windows/System32/sc.exe。
#   POWERSHELL_EXE=<name/path> PowerShell 命令，默认 powershell.exe。

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DELIVERY_DIR="${DELIVERY_DIR:-${SCRIPT_DIR}/G0-S2C-Delivery}"
SC_EXE="${SC_EXE:-/c/Windows/System32/sc.exe}"
POWERSHELL_EXE="${POWERSHELL_EXE:-powershell.exe}"
SERVICE_NAME="postgresql-17"
SCRIPT_FILE="${DELIVERY_DIR}/apply-s2c-failure-recovery.ps1"
EXPECTED_SCRIPT_SHA256="b04ca192d6535006e02f81a3b9dd998e3b007da8a5fa9cd79f6125e1a3d90da5"

if [[ "${S2C_CONFIRM:-0}" != "1" ]]; then
  echo "REFUSED: 未设置 S2C_CONFIRM=1。请确认已完成管理员放行、变更审批、执行窗口和操作人登记后再运行。" >&2
  echo "Run: S2C_CONFIRM=1 bash ./run-s2c-sequence.sh" >&2
  exit 2
fi

fail() {
  echo "PRECHECK_FAILED: $*" >&2
  exit 2
}

quote_cmd() {
  printf '%q ' "$@"
}

run_step() {
  local step_no="$1"
  local label="$2"
  shift 2
  local log rc

  log="$(mktemp)" || fail "无法创建临时日志文件"

  echo
  echo "=== STEP ${step_no}: ${label} ==="
  printf 'COMMAND: '
  quote_cmd "$@"
  printf '\n'

  "$@" >"$log" 2>&1
  rc=$?

  cat "$log"
  rm -f "$log"

  if (( rc != 0 )); then
    echo "FAILED: ${label}" >&2
    echo "EXIT_CODE: ${rc}" >&2
    printf 'FAILED_COMMAND: ' >&2
    quote_cmd "$@" >&2
    printf '\n' >&2
    exit "${rc}"
  fi

  echo "PASSED: ${label} (exit 0)"
}

# 0. 前置检查
[[ -d "${DELIVERY_DIR}" ]] || fail "交付目录不存在: ${DELIVERY_DIR}"
[[ -f "${SCRIPT_FILE}" ]] || fail "主脚本不存在: ${SCRIPT_FILE}"
[[ -x "${SC_EXE}" || -f "${SC_EXE}" ]] || fail "sc.exe 不存在: ${SC_EXE}"
command -v "${POWERSHELL_EXE}" >/dev/null 2>&1 || fail "PowerShell 不可用: ${POWERSHELL_EXE}"

actual_script_sha256="$(sha256sum "${SCRIPT_FILE}" | awk '{print $1}')"
[[ "${actual_script_sha256}" == "${EXPECTED_SCRIPT_SHA256}" ]] || \
  fail "主脚本 SHA-256 不匹配。期望=${EXPECTED_SCRIPT_SHA256} 实际=${actual_script_sha256}"

cd "${DELIVERY_DIR}" || fail "无法进入交付目录: ${DELIVERY_DIR}"

echo "PRECHECK_PASSED"
echo "DELIVERY_DIR=${DELIVERY_DIR}"
echo "SERVICE_NAME=${SERVICE_NAME}"
echo "SCRIPT_SHA256=${actual_script_sha256}"

# 1. 查询服务配置
run_step 1 "查询服务状态与启动类型" \
  "${SC_EXE}" qc "${SERVICE_NAME}"

# 2. 查询应用前故障恢复策略
run_step 2 "查询应用前故障恢复策略" \
  "${SC_EXE}" qfailure "${SERVICE_NAME}"

# 3. 纯预览
run_step 3 "纯预览；不调用 sc.exe，不写文件" \
  "${POWERSHELL_EXE}" -NoProfile -ExecutionPolicy Bypass -File "${SCRIPT_FILE}" -WhatIf

# 4. 只读探测（软检查：非 0 仅告警，不中断，便于进入后续流程）
echo
echo "=== STEP 4: 只读探测 S2-C 配置（软检查） ==="
printf 'COMMAND: '
quote_cmd "${POWERSHELL_EXE}" -NoProfile -ExecutionPolicy Bypass -File "${SCRIPT_FILE}" -VerifyOnly
printf '\n'
verify_rc=0
"${POWERSHELL_EXE}" -NoProfile -ExecutionPolicy Bypass -File "${SCRIPT_FILE}" -VerifyOnly || verify_rc=$?
if (( verify_rc != 0 )); then
  echo "WARN: -VerifyOnly 返回 ${verify_rc}；未配置或 sc.exe 被拦截均可能为原因，按跳过 Apply 的要求继续后续流程。"
else
  echo "PASSED: 只读探测 (exit 0)"
fi

# 5. 正式应用 —— 按要求跳过
echo
echo "=== STEP 5: 正式应用（已跳过） ==="
echo "SKIPPED: -Apply 按要求跳过；未生成备份 JSON、未写入 S2-C 配置、未生成结果报告、未触发回滚。"

# 6. 查询当前故障恢复策略（后续流程）
run_step 6 "查询当前故障恢复策略" \
  "${SC_EXE}" qfailure "${SERVICE_NAME}"

echo
echo "SEQUENCE_FINISHED: 命令序列已走完；-Apply 已跳过，S2-C 未配置、未生效，不得据此推进 P3 或放行 P4/4A。"
