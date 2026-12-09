#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
scripts/freeze_doc.py · 文档冻结（重生成 → 校验 → 提交 → 回读）

背景
============================================================================
2026-12-09 一天之内出现 4 次同一形状的缺陷：

    生成 docx/pdf 在前  →  md 又被编辑  →  三件一起提交

结果：入库的 md 是新版，入库的 docx/pdf 是旧版内容。
前 3 次（44eff9f / 0c88975 / 70f8ad1）全部漏过，原因是用了**历史锚点**回读
（那些词在旧产物里本来就存在，判「存在」必然通过）。

清单式流程（"改完记得重生成"）盯不住，因为「生成」和「编辑」总是交错。
本脚本把「生成」塞进提交路径，中间不给插入编辑的机会。

用法
============================================================================
    python3 scripts/freeze_doc.py docs/xxx.md
    python3 scripts/freeze_doc.py docs/xxx.md --dry-run      # 只生成+校验，不提交
    python3 scripts/freeze_doc.py docs/xxx.md -m "说明"

执行顺序（固定，不可跳步）
============================================================================
    1. 记录提交前 md 的 sha256
    2. 重生成 docx / pdf
    3. 再次计算 md 的 sha256 —— 与第 1 步不同说明生成期间有人改了 md，
       立即中止（这是 4 次事故的共同成因，必须拦住）
    4. 内容校验：从 md 自动抽取「本次 diff 新增的独有短语」作锚点，
       在 docx / pdf 中做**归一化后存在性**判定
    5. 显式列三条路径 git add（禁止 -A）
    6. 提交
    7. 提交后从 HEAD 回读，再验一次锚点

锚点选择规则（本脚本的核心）
============================================================================
- 优先取 `git diff HEAD -- <md>` 的**新增行**里的长短语（≥6 个中文字符）
- 历史锚点不可靠：已在旧产物中存在的词会给假 PASS
- 归一化必须去空白与 markdown 标记：Word 拆 run、PDF 断行都会造成假缺失
- 只判「存在」，不判计数相等：表格合并/页眉重复会改变次数
"""
import hashlib
import os
import re
import subprocess
import sys
import tempfile
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(ROOT, 'docs')


def sh(cmd, cwd=ROOT, check=True):
    # 【必须】给所有 git 命令加 -c core.quotepath=false。
    # 否则中文路径会被转义成 "\346\234\252..."，后续 basename/endswith
    # 比对全部失配 —— 本项目已因此踩过两次：
    #   ① verify_all 的改动文档识别：判据报「本次无改动」，而文件明明改过
    #   ② 本脚本第 ⑤ 步的暂存区安全检查：把正常的三个文件误判为「无关文件」
    # 统一在这里注入，避免每处调用都要记得加。
    if cmd and cmd[0] == 'git':
        cmd = [cmd[0], '-c', 'core.quotepath=false', *cmd[1:]]
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True,
                       encoding='utf-8', errors='replace')
    if check and r.returncode != 0:
        print(f'[失败] {" ".join(cmd)}\n{r.stdout}\n{r.stderr}')
        sys.exit(2)
    return r


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()


def norm(s):
    """归一化：去空白 + 去 markdown 标记 + 去中英文括号引号。

    必须做这一步，否则：
      - docx 把一句拆成多个 run（Word 换行/样式边界）
      - pdf 抽取时按版面断行
      - markdown 的 ** ` # > | - 等标记在渲染后消失
    三类都会导致「明明存在却查不到」的假缺失。
    """
    s = re.sub(r'[\s`*#>|\-「」『』（）()\[\]【】：:]', '', s)
    return s


