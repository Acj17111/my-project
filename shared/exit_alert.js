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

/** 退出码 → 告警定义。键必须与 migrate_m3_seats.mjs 的 return 值一致。 */
export const EXIT_ALERT_MAP = {
  0: { level: 'OK', notify: false, title: '组数未变', detail: '监测正常结束' },
  1: {
    level: 'ERROR',
    notify: true,
    title: '监测执行失败',
    detail: '无法读取云端或参数非法。检查网络、代理变量、config/cloud.json',
  },
  2: {
    level: 'WARN',
    notify: true,
    title: '组数已变化',
    detail: '检测到项目组增删。需人工确认，并评估迁移脚本是否仍适用（规格常量按 30 组写死）',
  },
  3: {
    level: 'ERROR',
    notify: true,
    title: '数据异常',
    detail: '云端 groups 存在重复编号或缺编号，已跳过判定。需先修数据',
  },
};

/** 未在映射表里的退出码 */
export const EXIT_ALERT_UNKNOWN = {
  level: 'CRITICAL',
  notify: true,
  title: '未预期退出',
  detail: '退出码不在约定范围内，可能进程被信号杀死或脚本内部异常',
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
export function buildExitAlert({ scriptName, code, stderrTail = '', at = new Date().toISOString() }) {
  const def = resolveExitAlert(code);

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

  return {
    at,
    script: scriptName,
    exitCode: def.code,
    level: def.level,
    title: def.title,
    brief: brief || def.detail,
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
