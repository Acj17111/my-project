#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
etw_cpu_report_20261219.py · 解析 WPR CPU 采样 ETL 的 tracerpt CSV，输出 CPU 热点报告

输入（由 tracerpt 生成，字段见下）：
  tracerpt system_collector.etl -o system_collector.csv -of CSV -y

CSV 字段（tracerpt CSV，第 0 列事件名）：
  Image, DCStart/Load : [19]=ImageBase  [20]=ImageSize  [32]=全路径
  Process, DCStart    : [20]=PID(hex)  [21]=PPID  [27]=进程名（带引号）
  PerfInfo, SampleProf: [19]=InstructionPointer  [20]=ThreadId（CPU 采样点）
  StackWalk, Stack    : [19]=时间戳    [20]=PID(0x..)  [21]=TID   [22..]=栈帧（[22]≈采样 IP）

输出：
  --out  报告 md（默认 docs 之外：output/etw_cpu_report_20261219.md）
  --json 同目录同名的 .json 汇总

限制（脚本会写进报告）：
  · 无 PDB 符号：函数名只能给 `模块!+0x偏移`（导出符号也无从查），不是源码级函数名
  · 采样点为 WPR CPU 配置（SampledProfile）；内核态/空闲样本会落在 ntoskrnl/ntkrnlmp 等
