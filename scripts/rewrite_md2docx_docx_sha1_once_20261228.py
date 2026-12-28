# -*- coding: utf-8 -*-
"""一次性回写 md2docx 缓存 docx_sha1（2026-12-28）。

背景：check_changed_docs_content.py --all 的 check_one() 会「备份 docx → 重转（写缓存
docx_sha1=重转产物）→ shutil.move 还原仓库版 docx」，导致 283 条缓存的 docx_sha1 与
仓库现 docx 失配。脚本已改为还原后回写该字段；本脚本把历史遗留的失配一次性补平。

规则：只改「key 正确（md_sha1:md2docx脚本sha）且 docx 存在」的条目 docx_sha1 为现
docx 的 sha1，不改其它字段；先打印统计，--write 才落盘（原子写）。
"""
import hashlib
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(ROOT, 'docs')
CACHE = r'D:\cache\md2docx_cache.json'
CONVERTER = os.path.join(ROOT, 'scripts', 'md2docx_batch.py')


def main():
    write = '--write' in sys.argv
    c = json.load(open(CACHE, encoding='utf-8'))
    self_sha = hashlib.sha1(open(CONVERTER, 'rb').read()).hexdigest()[:12]
    changed = same = skipped = 0
    for name, ent in c.items():
        if not isinstance(ent, dict) or ent.get('v') != 1:
            skipped += 1
            continue
        md = os.path.join(DOCS, name + '.md')
        docx = os.path.join(DOCS, name + '.docx')
        if not (os.path.exists(md) and os.path.exists(docx)):
            skipped += 1
            continue
        md_sha = hashlib.sha1(open(md, 'rb').read()).hexdigest()
        if ent.get('key') != md_sha + ':' + self_sha:
            skipped += 1
            continue
        cur = hashlib.sha1(open(docx, 'rb').read()).hexdigest()
        if ent.get('docx_sha1') != cur:
            ent['docx_sha1'] = cur
            changed += 1
        else:
            same += 1
    print('总条目=%d 需回写=%d 已一致=%d 跳过=%d' % (len(c), changed, same, skipped))
    if write:
        tmp = CACHE + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(c, f, ensure_ascii=False, indent=1)
        os.replace(tmp, CACHE)
        print('WROTE', CACHE)


if __name__ == '__main__':
    main()
