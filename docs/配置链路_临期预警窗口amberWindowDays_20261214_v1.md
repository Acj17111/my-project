# 配置链路：临期预警窗口 amberWindowDays

> **文档目的**：把配置项 `policyFlags.amberWindowDays`（三色灯「临期预警」窗口天数）从云端存储到前端展示的**完整取值链路**逐节点写清。给两类人用：接手这个模块的工程师（要精确的 `文件:行号` 定位）与排查「配了灯色没变」的运维（看第 7 章的有序清单）。
>
> **代码基线**：HEAD `01789c6`。本文所有 `文件:行号` 均以该提交为准；行号会随代码演进漂移，改动本链路后请同步更新本文。
>
> **编写日期**：2026-12-14
>
> **适用范围**：屏 43 施工日报（`/api/v2/group/:code/week-cards`）、屏 44 周进度看板（`/api/v2/progress/traffic-light`）、AI 资料员日推送（`OpsEngine.runDailyPlanPush`）。

---

## 一、这个配置管什么

三色灯判定里有一条 AMBER（临期预警）分支：**计划结束日距今还有几天开始算「临期」**。这个天数原本硬编码为 7 天，2026-12-14 起改为可从 `policyFlags.amberWindowDays` 配置，默认值仍是 7（`AMBER_WINDOW_DAYS_DEFAULT`）。

配置挂在 `store.data.policyFlags` 上 —— 与 `windowAcl`（窗口准入开关）同一个对象，同一个落盘位置。没有新增表、没有新增端点，就是一个策略标志位。

有三条边界必须先说清，否则很容易误判这个配置的能力范围：

**第一条：只影响灯色展示，不阻断任何写操作。** 这一点在 `shared/engine.js:810` 的注释里是原话：

```text
*      可由 policyFlags.amberWindowDays 覆盖。**只影响灯色展示，不阻断任何写操作。**
```

把窗口从 7 天调成 30 天，只是让更多节点提前变黄；它不会拦住任何提交、审批、写入动作，也不会改变任何一条记录的落盘内容。

**第二条：`0` 是合法值，含义是「关闭临期预警」。** `0` 不是「未配置」，也不是「按默认 7 天处理」。当 `amberWindowDays = 0` 时，判定条件 `left <= amberDays` 只在 `left === 0`（当天到期）时命中，等于把临期预警收窄到了只有到期当天。`tests/test_ai_workflow_v2.mjs:467` 与 `:562`（组9-3）都在钉这一条，不要顺手把 `0` 当成 falsy 缺省值处理。

**第三条：只增不覆盖，不迁移历史数据。** `rebuildV2()` 碰到这个键**只校验、不写值**。未配置时该键在库里**根本不存在**，`amberWindowDaysOf()` 靠 `undefined` 判断回落到代码常量。这样「未配置」与「显式配成 7」在语义上永远可区分。

---

## 二、端到端链路总览（ASCII 图）

下面这张图是本文的主图，第 4 章按它的节点顺序逐个展开。

```text
【起点】云端 store.data.policyFlags.amberWindowDays
   │  （运维/业务显式写入；未配置时该键根本不存在）
   ▼
① 写入校验  rebuildV2()  engine.js:1013 / 1039-1043
   │   只校验不写值：非有限数或 <0 → throw，服务起不来
   ▼
② 实例挂载  this.d = ensureV2Collections(this.store.data)   engine.js:1015
   │   保持 this.d === store.data（flush 依赖同一引用）
   ▼
③ 唯一读取  amberWindowDaysOf(engine)   engine.js:796-799
   │   && 短路取到原始值 → Number.isFinite(v) && v>=0 ? v : 7
   ▼
④ 四个调用点注入（每次调用现取，不缓存）
   ├─ engine.js:2212  buildWeeklyPlanChart({ …, amberWindowDays })
   ├─ engine.js:2213  buildMaterialArrivalChart({ …, amberWindowDays })
   ├─ engine.js:3793  trafficLightOf(row, win.today, { amberWindowDays })
   └─ engine.js:3843  trafficLightOf(row, today, { amberWindowDays })
   ▼
⑤ 一层透传  ai_doc_workflow.js:251 / :343 签名 → :278 / :374 调用
   ▼
⑥ 唯一消费  trafficLightOf 内部  engine.js:838-844
   │   const amberDays = Number.isFinite(o.amberWindowDays) && o.amberWindowDays>=0 ? … : 7
   │   if (left !== null && left >= 0 && left <= amberDays && percent < 80) → AMBER
   ▼
【输出】{status:'ON_TRACK', light:'AMBER'} 或 'GREEN'
   ▼
⑦ 汇聚    worstLightOf(engine.js:856) / lightLabel(:851)
   ▼
⑧ 前端    SK_LIGHT 映射（skeleton.js:10815）—— 不重算
```

读图要点：整条链路**只有一个读侧入口**（③ `amberWindowDaysOf`）和**只有一个消费点**（⑥ `trafficLightOf` 内部的 `amberDays`）。中间的 ④ 是四个「注入点」—— 它们不做任何转换，只负责把③取到的数字塞进 opts；⑤ 是纯转发。所以「配置有没有生效」只可能断在两个地方：③之前的存储/生命周期（第 7 章第 1、2 步），或 ④ 某个调用点忘了传参（第 6 章组 9 专门测这个）。

