#!/usr/bin/env bash
# push_retry_20261220.sh — 带自动重试的 git push 包装（应对 GitHub SSH 偶发连接重置）
#
# ============ 它是什么 ============
# 一段很薄的包装：先 `git push`，失败就等一会儿再试，最多重试 N 次。
# 背景：GitHub SSH（端口 22）偶发 `Connection reset by 20.205.243.166 port 22`，
#       属网络层瞬时问题（不是代码/配置问题）。历史上（v21 等）都是等几分钟重试即恢复。
#       本脚本把这件「手动重试」的事自动化，不改 remote、不动认证方式、不碰任何业务数据。
#
# 与既有脚本的分工（不重复造轮子）：
#   · scripts/push_with_check.sh      推送 + 推送后 6 组校验（不带重试）
#   · ~/.ssh/config 的 ConnectionAttempts   SSH 层连接重试（只管「连不上」）
#   · 本脚本                            只管「push 这个操作失败就重试」；仍会触发 pre-push 钩子
#
# ============ 用法 ============
#   ./scripts/push_retry_20261220.sh                    # 等价 git push（当前分支）
#   ./scripts/push_retry_20261220.sh origin main        # git push origin main（带重试）
#   ./scripts/push_retry_20261220.sh --tries 5 --wait 20 origin main
#   ./scripts/push_retry_20261220.sh --dry-run origin main   # 只预演（git push --dry-run）
#   ./scripts/push_retry_20261220.sh --help
#
# 可选参数：
#   --tries N    最多尝试次数（默认 3）
#   --wait S     两次重试之间的等待秒数（默认 10）
#   --dry-run    透传 --dry-run（只预演，不真推送）
#   --help|-h    显示帮助
#   其余参数    原样透传给 git push（如 origin main、-u、--force-with-lease 等）
#
# 退出码：
#   0  推送成功
#   1  重试 N 次后仍失败（或 git push 返回非 0）
#   2  参数/环境问题（如不在 git 仓库、非法参数）
#
# 退出码来源：直接返回每次 `git push` 的退出码；重试耗尽时返回最后一次的退出码。

set -u

TRIES=3
WAIT=10
DRY=0
PUSH_ARGS=()

usage() {
  sed -n '2,40p' "$0" | sed 's/^# \{0,1\}//'
}

i=1
while [ $i -le $# ]; do
  arg="${!i}"
  case "$arg" in
    --help|-h) usage; exit 0 ;;
    --tries)
      i=$((i+1)); TRIES="${!i:-}"; [ -z "$TRIES" ] && { echo "✗ --tries 需要数字"; exit 2; } ;;
    --tries=*) TRIES="${arg#--tries=}" ;;
    --wait)
      i=$((i+1)); WAIT="${!i:-}"; [ -z "$WAIT" ] && { echo "✗ --wait 需要数字"; exit 2; } ;;
    --wait=*) WAIT="${arg#--wait=}" ;;
    --dry-run) DRY=1; PUSH_ARGS+=("$arg") ;;
    *) PUSH_ARGS+=("$arg") ;;
  esac
  i=$((i+1))
done

case "$TRIES" in ''|*[!0-9]*) echo "✗ --tries 必须是非负整数，当前：$TRIES"; exit 2 ;; esac
case "$WAIT" in ''|*[!0-9]*) echo "✗ --wait 必须是非负整数，当前：$WAIT"; exit 2 ;; esac
[ "$TRIES" -ge 1 ] || { echo "✗ --tries 至少为 1"; exit 2; }

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "✗ 当前目录不是 git 仓库"
  exit 2
fi

echo "== push_retry: git push ${PUSH_ARGS[*]:-（当前分支）}（最多 $TRIES 次，间隔 ${WAIT}s）=="

n=0
while [ "$n" -lt "$TRIES" ]; do
  n=$((n+1))
  git push ${PUSH_ARGS[@]+"${PUSH_ARGS[@]}"}
  code=$?
  if [ "$code" -eq 0 ]; then
    echo "✓ 推送成功（第 $n 次尝试）"
    # ── 推送后顺手提交 docchk 缓存（若本次检查改动了它）──
    # 背景：pre-push 的 docs 组会调 check_changed_docs_content.py，把本次 docs 的
    #   校验结果写回 output/docchk_cache.json（已入库的巡检缓存，2026-12-17 定）。
    #   不提交它，工作区会脏；按「推送成功后顺手 add + commit（不 push）」处理。
    #   —— 只提交这一个已被跟踪的缓存文件，不动其它任何改动；没变化则跳过。
    if [ -n "$(git status --porcelain -- output/docchk_cache.json 2>/dev/null)" ]; then
      git add output/docchk_cache.json >/dev/null 2>&1 \
        && git commit -m "chore(cache): 文档巡检缓存更新（push 后自动提交）" >/dev/null 2>&1 \
        && echo "✓ 已自动提交 output/docchk_cache.json（未推送，可在下次 push 时带上）" \
        || echo "⚠ docchk_cache.json 自动提交失败（请手动检查），工作区未受影响" 
    fi
    exit 0
  fi
  if [ "$n" -lt "$TRIES" ]; then
    echo "… push 失败（退出码 $code），${WAIT} 秒后重试（第 $((n+1))/$TRIES 次）"
    sleep "$WAIT"
  fi
done

echo "✗ push 重试 $TRIES 次仍失败（最后退出码 $code）"
echo "  排查：git pull --rebase 后重试；检查网络 / SSH（可试 443：ssh.github.com:443）"
exit "$code"
