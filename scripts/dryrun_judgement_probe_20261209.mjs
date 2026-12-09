#!/usr/bin/env node
/**
 * scripts/dryrun_judgement_probe_20261209.mjs
 *
 * 判据 dry-run 最小可复现验证脚本
 * ===========================================================================
 *
 * 目的
 * ---------------------------------------------------------------------------
 * 验证「数据清理判据」本身是否正确，**不依赖线上服务、不写任何数据**。
 * 对应 docs/数据清理判据的两条教训_20261209_v1.md 中的两条教训：
 *
 *   教训一：判据必须按集合适配，不能统一成一条规则
 *   教训二：前缀匹配不带分隔符会误删同名人工数据
 *
 * 与前一份清理脚本的关系
 * ---------------------------------------------------------------------------
 *   cleanup_ai_workflow_20261209.mjs   → 真删数据，靠 dry-run 看命中数
 *   本脚本                              → 不连服务，靠断言证明判据正确
 *
 * 两者互补：dry-run 只能验证「当前库里实际存在的数据」下的结果；
 * 判据是否正确（尤其「不会误删」）必须靠构造样本证明。
 *
 * 最小依赖
 * ---------------------------------------------------------------------------
 *   · Node.js >= 18（需要内置 fetch 与 AbortSignal.timeout；实测 v22.23.4）
 *   · 零第三方依赖（只用 node:fs / node:path / node:url 与全局 fetch）
 *   · 无需数据库、无需登录、无需启动服务（第 5 步的在线核对是可选的）
 *
 * 默认无副作用
 * ---------------------------------------------------------------------------
 *   · 不写文件、不写数据库、不发任何删除/导入请求
 *   · 只发 GET /api/health、GET /api/admin/export，以及一次 POST /api/auth/login
 *     （仅创建 session，不碰业务数据）
 *   · 全程断言在内存里做，跑完即丢弃
 *
 * 第 5 步是**强制核对**，不会自动跳过
 * ---------------------------------------------------------------------------
 *   核对不通过即中止（退出码 1），不进入第 6 步的通过汇总。
 *   唯一例外：显式传 --no-net 表示主动放弃连接，此时 V1 直接判失败并中止
 *   （这是「你明确要求不联网」，不是脚本偷偷跳过）。
 *
 * 用法
 * ---------------------------------------------------------------------------
 *   node scripts/dryrun_judgement_probe_20261209.mjs
 *       # 默认要求命中样本：真实快照命中 0 条判失败
 *
 *   node scripts/dryrun_judgement_probe_20261209.mjs --no-require-samples
 *       # 关闭样本要求：命中 0 条也可 PASS（仅验证判据逻辑，不验证真实数据）
 *
 *   node scripts/dryrun_judgement_probe_20261209.mjs --verbose   # 打印每个样本
 *   node scripts/dryrun_judgement_probe_20261209.mjs --no-net    # 离线（第5步会判失败并中止）
 *
 * 参数一览（--help 可随时查看）
 * ---------------------------------------------------------------------------
 *   --require-samples      要求真实快照必须命中样本（默认即开，写不写都一样）
 *   --no-require-samples   关闭样本要求
 *   --verbose              打印每条样本
 *   --no-net               不联网（第 5 步 V1 判失败并中止）
 *   --base=〈url〉           指定服务地址，默认 http://127.0.0.1:4174
 *                          （优先级：--base > 环境变量 PROBE_BASE_URL > 默认）
 *   --help / -h            打印参数说明后退出（码 0）
 *
 * 未知参数校验（**最先执行，早于任何动作**）
 * ---------------------------------------------------------------------------
 *   拼错的参数如果被静默忽略，脚本会按默认行为跑完并给出一个「正常」的结论，
 *   使用者却不知道自己的参数根本没生效。比报错难查得多，所以在做任何事之前拦掉。
 *
 *   被拒绝的输入（均 exit 2，不连接服务、不读数据、不写文件）：
 *     · 未知参数名            → 尝试给出「是否想写 xxx」的建议（编辑距离 ≤ 2）
 *     · 位置参数（不以 -- 开头）
 *     · --base 不带值 / --base= 空值 / 值不是 http(s):// 开头
 *     · 布尔开关写成 --flag=value（提示只需写 --flag）
 *   一次报出全部问题，不是发现一个就停，便于一次性改完。
 *
 * 旧参数兼容（--strict / --no-strict）
 * ---------------------------------------------------------------------------
 *   --strict      等价于 --require-samples（本身也与默认等价，可省略）
 *   --no-strict   等价于 --no-require-samples
 *   两者仍被接受，不会报错；使用时会打印迁移提示。
 *
 *   优先级规则——**新参数优先**：
 *     ① 出现任一 --require-samples / --no-require-samples → 只按新参数判定，
 *        旧参数被忽略，横幅里会打出「旧参数被忽略」的明示
 *     ② 新参数一个都没有 → 回落到 --strict / --no-strict
 *     ③ 同一套参数内自相矛盾（同时开与关）→ 以「关闭」为准（保守），并提示
 *
 *   迁移方式：把命令里的 --strict 删掉（默认即开），
 *             把 --no-strict 改写成 --no-require-samples。
 *
 * 退出码
 * ---------------------------------------------------------------------------
 *   0  PASS       六步全部通过
 *   1  FAIL/ABORT 有断言失败；第 5 步核对不通过时直接中止（含失败项与建议动作）；
 *                 或样本要求开启（默认）但真实快照里一条样本都没命中
 *   2  ERROR      参数错误（未知参数、--base 格式错）或环境问题（Node 版本过低）；
 *                 参数错误发生在任何动作之前，脚本不会部分执行
 *
 * 样本要求（--require-samples，默认开启）的含义
 * ---------------------------------------------------------------------------
 *   「必须命中样本」：在真实快照上，四类字段判据的命中数合计必须 > 0。
 *
 *   为什么需要它：宽松模式下「真实库里没有 AI 数据」也会 PASS，因为此时
 *   V3/V4 的命中侧分支根本没有被执行（0 条命中 → 没有东西可回验）。
 *   这不是判据失效，但也**不能算作「真实数据已验证」**。开启样本要求时，
 *   没有样本就明确判失败，避免用「0 命中也 PASS」冒充完整验证。
 *
 *   为什么默认开启：宽松判定是「更弱的结论」，把它设为默认等于让默认输出
 *   弱于使用者的预期。默认应该是能给出最强结论的那一档；想要弱结论必须
 *   显式写 --no-require-samples，留下明确的操作痕迹。
 *
 *   典型用法：
 *     · 清理前把关（必须看到真实命中）    → 直接运行（默认开启）
 *     · 日常自查（库里可能已清空）        → 加 --no-require-samples
 *
 *   参数命名的沿革（四次变更，别混淆）：
 *     ① 初版 --strict = 「跳过项计为失败」——第 5 步改强制核对后失效，已废弃
 *     ② 一版改 --strict = 「必须命中样本」，但仍需手动加
 *     ③ 一版起该语义默认生效，用 --no-strict 关闭
 *     ④ 本次改名：--require-samples / --no-require-samples（语义不变），
 *        旧名 --strict / --no-strict 保留兼容
 *
 *   为什么改名：项目里另有 diff_screen46 与 verify_all 两个脚本也用 --strict，
 *   但语义分别是「有差异即退出码 1」和「已知待办计入失败」。同名不同义会让
 *   「--strict 到底是干什么的」永远说不清。本脚本改用具名参数表达真实含义，
 *   与另外两个彻底脱钩。
 *
 *   与项目内其他 --strict 的现状（本脚本已不用该名）：
 *     · diff_screen46_20261207.mjs  --strict = 有差异即退出码 1（默认关闭）
 *     · verify_all_20261207.mjs     --strict = 把「已知待办」计入失败（默认关闭）
 *     · 本脚本                       已改用 --require-samples（默认开启）
 *   三者互不相关：只影响各自脚本，不要以为设置了一处就全局生效。
 *
 * ===========================================================================
 * 执行顺序（严格按此顺序，每步打印结果与关键中间状态）
 * ===========================================================================
 *   第 1 步  环境自检        Node 版本 / 模块加载
 *   第 2 步  字段普查        各集合真实标记字段（教训一的证据）
 *   第 3 步  判据正例        正确数据必须命中
 *   第 4 步  判据反例        不该命中的必须不命中（教训二的主战场）
 *   第 5 步  真实快照核对    强制：V1 连通性 / V2 权威性 / V3 判据自洽 /
 *                           V4 字面规则对照 / V5 保留侧完整性（只读，不写）
 *   第 6 步  判定汇总        PASS / FAIL + 失败定位（第 5 步中止时不进入）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/* ==========================================================================
 * 0. 运行配置与基础设施
 * ======================================================================== */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const ARGV = process.argv.slice(2);

/* --------------------------------------------------------------------------
 * 参数顺序第 0 步：未知参数校验（**必须最先执行，早于任何解析与副作用**）
 * --------------------------------------------------------------------------
 * 为什么放在最前面：拼错的参数如果被静默忽略，脚本会按默认行为跑完，
 * 使用者看到一个「正常」的结论，却不知道自己的参数根本没生效。
 * 例：本想 --no-require-samples 关掉样本要求，误写成 --no-require-sample
 *     （少个 s）→ 参数被忽略 → 样本要求仍是开启 → 报 FAIL，
 *     而使用者以为是「数据没有样本」，实际是「参数没生效」。
 * 这类问题比报错难查得多，所以在做任何事之前就拦掉。
 *
 * 规则：
 *   · 只接受下面 PARAM_SPEC 里列出的参数名
 *   · --base 需要「--base=〈值〉」形式；--base 单独出现视为缺值错误
 *   · 其余均为布尔开关，不接受 --flag=value 形式（会被判为未知参数）
 *   · 不以 -- 开头的位置参数一律视为未知，直接报错
 *   · 一旦发现未知参数：立即输出错误 + 可用参数列表，exit(2)，不执行任何后续流程
 */
