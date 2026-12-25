# Skill 质量评审报告 · dsh-plugin-developer（DeepSeek Harness 插件开发）

> 评审框架：`skill-judge` 八维 120 分（原作者设计评价框架，**非平台认证、非运行时成功率**）。评审基于材料静态审读，未执行该技能任何脚本。

| 项 | 内容 |
|---|---|
| 评审对象 | `C:\Users\Administrator\.workbuddy\skills\dsh-plugin-developer`（v1.0.0） |
| 材料 | `SKILL.md`（104 行）、`references/*.md` 9 份（合计 922 行）、`scripts/scaffold_plugin.py`（1 个脚本）、`README.md` |
| 评审日期 | 2026-12-25 |
| 总分 | **100 / 120（83%）— 等级 B** |
| 知识比例 E:A:R | ≈ 70 : 20 : 10 |
| 一句话结论 | 工作流、选型口诀、真实 API 与踩坑表质量高；**但 `assets/`（plugin-skeleton 与两个案例）在安装包中缺失**，第 2 步手动复制骨架与「对照案例源码」两条路径断链，需优先补齐或改写 |

---

## 一、分维评分

| 维度 | 得分 | 满分 | 依据 |
|---|---|---|---|
| D1 知识增量 | 16 | 20 | references 含大量真实 API 与踩坑：`ctx.effect(fn,key?)`、`ctx.inject=[...]`、`ctx.systemPrompt.section({name,order,text})`、`tsdown` 双端配置、`window.__ModuleLoader__.load` banner、`additionalProperties:false` 校验坑、undici `ProxyAgent` 代理坑、Node 22 硬要求等，均是专家级信息。 |
| D2 思维模式与流程 | 12 | 15 | 有选型口诀（Provider=换驱动 / Tool=装软件 / Interceptor=加关卡 / AgentLoop=换引擎）与 0→6 步工作流；测试金字塔给出优先级（纯函数 > 客户端 > 集成/冒烟）。缺「何时不应写插件 / 何时用普通脚本」的否定分支。 |
| D3 反模式质量 | 11 | 15 | troubleshooting.md 给出真实报错→原因→解决表（junction 必须在 npm install 之后、mklink /J 无需管理员、tsdown 0.22+ 需 Node 22、`file:` 依赖是复制不感知更新、`Promise.withResolvers` 崩溃等）。缺独立「NEVER」条款与反面设计清单。 |
| D4 规范合规 | 13 | 15 | frontmatter 合法（YAML 可解析，7 个键）；description 三要素齐（WHAT: 新增工具/技能/系统提示/Toolview/双端打包；WHEN: 「当用户要求开发…」；关键词: dsh、DeepSeek Harness、defineTool、SkillProvider、presentationMeta）。`description` 与 `description_zh` 内容重复但未冲突。 |
| D5 渐进披露 | 12 | 15 | SKILL.md 明确「按需读 references」并给出场景索引（写工具读 tool-plugin.md 等）；references 各带目录、共 922 行分层合理。但引用多为纯列表，未在步骤里写「MANDATORY 读整份」或「Do NOT Load」。 |
| D6 自由度校准 | 12 | 15 | 对易错环节给低自由度（`python scripts/scaffold_plugin.py`、`build.ps1`、`dsh plugin --profile web add file:<路径>`），对实现细节留自由度。合理。 |
| D7 模式匹配 | 9 | 10 | 典型 Process（约 200 行分阶段流程）+ Tool（脚手架脚本）混合，结构清晰。 |
| D8 实用可用性 | 15 | 15 | 有选型决策表、完整示例（双端打包配置、SystemPrompt 签名）、错误速查表、调试步骤；踩坑来自真实项目（weather-plugin / ecom-details-image-plugin）。 |

---

## 二、关键问题

### P0 · `assets/` 目录缺失，两条路径断链

实测目录只有 `README.md`、`SKILL.md`、`references/`、`scripts/`、`_skillhub_meta.json`，**没有 `assets/`**。但：

- `SKILL.md` 第 2 步：「或手动复制模板 assets/plugin-skeleton/（原文为 Markdown 链接）」；
- `SKILL.md` 第 99–102 行：「`assets/examples/weather-plugin/`」「`assets/examples/ecom-details-image-plugin/`」两个整包案例；
- `README.md` 目录结构同样列了 `assets/`；
- `scripts/scaffold_plugin.py` 的 `SKELETON = .../assets/plugin-skeleton` —— 脚本会把 `SKELETON` 当源目录复制，**缺目录时脚手架无法生成骨架**。

影响：按 SKILL.md 第 2 步「推荐」路径执行会在 `scaffold_plugin.py` 处失败；「直接对照案例源码」也无法做到。这是**可用性硬伤**（比知识质量更紧急）。

### P1 · 无独立验证脚本，交付靠人工清单

第 6 步「交付与发布」只列了 3 条检查（产物存在、insert 与包名一致、安装验证），没有可执行脚本。可新增 `scripts/verify_plugin.py`：校验 `lib/index.js` + `lib/client.js` 存在、`package.json` 的 name 与 `cordis.patch.yml` insert 的 id 一致、Node 主版本 ≥ 22、`client.js` 含 `__ModuleLoader__` 包装与无 `import(`。

### P2 · 引用缺少「何时不读」与 MANDATORY 标记

9 份 references 中 8 份都在第 3 步按场景列出，但未写「做 X 时不要读 Y」；对照 D5 的最高档（Excellent）需要「场景检测 + 条件触发 + Do NOT Load」。

---

## 三、Top 3 改进建议

1. **补齐 `assets/`**：把 `assets/plugin-skeleton/` 与两个 examples 随技能包一同分发（若因体积限制不能放，则把 SKILL.md/README 中「手动复制模板」「对照案例」改为「示例已移至 <地址/说明>」，并让 `scaffold_plugin.py` 在缺少 `SKELETON` 时给出明确错误信息，而不是 `FileNotFoundError`）。
2. **加 `scripts/verify_plugin.py`** 并挂到第 6 步，交付前一条命令跑完；同时 `scaffold_plugin.py` 增加 `--dry-run` 与非空目录保护。
3. **补 NEVER 清单与「何时不读」**：在 SKILL.md 增加「不要为本机一次性脚本写插件（直接用 Node/Python 脚本）」「不要用 `New-Item -ItemType SymbolicLink` 代替 junction」等；在 references 索引表加一列「不读场景」。

## 四、预期收益

| 指标 | 现状 | 目标 |
|---|---|---|
| 按 SKILL.md 第 2 步成功生成骨架 | ❌（缺 assets） | ✅ |
| 交付前自检耗时 | 人工逐项 | ≤2 分钟（脚本化） |
| 新 Agent 首次按技能跑通的尝试次数 | 未知 | ≤2 次 |

> 备注：本报告仅基于材料评审；`assets/` 缺失是基于本机技能包目录的实测结论，若该技能在其他分发渠道含完整 `assets/`，以该渠道为准。
