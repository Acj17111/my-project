/**
 * shared/exit_alert.js · 按退出码触发告警
 *
 * 【为什么单独一个模块】
 * 告警需要「去重」——同一问题每 15 分钟报一次，一天 96 条，很快就没人看了。
 * 去重状态要跨进程保留（cron 每次都是新进程），所以必须落盘。
 * 做成独立模块后可以单元测试，不必真跑迁移。
 *
 * 【零依赖】
 * 项目只有 1 个依赖（@tencent-ai/workbuddy-cloud-sdk），不引入新包。
 * 通知通道因此设计为两层：
 *   1. 结构化告警文件（.ndjson）—— 永远写，供人工排查与二次采集
 *   2. 外部命令 / webhook（可选）—— 通过环境变量配置，不配则跳过
 *
 * 【退出码语义（与本项目 scan 模式严格对应）】
 *   0  组数未变           → 不告警
 *   1  连接失败/参数错误   → ERROR（需人工介入）
 *   2  组数已变化         → WARN （业务事件，需确认但不必惊慌）
 *   3  数据异常           → ERROR（数据有重复/缺编号，需修数据）
 *   其它                 → CRITICAL（未预期，说明脚本本身出问题了）
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * 退出码 → 告警定义。键必须与 migrate_m3_seats.mjs 的 return 值一致。
 *
 * 【summary 与 detail 的分工】
 *   summary —— 一句话核心要点。用作 brief 的兜底（stderr 为空时）。
 *              控制在 60 字内，扫一眼就懂「发生了什么」。
 *   detail  —— 展开说明：为什么会这样、意味着什么、该怎么查。
 *              用作 detail 字段，给需要深入排查的人看。
 * 两者不能相同：相同就等于丢了信息，读者不知道该看哪句。
 */
export const EXIT_ALERT_MAP = {
  0: {
    level: 'OK',
    notify: false,
    title: '组数未变',
    summary: '组数与基线一致，无需处理',
    detail: '本轮监测正常结束。当前组数等于基线记录值，未检测到新增或移除。',
  },
  1: {
    level: 'ERROR',
    notify: true,
    title: '监测执行失败',
    summary: '无法连接云端或启动参数非法',
    detail: '脚本在读取云端全量数据前就退出了，本轮未产生任何判定结果。'
      + '常见原因：① 网络不可达或 DNS 解析失败；② 本机设置了 HTTPS_PROXY / HTTP_PROXY，'
      + '请求被代理拦截；③ config/cloud.json 的 endpoint / publishableKey 缺失或有误；'
      + '④ 命令行参数格式错误（如 --interval 传了非正整数，此类会在参数校验阶段直接拦截）。'
      + '排查顺序：先看上面 brief 里的具体错误行，再检查代理变量与 cloud.json。',
  },
  2: {
    level: 'WARN',
    notify: true,
    title: '组数已变化',
    summary: '云端项目组数量与基线不再一致',
    detail: '监测发现 groups 集合的组编号集合相比上次基线发生了变化（新增、移除或换组）。'
      + '这是业务事件而非故障 —— 平台上新建空置组或删除组都会触发。'
      + '但需要注意：migrate_m3_seats.mjs 的迁移规格按「30 组」写死'
      + '（ROLE_PLAN.PROJECT_ADMIN=30、groupIndex 的 k>30 越界、verifyState 的 length===30），'
      + '组数一旦不是 30，正式迁移会写坏数据。'
      + `具体增删了哪些组，见同目录 group-count-changes.ndjson 最近一条记录。`
      + '确认是预期变更后，基线会自动前移到新值，后续不再重复告警。',
  },
  3: {
    level: 'ERROR',
    notify: true,
    title: '数据异常',
    summary: '云端 groups 存在重复编号或缺编号',
    detail: '云端 groups 集合的组编号无法构成一个合法集合，监测器主动跳过了本轮判定'
      + '（不基于脏数据下结论，避免误报组数变化）。'
      + '常见成因：① 并发建组时编号分配冲突，产生两条相同 code 的记录；'
      + '② 某条记录的 code 字段为空或被清空；③ 手工改库时漏填 code。'
      + '处理方式：先修数据（去重 / 补 code），修好后监测器下一轮会自动恢复判定，'
      + '无需重置基线。',
  },
};

