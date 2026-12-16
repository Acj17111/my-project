#!/bin/sh
# 合并前检查（pre-merge-commit 专用；pre-push 已改用 pre-push-check.sh）
#
# 检查什么：本次相对基线的改动里，docs/*.md 转换后是否丢内容。
# 基线怎么选：origin/main → origin/master → master → main，逐个探测（见脚本内 BASE_CANDIDATES）。
#
# 退出码约定（git 靠这个阻止合并）：
#   0  通过，或无可检查内容
#   1  检查失败 → git 中止合并/推送
#   其他 视为失败（宁可拦住，不放行）

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
if [ -z "$REPO_ROOT" ]; then
  echo "[merge-check] 不在 git 仓库内，跳过" >&2
  exit 0
fi

cd "$REPO_ROOT" || exit 0

if [ ! -f "scripts/check_changed_docs_content.py" ]; then
  echo "[merge-check] 校验脚本不存在，跳过" >&2
  exit 0
fi

# 允许临时跳过（紧急情况用，需显式设置）
if [ "$SKIP_DOC_MERGE_CHECK" = "1" ]; then
  echo "[merge-check] 已通过 SKIP_DOC_MERGE_CHECK=1 跳过" >&2
  exit 0
fi

echo ""
echo "──────────────── 合并前文档内容检查 ────────────────"
python3 scripts/check_changed_docs_content.py --merge-check
CODE=$?

if [ $CODE -ne 0 ]; then
  echo ""
  echo "✗ 合并前检查未通过，已阻止本次操作。"
  echo ""
  echo "  原因：改动过的 md 转换后丢内容（多为裸尖括号被当 HTML 标签吞掉）。"
  echo "  处理："
  echo "    1) 看上面列出的文件与「缺失 N」"
  echo "    2) 把可疑尖括号改全角（＜ ＞）或改文字描述"
  echo "    3) 重建三件套：python3 scripts/md2docx_batch.py <md>"
  echo "    4) 重新提交后重试合并"
  echo ""
  echo "  临时跳过（不建议）：SKIP_DOC_MERGE_CHECK=1 git merge ..."
  echo ""
  exit 1
fi

echo "✓ 合并前检查通过"
echo ""
exit 0
