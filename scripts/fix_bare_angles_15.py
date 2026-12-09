#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 15 处裸尖括号改为全角（＜ ＞），与既有处理方式一致。

处理原则（与 48屏与API对照表 的改法相同）
--------------------------------------
只替换目标位置的裸 < 或 > 为全角 ＜ ＞，其余字符（含引号、粗体标记、
行内代码的反引号）一律不动。这样：
  · 视觉上几乎无差别，读者看不出被改过
  · 渲染器不再把它们当 HTML 标签，内容不再被吞
  · 语义不变（仍是「小于」「大于」的比较含义）

不做的事
--------
· 不改行号、不改措辞、不改标点
· 不动 markdown 语法符号（表格 | 与引用块 >）
· 不动已有全角符号

用法
----
    python3 scripts/fix_bare_angles_15.py            # 预演，只报告
    python3 scripts/fix_bare_angles_15.py --apply    # 实际写入
"""

import io
import sys

L, R = '\uff1c', '\uff1e'   # ＜ ＞

# (文件, 行号, 原文里的裸符号, 替换后)
# 每条只替换首个匹配，避免误伤同行其他符号
TARGETS = [
    # 1
    ('docs/48屏真实浏览器渲染验证报告_20261208_v1.md', 138, '<40 字', L + '40 字'),
    # 2  CSS 层级关系：6 个 > 全改
    ('docs/CSS变量速查表_20261207_v1.md', 41,
     '28 > 17 > 14 > 12.5 > 12 > 10.5 > 10',
     '28 ' + R + ' 17 ' + R + ' 14 ' + R + ' 12.5 ' + R + ' 12 ' + R + ' 10.5 ' + R + ' 10'),
    # 3  phase1_architecture：裁决链 2 个 >
    ('docs/phase1_architecture_20261205_v1.md', 38,
     'D-09 > 本文任何表述 > 成员默认假设',
     'D-09 ' + R + ' 本文任何表述 ' + R + ' 成员默认假设'),
    # 4  phase5：>= 基线
    ('docs/phase5_online_acceptance_20261205_v1.md', 54,
     '「>= 基线」', '「' + R + '= 基线」'),
    # 5
    ('docs/v2接口存在性校验评估_20261207_v1.md', 213,
     '< 0.2 秒', L + ' 0.2 秒'),
    # 6
    ('docs/云端全量备份说明_20261204_v1.md', 180,
     '1501 行 > SDK', '1501 行 ' + R + ' SDK'),
    # 7/8  体检命令手册 2 处
    ('docs/体检命令手册_20261207_v1.md', 293,
     '**> 3 格**', '**' + R + ' 3 格**'),
    ('docs/体检命令手册_20261207_v1.md', 322,
     '| >3 格说明误改 |', '| ' + R + '3 格说明误改 |'),
    # 9/10/11  平台全面体检报告 3 处
    ('docs/平台全面体检报告_20261204_v1.md', 134,
     '48 < 当前', '48 ' + L + ' 当前'),
    ('docs/平台全面体检报告_20261204_v1.md', 377,
     '48 < 120', '48 ' + L + ' 120'),
    ('docs/平台全面体检报告_20261204_v1.md', 401,
     '19ms→<1ms', '19ms→' + L + '1ms'),
    # 12
    ('docs/方案B落地说明_memberCount实时计算_20261208_v1.md', 213,
     '恒 > 0', '恒 ' + R + ' 0'),
    # 13
    ('docs/页脚排版待验证项清单_20261208_v1.md', 201,
     '25mm > bottom', '25mm ' + R + ' bottom'),
    # 14
    ('docs/项目长期记忆_20261207_v1.md', 311,
     '「无权限 · <角色>」', '「无权限 · ' + L + '角色' + R + '」'),
    # 15
    ('docs/预算重议流程_契约裁决_20261205_v1.md', 620,
     '，>1 时告警', '，' + R + '1 时告警'),
]


def main():
    apply = '--apply' in sys.argv
    ok = 0
    fail = []

    # 按文件分组，避免同一文件多次读写
    by_file = {}
    for f, ln, old, new in TARGETS:
        by_file.setdefault(f, []).append((ln, old, new))

    for f, items in by_file.items():
        lines = io.open(f, encoding='utf-8').read().split('\n')
        changed = []
        for ln, old, new in items:
            idx = ln - 1
            if idx >= len(lines):
                fail.append((f, ln, '行号超界'))
                continue
            if old not in lines[idx]:
                fail.append((f, ln, '未找到: ' + old[:30]))
                continue
            lines[idx] = lines[idx].replace(old, new, 1)
            changed.append((ln, old, new))
            ok += 1
        if changed and apply:
            io.open(f, 'w', encoding='utf-8', newline='\n').write('\n'.join(lines))
        for ln, old, new in changed:
            tag = '[已写]' if apply else '[预演]'
            print('%s %s:%d' % (tag, f.split('/')[-1], ln))
            print('        %s  ->  %s' % (old[:52], new[:52]))

    print('')
    print('成功 %d 处，失败 %d 处' % (ok, len(fail)))
    for f, ln, why in fail:
        print('  !! %s:%d  %s' % (f.split('/')[-1], ln, why))
    if not apply:
        print('\n（预演模式，未写入。加 --apply 执行）')
    return 0 if not fail else 1


if __name__ == '__main__':
    sys.exit(main())
