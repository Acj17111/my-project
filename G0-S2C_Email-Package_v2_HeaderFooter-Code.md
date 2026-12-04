# G0 / S2-C 邮件正文与附件汇编 v2 —— 页眉 / 页脚 / 页码 完整代码清单

> 逐字取自磁盘：`G0-S2C_Email-Package_20261204_v2.docx`（OOXML ZIP 包）与本轮源码。
> 生成日期：2026-12-04 (GMT+8)。清单由脚本直接读取源文件汇编，未手工转抄。

---

## 0. 前提澄清：这里没有 HTML / CSS / JavaScript

v2 是 **Word `.docx`（OOXML / ZIP）**，页眉页脚是 Word 原生结构，不是网页。用户所说的三类概念在本实现中的等价物：

| 网页侧概念 | v2 实际实现 | 位置 |
| --- | --- | --- |
| HTML 结构（DOM） | `<w:hdr>` / `<w:ftr>` 里的 `<w:p>`（段落）、`<w:r>`（文本 run）、`<w:tab/>`（制表位） | `word/header1.xml`、`word/footer1~3.xml` |
| CSS 样式 | `<w:rPr>`（字体/字号/颜色/加粗）、`<w:pPr>`（对齐/边框/制表位/间距）、`<w:pgMar>`（页边距与页眉页脚距离） | 同上 + `word/document.xml` 的 `<w:sectPr>` |
| CSS 变量 / `@page` | `build-email-package-docx.py` 的 `CSS` 常量（仅生成 v1 正文，含 `@page` A4 与边距；**不含页眉页脚**） | 第 11 节 |
| JavaScript / 交互逻辑 | **无 JS**。页码由 Word **域** `PAGE` / `NUMPAGES` 在排版渲染时计算，`w:updateFields=1` 令其打开/打印时自动刷新；生成侧逻辑是 Python 的 `field()` 与 editor_sdk 工具调用 | 第 7、9、10 节 |
| 组件挂载 / 引用 | `<w:headerReference>` / `<w:footerReference>` + `r:id` → `document.xml.rels` → 实际 XML 部件；`[Content_Types].xml` 声明部件类型 | 第 4、5、6 节 |

易混淆但**不属于本实现**的两处：

- `output/.../stage2/formatted-G0-S2C.html` 第 2512 行的 `page header/footer with page numbers` 是**作为附件逐字转录的 `export-md-to-pdf.py` 脚本文档字符串**（PDF 导出工具的说明），不是 v2 页眉页脚代码。
- `public/app.js` 的 `<header class="hero">`（第 266/380/397/1632 行）属于另一个 Web 应用的页面顶部导航，与这份 Word 文档无关。

## 1. 文件 / 组件总览

| # | 文件（或部件） | 类型 | 对应部分 / 职责 |
| --- | --- | --- | --- |
| 2 | `word/header1.xml` | OOXML 部件 | **页眉**：左标题 + 右元信息，左右分栏 + 下细线（HTML 结构 + 样式） |
| 3 | `word/footer1.xml` / `footer2.xml` / `footer3.xml` | OOXML 部件 ×3（字节相同） | **页脚 + 页码**：左编制信息 + 右 `第 X 页 / 共 Y 页`，分别对应 `first` / `even` / `default` |
| 4 | `word/document.xml` 末尾 `<w:sectPr>` | 节属性 | 把页眉页脚挂到页面上，含页边距、`header`/`footer` 距离、`pgNumType` |
| 5 | `word/_rels/document.xml.rels` | 关系表 | `rId6~rId9` → header1 / footer1~3 的映射（4 条） |
| 6 | `[Content_Types].xml` | 部件类型声明 | 4 条 Override，声明 header/footer 的 content type |
| 7 | `word/settings.xml` | 文档设置 | `<w:updateFields w:val="1"/>` —— 域自动刷新（等价"交互逻辑"） |
| 8 | `docProps/core.xml` | 文档属性 | 标题 / 作者 / 主题 / 关键词（作者署名的落地位置） |
| 9 | `patch-email-package-header-footer.py` | Python 源码（完整 201 行） | **生成逻辑**：拼装页脚 XML、写入 ZIP、校验未改动部件 |
| 10 | editor_sdk 工具调用 | 命令行 | 页眉与页码的**写入逻辑**（含互斥实测） |
| 11 | `build-email-package-docx.py` 的 `CSS` 常量 | Python 内嵌 CSS | v1 正文生成的样式源；仅 `@page` 与正文样式，**无页眉页脚** |