---

## 三、同一链路的 Mermaid 版

与第 2 章 ASCII 图**节点一一对应**（`S0` 对应【起点】，`S1` 到 `S10` 依次对应 ① 到 ⑧），另外补出 ASCII 图里只用文字描述的两类分支出口：

- `rebuildV2` 校验失败 → 抛错 → 服务启动失败（终止节点 `E1`）
- `trafficLightOf` 的三条短路（已完成、已逾期、`planEnd` 非法）旁路 `amberDays`（节点 `B1`、`B2`、`B3`）

```mermaid
flowchart TD
    S0["起点 云端 store.data.policyFlags.amberWindowDays"] --> S1{"① 写入校验 rebuildV2 · engine.js:1013 与 1039-1043"}
    S1 -->|"非有限数 或 小于 0"| E1["抛 Error → 服务启动失败"]
    S1 -->|"键缺失 或 合法数字"| S2["② 实例挂载 this.d = ensureV2Collections · engine.js:1015"]
    S2 --> S3["③ 唯一读取 amberWindowDaysOf · engine.js:796-799"]
    S3 --> S4["④ 四个调用点注入 · engine.js:2212 / 2213 / 3793 / 3843"]
    S4 --> S5["⑤ 一层透传 ai_doc_workflow.js:251 与 343 → 278 与 374"]
    S5 --> S6{"⑥ 唯一消费 trafficLightOf · engine.js:830-848"}
    S6 -->|"percent 不小于 100"| B1["短路A → GREY · status DONE"]
    S6 -->|"today 大于 planEnd"| B2["短路B → RED · status BEHIND"]
    S6 -->|"planEnd 非法或缺失"| B3["短路C → GREEN · 整块跳过"]
    S6 -->|"left 在 0 到 amberDays 之间 且 percent 小于 80"| S7["输出 status ON_TRACK · light AMBER"]
    S6 -->|"其余情况"| S8["输出 status ON_TRACK · light GREEN"]
    S7 --> S9["⑦ 汇聚 worstLightOf 856 与 lightLabel 851"]
    S8 --> S9
    B1 --> S9
    B2 --> S9
    B3 --> S9
    S9 --> S10["⑧ 前端 SK_LIGHT 色值映射 · skeleton.js:10815 不重算"]
    S10 --> OUT["灯色展示 · 屏 43 week-cards 与 屏 44 traffic-light"]

    classDef flow fill:#f2f5f9,stroke:#5b6b7f,color:#1f2933
    classDef judge fill:#fff6df,stroke:#c8961a,color:#4a3600
    classDef err fill:#fdeaea,stroke:#c0392b,color:#5a1c16
    class S0,S2,S3,S4,S5,S7,S8,S9,S10,OUT flow
    class S1,S6,B1,B2,B3 judge
    class E1 err
```

配色三类，含义如下：

| 配色类 | 用途 | 本文对应节点 |
|---|---|---|
| `flow` | 默认流程（正常通行路径，含两个输出节点） | `S0` `S2` `S3` `S4` `S5` `S7` `S8` `S9` `S10` `OUT` |
| `judge` | 判定分支（菱形判定节点）与其旁路出口 | `S1` `S6` `B1` `B2` `B3` |
| `err` | 错误终止出口 | `E1` |

与 ASCII 图的一处**有意差异**：ASCII 图里 ⑥ 之后到 ⑦ 之间只有一条 `【输出】` 线，Mermaid 版把它拆成 `S7`（AMBER）与 `S8`（GREEN）两个节点，并把 `B1`、`B2`、`B3` 直接连到 ⑦ 汇聚。这不是结构变更，而是把代码里真实存在的事实画出来 —— `trafficLightOf` 的四个 return 点的灯色**全部**汇入 `worstLightOf`，短路分支同样参与「取最差」，只是它们不看 `amberDays`。第 5 章第一张表逐条列了这四条路径。

图例约定：所有连线上的文字都用双引号包裹；`小于`、`不小于`、`大于` 是 ASCII 图里尖括号写法的中文等价表述（Mermaid 标签内不能出现裸的比较符号）；节点标签内不用任何 HTML 标签。

---

## 四、逐节点数据来源与转换逻辑

本章 4.1 到 4.9 与第 2 章图中的节点顺序一一对应（`4.1` 对应【起点】，`4.2` 到 `4.9` 依次对应 ① 到 ⑧）。每个节点给五项：位置、函数/常量名、数据来源、转换逻辑、异常处理。

### 4.1 起点：`policyFlags.amberWindowDays`

| 项 | 内容 |
|---|---|
| 位置 | `store.data.policyFlags.amberWindowDays`（云端文档字段，无独立表） |
| 相邻字段 | `store.data.policyFlags.windowAcl`（同一对象） |
| 数据来源 | 运维/业务显式写入云端；代码从不写它 |
| 有效取值 | 任何 `Number.isFinite(v) && v >= 0` 的数字，含 `0` |
| 未配置形态 | 该键**不存在**（`undefined`），不是 `null`、不是 `0`、不是 `7` |

