#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
etw_cpu_profile_20261219.py · ETW CPU Sampling 采集 + 解析一体化（Windows / 管理员）

用法
----
  python scripts/etw_cpu_profile_20261219.py capture --seconds 15
  python scripts/etw_cpu_profile_20261219.py report  <csv>
  python scripts/etw_cpu_profile_20261219.py cleanup --outdir logs/etw

capture 参数
------------
  --seconds 10..20   采样时长（默认 15）
  --outdir  logs/etw 产物目录（etl、csv）
  --top     10       报告 Top N
  --report  output/etw_cpu_report_20261219.md
  --keep-csv         保留 tracerpt 的 CSV（默认删，约 30 s 采样 → ~900 MB）
  --no-parse         只采集不解析

capture 流程（2026-12-19 实测）
-------------------------------
  1. 管理员检查（wpr 需要）
  2. `wpr.exe -start CPU -filemode`   ← CPU 采样 profile（含 SampledProfile + StackWalk + Image）
  3. 等 --seconds
  4. 停止：
     a. 首选 `wpr.exe -stop <out.etl>`
     b. 本机实测 wpr -stop 会报 0x80010106（COM 线程模式），失败则自动降级：
         `logman stop "WPR_initiated_WprApp_WPR System Collector" -ets`
         `logman stop "WPR_initiated_WprApp_WPR Event Collector" -ets`
        然后从 %TEMP% 拷出这两个 collector 的 .etl 到 outdir（System 那份含采样/栈）
        最后 `wpr.exe -cancel` 清掉 WPR 状态
  5. `tracerpt <etl> -o <csv> -of CSV -y` 转 CSV
  6. 调 etw_cpu_report_20261219.py 生成 md+json 报告

报告格式（由 etw_cpu_report_20261219.py 产出）
---------------------------------------------
  md： 1 按进程（PID/进程名/样本/占比）
       2 按线程（TID/PID/进程/样本/占比）
       3 按模块（self 采样）
       4 热点函数（模块+偏移，self 采样）
       5 热点调用栈（模块+偏移，前 10 帧，Top N）
       6 备注（无 PDB 符号）
       7 热点线程的栈（Top2 线程各 Top5）
  json：totalSamples/topPid/topTid/topModuleSelf/topFuncSelf

限制
----
  · 无 PDB：函数名只到 模块+偏移；要源码级函数名需 WPA/xperf 或 dbghelp+符号服务器
  · 非映射地址（JIT/动态代码）记 '?'
