#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
test_check_remotes.py - Regression tests for check_remotes.

Covers the things that are easy to break and hard to notice:
  1. classify() must map every real git error string to a specific reason,
     not fall through to the generic "检查失败" bucket
  2. check_one() must return the same 6-key dict on every path,
     including the 3 exception branches (timeout / no git / generic)
  3. load_config() explicit=True must never fall back to another file
  4. exit codes must distinguish "all ok" / "required failed" / "nothing to check"

Run: python3 scripts/test_check_remotes.py
Both unittest and the plain `python3 file.py` invocation work.
"""

import importlib.util
import io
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

# The contract every check_one() return value must satisfy.
RESULT_KEYS = {"name", "url", "ok", "elapsed", "reason", "detail"}


class TestClassify(unittest.TestCase):
    """Every known git error string must land on its own reason."""

    def test_all_branches(self):
        # (stderr sample, expected substring of the returned reason)
        cases = [
            ("fatal: does not appear to be a git repository",
             "地址不是有效的 git 仓库"),
            ("fatal: not a git repository (or any parent)",
             "地址不是有效的 git 仓库"),
            ("ssh: Could not resolve hostname foo.bar",
             "域名解析失败"),
            ("fatal: Name or service not known",
             "域名解析失败"),
            ("Permission denied (publickey).",
             "认证失败"),
            ("fatal: Authentication failed for 'https://x/'",
             "认证失败"),
            ("fatal: unable to access: Connection refused",
             "连接被拒绝"),
            ("fatal: connection timed out",
             "连接超时"),
            ("fatal: no such file or directory",
             "本地路径不存在"),
            ("remote: Repository not found.",
             "仓库不存在"),
            ("CONNECT tunnel failed, response 502",
             "代理无法建立隧道"),
            ("Received HTTP code 407 from proxy",
             "代理拒绝"),
            ("fatal: unable to access something vague",
             "无法访问"),
            ("fatal: some completely unknown error",
             "检查失败"),
        ]
        for err, expect in cases:
            with self.subTest(err=err):
                got = cr.classify([err], 128)
                self.assertIn(expect, got,
                              "classify(%r) returned %r" % (err, got))

    def test_specific_beats_generic(self):
        """A compound message must pick the specific cause, not 'unable to access'."""
        got = cr.classify(
            ["fatal: unable to access 'https://x/': Failed to connect: "
             "Connection refused"], 128)
        self.assertIn("连接被拒绝", got)
        self.assertNotIn("无法访问", got)

    def test_dns_beats_generic(self):
        got = cr.classify(
            ["fatal: unable to access: Could not resolve host: x.com"], 128)
        self.assertIn("域名解析失败", got)

    def test_unknown_includes_exit_code(self):
        """The fallback reason must carry the git exit code for diagnosis."""
        self.assertIn("128", cr.classify(["total gibberish"], 128))
        self.assertIn("2", cr.classify(["total gibberish"], 2))

    def test_case_insensitive(self):
        self.assertIn("连接被拒绝", cr.classify(["CONNECTION REFUSED"], 128))

    def test_multiline_joined(self):
        """Real git errors arrive as several lines; all must be scanned."""
        got = cr.classify(["fatal: unable to access 'https://x/'",
                           "Failed to connect to x port 443",
                           "Connection refused"], 128)
        self.assertIn("连接被拒绝", got)

    def test_empty_input(self):
        """Empty stderr must not crash and must return the fallback."""
        got = cr.classify([], 128)
        self.assertIn("检查失败", got)


class TestCheckOne(unittest.TestCase):
    """check_one must always return the same dict shape."""

    def assertShape(self, r):
        self.assertEqual(set(r.keys()), RESULT_KEYS)
        self.assertIsInstance(r["ok"], bool)
        self.assertIn(type(r["elapsed"]).__name__, ("float", "int"))
        self.assertIsInstance(r["name"], str)
        self.assertIsInstance(r["url"], str)

    def test_valid_local_repo(self):
        """A real on-disk repo must report ok=True."""
        r = cr.check_one("self", "file:///" + ROOT.replace("\\", "/"), 5)
        self.assertShape(r)
        self.assertTrue(r["ok"], "reason=%r" % r["reason"])
        self.assertEqual(r["reason"], "")

    def test_missing_path(self):
        r = cr.check_one("t", "file:///D:/no_such_repo_xyz_12345.git", 5)
        self.assertShape(r)
        self.assertFalse(r["ok"])
        self.assertTrue(r["reason"])

    def test_malformed_url(self):
        r = cr.check_one("t", "not-a-url", 3)
        self.assertShape(r)
        self.assertFalse(r["ok"])

    def test_empty_url(self):
        r = cr.check_one("t", "", 3)
        self.assertShape(r)
        self.assertFalse(r["ok"])

    def test_no_git_branch(self):
        """git binary missing -> FileNotFoundError branch."""
        orig = subprocess.run

        def boom(*a, **k):
            raise FileNotFoundError()

        subprocess.run = boom
        try:
            r = cr.check_one("t", "x://y", 3)
        finally:
            subprocess.run = orig
        self.assertShape(r)
        self.assertFalse(r["ok"])
        self.assertIn("git 命令不存在", r["reason"])

    def test_timeout_branch(self):
        orig = subprocess.run

        def boom(*a, **k):
            raise subprocess.TimeoutExpired(cmd="git", timeout=3)

        subprocess.run = boom
        try:
            r = cr.check_one("t", "x://y", 3)
        finally:
            subprocess.run = orig
        self.assertShape(r)
        self.assertFalse(r["ok"])
        self.assertIn("超时", r["reason"])

    def test_generic_exception_branch(self):
        orig = subprocess.run

        def boom(*a, **k):
            raise RuntimeError("boom")

        subprocess.run = boom
        try:
            r = cr.check_one("t", "x://y", 3)
        finally:
            subprocess.run = orig
        self.assertShape(r)
        self.assertFalse(r["ok"])
        self.assertIn("RuntimeError", r["reason"])


class TestLoadConfig(unittest.TestCase):
    """load_config must honour the explicit / fallback distinction."""

    def test_explicit_missing_returns_none(self):
        """explicit=True must never silently fall back to another file."""
        cfg, note = cr.load_config("definitely_missing.json",
                                   use_fallback=True, explicit=True)
        self.assertIsNone(cfg)
        self.assertIn("不存在", note)

    def test_non_explicit_reads_example(self):
        """Non-explicit with a missing path may fall back to the example."""
        cfg, note = cr.load_config("definitely_missing.json",
                                   use_fallback=True, explicit=False)
        self.assertIsNotNone(cfg)
        self.assertIsInstance(cfg, dict)

    def test_missing_file_no_fallback(self):
        cfg, note = cr.load_config("definitely_missing.json",
                                   use_fallback=False, explicit=True)
        self.assertIsNone(cfg)

    def test_reads_real_json(self):
        """A well-formed config file must be parsed."""
        f = tempfile.NamedTemporaryFile(
            mode="w", suffix=".json", delete=False, encoding="utf-8")
        try:
            f.write('{"timeoutSeconds": 7, "useGitRemotes": false,'
                    ' "remotes": []}')
            f.close()
            cfg, note = cr.load_config(f.name, explicit=True)
            self.assertIsNotNone(cfg)
            self.assertEqual(cfg["timeoutSeconds"], 7)
            self.assertFalse(cfg["useGitRemotes"])
        finally:
            os.unlink(f.name)

    def test_bad_json_raises(self):
        """Malformed JSON must raise, not return a half-parsed dict."""
        f = tempfile.NamedTemporaryFile(
            mode="w", suffix=".json", delete=False, encoding="utf-8")
        try:
            f.write("{not json")
            f.close()
            with self.assertRaises(ValueError):
                cr.load_config(f.name, explicit=True)
        finally:
            os.unlink(f.name)


class TestGitRemotes(unittest.TestCase):
    """git_remotes() 读取 git remote -v 并去重。

    该函数被 main() 调用两次（L470 并入远端、L488 判断是否为空），
    但此前零测试。本仓库无 git remote，所以只能靠 monkeypatch 构造输出。
    """

    def _fake_run(self, stdout, returncode=0):
        """返回一个替身，模拟 subprocess.run 的结果对象。"""
        class _R:
            pass

        r = _R()
        r.returncode = returncode
        r.stdout = stdout
        r.stderr = ""
        return lambda *a, **k: r

    def test_dedup_fetch_push(self):
        """同名 remote 的 fetch/push 两行只保留**首个**（fetch）。

        关键：两行 URL 必须不同，否则 setdefault 与直接覆盖结果一样，
        测不出去重语义。实测确认过：URL 相同时把 setdefault 改成
        `seen[name] = url` 测试仍然通过 —— 那是测试没写到位的表现。
        """
        out = (
            "origin\tfile:///D:/a-fetch.git (fetch)\n"
            "origin\tfile:///D:/a-push.git (push)\n"
            "upstream\tfile:///D:/b.git (fetch)\n"
        )
        orig = subprocess.run
        subprocess.run = self._fake_run(out)
        try:
            got = cr.git_remotes()
        finally:
            subprocess.run = orig
        self.assertEqual(len(got), 2, "3 行应去重成 2 个，实得 %r" % (got,))
        # 必须是先出现的那条（fetch），不能是后出现的 push
        self.assertEqual(dict(got)["origin"], "file:///D:/a-fetch.git",
                         "应保留首个（fetch），实得 %r" % (dict(got),))
        self.assertEqual(dict(got)["upstream"], "file:///D:/b.git")

    def test_git_failure_returns_empty(self):
        """git 返回非 0 时必须返回空列表，不能抛异常。

        注意：给非空 stdout。若给空串，破坏 returncode 检查后结果仍是 []，
        测试会假通过（实测踩过）。必须让"忽略 returncode"产生不同结果。
        """
        orig = subprocess.run
        subprocess.run = self._fake_run(
            "origin\tfile:///D:/x.git (fetch)\n", returncode=1)
        try:
            got = cr.git_remotes()
        finally:
            subprocess.run = orig
        self.assertEqual(got, [], "失败时不应返回任何远端，实得 %r" % (got,))

    def test_skips_malformed_lines(self):
        """空行与单字段行必须被跳过（len(parts) >= 2 的守卫）。"""
        out = (
            "\n"
            "lonely\n"
            "good\tfile:///D:/g.git (fetch)\n"
        )
        orig = subprocess.run
        subprocess.run = self._fake_run(out)
        try:
            got = cr.git_remotes()
        finally:
            subprocess.run = orig
        self.assertEqual(len(got), 1, "只应保留 normal 行，实得 %r" % (got,))
        self.assertEqual(got[0][0], "good")


class TestHelpers(unittest.TestCase):
    """Small pure helpers."""

    def test_rel_inside_cwd(self):
        self.assertEqual(cr._rel(os.path.join(os.getcwd(), "a", "b")),
                         os.path.join("a", "b"))

    def test_rel_outside_cwd_keeps_abs(self):
        """Paths that escape cwd must be shown absolute, not as ../../..

        两条都必须成立。原断言写成 `isabs or not startswith("..")`，
        而 `not startswith("..")` 对任何绝对路径恒真，
        等于只测了"不含 .."，"保持绝对路径"这层语义完全没被验证。
        """
        out = cr._rel(os.path.abspath(os.sep + "very_far_away"))
        self.assertTrue(os.path.isabs(out), "必须返回绝对路径，实得 %r" % out)
        self.assertNotIn("..", out, "不应出现 .. 相对段，实得 %r" % out)

    def test_rel_nonexistent_path(self):
        """A path that does not exist must not raise."""
        out = cr._rel("Z:/no_such_path_xyz_deadbeef")
        self.assertIsInstance(out, str)

    def test_force_utf8_output_idempotent(self):
        """_force_utf8_output 是 3.7+ reconfigure 且带 try/except 兜底，
        重复调用必须安全。"""
        cr._force_utf8_output()
        cr._force_utf8_output()          # 第二次不能抛
        enc = getattr(sys.stdout, "encoding", "")
        self.assertTrue(enc, "stdout 应有编码属性")

    def test_find_repo_root_returns_dir_with_git(self):
        self.assertTrue(os.path.isdir(os.path.join(cr.ROOT, ".git")))

    def test_cfg_candidates_order(self):
        c = cr._cfg_candidates()
        self.assertEqual(len(c), 3)
        self.assertTrue(c[0].startswith(cr.SCRIPT_DIR))
        self.assertIn(os.path.join(cr.ROOT, "config", "remotes.json"), c)

    def test_fallback_candidates(self):
        c = cr._fallback_candidates()
        self.assertTrue(all(x.endswith("remotes.example.json") for x in c))


class TestCli(unittest.TestCase):
    """End-to-end exit codes."""

    def run_cli(self, args, env_extra=None):
        env = dict(os.environ)
        env["PYTHONIOENCODING"] = "utf-8"
        if env_extra:
            env.update(env_extra)
        p = subprocess.run([sys.executable, SCRIPT] + args,
                           capture_output=True, text=True,
                           encoding="utf-8", errors="replace", env=env)
        return p.returncode, p.stdout, p.stderr

    def test_help_exits_zero(self):
        code, out, _ = self.run_cli(["--help"])
        self.assertEqual(code, 0)
        self.assertIn("用法", out)

    def test_unknown_arg_exits_two(self):
        code, out, _ = self.run_cli(["--NOPE"])
        self.assertEqual(code, 2)
        self.assertIn("未知参数", out)

    def _write_cfg(self, body):
        f = tempfile.NamedTemporaryFile(
            mode="w", suffix=".json", delete=False, encoding="utf-8")
        f.write(body)
        f.close()
        return f.name

    def test_reachable_required_exits_zero(self):
        cfg = self._write_cfg(
            '{"useGitRemotes": false, "remotes": '
            '[{"name": "self", "url": "file:///%s", "required": true}]}'
            % ROOT.replace("\\", "/"))
        try:
            code, out, _ = self.run_cli(["--config", cfg])
            self.assertEqual(code, 0, out[-300:])
        finally:
            os.unlink(cfg)

    def test_unreachable_required_exits_one(self):
        cfg = self._write_cfg(
            '{"useGitRemotes": false, "remotes": '
            '[{"name": "bad", "url": '
            '"file:///D:/no_such_repo_xyz_12345.git", "required": true}]}')
        try:
            code, out, _ = self.run_cli(["--config", cfg])
            self.assertEqual(code, 1, out[-300:])
        finally:
            os.unlink(cfg)

    def test_unreachable_optional_exits_zero(self):
        cfg = self._write_cfg(
            '{"useGitRemotes": false, "remotes": '
            '[{"name": "bad", "url": '
            '"file:///D:/no_such_repo_xyz_12345.git", "required": false}]}')
        try:
            code, out, _ = self.run_cli(["--config", cfg])
            self.assertEqual(code, 0, out[-300:])
        finally:
            os.unlink(cfg)

    def test_only_git_no_remote_exits_three(self):
        """--only-git 且本仓库无 git remote 时，targets 为空 -> 退出码 3。"""
        code, out, _ = self.run_cli(["--only-git"])
        self.assertEqual(code, 3, out[-300:])
        self.assertIn("没有可检查的远端", out)

    def test_only_config_missing_file_exits_two(self):
        """--only-config 且配置文件不存在时，不得回退，退出码 2。"""
        code, out, _ = self.run_cli(["--only-config"])
        self.assertEqual(code, 2, out[-300:])
        self.assertIn("配置文件不存在", out)

    def test_quiet_suppresses_normal_output(self):
        """--quiet 应与默认输出不同，且更短（静默正常项、保留异常项）。"""
        _, loud, _ = self.run_cli([])
        _, quiet, _ = self.run_cli(["--quiet"])
        self.assertLess(len(quiet), len(loud),
                        "--quiet 输出应更短\nloud=%d quiet=%d"
                        % (len(loud), len(quiet)))
        self.assertTrue("[异常]" in quiet or "汇总" in quiet,
                        "--quiet 仍应保留异常或汇总信息")

    def test_timeout_arg_accepted(self):
        """--timeout 应被解析且不报错。"""
        code, _, err = self.run_cli(["--timeout", "2"])
        self.assertEqual(code, 0, "stderr=%r" % err[-200:])

    def test_empty_config_exits_three(self):
        cfg = self._write_cfg('{"useGitRemotes": false, "remotes": []}')
        try:
            code, out, _ = self.run_cli(["--config", cfg])
            self.assertEqual(code, 3, out[-300:])
        finally:
            os.unlink(cfg)



    # ---- P3：超时内部配合（a081b0b 的回归测试）----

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
    unittest.main(verbosity=1)
