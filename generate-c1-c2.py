#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
G0 / S2-C  C1/C2 GENERATOR
Generate the two C1/C2 data files and their sha256sum checklist directly
from an existing .ps1 source file.

--------------------------------------------------------------------------
1. INPUT
--------------------------------------------------------------------------
  Required : path to the source .ps1 (READ ONLY, never executed).
  Lookup order:
      1) positional argument  SOURCE
      2) environment variable S2C_SCRIPT_PATH
      3) <this script's dir>/apply-s2c-failure-recovery.ps1
      4) DEFAULT_PATH (project default, see CONFIG)
  Optional environment variables:
      S2C_OUTPUT_DIR, S2C_LOG_FILE, S2C_LOG_LEVEL

--------------------------------------------------------------------------
2. OUTPUT  (default: same directory as the source .ps1)
--------------------------------------------------------------------------
  C1.body              UTF-8 bytes of body lines [body_start .. EOF], whole-line
                       comments removed (body_start is DERIVED, normally line 13)
  C2.body              same, but starting at [body_start+1 .. EOF] (normally 14)
  C1-C2.sha256         sha256sum -c manifest:
                           <sha256(file).lower()><TWO SPACES><relative name><LF>
  generate-c1-c2.log   run log (UTF-8, append by default)

  Names may be prefixed with --name-prefix; the manifest file names are kept
  in sync with the emitted file names. Output directory can be changed with
  --output-dir / S2C_OUTPUT_DIR. Log path with --log-file / S2C_LOG_FILE.

--------------------------------------------------------------------------
3. GENERATION RULES / MAPPING
--------------------------------------------------------------------------
  R1  Read raw bytes. Require UTF-8 (no BOM), LF only, trailing LF present.
      Any violation -> GenError(3), NO files are written.
  R2  Split on LF. Scan from line 1 for the first line whose strip() == ')'
      -> that is the closing line of the param declaration block.
  R3  Skip all consecutive blank lines after it -> body_start (1-based).
      (The trailing empty element produced by the final LF is NOT skipped.)
  R4  C1 = '\n'.join( lines[body_start-1:] with whole-line comments dropped )
      C2 = '\n'.join( lines[body_start:]   with whole-line comments dropped )
      Whole-line comment = line whose lstrip() starts with '#'. The line AND
      its LF are removed entirely (no placeholder blank line).
      No trimming, no blank-line merging, no indent normalization, no newline
      conversion, no re-encoding, no semantic reordering. Final LF preserved.
  R5  Manifest mapping: each emitted file -> one line
          sha256_lowercase + '  ' + relative_filename + '\n'
      so `sha256sum -c C1-C2.sha256` works from the output directory.
  R6  Self checks before writing:
        - C1 minus its first line must equal C2 byte-for-byte
        - head + body(with comments) == original file bytes
        - manifest re-parses and its hashes equal the generated payloads
        - if the source is the known archived script (whole-file SHA-256
          matches KNOWN_WHOLE), also assert the archived A/B/C1/C2 hashes,
          sizes, line counts and the six-algorithm checklist. For any other
          source this regression guard is skipped -> the generator stays generic.

--------------------------------------------------------------------------
4. ERROR HANDLING
--------------------------------------------------------------------------
  Stages: INIT / RESOLVE / LOAD / DETECT / BUILD / VERIFY / MANIFEST /
          WRITE / EXTERNAL / FINAL. Each failure raises GenError(code, stage, msg).
  Writes are ATOMIC: payloads are computed and verified fully in memory, then
  each file is written to a sibling .tmp, fsync-ed, and os.replace()-d. Only
  after all three succeed are they read back and compared. On any IO failure
  the already-committed files are rolled back (restore previous bytes, or
  delete newly created ones) and all .tmp files are removed -> no half state.
  Exit codes:
      0  OK
      2  INPUT    : missing / not-a-file / unreadable source, bad CLI args
      3  BYTES    : BOM / CRLF / missing final LF / decode failure
      4  STRUCT   : param closing line not found / body_start out of range /
                    structural self-check failure
      5  WRITE    : directory creation, atomic write, readback or IO failure
      6  VERIFY   : regression guard or `sha256sum -c` failure
      7  UNEXPECTED : uncaught exception (full traceback goes to DEBUG log)

