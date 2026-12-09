#!/bin/sh
# 合并后兜底检查（post-merge）
#
# 为什么需要这个：git 在 **fast-forward 合并时不产生合并提交**，
# pre-merge-commit 根本不会被调用。实测确认过：
#     git merge test-bad        → Fast-forward，hook 静默放过
#     git merge test-bad --no-ff → hook 拦住
# 也就是说只装 pre-merge-commit 会有漏网场景。
#
# post-merge 在合并完成（含 fast-forward）后触发，此时工作区已更新，
# 无法阻止本次合并，但能立刻报出问题，避免问题被推到更下游。
#
# 退出码对 git 无影响（post 类 hook 的返回值被忽略），
# 所以这里用醒目输出 + 非零返回给调用方脚本用。

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
[ -z "$REPO_ROOT" ] && exit 0
cd "$REPO_ROOT" || exit 0
[ -f "scripts/check_changed_docs_content.py" ] || exit 0
[ "$SKIP_DOC_MERGE_CHECK" = "1" ] && exit 0

OUT=$(python3 scripts/check_changed_docs_content.py --merge-check 2>&1)
CODE=$?

if [ $CODE -ne 0 ]; then
  echo "" >&2
  echo "════════════════════════════════════════════════════" >&2
  echo " ⚠  合并已完成，但文档内容检查未通过" >&2
  echo "════════════════════════════════════════════════════" >&2
  echo "" >&2
  echo "$OUT" >&2
  echo "" >&2
  echo " 本次是 fast-forward 合并，pre-merge-commit 不会触发，" >&2
  echo " 因此只能在合并后报出。问题改动已在当前分支上。" >&2
  echo "" >&2
  echo " 建议：修正后重新提交；后续合并请用" >&2
  echo "       git merge --no-ff <branch>   让检查在合并前生效" >&2
  echo "" >&2
  exit 1
fi

exit 0
