#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
test_check_remotes_p2p3.py - 本轮新增的 5 个用例（P2 三项 + P3 两项）单独导出

来源：scripts/test_check_remotes.py（提交 31c7ec9）
用途：只含这 5 个新增用例，不混入其他已有用例。

覆盖对象：scripts/check_remotes.py 的结果聚合与超时内部配合。

包含用例：
  P2-11  test_p2_11_multiple_targets_all_counted
  P2-12  test_p2_12_mixed_required_and_optional_exits_one
  P2-13  test_p2_13_all_ok_prints_success
  P3-14  test_p3_14_timeout_display_not_negative
  P3-15  test_p3_15_subprocess_timeout_is_eff_plus_5

Run: python3 scripts/test_check_remotes_p2p3.py
     python3 -m unittest scripts.test_check_remotes_p2p3
"""

import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SCRIPT = os.path.join(HERE, "check_remotes.py")


def _load_module():
    """Import check_remotes.py as a module without running main()."""
    spec = importlib.util.spec_from_file_location("check_remotes", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


cr = _load_module()


class TestP2P3(unittest.TestCase):
    """本轮新增的 5 个用例：结果聚合（P2）+ 超时内部配合（P3）。"""

    # 以下两个辅助方法从 TestCli 原样复制，保证 5 个用例可独立运行
    def run_cli(self, args, env_extra=None):
        env = dict(os.environ)
        env["PYTHONIOENCODING"] = "utf-8"
        if env_extra:
            env.update(env_extra)
        p = subprocess.run([sys.executable, SCRIPT] + args,
                           capture_output=True, text=True,
                           encoding="utf-8", errors="replace", env=env)
        return p.returncode, p.stdout, p.stderr

    def _write_cfg(self, body):
        f = tempfile.NamedTemporaryFile(
            mode="w", suffix=".json", delete=False, encoding="utf-8")
        f.write(body)
        f.close()
        return f.name

    # ---- P2：结果聚合与输出（3 项）----------------------------------------

    def test_p2_11_multiple_targets_all_counted(self):
        """P2-11 多远端串行：3 个目标都要计入汇总，不丢不重。

        前置：配置 3 个都不可达的远端（required 均为 false）。
        输入：--config 该文件
        预期：汇总显示「共 3 个 · 正常 0 · 异常 3（必须 0 / 可选 3）」，
              exit=0（全可选，不影响判定）。
        覆盖：results 列表的累积、ok_n / bad_opt 的统计。
        """
        cfg = self._write_cfg(
            '{"useGitRemotes": false, "remotes": ['
            '{"name": "a", "url": "file:///D:/no_p2_11a.git", "required": false},'
            '{"name": "b", "url": "file:///D:/no_p2_11b.git", "required": false},'
            '{"name": "c", "url": "file:///D:/no_p2_11c.git", "required": false}]}')
        try:
            code, out, _ = self.run_cli(["--config", cfg])
            self.assertEqual(code, 0, out[-300:])
            self.assertIn("共 3 个", out, "3 个目标都应被统计")
            self.assertIn("异常 3", out)
            self.assertIn("可选 3", out)
        finally:
            os.unlink(cfg)

    def test_p2_12_mixed_required_and_optional_exits_one(self):
        """P2-12 必达失败 + 可选失败 → 退出码 1（必达优先，不被可选掩盖）。

        前置：1 个 required=true 不可达 + 1 个 required=false 不可达。
        输入：--config 该文件
        预期：exit=1；汇总含「必须 1」「可选 1」；
              输出含「有 1 个必须可达的远端检查失败」。
        覆盖：bad_req 判定与 return 1 的短路（早于 bad_opt 的提示）。
        """
        cfg = self._write_cfg(
            '{"useGitRemotes": false, "remotes": ['
            '{"name": "req", "url": "file:///D:/no_p2_12r.git", "required": true},'
            '{"name": "opt", "url": "file:///D:/no_p2_12o.git", "required": false}]}')
        try:
            code, out, _ = self.run_cli(["--config", cfg])
            self.assertEqual(code, 1, out[-300:])
            self.assertIn("必须 1", out)
            self.assertIn("可选 1", out)
            self.assertIn("有 1 个必须可达的远端检查失败", out)
        finally:
            os.unlink(cfg)

    def test_p2_13_all_ok_prints_success(self):
        """P2-13 全部正常 → exit=0 且打印成功提示。

        前置：1 个可达的必达远端（用本仓库自身）。
        输入：--config 该文件
        预期：exit=0；汇总含「正常 1」「异常 0」；
              输出含「全部必须可达的远端均正常」。
        覆盖：ok_n > 0 的成功分支（与「没有可连通的远端」分支互斥）。
        """
        cfg = self._write_cfg(
            '{"useGitRemotes": false, "remotes": ['
            '{"name": "self", "url": "file:///%s", "required": true}]}'
            % ROOT.replace("\\", "/"))
        try:
            code, out, _ = self.run_cli(["--config", cfg])
            self.assertEqual(code, 0, out[-300:])
            self.assertIn("正常 1", out)
            self.assertIn("异常 0", out)
            self.assertIn("全部必须可达的远端均正常", out)
        finally:
            os.unlink(cfg)

    # ---- P3：超时与内部配合（2 项）----------------------------------------

    def test_p3_14_timeout_display_not_negative(self):
        """P3-14 超时值非正时，展示消息不得出现负数或 0。

        背景：git 参数用 max(1, timeout) 保护，但展示消息曾用原始值，
        传 -5 会打印「超时（-5s 内无响应）」，与实际使用的 1 秒不符。
        已引入 eff_timeout 统一三处。

        前置：monkeypatch subprocess.run 抛 TimeoutExpired。
        输入：check_one(..., timeout=-5) 与 timeout=0
        预期：两个 reason 都不含 "-5"、不含 "0s"、不含 "-";
              应含 "1s"（eff_timeout 的结果）。
        覆盖：eff_timeout 在展示消息上的生效。
        """
        orig = subprocess.run

        def boom(*a, **k):
            raise subprocess.TimeoutExpired(cmd="git", timeout=1)

        subprocess.run = boom
        try:
            for t in (-5, 0):
                r = cr.check_one("t", "x://y", t)
                msg = r["reason"]
                self.assertIn("超时", msg)
                self.assertNotIn("-", msg,
                                 "timeout=%d 时不得出现负号，实得 %r" % (t, msg))
                self.assertIn("1s", msg,
                              "应显示 max(1,timeout)=1，实得 %r" % msg)
        finally:
            subprocess.run = orig

    def test_p3_15_subprocess_timeout_is_eff_plus_5(self):
        """P3-15 传给 subprocess 的 timeout 必须是 eff_timeout + 5。

        前置：monkeypatch subprocess.run 记录收到的 kwargs。
        输入：check_one(..., timeout=7)
        预期：captured['timeout'] == 12（7 + 5）。
        覆盖：`timeout=eff_timeout + 5` 与 eff_timeout 的配合。
        """
        captured = {}

        class _R:
            returncode = 0
            stdout = ""
            stderr = ""

        orig = subprocess.run

        def fake(*a, **k):
            captured.update(k)
            return _R()

        subprocess.run = fake
        try:
            cr.check_one("t", "file:///D:/x.git", 7)
        finally:
            subprocess.run = orig
        self.assertIn("timeout", captured, "应把 timeout 传给 subprocess")
        self.assertEqual(captured["timeout"], 12,
                         "timeout=7 时应传 7+5=12，实得 %r"
                         % captured.get("timeout"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
