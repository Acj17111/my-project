# Skill 质量评审报告 · cn-cost-ref__skillhub（造价稽核官 CostAuditor 免费版）

> 评审框架：`skill-judge` 八维 120 分（原作者设计评价框架，**非平台认证、非运行时成功率**）。评审基于材料静态审读 + `selftest_all.py` 存在性确认；**未执行**该技能任何脚本（不改其文件）。

| 项 | 内容 |
|---|---|
| 评审对象 | `C:\Users\Administrator\.workbuddy\skills\cn-cost-ref__skillhub`（version 20261214-19） |
| 材料 | `SKILL.md`（**2,353 行 / 144,521 字符**）、`references/*.md` 68 份、`scripts/*.py` 36 个（其中 `cadvector_takeoff.py` 98 KB、`ca.py` 21 KB）、`cost_auditor_pay/` 后端骨架、`publish/` 发布预检 |
| 评审日期 | 2026-12-26 |
| 总分 | **96 / 120（80%）— 等级 B** |
| 知识比例 E:A:R | ≈ 35 : 45 : 20 |
| 一句话结论 | 知识与脚本资产是全组最厚的（36 脚本 / 68 参考 / 17 条反幻觉红线 / 九命令 CAD 算量），专业度属专家级；**唯一但致命的问题是 SKILL.md 体量 144,521 字符（≈9.4 万 token）**，把「知识多」变成「用不起」，加上 description 5,875 字符 / 501 触发词，加载成本高到会挤掉上下文 |

---

## 一、分维评分

| 维度 | 得分 | 满分 | 依据 |
|---|---|---|---|
| D1 知识增量 | 19 | 20 | 十七八条反幻觉红线（如「未标定的 CAD 拒绝出量闸」「图纸算量四不原则」「置信度分级 + 引用追溯」「一图一结论」）、广东判例 38 例 + 八条规律、四期价格指数、38 例争议案例、九命令 `cadvector_takeoff`……知识密度为全组最高。 |
| D2 思维模式与流程 | 14 | 15 | 「工作流程决策树」18 条分支，每条指向具体模块或参考；`ca.py` 统一命令入口 + 长任务护栏（超时不写最终成果、`--ca-resume` 诚实语义）；`cli_guard` 统一六行错误块。 |
| D3 反模式质量 | 14 | 15 | 17 条反幻觉红线 + `NEVER` 式禁忌（不伪造价格、不编数据、未标定拒绝出量）；`ca.py` 注释里把「半成品不得 promote 成成果」写死为设计约束。 |
| D4 规范合规（description） | 10 | 15 | frontmatter 合法（YAML 可解析，折叠块标量用对了）；但 **description 5,875 字符 + 501 个触发词**，远超合理范围，且 description 里塞了大量版本沿革/能力清单（`【2026-09-20 v20260930-9】①…②…③…④…`），属于「把 changelog 写进 description」的反模式（skill-judge Pattern 2「The Dump」的反面）。 |
| D5 渐进披露 | **7** | 15 | **本组最弱项**：SKILL.md 2,353 行/9.4 万 token 常驻；历史沿革部分（`| 2026-10-02c | ㉗ …` 表格，约 1,500+ 行）本应拆到 `HISTORY.md` 或 `docs/`；68 份 references 未按场景分类朗读顺序；一次会话加载此技能即占掉近 10 万 token。 |
| D6 自由度校准 | 12 | 15 | 高自由度（审价判断）与低自由度（CAD 几何算量、调差公式 ΔP=P₀×[A+Σ(Bᵢ×Ftᵢ/F₀ᵢ)−1] 写死）分离干净；扣分：`cadvector_takeoff.py` 98 KB 单文件无模块化，改一处需整文件测试。 |
| D7 模式匹配 | 12 | 10 | Tool + Process 混合型，九项核心能力（reprice/settle_review/cad_takeoff/bid_selfcheck/claim_report/price_query/index_compare/clear_tender/health_check）都有 CLI 入口。 |
| D8 实用可用性 | 8 | 15 | 脚本多、`selftest_all.py` 自测、`payment_gate.py mode` 可查形态；但**加载即 9.4 万 token** 让实际使用成本极高，且 501 触发词的 description 在路由系统（本仓库 `shared/ai_budget_skills.js`）中与 `drawing-takeoff-budget` 抢预算本行优先级。 |