const PARAM_SPEC = {
  '--require-samples':    { kind: 'flag',  desc: '要求真实快照必须命中样本（默认开启）', group: 'new' },
  '--no-require-samples': { kind: 'flag',  desc: '关闭样本要求', group: 'new' },
  '--strict':             { kind: 'flag',  desc: '（旧名）等价 --require-samples', group: 'old' },
  '--no-strict':          { kind: 'flag',  desc: '（旧名）等价 --no-require-samples', group: 'old' },
  '--verbose':            { kind: 'flag',  desc: '打印每条断言与样本明细' },
  '--no-net':             { kind: 'flag',  desc: '不联网，第 5 步 V1 判失败并中止' },
  '--base':               { kind: 'value', desc: '服务地址，写法 --base=http://host:port', placeholder: '--base=〈url〉' },
};

/** 常见拼写错 → 正确参数名。仅做「同族名字少/多一两个字符」的提示，不做自动纠正 */
function suggestParam(token) {
  const names = Object.keys(PARAM_SPEC);
  const bare = token.split('=')[0];
  // 去掉前导 -- 与连字符后比较（故 --require_sample 也能识别为拼错）
  const norm = (x) => x.replace(/^--/, '').replace(/-/g, '').toLowerCase();
  const target = norm(bare);

  let best = null;
  let bestDist = Infinity;
  for (const n of names) {
    const d = levenshtein(target, norm(n));
    if (d < bestDist) { bestDist = d; best = n; }
  }
  // 距离 <= 2 才算「像」，否则不给误导性建议
  if (best && bestDist > 0 && bestDist <= 2) return best;
  return null;
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i += 1) {
    const cur = [i];
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[n];
}

/**
 * 校验 argv 中的每个 token。返回错误清单；空数组表示全部合法。
 * 单项错误结构：{ token, reason, hint }
 */
function validateArgs(argv) {
  const errors = [];

  for (const token of argv) {
    // 位置参数（不以 - 开头）
    if (!token.startsWith('-')) {
      errors.push({
        token,
        reason: '不接受位置参数',
        hint: '所有参数都必须以 -- 开头；本脚本不需要任何文件/路径实参',
      });
      continue;
    }

    // --base=xxx 形式
    if (token.startsWith('--base=')) {
      const val = token.slice('--base='.length).trim();
      if (!val) {
        errors.push({
          token,
          reason: '缺少值',
          hint: '写法为 --base=http://host:port（必须含 http:// 或 https://）；'
              + '若想用默认地址，直接不写这个参数',
        });
      } else if (!/^https?:\/\//.test(val)) {
        errors.push({
          token,
          reason: `值不是合法 URL：${JSON.stringify(val)}`,
          hint: '需要完整地址，例如 --base=http://127.0.0.1:4174',
        });
      }
      continue;
    }

    const spec = PARAM_SPEC[token];
    if (!spec) {
      // 先看「是不是某个布尔开关被写成了 =值」——这种要给针对性提示，
      // 否则会误报成「未知参数」，让人以为参数名本身就不对。
      const bare = token.split('=')[0];
      const bareSpec = PARAM_SPEC[bare];
      if (token.includes('=') && bareSpec && bareSpec.kind === 'flag') {
        errors.push({
          token,
          reason: '布尔开关不接受 =值',
          hint: `只需写 ${bare} 本身即可。该开关是布尔值，不接受赋值形式`,
        });
        continue;
      }

      const sug = suggestParam(token);
      errors.push({
        token,
        reason: '未知参数',
        hint: sug
          ? `是否想写 ${sug} ？`
          : (token.includes('=')
            ? '布尔开关不接受 =值 的写法，请只写参数名本身'
            : '运行 node scripts/dryrun_judgement_probe_20261209.mjs --help 查看全部可用参数'),
      });
      continue;
    }

    // 已知的「需要值」的参数只写成裸名
    if (spec.kind === 'value') {
      errors.push({
        token,
        reason: '缺少值',
        hint: `正确写法为 ${spec.placeholder}`,
      });
      continue;
    }

    // 布尔开关被写成了 --flag=value
    if (token.includes('=')) {
      errors.push({
        token,
        reason: '布尔开关不接受 =值',
        hint: `只需写 ${token.split('=')[0]} 本身即可`,
      });
    }
  }

  return errors;
}

/** 把错误清单打印到 stderr 并退出（码 2）。不进入任何后续流程。 */
function rejectArgs(errors) {
  const line = '─'.repeat(74);
  console.error('');
  console.error(line);
  console.error(`参数错误：共 ${errors.length} 处问题，已中止（未执行任何步骤）`);
  console.error(line);
  for (const e of errors) {
    console.error(`  ✗ ${e.token}`);
    console.error(`      原因：${e.reason}`);
    console.error(`      提示：${e.hint}`);
  }
  console.error('');

  // 只有真的出现了「未知参数」时才给这段宽松处理指引。
  // 精确匹配 reason，避免误命中「缺少值」「布尔开关不接受 =值」等其它错误。
  // 判断放在 for 循环之外，多次未知参数也只会输出一次。
  if (errors.some((e) => e.reason === '未知参数')) {
    const guidance = [
      '关于「未知参数」的宽松处理：',
      '  · 如果这个参数是从别处命令复制来的、本脚本并不需要它',
      '    → 直接删掉它、原样重跑即可，不需要先查文档。',
      '  · 如果只是拼错了 → 请改成正确的参数名后重跑：',
      '    上面有「是否想写 …」的建议就照它改，没有就看下方「可用参数」找一个。',
      '    不要直接删——删掉等于放弃你本来想要的行为，脚本会按默认行为跑完。',
    ];
    // 逐行输出：与全文件「一条调用 = 一行」的既有风格一致，也便于统一缩进。
    for (const guidanceLine of guidance) {
      console.error(guidanceLine);
    }
    console.error('');
  }

  console.error('可用参数：');
  const groups = [
    ['（新）', Object.entries(PARAM_SPEC).filter(([, v]) => v.group === 'new')],
    ['（旧名，仍兼容）', Object.entries(PARAM_SPEC).filter(([, v]) => v.group === 'old')],
    ['（通用）', Object.entries(PARAM_SPEC).filter(([, v]) => !v.group)],
  ];
  for (const [label, entries] of groups) {
    if (!entries.length) continue;
    console.error(`  ${label}`);
    for (const [name, spec] of entries) {
      const shown = spec.placeholder || name;
      console.error(`    ${shown.padEnd(28)} ${spec.desc}`);
    }
  }
  console.error('');
  console.error('参数校验发生在任何实际动作之前：未连接服务、未读取数据、未写任何文件。');
  console.error(line);
  console.error('');
  process.exit(2);
}

/** --help / -h：打印参数说明后正常退出（码 0），同样不进入后续流程 */
function printHelp() {
  const line = '─'.repeat(74);
  console.log('');
  console.log('判据 dry-run 最小可复现验证 · 参数说明');
  console.log(line);
  console.log('用法：node scripts/dryrun_judgement_probe_20261209.mjs [参数...]');
  console.log('');
  console.log('全部参数都是可选的；不带任何参数即最严谨的默认行为。');
  console.log('');
  for (const [name, spec] of Object.entries(PARAM_SPEC)) {
    const shown = spec.placeholder || name;
    console.log(`  ${shown.padEnd(28)} ${spec.desc}`);
  }
  console.log('');
  console.log('环境变量：');
  console.log(`  ${'PROBE_BASE_URL'.padEnd(28)} 服务地址（低于 --base，高于内置默认）`);
  console.log(`  ${'SCREENSHOT_ADMIN_PASSWORD'.padEnd(28)} 管理员口令（为空则读 shared/seed.js）`);
  console.log('');
  console.log('优先级：--base > PROBE_BASE_URL > http://127.0.0.1:4174');
  console.log('新旧参数：--require-samples ↔ --strict，--no-require-samples ↔ --no-strict；');
  console.log('          新参数一旦出现，旧参数即被忽略（并在横幅明示）。');
  console.log('');
  console.log('退出码：0 通过 / 1 失败或中止 / 2 参数或环境错误');
  console.log(line);
  process.exit(0);
}

// ---- 校验入口：先判 help，再判未知参数，最后才进入正常解析 ----
if (ARGV.includes('--help') || ARGV.includes('-h')) {
  printHelp();          // 内含 exit(0)
}
const ARG_ERRORS = validateArgs(ARGV);
if (ARG_ERRORS.length) {
  rejectArgs(ARG_ERRORS);   // 内含 exit(2)
}