> 说明：`footer1/2/3.xml` 三份**逐字节相同**（各 4,149 字节，已校验 `f1==f2==f3: True`）。因 `differentFirstPage=false`、`oddAndEvenPagesHeaderFooter=false`，实际生效的是 `default`（`footer3.xml`）；统一写三份是为保证任何设置下都一致。

---

## 2. `word/header1.xml` —— 页眉（完整）

左侧文档标题（加粗、`#1F4E79`、8pt = `w:sz 16` 半磅），右侧变更编号/版本/日期/收件对象（`#5B6470`），中间用 `<w:ptab w:alignment="right" w:relativeTo="margin"/>` 定位到右页边距；`<w:pBdr><w:bottom .../></w:pBdr>` 为下细线。

**逐字原文（权威版本）：**

```xml
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14"><w:p w14:paraId="0000076D"><w:pPr><w:pBdr><w:bottom w:val="single" w:color="D8DEE6" w:sz="6" w:space="2"/></w:pBdr><w:jc w:val="left"/></w:pPr><w:r><w:rPr><w:rFonts w:hint="eastAsia" w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei"/><w:b w:val="1"/><w:color w:val="1F4E79"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:t>G0 / S2-C 邮件正文与附件汇编</w:t></w:r><w:r><w:rPr/><w:ptab w:alignment="right" w:relativeTo="margin" w:leader="none"/></w:r><w:r><w:rPr><w:rFonts w:hint="eastAsia" w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:t>变更编号 G0 / S2-C · v1 · 2026-12-04 · 收件：系统管理员</w:t></w:r></w:p></w:hdr>
```

**缩进美化版（仅供阅读，非逐字）：**

```xml
<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14">
  <w:p w14:paraId="0000076D">
    <w:pPr>
      <w:pBdr>
        <w:bottom w:val="single" w:color="D8DEE6" w:sz="6" w:space="2"/>
      </w:pBdr>
      <w:jc w:val="left"/>
    </w:pPr>
    <w:r>
      <w:rPr>
        <w:rFonts w:hint="eastAsia" w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei"/>
        <w:b w:val="1"/>
        <w:color w:val="1F4E79"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:t>G0 / S2-C 邮件正文与附件汇编</w:t>
    </w:r>
    <w:r>
      <w:rPr/>
      <w:ptab w:alignment="right" w:relativeTo="margin" w:leader="none"/>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:hint="eastAsia" w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:t>变更编号 G0 / S2-C · v1 · 2026-12-04 · 收件：系统管理员</w:t>
    </w:r>
  </w:p>
</w:hdr>
```

---

## 3. `word/footer1.xml`（= footer2 / footer3）—— 页脚 + 页码（完整）

`<w:tabs><w:tab w:val="right" w:pos="9866"/></w:tabs>` 为右对齐制表位（9866 twips = 页宽 11906 − 左 1020 − 右 1020）；`<w:tab/>` 把右侧内容推到该位。`<w:pBdr><w:top .../></w:pBdr>` 为上细线。页码由两个标准 Word 域构成：`fldChar begin → instrText PAGE/NUMPAGES → separate → 缓存结果 → fldChar end`，缓存值 `1` / `187` 会被 Word 刷新。

**逐字原文（权威版本）：**

