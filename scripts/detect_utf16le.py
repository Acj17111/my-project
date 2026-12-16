#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
detect_utf16le.py - 自动识别指定文件是否为 UTF-16LE 编码。

判据（与 scripts/scan_eol.py 的 detect_utf16 同一套特征，独立成脚本便于单查）
--------------------------------------------------------------------
1) BOM：文件开头 2 字节为 FF FE → 判定 UTF-16LE（确定性证据）。
   （注：FF FE 的 UTF-16LE 解码结果是 \ufeff 零宽无断空格，仅用于识别。）
2) 字节分布（无 BOM 时）：取前 --window 字节，按 2 字节一组统计「高字节为 0x00」
   的比例 —— UTF-16LE 中 ASCII 字符编码为 `低字节 + 00`，因此奇数位（下标 1,3,5…）
   大量是 0x00。比例 >= 0.30 判为 UTF-16LE；若偶数位 0x00 多且奇数位少 → 更像
   UTF-16BE（可加 --json 看到确实不是 LE）；两者都低 → 不是 UTF-16LE。
   例：`70 00 67 00 73 00 71 00 6C 00` 是 "pgsql"，奇数位全是 00 → LE。

参数
----
    path                 要检查的文件路径
    -n, --bytes N        只读前 N 字节（默认 4096，最小 2）
    --window N           字节分布判定的窗口字节数（默认 200，最小 4，会截到已读字节内）
    --json               输出 JSON（含判断依据、统计、错误信息）
    --quiet              只输出一行结论（YES/NO/UNKNOWN），便于脚本取用
    --all                允许一次传入多个路径，逐个检查

单独使用示例
------------
    python scripts/detect_utf16le.py pgsql-install-acl-before-20261203.txt
    python scripts/detect_utf16le.py scripts/scan_eol.py --json
    python scripts/detect_utf16le.py pgsql-install-acl-before-20261203.txt --bytes 64
    python scripts/detect_utf16le.py a.txt b.txt --all --quiet

退出码
------
    0   是 UTF-16LE（或 --all 时全部为 YES）
    1   明确不是 UTF-16LE（或 --all 时存在 NO）
    2   文件不存在 / 空文件 / 读取失败 / 路径是目录 / 参数错误（UNKNOWN）
