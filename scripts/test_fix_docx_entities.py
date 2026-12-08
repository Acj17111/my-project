#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
test_fix_docx_entities.py · 回归测试

守三件事（都是本文件曾真实出现过的缺陷）：
  ① 修正条数必须真实：不能恒为 0，也不能报多报少
  ② 不能有假阳性：单层 &gt; 是合法 XML，不该被改；不是所有能 unescape 的都该改
  ③ 幂等 + dry-run 不写回

用 python3 直接运行：python3 scripts/test_fix_docx_entities.py
"""

import os
import sys
import zipfile
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fix_docx_entities import fix_docx, to_display_text, to_legal_xml


# ---------------- 工具 ----------------

def make_docx(texts):
    """造一个只含若干 <w:t> 的最小 docx，texts 是 XML 层面（已转义）的文本片段"""
    body = ''.join(f'<w:p><w:r><w:t>{t}</w:t></w:r></w:p>' for t in texts)
    doc = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
           '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
           f'<w:body>{body}</w:body></w:document>')
    fd, path = tempfile.mkstemp(suffix='.docx')
    os.close(fd)
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('word/document.xml', doc)
        z.writestr('[Content_Types].xml', '<?xml version="1.0"?><Types/>')
    return path


def read_texts(path):
    """读回所有 <w:t> 的原始 XML 文本"""
    import re
    with zipfile.ZipFile(path) as z:
        s = z.read('word/document.xml').decode('utf-8')
    return re.findall(r'<w:t[^>]*>([^<]*)</w:t>', s)


def displayed(path):
    """模拟 Word：按 XML 规则解析后用户实际看到的文字"""
    import xml.etree.ElementTree as ET
    with zipfile.ZipFile(path) as z:
        s = z.read('word/document.xml').decode('utf-8')
    ns = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
    root = ET.fromstring(s)
    return [(t.text or '') for t in root.iter(f'{ns}t')]


PASS = []
FAIL = []


def check(name, cond, detail=''):
    (PASS if cond else FAIL).append((name, detail))
    print(('  PASS  ' if cond else '  FAIL  ') + name + (f'  [{detail}]' if detail and not cond else ''))


# ---------------- 一、纯函数 ----------------

def test_pure():
    print('\n[一] 纯函数')

    # to_display_text：单层解一次，双层解两次
    check('单层 &gt; 解为 >', to_display_text('a =&gt; b') == 'a => b')
    check('双层 &amp;gt; 解为 >', to_display_text('a =&amp;gt; b') == 'a => b')
    check('三层也能解到稳定', to_display_text('a =&amp;amp;gt; b') == 'a => b')
    check('无实体原样返回', to_display_text('普通文本') == '普通文本')

    # to_legal_xml：三个必须转义的字符
    check('& 转 &amp;', to_legal_xml('a & b') == 'a &amp; b')
    check('< 转 &lt;', to_legal_xml('a < b') == 'a &lt; b')
    check('> 转 &gt;', to_legal_xml('a > b') == 'a &gt; b')


# ---------------- 二、计数真实性（bug ①） ----------------

def test_count_real():
    print('\n[二] 修正条数必须真实（bug①：曾恒为 0）')

    path = make_docx(['双层 =&amp;gt; 要修', '普通文本'])
    r = fix_docx(path)
    check('有 1 处双层 → 报告 1', r['changed'] == 1, f"实际 {r['changed']}")
    check('扫描数是全部文本节点', r['scanned'] == 2, f"实际 {r['scanned']}")
    os.remove(path)

    # bug① 的核心断言：修完之后内容必须真的变了
    path = make_docx(['A =&amp;gt; B'])
    fix_docx(path)
    after = read_texts(path)
    check('修完后 XML 里不再是双层', after[0] == 'A =&gt; B', f'实际 {after[0]!r}')
    check('Word 显示为正确符号', displayed(path)[0] == 'A => B', f'实际 {displayed(path)[0]!r}')
    os.remove(path)

    # 多处
    path = make_docx(['&amp;gt;', '&amp;lt;', '&amp;amp;'])
    r = fix_docx(path)
    check('3 处双层 → 报告 3', r['changed'] == 3, f"实际 {r['changed']}")
    os.remove(path)


# ---------------- 三、无假阳性（bug ②） ----------------

def test_no_false_positive():
    print('\n[三] 不得有假阳性（bug②：曾把合法形态当错误）')

    # 单层是合法的，不该改也不该计数
    path = make_docx(['合法 =&gt; 不修', '合法 5 &gt; 3', '合法 &amp;'])
    r = fix_docx(path)
    check('全合法 → 报告 0', r['changed'] == 0, f"实际 {r['changed']}")
    check('全合法 → 内容不变',
          read_texts(path) == ['合法 =&gt; 不修', '合法 5 &gt; 3', '合法 &amp;'],
          f'实际 {read_texts(path)}')
    os.remove(path)

    # 普通文本不该被碰
    path = make_docx(['无实体文本', '中文标点：，。！'])
    r = fix_docx(path)
    check('纯文本 → 报告 0', r['changed'] == 0)
    os.remove(path)

    # 混合场景：只改该改的
    path = make_docx(['单层 &gt; 不动', '双层 &amp;gt; 要改', '另一个单层 &amp; 不动'])
    r = fix_docx(path)
    after = read_texts(path)
    check('混合 → 只报 1 处', r['changed'] == 1, f"实际 {r['changed']}")
    check('混合 → 单层原样保留', after[0] == '单层 &gt; 不动', f'实际 {after[0]!r}')
    check('混合 → 双层已修', after[1] == '双层 &gt; 要改', f'实际 {after[1]!r}')
    check('混合 → 另一个单层原样', after[2] == '另一个单层 &amp; 不动', f'实际 {after[2]!r}')
    os.remove(path)


# ---------------- 四、目标形态正确性 ----------------

def test_target_form():
    print('\n[四] 修正后的形态必须是合法 XML 且显示正确')

    cases = [
        ('&amp;gt;', '>'),      # 双层大于
        ('&amp;lt;', '<'),      # 双层小于
        ('&amp;amp;', '&'),     # 双层和号
        ('=&amp;gt;', '=>'),    # 箭头函数
        ('5 &amp;gt; 3 &amp;amp; 2 &amp;lt; 4', '5 > 3 & 2 < 4'),
    ]
    for raw, expect_display in cases:
        path = make_docx([raw])
        fix_docx(path)
        got = displayed(path)[0]
        check(f'{raw!r} → 显示 {expect_display!r}', got == expect_display, f'实际 {got!r}')
        # 必须能被 XML 解析（结构合法）
        try:
            displayed(path)
            legal = True
        except Exception:
            legal = False
        check(f'{raw!r} → XML 仍合法', legal)
        os.remove(path)


# ---------------- 五、幂等与 dry-run ----------------

def test_idempotent_dryrun():
    print('\n[五] 幂等与 dry-run')

    path = make_docx(['&amp;gt;', '&amp;lt;', '普通'])
    r1 = fix_docx(path)
    r2 = fix_docx(path)
    check('第一次修 2 处', r1['changed'] == 2, f"实际 {r1['changed']}")
    check('第二次修 0 处（幂等）', r2['changed'] == 0, f"实际 {r2['changed']}")
    os.remove(path)

    path = make_docx(['&amp;gt;'])
    before = read_texts(path)
    r = fix_docx(path, dry_run=True)
    after = read_texts(path)
    check('dry-run 报告 1 处', r['changed'] == 1, f"实际 {r['changed']}")
    check('dry-run 不写回文件', before == after, f'实际 {after}')
    check('dry-run 不留临时文件', not os.path.exists(path + '.fixtmp'))
    os.remove(path)


# ---------------- 六、真实文档不误伤 ----------------

def test_real_doc():
    print('\n[六] 对已交付的真实文档应为 0（已修过便不该有改动）')

    real = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                        'docs', '归档文档_护栏体系与偏差告警_20261208_v1.docx')
    if not os.path.exists(real):
        print('  SKIP  真实文档不存在')
        return
    r = fix_docx(real, dry_run=True)
    check('真实文档已无双层残留', r['changed'] == 0, f"实际 {r['changed']}")
    check('真实文档确实扫到了节点', r['scanned'] > 100, f"实际 {r['scanned']}")


if __name__ == '__main__':
    test_pure()
    test_count_real()
    test_no_false_positive()
    test_target_form()
    test_idempotent_dryrun()
    test_real_doc()

    print(f'\n{"=" * 50}')
    print(f'PASS {len(PASS)}  FAIL {len(FAIL)}')
    if FAIL:
        print('\n失败项：')
        for n, d in FAIL:
            print(f'  - {n}  [{d}]')
        sys.exit(1)
    print('全部通过')