**为什么「未配置」与「显式配成 7」必须可区分** —— 这是 `rebuildV2` 不写默认值的全部理由。`shared/engine.js:778-780` 的注释说得很直接：本文件 `rebuildV2()` 会把 `policyFlags` 持久化落盘，若在初始化时补写一个 7，两个语义就再也分不开了；将来调整 `AMBER_WINDOW_DAYS_DEFAULT` 时，**所有存量库都会因为那条落盘的 7 而不再跟随新默认值** —— 等于把一个可配置项又焊死成了常量。

### 4.2 写入校验 `rebuildV2()`（图中 ①）

| 项 | 内容 |
|---|---|
| 位置 | `shared/engine.js:1013`（函数定义）、`shared/engine.js:1039-1044`（校验块） |
| 函数名 | `OpsEngine.prototype.rebuildV2()` |
| 数据来源 | `this.d.policyFlags.amberWindowDays`（`this.d` 即 `store.data`，见 4.3） |
| 转换逻辑 | 无 —— **只校验、不转换、不写值** |
| 异常处理 | 非法值 `throw new Error(...)`，冒泡到构造/导入/重置调用方，服务起不来 |

校验代码（原文，`shared/engine.js:1039-1044`）：

```js
if (this.d.policyFlags.amberWindowDays !== undefined) {
  const v = this.d.policyFlags.amberWindowDays;
  if (!Number.isFinite(v) || v < 0) {
    throw new Error(`policyFlags.amberWindowDays 必须是 >= 0 的数字，实得 ${JSON.stringify(v)}`);
  }
}
```

三个细节值得注意：

1. **第一道门是 `!== undefined`**，不是 `if (v)`。用真值判断会把 `0` 挡在门外 —— 而 `0` 是合法配置（关闭临期预警）。用 `!== undefined` 才能既不误伤 `0`，又放过「未配置」。
2. **`Number.isFinite` 不做类型转换**。`Number.isFinite('3')` 是 `false`（对比全局 `isFinite('3')` 是 `true`）。这里要的正是严格：字符串 `"3"` 必须被拒。`Number.isFinite(null)` 也是 `false`（`null` 不被强转成 0），所以 `null` 同样被拒。
3. **为什么不在这里写默认值** —— 见 4.1 末段，以及 `shared/engine.js:1029-1038` 那一段注释。

**「只校验、不写值」的核心理由是排查成本。** 如果改成「非法就静默回退 7」，那么把 3 写成 `"3"` 或者写成 `-1` 时，系统会照常启动、照常出灯，只是永远按 7 天跑。运维看到的是「配了，好像有点效果，但不确定」，工程师要在四个调用点、两层透传里逐个打日志才能定位。改成启动即抛错，同样一只 `"3"` 会在进程启动的 3 秒内变成一条带 `JSON.stringify(v)` 的报错 —— **把静默错误换成启动失败，是这里唯一的取舍**。

### 4.3 实例挂载 `this.d`（图中 ②）

| 项 | 内容 |
|---|---|
| 位置 | `shared/engine.js:993`（构造时首次取）、`shared/engine.js:1013-1016`（`rebuildV2` 内重新挂载） |
| 函数名 | `constructor` / `rebuildV2()` |
| 数据来源 | `this.store.data`（`CloudStore` / `JsonStore` 已装载的文档） |
| 转换逻辑 | `ensureV2Collections(store.data)` 幂等「只增不覆盖」合并 v2 集合；`policyFlags` 原样保留 |
| 异常处理 | 合并函数返回空则保留 `store.data`；引用不一致时反向写回 `store.data` |

代码（原文）：

```js
// shared/engine.js:993 —— 构造时先拿 store.data，未装载则就地 load 一次
this.d = this.store.data || this.store.load();
```

```js
// shared/engine.js:1013-1016
rebuildV2() {
  // ensureV2Collections 幂等只增不覆盖；保持 this.d === store.data（flush 依赖同一引用）
  this.d = ensureV2Collections(this.store.data) || this.store.data;
  if (this.d !== this.store.data) this.store.data = this.d;
```

第 1014 行的注释「保持 `this.d === store.data`（flush 依赖同一引用）」是这个节点的全部关键。引擎的 `flush()` 就是 `this.store.flush()`（`shared/engine.js:1010`），它序列化的是 `store.data`；如果 `ensureV2Collections` 返回了一个新对象而没写回 `store.data`，后续所有写入都会落在一个 `store` 看不见的对象上 —— 内存里改了、盘上没变。

**`rebuildV2()` 的三个触发时机**（这决定了「改完云端值要不要重启」）：

| 触发点 | 位置 | 场景 |
|---|---|---|
| 构造函数 | `shared/engine.js:1006` | 进程启动、测试里 `new OpsEngine(...)` |
| `POST /api/admin/import` | `shared/engine.js:7360` | 数据导入（`this.store.replace(snap)` 之后） |
| `POST /api/admin/reset` | `shared/engine.js:7369` | 数据重置（`this.store.reset()` 之后） |

