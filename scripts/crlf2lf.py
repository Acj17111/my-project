#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
crlf2lf.py - Convert CRLF (\\r\\n) line endings back to LF (\\n), with dry-run.

Why
---
The repository convention (.gitattributes) is `eol=crlf` for tracked text
files. A handful of local-only files (e.g. notes copied from Windows, files
produced by editors that default to CRLF, or snapshots exported from a
Windows host) still carry CRLF and get noisy diffs. Sometimes you need the
opposite direction: turn CRLF back into LF (e.g. to hand a file to a
Linux/macOS tool, to compare content, or to restore an LF-only file).

Doing that with `sed -i 's/\r$//'` has three problems:
  1. macOS BSD sed needs `-i ''` while GNU sed needs `-i`;
  2. `tr -d '\r'` also strips \\r bytes inside binary payloads;
  3. no per-file verification - you cannot tell whether a file was actually
     converted, skipped, or left with a mixed ending.

This script wraps the safe path in one command:
  - dry-run by default (`--apply` required to write anything);
  - only text files are touched; binary files are skipped explicitly;
  - each file is verified BEFORE and AFTER (byte-level counts), and the
    result + failure reason is printed for every file;
  - atomic write (temp file in the same directory + os.replace);
  - idempotent: a file already LF-only is a no-op reported as SKIP;
  - optional restore: `--backup-dir DIR` writes `<file>.orig` before change;
  - `--report-json` writes a machine-readable per-file report.

Scope
-----
Only the files you pass in (`--path`) or files found by `--recursive`.
Default `--include` is `*.md` when `--recursive` is used. Use `--all` to
drop the extension filter and let the binary heuristic decide.

This conversion only changes `\\r\\n` -> `\\n` (CR at end of line). Carriage
returns that are NOT part of a line ending (bare CR) are left untouched and
reported; pass `--strip-bare-cr` to drop them too.

Usage
-----
    python3 scripts/crlf2lf.py docs/a.md                      # dry-run
    python3 scripts/crlf2lf.py --path docs/a.md --apply       # convert
    python3 scripts/crlf2lf.py --recursive docs --apply       # all *.md
    python3 scripts/crlf2lf.py --recursive -x '*.md' -x '*.txt' docs
    python3 scripts/crlf2lf.py --recursive --all docs --apply
    python3 scripts/crlf2lf.py --path a.md --apply --backup-dir output/crlf2lf_bak

Exit codes
----------
    0  all files are OK (converted / already LF / dry-run has nothing to do)
    1  at least one file failed verification (see per-file reasons)
    2  bad arguments (path missing, no file matched, ...)
