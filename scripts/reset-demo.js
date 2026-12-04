import { fileURLToPath } from 'node:url';
import { JsonStore, createSeed } from '../shared/store.js';

const dataDir = fileURLToPath(new URL('../data/', import.meta.url));
const store = new JsonStore(dataDir, createSeed);
const data = store.reset();
console.log('已恢复演示数据');
console.log(`  用户 ${data.users.length} 个 / 项目 ${data.projects.length} 个 / 材料 ${data.materials.length} 条`);
console.log('  旧数据已备份为 data/store.backup.json');
console.log('  管理员 admin / Admin@12345；其余演示账号 Demo@12345');