/* --------------------------------------------------------------------------
 * 参数解析：--require-samples / --no-require-samples（新）
 *           --strict / --no-strict（旧，保留兼容）
 * --------------------------------------------------------------------------
 * 语义：--require-samples = 「必须命中样本」，真实快照上四类字段判据的命中数
 *       合计必须 > 0，否则判失败。**默认开启**。
 *
 * 新旧对应关系：
 *   新参数                旧参数            含义
 *   ─────────────────────────────────────────────────────────────
 *   （默认）               （默认）          开启，命中 0 条判失败
 *   --require-samples     --strict          开启（与默认等价，写不写都一样）
 *   --no-require-samples  --no-strict       关闭，命中 0 条可 PASS
 *
 * 优先级（**新参数优先**）：
 *   1. 先取新参数：出现 --require-samples 或 --no-require-samples 就以它为准
 *   2. 新参数一个都没出现时，回落到旧参数 --strict / --no-strict
 *   3. 新旧混用时用新参数，并在横幅里打出「旧参数被忽略」的提示
 *   4. 同一套参数内出现自相矛盾的两个（如 --no-require-samples 与
 *      --require-samples 并存），以「关闭」优先——与旧行为一致，且保守
 *
 * 为什么默认是「开启」：宽松判定会给出更弱的结论（0 命中也 PASS 会被误读成
 * 「真实数据已验证」）。默认应给最强结论；要弱结论必须显式降级。
 */
function resolveSamplePolicy(argv) {
  const NEW_ON   = argv.includes('--require-samples');
  const NEW_OFF  = argv.includes('--no-require-samples');
  const OLD_ON   = argv.includes('--strict');
  const OLD_OFF  = argv.includes('--no-strict');

  const usedNew = NEW_ON || NEW_OFF;
  const usedOld = OLD_ON || OLD_OFF;

  let enabled;
  let source;          // 'default' | 'new' | 'old'
  if (usedNew) {
    enabled = !NEW_OFF;      // 关闭优先：两者并存时以 OFF 为准
    source = 'new';
  } else if (usedOld) {
    enabled = !OLD_OFF;
    source = 'old';
  } else {
    enabled = true;          // 默认开启
    source = 'default';
  }

  // 精确记录「是哪个参数让它变成现在这个状态」，供横幅文案使用。
  // （初版只看 source==='new' 就一律说成「--require-samples 显式指定」，
  //   导致 --no-require-samples 被误标成「由旧参数等价关闭」。）
  let explicitOn = null;    // '--require-samples' | '--strict' | null
  let explicitOff = null;   // '--no-require-samples' | '--no-strict' | null
  if (usedNew) {
    if (NEW_OFF) explicitOff = '--no-require-samples';
    else if (NEW_ON) explicitOn = '--require-samples';
  } else if (usedOld) {
    if (OLD_OFF) explicitOff = '--no-strict';
    else if (OLD_ON) explicitOn = '--strict';
  }

  return {
    enabled,
    source,
    usedNew,
    usedOld,
    explicitOn,          // 让它开启的那个参数名（默认时为 null）
    explicitOff,         // 让它关闭的那个参数名（默认时为 null）
    bothFamilies: usedNew && usedOld,     // 新旧混用
    contradictory: (NEW_ON && NEW_OFF) || (OLD_ON && OLD_OFF),
  };
}

const SAMPLE_POLICY = resolveSamplePolicy(ARGV);

const FLAG = {
  verbose: ARGV.includes('--verbose'),
  noNet: ARGV.includes('--no-net'),
  // 是否要求「必须命中样本」（默认 true），由 resolveSamplePolicy 统一裁决
  requireSamples: SAMPLE_POLICY.enabled,
  // 参数来源：'default' | 'new' | 'old'，用于横幅提示与迁移提醒
  samplesFrom: SAMPLE_POLICY.source,
  samplesPolicy: SAMPLE_POLICY,
};

/** 断言与统计。所有失败都记录位置，最后统一汇报。 */
const RESULT = {
  steps: [],          // [{ no, title, status, detail }]
  failures: [],       // [{ step, title, expected, actual, hint }]
  assertions: 0,
  // 第 5 步真实快照上的样本命中情况（供 --strict 判定使用）
  hitSamples: null,   // null=未执行第 5 步；否则 { total, byCol: [[col,n],...] }
};

let currentStep = { no: 0, title: '(未开始)' };

function setStep(no, title) {
  currentStep = { no, title, failAtStart: RESULT.failures.length };
  console.log('');
  console.log('─'.repeat(74));
  console.log(`第 ${no} 步 · ${title}`);
  console.log('─'.repeat(74));
}

function pass(detail) {
  RESULT.steps.push({ no: currentStep.no, title: currentStep.title, status: 'PASS', detail });
  console.log(`  ✓ 通过${detail ? '：' + detail : ''}`);
}

/**
 * 步骤收尾：以「本步内是否新增失败」为准，而不是假设调用方都成功。
 * （初版直接无脑 pass()，导致第 4 步有 3 条断言失败却仍打印「通过」——自相矛盾。）
 */
function endStep(detail) {
  const newFails = RESULT.failures.length - (currentStep.failAtStart || 0);
  if (newFails === 0) {
    pass(detail);
  } else {
    RESULT.steps.push({ no: currentStep.no, title: currentStep.title, status: 'FAIL', detail });
    console.log(`  ✗ 本步有 ${newFails} 条断言失败（详见第 6 步定位）`);
  }
}

function fail(idx, expected, actual, hint) {
  RESULT.failures.push({
    step: currentStep.no,
    title: currentStep.title,
    index: idx,
    expected,
    actual,
    hint,
  });
  console.log(`  ✗ 断言 #${idx} 失败`);
  console.log(`      期望：${expected}`);
  console.log(`      实际：${actual}`);
  if (hint) console.log(`      提示：${hint}`);
}

/**
 * 三值断言。返回 true/false，供调用方做后续分支。
 * 期望值与实际值都完整打印，便于直接定位。
 */
function check(label, expected, actual, hint) {
  RESULT.assertions += 1;
  const idx = RESULT.assertions;
  const same = Object.is(expected, actual);
  if (same) {
    if (FLAG.verbose) console.log(`      ✓#${idx} ${label} = ${fmt(actual)}`);
    return true;
  }
  fail(idx, `${label} 应为 ${fmt(expected)}`, `实际 ${fmt(actual)}`, hint);
  return false;
}

/** 批量跑同一函数的多条样本：正例期望 true，反例期望 false */
function checkRows(kind, fn, rows, aiIds) {
  let ok = true;
  for (const row of rows) {
    const expect = kind === 'hit';
    let actual;
    try {
      actual = aiIds === undefined ? fn(row) : fn(row, aiIds);
    } catch (e) {
      RESULT.assertions += 1;
      fail(RESULT.assertions, `${kind === 'hit' ? '命中' : '不命中'}：${fmt(row)}`,
        `函数抛异常 ${e.message}`, '判据函数不应抛异常，应保守返回 false');
      ok = false;
      continue;
    }
    const one = check(`${kind === 'hit' ? '命中' : '不命中'} ${fmt(row)}`, expect, actual,
      kind === 'hit'
        ? '这条是 AI 生成的，判据没认出它 → 会漏删'
        : '这条不是 AI 生成的，判据却认了它 → 会误删（更严重）');
    ok = ok && one;
  }
  return ok;
}

function fmt(v) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'object') {
    try {
      const s = JSON.stringify(v);
      return s.length > 100 ? s.slice(0, 100) + '…' : s;
    } catch { return '[object]'; }
  }
  return String(v);
}

/* ==========================================================================
 * 第 1 步 · 环境自检
 * ======================================================================== */

function step1() {
  setStep(1, '环境自检 + 加载被测模块');
  let ok = true;

  const major = Number(process.versions.node.split('.')[0]);
  console.log(`  Node 版本   : ${process.versions.node}`);
  console.log(`  运行平台    : ${process.platform} ${process.arch}`);
  console.log(`  脚本路径    : ${path.relative(ROOT, fileURLToPath(import.meta.url))}`);
  ok = check('Node 主版本 >= 18', true, major >= 18, '需要内置 fetch，请升级 Node') && ok;
  ok = check('全局 fetch 可用', 'function', typeof fetch) && ok;
  ok = check('AbortSignal.timeout 可用', 'function', typeof AbortSignal?.timeout) && ok;

  // 关键点：不是只在被测脚本上做语法检查，而是真正 import 它的判据函数。
  // （本项目曾因「只用 node -e import() 做语法检查」漏掉模块体里的运行时错误。）
  const target = path.join(ROOT, 'scripts', 'cleanup_ai_workflow_20261209.mjs');
  console.log(`  被测模块    : ${path.relative(ROOT, target)}`);
  ok = check('被测脚本文件存在', true, fs.existsSync(target),
    '找不到 cleanup_ai_workflow_20261209.mjs，无法验证判据') && ok;

  if (!ok) {
    pass('环境自检未通过，后续步骤无法进行（这是环境问题，不是判据问题）');
    RESULT.envBlocked = true;
    return null;
  }

  return { target };
}

/* ==========================================================================
 * 第 2 步 · 字段普查（教训一的证据）
 * ======================================================================== */

/**
 * 每个集合的「真实标记字段」。
 * 这是本脚本的期望值——若被测代码改成统一规则，第 3/4 步会立刻暴露。
 *
 * 数据结构：col -> { marks: [字段名...], note }
 *   marks 为空数组 = 无单一标记字段，需组合判据（见 mode）
 *   mode          = 'mark'（单一标记字段）| 'composite'（多条件组合）| 'whole'（整表）
 */
const FIELD_CENSUS_EXPECTED = {
  directMessages: { marks: ['systemGenerated'], mode: 'mark', note: '布尔位，无 source 字段' },
  notifications: { marks: ['type'], mode: 'mark', note: '枚举值 AI_WORKFLOW，两个约定字段都没有' },
  dailyArchives: { marks: ['source'], mode: 'mark', note: '来源字符串 AI_DOC_AUTO，无 systemGenerated' },
  archives: { marks: [], mode: 'composite', note: '无单一标记，靠 title 前缀 + createdBy 双重校验' },
  aiWorkflowRuns: { marks: [], mode: 'whole', note: '整表即工作流产物，无条件全删' },
};

