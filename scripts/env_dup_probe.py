# -*- coding: utf-8 -*-
"""
环境中重复键（大小写不同）诊断与去重工具

背景
----
WorkBuddy 启动子进程时会同时注入 HTTP_PROXY / http_proxy、HTTPS_PROXY / https_proxy
四组大小写不同的同名变量。Windows 环境块本身允许这种重复，但：
  - PowerShell 的 `Get-ChildItem Env:` 会抛「已添加了具有相同键的项」
  - .NET 的 `Start-Process` 在复制环境块时可能抛同样异常，导致子进程无法启动

这是历史记录中「8300 后端 Start-Process 崩溃」的根因，且**无法通过改注册表解决**
（注册表 HKCU/HKLM 的 Environment 下没有任何 proxy 项，说明是运行时注入的）。

用法
----
  python env_dup_probe.py            # 只诊断，列出重复键
  python env_dup_probe.py --fix      # 输出去重后的干净环境变量（KEY=VALUE 形式），供父脚本使用

限制
----
Python 无法修改「已存在进程」的环境块，因此 --fix 只能输出干净的环境供新进程继承。
要彻底消除，需重启 WorkBuddy（本机不允许重启），或在启动脚本中主动去重后再 Start-Process。
"""

import argparse
import os
import sys
from collections import defaultdict


def analyze():
    """返回 (原始键列表, 冲突分组)"""
    keys = list(os.environ.keys())
    groups = defaultdict(list)
    for k in keys:
        groups[k.upper()].append(k)
    dupes = {u: g for u, g in groups.items() if len(g) > 1}
    return keys, dupes


def main():
    ap = argparse.ArgumentParser(description="环境变量重复键诊断/去重")
    ap.add_argument("--fix", action="store_true", help="输出去重后的 KEY=VALUE 列表")
    args = ap.parse_args()

    keys, dupes = analyze()

    if args.fix:
        seen = set()
        for k, v in os.environ.items():
            u = k.upper()
            if u in seen:
                continue
            seen.add(u)
            sys.stdout.write("%s=%s\n" % (u, v))
        return 0

    print("环境变量总数: %d" % len(keys))
    if not dupes:
        print("未发现大小写重复键")
        return 0

    print("发现 %d 组大小写重复键：" % len(dupes))
    for u, g in sorted(dupes.items()):
        print("  [%s]" % u)
        for k in g:
            v = os.environ.get(k, "")
            show = v if not any(s in k.upper() for s in ("KEY", "TOKEN", "SECRET")) else "****"
            print("    %-16s = %s" % (k, show))
        vals = {os.environ.get(k) for k in g}
        print("    值是否一致: %s" % ("是" if len(vals) == 1 else "否 ← 需人工确认保留哪个"))

    print("\n影响：")
    print("  - PowerShell `Get-ChildItem Env:` 抛「已添加了具有相同键的项」")
    print("  - .NET `Start-Process` 复制环境块时可能崩溃")
    print("  - 注册表 HKCU/HKLM Environment 下无 proxy 项 → 属运行时注入，改注册表无效")
    print("\n缓解：运行 `python env_dup_probe.py --fix` 获取去重环境；彻底解决需重启客户端。")
    return 1


if __name__ == "__main__":
    sys.exit(main())