/** 未在映射表里的退出码 */
export const EXIT_ALERT_UNKNOWN = {
  level: 'CRITICAL',
  notify: true,
  title: '未预期退出',
  summary: '退出码不在约定范围内',
  detail: '脚本返回了一个不在 0/1/2/3 之内的退出码。这通常意味着进程没有正常走完 main()：'
    + '可能被信号杀死（如 OOM killer 的 137、SIGTERM 的 143）、'
    + '或脚本内部抛出了未被捕获的异常。'
    + '排查：查看 cron 日志与系统 dmesg，确认是否发生过 OOM 或手工 kill。',
};

/** 同一告警的静默窗口：30 分钟。避免 cron 高频重复报同一件事。 */
export const ALERT_DEDUPE_TTL_MS = 30 * 60 * 1000;

/**
 * 把退出码解析成告警定义。
 * @param {number|string} code 进程退出码
 * @returns {{level:string, notify:boolean, title:string, detail:string, code:number}}
 */
export function resolveExitAlert(code) {
  const n = Number(code);
  if (Number.isInteger(n) && Object.prototype.hasOwnProperty.call(EXIT_ALERT_MAP, n)) {
    return { ...EXIT_ALERT_MAP[n], code: n };
  }
  return { ...EXIT_ALERT_UNKNOWN, code: Number.isFinite(n) ? n : -1 };
}

/**
 * 组装告警载荷。内容要能让人不进服务器就判断大概原因。
 *
 * @param {object} p
 * @param {string} p.scriptName  脚本名（如 migrate_m3_seats.mjs）
 * @param {number} p.code        退出码
 * @param {string} [p.stderrTail] 最近若干行 stderr，用于附加"简要错误信息"
 * @param {string} [p.at]        执行时间（ISO），默认取当前
 * @returns {object} 结构化告警
 */
export function buildExitAlert({ scriptName, code, stderrTail = '', at = new Date().toISOString(), definition = null }) {
  /* definition 用于测试注入自定义退出码定义（例如 summary 为空，验证 title 兜底）。
     生产调用不传，行为完全不变。 */
  const def = definition
    ? { ...definition, code: Number.isFinite(Number(code)) ? Number(code) : -1 }
    : resolveExitAlert(code);

  /* 从 stderr 里挑一行最有信息量的作为「简要错误信息」。
     优先级：[参数错误] / [失败] / [数据异常] / [中止] 开头，其次取最后非空行。 */
  const lines = String(stderrTail || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const keyLine = lines.find((l) => /^\[(参数错误|失败|数据异常|中止|迁移失败)\]/.test(l))
    || lines[lines.length - 1]
    || '';

  /* 去掉方括号前缀与过长内容，控制在一行内 */
  const brief = keyLine.replace(/^\[[^\]]+\]\s*/, '').slice(0, 200);

  /*
   * brief 的取值链（**无空字符串兜底**）：
   *   ① 有 stderr  → 真实错误行（信息量最高，能直接定位）
   *   ② 无 stderr  → 该退出码的 summary（一句话要点）
   *   ③ 都没有     → 退回 title（一定存在，如「组数已变化」）
   *
   * 【为什么去掉原来的 `|| ''`】
   * 空字符串是「无信息」的兜底：下游若拿 brief 做去重 key 或直接展示，
   * 空值会让两条不同告警退化成同一个 key，也会在界面上留白。
   * title 是恒定存在的字段，用它收尾比空串更有意义，且不引入新的判断分支。
   *
   * 【为什么不回退到 detail】
   * 早先实现里 brief 回退到 detail，导致退出码 2（组数已变化）这类
   * 「正常业务分支、不写 stderr」的告警出现 brief === detail —— 两个字段
   * 内容一模一样，读者得不到任何分层信息。
   * summary 专为「一句话概括」而生，与 detail 的「展开说明」职责分离。
   */
  return {
    at,
    script: scriptName,
    exitCode: def.code,
    level: def.level,
    title: def.title,
    brief: brief || def.summary || def.title,
    detail: def.detail,
    // 便于外部系统做分级路由
    shouldNotify: def.notify,
  };
}

/**
 * 告警去重：同一 (script, exitCode, brief) 在 TTL 内只允许发一次。
 *
 * 【为什么 key 要含 brief】
 * 只看退出码的话，「参数错误」和「连接超时」都是 1，会被误判为同一事件。
 * 带上简要错误信息才能区分「同一问题重复报」与「换了新问题」。
 *
 * @param {object} p
 * @param {string} p.stateFile 去重状态文件
 * @param {object} p.alert     buildExitAlert 的产物
 * @param {number} [p.now]     当前时间戳
 * @param {number} [p.ttlMs]   静默窗口
 * @returns {{send:boolean, reason:string, key:string}}
 */
