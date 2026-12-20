# ETW CPU 采样报告（2026-12-19 采集）

- 数据：`etw_cpu_20261219_201059.csv`（WPR CPU profile 经 tracerpt 转 CSV 后本脚本解析）
- 样本总量：**29742** 个 SampleProf 采样点；已关联栈：29406
- 模块归属：P1 快照（`modules_20261219_201059.json`，264 个进程）优先按 (pid, addr) 查；未命中回退全局 Image 表
- 符号：dbghelp + 本地 PDB（`symbols_store`）；未命中 PDB 的模块仍显示 `模块+0x偏移`

## 1. 按进程（Top 12）

| # | PID | 进程 | 样本 | 占比 |
|---|---|---|---|---|
| 1 | 26852 | editor_sdk.exe | 6550 | 22.0% |
| 2 | 20676 | MsMpEng.exe | 4138 | 13.9% |
| 3 | 21004 | WorkBuddy-app.exe | 4053 | 13.6% |
| 4 | 14012 | WorkBuddy-app.exe | 3274 | 11.0% |
| 5 | 24304 | WorkBuddy-app.exe | 1347 | 4.5% |
| 6 | 4 | System | 1259 | 4.2% |
| 7 | 2120 | dwm.exe | 893 | 3.0% |
| 8 | 0 | Idle | 663 | 2.2% |
| 9 | 11008 | WorkBuddy-app.exe | 528 | 1.8% |
| 10 | 13872 | ksomisc.exe | 520 | 1.7% |
| 11 | 4272 | ksomisc.exe | 514 | 1.7% |
| 12 | 14824 | logman.exe | 448 | 1.5% |

## 2. 按线程（Top 12）

| # | TID | PID | 进程 | 样本 | 占比 |
|---|---|---|---|---|---|
| 1 | 24508 | 26852 | editor_sdk.exe | 6550 | 22.0% |
| 2 | 1172 | 21004 | WorkBuddy-app.exe | 2509 | 8.4% |
| 3 | 14164 | 14012 | WorkBuddy-app.exe | 2465 | 8.3% |
| 4 | 28472 | 20676 | MsMpEng.exe | 1309 | 4.4% |
| 5 | 2676 | 2120 | dwm.exe | 846 | 2.8% |
| 6 | 0 | 0 | Idle | 663 | 2.2% |
| 7 | 13540 | 14012 | WorkBuddy-app.exe | 616 | 2.1% |
| 8 | 10416 | 21004 | WorkBuddy-app.exe | 494 | 1.7% |
| 9 | 21528 | 21004 | WorkBuddy-app.exe | 491 | 1.7% |
| 10 | 2828 | 21004 | WorkBuddy-app.exe | 485 | 1.6% |
| 11 | 3232 | 20676 | MsMpEng.exe | 465 | 1.6% |
| 12 | 25332 | 24304 | WorkBuddy-app.exe | 454 | 1.5% |

## 3. 按模块（自采样 self，Top 12）

| # | 模块 | 样本 | 占比 |
|---|---|---|---|
| 1 | ntoskrnl.exe | 10847 | 36.5% |
| 2 | WorkBuddy-app.exe | 6544 | 22.0% |
| 3 | mpengine.dll | 2624 | 8.8% |
| 4 | ntdll.dll | 2412 | 8.1% |
| 5 | editor_sdk.exe | 1455 | 4.9% |
| 6 | ? | 756 | 2.5% |
| 7 | Ntfs.sys | 640 | 2.2% |
| 8 | FLTMGR.SYS | 579 | 1.9% |
| 9 | Doubao.dll | 458 | 1.5% |
| 10 | amdkmdag.sys | 439 | 1.5% |
| 11 | atidxx64.dll | 236 | 0.8% |
| 12 | dwmcore.dll | 229 | 0.8% |

## 4. 热点函数（模块!函数+偏移，Top 12）

| # | 模块 | 偏移 | 函数 | 样本 | 占比 |
|---|---|---|---|---|---|
| 1 | ntoskrnl.exe | 0x21DFED | RtlpLookupFunctionEntryForStackWalks+0xCD | 433 | 1.5% |
| 2 | ntoskrnl.exe | 0x2CBB72 | ExReleaseResourceLite+0x72 | 189 | 0.6% |
| 3 | ntoskrnl.exe | 0x40207A | KiIdleLoop+0x5A | 188 | 0.6% |
| 4 | ntdll.dll | 0x8CD12 | LdrpDispatchUserCallTarget+0x12 | 180 | 0.6% |
| 5 | WorkBuddy-app.exe | 0x3DE11FA | — | 176 | 0.6% |
| 6 | ntoskrnl.exe | 0x2CC7F6 | ExpAcquireResourceSharedLite+0x86 | 165 | 0.6% |
| 7 | ntoskrnl.exe | 0x2CBE58 | ExpReleaseResourceSharedForThreadLite+0x188 | 138 | 0.5% |
| 8 | ntoskrnl.exe | 0x2CC8DF | ExpAcquireResourceSharedLite+0x16F | 136 | 0.5% |
| 9 | ntoskrnl.exe | 0x22E7A8 | KeAcquireInStackQueuedSpinLock+0x28 | 132 | 0.4% |
| 10 | mpengine.dll | 0x3A9FF | — | 131 | 0.4% |
| 11 | ntdll.dll | 0x2B8A4 | RtlpLowFragHeapAllocFromContext+0x254 | 115 | 0.4% |
| 12 | ntoskrnl.exe | 0x2C913E | ObReferenceObjectSafeWithTag+0xE | 95 | 0.3% |

## 5. 热点调用栈（采样点：模块!函数+偏移，前 10 帧，Top 12）