```xml
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14"><w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="9866"/></w:tabs><w:pBdr><w:top w:val="single" w:color="D8DEE6" w:sz="4" w:space="2"/></w:pBdr><w:spacing w:before="0" w:after="0"/><w:jc w:val="left"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:t>G0 / S2-C 变更申请方 · 内部材料 · 生成日期 2026-12-04 (GMT+8)</w:t></w:r><w:r><w:rPr/><w:tab/></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:t xml:space="preserve">第 </w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:t>1</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:t xml:space="preserve"> 页 / 共 </w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:t>187</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/><w:color w:val="5B6470"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:t xml:space="preserve"> 页</w:t></w:r></w:p></w:ftr>
```

**缩进美化版（仅供阅读，非逐字）：**

```xml
<?xml version="1.0" encoding="UTF-8"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14">
  <w:p>
    <w:pPr>
      <w:tabs>
        <w:tab w:val="right" w:pos="9866"/>
      </w:tabs>
      <w:pBdr>
        <w:top w:val="single" w:color="D8DEE6" w:sz="4" w:space="2"/>
      </w:pBdr>
      <w:spacing w:before="0" w:after="0"/>
      <w:jc w:val="left"/>
    </w:pPr>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:t>G0 / S2-C 变更申请方 · 内部材料 · 生成日期 2026-12-04 (GMT+8)</w:t>
    </w:r>
    <w:r>
      <w:rPr/>
      <w:tab/>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:t xml:space="preserve">第 </w:t>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:fldChar w:fldCharType="begin"/>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:instrText xml:space="preserve"> PAGE </w:instrText>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:fldChar w:fldCharType="separate"/>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:t>1</w:t>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:fldChar w:fldCharType="end"/>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:t xml:space="preserve"> 页 / 共 </w:t>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:fldChar w:fldCharType="begin"/>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:instrText xml:space="preserve"> NUMPAGES </w:instrText>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:fldChar w:fldCharType="separate"/>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:t>187</w:t>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:fldChar w:fldCharType="end"/>
    </w:r>
    <w:r>
      <w:rPr>
        <w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>
        <w:color w:val="5B6470"/>
        <w:sz w:val="16"/>
        <w:szCs w:val="16"/>
      </w:rPr>
      <w:t xml:space="preserve"> 页</w:t>
    </w:r>
  </w:p>
</w:ftr>
```

---

## 4. `word/document.xml` 末尾 `<w:sectPr>` —— 节引用（完整片段）

`rId6`=页眉 default；`rId7/rId8/rId9`=页脚 first/even/default。`pgMar` 的 `header=851` / `footer=992` 即页眉页脚距边界距离（twips，≈42.55pt / 49.6pt）；`pgNumType fmt="decimal" start="1"` 定义页码格式与起始值。

**逐字原文（权威版本）：**

```xml
<w:sectPr><w:headerReference r:id="rId6" w:type="default"/><w:footerReference r:id="rId7" w:type="first"/><w:footerReference r:id="rId9" w:type="default"/><w:footerReference r:id="rId8" w:type="even"/><w:type w:val="nextPage"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1133" w:right="1020" w:bottom="1133" w:left="1020" w:header="851" w:footer="992" w:gutter="0"/><w:pgNumType w:fmt="decimal" w:start="1"/></w:sectPr>
```


---

## 5. `word/_rels/document.xml.rels` —— 关系映射（页眉页脚相关 4 条，完整）

```xml
<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml" />
<Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer2.xml" />
<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml" />
<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer3.xml" />
```

## 6. `[Content_Types].xml` —— 部件类型声明（页眉页脚相关 4 条，完整）

```xml
<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
<Override PartName="/word/footer2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
<Override PartName="/word/footer3.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
```

## 7. `word/settings.xml` —— 域自动刷新（相关行，完整）

```xml
<w:updateFields w:val="1"/>
```