"""

import argparse
import json
import os
import sys

BOM_LE = b"\xff\xfe"
BOM_BE = b"\xfe\xff"
DEFAULT_READ_BYTES = 4096
DEFAULT_WINDOW = 200
LE_ZERO_RATIO = 0.30  # 奇数位 0x00 占比阈值，与 scan_eol.detect_utf16 一致
BE_ZERO_RATIO = 0.30  # 偶数位 0x00 占比阈值（用于排除 BE / 判定非 LE）


def _read_head(path, nbytes):
    """读取文件前 nbytes 个字节。返回 (data, error)。

    error 为 None 表示读取成功；否则为 (code, message) 字符串元组。
    不走文本模式，避免解码失败干扰字节统计。
    """
    try:
        st = os.stat(path)
    except FileNotFoundError:
        return b"", ("not_found", "文件不存在")
    except PermissionError:
        return b"", ("permission", "没有读取权限")
    except OSError as e:
        return b"", ("os_error", f"无法访问文件：{e}")
    if os.path.isdir(path):
        return b"", ("is_dir", "路径是目录，不是文件")
    if st.st_size == 0:
        return b"", ("empty", "空文件（0 字节），无内容可判断")
    try:
        with open(path, "rb") as fh:
            data = fh.read(nbytes)
    except PermissionError:
        return b"", ("permission", "没有读取权限")
    except OSError as e:
        return b"", ("read_error", f"读取失败：{e}")
    return data, None


def detect(data, window=DEFAULT_WINDOW):
    """按 BOM → 字节分布识别编码。

    返回 dict：verdict（'utf-16-le'/'utf-16-be'/None）、reason、bom、统计字段。
    这是纯函数，便于单测；文件 I/O 在 main() 的 _read_head 完成。
    """
    bom = None
    head = data
    if data[:2] == BOM_LE:
        bom = "utf-16-le"
    elif data[:2] == BOM_BE:
        bom = "utf-16-be"
    if bom == "utf-16-le":
        return {
            "verdict": "utf-16-le",
            "reason": "命中 BOM FF FE，确定为 UTF-16LE",
            "bom": "fffe",
            "le_zero_ratio": None,
            "be_zero_ratio": None,
            "pairs": None,
        }
    if bom == "utf-16-be":
        return {
            "verdict": "utf-16-be",
            "reason": "命中 BOM FE FF，是 UTF-16BE（不是 LE）",
            "bom": "feff",
            "le_zero_ratio": None,
            "be_zero_ratio": None,
            "pairs": None,
        }

    # 无 BOM：按 2 字节一组的零字节分布判断
    head = data[:window]
    pairs = len(head) // 2
    le_zero_ratio = be_zero_ratio = None
    if pairs >= 2:
        even = sum(1 for i in range(0, pairs * 2, 2) if head[i] == 0)
        odd = sum(1 for i in range(0, pairs * 2, 2) if head[i + 1] == 0)
        le_zero_ratio = round(odd / pairs, 3)
        be_zero_ratio = round(even / pairs, 3)
        if le_zero_ratio >= LE_ZERO_RATIO:
            return {
                "verdict": "utf-16-le",
                "reason": f"无 BOM，但奇数位 0x00 占比 {odd}/{pairs}（{le_zero_ratio}），"
                          "符合 UTF-16LE 的 ASCII 字节分布",
                "bom": None,
                "le_zero_ratio": le_zero_ratio,
                "be_zero_ratio": be_zero_ratio,
                "pairs": pairs,
            }
        if be_zero_ratio >= BE_ZERO_RATIO:
            return {
                "verdict": "utf-16-be",
                "reason": f"无 BOM，偶数位 0x00 占比 {even}/{pairs}（{be_zero_ratio}），"
                          "更像 UTF-16BE，不是 UTF-16LE",
                "bom": None,
                "le_zero_ratio": le_zero_ratio,
                "be_zero_ratio": be_zero_ratio,
                "pairs": pairs,
            }
    return {
        "verdict": None,
        "reason": "无 BOM，且 2 字节分组的零字节分布不符合 UTF-16LE（不是 UTF-16LE）",
        "bom": None,
        "le_zero_ratio": le_zero_ratio,
        "be_zero_ratio": be_zero_ratio,
        "pairs": pairs,
    }


def check_file(path, nbytes, window):
    """对单个路径做「读取 + 识别」，返回结构化结果 dict。"""
    if nbytes < 2:
        nbytes = 2
    effective_window = max(window, 4)
    data, error = _read_head(path, nbytes)
    out = {
        "path": path,
        "ok": error is None,
        "bytes_read": len(data),
        "error": None,
    }
    if error is not None:
        code, msg = error
        out.update({
            "verdict": None,
            "result": "UNKNOWN",
            "reason": msg,
            "error_code": code,
        })
        return out

    res = detect(data, effective_window)
    out.update({
        "verdict": res["verdict"],
        "reason": res["reason"],
        "bom": res["bom"],
        "le_zero_ratio": res["le_zero_ratio"],
        "be_zero_ratio": res["be_zero_ratio"],
        "pairs": res["pairs"],
    })
    if res["verdict"] is None:
        out["result"] = "NO"
    elif res["verdict"] == "utf-16-le":
        out["result"] = "YES"
    else:
        out["result"] = "NO"  # 明确是 BE 也归「不是 UTF-16LE」
    return out


def format_one(r, quiet=False):
    """单文件的可读输出。quiet 只输出一行结论。"""
    label = r["path"]
    if quiet:
        verdict = r["result"]
        if verdict == "UNKNOWN":
            return f"UNKNOWN  {label}  ({r['reason']})"
        return f"{verdict}  {label}  ({r['reason']})"

    lines = [f"文件: {label}"]
    if not r["ok"]:
        lines.append(f"结果: UNKNOWN —— {r['reason']}")
        return "\n".join(lines)
    verdict = r["result"]
    if verdict == "YES":
        lines.append("结果: YES —— 是 UTF-16LE")
    elif verdict == "NO":
        if r.get("verdict") == "utf-16-be":
            lines.append("结果: NO —— 不是 UTF-16LE（是 UTF-16BE）")
        else:
            lines.append("结果: NO —— 不是 UTF-16LE")
    else:
        lines.append("结果: UNKNOWN")
    lines.append(f"依据: {r['reason']}")
    lines.append(f"已读字节: {r['bytes_read']}")
    if r.get("pairs"):
        lines.append(
            f"2 字节分组: {r['pairs']} 对；奇数位(LE) 0x00 占比 {r['le_zero_ratio']}；"
            f"偶数位(BE) 0x00 占比 {r['be_zero_ratio']}"
        )
    return "\n".join(lines)


def main(argv=None):
    import argparse as _argparse
    p = _argparse.ArgumentParser(
        description="自动识别指定文件是否为 UTF-16LE 编码",
        formatter_class=_argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例:\n"
            "  python scripts/detect_utf16le.py pgsql-install-acl-before-20261203.txt\n"
            "  python scripts/detect_utf16le.py scripts/scan_eol.py --json\n"
            "  python scripts/detect_utf16le.py a.txt b.txt --all --quiet\n"
            "退出码: 0=UTF-16LE, 1=不是, 2=未知/错误"
        ),
    )
    p.add_argument("path", nargs="+", help="要检查的文件路径（--all 可传多个）")
    p.add_argument("-n", "--bytes", type=int, default=DEFAULT_READ_BYTES,
                   help=f"只读前 N 字节（默认 {DEFAULT_READ_BYTES}，最小 2）")
    p.add_argument("--window", type=int, default=DEFAULT_WINDOW,
                   help=f"字节分布判定窗口字节数（默认 {DEFAULT_WINDOW}，最小 4）")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.add_argument("--quiet", action="store_true", help="只输出一行结论")
    p.add_argument("--all", action="store_true", help="允许一次检查多个文件")
    args = p.parse_args(argv)

    paths = args.path
    if len(paths) > 1 and not args.all:
        p.error("传入了多个路径；要批量检查请加 --all")

    results = [check_file(x, args.bytes, args.window) for x in paths]

    if args.json:
        payload = results[0] if len(results) == 1 else results
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        blocks = [format_one(r, quiet=args.quiet) for r in results]
        print("\n".join(blocks))

    if len(results) == 1:
        r = results[0]
        if r["result"] == "UNKNOWN":
            return 2
        return 0 if r["result"] == "YES" else 1
    # --all：任一 UNKNOWN 优先报 2；否则任一 NO 报 1；全 YES 报 0
    if any(r["result"] == "UNKNOWN" for r in results):
        return 2
    if any(r["result"] == "NO" for r in results):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
