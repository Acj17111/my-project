### 1.3 今日新增：取费（后端）+ 三类缺口受控实现

| 交付 | 位置 | 验证 |
|---|---|---|
| 取费模块 | `shared/budget_fee.js`（117 行）：`FEE_RATES`（5%/7%/2%/9%）· `FEE_BASE_BASIS` · `computeFeeBreakdown` | `tests/test_budget_fee_v2.mjs` **10/10** |
| 取费派生接入 | `shared/engine.js` 2 处代码（+1 处注释）：出稿 book 带 `feeBreakdown`、`GET /books` 带（白名单裁剪）——**只做了后端**，`public/v2/skeleton.js` 前端展示为 0 处（见 §2.1 T1） | 同上 + 端点断言 |
| 三档三清单核对 | `output/AI预算员_三档三清单核对*`：三档 × 三清单 9 张清单 **21 项/档全绿**、diff=0 | 核对脚本重跑逐字节一致 |
| 缺口① 算量执行 | `shared/takeoff_adapter.js`（81 行）：`TAKEOFF_EXECUTE_DEFAULT=false`，默认不执行 | 受控；测试覆盖 |
| 缺口② 条目级 AI 生成 | `POST .../books/{id}/items/generate`：按档位模板生成 `source:'ai'` 条目（**规则式、无 LLM**）、写 audit 不写 agentCalls | 测试覆盖 |
| 缺口③ 跨外部勾稽 | `budgetItems.measuredQty` 字段 + C13 偏差检查（阈值 5%，仅带 measuredQty 才触发） | 测试覆盖 |
| 取费设计稿 | `docs/预算取费设计稿_20261220_v1.md`（+ pdf） | — |
| 边界复核立项 | `docs/AI预算员边界复核立项_20261220_v1.md`：三条裁决均为**暂缓** | — |