这一行等价于网页里的"交互逻辑"：`PAGE` / `NUMPAGES` 是 Word 域，由 Word / 阅读器在重排时计算当前页与总页数，打开或打印时自动刷新；**不需要、也没有任何 JavaScript**。`settings.xml` 其余内容为 `zoom` / `defaultTabStop` / `compat` / `rsids`，与页眉页脚无关。

---

## 8. `docProps/core.xml` —— 文档属性（完整）

```xml
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>G0 / S2-C 邮件正文与附件汇编</dc:title><dc:subject>PostgreSQL 17 服务故障自动恢复策略 · 黑名单放行申请</dc:subject><dc:creator>G0 / S2-C 变更申请方</dc:creator><cp:keywords>G0 / S2-C; PostgreSQL 17; 故障自动恢复; sc.exe 黑名单放行; v1</cp:keywords><dc:description>版本 v1；生成日期 2026-12-04 (GMT+8)；收件对象 系统管理员</dc:description><cp:lastModifiedBy>G0 / S2-C 变更申请方</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">2026-12-04T10:15:37Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2026-12-04T10:15:37Z</dcterms:modified></cp:coreProperties>
```

作者署名落在这里（`dc:creator` / `cp:lastModifiedBy`），采用「G0 / S2-C 变更申请方」——原材料未署名具体个人，不虚构人名。

---

## 9. `patch-email-package-header-footer.py` —— 生成逻辑（完整源码，201 行）

关键函数对应关系：`RPR` / `RPR_PLAIN` = 字符样式（CSS 等价物）；`build_footer()` = 页脚 HTML 结构（段落/制表位/边框/文本/域）；`field()` = Word 域构造（PAGE / NUMPAGES）；`build_core()` = 文档属性；`main()` = 原子写入 ZIP + 逐字节校验。