1. x270（0.9%）：`? → ? → ? → ? → WorkBuddy-app.exe+0x45259EE → WorkBuddy-app.exe+0x46077EA → WorkBuddy-app.exe+0x4513648 → WorkBuddy-app.exe+0x44DFF7F → WorkBuddy-app.exe+0x3DC3E84 → WorkBuddy-app.exe+0x1009441`
2. x176（0.6%）：`WorkBuddy-app.exe+0x3DE11FA → WorkBuddy-app.exe+0x102FE5B → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
3. x171（0.6%）：`? → WorkBuddy-app.exe+0x4613CD6 → ? → ? → ? → ? → WorkBuddy-app.exe+0x45259EE → WorkBuddy-app.exe+0x46077EA → WorkBuddy-app.exe+0x4513648 → WorkBuddy-app.exe+0x44DFF7F`
4. x113（0.4%）：`ntoskrnl.exe!ExReleaseResourceLite+0x72 → ntoskrnl.exe!SeQueryInformationToken+0x102 → bindflt.sys!BfGetMappingContexts+0x1E4 → bindflt.sys!BfPreCreate+0x22E → FLTMGR.SYS!FltpPerformPreCallbacksWorker+0x36B → FLTMGR.SYS!FltpPassThroughFastIo+0xC3 → FLTMGR.SYS!FltpFastIoQueryOpen+0x131 → ntoskrnl.exe!IopQueryInformation+0x14F → ntoskrnl.exe!IopParseDevice+0xFA2 → ntoskrnl.exe!ObpLookupObjectName+0x1117`
5. x105（0.4%）：`ntoskrnl.exe!ExpAcquireResourceSharedLite+0x86 → ntoskrnl.exe!ExAcquireResourceSharedLite+0x44 → FLTMGR.SYS!FltPerformSynchronousIo+0x17F → Wof.sys+0x2606A → FLTMGR.SYS!FltpPerformPreCallbacksWorker+0x36B → FLTMGR.SYS!FltpPassThroughInternal+0xCA → FLTMGR.SYS!FltpPassThrough+0x541 → FLTMGR.SYS!FltpDispatch+0x8B → ntoskrnl.exe!IofCallDriver+0x55 → ntoskrnl.exe!IopSynchronousServiceTail+0x361`
6. x97（0.3%）：`ntoskrnl.exe!KeAcquireInStackQueuedSpinLock+0x28 → ntoskrnl.exe!ExAcquireResourceExclusiveLite+0xB0 → Ntfs.sys!NtfsAcquireExclusiveFcb+0x90 → Ntfs.sys!NtfsCommonClose+0x134 → Ntfs.sys!NtfsFsdClose+0x2D3 → ntoskrnl.exe!IofCallDriver+0x55 → FLTMGR.SYS!FltpLegacyProcessingAfterPreCallbacksCompleted+0x28F → FLTMGR.SYS!FltpDispatch+0xA3 → ntoskrnl.exe!IofCallDriver+0x55 → ntoskrnl.exe!IopDeleteFile+0x14F`
7. x91（0.3%）：`ntoskrnl.exe!ObReferenceObjectSafeWithTag+0xE → ntoskrnl.exe!ExpGetProcessInformation+0xEE7 → ntoskrnl.exe!ExpQuerySystemInformation+0xD07 → ntoskrnl.exe!NtQuerySystemInformation+0x37 → ntoskrnl.exe!KiSystemServiceCopyEnd+0x28`
8. x88（0.3%）：`ntdll.dll!RtlpLowFragHeapAllocFromContext+0x254 → ntdll.dll!RtlpAllocateHeapInternal+0x9A7 → editor_sdk.exe+0x58B6940 → editor_sdk.exe+0x5877784 → editor_sdk.exe+0x4C79F68 → editor_sdk.exe+0x4C74DAD → editor_sdk.exe+0x4C4551A → editor_sdk.exe+0x4C44FEF → editor_sdk.exe+0x4C44C82 → editor_sdk.exe+0x4C44B0A`
9. x87（0.3%）：`? → WorkBuddy-app.exe+0x46231C6 → ? → ? → ? → ? → WorkBuddy-app.exe+0x45259EE → WorkBuddy-app.exe+0x46077EA → WorkBuddy-app.exe+0x4513648 → WorkBuddy-app.exe+0x44DFF7F`
10. x83（0.3%）：`ntoskrnl.exe!ExpAcquireResourceSharedLite+0x16F → ntoskrnl.exe!ExAcquireResourceSharedLite+0x44 → FLTMGR.SYS!FltAcquireResourceShared+0x26 → bindflt.sys!BfMappingLookup+0xD0 → bindflt.sys!BfCombinedMappingLookup+0x9A → bindflt.sys!BfPreCreate+0x4A6 → FLTMGR.SYS!FltpPerformPreCallbacksWorker+0x36B → FLTMGR.SYS!FltpPassThroughInternal+0xCA → FLTMGR.SYS!FltpCreate+0x310 → ntoskrnl.exe!IofCallDriver+0x55`
11. x81（0.3%）：`ntoskrnl.exe!KiSystemServiceUser+0x118`
12. x77（0.3%）：`ntoskrnl.exe!ExpReleaseResourceSharedForThreadLite+0x188 → ntoskrnl.exe!ExReleaseResourceLite+0xF3 → WdFilter.sys+0x666BA → WdFilter.sys+0x1687 → FLTMGR.SYS!FltpPerformPostCallbacksWorker+0x346 → FLTMGR.SYS!FltpPassThroughCompletionWorker+0xFB → FLTMGR.SYS!FltpPassThroughCompletion+0xC → ntoskrnl.exe!IopfCompleteRequest+0x194 → ntoskrnl.exe!IofCompleteRequest+0x17 → Ntfs.sys!NtfsExtendedCompleteRequestInternal+0x178`

## 6. 备注

- 调用栈帧由 `StackWalk` 事件给出（帧 0 = 采样 IP）；已按 (TID, 帧 0) 与 `SampleProf` 配对。
- 函数名：dbghelp.dll 读本地 PDB（与符号服务器同一份）；无 PDB 的模块保持 `模块+0x偏移`。
- 采样为系统级（全核）：含空闲线程（Idle）与内核态样本，解读占比时请结合进程视角。
- 无快照时若同一地址被多个进程的模块区间同时覆盖，标 `ambiguous{a|b}` 而不猜名字（P3）。

## 7. 热点线程的栈（Top 12 线程，各 Top 5）

### TID 24508（PID 26852 editor_sdk.exe，样本 6550）

- 该线程样本占全局 22.0%（6550 / 29742）

1. x113：`ntoskrnl.exe!ExReleaseResourceLite+0x72 → ntoskrnl.exe!SeQueryInformationToken+0x102 → bindflt.sys!BfGetMappingContexts+0x1E4 → bindflt.sys!BfPreCreate+0x22E → FLTMGR.SYS!FltpPerformPreCallbacksWorker+0x36B → FLTMGR.SYS!FltpPassThroughFastIo+0xC3 → FLTMGR.SYS!FltpFastIoQueryOpen+0x131 → ntoskrnl.exe!IopQueryInformation+0x14F → ntoskrnl.exe!IopParseDevice+0xFA2 → ntoskrnl.exe!ObpLookupObjectName+0x1117`
2. x105：`ntoskrnl.exe!ExpAcquireResourceSharedLite+0x86 → ntoskrnl.exe!ExAcquireResourceSharedLite+0x44 → FLTMGR.SYS!FltPerformSynchronousIo+0x17F → Wof.sys+0x2606A → FLTMGR.SYS!FltpPerformPreCallbacksWorker+0x36B → FLTMGR.SYS!FltpPassThroughInternal+0xCA → FLTMGR.SYS!FltpPassThrough+0x541 → FLTMGR.SYS!FltpDispatch+0x8B → ntoskrnl.exe!IofCallDriver+0x55 → ntoskrnl.exe!IopSynchronousServiceTail+0x361`
3. x97：`ntoskrnl.exe!KeAcquireInStackQueuedSpinLock+0x28 → ntoskrnl.exe!ExAcquireResourceExclusiveLite+0xB0 → Ntfs.sys!NtfsAcquireExclusiveFcb+0x90 → Ntfs.sys!NtfsCommonClose+0x134 → Ntfs.sys!NtfsFsdClose+0x2D3 → ntoskrnl.exe!IofCallDriver+0x55 → FLTMGR.SYS!FltpLegacyProcessingAfterPreCallbacksCompleted+0x28F → FLTMGR.SYS!FltpDispatch+0xA3 → ntoskrnl.exe!IofCallDriver+0x55 → ntoskrnl.exe!IopDeleteFile+0x14F`
4. x88：`ntdll.dll!RtlpLowFragHeapAllocFromContext+0x254 → ntdll.dll!RtlpAllocateHeapInternal+0x9A7 → editor_sdk.exe+0x58B6940 → editor_sdk.exe+0x5877784 → editor_sdk.exe+0x4C79F68 → editor_sdk.exe+0x4C74DAD → editor_sdk.exe+0x4C4551A → editor_sdk.exe+0x4C44FEF → editor_sdk.exe+0x4C44C82 → editor_sdk.exe+0x4C44B0A`
5. x83：`ntoskrnl.exe!ExpAcquireResourceSharedLite+0x16F → ntoskrnl.exe!ExAcquireResourceSharedLite+0x44 → FLTMGR.SYS!FltAcquireResourceShared+0x26 → bindflt.sys!BfMappingLookup+0xD0 → bindflt.sys!BfCombinedMappingLookup+0x9A → bindflt.sys!BfPreCreate+0x4A6 → FLTMGR.SYS!FltpPerformPreCallbacksWorker+0x36B → FLTMGR.SYS!FltpPassThroughInternal+0xCA → FLTMGR.SYS!FltpCreate+0x310 → ntoskrnl.exe!IofCallDriver+0x55`

### TID 1172（PID 21004 WorkBuddy-app.exe，样本 2509）

- 该线程样本占全局 8.4%（2509 / 29742）

1. x270：`? → ? → ? → ? → WorkBuddy-app.exe+0x45259EE → WorkBuddy-app.exe+0x46077EA → WorkBuddy-app.exe+0x4513648 → WorkBuddy-app.exe+0x44DFF7F → WorkBuddy-app.exe+0x3DC3E84 → WorkBuddy-app.exe+0x1009441`
2. x171：`? → WorkBuddy-app.exe+0x4613CD6 → ? → ? → ? → ? → WorkBuddy-app.exe+0x45259EE → WorkBuddy-app.exe+0x46077EA → WorkBuddy-app.exe+0x4513648 → WorkBuddy-app.exe+0x44DFF7F`
3. x87：`? → WorkBuddy-app.exe+0x46231C6 → ? → ? → ? → ? → WorkBuddy-app.exe+0x45259EE → WorkBuddy-app.exe+0x46077EA → WorkBuddy-app.exe+0x4513648 → WorkBuddy-app.exe+0x44DFF7F`
4. x61：`WorkBuddy-app.exe+0x3E165A8 → WorkBuddy-app.exe+0x1056BEB → WorkBuddy-app.exe+0x1054CF8 → WorkBuddy-app.exe+0x1054CA6 → WorkBuddy-app.exe+0x102A92D → WorkBuddy-app.exe+0x3E10BA1 → WorkBuddy-app.exe+0x3DF2DA1 → WorkBuddy-app.exe+0x40D7440 → WorkBuddy-app.exe+0x458ABFA → WorkBuddy-app.exe+0x45478DE`
5. x26：`WorkBuddy-app.exe+0x452B081 → ? → ? → ? → WorkBuddy-app.exe+0x45259EE → WorkBuddy-app.exe+0x46077EA → WorkBuddy-app.exe+0x4513648 → WorkBuddy-app.exe+0x44DFF7F → WorkBuddy-app.exe+0x3DC3E84 → WorkBuddy-app.exe+0x1009441`

### TID 14164（PID 14012 WorkBuddy-app.exe，样本 2465）

- 该线程样本占全局 8.3%（2465 / 29742）

1. x34：`ntdll.dll!LdrpDispatchUserCallTarget+0x12 → WorkBuddy-app.exe+0x296A6F0 → WorkBuddy-app.exe+0x2E47749 → WorkBuddy-app.exe!v8::Extension::dependency_count+0x1B1 → WorkBuddy-app.exe+0x471B13D → WorkBuddy-app.exe+0x4832F8D → WorkBuddy-app.exe+0x483B610 → WorkBuddy-app.exe+0x270BF4E → WorkBuddy-app.exe+0x20E3FCF → WorkBuddy-app.exe+0x25513A1`
2. x32：`WorkBuddy-app.exe+0x4AAE1C3 → WorkBuddy-app.exe+0x3098613 → WorkBuddy-app.exe+0x4AAEDFD → WorkBuddy-app.exe+0x2AAB601 → WorkBuddy-app.exe+0x2AAAB2B → WorkBuddy-app.exe+0x491F351 → WorkBuddy-app.exe+0x2AA9316 → WorkBuddy-app.exe+0x2AA908A → WorkBuddy-app.exe+0x2F3A69A → WorkBuddy-app.exe+0x2A9B57C`
3. x18：`WorkBuddy-app.exe+0x4C66AA7 → WorkBuddy-app.exe+0x4AAE13F → WorkBuddy-app.exe+0x4AAE479 → WorkBuddy-app.exe+0x3098613 → WorkBuddy-app.exe+0x4AAEDFD → WorkBuddy-app.exe+0x2AAB601 → WorkBuddy-app.exe+0x2AAAB2B → WorkBuddy-app.exe+0x491F351 → WorkBuddy-app.exe+0x2AA9316 → WorkBuddy-app.exe+0x2AA908A`
4. x17：`WorkBuddy-app.exe+0x4BC5D89 → WorkBuddy-app.exe+0x4C67564 → WorkBuddy-app.exe+0x4AAE2D9 → WorkBuddy-app.exe+0x4AAE479 → WorkBuddy-app.exe+0x4AAE479 → WorkBuddy-app.exe+0x3098613 → WorkBuddy-app.exe+0x4AAEDFD → WorkBuddy-app.exe+0x2AAB601 → WorkBuddy-app.exe+0x2AAAB2B → WorkBuddy-app.exe+0x491F351`
5. x16：`WorkBuddy-app.exe+0x4B20686 → WorkBuddy-app.exe+0x4BC80BB → WorkBuddy-app.exe+0x4C682DC → WorkBuddy-app.exe+0x4AAE2F3 → WorkBuddy-app.exe+0x3098613 → WorkBuddy-app.exe+0x4AAEDFD → WorkBuddy-app.exe+0x2AAB601 → WorkBuddy-app.exe+0x2AAAB2B → WorkBuddy-app.exe+0x491F351 → WorkBuddy-app.exe+0x2AA9316`

### TID 28472（PID 20676 MsMpEng.exe，样本 1309）

- 该线程样本占全局 4.4%（1309 / 29742）

1. x44：`mpengine.dll+0x1AB862 → mpengine.dll+0x12F69B → ? → mpengine.dll+0x90999 → mpengine.dll+0x95AA9 → mpengine.dll+0x86CD6 → mpengine.dll+0x8698E → mpengine.dll+0x61C00 → mpengine.dll+0x9D082 → mpengine.dll+0x9B80C`
2. x34：`? → mpengine.dll+0x90999 → mpengine.dll+0x95AA9 → mpengine.dll+0x86CD6 → mpengine.dll+0x8698E → mpengine.dll+0x61C00 → mpengine.dll+0x9D082 → mpengine.dll+0x9B80C → mpengine.dll+0x9B1A3 → mpengine.dll+0x1682BF`
3. x30：`mpengine.dll+0x831FA → mpengine.dll+0x12F162 → ? → mpengine.dll+0x90999 → mpengine.dll+0x95AA9 → mpengine.dll+0x86CD6 → mpengine.dll+0x8698E → mpengine.dll+0x61C00 → mpengine.dll+0x9D082 → mpengine.dll+0x9B80C`
4. x19：`mpengine.dll+0x1AB7E1 → mpengine.dll+0x12F69B → ? → mpengine.dll+0x90999 → mpengine.dll+0x95AA9 → mpengine.dll+0x86CD6 → mpengine.dll+0x8698E → mpengine.dll+0x61C00 → mpengine.dll+0x9D082 → mpengine.dll+0x9B80C`
5. x15：`mpengine.dll+0xA546B9 → mpengine.dll+0xA618E1 → mpengine.dll+0x85374F → mpengine.dll+0x8AD4A9 → mpengine.dll+0x8ABAEA → mpengine.dll+0x8AA02E → mpengine.dll+0x127236 → mpengine.dll+0x127126 → mpengine.dll+0x12677E → mpengine.dll+0x91828`

### TID 2676（PID 2120 dwm.exe，样本 846）

- 该线程样本占全局 2.8%（846 / 29742）

1. x19：`ntdll.dll!LdrpDispatchUserCallTarget+0x12 → dwmcore.dll+0x6FA9F → dwmcore.dll+0x6DFB9 → dwmcore.dll+0x26B69 → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
2. x18：`dwmcore.dll+0x853D3 → dwmcore.dll+0x827CD → dwmcore.dll+0x7717F → dwmcore.dll+0x90E52 → dwmcore.dll+0x90BBE → dwmcore.dll+0x6F307 → dwmcore.dll+0x70715 → dwmcore.dll+0x6E024 → dwmcore.dll+0x26B69 → KERNEL32.DLL+0x17374`
3. x14：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xCD → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x194 → ntoskrnl.exe!EtwpStackWalkApc+0x53 → ntoskrnl.exe!KiDeliverApc+0x338 → ntoskrnl.exe!KiSwapThread+0x827 → ntoskrnl.exe!KiCommitThreadWait+0x14F → ntoskrnl.exe!KeWaitForSingleObject+0x233 → ntoskrnl.exe!ObWaitForSingleObject+0x91`
4. x10：`dwmcore.dll+0x88767 → dwmcore.dll+0x8D861 → dwmcore.dll+0x8E7B9 → dwmcore.dll+0x8F9CE → dwmcore.dll+0x8F901 → dwmcore.dll+0x8F8A6 → dwmcore.dll+0x72E0F → dwmcore.dll+0x705EF → dwmcore.dll+0x6E024 → dwmcore.dll+0x26B69`
5. x9：`ntoskrnl.exe!RtlpxVirtualUnwind+0x188 → ntoskrnl.exe!RtlpWalkFrameChain+0x3E0 → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x194 → ntoskrnl.exe!EtwpStackWalkApc+0x53 → ntoskrnl.exe!KiDeliverApc+0x338 → ntoskrnl.exe!KiCheckForKernelApcDelivery+0x2B → ntoskrnl.exe!KeLeaveCriticalRegion+0x38 → dxgkrnl.sys+0x5151 → dxgkrnl.sys+0x5107`

### TID 0（PID 0 Idle，样本 663）

- 该线程样本占全局 2.2%（663 / 29742）

1. x12：`amdkmdag.sys+0x20C5A96 → amdkmdag.sys+0x1F69B0D`
2. x12：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xCD → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x128 → ntoskrnl.exe!EtwpStackTraceDispatcher+0x135 → ntoskrnl.exe+0x41E6C3 → ntoskrnl.exe!EtwTraceSiloKernelEvent+0x99 → ntoskrnl.exe!EtwTraceReadyThread+0x11C → ntoskrnl.exe+0x4550F9 → ntoskrnl.exe!KePulseEvent+0xC5`
3. x7：`ntoskrnl.exe!KiInsertQueueDpc+0x289 → ntoskrnl.exe!PpmCheckSnapAllDeliveredPerformance+0x51D → ntoskrnl.exe!PpmCheckRun+0x40 → ntoskrnl.exe!PpmCheckStart+0x106 → ntoskrnl.exe!PpmCheckPeriodicStart+0x3E → ntoskrnl.exe!KiExecuteAllDpcs+0x30E → ntoskrnl.exe!KiRetireDpcList+0x1F4 → ntoskrnl.exe!KiIdleLoop+0x9E`
4. x6：`ntoskrnl.exe!EtwpLogKernelEvent+0x5 → ntoskrnl.exe!PerfInfoLogInterrupt+0xEF → ntoskrnl.exe!KiInterruptSubDispatch+0x13B → ntoskrnl.exe!KiInterruptDispatch+0x37 → ntoskrnl.exe!KiIdleLoop+0x5A`
5. x5：`ntoskrnl.exe!KiCheckForTimerExpiration+0x296 → ntoskrnl.exe!KeAccumulateTicks+0x30 → ntoskrnl.exe!KiUpdateRunTime+0x5D → ntoskrnl.exe!KiUpdateTime+0x4A1 → ntoskrnl.exe!KeClockInterruptNotify+0x2E3 → ntoskrnl.exe!HalpTimerClockInterrupt+0xE2 → ntoskrnl.exe!KiCallInterruptServiceRoutine+0xA5 → ntoskrnl.exe!KiInterruptSubDispatchNoLockNoEtw+0xFA → ntoskrnl.exe!KiInterruptDispatchNoLockNoEtw+0x37 → ntoskrnl.exe!KiIdleLoop+0x5A`