def extract_new_anchors(md_rel):
    """从 md 的本次 diff 新增行里抽锚点。

    返回若干「原文短语」（未归一化），用于在正文里做归一化存在性判断。
    抽不出（例如新文件或没有新增行）时，回退为「全部二级标题」。
    """
    r = sh(['git', 'diff', 'HEAD', '--', md_rel], check=False)
    added = [l[1:] for l in r.stdout.split('\n') if l.startswith('+') and not l.startswith('+++')]

    anchors = []
    for line in added:
        # 去掉行首 markdown 结构符后再取中文短语
        body = re.sub(r'^[\s>#*\-|]+', '', line)
        # 取连续中文/数字/标点（≥6 字）的片段
        for m in re.finditer(r'[\u4e00-\u9fff][\u4e00-\u9fff0-9，。、；：…]{5,}', body):
            t = m.group(0).rstrip('，。、；：')
            if len(norm(t)) >= 6:
                anchors.append(t)
    # 去重并保留较长者，最多 8 个，避免锚点互相包含造成冗余
    uniq = []
    for a in sorted(set(anchors), key=len, reverse=True):
        if not any(norm(a) in norm(u) or norm(u) in norm(a) for u in uniq):
            uniq.append(a)
        if len(uniq) >= 8:
            break

    if not uniq:
        # 【不要静默回退到标题】标题在旧产物里通常已存在，用它回读会给假 PASS。
        # 这正是三次产物缺陷漏过的原因（用了历史锚点）。无新增行时只能明确警告，
        # 并退化为「全部标题」，同时由调用方标记为「弱锚点」。
        md = open(os.path.join(ROOT, md_rel), encoding='utf-8').read()
        uniq = [t.strip() for t in re.findall(r'^##\s+(.+)$', md, re.M)][:5]
        return uniq, False      # False = 非本次新增，弱锚点
    return uniq, True


def docx_text(path):
    with zipfile.ZipFile(path) as z:
        xml = z.read('word/document.xml').decode('utf-8')
    # 关键：先按 </w:p> 聚合成段落再去标签，否则 Word 拆 run 会大幅少计
    return re.sub(r'<[^>]*>', '', re.sub(r'</w:p>', '\n', xml))


def pdf_text(path):
    try:
        from pypdf import PdfReader
    except ImportError:
        return None
    return ''.join(p.extract_text() or '' for p in PdfReader(path).pages)