```python
#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
G0 / S2-C 邮件正文与附件汇编 —— 页眉/页脚/页码 收尾补丁（幂等）

背景
----
editor_sdk 的 doc_insert_footer（页脚文字）与 doc_set_page_number（页码）互斥：
后者会清空前者。本脚本在「已含页眉 + PAGE 字段」的 v2 上做最小 OOXML 补丁：

  * 把 default / first / even 三个页脚部件统一改写为同一行：
      左侧：编制方 · 内部材料 · 生成日期 2026-12-04 (GMT+8)
      右侧：第 {PAGE} 页 / 共 {NUMPAGES} 页   （右对齐制表位，阿拉伯数字）
  * 补齐 docProps/core.xml 的标题 / 作者 / 主题 / 关键词文档属性。

严格不动 word/document.xml（正文）、word/header1.xml（页眉）、styles、
rels、[Content_Types].xml —— 补丁前后逐字节比对并打印 SHA-256，证明原文一致。

可重复运行：每次整体重写页脚与 core 属性，不累积。

依赖：仅 Python 标准库。
"""

import hashlib
import io
import os
import re
import sys
import zipfile

BASE = r'D:\workbuddy\2026-11-13-19-31-51'
DOCX = os.path.join(BASE, 'G0-S2C_Email-Package_20261204_v2.docx')

TITLE = 'G0 / S2-C 邮件正文与附件汇编'
CREATOR = 'G0 / S2-C 变更申请方'
SUBJECT = 'PostgreSQL 17 服务故障自动恢复策略 · 黑名单放行申请'
DATE = '2026-12-04'
TOTAL_PAGES = 187  # Word 引擎 Repaginate 实测页数，仅作 NUMPAGES 字段缓存；打开时自动刷新

# 8pt 微软雅黑、灰色 #5B6470（与页眉右侧、正文小字一致）
RPR = (
    '<w:rPr>'
    '<w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" '
    'w:eastAsia="微软雅黑" w:cs="Microsoft YaHei" w:hint="eastAsia"/>'
    '<w:color w:val="5B6470"/>'
    '<w:sz w:val="16"/><w:szCs w:val="16"/>'
    '</w:rPr>'
)
RPR_PLAIN = '<w:rPr/>'

HDR_NS = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" '
    'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
    'mc:Ignorable="w14">'
)


def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def run_text(t, preserve=False):
    sp = ' xml:space="preserve"' if preserve else ''
    return '<w:r>%s<w:t%s>%s</w:t></w:r>' % (RPR, sp, esc(t))


def field(instr, cached):
    """标准 Word 域：begin / instrText / separate / 缓存结果 / end"""
    return (
        '<w:r>%s<w:fldChar w:fldCharType="begin"/></w:r>'
        '<w:r>%s<w:instrText xml:space="preserve"> %s </w:instrText></w:r>'
        '<w:r>%s<w:fldChar w:fldCharType="separate"/></w:r>'
        '<w:r>%s<w:t>%s</w:t></w:r>'
        '<w:r>%s<w:fldChar w:fldCharType="end"/></w:r>'
    ) % (RPR, RPR, instr, RPR, RPR, cached, RPR)


def build_footer():
    left = '%s · 内部材料 · 生成日期 %s (GMT+8)' % (CREATOR, DATE)
    # 正文区宽 = 11906 - 1020 - 1020 = 9866 twips，右对齐制表位设在此处
    p = [
        '<w:p><w:pPr>',
        '<w:tabs><w:tab w:val="right" w:pos="9866"/></w:tabs>',
        '<w:pBdr><w:top w:val="single" w:color="D8DEE6" w:sz="4" w:space="2"/></w:pBdr>',
        '<w:spacing w:before="0" w:after="0"/>',
        '<w:jc w:val="left"/>',
        '</w:pPr>',
        run_text(left),
        '<w:r>%s<w:tab/></w:r>' % RPR_PLAIN,
        run_text('第 ', True),
        field('PAGE', '1'),
        run_text(' 页 / 共 ', True),
        field('NUMPAGES', str(TOTAL_PAGES)),
        run_text(' 页', True),
        '</w:p>',
    ]
    return HDR_NS + ''.join(p) + '</w:ftr>'


def build_core(created, modified):
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<cp:coreProperties '
        'xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/" '
        'xmlns:dcterms="http://purl.org/dc/terms/" '
        'xmlns:dcmitype="http://purl.org/dc/dcmitype/" '
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        '<dc:title>%s</dc:title>'
        '<dc:subject>%s</dc:subject>'
        '<dc:creator>%s</dc:creator>'
        '<cp:keywords>G0 / S2-C; PostgreSQL 17; 故障自动恢复; sc.exe 黑名单放行; v1</cp:keywords>'
        '<dc:description>版本 v1；生成日期 %s (GMT+8)；收件对象 系统管理员</dc:description>'
        '<cp:lastModifiedBy>%s</cp:lastModifiedBy>'
        '<dcterms:created xsi:type="dcterms:W3CDTF">%s</dcterms:created>'
        '<dcterms:modified xsi:type="dcterms:W3CDTF">%s</dcterms:modified>'
        '</cp:coreProperties>'
    ) % (esc(TITLE), esc(SUBJECT), esc(CREATOR), DATE, esc(CREATOR), created, modified)


def sha(b):
    return hashlib.sha256(b).hexdigest().upper()


def main():
    if not os.path.isfile(DOCX):
        print('ERROR: missing %s' % DOCX)
        return 1

    with zipfile.ZipFile(DOCX, 'r') as z:
        entries = [(i, z.read(i.filename)) for i in z.infolist()]
    before = {i.filename: d for i, d in entries}

    core_old = before['docProps/core.xml'].decode('utf-8')
    m_created = re.search(r'<dcterms:created[^>]*>([^<]+)</dcterms:created>', core_old)
    m_modified = re.search(r'<dcterms:modified[^>]*>([^<]+)</dcterms:modified>', core_old)
    created = m_created.group(1) if m_created else '2026-12-04T00:00:00Z'
    modified = m_modified.group(1) if m_modified else created

    footer_xml = build_footer().encode('utf-8')
    core_xml = build_core(created, modified).encode('utf-8')

    out = io.BytesIO()
    footers = []
    with zipfile.ZipFile(out, 'w') as zo:
        for info, data in entries:
            name = info.filename
            if re.fullmatch(r'word/footer\d+\.xml', name):
                data = footer_xml
                footers.append(name)
            elif name == 'docProps/core.xml':
                data = core_xml
            zi = zipfile.ZipInfo(name, date_time=info.date_time)
            zi.compress_type = info.compress_type
            zi.external_attr = info.external_attr
            zi.internal_attr = info.internal_attr
            zi.create_system = info.create_system
            zo.writestr(zi, data)

    tmp = DOCX + '.tmp'
    with open(tmp, 'wb') as f:
        f.write(out.getvalue())
    os.replace(tmp, DOCX)

    # ---- 验证 ----
    with zipfile.ZipFile(DOCX, 'r') as z:
        after = {n: z.read(n) for n in z.namelist()}

    keep = ['word/document.xml', 'word/header1.xml', 'word/styles.xml',
            'word/_rels/document.xml.rels', '[Content_Types].xml']
    print('=== 未改动部件（补丁前后 SHA-256 必须一致）===')
    ok = True
    for n in keep:
        a, b = sha(before[n]), sha(after[n])
        same = (a == b)
        ok &= same
        print('  %-40s %s  %s' % (n, a, 'SAME' if same else 'CHANGED!!'))

    print('=== 页脚部件 ===')
    for n in sorted(footers):
        t = after[n].decode('utf-8')
        txt = re.sub(r'<[^>]+>', '', t)
        n_page = len(re.findall(r'<w:instrText[^>]*>\s*PAGE\s*</w:instrText>', t))
        n_total = len(re.findall(r'<w:instrText[^>]*>\s*NUMPAGES\s*</w:instrText>', t))
        print('  %s  PAGE=%d NUMPAGES=%d  text=%r' %
              (n, n_page, n_total, txt[:120]))

    print('=== 文档属性 ===')
    print('  ', re.sub(r'<[^>]+>', ' ', after['docProps/core.xml'].decode('utf-8')).strip()[:220])

    with open(DOCX, 'rb') as f:
        print('DOCX_SHA256   =', sha(f.read()))
    print('IDEMPOTENT    = OK' if ok else 'FAILED')
    print('PATCH         =', 'OK' if ok else 'FAILED')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
```

