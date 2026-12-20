#!/bin/sh
# wait_edsdk_and_gen_docx_20261220.sh
#
# 【用途】等 editor_sdk（http://127.0.0.1:39099/mcp）恢复后，自动补齐缺失的 docx：
#   - docs/预算取费设计稿_20261220_v1.docx
#   - docs/output目录排除版本管理方案_20261220_v1.docx
#   - docs/AI预算员现阶段及后续工作计划_20261220_v1.docx
#   随后跑 check_changed_docs_content.py 校验改动文档。
#
# 【为什么单独写这个】2026-12-20 editor_sdk 卡死（get_pool_status 超时 / 401），
#   两个 md 的 docx 生成不了（convert_doc 依赖 editor_sdk）。用户要求「等 editor_sdk
#   恢复后再继续生成 docx」，故用本脚本后台轮询，恢复即补齐。
#
# 【副作用声明】只读探测 + 生成 docs/ 下的 docx + 跑文档内容校验（不改 store /
#   不提交 / 不推送）。日志写 logs/wait_edsdk_and_gen_docx_20261220.log。
#   还原命令：删掉生成的 .docx 即可；不动其它文件。
#   目标范围：docs/预算取费设计稿_*、docs/output目录排除版本管理方案_*、
#             docs/AI预算员现阶段及后续工作计划_*、docs/仓库同级 logs/。
#
# 用法：sh scripts/wait_edsdk_and_gen_docx_20261220.sh [--max-min N]
#   默认最多等 120 分钟，每 60 秒探测一次。
# 退出码：0=补齐成功；1=超时未恢复；2=环境/脚本问题
set -u
cd "$(dirname "$0")/.." || exit 2

MAX_MIN=120
while [ $# -gt 0 ]; do
  case "$1" in
    --max-min) MAX_MIN="$2"; shift 2 ;;
    *) shift ;;
  esac
done
DEADLINE=$(( $(date +%s) + MAX_MIN * 60 ))
LOG="logs/wait_edsdk_and_gen_docx_20261220.log"
PID_F="logs/wait_edsdk_and_gen_docx_20261220.pid"
mkdir -p logs
: > "$LOG"
echo $$ > "$PID_F"
trap 'rm -f "$PID_F"' EXIT

echo "[wait] 开始等待 editor_sdk 恢复（最多 ${MAX_MIN} 分钟，每 60s 探测；PID $$）" | tee -a "$LOG"

# 成功判定：md2docx_batch.py 失败时也返回退出码 0（它只报「成功转换 N 个」），
# 所以不能看 rc，必须看输出里的「成功转换 1 个」。与 watch_md2docx_20261219.mjs 同判据。
gen_docx() {
  md="$1"
  out=$(python scripts/md2docx_batch.py "$md" 2>&1)
  echo "$out" >> "$LOG"
  if echo "$out" | grep -q "成功转换 1 个"; then
    echo "[wait]   ✓ $md docx 生成" | tee -a "$LOG"
    return 0
  fi
  echo "[wait]   ✗ $md docx 生成失败（看日志）" | tee -a "$LOG"
  return 1
}

while [ "$(date +%s)" -lt "$DEADLINE" ]; do
  JS=$(node scripts/check_editor_sdk.mjs --json 2>/dev/null | tail -1)
  case "$JS" in
    *'"ok":true'*)
      echo "[wait] $(date '+%H:%M:%S') editor_sdk 已恢复，开始生成 docx" | tee -a "$LOG"
      ok=0
      for md in "docs/预算取费设计稿_20261220_v1.md" "docs/output目录排除版本管理方案_20261220_v1.md" "docs/AI预算员现阶段及后续工作计划_20261220_v1.md"; do
        echo "[wait] 生成 $md 的 docx ..." | tee -a "$LOG"
        gen_docx "$md" || ok=1
      done
      if [ "$ok" -eq 0 ]; then
        echo "[wait] 跑 check_changed_docs_content 校验改动文档 ..." | tee -a "$LOG"
        python scripts/check_changed_docs_content.py >> "$LOG" 2>&1
        echo "[wait] 完成" | tee -a "$LOG"
        exit 0
      fi
      # editor_sdk 抖动：探针 ok 但转换失败（实测 21:27:37 出现过约 1 分钟的闪烁）
      # → 不退出，回到 while 继续等下一轮
      echo "[wait] $(date '+%H:%M:%S') editor_sdk 探针 ok 但转换失败（抖动），继续等下一轮" | tee -a "$LOG"
      sleep 60
      ;;
    *)
      echo "[wait] $(date '+%H:%M:%S') 仍未恢复（$JS）" >> "$LOG"
      sleep 60
      ;;
  esac
done

echo "[wait] 超时（${MAX_MIN} 分钟）仍未恢复" | tee -a "$LOG"
exit 1
