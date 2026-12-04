import { createSeed, clone, ensureV2Collections } from './store.js';

/**
 * CloudStore —— 与 JsonStore 同接口的云数据库持久化实现。
 *
 * 设计边界（与架构约束对齐）：
 *  ① `data` 是唯一真源，且必须与 `engine.d` 保持同一引用（引擎的 flush() 依赖该引用）。
 *  ② `flush()` 保持**同步签名**：只置脏 + 防抖，绝不返回 Promise。
 *     引擎里有 40+ 处同步 flush() 调用点，改成 async 会连锁改动所有业务路径。
 *  ③ 关键路径/退出前用 `await store.flushNow()` 强制落盘（绕开防抖、等待在途写）。
 *  ④ 写回按集合 diff：仅 upsert 变更/新增行，不做全量重写。
 *  ⑤ **残留清理是硬约束，但必须按「所有权」删**：upsert 只增改不删，所以每次 flush 要对
 *     「我负责的 id 集合」与「内存当前 id 集合」取差集并真正 delete()（`.in('id', [...])`，≤200/批）。
 *     没有这一步，删项目 / 删账号 / 封存清空 / 每日归档清空都会在云端留幽灵行。
 *
 *     「我负责」= **加载基线里存在的 id ∪ 本进程写入过的 id**（`_cloudIds`）。
 *     加载之后由别的写入方新增的行不在其中 → **永不删除**。
 *     这是数据安全红线：多写入方时若按「云端现有 id − 内存 id」删，会把别人刚写的
 *     审计/业务行当残留静默删掉（真实事故：并发期间 4 条 audit 被抹）。
 *     反方向同理——别人删掉的行，只要我没改过内容就不会被我 upsert 复活（见 A 项验收）。
 *  ⑥ 写回串行：`_drain()` 用单链保证同一时刻只有一个 in-flight write，前一次完成后才发下一次。
 *  ⑦ 运行前提：**单实例部署**。app_meta 是整块 JSONB，多实例各自读-改-写会互相覆盖
 *     （sessions / counters 尤其明显）；多副本需改成条件更新或拆行，见 config/README.md。
 *
 * 云端表契约（由 data-engineer 创建，此处只读不改）：
 *  records(collection TEXT, id TEXT, data JSONB, updated_at TIMESTAMPTZ, PK(collection,id))
 *  app_meta(key TEXT PK, value JSONB, updated_at)
 *
 * 映射规则：
 *  - doc 的数组集合 → records 表，一行一条记录（id 取 row.id，缺省用序号兜底）。
 *  - doc 的对象/标量键 → app_meta 表，一行一个键（counters / countersV2 / sessions / ...）。
 *  - 数组顺序与「空集合是否存在」这两件 JSON 有而行存储没有的信息，放在 app_meta 的
 *    保留键 `__order` 里（collection → [id...]），保持 load() 出来的 doc 与 store.json
 *    结构一致（含空集合）。
 */

const RECORDS_TABLE = 'records';
const META_TABLE = 'app_meta';
const META_ORDER_KEY = '__order';

// 只增不改删的集合：**永久豁免差量删除**。
// 背景：多写入方共用同一云库时，「以云端 id 为准做差量删除」会把别的进程刚写的行误判为残留
// 而静默删掉（本系统已实际发生：aud-033~036 四个编号被分配后行消失且无法从备份恢复）。
// audit / sealedPackages 在业务上没有任何合法删除路径——封存清空时 shared/flow.js:418 明确
// 「保留 groups / flowStates / audit / sealedPackages」——因此这里直接豁免删除分支，
// 既不损失任何既有语义，也从机制上杜绝这类丢失。
const APPEND_ONLY_COLLECTIONS = new Set(['audit', 'sealedPackages']);

// 分页/批量：单次 body 控制在 ~100KB 量级，避免网关限流与 URL 超长
const DEFAULT_PAGE_SIZE = 200;
const DEFAULT_ROW_BATCH = 60;
const DEFAULT_DEBOUNCE_MS = 100;
// 单次 delete().in(...) 的 id 数量上限（URL 长度 + 网关限制）
const DELETE_CHUNK = 200;
// 有限重试的退避序列（共 2 次重试：200ms、800ms）
const RETRY_DELAYS_MS = [200, 800];