### TID 13540（PID 14012 WorkBuddy-app.exe，样本 616）

- 该线程样本占全局 2.1%（616 / 29742）

1. x22：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xCD → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x194 → ntoskrnl.exe!EtwpStackWalkApc+0x53 → ntoskrnl.exe!KiDeliverApc+0x338 → ntoskrnl.exe!KiCheckForKernelApcDelivery+0x2B → ntoskrnl.exe!KeLeaveCriticalRegion+0x38 → Npfs.SYS+0xDBBA → ntoskrnl.exe!IofCallDriver+0x55`
2. x12：`ntdll.dll!LdrpDispatchUserCallTarget+0x12 → WorkBuddy-app.exe+0x49D8F76 → WorkBuddy-app.exe+0x48D7A99 → WorkBuddy-app.exe+0x2E5497B → WorkBuddy-app.exe+0x33CD766 → WorkBuddy-app.exe+0x33CD150 → WorkBuddy-app.exe+0x2E38112 → WorkBuddy-app.exe+0x2E377FA → WorkBuddy-app.exe+0x2E3725F → WorkBuddy-app.exe+0x4BA024C`
3. x11：`WorkBuddy-app.exe+0x47D93F7 → WorkBuddy-app.exe+0x33DC80D → WorkBuddy-app.exe+0x33DE7DC → WorkBuddy-app.exe+0x4BA10EF → WorkBuddy-app.exe+0x48FD6C2 → WorkBuddy-app.exe+0x47F3EEA → WorkBuddy-app.exe+0x3D4F46A → WorkBuddy-app.exe+0x476F3BA → WorkBuddy-app.exe+0x485B045 → WorkBuddy-app.exe+0x4770887`
4. x11：`WorkBuddy-app.exe+0x3C1783A → WorkBuddy-app.exe+0x3C1DDFC → WorkBuddy-app.exe+0x3C2941E → WorkBuddy-app.exe+0x3C15408 → WorkBuddy-app.exe+0x3C0CB1D → WorkBuddy-app.exe+0x4772531 → WorkBuddy-app.exe+0x4770744 → WorkBuddy-app.exe+0x47748C0 → WorkBuddy-app.exe+0xE4077E → WorkBuddy-app.exe+0x24854B5`
5. x8：`WorkBuddy-app.exe+0x3C1D10B → WorkBuddy-app.exe+0x3C29318 → WorkBuddy-app.exe+0x3C15408 → WorkBuddy-app.exe+0x3C0CB1D → WorkBuddy-app.exe+0x4772531 → WorkBuddy-app.exe+0x4770744 → WorkBuddy-app.exe+0x47748C0 → WorkBuddy-app.exe+0xE4077E → WorkBuddy-app.exe+0x24854B5 → WorkBuddy-app.exe+0x2E3A697`

### TID 10416（PID 21004 WorkBuddy-app.exe，样本 494）

- 该线程样本占全局 1.7%（494 / 29742）

1. x62：`WorkBuddy-app.exe+0x3DE11FA → WorkBuddy-app.exe+0x102FE5B → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
2. x19：`WorkBuddy-app.exe+0x3FDB34C → WorkBuddy-app.exe+0x3EE6022 → WorkBuddy-app.exe+0x3EE814D → WorkBuddy-app.exe+0x10AD112 → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
3. x14：`WorkBuddy-app.exe+0x3DE8286 → WorkBuddy-app.exe+0x3DE0F66 → WorkBuddy-app.exe+0x102FE5B → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
4. x13：`WorkBuddy-app.exe+0x3DE824B → WorkBuddy-app.exe+0x3DE0D22 → WorkBuddy-app.exe+0x102FE5B → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
5. x13：`WorkBuddy-app.exe+0x3DE1239 → WorkBuddy-app.exe+0x102FE5B → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`

### TID 21528（PID 21004 WorkBuddy-app.exe，样本 491）

- 该线程样本占全局 1.7%（491 / 29742）

1. x59：`WorkBuddy-app.exe+0x3DE11FA → WorkBuddy-app.exe+0x102FE5B → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
2. x15：`WorkBuddy-app.exe+0x3DE8286 → WorkBuddy-app.exe+0x3DE0F66 → WorkBuddy-app.exe+0x102FE5B → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
3. x13：`WorkBuddy-app.exe+0x3DE81FD → WorkBuddy-app.exe+0x3DE17E8 → WorkBuddy-app.exe+0x102FE5B → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
4. x11：`WorkBuddy-app.exe+0x3EE6003 → WorkBuddy-app.exe+0x3EE814D → WorkBuddy-app.exe+0x10AD097 → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
5. x10：`WorkBuddy-app.exe+0x3FDB34C → WorkBuddy-app.exe+0x3EE6022 → WorkBuddy-app.exe+0x3EE814D → WorkBuddy-app.exe+0x10AD097 → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`

### TID 2828（PID 21004 WorkBuddy-app.exe，样本 485）

- 该线程样本占全局 1.6%（485 / 29742）

1. x55：`WorkBuddy-app.exe+0x3DE11FA → WorkBuddy-app.exe+0x102FE5B → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
2. x22：`WorkBuddy-app.exe+0x3DE8286 → WorkBuddy-app.exe+0x3DE0F66 → WorkBuddy-app.exe+0x102FE5B → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
3. x17：`WorkBuddy-app.exe+0x3EE6003 → WorkBuddy-app.exe+0x3EE814D → WorkBuddy-app.exe+0x10AD097 → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
4. x12：`WorkBuddy-app.exe+0x3FDB34C → WorkBuddy-app.exe+0x3EE6022 → WorkBuddy-app.exe+0x3EE814D → WorkBuddy-app.exe+0x10AD0EA → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
5. x11：`WorkBuddy-app.exe+0x3DE81FD → WorkBuddy-app.exe+0x3DE215B → WorkBuddy-app.exe+0x102FE5B → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`

### TID 3232（PID 20676 MsMpEng.exe，样本 465）

- 该线程样本占全局 1.6%（465 / 29742）

1. x35：`mpengine.dll+0x3A9FF → mpengine.dll+0x3A195 → mpengine.dll+0xC6A88 → mpengine.dll+0xC1F02 → mpengine.dll+0xC02BB → mpengine.dll+0x6FC2A → mpengine.dll+0x6E0D7 → mpengine.dll+0x6E077 → mpengine.dll+0x753815 → mpengine.dll+0x73B485`
2. x8：`mpengine.dll+0x6F695 → mpengine.dll+0x6E0D7 → mpengine.dll+0x6E077 → mpengine.dll+0x753815 → mpengine.dll+0x73B485 → mpengine.dll+0x737BC8 → mpengine.dll+0x732AD3 → mpengine.dll+0x734C82 → mpengine.dll+0x7892DA → mpengine.dll+0x76CE45`
3. x8：`mpengine.dll+0x7279C → mpengine.dll+0x6F7C3 → mpengine.dll+0x6E0D7 → mpengine.dll+0x6E077 → mpengine.dll+0x753815 → mpengine.dll+0x73B485 → mpengine.dll+0x737B9D → mpengine.dll+0x732AD3 → mpengine.dll+0x734C82 → mpengine.dll+0x7892DA`
4. x6：`mpengine.dll+0x6F6AB → mpengine.dll+0x6E0D7 → mpengine.dll+0x6E077 → mpengine.dll+0x753815 → mpengine.dll+0x73B485 → mpengine.dll+0x73C1E6 → mpengine.dll+0x7357F9 → mpengine.dll+0x78C42A → mpengine.dll+0x76CE45 → mpengine.dll+0x74B991`
5. x5：`mpengine.dll+0x3A361 → mpengine.dll+0xC6A88 → mpengine.dll+0xC1F02 → mpengine.dll+0xC02BB → mpengine.dll+0x6FC2A → mpengine.dll+0x6E0D7 → mpengine.dll+0x6E077 → mpengine.dll+0x753815 → mpengine.dll+0x73B485 → mpengine.dll+0x737BC8`

### TID 25332（PID 24304 WorkBuddy-app.exe，样本 454）

- 该线程样本占全局 1.5%（454 / 29742）

1. x19：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xCD → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x194 → ntoskrnl.exe!EtwpStackWalkApc+0x53 → ntoskrnl.exe!KiDeliverApc+0x338 → ntoskrnl.exe!KiApcInterrupt+0x2FF → ntoskrnl.exe!KiExitDispatcher+0x74 → ntoskrnl.exe!KeSetEvent+0xEA → ntoskrnl.exe!NtSetEvent+0xBD`
2. x12：`ntdll.dll!LdrpDispatchUserCallTarget+0x12 → WorkBuddy-app.exe+0x78ED302 → WorkBuddy-app.exe+0x2EAF2A4 → WorkBuddy-app.exe+0x81B65F0 → WorkBuddy-app.exe+0x7AF010F → WorkBuddy-app.exe+0x7AF2483 → WorkBuddy-app.exe+0x2A0699E → WorkBuddy-app.exe+0x3483F06 → WorkBuddy-app.exe+0x4BADB01 → WorkBuddy-app.exe+0x34774C4`
3. x5：`WorkBuddy-app.exe+0x47274DA → WorkBuddy-app.exe+0x472C83E → WorkBuddy-app.exe+0x34761AC → WorkBuddy-app.exe+0x2EA215F → WorkBuddy-app.exe+0x2EAB9D1 → WorkBuddy-app.exe+0x2EAAF7E → WorkBuddy-app.exe+0x471413F → WorkBuddy-app.exe+0x471B13D → WorkBuddy-app.exe+0x4832F8D → WorkBuddy-app.exe+0x483B610`
4. x4：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xE0 → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x194 → ntoskrnl.exe!EtwpStackWalkApc+0x53 → ntoskrnl.exe!KiDeliverApc+0x338 → ntoskrnl.exe!KiApcInterrupt+0x2FF → ntoskrnl.exe!KiExitDispatcher+0x74 → ntoskrnl.exe!KeSetEvent+0xEA → ntoskrnl.exe!NtSetEvent+0xBD`
5. x3：`WorkBuddy-app.exe+0x4DA4DF1 → WorkBuddy-app.exe+0x87D6EB4 → WorkBuddy-app.exe+0x87DA0F9 → WorkBuddy-app.exe+0x3317213 → WorkBuddy-app.exe+0x802DBBD → WorkBuddy-app.exe+0x804EB8A → WorkBuddy-app.exe+0x804E194 → WorkBuddy-app.exe+0x3C51B6E → WorkBuddy-app.exe+0x3C50603 → WorkBuddy-app.exe+0x4BB5627`


## 8. 按进程聚合的调用栈（Top 12 进程，各 Top 5）

### PID 26852（editor_sdk.exe，样本 6550，占全局 22.0%，线程数 1）

1. x113：`ntoskrnl.exe!ExReleaseResourceLite+0x72 → ntoskrnl.exe!SeQueryInformationToken+0x102 → bindflt.sys!BfGetMappingContexts+0x1E4 → bindflt.sys!BfPreCreate+0x22E → FLTMGR.SYS!FltpPerformPreCallbacksWorker+0x36B → FLTMGR.SYS!FltpPassThroughFastIo+0xC3 → FLTMGR.SYS!FltpFastIoQueryOpen+0x131 → ntoskrnl.exe!IopQueryInformation+0x14F → ntoskrnl.exe!IopParseDevice+0xFA2 → ntoskrnl.exe!ObpLookupObjectName+0x1117`
2. x105：`ntoskrnl.exe!ExpAcquireResourceSharedLite+0x86 → ntoskrnl.exe!ExAcquireResourceSharedLite+0x44 → FLTMGR.SYS!FltPerformSynchronousIo+0x17F → Wof.sys+0x2606A → FLTMGR.SYS!FltpPerformPreCallbacksWorker+0x36B → FLTMGR.SYS!FltpPassThroughInternal+0xCA → FLTMGR.SYS!FltpPassThrough+0x541 → FLTMGR.SYS!FltpDispatch+0x8B → ntoskrnl.exe!IofCallDriver+0x55 → ntoskrnl.exe!IopSynchronousServiceTail+0x361`
3. x97：`ntoskrnl.exe!KeAcquireInStackQueuedSpinLock+0x28 → ntoskrnl.exe!ExAcquireResourceExclusiveLite+0xB0 → Ntfs.sys!NtfsAcquireExclusiveFcb+0x90 → Ntfs.sys!NtfsCommonClose+0x134 → Ntfs.sys!NtfsFsdClose+0x2D3 → ntoskrnl.exe!IofCallDriver+0x55 → FLTMGR.SYS!FltpLegacyProcessingAfterPreCallbacksCompleted+0x28F → FLTMGR.SYS!FltpDispatch+0xA3 → ntoskrnl.exe!IofCallDriver+0x55 → ntoskrnl.exe!IopDeleteFile+0x14F`
4. x88：`ntdll.dll!RtlpLowFragHeapAllocFromContext+0x254 → ntdll.dll!RtlpAllocateHeapInternal+0x9A7 → editor_sdk.exe+0x58B6940 → editor_sdk.exe+0x5877784 → editor_sdk.exe+0x4C79F68 → editor_sdk.exe+0x4C74DAD → editor_sdk.exe+0x4C4551A → editor_sdk.exe+0x4C44FEF → editor_sdk.exe+0x4C44C82 → editor_sdk.exe+0x4C44B0A`
5. x83：`ntoskrnl.exe!ExpAcquireResourceSharedLite+0x16F → ntoskrnl.exe!ExAcquireResourceSharedLite+0x44 → FLTMGR.SYS!FltAcquireResourceShared+0x26 → bindflt.sys!BfMappingLookup+0xD0 → bindflt.sys!BfCombinedMappingLookup+0x9A → bindflt.sys!BfPreCreate+0x4A6 → FLTMGR.SYS!FltpPerformPreCallbacksWorker+0x36B → FLTMGR.SYS!FltpPassThroughInternal+0xCA → FLTMGR.SYS!FltpCreate+0x310 → ntoskrnl.exe!IofCallDriver+0x55`

### PID 20676（MsMpEng.exe，样本 4138，占全局 13.9%，线程数 23）

1. x74：`mpengine.dll+0x3A9FF → mpengine.dll+0x3A4CD → mpengine.dll+0xC6A88 → mpengine.dll+0xC1F02 → mpengine.dll+0xC02BB → mpengine.dll+0x6FC2A → mpengine.dll+0x6E0D7 → mpengine.dll+0x6E077 → mpengine.dll+0x753815 → mpengine.dll+0x73B485`
2. x48：`mpengine.dll+0x3A9FF → mpengine.dll+0x3A195 → mpengine.dll+0xC6A88 → mpengine.dll+0xC1F02 → mpengine.dll+0xC02BB → mpengine.dll+0x6FC2A → mpengine.dll+0x6E0D7 → mpengine.dll+0x6E077 → mpengine.dll+0x753815 → mpengine.dll+0x73B485`
3. x44：`mpengine.dll+0x1AB862 → mpengine.dll+0x12F69B → ? → mpengine.dll+0x90999 → mpengine.dll+0x95AA9 → mpengine.dll+0x86CD6 → mpengine.dll+0x8698E → mpengine.dll+0x61C00 → mpengine.dll+0x9D082 → mpengine.dll+0x9B80C`
4. x34：`? → mpengine.dll+0x90999 → mpengine.dll+0x95AA9 → mpengine.dll+0x86CD6 → mpengine.dll+0x8698E → mpengine.dll+0x61C00 → mpengine.dll+0x9D082 → mpengine.dll+0x9B80C → mpengine.dll+0x9B1A3 → mpengine.dll+0x1682BF`
5. x30：`mpengine.dll+0x831FA → mpengine.dll+0x12F162 → ? → mpengine.dll+0x90999 → mpengine.dll+0x95AA9 → mpengine.dll+0x86CD6 → mpengine.dll+0x8698E → mpengine.dll+0x61C00 → mpengine.dll+0x9D082 → mpengine.dll+0x9B80C`

### PID 21004（WorkBuddy-app.exe，样本 4053，占全局 13.6%，线程数 20）

1. x270：`? → ? → ? → ? → WorkBuddy-app.exe+0x45259EE → WorkBuddy-app.exe+0x46077EA → WorkBuddy-app.exe+0x4513648 → WorkBuddy-app.exe+0x44DFF7F → WorkBuddy-app.exe+0x3DC3E84 → WorkBuddy-app.exe+0x1009441`
2. x176：`WorkBuddy-app.exe+0x3DE11FA → WorkBuddy-app.exe+0x102FE5B → WorkBuddy-app.exe+0x292A6BF → WorkBuddy-app.exe+0x6538C2 → WorkBuddy-app.exe!uv_thread_detach+0x9B → WorkBuddy-app.exe+0x4D6043F → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
3. x171：`? → WorkBuddy-app.exe+0x4613CD6 → ? → ? → ? → ? → WorkBuddy-app.exe+0x45259EE → WorkBuddy-app.exe+0x46077EA → WorkBuddy-app.exe+0x4513648 → WorkBuddy-app.exe+0x44DFF7F`
4. x87：`? → WorkBuddy-app.exe+0x46231C6 → ? → ? → ? → ? → WorkBuddy-app.exe+0x45259EE → WorkBuddy-app.exe+0x46077EA → WorkBuddy-app.exe+0x4513648 → WorkBuddy-app.exe+0x44DFF7F`
5. x61：`WorkBuddy-app.exe+0x3E165A8 → WorkBuddy-app.exe+0x1056BEB → WorkBuddy-app.exe+0x1054CF8 → WorkBuddy-app.exe+0x1054CA6 → WorkBuddy-app.exe+0x102A92D → WorkBuddy-app.exe+0x3E10BA1 → WorkBuddy-app.exe+0x3DF2DA1 → WorkBuddy-app.exe+0x40D7440 → WorkBuddy-app.exe+0x458ABFA → WorkBuddy-app.exe+0x45478DE`

