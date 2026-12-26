#!/bin/sh
# ============================================================================
# scripts/push_auto.sh · git push 包装：push → 自动补录 ci 报告 → 六步核对
# ============================================================================
#
# 用法（由 git alias 调用，不动 git push 本身）：
#   git config alias.pb '!sh scripts/push_auto.sh'   # 在仓库里注册一次（本地 .git/config）
#   git pb origin main                               # = git push origin main + 自动补录
#   git pb                                           # 等价 git push（无参数）
#
# 行为：
#   1. git push "$@"            —— 正常触发 pre-push 8 组；8 组 PASS 后钩子自动生成
#                                  output/post_push/ci-<SHA>.json；push 失败 → 直接退出（不补录）
#   2. node ci_auto_backfill.mjs --no-verify --quiet
#                               —— 扫描刚生成的报告 → 原子预校验 → 入库 commit
#                                  `ci: 入库 <sha> 推送后校验报告（1 份）` → push
#                                  （该 submission 只改 ci-*.json → 自指轮，钩子跳过自动生成）
#   3. node scripts/verify_ci_backfill.mjs --commit <入库提交>
#                               —— 六步核对，打印结论（失败只标 ✗，不阻断——已推送不可回滚）
#
# 环境变量：
#   SKIP_POST_PUSH_CHECK=1 / SKIP_INJECTION_CHECK=1 / SKIP_DOC_MERGE_CHECK=1
#   SKIP_AUTO_REPORT=1    —— 透传给 pre-push 钩子（跳过自动生成报告）
#   PB_BASE=<ref>         —— 透传给 ci_auto_backfill --base：指定比较基线（被描述提交的父）。
#                            有值时先按该基线重生成报告，再入库；默认不用（=扫描到什么入库什么）
#
# 退出码：0 全部成功；1 push 失败或补录失败；2 用法/环境错误
#
# 注：本脚本**不是** git 钩子（hooks/ 下那三个才是）；它只是被 `git pb` 别名调用。
# ============================================================================

set -u

# 脚本可能在任意 cwd 被调用（git alias 由 git 在仓库根执行），统一跳到仓库根
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "$REPO_ROOT" ]; then
  echo "[push_auto] 不在 git 仓库内" >&2
  exit 2
fi
cd "$REPO_ROOT" || exit 2

# ── 1. 先执行真正的 git push（触发 pre-push 8 组 + 钩子自动生成报告）──
#   2026-12-26：网络类失败（exit 128 / timed out / Connection reset）自动重试，
#   钩子/门禁拦截（pre-push exit 1）不重试。次数可用 PB_PUSH_RETRY 覆盖（默认 3）。
PUSH_RETRY="${PB_PUSH_RETRY:-3}"
PUSH_TRY=0
while :; do
  echo "[push_auto] git push $*"
  git push "$@" 2>/tmp/push_auto_err.log
  PUSH_CODE=$?
  PUSH_ERR="$(cat /tmp/push_auto_err.log 2>/dev/null || true)"
  rm -f /tmp/push_auto_err.log
  if [ "$PUSH_CODE" -eq 0 ]; then
    break
  fi
  # 判断是否网络类失败（否则为门禁/钩子拦截 → 不重试）
  # 只看 stderr 网络关键词；仅凭 exit 128 不判网络（权限/remote rejected 也会 128，误重试无意义）
  IS_NET=0
  case "$PUSH_ERR" in
    *"timed out"*|*"timed out"*|*"Connection reset"*|*"Could not resolve host"*|*"Connection refused"*|*"unable to connect"*|*"remote end hung up"*|*"early EOF"*|*"RPC failed"*) IS_NET=1 ;;
  esac
  if [ "$IS_NET" -eq 1 ] && [ "$PUSH_TRY" -lt "$PUSH_RETRY" ]; then
    PUSH_TRY=$((PUSH_TRY + 1))
    echo "[push_auto] git push 网络失败（退出码 $PUSH_CODE），2s 后第 $PUSH_TRY/$PUSH_RETRY 次重试……" >&2
    sleep 2
    continue
  fi
  echo "[push_auto] git push 失败（退出码 $PUSH_CODE），不补录。" >&2
  if [ -n "$PUSH_ERR" ]; then echo "$PUSH_ERR" >&2; fi
  exit 1
done

# ── 2. 自动补录（ci_auto_backfill 扫描 → 入库 → push）──
echo ""
echo "[push_auto] 自动补录 ci 报告……"
if [ -n "${PB_BASE:-}" ]; then
  node scripts/ci_auto_backfill.mjs --no-verify --quiet --base "$PB_BASE"
else
  node scripts/ci_auto_backfill.mjs --no-verify --quiet
fi
BF_CODE=$?
if [ "$BF_CODE" -ne 0 ]; then
  echo "[push_auto] ci_auto_backfill 失败（退出码 $BF_CODE）。" >&2
  exit 1
fi

# 取最近一次入库提交（若有）
AUTO_HEAD="$(git rev-parse --short HEAD)"
LAST_MSG="$(git log -1 --format=%s)"
case "$LAST_MSG" in
  "ci: 入库 "*)
    echo ""
    echo "[push_auto] 六步核对：$LAST_MSG（$AUTO_HEAD）"
    node scripts/verify_ci_backfill.mjs --commit "$AUTO_HEAD"
    VERIFY_CODE=$?
    if [ "$VERIFY_CODE" -ne 0 ]; then
      echo "[push_auto] 六步核对未通过（退出码 $VERIFY_CODE），请查看上方输出。" >&2
    fi
    ;;
  *)
    echo "[push_auto] 本次没有产生入库提交（可能没有待入库报告），跳过核对。"
    ;;
esac

echo ""
echo "[push_auto] 完成。"
exit 0