仓库里**没有**热重载端点（`grep` 全文件只有 `shared/engine.js:993` 一处 `store.load()`，在构造函数内）。所以：**改完云端 `policyFlags.amberWindowDays` 必须重启服务才生效**。这正是「配置了没生效」最常见的原因 —— 值确实写进云端了，但内存里还是启动那一刻的快照。

顺带说明 `rebuildV2` 对 `policyFlags` 本身的两条「只增不覆盖」行为（`shared/engine.js:1027-1028`）：`policyFlags` 不存在时补成 `{}`；`windowAcl` 不是布尔时补成 `false`。`amberWindowDays` 走的是另一条路 —— 它连默认值都不补，只做 4.2 的校验。

### 4.4 唯一读取 `amberWindowDaysOf(engine)`（图中 ③）

| 项 | 内容 |
|---|---|
| 位置 | `shared/engine.js:796-799`（`AMBER_WINDOW_DAYS_DEFAULT` 定义在 `:782`） |
| 函数名 | `amberWindowDaysOf(engine)`（具名导出） |
| 数据来源 | `engine.d.policyFlags.amberWindowDays` |
| 转换逻辑 | `Number.isFinite(v) && v >= 0 ? v : AMBER_WINDOW_DAYS_DEFAULT` |
| 异常处理 | 不抛错。任何异常输入一律回落 7 —— fail-soft |

代码（原文，`shared/engine.js:796-799`）：

```js
export function amberWindowDaysOf(engine) {
  const v = engine && engine.d && engine.d.policyFlags && engine.d.policyFlags.amberWindowDays;
  return Number.isFinite(v) && v >= 0 ? v : AMBER_WINDOW_DAYS_DEFAULT;
}
```

**表达式里连着四道短路关，各挡一类问题：**

| 关卡 | 挡的是什么 |
|---|---|
| `engine` | 调用方传了 `undefined` / `null`（测试、脚本、误用） |
| `engine.d` | 实例刚 `new` 出来、`d` 还没挂载就查询 —— 与回收站 `idx` 那个坑同源 |
| `engine.d.policyFlags` | 旧库 / 未合并 v2 集合的文档，压根没有 `policyFlags` |
| `...amberWindowDays` | 新库但未配置该键（`undefined`） |

四关任一断开，`v` 就是 `undefined`，`Number.isFinite(undefined)` 为 `false`，回落 7。`tests/test_ai_workflow_v2.mjs:471-472`（组8-6）分别钉了 `{ d: {} }` 与 `undefined` 两个入口。

**签名只收 `engine` 一个参数，没有 `today`、没有 `item`。** 这是刻意的：取配置与做判定是两件事。`trafficLightOf` 是纯函数（无 `this`、无模块级状态），测试才能并行互不污染；把「读实例配置」这一步挪到调用方，判定层就永远只面对一个数字。`shared/engine.js:787-791` 把这条设计理由写在了 JSDoc 里。

### 4.5 四个调用点注入（图中 ④）

| 项 | 内容 |
|---|---|
| 位置 | `shared/engine.js:2212`、`:2213`、`:3793`、`:3843` |
| 函数名 | `runDailyPlanPush()`（前两处）、`week-cards` 端点（`:3793`）、`traffic-light` 端点（`:3843`） |
| 数据来源 | `amberWindowDaysOf(this)` —— 每次调用现取 |
| 转换逻辑 | 无。原值塞进 `opts.amberWindowDays` |
| 异常处理 | 无。`amberWindowDaysOf` 保证返回一个合法数字 |

四行原文：

```js
// shared/engine.js:2212-2213，位于 runDailyPlanPush 的 for (const g of groups) 循环体内（循环起于 :2187）
const weekly = buildWeeklyPlanChart({ plan, today: dateKey, amberWindowDays: amberWindowDaysOf(this) });
const material = buildMaterialArrivalChart({ plan, today: dateKey, amberWindowDays: amberWindowDaysOf(this) });
```

```js
// shared/engine.js:3793，week-cards 端点，cards 的 map 回调内
const tl = trafficLightOf(row, win.today, { amberWindowDays: amberWindowDaysOf(this) });
```

```js
// shared/engine.js:3843，traffic-light 端点，for (const row of rows) 循环内
const tl = trafficLightOf(row, today, { amberWindowDays: amberWindowDaysOf(this) });
```

两个取舍：

**取舍一：不缓存到 `this.amberWindowDays`。** `:3793` 在 `cards` 的 `map` 回调里、`:3843` 在 `for (const row of rows)` 里，都是**逐行**调用，每行重取一次配置。代价是多次属性访问（`engine.d.policyFlags.amberWindowDays` 三层读取，量级是每行几次指针跳转）；收益是**不可能出现「实例化时算一次、改配置后旧值滞留」**。既然 4.3 说了改配置必须重启，理论上缓存到构造期也安全 —— 但那会把「重启才生效」从一个可绕过的运维事实，升级成一发不可收拾的程序性错误：将来若加了热重载端点，缓存版本会静默失效，而这个 bug 只在「改配置」这个低频路径上出现，测不出来。

**取舍二：`:2212` / `:2213` 写在 `for (const g of groups)` 循环体内**（循环起始于 `shared/engine.js:2187`），多组批量推送时**每组各取一次**，不是循环外取一次。同样是为了「任何时刻取到的都是当前值」；组数一般是个位数，成本可忽略。

