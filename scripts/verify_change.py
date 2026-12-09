#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
verify_change.py - Spot-check audit for code changes against a spec.

Purpose
-------
Picks a set of claim points from a change description (or a built-in
checklist), locates each one in the actual source, and compares the
observed value against the expected value. Reports PASS / FAIL / MISSING
per point so a reviewer can see whether the code really matches the claim.

Why this file exists
--------------------
A previous ad-hoc probe script used Chinese dict keys in a JSON expression
sent through CDP. The keys got mangled in transit, `Runtime.evaluate`
returned None, and the "failure" was misread as a defect in the page under
test rather than a defect in the probe. All keys in this script are English
so that a failed assertion always means a failed assertion.

Naming rule (enforced by scripts/lint_no_cjk_keys.py)
-----------------------------------------------------
- All dict keys, variable names, function names: English, snake_case.
- All log / report output: English.
- Docstrings and inline comments: English.
- Only data read from the target file (e.g. Chinese aria-label values)
  may contain non-ASCII, and it is passed through as-is, never used as a key.

Usage
-----
    python3 scripts/verify_change.py --file docs/page.html
    python3 scripts/verify_change.py --file docs/page.html --json

Exit code
---------
    0  all checks passed
    1  at least one check failed or a claim point was not found
    2  the script could not run (bad path, unreadable file)
