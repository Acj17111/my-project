# Skill 质量评审报告 · indoor-decoration-platform（室内家装工程项目管理智能平台）

> 评审框架：`skill-judge` 八维 120 分（原作者设计评价框架，**非平台认证、非运行时成功率**）。评审基于材料静态审读；**本机未找到该技能的目标项目**（`decor-material-and-construction-platform`），因此未执行 `verify_closure.mjs`/`npm test`。

| 项 | 内容 |
|---|---|
| 评审对象 | `C:\Users\Administrator\.workbuddy\skills\indoor-decoration-platform`（version 1.0.0） |
| 材料 | `SKILL.md`（176 行 / 7,175 字符）、`references/modules.md`（90 行）、`references/security.md`（57 行）、`assets/module-manifest.json`（25 行）、`scripts/verify_closure.mjs`（93 行） |
| 评审日期 | 2026-12-26 |
| 总分 | **104 / 120（87%）— 等级 B** |
| 知识比例 E:A:R | ≈ 30 : 50 : 20 |
| 一句话结论 | 设计成熟度很高：定位边界、强制安全阅读闸、症状诊断表（先归因再改码）、数据契约都写到位，**是本组 7 个技能里工程质量最高的之一**；主要是**没有「何时不读 references」决策表**与**本机不可验证**带来可用性扣分 |

---

## 一、分维评分

| 维度 | 得分 | 满分 | 依据 |
|---|---|---|---|
| D1 知识增量 | 18 | 20 | 「症状诊断表」12 行极具价值：403 `CERTIFICATION_REQUIRED` 不是权限写错、手机号打码自动写审计、闭环完成度重启掉回初始值是内存态设计如此……这些「看似 bug 其实有意设计」的判据是真实踩坑沉淀。`security.md` 六节（认证准入/字段分级/全通道扫描/fail-closed/审计幂等/演示数据边界）密度高。 |
| D2 思维模式与流程 | 14 | 15 | 有「定位方式」三步（不要凭记忆写盘符）、启动→登录→闭环的确定性顺序、手工分步验收 12 环节。扣分：未给「新增模块」的完整端到端脚本化步骤（只一句散文）。 |
| D3 反模式质量 | 14 | 15 | ⚠️ Gotchas 11 条非常具体（不要改 `/` 原站点、不要用 `rm -rf` 清锁文件、不要在前端裁剪敏感字段、不要声称视觉校验……），每一条都带「为什么」。是全组最高水平。 |
| D4 规范合规（description） | 13 | 15 | description 含 WHAT / WHEN / 触发词 / 识别特征（`package.json name = decor-material-and-construction-platform`），且明确写了 Do NOT use 的三类。扣分：触发词列表里含 `信息保护` 这类泛词，可能误命中。 |
| D5 渐进披露 | 11 | 15 | 有 🔴 MANDATORY 强制读 `security.md`（列了 5 条触发条件，很优秀）；但 `references/modules.md` 只是「要动端点时先读」，**没有明确的「不读」场景**；`assets/module-manifest.json` 的定位（机读清单）说明有，但没有「何时读 vs 读 modules.md」的取舍。 |
| D6 自由度校准 | 13 | 15 | 安全规则是硬约束（fail-closed、服务端裁剪），页面/图表实现自由度合适；扣分：`verify_closure.mjs` 的 11 项断言未在 SKILL.md 给「哪项失败对应什么问题」的排查表（只有退出码 0/1/2 语义）。 |
| D7 模式匹配 | 9 | 10 | 典型 Process + 工具型：闭环验证脚本、模块清单机读、端点索引表。 |
| D8 实用可用性 | 12 | 15 | `verify_closure.mjs` 93 行、零依赖（node:test + fetch），11 项断言清晰；`module-manifest.json` 25 行可机读。**扣分：本机找不到目标项目**（`package.json name = indoor-decoration-ops-webapp` ≠ `decor-material-and-construction-platform`；无 `platform/` 目录、无 `shared/platform-engine.js`），按 SKILL.md 第 31 行「找不到 → 停下来问用户」，该技能在当前环境**不可验证**。 |

---

## 二、关键问题（按严重度）

### P0 · 本机目标项目缺失（可用性）

实测：本仓库 `package.json` 的 `name = indoor-decoration-ops-webapp`，不是 `decor-material-and-construction-platform`；无 `platform/` 目录、无 `shared/platform-engine.js`（`find` 为空）。SKILL.md 的判别逻辑本身正确（按 name 找、找不到就停），但**在当前机器上这个技能无法被验证/使用**，任何「运行 verify_closure.mjs」都会退出码 2（服务不可达）。

> 这不是 SKILL.md 的缺陷（判别逻辑写得对），而是环境现实：**技能与项目不在同一台机器/同一目录**。评审据此在 D8 扣分，并建议确认该技能的真实目标项目在哪。

### P1 · references 无「不读」场景（D5）

`references/modules.md`（90 行）只在「要动端点、可见性矩阵或图表口径时」要求读；`assets/module-manifest.json`（25 行）是机读清单但没写「何时读它、何时只读 modules.md」。缺少显式的「不读」列。

### P1 · 11 项断言无排查映射

`verify_closure.mjs` 11 项检查（健康探针→12 模块→未认证拒→管理员登录→闭环状态→一键闭环 12 步→完成度 100%→图表→敏感打码→审计留痕→越权被拒），SKILL.md 只给了退出码语义，**没有「哪项失败 → 查哪里」的对照表**（对比它自己的症状诊断表做得很好，这里可以复用同样风格）。

### P2 · 触发词含泛词

description 的 `triggers: [室内家装, 家装工程, 材料合约, 劳务合约, 工程维保, 闭环测试, 组合图表]` 中 `组合图表`、`闭环测试` 偏泛，可能与其他技能撞车（待观察）。

---

## 三、Top 3 改进建议

1. **补 references 决策表**（P1）：`modules.md` / `security.md` / `module-manifest.json` 三者的「场景 → 必读 / 不读」表，与它已有的 MANDATORY 段落并列，风格保持一致。
2. **给 verify_closure 11 项断言补失败排查表**（P1）：照搬它自家诊断表的写法「症状 → 极可能是 → 该查哪里」，一行一项。
3. **确认目标项目位置**（P0 → 环境）：`decor-material-and-construction-platform` 在本机不存在；按 SKILL.md 第 31 行应停下来问用户，不要在本仓库新建去迁就。

## 四、预期收益

| 指标 | 现状 | 目标 |
|---|---|---|
| references 有「不读」约束 | 1/3（仅 security.md 有强制读） | 3/3 |
| 闭环断言失败可定位 | 无映射 | 11/11 有排查行 |
| 本机可验证 | ❌（目标项目缺失） | 确认目标项目位置后 → 可验证 |

> 备注：本报告仅基于材料评审；分数是设计质量参考，不代表上线后效果。**本机未找到目标项目**是本报告最重要的环境事实。