### PID 14012（WorkBuddy-app.exe，样本 3274，占全局 11.0%，线程数 10）

1. x34：`ntdll.dll!LdrpDispatchUserCallTarget+0x12 → WorkBuddy-app.exe+0x296A6F0 → WorkBuddy-app.exe+0x2E47749 → WorkBuddy-app.exe!v8::Extension::dependency_count+0x1B1 → WorkBuddy-app.exe+0x471B13D → WorkBuddy-app.exe+0x4832F8D → WorkBuddy-app.exe+0x483B610 → WorkBuddy-app.exe+0x270BF4E → WorkBuddy-app.exe+0x20E3FCF → WorkBuddy-app.exe+0x25513A1`
2. x32：`WorkBuddy-app.exe+0x4AAE1C3 → WorkBuddy-app.exe+0x3098613 → WorkBuddy-app.exe+0x4AAEDFD → WorkBuddy-app.exe+0x2AAB601 → WorkBuddy-app.exe+0x2AAAB2B → WorkBuddy-app.exe+0x491F351 → WorkBuddy-app.exe+0x2AA9316 → WorkBuddy-app.exe+0x2AA908A → WorkBuddy-app.exe+0x2F3A69A → WorkBuddy-app.exe+0x2A9B57C`
3. x22：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xCD → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x194 → ntoskrnl.exe!EtwpStackWalkApc+0x53 → ntoskrnl.exe!KiDeliverApc+0x338 → ntoskrnl.exe!KiCheckForKernelApcDelivery+0x2B → ntoskrnl.exe!KeLeaveCriticalRegion+0x38 → Npfs.SYS+0xDBBA → ntoskrnl.exe!IofCallDriver+0x55`
4. x18：`WorkBuddy-app.exe+0x4C66AA7 → WorkBuddy-app.exe+0x4AAE13F → WorkBuddy-app.exe+0x4AAE479 → WorkBuddy-app.exe+0x3098613 → WorkBuddy-app.exe+0x4AAEDFD → WorkBuddy-app.exe+0x2AAB601 → WorkBuddy-app.exe+0x2AAAB2B → WorkBuddy-app.exe+0x491F351 → WorkBuddy-app.exe+0x2AA9316 → WorkBuddy-app.exe+0x2AA908A`
5. x17：`WorkBuddy-app.exe+0x4BC5D89 → WorkBuddy-app.exe+0x4C67564 → WorkBuddy-app.exe+0x4AAE2D9 → WorkBuddy-app.exe+0x4AAE479 → WorkBuddy-app.exe+0x4AAE479 → WorkBuddy-app.exe+0x3098613 → WorkBuddy-app.exe+0x4AAEDFD → WorkBuddy-app.exe+0x2AAB601 → WorkBuddy-app.exe+0x2AAAB2B → WorkBuddy-app.exe+0x491F351`

### PID 24304（WorkBuddy-app.exe，样本 1347，占全局 4.5%，线程数 6）

1. x21：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xCD → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x194 → ntoskrnl.exe!EtwpStackWalkApc+0x53 → ntoskrnl.exe!KiDeliverApc+0x338 → ntoskrnl.exe!KiApcInterrupt+0x2FF → ntoskrnl.exe!KiExitDispatcher+0x74 → ntoskrnl.exe!KeSetEvent+0xEA → ntoskrnl.exe!NtSetEvent+0xBD`
2. x16：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xCD → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x128 → ntoskrnl.exe!EtwpStackTraceDispatcher+0x135 → ntoskrnl.exe+0x41E6C3 → ntoskrnl.exe!EtwTraceSiloKernelEvent+0x99 → ntoskrnl.exe!EtwTraceReadyThread+0x11C → ntoskrnl.exe+0x4550F9 → ntoskrnl.exe!KeSetEvent+0xEA`
3. x12：`ntdll.dll!LdrpDispatchUserCallTarget+0x12 → WorkBuddy-app.exe+0x78ED302 → WorkBuddy-app.exe+0x2EAF2A4 → WorkBuddy-app.exe+0x81B65F0 → WorkBuddy-app.exe+0x7AF010F → WorkBuddy-app.exe+0x7AF2483 → WorkBuddy-app.exe+0x2A0699E → WorkBuddy-app.exe+0x3483F06 → WorkBuddy-app.exe+0x4BADB01 → WorkBuddy-app.exe+0x34774C4`
4. x11：`ntdll.dll!LdrpDispatchUserCallTarget+0x12 → WorkBuddy-app.exe+0x28B231B → WorkBuddy-app.exe+0x28B1DFA → WorkBuddy-app.exe+0x29DAD58 → WorkBuddy-app.exe+0x2EB0145 → WorkBuddy-app.exe+0x4903DB3 → WorkBuddy-app.exe+0x47DFA3A → WorkBuddy-app.exe+0x47DF2E8 → WorkBuddy-app.exe+0x471B13D → WorkBuddy-app.exe+0x4832F8D`
5. x8：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xCD → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x194 → ntoskrnl.exe!EtwpStackWalkApc+0x53 → ntoskrnl.exe!KiDeliverApc+0x338 → ntoskrnl.exe!KiSwapThread+0x827 → ntoskrnl.exe!KiCommitThreadWait+0x14F → ntoskrnl.exe!KeRemoveQueueEx+0x263 → ntoskrnl.exe!IoRemoveIoCompletion+0x98`

