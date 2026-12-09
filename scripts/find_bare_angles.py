#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Locate bare angle brackets outside code fences/inline code that break docx conversion."""

import io
import re
import sys

FILES = [
    'phase1_architecture_20261205_v1',
    'phase1_decisions_20261205_v1',
    'phase5_online_acceptance_20261205_v1',
    'cloud_integration_report_20261205_v1',
]

for name in FILES:
    path = 'docs/%s.md' % name
    src = io.open(path, encoding='utf-8').read()
    # Strip fenced blocks and inline code, tracking line numbers.
    lines = src.split('\n')

    in_fence = False
    hits = []
    for idx, line in enumerate(lines, 1):
        if line.strip().startswith('```'):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        # Remove inline code spans for inspection only.
        probe = re.sub(r'`[^`\n]*`', '', line)
        # Strip leading blockquote/markdown markers so a leading '>' is not counted.
        core = re.sub(r'^[\s>#*|\-]+', '', probe)
        if '<' in core or ('>' in core and re.search(r'[^\s]>[^\s]|[^\s]>$', core)):
            hits.append((idx, line.strip()[:90]))

    print('=== %s: %d line(s) ===' % (name, len(hits)))
    for ln, txt in hits:
        print('  L%-5d %s' % (ln, txt))
    print()
