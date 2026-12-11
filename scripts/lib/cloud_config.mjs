/**
 * scripts/lib/cloud_config.mjs
 * config/cloud.json 的唯一读取与校验入口（只读模块）
 *
 * ---------------------------------------------------------------------------
 * 一、这个模块解决什么问题
 * ---------------------------------------------------------------------------
 * scripts/ 下曾有 **4 份 readConfig()**，逻辑完全相同（读文件 → 校验两个必填字段），
 * 只有错误文案有细微分叉：
 *
 *   · scripts/backup_cloud_snapshot.mjs            :42
 *   · scripts/migrate_m3_seats.mjs                 :75
 *   · scripts/repair_budget_currentbook_20261205.mjs :53
 *   · scripts/restore_cloud_snapshot.mjs           :67
 *
 * 其中 backup_cloud_snapshot 与 migrate_m3_seats 的文案带「，无法确定云端连接参数」，
 * 另两份没有 —— 这就是**文案已经开始各自演化的证据**。
 * 更关键的是校验条件：现在是「endpoint + publishableKey」两个必填。
 * 若将来云端配置增加必填项（例如 applicationId、region），
 * 就要在 4 个地方同时改；漏一处 → 那个脚本带着不完整配置连上去，
 * 报出来的错可能是 SDK 内部的怪异错误，而不是「配置缺 X」。
 *
 * ---------------------------------------------------------------------------
 * 二、接口（只读，无副作用）
 * ---------------------------------------------------------------------------
 *   CLOUD_CONFIG_PATH     常量：<项目根>/config/cloud.json 的绝对路径
 *   readCloudConfig()     读并校验配置，返回对象；失败**抛异常**
 *
 * 【返回值形状】config/cloud.json 形如：
 *   { endpoint: "https://...", publishableKey: "sb_publishable_...", applicationId?: "..." }
 *   返回**整个对象**，不做裁剪 —— 各脚本可能用到不同字段（applicationId 只有部分脚本要）。
 *
 * ---------------------------------------------------------------------------
 * 三、⚠️ 与 service_pid.mjs 的关键差异：失败时**抛异常**，不返回 null
 * ---------------------------------------------------------------------------
 * service_pid 的「文件不存在」是**正常状态**（服务没启动），所以返回 null 让调用方
 * 自己决定怎么提示。
 *
 * 但 cloud.json 不存在是**异常状态**：没有云端连接参数，备份/迁移/还原/修复
 * 全部无法进行，而且这些又都是**改数据的高危脚本**。
 * 此时静默返回 null 会迫使每个调用方各写一遍「if (!cfg) 报错退出」，
 * 漏写一处 → 脚本带着 undefined 继续跑，报错点漂移到 SDK 深处。
 * 所以这里**直接抛异常**，让错误在最接近源头的地方终止程序。
 *
 * 【异常必须携带可操作信息】四份原实现的文案其实已经不错（指出路径 + 指出缺哪个字段），
 * 本模块保留这个优点并统一：错误信息里同时给「路径」和「缺什么」。
 *
 * ---------------------------------------------------------------------------
 * 四、⚠️ 本模块只读，禁止在此增加写操作
 * ---------------------------------------------------------------------------
 * 引用方覆盖 backup / migrate / repair / restore 四类脚本，其中 restore 会
 * **全量覆盖云端数据**。若本模块哪天被加了写操作（比如「配置不存在就创建一份默认的」），
 * 等于给这四个高危脚本凭空增加了「意外改本地文件」的能力。
 *
 * 因此本文件的全部文件系统调用只允许：readFileSync / existsSync / path.join。
 *
 * ---------------------------------------------------------------------------
 * 五、为什么不做「缺字段时补默认值」
 * ---------------------------------------------------------------------------
 * 想过给 endpoint 加默认 `http://127.0.0.1` 之类。**明确不做**：
 * 这些脚本会连**线上**库。默认值一旦猜错（例如误连本地），
 * 备份会备出空库、还原会把空库推到线上。宁可硬失败，也不要「看起来能跑」。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 项目根。本文件位于 <root>/scripts/lib/，故上溯两级。
 * 与 service_pid.mjs 同一算法 —— 两个模块都在 lib/ 下，层级一致。
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** config/cloud.json 的绝对路径。导出供需要显示路径的调用方使用。 */
export const CLOUD_CONFIG_PATH = path.join(ROOT, 'config', 'cloud.json');

/** 必填字段。加字段时**只改这一处**，四个调用方自动生效。 */
const REQUIRED_FIELDS = ['endpoint', 'publishableKey'];

/**
 * 读取并校验云端配置。
 *
 * @param {string} [file=CLOUD_CONFIG_PATH] 可指定其他路径（仅用于测试）
 * @returns {{endpoint:string, publishableKey:string, applicationId?:string, [k:string]:unknown}}
 * @throws {Error} 文件不存在 / JSON 损坏 / 缺必填字段 —— 三种都抛，不做降级
 */
export function readCloudConfig(file = CLOUD_CONFIG_PATH) {
  // ── ① 文件存在性 ──
  // 不用 try 包住 readFileSync 去区分 ENOENT：显式 existsSync 能给出更准的提示
  // （原四份实现都是这么写的，保持行为一致）。
  if (!fs.existsSync(file)) {
    throw new Error(`未找到 ${file}，无法确定云端连接参数`);
  }

  // ── ② JSON 解析 ──
  // 解析失败不吞掉：配置文件损坏必须让人看到，否则会继续用 undefined 往下跑。
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file} 不是合法 JSON：${e && e.message ? e.message : e}`);
  }

  // ── ③ 必填字段 ──
  // 逐个检查并**指名缺哪个**，比笼统说「配置不完整」有用得多。
  const missing = REQUIRED_FIELDS.filter((k) => !cfg || !cfg[k]);
  if (missing.length) {
    throw new Error(`config/cloud.json 缺少 ${missing.join(' 或 ')}`);
  }

  return cfg;
}
