#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
test_entity_diff_only_pure.py — 独立纯函数测试：`entity_diff_only()` 的单条正例断言

被测纯函数：`scripts/check_changed_docs_content.py` 中的 `entity_diff_only(md_path, missing_feats, docx_plain, allow_md_only)`
测试意图：
  验证「**纯 HTML 实体差异**（特征串里含实体敏感字符，例如 `&` / `>`）且**docx 侧已确认
  内容存在**（实体化形态 `&amp;` / `&gt;` 能在 docx_plain 里找到）」这一种缺失，
  能被 `entity_diff_only()` 判为**可归因**，返回 `(True, '')`。

  这是实体豁免机制的正例（该函数是 `check_changed_docs_content.py` 里唯一一处能把
  WARN 抬成 PASS 的判定）：它正确放过「纯实体差异」的缺失，而不误杀真丢内容。
  该断言原本内嵌在 `scripts/test_changed_docs_content.py` 的 `layer2_entity_exempt()`
  （2026-12-14 新增的 14 条纯函数断言之一，编号 ①）里；本文件把它单独抽出来，
  **输入、断言条件、预期行为与原文逐字相同**，可独立运行、不依赖整套自检的
  git / 转换器 / 慢例夹具。

运行：
    python3 scripts/test_entity_diff_only_pure.py

退出码：0 表示该断言通过；1 表示失败（异常信息打到 stderr）。
"""

import importlib.util
import io
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CHECKER = os.path.join(HERE, 'check_changed_docs_content.py')

# ── 断言名与预期（与 test_changed_docs_content.py::layer2_entity_exempt 第 ① 条逐字一致）
ASSERTION_NAME = "L2_d2 纯实体差异（docx 侧已确认）→ (True, '')"


def _load_checker():
    """按文件路径 import 被测模块（与 test_changed_docs_content.py 的 load_module 同法）。"""
    spec = importlib.util.spec_from_file_location('docchk_under_test', CHECKER)
    mod = importlib.util.module_from_spec(spec)
    sys.modules['docchk_under_test'] = mod
    spec.loader.exec_module(mod)
    return mod


def _write_md(tmp, name, body):
    """写一个临时 md 文件（原文的 make_md 同法）。"""
    p = os.path.join(tmp, name + '.md')
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with io.open(p, 'w', encoding='utf-8') as f:
        f.write(body)
    return p


def run():
    """跑这一条断言；返回 (ok, detail)。"""
    mod = _load_checker()

    tmp = tempfile.mkdtemp(prefix='docchk_entity_pure_')
    try:
        # md 原样写 `&` / `>`（真实文档的形态：shell 示例必须可复制）
        shell_md = _write_md(
            tmp, 'shell',
            '# 排查\n\n示例命令：\n\n```shell\n& $gh auth status 2>&1\n```\n')

        # ── 原断言 ①（输入 / 断言条件 / 预期 三者逐字保留）──────────────────
        # 输入：missing_feats = ['&$ghauthstatus2>']（含 `&` / `>` 的实体敏感字符），
        #       docx_plain    = '前缀&amp;$ghauthstatus2&gt;&amp;1后缀'（实体化形态）
        # 断言条件：ok is True and detail == ''
        # 预期行为：纯实体差异且 docx 侧确认内容在 → 可归因 → (True, '')
        ok, detail = mod.entity_diff_only(
            shell_md, ['&$ghauthstatus2>'],
            '前缀&amp;$ghauthstatus2&gt;&amp;1后缀')
        return (ok is True and detail == ''), '实际 (%s, %r)' % (ok, detail)
    finally:
        import shutil
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    print('=' * 78)
    print('独立纯函数测试：entity_diff_only 正例（纯实体差异，docx 侧已确认）')
    print('=' * 78)
    print('被测纯函数：entity_diff_only()  @ %s' % os.path.relpath(CHECKER, ROOT))
    print('测试意图  ：纯 HTML 实体差异（特征串含 & / >）+ docx 侧确认内容在 → 判可归因 (True, \'\')')
    print('断言名称  ：%s' % ASSERTION_NAME)
    print('-' * 78)

    try:
        passed, detail = run()
    except Exception as e:  # 异常即失败（与主自检「不抛异常」的另一面：这里显式报错）
        print('FAIL  %s' % ASSERTION_NAME)
        print('      异常：%s: %s' % (type(e).__name__, e))
        return 1

    if passed:
        print('PASS  %s' % ASSERTION_NAME)
        return 0
    print('FAIL  %s' % ASSERTION_NAME)
    print('      %s' % detail)
    return 1


if __name__ == '__main__':
    sys.exit(main())
