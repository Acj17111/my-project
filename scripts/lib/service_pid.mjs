/**
 * scripts/lib/service_pid.mjs
 * service.pid 的唯一读取入口（只读模块）
 *
 * ---------------------------------------------------------------------------
 * 一、这个模块解决什么问题
 * ---------------------------------------------------------------------------
 * scripts/ 下曾有 **4 份逐字相同**的 readPid()：
 *   · scripts/observe_service.mjs     :151
 *   · scripts/service_heartbeat.mjs   :239
 *   · scripts/service_status.mjs      :39
 *   · scripts/stop_service.mjs        :58
 *
 * 2026-12-11 四份全部收口到本模块。其中前三个是纯读调用方先合并，
 * stop_service 因含 unlink（停止后删 PID 文件）单独一轮处理 ——
 * 它现在只从本模块 import「读取」与「路径常量」，删除动作仍留在它自己
 * 的 main() 里（见下方第三节）。
 *
 * 4 份拷贝本身不费多少行，真正的风险是**静默不一致**：
 *   service.pid 的格式若变化（增加字段、改成纯数字、字段改名），只需要改一处；
 *   但现实里总会有人只改了两处 —— 于是 service_status 说「进程活着」、
 *   stop_service 说「PID 文件格式损坏」，两个脚本对同一个文件给出相反判断，
 *   **而这不会报错**。这类不一致比崩溃更难查。
 *
 * ---------------------------------------------------------------------------
 * 二、接口（只读，无副作用）
 * ---------------------------------------------------------------------------
 *   PID_FILE              常量：<项目根>/logs/service.pid 的绝对路径
 *   readPid(file?)         读 service.pid，返回进程记录对象或 null
 *   isPidRecord(v)         判定一个值是否为合法的进程记录（供调用方自行校验用）
 *
 * 【返回值形状】service.pid 是 JSON，形如：
 *   { pid: 12345, port: 4174, startedAt: "2026-12-10T...", log: "...", env: {...} }
 *   readPid() 成功时返回**整个对象**（不是只返回 pid 数字），因为调用方需要 .port、
 *   .startedAt 等字段。只返回数字会迫使每个调用方再读一次文件。
 *
 * 【失败一律返回 null，不抛异常】理由：
 *   这个函数的调用点全是「判断状态」，调用方本来就要处理「没有 PID 文件」这种正常情况
 *   （服务没启动时就是没文件）。抛异常会让每个调用点各写一遍 try/catch，
 *   而漏写一处就会让「服务未启动」变成「脚本崩溃」—— 把正常状态报成故障。
 *   调用方拿到 null 后自行决定：打印提示 + 退出码，或继续往下走。
 *
 * 【为什么返回 null 而不返回 false】false 会让人误以为「有值但为假」，
 *   而 null 明确表示「没有有效记录」。
 *
 * ---------------------------------------------------------------------------
 * 三、⚠️ 本模块只读，禁止在此增加写操作
 * ---------------------------------------------------------------------------
 * 本模块会被多个脚本 import，其中 observe_service / service_heartbeat 是**长期运行**的
 * 监控进程。若这里混入 writeFileSync / unlinkSync，等于给所有引用方凭空增加了
 * 「可能改状态」的能力 —— 而这些脚本里有几个是「只读观察器」，被判定为无副作用。
 *
 * 特别是 **删除 PID 文件（unlink）不属于本模块职责**：
 *   那是 stop_service 的业务动作（停止服务后才清理记录），应留在该脚本里。
 *   把它封装进来会让本模块从「纯查询」变成「有副作用」，破坏它可被任意脚本安全引用的前提。
 *
 * 因此本文件的全部文件系统调用只允许：readFileSync / path.join / existsSync。
 *
 * ---------------------------------------------------------------------------
 * 四、与 start_heartbeat.mjs 的 readPid 不是一回事（不要合并）
 * ---------------------------------------------------------------------------
 * scripts/start_heartbeat.mjs:123 也有个同名 readPid，但它读的是
 * `<logs>/heartbeat.pid`，内容为**纯数字**，返回 **number**。
 * 本模块读的是 `service.pid`（JSON），返回 **对象**。
 * 两者文件名、格式、返回类型全不同，强行合并只会引入分支判断，比现在更难读。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 项目根。本文件位于 <root>/scripts/lib/，故上溯两级。
 *
 * 为什么不用调用方传入：三个调用脚本原本各自算 `ROOT = path.resolve(HERE, '..')`，
 * 其中 HERE 是 scripts/。本模块在 lib/ 下，层级不同，必须自己算 ——
 * 让调用方传 ROOT 既啰嗦又容易传错（传了 scripts/ 而非根目录）。
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** service.pid 的绝对路径。导出供需要「显示路径」或「自行判断存在性」的调用方使用。 */
export const PID_FILE = path.join(ROOT, 'logs', 'service.pid');

/**
 * 判定一个值是否为合法的 service.pid 记录。
 *
 * 只要求 `pid` 是 number（与原 4 份实现一致），不要求 port/startedAt ——
 * 后者是后来才加上的字段，早期 PID 文件里没有，严格要求会让旧文件被判无效。
 *
 * @param {unknown} v
 * @returns {boolean}
 */
export function isPidRecord(v) {
  return !!v && typeof v === 'object' && typeof v.pid === 'number';
}

/**
 * 读取 service.pid。
 *
 * @param {string} [file=PID_FILE] 可指定其他路径（仅用于测试；生产调用不传）
 * @returns {{pid:number, port?:number, startedAt?:string, log?:string, env?:object}|null}
 *   读取成功且格式合法 → 返回解析后的对象
 *   文件不存在 / JSON 损坏 / 缺 pid 字段 → 返回 null（**不抛异常**）
 */
export function readPid(file = PID_FILE) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return isPidRecord(o) ? o : null;
  } catch {
    // 覆盖三类情况，全部按「没有可用记录」处理：
    //   ENOENT       文件不存在（服务未启动 / 已清理）—— 最常见，属正常状态
    //   SyntaxError  JSON 解析失败（文件写一半被中断）
    //   EACCES       无读权限
    // 都不该让调用方崩溃：调用方拿到 null 会打印「找不到 PID 文件」并给退出码。
    return null;
  }
}
