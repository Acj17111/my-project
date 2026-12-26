# 测试报告 · dsh-plugin-developer 三套纯函数测试（2026-12-26）

> 依据：`C:\Users\Administrator\.workbuddy\skills\dsh-plugin-developer`（技能包，不在 git 仓库内；本报告入 `docs/`）。运行环境 Node v22.23.4，三套均 `node --test tests/*.test.mjs`，**全部通过**。

| 项 | 内容 |
|---|---|
| 测试对象 | `assets/plugin-skeleton`、`assets/examples/weather-plugin`、`assets/examples/ecom-details-image-plugin` 各 1 份 `tests/fragment.test.mjs` |
| 测试日期 | 2026-12-26 |
| 运行环境 | Windows · Node **v22.23.4** |
| 命令 | 每个目录内 `node --test tests/*.test.mjs` |
| 总结果 | **3 套 × 3 用例 = 9 用例，9 pass / 0 fail / 0 skipped** |
| 覆盖范围 | 仅 `src/fragment.ts` 纯函数（不依赖 `@deepseek-ai/*` 宿主包、不联网、不需要 LLM key） |

---

## 一、总览

| 套件 | 用例数 | pass | fail | 耗时 | 状态 |
|---|---|---|---|---|---|
| `assets/plugin-skeleton` | 3 | 3 | 0 | 280.9 ms | ✅ PASS |
| `assets/examples/weather-plugin` | 3 | 3 | 0 | 266.0 ms | ✅ PASS |
| `assets/examples/ecom-details-image-plugin` | 3 | 3 | 0 | 265.9 ms | ✅ PASS |
| **合计** | **9** | **9** | **0** | ≈ 813 ms | ✅ **全绿** |

---

## 二、逐套结果

### 2.1 `assets/plugin-skeleton/tests/fragment.test.mjs`

| # | 用例 | 结果 | 耗时 |
|---|---|---|---|
| 1 | `normalizeItems` 过滤空条目并归一化字段 | ok | 4.10 ms |
| 2 | `summarize` 生成编号列表 | ok | 0.47 ms |
| 3 | `myMetaFrom` 校验 kind 与 items | ok | 0.42 ms |

### 2.2 `assets/examples/weather-plugin/tests/fragment.test.mjs`

| # | 用例 | 结果 | 耗时 |
|---|---|---|---|
| 1 | wmo 码映射 | ok | 1.44 ms |
| 2 | `normalizeWeather` 字段齐全 | ok | 0.54 ms |
| 3 | meta 校验：非 weather 形状返回 undefined | ok | 0.32 ms |

### 2.3 `assets/examples/ecom-details-image-plugin/tests/fragment.test.mjs`

| # | 用例 | 结果 | 耗时 |
|---|---|---|---|
| 1 | `extractImages` 兼容多种返回形状 | ok | 2.80 ms |
| 2 | 比例与模板校验 | ok | 0.36 ms |
| 3 | 终态判断与 meta 解析 | ok | 0.38 ms |

> 三套均为 `node --test` TAP 输出：`1..3`（共 3 项）、`# pass 3 / # fail 0 / # cancelled 0 / # skipped 0 / # todo 0`。

---

## 三、覆盖边界（重要）

| 范围 | 测了 | 未测 / 说明 |
|---|---|---|
| `src/fragment.ts` 纯函数 | ✅ 每套 3 用例 | — |
| `src/tool.ts`、`src/skill.ts`、`src/index.ts` | ❌ | 依赖 `@deepseek-ai/*` 宿主包（dsh 运行时），本机无 dsh，未做类型检查/构建 |
| `src/client/index.tsx` | ❌ | 同上（依赖浏览器端 `@deepseek-ai/dsh-client-*`） |
| `tsdown.config.ts` 双端打包 | ❌ | 需在装有 dsh 0.1.x 的环境 `npm run build`（`tsdown`）后跑 `scripts/verify_plugin.py` |
| `scripts/verify_plugin.py`（12 项交付自检） | 未在本次跑（需先 build 出 `lib/index.js` + `lib/client.js`） | — |

> 一句话：本报告只覆盖**与宿主无关的纯函数契约**（9 用例全绿）；`tool / skill / index / client` 等依赖 dsh 的核心代码需在具备 dsh 运行时的环境中做「build + verify_plugin + 完整模式注入验证」。

---

## 四、复现方式

```bash
cd C:\Users\Administrator\.workbuddy\skills\dsh-plugin-developer

cd assets/plugin-skeleton              && node --test tests/*.test.mjs
cd ../examples/weather-plugin          && node --test tests/*.test.mjs
cd ../examples/ecom-details-image-plugin && node --test tests/*.test.mjs
```

> 注：三套目录各需在其目录内运行（测试用相对路径 `../src/fragment.ts` 导入）。

---

## 五、结论

- 三套 `fragment.test.mjs` 共 **9 用例 / 9 pass / 0 fail / 0 skipped**，耗时合计约 **813 ms**；
- 已验证纯函数契约（条目归一化、摘要列表、天气码映射、图片抽取、比例与模板校验、终态与 meta 解析）行为正确；
- 局限：**不涉及** `tool/skill/index/client`（需 dsh 宿主）与打包产物；该技能包的「交付自检」仍应在有 dsh 的环境用 `scripts/verify_plugin.py` 补齐。
