#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
check_rules.py - Rule-driven file auditor (replaces ad-hoc shell probes).

Why this exists
---------------
Spot-checks used to be one-off Bash/Python snippets, each re-implementing
"count the thing, compare to expected, print result". They were hard to
reuse, easy to get subtly wrong, and left no record of what had been
verified. This script turns that pattern into a declarative, repeatable one.

Design
------
A *rule file* (JSON) lists checks. Each check names an `op`, a target
(`file` + optional `pattern` / `selector-ish` scope), and `expect`.
The engine loads the file, runs every check, and reports PASS/FAIL/ERROR
per rule. New checks need no code - only a new rule entry.

Supported ops
-------------
    count              count regex matches; compare to expect.count
    present            at least one match required
    absent             zero matches required
    unique             all matches must be distinct; expect min_unique
    equals             literal substring must exist / exact value
    balanced_tags      HTML tag nesting must be balanced
    ratio              len(after stripping md) vs docx text; expect.min_percent

Every op supports `severity`: "error" (default) or "warn".
Errors fail the run (exit 1); warnings only annotate.

Usage
-----
    python3 scripts/check_rules.py --rules scripts/rules/html_a11y.json
    python3 scripts/check_rules.py --rules r1.json r2.json --json
    python3 scripts/check_rules.py --list-ops
    python3 scripts/check_rules.py --dry-run --rules r.json

Exit codes
----------
    0  all error-severity rules passed
    1  at least one error-severity rule failed
    2  could not run (missing rule file, bad JSON, bad op, missing target)

Environment variables
---------------------
    CHECK_RULES_FILES   Colon-separated rule files; used when --rules is absent.
    CHECK_RULES_DIR     Directory scanned for *.json rules; used when both
                        --rules and CHECK_RULES_FILES are absent.
    CHECK_RULES_ROOT    Repo root for resolving relative 'file' paths.
    CLI arguments always take precedence over environment values.

When it runs
------------
    - Manually, during a spot-check of a change:  npm run check:rules
    - As part of the project health check, right after the static structure
      checks and before the full test run:  npm run verify
    - In CI, same two entry points; a non-zero exit fails the build.
    The script is read-only and idempotent - safe to run any number of times.

Prerequisites
-------------
    Python 3.8+ (stdlib only; no third-party packages)
    Rule files must be UTF-8 JSON.
