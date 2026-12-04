#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
G0 / S2-C  C1/C2 复现 + 清单生成/校验脚本（自包含、可重复运行、无需干预）

【用途】
一键完成：读取源 .ps1 -> 按原逻辑构造 C1/C2 字节流 -> 写出 C1.body / C2.body
-> 生成 C1-C2.sha256 清单 -> 内部断言 + 调用 sha256sum -c 校验 -> 打印完整核对清单。
重复运行结果完全一致（幂等），源文件只读、不被修改。

【依赖】
- Python 3.6+；仅标准库：hashlib, os, platform, shutil, subprocess, sys, pathlib
- 无第三方包，无需 pip install；不需要管理员权限；不调用 sc.exe；不执行源脚本
- 可选：PATH 中存在 sha256sum（Git Bash / WSL / Linux）时自动做真实 -c 校验；
  不存在时自动回退到内部 hashlib 校验，不影响整体 PASS

【所需输入】
- 唯一必需输入：原始 apply-s2c-failure-recovery.ps1（只读）
  查找顺序：argv[1] > 环境变量 S2C_SCRIPT_PATH > 本脚本同目录 > DEFAULT_PATH
- 可选环境变量 S2C_OUTPUT_DIR 指定产物输出目录（默认 = 源文件所在目录）
- 无交互、无提示、不带参数即可运行

【运行方式】
  python reproduce-c1-c2.py
  python reproduce-c1-c2.py "<源 .ps1 绝对路径>"
  S2C_OUTPUT_DIR=/tmp/out python reproduce-c1-c2.py

【保留的完整逻辑】
  C1 = 第 13 行起(含) 至第 317 行，删除 lstrip 后以 '#' 开头的整行（连同其 LF，不留空行）
  C2 = 第 14 行起(含) 至第 317 行，同样去注释
  头部第 1-12 行移除；UTF-8 无 BOM；按 LF 分行再 join；保留末尾单个 LF；
  不 trim、不合并空行、不统一缩进、不转换换行、不重新编码
  清单格式：小写 SHA-256 + 两个空格 + 相对文件名 + LF（sha256sum -c 兼容）
  内置预期值：A/B/C1/C2 的 SHA-256、字节数、行数；C1/C2 的 MD5/SHA-1/SHA-224/
  SHA-256/SHA-384/SHA-512 完整值；注释 1 行/62 字节；C1 前缀 32 字节
  交叉校验：C1[32:] == C2、head+body(B) == 原文件、BOM/CRLF/末尾 LF 检测

【预期输出】
  A/B/C1/C2 四个完整 SHA-256 且 MATCH=OK；FULL_CHECKLIST_MATCH=12/12
  C1.body / C2.body / C1-C2.sha256 写出，IDEMPOTENT_ON_RERUN=True（重复运行）
  INTERNAL_MANIFEST_VERIFY=PASS；sha256sum -c 输出 C1.body: OK / C2.body: OK
  OVERALL=PASS，退出码 0；任一不符 = FAIL/1；源文件缺失 = 2