### PID 4（System，样本 1259，占全局 4.2%，线程数 47）

1. x16：`ntoskrnl.exe!MiZeroPage+0x238 → ntoskrnl.exe!MiZeroLargePages+0xD08 → ntoskrnl.exe!MiZeroLargePageThread+0x88 → ntoskrnl.exe!PspSystemThreadStartup+0x55 → ntoskrnl.exe!KiStartSystemThread+0x28`
2. x12：`ntoskrnl.exe!MiUnlinkFreeOrZeroedPage+0x3BA → ntoskrnl.exe!MiZeroPage+0xBED → ntoskrnl.exe!MiZeroLargePages+0xD08 → ntoskrnl.exe!MiZeroLargePageThread+0x88 → ntoskrnl.exe!PspSystemThreadStartup+0x55 → ntoskrnl.exe!KiStartSystemThread+0x28`
3. x11：`ntoskrnl.exe!MiZeroPage+0xC38 → ntoskrnl.exe!MiZeroLargePages+0xD08 → ntoskrnl.exe!MiZeroLargePageThread+0x88 → ntoskrnl.exe!PspSystemThreadStartup+0x55 → ntoskrnl.exe!KiStartSystemThread+0x28`
4. x11：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xCD → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x128 → ntoskrnl.exe!EtwpStackTraceDispatcher+0x135 → ntoskrnl.exe+0x488FBD → ntoskrnl.exe!EtwTraceContextSwap+0x83 → ntoskrnl.exe!SwapContext+0x614 → ntoskrnl.exe!KiSwapContext+0x76 → ntoskrnl.exe!KiSwapThread+0x500`
5. x10：`ntoskrnl.exe!MiMapPagesToZero+0x667 → ntoskrnl.exe!MiZeroLargePages+0xCF5 → ntoskrnl.exe!MiZeroLargePageThread+0x88 → ntoskrnl.exe!PspSystemThreadStartup+0x55 → ntoskrnl.exe!KiStartSystemThread+0x28`

### PID 2120（dwm.exe，样本 893，占全局 3.0%，线程数 3）

1. x19：`ntdll.dll!LdrpDispatchUserCallTarget+0x12 → dwmcore.dll+0x6FA9F → dwmcore.dll+0x6DFB9 → dwmcore.dll+0x26B69 → KERNEL32.DLL+0x17374 → ntdll.dll!RtlUserThreadStart+0x21`
2. x18：`dwmcore.dll+0x853D3 → dwmcore.dll+0x827CD → dwmcore.dll+0x7717F → dwmcore.dll+0x90E52 → dwmcore.dll+0x90BBE → dwmcore.dll+0x6F307 → dwmcore.dll+0x70715 → dwmcore.dll+0x6E024 → dwmcore.dll+0x26B69 → KERNEL32.DLL+0x17374`
3. x14：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xCD → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x194 → ntoskrnl.exe!EtwpStackWalkApc+0x53 → ntoskrnl.exe!KiDeliverApc+0x338 → ntoskrnl.exe!KiSwapThread+0x827 → ntoskrnl.exe!KiCommitThreadWait+0x14F → ntoskrnl.exe!KeWaitForSingleObject+0x233 → ntoskrnl.exe!ObWaitForSingleObject+0x91`
4. x10：`dwmcore.dll+0x88767 → dwmcore.dll+0x8D861 → dwmcore.dll+0x8E7B9 → dwmcore.dll+0x8F9CE → dwmcore.dll+0x8F901 → dwmcore.dll+0x8F8A6 → dwmcore.dll+0x72E0F → dwmcore.dll+0x705EF → dwmcore.dll+0x6E024 → dwmcore.dll+0x26B69`
5. x9：`ntoskrnl.exe!RtlpxVirtualUnwind+0x188 → ntoskrnl.exe!RtlpWalkFrameChain+0x3E0 → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x194 → ntoskrnl.exe!EtwpStackWalkApc+0x53 → ntoskrnl.exe!KiDeliverApc+0x338 → ntoskrnl.exe!KiCheckForKernelApcDelivery+0x2B → ntoskrnl.exe!KeLeaveCriticalRegion+0x38 → dxgkrnl.sys+0x5151 → dxgkrnl.sys+0x5107`

