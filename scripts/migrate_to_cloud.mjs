#!/usr/bin/env node
/**
 * 本地 store.json → 云数据库 迁移脚本（可重跑 / 幂等）
 *
 * 目标结构（见 scripts/schema_cloud.sql）：
 *   records(collection, id, data, updated_at)  PK(collection, id)
 *   app_meta(key, value, updated_at)           PK(key)
 *
 * 映射规则：
 *   - store.json 顶层 **数组**（users/projects/archives/groups/...）→ records，
 *     一行一个元素：collection=顶层键名，id=元素 id，data=元素原文。
 *   - store.json 顶层 **非数组**（counters/countersV2/sessions/accounts/
 *     attachmentsMeta/schemaVersion/policyVersion 等）→ app_meta，
 *     一行一个顶层键：key=顶层键名，value=原文。
 *
 * id 规则：
 *   - 元素自带非空字符串 id → 直接用；
 *   - 同一集合内 id 重复时（源数据瑕疵，当前 audit 有 1 处），首次出现保留原 id，
 *     后续按出现顺序追加 `#dup2`、`#dup3` …，保证「不丢行 + 重跑结果一致」；
 *   - 元素无 id → 用 `${集合名}-${数组下标}` 稳定派生键。
 *
 * 幂等性：逐集合 upsert（on conflict do update），单批 ≤200 行，失败指数退避重试。
 *
 * 连接参数来源（脚本内不写任何密钥）：
 *   1) 环境变量 CLOUD_ENDPOINT / CLOUD_PUBLISHABLE_KEY / CLOUD_APPLICATION_ID
 *   2) 缺省读 <项目根>/config/cloud.json 的 endpoint / publishableKey / applicationId
 *
 * 用法：
 *   node scripts/migrate_to_cloud.mjs              # 正式迁移
 *   node scripts/migrate_to_cloud.mjs --dry-run    # 只统计不写入
 *   node scripts/migrate_to_cloud.mjs --batch=100  # 调整每批行数（上限 200）
 *   node scripts/migrate_to_cloud.mjs --force      # 云端已有数据时仍然覆盖
 *
 * 安全闸：云端 records 非空时脚本默认拒绝执行（退出码 1），必须显式 --force。
 * 原因：迁移完成后云端是活库（应用在写 audit/counters），再用本地快照覆盖会把
 * 云端较新的行和计数回退，甚至让 audit 自增撞上已有 id。首次播种以外的重跑，
 * 先确认本地文件确实是权威数据源。
 *
 * 保留键：app_meta 的 `__order`（适配层记录集合顺序与空集合）不是业务数据，
 * 本脚本永不写入、也不删除。
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkBuddyCloud, createMemoryStorage } from "@tencent-ai/workbuddy-cloud-sdk";

import { CLOUD_CONFIG_PATH } from './lib/cloud_config.mjs';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const STORE_PATH = path.join(ROOT, "data", "store.json");
// 路径来源收口到 lib/cloud_config.mjs（2026-12-11）。
// 本文件的「环境变量优先、缺省读文件」逻辑保持不变。
const CONFIG_PATH = CLOUD_CONFIG_PATH;

const MAX_BATCH = 200;
const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 500;

/** 适配层保留的 app_meta 键，迁移脚本不碰。 */
const RESERVED_META = new Set(["__order"]);

/* ------------------------------- 参数解析 ------------------------------- */

const argv = process.argv.slice(2);
const DRY_RUN = argv.includes("--dry-run");
const FORCE = argv.includes("--force");
const batchArg = argv.find((a) => a.startsWith("--batch="));
const BATCH_SIZE = (() => {
  if (!batchArg) return MAX_BATCH;
  const n = Number.parseInt(batchArg.slice("--batch=".length), 10);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--batch 需要正整数，收到 ${batchArg}`);
  return Math.min(n, MAX_BATCH);
})();

/* ------------------------------- 配置加载 ------------------------------- */

async function loadConfig() {
  let fileCfg = {};
  try {
    fileCfg = JSON.parse(await readFile(CONFIG_PATH, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") throw new Error(`读取 config/cloud.json 失败：${err.message}`);
  }
  const endpoint = process.env.CLOUD_ENDPOINT || fileCfg.endpoint;
  const publishableKey = process.env.CLOUD_PUBLISHABLE_KEY || fileCfg.publishableKey;
  const applicationId = process.env.CLOUD_APPLICATION_ID || fileCfg.applicationId || "";
  if (!endpoint) throw new Error("缺少 endpoint：设置 CLOUD_ENDPOINT 或写入 config/cloud.json");
  if (!publishableKey) throw new Error("缺少 publishableKey：设置 CLOUD_PUBLISHABLE_KEY 或写入 config/cloud.json");
  return { endpoint, publishableKey, applicationId };
}

/* ----------------------------- 行数据构建 ----------------------------- */

function stableIds(elements, collection) {
  const used = new Map();
  return elements.map((el, index) => {
    const rawId = el && typeof el === "object" ? el.id : undefined;
    let id =
      typeof rawId === "string" && rawId.trim() !== ""
        ? rawId
        : typeof rawId === "number"
          ? String(rawId)
          : `${collection}-${index}`;
    const seen = used.get(id) ?? 0;
    used.set(id, seen + 1);
    if (seen > 0) id = `${id}#dup${seen + 1}`;
    return id;
  });
}

