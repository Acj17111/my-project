#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
G0 / S2-C  C1 哈希复现脚本（自包含，仅标准库）

【用途】
从原始 apply-s2c-failure-recovery.ps1 复现附件 C 主口径 C1 的 SHA-256，
并同时给出 A（整文件）、B（正文）、C2（不含第 13 行）三个对照值。

【依赖】
- Python 3.6+；仅标准库：hashlib, os, platform, re, sys, pathlib
- 无第三方包，无需 pip install；只读源文件，不写/不删/不改任何文件
- 不需要管理员权限，不需要 Windows PowerShell，不调用 sc.exe

【运行环境】
- Windows / macOS / Linux 均可；Windows 中文控制台亦可（运行输出全为 ASCII）
- 源文件必须是原始字节：UTF-8 无 BOM、LF 换行、末尾有 LF。
  若从邮件/附件另存导致写入 BOM 或 CRLF，哈希会变化，脚本会检测并告警。

【运行方式】
  python verify-c1-sha256.py
  python verify-c1-sha256.py "<源文件绝对路径>"
  python verify-c1-sha256.py "<源文件绝对路径>" "<附件C的.md路径>"   # 可选：核对附件正文转录
  Windows: set S2C_SCRIPT_PATH=<源文件路径>
  Unix   : export S2C_SCRIPT_PATH=<源文件路径>

  查找顺序：argv[1] > 环境变量 S2C_SCRIPT_PATH > 本脚本同目录 > DEFAULT_PATH

【关键参数】（见下方 CONFIG 区）
  BODY_START_LINE = 13   1-based 且含第 13 行；改为 14 即得到 C2
  ENCODING        = 'utf-8'（无 BOM）
  NEWLINE         = '\n'（LF）
  COMMENT_PREFIX  = '#'；判定：line.lstrip().startswith('#') 的整行删除，
                    连同该行 LF 一并移除，不留占位空行
  块注释/行尾注释/字符串内 # ：本文件均为 0 处，故无需处理

【预期结果】（源文件未改动时）
  A  整文件          B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5  11140 字节 / 317 行
  B  正文            E632D2694F657528E9A07702CF09C2E73D34C5CE4B1681F67F345B47CF0FCD4B  10683 字节 / 305 行
  C1 去注释(主口径)  6FCAA2034CB4217653730E9B608C0D12B322D08E704FFB75638DA22A85C326A6  10621 字节 / 304 行
  C2 不含第13行      D929086FC183220960533FC4B36E6AECD61B48A43EC410D71C77B01627CA2899  10589 字节 / 303 行
  移除注释：1 行 / 62 字节（原第 147 行）
  OVERALL=PASS，退出码 0；任一不符 OVERALL=FAIL，退出码 1；找不到源文件退出码 2
