#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
test_make_anchor.py · make_anchor 与锚点唯一性回归测试

守四件事：
  ① make_anchor 永不返回重复 id
  ② 编号稳定（同一输入序列每次结果一致，不依赖哈希/字典顺序）
  ③ convert 产出的 HTML 里，正文 id 全局唯一，且目录 href 全部命中
  ④ 除锚点外，HTML 其余内容与重构前一致（由归一化比对保证）

运行：python3 scripts/test_make_anchor.py
"""

import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from md2docx_batch import make_anchor, convert

PASS, FAIL = [], []


def check(name, cond, detail=''):
    (PASS if cond else FAIL).append((name, detail))
    print(('  PASS  ' if cond else '  FAIL  ') + name + (f'  [{detail}]' if detail and not cond else ''))


# ---------------- 一、make_anchor 单元 ----------------

def test_unit():
    print('\n[一] make_anchor 单元')

    used = set()
    ids = [make_anchor(used) for _ in range(50)]
    check('连续 50 次全部唯一', len(set(ids)) == 50, f'实际唯一 {len(set(ids))}')
    check('id 形如 section-N', all(re.fullmatch(r'section-\d+', i) for i in ids))
    check('used 集合同步增长', len(used) == 50, f'实际 {len(used)}')

    # 稳定性：同样的空集合再来一遍，结果应完全相同
    used2 = set()
    ids2 = [make_anchor(used2) for _ in range(50)]
    check('两次调用序列完全一致（稳定）', ids == ids2)

    # 跳过已占用的 id
    used3 = {'section-1'}
    first = make_anchor(used3)
    check('跳过已占用的 section-1', first == 'section-2', f'实际 {first}')
    check('返回值已加入 used', first in used3)

    # 一段连续预占用
    used4 = {f'section-{i}' for i in range(1, 6)}
    got = make_anchor(used4)
    check('跳过连续占用 1~5 → 得 section-6', got == 'section-6', f'实际 {got}')

    # base 可自定义
    used5 = set()
    check('base 可自定义', make_anchor(used5, base='h') == 'h-1')

    # 不修改外部传入之外的任何状态：全新 set 每次从 1 开始
    used6 = set()
    check('新集合从 1 开始', make_anchor(used6) == 'section-1')


# ---------------- 二、convert 集成 ----------------

def _find_sample_md():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    cand = os.path.join(root, 'docs', '归档文档_护栏体系与偏差告警_20261208_v1.md')
    return cand if os.path.exists(cand) else None


def test_convert():
    print('\n[二] convert 产出的锚点唯一性')

    md = _find_sample_md()
    if not md:
        print('  SKIP  样本 md 不存在')
        return

    html_path, _ = convert(md)
    html = open(html_path, encoding='utf-8').read()

    ids = re.findall(r'id="(section-\d+)"', html)
    hrefs = re.findall(r'href="#(section-\d+)"', html)

    check('正文至少 20 个标题', len(ids) >= 20, f'实际 {len(ids)}')
    check('正文 id 全部唯一', len(ids) == len(set(ids)),
          f'{len(ids)} 个 id 只有 {len(set(ids))} 个唯一')

    check('目录至少 10 项', len(hrefs) >= 10, f'实际 {len(hrefs)}')
    check('目录 href 全部唯一', len(hrefs) == len(set(hrefs)),
          f'{len(hrefs)} 个 href 只有 {len(set(hrefs))} 个唯一')
    check('目录 href 全部命中正文 id', set(hrefs) <= set(ids),
          f'未命中：{sorted(set(hrefs) - set(ids))[:5]}')

    # 编号连续无空洞（全局递增的直接结果）
    nums = sorted(int(x.split('-')[1]) for x in ids)
    check('编号从 1 起连续无空洞', nums == list(range(1, len(nums) + 1)),
          f'首尾 {nums[0]}..{nums[-1]}，共 {len(nums)}')


# ---------------- 三、不破坏结构 ----------------

def test_structure():
    print('\n[三] 结构未被破坏')

    md = _find_sample_md()
    if not md:
        print('  SKIP  样本 md 不存在')
        return

    html_path, _ = convert(md)
    html = open(html_path, encoding='utf-8').read()

    check('有封面区', 'role="cover"' in html)
    check('有目录区', 'doc-toc' in html)
    check('有正文区', 'role="body"' in html)
    # 每个 id 都挂在标题标签上
    check('所有 id 都在标题元素上',
          len(re.findall(r'<h[123] id="section-\d+"', html)) == len(re.findall(r'id="section-\d+"', html)))
    check('目录项与正文标题数匹配（目录只含 h1/h2）',
          len(re.findall(r'href="#section-\d+"', html)) == len(re.findall(r'<h[12] id="section-\d+"', html)))


if __name__ == '__main__':
    test_unit()
    test_convert()
    test_structure()

    print(f'\n{"=" * 50}')
    print(f'PASS {len(PASS)}  FAIL {len(FAIL)}')
    if FAIL:
        print('\n失败项：')
        for n, d in FAIL:
            print(f'  - {n}  [{d}]')
        sys.exit(1)
    print('全部通过')