"""

import hashlib
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

# ===================== CONFIG / 完整逻辑与预期值 =====================
SCRIPT_FILENAME = 'apply-s2c-failure-recovery.ps1'
DEFAULT_PATH = r'D:\workbuddy\2026-11-13-19-31-51\apply-s2c-failure-recovery.ps1'
C1_START_LINE = 13            # 1-based, inclusive
C2_START_LINE = 14            # 1-based, inclusive
ENCODING = 'utf-8'            # no BOM
COMMENT_PREFIX = '#'
FILE_C1 = 'C1.body'
FILE_C2 = 'C2.body'
MANIFEST = 'C1-C2.sha256'

EXPECTED_SHA256 = {
    'A':  ('B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5', 11140, 317),
    'B':  ('E632D2694F657528E9A07702CF09C2E73D34C5CE4B1681F67F345B47CF0FCD4B', 10683, 305),
    'C1': ('6FCAA2034CB4217653730E9B608C0D12B322D08E704FFB75638DA22A85C326A6', 10621, 304),
    'C2': ('D929086FC183220960533FC4B36E6AECD61B48A43EC410D71C77B01627CA2899', 10589, 303),
}
EXPECTED_OTHER = {
    'C1': {
        'md5':    '41488C01673AD7B6792C68A5062C0D1D',
        'sha1':   '3636DD1CE4E8D00E3D336594FE9B6DA5F0CF8A6D',
        'sha224': '00F7CF28A5B285BBD11EDF620CA1F19A1714B872889CC32EAFBCB91C',
        'sha384': '2F6567F2C935DAEFF8CA404C2841E03CCC13A024B7A4F5BB90F21E9C9A674ED8E735061319BC0FAA0884A3D84A937623',
        'sha512': '50B2CE54913C45769F1E55982F44E1CBE701D2071D802C7D7773A1CCF82327DE6A0B75F246085AA7E2F725CDA1FF011241CFA7D95B47F2155B4A837F153478B0',
    },
    'C2': {
        'md5':    '9B5C591BE8B7DC228DCA6D91C279DA9C',
        'sha1':   '096C84CFC2C5ECD7F28DFC22FFE9FBD0AC888EE4',
        'sha224': 'A3AE74EBB6F1A87B5B27AE2BAE5EE8D00D591763352FF0193BB11238',
        'sha384': 'CDC538598D16B28BB0E7362888F09CDDBF928D602C2988E7B1D31B1ECE94D69D541BDFAE484F877F573D66366EFDE836',
        'sha512': 'F51E0A6445D6B7ADB8AB27CD6751A903E3087C80C2F0099CEBDCAB9A65285D64D3ED7A7B27394A8B900C6A25FB68D39C3438E40088385008264C5560E93A35B4',
    },
}
EXPECTED_COMMENT_LINES = 1
EXPECTED_COMMENT_BYTES = 62
EXPECTED_C1_PREFIX_BYTES = 32
ALGS = ('md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512')
# ====================================================================


def digest(b, alg='sha256'):
    return hashlib.new(alg, b).hexdigest()


def resolve_source():
    if len(sys.argv) > 1:
        return Path(sys.argv[1])
    env = os.environ.get('S2C_SCRIPT_PATH')
    if env:
        return Path(env)
    local = Path(__file__).resolve().parent / SCRIPT_FILENAME
    if local.is_file():
        return local
    return Path(DEFAULT_PATH)


def resolve_output_dir(src):
    env = os.environ.get('S2C_OUTPUT_DIR')
    if env:
        p = Path(env)
        p.mkdir(parents=True, exist_ok=True)
        return p
    return src.parent


def build_body(lines, start_line, strip_comments):
    """Original C1/C2 logic: take from start_line (1-based, inclusive) to EOF,
    drop whole-line comments together with their LF, join with LF, encode UTF-8."""
    region = lines[start_line - 1:]
    if strip_comments:
        kept = [l for l in region if not l.lstrip().startswith(COMMENT_PREFIX)]
    else:
        kept = list(region)
    body = '\n'.join(kept).encode(ENCODING)
    return body, len(region) - len(kept)


def make_manifest(c1, c2):
    """sha256sum -c format: lowercase hex + TWO spaces + relative filename + LF."""
    return ('%s  %s\n%s  %s\n' % (
        digest(c1).lower(), FILE_C1,
        digest(c2).lower(), FILE_C2)).encode(ENCODING)


def internal_manifest_check(manifest_bytes, c1, c2):
    expected = {FILE_C1: digest(c1).lower(), FILE_C2: digest(c2).lower()}
    seen, ok = {}, True
    for line in manifest_bytes.decode(ENCODING).split('\n'):
        if not line.strip():
            continue
        parts = line.split('  ', 1)
        if len(parts) != 2:
            ok = False
            continue
        hv, fn = parts[0].strip(), parts[1].strip()
        if fn not in expected or hv != expected[fn]:
            ok = False
        seen[fn] = hv
    if set(seen) != set(expected):
        ok = False
    return ok


def external_sha256sum_check(out_dir):
    """Real `sha256sum -c` when available; None means gracefully skipped."""
    exe = shutil.which('sha256sum')
    if not exe:
        return None, 'sha256sum not in PATH -> internal verification used'
    try:
        r = subprocess.run([exe, '-c', MANIFEST], cwd=str(out_dir),
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           timeout=30)
        text = r.stdout.decode('utf-8', 'replace').strip()
        good = (r.returncode == 0
                and (FILE_C1 + ': OK') in text
                and (FILE_C2 + ': OK') in text)
        return good, text
    except Exception as exc:
        return None, 'sha256sum execution failed: %s' % exc


def main():
    src = resolve_source()
    out_dir = resolve_output_dir(src)
    print('=' * 74)
    print('G0 / S2-C  C1/C2 REPRODUCE + CHECKLIST VERIFY')
    print('=' * 74)
    print('Python    :', platform.python_version())
    print('Platform  :', platform.platform())
    print('Source    :', src)
    print('OutputDir :', out_dir)
    print('Config    : C1_START=%d C2_START=%d ENCODING=%s NEWLINE=LF COMMENT_PREFIX=%r'
          % (C1_START_LINE, C2_START_LINE, ENCODING, COMMENT_PREFIX))
    print('-' * 74)

    if not src.is_file():
        print('ERROR: source file not found:', src)
        print('HINT : pass path as argv[1], or set S2C_SCRIPT_PATH')
        return 2

    data = src.read_bytes()
    lines = data.decode(ENCODING).split('\n')

    # --- [1] source byte conditions ---
    warns = []
    if data.startswith(b'\xef\xbb\xbf'):
        warns.append('UTF-8 BOM present (expected none)')
    if b'\r\n' in data:
        warns.append('CRLF present (expected LF only)')
    if not data.endswith(b'\n'):
        warns.append('missing final LF')
    print('[1] SOURCE BYTES: BOM=%s CRLF=%s ENDS_LF=%s TOTAL=%d'
          % (data.startswith(b'\xef\xbb\xbf'), b'\r\n' in data,
             data.endswith(b'\n'), len(data)))

    # --- [2] build variants with the original logic ---
    body_b, _ = build_body(lines, C1_START_LINE, False)
    c1, removed_c1 = build_body(lines, C1_START_LINE, True)
    c2, removed_c2 = build_body(lines, C2_START_LINE, True)
    variants = [
        ('A',  data,   len(lines) - 1),
        ('B',  body_b, len(body_b.decode(ENCODING).splitlines())),
        ('C1', c1,     len(c1.decode(ENCODING).splitlines())),
        ('C2', c2,     len(c2.decode(ENCODING).splitlines())),
    ]

    ok = True
    print('[2] SHA-256 (uppercase, complete)')
    print('%-4s %-64s %7s %6s %6s' % ('ID', 'HASH', 'BYTES', 'LINES', 'MATCH'))
    for name, by, nl in variants:
        hh = digest(by).upper()
        exp_h, exp_b, exp_l = EXPECTED_SHA256[name]
        good = (hh == exp_h and len(by) == exp_b and nl == exp_l)
        ok = ok and good
        print('%-4s %-64s %7d %6d %6s'
              % (name, hh, len(by), nl, 'OK' if good else 'FAIL'))

    # --- [3] full checklist: all algorithms, all complete values ---
    matches = 0
    print('[3] FULL HASH CHECKLIST (complete values, uppercase)')
    for name, by in (('C1', c1), ('C2', c2)):
        for alg in ALGS:
            hh = digest(by, alg).upper()
            exp = (EXPECTED_SHA256[name][0] if alg == 'sha256'
                   else EXPECTED_OTHER[name][alg])
            good = (hh == exp)
            matches += 1 if good else 0
            ok = ok and good
            print('%-3s %-7s %s %s' % (name, alg, hh, 'OK' if good else 'FAIL'))
    print('FULL_CHECKLIST_MATCH = %d/%d' % (matches, len(ALGS) * 2))

    # --- [4] structure cross-checks (preserved from earlier reports) ---
    removed_bytes = sum(
        len((l + '\n').encode(ENCODING))
        for l in lines[C1_START_LINE - 1:]
        if l.lstrip().startswith(COMMENT_PREFIX)
    )
    prefix_ok = (c2 == c1[EXPECTED_C1_PREFIX_BYTES:])
    concat_ok = (data[:len(data) - len(body_b)] + body_b == data)
    comment_ok = (removed_c1 == EXPECTED_COMMENT_LINES
                  and removed_c2 == EXPECTED_COMMENT_LINES
                  and removed_bytes == EXPECTED_COMMENT_BYTES)
    print('[4] STRUCTURE')
    print('C1[32:] == C2              :', prefix_ok)
    print('head + body(B) == file    :', concat_ok)
    print('removed comment lines     : %d (expected %d)' % (removed_c1, EXPECTED_COMMENT_LINES))
    print('removed comment bytes     : %d (expected %d)' % (removed_bytes, EXPECTED_COMMENT_BYTES))
    print('removed comment line      : %r' % next(
        l for l in lines[C1_START_LINE - 1:]
        if l.lstrip().startswith(COMMENT_PREFIX)))
    ok = ok and prefix_ok and concat_ok and comment_ok and not warns

    # --- [5] write files, prove idempotency ---
    manifest = make_manifest(c1, c2)
    targets = [out_dir / FILE_C1, out_dir / FILE_C2, out_dir / MANIFEST]
    payloads = [c1, c2, manifest]
    before = [p.read_bytes() if p.is_file() else None for p in targets]
    for p, b in zip(targets, payloads):
        p.write_bytes(b)
    after = [p.read_bytes() for p in targets]
    first_run = all(x is None for x in before)
    idempotent = all(before[i] is None or before[i] == after[i]
                     for i in range(len(targets)))
    print('[5] FILES WRITTEN')
    for p, b in zip(targets, payloads):
        print('%-14s %6d bytes  sha256=%s' % (p.name, len(b), digest(b).upper()))
    print('FIRST_RUN                  :', first_run)
    print('IDEMPOTENT_ON_RERUN        :', idempotent)
    ok = ok and idempotent

    # --- [6] manifest + verification ---
    print('[6] MANIFEST (sha256sum -c format)')
    for line in manifest.decode(ENCODING).splitlines():
        print(line)
    int_ok = internal_manifest_check(manifest, c1, c2)
    print('INTERNAL_MANIFEST_VERIFY   :', 'PASS' if int_ok else 'FAIL')
    ok = ok and int_ok

    ext_ok, ext_text = external_sha256sum_check(out_dir)
    if ext_ok is None:
        print('EXTERNAL_SHA256SUM_C       : SKIPPED (%s)' % ext_text)
    else:
        print('EXTERNAL_SHA256SUM_C       : %s' % ('PASS' if ext_ok else 'FAIL'))
        for line in ext_text.splitlines():
            print('  ' + line)
        ok = ok and ext_ok

    for w in warns:
        print('WARNING:', w)
    print('-' * 74)
    print('OVERALL =', 'PASS' if ok else 'FAIL')
    print('Source .ps1 was read only; C1/C2/manifest were regenerated.')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
