#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
安装合并前检查 hook（pre-merge-commit + pre-push）。

## 为什么需要安装脚本

`.git/hooks/` 不进版本库，git clone 后不会带走。
若只手工丢一个文件进去，其他人（或换台机器）就没了保护，且没人知道曾经有过。

所以做法是：hook 的真实内容放在 `scripts/hooks/merge-check.sh`（进版本库），
由本脚本把它安装到 `.git/hooks/`。这样：
  · 内容可追踪、可 code review
  · 新环境跑一次 `npm run install:hooks` 即可

## 装哪些 hook

| hook | 触发时机 | 作用 | 源文件 |
|---|---|---|---|
| pre-merge-commit | `git merge` 产生合并提交前 | 拦合并（docs 内容检查） | `scripts/hooks/merge-check.sh` |
| pre-push | `git push` 前 | 拦推送（6 组检查） | `scripts/hooks/pre-push-check.sh` |
| post-merge | `git merge` 之后 | 提醒（已合并、无法阻止） | `scripts/hooks/post-merge-check.sh` |

pre-push 那 6 组检查：`eol` / `docs` / `defs` / `v2api` / `comment` /
`sideeffect`，统一调 `scripts/ci_post_push_check.mjs --no-report` 执行，
退出码 1 中止本次推送；可用 `SKIP_POST_PUSH_CHECK=1` 临时跳过。
详细说明见 `scripts/hooks/pre-push-check.sh` 顶部注释。

两个都装：只装 pre-merge-commit 时，`git push` 已合并的分支仍会推上去；
pre-push 是最后一道闸。

## 不装 pre-commit

提交时就检查会打断「先提交再修」的节奏。本次只要求「合并前」，
所以不装 pre-commit —— 故意不做得更严。

用法
----
    python3 scripts/install_merge_hook.py            # 安装
    python3 scripts/install_merge_hook.py --check    # 只检查是否已装
    python3 scripts/install_merge_hook.py --remove   # 卸载
"""

import os
import stat
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 每个 hook 对应哪个源文件。
#   pre-merge-commit  合并前内容检查（拦本地合并）
#   pre-push          推送前 6 组检查（eol/docs/defs/v2api/comment/sideeffect）
#   post-merge        合并后提醒（已合并、无法阻止）
# pre-push 单独一份的原因：它要做的事比 pre-merge-commit 多一层，且两处
# 失败的提示语与修复指引不同；共用一份会让「合并前」的话术出现在推送场景。
HOOK_SRC = {
    'pre-merge-commit': os.path.join(ROOT, 'scripts', 'hooks', 'merge-check.sh'),
    'pre-push': os.path.join(ROOT, 'scripts', 'hooks', 'pre-push-check.sh'),
    'post-merge': os.path.join(ROOT, 'scripts', 'hooks', 'post-merge-check.sh'),
}
HOOKS = ['pre-merge-commit', 'pre-push', 'post-merge']


def hooks_dir():
    r = subprocess.run(['git', 'rev-parse', '--git-dir'], cwd=ROOT,
                       capture_output=True, text=True, encoding='utf-8')
    if r.returncode != 0:
        return None
    gd = r.stdout.strip()
    if not os.path.isabs(gd):
        gd = os.path.join(ROOT, gd)
    return os.path.join(gd, 'hooks')


def is_git_repo():
    """ROOT 是否已经是 git 仓库（用 `git rev-parse --is-inside-work-tree` 判断，
    与 hooks_dir 同一口径：在 ROOT 下跑 git 命令）。"""
    r = subprocess.run(['git', 'rev-parse', '--is-inside-work-tree'],
                       cwd=ROOT, capture_output=True, text=True, encoding='utf-8')
    return r.returncode == 0 and r.stdout.strip() == 'true'


def git_init():
    """在 ROOT 执行 `git init`（仅安装分支、且当前不是 git 仓库时调用）。"""
    r = subprocess.run(['git', 'init'], cwd=ROOT,
                       capture_output=True, text=True, encoding='utf-8')
    return r.returncode == 0


def status(hd):
    out = {}
    for h in HOOKS:
        p = os.path.join(hd, h)
        if not os.path.exists(p):
            out[h] = 'missing'
        else:
            try:
                cur = open(p, encoding='utf-8', errors='replace').read()
                src = HOOK_SRC[h]
                if not os.path.exists(src):
                    out[h] = 'unknown'
                else:
                    want = open(src, encoding='utf-8', errors='replace').read()
                    out[h] = 'ok' if cur.strip() == want.strip() else 'stale'
            except Exception:
                out[h] = 'unknown'
    return out


def main():
    missing_src = [v for v in HOOK_SRC.values() if not os.path.exists(v)]
    if missing_src:
        print('[FAIL] 找不到 hook 源文件：')
        for m in sorted(set(missing_src)):
            print('  ' + m)
        return 2

    hd = hooks_dir()
    # ── 更早判断：ROOT 是否已是 git 仓库 ──
    # 已是仓库 → 跳过初始化，直接走后续；
    # 不是仓库 → **仅安装分支**（无 --check / --remove）才 git init 后继续；
    #            --check / --remove 保持只读（不 init），仍报「不在 git 仓库内」。
    if not is_git_repo():
        if ('--check' not in sys.argv) and ('--remove' not in sys.argv):
            print('[信息] 当前目录不是 git 仓库，先执行 git init 初始化…')
            if not git_init():
                print('[FAIL] git init 失败')
                return 2
            print('[信息] git init 完成')
            hd = hooks_dir()
        else:
            print('[FAIL] 不在 git 仓库内')
            return 2

    if hd is None:
        print('[FAIL] 不在 git 仓库内')
        return 2

    st = status(hd)

    if '--check' in sys.argv:
        print('hook 目录: %s' % hd)
        for h in HOOKS:
            flag = {'ok': '已安装且为最新', 'missing': '未安装',
                    'stale': '已安装但内容已过期', 'unknown': '状态未知'}[st[h]]
            print('  %-20s %s' % (h, flag))
        return 0 if all(v == 'ok' for v in st.values()) else 1

    if '--remove' in sys.argv:
        for h in HOOKS:
            p = os.path.join(hd, h)
            if os.path.exists(p):
                os.remove(p)
                print('已移除 %s' % h)
        return 0

    # 安装
    os.makedirs(hd, exist_ok=True)
    for h in HOOKS:
        dst = os.path.join(hd, h)
        if st[h] == 'ok':
            print('  %-20s 已是当前版本，跳过' % h)
            continue
        if st[h] == 'stale':
            print('  %-20s 覆写旧版本' % h)
        with open(HOOK_SRC[h], encoding='utf-8') as f:
            content = f.read()
        with open(dst, 'w', encoding='utf-8', newline='\n') as f:
            f.write(content)
        os.chmod(dst, os.stat(dst).st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)
        print('  %-20s 已安装' % h)

    print('')
    print('完成。此后 git merge / git push 会自动跑合并前检查。')
    print('自检：python3 scripts/install_merge_hook.py --check')
    return 0


if __name__ == '__main__':
    sys.exit(main())
