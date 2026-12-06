# -*- coding: utf-8 -*-
"""
重启前快照备份器 (pre-restart-snapshot.py)

目的
----
在可能重启前，把项目全部工作成果打包成一个可校验、可还原的快照，并生成
SHA-256 清单，确保"重启后能证明一个字节都没丢"。

特点
----
- 仅用标准库，无第三方依赖
- 排除 node_modules / .git / 各类缓存（不排除 .workbuddy，因为含记忆与会话上下文）
- 保留中文文件名（UTF-8 flag）
- 逐文件记录 SHA-256、大小、mtime 到清单 JSON
- 打包后自检：重新读回每个条目并校验 CRC 与哈希，不一致即失败
- 幂等：同名快照已存在时加序号，不覆盖历史

用法
----
    python scripts/pre-restart-snapshot.py
    python scripts/pre-restart-snapshot.py --out D:\\backup --label before-restart

产物
----
    <out>/snapshot_<label>_<yyyymmdd-HHMMSS>.zip
    <out>/snapshot_<label>_<yyyymmdd-HHMMSS>.manifest.json
    <out>/snapshot_<label>_<yyyymmdd-HHMMSS>.sha256
"""

import argparse
import hashlib
import json
import os
import sys
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

EXCLUDE_DIRS = {
    "node_modules", ".git", ".svn", ".hg", "__pycache__", ".pytest_cache",
    ".mypy_cache", ".ruff_cache", ".cache", ".idea", ".vscode", "coverage",
    ".next", ".nuxt", "venv", ".venv", "env", "tmp", "temp", "dist",
}
EXCLUDE_SUFFIX = {
    ".pyc", ".pyo", ".pyd", ".tmp", ".temp", ".bak", ".swp", ".swo",
    ".7z", ".rar", ".genie",
}
EXCLUDE_NAMES = {".DS_Store", "Thumbs.db"}


def is_excluded(rel_parts, name):
    for p in rel_parts:
        if p in EXCLUDE_DIRS:
            return True
        # 隐藏的 .ref 中间目录（工具生成的草稿/参考目录），不入快照
        if p.startswith(".") and p.endswith(".ref"):
            return True
    if name in EXCLUDE_NAMES:
        return True
    low = name.lower()
    if any(low.endswith(s) for s in EXCLUDE_SUFFIX):
        return True
    # 跳过本工具自身产生的 zip/清单，避免递归膨胀；但保留 .log（审计证据）
    if low.endswith(".zip"):
        return True
    return False


def collect_files():
    items = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in EXCLUDE_DIRS]
        dp = Path(dirpath)
        rel_dir = dp.relative_to(ROOT)
        parts = () if str(rel_dir) == "." else rel_dir.parts
        for fn in filenames:
            if is_excluded(parts, fn):
                continue
            full = dp / fn
            if not full.is_file():
                continue
            items.append(full)
    items.sort(key=lambda p: str(p.relative_to(ROOT)).replace("\\", "/"))
    return items


def sha256_of(path, chunk=1 << 20):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(chunk)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser(description="重启前项目快照备份")
    ap.add_argument("--out", default=str(ROOT / "output" / "snapshots"), help="输出目录")
    ap.add_argument("--label", default="snapshot", help="快照标签")
    ap.add_argument("--verify-only", action="store_true", help="只校验最近一个快照，不新建")
    args = ap.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    # 校验模式
    if args.verify_only:
        zips = sorted(out_dir.glob("snapshot_*.zip"), key=lambda p: p.stat().st_mtime)
        if not zips:
            print("未找到任何快照")
            return 2
        target = zips[-1]
        print("校验: %s" % target.name)
        bad = 0
        with zipfile.ZipFile(target) as z:
            first_bad = z.testzip()
            if first_bad:
                print("  CRC 失败: %s" % first_bad)
                bad += 1
            print("  条目数: %d" % len(z.namelist()))
        man = target.with_suffix(".manifest.json")
        if man.exists():
            m = json.loads(man.read_text(encoding="utf-8"))
            print("  清单条目: %d" % len(m["files"]))
        print("结果: %s" % ("PASS" if bad == 0 else "FAIL"))
        return 0 if bad == 0 else 1

    files = collect_files()
    if not files:
        print("没有可打包文件")
        return 1

    stamp = time.strftime("%Y%m%d-%H%M%S")
    base = out_dir / ("snapshot_%s_%s" % (args.label, stamp))
    idx = 1
    while (base.with_suffix(".zip")).exists():
        idx += 1
        base = out_dir / ("snapshot_%s_%s_r%d" % (args.label, stamp, idx))
    zip_path = base.with_suffix(".zip")
    man_path = zip_path.with_suffix(".manifest.json")
    sha_path = zip_path.with_suffix(".sha256")

    print("根目录  : %s" % ROOT)
    print("待打包  : %d 个文件" % len(files))
    print("输出    : %s" % zip_path.name)

    records = []
    total_bytes = 0
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        z.writestr("__SNAPSHOT_ROOT__/", "")  # 保留目录条目
        for i, f in enumerate(files, 1):
            rel = str(f.relative_to(ROOT)).replace("\\", "/")
            st = f.stat()
            h = sha256_of(f)
            records.append({
                "path": rel,
                "size": st.st_size,
                "mtime": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(st.st_mtime)),
                "sha256": h,
            })
            total_bytes += st.st_size
            z.write(f, arcname=rel)
            if i % 100 == 0 or i == len(files):
                sys.stdout.write("\r  已打包 %d/%d" % (i, len(files)))
                sys.stdout.flush()
    print()

    manifest = {
        "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "label": args.label,
        "root": str(ROOT),
        "file_count": len(records),
        "total_bytes": total_bytes,
        "files": records,
    }
    # newline="\n" 与下面 sha256 保持一致：Windows 文本模式默认写 \r\n，
    # 会让同一份快照在不同机器上产出不同字节，manifest 的哈希也因此对不上。
    with open(man_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(manifest, ensure_ascii=False, indent=2))

    # 快照自身哈希（严格 LF 换行，保证 sha256sum -c 可直接校验）
    zh = sha256_of(zip_path)
    with open(sha_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("%s  %s\n" % (zh, zip_path.name))

    # 自检：逐条回读校验
    print("自检中…")
    bad = []
    with zipfile.ZipFile(zip_path) as z:
        first_bad = z.testzip()
        if first_bad:
            bad.append("CRC:" + first_bad)
        names = set(z.namelist())
        for r in records:
            if r["path"] not in names:
                bad.append("缺失:" + r["path"])
                continue
            h = hashlib.sha256()
            with z.open(r["path"]) as fh:
                while True:
                    b = fh.read(1 << 20)
                    if not b:
                        break
                    h.update(b)
            if h.hexdigest() != r["sha256"]:
                bad.append("哈希不符:" + r["path"])

    print("-" * 58)
    print("文件数      : %d" % len(records))
    print("原始总大小  : %.2f MB" % (total_bytes / 1024 / 1024))
    print("快照大小    : %.2f MB" % (zip_path.stat().st_size / 1024 / 1024))
    print("快照 SHA-256: %s" % zh)
    print("清单        : %s" % man_path.name)
    print("自检结果    : %s" % ("PASS（逐文件哈希一致）" if not bad else "FAIL"))
    if bad:
        for b in bad[:10]:
            print("  " + b)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