--------------------------------------------------------------------------
5. LOGGING
--------------------------------------------------------------------------
  Console + log file. One line per event:
      YYYY-MM-DDTHH:MM:SS+0800 | LEVEL | STAGE    | message
  Levels: DEBUG / INFO / WARN / ERROR (default INFO; --log-level or
  S2C_LOG_LEVEL). Default file is <output_dir>/generate-c1-c2.log in append
  mode (--log-mode overwrite to truncate). If the log file cannot be opened,
  the generator degrades to console-only with a WARN and continues.
  Unexpected exceptions log a single-line traceback at DEBUG; the console
  only shows a concise error plus the exit code.

--------------------------------------------------------------------------
6. SAFETY BOUNDARY
--------------------------------------------------------------------------
  Reads the .ps1 only. Does NOT execute it, does NOT call sc.exe, does NOT
  change service configuration or security policy, does NOT touch attachment
  documents A-E. Only the 3 output artifacts are (re)written.

--------------------------------------------------------------------------
7. USAGE
--------------------------------------------------------------------------
  python generate-c1-c2.py
  python generate-c1-c2.py "D:\path\apply-s2c-failure-recovery.ps1"
  python generate-c1-c2.py --output-dir D:\out --log-level DEBUG
  python generate-c1-c2.py --name-prefix G0-S2C_ --dry-run
  python generate-c1-c2.py --log-mode overwrite --no-external-check

  Python 3.6+, standard library only. PATH may optionally contain sha256sum.