"""

import argparse
import json
import os
import re
import sys

# Repo root used to resolve relative 'file' paths in rules. Overridable so the
# same rule set can audit a checkout other than the one this script lives in.
ROOT = os.environ.get("CHECK_RULES_ROOT") or os.path.dirname(
    os.path.dirname(os.path.abspath(__file__)))

# ----- op registry ---------------------------------------------------------

OPS = {}


def op(name):
    def deco(fn):
        OPS[name] = fn
        return fn
    return deco


def _matches(text, pattern, flags):
    """Return list of match objects for pattern, honouring flags."""
    return list(re.finditer(pattern, text, flags))


def _parse_flags(flag_list):
    """Translate a list like ["I", "M"] into re flag bits."""
    bits = 0
    for f in flag_list or []:
        f = str(f).upper()
        if f == "I":
            bits |= re.IGNORECASE
        elif f == "M":
            bits |= re.MULTILINE
        elif f == "S":
            bits |= re.DOTALL
        else:
            raise ValueError(f"unknown regex flag: {f}")
    return bits


def _read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


# ----- individual ops ------------------------------------------------------
# Each op receives (text, rule, ctx) and returns (ok, detail, observed).

@op("count")
def op_count(text, rule, ctx):
    """Exact number of regex matches must equal expect.count."""
    ms = _matches(text, rule["pattern"], ctx["flags"])
    n = len(ms)
    expected = rule["expect"]["count"]
    return n == expected, f"found {n}, expected {expected}", n


@op("present")
def op_present(text, rule, ctx):
    """At least one match required."""
    ms = _matches(text, rule["pattern"], ctx["flags"])
    n = len(ms)
    sample = (ms[0].group(0)[:60] if ms else "")
    return n > 0, f"found {n}" + (f" first={sample!r}" if ms else ""), n


@op("absent")
def op_absent(text, rule, ctx):
    """Zero matches required."""
    ms = _matches(text, rule["pattern"], ctx["flags"])
    n = len(ms)
    sample = [m.group(0)[:40] for m in ms[:3]]
    detail = "none found" if n == 0 else f"found {n}: {sample}"
    return n == 0, detail, n


@op("unique")
def op_unique(text, rule, ctx):
    """All matches must be distinct (group 1 if present, else whole match)."""
    ms = _matches(text, rule["pattern"], ctx["flags"])
    values = [m.group(1) if m.groups() else m.group(0) for m in ms]
    total = len(values)
    uniq = len(set(values))
    dups = sorted({v for v in values if values.count(v) > 1})
    min_expected = rule["expect"].get("min_unique", total)
    ok = uniq >= min_expected and (not dups or uniq == total)
    detail = f"{total} matches, {uniq} unique"
    if dups:
        detail += f", duplicated={dups[:5]}"
    return ok, detail, uniq


@op("equals")
def op_equals(text, rule, ctx):
    """Literal substring must exist verbatim."""
    needle = rule["expect"]["value"]
    ok = needle in text
    return ok, ("found" if ok else f"not found: {needle[:60]!r}"), ok


@op("balanced_tags")
def op_balanced_tags(text, rule, ctx):
    """Check tag nesting balance for a tag set.

    Void elements and self-closing tags are ignored. This is a lightweight
    structural check, not a full parser - it catches the common failure
    (a container left unclosed) without needing html5lib.
    """
    tag_list = rule["expect"]["tags"]
    void = {"br", "img", "meta", "input", "hr", "link", "area", "base",
            "col", "embed", "source", "track", "wbr"}
    problems = []
    for tag in tag_list:
        if tag in void:
            continue
        opens = len(re.findall(rf"<{tag}\b[^>]*?(?<!/)>", text, re.I))
        closes = len(re.findall(rf"</{tag}\s*>", text, re.I))
        if opens != closes:
            problems.append(f"{tag}: {opens} open vs {closes} close")
    ok = not problems
    return ok, ("balanced" if ok else "; ".join(problems)), len(problems)


@op("ratio")
def op_ratio(text, rule, ctx):
    """Text retention ratio between two files (e.g. md vs docx text)."""
    other = rule["expect"]["against"]
    other_path = other if os.path.isabs(other) else os.path.join(ROOT, other)
    if not os.path.exists(other_path):
        raise FileNotFoundError(f"compare target not found: {other}")
    other_text = _read(other_path)
    strip_pat = rule.get("strip", r"\s")
    base = re.sub(strip_pat, "", text)
    cmp_ = re.sub(strip_pat, "", other_text)
    if not base:
        return False, "base text empty after strip", 0
    pct = round(len(cmp_) / len(base) * 100)
    floor = rule["expect"].get("min_percent", 90)
    return pct >= floor, f"{pct}% (min {floor}%)", pct


# ----- runner --------------------------------------------------------------

def _resolve(rel):
    return rel if os.path.isabs(rel) else os.path.join(ROOT, rel)


def run_rule(rule, idx):
    """Execute one rule. Returns a result dict. Never raises."""
    name = rule.get("name") or f"rule_{idx + 1}"
    severity = rule.get("severity", "error")
    result = {
        "name": name,
        "op": rule.get("op"),
        "severity": severity,
        "status": "ERROR",
        "detail": "",
        "target": rule.get("file"),
    }

    try:
        op_name = rule.get("op")
        if op_name not in OPS:
            result["detail"] = f"unknown op: {op_name!r}"
            return result

        target = rule.get("file")
        if not target:
            result["detail"] = "rule has no 'file'"
            return result

        path = _resolve(target)
        if not os.path.exists(path):
            result["detail"] = f"file not found: {target}"
            result["status"] = "MISSING"
            return result

        text = _read(path)
        ctx = {"flags": _parse_flags(rule.get("flags"))}

        ok, detail, _observed = OPS[op_name](text, rule, ctx)
        result["status"] = "PASS" if ok else "FAIL"
        result["detail"] = detail
        if not ok and severity == "warn":
            result["status"] = "WARN"

    except FileNotFoundError as exc:
        result["status"] = "MISSING"
        result["detail"] = str(exc)
    except (KeyError, TypeError, ValueError) as exc:
        result["status"] = "ERROR"
        result["detail"] = f"{type(exc).__name__}: {exc}"
    except re.error as exc:
        result["status"] = "ERROR"
        result["detail"] = f"bad regex: {exc}"
    except Exception as exc:  # noqa: BLE001 - report, never crash the run
        result["status"] = "ERROR"
        result["detail"] = f"unexpected {type(exc).__name__}: {exc}"

    return result


def load_rules(path):
    """Load a rule file. Returns (rules, error)."""
    full = _resolve(path)
    if not os.path.exists(full):
        return None, f"rule file not found: {path}"
    try:
        with open(full, encoding="utf-8") as f:
            data = json.load(f)
    except json.JSONDecodeError as exc:
        return None, f"invalid JSON in {path}: line {exc.lineno}: {exc.msg}"
    except UnicodeDecodeError as exc:
        return None, f"{path} is not UTF-8: {exc}"

    if isinstance(data, dict) and "rules" in data:
        rules = data["rules"]
    elif isinstance(data, list):
        rules = data
    else:
        return None, f"{path}: expected an object with 'rules' or a list"

    if not isinstance(rules, list):
        return None, f"{path}: 'rules' must be a list"
    return rules, None


def print_table(results):
    if not results:
        print("  (no rules)")
        return
    w_name = max(len(r["name"]) for r in results)
    w_op = max(len(str(r["op"])) for r in results)
    for r in results:
        line = (f"  [{r['status']:^7}] {r['name']:<{w_name}}  "
                f"{str(r['op']):<{w_op}}  {r['detail']}")
        print(line)


def summarize(results):
    """Return lowercase counts keyed for direct use in .format()."""
    counts = {"passed": 0, "failed": 0, "warned": 0, "missing": 0, "errors": 0}
    mapping = {
        "PASS": "passed", "FAIL": "failed", "WARN": "warned",
        "MISSING": "missing", "ERROR": "errors",
    }
    for r in results:
        key = mapping.get(r["status"])
        if key:
            counts[key] += 1
    return counts


def main():
    p = argparse.ArgumentParser(
        description="Rule-driven file auditor (replaces ad-hoc shell probes).",
        epilog=(
            "Environment variables: "
            "CHECK_RULES_FILES (colon-separated rule files, used when --rules is omitted); "
            "CHECK_RULES_DIR (directory scanned for *.json rule files); "
            "CHECK_RULES_ROOT (repo root override for resolving relative 'file' paths)."
        ))
    p.add_argument("--rules", nargs="*", default=[],
                   help="one or more JSON rule files")
    p.add_argument("--json", action="store_true", help="emit JSON")
    p.add_argument("--list-ops", action="store_true", help="list supported ops")
    p.add_argument("--dry-run", action="store_true",
                   help="validate rule files without executing checks")
    args = p.parse_args()

    if args.list_ops:
        print("supported ops:")
        for name in sorted(OPS):
            doc = (OPS[name].__doc__ or "").strip().splitlines()
            print(f"  {name:<16} {doc[0] if doc else ''}")
        return 0

    # Rule files may come from CLI or the environment. CLI wins when both
    # are present, so an operator can always override a CI default.
    rule_files = list(args.rules)
    if not rule_files:
        env_files = os.environ.get("CHECK_RULES_FILES", "").strip()
        if env_files:
            rule_files = [p for p in re.split(r"[:;]", env_files) if p.strip()]
    if not rule_files:
        env_dir = os.environ.get("CHECK_RULES_DIR", "").strip()
        if env_dir:
            d = env_dir if os.path.isabs(env_dir) else os.path.join(ROOT, env_dir)
            if os.path.isdir(d):
                rule_files = [os.path.join(d, n) for n in sorted(os.listdir(d))
                              if n.endswith(".json")]
            else:
                print(f"[ERROR] CHECK_RULES_DIR is not a directory: {env_dir}",
                      file=sys.stderr)
                return 2

    if not rule_files:
        p.print_help()
        print("\n[ERROR] no rule files: pass --rules, or set "
              "CHECK_RULES_FILES / CHECK_RULES_DIR", file=sys.stderr)
        return 2

    all_results = []
    load_errors = []
    for rf in rule_files:
        rules, err = load_rules(rf)
        if err:
            load_errors.append(err)
            print(f"[ERROR] {err}", file=sys.stderr)
            continue
        if args.dry_run:
            print(f"[OK] {rf}: {len(rules)} rule(s) parsed")
            for i, rule in enumerate(rules):
                bad = []
                if rule.get("op") not in OPS:
                    bad.append(f"unknown op {rule.get('op')!r}")
                if not rule.get("file"):
                    bad.append("missing 'file'")
                if bad:
                    print(f"  [INVALID] {rule.get('name', f'rule_{i+1}')}: "
                          + "; ".join(bad))
                    load_errors.append(f"{rf}:{i+1}")
            continue
        for i, rule in enumerate(rules):
            all_results.append(run_rule(rule, i))

    if args.dry_run:
        return 1 if load_errors else 0

    counts = summarize(all_results)

    if args.json:
        print(json.dumps({
            "passed": counts["passed"],
            "failed": counts["failed"],
            "warned": counts["warned"],
            "missing": counts["missing"],
            "errors": counts["errors"],
            "results": all_results,
        }, ensure_ascii=False, indent=2))
    else:
        print_table(all_results)
        print()
        print("  passed={passed} failed={failed} warned={warned} "
              "missing={missing} errors={errors}".format(**counts))

    if load_errors:
        return 2
    bad = counts["failed"] + counts["missing"] + counts["errors"]
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
