#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 check_remotes.py 与指定配置打包成**单个自包含可执行文件**。

## 为什么需要打包

check_remotes.py 本身已可独立运行（会自动找同级 remotes.json），
但如果要发给别人 / 放到 CI 容器 / 扔进运维机，多带一个 JSON 文件容易丢。
打包后得到一个文件，拷过去就能跑，配置已在里面。

## 产物

    dist/check-remotes            # Linux / macOS，带 shebang，可 chmod +x 直接跑
    dist/check-remotes.py         # 通用，python3 调用
    dist/check-remotes.exe        # 仅当传 --exe 且环境装了 PyInstaller

不默认生成 .exe：PyInstaller 打出来的体积 6-10MB，且需目标平台架构匹配，
本脚本的场景（运维机、CI）通常已有 python3，未必值得。

## 用法

    python3 scripts/build_standalone.py                       # 用 config/remotes.example.json
    python3 scripts/build_standalone.py --config config/remotes.json
    python3 scripts/build_standalone.py --exe                 # 额外尝试打 .exe

## 产物如何工作

打包时把配置 JSON 写进脚本顶部的 EMBEDDED_CFG 常量。
运行时：
  · 有 --config  → 用指定的文件（最高优先）
  · 有同级 remotes.json → 用它（便于外部覆盖，不必改脚本）
  · 都没有 → 用内嵌配置