### 4.6 一层透传 `ai_doc_workflow.js`（图中 ⑤）

| 项 | 内容 |
|---|---|
| 位置 | 签名 `shared/ai_doc_workflow.js:251`、`:343`；调用 `:278`、`:374`；JSDoc `:238-241`、`:335-336` |
| 函数名 | `buildWeeklyPlanChart({ plan, today, amberWindowDays })`、`buildMaterialArrivalChart({ plan, today, amberWindowDays })` |
| 数据来源 | 实参 `opts.amberWindowDays`（由 4.5 传入） |
| 转换逻辑 | **无**。不解构、不转换、不给默认值、不做校验，原样转发 |
| 异常处理 | 无。非法值由下游 `trafficLightOf` 兜底（见 4.7） |

代码（原文）：

```js
// shared/ai_doc_workflow.js:251（签名）
export function buildWeeklyPlanChart({ plan, today, amberWindowDays }) {
// shared/ai_doc_workflow.js:278（调用）
const traffic = trafficLightOf({ percent, planEnd: it.endDate }, todayStr, { amberWindowDays });
```

```js
// shared/ai_doc_workflow.js:343（签名）
export function buildMaterialArrivalChart({ plan, today, amberWindowDays }) {
// shared/ai_doc_workflow.js:374（调用）
const traffic = trafficLightOf({ percent, planEnd: materialDay }, todayStr, { amberWindowDays });
```

**该模块故意不知道 `policyFlags` 存在。** `shared/ai_doc_workflow.js:240-241` 写明了这一点：「由调用方（`OpsEngine.runDailyPlanPush`）用 `amberWindowDaysOf(this)` 取值传入 —— 本模块只消费数字，不自行读 `policyFlags`，避免出现第二份配置读取逻辑」。

这样做的直接好处是**可单独测试**：`buildWeeklyPlanChart` 不依赖 `OpsEngine` 实例，只要给一个数字就能跑。如果这里改成自己读 `policyFlags`，这个模块就得拖上整个引擎（`CloudStore`、`JsonStore`、`ensureV2Collections`）才能启动，测试成本性质和量级都不一样。

### 4.7 唯一消费 `trafficLightOf`（图中 ⑥）

| 项 | 内容 |
|---|---|
| 位置 | `shared/engine.js:830-848`（`amberDays` 的具体表达式在 `:840-842`，判定在 `:843-845`） |
| 函数名 | `trafficLightOf(item, today, opts = {})`（具名导出） |
| 数据来源 | `opts.amberWindowDays`（第 3 个参数），以及 `item.percent`、`item.planEnd`、`today` |
| 转换逻辑 | 第三次同口径收敛：`Number.isFinite(o.amberWindowDays) && o.amberWindowDays >= 0 ? … : AMBER_WINDOW_DAYS_DEFAULT` |
| 异常处理 | 不抛错。`opts` 非对象时降级成 `{}`（`shared/engine.js:839`） |

完整函数（原文，`shared/engine.js:830-848`）：

```js
export function trafficLightOf(item, today, opts = {}) {
  const percent = Number(item && item.percent) || 0;
  if (percent >= 100) return { status: 'DONE', light: 'GREY' };
  const end = dateOnly(item && item.planEnd);
  if (end && today > end) return { status: 'BEHIND', light: 'RED' };
  if (end) {
    const left = daysBetween(today, end);
    // 临期窗口天数：默认 7，可由 policyFlags.amberWindowDays 覆盖。
    // 用 opts 传入而非模块级变量 —— 纯函数不持有全局状态，测试才不会互相污染。
    const o = opts && typeof opts === 'object' ? opts : {};
    const amberDays = Number.isFinite(o.amberWindowDays) && o.amberWindowDays >= 0
      ? o.amberWindowDays
      : AMBER_WINDOW_DAYS_DEFAULT;
    if (left !== null && left >= 0 && left <= amberDays && percent < 80) {
      return { status: 'ON_TRACK', light: 'AMBER' };
    }
  }
  return { status: 'ON_TRACK', light: 'GREEN' };
}
```

**这里是第三次同口径收敛。** `Number.isFinite(o.amberWindowDays) && o.amberWindowDays >= 0` 与 4.4 的 `amberWindowDaysOf` 内部**逐字相同**。写两遍不是偷懒，是因为它们挡的是两类不同的输入：

- 4.4 挡的是「配置层的数据」—— 库里被手工改坏、旧库缺字段。
- 4.7 挡的是「调用层的传参」—— 调用方忘记传、传了 `null`、传了非对象 `opts`。

`:839` 那行 `const o = opts && typeof opts === 'object' ? opts : {}` 是这一层的关键防御。`opts` 默认值是 `{}`，但默认值只在**不传实参**时生效；显式传 `null` 时 `opts` 就是 `null`，后面 `o.amberWindowDays` 会直接 `TypeError`。组8-4（`tests/test_ai_workflow_v2.mjs:448`）专门测了这一点：`trafficLightOf(..., null)` 必须返回 AMBER 而不是抛错 —— 一个读接口不该因为某个调用点传错参数就 500。