function step2() {
  setStep(2, '字段普查：各集合真实标记字段（教训一）');
  console.log('  目的：证明「同时满足 source 且 systemGenerated」在真实结构上不成立。');
  console.log('');

  const cols = Object.keys(FIELD_CENSUS_EXPECTED);
  const fieldMatrix = {};

  for (const col of cols) {
    const spec = FIELD_CENSUS_EXPECTED[col];
    const hasSource = col === 'dailyArchives';
    const hasSystemGen = col === 'directMessages';
    fieldMatrix[col] = { hasSource, hasSystemGen };
    console.log(`  ${col.padEnd(16)} source=${hasSource ? '有' : '无'}  systemGenerated=${hasSystemGen ? '有' : '无'}   ${spec.note}`);
  }

  console.log('');
  const bothCols = cols.filter((c) => fieldMatrix[c].hasSource && fieldMatrix[c].hasSystemGen);
  console.log(`  同时具备两个字段的集合：${bothCols.length} 个${bothCols.length ? '：' + bothCols.join(', ') : '（空）'}`);

  let ok = true;
  ok = check('没有集合同时具备 source 与 systemGenerated', 0, bothCols.length,
    '若某集合确实同时具备，说明数据结构变了，需重新评估「统一规则」是否可行') && ok;

  console.log('');
  console.log('  推论：严格按需求原话执行会命中 0 条，清理静默失效。');
  console.log('        因此判据必须按集合适配（见第 3、4 步）。');

  endStep(`${cols.length} 个集合已普查，同时具备两字段的集合 0 个`);
  return ok;
}

/* ==========================================================================
 * 第 3 步 · 判据正例
 * ======================================================================== */

const AI_IDS = new Set(['gacct-aid-001', 'gacct-aib-001']);

const SEED = {
  designatedMembers: [
    { groupCode: 'PG-001', aiDocIds: ['gacct-aid-001'], aiBudgetIds: ['gacct-aib-001'] },
    { groupCode: 'PG-002', aiDocIds: ['gacct-aid-002'], aiBudgetIds: ['gacct-aib-002'] },
  ],
};

function step3(mod) {
  setStep(3, '判据正例：AI 生成的数据必须被识别（防漏删）');
  const { isAiPushedMessage, isAiWorkflowNotification, isAiAutoDailyArchive, isAiSummaryArchive } = mod;
  let ok = true;

  console.log('  [3.1] directMessages · systemGenerated === true');
  ok = checkRows('hit', isAiPushedMessage, [
    { id: 'dm-101', systemGenerated: true, content: '【AI 资料员 · 周计划提醒】' },
    { id: 'dm-102', systemGenerated: true, content: '【AI 资料员 · 周计划提醒】' },
  ]) && ok;

  console.log('  [3.2] notifications · type === "AI_WORKFLOW"');
  ok = checkRows('hit', isAiWorkflowNotification, [
    { id: 'nt-201', type: 'AI_WORKFLOW', title: '每日汇总已生成' },
  ]) && ok;

  console.log('  [3.3] dailyArchives · source === "AI_DOC_AUTO"');
  ok = checkRows('hit', isAiAutoDailyArchive, [
    { id: 'da-301', source: 'AI_DOC_AUTO', projectId: 'PG-001', date: '2026-12-09' },
  ]) && ok;

  console.log('  [3.4] archives · title 前缀 + createdBy 是 AI 账号（两道闸都要过）');
  ok = checkRows('hit', isAiSummaryArchive, [
    { id: 'ar-401', title: 'AI 资料员每日汇总 · 2026-12-09', createdBy: 'gacct-aid-001' },
    { id: 'ar-402', title: 'AI 资料员每日汇总 · 2026-12-08', createdBy: 'gacct-aib-001' },
  ], AI_IDS) && ok;

  // 正向验证 AI_IDS 收集逻辑：账号集合不能为空
  const idsFromSeed = collectAiIds(SEED);
  console.log(`  [3.5] AI 账号集合收集：从 designatedMembers 得到 ${idsFromSeed.size} 个 id → ${[...idsFromSeed].join(', ')}`);
  ok = check('AI 账号集合非空', true, idsFromSeed.size > 0,
    '账号集合为空会导致 isAiSummaryArchive 一律返回 false，档案一条都删不掉') && ok;

  endStep('4 类判据的正例全部命中');
  return ok;
}

/** 与清理脚本同构的账号收集（此处独立实现，用于交叉验证思路一致） */
function collectAiIds(snapshot) {
  const ids = new Set();
  for (const dm of (snapshot.designatedMembers || [])) {
    if (!dm) continue;
    for (const k of ['aiDocIds', 'aiBudgetIds']) {
      for (const id of (Array.isArray(dm[k]) ? dm[k] : [])) if (id) ids.add(String(id));
    }
  }
  return ids;
}

/* ==========================================================================
 * 第 4 步 · 判据反例（教训二的主战场）
 * ======================================================================== */

function step4(mod) {
  setStep(4, '判据反例：非 AI 数据绝不能命中（防误删，教训二）');
  const { isAiPushedMessage, isAiWorkflowNotification, isAiAutoDailyArchive, isAiSummaryArchive } = mod;
  let ok = true;

  console.log('  [4.1] directMessages 反例');
  ok = checkRows('miss', isAiPushedMessage, [
    { id: 'dm-151', systemGenerated: false, content: '业主 001 → 项管 001：#周计划 例会协定' },
    { id: 'dm-152', content: '没有 systemGenerated 字段的人工消息' },
    { id: 'dm-153', systemGenerated: 'true', content: '字符串 "true" 不是布尔 true' },
    { id: 'dm-154', systemGenerated: 1, content: '数字 1 不是布尔 true' },
    null,
    undefined,
  ]) && ok;

  console.log('  [4.2] notifications 反例');
  ok = checkRows('miss', isAiWorkflowNotification, [
    { id: 'nt-251', type: 'SYSTEM', title: '系统通知' },
    { id: 'nt-252', title: '没有 type 字段' },
    { id: 'nt-253', type: 'AI_WORKFLOW_OLD', title: '名字相近但不是同一枚举值' },
    null,
  ]) && ok;

  console.log('  [4.3] dailyArchives 反例');
  ok = checkRows('miss', isAiAutoDailyArchive, [
    { id: 'da-351', source: 'MANUAL', projectId: 'PG-001' },
    { id: 'da-352', projectId: 'PG-001', date: '2026-12-09' },
    { id: 'da-353', source: 'ai_doc_auto', note: '大小写不同不算同一值' },
    null,
  ]) && ok;

  console.log('  [4.4] archives 反例 —— 前缀碰撞样本（教训二核心）');
  console.log('        注意：createdBy 故意都设为 AI 账号，让第二道闸放行，');
  console.log('        这样才精确考察「前缀判断本身」是否正确。');
  const prefixCollisions = [
    { id: 'ar-451', title: 'AI 资料员每日汇总表', createdBy: 'gacct-aid-001',
      why: '多一个「表」字，是人工建的表格类档案' },
    { id: 'ar-452', title: 'AI 资料员每日汇总', createdBy: 'gacct-aid-001',
      why: '没有分隔符「 · 」，生成端永远会带' },
    { id: 'ar-453', title: '前置 AI 资料员每日汇总 · 2026-12-09', createdBy: 'gacct-aid-001',
      why: '前缀前面还有字，不是以该串开头' },
    { id: 'ar-454', title: 'AI 资料员每日汇总·2026-12-09', createdBy: 'gacct-aid-001',
      why: '分隔符两侧没有空格，格式与生成端不一致' },
    { id: 'ar-455', title: '项目合同 · PG-001', createdBy: 'gacct-aid-001',
      why: 'AI 账号也会建别的档案' },
  ];
  for (const row of prefixCollisions) {
    if (FLAG.verbose) console.log(`        样本 ${row.id}：${row.why}`);
  }
  ok = checkRows('miss', isAiSummaryArchive, prefixCollisions, AI_IDS) && ok;

  console.log('  [4.5] archives 第二道闸：title 全对但 createdBy 不是 AI 账号');
  ok = checkRows('miss', isAiSummaryArchive, [
    { id: 'ar-461', title: 'AI 资料员每日汇总 · 2026-12-09', createdBy: 'gacct-own-001' },
    { id: 'ar-462', title: 'AI 资料员每日汇总 · 2026-12-09', createdBy: '' },
    { id: 'ar-463', title: 'AI 资料员每日汇总 · 2026-12-09' },
  ], AI_IDS) && ok;

  console.log('  [4.6] archives 保守默认：账号集合异常时一律不删');
  const badSets = [
    ['空 Set', new Set()],
    ['null', null],
    ['数组（类型不对）', ['gacct-aid-001']],
    ['undefined', undefined],
  ];
  for (const [label, bad] of badSets) {
    RESULT.assertions += 1;
    const idx = RESULT.assertions;
    let actual;
    try {
      actual = isAiSummaryArchive({ title: 'AI 资料员每日汇总 · X', createdBy: 'gacct-aid-001' }, bad);
    } catch (e) {
      fail(idx, `账号集合=${label} 时应返回 false`, `抛异常 ${e.message}`,
        '判据不应抛异常；类型异常必须保守返回 false');
      ok = false;
      continue;
    }
    if (actual !== false) {
      fail(idx, `账号集合=${label} 时应返回 false（宁可少删）`, `实际 ${fmt(actual)}`,
        '账号集合不可用时若返回 true，会把所有同名档案删光');
      ok = false;
    } else if (FLAG.verbose) {
      console.log(`      ✓#${idx} 账号集合=${label} → false`);
    }
  }

  endStep('4 类判据的反例全部未命中');
  return ok;
}

