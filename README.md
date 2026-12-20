# 室内家装工程项目管理智能平台（indoor-decoration-ops-webapp）

Node.js ESM + 原生 http 的网页应用，配套 Python 文档处理脚本。

本文档的依赖说明以 **`md2pdf`（Markdown → PDF）链路为主**，同时覆盖项目运行所需的 Node / Python 两部分依赖。所有版本号均为**本机实测值**，不是凭记忆写的。

---

## 一、依赖总览

| 类别 | 依赖 | 版本要求 | 是否必需 | 用途 |
|---|---|---|---|---|
| 运行时 | Node.js | `>=18` | 必需 | 应用服务、测试、全部 `npm run` 脚本 |
| 运行时 | Python | `>=3.6`（实测 3.13.14） | 必需 | `md2pdf`、`md2docx_batch` 等文档脚本 |
| npm | `@tencent-ai/workbuddy-cloud-sdk` | `0.1.4`（锁定，不用 `^`） | 必需 | 云数据库 / 文件双持久化 |
| pip | `reportlab` | `>=5.1.3`（实测 5.1.3） | **必需** | `md2pdf` 的 PDF 排版引擎，唯一硬依赖 |
| pip | `pillow` | `>=13.0.0` | **必需**（随 reportlab 自动装） | reportlab 的依赖；`md2pdf` 渲染图片时也直接用到 |
| pip | `charset-normalizer` | `>=3.5.3` | 随 reportlab 自动装 | reportlab 解析 XML 时按需解码，正常流程不加载 |
| 系统字体 | `msyh.ttc`（微软雅黑） | Windows 自带 | **必需** | `md2pdf` 正文字体（注册名 `YH`） |
| 系统字体 | `msyhbd.ttc`（雅黑粗体） | Windows 自带 | **必需** | `md2pdf` 标题/表头字体（注册名 `YHB`） |
| 系统字体 | `simhei.ttf`（黑体） | Windows 自带 | **必需** | `md2pdf` 代码块字体（注册名 `HEI`） |
| 外部工具 | workbuddy-docx 插件 | `5.12.3-wb.45538627...` | 仅 `md2docx_batch` 需要 | md → docx 的 HTML 链路 |

> **一句话结论**：跑 `md2pdf` 只需要 `reportlab` 一个包（`pillow` 会随它自动装）+ 三个 Windows 系统字体。**不需要 pandoc、不需要 wkhtmltopdf、不需要 LaTeX。**

---

## 二、md2pdf 依赖详解

### 2.1 reportlab（核心，必需）

- **版本要求**：`>=5.1.3`。实测可用版本 `5.1.3`。
- **为什么是必需**：`scripts/md2pdf.py:15-37` 从 reportlab 导入 `A4`、`mm`、`colors`、`ParagraphStyle`、`pdfmetrics`、`TTFont`，以及 `SimpleDocTemplate` / `Paragraph` / `Table` / `TableStyle` / `Preformatted` / `KeepTogether` / `HRFlowable`。全部排版能力都由它提供，没有替代实现。
- **安装**：

  ```bash
  pip install "reportlab>=5.1.3"
  ```

  项目没有 `requirements.txt`，也没有任何安装记录，**这是本次补文档时发现的环境缺口**——换机器必须手动装。

### 2.2 pillow（必需，但会随 reportlab 自动安装）

- **版本要求**：`>=13.0.0`（由 reportlab 5.1.3 的 `Requires-Dist` 声明）。实测 `13.0.0`。
- **为什么需要**：两层原因。
  1. reportlab 5.1.3 把 `pillow>=13.0.0` 列为**无条件硬依赖**，`pip install reportlab` 会自动带上，不用单独装。
  2. `md2pdf.py:312-314` 渲染图片时直接调用 `from reportlab.lib.utils import ImageReader`，其底层依赖 pillow。文档里出现 `![alt](path)` 就会走到这里。
- **验证是否已装**：

  ```bash
  python -c "import PIL; print(PIL.__version__)"
  ```

### 2.3 charset-normalizer（自动安装，一般无需关心）