---

## 10. editor_sdk 工具调用 —— 页眉与页码的写入逻辑（完整）

```bash
# 编辑器工作目录：workbuddy-local-office-edit 技能目录
FID="D:/workbuddy/2026-11-13-19-31-51/G0-S2C_Email-Package_20261204_v2.docx"

# (1) 页眉：左右分栏 + 下边框（真正生效，写入 word/header1.xml）
python3 edsdk.py call doc_insert_header --json "{
  \"file_id\":\"$FID\", \"section_id\":\"0i4wk40j\", \"header_type\":\"default\",
  \"parts\":[
    {\"type\":\"text\",\"text\":\"G0 / S2-C 邮件正文与附件汇编\",
     \"text_format\":{\"font_size\":8,\"font_ascii\":\"Microsoft YaHei\",
                     \"font_east_asia\":\"微软雅黑\",\"bold\":true,\"color\":\"1F4E79\"}},
    {\"type\":\"ptab\",\"alignment\":\"right\",\"relative_to\":\"margin\"},
    {\"type\":\"text\",\"text\":\"变更编号 G0 / S2-C · v1 · 2026-12-04 · 收件：系统管理员\",
     \"text_format\":{\"font_size\":8,\"font_ascii\":\"Microsoft YaHei\",
                     \"font_east_asia\":\"微软雅黑\",\"color\":\"5B6470\"}}
  ],
  \"paragraph_border\":{\"bottom\":{\"val\":\"single\",\"sz\":6,\"space\":2,\"color\":\"D8DEE6\"}}
}"

# (2) 页脚文字：仅用于验证互斥，最终被 (3) 清除 —— 保留在此说明限制
python3 edsdk.py call doc_insert_footer --json "{
  \"file_id\":\"$FID\", \"section_id\":\"0i4wk40j\", \"footer_type\":\"default\",
  \"text\":\"G0 / S2-C 变更申请方 · 内部材料 · 生成日期 2026-12-04 (GMT+8)\",
  \"horizontal_align\":\"left\",
  \"text_format\":{\"font_size\":8,\"font_ascii\":\"Microsoft YaHei\",
                  \"font_east_asia\":\"微软雅黑\",\"color\":\"5B6470\"}
}"

# (3) 页码：PAGE 域 + decimal + 整篇文档 + 首页显示（生成 first/even/default 三个页脚部件）
python3 edsdk.py call doc_set_page_number --json "{
  \"file_id\":\"$FID\", \"position\":\"right\", \"format\":\"decimal\",
  \"scope\":\"whole_doc\", \"skip_first_page\":false,
  \"text_format\":{\"font_size\":8,\"font_ascii\":\"Microsoft YaHei\",
                  \"font_east_asia\":\"微软雅黑\",\"color\":\"5B6470\"}
}"

# (4) 另存为 v2（v1 磁盘文件不写入）
python3 edsdk.py call save_file --json "{
  \"file_id\":\"$FID\",
  \"file_path\":\"D:/workbuddy/2026-11-13-19-31-51/G0-S2C_Email-Package_20261204_v2.docx\"
}"

# (5) 收尾补丁：把页脚文字 + PAGE/NUMPAGES 域合并（见第 9 节脚本）
python3 patch-email-package-header-footer.py
```