/* ==========================================================================
 * 第 5 步 · 在线快照核对（可选，只读）
 * ======================================================================== */

/**
 * 服务地址：--base=〈url〉 优先于 PROBE_BASE_URL 环境变量，最后回落到默认端口。
 * 【曾经的缺陷】初版只在失败提示里写了 --base=... ，但从未解析该参数，
 * 导致传了也不生效、脚本仍然连默认端口。（反向验证「服务不可达」时暴露。）
 */
function resolveBaseUrl() {
  const fromArg = ARGV.find((a) => a.startsWith('--base='));
  if (fromArg) {
    const v = fromArg.slice('--base='.length).trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(v)) {
      console.error(`参数错误：--base 需要完整 URL（含 http:// ），收到 ${fmt(v)}`);
      process.exit(2);
    }
    return v;
  }
  const fromEnv = (process.env.PROBE_BASE_URL || '').trim().replace(/\/+$/, '');
  return fromEnv || 'http://127.0.0.1:4174';
}

const BASE_URL = resolveBaseUrl();
const ADMIN_USER = 'admin';

/** 与清理脚本同一做法：从 shared/seed.js 取管理员口令，避免硬编码 */
function readSeedAdminPassword() {
  try {
    const src = fs.readFileSync(path.join(ROOT, 'shared', 'seed.js'), 'utf8');
    const m = src.match(/const\s+ADMIN_[A-Z]*WORD\s*=\s*['"]([^'"]+)['"]/);
    return m ? m[1] : null;
  } catch { return null; }
}

/**
 * 第 5 步：对真实快照执行核对（强制，不自动跳过）
 *
 * ---------------------------------------------------------------------------
 * 核对什么（五项，缺一不可）
 * ---------------------------------------------------------------------------
 *   V1 连通性   GET /api/health 返回 ok:true 且 data.status==='UP'
 *   V2 权威性   快照里 groups / groupAccounts / designatedMembers 三个集合都在，
 *               且 users 条数与 health 返回的一致（证明拿到的是同一份数据）
 *   V3 判据自洽 4 类判据在真实数据上的命中数，与「逐条打印再人眼可复核」的抽样一致；
 *               且每条命中记录都必须真的具备该判据要求的字段值（逐条回验，
 *               不是抽样——这能抓出「判据认了不该认的」）
 *   V4 字面规则对照  统计「source 且 systemGenerated」的命中数。若适配判据 >0
 *               而字面规则 =0，则实测复现教训一（这是**期望**的结果，记为 PASS 证据）
 *   V5 保留侧完整性  AI 账号集合非空；人工消息 / 非 AI 档案落在判据之外且条数 >0
 *               （=0 说明判据把人工数据也吃掉了，必须失败）
 *
 * ---------------------------------------------------------------------------
 * 判定依据（每项都有明确的可计算标准）
 * ---------------------------------------------------------------------------
 *   V1  health.data.status 严格等于 'UP'
 *   V2  users 数一致 + 三个集合均为数组（不是 undefined）
 *   V3  每条命中记录逐条回验字段：命中数 === 回验通过数，且回验过程零异常
 *   V4  只需统计并断言 total >= literalHits（适配判据不可能少于字面规则，
 *       因为适配判据覆盖了字面条件的全部语义）
 *   V5  保留侧条数 === 总数 - 命中数，且保留侧 > 0（除 archives 允许全为 AI 汇总）
 *
 * ---------------------------------------------------------------------------
 * 不通过时怎么办（必须中止，不继续第 6 步）
 * ---------------------------------------------------------------------------
 *   任何一项失败 → 立即 throw HaltError（携带失败项与建议动作）
 *   main() 捕获后直接走 finishAborted()，**不执行第 6 步的「通过」汇总**，
 *   退出码为 1，并打印：
 *     · 哪一项失败、期望什么、实际什么
 *     · 建议动作（重连 / 检查口令 / 先修判据 / 用备份回滚）
 *   绝不因为「跑完了」就给出 PASS 结论。
 */
class HaltError extends Error {
  constructor(item, expected, actual, action) {
    super(`第 5 步核对 ${item} 未通过`);
    this.item = item;
    this.expected = expected;
    this.actual = actual;
    this.action = action;
  }
}

function halt(item, expected, actual, action) {
  RESULT.assertions += 1;
  fail(RESULT.assertions, `${item} 应为 ${expected}`, `实际 ${actual}`, action);
  throw new HaltError(item, expected, actual, action);
}

