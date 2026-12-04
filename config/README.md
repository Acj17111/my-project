# config/ 说明

## cloud.json

`shared/cloud_store.js` 的唯一配置来源，**只在服务端 `server/index.js` 启动阶段读取**，
不会被 `public/` 下的任何静态资源加载（`public/` 只由 `serveStatic` 提供文件，不含本目录）。
若该文件缺失，服务自动回落文件持久化（`data/store.json`），行为与改造前一致。

字段：

| 字段 | 含义 |
| --- | --- |
| `enabled` | `true` 时默认走云数据库；`false` 时需显式 `OPS_STORE=cloud` 才启用 |
| `applicationId` | 云应用 ID（诊断用） |
| `endpoint` | 数据面基址（`/.cloud/**` 同源前缀） |
| `publishableKey` | 应用标识，`wbpk_{appId}_{random}` |
| `resourceId` | 云数据库资源 ID（诊断用，SDK 不消费） |

> **publishableKey 为应用标识而非授权凭证，授权边界在服务端；不要下发到前端。**
>
> 它只回答「这是哪个应用」，本身不携带任何权限；真正的读写权限由云端资源与
> 服务端凭据决定。即使它出现在前端产物里也不会提权，但仍不应下发或写入日志——
> 启动日志只打印 `store: cloud|file`，绝不打印 endpoint / key。

## 运行开关

```bash
OPS_STORE=cloud npm start     # 强制云端（配置缺失直接报错退出，不静默降级）
OPS_STORE=file  npm start     # 强制文件持久化（含配置存在时）
npm start                     # 按 cloud.json 的 enabled 决定
OPS_FLUSH_DEBOUNCE_MS=200     # 可选：调整写回防抖窗口（默认 100ms）
```

## 运行前提（重要）

**单实例部署**。`app_meta` 的每个键（`sessions` / `counters` / `accounts` …）是一整块 JSONB，
多实例各自「读-改-写」会互相覆盖（表现为会话偶发失效、计数器回退）。当前沙箱是单容器单实例，
已按此前提验证。

多副本部署前必须改造：把 `sessions` 拆成独立行（`collection='sessions', id=<token>`）、
`counters` 改为带条件的原子自增（RPC / `update ... where value->>k = old`），
否则只能接受「偶发丢更新」。

CloudStore 内部已保证**单进程内**所有写回串行（同一时刻只有一个 in-flight write），
并按 diff 只写变更行 + 清理残留行（删除操作在云端真实生效，不会留幽灵行）。

## cloud.example.json

脱敏模板，用于新环境初始化：复制为 `cloud.json` 并填入真实值。

## 运行模式与测试

- **测试环境强制文件模式**（`NODE_TEST_CONTEXT` / `NODE_ENV=test`），优先级高于 `OPS_STORE` 与 `enabled`，防止 `npm test` 写入共享云库；确需测试连云须同时设 `OPS_STORE=cloud` 与 `OPS_ALLOW_CLOUD_IN_TESTS=1`（双开关）。
- 日常启动：`npm start` 按本文件 `enabled` 决定；要显式指定用 `OPS_STORE=cloud` / `OPS_STORE=file`（后者可把本地开发钉死在文件模式）。
- 写入采用 100ms 防抖 + 退出护栏（SIGINT/SIGTERM/beforeExit 先 `flushNow`）；`kill -9` 或断电最多丢最后一个窗口内的写。
- **单进程部署**：多副本会互相覆盖 `sessions` / `counters`（`app_meta` 为整键覆盖）。
- 切云前后对账（只读，不写云端、不监听端口）：
  `OPS_STORE=cloud OPS_STORE_REPORT=1 node server/index.js` → 打印逐集合「云端 / 本地 / 差异」表，全一致 exit 0，有分歧 exit 2。