**为什么必须在这一层再兜一次：如果这里回退失败变成 `NaN`，灯会永远不变黄。** `left <= NaN` 恒为 `false`，AMBER 分支永不命中，所有节点都落到 GREEN。这是最坏的一类 bug —— 不报错、不告警、日志干净，只是「临期预警」这个功能静默消失。组8-4 的注释（`tests/test_ai_workflow_v2.mjs:441`）把落点选在 `left = 7` 就是为了这个：默认窗口下必然是 AMBER，一旦回退算成 `NaN` 或 `0` 就立刻变 GREEN，测试当场红。

**三处默认值不是三份。** 容易看错的地方：

| 出现位置 | 形式 | 说明 |
|---|---|---|
| `shared/engine.js:782` | `export const AMBER_WINDOW_DAYS_DEFAULT = 7;` | **唯一**定义 |
| `shared/engine.js:798` | `… : AMBER_WINDOW_DAYS_DEFAULT` | 读侧引用常量 |
| `shared/engine.js:842` | `… : AMBER_WINDOW_DAYS_DEFAULT` | 消费侧引用常量 |

改默认值只需改 `:782` 一处。组8-6（`tests/test_ai_workflow_v2.mjs:465`）把 `AMBER_WINDOW_DAYS_DEFAULT === 7` 也钉了断言，反向验证时改常量会同时把这条打红。

### 4.8 汇聚：`lightLabel` 与 `worstLightOf`（图中 ⑦）

| 项 | 内容 |
|---|---|
| 位置 | `shared/engine.js:851-853`（`lightLabel`）、`:856-862`（`worstLightOf`）、排序表 `:772` |
| 函数名 | `lightLabel(light)`、`worstLightOf(lights)`（均为模块内私有，未导出） |
| 数据来源 | `trafficLightOf` 返回的 `light` 字段数组 |
| 转换逻辑 | `lightLabel`：`AMBER → '临期'`；`worstLightOf`：按 `TRAFFIC_LIGHT_RANK` 取最大（`RED 3 > AMBER 2 > GREEN 1 > GREY 0`） |
| 异常处理 | `lightLabel` 未知灯色回落 `—`；`worstLightOf` 非数组按空数组处理、空数组返回 `GREY` |

代码（原文）：

```js
function lightLabel(light) {
  return ({ RED: '滞后', AMBER: '临期', GREEN: '正常', GREY: '已完成' })[light] || String(light || '—');
}
```

```js
function worstLightOf(lights) {
  let worst = 'GREY';
  for (const l of (Array.isArray(lights) ? lights : [])) {
    if ((TRAFFIC_LIGHT_RANK[l] || 0) > (TRAFFIC_LIGHT_RANK[worst] || 0)) worst = l;
  }
  return worst;
}
```

`TRAFFIC_LIGHT_RANK` 定义在 `shared/engine.js:772`：`{ RED: 3, AMBER: 2, GREEN: 1, GREY: 0 }`。数值越大越差，`worstLightOf` 取最大。空数组返回 `GREY`（无节点 = 不告警），不是 GREEN —— 这个区别在推送正文里会体现成「暂无节点」而不是「全部正常」。

`lightLabel` 的 `AMBER → '临期'` 是第 6 章组 9 断言的直接对象：端到端测试不查 `light` 字段，查的是推送正文里的中文标签，就是为了穿透「`light` 对了但标签映射错了」这一层。

### 4.9 前端 `SK_LIGHT` 色值映射（图中 ⑧）

| 项 | 内容 |
|---|---|
| 位置 | `public/v2/skeleton.js:10815`（`SK_LIGHT` 定义）、`:10822`（`lightOf` 取值函数） |
| 常量名 | `SK_LIGHT` |
| 数据来源 | 后端响应里的 `light` / `worstLight` 字段 |
| 转换逻辑 | 只映射色值：`{ dot, word, desc, cls, tag }`，**不重算灯色** |
| 异常处理 | `lightOf(light)` 未知值回落 `SK_LIGHT.GREY` |

前端拿到的四个键：`GREEN`（绿灯 · 正常推进）、`AMBER`（黄灯 · 临期预警）、`RED`（红灯 · 逾期未完工）、`GREY`（灰灯 · 已完成）。

`public/v2/skeleton.js:10798` 的注释把原则写死了：「灯色一律用后端下发的 `light` / `worstLight`，前端不重算（后端 `trafficLightOf` 是唯一实现）」。

两个屏各自的取数入口：

| 屏 | 前端调用 | 位置 | 后端来源 |
|---|---|---|---|
| 屏 43 施工日报 | `/api/v2/group/:code/week-cards` | `public/v2/skeleton.js:11941` | `shared/engine.js:3793` |
| 屏 44 周进度看板 | `/api/v2/progress/traffic-light` | `public/v2/skeleton.js:12228` | `shared/engine.js:3843` |

所以前端**不可能**成为「配了没生效」的原因 —— 它连 `amberWindowDays` 这个名字都看不到。若两屏对同一节点显示出不同颜色，问题一定在后端有两个不同的取数路径（而不是前端重算），这已经是另一类排查（两屏灯色同源的约束见 `public/v2/skeleton.js` 的屏 44 提示文案）。

