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
    """地址 → 模块名：按 Image DCStart/Load 收集（base, size, name）。

    注意嵌套：WorkBuddy-app.exe 等巨型 exe 的地址范围内还会加载小 DLL（实测 0x7FF7445F0000
    跨 208 MB，里面嵌着 HiConnectivityService 的 DLL）。纯按「base ≤ addr 的最后一个」会
    被小模块遮蔽 → 落进 '?'。所以拆成 small（≤64 MB）/ huge（>64 MB）两条：先按 small 精确
    命中，未命中再退到 huge；同 base 多条用去重后的 (base,end,name)。
    """

    SMALL_LIMIT = 64 * 1024 * 1024

    def __init__(self):
        self._seen = set()
        self._small = []
        self._huge = []
        self._paths = {}    # name → [原样 Image 路径]
        self._base = {}     # name → 第一个 base（兼容旧用法）
        self._inst = {}     # name → {(base,end): path}（同名多实例：ntdll 32/64 位）

    def add(self, base, size, path):
        name = os.path.basename(path.replace('\\', '/'))
        end = base + max(size, 0x1000)
        self._paths.setdefault(name, []).append(path)
        self._base.setdefault(name, base)
        self._inst.setdefault(name, {})[(base, end)] = path
        k = (base, end, name)
        if k in self._seen:
            return
        self._seen.add(k)
        (self._small if (end - base) <= self.SMALL_LIMIT else self._huge).append((base, end, name))

    def paths_of(self, name):
        return self._paths.get(name, [])

    def base_of(self, name):
        return self._base.get(name)

    def path_for(self, name, base):
        for (b, _e), p in self._inst.get(name, {}).items():
            if b == base:
                return p
        return None

    def finalize(self):
        for lst in (self._small, self._huge):
            lst.sort()
        self._sb = [x[0] for x in self._small]
        self._hb = [x[0] for x in self._huge]

    def _hit(self, lst, bases, addr):
        import bisect
        i = bisect.bisect_right(bases, addr) - 1
        if i >= 0:
            b, e, n = lst[i]
            if b <= addr < e:
                return n, addr - b
        return None, 0

    def lookup(self, addr):
        n, off = self._hit(self._small, self._sb, addr)
        if n:
            return n, off
        return self._hit(self._huge, self._hb, addr)


def _to_win_path(p):
    """Image 事件路径（\\Device\\HarddiskVolumeN\\... 或 \\SystemRoot\\...）→ 本机可读路径。"""
    p = p.replace('/', '\\')
    if p.startswith('\\\\?\\'):
        p = p[4:]
    low = p.lower()
    if low.startswith('\\device\\harddiskvolume'):
        parts = p.split('\\', 3)
        if len(parts) > 3:
            tail = '\\' + parts[3]
            for d in 'CDEFGHIJKLMNOPQRSTUVWXYZ':
                c = d + ':' + tail
                if os.path.exists(c):
                    return c
    if low.startswith('\\systemroot\\'):
        return os.path.join(os.environ.get('SystemRoot', r'C:\Windows'), p[len('\\systemroot\\'):])
    if os.path.exists(p):
        return p
    b = os.path.basename(p)
    for c in (os.path.join(os.environ.get('SystemRoot', r'C:\Windows'), 'System32', b),
              os.path.join(os.environ.get('SystemRoot', r'C:\Windows'), 'System32', 'drivers', b)):
        if os.path.exists(c):
            return c
    return p