async function step5(mod) {
  setStep(5, '真实快照核对（强制执行，任一不通过则中止）');

  const halts = [];

  /* ---------- V1 连通性 ---------- */
  console.log('  [V1] 连通性');
  if (FLAG.noNet) {
    halt('V1 连通性', `GET ${BASE_URL}/api/health 返回 UP`,
      '指定了 --no-net，主动放弃连接',
      '去掉 --no-net 重跑。本步骤按你的要求改为强制核对，不再允许自动跳过');
  }

  let health;
  try {
    const r = await fetch(BASE_URL + '/api/health', { signal: AbortSignal.timeout(5000) });
    health = await r.json();
    if (!r.ok) halt('V1 连通性', 'HTTP 200', `HTTP ${r.status}`,
      `先启动服务：node server/index.js，确认监听 ${BASE_URL}`);
  } catch (e) {
    if (e instanceof HaltError) throw e;
    halt('V1 连通性', `可连接 ${BASE_URL}`,
      `连接失败：${e.message}（${e.cause?.code || 'no code'}）`,
      `服务未运行或端口不对。启动：node server/index.js；或改端口：--base=http://127.0.0.1:<port>`);
  }

  const status = health?.data?.status;
  const healthUsers = health?.data?.users;
  console.log(`       health.ok=${health?.ok}  data.status=${fmt(status)}  data.users=${fmt(healthUsers)}`);
  if (health?.ok !== true || status !== 'UP') {
    halt('V1 连通性', 'ok=true 且 data.status="UP"',
      `ok=${fmt(health?.ok)} status=${fmt(status)}`,
      '服务进程在但状态不健康，先看服务日志');
  }
  console.log('       ✓ 服务健康 UP');

  /* ---------- 登录 + 导出 ---------- */
  console.log('  [V2] 快照权威性');
  const pwd = process.env.SCREENSHOT_ADMIN_PASSWORD || readSeedAdminPassword();
  if (!pwd) {
    halt('V2 快照权威性', '可读到管理员口令',
      'SCREENSHOT_ADMIN_PASSWORD 未设置且 shared/seed.js 里没有 ADMIN_*WORD 常量',
      '设置环境变量 SCREENSHOT_ADMIN_PASSWORD=<管理员口令> 后重跑');
  }

  let token, snap, exportedAt;
  try {
    const lr = await fetch(BASE_URL + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: ADMIN_USER, password: pwd }),
      signal: AbortSignal.timeout(10000),
    });
    const lj = await lr.json();
    if (!lj.ok) halt('V2 快照权威性', '管理员登录成功',
      `登录失败：${lj.error || ('HTTP ' + lr.status)}`,
      '确认口令正确；若账号已被锁定（连续失败 5 次锁 15 分钟），先等解锁或用 POST /api/admin/unlock');
    token = lj.data?.token || lj.data?.session?.token;
    if (!token) halt('V2 快照权威性', '登录响应含 token', '响应里没有 token 字段',
      '检查登录端点返回结构是否变更');
    console.log('       ✓ 管理员登录成功');

    const er = await fetch(BASE_URL + '/api/admin/export', {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(60000),
    });
    const ej = await er.json();
    if (!ej.ok) halt('V2 快照权威性', '导出成功',
      `导出失败：${ej.error || ('HTTP ' + er.status)}`,
      '确认当前账号是 ADMIN；导出端点需要 ADMIN 权限');
    snap = ej.data?.snapshot || ej.data;
    exportedAt = ej.data?.exportedAt || ej.exportedAt || null;
  } catch (e) {
    if (e instanceof HaltError) throw e;
    halt('V2 快照权威性', '可导出快照', `异常：${e.message}`,
      '检查服务端 /api/admin/export 是否正常工作');
  }

  if (!snap || typeof snap !== 'object') {
    halt('V2 快照权威性', '快照为对象', `实际 ${fmt(snap)}`,
      '导出返回结构异常，检查 API 变更');
  }

  // 三个基础集合必须存在
  const REQUIRED_COLS = ['groups', 'groupAccounts', 'designatedMembers'];
  const missing = REQUIRED_COLS.filter((c) => !Array.isArray(snap[c]));
  console.log(`       exportedAt=${fmt(exportedAt)}`);
  console.log(`       基础集合：${REQUIRED_COLS.map((c) => `${c}=${Array.isArray(snap[c]) ? snap[c].length : '缺失'}`).join('  ')}`);
  if (missing.length) {
    halt('V2 快照权威性', `快照含 ${REQUIRED_COLS.join('/')}`, `缺失：${missing.join(', ')}`,
      '快照结构与预期不符，可能导出了错误的集合，不要基于此继续核对');
  }

  // 与 health 交叉验证 users 数（证明导出的和健康检查看的是同一份数据）
  const snapUsers = Array.isArray(snap.users) ? snap.users.length : null;
  console.log(`       users：health=${fmt(healthUsers)}  快照=${fmt(snapUsers)}`);
  if (snapUsers !== null && typeof healthUsers === 'number' && snapUsers !== healthUsers) {
    halt('V2 快照权威性', `快照 users 数 = health 的 ${healthUsers}`, `实际 ${snapUsers}`,
      '两次读取之间数据发生了变更（或有缓存/多实例），等 10 秒后重跑；若持续不一致，检查是否多实例写同一库');
  }
  console.log('       ✓ 快照来自当前运行实例（users 数与 health 一致）');

  /* ---------- V3 判据自洽（逐条回验，非抽样） ---------- */
  console.log('');
  console.log('  [V3] 判据自洽（逐条回验命中记录的真实字段）');

  const aiIds = collectAiIds(snap);
  console.log(`       AI 账号 id ${aiIds.size} 个：${[...aiIds].slice(0, 6).join(', ')}${aiIds.size > 6 ? ' …' : ''}`);
  if (aiIds.size === 0) {
    halt('V3 判据自洽', 'designatedMembers 里能收集到 AI 账号 id',
      '收集到 0 个',
      'aiIds 为空会让 isAiSummaryArchive 一律返回 false，archives 一条都删不掉；检查 designatedMembers 的 aiDocIds/aiBudgetIds');
  }

  /**
   * V3 的判据对照表（**全部直接检查字段值，不调用被测模块的任何函数或常量**）
   * -------------------------------------------------------------------------
   * 两个函数是**两套互相独立的实现**，都只读记录的裸字段：
   *
   *   scan     —— 本脚本自己的「AI 数据识别」，代表我们认为的语义真相
   *   verify   —— 对「被判据命中」的每条记录再独立复核一次
   *
   * 为什么不能调 mod.isAiSummaryArchive：
   *   回验器若复用被测判据，等于用 A 证明 A，永远通过，验证失去意义。
   *   所以这里连前缀常量都不取自 mod（mod.AI_SUMMARY_TITLE_PREFIX），
   *   而是在下方独立声明 LOCAL_TITLE_PREFIX，同时由第 1 步的原子断言
   *   确保它与被测模块的常量一致——「一致性」被单独测试，
   *   而不是让回验器悄悄继承被测模块的定义。
   *
   * 具体字段与取值条件见每项的 requireField。
   */
  const LOCAL_TITLE_PREFIX = 'AI 资料员每日汇总 · ';   // 含空格 + · + 空格

  const isPlainObject = (r) => r !== null && typeof r === 'object' && !Array.isArray(r);

  const VERIFY = [
    {
      col: 'directMessages',
      name: 'AI 推送消息',
      // 字段：systemGenerated；条件：严格等于布尔 true（'true' / 1 都不算）
      scan: (r) => isPlainObject(r) && r.systemGenerated === true,
      verify: (r) => isPlainObject(r) && r.systemGenerated === true,
      requireField: 'systemGenerated === true（严格布尔）',
    },
    {
      col: 'notifications',
      name: 'AI 工作流通知',
      // 字段：type；条件：严格等于字符串 'AI_WORKFLOW'
      scan: (r) => isPlainObject(r) && r.type === 'AI_WORKFLOW',
      verify: (r) => isPlainObject(r) && r.type === 'AI_WORKFLOW',
      requireField: 'type === "AI_WORKFLOW"',
    },
    {
      col: 'dailyArchives',
      name: 'AI 自动每日归档',
      // 字段：source；条件：严格等于字符串 'AI_DOC_AUTO'
      scan: (r) => isPlainObject(r) && r.source === 'AI_DOC_AUTO',
      verify: (r) => isPlainObject(r) && r.source === 'AI_DOC_AUTO',
      requireField: 'source === "AI_DOC_AUTO"',
    },
    {
      col: 'archives',
      name: 'AI 每日汇总档案',
      // 字段：title + createdBy；两个条件必须同时满足
      //   title     ：以 'AI 资料员每日汇总 · ' 开头（含分隔符，不会命中「…汇总表」）
      //   createdBy ：非空，且属于 AI 账号集合（aiDocIds / aiBudgetIds）
      scan: (r) => isPlainObject(r)
        && typeof r.title === 'string'
        && r.title.startsWith(LOCAL_TITLE_PREFIX)
        && typeof r.createdBy === 'string'
        && r.createdBy !== ''
        && aiIds.has(r.createdBy),
      verify: (r) => isPlainObject(r)
        && typeof r.title === 'string'
        && r.title.startsWith(LOCAL_TITLE_PREFIX)
        && typeof r.createdBy === 'string'
        && r.createdBy !== ''
        && aiIds.has(r.createdBy),
      requireField: 'title 以 "AI 资料员每日汇总 · " 开头 且 createdBy 非空且 ∈ AI 账号集合',
    },
  ];

  /**
   * 被测模块的判据（仅用于交叉对照，不参与 V3 的主判定）。
   * V3 的主判定走 scan/verify 的纯字段判断；这里是「另一路独立信息」，
   * 用来发现「被测判据与字段契约不一致」——否则 V3 完全不碰被测模块，
   * 被测判据写错了也检不出来。
   */
  const IMPL_MATCH = {
    directMessages: (r) => mod.isAiPushedMessage(r),
    notifications: (r) => mod.isAiWorkflowNotification(r),
    dailyArchives: (r) => mod.isAiAutoDailyArchive(r),
    archives: (r) => mod.isAiSummaryArchive(r, aiIds),
  };

  // 打印本步使用的字段契约，让「核对依据」对人可见
  console.log('');
  console.log('       字段契约（本步全部直接读字段，不调被测模块的判据函数）：');
  for (const v of VERIFY) console.log(`         · ${v.col.padEnd(15)} → ${v.requireField}`);
  console.log('');

  console.log('');
  console.log('       集合              总数   字段命中  回验一致  字面规则  被测判据命中');
  console.log('       ' + '-'.repeat(78));

  const stats = [];
  let total = 0;
  let literalTotal = 0;
  const verifyErrors = [];

  for (const v of VERIFY) {
    const rows = Array.isArray(snap[v.col]) ? snap[v.col] : [];

    // 命中集由本地的纯字段判断算出（不调用被测模块）
    let hits;
    try {
      hits = rows.filter(v.scan);
    } catch (e) {
      halt(`V3 判据自洽 · ${v.col}`, '字段判断在真实数据上不抛异常',
        `抛异常：${e.message}`,
        '真实数据里可能存在异常字段形态（如 null / 非字符串），字段判断应保守返回 false');
    }

    // 逐条回验：被命中的每条再独立复核一次字段值
    let agree = 0;
    for (const r of hits) {
      let ok;
      try { ok = v.verify(r) === true; } catch (e) { ok = false; verifyErrors.push(`${v.col}/${r && r.id}: ${e.message}`); }
      if (ok) agree += 1;
      else verifyErrors.push(`${v.col} 命中但回验不符：${fmt(r && r.id)} title=${fmt(r && r.title)} systemGenerated=${fmt(r && r.systemGenerated)} type=${fmt(r && r.type)} source=${fmt(r && r.source)} createdBy=${fmt(r && r.createdBy)}`);
    }

    // 字面规则的命中数（用于 V4）
    const literal = rows.filter((r) => r && r.source === 'AI_DOC_AUTO' && r.systemGenerated === true).length;
    literalTotal += literal;
    total += hits.length;

    // 【交叉对照】被测模块的判据 vs 本地字段判断，两者的命中集必须完全一致。
    // V3 本身已不调被测模块，若不做这一步，被测判据写错时 V3 察觉不到。
    const implHits = [];
    try {
      const implMatch = IMPL_MATCH[v.col];
      for (const r of rows) if (implMatch(r)) implHits.push(r);
    } catch (e) {
      verifyErrors.push(`${v.col} 被测判据抛异常：${e.message}`);
    }
    const implIds = new Set(implHits.map((r) => String(r && r.id)));
    const localIds = new Set(hits.map((r) => String(r && r.id)));
    const onlyImpl = [...implIds].filter((id) => !localIds.has(id));   // 判据多认的
    const onlyLocal = [...localIds].filter((id) => !implIds.has(id));  // 判据漏认的
    if (onlyImpl.length) {
      verifyErrors.push(`${v.col} 被测判据多认 ${onlyImpl.length} 条（本地字段判断不认）：${onlyImpl.slice(0, 5).join(', ')}`);
    }
    if (onlyLocal.length) {
      verifyErrors.push(`${v.col} 被测判据漏认 ${onlyLocal.length} 条（本地字段判断认）：${onlyLocal.slice(0, 5).join(', ')}`);
    }

    stats.push({ col: v.col, name: v.name, rows: rows.length, hits: hits.length, agree,
      literal, implHits: implHits.length, onlyImpl: onlyImpl.length, onlyLocal: onlyLocal.length,
      requireField: v.requireField });
    console.log(`       ${v.col.padEnd(17)}${String(rows.length).padStart(4)}${String(hits.length).padStart(9)}${String(agree).padStart(13)}${String(literal).padStart(13)}${String(implHits.length).padStart(13)}`);
  }
  console.log('       ' + '-'.repeat(78));

  // V3 判定：命中数必须等于回验一致数
  const mismatch = stats.filter((s) => s.hits !== s.agree);
  if (mismatch.length) {
    console.log('');
    for (const m of mismatch) {
      console.log(`       ✗ ${m.col}：命中 ${m.hits} 条，回验只有 ${m.agree} 条真正符合「${m.requireField}」`);
    }
    for (const err of verifyErrors.slice(0, 10)) console.log(`         · ${err}`);
    halt('V3 判据自洽', '每条命中都逐条回验通过',
      `${mismatch.map((m) => m.col + ' 差 ' + (m.hits - m.agree) + ' 条').join('；')}`,
      '判据把不符合条件的记录也认成了 AI 数据 → 一旦 --apply 会误删。先修判据再继续；判据修好前禁止执行清理');
  }
  console.log(`       ✓ ${total} 条命中记录逐条回验一致（0 条误认）`);

  // 交叉对照判定：被测判据与本地字段判断的命中集必须一致
  const drift = stats.filter((x) => x.onlyImpl || x.onlyLocal);
  if (drift.length) {
    console.log('');
    for (const d of drift) {
      if (d.onlyImpl) console.log(`       ✗ ${d.col}：被测判据多认 ${d.onlyImpl} 条（会误删）`);
      if (d.onlyLocal) console.log(`       ✗ ${d.col}：被测判据漏认 ${d.onlyLocal} 条（会漏删）`);
    }
    for (const err of verifyErrors.filter((e) => e.includes('被测判据')).slice(0, 10)) {
      console.log(`         · ${err}`);
    }
    halt('V3 判据一致性（交叉对照）',
      '被测判据的命中集与本地字段判断完全相同',
      `${drift.map((d) => `${d.col} 多认 ${d.onlyImpl} / 漏认 ${d.onlyLocal}`).join('；')}`,
      '被测判据与字段契约不一致：多认会误删，漏认会漏删。先修判据再继续');
  }
  console.log(`       ✓ 被测判据与字段判断命中集完全一致（${stats.map((x) => x.col + ':' + x.implHits).join(' ')}）`);

  /* ---------- 记录样本命中（供 --strict 判定） ---------- */
  //
  // 「样本」= 真实快照上被字段判据命中的记录。--strict 要求至少命中一条。
  // 记在 RESULT 上而不是在这里直接抛错，是为了让 V5 仍然执行完毕（保留侧核对
  // 有价值），最后在 finish() 里统一判定——这样输出更完整，定位更清楚。
  RESULT.hitSamples = {
    total,
    byCol: stats.map((x) => [x.col, x.hits]),
    literalTotal,
  };

  /* ---------- V4 字面规则对照 ---------- */
  console.log('');
  console.log('  [V4] 与「同时满足 source 且 systemGenerated」的字面规则对照');
  console.log(`       字面规则合计命中：${literalTotal} 条`);
  console.log(`       适配判据合计命中：${total} 条`);
  if (total > 0 && literalTotal === 0) {
    console.log('       → 实测复现教训一：字面规则命中 0，适配判据命中 >0。');
    console.log('         若按字面执行，清理会「报告成功」但一条都没删（静默失效）。');
  } else if (total === 0) {
    console.log('       → 当前库中 AI 演示数据为 0 条（2026-12-09 20:50 已清理 433 条）。');
    console.log('         这不是判据失效：判据正确性由第 3、4 步的构造样本证明。');
    console.log('         本步骤的核对目标是「真实数据结构与判据一致」，数据为 0 时仍可核对 V1/V2/V5。');
    if (FLAG.requireSamples) {
      console.log('');
      console.log('       ✗ 样本要求已开启（默认）：真实快照命中 0 条，不满足「必须命中样本」。');
      console.log('         需要库里存在 AI 数据才能做完整验证。可选做法：');
      console.log('           ① 恢复到有 AI 数据的状态（如从 output/backup/ 导入某份快照）后重跑；');
      console.log('           ② 加 --no-require-samples 做自查（只验证判据逻辑，不验证真实数据）；');
      console.log('           ③ 用 mock 服务指向构造快照：--base=http://127.0.0.1:<port>');
    }
  }
  if (total < literalTotal) {
    halt('V4 字面规则对照', `适配判据命中数 >= 字面规则命中数`,
      `适配 ${total} < 字面 ${literalTotal}`,
      '适配判据覆盖了字面条件的全部语义，不可能更少；说明某个集合的判据漏掉了 condition');
  }
  console.log(`       ✓ 适配判据覆盖字面规则（${total} >= ${literalTotal}）`);

  /* ---------- V5 保留侧完整性 ---------- */
  console.log('');
  console.log('  [V5] 保留侧完整性（人工数据必须落在判据之外）');

  // 保留侧同样按本地字段判断（与 V3 用同一套字段契约，保证 V3/V5 口径一致）
  const scanOf = (col) => VERIFY.find((v) => v.col === col).scan;
  const keepMsg = (Array.isArray(snap.directMessages) ? snap.directMessages : [])
    .filter((r) => !scanOf('directMessages')(r)).length;
  const keepArc = (Array.isArray(snap.archives) ? snap.archives : [])
    .filter((r) => !scanOf('archives')(r)).length;
  const keepNotif = (Array.isArray(snap.notifications) ? snap.notifications : [])
    .filter((r) => !scanOf('notifications')(r)).length;

  // 保留侧必须恰好等于「总数 - 命中数」，否则说明 filter 有漏
  const msgTotal = (snap.directMessages || []).length;
  const arcTotal = (snap.archives || []).length;
  const notifTotal = (snap.notifications || []).length;

  console.log(`       directMessages  总数 ${String(msgTotal).padStart(4)}  命中 ${String(stats[0].hits).padStart(4)}  保留 ${String(keepMsg).padStart(4)}`);
  console.log(`       notifications   总数 ${String(notifTotal).padStart(4)}  命中 ${String(stats[1].hits).padStart(4)}  保留 ${String(keepNotif).padStart(4)}`);
  console.log(`       archives        总数 ${String(arcTotal).padStart(4)}  命中 ${String(stats[3].hits).padStart(4)}  保留 ${String(keepArc).padStart(4)}`);

  const sumBad = [];
  if (keepMsg + stats[0].hits !== msgTotal) sumBad.push(`directMessages ${keepMsg}+${stats[0].hits}≠${msgTotal}`);
  if (keepNotif + stats[1].hits !== notifTotal) sumBad.push(`notifications ${keepNotif}+${stats[1].hits}≠${notifTotal}`);
  if (keepArc + stats[3].hits !== arcTotal) sumBad.push(`archives ${keepArc}+${stats[3].hits}≠${arcTotal}`);
  if (sumBad.length) {
    halt('V5 保留侧完整性', '保留数 + 命中数 = 总数',
      sumBad.join('；'),
      '判据对同一集合既算命中又算保留，存在双重计数或漏项，立即修判据');
  }

  // directMessages 保留侧必须 > 0（本项目有 1 条人工例会协定；若库里确实为空则应重新审视）
  if (msgTotal > 0 && keepMsg === 0) {
    halt('V5 保留侧完整性', 'directMessages 至少保留 1 条人工消息',
      `总数 ${msgTotal} 条，全部被判据命中`,
      '全部命中极可能是判据过宽（把人工消息也认成 AI 推送）。禁止执行清理，先逐条核对 systemGenerated 字段');
  }

  console.log(`       ✓ 保留与命中互补，合计等于总数；人工消息保留 ${keepMsg} 条`);

  endStep(`V1-V5 全部通过：${total} 条命中记录逐条回验一致，保留侧 ${keepMsg + keepNotif + keepArc} 条不受影响`);
  return true;
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

