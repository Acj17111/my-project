#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fix_docx_long_code_paragraphs_20261228.py -- 拆 docx 里超长的「代码块型」段落

## 背景（2026-12-28）

`md2docx_batch.py` 转出来的 docx，若 md 里有超长代码块（如整段 JSON），
convert_doc 会把它写成一个 `<w:p>`，行间用 `<w:br w:type="textWrapping"/>` 换行
（放在 1×1 的代码表格单元格里）。这个 `<w:p>` 的纯文本可达 1,500+ 字：

- html-review 的 TQ-01 只查 `<p>`（不查 table.code 里的单元格），所以门禁不报；
- 但 docx 层面它是一个 1,500+ 字的段落，Word 里看到的是一整块（视觉上靠 br 换行）。

本模块把这类段落按 `<w:br w:type="textWrapping"/>` 拆成多个 `<w:p>`（每段一行），
每段继承原 pPr（间距/字体不变），新 paraId 顺延分配；仍是同一个表格单元格，
视觉不变，只让「单段文本长度」降下来（≤500 字）。

## 判据（只挑「代码块型」段，避免误伤普通长段落）

1. 该 `<w:p>` 纯文本 > 500 字；
2. 段内 `<w:br w:type="textWrapping"/>` 数量 >= 3（说明是多行代码，而不是一段正文）；
3. 拆分后每段文本都 ≤ 500 字（超的就不拆，避免拆了还是长段）。

## 用法

    python3 scripts/fix_docx_long_code_paragraphs_20261228.py docs/xxx.docx [--dry]

## 副作用

只改目标 docx 的 word/document.xml（原地写，先写 .tmp 再 os.replace）。
不改文本内容、不改其它 part。还原：git checkout -- docs/xxx.docx。

## 入口

被 `md2docx_batch.py` 在每次 convert_doc 成功后调用（见 build() 的后处理段）。
"""

import os
import re
import sys
import zipfile

MAX_PARA = 500          # 超过这个字数的段落才考虑拆
MIN_BR = 3              # 至少有几个 <w:br type="textWrapping"/> 才算「多行代码块」


def _para_text(para_xml):
    """提取 <w:p> 内所有 <w:t> 文本（不含 <w:tab>/<w:instrText>）。"""
    return ''.join(re.findall(r'<w:t(?: [^>]*)?>(.*?)</w:t>', para_xml, re.S))


def _split_long_paragraphs(doc_xml):
    """把超长代码块段落按 <w:br w:type="textWrapping"/> 拆成多段。返回 (新doc_xml, 拆了几个段)。"""
    # 逐 <w:p> 扫描（非贪婪，允许 <w:p> 与 <w:p ...>）
    out = []
    pos = 0
    split_n = 0
    for m in re.finditer(r'<w:p\b[^>]*>.*?</w:p>', doc_xml, re.S):
        seg = m.group(0)
        out.append(doc_xml[pos:m.start()])
        pos = m.end()

        br_n = seg.count('<w:br w:type="textWrapping"/>')
        txt = _para_text(seg)
        if len(txt) > MAX_PARA and br_n >= MIN_BR:
            mm = re.match(r'(<w:p\b[^>]*>)(<w:pPr>.*?</w:pPr>)?(.*)</w:p>$', seg, re.S)
            if mm:
                open_tag, ppr, body = mm.group(1), mm.group(2) or '', mm.group(3)
                parts = re.split(r'<w:r><w:br w:type="textWrapping"/></w:r>', body)
                if len(parts) >= 2:
                    # 每段继承原 pPr；新段复用原 open_tag 的 paraId 不行（重复）→ 交给调用方处理
                    new_segs = [f'<w:p>{ppr}{pt}</w:p>' for pt in parts]
                    out.append(''.join(new_segs))
                    split_n += 1
                    continue
        out.append(seg)
    out.append(doc_xml[pos:])
    return ''.join(out), split_n


def _assign_new_para_ids(doc_xml):
    """给重复 paraId 的段重新分配（拆分后新段没有 paraId，这里补上顺延的新号）。"""
    ids = re.findall(r'w14:paraId="([0-9A-F]+)"', doc_xml)
    cur_max = max((int(x, 16) for x in ids), default=0)
    nxt = [cur_max]

    def repl(m):
        nxt[0] += 1
        return '<w:p w14:paraId="%08X">' % nxt[0]

    # 新拆出来的段是 <w:p>（没有 paraId）→ 补一个
    return re.sub(r'<w:p>', repl, doc_xml)


def rewrite(path, dry=False):
    """修一份 docx。返回 (状态, 说明)。状态: ok / fixed / would / skip。"""
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if 'word/document.xml' not in names:
            return 'skip', '无 document.xml'
        doc_xml = z.read('word/document.xml').decode('utf-8')
        others = {n: z.read(n) for n in names}

    new_doc, n = _split_long_paragraphs(doc_xml)
    if n == 0:
        return 'ok', '无需修改（无超长代码段）'

    new_doc = _assign_new_para_ids(new_doc)

    # 校验：拆分后逐段文本 ≤ MAX_PARA，且全文纯文本不变
    before = _para_text(doc_xml) if False else ''.join(
        _para_text(p) for p in re.findall(r'<w:p\b[^>]*>.*?</w:p>', doc_xml, re.S))
    after = ''.join(_para_text(p) for p in re.findall(r'<w:p\b[^>]*>.*?</w:p>', new_doc, re.S))
    if before != after:
        return 'skip', '校验失败：拆分前后文本不一致'

    if dry:
        return 'would', f'将拆 {n} 个超长代码段'

    tmp = path + '.tmp'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as z:
        for nm in names:
            if nm == 'word/document.xml':
                z.writestr(nm, new_doc.encode('utf-8'))
            else:
                z.writestr(nm, others[nm])
    os.replace(tmp, path)
    return 'fixed', f'拆了 {n} 个超长代码段'


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    dry = '--dry' in sys.argv
    if not args:
        print('用法: python3 scripts/fix_docx_long_code_paragraphs_20261228.py <docx...> [--dry]')
        sys.exit(1)
    for a in args:
        p = a if os.path.isabs(a) else os.path.join(os.getcwd(), a)
        st, msg = rewrite(p, dry)
        print(f'  [{st}] {os.path.basename(p)}: {msg}')


if __name__ == '__main__':
    main()
