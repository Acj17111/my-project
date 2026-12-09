#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
远端仓库可达性检查。

## 检查目标

两个来源合并：

1. 配置文件（默认 config/remotes.json，缺失时回退 config/remotes.example.json）
2. 本仓库 `git remote -v` 里配置的远端（可用配置里的 useGitRemotes 关闭）

为什么两个来源都要：配置文件适合「检查不在本仓库里的备份/镜像远端」，
git remote 适合「确认自己推送的目标没写错、且真的能连上」。
只查其中一个都会漏。

## 检查方式

用 `git ls-remote <url>` 做**真实协议握手**，而不是 ping 或 curl HEAD。
理由：
  · 与日常 git push/pull 走完全相同的代码路径，结果最有意义
  · 能同时覆盖 https / ssh / file:// / 本地路径 四类地址
  · 认证失败、仓库不存在、DNS 失败都会返回非 0，语义统一

实测各类失败均为退出码 128，只需判 ==0 即可。

## 检查周期

单次执行为主（默认）。定时执行靠外部调度，不内置死循环：
  · Linux/macOS: cron，见文件末尾示例
  · Windows:     任务计划程序，见文件末尾示例
不自建调度器的原因：进程内 sleep 循环在机器休眠/重启后会断，
       且难以观测；交给系统调度更可靠。

## 输出

逐个远端一行，含 状态 / 名称 / 地址 / 耗时 / 失败原因。
末尾汇总。失败时给出醒目告警。

## 退出码

    0  全部正常（或有 WARN 但无 FAIL）
    1  存在 required 远端不可达
    2  配置错误 / 环境问题（如配置 JSON 损坏）
    3  无任何远端可检查（配置为空且仓库无 remote）—— 视为需要关注

## 跨平台

  · 只用标准库（json / subprocess / os / sys / time / shutil）
  · 不依赖 POSIX shell 语法，Windows 的 Git Bash / PowerShell 均可跑
  · 路径处理用 os.path，不硬编码分隔符
  · 清空代理环境变量，避免企业代理干扰（本仓库其他脚本同此做法）

用法
----
    python3 scripts/check_remotes.py                    # 用默认配置
    python3 scripts/check_remotes.py --config config/remotes.json
    python3 scripts/check_remotes.py --only-git         # 只查 git remote
    python3 scripts/check_remotes.py --only-config      # 只查配置文件
    python3 scripts/check_remotes.py --timeout 30       # 覆盖超时
    python3 scripts/check_remotes.py --quiet            # 只在失败时输出

## 定时执行示例

Linux/macOS（每天 09:00）:
    0 9 * * * cd /path/to/repo && python3 scripts/check_remotes.py >> /tmp/remotes.log 2>&1

Windows（任务计划程序，每天 09:00）:
    schtasks /create /tn "CheckRemotes" /tr "python3 D:\\repo\\scripts\\check_remotes.py" /sc daily /st 09:00
