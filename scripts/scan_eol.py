#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
scan_eol.py - 扫描工作区所有文本文件，检测 EOL（换行符）类型并列出与约定不一致的文件。

判据（两条，取自项目约定）
--------------------------
1) 统一约定来自 `.gitattributes` 的 `eol` 属性（本项目：`*.md/*.mjs/... text eol=crlf`，
   少数例外 `dist/check-remotes`、`scripts/ci_check_eol.sh`、`.gitattributes` 为 `eol=lf`）。
   属性解析规则与 git 一致：**后出现的匹配规则覆盖先出现的**。
2) 若工作区根有 `.editorconfig`（本项目当前没有），其 `end_of_line` 作为无属性文件的
   补充默认；两者都没有声明的文件记为 `unspecified`（不算违规，`--strict` 才报）。

与 `scripts/check_eol_convention.mjs` 的分工
-------------------------------------------
check_eol_convention.mjs（npm run check:eol）走 `git ls-files --eol`：
  - 只扫**已跟踪**文件（留给流水线门禁）；
本脚本走**文件系统扫描**（默认含未跟踪文件）：
  - 覆盖整个工作区，跳过忽略目录、二进制、大文件；`--tracked-only` 可退回只看已跟踪；
  - 可指定任意目录或文件、`--include`/`--exclude` 过滤；
  - 额外支持 `--fix`（改回约定行尾，只有 `--apply` 才写盘）。

扫描范围（默认）
----------------
  根目录：`--root`，缺省为当前工作目录（cwd）。
  跳过目录：.git、node_modules、output、output-archive、.workbuddy、backups、
            logs、data、config、archive、__pycache__、.venv/venv、.mypy_cache、
            .pytest_cache、.idea、.vscode —— 可用 `--exclude-dir` 追加。
  跳过文件：BINARY_EXTS 扩展名（.pdf/.docx/.xlsx/.png/.zip…）、`.gitattributes`
            中标记为 `binary`（或 `-text`）的文件、含 NUL 或控制字符占比高的文件、
            大于 8MB 的文件、`.genie`、`*.pyc`、`*.tmp`、`*.log`。
  额外规则：UTF-16 文本（BOM 或 NUL 间隔）单独识别，按 2 字节换行序列判 crlf/lf；
            不进 `--fix` 自动修复。
  作用范围：`binary` 标记只在「行尾（EOL）判定与 --fix 转换」层面生效 ——
            被标记的文件跳过扫描与转换；不改变其他判定（如 --strict 未声明 eol 属性）。
            默认行为不变：未在 BINARY_EXTS、`binary` 标记与内容启发式命中时按文本处理。
  文件过滤：`--include '*.md'` 只看白名单；`--exclude` 跳过指定 glob；`--tracked-only`
            仅作 git 已跟踪文件；`--skip-ignored`（等价语义）。

输出
----
逐文件：`OK  <path>  [crlf/lf/mixed/none]  (期望 crlf)`；
`--only-bad`：只列 BAD（当前类型 + 期望 + 规则来源 + 原因）；
`--json`：全部文件与违规项（含 crlf/lf_only/bare_cr/字节数）。
`--strict` 把「未声明 eol 属性」计为违规。

退出码
------
  0  没有不匹配
  1  存在不匹配（MIXED / 与期望不同 / --strict 未声明）
  2  参数或环境错误

用法
----
    python3 scripts/scan_eol.py                      # 扫工作区（默认）
    python3 scripts/scan_eol.py --root <项目根> .    # 指定项目根
    python3 scripts/scan_eol.py docs/                # 只扫某目录
    python3 scripts/scan_eol.py --include '*.md'     # 只看某类
    python3 scripts/scan_eol.py --only-bad           # 只打印不匹配
    python3 scripts/scan_eol.py --json               # 机器可读
    python3 scripts/scan_eol.py --strict             # 未声明属性也算违规
    python3 scripts/scan_eol.py --tracked-only       # 只看 git 已跟踪（等价 check:eol 视角）
    python3 scripts/scan_eol.py --fix                # 干跑：打印将修复哪些
    python3 scripts/scan_eol.py --fix --apply        # 实际改成约定行尾
