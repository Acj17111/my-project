import fs from 'node:fs';
import path from 'node:path';
import { createSeed, createV2Seed, V2_SEED_KEYS } from './seed.js';

// 跨边界硬依赖（架构 §2.4 / §附录 C）：engine.js 第 3 行与 scripts/reset-demo.js
// 均为 `import { JsonStore, createSeed, clone } from './store.js'`。
// createSeed 的实现已迁至 seed.js（v1 逐字节冻结副本），此处必须再导出，
// 否则 17 项回归全部因模块解析失败而挂。
export { createSeed } from './seed.js';

export const clone = (v) => JSON.parse(JSON.stringify(v));

/**
 * 惰性创建集合白名单（不属于 v2 种子）。
 *
 * 与 V2_SEED_KEYS 的区别：种子集合在 createV2Seed() 里带初始行；这几个集合
 * **永远不带初始行**（预算窗口走「首次访问才创建」，见
 * docs/预算窗口数据模型设计_20261205_v1.md §6.2；agentCalls 走「首次 AI 初估才落记录」），
 * 这里只保证「键存在且为空数组」，避免任何 this.d.xxx.push(...) 因 undefined 崩溃。
 *
 * 必须与 engine.js 的 V2_COLLECTION_KEYS 同时包含这几个键：漏一处会导致
 * 「本地 store 有键、引擎兜底没有」或反之，表现为 undefined 崩溃。
 */
const LAZY_V2_COLLECTIONS = Object.freeze(['budgetWindows', 'budgetBooks', 'agentCalls', 'aiWorkflowRuns', 'budgetItems', 'aiCostRecords']);

/**
 * 幂等「只增不覆盖」地把 v2 新增键合并进已加载数据。
 *
 * 用途：旧 store.json 平滑升级、OpsEngine 构造后、reset / import / replace 之后重建。
 * 保证：① 绝不改写任何 v1 键；② 已存在的 v2 键（哪怕是空数组 / 用户已清空）也不覆盖；
 *      ③ 二次调用不重复、不追加、不改变任何值；④ 返回同一个 d 引用，便于链式调用。
 *
 * 短路优化：全部 v2 键（种子键 + 惰性集合键）已齐备时直接返回，
 * 不调用 createV2Seed()（零 scrypt / 零克隆开销）。
 */
export function ensureV2Collections(d) {
  if (!d || typeof d !== 'object') return d;

  const has = (k) => Object.prototype.hasOwnProperty.call(d, k);
  let missing = false;
  for (const k of V2_SEED_KEYS) {
    if (!has(k)) { missing = true; break; }
  }
  if (!missing) {
    for (const k of LAZY_V2_COLLECTIONS) {
      if (!has(k)) { missing = true; break; }
    }
  }
  if (!missing) return d;

  const v2 = createV2Seed();
  for (const [k, v] of Object.entries(v2)) {
    if (!has(k)) d[k] = v; // 只填补缺失键
  }
  // 惰性集合：每次都给一个新的空数组（不能复用同一引用，否则多个 store 会共享同一个数组）
  for (const k of LAZY_V2_COLLECTIONS) {
    if (!has(k)) d[k] = [];
  }
  return d;
}

export class JsonStore {
  constructor(dataDir, seedFactory = createSeed) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'store.json');
    this.backup = path.join(dataDir, 'store.backup.json');
    this.seedFactory = seedFactory;
    this.data = null;
  }

  load() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (!fs.existsSync(this.file)) {
      this.data = this.seedFactory();
      this.flush(true);
      return this.data;
    }
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      try {
        this.data = JSON.parse(fs.readFileSync(this.backup, 'utf8'));
      } catch {
        this.data = this.seedFactory();
      }
      this.flush(true);
    }
    return this.data;
  }

  flush(skipBackup = false) {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (!skipBackup && fs.existsSync(this.file)) {
      try { fs.copyFileSync(this.file, this.backup); } catch { /* 备份失败不阻断写入 */ }
    }
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    try {
      fs.renameSync(tmp, this.file);
    } catch {
      fs.copyFileSync(tmp, this.file);
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
  }

  replace(next) {
    this.data = clone(next);
    this.flush();
    return this.data;
  }

  reset() {
    // 必须补 v2 集合：默认 seedFactory 是 createSeed（v1 种子，无 groups 等 24 个 v2 键），
    // 只调 seedFactory 会产出「残缺库」——npm run reset:demo 后 30 个项目组全部消失，
    // 且脚本只打印 v1 的 users/projects/materials，看不出丢了东西。
    // CloudStore.reset() 一直有这一步，本地模式漏了，两套存储行为不一致。
    // ensureV2Collections 幂等只增不覆盖，对已含 v2 键的种子无副作用。
    this.data = ensureV2Collections(this.seedFactory());
    this.flush();
    return this.data;
  }

  snapshot() { return clone(this.data); }
}