--------------------------------------------------------------------------
"""

import argparse
import datetime
import hashlib
import os
import platform
import shutil
import subprocess
import sys
import time
import traceback
from pathlib import Path

# ============================== CONFIG ====================================
DEFAULT_SOURCE_NAME = 'apply-s2c-failure-recovery.ps1'
DEFAULT_PATH = r'D:\workbuddy\2026-11-13-19-31-51\apply-s2c-failure-recovery.ps1'

NAME_C1 = 'C1.body'
NAME_C2 = 'C2.body'
NAME_MANIFEST = 'C1-C2.sha256'
NAME_LOG = 'generate-c1-c2.log'

ENCODING = 'utf-8'
COMMENT_PREFIX = '#'

EXIT = {
    'OK': 0, 'INPUT': 2, 'BYTES': 3, 'STRUCT': 4,
    'WRITE': 5, 'VERIFY': 6, 'UNEXPECTED': 7,
}

# Regression guard: only applied when the source IS this exact archived file.
KNOWN_WHOLE = 'B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5'
KNOWN_SHA256 = {
    'A':  ('B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5', 11140, 317),
    'B':  ('E632D2694F657528E9A07702CF09C2E73D34C5CE4B1681F67F345B47CF0FCD4B', 10683, 305),
    'C1': ('6FCAA2034CB4217653730E9B608C0D12B322D08E704FFB75638DA22A85C326A6', 10621, 304),
    'C2': ('D929086FC183220960533FC4B36E6AECD61B48A43EC410D71C77B01627CA2899', 10589, 303),
}
KNOWN_OTHER = {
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
KNOWN_META = {
    'body_start_line': 13,
    'comment_lines': 1,
    'comment_bytes': 62,
    'prefix_bytes': 32,
}
ALGS = ('md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512')
# ========================================================================


class GenError(Exception):
    """Stage-tagged failure carrying a defined process exit code."""

    def __init__(self, code, stage, message, detail=None):
        super(GenError, self).__init__(message)
        self.code = code
        self.stage = stage
        self.message = message
        self.detail = detail


class Logger(object):
    LEVEL_NUM = {'DEBUG': 10, 'INFO': 20, 'WARN': 30, 'ERROR': 40}
    LEVEL_NAME = {10: 'DEBUG', 20: 'INFO', 30: 'WARN', 40: 'ERROR'}

    def __init__(self, path, level_name, mode):
        self.path = Path(path) if path else None
        self.threshold = self.LEVEL_NUM.get(str(level_name).upper(), 20)
        self.mode = mode
        self.fh = None
        self.degraded = False

    def open(self):
        if not self.path:
            self.degraded = True
            return
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            flag = 'w' if self.mode == 'overwrite' else 'a'
            self.fh = open(str(self.path), flag, encoding=ENCODING, newline='\n')
        except OSError as exc:
            self.degraded = True
            self.fh = None
            print('WARN | LOGGER | log file unavailable (%s) -> console only' % exc)

    def log(self, level, stage, msg):
        if level < self.threshold:
            return
        ts = datetime.datetime.now().strftime('%Y-%m-%dT%H:%M:%S') + time.strftime('%z')
        line = '%s | %-5s | %-8s | %s' % (ts, self.LEVEL_NAME[level], stage, msg)
        try:
            print(line)
        except UnicodeEncodeError:
            print(line.encode('ascii', 'replace').decode('ascii'))
        if self.fh:
            try:
                self.fh.write(line + '\n')
                self.fh.flush()
            except OSError:
                pass

    def debug(self, stage, msg):
        self.log(10, stage, msg)

    def info(self, stage, msg):
        self.log(20, stage, msg)

    def warn(self, stage, msg):
        self.log(30, stage, msg)

    def error(self, stage, msg):
        self.log(40, stage, msg)

    def close(self):
        if self.fh:
            try:
                self.fh.close()
            except OSError:
                pass
            self.fh = None


def digest(data, alg='sha256'):
    return hashlib.new(alg, data).hexdigest()


# --------------------------- stage helpers -------------------------------

def resolve_source(arg, log):
    if arg:
        p = Path(arg)
        origin = 'argv[1]'
    elif os.environ.get('S2C_SCRIPT_PATH'):
        p = Path(os.environ['S2C_SCRIPT_PATH'])
        origin = 'S2C_SCRIPT_PATH'
    else:
        local = Path(__file__).resolve().parent / DEFAULT_SOURCE_NAME
        if local.is_file():
            p, origin = local, 'script_dir'
        else:
            p, origin = Path(DEFAULT_PATH), 'DEFAULT_PATH'
    log.info('RESOLVE', 'source_lookup=%s path=%s' % (origin, p))
    if not p.exists():
        raise GenError(EXIT['INPUT'], 'RESOLVE',
                       'source file not found: %s' % p,
                       'pass a path as argv[1] or set S2C_SCRIPT_PATH')
    if not p.is_file():
        raise GenError(EXIT['INPUT'], 'RESOLVE', 'source is not a regular file: %s' % p)
    if not os.access(str(p), os.R_OK):
        raise GenError(EXIT['INPUT'], 'RESOLVE', 'source is not readable: %s' % p)
    return p.resolve()


def resolve_output_dir(arg, src):
    d = arg or os.environ.get('S2C_OUTPUT_DIR')
    return Path(d) if d else src.parent


def load_source(src, log):
    try:
        data = src.read_bytes()
    except OSError as exc:
        raise GenError(EXIT['INPUT'], 'LOAD', 'cannot read source: %s' % exc,
                       traceback.format_exc())
    problems = []
    if data.startswith(b'\xef\xbb\xbf'):
        problems.append('UTF-8 BOM present')
    if b'\r\n' in data:
        problems.append('CRLF line endings present')
    if not data.endswith(b'\n'):
        problems.append('missing final LF')
    try:
        text = data.decode(ENCODING)
    except UnicodeDecodeError as exc:
        raise GenError(EXIT['BYTES'], 'LOAD', 'source is not valid UTF-8: %s' % exc,
                       traceback.format_exc())
    log.info('LOAD', 'bytes=%d BOM=%s CRLF=%s ENDS_LF=%s ENCODING=%s' % (
        len(data), data.startswith(b'\xef\xbb\xbf'), b'\r\n' in data,
        data.endswith(b'\n'), ENCODING))
    if problems:
        raise GenError(EXIT['BYTES'], 'LOAD',
                       'source byte conditions violated: ' + '; '.join(problems),
                       'hashes are only reproducible on UTF-8 no BOM / LF / trailing LF')
    return data, text


def detect_body_start(lines, log):
    close = None
    for i, line in enumerate(lines):
        if line.strip() == ')':
            close = i
            break
    if close is None:
        raise GenError(EXIT['STRUCT'], 'DETECT',
                       "cannot find param closing line (strip() == ')')",
                       'unsupported .ps1 layout; the header rules do not apply')
    # The final empty element comes from the trailing LF and must NOT be
    # consumed as a separator blank line.
    has_tail_empty = len(lines) > 0 and lines[-1] == ''
    limit = len(lines) - 1 if has_tail_empty else len(lines)
    start = close + 1
    skipped = 0
    while start < limit and lines[start].strip() == '':
        start += 1
        skipped += 1
    if start >= limit:
        raise GenError(EXIT['STRUCT'], 'DETECT',
                       'no body content after header (start=%d, limit=%d)' % (start, limit))
    log.info('DETECT',
             'param_close_line=%d skipped_blank_lines=%d body_start_line=%d '
             'tail_empty_element=%s' % (close + 1, skipped, start + 1, has_tail_empty))
    log.debug('DETECT', 'body_first_line=%r' % lines[start])
    return start


def build(lines, start_idx, strip_comments):
    region = lines[start_idx:]
    if strip_comments:
        kept = [l for l in region if not l.lstrip().startswith(COMMENT_PREFIX)]
    else:
        kept = list(region)
    body = '\n'.join(kept).encode(ENCODING)
    return body, len(region) - len(kept), kept


def comment_bytes(lines, start_idx):
    return sum(len((l + '\n').encode(ENCODING))
               for l in lines[start_idx:]
               if l.lstrip().startswith(COMMENT_PREFIX))


def structural_checks(data, lines, start_idx, body_b, c1, c2, log):
    first_line_len = len((lines[start_idx] + '\n').encode(ENCODING))
    prefix_ok = (c1[first_line_len:] == c2)
    concat_ok = (data[:len(data) - len(body_b)] + body_b == data)
    log.info('VERIFY', 'first_line_bytes=%d C1[first_line_bytes:]==C2 -> %s'
             % (first_line_len, prefix_ok))
    log.info('VERIFY', 'head+body(with comments)==file -> %s' % concat_ok)
    if not prefix_ok:
        raise GenError(EXIT['STRUCT'], 'VERIFY',
                       'C2 is not the exact suffix of C1 after its first line')
    if not concat_ok:
        raise GenError(EXIT['STRUCT'], 'VERIFY',
                       'header + body reconstruction does not equal original bytes')
    return first_line_len


def regression_guard(data, lines, start_idx, body_b, c1, c2,
                     removed_lines, removed_bytes, first_line_len, log):
    if digest(data).upper() != KNOWN_WHOLE:
        log.info('VERIFY', 'unknown source -> regression guard SKIPPED (generic generation)')
        return
    log.info('VERIFY', 'known archived source -> regression guard ENABLED')
    variants = [
        ('A', data),
        ('B', body_b),
        ('C1', c1),
        ('C2', c2),
    ]
    for name, by in variants:
        exp_h, exp_b, exp_l = KNOWN_SHA256[name]
        got_h = digest(by).upper()
        got_l = len(by.decode(ENCODING).splitlines())
        if got_h != exp_h or len(by) != exp_b or got_l != exp_l:
            raise GenError(EXIT['VERIFY'], 'VERIFY',
                           '%s mismatch: sha=%s bytes=%d lines=%d (expected %s/%d/%d)'
                           % (name, got_h, len(by), got_l, exp_h, exp_b, exp_l))
        log.debug('VERIFY', '%s sha256=%s bytes=%d lines=%d OK' % (name, got_h, len(by), got_l))
    for name, by in (('C1', c1), ('C2', c2)):
        for alg in ALGS:
            exp = (KNOWN_SHA256[name][0] if alg == 'sha256'
                   else KNOWN_OTHER[name][alg])
            got = digest(by, alg).upper()
            if got != exp:
                raise GenError(EXIT['VERIFY'], 'VERIFY',
                               '%s %s mismatch: %s' % (name, alg, got))
    meta = {
        'body_start_line': start_idx + 1,
        'comment_lines': removed_lines,
        'comment_bytes': removed_bytes,
        'prefix_bytes': first_line_len,
    }
    for key, exp in KNOWN_META.items():
        if meta[key] != exp:
            raise GenError(EXIT['VERIFY'], 'VERIFY',
                           'meta %s=%s expected %s' % (key, meta[key], exp))
    log.info('VERIFY', 'regression guard PASS (A/B/C1/C2, 12 algorithm values, meta)')


def make_manifest(c1, c2, name_c1, name_c2):
    return ('%s  %s\n%s  %s\n' % (
        digest(c1).lower(), name_c1,
        digest(c2).lower(), name_c2)).encode(ENCODING)


def check_manifest(manifest, c1, c2, name_c1, name_c2):
    expected = {name_c1: digest(c1).lower(), name_c2: digest(c2).lower()}
    seen = {}
    for line in manifest.decode(ENCODING).split('\n'):
        if not line.strip():
            continue
        parts = line.split('  ', 1)
        if len(parts) != 2:
            return False, 'malformed manifest line: %r' % line
        seen[parts[1].strip()] = parts[0].strip()
    if seen != expected:
        return False, 'manifest mapping mismatch: %s' % seen
    return True, '2/2 entries match payload hashes'


def atomic_write_all(out_dir, targets, payloads, log):
    """Write all three artifacts atomically; roll back on any failure."""
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise GenError(EXIT['WRITE'], 'WRITE',
                       'cannot create output dir %s: %s' % (out_dir, exc),
                       traceback.format_exc())
    saved = []
    for p in targets:
        try:
            saved.append((p, p.read_bytes() if p.is_file() else None))
        except OSError as exc:
            raise GenError(EXIT['WRITE'], 'WRITE',
                           'cannot snapshot %s: %s' % (p.name, exc))
    committed = []
    tmp_pending = []
    try:
        for p, by in zip(targets, payloads):
            tmp = p.with_name(p.name + '.tmp')
            tmp_pending.append(tmp)
            with open(str(tmp), 'wb') as f:
                f.write(by)
                f.flush()
                os.fsync(f.fileno())
            os.replace(str(tmp), str(p))
            tmp_pending.remove(tmp)
            committed.append(p)
        for p, by in zip(targets, payloads):
            if p.read_bytes() != by:
                raise OSError('readback mismatch after replace: %s' % p.name)
    except OSError as exc:
        old_map = dict(saved)
        for p in committed:
            try:
                old = old_map.get(p)
                if old is None:
                    if p.exists():
                        p.unlink()
                else:
                    p.write_bytes(old)
            except OSError as e2:
                log.warn('WRITE', 'rollback failed for %s: %s' % (p.name, e2))
        for t in tmp_pending:
            try:
                if t.exists():
                    t.unlink()
            except OSError:
                pass
        raise GenError(EXIT['WRITE'], 'WRITE',
                       'atomic write failed (rolled back): %s' % exc,
                       traceback.format_exc())
    idempotent = all(old is None or old == by
                     for (_, old), by in zip(saved, payloads))
    first_run = all(old is None for _, old in saved)
    for p, by, (_, old) in zip(targets, payloads, saved):
        log.info('WRITE', '%s bytes=%d sha256=%s old=%s' % (
            p.name, len(by), digest(by).upper(),
            'none' if old is None else ('same' if old == by else 'replaced')))
    log.info('WRITE', 'FIRST_RUN=%s IDEMPOTENT_ON_RERUN=%s' % (first_run, idempotent))
    return first_run, idempotent


def external_check(out_dir, manifest_name, names, enabled, log):
    if not enabled:
        log.info('EXTERNAL', 'skipped by --no-external-check')
        return
    exe = shutil.which('sha256sum')
    if not exe:
        log.info('EXTERNAL', 'sha256sum not in PATH -> internal manifest check only')
        return
    try:
        r = subprocess.run([exe, '-c', manifest_name], cwd=str(out_dir),
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           timeout=30)
        text = r.stdout.decode('utf-8', 'replace').strip()
    except Exception as exc:
        raise GenError(EXIT['VERIFY'], 'EXTERNAL',
                       'sha256sum execution failed: %s' % exc,
                       traceback.format_exc())
    ok = (r.returncode == 0 and all(n + ': OK' in text for n in names))
    flat = text.replace('\n', ' | ')
    if not ok:
        raise GenError(EXIT['VERIFY'], 'EXTERNAL',
                       'sha256sum -c failed (rc=%d): %s' % (r.returncode, flat))
    log.info('EXTERNAL', 'sha256sum -c PASS: %s' % flat)


# ------------------------------- main ------------------------------------

def parse_args(argv):
    ap = argparse.ArgumentParser(
        description='Generate C1/C2 data files and a sha256sum checklist from a .ps1 file.')
    ap.add_argument('source', nargs='?', default=None,
                    help='path to source .ps1 (read only). Default: auto lookup.')
    ap.add_argument('--output-dir', default=None,
                    help='directory for artifacts (default: source directory).')
    ap.add_argument('--name-prefix', default='',
                    help='prefix added to the three artifact file names.')
    ap.add_argument('--log-file', default=None,
                    help='log path (default: <output-dir>/generate-c1-c2.log).')
    ap.add_argument('--log-level', default=None,
                    choices=['DEBUG', 'INFO', 'WARN', 'ERROR'],
                    help='log verbosity (default: S2C_LOG_LEVEL or INFO).')
    ap.add_argument('--log-mode', default='append', choices=['append', 'overwrite'],
                    help='log append or truncate (default: append).')
    ap.add_argument('--no-known-check', action='store_true',
                    help='disable the known-source regression guard.')
    ap.add_argument('--no-external-check', action='store_true',
                    help='skip the optional sha256sum -c verification.')
    ap.add_argument('--dry-run', action='store_true',
                    help='compute and verify everything but write no artifacts.')
    return ap.parse_args(argv)


def run(args, log):
    log.info('INIT', 'BEGIN python=%s platform=%s' % (
        platform.python_version(), platform.platform()))
    log.info('INIT', 'args: source=%r output_dir=%r prefix=%r dry_run=%s '
             'known_check=%s external_check=%s log_mode=%s' % (
                 args.source, args.output_dir, args.name_prefix, args.dry_run,
                 not args.no_known_check, not args.no_external_check, args.log_mode))

    # RESOLVE
    src = resolve_source(args.source, log)
    out_dir = resolve_output_dir(args.output_dir, src)

    prefix = args.name_prefix
    name_c1 = prefix + NAME_C1
    name_c2 = prefix + NAME_C2
    name_manifest = prefix + NAME_MANIFEST
    targets = [out_dir / name_c1, out_dir / name_c2, out_dir / name_manifest]
    log.info('RESOLVE', 'output_dir=%s' % out_dir)
    log.info('RESOLVE', 'outputs: %s | %s | %s' % (name_c1, name_c2, name_manifest))

    # LOAD
    data, text = load_source(src, log)
    lines = text.split('\n')

    # DETECT
    start_idx = detect_body_start(lines, log)

    # BUILD
    body_b, _, _ = build(lines, start_idx, False)
    c1, removed_c1, _ = build(lines, start_idx, True)
    c2, removed_c2, _ = build(lines, start_idx + 1, True)
    removed_bytes = comment_bytes(lines, start_idx)
    log.info('BUILD', 'body_start_line=%d total_lines=%d '
             'body_b=%dB C1=%dB C2=%dB' % (
                 start_idx + 1, len(lines) - 1,
                 len(body_b), len(c1), len(c2)))
    log.info('BUILD', 'removed_comment_lines C1=%d C2=%d removed_bytes=%d'
             % (removed_c1, removed_c2, removed_bytes))
    for name, by in (('A', data), ('B', body_b), ('C1', c1), ('C2', c2)):
        log.info('BUILD', '%s sha256=%s bytes=%d lines=%d' % (
            name, digest(by).upper(), len(by),
            len(by.decode(ENCODING).splitlines())))

    # VERIFY (structure + optional regression guard)
    first_line_len = structural_checks(
        data, lines, start_idx, body_b, c1, c2, log)
    if not args.no_known_check:
        regression_guard(data, lines, start_idx, body_b, c1, c2,
                         removed_c1, removed_bytes, first_line_len, log)
    else:
        log.info('VERIFY', 'regression guard disabled by --no-known-check')

    # MANIFEST
    manifest = make_manifest(c1, c2, name_c1, name_c2)
    mf_ok, mf_msg = check_manifest(manifest, c1, c2, name_c1, name_c2)
    log.info('MANIFEST', 'format: <sha256_lower><2 spaces><relative name><LF>')
    for line in manifest.decode(ENCODING).splitlines():
        log.info('MANIFEST', line)
    log.info('MANIFEST', 'internal_check=%s (%s)' % (mf_ok, mf_msg))
    if not mf_ok:
        raise GenError(EXIT['STRUCT'], 'MANIFEST', mf_msg)

    payloads = [c1, c2, manifest]

    # WRITE (or dry-run)
    if args.dry_run:
        log.warn('WRITE', 'DRY_RUN=True -> no artifact files written (run log is still written)')
        for p, by in zip(targets, payloads):
            log.info('WRITE', 'would write %s (%d bytes, sha256=%s)' % (
                p.name, len(by), digest(by).upper()))
    else:
        atomic_write_all(out_dir, targets, payloads, log)
        external_check(out_dir, name_manifest, [name_c1, name_c2],
                       not args.no_external_check, log)

    log.info('FINAL', 'OVERALL=PASS DRY_RUN=%s EXIT_CODE=0' % args.dry_run)
    log.info('FINAL', 'END (source .ps1 read only, never executed)')


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    args = parse_args(argv)
    level = args.log_level or os.environ.get('S2C_LOG_LEVEL') or 'INFO'
    out_hint = (args.output_dir or os.environ.get('S2C_OUTPUT_DIR'))
    if args.log_file:
        log_path = Path(args.log_file)
    else:
        base = Path(out_hint) if out_hint else (
            Path(args.source) if args.source
            else Path(__file__).resolve().parent)
        base = base if base.is_dir() or not base.suffix else base.parent
        log_path = base / NAME_LOG
    log = Logger(log_path, level, args.log_mode)
    try:
        log.open()
        if log.degraded:
            log.warn('LOGGER', 'logging to console only')
        run(args, log)
        return EXIT['OK']
    except GenError as exc:
        log.error(exc.stage, 'ERROR: %s' % exc.message)
        if exc.detail:
            log.debug(exc.stage, 'detail: %s' %
                      str(exc.detail).replace('\n', ' | '))
        log.error('FINAL', 'OVERALL=FAIL EXIT_CODE=%d STAGE=%s' %
                  (exc.code, exc.stage))
        return exc.code
    except Exception as exc:
        log.error('UNEXPECTED', 'uncaught %s: %s' % (type(exc).__name__, exc))
        log.debug('UNEXPECTED', traceback.format_exc().replace('\n', ' | '))
        log.error('FINAL', 'OVERALL=FAIL EXIT_CODE=%d STAGE=UNEXPECTED' %
                  EXIT['UNEXPECTED'])
        return EXIT['UNEXPECTED']
    finally:
        log.close()


if __name__ == '__main__':
    sys.exit(main())