/** 把 store.json 拆成 { collections: Map<name, rows[]>, meta: rows[] } */
export function buildRows(store, nowIso) {
  const collections = new Map();
  const meta = [];
  for (const [key, value] of Object.entries(store)) {
    if (Array.isArray(value)) {
      const ids = stableIds(value, key);
      collections.set(
        key,
        value.map((data, i) => ({ collection: key, id: ids[i], data, updated_at: nowIso })),
      );
    } else {
      meta.push({ key, value, updated_at: nowIso });
    }
  }
  return { collections, meta };
}

/* -------------------------------- 写入 -------------------------------- */

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function upsertWithRetry(db, table, rows, onConflict, label) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const { error } = await db
      .from(table)
      .upsert(rows, { onConflict, defaultToNull: false });
    if (!error) return { attempts: attempt };
    lastError = error;
    // upsert 本身幂等，任何失败都可以安全重试
    if (attempt === MAX_ATTEMPTS) break;
    const wait = RETRY_BASE_MS * 2 ** (attempt - 1);
    console.warn(`  ! ${label} 第 ${attempt} 次失败（${error.message}），${wait}ms 后重试`);
    await sleep(wait);
  }
  throw new Error(`${label} 写入失败：${lastError?.message ?? "unknown error"}`);
}

/* -------------------------------- 主流程 -------------------------------- */

async function main() {
  const startedAt = Date.now();
  const store = JSON.parse(await readFile(STORE_PATH, "utf8"));
  const nowIso = new Date().toISOString();
  const { collections, meta } = buildRows(store, nowIso);

  const totalRecords = [...collections.values()].reduce((n, rows) => n + rows.length, 0);
  console.log(`源文件：${path.relative(ROOT, STORE_PATH)}`);
  console.log(
    `待写入：${collections.size} 个集合 / ${totalRecords} 行 records，${meta.length} 个 app_meta 键`,
  );
  console.log(`批量：${BATCH_SIZE} 行/批，模式：${DRY_RUN ? "dry-run（不写库）" : "upsert"}`);

  if (DRY_RUN) {
    console.log("\n集合行数：");
    for (const [name, rows] of [...collections.entries()].sort((a, b) => b[1].length - a[1].length)) {
      console.log(`  ${name.padEnd(24)} ${String(rows.length).padStart(5)}`);
    }
    console.log("\napp_meta 键：");
    for (const row of meta) {
      const kind = Array.isArray(row.value) ? "array" : row.value === null ? "null" : typeof row.value;
      console.log(`  ${row.key.padEnd(24)} ${kind}`);
    }
    console.log(`\ndry-run 未写入任何数据，耗时 ${Date.now() - startedAt}ms`);
    return;
  }

  const cfg = await loadConfig();
  const cloud = createWorkBuddyCloud({
    endpoint: cfg.endpoint,
    publishableKey: cfg.publishableKey,
    storage: createMemoryStorage(),
  });
  const db = cloud.database;

  console.log(`目标：${cfg.endpoint}${cfg.applicationId ? ` (${cfg.applicationId})` : ""}\n`);

  // 安全闸：云端已是活库时，覆盖式播种必须先 --force
  const probe = await db.from("records").select("collection").limit(1);
  if (probe.error) throw new Error(`预检查询失败：${probe.error.message}`);
  const cloudHasData = (probe.data?.length ?? 0) > 0;
  if (cloudHasData && !FORCE) {
    throw new Error(
      "云端 records 已有数据，脚本拒绝覆盖。若确认本地 data/store.json 仍是权威数据源（例如切库前需要一次性对齐），加 --force 重跑；只想看映射用 --dry-run。",
    );
  }
  const writableMeta = meta.filter((row) => !RESERVED_META.has(row.key));
  if (writableMeta.length !== meta.length) {
    console.log(
      `跳过保留键：${meta.filter((r) => RESERVED_META.has(r.key)).map((r) => r.key).join(", ")}\n`,
    );
  }

  const results = [];
  for (const [name, rows] of collections) {
    const t0 = Date.now();
    let retried = 0;
    for (const [i, batch] of chunk(rows, BATCH_SIZE).entries()) {
      const { attempts } = await upsertWithRetry(
        db,
        "records",
        batch,
        "collection,id",
        `records/${name} 批次 ${i + 1}`,
      );
      retried += attempts - 1;
    }
    results.push({ name, rows: rows.length, ms: Date.now() - t0, retried });
  }

  if (writableMeta.length) {
    const t0 = Date.now();
    let retried = 0;
    for (const [i, batch] of chunk(writableMeta, BATCH_SIZE).entries()) {
      const { attempts } = await upsertWithRetry(
        db,
        "app_meta",
        batch,
        "key",
        `app_meta 批次 ${i + 1}`,
      );
      retried += attempts - 1;
    }
    results.push({ name: "app_meta", rows: writableMeta.length, ms: Date.now() - t0, retried });
  }

  console.log("集合                行数    耗时ms  重试");
  for (const r of results) {
    console.log(`  ${r.name.padEnd(20)} ${String(r.rows).padStart(5)} ${String(r.ms).padStart(7)} ${String(r.retried).padStart(5)}`);
  }
  const written = results.filter((r) => r.name !== "app_meta").reduce((n, r) => n + r.rows, 0);
  console.log(
    `\n完成：records ${written} 行 + app_meta ${writableMeta.length} 行，总耗时 ${Date.now() - startedAt}ms`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`迁移失败：${err.message}`);
    process.exitCode = 1;
  });
}
