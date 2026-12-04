# 附件 E：C1 / C2 完整哈希值核对清单

> 供本地逐一核对使用。以下所有十六进制字符串均为**完整、未截断**的原值。

| 项目 | 内容 |
| --- | --- |
| 变更编号 | G0 / S2-C |
| 源文件 | `D:\workbuddy\2026-11-13-19-31-51\apply-s2c-failure-recovery.ps1` |
| 生成日期 | 2026-12-04 07:40 (GMT+8) |
| 附件版本 | v1 |
| 主算法 | **SHA-256** |

---

## 1. 核心答案：两份数据的完整哈希值

两份数据**均使用 SHA-256**（NIST FIPS 180-4，输出 256 bit / 64 位十六进制字符）。

### C1（主口径：第 13–317 行，含第 13 行，已删除整行注释）

```
算法      : SHA-256
大写      : 6FCAA2034CB4217653730E9B608C0D12B322D08E704FFB75638DA22A85C326A6
小写      : 6fcaa2034cb4217653730e9b608c0d12b322d08e704ffb75638da22a85c326a6
字节数    : 10621
行数      : 304
```

### C2（对照口径：第 14–317 行，不含第 13 行，已删除整行注释）

```
算法      : SHA-256
大写      : D929086FC183220960533FC4B36E6AECD61B48A43EC410D71C77B01627CA2899
小写      : d929086fc183220960533fc4b36e6aecd61b48a43ec410d71c77b01627ca2899
字节数    : 10589
行数      : 303
```

大写与小写只是同一哈希值的两种显示格式；`sha256sum` 输出小写，`Get-FileHash` 输出大写，比对时请忽略大小写。

### 供 `sha256sum -c` 使用的清单格式

```
6fcaa2034cb4217653730e9b608c0d12b322d08e704ffb75638da22a85c326a6  C1.body
d929086fc183220960533fc4b36e6aecd61b48a43ec410d71c77b01627ca2899  C2.body
```

注意：C1 / C2 是**内存中的字节流，磁盘上没有对应的独立文件**。若要用 `sha256sum` 或 `Get-FileHash` 校验，需先按第 5 节片段把字节流写成文件，且必须保持 UTF-8 无 BOM、LF 换行、末尾有 LF。

---

## 2. 两份数据的定义（核对输入是否一致）

| 项 | C1 | C2 |
| --- | --- | --- |
| 取行起点 | 第 13 行（含） | 第 14 行（含） |
| 取行终点 | 第 317 行 `exit 1` | 第 317 行 `exit 1` |
| 第 1–12 行头部 | 移除 | 移除 |
| 注释处理 | 删除 `lstrip()` 后以 `#` 开头的整行（连同该行 LF，不留空行） | 同 C1 |
| 实际删除的注释 | 原第 147 行，1 行 / 62 字节 | 原第 147 行，1 行 / 62 字节 |
| 编码 | UTF-8 无 BOM | UTF-8 无 BOM |
| 换行符 | LF，无 CRLF | LF，无 CRLF |
| 末尾 | 保留单个 LF | 保留单个 LF |
| trim / 合并空行 / 重排 | 均未做 | 均未做 |

C1 与 C2 的唯一差异：C1 开头多出 32 字节 `$ErrorActionPreference = 'Stop'\n`；`C1[32:] == C2` 为 True。详见附件 D。

---

## 3. 其他算法的完整值（仅用于排查本地工具默认算法）

附件 A–E 及提交给管理员的材料**全部采用 SHA-256**。下表仅在你本地工具默认使用别的算法时用于定位差异，不是提交口径。

| 算法 | 输出长度 | C1 完整值 | C2 完整值 |
| --- | --- | --- | --- |
| MD5 | 32 hex | `41488C01673AD7B6792C68A5062C0D1D` | `9B5C591BE8B7DC228DCA6D91C279DA9C` |
| SHA-1 | 40 hex | `3636DD1CE4E8D00E3D336594FE9B6DA5F0CF8A6D` | `096C84CFC2C5ECD7F28DFC22FFE9FBD0AC888EE4` |
| SHA-224 | 56 hex | `00F7CF28A5B285BBD11EDF620CA1F19A1714B872889CC32EAFBCB91C` | `A3AE74EBB6F1A87B5B27AE2BAE5EE8D00D591763352FF0193BB11238` |
| **SHA-256** | **64 hex** | `6FCAA2034CB4217653730E9B608C0D12B322D08E704FFB75638DA22A85C326A6` | `D929086FC183220960533FC4B36E6AECD61B48A43EC410D71C77B01627CA2899` |
| SHA-384 | 96 hex | `2F6567F2C935DAEFF8CA404C2841E03CCC13A024B7A4F5BB90F21E9C9A674ED8E735061319BC0FAA0884A3D84A937623` | `CDC538598D16B28BB0E7362888F09CDDBF928D602C2988E7B1D31B1ECE94D69D541BDFAE484F877F573D66366EFDE836` |
| SHA-512 | 128 hex | `50B2CE54913C45769F1E55982F44E1CBE701D2071D802C7D7773A1CCF82327DE6A0B75F246085AA7E2F725CDA1FF011241CFA7D95B47F2155B4A837F153478B0` | `F51E0A6445D6B7ADB8AB27CD6751A903E3087C80C2F0099CEBDCAB9A65285D64D3ED7A7B27394A8B900C6A25FB68D39C3438E40088385008264C5560E93A35B4` |

整文件（附件 A 口径，SHA-256）作为参照：`B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5`（11,140 字节 / 317 行）。

---

## 4. 与本地结果对不上时的排查顺序

1. **算法**：确认本地用的是 SHA-256，不是 MD5 / SHA-1 / SHA-512（对照第 3 节）。
2. **输入口径**：C1 从第 13 行起、C2 从第 14 行起；若误用整文件或附件 B 的正文，会得到第 3 节之外的其他值。
3. **注释**：必须删除原第 147 行整行注释及其 LF，且不留占位空行。
4. **编码**：源文件须为 UTF-8 无 BOM；从邮件/附件另存若写入 BOM，哈希会变。
5. **换行**：须为 LF；改成 CRLF 会变。
6. **末尾**：须保留文件末尾单个 LF；去掉会变。
7. **空白**：不做 trim、不合并空行、不统一缩进。
8. **大小写**：十六进制大小写不影响哈希值，比对时忽略即可。

---

## 5. 本地复现（Python 3，仅标准库）

```python
import hashlib
lines = open('apply-s2c-failure-recovery.ps1', 'rb').read().decode('utf-8').split('\n')

def data(start):
    kept = [l for l in lines[start:] if not l.lstrip().startswith('#')]
    return '\n'.join(kept).encode('utf-8')

for name, b in (('C1', data(12)), ('C2', data(13))):
    print(name, hashlib.sha256(b).hexdigest().upper(), len(b))

# 如需用 sha256sum / Get-FileHash 校验：
# open('C1.body','wb').write(data(12))
# open('C2.body','wb').write(data(13))
```

也可直接运行 `verify-c1-sha256.py`，其输出包含这两个完整值及四个口径的 `MATCH` 断言。

---

## 6. 声明

- 本次仅做只读计算与文件生成，**未执行该脚本、未调用 sc.exe、未修改服务配置或安全策略**，源文件未被改动。
- `sc.exe` 仍被安全策略拦截，S2-C 配置尚未生效，需管理员放行后另行执行。
- 提交审批时请注明采用 C1 还是 C2，勿与附件 A / B 的哈希混用。