- **版本要求**：无硬性下限，实测 `3.5.3`。
- **说明**：reportlab 的 `lib/rparsexml.py:57` 在 `smartDecode` 里 `from charset_normalizer import detect`，属**函数内懒加载**。正常 markdown 转 PDF 流程不会触发；只有走到 XML 解析且需要猜测编码时才会用到。`pip install reportlab` 会自动带上，不必单独处理。

### 2.4 系统字体（必需，最容易漏的一项）

`md2pdf.py:39-42` 在**模块导入时就**注册三个字体，路径硬编码为 `C:\Windows\Fonts`：

```python
FONT_DIR = r'C:\Windows\Fonts'
pdfmetrics.registerFont(TTFont('YH',  FONT_DIR + r'\msyh.ttc'))    # 正文
pdfmetrics.registerFont(TTFont('YHB', FONT_DIR + r'\msyhbd.ttc'))  # 标题
pdfmetrics.registerFont(TTFont('HEI', FONT_DIR + r'\simhei.ttf'))  # 代码块
```

| 文件名 | 对应字体 | 本机实测大小 | 用途 |
|---|---|---|---|
| `msyh.ttc` | 微软雅黑 Regular | 19,704,352 B | 正文、表格内容、图注 |
| `msyhbd.ttc` | 微软雅黑 Bold | 16,883,552 B | 一级/二级/三级标题、表头 |
| `simhei.ttf` | 黑体 | 9,753,388 B | 代码块、行内代码 |

**注意**：

- 这三个文件是 Windows 系统自带，**通常不需要安装**。但精简版 Windows、Server Core、或非 Windows 环境会缺失。
- 字体缺失**不是静默降级**，而是直接报错退出，详见第四节。
- 非 Windows 环境需要改 `md2pdf.py` 的 `FONT_DIR` 并换成同族字体，本项目未做跨平台适配。

### 2.5 不需要的依赖（避免误装）

以下工具在别的 md→pdf 方案里常见，但**本项目完全不用**：

- ❌ pandoc
- ❌ wkhtmltopdf / weasyprint
- ❌ LaTeX / MiKTeX / TeX Live
- ❌ markdown 库（`md2pdf.py` 用自写的正则解析，见 `parse_table` / `md_to_flowables`）

---

## 三、安装与配置

### 3.1 Node 部分

```bash
npm install
```

唯一生产依赖 `@tencent-ai/workbuddy-cloud-sdk` 已锁到 `0.1.4`。项目约定：**判断版本第一步必须 `npm view <pkg> dist-tags`**，不得凭 `package.json` 或记忆推断。

### 3.2 Python 部分

```bash
# 最小可用（只跑 md2pdf）
pip install "reportlab>=5.1.3"

# 或显式声明全部，便于对照
pip install "reportlab>=5.1.3" "pillow>=13.0.0" "charset-normalizer>=3.5.3"
```

> **建议**：项目目前没有 `requirements.txt`。若要在多台机器上复现，请新建一个并至少写入 `reportlab>=5.1.3`（其余会被 pip 自动解析）。

### 3.3 真实 Python 解释器（本机注意事项）

本机 PATH 里的 `python3` 可能是 Microsoft Store 的占位符，执行直接返回 9009。真实解释器路径：

```
C:/Users/Administrator/.workbuddy/binaries/python/versions/3.13.12/python.exe
```

脚本是 Python 文件，**不要用 `node scripts/md2pdf.py` 调用**，会报 `ERR_UNKNOWN_FILE_EXTENSION`。

### 3.4 字体配置

无需配置，前提是 `C:\Windows\Fonts` 下存在 `msyh.ttc`、`msyhbd.ttc`、`simhei.ttf`。核对命令：

```bash
ls -la /c/Windows/Fonts/msyh.ttc /c/Windows/Fonts/msyhbd.ttc /c/Windows/Fonts/simhei.ttf
```

### 3.5 安装 git 钩子（合并前 / 推送前检查）

`.git/hooks/` **不纳入版本库** —— `git clone` 或换一台机器后，该目录里只有 git 自带的 `.sample` 示例，**没有任何保护**。钩子源文件放在 `scripts/hooks/`（可 review、可追踪），需要手动装进 `.git/hooks/` 才生效：