export class CloudStoreError extends Error {
  constructor(message, { code = 'CLOUD_STORE_ERROR', phase = 'unknown', cause } = {}) {
    super(message);
    this.name = 'CloudStoreError';
    this.code = code;
    this.phase = phase;
    if (cause) this.cause = cause;
  }
}

const nowIso = () => new Date().toISOString();

function rowKey(row, index) {
  if (row && typeof row === 'object' && row.id !== undefined && row.id !== null) return String(row.id);
  return `#${index}`;
}

/**
 * 为集合内的行生成**唯一**存储键。
 *
 * 业务数据里存在重复 id 的极端情况（历史审计行出现过 aud-001 重复），而云端表以
 * (collection,id) 为主键，重复 id 会互相覆盖 → 静默丢行。此处对重复项追加 `#dup2`/`#dup3`
 * 后缀（与迁移脚本约定一致）：只影响存储键，`row.id` 原样保留，加载回来的 doc 与文件版逐字一致。
 */
function rowKeys(rows) {
  const seen = new Map();
  return (Array.isArray(rows) ? rows : []).map((row, i) => {
    const base = rowKey(row, i);
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}#dup${n}`;
  });
}

const json = (v) => JSON.stringify(v);

function emptyBaseline() {
  return { rows: new Map(), meta: new Map(), order: new Map() };
}

export class CloudStore {
  /**
   * @param {object} opts
   * @param {string} opts.endpoint            数据面基址（不含 /.cloud）
   * @param {string} opts.publishableKey      应用标识（非授权凭证，禁止下发前端日志）
   * @param {string} [opts.resourceId]        云资源 id（仅诊断用，SDK 不消费）
   * @param {Function} [opts.seedFactory]     空库首次播种工厂，默认 createSeed
   * @param {number} [opts.debounceMs]        flush() 防抖窗口，默认 100ms
   * @param {number} [opts.pageSize]          读分页大小
   * @param {number} [opts.rowBatch]          写批次行数
   * @param {Function} [opts.logger]          日志出口，默认 console
   * @param {object} [opts.database]          注入已构造的 database 模块（离线测试用；缺省走 SDK）
   */
  constructor({
    endpoint,
    publishableKey,
    resourceId = '',
    seedFactory = createSeed,
    debounceMs = DEFAULT_DEBOUNCE_MS,
    pageSize = DEFAULT_PAGE_SIZE,
    rowBatch = DEFAULT_ROW_BATCH,
    logger = console,
    database = null,
  } = {}) {
    if (!endpoint || typeof endpoint !== 'string') throw new CloudStoreError('缺少云端 endpoint 配置', { phase: 'config' });
    if (!publishableKey || typeof publishableKey !== 'string') throw new CloudStoreError('缺少云端 publishableKey 配置', { phase: 'config' });

    this.endpoint = endpoint.replace(/\/+$/, '');
    this.publishableKey = publishableKey;
    this.resourceId = resourceId || '';
    this.seedFactory = seedFactory;
    this.debounceMs = Number.isFinite(debounceMs) ? Math.max(0, debounceMs) : DEFAULT_DEBOUNCE_MS;
    this.pageSize = pageSize;
    this.rowBatch = rowBatch;
    this.logger = logger;

    this.data = null;
    this.seeded = false;

    this._cloud = null;
    this._db = database;
    this._baseline = emptyBaseline();
    // collection → Set<「我负责」的 id> = 加载时的行 ∪ 本进程写入的行。
    // 删除判定只看它：加载后别人新增的行永不删除；replace()/reset() 清空内容基线后旧行仍能被清掉。
    this._cloudIds = new Map();
    this._dirty = false;
    this._version = 0;
    this._timer = null;
    this._writing = false;
    this._chain = Promise.resolve();
    this._closed = false;
    this._writes = 0;
    this._lastError = null;
  }

  // JsonStore 兼容面：mode 供启动日志区分 cloud|file
  get mode() { return 'cloud'; }

  /** 是否还有未落盘的变更（退出护栏用）。 */
  get dirty() { return this._dirty || this._writing; }

  async _client() {
    if (this._db) return this._cloud || (this._cloud = { database: this._db });
    if (this._cloud) return this._cloud;
    let mod;
    try {
      mod = await import('@tencent-ai/workbuddy-cloud-sdk');
    } catch (e) {
      throw new CloudStoreError(
        '云端存储依赖未安装：请先执行 npm i @tencent-ai/workbuddy-cloud-sdk',
        { code: 'CLOUD_SDK_MISSING', phase: 'load', cause: e },
      );
    }
    try {
      this._cloud = mod.createWorkBuddyCloud({ endpoint: this.endpoint, publishableKey: this.publishableKey });
      this._db = this._cloud.database;
    } catch (e) {
      throw new CloudStoreError(`云端客户端初始化失败：${e.message}`, { code: 'CLOUD_CLIENT_INIT', phase: 'load', cause: e });
    }
    return this._cloud;
  }