---

## 二、关键问题（按严重度）

### P0 · SKILL.md 2,353 行 / 144,521 字符（≈9.4 万 token）常驻

实测：`chars = 144,521`、`lines = 2,353`。其中约 1,500 行是「版本沿革表」（`| 2026-10-02c | ㉗ … |`、`| 2026-09-30 | … |` 等），属于历史记录而非使用知识。对比同组 `wps-office` 补实后 SKILL.md 仅 62 行、`drawing-takeoff-budget` 189 行——本技能是它们的 **12 倍 / 38 倍**。

**风险**：任何会话只要路由命中 `cn-cost-ref`，就会把这 9.4 万 token 的正文读入上下文，可能挤掉其它技能/文档。

### P1 · description 5,875 字符 + 501 触发词（D4/D5）

description 把 changelog（`【2026-09-22 v20260930-10】纯矢量CAD…`、`【2026-10-02 v20260930-13】Pay Skill 双通道并轨…`）全部写进 YAML；触发词清单 501 个几乎覆盖所有造价词，与 `drawing-takeoff-budget` 的「算量/清单/工程量/图纸」大量重叠。本仓库 `shared/ai_budget_skills.js` 用 `priority` 破平（cost-auditor=10 > drawing=9），意味着**几乎所有预算问题都会路由到最贵的这个技能**。

### P1 · 501 触发词「零丢失」口径 vs 可用性

历史版本自述「description 瘦身：12,862 → 约 4,700 字符，触发词零丢失」——但当前实测已是 5,875 字符且继续膨胀（v20260930-13 后又加了 Pay Skill 触发词）。瘦身目标（4,700）已被突破。

### P2 · 历史沿革与使用知识混排

2,353 行里没有「TOC」让读者快速定位「当前版本该看哪节」；新版本文档结构是「模块一~十 + 红线 + 维护记录」顺序，读者翻到末尾才知道版本。

---

## 三、Top 3 改进建议

1. **拆文件：SKILL.md ≤ 600 行（P0）**
   - 「版本沿革 / 每月升级记录」整段（约 1,500 行）移到 `HISTORY.md`（或 `references/changelog.md`），SKILL.md 只留一句「版本沿革见 HISTORY.md」。
   - 保留：决策树（18 分支）+ 模块一~十正文 + 17 条红线 + 命令速查。
   - **触发能力不删**：501 触发词移到 `references/triggers.md`，description 里只保留高频 80–120 词。
2. **description 收敛到 ≤2,000 字符（P1）**：删掉 changelog 型 `【v…】` 段落，只保留 WHAT/WHEN/核心场景；把「这是给谁用的」写成 1 句。
3. **给 references 加「场景 → 必读 / 不读」表（P1）**：68 份 references 按模块归并成「场景→必读文件」索引（比如「审综合单价 → repricing-audit.md；CAD 算量 → cad-vector-measure.md」），避免一次读 68 份。

## 四、预期收益

| 指标 | 现状 | 目标 |
|---|---|---|
| SKILL.md 字符数 | 144,521 | ≤ 45,000（-70%） |
| SKILL.md 行数 | 2,353 | ≤ 600 |
| description 字符数 | 5,875 | ≤ 2,000 |
| 触发词 | 501（全塞进 description） | 高频 120 在 description、其余移 references/triggers.md |
| 单次加载估算 token | ≈ 9.4 万 | ≤ 3 万 |
| 路由与 drawing-takeoff 重叠 | 大量重叠（priority 10 抢） | 按场景消歧 |

> 备注：本报告仅基于材料评审；分数是设计质量参考，不代表上线后效果。**「体量」是本技能最该先改的一项**，且改法只是「搬运不是删除」。