```bash
npm run install:hooks     # 安装 hooks 到 .git/hooks/（= python3 scripts/install_merge_hook.py）
npm run hooks:status      # 检查是否已装且为最新（= install_merge_hook.py --check）
```

> **非 git 仓库时**：`npm run install:hooks` 会先检测当前目录是否已是 git 仓库（`git rev-parse --is-inside-work-tree`）——不是则**先执行 `git init` 初始化**再装钩子。`--check` / `--remove` 保持只读、**不会**触发 `git init`（非 git 仓库时仍报 `[FAIL] 不在 git 仓库内`）。

装了三个钩子：

| 钩子 | 触发时机 | 作用 |
|---|---|---|
| `pre-merge-commit` | `git merge` 产生合并提交前 | 拦合并（docs 内容检查） |
| `pre-push` | `git push` 前 | 6 组检查（eol / docs / defs / v2api / comment / sideeffect） |
| `post-merge` | 合并完成后（含 fast-forward） | 兜底报出（fast-forward 时前置钩子不触发） |

> 改了 `scripts/hooks/` 下的钩子源文件后，要重新跑一次 `npm run install:hooks` 才会生效（`hooks:status` 显示 `stale`/已过期即需重装）。

**`.git/hooks/` 内的文件无法被 git 跟踪**（git 不扫描自己的 `.git/` 元数据目录），所以只能通过「`scripts/hooks/`（入库）+ 安装脚本」这套流程实现版本化与分发。完整流程见 `docs/环境准入说明_团队分发版_20261209_v2.md` §3.1。

---

## 四、提交前必须确认行尾是 CRLF

`.gitattributes` 约定文本文件 `eol=crlf`。但 **git 只会在「检出」时转 CRLF，不会把「你新写出来的文件」转成 CRLF**——工作区行尾由写入方决定。

### 4.1 这条为什么必须知道

实测（在本仓库跑过）：

| 操作 | 结果 |
|---|---|
| 新写一个 `a\nb\nc\n` 的文件 | 工作区仍是 **3 个裸 LF** —— git 没动它 |
| `rm README.md && git checkout -- README.md` | **229 行全 CRLF** —— git 转过来了 |

所以「新增/整篇改写文件后用 LF 保存」会立刻触发 `check:eol` 违规。

### 4.2 更麻烦的一点：出事后无法靠提交纠正

工作区转成 CRLF 后再 `git add`，git 会把内容归一化回 LF blob。若原 blob 本来就是 LF，**哈希不变 → `git status` 变空 → 没有任何内容可提交**。也就是说：

> 这类错误**只能在写入时写对**，不能事后补一个修补提交。

### 4.3 正确做法

写完文件、`git add` 之前，先规范化（先归一为 LF 再去重转 CRLF，避免出现 `\r\r\n`）：

```bash
python -c "
import sys
for f in sys.argv[1:]:
    d=open(f,'rb').read().replace(b'\r\n',b'\n').replace(b'\r',b'\n')
    open(f,'wb').write(d.replace(b'\n',b'\r\n'))
" <文件...>
```

### 4.4 怎么确认写对了

```bash
# 看第 2 列必须是 w/crlf；attr/ 那列只是声明，不代表实际落盘
git -c core.quotepath=false ls-files --eol <文件>

# 提交前收尾必跑
npm run check:eol
```

期望输出：`✓ 全部符合 .gitattributes 声明`。

已知的 3 个 `w/lf` 是 `.gitattributes` 显式豁免：`dist/check-remotes`、`scripts/ci_check_eol.sh`、`.gitattributes` 自身——**它们就该是 LF，不是违规**。

### 4.5 例外：二进制文件不要转

`docx / pdf / xlsx / png / zip / exe` 等在 `.gitattributes` 标记为 `binary`，**不要做上面的转换**，会损坏文件。

---

## 五、用法与验证

### 5.1 基本用法

```bash
python3 scripts/md2pdf.py <源.md> <目标.pdf> [标题]
```

**参数是强制的，且至少两个。** 三个参数的完整形式：

