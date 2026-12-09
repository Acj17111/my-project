#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
test_check_remotes_p2p3.py - 本轮新增的 5 个用例（P2 三项 + P3 两项）单独入口

来源：scripts/test_check_remotes.py 的 TestCli 类
用途：只跑这 5 个新增用例，不跑其他已有用例。

## 为什么改成 import 而不是复制代码

初版是把 5 个用例的实现复制到本文件，导致同一逻辑存在两份 ——
改主文件时若忘了同步本文件，两边就会漂移。
改为从主文件 import 后，用例实现只有一份，本文件只负责挑出这 5 个来跑。
断言语义、docstring 字段（前置/输入/预期/覆盖）都取自主文件，不再重复维护。

包含用例：
  P2-11  test_p2_11_multiple_targets_all_counted
  P2-12  test_p2_12_mixed_required_and_optional_exits_one
  P2-13  test_p2_13_all_ok_prints_success
  P3-14  test_p3_14_timeout_display_not_negative
  P3-15  test_p3_15_subprocess_timeout_is_eff_plus_5

Run: python3 scripts/test_check_remotes_p2p3.py
     python3 -m unittest scripts.test_check_remotes_p2p3
"""

import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

# 允许从任意目录运行时都能 import 到 scripts 包
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.test_check_remotes import TestCli  # noqa: E402

# 本文件只跑这 5 个用例；名单与方法名一一对应
SELECTED = [
    "test_p2_11_multiple_targets_all_counted",
    "test_p2_12_mixed_required_and_optional_exits_one",
    "test_p2_13_all_ok_prints_success",
    "test_p3_14_timeout_display_not_negative",
    "test_p3_15_subprocess_timeout_is_eff_plus_5",
]


def load_tests(loader, tests, pattern):
    """unittest 发现协议：只加载 SELECTED 里的用例。"""
    suite = unittest.TestSuite()
    for name in SELECTED:
        suite.addTest(TestCli(name))
    return suite


if __name__ == "__main__":
    unittest.main(verbosity=2)
