#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
scripts/extract_docx_text.py · 抽取 docx / pdf 的正文纯文本

供 verify_all 的「三件套内容一致性」检查调用。

为什么必须单独写这个
============================================================================
1. **docx 必须按 </w:p> 聚合再去标签**，否则段落边界消失，
   上一段末尾与下一段开头会直接相连，凭空造出文档里不存在的字符串。
   构造验证：`第一段结尾` + `第二段开头` → 裸抽取得到
   `第一段结尾第二段开头`（假存在）；聚合后正确分隔。
   对判据的影响是**把缺失误判为存在**（放行缺陷），比少计更危险。

   注：本仓库现有 121 份 docx 实测该误拼接为 0 处，
   但生成器行为不可控，聚合是必须的防御。

2. **pdf 必须用 pypdf 抽文本**：不能查二进制。
   另：pypdf 按版面断行，一句话可能跨行，比对前必须去空白。

用法
============================================================================
    python3 scripts/extract_docx_text.py <file.docx|file.pdf>

输出：正文纯文本到 stdout（不做归一化，由调用方决定）
失败：退出码 2，stderr 说明原因
"""
import sys
import re
import zipfile


def docx_text(path):
    with zipfile.ZipFile(path) as z:
        xml = z.read('word/document.xml').decode('utf-8')
    # 关键顺序：先按 </w:p> 切成段落，再去掉所有标签
    # 反了会把段落边界也一起去掉，跨段拼接后无法还原
    paras = re.sub(r'</w:p>', '\n', xml)
    return re.sub(r'<[^>]*>', '', paras)


def pdf_text(path):
    try:
        from pypdf import PdfReader
    except ImportError:
        print('缺少 pypdf，请先 pip install pypdf', file=sys.stderr)
        sys.exit(2)
    return ''.join((p.extract_text() or '') for p in PdfReader(path).pages)


def main():
    if len(sys.argv) < 2:
        print('用法: python3 scripts/extract_docx_text.py <file.docx|file.pdf>', file=sys.stderr)
        sys.exit(2)
    path = sys.argv[1]
    low = path.lower()
    try:
        if low.endswith('.docx'):
            out = docx_text(path)
        elif low.endswith('.pdf'):
            out = pdf_text(path)
        else:
            print(f'不支持的类型: {path}', file=sys.stderr)
            sys.exit(2)
    except Exception as e:                     # noqa: BLE001
        print(f'抽取失败 {path}: {type(e).__name__} {e}', file=sys.stderr)
        sys.exit(2)
    sys.stdout.write(out)


if __name__ == '__main__':
    main()
