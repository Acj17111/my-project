/**
 * 演示账号口令的统一入口。
 *
 * 为什么需要这个文件：
 *   口令真源在 shared/seed.js:147-148。这两个常量在 2026-12-14 之前没有 export，
 *   导致全仓 57 个文件各自复制字面量（共 191 处、命名分裂成 11 种，
 *   因为每次手抄都可能抄错或换个名字）。此模块是唯一允许消费口令的入口。
 *   同日已给 seed.js 的两个常量补上 export（只加前缀，值未动），
 *   但「消费必须走本模块」这条约束不变 —— 因为只有这里包了 env 覆盖层。
 *
 * 优先级：环境变量 > shared/seed.js 常量
 *   设 DEMO_PASSWORD / ADMIN_PASSWORD 可临时覆盖（用于改密演练与 CI），
 *   不设则回落到 seed.js 的权威值。
 *
 * 为什么 env 读取放在这个新文件、而不放进 seed.js：
 *   seed.js 被 shared/store.js 引用，属于服务端启动链路。让 seed.js 保持纯函数
 *   （createSeed() 可重复调用、第二次调用结果与第一次逐字节相同）很重要 ——
 *   它被大量快照/幂等类测试依赖。一旦把 process.env 读进 seed.js，同一个进程里
 *   两次 createSeed() 的结果就会随「调用时刻的 env」变化，这种不确定性极难排查。
 *   所以：seed.js 只负责「官方默认值」，env 覆盖这一层不确定性留在本模块，
 *   由显式 import 它的调用方承担。
 *
 * 使用约束（供后续批次遵循）：
 *   1. 业务代码与测试**不得**再写口令字面量，一律 import 本模块；
 *   2. 需要「不设 env 的原始值」时，import shared/seed.js 而不是本模块
 *      （本模块的值可能已被 env 覆盖，测「默认值」用它会把覆盖误判成默认）。
 */

import {
  DEMO_PASSWORD as SEED_DEMO_PASSWORD,
  ADMIN_PASSWORD as SEED_ADMIN_PASSWORD,
} from './seed.js';

/**
 * 环境变量覆盖后的业务演示口令。
 *
 * 用 `||` 而不是 `??`：空字符串按下「未设置」处理。CI 里常见 `DEMO_PASSWORD=`
 * 这种空赋值，它显然不是「把口令改成空串」的意图，回落默认值才符合预期。
 * @type {string}
 */
export const DEMO_PASSWORD = process.env.DEMO_PASSWORD || SEED_DEMO_PASSWORD;

/**
 * 环境变量覆盖后的管理员口令。语义同 {@link DEMO_PASSWORD}。
 * @type {string}
 */
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || SEED_ADMIN_PASSWORD;

/**
 * 六角色账号矩阵。用于替代全仓 6 份完全同构的重复定义：
 *   tests/test_archive_matrix_v2.mjs:45-50
 *   tests/test_window_acl_subpaths_v2.mjs:26-31
 *   tests/test_online_smoke.mjs:45-50
 *   tests/test_screen_acl_v2.mjs:117-122
 *   scripts/verify_release.mjs:92-97
 *   scripts/verify_screens_empty_state.mjs:34-37
 *
 * 键名固定为 6 个大写角色码（顺序无关，调用方一律按键取值，不要按键序取）。
 * 原定义的取值是 `[username, password]` 数组，这里改成具名对象：
 * 数组形式让 `ACCOUNTS.ADMIN[1]` 这种写法遍地都是，读代码的人无法一眼看出
 * 下标 1 是口令；具名后 `DEMO_ACCOUNTS.ADMIN.password` 自解释，也顺带
 * 消除了「6 份定义里某一份把下标写反」的可能。
 *
 * @type {Readonly<Record<string, {username: string, password: string}>>}
 */
export const DEMO_ACCOUNTS = {
  ADMIN: { username: 'admin', password: ADMIN_PASSWORD },
  OWNER: { username: 'own001', password: DEMO_PASSWORD },
  DESIGN: { username: 'des001', password: DEMO_PASSWORD },
  SUPERVISOR: { username: 'sup001', password: DEMO_PASSWORD },
  SUPPLIER: { username: 'mat001', password: DEMO_PASSWORD },
  CONTRACTOR: { username: 'con001', password: DEMO_PASSWORD },
};