"""

import argparse
import fnmatch
import json
import os
import shutil
import sys
import tempfile

# Plain-text extensions we trust without a binary sniff.
TEXT_EXTS = {
    ".md", ".markdown", ".txt", ".rst", ".log", ".csv", ".tsv", ".json",
    ".jsonc", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".env",
    ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".rb", ".go",
    ".java", ".c", ".h", ".cpp", ".hpp", ".cs", ".php", ".sh",
    ".bash", ".zsh", ".bat", ".ps1", ".html", ".htm", ".css", ".scss",
    ".sql", ".xml", ".svg", ".vue", ".svelte", ".gitignore",
    ".gitattributes", ".editorconfig", ".properties", ".graphql", ".proto",
}

# Bytes in the first N that make a file "binary" (sniff is a fallback).
BINARY_SNIFF_BYTES = 8192

SNIFF_BINARY = object()  # sentinel


def looks_binary(data):
    """Return True when data is unlikely to be text."""
    if b"\x00" in data[:BINARY_SNIFF_BYTES]:
        return True
    # A high ratio of non-text control bytes is a strong signal.
    sample = data[:BINARY_SNIFF_BYTES]
    if not sample:
        return False
    control = sum(
        1
        for b in sample
        if b < 9 or (13 < b < 32) or b == 127
    )
    return control > 0 and (control / len(sample)) > 0.10


def count_endings(data):
    """Return (crlf, lf_only, bare_cr).

    crlf     - number of b'\\r\\n' pairs
    lf_only  - number of b'\\n' not preceded by b'\\r'
    bare_cr  - number of b'\\r' not followed by b'\\n'
    """
    crlf = data.count(b"\r\n")
    cr = data.count(b"\r")
    lf = data.count(b"\n")
    return crlf, lf - crlf, cr - crlf


def to_lf(data, strip_bare_cr=False):
    """CRLF -> LF. Keep any bare CR unless asked otherwise."""
    out = data.replace(b"\r\n", b"\n")
    if strip_bare_cr:
        out = out.replace(b"\r", b"")
    return out


def md5_hex(data):
    import hashlib

    return hashlib.md5(data).hexdigest()


def pick_files(targets, recursive, includes, use_all):
    """Expand CLI targets into a sorted, de-duplicated list of file paths."""
    found = []
    seen = set()

    def accept(path):
        name = os.path.basename(path)
        if use_all:
            return True
        ext = os.path.splitext(name)[1].lower()
        if ext in includes:
            return True
        return any(fnmatch.fnmatch(name, pat) for pat in includes)

    def walk(path):
        if os.path.isfile(path):
            if path not in seen:
                seen.add(path)
                found.append(path)
            return
        if os.path.isdir(path):
            if not recursive:
                print(
                    f"[WARN] 跳过目录（未加 --recursive）：{path}", file=sys.stderr
                )
                return
            for dirpath, dirnames, filenames in os.walk(path):
                dirnames.sort()
                for fn in sorted(filenames):
                    fp = os.path.join(dirpath, fn)
                    if fp not in seen and accept(fp):
                        seen.add(fp)
                        found.append(fp)
            return
        print(f"[FAIL] 路径不存在：{path}", file=sys.stderr)

    for t in targets:
        walk(t)
    return sorted(found)


def write_atomic(path, new_bytes):
    """Write bytes atomically to path (same directory, then os.replace)."""
    d = os.path.dirname(os.path.abspath(path)) or "."
    fd, tmp = tempfile.mkstemp(prefix=".crlf2lf-", dir=d)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(new_bytes)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        # On Windows os.replace() can fail while the source is still open by
        # another handle; close our own fd first (fdopen already closed it on
        # the with-block exit) and retry the unlink once.
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


class Result:
    __slots__ = ("path", "status", "reason", "before", "after")

    def __init__(self, path, status, reason="", before=None, after=None):
        self.path = path
        self.status = status  # OK / CONVERTED / SKIP / FAIL
        self.reason = reason
        self.before = before
        self.after = after

    def to_dict(self):
        return {
            "path": self.path,
            "status": self.status,
            "reason": self.reason,
            "before": self.before,
            "after": self.after,
        }


def process_file(path, apply, strip_bare_cr, backup_dir):
    """Process one file. Never raises for ordinary IO problems."""
    r = Result(path, "FAIL")
    try:
        with open(path, "rb") as fh:
            data = fh.read()
    except OSError as exc:
        r.reason = f"读取失败：{exc}"
        return r

    before = count_endings(data)
    crlf, lf_only, bare_cr = before
    r.before = {
        "crlf": crlf,
        "lf_only": lf_only,
        "bare_cr": bare_cr,
        "bytes": len(data),
        "md5": md5_hex(data),
    }

    if looks_binary(data):
        r.status = "SKIP"
        r.reason = "二进制文件（含 NUL 或控制字符占比高），未处理"
        return r

    if crlf == 0 and (not strip_bare_cr or bare_cr == 0):
        r.status = "SKIP"
        if bare_cr:
            r.reason = f"已是 LF-only，但含 {bare_cr} 个孤立 CR（未加 --strip-bare-cr 不改）"
        else:
            r.reason = "已是 LF-only，无需转换"
        r.after = r.before
        return r

    try:
        new = to_lf(data, strip_bare_cr=strip_bare_cr)
    except Exception as exc:  # pragma: no cover - defensive
        r.reason = f"转换失败：{exc}"
        return r

    # Verify in memory before touching disk.
    if b"\r\n" in new:
        r.reason = "内部校验失败：转换后仍出现 CRLF 对"
        return r
    if not strip_bare_cr:
        after_cr = new.count(b"\r")
        if after_cr != bare_cr:
            r.reason = (
                "内部校验失败：孤立的 CR 数量发生变化"
                f"（前 {bare_cr} → 后 {after_cr}）"
            )
            return r
    if strip_bare_cr and b"\r" in new:
        r.reason = "内部校验失败：--strip-bare-cr 后仍有 CR"
        return r

    new_before = count_endings(new)
    expected_lf = lf_only + crlf
    if new_before[1] != expected_lf:
        r.reason = (
            "内部校验失败：LF 行数不守恒"
            f"（期望 {expected_lf}，得到 {new_before[1]}）"
        )
        return r

    if not apply:
        r.status = "OK"
        r.reason = (
            f"干跑：将转换 {crlf} 处 CRLF -> LF"
            + (f"（另删除 {bare_cr} 个孤立 CR）" if strip_bare_cr and bare_cr else "")
        )
        r.after = {
            "crlf": 0,
            "lf_only": expected_lf,
            "bare_cr": 0 if strip_bare_cr else bare_cr,
            "bytes": len(new),
            "md5": md5_hex(new),
        }
        return r

    # Backup (explicit, opt-in).
    if backup_dir:
        try:
            os.makedirs(backup_dir, exist_ok=True)
            rel = os.path.relpath(path, os.getcwd())
            safe = rel.replace(os.sep, "__")
            dst = os.path.join(backup_dir, safe + ".orig")
            with open(dst, "wb") as fh:
                fh.write(data)
        except OSError as exc:
            r.reason = f"备份失败：{exc}"
            return r

    try:
        write_atomic(path, new)
    except OSError as exc:
        r.reason = f"写入失败：{exc}"
        return r

    # Read back and verify on disk.
    try:
        with open(path, "rb") as fh:
            actual = fh.read()
    except OSError as exc:
        r.reason = f"写入后复读失败：{exc}"
        return r

    act = count_endings(actual)
    if actual != new:
        r.reason = "写入后内容与预期不一致（可能被其他进程同时修改）"
        r.after = {"crlf": act[0], "lf_only": act[1], "bare_cr": act[2], "bytes": len(actual)}
        return r
    if act[0] != 0:
        r.reason = f"写入后复验失败：仍含 {act[0]} 处 CRLF"
        r.after = {"crlf": act[0], "lf_only": act[1], "bare_cr": act[2], "bytes": len(actual)}
        return r

    r.status = "CONVERTED"
    r.reason = (
        f"已转换 {crlf} 处 CRLF -> LF"
        + (f"，删除 {bare_cr} 个孤立 CR" if strip_bare_cr and bare_cr else "")
        + (f"，LF 行数 {expected_lf}" if expected_lf else "")
    )
    r.after = {
        "crlf": act[0],
        "lf_only": act[1],
        "bare_cr": act[2],
        "bytes": len(actual),
        "md5": md5_hex(actual),
    }
    return r


def fmt_range(v):
    return f"CRLF={v['crlf']} LF={v['lf_only']} CR={v['bare_cr']} {v['bytes']}B"


def print_result(r, index, total):
    head = f"[{index}/{total}]"
    if r.status == "FAIL":
        print(f"{head} FAIL {r.path}")
        print(f"       原因：{r.reason}")
        if r.before:
            print(f"       前：{fmt_range(r.before)}")
        return
    print(f"{head} {r.status:<9} {r.path}")
    print(f"       {r.reason}")
    if r.before:
        print(f"       前：{fmt_range(r.before)}")
    if r.after:
        print(f"       后：{fmt_range(r.after)}")


def main(argv=None):
    ap = argparse.ArgumentParser(
        prog="crlf2lf.py",
        description="把文本文件的 CRLF 行尾转回 LF，默认 dry-run；逐文件校验并输出结果。",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例：\n"
            "  python3 scripts/crlf2lf.py docs/a.md\n"
            "  python3 scripts/crlf2lf.py --path docs/a.md --apply\n"
            "  python3 scripts/crlf2lf.py --recursive docs --apply\n"
        ),
    )
    ap.add_argument(
        "--path", action="append", default=[], metavar="P",
        help="要处理的文件或目录（可重复）。省略则读位置参数。",
    )
    ap.add_argument(
        "targets", nargs="*",
        help="位置参数形式的目标文件/目录。",
    )
    ap.add_argument(
        "--recursive", "-r", action="store_true",
        help="递归进入目录。不加时目录会被跳过并告警。",
    )
    ap.add_argument(
        "--include", "-x", action="append", default=[], metavar="GLOB",
        help="额外扩展名/通配（如 '*.md'）。默认为 *.md、*.txt、*.mjs、...（见 TEXT_EXTS）。",
    )
    ap.add_argument(
        "--all", action="store_true",
        help="不做扩展名过滤，所有文件都交给二进制嗅探决定。",
    )
    ap.add_argument(
        "--apply", action="store_true",
        help="真正写盘。缺省只干跑（dry-run）。",
    )
    ap.add_argument(
        "--dry-run", action="store_true",
        help="显式干跑（与缺省相同；与 --apply 同给时以 --dry-run 为准）。",
    )
    ap.add_argument(
        "--strip-bare-cr", action="store_true",
        help="同时删除孤立的 CR（不属于 CRLF 的 \\r）。",
    )
    ap.add_argument(
        "--backup-dir", metavar="DIR", default=None,
        help="写盘前把原文件备份到 DIR（<相对路径>.orig）。",
    )
    ap.add_argument(
        "--report-json", metavar="FILE", default=None,
        help="把逐文件结果写成 JSON 文件（含 before/after）。",
    )
    ap.add_argument(
        "--quiet", "-q", action="store_true",
        help="只输出汇总（不打印逐文件详情）。",
    )
    args = ap.parse_args(argv)

    dry = args.dry_run or not args.apply

    targets = list(args.path) + list(args.targets)
    if not targets:
        print("错误：至少给一个文件或目录（--path 或位置参数）。", file=sys.stderr)
        ap.print_help(sys.stderr)
        return 2

    includes = set()
    if not args.all:
        includes = set(TEXT_EXTS)
        for pat in args.include:
            includes.add(pat)

    files = pick_files(targets, args.recursive, includes, args.all)
    if not files:
        print("错误：没有匹配到任何文件。", file=sys.stderr)
        return 2

    mode = "干跑(dry-run) · 不写盘" if dry else "写盘模式(--apply)"
    print("=" * 72)
    print(f"crlf2lf · 模式：{mode} · 目标 {len(files)} 个文件")
    if args.strip_bare_cr:
        print("附加：--strip-bare-cr（孤立 CR 一并删除）")
    if args.backup_dir:
        print(f"备份目录：{args.backup_dir}")
    print("=" * 72)

    results = []
    for i, path in enumerate(files, 1):
        r = process_file(
            path,
            apply=not dry,
            strip_bare_cr=args.strip_bare_cr,
            backup_dir=args.backup_dir,
        )
        results.append(r)
        if not args.quiet:
            print_result(r, i, len(files))

    counts = {"OK": 0, "CONVERTED": 0, "SKIP": 0, "FAIL": 0}
    for r in results:
        counts[r.status] += 1

    print("-" * 72)
    print(
        "汇总："
        f"OK={counts['OK']} CONVERTED={counts['CONVERTED']} "
        f"SKIP={counts['SKIP']} FAIL={counts['FAIL']}"
    )
    if dry:
        print("提示：这是干跑，未改动任何文件。加 --apply 才会写盘。")
    fail_results = [r for r in results if r.status == "FAIL"]
    if fail_results:
        print("失败文件：")
        for r in fail_results:
            print(f"  - {r.path} :: {r.reason}")

    if args.report_json:
        try:
            report = {
                "mode": "dry-run" if dry else "apply",
                "total": len(results),
                "counts": counts,
                "files": [r.to_dict() for r in results],
            }
            with open(args.report_json, "w", encoding="utf-8", newline="\n") as fh:
                json.dump(report, fh, ensure_ascii=False, indent=2)
                fh.write("\n")
            print(f"报告已写入：{args.report_json}")
        except OSError as exc:
            print(f"[WARN] 报告写入失败：{exc}", file=sys.stderr)

    return 1 if fail_results else 0


if __name__ == "__main__":
    sys.exit(main())