"""

# 本文件由 scripts/build_standalone.py 生成，内嵌了远端检查配置。
# 直接运行即可；如需改配置，用 --config 指定，或放一个 remotes.json 在同级目录。

import json
import os
import shutil
import subprocess
import sys
import time
from typing import Dict, List, Optional, Tuple


def _force_utf8_output() -> None:
    """
    强制 stdout/stderr 用 UTF-8。

    为什么必须有：Windows 控制台默认 GBK，本脚本输出含 ⚠ ✓ ✗ · → 等符号，
    GBK 编不出来会直接抛 UnicodeEncodeError 崩溃。
    这个问题**只在 PyInstaller 打包的 exe 下暴露** ——
    开发时用 python3 跑继承的是 UTF-8 环境，测不出来。
    实测：dist/check-remotes.exe --help 报
        UnicodeEncodeError: 'gbk' codec can't encode character '\u26a0'
    修法：重配输出流编码 + errors='replace' 兜底，
    保证任何符号在任何控制台都不会让程序崩掉。
    """
    for stream_name in ('stdout', 'stderr'):
        stream = getattr(sys, stream_name, None)
        if stream is None:
            continue
        try:
            stream.reconfigure(encoding='utf-8', errors='replace')
        except (AttributeError, ValueError, OSError):
            # 老版本 Python 无 reconfigure，或流被重定向且不支持 —— 不致命，跳过
            pass


_force_utf8_output()

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))


def _find_repo_root(start: str) -> str:
    """
    从 start 向上找含 .git 的目录；找不到就返回 start 的上级（兼容旧行为）。
    为什么要自动探测：本脚本可被拷到任意位置单独运行，
    此时「脚本上级目录」未必是 git 仓库根，硬编码会指错地方。
    """
    cur = start
    for _ in range(8):
        if os.path.isdir(os.path.join(cur, '.git')):
            return cur
        parent = os.path.dirname(cur)
        if parent == cur:
            break
        cur = parent
    return os.path.dirname(start)


ROOT = _find_repo_root(SCRIPT_DIR)


def _cfg_candidates() -> List[str]:
    """
    配置文件查找顺序（先找到先用）：
      1 显式 --config
      2 脚本同级目录下的 remotes.json      ← 单文件部署时放这里
      3 当前工作目录下的 remotes.json      ← 在任意目录调用时放这里
      4 仓库 config/remotes.json           ← 常规仓库布局
    这样脚本拷到哪都能找到自己的配置，不必依赖仓库结构。
    """
    return [
        os.path.join(SCRIPT_DIR, 'remotes.json'),
        os.path.join(os.getcwd(), 'remotes.json'),
        os.path.join(ROOT, 'config', 'remotes.json'),
    ]


def _fallback_candidates() -> List[str]:
    return [
        os.path.join(SCRIPT_DIR, 'remotes.example.json'),
        os.path.join(ROOT, 'config', 'remotes.example.json'),
    ]


DEFAULT_CFG = _cfg_candidates()[0]

# 保留用户环境的代理配置 —— 这一点与仓库其他脚本**有意相反**。
#
# 其他脚本（如 verify_all）清代理是为了让「本地服务连通性检查」不受代理干扰；
# 但本脚本问的是「远端是否可达」，远端本来就常常只能通过代理访问。
# 清掉代理会把「能通过代理访问」误判成「不可达」，方向正好错了。
#
# 实测证据：同一台机器、同一个不可达地址
#   带代理   10.15s
#   清代理   21.21s   ← 直连要等更久的重试
# 差异不是性能问题，是判定口径问题。
CLEAN_ENV = dict(os.environ)


# 内嵌的最小默认配置：仅在「没有任何外部配置文件」时使用。
# 目的是让单文件版拷到任意机器上也能启动、并给出明确指引，
# 而不是一句「配置文件不存在」就退出。
EMBEDDED_CFG = {
    'timeoutSeconds': 15,
    'useGitRemotes': True,
    'excludeGitRemotes': [],
    'remotes': [
        {
            'name': '说明示例-可删除',
            'url': 'file:///D:/tmp/example-remote.git',
            'required': False,
        },
    ],
}


def _rel(p: str) -> str:
    try:
        r = os.path.relpath(p)
        return r if not r.startswith('..') else p
    except Exception:
        return p


def load_config(path: str, use_fallback: bool = True,
                explicit: bool = False) -> Tuple[Optional[Dict], str]:
    """
    返回 (cfg, note)。失败抛 ValueError。

    explicit=True 表示用户用 --config 明确指定，此时**不做任何回退**：
      既不在多个候选位置间查找，也不回退到示例配置。
      原因：指定了路径却悄悄用别的文件，会让人误以为自己的配置没问题。实测踩过。
    """
    target = path
    note = ''

    if not explicit:
        # 未显式指定：按候选顺序找第一个存在的
        found = next((c for c in _cfg_candidates() if os.path.exists(c)), None)
        if found:
            target = found
            if found != path:
                note = '使用配置文件：%s' % _rel(found)
        elif use_fallback:
            fb = next((c for c in _fallback_candidates() if os.path.exists(c)), None)
            if fb:
                target = fb
                note = '未找到 remotes.json，回退到示例配置（%s）' % _rel(fb)
            else:
                # 没有任何外部配置 —— 用内嵌配置（remotes 为空 + useGitRemotes=true），
                # 脚本仍会去读 git remote，并在空时给出明确指引。
                return dict(EMBEDDED_CFG), '未找到配置文件，使用内嵌默认配置（仅检查 git remote）'
        else:
            return None, '配置文件不存在：%s' % path
    elif not os.path.exists(target):
        return None, '配置文件不存在：%s' % path
    try:
        with open(target, encoding='utf-8') as f:
            cfg = json.load(f)
    except json.JSONDecodeError as e:
        # 用 .format 而不是 %：e.msg 里可能含 % 号（如 "Expecting ',' delimiter"），
        # 用 % 拼接会抛 TypeError: not all arguments converted ——
        # 结果本该是人话报错，却变成脚本自身崩溃。实测踩过。
        raise ValueError('配置 JSON 解析失败（{0} 行 {1} 列）：{2}'.format(
            os.path.basename(target), e.lineno, e.msg))
    except Exception as e:
        raise ValueError('配置读取失败：%s: %s' % (type(e).__name__, e))
    if not isinstance(cfg, dict):
        raise ValueError('配置根节点必须是对象')
    return (cfg, note) if note else (cfg, '')


def git_remotes() -> List[Tuple[str, str]]:
    """读本仓库 git remote -v，返回 [(name, url)]，去重。"""
    r = subprocess.run(
        ['git', '-c', 'core.quotepath=false', 'remote', '-v'],
        cwd=ROOT if os.path.isdir(ROOT) else None, capture_output=True, text=True,
        encoding='utf-8', errors='replace', env=CLEAN_ENV)
    if r.returncode != 0:
        return []
    seen = {}
    for line in (r.stdout or '').split('\n'):
        parts = line.split()
        if len(parts) >= 2:
            name, url = parts[0], parts[1]
            # 同名 fetch/push 两行只留一个
            seen.setdefault(name, url)
    return list(seen.items())


def check_one(name: str, url: str, timeout: int) -> Dict:
    """
    用 git ls-remote 做真实握手。
    返回 dict: {name, url, ok, elapsed, reason, detail}
    """
    t0 = time.time()
    try:
        # 不加 --exit-code：它会让「仓库可连但没有任何 ref」返回 2，
        # 被误判为失败。实测确认：
        #   空仓库 + --exit-code → 退出码 2
        #   空仓库 不带该参数    → 退出码 0
        # 本脚本只关心「能否连上」，不关心里面有没有分支，故不加。
        # 给 git 自身也设超时，不做 subprocess 单方面 kill。
        # 实测：只靠 subprocess timeout=6，实际耗时 21s ——
        # git 内部有重试与连接分段超时，被 kill 前已经耗掉几轮。
        # 用 GIT_HTTP_LOW_SPEED_* 让它自己更早放弃，两处配合才准。
        env = dict(CLEAN_ENV)
        env['GIT_TERMINAL_PROMPT'] = '0'          # 禁止卡在交互式密码输入
        env['GIT_SSH_COMMAND'] = 'ssh -o BatchMode=yes -o ConnectTimeout=%d' % max(1, timeout)
        # 实测：环境变量 GIT_HTTP_LOW_SPEED_* 在 Windows 上不生效（仍耗 21s），
        # 必须用 -c 传 git 配置才有效（降到约 10s）。两者都设，取更早放弃的那个。
        # 注意：即便设了 3s，实测仍有约 10s 的固定开销（DNS + TCP 重试），
        # 这是 git/curl 的行为，脚本层无法再压缩。
        git_cfg = [
            'git',
            '-c', 'http.connectTimeout=%d' % max(1, timeout),
            '-c', 'http.lowSpeedLimit=1',
            '-c', 'http.lowSpeedTime=%d' % max(1, timeout),
        ]
        r = subprocess.run(
            git_cfg + ['ls-remote', url],
            capture_output=True, text=True, encoding='utf-8',
            errors='replace', timeout=timeout + 5, env=env)
        elapsed = time.time() - t0
        if r.returncode == 0:
            return {'name': name, 'url': url, 'ok': True,
                    'elapsed': elapsed, 'reason': '', 'detail': ''}
        # 取 stderr 首行作为原因，去掉 git 前缀噪声
        err = (r.stderr or '').strip().split('\n')
        first = err[0].strip() if err else ''
        reason = classify(err, r.returncode)
        return {'name': name, 'url': url, 'ok': False,
                'elapsed': elapsed, 'reason': reason,
                'detail': first[:160]}
    except subprocess.TimeoutExpired:
        return {'name': name, 'url': url, 'ok': False,
                'elapsed': time.time() - t0,
                'reason': '超时（%ss 内无响应）' % timeout, 'detail': ''}
    except FileNotFoundError:
        return {'name': name, 'url': url, 'ok': False,
                'elapsed': 0, 'reason': 'git 命令不存在', 'detail': ''}
    except Exception as e:
        return {'name': name, 'url': url, 'ok': False,
                'elapsed': time.time() - t0,
                'reason': '异常：%s' % type(e).__name__, 'detail': str(e)[:160]}


def classify(err_lines: List[str], code: int) -> str:
    """把 git 的报错归类，给出人话原因。"""
    blob = ' '.join(err_lines).lower()
    if 'does not appear to be a git repository' in blob or 'not a git repository' in blob:
        return '地址不是有效的 git 仓库'
    if 'could not resolve host' in blob or 'name or service not known' in blob:
        return '域名解析失败（DNS）'
    if 'permission denied' in blob or 'authentication failed' in blob:
        return '认证失败（凭据/密钥）'
    if 'connection refused' in blob:
        return '连接被拒绝（端口未开放）'
    if 'connection timed out' in blob or 'timed out' in blob:
        return '连接超时'
    if 'no such file or directory' in blob:
        return '本地路径不存在'
    if 'repository not found' in blob:
        return '仓库不存在或无访问权限'
    # 代理相关：企业网络里最常见的一类
    if 'connect tunnel failed' in blob:
        return '代理无法建立隧道（目标可能不可达，或代理不放行该域名）'
    if 'proxy' in blob and ('502' in blob or '407' in blob or '403' in blob):
        return '代理拒绝或无法转发请求'
    if 'unable to access' in blob:
        return '无法访问（网络或地址问题）'
    return '检查失败（git 退出码 %d）' % code


USAGE = '''用法：check-remotes [选项]

检查配置的 git 远端是否可访问。

选项：
  --config PATH    指定配置文件（默认依次找：同级 remotes.json、
                   当前目录 remotes.json、仓库 config/remotes.json）
  --only-git       只检查本仓库 git remote -v 里配置的远端
  --only-config    只检查配置文件里的远端（不回退到示例配置）
  --timeout N      单个远端超时秒数（默认取配置，其次 15）
  --quiet          只在异常时输出
  -h, --help       显示本帮助

退出码：
  0  全部正常（或有可选远端异常但无必达项失败）
  1  有必须可达的远端检查失败
  2  配置或参数错误
  3  没有任何可检查的远端

示例：
  check-remotes
  check-remotes --config /etc/remotes.json
  check-remotes --quiet
  check-remotes --only-git --timeout 30
'''


def main() -> int:
    args = sys.argv[1:]

    # --help 必须先于一切：即使其他参数写错，也先给帮助
    # 另外 PyInstaller 打包的 exe 冒烟测试也靠 --help 判定产物是否可用，
    # 没有它就无法确认 exe 真的能运行。
    if '-h' in args or '--help' in args:
        print(USAGE)
        return 0

    quiet = '--quiet' in args

    # 解析参数
    cfg_path = DEFAULT_CFG
    explicit_cfg = False
    if '--config' in args:
        explicit_cfg = True
        i = args.index('--config')
        if i + 1 >= len(args):
            print('[FAIL] --config 后需要跟路径')
            return 2
        raw = args[i + 1]
        if os.path.isabs(raw):
            cfg_path = raw
        else:
            # 相对路径的基准：先按**当前工作目录**解析（符合用户直觉），
            # 不存在再退回脚本所属仓库根。
            # 曾直接 join(ROOT)，在非仓库场景（单文件部署）会指到别的目录，
            # 报「配置文件不存在」——而文件明明就在当前目录。实测踩过。
            cand = os.path.join(os.getcwd(), raw)
            cfg_path = cand if os.path.exists(cand) else os.path.join(ROOT, raw)

    only_git = '--only-git' in args
    only_cfg = '--only-config' in args

    # 未知参数直接报错。拼错的参数若被静默忽略，用户会以为检查跑过了，
    # 实际用的是默认设置 —— 比报错更危险。
    KNOWN = {'--config', '--only-git', '--only-config', '--timeout',
             '--quiet', '-h', '--help', '--merge-check', '--list', '--stats', '--all'}
    unknown = []
    skip = False
    for a in args:
        if skip:
            skip = False
            continue
        if a in ('--config', '--timeout'):
            skip = True
            continue
        if a not in KNOWN:
            unknown.append(a)
    if unknown:
        print('[FAIL] 未知参数：%s' % ' '.join(unknown))
        print('       用 --help 查看可用参数。')
        return 2

    if not shutil.which('git'):
        print('[FAIL] 未找到 git 命令，无法检查远端')
        return 2

    cfg = {}
    note = ''
    if not only_git:
        try:
            # --only-config 表示「只查配置文件」，此时不该悄悄回退到示例配置
            # （曾踩过：指定一个不存在的配置，脚本回退到 example 并报 PASS，
            #  让人误以为自己的配置没问题）
            cfg, note = load_config(cfg_path, use_fallback=not only_cfg,
                                   explicit=bool(explicit_cfg))
        except ValueError as e:
            print('[FAIL] %s' % e)
            return 2
        if cfg is None:
            print('[FAIL] %s' % note)
            return 2
        if note and not quiet:
            print('[提示] %s' % note)

    cfg = cfg or {}
    timeout = int(cfg.get('timeoutSeconds', 15))
    if '--timeout' in args:
        i = args.index('--timeout')
        try:
            timeout = int(args[i + 1])
        except (IndexError, ValueError):
            print('[FAIL] --timeout 后需要跟整数秒')
            return 2

    # 组装待检列表
    targets = []
    if not only_git:
        for item in cfg.get('remotes', []) or []:
            if not isinstance(item, dict):
                continue
            url = (item.get('url') or '').strip()
            if not url:
                continue
            targets.append({
                'name': item.get('name') or url,
                'url': url,
                'required': bool(item.get('required', True)),
                'source': 'config',
            })

    if not only_cfg and cfg.get('useGitRemotes', True):
        exclude = set(cfg.get('excludeGitRemotes') or [])
        existing = {t['url'] for t in targets}
        for name, url in git_remotes():
            if name in exclude or url in existing:
                continue
            targets.append({'name': name, 'url': url,
                            'required': True, 'source': 'git'})

    if not targets:
        print('')
        print('⚠  没有可检查的远端。')
        reasons = []
        if only_git:
            reasons.append('本次只查 git remote（--only-git），而它为空')
        elif only_cfg:
            reasons.append('本次只查配置文件（--only-config），而 remotes 为空')
        else:
            reasons.append('配置文件里 remotes 为空')
            if not cfg.get('useGitRemotes', True):
                reasons.append('配置里 useGitRemotes=false，未并入 git remote')
            elif not git_remotes():
                reasons.append('本仓库 `git remote -v` 也没有配置')
        for r in reasons:
            print('  · %s' % r)
        print('  上线前应至少配一个远端。')
        return 3

    if not quiet:
        print('%s' % ('=' * 66))
        print('远端可达性检查 · %d 个目标 · 超时 %ss' % (len(targets), timeout))
        print('%s' % ('=' * 66))

    results = []
    for t in targets:
        r = check_one(t['name'], t['url'], timeout)
        r['required'] = t['required']
        r['source'] = t['source']
        results.append(r)
        if quiet and r['ok']:
            continue
        flag = '正常' if r['ok'] else '异常'
        src = '配置' if t['source'] == 'config' else 'git '
        print('')
        print('  [%s] %-14s %s' % (flag, r['name'], r['url']))
        print('         来源 %s · 耗时 %.2fs' % (src, r['elapsed']))
        if not r['ok']:
            need = '必须可达' if r['required'] else '可选'
            print('         原因 %s（%s）' % (r['reason'], need))
            if r['detail']:
                print('         详情 %s' % r['detail'])

    ok_n = sum(1 for r in results if r['ok'])
    bad_req = [r for r in results if not r['ok'] and r['required']]
    bad_opt = [r for r in results if not r['ok'] and not r['required']]

    print('')
    print('-' * 66)
    print('汇总：共 %d 个 · 正常 %d · 异常 %d（必须 %d / 可选 %d）'
          % (len(results), ok_n, len(results) - ok_n, len(bad_req), len(bad_opt)))

    if bad_req:
        print('')
        print('✗ 有 %d 个必须可达的远端检查失败，需要处理：' % len(bad_req))
        for r in bad_req:
            print('    - %s  %s' % (r['name'], r['reason']))
        print('')
        print('  排查顺序：')
        print('    1) 地址是否写错（git remote set-url 或改配置文件）')
        print('    2) 网络是否可达（域名能否解析、端口是否开放）')
        print('    3) 凭据是否有效（SSH key / token / 账号）')
        return 1

    if bad_opt:
        print('')
        print('⚠ 有 %d 个可选远端不可达（不影响判定，但建议确认是否有意为之）'
              % len(bad_opt))

    if not quiet:
        print('')
        if ok_n == 0:
            print('⚠ 没有可正常连通的远端（必达项 0 个，故未判 FAIL）')
        else:
            print('✓ 全部必须可达的远端均正常')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print('')
        print('已中断')
        sys.exit(130)
