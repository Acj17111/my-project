/**
 * scripts/reset-demo.js · 把演示数据整份重置为种子（npm run reset:demo）
 *
 * ⚠️ 本脚本会**修改数据**：`store.reset()` → `flush()` 会把 data/store.json
 *    整份覆盖成 createSeed() + ensureV2Collections() 的种子内容，
 *    演示期间造的业务数据（项目组、档案、私信、审计……）全部丢失。
 *    目标是仓库内 data/ 目录，不是临时目录。
 *
 * 还原路径：`flush()` 覆盖前会先把原文件备份为 **data/store.backup.json**
 *    （shared/store.js:91-95）。需要回滚时：停服务 →
 *    `cp data/store.backup.json data/store.json` → 重启服务，即恢复原状。
 *    ⚠️ 备份只有一份，连续 reset 两次会把备份也换成种子，回滚机会只有一次。
 */
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { JsonStore, createSeed } from '../shared/store.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const PORT = Number(process.env.PORT) || 4174;

/** 探测服务是否在监听（只连不发数据，2s 超时） */
function isServing(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1' });
    const done = (v) => { sock.destroy(); resolve(v); };
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.setTimeout(2000, () => done(false));
  });
}

if (await isServing(PORT)) {
  // 服务只在启动时 load 一次，之后全走内存（server/index.js 无 fs.watch）。
  // 所以重置磁盘文件对它不生效，而且它下一次写操作会把内存里的旧数据整体 flush 回来，
  // 覆盖掉刚重置的结果——「跑完提示已恢复，实际什么都没变，之后还被反噬」。
  console.error(`\n⚠️  检测到 127.0.0.1:${PORT} 有服务在运行，重置不会生效：`);
  console.error('   1. 服务在启动时已把 store.json 读入内存，之后不再读文件');
  console.error('   2. 它下一次写操作会把内存里的旧数据写回，覆盖本次重置');
  console.error(`\n   请先停服务，再重新执行本命令；或改用 POST /api/admin/reset（服务内重置，会自愈 v2 集合）。\n`);
  process.exit(1);
}

const dataDir = fileURLToPath(new URL('../data/', import.meta.url));
const store = new JsonStore(dataDir, createSeed);
const data = store.reset();
console.log('已恢复演示数据');
console.log(`  v1：用户 ${data.users.length} 个 / 项目 ${data.projects.length} 个 / 材料 ${data.materials.length} 条`);
// v2 也要报：原先只打印 v1，30 个项目组是否恢复完全看不出来——
// 排查「reset 后业务数据全没了」时，这个提示本身就是误导来源。
console.log(`  v2：项目组 ${(data.groups || []).length} 个 / 组账号 ${(data.groupAccounts || []).length} 个 / 流程状态 ${(data.flowStates || []).length} 条`);
console.log('  旧数据已备份为 data/store.backup.json');
console.log(`  管理员 admin / ${ADMIN_PASSWORD}；其余演示账号 ${DEMO_PASSWORD}`);