  _fail(phase, what, error) {
    // SDK 错误形态有三种：PostgREST {code,message,details,hint}、OAuth {error,error_description}、
    // 网络异常 {kind,message}。逐类归一化，避免日志里出现 [object Object]。
    const e = error && typeof error === 'object' ? error : {};
    const code = e.code || e.kind || e.error || 'CLOUD_ERROR';
    const detail = e.message || e.error_description || e.msg || e.details || e.hint
      || (typeof error === 'string' ? error : JSON.stringify(error));
    return new CloudStoreError(`云端${what}失败（${code}）：${detail}`, { code, phase });
  }

  // ---------------------------------------------------------------- 读

  /**
   * 有限重试（读与写共用）：仅对「凭据校验抖动」和「网络类错误」重试，指数退避 2 次（200ms / 800ms）。
   *
   * 实况：数据面偶发 401 `invalid_client`（同一 key、同一配置，重试即好），以及 fetch failed /
   * 连接重置。这类错误重试可恢复；而 `DATABASE_42501`（权限）、`DATABASE_23505`（唯一键冲突）
   * 这类业务错重试无用、还会掩盖问题，**必须原样抛出**。
   *
   * 日志只含「操作名 + 错误码/原因 + 第几次重试」，绝不含 endpoint / key / token。
   */
  _isRetriable(e) {
    const code = String((e && e.code) || '');
    if (/^DATABASE_/.test(code)) return false;                 // 42501 / 23505 等业务错：不重试
    if (code === 'invalid_client') return true;                // 凭据校验侧瞬时拒绝
    const msg = String((e && e.message) || '');
    return code === 'CLOUD_ERROR' || code === 'network'
      || /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network/i.test(msg);
  }

