#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
test_check_rules.py - Regression tests for the rule-driven auditor.

Covers the three things that actually broke during development:
  1. summary dict keys must match what .format() expects (was KeyError)
  2. every abnormal path must return a non-zero exit code
  3. ops must not raise on malformed input - they report ERROR instead

Run: python3 scripts/test_check_rules.py
"""

import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SCRIPT = os.path.join(HERE, "check_rules.py")
REAL_RULES = os.path.join(HERE, "rules", "html_a11y.json")
TARGET = os.path.join(ROOT, "docs", "工作汇总_护栏体系与偏差告警_20261208.html")

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append((name, detail))
    print(("  PASS  " if cond else "  FAIL  ") + name
          + (f"  [{detail}]" if detail and not cond else ""))


def run(args):
    """Run the script, return (exit_code, stdout, stderr)."""
    p = subprocess.run([sys.executable, SCRIPT] + args,
                       capture_output=True, text=True, encoding="utf-8")
    return p.returncode, p.stdout, p.stderr


def write_tmp(content):
    fd, path = tempfile.mkstemp(suffix=".json", dir=os.path.join(ROOT, "output"))
    os.close(fd)
    with open(path, "w", encoding="utf-8") as f:
        f.write(content)
    return path


# ---------------------------------------------------------------------------

def test_list_ops():
    print("\n[1] --list-ops")
    code, out, _ = run(["--list-ops"])
    check("exit code 0", code == 0, f"got {code}")
    for expected in ["count", "present", "absent", "unique", "equals",
                     "balanced_tags", "ratio"]:
        check(f"op listed: {expected}", expected in out)
    # every listed op should carry a description on the same line
    described = [ln for ln in out.splitlines() if ln.startswith("  ") and len(ln.split()) > 2]
    check("ops have descriptions", len(described) >= 7, f"only {len(described)}")


def test_happy_path():
    print("\n[2] real rule file against the real page")
    if not os.path.exists(TARGET):
        print("  SKIP  target page missing")
        return
    code, out, _ = run(["--rules", REAL_RULES])
    check("exit code 0", code == 0, f"got {code}")
    check("summary line present", "passed=" in out)
    # summary must be rendered, not crash on key lookup
    check("no format crash", "Traceback" not in out, out[-200:] if "Traceback" in out else "")
    check("19 rules executed", "passed=19" in out, out.strip().splitlines()[-1])


def test_missing_rule_file():
    print("\n[3] abnormal: rule file missing")
    code, _, err = run(["--rules", "definitely_absent.json"])
    check("exit code 2", code == 2, f"got {code}")
    check("error message present", "rule file not found" in err, err[:120])


def test_bad_json():
    print("\n[4] abnormal: malformed JSON")
    path = write_tmp('{"rules": [ {"name": "x", ]}')
    try:
        code, _, err = run(["--rules", path])
        check("exit code 2", code == 2, f"got {code}")
        check("mentions invalid JSON", "invalid JSON" in err, err[:150])
    finally:
        os.remove(path)


def test_unknown_op():
    print("\n[5] abnormal: unknown op")
    path = write_tmp(json.dumps({"rules": [
        {"name": "bad_op", "op": "does_not_exist", "file": "package.json"}]}))
    try:
        code, out, _ = run(["--rules", path])
        check("exit code 1", code == 1, f"got {code}")
        check("reported as ERROR", "ERROR" in out, out[:120])
        check("names the bad op", "unknown op" in out, out[:120])
    finally:
        os.remove(path)


def test_missing_target():
    print("\n[6] abnormal: target file missing")
    path = write_tmp(json.dumps({"rules": [
        {"name": "ghost", "op": "present", "file": "no_such_file.html",
         "pattern": "x"}]}))
    try:
        code, out, _ = run(["--rules", path])
        check("exit code 1", code == 1, f"got {code}")
        check("reported as MISSING", "MISSING" in out, out[:120])
    finally:
        os.remove(path)


def test_bad_regex():
    print("\n[7] abnormal: invalid regex")
    path = write_tmp(json.dumps({"rules": [
        {"name": "bad_re", "op": "present", "file": "package.json",
         "pattern": "[unclosed"}]}))
    try:
        code, out, _ = run(["--rules", path])
        check("exit code 1", code == 1, f"got {code}")
        check("reported as ERROR", "ERROR" in out, out[:120])
        check("does not traceback", "Traceback" not in out)
    finally:
        os.remove(path)


def test_warn_severity():
    print("\n[8] warn severity does not fail the run")
    path = write_tmp(json.dumps({"rules": [
        {"name": "warn_only", "op": "present", "file": "package.json",
         "pattern": "ZZZ_SURELY_ABSENT_ZZZ", "severity": "warn"}]}))
    try:
        code, out, _ = run(["--rules", path])
        check("exit code 0", code == 0, f"got {code}")
        check("reported as WARN", "WARN" in out, out[:120])
    finally:
        os.remove(path)


def test_dry_run():
    print("\n[9] --dry-run validates without executing")
    path = write_tmp(json.dumps({"rules": [
        {"name": "bad_op", "op": "nope", "file": "package.json"}]}))
    try:
        code, out, _ = run(["--dry-run", "--rules", path])
        check("exit code 1 for invalid rule", code == 1, f"got {code}")
        check("marks rule INVALID", "INVALID" in out, out[:120])

        good = write_tmp(json.dumps({"rules": [
            {"name": "ok", "op": "present", "file": "package.json",
             "pattern": "name"}]}))
        try:
            code2, out2, _ = run(["--dry-run", "--rules", good])
            check("exit code 0 for valid rule", code2 == 0, f"got {code2}")
            check("reports parse count", "1 rule(s) parsed" in out2, out2[:120])
        finally:
            os.remove(good)
    finally:
        os.remove(path)


def test_json_output():
    print("\n[10] --json output shape")
    if not os.path.exists(TARGET):
        print("  SKIP  target page missing")
        return
    code, out, _ = run(["--rules", REAL_RULES, "--json"])
    check("exit code 0", code == 0, f"got {code}")
    try:
        data = json.loads(out)
    except json.JSONDecodeError as exc:
        check("valid JSON", False, str(exc))
        return
    check("valid JSON", True)
    for key in ("passed", "failed", "warned", "missing", "errors", "results"):
        check(f"has key: {key}", key in data)
    check("results is a list", isinstance(data.get("results"), list))
    if data["results"]:
        first = data["results"][0]
        for key in ("name", "op", "severity", "status", "detail"):
            check(f"result has key: {key}", key in first)


def test_env_vars():
    print("\n[11] environment variables")
    rel = os.path.join("scripts", "rules", "html_a11y.json")

    # CHECK_RULES_FILES supplies rule files when --rules is absent
    env = dict(os.environ, CHECK_RULES_FILES=rel)
    p = subprocess.run([sys.executable, SCRIPT], capture_output=True, text=True,
                       encoding="utf-8", env=env)
    check("CHECK_RULES_FILES works", p.returncode == 0, f"got {p.returncode}")
    check("CHECK_RULES_FILES ran 19", "passed=19" in p.stdout, p.stdout[-120:])

    # CHECK_RULES_DIR scans a directory
    env = dict(os.environ, CHECK_RULES_DIR=os.path.join("scripts", "rules"))
    env.pop("CHECK_RULES_FILES", None)
    p = subprocess.run([sys.executable, SCRIPT], capture_output=True, text=True,
                       encoding="utf-8", env=env)
    check("CHECK_RULES_DIR works", p.returncode == 0, f"got {p.returncode}")
    check("CHECK_RULES_DIR ran 19", "passed=19" in p.stdout, p.stdout[-120:])

    # No source at all -> exit 2 with a clear message
    env = {k: v for k, v in os.environ.items()
           if k not in ("CHECK_RULES_FILES", "CHECK_RULES_DIR")}
    p = subprocess.run([sys.executable, SCRIPT], capture_output=True, text=True,
                       encoding="utf-8", env=env)
    check("no source -> exit 2", p.returncode == 2, f"got {p.returncode}")
    check("no source -> clear hint", "no rule files" in p.stderr, p.stderr[-160:])

    # CLI wins over env
    env = dict(os.environ, CHECK_RULES_FILES="definitely_absent.json")
    p = subprocess.run([sys.executable, SCRIPT, "--rules", rel],
                       capture_output=True, text=True, encoding="utf-8", env=env)
    check("CLI overrides env", p.returncode == 0, f"got {p.returncode}")


def test_idempotent():
    print("\n[12] idempotent and read-only")
    if not os.path.exists(TARGET):
        print("  SKIP  target page missing")
        return
    import hashlib

    def digest():
        with open(TARGET, "rb") as f:
            return hashlib.md5(f.read()).hexdigest()

    before = digest()
    codes = []
    for _ in range(3):
        code, _, _ = run(["--rules", REAL_RULES])
        codes.append(code)
    after = digest()
    check("3 runs all exit 0", codes == [0, 0, 0], f"got {codes}")
    check("target file untouched", before == after, f"{before} -> {after}")


def test_all_keys_english():
    print("\n[13] no non-ASCII dict keys in the rule file")
    code, out, _ = subprocess.run(
        [sys.executable, os.path.join(HERE, "lint_no_cjk_keys.py"),
         os.path.join(HERE, "check_rules.py"), REAL_RULES],
        capture_output=True, text=True, encoding="utf-8").returncode, "", ""
    check("lint passes on script and rules", code == 0, f"got {code}")


if __name__ == "__main__":
    os.makedirs(os.path.join(ROOT, "output"), exist_ok=True)
    test_list_ops()
    test_happy_path()
    test_missing_rule_file()
    test_bad_json()
    test_unknown_op()
    test_missing_target()
    test_bad_regex()
    test_warn_severity()
    test_dry_run()
    test_json_output()
    test_env_vars()
    test_idempotent()
    test_all_keys_english()

    print(f"\n{'=' * 52}")
    print(f"PASS {len(PASS)}  FAIL {len(FAIL)}")
    if FAIL:
        print("\nfailed:")
        for n, d in FAIL:
            print(f"  - {n}  [{d}]")
        sys.exit(1)
    print("all passed")