def verify_three(md_path, docx_path, pdf_path, anchors):
    md = open(md_path, encoding='utf-8').read()
    dx = docx_text(docx_path)
    pf = pdf_text(pdf_path)
    if pf is None:
        print('  [警告] 未安装 pypdf，跳过 pdf 校验（pip install pypdf）')
        pf = ''

    M, D, P = norm(md), norm(dx), norm(pf)
    rows, bad = [], []
    for a in anchors:
        na = norm(a)
        ok_m, ok_d = na in M, na in D
        ok_p = (na in P) if pf else True
        ok = ok_m and ok_d and ok_p
        rows.append((a, ok_m, ok_d, ok_p, ok))
        if not ok:
            bad.append(a)
    return rows, bad


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('-')]
    dry = '--dry-run' in sys.argv
    msg = None
    if '-m' in sys.argv:
        i = sys.argv.index('-m')
        if i + 1 < len(sys.argv):
            msg = sys.argv[i + 1]

    if not args:
        print('用法: python3 scripts/freeze_doc.py docs/<name>.md [--dry-run] [-m "说明"]')
        sys.exit(2)

    md_rel = args[0].replace('\\', '/')
    md_abs = os.path.join(ROOT, md_rel)
    if not os.path.exists(md_abs):
        print(f'[失败] 找不到 {md_rel}')
        sys.exit(2)

    stem = os.path.splitext(md_abs)[0]
    docx_abs, pdf_abs = stem + '.docx', stem + '.pdf'
    name = os.path.splitext(os.path.basename(md_abs))[0]

    print('=' * 74)
    print(f'文档冻结 · {name}')
    print('=' * 74)

    # ---- 1. 生成前摘要 ----
    h_before = sha256(md_abs)
    print(f'  ① 生成前 md sha256: {h_before[:16]}…')

    # ---- 2. 重生成 ----
    print('  ② 重生成 docx / pdf …')
    sh([sys.executable, os.path.join(ROOT, 'scripts', 'md2docx_batch.py'), md_rel])
    title = name.replace('_', ' ')
    sh([sys.executable, os.path.join(ROOT, 'scripts', 'md2pdf.py'), md_rel, stem + '.pdf', title])
    print('     完成')

    # ---- 3. 生成后摘要必须一致 ----
    h_after = sha256(md_abs)
    if h_after != h_before:
        print('')
        print('  ✗ 中止：生成期间 md 被改动（这正是 4 次产物缺陷的共同成因）')
        print(f'     生成前 {h_before[:16]}… / 生成后 {h_after[:16]}…')
        print('     产物已按生成时的 md 生成了，但 md 之后又变，产物内容不可信。')
        print('     ⚠ 处理方式：直接重跑本脚本，**不要手动改 md 或单独重生成**。')
        print('       重跑会覆盖掉这批产物，跑完会核对指纹一致后再提交。')
        print('       （注意：此刻 docx/pdf 显示 M 是正常的——二进制内嵌时间戳会变，')
        print('         "M" 不代表内容不同，不要因此去"修"它。）')
        sys.exit(1)
    print('  ③ md 在生成期间未被改动 ✓')

    # ---- 4. 内容校验 ----
    anchors, strong = extract_new_anchors(md_rel)
    if strong:
        print(f'  ④ 内容校验（{len(anchors)} 个锚点，取本次 diff 新增行）')
    else:
        print(f'  ④ 内容校验（{len(anchors)} 个锚点）')
        print('     ⚠ 本次相对 HEAD 无新增行，锚点退化为标题 —— 这是**弱锚点**：')
        print('       标题在旧产物里通常已存在，用它回读无法证明产物是新版。')
        print('       若你刚改过 md，请确认改动已保存（git diff 应有内容）。')
    rows, bad = verify_three(md_abs, docx_abs, pdf_abs, anchors)
    for a, om, od, op, ok in rows:
        mark = '✓' if ok else '✗'
        print(f'     {mark} md={int(om)} docx={int(od)} pdf={int(op)}  {a[:36]}')

    if bad:
        print('')
        print(f'  ✗ 中止：{len(bad)} 个锚点在三件中不齐备，产物与 md 不同源')
        print('     不要提交。先确认 docx/pdf 是否真的缺内容；')
        print('     若确认缺，重跑本脚本；若怀疑是抽取问题，检查归一化。')
        sys.exit(1)
    print('     三件同源 ✓')

    if dry:
        print('')
        print('  --dry-run：已生成并校验通过，未提交。')
        return

    # ---- 5-6. 显式 add + 提交 ----
    print('  ⑤ 显式列三条路径 add（不用 -A）')
    sh(['git', 'add', md_rel, os.path.relpath(docx_abs, ROOT), os.path.relpath(pdf_abs, ROOT)])

    staged = sh(['git', 'diff', '--cached', '--name-only']).stdout.strip().split('\n')
    staged = [s for s in staged if s]
    unexpected = [s for s in staged
                  if os.path.basename(s) not in {f'{name}.md', f'{name}.docx', f'{name}.pdf'}]
    if unexpected:
        print(f'  ✗ 中止：暂存区混入了无关文件：{unexpected}')
        print('     可能有人同时 add 了别的改动。请先处理。')
        sys.exit(1)

    commit_msg = msg or f'docs: 冻结 {name}（重生成 + 内容校验通过）'
    sh(['git', 'commit', '-m', commit_msg])
    print(f'  ⑥ 已提交：{sh(["git", "log", "--oneline", "-1"]).stdout.strip()}')

    # ---- 7. 从 HEAD 回读 ----
    print('  ⑦ 提交后回读（从 HEAD 取三件再验一次）')
    tmp = tempfile.mkdtemp(prefix='freezechk_')
    ok_all = True
    for ext in ('md', 'docx', 'pdf'):
        # 【必须用二进制读】sh() 是 text=True，docx/pdf 是 zip 二进制，
        # 走文本解码再 encode 会损坏（实测报 BadZipFile: Bad magic number）。
        r = subprocess.run(
            ['git', '-c', 'core.quotepath=false', 'show', f'HEAD:{md_rel[:-3]}.{ext}'],
            cwd=ROOT, capture_output=True)      # 不传 text，拿原始 bytes
        p = os.path.join(tmp, f'a.{ext}')
        with open(p, 'wb') as f:
            f.write(r.stdout)
    rows2, bad2 = verify_three(os.path.join(tmp, 'a.md'),
                               os.path.join(tmp, 'a.docx'),
                               os.path.join(tmp, 'a.pdf'), anchors)
    if bad2:
        ok_all = False
        print(f'     ✗ HEAD 回读仍有 {len(bad2)} 个锚点缺失：{bad2}')

    status = sh(['git', 'status', '--porcelain']).stdout.strip()
    if status:
        ok_all = False
        print(f'     ✗ 工作区不干净：\n{status}')

    print('')
    print('=' * 74)
    if ok_all:
        print('结论：冻结成功（三件同源 + HEAD 回读通过 + 工作区干净）')
    else:
        print('结论：冻结未完全成功，见上方 ✗')
    print('=' * 74)
    sys.exit(0 if ok_all else 1)


if __name__ == '__main__':
    main()
