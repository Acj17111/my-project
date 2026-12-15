#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
G0 / S2-C  项目打包器（自包含，仅 Python 标准库）

【产出】两个可直接用电子邮件发送的 .zip，均位于项目根目录：

  1) G0-S2C-Delivery_20261204_v1.zip
     = 完整分发包 G0-S2C-Delivery/ 的 1:1 镜像（21 个文件）。
     推荐作为发给管理员的邮件附件。
  2) G0-S2C-Project-Source_20261204_v1.zip
     = 整个项目（应用源码 + 文档 + 数据 + 全部 G0/S2-C 交付材料），
     按下方排除规则剔除无关文件。作为完整源码归档。

  3) G0-S2C-ZIP-Checksums_20261204_v1.sha256
     = 两个 zip 的 SHA-256，兼容 sha256sum -c。

【入库约定】大体积的 G0-S2C-Project-Source_*.zip 已被 .gitignore 忽略、不入库
  （.gitignore 规则 G0-S2C-Project-Source_*.zip）；需要时用本脚本本地重新生成。
  小体积的 G0-S2C-Delivery_*.zip 与 sha256 清单仍随仓库跟踪。

【排除规则】（只作用于包 2；包 1 为已冻结的分发包，全量收录）
  目录名精确匹配：node_modules / .git / .svn / .hg / __pycache__ /
    .pytest_cache / .mypy_cache / .ruff_cache / .cache / .idea / .vscode /
    coverage / .next / .nuxt / venv / .venv / env / tmp / temp
    / output / output-archive（运行时产物与历史产物归档，.gitignore 已忽略）
  目录名模式：以 . 开头且以 .ref 结尾（Excel 生成器的中间脚本目录）
  特殊目录：.workbuddy（WorkBuddy 工作区内部状态/记忆，仅不随包分发，
    绝不删除；该目录不是临时缓存）
  文件名模式：*.pyc *.pyo *.pyd *.tmp *.temp *.bak *.swp *.swo ~$*
    .DS_Store Thumbs.db *.genie *.zip *.7z *.rar
  注：*.log 不排除（generate-c1-c2.log 是审计交付物）；
      package.json / package-lock.json 保留（可据此恢复依赖）。

【可复现性】
  zip 条目时间取自源文件 mtime，写入顺序按路径排序，压缩级别固定 9，
  非 ASCII 文件名置 UTF-8 标志位。源文件不变时重复运行得到相同字节。

【可执行位保留】
  zip 文件条目的 external_attr 不再写死 0o100644，而是按源文件判定：
    · 可执行 → 0o100755（rwxr-xr-x）
    · 普通   → 0o100644（rw-r--r--）
  目录仍统一 0o40755。
  判定「可执行」的依据按优先级：
    1) git 索引模式（git ls-files -s 的 100755）—— Windows 的 os.stat 不反映
       可执行位（MSYS 的 ls 显示 -rwxr-xr-x 但 os.stat 返回 0o666），
       索引模式是跨平台唯一可靠的权威来源；
    2) POSIX 上 os.stat 的执行位（S_IXUSR|S_IXGRP|S_IXOTH）；
    3) 都没有则按 0o100644（普通文件）。
  解压后（unzip 会按 external_attr 还原权限），可执行项保持可执行。

【运行】
  python build-project-zip.py
  python build-project-zip.py "D:\path\project-root"

【安全边界】
  只读源文件；不执行任何 .ps1 / .py 业务脚本；不调用 sc.exe；
  不修改服务配置或安全策略；不删除任何目录。