export function shouldSendAlert({ stateFile, alert, now = Date.now(), ttlMs = ALERT_DEDUPE_TTL_MS }) {
  if (!alert.shouldNotify) return { send: false, reason: '退出码为 0，无需告警', key: '' };

  const key = `${alert.script}|${alert.exitCode}|${alert.brief}`;

  let state = {};
  try {
    if (fs.existsSync(stateFile)) {
      const raw = fs.readFileSync(stateFile, 'utf8');
      const j = JSON.parse(raw);
      if (j && typeof j === 'object' && !Array.isArray(j)) state = j;
    }
  } catch {
    /* 状态文件损坏 → 当作空，宁可多发一次也不要漏报 */
    state = {};
  }

  const prev = state[key];
  if (typeof prev === 'number' && now - prev < ttlMs) {
    const mins = Math.round((ttlMs - (now - prev)) / 60000);
    return { send: false, reason: `同一告警在 ${ttlMs / 60000} 分钟静默期内（还剩约 ${mins} 分钟）`, key };
  }

  state[key] = now;

  /* 清理过期条目，避免状态文件无限增长 */
  for (const [k, ts] of Object.entries(state)) {
    if (typeof ts === 'number' && now - ts > ttlMs * 4) delete state[k];
  }

  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    const tmp = `${stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, stateFile);
  } catch {
    /* 状态写不下去时，退化为「每次都发」——宁可重复也不要漏 */
  }

  return { send: true, reason: '首次出现或已过静默期', key };
}

/**
 * 投递告警。
 *
 * 通道优先级：
 *   1. ALERT_WEBHOOK_URL（POST JSON）—— 适合接企业微信/钉钉/Slack 中转
 *   2. ALERT_COMMAND（执行外部命令，payload 从 stdin 传入）—— 适合接本地脚本
 *   3. 都没有 → 只写告警文件 + stderr，不报错
 *
 * @param {object} p
 * @param {object} p.alert
 * @param {string} p.alertFile 告警归档文件（ndjson，永远写）
 * @param {NodeJS.ProcessEnv} [p.env]
 * @returns {Promise<{channels:string[], ok:boolean}>}
 */
export async function deliverAlert({ alert, alertFile, env = process.env }) {
  const channels = [];

  /* 通道 0：归档文件。无论是否通知都写，保证可追溯。 */
  try {
    fs.mkdirSync(path.dirname(alertFile), { recursive: true });
    fs.appendFileSync(alertFile, JSON.stringify(alert) + '\n', 'utf8');
    channels.push('file');
  } catch (e) {
    process.stderr.write(`[alert] 告警文件写入失败：${e.message}\n`);
  }

  /* 通道 1：webhook */
  const url = env.ALERT_WEBHOOK_URL;
  if (url) {
    try {
      const body = JSON.stringify({
        msgtype: 'text',
        text: {
          content: `【${alert.level}】${alert.title}\n脚本：${alert.script}\n退出码：${alert.exitCode}\n时间：${alert.at}\n信息：${alert.brief}`,
        },
        // 同时给出结构化字段，方便非「企业微信文本」的中转服务消费
        alert,
      });
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) channels.push('webhook');
      else process.stderr.write(`[alert] webhook 返回 ${res.status}\n`);
    } catch (e) {
      process.stderr.write(`[alert] webhook 投递失败：${e.message}\n`);
    }
  }

  /* 通道 2：外部命令，payload 走 stdin */
  const cmd = env.ALERT_COMMAND;
  if (cmd) {
    try {
      const { spawnSync } = await import('node:child_process');
      const r = spawnSync(cmd, {
        shell: true,
        input: JSON.stringify(alert),
        encoding: 'utf8',
        timeout: 10000,
      });
      if (r.status === 0) channels.push('command');
      else process.stderr.write(`[alert] ALERT_COMMAND 退出码 ${r.status}\n`);
    } catch (e) {
      process.stderr.write(`[alert] ALERT_COMMAND 执行失败：${e.message}\n`);
    }
  }

  return { channels, ok: channels.length > 0 };
}