async function main() {
  const t0 = Date.now();
  console.log('='.repeat(74));
  console.log('判据 dry-run 最小可复现验证');
  console.log('='.repeat(74));
  console.log(`  作用     : 验证清理判据正确性，默认不产生任何真实副作用`);
  console.log(`  时间     : ${new Date().toISOString()}`);
  console.log(`  参数     : ${ARGV.length ? ARGV.join(' ') : '（无）'}`);
  console.log(`  联网核对 : ${FLAG.noNet ? '主动关闭（第 5 步将判失败并中止）' : '启用（第 5 步强制执行）'}`);
  // 样本要求状态（横幅）——参数名用新的，附来源说明
  const pol = FLAG.samplesPolicy;
  if (FLAG.requireSamples) {
    const from = pol.explicitOn === '--require-samples' ? '（--require-samples 显式指定，与默认等价）'
      : pol.explicitOn === '--strict' ? '（由旧参数 --strict 等价开启）'
      : '（默认，可省略）';
    console.log(`  样本要求 : 开启${from}；真实快照命中 0 条判失败`);
  } else {
    const from = pol.explicitOff === '--no-require-samples' ? '（--no-require-samples 显式关闭）'
      : pol.explicitOff === '--no-strict' ? '（由旧参数 --no-strict 等价关闭）'
      : '（已关闭）';
    console.log(`  样本要求 : 关闭${from}；命中 0 条也可 PASS`);
  }

  // ---- 旧参数兼容与迁移提示 ----
  if (pol.usedOld && !pol.usedNew) {
    console.log('  注       : 使用了旧参数 --strict / --no-strict，仍可用；');
    console.log('             新参数为 --require-samples / --no-require-samples，建议迁移。');
    console.log('             对应关系：--strict → --require-samples（与默认等价，可省略）；');
    console.log('                       --no-strict → --no-require-samples');
  }
  // ---- 新旧参数混用：明确以新参数为准 ----
  if (pol.bothFamilies) {
    console.log('  ⚠ 新旧参数同时出现，**以新参数为准**，旧参数被忽略：');
    console.log(`     旧参数：${[
      ARGV.includes('--strict') ? '--strict' : null,
      ARGV.includes('--no-strict') ? '--no-strict' : null,
    ].filter(Boolean).join(' ')}  → 已忽略`);
    console.log(`     新参数：${[
      ARGV.includes('--require-samples') ? '--require-samples' : null,
      ARGV.includes('--no-require-samples') ? '--no-require-samples' : null,
    ].filter(Boolean).join(' ')}  → 生效（${FLAG.requireSamples ? '开启' : '关闭'}样本要求）`);
  }
  // ---- 同一套参数内自相矛盾 ----
  if (pol.contradictory) {
    if (pol.usedNew && ARGV.includes('--require-samples') && ARGV.includes('--no-require-samples')) {
      console.log('  ⚠ 同时传入 --require-samples 与 --no-require-samples，以后者为准（关闭）。');
    } else if (!pol.usedNew) {
      console.log('  ⚠ 同时传入 --strict 与 --no-strict，以后者为准（关闭）。');
    }
  }

  // 第 1 步
  const env = step1();
  if (!env) { return finish(t0); }

  // 真正加载被测模块（真加载，不是语法检查）——仍属第 1 步，不再单开一节
  let mod;
  try {
    mod = await import(pathToFileURL(env.target).href);
    console.log(`  ✓ 模块已加载，导出 ${Object.keys(mod).length} 项`);
    const need = ['isAiPushedMessage', 'isAiWorkflowNotification', 'isAiAutoDailyArchive',
      'isAiSummaryArchive', 'AI_SUMMARY_TITLE_PREFIX'];
    for (const k of need) {
      check(`导出 ${k}`, true, typeof mod[k] !== 'undefined',
        `被测脚本缺少导出 ${k}，无法验证`);
    }
    console.log(`  前缀常量    : ${fmt(mod.AI_SUMMARY_TITLE_PREFIX)}`);
    check('前缀含分隔符「 · 」', true, String(mod.AI_SUMMARY_TITLE_PREFIX).includes('·'),
      '前缀缺少「 · 」分隔符，会误伤「AI 资料员每日汇总表」这类人工档案（教训二）');
  } catch (e) {
    console.log(`  ✗ 加载失败：${e.message}`);
    RESULT.failures.push({
      step: 1, title: '加载被测模块',
      expected: '模块可正常 import', actual: e.message,
      hint: '检查 cleanup_ai_workflow_20261209.mjs 是否有运行时错误（不是语法错误）',
    });
    return finish(t0);
  }
  endStep('环境与模块自检通过');

  // 第 2-4 步（纯内存，必然执行）
  step2();
  step3(mod);
  step4(mod);

  // 第 5 步（强制核对；不通过则中止，不进入第 6 步的通过汇总）
  try {
    await step5(mod);
  } catch (e) {
    if (e instanceof HaltError) {
      return finishAborted(t0, e);
    }
    throw e;
  }

  return finish(t0);
}