  async _retryRequest(what, fn) {
    const delays = RETRY_DELAYS_MS;
    let last;
    let retried = 0;
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await fn();
      } catch (e) {
        last = e;
        if (attempt >= delays.length || !this._isRetriable(e)) break;
        retried = attempt + 1;
        const code = String((e && e.code) || 'network');
        this.logger.warn(`[cloud-store] ${what} 失败（${code}），第 ${retried}/${delays.length} 次重试，${delays[attempt]}ms 后`);
        await new Promise((r) => setTimeout(r, delays[attempt]));
      }
    }
    if (retried > 0) {
      throw new CloudStoreError(`${last.message}（已重试 ${retried} 次后放弃）`, {
        code: (last && last.code) || 'CLOUD_ERROR',
        phase: (last && last.phase) || 'unknown',
        cause: last,
      });
    }
    throw last;
  }

  async _fetchRows() {
    return this._retryRequest('读取 records', async () => {
      const out = [];
      let from = 0;
      for (;;) {
        const { data, error } = await this._db
          .from(RECORDS_TABLE)
          .select('collection,id,data')
          .order('collection', { ascending: true })
          .order('id', { ascending: true })
          .range(from, from + this.pageSize - 1);
        if (error) throw this._fail('load', '读取 records', error);
        const page = Array.isArray(data) ? data : [];
        out.push(...page);
        if (page.length < this.pageSize) break;
        from += this.pageSize;
      }
      return out;
    });
  }

  async _fetchMeta() {
    return this._retryRequest('读取 app_meta', async () => {
      const { data, error } = await this._db
        .from(META_TABLE)
        .select('key,value')
        .order('key', { ascending: true });
      if (error) throw this._fail('load', '读取 app_meta', error);
      return Array.isArray(data) ? data : [];
    });
  }

  /**
   * 从云端装载全量数据。失败一律抛出（绝不静默降级为空库，避免「数据看起来丢了」）。
   */
  async load() {
    await this._client();
    const [rows, metas] = await Promise.all([this._fetchRows(), this._fetchMeta()]);

    if (rows.length === 0) {
      // 空库首次播种（幂等）：写入后即为真源，不覆盖任何既有行（此时本就没有行）
      const seed = ensureV2Collections(this.seedFactory());
      this.data = seed;
      this._baseline = emptyBaseline();
      this._dirty = true;
      await this._drain();
      this.seeded = true;
      this.logger.log(`[cloud-store] seeded to cloud · ${this._countRows(seed)} rows / ${Object.keys(seed).length} keys`);
      return this.data;
    }

    const orderMeta = metas.find((m) => m && m.key === META_ORDER_KEY);
    const order = orderMeta && orderMeta.value && typeof orderMeta.value === 'object' ? orderMeta.value : null;
    // 迁移数据没有 __order 时，用种子骨架的原始顺序兜底（行存储本身不保序），
    // 使首次加载即贴近 store.json 的数组顺序；未知 id 追加在后并按 id 排序。
    const seedDoc = ensureV2Collections(this.seedFactory());

    const doc = {};
    const byCol = new Map();
    this._cloudIds = new Map();
    for (const r of rows) {
      if (!r || !r.collection) continue;
      const col = String(r.collection);
      if (!byCol.has(col)) byCol.set(col, []);
      byCol.get(col).push(r);
      if (!this._cloudIds.has(col)) this._cloudIds.set(col, new Set());
      this._cloudIds.get(col).add(String(r.id)); // 云端真实存储键（含 #dup2）
    }

    // 空集合也要落到 doc 里（JSON 能表达「有键但为空」，行存储不能）
    for (const col of Object.keys(order || {})) if (!byCol.has(col)) byCol.set(col, []);

    for (const [col, list] of byCol) {
      const actualIds = list.map((r) => String(r.id)).sort();
      const manifest = order && Array.isArray(order[col]) ? order[col].map(String) : null;
      // manifest 只有在「与该集合实际 id 集合完全一致」时才可信。
      // 不一致 = 行被外部删/加过（人工清理、迁移重跑），此时按种子顺序兜底重排，
      // 之后立刻把重排结果回写成新 manifest（见 _staleOrderInfo + _drain）。
      const usable = manifest && manifest.length === actualIds.length
        && manifest.slice().sort().every((x, i) => x === actualIds[i]);

      let rank = null;
      if (usable) rank = new Map(manifest.map((id, i) => [id, i]));
      else if (Array.isArray(seedDoc[col])) rank = new Map(seedDoc[col].map((row, i) => [String(row && row.id), i]));

      if (rank) {
        list.sort((a, b) => {
          const ra = rank.has(String(a.id)) ? rank.get(String(a.id)) : Number.MAX_SAFE_INTEGER;
          const rb = rank.has(String(b.id)) ? rank.get(String(b.id)) : Number.MAX_SAFE_INTEGER;
          return ra === rb ? String(a.id).localeCompare(String(b.id)) : ra - rb;
        });
      }
      doc[col] = list.map((r) => r.data);
    }

    for (const m of metas) {
      if (!m || m.key === META_ORDER_KEY) continue;
      doc[m.key] = m.value;
    }

    // 兜底：manifest 缺失时，用种子骨架补齐已知数组集合，避免引擎读到 undefined
    for (const [k, v] of Object.entries(seedDoc)) {
      if (Array.isArray(v) && !(k in doc)) doc[k] = [];
    }

    this.data = doc;
    this._baseline = this._snapshotBaseline(doc, order);

    // __order 自愈：行被外部删除（人工清理、别的进程、迁移重跑）后，manifest 会残留已不存在的 id。
    // 若不修正，前端按 manifest 渲染会得到幽灵/空行。此处以「云端实际存在的行」为准重算并回写。
    const stale = this._staleOrderInfo(doc, order);
    this._dirty = false;
    if (stale.stale) {
      this._dirty = true;
      await this._drain();
      this.logger.log(`[cloud-store] __order 已重算：移除 ${stale.removed} 个失效 id，补入 ${stale.added} 个缺失 id`);
    }
    return this.data;
  }

  /** 比较「云端 manifest」与「实际加载出的集合 id 序列」，判断是否需要重写 __order。 */
  _staleOrderInfo(doc, storedOrder) {
    const info = { stale: false, removed: 0, added: 0 };
    for (const [col, v] of Object.entries(doc || {})) {
      if (!Array.isArray(v)) continue;
      const ids = rowKeys(v);
      const prev = storedOrder && Array.isArray(storedOrder[col]) ? storedOrder[col].map(String) : null;
      if (!prev) { info.stale = true; info.added += ids.length; continue; }
      if (prev.length === ids.length && prev.every((x, i) => x === ids[i])) continue;
      info.stale = true;
      const curSet = new Set(ids);
      const prevSet = new Set(prev);
      info.removed += prev.filter((x) => !curSet.has(x)).length;
      info.added += ids.filter((x) => !prevSet.has(x)).length;
    }
    // manifest 里有、doc 里已不存在的集合
    for (const col of Object.keys(storedOrder || {})) {
      if (Array.isArray(doc[col])) continue;
      info.stale = true;
      if (Array.isArray(storedOrder[col])) info.removed += storedOrder[col].length;
    }
    return info;
  }

  // ---------------------------------------------------------------- 写

  /** 当前 doc 的行数（数组集合元素总数）与集合数，供启动日志做「云端 vs 本地」对照。 */
  rowCount() { return this._countRows(this.data); }

  collectionCount() {
    let n = 0;
    for (const v of Object.values(this.data || {})) if (Array.isArray(v)) n += 1;
    return n;
  }

  _countRows(doc) {
    let n = 0;
    for (const v of Object.values(doc || {})) if (Array.isArray(v)) n += v.length;
    return n;
  }

  /**
   * 内容基线 + 顺序基线。
   *
   * order 基线必须记录**云端 manifest 的真实内容**（而不是加载后排序出来的顺序），
   * 否则「manifest 残留失效 id」这种情况会被误判为「无变化」，永远不触发重写。
   */
  _snapshotBaseline(doc, storedOrder) {
    const base = emptyBaseline();
    for (const [k, v] of Object.entries(doc || {})) {
      if (Array.isArray(v)) {
        const m = new Map();
        const keys = rowKeys(v);
        v.forEach((row, i) => m.set(keys[i], json(row)));
        base.rows.set(k, m);
      } else {
        base.meta.set(k, json(v));
      }
    }
    if (storedOrder && typeof storedOrder === 'object') {
      for (const [k, ids] of Object.entries(storedOrder)) {
        if (Array.isArray(ids)) base.order.set(k, ids.map(String).join('\u0001'));
      }
    }
    return base;
  }

  /** 同步签名：置脏 + 防抖。返回 undefined（与 JsonStore.flush 一致）。 */
  flush() {
    if (this._closed) return;
    this._dirty = true;
    this._version += 1;
    this._schedule();
  }

  _schedule() {
    if (this._closed || this._timer || this._writing) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this._drain().catch((e) => {
        this._lastError = e;
        this.logger.error(`[cloud-store] 写回失败，保留脏标记（下次 flush 自动重试）：${e.message}`);
      });
    }, this.debounceMs);
  }

  /** 强制落盘：取消防抖、等待在途写、直到不再有脏数据。失败抛出。 */
  async flushNow() {
    if (!this.data) return;
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (!this._dirty && !this._writing) return;
    await this._drain();
    if (this._dirty) await this._drain();
  }

  _drain() {
    const prev = this._chain;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    this._chain = prev.then(() => gate, () => gate);

    const run = (async () => {
      await prev.catch(() => {});
      try {
        let pass = 0;
        while (this._dirty && pass < 10 && !this._closed) {
          pass += 1;
          const version = this._version;
          this._dirty = false;
          this._writing = true;
          try {
            await this._writeDiff();
          } catch (e) {
            this._dirty = true;
            this._lastError = e;
            throw e;
          } finally {
            this._writing = false;
          }
          if (this._version === version) break; // 写期间无新变更
          this._dirty = true;
        }
      } finally {
        release(); // gate 永不变 reject：后续 _drain 不会因本次失败而断链
        if (this._dirty && !this._closed) this._schedule();
      }
    })();

    return run;
  }

  async _writeDiff() {
    const doc = this.data || {};
    const upserts = [];
    const deletes = [];
    const metaUpserts = [];
    const nextOrder = new Map();
    const seenCols = new Set();

    for (const [col, val] of Object.entries(doc)) {
      if (!Array.isArray(val)) {
        const prev = this._baseline.meta.get(col);
        const cur = json(val);
        if (prev !== cur) metaUpserts.push({ key: col, value: val, updated_at: nowIso() });
        continue;
      }
      seenCols.add(col);
      const base = this._baseline.rows.get(col) || new Map();
      const ids = rowKeys(val);
      nextOrder.set(col, ids.join('\u0001'));

      const current = new Set(ids);
      for (let i = 0; i < val.length; i += 1) {
        const row = val[i];
        const id = ids[i];
        const cur = json(row);
        if (base.get(id) !== cur) upserts.push({ collection: col, id, data: row, updated_at: nowIso() });
      }
      // ── 残留清理的所有权判定（数据安全红线）────────────────────────────────
      // 只允许删除「我负责的行」：加载基线里存在的 id ∪ 本进程写入过的 id。
      // 加载之后由**别的写入方**新增的行不在 _cloudIds 里 → 永不删除，
      // 否则并发场景下会把别人刚写的审计/业务行当残留静默删掉（合规风险）。
      //
      // 为什么不能只看「加载基线」：本进程 新建→删除 的行不在基线里，
      // 若按纯基线判定就永远删不掉，会变成幽灵行。故所有权 = 基线 ∪ 自有写入。
      const owned = APPEND_ONLY_COLLECTIONS.has(col) ? null : (this._cloudIds.get(col) || new Set());
      if (owned) for (const id of owned) if (!current.has(id)) deletes.push({ collection: col, id });
    }
    // 整个集合从 doc 中消失（仅 replace/import 时出现）：同样只清自己负责的行
    for (const [col, owned] of this._cloudIds) {
      if (seenCols.has(col)) continue;
      if (APPEND_ONLY_COLLECTIONS.has(col)) continue; // 只增集合：整集合消失也不删（append-only 底线）
      for (const id of owned) deletes.push({ collection: col, id });
      this._baseline.order.delete(col);
    }

    // 顺序/manifest 变更 → 单行 app_meta
    let orderChanged = false;
    const orderObj = {};
    for (const [col, sig] of nextOrder) orderObj[col] = sig === '' ? [] : sig.split('\u0001');
    if (Object.keys(orderObj).length) {
      const prevOrder = {};
      for (const [col, sig] of this._baseline.order) prevOrder[col] = sig === '' ? [] : sig.split('\u0001');
      if (json(prevOrder) !== json(orderObj)) {
        metaUpserts.push({ key: META_ORDER_KEY, value: orderObj, updated_at: nowIso() });
        orderChanged = true;
      }
    }

    if (!upserts.length && !deletes.length && !metaUpserts.length) return;

    // ① 删除（先删后写，避免同 id 的 delete/upsert 竞争）：按集合聚合成 `.in('id', [...])`，每批 ≤200
    if (deletes.length) {
      const byCol = new Map();
      for (const { collection, id } of deletes) {
        if (!byCol.has(collection)) byCol.set(collection, []);
        byCol.get(collection).push(id);
      }
      for (const [col, ids] of byCol) {
        for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
          const ownedSet = this._cloudIds.get(col);
          // 二次保险：执行前再过滤一次，任何不在「我负责」集合里的 id 都不会进入 delete 语句
          const chunk = ids.slice(i, i + DELETE_CHUNK).filter((id) => ownedSet && ownedSet.has(id));
          if (!chunk.length) continue;
          const what = `清理 ${col} 残留行（${chunk.length} 行）`;
          await this._retryRequest(what, async () => {
            const { error } = await this._db.from(RECORDS_TABLE).delete().eq('collection', col).in('id', chunk);
            if (error) throw this._fail('write', what, error); // 在重试回调内抛出，重试机制才能看到
            return null;
          });
          for (const id of chunk) ownedSet.delete(id);
          const base = this._baseline.rows.get(col);
          if (base) for (const id of chunk) base.delete(id);
        }
      }
    }

    // ② 行 upsert（分批）
    for (let i = 0; i < upserts.length; i += this.rowBatch) {
      const batch = upserts.slice(i, i + this.rowBatch);
      const what = `写入 records（${batch.length} 行）`;
      await this._retryRequest(what, async () => {
        const { error } = await this._db.from(RECORDS_TABLE).upsert(batch, { onConflict: 'collection,id' });
        if (error) throw this._fail('write', what, error);
        return null;
      });
      for (const row of batch) {
        if (!this._baseline.rows.has(row.collection)) this._baseline.rows.set(row.collection, new Map());
        this._baseline.rows.get(row.collection).set(row.id, json(row.data));
        if (!this._cloudIds.has(row.collection)) this._cloudIds.set(row.collection, new Set());
        this._cloudIds.get(row.collection).add(row.id);
      }
    }

    // ③ meta upsert：只含「本批有变更的键」，逐 key 独立成行，绝不整表/整键覆盖无关数据
    //
    // 【根因去重 2026-12-04（数据层评审发现）】_drain() 会在两处对同一 key 生成 metaUpserts：
    //   ① 遍历 doc 非数组键时把 __order 当普通元数据收进去
    //   ② 依内存数组顺序【自动重建】__order 再 push 一次
    // 同 key 在一条 upsert 语句里出现两次 → Postgres 抛
    //   DATABASE_21000: ON CONFLICT DO UPDATE command cannot affect row a second time
    //
    // 此前是在三个「调用方」各自剥离 __order 来绕（replace() / 备份 / 还原），
    // 那是把根因推到多处各挡一次——第 4 个调用点出现时必炸。
    // 这里做一次按 key 去重，从源头消除这一类失败；调用方的剥离保留作纵深防御。
    // 语义：后面的覆盖前面的（与 upsert 的最终结果一致，只是不会再撞唯一约束）。
    const metaFinal = metaUpserts.length ? [...new Map(metaUpserts.map((m) => [m.key, m])).values()] : [];
    if (metaFinal.length) {
      const what = `写入 app_meta（${metaFinal.length} 行）`;
      await this._retryRequest(what, async () => {
        const { error } = await this._db.from(META_TABLE).upsert(metaFinal, { onConflict: 'key' });
        if (error) throw this._fail('write', what, error);
        return null;
      });
      for (const row of metaFinal) {
        if (row.key === META_ORDER_KEY) continue;
        this._baseline.meta.set(row.key, json(row.value));
      }
      if (orderChanged) {
        this._baseline.order = new Map(nextOrder);
      }
    }

    this._writes += 1;
  }

  // ---------------------------------------------------------------- JsonStore 兼容面

  replace(next) {
    // 【根因防御 2026-12-04】replace 必须剔除 __order，否则任何调用方传入
    // 「含 __order 的完整快照」（/api/admin/export 的产物、本项目 backup_cloud_snapshot.mjs 的产物
    // 都含该键）都会触发 Postgres DATABASE_21000：
    //   ON CONFLICT DO UPDATE command cannot affect row a second time
    //
    // 原因：_drain() 会在两处对同一 key 生成 metaUpserts ——
    //   ① 遍历 doc 的非数组键时，把 __order 当普通元数据收进去（第 ~499 行）
    //   ② 依内存数组顺序【自动重建】__order 再 push 一次（第 ~540 行）
    // 同 key 在一条 upsert 语句出现两次 → 唯一约束冲突。
    //
    // 语义上 __order 本就该由 _drain 依据数组顺序重建，不属于「业务数据」，
    // 从 next 中剥离不损失任何信息（数组本身的顺序已承载全部顺序语义）。
    // 放在这里而非各调用方，是为了让「导出→导入」「备份→还原」「reset」等
    // 所有路径天然免疫，后续新增调用点也不会再次踩坑。
    //
    // 【第二条防御 2026-12-04】同时剥离 __meta：
    // backup_cloud_snapshot.mjs 现在把 __order 收在 __meta 容器里（而非顶层），
    // 目的是让备份产物「天生不带触发 21000 的形状」。__meta 是备份脚本自用的元信息容器，
    // 不是云端 app_meta 的真实业务键，不应被写进库（否则会多出一行无意义的 app_meta）。
    const doc = clone(next);
    if (doc && typeof doc === 'object' && !Array.isArray(doc)) {
      delete doc[META_ORDER_KEY];
      delete doc.__meta;
    }
    this.data = ensureV2Collections(doc);
    this._baseline = emptyBaseline(); // 全量重写：所有行重新 upsert，旧行按 diff 删除
    this.flush();
    return this.data;
  }

  reset() {
    // 与 replace 同理防御：种子若含 __order 会触发 DATABASE_21000。
    // 当前 createSeed/createV2Seed 均不含该键（已实测），此处为未来防御，
    // 保证「种子演进时新增 __order」也不会炸。
    const doc = this.seedFactory();
    if (doc && typeof doc === 'object' && !Array.isArray(doc)) delete doc[META_ORDER_KEY];
    this.data = ensureV2Collections(doc);
    this._baseline = emptyBaseline();
    this.flush();
    return this.data;
  }

  snapshot() { return clone(this.data); }

  /** 停止防抖并等待在途写；用于进程退出（注意：必须在置 closed 之前完成落盘）。 */
  async close() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    try { await this.flushNow(); } catch { /* 退出阶段失败只记录 */ }
    this._closed = true;
  }
}
