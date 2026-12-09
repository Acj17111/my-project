#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fix_bare_angles.py - Replace bare angle brackets that break docx conversion.

Problem
-------
md2docx_batch escapes HTML entities once more on the way out, so writing
&lt; in the markdown ends up as &amp;lt; in the docx (double-escaped) and the
text is still lost. The converter also drops any <tag>-looking span even when
it sits inside an inline code span.

Solution
--------
Replace the ASCII angle brackets with their fullwidth counterparts
(U+FF1C / U+FF1E). Fullwidth characters are never treated as tags, survive
every escaping pass untouched, and stay visually unambiguous in Chinese text.

Scope
-----
Only inline code spans and plain prose. Fenced code blocks are untouched --
their content is emitted verbatim and does not go through tag parsing.

Usage
-----
    python3 scripts/fix_bare_angles.py --dry-run docs/a.md
    python3 scripts/fix_bare_angles.py --apply   docs/a.md
"""

import argparse
import io
import re
import sys

LEFT = '\uff1c'    # ＜
RIGHT = '\uff1e'   # ＞


def transform(src):
    """Return (new_text, replaced_count, touched_lines)."""
    lines = src.split('\n')
    out = []
    in_fence = False
    count = 0
    touched = []

    for idx, line in enumerate(lines, 1):
        if line.strip().startswith('```'):
            in_fence = not in_fence
            out.append(line)
            continue
        if in_fence:
            out.append(line)
            continue

        # Protect inline code spans, transform their content, restore.
        def fix_code(m):
            nonlocal count
            code = m.group(1)
            if '<' in code or '>' in code:
                count += 1
                touched.append(idx)
                return '`' + code.replace('<', LEFT).replace('>', RIGHT) + '`'
            return m.group(0)

        new_line = re.sub(r'`([^`\n]+)`', fix_code, line)

        # Prose: only transform a '<' or '>' that would read as a tag.
        # Pattern covers <word...>, </word>, and bare <word without closing.
        def fix_prose(m):
            nonlocal count
            count += 1
            touched.append(idx)
            return m.group(0).replace('<', LEFT).replace('>', RIGHT)

        new_line = re.sub(
            r'</?[A-Za-z][A-Za-z0-9_-]*(?:\s[^<>]{0,80})?>?',
            fix_prose,
            new_line,
        )

        out.append(new_line)

    return '\n'.join(out), count, sorted(set(touched))


def main():
    ap = argparse.ArgumentParser(description='Fix bare angle brackets for docx conversion.')
    ap.add_argument('files', nargs='+')
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument('--dry-run', action='store_true')
    g.add_argument('--apply', action='store_true')
    args = ap.parse_args()

    total = 0
    for path in args.files:
        src = io.open(path, encoding='utf-8').read()
        new, n, lines = transform(src)
        total += n
        tag = 'DRY ' if args.dry_run else 'APPLY'
        print('[%s] %-44s %d span(s) %s' % (tag, path, n, lines[:8] if lines else ''))
        if args.apply and n:
            io.open(path, 'w', encoding='utf-8', newline='\n').write(new)

    print('\ntotal spans:', total)
    return 0


if __name__ == '__main__':
    sys.exit(main())
