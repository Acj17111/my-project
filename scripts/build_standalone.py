#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 check_remotes.py 与指定配置打包成**单个自包含可执行文件**。

## 为什么需要打包

check_remotes.py 本身已可独立运行（会自动找同级 remotes.json），
但如果要发给别人 / 放到 CI 容器 / 扔进运维机，多带一个 JSON 文件容易丢。
打包后得到一个文件，拷过去就能跑，配置已在里面。

## 产物

    默认（不传 --exe）：
      dist/check-remotes          Linux / macOS，带 shebang，可 chmod +x 直接跑
      dist/check-remotes.py       通用，python3 调用

    加 --exe 后额外生成：
      dist/check-remotes.exe      Windows 单文件可执行（需 PyInstaller）

不默认生成 .exe：PyInstaller 产物 6-10MB，且需在**目标平台上**打包
（Windows 上打不出 Linux 可执行，反之亦然），本脚本的常见场景
（运维机、CI）通常已有 python3，未必值得。

## 用法

    python3 scripts/build_standalone.py
        用 config/remotes.example.json，只生成脚本版

    python3 scripts/build_standalone.py --config config/remotes.json
        指定配置

    python3 scripts/build_standalone.py --exe
        脚本版 + Windows exe

    python3 scripts/build_standalone.py --no-exe
        显式只生成脚本版（与 --exe 互斥；不传时行为相同，用于脚本里明确表达意图）

    python3 scripts/build_standalone.py --help
        查看帮助

## --exe 参数说明

**类型**：布尔开关，不带值。写了就是开启，不写就是关闭。

**作用**：在上述两个脚本产物之外，再用 PyInstaller 打一个单文件 exe。

**前置条件**：需先安装 PyInstaller
    python3 -m pip install pyinstaller

**兼容性**：不传该参数时，行为与加参数前**完全一致** ——
    只生成 dist/check-remotes 与 dist/check-remotes.py，不触碰 exe 相关逻辑。

**失败语义**（关键）：
    传了 --exe 但打不出来（缺依赖 / 打包报错 / 产物缺失），
    **退出码为 1**，并在末尾给出原因与修复建议。
    不会「静默跳过还报成功」—— 那会让人以为拿到了 exe 实际没有。

## 退出码

    0   成功（未要求 exe，或 exe 打包成功）
    1   exe 打包失败（缺依赖 / PyInstaller 报错 / 产物异常）
    2   参数或配置错误

## 产物如何工作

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

    # 3) 可选 .exe —— 只有明确要求时才走这段
    # 不传 --exe 时这里完全不执行，保证与加参数前行为一致。
    if also_exe:
        code = _build_exe(p2)
        if code != 0:
            return code

    print('')
    print('运行方式：')
    print('  ./dist/check-remotes                    # Linux / macOS')
    print('  python3 dist/check-remotes.py           # 任意平台')
    if also_exe and os.path.exists(os.path.join(DIST, 'check-remotes.exe')):
        print('  dist\\check-remotes.exe                 # Windows（双击或命令行）')
    print('  python3 dist/check-remotes.py --config my-remotes.json   # 临时换配置')
    return 0


def _which_pyinstaller():
    """
    找 PyInstaller，返回 (命令, 版本号) 或 (None, None)。

    为什么既查 pyinstaller 也查 python -m PyInstaller：
      有些环境只把 PyInstaller 装进 python，没有生成 PATH 上的可执行脚本
      （Windows 上 pip --user 安装常见）。只查 which('pyinstaller') 会误判未安装。
    """
    import shutil
    import subprocess

    cands = []
    exe = shutil.which('pyinstaller')
    if exe:
        cands.append([exe])
    # 同一解释器下的模块调用，兼容「装了但不在 PATH」
    cands.append([sys.executable, '-m', 'PyInstaller'])

    for cmd in cands:
        try:
            r = subprocess.run(cmd + ['--version'], capture_output=True,
                               text=True, timeout=60)
            if r.returncode == 0:
                ver = (r.stdout or '').strip().split('\n')[0]
                return cmd, ver
        except (subprocess.TimeoutExpired, FileNotFoundError, OSError):
            continue
    return None, None


