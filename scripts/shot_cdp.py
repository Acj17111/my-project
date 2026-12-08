#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
用 CDP 精确设置视口并截整页。

为什么不用 --window-size：
  Edge/Chrome 无头模式有最小窗口宽度限制（实测约 500px），
  传 --window-size=375 时 innerWidth 实际是 496，截图是被裁剪而非重排，
  导致「右侧内容被切」的假象，媒体查询也不按 375 生效。
  Emulation.setDeviceMetricsOverride 可绕过该限制，精确设 375。

用法：
  python3 scripts/shot_cdp.py <html路径> <输出png> <宽度> [高度上限]
"""
import base64
import json
import os
import subprocess
import sys
import time
import urllib.request

import websocket

EDGE = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'


def wait_json(url, tries=60):
    for _ in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=1) as r:
                return json.loads(r.read().decode())
        except Exception:
            time.sleep(0.15)
    raise RuntimeError(f'调试端口未就绪：{url}')


def main():
    html_path, out_png = sys.argv[1], sys.argv[2]
    width = int(sys.argv[3]) if len(sys.argv) > 3 else 375
    max_h = int(sys.argv[4]) if len(sys.argv) > 4 else 12000

    port = 9333
    profile = os.path.join(os.path.dirname(out_png), '_cdpprof')
    proc = subprocess.Popen([
        EDGE, '--headless=new', '--disable-gpu', '--no-sandbox',
        '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
        f'--remote-debugging-port={port}', f'--user-data-dir={profile}',
        'about:blank',
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    try:
        tabs = wait_json(f'http://127.0.0.1:{port}/json/list')
        ws_url = next(t['webSocketDebuggerUrl'] for t in tabs if t['type'] == 'page')
        ws = websocket.create_connection(ws_url, timeout=30)

        mid = [0]

        def send(method, params=None):
            mid[0] += 1
            ws.send(json.dumps({'id': mid[0], 'method': method, 'params': params or {}}))
            while True:
                msg = json.loads(ws.recv())
                if msg.get('id') == mid[0]:
                    if 'error' in msg:
                        raise RuntimeError(f'{method} 失败: {msg["error"]}')
                    return msg.get('result', {})

        send('Page.enable')
        send('Runtime.enable')

        # 关键：精确设置移动端视口（DPR=2 模拟真实手机，但布局按 375 CSS px）
        send('Emulation.setDeviceMetricsOverride', {
            'width': width, 'height': 812,
            'deviceScaleFactor': 2, 'mobile': True,
        })

        url = 'file:///' + os.path.abspath(html_path).replace('\\', '/')
        send('Page.navigate', {'url': url})
        time.sleep(1.2)

        # 量真实内容高度
        r = send('Runtime.evaluate', {
            'expression': 'Math.min(document.documentElement.scrollHeight, %d)' % max_h,
            'returnByValue': True,
        })
        height = int(r['result']['value'])
        vw = send('Runtime.evaluate', {'expression': 'window.innerWidth', 'returnByValue': True})
        print(f'视口 innerWidth = {vw["result"]["value"]}  |  内容高度 = {height}')

        # 按内容高度重置视口后再截整页
        send('Emulation.setDeviceMetricsOverride', {
            'width': width, 'height': height,
            'deviceScaleFactor': 2, 'mobile': True,
        })
        time.sleep(0.5)

        shot = send('Page.captureScreenshot', {'format': 'png', 'captureBeyondViewport': True})
        with open(out_png, 'wb') as f:
            f.write(base64.b64decode(shot['data']))
        print(f'已保存 {out_png}（{os.path.getsize(out_png)} 字节）')

        ws.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


if __name__ == '__main__':
    main()
