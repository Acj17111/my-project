#!/bin/sh
# wait_edsdk_and_gen_docx_20261220.sh
#
# 【用途】等 editor_sdk（http://127.0.0.1:39099/mcp）恢复后，自动补齐 2 个缺失的 docx：
#   - docs/预算取费设计稿_20261220_v1.docx
#   - docs/output目录排除版本管理方案_20261220_v1.docx
#   随后跑 check_changed_docs_content.py 校验改动文档。
#
# 【为什么单独写这个】2026-12-20 editor_sdk 卡死（get_pool_status 超时 / 401），
#   两个 md 的 docx 生成不了（convert_doc 依赖 editor_sdk）。用户要求「等 editor_sdk
#   恢复后再继续生成 docx」，故用本脚本后台轮询，恢复即补齐。
#
# 【副作用声明】只读探测 + 生成 docs/ 下的两个 docx + 跑文档内容校验（不改 store /
#   不提交 / 不推送）。日志写 logs/wait_edsdk_and_gen_docx_20261220.log。
#   还原命令：删掉生成的 2 个 .docx 即可；不动其它文件。
#   目标范围：docs/预算取费设计稿_*、docs/output目录排除版本管理方案_*、docs/仓库同级 logs/。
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
mkdir -p logs
: > "$LOG"

echo "[wait] 开始等待 editor_sdk 恢复（最多 ${MAX_MIN} 分钟，每 60s 探测）" | tee -a "$LOG"

while [ "$(date +%s)" -lt "$DEADLINE" ]; do
  JS=$(node scripts/check_editor_sdk.mjs --json 2>/dev/null | tail -1)
  case "$JS" in
    *'"ok":true'*)
      echo "[wait] $(date '+%H:%M:%S') editor_sdk 已恢复，开始生成 docx" | tee -a "$LOG"
      ok=0
      for md in "docs/预算取费设计稿_20261220_v1.md" "docs/output目录排除版本管理方案_20261220_v1.md"; do
        echo "[wait] 生成 $md 的 docx ..." | tee -a "$LOG"
        if python scripts/md2docx_batch.py "$md" >> "$LOG" 2>&1; then
          echo "[wait]   ✓ $md docx 生成" | tee -a "$LOG"
        else
          echo "[wait]   ✗ $md docx 生成失败（看日志）" | tee -a "$LOG"
          ok=1
        fi
      done
      echo "[wait] 跑 check_changed_docs_content 校验改动文档 ..." | tee -a "$LOG"
      python scripts/check_changed_docs_content.py >> "$LOG" 2>&1
      echo "[wait] 完成" | tee -a "$LOG"
      exit $ok
      ;;
    *)
      echo "[wait] $(date '+%H:%M:%S') 仍未恢复（$JS）" >> "$LOG"
      sleep 60
      ;;
  esac
done

echo "[wait] 超时（${MAX_MIN} 分钟）仍未恢复" | tee -a "$LOG"
exit 1