### PID 0（Idle，样本 663，占全局 2.2%，线程数 1）

1. x12：`amdkmdag.sys+0x20C5A96 → amdkmdag.sys+0x1F69B0D`
2. x12：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xCD → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x128 → ntoskrnl.exe!EtwpStackTraceDispatcher+0x135 → ntoskrnl.exe+0x41E6C3 → ntoskrnl.exe!EtwTraceSiloKernelEvent+0x99 → ntoskrnl.exe!EtwTraceReadyThread+0x11C → ntoskrnl.exe+0x4550F9 → ntoskrnl.exe!KePulseEvent+0xC5`
3. x7：`ntoskrnl.exe!KiInsertQueueDpc+0x289 → ntoskrnl.exe!PpmCheckSnapAllDeliveredPerformance+0x51D → ntoskrnl.exe!PpmCheckRun+0x40 → ntoskrnl.exe!PpmCheckStart+0x106 → ntoskrnl.exe!PpmCheckPeriodicStart+0x3E → ntoskrnl.exe!KiExecuteAllDpcs+0x30E → ntoskrnl.exe!KiRetireDpcList+0x1F4 → ntoskrnl.exe!KiIdleLoop+0x9E`
4. x6：`ntoskrnl.exe!EtwpLogKernelEvent+0x5 → ntoskrnl.exe!PerfInfoLogInterrupt+0xEF → ntoskrnl.exe!KiInterruptSubDispatch+0x13B → ntoskrnl.exe!KiInterruptDispatch+0x37 → ntoskrnl.exe!KiIdleLoop+0x5A`
5. x5：`ntoskrnl.exe!KiCheckForTimerExpiration+0x296 → ntoskrnl.exe!KeAccumulateTicks+0x30 → ntoskrnl.exe!KiUpdateRunTime+0x5D → ntoskrnl.exe!KiUpdateTime+0x4A1 → ntoskrnl.exe!KeClockInterruptNotify+0x2E3 → ntoskrnl.exe!HalpTimerClockInterrupt+0xE2 → ntoskrnl.exe!KiCallInterruptServiceRoutine+0xA5 → ntoskrnl.exe!KiInterruptSubDispatchNoLockNoEtw+0xFA → ntoskrnl.exe!KiInterruptDispatchNoLockNoEtw+0x37 → ntoskrnl.exe!KiIdleLoop+0x5A`

### PID 11008（WorkBuddy-app.exe，样本 528，占全局 1.8%，线程数 15）

1. x21：`WorkBuddy-app.exe+0x211CD08 → WorkBuddy-app.exe+0x211C44A → WorkBuddy-app.exe+0x2098C0A → WorkBuddy-app.exe+0x209775E → WorkBuddy-app.exe+0x2097422 → WorkBuddy-app.exe+0x471B13D → WorkBuddy-app.exe+0x4832F8D → WorkBuddy-app.exe+0x483B610 → WorkBuddy-app.exe+0x270BF4E → WorkBuddy-app.exe+0x20E3FCF`
2. x12：`ntoskrnl.exe!RtlpLookupFunctionEntryForStackWalks+0xCD → ntoskrnl.exe!RtlpWalkFrameChain+0x34E → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x194 → ntoskrnl.exe!EtwpStackWalkApc+0x53 → ntoskrnl.exe!KiDeliverApc+0x338 → ntoskrnl.exe!KiSwapThread+0x827 → ntoskrnl.exe!KiCommitThreadWait+0x14F → ntoskrnl.exe!KeWaitForSingleObject+0x233 → ntoskrnl.exe!KeWaitForMultipleObjects+0x45B`
3. x10：`ntoskrnl.exe!MmUnlockLoadedModuleListShared+0x2C → ntoskrnl.exe!MmIsSessionExecutionValid+0x7A → ntoskrnl.exe!RtlpWalkFrameChain+0x88B → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpGetStackExtendedHeaderItem+0x4D → ntoskrnl.exe!EtwpEventWriteFull+0x931 → ntoskrnl.exe!EtwWriteEx+0x1A2 → ntoskrnl.exe!EtwWriteTransfer+0x2B → win32kbase.sys!EtwTraceAuditApiSetWinEventHook+0x23B → win32kbase.sys!GetW32kEtwEnabledKeyword+0x4FB`
4. x6：`ntdll.dll!LdrpDispatchUserCallTarget+0x12 → USER32.dll+0x213A2 → USER32.dll+0x1E859 → USER32.dll+0x1E7D4 → ntdll.dll!KiUserCallbackDispatcherContinue+0x0 → ntoskrnl.exe!KeUserModeCallback+0x1E5 → win32kfull.sys+0x5D222 → win32kfull.sys+0x5CD54 → win32kfull.sys+0x5C524 → win32kfull.sys!EditionKeyEventLLHook+0x11E`
5. x6：`ntoskrnl.exe!MmUnlockLoadedModuleListShared+0x2C → ntoskrnl.exe!MmIsSessionExecutionValid+0x7A → ntoskrnl.exe!RtlpWalkFrameChain+0x88B → ntoskrnl.exe!RtlWalkFrameChain+0x11C → ntoskrnl.exe!EtwpTraceStackWalk+0x128 → ntoskrnl.exe!EtwpStackTraceDispatcher+0x135 → ntoskrnl.exe+0x488FBD → ntoskrnl.exe!EtwTraceContextSwap+0x83 → ntoskrnl.exe!SwapContext+0x614 → ntoskrnl.exe!KiSwapContext+0x76`

### PID 13872（ksomisc.exe，样本 520，占全局 1.7%，线程数 15）

1. x8：`ntoskrnl.exe!KeQueryValuesThread+0x5D → ntoskrnl.exe!PsQueryStatisticsProcess+0x111 → ntoskrnl.exe!ExpCopyProcessInfo+0x42 → ntoskrnl.exe!ExpGetProcessInformation+0x9F1 → ntoskrnl.exe!ExpQuerySystemInformation+0xD07 → ntoskrnl.exe!NtQuerySystemInformation+0x37 → ntoskrnl.exe!KiSystemServiceCopyEnd+0x28`
2. x6：`ntoskrnl.exe!KeQueryValuesThread+0x19F → ntoskrnl.exe!PsQueryStatisticsProcess+0x111 → ntoskrnl.exe!ExpCopyProcessInfo+0x42 → ntoskrnl.exe!ExpGetProcessInformation+0x9F1 → ntoskrnl.exe!ExpQuerySystemInformation+0xD07 → ntoskrnl.exe!NtQuerySystemInformation+0x37 → ntoskrnl.exe!KiSystemServiceCopyEnd+0x28`
3. x5：`ntdll.dll!LdrpSnapModule+0x2D6 → ntdll.dll!LdrpProcessWork+0x3C → ntdll.dll!LdrpWorkCallback+0x73 → ntdll.dll!TppWorkpExecuteCallback+0x130 → ntdll.dll!TppWorkerThread+0x68A → kernel32.dll!BaseThreadInitThunk+0x14 → ntdll.dll!RtlUserThreadStart+0x21`
4. x5：`ntoskrnl.exe!KiPageFault+0x324`
5. x4：`imagehlp.dll!UpdateDebugInfoFileEx+0xBF0 → imagehlp.dll!IsBufferCleanOfInvalidMarkers+0x3D → imagehlp.dll!UpdateDebugInfoFileEx+0x571 → imagehlp.dll!ImageGetCertificateDataEx+0x7E → wintrust.dll!mssip32DllUnregisterServer+0xA3D → wintrust.dll+0x3E0EB → wintrust.dll!CryptSIPGetSignedDataMsg+0xA7 → crypt32.dll!CryptSIPGetSignedDataMsg+0xA0 → crypt32.dll!CryptMemRealloc+0x9AE → crypt32.dll+0x55314`

### PID 4272（ksomisc.exe，样本 514，占全局 1.7%，线程数 14）

1. x9：`ntoskrnl.exe!ObReferenceObjectSafeWithTag+0xE → ntoskrnl.exe!ExpGetProcessInformation+0xEE7 → ntoskrnl.exe!ExpQuerySystemInformation+0xD07 → ntoskrnl.exe!NtQuerySystemInformation+0x37 → ntoskrnl.exe!KiSystemServiceCopyEnd+0x28`
2. x6：`ntoskrnl.exe!KiPageFault+0x324`
3. x5：`ntdll.dll!LdrpSnapModule+0x2D6 → ntdll.dll!LdrpProcessWork+0x3C → ntdll.dll!LdrpWorkCallback+0x73 → ntdll.dll!TppWorkpExecuteCallback+0x130 → ntdll.dll!TppWorkerThread+0x68A → kernel32.dll!BaseThreadInitThunk+0x14 → ntdll.dll!RtlUserThreadStart+0x21`
4. x5：`imagehlp.dll!UpdateDebugInfoFileEx+0xBF0 → imagehlp.dll!IsBufferCleanOfInvalidMarkers+0x3D → imagehlp.dll!UpdateDebugInfoFileEx+0x571 → imagehlp.dll!ImageGetCertificateDataEx+0x7E → wintrust.dll!mssip32DllUnregisterServer+0xA3D → wintrust.dll+0x3E0EB → wintrust.dll!CryptSIPGetSignedDataMsg+0xA7 → crypt32.dll!CryptSIPGetSignedDataMsg+0xA0 → wintrust.dll!SoftpubLoadMessage+0x78F → wintrust.dll!SoftpubLoadMessage+0x285`
5. x5：`kpluginconfigcenter64.dll+0xAFC3 → kpluginconfigcenter64.dll+0xFC04 → kpluginconfigcenter64.dll+0x10967 → kpluginconfigcenter64.dll+0xF406 → kpluginconfigcenter64.dll+0xF797 → kpluginconfigcenter64.dll+0x18401 → kpluginconfigcenter64.dll+0x15918 → kpluginconfigcenter64.dll+0x16E7B → ksolite.dll+0x69B0FD → ksolite.dll+0x699267`

### PID 14824（logman.exe，样本 448，占全局 1.5%，线程数 1）

1. x18：`ntoskrnl.exe!ExReleaseResourceLite+0x72 → FLTMGR.SYS!FltReleaseResource+0x10 → bindflt.sys!BfGetMappingContexts+0x276 → bindflt.sys!BfPreCreate+0x22E → FLTMGR.SYS!FltpPerformPreCallbacksWorker+0x36B → FLTMGR.SYS!FltpPassThroughFastIo+0xC3 → FLTMGR.SYS!FltpFastIoQueryOpen+0x131 → ntoskrnl.exe!IopQueryInformation+0x14F → ntoskrnl.exe!IopParseDevice+0xFA2 → ntoskrnl.exe!ObpLookupObjectName+0x1117`
2. x17：`ntoskrnl.exe!ExpReleaseResourceSharedForThreadLite+0x188 → ntoskrnl.exe!ExReleaseResourceLite+0xF3 → Ntfs.sys!NtfsReleaseFcbEx+0x52 → Ntfs.sys!NtfsWalkUpTree+0xCFD → Ntfs.sys!NtfsBuildNormalizedNameWithTxfIsolation+0x97 → Ntfs.sys!NtfsBuildNormalizedNameWithSystemSpecialCases+0xF7 → Ntfs.sys!NtfsQueryNameInfo+0x49D → Ntfs.sys!NtfsCommonQueryInformation+0xA4D → Ntfs.sys!NtfsFsdDispatchSwitch+0x156 → Ntfs.sys!NtfsFsdDispatchWait+0x40`
3. x11：`ntoskrnl.exe!ExpAcquireResourceSharedLite+0x86 → ntoskrnl.exe!ExAcquireResourceSharedLite+0x44 → ntoskrnl.exe!SeLockSubjectContext+0x28 → ntoskrnl.exe!SeAccessCheckWithHintWithAdminlessChecks+0x11F → ntoskrnl.exe!SeAccessCheckWithHint+0x64 → ntoskrnl.exe!ObpLookupObjectName+0x1CD → ntoskrnl.exe!ObOpenObjectByNameEx+0x1FA → ntoskrnl.exe!NtOpenSymbolicLinkObject+0x92 → ntoskrnl.exe!KiSystemServiceCopyEnd+0x28`
4. x9：`ntoskrnl.exe!ExReleaseFastMutex+0x38 → Ntfs.sys!NtfsWalkUpTree+0x291 → Ntfs.sys!NtfsBuildNormalizedNameWithTxfIsolation+0x97 → Ntfs.sys!NtfsBuildNormalizedNameWithSystemSpecialCases+0xF7 → Ntfs.sys!NtfsQueryNameInfo+0x49D → Ntfs.sys!NtfsCommonQueryInformation+0xA4D → Ntfs.sys!NtfsFsdDispatchSwitch+0x156 → Ntfs.sys!NtfsFsdDispatchWait+0x40 → ntoskrnl.exe!IofCallDriver+0x55 → FLTMGR.SYS!FltpGetFileName+0x195`
5. x7：`ntoskrnl.exe!CcGetVirtualAddress+0x6D → ntoskrnl.exe!CcMapData+0x82 → Ntfs.sys!NtfsReadMftRecord+0x102 → Ntfs.sys!NtfsReadFileRecord+0xC6 → Ntfs.sys!NtfsLookupInFileRecord+0x9D → Ntfs.sys!NtfsWalkUpTree+0x14C → Ntfs.sys!NtfsBuildNormalizedNameWithTxfIsolation+0x97 → Ntfs.sys!NtfsBuildNormalizedNameWithSystemSpecialCases+0xF7 → Ntfs.sys!NtfsQueryNameInfo+0x49D → Ntfs.sys!NtfsCommonQueryInformation+0xA4D`