def _build_exe(script_path):
    """
    打包 Windows exe。返回退出码：0 成功 / 1 失败。

    失败时**必须**返回非 0 —— 用户明确要求 exe，
    静默跳过会让用户以为拿到了产物。这是本函数最容易写错的地方。
    """
    import subprocess

    print('')
    print('-' * 62)
    print('打包 Windows exe')
    print('-' * 62)

    # 1) 平台检查：PyInstaller 不能跨平台编译
    if os.name != 'nt':
        print('[FAIL] 当前系统不是 Windows（os.name=%r），无法生成 .exe。' % os.name)
        print('       PyInstaller 不支持跨平台打包 —— 要 Windows exe 必须在 Windows 上跑。')
        print('       如需 Linux 可执行，用不带 --exe 生成的 dist/check-remotes（已可执行）。')
        return 1

    # 2) 依赖检查
    cmd, ver = _which_pyinstaller()
    if cmd is None:
        print('[FAIL] 未找到 PyInstaller，无法打包 exe。')
        print('')
        print('  安装方式（任选其一）：')
        print('    python3 -m pip install pyinstaller')
        print('    python3 -m pip install --user pyinstaller')
        print('')
        print('  安装后重跑：python3 scripts/build_standalone.py --exe')
        print('  不想装也可以：去掉 --exe，脚本版产物已足够独立运行。')
        return 1
    print('  PyInstaller 版本：%s' % ver)
    print('  调用方式：%s' % ' '.join(cmd))

    # 3) 清理旧产物，避免把上次的 exe 当成本次结果
    exe_path = os.path.join(DIST, 'check-remotes.exe')
    if os.path.exists(exe_path):
        try:
            os.remove(exe_path)
            print('  已清理上次的 exe 产物')
        except OSError as e:
            print('[FAIL] 无法删除旧 exe（可能被占用）：%s' % e)
            print('       请先关闭正在运行的 check-remotes.exe 再重试。')
            return 1

    # 4) 执行打包
    print('  正在打包（首次约 1-2 分钟）...')
    work = os.path.join(DIST, '_build')
    os.makedirs(work, exist_ok=True)
    args = cmd + [
        '--onefile',
        '--name', 'check-remotes',
        '--distpath', DIST,
        '--workpath', work,
        '--specpath', work,
        '--noconfirm',          # 不交互询问覆盖
        '--clean',              # 清缓存，避免上次残留影响
        script_path,
    ]
    try:
        r = subprocess.run(args, capture_output=True, text=True,
                           encoding='utf-8', errors='replace', timeout=600)
    except subprocess.TimeoutExpired:
        print('[FAIL] PyInstaller 超过 10 分钟未完成，已中止。')
        print('       可手动运行上面那条命令观察卡在哪一步。')
        return 1
    except OSError as e:
        print('[FAIL] 无法执行 PyInstaller：%s' % e)
        return 1

    if r.returncode != 0:
        print('[FAIL] PyInstaller 打包失败（退出码 %d）' % r.returncode)
        tail = ((r.stderr or '') + (r.stdout or '')).strip()
        # 只打最后几行，避免刷屏；但保留了原始错误供排查
        for ln in tail.split('\n')[-12:]:
            if ln.strip():
                print('       ' + ln.strip()[:160])
        print('')
        print('  常见原因：')
        print('    · 杀毒软件拦截了生成的 exe')
        print('    · 磁盘空间不足')
        print('    · 目标 exe 正在运行，文件被占用')
        return 1

    # 5) 产物校验：不只看退出码，还要确认文件真的在、且够大
    if not os.path.exists(exe_path):
        print('[FAIL] PyInstaller 返回成功，但没找到产物：%s' % exe_path)
        print('       可能是 --distpath 被覆盖，检查参数。')
        return 1
    size_mb = os.path.getsize(exe_path) / 1024 / 1024
    if size_mb < 1:
        print('[FAIL] 产物只有 %.2f MB，明显异常（正常应 6-10MB）。' % size_mb)
        print('       可能是打包被中断或杀毒软件替换了文件。')
        return 1

    print('  %s  (%.1f MB)' % (exe_path, size_mb))

    # 6) 冒烟测试：真的能跑起来吗
    print('  验证产物可运行（--help）...')
    try:
        t = subprocess.run([exe_path, '--help'], capture_output=True,
                           text=True, encoding='utf-8', errors='replace', timeout=60)
        if t.returncode == 0:
            print('  ✓ 产物可正常运行')
        else:
            print('[WARN] 产物执行 --help 返回 %d，未确认可用。' % t.returncode)
            print('       这不影响产物存在，但建议手动跑一次确认。')
    except (subprocess.TimeoutExpired, OSError) as e:
        print('[WARN] 无法执行产物做冒烟测试：%s' % type(e).__name__)

    print('')
    print('exe 打包完成。')
    return 0


