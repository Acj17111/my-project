/**
 * scripts/export_agent_calls.mjs
 * ------------------------------------------------------------
 * 导出屏 22「AI 调用记录」为可存档的 Markdown + CSV 双份文件。
 *
 * 为什么要这个脚本
 * ----------------
 * 屏 22 的动作记录是**实时**视图：数据一变、被清理或还原快照，那 7 条记录就没了。
 * 存档需要一个「当时就是这样」的静态快照。本脚本只读，不写任何业务数据。
 *
 * 【时区口径 · 本脚本最重要的一条】
 * 接口返回的 `at` 是 UTC（形如 2026-12-06T07:37:47.282Z），而屏 22 前端用 fmtDT
 * 直接截字符串前 16 位，实际显示的是 **UTC 时间**，比北京时间早 8 小时 ——
 * 也就是说「下午 3 点造出来的记录，屏上写 07:37」。存档不能再延续这个歧义，
 * 所以本文件**同时给出两列**：
 *   · 北京时间（UTC+8）—— 给人看，与操作者手表一致
 *   · UTC            —— 给机器对，与接口/日志/审计原文一致
 * 转换方式：显式 +8 小时再格式化，**不依赖运行机器的本地时区**（容器时区一变，
 * 同一份数据不该导出成另一个时间）。
 *
 * 用法
 * ----
 *   node scripts/export_agent_calls.mjs                     # 默认写到 docs/
 *   node scripts/export_agent_calls.mjs --out D:\tmp\x.md   # 指定 md 路径（csv 同名）
 *   node scripts/export_agent_calls.mjs --base http://127.0.0.1:4174
 *
 * 产物
 * ----
 *   docs/屏22_AI调用记录存档_<YYYYMMDD-HHmmss>.md
 *   docs/屏22_AI调用记录存档_<YYYYMMDD-HHmmss>.csv
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

const BASE = arg('base', 'http://127.0.0.1:4174').replace(/\/+$/, '');
const ADMIN_USER = arg('user', 'admin');
const ADMIN_PASS = arg('pass', ADMIN_PASSWORD);

/** UTC ISO → 'YYYY-MM-DD HH:mm:ss'（显式加 8 小时，不读运行机器时区） */
function toBeijing(iso) {
  const t = Date.parse(String(iso || ''));
  if (!Number.isFinite(t)) return '—';
  const d = new Date(t + 8 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} `
    + `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

/** UTC ISO → 'YYYY-MM-DD HH:mm:ss'（原样，不经时区） */
function toUtc(iso) {
  const s = String(iso || '');
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return '—';
  return s.slice(0, 19).replace('T', ' ');
}

const ROLE_LABEL = {
  ADMIN: '平台管理员', OWNER: '业主', DESIGN: '设计', SUPERVISOR: '监理',
  SUPPLIER: '材料供应', CONTRACTOR: '施工', PROJECT_ADMIN: '项目管理员',
  AI_BUDGET: 'AI 预算员', AI_DOC: 'AI 资料员',
};

const money = (v) => (v == null ? '—' : '¥' + Number(v).toLocaleString('zh-CN'));

async function http(method, p, body, token) {
  const r = await fetch(BASE + p, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25000),
  });
  return { status: r.status, body: await r.json() };
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
    + `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function main() {
  const lg = await http('POST', '/api/auth/login', { username: ADMIN_USER, password: ADMIN_PASS });
  if (!lg.body.ok) {
    console.error('登录失败：', JSON.stringify(lg.body).slice(0, 200));
    process.exit(1);
  }
  const token = lg.body.data.token;

  const act = await http('GET', '/api/v2/agents/actions', null, token);
  if (act.status !== 200) {
    console.error('读取动作记录失败：', act.status, JSON.stringify(act.body).slice(0, 200));
    process.exit(1);
  }
  const roster = await http('GET', '/api/v2/agents', null, token);
  const items = act.body.data.items || [];
  const total = act.body.data.total;
  const week = (roster.body.data && roster.body.data.weekCalls) || {};

  // 名册 id → 展示名（执行者是 id，存档里要人能认）
  const nameOf = new Map(
    ((roster.body.data && roster.body.data.items) || []).map((x) => [String(x.id), x]),
  );

  // 屏上顺序 = 接口顺序 = 按 at 倒序；编号从 1 开始，与「最新在最上」一致
  const rows = items.map((x, i) => {
    const agent = nameOf.get(String(x.agentId)) || null;
    return {
      no: i + 1,
      id: x.id,
      at: x.at,
      beijing: toBeijing(x.at),
      utc: toUtc(x.at),
      projectId: x.projectId,
      agentCode: x.agentCode || '',
      agentName: x.agentName || '',
      agentRole: x.agentRole || '',
      agentLabel: x.agentCode
        ? `${x.agentCode}${x.agentName ? ' ' + x.agentName : ''}`
        : '（无主：本组 AI 预算席位空缺）',
      triggeredByRole: x.triggeredByRole || '',
      triggeredByRoleLabel: ROLE_LABEL[x.triggeredByRole] || x.triggeredByRole || '',
      triggeredBy: x.triggeredBy || '',
      changed: !!x.result.changed,
      resultLabel: x.result.changed ? '新算（写入 estimate）' : '重算（值未变，仍计一次调用）',
      amountTotal: x.result.amountTotal,
      area: x.result.area,
      tierKey: x.result.tierKey || '',
      action: x.action,
      actionLabel: x.actionLabel || '',
      traceId: x.traceId || '',
      seatNote: agent ? `${agent.groupCount} 个组在任` : '',
    };
  });

  const ts = stamp();
  const outMd = arg('out', path.join(ROOT, 'docs', `屏22_AI调用记录存档_${ts}.md`));
  const outCsv = outMd.replace(/\.md$/i, '') + '.csv';

  const L = [];
  L.push('# 屏 22 · AI 调用记录存档');
  L.push('');
  L.push(`> 导出时间：${toBeijing(new Date().toISOString())}（北京时间 UTC+8）`);
  L.push(`> 数据来源：\`GET ${BASE}/api/v2/agents/actions\` · \`GET /api/v2/agents\``);
  L.push(`> 记录条数：**${rows.length}**（接口 total = ${total}）`);
  L.push('');
  L.push('## 一、调用口径');
  L.push('');
  L.push('- **一次 AI 初估 = 一次调用**。埋点在 `POST /api/v2/budget/window/{code}/estimate` 的**成功**路径。');
  L.push('- 失败路径（停组 / 无权限 / 未定档 / 面积非法）**不记**：AI 没算成，不占调用次数。');
  L.push('- `changed:false` 的**重算也记**：AI 确实又执行了一遍。审计 `BUDGET_ESTIMATE` 按内容去重防刷屏，调用记录按次数如实计，两者**故意不同步**。');
  L.push('- **执行者 ≠ 触发者**：`agentId` 取本组 `aiBudgetIds` 席位上的 AI 预算员，触发人单独记 `triggeredBy` / `triggeredByRole`；席位空缺记 null 并计入 `unattributed`。');
  L.push('- **本周** = UTC 周一 00:00 起至今。');
  L.push('');
  L.push('## 二、时区口径（本存档的关键说明）');
  L.push('');
  L.push('接口 `at` 字段是 **UTC**。屏 22 前端用 `fmtDT` 直接截取字符串，实际显示的是 **UTC 时间**，比北京时间早 8 小时。');
  L.push('本存档**同时给两列**，避免「下午 3 点造的记录，屏上写 07:37」这类误读：');
  L.push('');
  L.push('| 列 | 用途 |');
  L.push('|---|---|');
  L.push('| **北京时间（UTC+8）** | 给人看，与操作者手表一致 |');
  L.push('| **UTC** | 给机器对，与接口 / 日志 / 审计原文一致 |');
  L.push('');
  L.push('转换方式：显式 +8 小时后格式化，**不依赖运行机器的本地时区**。');
  L.push('');
  L.push('## 三、调用明细（按时间倒序，与屏 22 页面顺序一致）');
  L.push('');
  L.push('| # | 记录 ID | 项目组 | 执行智能体 | 触发人 | 结果 | 金额 | 面积 | 北京时间（UTC+8） | UTC |');
  L.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    L.push(`| ${r.no} | ${r.id} | ${r.projectId} | ${r.agentLabel} | ${r.triggeredByRoleLabel} | ${r.resultLabel} | ${money(r.amountTotal)} | ${r.area == null ? '—' : r.area + '㎡'} | ${r.beijing} | ${r.utc} |`);
  }
  L.push('');
  L.push('## 四、逐条详情');
  L.push('');
  for (const r of rows) {
    L.push(`### ${r.no}. ${r.id} · ${r.projectId}`);
    L.push('');
    L.push(`- 动作：${r.actionLabel}（\`${r.action}\`）`);
    L.push(`- 执行智能体：**${r.agentLabel}**${r.agentRole ? ` [${r.agentRole}]` : ''}${r.seatNote ? ` · ${r.seatNote}` : ''}`);
    L.push(`- 触发人：${r.triggeredByRoleLabel}（\`${r.triggeredBy || '—'}\`）`);
    L.push(`- 执行者 ≠ 触发者：${r.agentRole === 'AI_BUDGET' && r.triggeredByRole !== 'AI_BUDGET' ? '**成立**（触发者在别的角色上，执行者是 AI）' : r.agentRole === 'AI_BUDGET' && r.triggeredBy === r.agentCode ? '—（AI 自助，两者同为本人）' : '—（AI 自助，两者同为本人）'}`);
    L.push(`- 结果：${r.resultLabel}`);
    L.push(`- 金额：${money(r.amountTotal)} ／ 面积：${r.area == null ? '—' : r.area + '㎡'} ／ 档位：${r.tierKey || '—'}`);
    L.push(`- 北京时间：${r.beijing}（UTC+8）`);
    L.push(`- UTC：${r.utc}`);
    L.push(`- traceId：\`${r.traceId}\``);
    L.push('');
  }
  L.push('## 五、本周统计（导出时）');
  L.push('');
  L.push('```json');
  L.push(JSON.stringify(week, null, 2));
  L.push('```');
  L.push('');
  L.push('## 六、自洽校验');
  L.push('');
  const sumByAgent = {};
  for (const r of rows) if (r.agentCode) sumByAgent[r.agentCode] = (sumByAgent[r.agentCode] || 0) + 1;
  L.push(`- 记录条数 = ${rows.length}，接口 total = ${total} → ${rows.length === total ? '✅ 一致' : '❌ 不一致'}`);
  L.push(`- 逐条合计 = ${rows.length}，weekCalls.total = ${week.total ?? '—'} → ${rows.length === (week.total ?? -1) ? '✅ 一致' : '⚠️ 不一致（可能跨周）'}`);
  L.push(`- 按执行智能体汇总：${Object.entries(sumByAgent).map(([k, v]) => `${k}=${v}`).join('，')}`);
  L.push(`- 无主记录（agentId 为 null）：${rows.filter((r) => !r.agentCode).length}`);
  L.push('');
  L.push('---');
  L.push('');
  L.push('> 本文件由 `scripts/export_agent_calls.mjs` 生成，只读导出，不修改任何业务数据。');

  fs.mkdirSync(path.dirname(outMd), { recursive: true });
  fs.writeFileSync(outMd, L.join('\n'), 'utf8');

  // CSV：机器可读，列名中文便于直接给业务看
  const head = ['序号', '记录ID', '北京时间(UTC+8)', 'UTC', '项目组', '执行智能体编号', '执行智能体名称',
    '执行角色', '触发人角色', '触发人ID', '结果', '金额(元)', '面积(㎡)', '档位', '动作', 'traceId'];
  const lines = [head.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push([r.no, r.id, r.beijing, r.utc, r.projectId, r.agentCode, r.agentName,
      r.agentRole, r.triggeredByRoleLabel, r.triggeredBy, r.resultLabel,
      r.amountTotal, r.area, r.tierKey, r.action, r.traceId].map(csvCell).join(','));
  }
  // 带 BOM，Excel 双击打开中文不乱码
  fs.writeFileSync(outCsv, '\ufeff' + lines.join('\r\n'), 'utf8');

  console.log('导出完成');
  console.log('  MD :', outMd);
  console.log('  CSV:', outCsv);
  console.log('  条数:', rows.length, '| 接口 total:', total);
  console.log('  本周:', JSON.stringify(week));
}

main().catch((e) => {
  console.error('导出异常：', e && e.message ? e.message : e);
  process.exit(1);
});