"""

import fnmatch
import hashlib
import os
import subprocess
import sys
import time
import zipfile

# ============================ CONFIG ============================
BASE_DEFAULT = r'D:\workbuddy\2026-11-13-19-31-51'
DELIVERY_DIRNAME = 'G0-S2C-Delivery'
OUT_DELIVERY = 'G0-S2C-Delivery_20261204_v1.zip'
OUT_PROJECT = 'G0-S2C-Project-Source_20261204_v1.zip'
ROOT_PROJECT = 'G0-S2C-Project-Source_20261204_v1'
OUT_CHECKSUMS = 'G0-S2C-ZIP-Checksums_20261204_v1.sha256'
COMPRESS_LEVEL = 9

EXCLUDE_DIR_EXACT = {
    'node_modules', '.git', '.svn', '.hg',
    '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache',
    '.cache', '.idea', '.vscode', 'coverage', '.next', '.nuxt',
    'venv', '.venv', 'env', 'tmp', 'temp',
    'output', 'output-archive',  # 运行时产物/历史产物归档（.gitignore 已忽略，仅不随包分发）
    '.workbuddy',  # internal workspace state: NOT deleted, just not shipped
}
EXCLUDE_FILE_PATTERNS = [
    '*.pyc', '*.pyo', '*.pyd', '*.tmp', '*.temp',
    '*.bak', '*.swp', '*.swo', '~$*',
    '.DS_Store', 'Thumbs.db',
    '*.genie', '*.zip', '*.7z', '*.rar',
]
# ===============================================================


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def excluded_dir(name):
    if name in EXCLUDE_DIR_EXACT:
        return True
    return name.startswith('.') and name.endswith('.ref')


def excluded_file(name):
    # the checksum manifest is generated AFTER the zips, so keep it out
    # of the project zip to preserve byte-for-byte reproducibility
    if name == OUT_CHECKSUMS:
        return True
    return any(fnmatch.fnmatch(name, p) for p in EXCLUDE_FILE_PATTERNS)


def collect_dirs(root, src_root, arc_root, apply_exclusions):
    """Return (dir_entries, file_entries) sorted by arcname."""
    dirs, files = [], []
    for dp, dn, fn in os.walk(root):
        kept_subdirs = []
        for d in dn:
            if apply_exclusions and excluded_dir(d):
                continue
            kept_subdirs.append(d)
            full = os.path.join(dp, d)
            rel = os.path.relpath(full, src_root).replace('\\', '/')
            dirs.append((arc_root + '/' + rel + '/', full))
        dn[:] = kept_subdirs
        for f in fn:
            if apply_exclusions and excluded_file(f):
                continue
            full = os.path.join(dp, f)
            rel = os.path.relpath(full, src_root).replace('\\', '/')
            files.append((arc_root + '/' + rel, full))
    dirs.sort(key=lambda x: x[0])
    files.sort(key=lambda x: x[0])
    return dirs, files


# ── 可执行位判定 ────────────────────────────────────────────────

def _git_executable_paths(git_root):
    """Return a set of repo-relative posix paths whose git index mode is 100755.

    git ls-files -s 输出形如: "100755 <sha> 0\t<path>"。
    Windows 的 os.stat 不反映可执行位（MSYS 的 ls 显示 -rwxr-xr-x 但
    os.stat 返回 0o666），因此 git 索引模式是跨平台唯一可靠的权威来源。
    任何异常（不在 git 仓库 / 无 git / 旧 git）都退化为空集合。
    """
    try:
        out = subprocess.run(
            ['git', '-c', 'core.quotepath=false', 'ls-files', '-s'],
            cwd=git_root, capture_output=True, text=True, timeout=60,
        )
    except Exception:
        return set()
    if out.returncode != 0:
        return set()
    paths = set()
    for line in out.stdout.splitlines():
        if '\t' not in line:
            continue
        meta, rel = line.split('\t', 1)
        mode = meta.split()[0] if meta.split() else ''
        if mode == '100755':
            paths.add(rel.strip())
    return paths


def _is_executable(full, src_root, git_exec_paths):
    """源文件是否应按可执行文件写入 zip。

    判定优先级：
      1) git 索引模式为 100755（跨平台权威，Windows 上也有效）；
      2) POSIX 的 os.stat 执行位（覆盖未入库的本地 chmod +x 文件）；
      3) 均否 → 普通文件。
    """
    # 1) git 索引模式
    if git_exec_paths:
        try:
            rel = os.path.relpath(full, src_root).replace('\\', '/')
        except ValueError:
            rel = None
        if rel and rel in git_exec_paths:
            return True
    # 2) POSIX 执行位（Windows 下 os.stat 恒为 0o666，不会误判）
    try:
        st = os.stat(full)
        if getattr(st, 'st_mode', 0) & 0o111:
            return True
    except OSError:
        pass
    return False


def _file_external_attr(full, src_root, git_exec_paths):
    """按源文件权限返回 ZipInfo.external_attr（高 16 位是 unix mode）。"""
    mode = 0o100755 if _is_executable(full, src_root, git_exec_paths) else 0o100644
    return mode << 16


def write_zip(out_path, src_root, arc_root, apply_exclusions):
    dirs, files = collect_dirs(src_root, src_root, arc_root, apply_exclusions)
    raw_total = sum(os.path.getsize(p) for _, p in files)
    # git 索引里的可执行文件集合（相对 src_root；src_root 不在 git 仓库时为空）
    git_exec_paths = _git_executable_paths(src_root)
    with zipfile.ZipFile(out_path, 'w', compression=zipfile.ZIP_DEFLATED,
                         compresslevel=COMPRESS_LEVEL) as z:
        for arc, full in dirs:
            st = os.stat(full)
            zi = zipfile.ZipInfo(arc, date_time=time.localtime(st.st_mtime)[:6])
            zi.create_system = 0
            zi.external_attr = (0o40755 << 16) | 0x10
            if not arc.isascii():
                zi.flag_bits |= 0x800
            z.writestr(zi, b'')
        for arc, full in files:
            st = os.stat(full)
            zi = zipfile.ZipInfo(arc, date_time=time.localtime(st.st_mtime)[:6])
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.create_system = 0
            zi.external_attr = _file_external_attr(full, src_root, git_exec_paths)
            if not arc.isascii():
                zi.flag_bits |= 0x800
            with open(full, 'rb') as f:
                z.writestr(zi, f.read(), compresslevel=COMPRESS_LEVEL)
    return dirs, files, raw_total


def main():
    base = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else BASE_DEFAULT
    if not os.path.isdir(base):
        print('ERROR: project root not found:', base)
        return 2
    delivery = os.path.join(base, DELIVERY_DIRNAME)
    if not os.path.isdir(delivery):
        print('ERROR: delivery package not found:', delivery)
        return 2

    p1 = os.path.join(base, OUT_DELIVERY)
    p2 = os.path.join(base, OUT_PROJECT)

    print('=' * 78)
    print('G0 / S2-C  PROJECT ZIP BUILDER')
    print('=' * 78)
    print('ProjectRoot :', base)
    print('Python      :', sys.version.split()[0])
    print('Compress    : ZIP_DEFLATED level=%d' % COMPRESS_LEVEL)

    print('\n[1] DELIVERY PACKAGE ZIP (no exclusions, 1:1 mirror)')
    d1, f1, raw1 = write_zip(p1, delivery, DELIVERY_DIRNAME, False)
    print('    dirs=%d files=%d raw=%.2f MB zip=%.2f MB'
          % (len(d1), len(f1), raw1 / 1048576, os.path.getsize(p1) / 1048576))
    print('    SHA256  =', sha256_file(p1).upper())

    print('\n[2] FULL PROJECT SOURCE ZIP (with exclusions)')
    d2, f2, raw2 = write_zip(p2, base, ROOT_PROJECT, True)
    print('    dirs=%d files=%d raw=%.2f MB zip=%.2f MB'
          % (len(d2), len(f2), raw2 / 1048576, os.path.getsize(p2) / 1048576))
    print('    SHA256  =', sha256_file(p2).upper())

    # exclusion audit: what exists on disk but was NOT shipped
    print('\n[3] EXCLUSION AUDIT (on-disk items omitted from project zip)')
    omitted_dirs, omitted_files = [], []
    for dp, dn, fn in os.walk(base):
        for d in dn:
            if excluded_dir(d):
                omitted_dirs.append(os.path.relpath(os.path.join(dp, d), base).replace('\\', '/'))
        for f in fn:
            if excluded_file(f):
                omitted_files.append(os.path.relpath(os.path.join(dp, f), base).replace('\\', '/'))
    for r in sorted(omitted_dirs):
        print('    DIR  ', r)
    for r in sorted(omitted_files):
        print('    FILE ', r)
    print('    TOTAL omitted dirs=%d files=%d' % (len(omitted_dirs), len(omitted_files)))

    # checksums manifest
    lines = ['%s  %s' % (sha256_file(p1), OUT_DELIVERY),
             '%s  %s' % (sha256_file(p2), OUT_PROJECT)]
    mp = os.path.join(base, OUT_CHECKSUMS)
    # .gitattributes: *.sha256 text eol=crlf → 清单按 CRLF 写入（与仓库约定一致）
    with open(mp, 'w', encoding='utf-8', newline='') as f:
        f.write('\r\n'.join(lines) + '\r\n')
    print('\n[4] CHECKSUM MANIFEST')
    for l in lines:
        print('    ' + l)
    print('    ->', mp)

    print('\n[5] OUTPUT FILES')
    for name in (OUT_DELIVERY, OUT_PROJECT, OUT_CHECKSUMS):
        p = os.path.join(base, name)
        print('    %-52s %10d bytes' % (name, os.path.getsize(p)))
    print('=' * 78)
    print('BUILD = OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
