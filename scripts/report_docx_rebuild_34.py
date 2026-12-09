#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
导出 ad42ad8 重建的 5 份 docx 的逐条「旧名 -> 新名」对照，供人工核对。

做法
----
对每份 docx：
  1 从 git 取重建前版本（ad42ad8^:docs/xxx.docx）
  2 解 word/document.xml，去标签取纯文本
  3 定位每个「文件引用形态」的旧名（紧跟 .md/.docx/.pdf/.txt）
  4 截取前后各 26 字作上下文
  5 在新 docx 里按「该名字第几次出现」定位对应的新名，截取片段

只读，不改任何文件。

用法
----
    python3 scripts/report_docx_rebuild_34.py
"""

import os
import re
import subprocess
import tempfile
import zipfile

COMMIT = 'ad42ad8'

TARGETS = [
    ('docs/未覆盖文档审计报告_14份_20261209_v1.docx', 26),
    ('docs/变更说明_文档纠错与体检强化_20261209_v1.docx', 5),
    ('docs/phase5_online_acceptance_20261205_v1.docx', 1),
    ('docs/体检清单_16项检查说明_20261209_v1.docx', 1),
    ('docs/项目长期记忆_20261207_v1.docx', 1),
]

NAMES = [
    'cloud_integration_report', 'phase1_architecture', 'phase1_decisions',
    'phase1_product', 'phase3_test_report', 'phase5_online_acceptance',
    '使用说明', '组合Skill清单', '需求纪要',
]
SUF = '_20261205_v1'
EXT_RE = re.compile(r'\.(md|docx|pdf|txt)')


def text_of_bytes(data):
    with tempfile.NamedTemporaryFile(suffix='.docx', delete=False) as tmp:
        tmp.write(data)
        path = tmp.name
    try:
        with zipfile.ZipFile(path) as z:
            xml = z.read('word/document.xml').decode('utf-8', 'ignore')
    finally:
        os.unlink(path)
    xml = xml.replace('</w:p>', '\n')
    return re.sub(r'<[^>]+>', '', xml)


def text_of_file(path):
    with zipfile.ZipFile(path) as z:
        xml = z.read('word/document.xml').decode('utf-8', 'ignore')
    xml = xml.replace('</w:p>', '\n')
    return re.sub(r'<[^>]+>', '', xml)


def old_bytes(rel):
    r = subprocess.run(['git', 'show', COMMIT + '^:' + rel], capture_output=True)
    return r.stdout if r.returncode == 0 else None


def find_hits(text):
    hits = []
    for n in NAMES:
        i = 0
        while True:
            j = text.find(n, i)
            if j < 0:
                break
            tail = text[j + len(n):]
            if not tail.startswith(SUF) and EXT_RE.match(tail):
                hits.append((j, n, len(n)))
            i = j + len(n)
    hits.sort(key=lambda x: x[0])
    return hits


def main():
    grand = 0
    seq = 0

    for rel, expect in TARGETS:
        ob = old_bytes(rel)
        if ob is None:
            print('!! 取不到旧版本: ' + rel)
            continue
        old_t = text_of_bytes(ob)
        new_t = text_of_file(rel)
        hits = find_hits(old_t)

        print('')
        print('=' * 78)
        print(os.path.basename(rel))
        print('  旧名残留 %d 处（提交说明记为 %d 处）' % (len(hits), expect))
        print('=' * 78)

        seen = {}
        for pos, name, nlen in hits:
            seq += 1
            grand += 1
            before = old_t[max(0, pos - 26):pos].replace('\n', ' ')
            after = old_t[pos + nlen:pos + nlen + 26].replace('\n', ' ')

            # 定位策略：先用改前上下文里的 12 字去新文本里找锚点，
            # 锚点之后紧跟的应当是「name + SUF」。找不到再退回按序定位。
            # （docx 含 TOC，纯按序会错位 —— 实测 5 处里有 3 处被算错位）
            needle = name + SUF
            idx = -1
            anchor = before.replace(' ', '')[-12:]
            if anchor:
                for cand in (before[-12:], anchor):
                    a = new_t.find(cand)
                    while a >= 0:
                        seg = new_t[a + len(cand):a + len(cand) + len(needle)]
                        if seg == needle:
                            idx = a + len(cand)
                            break
                        a = new_t.find(cand, a + 1)
                    if idx >= 0:
                        break
            if idx < 0:
                k = seen.get(name, 0)
                seen[name] = k + 1
                probe = 0
                for _ in range(k + 1):
                    idx = new_t.find(needle, probe)
                    if idx < 0:
                        break
                    probe = idx + len(needle)
            if idx >= 0:
                new_snip = new_t[idx:idx + len(needle) + 16].replace('\n', ' ')
            else:
                new_snip = '(未找到)'

            print('')
            print('[%2d] %s' % (seq, name))
            print('     改前: ...%s [%s] %s...' % (before, name, after))
            print('     改后: ...%s...' % new_snip)

    print('')
    print('=' * 78)
    print('合计 %d 处' % grand)


if __name__ == '__main__':
    main()