## 五、分支路径：什么情况下天数变了但灯没变

`trafficLightOf` 的四条 return 里，只有第三条（AMBER）看 `amberDays`。其余路径要么在它之前就 return 了，要么条件把它挡掉。

| 触发条件 | 行为 | amberDays 是否参与 |
|---|---|---|
| `percent` 不小于 100 | 直接 GREY | 完全不参与（`:832` 先短路） |
| `today` 晚于 `planEnd` | 直接 RED | 完全不参与（`:834`，逾期优先于临期） |
| `planEnd` 非法或缺失（`dateOnly` 返空串） | 落到 GREEN | 完全不参与（`:835` 的 `if (end)` 整块跳过） |
| `daysBetween` 返回 `null` | 落到 GREEN | 参与但 `left === null` 使条件为假 |
| `left` 小于 0 | GREEN | 参与但被「`left` 不小于 0」挡掉 |
| `left` 不大于 `amberDays` 且 `percent` 小于 80 | **AMBER** | **唯一有效路径** |
| `left` 不大于 `amberDays` 且 `percent` 不小于 80 | GREEN | 参与，但被 80% 阈值挡掉 |

本章表格里的「小于 / 不大于 / 不小于 / 晚于」是代码中比较运算符的中文写法（与第 3 章 Mermaid 图的标签约定一致），逐字符的表达式见 4.7 的完整函数原文。

表后的结论：调整 `amberWindowDays` 的**实际作用域只有一格** —— `left` 落在 0 到 `amberDays` 之间（含两端）且 `percent` 小于 80 且未完工（`percent` 小于 100）且未逾期（`today` 不晚于 `planEnd`）。把窗口从 7 调到 30，只影响「8 到 30 天之间、进度不到 80%、还没逾期」这一带的节点。

`percent` 小于 80 这个阈值**本次没有改动**。它是 `trafficLightOf` 里与 `amberDays` 并列的另一个常量，散落在 `:843` 的字面量里，没有抽成可配置项。组8-5（`tests/test_ai_workflow_v2.mjs:460`）钉住了它：`percent = 80` 配 7 天窗口仍是 GREEN。

再列**写入侧与读取侧**的判断对照。两侧面对同一批非法输入给出**不同反应**，这不是重复实现：

| 输入 | 写入侧 `rebuildV2`（`engine.js:1039-1044`） | 读取侧 `amberWindowDaysOf`（`engine.js:796-799`） |
|---|---|---|
| 键不存在（`undefined`） | 跳过校验，不写值 | 回落 7 |
| `7` / `3` / `0` | 通过 | 原值 |
| `"3"`（字符串） | `Number.isFinite("3")` 为 `false` → 抛错 | 回落 7 |
| `-1` | 抛错（`v < 0`） | 回落 7 |
| `NaN` / `Infinity` | 抛错（`Number.isFinite` 为 `false`） | 回落 7 |
| `null` | `!== undefined` 成立、`Number.isFinite(null)` 为 `false` → 抛错 | 回落 7 |

两种错误策略，各管一段：

- **写入侧 fail-fast**：配置是人手工写进去的，写错就该在启动时炸掉。规则是「配错就炸」，因为配错的人就在现场，报错信息（含 `JSON.stringify(v)`）能让他 3 秒内改对。
- **读取侧 fail-soft**：数据可能被绕过写入侧（直接改库、旧数据、测试夹具）污染，此时**不能让读接口 500**。规则是「数据被绕过后不返回 500」，一个灯色退化成默认值，远好于整屏打不开。

一句话：写入侧对**人**严格，读取侧对**数据**宽容。

---

## 六、测试锚点

全部在 `tests/test_ai_workflow_v2.mjs`。行号按 HEAD `01789c6`。

| 测试 | 行号 | 钉的是什么 |
|---|---|---|
| 组8-1 | `:416` | 默认窗口：`left = 7` 且 `percent < 80` → AMBER（锁定原行为） |
| 组8-2 | `:423` | 默认窗口边界：`left = 7` → AMBER，`left = 8` → GREEN |
| 组8-3 | `:430` | 显式配置生效：`amberWindowDays = 3` 时 `left = 3` → AMBER，`left = 4` → GREEN |
| 组8-4 | `:440` | 非法值回退默认 7（`null` / `-1` / `'abc'` / `'3'` / `NaN` / `undefined`），含 `opts` 为 `null` 不抛（`:448`） |
| 组8-5 | `:451` | 配置化不改判定顺序：`percent = 100` 配 30 天仍 GREY、逾期配 30 天仍 RED、`percent = 80` 配 7 天仍 GREEN |
| 组8-6 | `:463` | `amberWindowDaysOf` 7 条断言，含 `AMBER_WINDOW_DAYS_DEFAULT === 7`（`:465`）与 `0` 合法（`:467`） |
| 组9-1 | `:519` | **端到端**：未配置 → 默认 7 天，`left = 5` → 临期、`left = 9` → 正常 |
| 组9-2 | `:536` | **端到端**：只改 `policyFlags.amberWindowDays = 3`，同一份计划里 5 天后的项从临期变正常 |
| 组9-3 | `:553` | `amberWindowDays = -1` 时 `rebuildV2()` 抛错；未配置与 `0` 都不抛（`:560-563`） |

