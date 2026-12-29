# 报告对比 · 手工版 vs 标准版（ci-282b2c9.json）

| 项 | 手工版 | 标准版（--after 生成） |
|---|---|---|
| 来源提交 | 0423743 之前（手工写） | 93d8451（脚本 `--base 5b98873 --after 282b2c9`） |
| ok | True | True |
| range.before | 5b98873 | 5b98873 |
| range.after | 282b2c9 | 282b2c9 |
| range.note | --base 5b98873（手工补录：被描述提交 282b2c9） | --base 5b98873 --after 282b2c9 |
| elapsedSec | 2.8 | 2.8 |
| summary | {"pass": 6, "fail": 0, "skip": 1, "blockingFail": 0} | {"pass": 6, "fail": 0, "skip": 1, "blockingFail": 0} |
| files（8 个） | public/v2/skeleton.js, shared/auth.js, shared/budget_tiers.js, shared/engine.js, shared/flow.js, tests/test_screen_acl_v2.mjs, tests/test_skeleton_display.mjs, tests/test_skeleton_pure.mjs | public/v2/skeleton.js, shared/auth.js, shared/budget_tiers.js, shared/engine.js, shared/flow.js, tests/test_screen_acl_v2.mjs, tests/test_skeleton_display.mjs, tests/test_skeleton_pure.mjs |

## results 逐条

| # | id | level | 手工版 detail | 标准版 detail |
|---|---|---|---|---|
| 1 | pushstate | PASS | main @ 282b2c9；工作区干净（补录：预演于 4ecea8a 时刻，结论同） | main @ 0423743；被描述提交 282b2c9；工作区干净 |
| 2 | eol | PASS | 9 个本次改动文本文件全部符合 | 8 个本次改动文本文件全部符合 |
| 3 | docs | SKIP | 本次改动不在 docs/ 下（9 个非 docs 文件），docs 内容未动，跳过文档内容全量扫描 | 本次改动不在 docs/ 下（8 个非 docs 文件），docs 内容未动，跳过文档内容全量扫描 |
| 4 | defs | PASS | 无分叉 | 无分叉 |
| 5 | v2api | PASS | 75/75 匹配 | 75/75 匹配 |
| 6 | comment | PASS | 72/72 一致 | 72/72 一致 |
| 7 | sideeffect | PASS | 15 个有副作用，15 个合规 | 15 个有副作用，15 个合规 |

## 差异结论

- 仅 4 处文字差异（note / pushstate / eol / docs 的计数与描述），判定结论完全一致：ok=true、6 PASS / 1 SKIP / 0 FAIL。
- eol/docs 计数从 9 → 8：手工版把区间内新增的报告文件算进了改动文件，标准版只算 282b2c9 实际改的 8 个文件。
- defs：两版均「无分叉」（合并单一真源的结果）。