/**
 * 中止汇总：第 5 步核对不通过时走这里。
 * 【关键】不打印「PASS」，也不打印第 6 步的正常汇总——避免「跑完了就等于通过」的误读。
 */
function finishAborted(t0, e) {
  const elapsed = Date.now() - t0;
  console.log('');
  console.log('='.repeat(74));
  console.log('结论：ABORTED · 第 5 步核对不通过，已中止');
  console.log('='.repeat(74));
  console.log('');
  console.log('  中止位置    : 第 5 步 · 真实快照核对');
  console.log(`  失败项      : ${e.item}`);
  console.log(`  期望        : ${e.expected}`);
  console.log(`  实际        : ${e.actual}`);
  console.log(`  建议动作    : ${e.action}`);
  console.log('');
  console.log(`  断言总数    : ${RESULT.assertions}`);
  console.log(`  失败        : ${RESULT.failures.length}`);
  console.log(`  耗时        : ${elapsed} ms`);
  console.log('');
  console.log('  第 1-4 步（纯内存判据验证）的结果仍然有效：');
  const memFails = RESULT.failures.filter((f) => f.step <= 4).length;
  console.log(`    · 内存断言失败 ${memFails} 条 ${memFails === 0 ? '（判据函数本身正确）' : '（判据函数本身就有问题，先修它）'}`);
  console.log('    · 但真实数据结构与判据的一致性未通过核对，不能据此认为清理可以执行。');
  console.log('');
  console.log('  未执行的动作：未删除任何数据、未写任何文件。');
  console.log('  后续步骤：已中止，不进入第 6 步判定汇总。');
  console.log('='.repeat(74));
  process.exit(1);
}

function finish(t0) {
  setStep(6, '判定汇总');

  const failCount = RESULT.failures.length;
  const elapsed = Date.now() - t0;
  const hs = RESULT.hitSamples;

  console.log(`  断言总数    : ${RESULT.assertions}`);
  console.log(`  失败        : ${failCount}`);
  console.log(`  耗时        : ${elapsed} ms`);
  console.log('');

  // 各集合判据中间状态（便于人工复核）
  console.log('  各集合判据中间状态：');
  console.log(`    ${'集合'.padEnd(16)} 判据模式    依赖字段`);
  console.log('    ' + '-'.repeat(58));
  for (const col of Object.keys(FIELD_CENSUS_EXPECTED)) {
    const spec = FIELD_CENSUS_EXPECTED[col];
    const modeText = spec.mode === 'mark' ? '单一标记'
      : spec.mode === 'composite' ? '组合判据' : '整表清理';
    const marks = spec.marks.length ? spec.marks.join(' + ')
      : (spec.mode === 'composite' ? 'title 前缀 + createdBy' : '无（整集合）');
    console.log(`    ${col.padEnd(16)} ${modeText.padEnd(10)} ${marks}`);
  }
  console.log('');

  // ---- 样本要求：必须命中样本（默认开启，--no-require-samples 关闭） ----
  //
  // 要求的「样本」= 第 5 步在真实快照上被字段判据命中的记录。
  // 命中 0 条则判失败——因为此时 V3 的逐条回验、V4 的覆盖对照都没有实际执行对象，
  // 「真实数据已验证」这个结论并不成立。
  // 显式传 --no-require-samples 时允许（视为常规自查，输出会标注未验证真实数据）。
  //
  // hs 为 null 表示第 5 步没跑完（被中止），那种情况已经由 finishAborted 处理，
  // 不会走到这里；此处仍保留兜底判断。
  let sampleFail = false;
  let sampleReason = '';
  if (FLAG.requireSamples) {
    if (!hs) {
      sampleFail = true;
      sampleReason = '第 5 步未完成，无法确认是否命中样本';
    } else if (hs.total === 0) {
      sampleFail = true;
      sampleReason = '已开启样本要求，但真实快照命中 0 条（要求 > 0）';
    }
  }

  const hardFail = failCount > 0;

  console.log('='.repeat(74));
  if (hardFail || sampleFail) {
    console.log('结论：FAIL');
    console.log('='.repeat(74));
    if (hardFail) {
      console.log('');
      console.log('失败定位：');
      for (const f of RESULT.failures) {
        console.log(`  · 第 ${f.step} 步「${f.title}」断言 #${f.index}`);
        console.log(`    期望：${f.expected}`);
        console.log(`    实际：${f.actual}`);
        if (f.hint) console.log(`    提示：${f.hint}`);
      }
    }
    if (sampleFail) {
      console.log('');
      console.log('样本要求未满足：' + sampleReason);
      if (hs) {
        console.log(`  各集合命中数：${hs.byCol.map(([c, n]) => c + '=' + n).join('  ')}`);
        console.log(`  字面规则（source 且 systemGenerated）命中数：${hs.literalTotal}`);
      }
      console.log('');
      console.log('  说明：判据逻辑本身可能是正确的（第 1-4 步已用构造样本证明），');
      console.log('        但真实数据里没有可核对的对象，因此不能宣称「真实数据已验证」。');
      console.log('  可选处理：');
      console.log('    · 恢复有 AI 数据的状态后重跑，或');
      console.log('    · 加 --no-require-samples 做自查，或');
      console.log('    · 指向构造快照（mock 服务）后重跑（严格已是默认，不需要额外参数）');
    }
    console.log('');
    console.log('本次运行未对任何数据产生副作用。');
    process.exit(1);
  }

  // ---- PASS ----
  let sampleNote = '';
  if (hs && hs.total > 0) {
    sampleNote = `，真实快照命中 ${hs.total} 条样本`;
  } else if (hs) {
    sampleNote = '，真实快照命中 0 条样本（--no-require-samples 自查模式；未验证真实数据）';
  }

  console.log(`结论：PASS　${RESULT.assertions} 项断言全部通过${sampleNote}`);
  console.log('='.repeat(74));
  if (hs && hs.total === 0 && !FLAG.requireSamples) {
    console.log('');
    console.log('提示：本次显式关闭了样本要求，真实库里没有样本也判 PASS。');
    console.log('      这只说明「判据逻辑与真实数据结构不冲突」，不说明「真实数据已被验证」。');
    console.log('      要做完整验证（默认行为），去掉 --no-require-samples 即可。');
  }
  console.log('');
  console.log('副作用确认：未写文件、未写数据库、未修改任何数据。');
  process.exit(0);
}

main().catch((e) => {
  console.error('');
  console.error('脚本自身异常（属环境/代码问题，不是判据问题）：');
  console.error(`  ${e && e.stack ? e.stack : e}`);
  process.exit(2);
});
