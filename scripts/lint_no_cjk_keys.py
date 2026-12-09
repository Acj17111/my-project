#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
lint_no_cjk_keys.py - Forbid non-ASCII dict keys in Python scripts.

Background
----------
An ad-hoc probe script once built a JSON payload with Chinese dict keys and
shipped it through CDP. The keys were mangled in transit, Runtime.evaluate
returned None, and that None was briefly misread as a defect in the page
under test. The probe was wrong, not the page.

Rule enforced here
------------------
Dict/set literal keys must be ASCII identifiers. This covers:
    {"chinese_key": 1}
    dict(chinese_key=1)          -> keyword-arg form cannot be CJK anyway
    {**{"chinese_key": 1}}

What is still allowed
---------------------
- Non-ASCII *values* (a Chinese aria-label is legitimate data)
- Non-ASCII in comments, docstrings, and string literals used as text
- Non-ASCII in CLI help strings printed to humans

Rationale: keys are structural and travel through serializers, shells, and
protocol boundaries; values are payload and do not.

Usage
-----
    python3 scripts/lint_no_cjk_keys.py                 # scan scripts/
    python3 scripts/lint_no_cjk_keys.py path1 path2     # scan given paths
    python3 scripts/lint_no_cjk_keys.py --self-test     # verify the linter

Exit codes
----------
    0  clean
    1  violations found
    2  could not run
"""

import argparse
import ast
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DIR = os.path.join(ROOT, "scripts")

# Opt-out marker. Put it in a comment on the key's line, or the line above.
# Legitimate uses: lookup tables keyed by symbols that are themselves the data
# (e.g. emoji -> text replacement maps). Never use it for structural keys.
ALLOW_MARKER = "lint: allow-nonascii-keys"


def is_ascii(text):
    try:
        text.encode("ascii")
        return True
    except UnicodeEncodeError:
        return False


def find_bad_keys(tree, source_lines=None):
    """Yield (lineno, key_repr, context) for every non-ASCII literal key.

    A line may opt out by carrying the marker ALLOW_MARKER in a comment on
    that line or the line directly above it. Exemption is intentional and
    should be rare -- see ALLOW_MARKER usage guidance in the module docstring.
    """
    findings = []
    lines = source_lines or []

    def exempted(key_lineno, dict_lineno):
        """Exempt if the marker sits on the key line, the line above it,
        or anywhere from just above the dict's opening line down to the
        first key (i.e. the 'header' of the dict literal)."""
        if not lines:
            return False
        candidates = {key_lineno - 1, key_lineno - 2, dict_lineno - 1}
        # also cover the comment block directly above the opening line
        for back in range(1, 4):
            candidates.add(dict_lineno - back)
        for idx in candidates:
            if 0 <= idx < len(lines) and ALLOW_MARKER in lines[idx]:
                return True
        return False

    for node in ast.walk(tree):
        if isinstance(node, ast.Dict):
            for key in node.keys:
                if isinstance(key, ast.Constant) and isinstance(key.value, str):
                    if not is_ascii(key.value):
                        if exempted(key.lineno, node.lineno):
                            continue
                        findings.append((
                            key.lineno,
                            key.value,
                            "dict literal key",
                        ))

    return findings


def scan_file(path):
    try:
        with open(path, encoding="utf-8") as f:
            source = f.read()
    except (OSError, UnicodeDecodeError) as exc:
        return None, f"{type(exc).__name__}: {exc}"

    try:
        tree = ast.parse(source, filename=path)
    except SyntaxError as exc:
        return None, f"SyntaxError at line {exc.lineno}: {exc.msg}"

    return find_bad_keys(tree, source.splitlines()), None


def collect_targets(args):
    if args:
        targets = []
        for a in args:
            p = a if os.path.isabs(a) else os.path.join(ROOT, a)
            if os.path.isdir(p):
                targets.extend(
                    os.path.join(p, n) for n in sorted(os.listdir(p))
                    if n.endswith(".py")
                )
            elif os.path.isfile(p):
                targets.append(p)
        return targets
    return [
        os.path.join(DEFAULT_DIR, n)
        for n in sorted(os.listdir(DEFAULT_DIR))
        if n.endswith(".py")
    ]


def self_test():
    """Prove the linter catches violations and tolerates allowed cases."""
    cases = [
        # (source, expected_violation_count)
        ('{"name": 1}', 0),
        ('{"name": "value"}', 0),
        ('{"name": "中文值"}', 0),                 # non-ASCII value is fine
        ('{"中文键": 1}', 1),                      # violation
        ('{"a": 1, "中文键": 2}', 1),              # violation among good keys
        ('{"outer": {"内层": 3}}', 1),             # nested
        ('x = {"k": 1}\n# 中文注释\n', 0),          # comment is fine
        ('def f():\n    """中文文档"""\n    return 1\n', 0),  # docstring fine
        # exemption marker on the key's own line
        ('m = {\n    "★": "*",  # lint: allow-nonascii-keys\n}', 0),
        # exemption marker on the line above the key
        ('m = {\n    # lint: allow-nonascii-keys\n    "★": "*",\n}', 0),
        # marker present but on an unrelated line -> still a violation
        ('m = {\n    "★": "*",\n}\n# lint: allow-nonascii-keys', 1),
    ]

    failures = 0
    for src, expected in cases:
        try:
            tree = ast.parse(src)
        except SyntaxError as exc:
            print(f"  [FAIL] cannot parse case: {src!r} ({exc})")
            failures += 1
            continue
        got = len(find_bad_keys(tree, src.splitlines()))
        if got == expected:
            print(f"  [PASS] {src!r} -> {got} violation(s)")
        else:
            print(f"  [FAIL] {src!r} -> expected {expected}, got {got}")
            failures += 1

    print()
    if failures:
        print(f"self-test FAILED ({failures} case(s))")
        return 1
    print("self-test passed")
    return 0


def main():
    parser = argparse.ArgumentParser(
        description="Forbid non-ASCII dict keys in Python scripts.")
    parser.add_argument("paths", nargs="*", help="files or dirs to scan")
    parser.add_argument("--self-test", action="store_true",
                        help="run the linter against itself")
    args = parser.parse_args()

    if args.self_test:
        return self_test()

    targets = collect_targets(args.paths)
    if not targets:
        print("[ERROR] no .py files to scan", file=sys.stderr)
        return 2

    total = 0
    scanned = 0
    for path in targets:
        findings, error = scan_file(path)
        if error:
            print(f"[ERROR] {os.path.relpath(path, ROOT)}: {error}", file=sys.stderr)
            total += 1
            continue
        scanned += 1
        if findings:
            rel = os.path.relpath(path, ROOT)
            for lineno, key, context in findings:
                print(f"{rel}:{lineno}: non-ASCII {context}: {key!r}")
            total += len(findings)

    print()
    if total:
        print(f"FAILED: {total} violation(s) across {scanned} file(s)")
        return 1
    print(f"OK: {scanned} file(s) scanned, no non-ASCII dict keys")
    return 0


if __name__ == "__main__":
    sys.exit(main())