"""
import argparse
import ctypes
import io
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SYS_ETL = os.path.join(os.environ.get('TEMP', tempfile.gettempdir()),
                       'WPR_initiated_WprApp_WPR System Collector.etl')
EVT_ETL = os.path.join(os.environ.get('TEMP', tempfile.gettempdir()),
                       'WPR_initiated_WprApp_WPR Event Collector.etl')
SESS_SYS = 'WPR_initiated_WprApp_WPR System Collector'
SESS_EVT = 'WPR_initiated_WprApp_WPR Event Collector'


def is_admin():
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def run(cmd, timeout=600):
    p = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=timeout)
    return p


def capture(args):
    if not sys.platform.startswith('win'):
        print('仅支持 Windows')
        return 2
    if not is_admin():
        print('需要管理员权限（wpr/logman 启停 ETW 会话）')
        return 2
    wpr = shutil.which('wpr.exe') or r'C:\Windows\System32\wpr.exe'
    lm = shutil.which('logman.exe') or r'C:\Windows\System32\logman.exe'
    tr = shutil.which('tracerpt.exe') or r'C:\Windows\System32\tracerpt.exe'
    if not os.path.exists(wpr):
        print('缺 wpr.exe（Windows Performance Recorder，Win10+ 自带）')
        return 2

    outdir = args.outdir if os.path.isabs(args.outdir) else os.path.join(ROOT, args.outdir)
    os.makedirs(outdir, exist_ok=True)
    stamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    etl = os.path.join(outdir, 'etw_cpu_%s.etl' % stamp)

    print('[1/4] wpr -start CPU -filemode  (采样 %ds)' % args.seconds)
    r = run([wpr, '-start', 'CPU', '-filemode'], timeout=60)
    if r.returncode != 0:
        print('启动失败 rc=%s %s' % (r.returncode, (r.stderr or r.stdout)[-300:]))
        return 1
    time.sleep(args.seconds)

    print('[2/4] 停止采样')
    # 停止顺序：先 logman 停（本机 wpr -stop 会 0x80010106 且**失败即清掉会话/临时 etl**，
    # 所以绝不能先叫 wpr -stop）；logman 停到就取 %TEMP% 的 collector etl；否则再 wpr -stop。
    sample_etl = None
    stopped = 0
    for nm in (SESS_SYS, SESS_EVT):
        rr = run([lm, 'stop', nm, '-ets'], timeout=60)
        ok = rr.returncode == 0
        stopped += 1 if ok else 0
        print('     logman stop %s → %s' % (nm.split('WPR ')[-1], 'ok' if ok else 'rc=%s' % rr.returncode))
    time.sleep(2)
    if stopped:
        if os.path.exists(SYS_ETL):
            dst = etl if not os.path.exists(etl) else os.path.join(outdir, 'etw_cpu_%s_system.etl' % stamp)
            shutil.copy2(SYS_ETL, dst)
            sample_etl = dst
            print('     已取回 System Collector → %s (%d bytes)' % (dst, os.path.getsize(dst)))
        if os.path.exists(EVT_ETL):
            dst2 = os.path.join(outdir, 'etw_cpu_%s_event.etl' % stamp)
            shutil.copy2(EVT_ETL, dst2)
            print('     已取回 Event Collector  → %s (%d bytes)' % (dst2, os.path.getsize(dst2)))
        run([wpr, '-cancel'], timeout=60)
    else:
        print('     logman 未停到会话 → 试 wpr -stop')
        r = run([wpr, '-stop', etl], timeout=300)
        if r.returncode == 0 and os.path.exists(etl) and os.path.getsize(etl) > 0:
            print('     wpr -stop 成功：', etl, os.path.getsize(etl), 'bytes')
            sample_etl = etl
        else:
            print('     wpr -stop 也失败（rc=%s %s）' % (r.returncode, (r.stderr or '').strip()[:80]))
    if not sample_etl or not os.path.exists(sample_etl):
        print('未得到 ETL（采样失败）')
        return 1

    print('[3/4] tracerpt 转 CSV')
    csv = os.path.splitext(sample_etl)[0] + '.csv'
    t0 = time.time()
    r = run([tr, sample_etl, '-o', csv, '-of', 'CSV', '-y'], timeout=1200)
    print('     rc=%s 用时 %.1fs size=%s' % (r.returncode, time.time() - t0, os.path.getsize(csv) if os.path.exists(csv) else 'NA'))
    if not os.path.exists(csv):
        print('tracerpt 失败：', (r.stderr or r.stdout)[-200:])
        return 1

    if args.no_parse:
        print('完成（--no-parse）:', sample_etl, csv)
        return 0

    print('[4/4] 生成报告')
    rep = args.report if os.path.isabs(args.report) else os.path.join(ROOT, args.report)
    os.makedirs(os.path.dirname(rep), exist_ok=True)
    cmd = [sys.executable, os.path.join(HERE, 'etw_cpu_report_20261219.py'), csv,
           '--top', str(args.top), '--out', rep]
    # 有本地 PDB 符号库就带上（logs/symbols_store；dbghelp 读本地 PDB 补函数名）
    symdir = os.path.join(os.path.dirname(outdir), 'symbols_store')
    if os.path.isdir(symdir):
        cmd += ['--symbols', symdir]
    r = subprocess.run(cmd, capture_output=True, text=True)
    print('     ', r.stdout.strip() or r.stderr.strip()[-300:])
    if not args.keep_csv:
        try:
            os.remove(csv); print('     已删除 CSV（--keep-csv 可保留）')
        except OSError:
            pass
    return 0 if r.returncode == 0 else 1


def report(args):
    csv = args.csv if os.path.isabs(args.csv) else os.path.join(ROOT, args.csv)
    rep = args.report if os.path.isabs(args.report) else os.path.join(ROOT, args.report)
    r = subprocess.run([sys.executable, os.path.join(HERE, 'etw_cpu_report_20261219.py'), csv,
                        '--top', str(args.top), '--out', rep], capture_output=True, text=True)
    print(r.stdout.strip() or r.stderr.strip()[-400:])
    return r.returncode


def cleanup(args):
    """清理：残留会话 + WPR 临时 etl + 本目录的 csv 等。只删本工具目录（logs/etw）与 WPR temp etl。"""
    wpr = shutil.which('wpr.exe') or r'C:\Windows\System32\wpr.exe'
    lm = shutil.which('logman.exe') or r'C:\Windows\System32\logman.exe'
    print('取消 WPR：', run([wpr, '-cancel'], timeout=60).returncode)
    for s in (SESS_SYS, SESS_EVT):
        run([lm, 'stop', s, '-ets'], timeout=60)
    for p in (SYS_ETL, EVT_ETL):
        try:
            if os.path.exists(p):
                os.remove(p); print('删临时：', p)
        except OSError as e:
            print('删不掉 %s: %s' % (p, e))
    outdir = args.outdir if os.path.isabs(args.outdir) else os.path.join(ROOT, args.outdir)
    if os.path.isdir(outdir):
        for fn in os.listdir(outdir):
            if fn.endswith('.csv'):
                try:
                    os.remove(os.path.join(outdir, fn)); print('删 csv：', fn)
                except OSError:
                    pass
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest='cmd')

    c = sub.add_parser('capture')
    c.add_argument('--seconds', type=int, default=15)
    c.add_argument('--outdir', default='logs/etw')
    c.add_argument('--top', type=int, default=10)
    c.add_argument('--report', default='output/etw_cpu_report_20261219.md')
    c.add_argument('--keep-csv', action='store_true')
    c.add_argument('--no-parse', action='store_true')

    r = sub.add_parser('report'); r.add_argument('csv'); r.add_argument('--top', type=int, default=10)
    r.add_argument('--report', default='output/etw_cpu_report_20261219.md')

    q = sub.add_parser('cleanup'); q.add_argument('--outdir', default='logs/etw')

    a = ap.parse_args()
    if a.cmd == 'capture':
        return capture(a)
    if a.cmd == 'report':
        return report(a)
    if a.cmd == 'cleanup':
        return cleanup(a)
    ap.print_help()
    return 0


if __name__ == '__main__':
    sys.exit(main())