> 第 (2) 步 `doc_insert_footer` 的文字会被第 (3) 步 `doc_set_page_number` 清空（两接口互斥），保留在清单中仅为记录实测结论；最终页脚文字由第 (5) 步补丁写回。

---

## 11. `build-email-package-docx.py` 的 `CSS` 常量 —— v1 正文样式源（完整）

这是当初生成 v1 正文的 HTML/CSS 源（第 272–331 行）。**只有 `@page{ size:A4; margin:2cm 1.8cm 2cm; }` 与页面相关，没有页眉页脚规则**；它定义 A4 与页边距，v2 的页眉页脚是后续在 OOXML 层补的。

```python
CSS = r'''
:root{
  --color-text:#1f2328;
  --ff-body:"Microsoft YaHei","微软雅黑",sans-serif;
  --ff-mono:Consolas,"Courier New",monospace;
  --c-bg:#ffffff; --c-ink:#1f2328; --c-muted:#5b6470; --c-line:#d8dee6;
  --c-accent:#1f4e79; --c-panel:#f4f7fa; --c-code:#f6f8fa; --c-quote:#fff8e6;
  --fs-body:10.5pt; --fs-h1:18pt; --fs-h2:14pt; --fs-h3:12pt;
  --fs-small:8.5pt; --fs-code:7.2pt; --fs-tiny:7pt; --fs-cover:24pt;
  --sp-1:4px; --sp-2:8px; --sp-3:14px; --sp-4:22px;
}
@page{ size:A4; margin:2cm 1.8cm 2cm; }
*{ box-sizing:border-box; }
body{ margin:0; background:var(--c-bg); color:var(--color-text);
  font-family:var(--ff-body);
  font-size:var(--fs-body); line-height:1.55; }
h1{ font-size:var(--fs-h1); color:var(--c-accent); margin:var(--sp-4) 0 var(--sp-3) 0;
  padding-bottom:var(--sp-1); border-bottom:2px solid var(--c-accent); }
h2{ font-size:var(--fs-h2); color:var(--c-accent); margin:var(--sp-4) 0 var(--sp-2) 0;
  padding-left:var(--sp-2); border-left:4px solid var(--c-accent); }
h3,h4,h5,h6{ font-size:var(--fs-h3); color:var(--c-ink); margin:var(--sp-3) 0 var(--sp-1) 0; }
p{ margin:var(--sp-1) 0 var(--sp-2) 0; }
strong{ color:var(--c-accent); }
code{ font-family:var(--ff-mono); font-size:var(--fs-small);
  background:var(--c-code); padding:0 2px; word-break:break-all; }
pre{ font-family:var(--ff-mono); font-size:var(--fs-code);
  line-height:1.30; background:var(--c-code); border:1px solid var(--c-line);
  padding:var(--sp-2); margin:var(--sp-2) 0; white-space:pre-wrap;
  word-break:break-all; color:var(--c-ink); }
blockquote{ background:var(--c-quote); border-left:3px solid var(--c-line);
  padding:var(--sp-2); margin:var(--sp-2) 0; }
hr{ border:0; border-top:1px solid var(--c-line); margin:var(--sp-3) 0; }
ul,ol{ margin:var(--sp-1) 0 var(--sp-2) 0; padding-left:var(--sp-4); }
li{ margin:2px 0; }
table{ border-collapse:collapse; width:100%; margin:var(--sp-2) 0 var(--sp-3) 0;
  font-size:var(--fs-small); }
th,td{ border:1px solid var(--c-line); padding:var(--sp-1) var(--sp-2);
  text-align:left; vertical-align:top; word-break:break-word; }
th{ background:var(--c-panel); color:var(--c-accent); font-weight:bold; }
.cover{ text-align:center; padding:var(--sp-4) 0 var(--sp-3) 0;
  border-bottom:3px double var(--c-accent); margin-bottom:var(--sp-3); }
.cover .t{ font-size:var(--fs-cover); color:var(--c-accent); font-weight:bold; margin-bottom:var(--sp-2); }
.cover .s{ font-size:var(--fs-h3); color:var(--c-muted); margin-bottom:var(--sp-3); }
.cover table{ font-size:var(--fs-body); }
.cover td{ border:0; padding:3px var(--sp-2); }
.cover .k{ width:28%; text-align:right; color:var(--c-muted); font-weight:bold; }
nav.doc-toc{ background:var(--c-panel); border:1px solid var(--c-line);
  padding:var(--sp-3); margin:var(--sp-3) 0; }
nav.doc-toc h2{ border:0; padding:0; margin:0 0 var(--sp-2) 0; }
nav.doc-toc ol{ font-size:var(--fs-small); columns:2; }
nav.doc-toc a{ color:var(--c-ink); text-decoration:none; }
.meta{ font-size:var(--fs-small); }
.meta .k{ width:20%; color:var(--c-accent); font-weight:bold; background:var(--c-panel); }
.note{ background:var(--c-panel); border:1px solid var(--c-line);
  padding:var(--sp-2); font-size:var(--fs-small); margin:var(--sp-2) 0; }
.pagebreak{ page-break-before:always; }
.sha{ font-family:var(--ff-mono); font-size:var(--fs-tiny);
  word-break:break-all; }
.lead{ color:var(--c-muted); font-size:var(--fs-small); margin:var(--sp-1) 0; }
'''
```

---

## 12. 复现与校验命令

```bash
cd "D:/workbuddy/2026-11-13-19-31-51"
python3 patch-email-package-header-footer.py     # 幂等重跑，成品 SHA 不变
python3 -c "import zipfile;z=zipfile.ZipFile('G0-S2C_Email-Package_20261204_v2.docx');print(z.read('word/header1.xml').decode())"
```

成品 SHA-256：`5922263DE72429F64FF97B698095686554034A4D3C5B6E258247AEC5B0FB7916`。
本清单仅做只读汇编，未执行主脚本、未调用 `sc.exe`、未修改服务配置或安全策略。
