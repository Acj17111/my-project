#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
生成单页精简变更图（适合群内分享）
尺寸 1080x1920，竖版，手机直接看不用点开放大
"""
from PIL import Image, ImageDraw, ImageFont

W, H = 1080, 1920
H_CANVAS = 2100  # 先画够高，最后按实际内容裁剪
FONT_DIR = r'C:\Windows\Fonts'


def F(name, size):
    return ImageFont.truetype(FONT_DIR + '\\' + name, size)


f_title = F('msyhbd.ttc', 46)
f_sub = F('msyh.ttc', 24)
f_tag = F('msyhbd.ttc', 22)
f_h = F('msyhbd.ttc', 34)
f_body = F('msyh.ttc', 26)
f_body_b = F('msyhbd.ttc', 26)
f_small = F('msyh.ttc', 21)
f_small_b = F('msyhbd.ttc', 21)
f_num = F('msyhbd.ttc', 40)
f_code = F('simhei.ttf', 21)

# 配色
BG = '#0d1117'
CARD = '#161b22'
CARD2 = '#1c2128'
BORDER = '#30363d'
TEXT = '#e6edf3'
MUTED = '#8b949e'
DIM = '#6e7681'
RED = '#f85149'
GREEN = '#3fb950'
BLUE = '#58a6ff'
YELLOW = '#d29922'
PURPLE = '#bc8cff'
ORANGE = '#ffa657'

img = Image.new('RGB', (W, H_CANVAS), BG)
d = ImageDraw.Draw(img)

M = 64          # 左右边距
CW = W - M * 2  # 内容宽

y = 0


def text_w(t, f):
    b = d.textbbox((0, 0), t, font=f)
    return b[2] - b[0]


def wrap(t, f, maxw):
    """按像素宽度换行（中文逐字，英文按词）"""
    lines, cur = [], ''
    for ch in t:
        if ch == '\n':
            lines.append(cur)
            cur = ''
            continue
        if text_w(cur + ch, f) <= maxw:
            cur += ch
        else:
            # 英文单词不切断
            if ch.isascii() and ch.isalnum() and cur and cur[-1].isascii() and cur[-1].isalnum():
                k = len(cur) - 1
                while k > 0 and cur[k].isascii() and cur[k].isalnum():
                    k -= 1
                lines.append(cur[:k + 1])
                cur = cur[k + 1:] + ch
            else:
                lines.append(cur)
                cur = ch
    if cur:
        lines.append(cur)
    return lines


def para(t, f, x, yy, maxw, fill=TEXT, lh=None):
    lh = lh or (f.size + 12)
    for ln in wrap(t, f, maxw):
        d.text((x, yy), ln, font=f, fill=fill)
        yy += lh
    return yy


def card(x, yy, w, h, fill=CARD, border=BORDER, r=16):
    d.rounded_rectangle([x, yy, x + w, yy + h], radius=r, fill=fill, outline=border, width=2)


# ══ 顶部标题区 ══
d.rectangle([0, 0, W, 250], fill='#161b22')
d.rectangle([0, 246, W, 250], fill=BLUE)

yy = 46
d.text((M, yy), '变更说明', font=f_sub, fill=BLUE)
yy += 40
d.text((M, yy), '云端 __order 重复键修复', font=f_title, fill=TEXT)
yy += 62
d.text((M, yy), 'BUG-2026-1204-01  ·  2026-12-04', font=f_small, fill=MUTED)

# 状态徽章
bx = W - M - 210
d.rounded_rectangle([bx, 52, bx + 210, 106], radius=27, fill='#0d2f1a', outline=GREEN, width=2)
d.text((bx + 26, 65), '已修复 · 已验证', font=f_tag, fill=GREEN)

y = 285

# ══ 一句话结论 ══
h = 176
card(M, y, CW, h, fill='#1f2d3d', border=BLUE)
d.rectangle([M, y, M + 5, y + h], fill=BLUE)
ty = y + 22
d.text((M + 26, ty), '一句话', font=f_small_b, fill=BLUE)
ty += 34
ty = para('云端 __order 键被重复提交两次，触发数据库唯一约束报错，'
          '导致备份还原和"导出→导入"失败。现已双向根治。',
          f_body, M + 26, ty, CW - 52, TEXT, lh=38)
y += h + 22

# ══ 根因（动态高度）══
PAD = 24
inner_w = CW - PAD * 2

# 先算内容高度
_tmp = 74
_tmp += 40  # 说明行
for desc in ['遍历非数组键，__order 被当普通元数据', '依数组顺序自动重建，再 push 一次']:
    _tmp += 26 + 26 + len(wrap(desc, f_small, inner_w - 6)) * 28 + 6
_tmp += 34  # 结论行
root_h = _tmp + 14

card(M, y, CW, root_h, fill=CARD)
d.text((M + PAD, y + 20), '根因', font=f_h, fill=RED)
yy = y + 74
d.text((M + PAD, yy), 'shared/cloud_store.js 的 _drain() 两处重复推送：', font=f_body, fill=TEXT)
yy += 40

for tag, code, desc, col in [
    ('第 499 行', 'metaUpserts.push({ key: col ... })', '遍历非数组键，__order 被当普通元数据', ORANGE),
    ('第 540 行', 'metaUpserts.push({ key: __order ... })', '依数组顺序自动重建，再 push 一次', YELLOW),
]:
    d.text((M + PAD + 6, yy), tag, font=f_small_b, fill=col)
    yy += 26
    d.text((M + PAD + 6, yy), code, font=f_code, fill='#79c0ff')
    yy += 26
    for ln in wrap(desc, f_small, inner_w - 6):
        d.text((M + PAD + 6, yy), ln, font=f_small, fill=MUTED)
        yy += 28
    yy += 6

d.text((M + PAD + 6, yy + 2), '→ 同一 key 出现两次 = 21000 约束冲突', font=f_small_b, fill=RED)

y += root_h + 22

# ══ 修复（4 处，动态高度）══
fixes = [
    ('1', 'shared/cloud_store.js', 'replace() / reset() 入口统一剔除 __order 与 __meta', GREEN),
    ('2', 'backup_cloud_snapshot.mjs', '备份改用 __meta 容器隔离，产物不再自带触发条件', BLUE),
    ('3', 'restore_cloud_snapshot.mjs', '兼容「顶层旧格式」与「__meta 新格式」两种快照', PURPLE),
    ('4', 'shared/engine.js', '移除冗余修复，恢复直传（避免两处维护）', MUTED),
]

_fh = 74
for no, name, desc, col in fixes:
    _fh += 34 + len(wrap(desc, f_small, CW - PAD - 56 - 24)) * 27 + 10
fix_h = _fh + 10

card(M, y, CW, fix_h, fill=CARD)
d.text((M + PAD, y + 20), '修复 · 4 个文件', font=f_h, fill=GREEN)
yy = y + 74

for no, name, desc, col in fixes:
    d.ellipse([M + PAD + 2, yy + 2, M + PAD + 2 + 40, yy + 42], fill='#21262d', outline=col, width=2)
    d.text((M + PAD + 14, yy + 8), no, font=f_small_b, fill=col)
    d.text((M + PAD + 56, yy + 4), name, font=f_small_b, fill=col)
    yy += 34
    for ln in wrap(desc, f_small, CW - PAD - 56 - 24):
        d.text((M + PAD + 56, yy), ln, font=f_small, fill=MUTED)
        yy += 27
    yy += 10

y += fix_h + 22

# ══ 验证数据（四宫格）══
d.text((M + 4, y), '验证结果', font=f_h, fill=BLUE)
y += 50

gw = (CW - 18 * 2) // 3
gh = 132
stats = [
    ('72', '项测试', '71 通过 / 0 失败', GREEN),
    ('613', '行还原一致', 'vs 快照 613', BLUE),
    ('0', '次报错', '三路径全通过', PURPLE),
]
for i, (num, lab, sub, col) in enumerate(stats):
    gx = M + i * (gw + 18)
    card(gx, y, gw, gh, fill=CARD2)
    d.text((gx + 22, y + 18), num, font=f_num, fill=col)
    nw = text_w(num, f_num)
    d.text((gx + 22, y + 70), lab, font=f_small_b, fill=TEXT)
    d.text((gx + 22, y + 98), sub, font=f_small, fill=MUTED)

y += gh + 24

# ══ 团队影响（两栏）══
h = 236
card(M, y, CW, h, fill=CARD)
d.text((M + 24, y + 20), '对团队的影响', font=f_h, fill=BLUE)
yy = y + 72

# 左栏：不用改
lx = M + 24
lw = (CW - 60) // 2
d.text((lx, yy), '不用做什么', font=f_small_b, fill=GREEN)
yy2 = yy + 32
for t in ['旧备份可直接用', '业务 API 无变化', '数据不变（30 组）']:
    d.text((lx, yy2), '· ' + t, font=f_small, fill=MUTED)
    yy2 += 30

# 右栏：要注意
rx = M + 24 + lw + 24
d.text((rx, yy), '要注意', font=f_small_b, fill=YELLOW)
yy3 = yy + 32
for t in ['还原前必须停写', 'audit 不会减少', '别手动删 __meta']:
    d.text((rx, yy3), '· ' + t, font=f_small, fill=MUTED)
    yy3 += 30

y += h + 24

# ══ 经验（一条即可，图上要短）══
h = 138
card(M, y, CW, h, fill='#2d2013', border=YELLOW)
d.rectangle([M, y, M + 5, y + h], fill=YELLOW)
d.text((M + 26, y + 18), '关键经验', font=f_small_b, fill=YELLOW)
yy = y + 50
yy = para('空跑通过 ≠ 写入可用。21000 只在真实写入时触发，'
          '脚本必须拿真实数据跑一次 --apply。',
          f_body, M + 26, yy, CW - 52, TEXT, lh=36)

y += h

# ══ 底部状态条（跟随内容，不留大空白）══
by = y + 30
H = by + 92
d.rectangle([0, by, W, H], fill='#161b22')
d.rectangle([0, by, W, by + 3], fill=BORDER)
d.text((M, by + 26), 'store: cloud   groups=30   accounts=67   archives=270   UP',
       font=f_small, fill=MUTED)
tw = text_w('store: cloud   groups=30   accounts=67   archives=270   UP', f_small)
d.text((M + tw + 20, by + 26), '·', font=f_small, fill=DIM)
d.text((M + tw + 36, by + 26), 'http://127.0.0.1:4174', font=f_small, fill=BLUE)

img = img.crop((0, 0, W, H))
img.save(r'D:\workbuddy\2026-11-13-19-31-51\docs\变更说明_单页图_20261204.png', 'PNG')
print(f'已生成 {W}x{H}')