```bash
python3 scripts/md2pdf.py docs/xxx_20261209_v1.md docs/xxx_20261209_v1.pdf "文档标题"
```

- 参数 1：源 md 路径
- 参数 2：输出 pdf 路径
- 参数 3（可选）：页脚左侧显示的标题，缺省为「变更说明」

### 5.2 最小验证（推荐每次装完环境先跑这个）

```bash
mkdir -p output/_probe
printf '# 测试\n\n正文段落。\n' > output/_probe/t.md
python3 scripts/md2pdf.py output/_probe/t.md output/_probe/t.pdf "探针"
```

预期输出 `生成: output/_probe/t.pdf`，且文件非空（实测 39,711 B）。用完记得 `rm -rf output/_probe`。

> 为什么不写 `/tmp`：Windows 下 Git Bash 的 `/tmp` 是虚拟路径，部分工具（含 Node）读不到，本项目已踩过这个坑。探针一律写在项目内。

### 5.3 依赖自检

```bash
python -c "import reportlab, PIL; print('reportlab', reportlab.Version, '| pillow', PIL.__version__)"
```

正常输出形如：`reportlab 5.1.3 | pillow 13.0.0`。

---

## 六、常见问题（均经实测复现）

### 6.1 `ModuleNotFoundError: No module named 'reportlab'`

未安装核心依赖。执行 `pip install "reportlab>=5.1.3"`。

### 6.2 `IndexError: list index out of range`

**漏传参数**。实测堆栈：

```
File "scripts/md2pdf.py", line 430, in main
    src, dst = sys.argv[1], sys.argv[2]
IndexError: list index out of range
```

脚本没有做参数校验，只传一个参数就是这个错。**必须传满两个。**

### 6.3 `TTFError: Can't open file "C:\Windows\Fonts\msyh.ttc"`

字体缺失或 `FONT_DIR` 路径不对。实测堆栈末尾：

```
reportlab.pdfbase.ttfonts.TTFError: Can't open file "...\msyh.ttc"
```

注意这是**模块级报错**——`md2pdf.py` 在 import 阶段就注册字体，所以错误发生在任何转换逻辑之前，哪怕只转一个纯文字文件也会失败。处理：确认三个字体文件存在；非 Windows 环境需改 `md2pdf.py:39` 的 `FONT_DIR`。

### 6.4 PDF 里中文显示成方框

字体能打开但缺字形。常见于用了 emoji 或生僻符号——`md2pdf.py:78-111` 有一套 `EMOJI_MAP` + 非 BMP 字符清洗逻辑专门处理这个，若仍有方框，说明是映射表未覆盖的新字符，需补 `EMOJI_MAP`。

### 6.5 `LayoutError`

单行内容超过页面高度。历史上由超长代码块和超长引用引起，`md2pdf.py` 已分别用**代码块每 40 行切片**（`:250-273`）和**引用块改用段落而非单格表格**（`:230-235`）修掉。若再现，优先怀疑新增的极端长度内容。

---

## 七、相关脚本

| 脚本 | 依赖 | 说明 |
|---|---|---|
| `scripts/md2pdf.py` | reportlab + 三个系统字体 | md → pdf |
| `scripts/md2docx_batch.py` | 仅 Python 标准库 + workbuddy-docx 插件 | md → docx；**不依赖 reportlab** |
| `scripts/freeze_doc.py` | 上述两者 | 冻结文档：重生成 docx/pdf 并校验 md 未被改动 |

`md2docx_batch.py` 走的是另一条链路（HTML → docx），通过 `subprocess` 调 workbuddy-docx 插件（路径见该文件 `:33`），**与 reportlab 无关**。因此装好 reportlab 不代表 docx 链路可用，反之亦然。

---

## 八、待办

- [ ] 补 `requirements.txt`。当前 Python 依赖只存在于文档和记忆里，新环境无法一键复现。
- [ ] `md2pdf.py` 的字体路径写死为 `C:\Windows\Fonts`，非 Windows 环境不可用，建议改为可配置项。
- [ ] `md2pdf.py:430` 无参数校验，建议补 usage 提示替代裸 `IndexError`。
