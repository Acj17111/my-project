import { fileURLToPath } from 'node:url';
import { JsonStore, createSeed } from '../shared/store.js';

const dataDir = fileURLToPath(new URL('../data/', import.meta.url));
const store = new JsonStore(dataDir, createSeed);
const data = store.reset();
console.log('已恢复演示数据');
console.log(`  v1：用户 ${data.users.length} 个 / 项目 ${data.projects.length} 个 / 材料 ${data.materials.length} 条`);
// v2 也要报：原先只打印 v1，30 个项目组是否恢复完全看不出来——
// 排查「reset 后业务数据全没了」时，这个提示本身就是误导来源。
console.log(`  v2：项目组 ${(data.groups || []).length} 个 / 组账号 ${(data.groupAccounts || []).length} 个 / 流程状态 ${(data.flowStates || []).length} 条`);
console.log('  旧数据已备份为 data/store.backup.json');
console.log('  管理员 admin / Admin@12345；其余演示账号 Demo@12345');
