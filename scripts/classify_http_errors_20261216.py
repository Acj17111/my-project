#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
classify_http_errors_20261216.py - 按 errCode 区分 415 / 413 两种 HTTP 错误码的抓包解析脚本。

背景与判据（对齐本项目实际 errCode 取值，不自定义新码）
----------------------------------------------------
415 Unsupported Media Type ：
  - 上传接口 MIME 白名单拒绝（shared/engine.js `UPLOAD_MIME_WHITELIST`）
    → 415 + `UNSUPPORTED_MEDIA_TYPE`（tests/test_online_smoke.mjs G2 断言这个）
413 Payload Too Large ：
  - 通用 /api/* 请求体超过 1MB（server/index.js MAX_BODY）或 /api/files/upload 超过 8MB
    → 413 + `BODY_TOO_LARGE`（G3 断言这个；server/index.js:188 由 e.code 映射）
  - 上传接口单文件超过 6MB（shared/engine.js:4453）
    → 413 + `FILE_TOO_LARGE`
  - 前置代理（Nginx/CDN 等）可能直接返回无 body 的 413（无 errCode）→ 归入 MISSING_ERRCODE。

输入（两种，互斥）
------------------
  packets                抓包文件路径：JSON 数组，每项是一条「已解析的响应」；
                         或 JSON Lines（每行一条）。也接受 HAR 风格 {entries:[{response:{...}}]}。
                         字段约定（宽松读取，多别名）：
                           errCode / err_code / errorCode / error_code        —— 错误码（大写比较）
                           status / statusCode / status_code                —— HTTP 状态码
                           body / payload（字符串或对象）                     —— 响应体（用于从 JSON 里抽 errCode）
                           url / path                                       —— 可选，便于定位
  --file -               从 stdin 读同一格式（管道场景）

输出（三种模式）
----------------
  默认（表格）：
    每行 `[CLASS] <errCode 或 ->  第 N 条  <定位>`，末行汇总：
      `共 N 条：415=.. 413=.. 其他=.. 缺失=.. 无法解析=..`
  --json                每条结果 + 汇总，机器可读。
  --quiet               只输出一行汇总（便于脚本取用）。

分类规则（顺序即优先级）
------------------------
  1. 解析失败（非 JSON / 缺 body / 结构不合法）              → PARSE_ERROR
  2. 无 errCode 字段（值为空、缺失）                        → MISSING_ERRCODE
  3. errCode 归一化后命中 415 类：
       UNSUPPORTED_MEDIA_TYPE
       （前缀 UNSUPPORTED_ + MEDIA/TYPE 组合；或后缀 _MEDIA_TYPE）
                                                    → 415
  4. 命中 413 类：
       BODY_TOO_LARGE / FILE_TOO_LARGE / PAYLOAD_TOO_LARGE / REQUEST_TOO_LARGE
       （含 _TOO_LARGE 后缀的任一码）                  → 413
       （支持 HAR：response.content.text 里的 JSON 响应体也会被提取 errCode）
  5. 其他 errCode：直接原样归入 OTHER（不猜类别；仅标注已知 name，
     如 AUTH_REQUIRED / VALIDATION_FAILED 等），保留原 errCode 以便下游处理。
  6. 兜底：errCode 不是字符串（数字/null/对象）→ 视为 MISSING_ERRCODE 并附原因。

退出码
------
  0  所有包都识别为 415/413 或其他已知 errCode（无 PARSE_ERROR/MISSING_ERRCODE）
  1  存在 PARSE_ERROR 或 MISSING_ERRCODE（需要人工看）
  2  参数/文件错误（文件不存在、内容不是合法抓包）

使用示例
--------
    python scripts/classify_http_errors_20261216.py packets.json
    python scripts/classify_http_errors_20261216.py packets.jsonl --json
    cat packets.json | python scripts/classify_http_errors_20261216.py --file - --quiet
    python scripts/classify_http_errors_20261216.py packets.json --only 415,413
"""

import argparse
import json
import os
import sys

# ── errCode → 类别 ──────────────────────────────────────────────
CLASS_415 = "415"
CLASS_413 = "413"
CLASS_OTHER = "OTHER"
CLASS_MISSING = "MISSING_ERRCODE"
CLASS_PARSE = "PARSE_ERROR"

# 精确命中表（优先）——本项目真实取值 + 常见等价格式
EXACT_415 = {"UNSUPPORTED_MEDIA_TYPE", "MEDIA_TYPE_UNSUPPORTED", "UNSUPPORTED_MEDIA"}
EXACT_413 = {
    "BODY_TOO_LARGE", "FILE_TOO_LARGE", "PAYLOAD_TOO_LARGE",
    "REQUEST_TOO_LARGE", "CONTENT_TOO_LARGE", "ENTITY_TOO_LARGE",
}

# 后缀兜底（容许命名变体，如 xxx_TOO_LARGE）
SUFFIX_413 = ("_TOO_LARGE", "_TOO_BIG", "_EXCEEDS_LIMIT")
SUFFIX_415 = ("_MEDIA_TYPE", "_UNSUPPORTED_TYPE")


def classify_err_code(err_code):
    """把 errCode 归一化后分类。返回 (类别, 归一化码)。"""
    if err_code is None:
        return CLASS_MISSING, None
    if not isinstance(err_code, str):
        return CLASS_MISSING, None
    code = err_code.strip().upper()
    if not code:
        return CLASS_MISSING, None
    if code in EXACT_415:
        return CLASS_415, code
    if code in EXACT_413:
        return CLASS_413, code
    # 命名变体兜底（先 413 后 415）
    if any(code.endswith(s) for s in SUFFIX_413):
        return CLASS_413, code
    if any(code.endswith(s) for s in SUFFIX_415) or code.startswith("UNSUPPORTED_"):
        return CLASS_415, code
    return CLASS_OTHER, code


def _extract_err_code(item):
    """从一条响应记录里取 errCode（多字段别名 + 响应体 JSON 里的 errCode）。

    返回 (err_code, 来源说明)。找不到返回 (None, None)。
    """
    if not isinstance(item, dict):
        return None, None

    # 1) 顶层字段别名
    for k in ("errCode", "err_code", "errorCode", "error_code", "code"):
        if k in item and item[k] not in (None, ""):
            return item[k], f"field:{k}"

    # 2) body / payload（对象，或 JSON 字符串）
    for k in ("body", "payload", "responseBody", "content"):
        if k not in item:
            continue
        v = item[k]
        if isinstance(v, dict):
            for k2 in ("errCode", "err_code", "errorCode", "error_code"):
                if k2 in v and v[k2] not in (None, ""):
                    return v[k2], f"body.{k2}"
        elif isinstance(v, str) and v.strip():
            try:
                obj = json.loads(v)
                if isinstance(obj, dict):
                    for k2 in ("errCode", "err_code", "errorCode", "error_code"):
                        if k2 in obj and obj[k2] not in (None, ""):
                            return obj[k2], f"body.json.{k2}"
            except (ValueError, TypeError):
                pass
    return None, None


def _status_of(item):
    if not isinstance(item, dict):
        return None
    for k in ("status", "statusCode", "status_code", "code"):
        v = item.get(k)
        if isinstance(v, int) and v >= 100:
            return v
        if isinstance(v, str) and v.isdigit():
            return int(v)
    return None


def _where_of(item):
    if not isinstance(item, dict):
        return "-"
    for k in ("path", "endpoint", "uri", "url"):
        v = item.get(k)
        if isinstance(v, str) and v:
            if k == "url" and "://" in v:
                # 完整 URL 只留路径，去掉协议+域名+query 以免刷屏
                try:
                    from urllib.parse import urlsplit
                    sp = urlsplit(v.split(" ", 1)[-1] if v.startswith(("GET ", "POST ", "PUT ", "DELETE ", "PATCH ")) else v)
                    path = sp.path or "/"
                    method = v.split(" ", 1)[0] if " " in v and v.split(" ", 1)[0].isalpha() else ""
                    return f"{method} {path}".strip() if method else path
                except ValueError:
                    return v
            return v
    return "-"


def _har_unwrap(item):
    """HAR 风格 {request:{url,method}, response:{status,content:{text}}} 展开成扁平结构。

    HAR 本身不保证有 errCode 字段，常见做法是把响应体文本放在 response.content.text 里，
    这里把它当作 body，把 request.url/method 拼成 where，便于脚本按 errCode 识别。
    不是 HAR 结构（没有 dict 的 response）时原样返回。
    """
    if not isinstance(item, dict):
        return item
    resp = item.get("response")
    if not isinstance(resp, dict) or "errCode" in item:
        return item

    flat = dict(resp)
    # where：优先 request.url，其次 url/path（url 单独放，供输出时截取路径）
    req = item.get("request") if isinstance(item.get("request"), dict) else {}
    method = req.get("method")
    url = req.get("url") or item.get("url")
    if url:
        flat.setdefault("url", f"{method} {url}" if method else url)
    # body：content.text 可能是 JSON 字符串，原样作为 body 供后续提取
    content = resp.get("content")
    if isinstance(content, dict) and "text" in content:
        flat.setdefault("body", content["text"])
    return flat


def classify_packet(item):
    """对一条抓包记录做分类，返回结构化 dict。"""
    base = {"where": _where_of(item), "status": _status_of(item)}
    if not isinstance(item, dict):
        return {**base, "errCode": None, "class": CLASS_PARSE,
                "reason": "记录不是对象（无法解析）"}

    # HAR 风格：{request, response:{status, content:{text}}} → 摊平
    item = _har_unwrap(item)
    where = _where_of(item)
    if where != "-":
        base["where"] = where
    st = _status_of(item)
    if st is not None:
        base["status"] = st

    err_code, src = _extract_err_code(item)
    if err_code is None:
        # 是否完全没有 errCode 字段：给出原因（区分「body 不是 JSON」与「JSON 里没这个字段」）
        body = item.get("body", item.get("payload"))
        if isinstance(body, int) and not isinstance(body, bool) and item.get("status"):
            # 抓包缺响应体时（如浏览器 DevTools 只存了状态码）用状态码兜底说明
            return {**base, "errCode": None, "class": CLASS_MISSING,
                    "reason": f"缺少响应体与 errCode（仅有 HTTP 状态码 {item['status']}）"}
        if isinstance(body, (str, bytes)) and body and not isinstance(item.get("body"), dict):
            try:
                json.loads(body if isinstance(body, str) else body.decode("utf-8", "replace"))
                reason = "响应体为 JSON 但无 errCode 字段"
            except (ValueError, TypeError):
                reason = "响应体无法解析为 JSON（无 errCode 可取）"
                return {**base, "errCode": None, "class": CLASS_PARSE, "reason": reason}
        else:
            reason = "缺少 errCode 字段"
        return {**base, "errCode": None, "class": CLASS_MISSING, "reason": reason}

    cls, norm = classify_err_code(err_code)
    if cls == CLASS_MISSING:
        return {**base, "errCode": err_code, "class": CLASS_MISSING,
                "reason": f"errCode 不是非空字符串（实际类型 {type(err_code).__name__}）"}

    reason = {
        CLASS_415: "415 Unsupported Media Type（媒体类型/上传白名单拒绝）",
        CLASS_413: "413 Payload Too Large（请求体或文件超限）",
        CLASS_OTHER: f"其他 errCode（{norm}）",
    }.get(cls, "")
    return {**base, "errCode": norm, "class": cls, "reason": reason, "source": src}


def load_packets(path):
    """读抓包文件：JSON 数组 / JSON Lines / HAR。返回 (list, error)。"""
    try:
        raw = sys.stdin.read() if path == "-" else open(path, "r", encoding="utf-8").read()
    except FileNotFoundError:
        return [], ("not_found", "文件不存在")
    except OSError as e:
        return [], ("read_error", f"读取失败：{e}")

    text = raw.strip()
    if not text:
        return [], ("empty", "文件为空（无抓包数据）")

    # 1) 整个文件是 JSON
    try:
        obj = json.loads(text)
        if isinstance(obj, dict) and isinstance(obj.get("entries"), list):
            return obj["entries"], None
        if isinstance(obj, list):
            return obj, None
        if isinstance(obj, dict):
            return [obj], None
        return [], ("bad_format", "JSON 顶层不是数组/对象")
    except ValueError:
        pass

    # 2) JSON Lines：逐行解析，坏行以特殊标记保留（不中断整体）
    items = []
    for i, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        try:
            items.append(json.loads(line))
        except ValueError:
            items.append({"__parse_error__": f"第 {i} 行不是合法 JSON"})
    if items:
        return items, None
    return [], ("bad_format", "既不是 JSON 也不是 JSON Lines")


def summary_line(summary):
    """汇总行的统一格式（避免 str.format 把 415/413 当关键字参数）。"""
    return (
        f"共 {summary['total']} 条："
        f"415={summary.get(CLASS_415, 0)} "
        f"413={summary.get(CLASS_413, 0)} "
        f"其他={summary.get(CLASS_OTHER, 0)} "
        f"缺失={summary.get(CLASS_MISSING, 0)} "
        f"无法解析={summary.get(CLASS_PARSE, 0)}"
    )


def summarize(results):
    s = {"total": len(results), CLASS_415: 0, CLASS_413: 0, CLASS_OTHER: 0,
         CLASS_MISSING: 0, CLASS_PARSE: 0}
    for r in results:
        c = r["class"]
        s[c] = s.get(c, 0) + 1
    return s


def main(argv=None):
    p = argparse.ArgumentParser(
        description="按 errCode 区分 415 / 413 的抓包解析脚本",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例:\n"
            "  python scripts/classify_http_errors_20261216.py packets.json\n"
            "  python scripts/classify_http_errors_20261216.py packets.jsonl --json\n"
            "  cat packets.json | python scripts/classify_http_errors_20261216.py --file - --quiet\n"
            "退出码: 0=全部可识别, 1=有缺失/解析失败, 2=参数或文件错误"
        ),
    )
    p.add_argument("path", nargs="?", help="抓包文件（JSON 数组 / JSONL / HAR）")
    p.add_argument("--file", dest="file", help="另一种写法：抓包文件路径；'-' 表示 stdin")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.add_argument("--quiet", action="store_true", help="只输出一行汇总")
    p.add_argument("--only", default="", help="只显示这些类别，逗号分隔，如 415,413")
    args = p.parse_args(argv)

    target = args.file or args.path
    if not target:
        p.error("需要传入抓包文件路径（或用 --file - 从 stdin 读取）")

    packets, err = load_packets(target)
    if err:
        code, msg = err
        if args.json:
            print(json.dumps({"file": target, "error": msg, "errorCode": code}, ensure_ascii=False))
        else:
            print(f"错误：{msg}（{target}）")
        return 2

    results = [classify_packet(it) for it in packets]
    # 坏行标记（JSONL 解析失败的行）——真正解析失败
    for i, it in enumerate(packets):
        if isinstance(it, dict) and "__parse_error__" in it:
            results[i] = {"where": "-", "status": None, "errCode": None,
                          "class": CLASS_PARSE, "reason": it["__parse_error__"]}

    summary = summarize(results)

    if args.only:
        keep = {x.strip().upper() for x in args.only.split(",") if x.strip()}
        results = [r for r in results if r["class"].upper() in keep]

    if args.json:
        print(json.dumps({"file": target, "summary": summary, "results": results},
                         ensure_ascii=False, indent=2))
    elif args.quiet:
        print(summary_line(summary))
    else:
        for i, r in enumerate(results, 1):
            code = r.get("errCode") or "-"
            print(f"[{r['class']}] {code:<26} 第 {i} 条  {r['where']}  ({r['reason']})")
        print("-" * 72)
        print(summary_line(summary))

    # 退出码：有 MISSING/PARSE 则 1
    hard = summary[CLASS_MISSING] + summary[CLASS_PARSE]
    return 1 if hard else 0


if __name__ == "__main__":
    sys.exit(main())