**为什么组 9 不可省。** 组 8 全是纯函数测试，全绿也可能出现「四个调用点一个都没传参」—— 灯仍然按默认 7 天跑，组 8 一条都不会红。本文件 `:477-479` 的组 9 注释就是这个意思：「纯函数测试全绿也可能出现『4 个调用点一个都没传配置』」。

组 9-1 / 9-2 的测法值得记住：**同一份计划，只改 `policyFlags`，断言推送正文里的中文标签「临期 / 正常」互换**。这是唯一能证明「配置真正到达展示层」的测法 —— 它同时穿透了 `amberWindowDaysOf`（4.4）、`runDailyPlanPush` 的两次传参（4.5 的 `:2212`/`:2213`）、`ai_doc_workflow` 的转发（4.6）、`trafficLightOf` 的消费（4.7）与 `lightLabel` 的标签映射（4.8）。任何一个环节忘了传，标签就不会换。

另有 `tests/test_traffic_suspend_v2.mjs:294`（两个读端点都吃 `policyFlags.amberWindowDays`）覆盖 4.5 里 `:3793` / `:3843` 这两个端点调用点。

---

## 七、排查「配了没生效」的检查顺序

按这个顺序走，每一步的结论都会排除掉后面若干步 —— **不要跳步**。前两步能解释绝大多数工单。

**第 1 步：值到底写进去了没。**
查什么：云端文档里 `store.data.policyFlags.amberWindowDays` 的**原始值**。
怎么查：直接读存储文档（云端库记录 / store 快照），**不要看界面、不要看接口返回值**。项目当前没有把这个配置暴露成可视化配置项，界面上看到的任何数字都不是它。
结论解读：键不存在 → 走默认 7，属于「没配」而不是「配错」；值是 `"3"`、`-1`、`null` 之类 → 见第 2 步，服务此刻应该起不来。

**第 2 步：服务重启了没。**
查什么：进程启动时间与写入该值的操作时间先后。
怎么查：比对进程启动时刻与云端值和上次修改时间。`rebuildV2()` 只在构造函数（`shared/engine.js:1006`）、数据导入（`:7360`）、数据重置（`:7369`）三处跑，仓库里没有热重载端点。
结论解读：改云端后没重启 → 内存里还是启动那一刻的快照，配置**必然**不生效，这是最常见原因。重启后若进程直接起不来并报 `policyFlags.amberWindowDays 必须是 >= 0 的数字`，说明值写错了，回到第 1 步改值（不是改代码）。

**第 3 步：是不是被前两个分支旁路了。**
查什么：目标节点在目标日期的 `percent` 与 `planEnd`。
怎么查：查该节点的 `percent` 是否 `>= 100`、`today` 是否晚于 `planEnd`、`planEnd` 是否为空/非法。
结论解读：命中任一条 → 灯色由 4.7 的 `:832` / `:834` / `:835` 决定，**`amberDays` 完全不参与**（第 5 章第一张表前三行）。这类节点无论把窗口调到多少天都不会变黄 —— 这是设计如此，不是 bug。

**第 4 步：是不是被 80% 阈值挡了。**
查什么：目标节点的 `percent`。
怎么查：直接看进度百分比。
结论解读：`percent` 不小于 80 时不进 AMBER 分支（`:843` 要求 `percent` 小于 80）。进度已经 80% 的节点，即便只剩 1 天到期也是 GREEN。这个阈值**本次未开放配置**，要改只能改代码。

**第 5 步：是不是 `0` 被误当「未配置」。**
查什么：配置值是否为 `0`，以及链路上有没有哪处用真值判断（`if (v)`）代替了 `!== undefined`。
怎么查：`grep` 该键的读取点，确认用的是 `Number.isFinite(v) && v >= 0` 而非 `v ||`、`v ?? 7`。当前 4.4 与 4.7 两处都是前者。
结论解读：`0` 合法（含义是「只在当天到期时预警」）。若某处代码把 `0` 当 falsy 回退成 7，表现就是「配了 0 却仍有 7 天的临期预警」。这是**代码缺陷**，需要修代码而不是改配置 —— 组8-6（`tests/test_ai_workflow_v2.mjs:467`）与组9-3（`:562`）本来就是为了防这个回归。

补充第 6 步（前五步都排除后再看）：**确认四个调用点是否都传了参**。本链路有 4 个注入点（4.5），若只有 2 个传了，表现是「屏 43 生效了、AI 日推送没生效」这类**局部失效**。查法是对比 `shared/engine.js:2212`、`:2213`、`:3793`、`:3843` 四行是否都带 `amberWindowDays: amberWindowDaysOf(this)`。新增读端点时最容易漏——组 9 只能覆盖已有路径，覆盖不到将来新加的。

---

## 八、变更记录

2026-12-14 初版，对应提交 `c8d6d7d`（代码改动）与 `96c7841`、`09a8cd8`、`01789c6`（文档口径同步）。