"""
import argparse
import collections
import io
import json
import os
import re
import sys

NUM_RE = re.compile(r'^-?\d+(\.\d+)?$')


def hexint(s):
    try:
        return int(s, 16) if s.lower().startswith('0x') else int(s)
    except Exception:
        return None


def unquote(s):
    s = s.strip()
    if len(s) >= 2 and s[0] == '"' and s[-1] == '"':
        s = s[1:-1]
    return s.replace('\\\\', '\\')


class Images:
    """地址 → 模块名：按 Image DCStart/Load 收集（base, size, name）。"""

    def __init__(self):
        self._l = []  # (base, base+size, name)

    def add(self, base, size, path):
        name = os.path.basename(path.replace('\\', '/'))
        self._l.append((base, base + max(size, 0x1000), name))

    def find(self, addr):
        # 线性查找（样本量 79k × 模块数 数千 → 先排好区间再 bisect 更稳）
        return None

    def finalize(self):
        self._l.sort()
        self._bases = [x[0] for x in self._l]

    def lookup(self, addr):
        import bisect
        i = bisect.bisect_right(self._bases, addr) - 1
        if i >= 0:
            b, e, n = self._l[i]
            if b <= addr < e:
                return n, addr - b
        return None, 0


def parse(csv_path):
    images = Images()
    proc_names = {}
    samples = []          # [(tid, ip)]
    sw_by_key = collections.defaultdict(list)  # (tid, frame0) -> [frames...]
    tid2pid = {}
    with io.open(csv_path, encoding='utf-8', errors='replace') as f:
        f.readline()  # header
        for line in f:
            if not line:
                continue
            name = line.split(',', 1)[0].strip().strip('"')
            if name == 'Image':
                p = [x.strip() for x in line.rstrip('\n').split(',')]
                if len(p) > 32:
                    base = hexint(p[19]); size = hexint(p[20])
                    if base is not None and size is not None:
                        path = unquote(p[32])
                        if path:
                            images.add(base, size, path)
            elif name == 'Process':
                p = [x.strip() for x in line.rstrip('\n').split(',')]
                if len(p) > 27:
                    pid = hexint(p[20])
                    nm = unquote(p[27])
                    if pid is not None and nm:
                        proc_names[pid] = nm
            elif name == 'PerfInfo':
                p = [x.strip() for x in line.rstrip('\n').split(',')]
                if len(p) >= 21 and 'SampleProf' in p[1]:
                    ip = hexint(p[19]); tid = hexint(p[20])
                    if ip is not None and tid is not None:
                        samples.append((tid, ip))
            elif name == 'StackWalk':
                p = [x.strip() for x in line.rstrip('\n').split(',')]
                if len(p) > 22 and p[1].strip() == 'Stack':
                    pid = hexint(p[20]); tid = hexint(p[21])
                    if pid is not None and tid is not None:
                        tid2pid.setdefault(tid, pid)
                    frames = []
                    for x in p[22:]:
                        a = hexint(x)
                        if a is None:
                            break
                        frames.append(a)
                    if frames and tid is not None:
                        sw_by_key[(tid, frames[0])].append(frames)
    images.finalize()
    return images, proc_names, samples, sw_by_key, tid2pid


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('csv')
    ap.add_argument('--top', type=int, default=12)
    ap.add_argument('--out', default=None)
    ap.add_argument('--json', default=None)
    a = ap.parse_args()

    images, proc_names, samples, sw_by_key, tid2pid = parse(a.csv)
    total = len(samples)

    per_pid = collections.Counter()
    per_tid = collections.Counter()
    self_mod = collections.Counter()
    self_fn = collections.Counter()     # (module, offset)
    incl_mod = collections.Counter()
    stacks = collections.Counter()      # tuple(frames) → count
    thread_stacks = collections.defaultdict(collections.Counter)

    by_key_iter = {}
    for (tid, ip) in samples:
        pid = tid2pid.get(tid, -1)
        per_pid[pid] += 1
        per_tid[tid] += 1
        m, off = images.lookup(ip)
        self_mod[m or '?'] += 1
        if m:
            self_fn[(m, off)] += 1
        # 取一条栈（同 (tid, frame0) 的第一个即可；重复只计一次采样）
        lst = sw_by_key.get((tid, ip))
        if lst:
            fr = lst[0]
            mods = []
            for ad in fr:
                mm, _ = images.lookup(ad)
                mods.append(mm or '?')
            incl_mod.update(set(mods))
            key = tuple('%s+0x%X' % (images.lookup(ad)[0] or '?', images.lookup(ad)[1]) for ad in fr[:10])
            stacks[key] += 1
            thread_stacks[tid][key] += 1

    def pname(pid):
        return proc_names.get(pid, '?')

    lines = []
    L = lines.append
    L('# ETW CPU 采样报告（2026-12-19 采集）')
    L('')
    L('- 数据：`%s`（WPR CPU profile 经 tracerpt 转 CSV 后本脚本解析）' % os.path.basename(a.csv))
    L('- 样本总量：**%d** 个 SampleProf 采样点；已关联栈：%d' % (total, sum(stacks.values())))
    L('- 符号：无 PDB，函数以 `模块+0x偏移` 表示')
    L('')
    L('## 1. 按进程（Top %d）' % a.top)
    L('')
    L('| # | PID | 进程 | 样本 | 占比 |')
    L('|---|---|---|---|---|')
    for pid, c in per_pid.most_common(a.top):
        L('| %d | %d | %s | %d | %.1f%% |' % (per_pid.most_common(a.top).index((pid, c)) + 1, pid, pname(pid), c, 100.0 * c / max(total, 1)))
    L('')
    L('## 2. 按线程（Top %d）' % a.top)
    L('')
    L('| # | TID | PID | 进程 | 样本 | 占比 |')
    L('|---|---|---|---|---|---|')
    for i, (tid, c) in enumerate(per_tid.most_common(a.top), 1):
        L('| %d | %d | %d | %s | %d | %.1f%% |' % (i, tid, tid2pid.get(tid, -1), pname(tid2pid.get(tid, -1)), c, 100.0 * c / max(total, 1)))
    L('')
    L('## 3. 按模块（自采样 self，Top %d）' % a.top)
    L('')
    L('| # | 模块 | 样本 | 占比 |')
    L('|---|---|---|---|')
    for i, (m, c) in enumerate(self_mod.most_common(a.top), 1):
        L('| %d | %s | %d | %.1f%% |' % (i, m, c, 100.0 * c / max(total, 1)))
    L('')
    L('## 4. 热点函数（模块+偏移，Top %d）' % a.top)
    L('')
    L('| # | 模块 | 偏移 | 样本 | 占比 |')
    L('|---|---|---|---|---|')
    for i, ((m, off), c) in enumerate(self_fn.most_common(a.top), 1):
        L('| %d | %s | 0x%X | %d | %.1f%% |' % (i, m, off, c, 100.0 * c / max(total, 1)))
    L('')
    L('## 5. 热点调用栈（采样点：模块+偏移，前 10 帧，Top %d）' % a.top)
    L('')
    for i, (st, c) in enumerate(stacks.most_common(a.top), 1):
        L('%d. x%d（%.1f%%）：`%s`' % (i, c, 100.0 * c / max(total, 1), ' → '.join(st)))
    L('')
    L('## 6. 备注')
    L('')
    L('- 调用栈帧由 `StackWalk` 事件给出（帧 0 = 采样 IP）；已按 (TID, 帧 0) 与 `SampleProf` 配对。')
    L('- 未解析 PDB 符号：函数名需 `xperf`/WPA 或 dbghelp + 符号服务器；本脚本只输出模块+偏移。')
    L('- 采样为系统级（全核）：含空闲线程（Idle）与内核态样本，解读占比时请结合进程视角。')
    L('')
    L('## 7. 热点线程的栈（Top 2 线程，各 Top 5）')
    L('')
    for tid, c in per_tid.most_common(2):
        L('### TID %d（PID %d %s，样本 %d）' % (tid, tid2pid.get(tid, -1), pname(tid2pid.get(tid, -1)), c))
        L('')
        for i, (st, cc) in enumerate(thread_stacks[tid].most_common(5), 1):
            L('%d. x%d：`%s`' % (i, cc, ' → '.join(st)))
        L('')

    out_md = a.out or os.path.join('output', 'etw_cpu_report_20261219.md')
    with io.open(out_md, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines) + '\n')
    summary = {
        'totalSamples': total,
        'topPid': [{'pid': p, 'name': pname(p), 'samples': c} for p, c in per_pid.most_common(a.top)],
        'topTid': [{'tid': t, 'pid': tid2pid.get(t, -1), 'samples': c} for t, c in per_tid.most_common(a.top)],
        'topModuleSelf': [{'module': m, 'samples': c} for m, c in self_mod.most_common(a.top)],
        'topFuncSelf': [{'module': m, 'offset': hex(off), 'samples': c} for (m, off), c in self_fn.most_common(a.top)],
    }
    out_json = a.json or os.path.splitext(out_md)[0] + '.json'
    with io.open(out_json, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print('wrote', out_md, out_json, 'samples', total)
    return 0


if __name__ == '__main__':
    sys.exit(main())
