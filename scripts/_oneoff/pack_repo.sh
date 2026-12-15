#!/bin/sh
# 打包本仓库，用于传输到另一台电脑
#
# 为什么排除 output/：
#   仓库总计 833 MB，其中 output/ 占 578 MB（日志、截图、备份），
#   且已被 .gitignore 忽略、不在版本库中。排除后体积降到约 255 MB，
#   压缩后通常在 100 MB 以内，传输时间大幅缩短。
#
# 排除项说明：
#   output/          生成物与日志，578 MB，不需要
#   node_modules/    依赖，目标机器 npm install 可重建
#   .workbuddy/      本地会话记忆，与代码无关
#   logs/            运行时日志
#   *.log            零散日志
#
# 保留：
#   .git/            必须保留，否则 541 条提交历史全丢
#   .gitattributes   行尾约定真源
#   .github/         CI 配置
#   scripts/         校验脚本
#   deliverables/    交接文档
#
# 用法：
#   在仓库根目录执行:  sh scripts/_oneoff/pack_repo.sh
#   产物: 上级目录下 repo_YYYYMMDD_HHMMSS.tar.gz

set -u

# 【2026-12-15 归档修正】脚本已移入 scripts/_oneoff/，pwd 不再是仓库根。
# 按脚本自身位置定位仓库根（_oneoff 的上上级），再 cd 过去，保证从任何目录执行都正确。
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_DIR" || exit 1

REPO_NAME="$(basename "$(pwd)")"
PARENT_DIR="$(cd .. && pwd)"
STAMP="$(date +%Y%m%d_%H%M%S)"
# 用绝对路径：脚本会 cd 到上级目录，相对路径会失效（第一版踩过这个坑）
OUT="${PARENT_DIR}/${REPO_NAME}_${STAMP}.tar.gz"

echo ""
echo "════ 打包仓库 ════"
echo ""
echo "  来源: $(pwd)"
echo "  产物: $OUT"
echo ""

# 前置检查
if [ ! -d .git ]; then
  echo "✗ 当前目录不是 git 仓库（缺 .git），请进入仓库根目录再执行"
  exit 1
fi

COMMITS="$(git rev-list --count HEAD 2>/dev/null || echo '?')"
HEAD_SHORT="$(git rev-parse --short HEAD 2>/dev/null || echo '?')"
echo "  HEAD: $HEAD_SHORT"
echo "  提交: $COMMITS 条"
echo ""

# 确认工作区状态（不阻断，只提示）
DIRTY="$(git status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
if [ "$DIRTY" != "0" ]; then
  echo "  ⚠ 工作区有 $DIRTY 条未提交变更，这些也会一起打包"
  echo ""
fi

echo "── 打包中（排除 output/ node_modules/ logs/）──"
echo ""

cd "$PARENT_DIR" || exit 1

# 不吞 stderr：第一版用 2>/dev/null 把真实错误藏了，导致产物为空却查不出原因
tar -czf "$OUT" \
  --exclude="${REPO_NAME}/output" \
  --exclude="${REPO_NAME}/node_modules" \
  --exclude="${REPO_NAME}/.workbuddy" \
  --exclude="${REPO_NAME}/logs" \
  --exclude="${REPO_NAME}/*.log" \
  --exclude="${REPO_NAME}/dist/_build" \
  "$REPO_NAME"

CODE=$?

cd "$REPO_DIR" || exit 1

if [ $CODE -ne 0 ]; then
  echo "✗ 打包失败（tar 退出码 $CODE），错误见上方"
  exit 1
fi

if [ ! -f "$OUT" ]; then
  echo "✗ 打包命令返回成功但产物不存在: $OUT"
  exit 1
fi

SIZE="$(du -h "$OUT" 2>/dev/null | cut -f1)"
echo "✓ 打包完成"
echo ""
echo "  文件: $OUT"
echo "  大小: $SIZE"
echo ""

# 校验包内是否含关键文件
echo "── 校验关键文件 ──"
LIST="$(tar -tzf "$OUT" 2>/dev/null)"
check() {
  if echo "$LIST" | grep -q "$1"; then
    printf '  ✓ %s\n' "$1"
  else
    printf '  ✗ %s  【缺失】\n' "$1"
    MISSING=1
  fi
}
MISSING=0
check "${REPO_NAME}/.git/"
check "${REPO_NAME}/.gitattributes"
check "${REPO_NAME}/.github/workflows/eol.yml"
check "${REPO_NAME}/scripts/check_eol_convention.mjs"
check "${REPO_NAME}/scripts/ci_check_eol.sh"
check "${REPO_NAME}/deliverables/software-company"

echo ""
if [ "$MISSING" != "0" ]; then
  echo "⚠ 有文件缺失，请检查后再传输"
  exit 1
fi

echo "════ 完成 ════"
echo ""
echo "下一步：把 $SIZE 的包拷到目标机器，然后执行"
echo ""
echo "  tar -xzf $(basename "$OUT")"
echo "  cd $REPO_NAME"
echo "  git log -1 --oneline      # 应为 $HEAD_SHORT"
echo "  git rev-list --count HEAD # 应为 $COMMITS"
echo ""