"""

import argparse
import fnmatch
import json
import os
import sys

# ── 默认扫描范围 ────────────────────────────────────────────────
DEFAULT_SKIP_DIRS = {
    ".git", "node_modules", "output", "output-archive", ".workbuddy",
    "backups", "logs", "data", "config", "archive", "__pycache__",
    ".venv", "venv", ".mypy_cache", ".pytest_cache", ".idea", ".vscode",
}
# 这些是「运行时产物/缓存」性质，避免噪声
SKIP_SUFFIX_NAMES = {".genie", ".pyc", ".pyo", ".tmp", ".log", ".DS_Store"}
MAX_FILE_BYTES = 8 * 1024 * 1024  # 8MB


# 明确是二进制的扩展名（直接跳过，不做行尾判断）
BINARY_EXTS = {
    ".pdf", ".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt",
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp",
    ".zip", ".gz", ".tar", ".7z", ".rar", ".jar", ".exe", ".dll",
    ".so", ".dylib", ".woff", ".woff2", ".ttf", ".otf", ".eot",
    ".mp3", ".mp4", ".mov", ".wav", ".avi", ".pyc", ".pyo",
}


def looks_binary(data, ext=""):
    """判断是否二进制。

    顺序：扩展名白名单（.pdf/.docx/.png… 直接判二进制，因为 PDF 等文件内部
    含有 CRLF 字节但并不是文本行尾）→ NUL 占比 >5% → 控制字符占比 >10%。
    """
    if ext.lower() in BINARY_EXTS:
        return True
    head = data[:8192]
    if not head:
        return False
    if b"\x00" in head and head.count(b"\x00") / len(head) > 0.05:
        return True
    # 注意：UTF-16 LE 的换行是 b'\r\x00\n\x00'，NUL 占比通常 <5%（短文件可能更高），
    # 所以这里不能只看 NUL 占比；_classify_for_eol 会先判 UTF-16 再决定是否跳过。
    ctrl = sum(1 for b in head if (b < 9) or (13 < b < 32) or b == 127)
    return ctrl > 0 and (ctrl / len(head)) > 0.10


def detect_utf16(data):
    """识别 UTF-16 BOM 或无 BOM 的 UTF-16。返回 'utf-16-le'/'utf-16-be'/None。"""
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return "utf-16-le" if data[:2] == b"\xff\xfe" else "utf-16-be"
    # 无 BOM：短窗口内每个 ASCII 字符后跟 \x00（或前跟 \x00）
    head = data[:200]
    if len(head) >= 4:
        even = sum(1 for i in range(0, len(head) - 1, 2) if head[i] == 0)
        odd = sum(1 for i in range(0, len(head) - 1, 2) if head[i + 1] == 0)
        if even > 0.3 * (len(head) // 2):
            return "utf-16-be"
        if odd > 0.3 * (len(head) // 2):
            return "utf-16-le"
    return None


def utf16_eol(data):
    """返回 UTF-16 文件的行尾类型（crlf/lf/mixed/none）。"""
    # 统一成 LE 再统计
    s = data
    if data[:2] == b"\xfe\xff":
        # 大端 UTF-16：本统计只针对小端序列，简单返回 None 让调用方按 unknown 处理
        return None
    if data[:2] == b"\xff\xfe":
        s = data[2:]
    crlf = s.count(b"\r\x00\n\x00")
    lf = s.count(b"\n\x00")
    cr = s.count(b"\r\x00")
    lf_only = lf - crlf
    cr_only = cr - crlf
    if crlf and not lf_only:
        return "crlf"
    if lf_only and not crlf:
        return "lf"
    if crlf and lf_only:
        return "mixed"
    return "none" if not cr_only else "cr"


def count_endings(data):
    """返回 (crlf, lf_only, bare_cr)。"""
    crlf = data.count(b"\r\n")
    cr = data.count(b"\r")
    lf = data.count(b"\n")
    return crlf, lf - crlf, cr - crlf


def eol_kind(data):
    """按字节统计判定该文件的行尾类型。"""
    crlf, lf_only, bare_cr = count_endings(data)
    if crlf and not lf_only:
        return "crlf", crlf, lf_only, bare_cr
    if lf_only and not crlf:
        return "lf", crlf, lf_only, bare_cr
    if crlf and lf_only:
        return "mixed", crlf, lf_only, bare_cr
    # 无换行符（空文件或单行无换行）—— 无所谓 CRLF/LF，归为 none
    if bare_cr:
        return "none", crlf, lf_only, bare_cr
    return "none", crlf, lf_only, bare_cr


# ── .gitattributes 解析 ─────────────────────────────────────────
def parse_gitattributes(root):
    """解析 .gitattributes 中所有 `eol=crlf|lf` 规则与 `binary` 标记。

    返回 (eol_rules, binary_rules)：
      eol_rules    [(pattern, value, line_no)] —— 保持文件顺序，调用方按「后者覆盖」匹配；
      binary_rules [(pattern, line_no)]       —— 命中即视为二进制（跳过 EOL 扫描/转换）。

    注释与空行忽略；`binary`（或等价的 `-text`、`text=false`）不计入 eol 规则，
    单独进入 binary_rules —— 与 git 的语义一致：`binary` 是 `-text -diff` 宏。
    """
    path = os.path.join(root, ".gitattributes")
    rules = []
    binary_rules = []
    if not os.path.isfile(path):
        return rules, binary_rules
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for i, line in enumerate(fh, 1):
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            parts = s.split()
            if len(parts) < 2:
                continue
            pattern = parts[0]
            attrs = parts[1:]
            # 支持 `eol=crlf` / `text eol=crlf` / `-eol`
            for a in attrs:
                if a.startswith("eol="):
                    v = a.split("=", 1)[1].strip().lower()
                    if v in ("crlf", "lf"):
                        rules.append((pattern, v, i))
            # `binary` 宏（= -text -diff）；也认 `-text` / `text=false` 等价写法
            for a in attrs:
                low = a.strip().lower()
                if low == "binary" or low == "-text" or low == "text=false":
                    binary_rules.append((pattern, i))
                    break
    return rules, binary_rules


def resolve_binary(rel, binary_rules):
    """按「后出现优先」求某相对路径是否被 .gitattributes 标记为 binary。

    返回 True/False（后者表示无任何 binary 规则命中）。
    """
    val = False
    for pattern, _ in binary_rules:
        if _match_pattern(rel, pattern):
            val = True
    return val


def _match_pattern(rel, pattern):
    """gitattributes 简化匹配：先按 basename 的 fnmatch，再按整路径 fnmatch。"""
    base = os.path.basename(rel)
    if fnmatch.fnmatch(base, pattern):
        return True
    if "/" in pattern or pattern.startswith("."):
        if fnmatch.fnmatch(rel, pattern):
            return True
    return False


def resolve_eol(rel, rules):
    """按「后出现优先」求某相对路径的 eol 属性；未命中返回 None。"""
    value = None
    for pattern, v, _ in rules:
        if _match_pattern(rel, pattern):
            value = v
    return value


def parse_editorconfig(root):
    """极简 .editorconfig：返回 {pattern_root_key: end_of_line}。

    只支持最常见的 `*.ext = crlf` / `[*]` 写法；本项目当前无此文件，
    但保留兜底，避免以后加上后脚本失明。
    """
    path = os.path.join(root, ".editorconfig")
    if not os.path.isfile(path):
        return {}
    out = {}
    section = None
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            s = line.strip()
            if not s or s.startswith("#") or s.startswith(";"):
                continue
            if s.startswith("[") and s.endswith("]"):
                section = s[1:-1].strip()
                continue
            if section is None or "=" not in s:
                continue
            k, v = [x.strip() for x in s.split("=", 1)]
            if k.lower() == "end_of_line":
                out.setdefault(section, v.lower())
    return out


def editorconfig_eol(rel, sections):
    for pat, val in sections.items():
        if pat in ("*", "**"):
            if val in ("crlf", "lf"):
                return val
        if fnmatch.fnmatch(os.path.basename(rel), pat) or fnmatch.fnmatch(rel, pat):
            if val in ("crlf", "lf"):
                return val
    return None


# ── 文件收集 ────────────────────────────────────────────────────
def collect_files(root, targets, skip_dirs, include, exclude):
    found = []
    for t in targets:
        p = t if os.path.isabs(t) else os.path.join(root, t)
        p = os.path.normpath(p)
        if os.path.isfile(p):
            found.append(p)
            continue
        if not os.path.isdir(p):
            print(f"[WARN] 路径不存在：{t}", file=sys.stderr)
            continue
        for dirpath, dirnames, filenames in os.walk(p):
            dirnames[:] = sorted(
                d for d in dirnames
                if d not in skip_dirs and not d.startswith(".git")
            )
            for fn in sorted(filenames):
                if fn.endswith(tuple(SKIP_SUFFIX_NAMES)):
                    continue
                fp = os.path.join(dirpath, fn)
                rel = os.path.relpath(fp, root).replace(os.sep, "/")
                base = fn
                if include and not any(fnmatch.fnmatch(base, g) or fnmatch.fnmatch(rel, g) for g in include):
                    continue
                if exclude and any(fnmatch.fnmatch(base, g) or fnmatch.fnmatch(rel, g) for g in exclude):
                    continue
                if os.path.splitext(fn)[1].lower() in BINARY_EXTS:
                    continue
                found.append(fp)
    return sorted(set(found))


def main(argv=None):
    ap = argparse.ArgumentParser(
        prog="scan_eol.py",
        description="扫描文本文件 EOL 类型，列出与 .gitattributes 约定不一致的文件。",
    )
    ap.add_argument("targets", nargs="*", help="要扫描的文件/目录；缺省扫整个工作区。")
    ap.add_argument("--root", default=os.getcwd(), help="项目根（解析 .gitattributes 与相对路径的相对基准）。")
    ap.add_argument("--strict", action="store_true", help="把「未声明 eol 属性」也列为不匹配。")
    ap.add_argument("--json", action="store_true", help="输出机器可读 JSON。")
    ap.add_argument("--only-bad", action="store_true", help="只打印不匹配的文件。")
    ap.add_argument("--include-untracked", action="store_true",
                    help="包含未跟踪文件（默认已包含，本参数保留以对齐语义）。")
    ap.add_argument("--tracked-only", action="store_true",
                    help="只扫 git 已跟踪文件（与 check:eol 对齐）。")
    ap.add_argument("--skip-ignored", action="store_true",
                    help="跳过 .gitignore 排除的文件（默认不跳过，会被当成违规）。")
    ap.add_argument("--include", action="append", default=[], metavar="GLOB",
                    help="只看匹配这些名称 glob 的文件（如 '*.md'）。")
    ap.add_argument("--exclude", action="append", default=[], metavar="GLOB",
                    help="跳过匹配这些名称 glob 的文件。")
    ap.add_argument("--exclude-dir", action="append", default=[], metavar="NAME",
                    help="追加要跳过的目录名。")
    ap.add_argument("--fix", action="store_true", help="只打印将要修复的项（需配 --apply 才写盘）。")
    ap.add_argument("--apply", action="store_true", help="与 --fix 同用：实际写入约定行尾。")
    args = ap.parse_args(argv)

    root = os.path.abspath(args.root)
    rules, binary_rules = parse_gitattributes(root)
    ec_sections = parse_editorconfig(root)
    skip_dirs = set(DEFAULT_SKIP_DIRS) | set(args.exclude_dir)

    targets = args.targets or ["."]
    targets = [os.path.join(root, t) if not os.path.isabs(t) else t for t in targets]
    files = collect_files(root, targets, skip_dirs, args.include, args.exclude)
    # .gitattributes 中标记为 binary（或等价 -text）的文件同样跳过 EOL 扫描/转换
    if binary_rules:
        files = [
            f for f in files
            if not resolve_binary(os.path.relpath(f, root).replace(os.sep, "/"), binary_rules)
        ]

    # 可选：只要 git 已跟踪文件；可选：跳过 .gitignore 排除的文件
    if args.tracked_only or args.skip_ignored:
        import subprocess
        try:
            out = subprocess.run(
                ["git", "-c", "core.quotepath=false", "ls-files"],
                cwd=root, capture_output=True, text=True, check=True,
            ).stdout.splitlines()
            tracked = set(x.strip() for x in out if x.strip())
        except Exception:
            tracked = set()
        def keep(fp):
            rel = os.path.relpath(fp, root).replace(os.sep, "/")
            if args.tracked_only and rel not in tracked:
                return False
            if args.skip_ignored and rel not in tracked:
                return False
            return True
        files = [f for f in files if keep(f)]

    rows = []
    for fp in files:
        try:
            with open(fp, "rb") as fh:
                data = fh.read(MAX_FILE_BYTES + 1)
        except OSError as exc:
            rows.append({"path": os.path.relpath(fp, root), "error": str(exc)})
            continue
        if len(data) > MAX_FILE_BYTES:
            rows.append({"path": os.path.relpath(fp, root), "skip": "文件过大(>8MB)"})
            continue
        u16 = detect_utf16(data)
        if u16:
            # UTF-16 文本：逐字节行尾不可直接用 CRLF/LF 统计，转为统一口径判定
            u_kind = utf16_eol(data)
            rel = os.path.relpath(fp, root).replace(os.sep, "/")
            u_exp = resolve_eol(rel, rules)
            if u_exp is None:
                u_exp = editorconfig_eol(rel, ec_sections)
            rows.append({
                "path": rel,
                "kind": u_kind or "unknown-utf16",
                "expected": u_exp,
                "source": "gitattributes" if (u_exp and resolve_eol(rel, rules)) else None,
                "bad": (u_kind == "mixed") or (u_exp in ("crlf", "lf") and u_kind != u_exp),
                "reason": "UTF-16 文本（%s）" % u16,
                "crlf": None, "lf_only": None, "bare_cr": None,
                "bytes": len(data),
                "note": "UTF-16 文件按 2 字节换行序列判定，修复请用--fix会写回 UTF-16",
            })
            continue
        if looks_binary(data, os.path.splitext(fp)[1]):
            rows.append({"path": os.path.relpath(fp, root), "skip": "二进制/含NUL"})
            continue

        rel = os.path.relpath(fp, root).replace(os.sep, "/")
        kind, crlf, lf_only, bare_cr = eol_kind(data)
        expected = resolve_eol(rel, rules)
        source = "gitattributes" if expected else None
        if expected is None:
            ec = editorconfig_eol(rel, ec_sections)
            if ec:
                expected, source = ec, "editorconfig"

        bad = False
        reason = ""
        if kind == "mixed":
            bad = True
            reason = "CRLF 与 LF 混用"
        elif kind == "none":
            # 没有换行符，不判 mismatch（单行无换行是合法的）
            bad = False
        elif expected is None:
            if args.strict:
                bad = True
                reason = "未声明 eol 属性（--strict）"
        else:
            if kind != expected:
                bad = True
                reason = f"期望 {expected}，实际 {kind}"

        rows.append({
            "path": rel,
            "kind": kind,
            "expected": expected,
            "source": source,
            "bad": bad,
            "reason": reason,
            "crlf": crlf,
            "lf_only": lf_only,
            "bare_cr": bare_cr,
            "bytes": len(data),
        })

    bad_rows = [r for r in rows if r.get("bad")]
    # 输出
    if args.json:
        print(json.dumps({
            "root": root,
            "rules": [{"pattern": p, "eol": v, "line": ln} for p, v, ln in rules],
            "editorconfig": ec_sections,
            "scanned": len([r for r in rows if "kind" in r]),
            "skipped": len([r for r in rows if "skip" in r]),
            "errors": len([r for r in rows if "error" in r]),
            "mismatches": bad_rows,
            "files": rows,
        }, ensure_ascii=False, indent=2))
        return 1 if bad_rows else 0

    print("=" * 72)
    print(f"scan_eol · 根目录 {root}")
    print(f"规则来源：.gitattributes（{len(rules)} 条 eol 规则）"
          + (f" + .editorconfig（{len(ec_sections)} 节）" if ec_sections else ""))
    print("=" * 72)
    for r in rows:
        if "skip" in r or "error" in r:
            if not args.only_bad:
                print(f"  SKIP     {r['path']}  ({r.get('skip') or r.get('error')})")
            continue
        if r["bad"]:
            exp = r["expected"] or "-"
            src = r["source"] or "未声明"
            print(f"  BAD      {r['path']}")
            print(f"           当前: {r['kind']}  (CRLF={r['crlf']} LF={r['lf_only']} CR={r['bare_cr']})")
            print(f"           期望: {exp}  [来源 {src}]  原因: {r['reason']}")
        elif not args.only_bad:
            print(f"  OK       {r['path']}  [{r['kind']}]  (期望 {r['expected'] or '-'})")

    print("-" * 72)
    print(f"扫描文本文件 {len([r for r in rows if 'kind' in r])} 个 → 不匹配 {len(bad_rows)} 个")
    skipped = len([r for r in rows if 'skip' in r])
    if skipped:
        print(f"（跳过 {skipped} 个二进制/过大文件）")
    if bad_rows:
        print("不匹配清单：")
        for r in bad_rows:
            print(f"  - {r['path']}  | 当前 {r['kind']} | 期望 {r['expected'] or '-'} | {r['reason']}")

    if args.fix:
        if not args.apply:
            print("（--fix 干跑）加 --apply 才会写盘。")
        for r in bad_rows:
            if r.get("kind") in ("unknown-utf16",) or "UTF-16" in (r.get("reason") or ""):
                print(f"  SKIP FIX {r['path']} -> UTF-16 暂不支持自动修复")
                continue
            if r["expected"] not in ("crlf", "lf"):
                continue
            p = os.path.join(root, r["path"])
            with open(p, "rb") as fh:
                data = fh.read()
            if r["expected"] == "lf":
                new = data.replace(b"\r\n", b"\n")
            else:
                new = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            if args.apply:
                with open(p, "wb") as fh:
                    fh.write(new)
                print(f"  FIXED    {r['path']} -> {r['expected']}")
            else:
                print(f"  WOULD FIX {r['path']} -> {r['expected']}")

    return 1 if bad_rows else 0


if __name__ == "__main__":
    sys.exit(main())