class Symbolizer:
    """模块+偏移 → 函数名（dbghelp.dll + 本地 PDB 符号库，目录布局 <pdb>\\<GUIDAGE>\\<pdb>）。

    本机没有 WPA/xperf（全盘搜过、Store 也无），但 dbghelp 可以读同款 PDB（符号服务器同一份
    来源）。指向的符号目录里没有对应 PDB 的模块，resolve() 返回 None → 报告仍显示 `模块+0x偏移`。
    ⚠️ 本机 System32 无 symsrv.dll（dbghelp 无法自己联网下符号），所以符号需预先放到本地目录。
    """

    MAX_DISP = 0x2000  # 超过这个位移的多半是导出兜底（非 PDB 函数符号），不采信

    def __init__(self, symdir, images):
        self.symdir = os.path.abspath(symdir)
        self.images = images
        self.argv = None
        self._loaded = {}
        self._cache = {}
        self.dbg = None
        try:
            import ctypes
            from ctypes import wintypes

            class _SI(ctypes.Structure):
                _fields_ = [
                    ('SizeOfStruct', wintypes.ULONG), ('TypeIndex', wintypes.ULONG),
                    ('Reserved', ctypes.c_ulonglong * 2), ('Index', wintypes.ULONG),
                    ('Size', wintypes.ULONG), ('ModBase', ctypes.c_ulonglong),
                    ('Flags', wintypes.ULONG), ('Value', ctypes.c_ulonglong),
                    ('Address', ctypes.c_ulonglong), ('Register', wintypes.ULONG),
                    ('Scope', wintypes.ULONG), ('Tag', wintypes.ULONG),
                    ('NameLen', wintypes.ULONG), ('MaxNameLen', wintypes.ULONG),
                    ('Name', ctypes.c_char * 300),
                ]

            self._ct, self._wt, self._SI = ctypes, wintypes, _SI
            d = ctypes.WinDLL('dbghelp.dll')
            d.SymInitializeW.argtypes = [wintypes.HANDLE, wintypes.LPCWSTR, wintypes.BOOL]
            d.SymInitializeW.restype = wintypes.BOOL
            d.SymLoadModuleExW.argtypes = [wintypes.HANDLE, wintypes.HANDLE, wintypes.LPCWSTR,
                                           wintypes.LPCWSTR, ctypes.c_ulonglong, wintypes.DWORD,
                                           ctypes.c_void_p, wintypes.DWORD]
            d.SymLoadModuleExW.restype = ctypes.c_ulonglong
            d.SymFromAddr.argtypes = [wintypes.HANDLE, ctypes.c_ulonglong,
                                      ctypes.POINTER(ctypes.c_ulonglong), ctypes.c_void_p]
            d.SymFromAddr.restype = wintypes.BOOL
            if not d.SymInitializeW(ctypes.c_void_p(-1), self.symdir, False):
                self.dbg = None
            else:
                d.SymSetOptions(0x00000010 | 0x00000002)  # UNDNAME | DEFERRED_LOADS
                self.dbg = d
        except Exception:
            self.dbg = None

    @property
    def enabled(self):
        return self.dbg is not None

    def _load(self, module, base):
        key = (module, base)
        if key in self._loaded:
            return self._loaded[key]
        p = self.images.path_for(module, base)
        ok = None
        if p:
            wp = _to_win_path(p)
            if wp and os.path.exists(wp):
                r = self.dbg.SymLoadModuleExW(self._ct.c_void_p(-1), None, wp, None, base, 0, None, 0)
                ok = r or None
        self._loaded[key] = ok
        return ok

    def resolve(self, module, base, offset):
        """返回 (函数名, 内偏移) 或 None（无 PDB / 不匹配 / 未加载成功）。base 用来区分同名多实例
        （如 ntdll.dll 的 SysWOW64 32 位与 System32 64 位，偏移相同但函数不同）。"""
        if self.dbg is None:
            return None
        k = (module, base, offset)
        if k in self._cache:
            return self._cache[k]
        b = self._load(module, base)
        if not b:
            self._cache[k] = None
            return None
        si = self._SI()
        si.SizeOfStruct = 88  # sizeof(SYMBOL_INFO) 固定 88（含 Name[1]），不是 sizeof(_SI)
        si.MaxNameLen = 296
        disp = self._ct.c_ulonglong(0)
        ok = self.dbg.SymFromAddr(self._ct.c_void_p(-1), self._ct.c_ulonglong(base + offset),
                                  self._ct.byref(disp), self._ct.byref(si))
        res = None
        # 只认「函数级」符号：PDB 命中时位移一般很小（几十~几百字节）；没有 PDB 时 dbghelp 会
        # 退回 PE 导出表拿「最近的导出」，位移可达 MB 级（如 WorkBuddy-app!Cr_z_uncompress+0x1DC7F3），
        # 那是误导名字 → 位移 >= MAX_DISP 一律当作未解析（回退 `模块+0x偏移`）。
        if ok and si.NameLen and disp.value < self.MAX_DISP:
            nm = si.Name[:si.NameLen].split(b'\0')[0].decode('utf-8', 'replace')
            res = (nm, disp.value)
        self._cache[k] = res
        return res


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
    ap.add_argument('--symbols', default=None,
                    help='本地 PDB 符号库目录（<pdb>\\<GUIDAGE>\\<pdb>）；给了就把 模块+偏移 补成 函数名+偏移')
    a = ap.parse_args()

    images, proc_names, samples, sw_by_key, tid2pid = parse(a.csv)
    total = len(samples)

    sym = Symbolizer(a.symbols, images) if a.symbols else None
    if sym is not None and not sym.enabled:
        print('warn: dbghelp 不可用，忽略 --symbols', file=sys.stderr)
        sym = None

    def addr_label(addr):
        """一条地址的展示文本：有符号 → `module!Func+0xdd`；否则 `module+0xoff`。"""
        name, off = images.lookup(addr)
        if not name:
            return '?'
        if sym is not None:
            r = sym.resolve(name, addr - off, off)
            if r:
                return '%s!%s+0x%X' % (name, r[0], r[1])
        return '%s+0x%X' % (name, off)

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
            self_fn[(m, ip - off, off)] += 1
        # 取一条栈（同 (tid, frame0) 的第一个即可；重复只计一次采样）
        lst = sw_by_key.get((tid, ip))
        if lst:
            fr = lst[0]
            mods = []
            for ad in fr:
                mm, _ = images.lookup(ad)
                mods.append(mm or '?')
            incl_mod.update(set(mods))
            key = tuple(addr_label(ad) for ad in fr[:10])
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
    if sym is not None:
        L('- 符号：dbghelp + 本地 PDB（`%s`）；未命中 PDB 的模块仍显示 `模块+0x偏移`' % os.path.basename(a.symbols.rstrip('/\\')))
    else:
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
    L('## 4. 热点函数（%s，Top %d）' % ('模块!函数+偏移' if sym is not None else '模块+偏移', a.top))
    L('')
    if sym is not None:
        L('| # | 模块 | 偏移 | 函数 | 样本 | 占比 |')
        L('|---|---|---|---|---|---|')
        for i, ((m, base, off), c) in enumerate(self_fn.most_common(a.top), 1):
            r = sym.resolve(m, base, off)
            L('| %d | %s | 0x%X | %s | %d | %.1f%% |' % (i, m, off, ('%s+0x%X' % (r[0], r[1])) if r else '—', c, 100.0 * c / max(total, 1)))
    else:
        L('| # | 模块 | 偏移 | 样本 | 占比 |')
        L('|---|---|---|---|---|')
        for i, ((m, _base, off), c) in enumerate(self_fn.most_common(a.top), 1):
            L('| %d | %s | 0x%X | %d | %.1f%% |' % (i, m, off, c, 100.0 * c / max(total, 1)))
    L('')
    L('## 5. 热点调用栈（采样点：%s，前 10 帧，Top %d）' % ('模块!函数+偏移' if sym is not None else '模块+偏移', a.top))
    L('')
    for i, (st, c) in enumerate(stacks.most_common(a.top), 1):
        L('%d. x%d（%.1f%%）：`%s`' % (i, c, 100.0 * c / max(total, 1), ' → '.join(st)))
    L('')
    L('## 6. 备注')
    L('')
    L('- 调用栈帧由 `StackWalk` 事件给出（帧 0 = 采样 IP）；已按 (TID, 帧 0) 与 `SampleProf` 配对。')
    if sym is not None:
        L('- 函数名：dbghelp.dll 读本地 PDB（与符号服务器同一份）；无 PDB 的模块保持 `模块+0x偏移`。')
    else:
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
        'topFuncSelf': [{'module': m, 'offset': hex(off), 'samples': c,
                          'symbol': ('%s+0x%X' % sym.resolve(m, base, off)) if (sym and sym.resolve(m, base, off)) else None}
                         for (m, base, off), c in self_fn.most_common(a.top)],
    }
    out_json = a.json or os.path.splitext(out_md)[0] + '.json'
    with io.open(out_json, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print('wrote', out_md, out_json, 'samples', total)
    return 0


if __name__ == '__main__':
    sys.exit(main())
