/**
 * 路由类检查器自检用的**临时沙箱**（route_sandbox）
 *
 * ============================================================================
 * 2026-12-11 合并：本模块现在是 `sandbox_checker.mjs` 的转发层
 * ============================================================================
 * 原先本文件与 `tests/helpers/sandbox_checker.mjs` 是两份**并行实现**：
 * 同一套「复制检查器到临时目录 + 铺夹具 + 执行副本」的逻辑写了两遍，
 * 差异只在细节（见下）。当时分开的理由是「两个自检任务并行开发、避免互相拖红」，
 * 属短期避险；任务都落地后，两份并存就成了负担：
 *
 *   · 修一个 bug 要改两处（例如代理变量处理）
 *   · 一处加了越界防护、另一处没有，安全性不一致
 *   · 两份的 exec 环境处理方式不同（delete vs 置空），行为有微妙差别
 *
 * 现在统一到 `sandbox_checker.mjs`，本文件只保留一层薄转发，
 * **对外接口一字不变**，两个调用方（selftest_comment_api / selftest_v2_api）零改动。
 *
 * ============================================================================
 * 合并时对齐的三处差异（都以 sandbox_checker 为准）
 * ============================================================================
 * ① **路径越界防护**：sandbox_checker 的 inside() 会拒绝 `../` 越界，
 *    本模块原先没有 —— 越界会把夹具写到沙箱外的真实目录。
 *    现在继承那边的防护（更严，但两个调用方都只写沙箱内的相对路径，行为不变）。
 *
 * ② **代理变量处理**：本模块原先 `env[k] = ''`（置空），
 *    sandbox_checker 用 `delete env[k]`（删除）。**删除更彻底** ——
 *    某些库只要检测到变量存在就走代理分支，置空仍会被当成「配置了代理但为空」。
 *    现在统一用 delete。
 *
 * ③ **方法名**：本模块叫 `copy`，sandbox_checker 叫 `copyFrom`。
 *    sandbox_checker 已加 `copy` 作为 `copyFrom` 的别名，两个名字指向同一实现。
 *
 * ============================================================================
 * 为什么还需要这个文件（不直接删掉、让调用方改 import）
 * ============================================================================
 * 两个自检脚本 import 的是 `../tests/helpers/route_sandbox.mjs`。
 * 直接删文件会让它们报 MODULE_NOT_FOUND；改成 import sandbox_checker
 * 又要动两个脚本。留一层转发体积最小、风险最低。
 *
 * 【什么情况下可以真删】当两个路由类自检脚本都改成直接 import
 * sandbox_checker.mjs 之后，本文件即可删除。判据：全库 grep 不到 route_sandbox。
 *
 * 清理策略：cleanup() 幂等 + 吞异常（继承自 sandbox_checker）。
 * 残留目录只是垃圾，不该把一次「全过」变成红。
 */

import { makeSandbox as makeCheckerSandbox, checkerFingerprint } from './sandbox_checker.mjs';

/**
 * 建一个临时沙箱（转发到 sandbox_checker.makeSandbox）。
 *
 * 接口与合并前完全一致：
 *
 * @param {string} [tag='route'] 标签，进目录名，便于事后在 tmpdir 里认出是哪条自检的残留
 * @returns {{
 *   root: string,
 *   write: (rel: string, content: string) => string,
 *   copy: (srcAbs: string, rel: string) => string,
 *   copyFrom: (srcAbs: string, rel: string) => string,
 *   read: (rel: string) => string,
 *   exec: (relScript: string, args?: string[]) => {status:number, stdout:string, stderr:string},
 *   cleanup: () => void,
 * }}
 */
export function makeSandbox(tag = 'route') {
  return makeCheckerSandbox(tag);
}

/**
 * 文件指纹：md5 + 字节数（转发到 sandbox_checker.checkerFingerprint）。
 *
 * 保留这个导出是因为 selftest_comment_api / selftest_v2_api 用它打印
 * 「被测检查器 md5」—— 2026-12-10 出过「四个人手里四个版本」的事故，
 * 输出里的字段名不能变，否则文档与对照表全部对不上。
 *
 * @param {string} absPath
 * @returns {{md5: string, size: number}}
 */
export function fingerprint(absPath) {
  return checkerFingerprint(absPath);
}