"""

import argparse
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# ---------------------------------------------------------------------------
# Suite A: accessibility attributes on scroll containers
# ---------------------------------------------------------------------------

# Container count and the expected prefix of each aria-label.
# Keys below are English on purpose (see module docstring).
EXPECTED_CONTAINERS = 5
EXPECTED_TABINDEX = "0"
EXPECTED_ROLE = "region"

# CSS declarations that must be present verbatim (whitespace-normalized).
# Each entry is (snippet, check_name, required_count).
# required_count is a minimum: the prefix-authored form alone must not satisfy
# the check, otherwise deleting the standard declaration goes unnoticed
# because "-webkit-user-select:none" still contains the searched substring.
EXPECTED_CSS_SNIPPETS = [
    (".tbl-wrap:focus-visible{", "focus_rule_present", 1),
    ("outline:2px solid var(--primary)", "focus_outline_2px", 1),
    ("outline-offset:2px", "focus_outline_offset", 1),
    (".tbl-wrap table{", "user_select_scope_rule", 1),
    ("user-select:none", "user_select_none", 1),
    ("user-select:text", "user_select_text_restore", 1),
]

# Files that must contain zero script tags (page is static by design).
EXPECTED_ZERO_SCRIPT = True


def _read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def _norm_css(text):
    """Normalize CSS for comparison: strip comments, collapse whitespace,
    then remove whitespace around structural punctuation.

    Why the punctuation step: source may be written ".tbl-wrap:focus-visible{"
    (no space before brace) or ".tbl-wrap:focus-visible {" (with space).
    Collapsing-only normalization keeps that difference and produces false
    MISSING results. Removing spaces around { } : ; makes the two equivalent.
    """
    text = re.sub(r"/\*[\s\S]*?\*/", " ", text)       # drop CSS comments
    text = re.sub(r"\s+", " ", text)                  # collapse whitespace
    text = re.sub(r"\s*([{};:])\s*", r"\1", text)     # tighten punctuation
    return text.strip()


# ---------------------------------------------------------------------------
# Individual checks. Every check returns (status, detail) where status is
# one of "PASS", "FAIL", "MISSING".
# ---------------------------------------------------------------------------

def check_container_attributes(html):
    """A1/A2/A4: every scroll container carries tabindex/role/aria-label."""
    results = []

    opens = list(re.finditer(r'<div class="tbl-wrap"([^>]*)>', html))
    n = len(opens)

    # A4: no container left behind
    if n != EXPECTED_CONTAINERS:
        results.append(("container_count", "FAIL", f"expected {EXPECTED_CONTAINERS}, found {n}"))
    else:
        results.append(("container_count", "PASS", f"{n} containers found"))

    if n == 0:
        return results

    with_ti = sum(1 for m in opens if re.search(r'tabindex="([^"]*)"', m.group(1)))
    with_role = sum(1 for m in opens if re.search(r'role="([^"]*)"', m.group(1)))
    with_label = sum(1 for m in opens if re.search(r'aria-label="([^"]*)"', m.group(1)))

    results.append(("tabindex_present", "PASS" if with_ti == n else "FAIL", f"{with_ti}/{n}"))
    results.append(("role_present", "PASS" if with_role == n else "FAIL", f"{with_role}/{n}"))
    results.append(("aria_label_present", "PASS" if with_label == n else "FAIL", f"{with_label}/{n}"))

    # A1: value must be exactly "0" (not "-1")
    ti_values = re.findall(r'tabindex="([^"]*)"', html)
    bad_ti = [v for v in ti_values if v != EXPECTED_TABINDEX]
    results.append((
        "tabindex_value",
        "PASS" if not bad_ti else "FAIL",
        f"all {EXPECTED_TABINDEX}" if not bad_ti else f"unexpected values: {bad_ti}",
    ))

    # A2: role must be "region"
    role_values = re.findall(r'role="([^"]*)"', html)
    bad_role = [v for v in role_values if v != EXPECTED_ROLE]
    results.append((
        "role_value",
        "PASS" if not bad_role else "FAIL",
        f"all {EXPECTED_ROLE}" if not bad_role else f"unexpected values: {bad_role}",
    ))

    # aria-label must be non-empty for each container
    labels = re.findall(r'aria-label="([^"]*)"', html)
    empty = [i for i, v in enumerate(labels) if not v.strip()]
    results.append((
        "aria_label_non_empty",
        "PASS" if not empty else "FAIL",
        "all non-empty" if not empty else f"empty at index {empty}",
    ))

    return results


def check_css_declarations(html):
    """A5/A7/A8: required CSS rules exist, with no stray breakage."""
    results = []
    flat = _norm_css(html)

    for snippet, name, min_count in EXPECTED_CSS_SNIPPETS:
        needle = _norm_css(snippet)
        # Count whole-token occurrences so "-webkit-user-select:none" does not
        # satisfy a check for "user-select:none".
        pattern = r"(?<![-a-z])" + re.escape(needle)
        found = len(re.findall(pattern, flat))
        if found >= min_count:
            results.append((name, "PASS", f"found {found} (min {min_count})"))
        elif found == 0:
            results.append((name, "MISSING", f"not found: {snippet}"))
        else:
            results.append((
                name, "FAIL",
                f"found {found}, need at least {min_count} (prefix-only?)",
            ))

    return results


def check_no_script(html):
    """Page must stay script-free; the fix is CSS/attributes only."""
    results = []
    if not EXPECTED_ZERO_SCRIPT:
        return results

    script_tags = len(re.findall(r"<script\b", html, re.I))
    onclick = len(re.findall(r"\bonclick\s*=", html, re.I))
    listeners = len(re.findall(r"addEventListener\s*\(", html))
    total = script_tags + onclick + listeners

    results.append((
        "zero_javascript",
        "PASS" if total == 0 else "FAIL",
        f"script={script_tags} onclick={onclick} addEventListener={listeners}",
    ))
    return results


def check_identifiers_unbroken(html):
    """Identifier integrity: code spans must not be force-wrapped.

    The page must carry white-space:nowrap for code elements, otherwise the
    earlier "split identifier" defect (ARCHIVE_MATRIX -> ARCHIVE_MAT / RIX)
    can come back.
    """
    results = []
    flat = _norm_css(html)
    # _norm_css tightens "prop: value" to "prop:value", so compare the
    # tightened form here as well.
    has_nowrap = "white-space:nowrap" in flat
    has_keep_all = "word-break:keep-all" in flat
    if has_nowrap and has_keep_all:
        results.append(("identifier_nowrap", "PASS", "nowrap + keep-all present"))
    else:
        results.append((
            "identifier_nowrap",
            "MISSING",
            f"white-space:nowrap={has_nowrap} word-break:keep-all={has_keep_all}",
        ))
    return results


# ---------------------------------------------------------------------------
# Runner
# ---------------------------------------------------------------------------

CHECK_GROUPS = [
    ("container_attributes", check_container_attributes),
    ("css_declarations", check_css_declarations),
    ("no_script", check_no_script),
    ("identifiers", check_identifiers_unbroken),
]


def run(path):
    html = _read(path)
    all_results = []
    for group_name, fn in CHECK_GROUPS:
        for name, status, detail in fn(html):
            all_results.append({
                "group": group_name,
                "check": name,
                "status": status,
                "detail": detail,
            })
    return all_results


def summarize(results):
    passed = sum(1 for r in results if r["status"] == "PASS")
    failed = sum(1 for r in results if r["status"] == "FAIL")
    missing = sum(1 for r in results if r["status"] == "MISSING")
    return passed, failed, missing


def main():
    parser = argparse.ArgumentParser(description="Spot-check a change against its spec.")
    parser.add_argument("--file", required=True, help="target file to audit")
    parser.add_argument("--json", action="store_true", help="emit JSON instead of a table")
    args = parser.parse_args()

    path = args.file if os.path.isabs(args.file) else os.path.join(ROOT, args.file)
    if not os.path.exists(path):
        print(f"[ERROR] file not found: {path}", file=sys.stderr)
        return 2

    try:
        results = run(path)
    except Exception as exc:  # noqa: BLE001 - surface the real cause
        print(f"[ERROR] {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2

    passed, failed, missing = summarize(results)

    if args.json:
        print(json.dumps({
            "file": os.path.relpath(path, ROOT),
            "passed": passed,
            "failed": failed,
            "missing": missing,
            "results": results,
        }, ensure_ascii=False, indent=2))
    else:
        width = max(len(r["check"]) for r in results) if results else 10
        for r in results:
            line = f"  [{r['status']:^7}] {r['check']:<{width}}  {r['detail']}"
            print(line)
        print()
        print(f"passed={passed} failed={failed} missing={missing}")

    return 0 if failed == 0 and missing == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