USAGE = '''用法：python3 scripts/build_standalone.py [选项]

把远端检查脚本打包成独立可执行文件。

选项：
  --config PATH   指定配置 JSON（默认 config/remotes.example.json）
                  相对路径优先按当前工作目录解析
  --exe           额外打包 Windows exe（布尔开关，不带值）
                  需先装 PyInstaller：python3 -m pip install pyinstaller
                  注意：只能在 Windows 上打 exe，PyInstaller 不支持跨平台
  --no-exe        显式只生成脚本版（与 --exe 互斥）
                  不传时行为相同，用于在自动化脚本里明确表达意图
  -q, --quiet     只输出必要信息
  -h, --help      显示本帮助

产物：
  默认            dist/check-remotes, dist/check-remotes.py
  加 --exe        上述两个 + dist/check-remotes.exe

退出码：
  0  成功（未要求 exe，或 exe 打包成功）
  1  exe 打包失败（缺依赖 / 打包报错 / 产物异常）
  2  参数或配置错误

示例：
  python3 scripts/build_standalone.py
  python3 scripts/build_standalone.py --config config/remotes.json
  python3 scripts/build_standalone.py --exe
'''


def main():
    args = sys.argv[1:]

    # --help 优先于一切校验：即使用户同时写了错误参数，也应先给帮助
    if '-h' in args or '--help' in args:
        print(USAGE)
        return 0

    # 未知参数直接报错，避免拼错参数后被静默忽略
    # （例如 --EXE 写成大写，若不校验会既不报错也不打 exe，最易误导）
    KNOWN = {'--config', '--exe', '--no-exe', '-q', '--quiet'}
    unknown = []
    skip_next = False
    for i, a in enumerate(args):
        if skip_next:
            skip_next = False
            continue
        if a == '--config':
            skip_next = True
            continue
        if a not in KNOWN:
            unknown.append(a)
    if unknown:
        print('[FAIL] 未知参数：%s' % ' '.join(unknown))
        print('')
        print(USAGE)
        return 2

    # 互斥校验：--exe 与 --no-exe 不能同时给
    if '--exe' in args and '--no-exe' in args:
        print('[FAIL] --exe 与 --no-exe 互斥，只能选一个。')
        print('       要打 exe 用 --exe；不要 exe 就都不写。')
        return 2

    cfg = os.path.join(ROOT, 'config', 'remotes.example.json')
    if '--config' in args:
        i = args.index('--config')
        if i + 1 >= len(args):
            print('[FAIL] --config 后需要跟路径')
            return 2
        raw = args[i + 1]
        if raw.startswith('-'):
            print('[FAIL] --config 后需要跟路径，但看起来又是个参数：%s' % raw)
            return 2
        if os.path.isabs(raw):
            cfg = raw
        else:
            # 相对路径优先按当前工作目录，再退回脚本所属根
            cand = os.path.join(os.getcwd(), raw)
            cfg = cand if os.path.exists(cand) else os.path.join(ROOT, raw)

    # 布尔开关：写了 --exe 才为 True；--no-exe 与不写等价
    also_exe = ('--exe' in args) and ('--no-exe' not in args)
    return build(cfg, also_exe=also_exe)


if __name__ == '__main__':
    sys.exit(main())