"""

import hashlib
import os
import platform
import re
import sys
from pathlib import Path

# ============================ CONFIG ============================
SCRIPT_FILENAME = 'apply-s2c-failure-recovery.ps1'
DEFAULT_PATH = r'D:\workbuddy\2026-11-13-19-31-51\apply-s2c-failure-recovery.ps1'
BODY_START_LINE = 13          # 1-based, inclusive; use 14 to reproduce C2
ENCODING = 'utf-8'            # no BOM
COMMENT_PREFIX = '#'
EXPECTED = {
    'A':  ('B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5', 11140, 317),
    'B':  ('E632D2694F657528E9A07702CF09C2E73D34C5CE4B1681F67F345B47CF0FCD4B', 10683, 305),
    'C1': ('6FCAA2034CB4217653730E9B608C0D12B322D08E704FFB75638DA22A85C326A6', 10621, 304),
    'C2': ('D929086FC183220960533FC4B36E6AECD61B48A43EC410D71C77B01627CA2899', 10589, 303),
}
EXPECTED_COMMENT_LINES = 1
EXPECTED_COMMENT_BYTES = 62
# ===============================================================


def h(b):
    return hashlib.sha256(b).hexdigest().upper()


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


def build(lines, start_idx, strip_comments):
    """Return (body_bytes, kept_lines, removed_line_count)."""
    region = lines[start_idx:]
    if strip_comments:
        kept = [l for l in region if not l.lstrip().startswith(COMMENT_PREFIX)]
    else:
        kept = list(region)
    return '\n'.join(kept).encode(ENCODING), kept, len(region) - len(kept)


def main():
    src = resolve_source()
    print('=' * 74)
    print('G0 / S2-C  C1 SHA-256 REPRODUCTION')
    print('=' * 74)
    print('Python   :', platform.python_version())
    print('Platform :', platform.platform())
    print('Source   :', src)
    print('Config   : BODY_START_LINE=%d ENCODING=%s NEWLINE=LF COMMENT_PREFIX=%r'
          % (BODY_START_LINE, ENCODING, COMMENT_PREFIX))
    print('-' * 74)

    if not src.is_file():
        print('ERROR: source file not found:', src)
        print('HINT : pass path as argv[1], or set S2C_SCRIPT_PATH')
        return 2

    data = src.read_bytes()
    text = data.decode(ENCODING)          # keep a BOM as U+FEFF if present; never strip
    lines = text.split('\n')

    warns = []
    if data.startswith(b'\xef\xbb\xbf'):
        warns.append('UTF-8 BOM present (expected: none)')
    if b'\r\n' in data:
        warns.append('CRLF present (expected: LF only)')
    if not data.endswith(b'\n'):
        warns.append('missing final LF')

    body_b, _, _ = build(lines, BODY_START_LINE - 1, False)
    body_c1, kept_c1, removed_lines = build(lines, BODY_START_LINE - 1, True)
    body_c2, _, _ = build(lines, BODY_START_LINE, True)

    results = [
        ('A',  'whole file',                      data,    len(text.splitlines())),
        ('B',  'body lines 13-317',              body_b,  len(body_b.decode(ENCODING).splitlines())),
        ('C1', 'body 13-317, no comments (MAIN)', body_c1, len(body_c1.decode(ENCODING).splitlines())),
        ('C2', 'lines 14-317, no comments',     body_c2, len(body_c2.decode(ENCODING).splitlines())),
    ]

    ok = True
    print('%-4s %-38s %-64s %7s %6s %6s'
          % ('ID', 'DESCRIPTION', 'SHA-256', 'BYTES', 'LINES', 'MATCH'))
    for name, desc, by, nl in results:
        hh = h(by)
        exp_h, exp_b, exp_l = EXPECTED[name]
        good = (hh == exp_h and len(by) == exp_b and nl == exp_l)
        ok = ok and good
        print('%-4s %-38s %-64s %7d %6d %6s'
              % (name, desc, hh, len(by), nl, 'OK' if good else 'FAIL'))
    print('-' * 74)

    removed_bytes = sum(
        len((l + '\n').encode(ENCODING))
        for l in lines[BODY_START_LINE - 1:]
        if l.lstrip().startswith(COMMENT_PREFIX)
    )
    print('Removed comment lines  : %d (expected %d)' % (removed_lines, EXPECTED_COMMENT_LINES))
    print('Removed comment bytes  : %d (expected %d)' % (removed_bytes, EXPECTED_COMMENT_BYTES))
    print('head + body(B) == file : %s' % (data[:len(data) - len(body_b)] + body_b == data))
    print('C2 == C1 minus line 13 : %s'
          % (body_c2 == body_c1[len(lines[BODY_START_LINE - 1]) + 1:]))
    print('First C1 line          : %r' % body_c1.decode(ENCODING).splitlines()[0])
    print('Removed comment line   : %r' % next(
        l for l in lines[BODY_START_LINE - 1:]
        if l.lstrip().startswith(COMMENT_PREFIX)))

    if len(sys.argv) > 2:
        att = Path(sys.argv[2])
        raw_att = att.read_bytes().decode(ENCODING)
        m = re.search(r'## 7\..*?\n```text\n(.*?)\n```', raw_att, re.S)
        if m:
            extracted = (m.group(1) + '\n').encode(ENCODING)
            eq = (extracted == body_c1)
            print('Attachment C body == C1 : %s' % eq)
            ok = ok and eq
        else:
            print('Attachment C body       : section 7 code block not found')
            ok = False

    for w in warns:
        print('WARNING:', w)
    if warns:
        print('NOTE: source bytes differ from archived original; hashes cannot match.')

    print('-' * 74)
    print('OVERALL =', 'PASS' if (ok and not warns) else 'FAIL')
    print('Source file was read only; nothing was modified.')
    return 0 if (ok and not warns) else 1


if __name__ == '__main__':
    sys.exit(main())