"""

import json
import os
import stat
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'scripts', 'check_remotes.py')
DIST = os.path.join(ROOT, 'dist')

MARK_BEGIN = 'EMBEDDED_CFG = {'
MARK_END = '\n}\n'


def _py_literal(obj, indent=0):
    """把 dict/list/str/bool 等转成 Python 源码字面量（True/False/None）。"""
    pad = ' ' * (indent + 4)
    if isinstance(obj, dict):
        if not obj:
            return '{}'
        items = []
        for k, v in obj.items():
            items.append('%s%r: %s' % (pad, k, _py_literal(v, indent + 4)))
        return '{\n' + ',\n'.join(items) + ',\n' + ' ' * indent + '}'
    if isinstance(obj, list):
        if not obj:
            return '[]'
        if all(isinstance(x, (str, int, float, bool)) or x is None for x in obj):
            return '[' + ', '.join(repr(x) for x in obj) + ']'
        items = ['%s%s' % (pad, _py_literal(v, indent + 4)) for v in obj]
        return '[\n' + ',\n'.join(items) + ',\n' + ' ' * indent + ']'
    return repr(obj)


def find_block(text):
    """定位 EMBEDDED_CFG = {...} 的起止（按大括号配对）。"""
    i = text.find(MARK_BEGIN)
    if i < 0:
        raise ValueError('源码里找不到 EMBEDDED_CFG 定义')
    depth = 0
    j = i + len(MARK_BEGIN) - 1     # 指向第一个 {
    while j < len(text):
        if text[j] == '{':
            depth += 1
        elif text[j] == '}':
            depth -= 1
            if depth == 0:
                return i, j + 1
        j += 1
    raise ValueError('EMBEDDED_CFG 的大括号不配对')


def build(cfg_path, also_exe=False):
    if not os.path.exists(SRC):
        print('[FAIL] 找不到源码 %s' % SRC)
        return 2

    with open(SRC, encoding='utf-8') as f:
        src = f.read()

    cfg = {}
    if cfg_path:
        if not os.path.exists(cfg_path):
            print('[FAIL] 配置文件不存在：%s' % cfg_path)
            return 2
        try:
            with open(cfg_path, encoding='utf-8') as f:
                cfg = json.load(f)
        except json.JSONDecodeError as e:
            print('[FAIL] 配置 JSON 解析失败（{0} 行）：{1}'.format(e.lineno, e.msg))
            return 2
        if not isinstance(cfg, dict):
            print('[FAIL] 配置根节点必须是对象')
            return 2

    # 去掉配置里的注释键（以 _ 开头的），只保留有效字段
    clean = {k: v for k, v in cfg.items()
             if not str(k).startswith('_')}
    clean.setdefault('timeoutSeconds', 15)
    clean.setdefault('useGitRemotes', True)
    clean.setdefault('excludeGitRemotes', [])
    clean.setdefault('remotes', [])

    # 必须用 repr 生成 **Python 字面量**，不能用 json.dumps ——
    # json.dumps 写出来的是 true / false / null，Python 不认，
    # 产物一运行就 NameError: name 'true' is not defined。实测踩过。
    block = 'EMBEDDED_CFG = ' + _py_literal(clean) + '\n'
    a, b = find_block(src)
    out = src[:a] + block.rstrip('\n') + src[b:]

    # 在文件头加一行说明它是打包产物
    # banner 必须插在**整段 docstring 之后**，否则会切断 """..."""
    # 变成非法的字符串拼接（曾插入到开头 """ 与前一行之间，产物报语法错）。
    lines = out.split('\n')
    insert_at = 0
    if lines and lines[0].startswith('#!'):
        insert_at = 1        # shebang 必须留在第一行
    # 跳过 # -*- coding 声明，再找 docstring 的闭合 """
    k = insert_at
    while k < len(lines) and lines[k].startswith('#') and not lines[k].startswith('#' * 3):
        k += 1
    if k < len(lines) and lines[k].lstrip().startswith('"""'):
        # 找到闭合
        start_q = k
        k += 1
        while k < len(lines) and not lines[k].rstrip().endswith('"""'):
            k += 1
        insert_at = k + 1 if k < len(lines) else insert_at
    banner = [
        '',
        '# 本文件由 scripts/build_standalone.py 生成，内嵌了远端检查配置。',
        '# 直接运行即可；如需改配置，用 --config 指定，或放一个 remotes.json 在同级目录。',
    ]
    lines[insert_at:insert_at] = banner
    out = '\n'.join(lines)

    os.makedirs(DIST, exist_ok=True)

    # 1) 无扩展名的可执行（POSIX 惯例）
    p1 = os.path.join(DIST, 'check-remotes')
    with open(p1, 'w', encoding='utf-8', newline='\n') as f:
        f.write(out)
    os.chmod(p1, os.stat(p1).st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)

    # 2) .py 版本（Windows 上双击 / 明确用 python3 跑更方便）
    p2 = os.path.join(DIST, 'check-remotes.py')
    with open(p2, 'w', encoding='utf-8', newline='\n') as f:
        f.write(out)

    print('已生成：')
    print('  %s  (%d 字节)' % (p1, os.path.getsize(p1)))
    print('  %s  (%d 字节)' % (p2, os.path.getsize(p2)))
    print('  内嵌配置：%d 个远端 · 超时 %ss · useGitRemotes=%s'
          % (len(clean['remotes']), clean['timeoutSeconds'], clean['useGitRemotes']))

    # 3) 可选 .exe
    if also_exe:
        import shutil
        if not shutil.which('pyinstaller'):
            print('')
            print('[跳过] 未安装 PyInstaller。要打 exe 请先：')
            print('       python3 -m pip install pyinstaller')
            print('       然后重跑本命令。')
        else:
            import subprocess
            print('')
            print('正在打包 exe（可能需要 1-2 分钟）...')
            r = subprocess.run(
                ['pyinstaller', '--onefile', '--name', 'check-remotes',
                 '--distpath', DIST, '--workpath', os.path.join(DIST, '_build'),
                 '--specpath', os.path.join(DIST, '_build'), p2],
                capture_output=True, text=True)
            if r.returncode == 0:
                exe = os.path.join(DIST, 'check-remotes.exe')
                if os.path.exists(exe):
                    print('  %s  (%.1f MB)' % (exe, os.path.getsize(exe) / 1024 / 1024))
            else:
                print('[FAIL] PyInstaller 打包失败：')
                print((r.stderr or r.stdout or '')[-500:])
                return 1

    print('')
    print('运行方式：')
    print('  ./dist/check-remotes                    # Linux / macOS')
    print('  python3 dist/check-remotes.py           # 任意平台')
    print('  python3 dist/check-remotes.py --config my-remotes.json   # 临时换配置')
    return 0


def main():
    args = sys.argv[1:]
    cfg = os.path.join(ROOT, 'config', 'remotes.example.json')
    if '--config' in args:
        i = args.index('--config')
        if i + 1 >= len(args):
            print('[FAIL] --config 后需要跟路径')
            return 2
        cfg = args[i + 1] if os.path.isabs(args[i + 1]) else os.path.join(ROOT, args[i + 1])
    return build(cfg, also_exe='--exe' in args)


if __name__ == '__main__':
    sys.exit(main())
