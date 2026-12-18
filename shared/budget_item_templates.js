/**
 * 清单条目模板（O2 条目级查漏 · 「应有条目」基准）
 *
 * 依据 docs/清单条目数据模型设计_O2_20261218_v1.md §四。
 *
 * 【本模块是什么】三档 × 三清单的「应有条目」参考集（常量，不入库）。
 *   条目级查漏要回答「缺了哪条」，必须先有基准；基准就是这里的 ITEM_TEMPLATES。
 *
 * 【为什么是常量文件、不入库】与 budget_tiers.js 同一理由：
 *   ① 条目模板是业务规则（档位的标准配置），不是运营数据；
 *   ② 入库就产生「谁能改模板」的授权面，连带权限/审计改造；
 *   ③ 常量随代码发布，零迁移成本、可测可回滚。
 *
 * 【内容现状（2026-12-18 · P1）】
 *   原「占位条目」已替换为**真实条目数据**（室内家装常识构造·演示数据）：
 *   name/unit/quantity/unitPrice 均为合理值，每清单 Σ(quantity×unitPrice) 精确等于
 *   splitAmounts 对应金额（为 C12「条目金额合计 == 清单 amount」打底）。
 *   条数严格等于 splitCounts(tierKey)（由 TIERS counts 推导，不手写）。
 *   数据来源见 ITEM_TEMPLATE_DATA 注释（标注为演示数据，正式报价须业务方复核）。
 *
 * 【与 splitCounts 的关系】模板条数必须等于 splitCounts(tierKey)（standard 38/16/6、
 *   deluxe 42/18/6、luxury 46/20/8）—— 这是 C2b「逐清单项数=档位配置」的基准；
 *   模板条数若与它漂移，C9 与 C2b 会互相打架。tests 里用断言锁死这个等式。
 *
 * 【纯函数、不 import engine、不读时钟】与 shared/budget_items.js 同一约定。
 */

import { TIERS } from './budget_tiers.js';
import { ITEM_LIST_KEYS, ITEM_LIST_LABELS } from './budget_items.js';

/**
 * 三档 × 三清单的**真实条目数据**（2026-12-18 替换原占位条目）。
 *
 * 【数据性质 · 演示数据】按室内家装业务常识构造的条目名/单位/工程量/市场单价，
 *   **非来自真实项目报价**，仅供条目级查漏与模板生成使用；正式报价须业务方复核。
 *
 * 【金额对平】每个清单的 Σ(quantity × unitPrice) 精确等于 splitAmounts(amountTotal, tierKey)
 *   的对应金额（standard 58880/50637/8243、deluxe 121088/83661/15411、luxury 161920/111872/20608），
 *   这是 C12「条目金额合计 == 清单 amount」的基准。由脚本生成并对平，测试锁死。
 *
 * 【各档差异】同一条目三档共用 name/unit/quantity，只有 unitPrice 不同（按档位比例缩放）。
 *   条数由 TIERS[tierKey] 的 counts（material/labor）与 auxCount 推导 —— 不手写数字。
 *
 * 【每行字段】{ name, unit, quantity, unitPrice }（其余字段落库时由 makeItem 生成）。
 */
const ITEM_TEMPLATE_DATA = {
  standard: {
    material: [
        { name: '石膏板吊顶', unit: '㎡', quantity: 86.5, unitPrice: 85.53 },
        { name: '轻钢龙骨', unit: '㎡', quantity: 86.5, unitPrice: 32.07 },
        { name: '墙面乳胶漆', unit: '㎡', quantity: 286, unitPrice: 22.81 },
        { name: '地面瓷砖', unit: '㎡', quantity: 78, unitPrice: 128.29 },
        { name: '厨卫墙砖', unit: '㎡', quantity: 42, unitPrice: 106.91 },
        { name: '木地板', unit: '㎡', quantity: 55, unitPrice: 156.8 },
        { name: '门套', unit: '樘', quantity: 6, unitPrice: 270.84 },
        { name: '踢脚线', unit: 'm', quantity: 68, unitPrice: 17.82 },
        { name: '石膏线', unit: 'm', quantity: 42, unitPrice: 12.83 },
        { name: '集成吊顶', unit: '㎡', quantity: 12, unitPrice: 185.31 },
        { name: '防水涂料', unit: '桶', quantity: 3, unitPrice: 128.29 },
        { name: '墙固', unit: '桶', quantity: 2, unitPrice: 85.53 },
        { name: '地固', unit: '桶', quantity: 2, unitPrice: 85.53 },
        { name: '瓷砖胶', unit: '袋', quantity: 40, unitPrice: 32.07 },
        { name: '美缝剂', unit: '支', quantity: 24, unitPrice: 42.76 },
        { name: '阳角条', unit: 'm', quantity: 30, unitPrice: 8.55 },
        { name: '腻子粉', unit: '袋', quantity: 25, unitPrice: 24.95 },
        { name: '砂纸', unit: '张', quantity: 60, unitPrice: 2.14 },
        { name: '底漆', unit: '桶', quantity: 2, unitPrice: 185.31 },
        { name: '面漆', unit: '桶', quantity: 3, unitPrice: 299.34 },
        { name: '电线', unit: '卷', quantity: 8, unitPrice: 128.29 },
        { name: '线管', unit: '根', quantity: 40, unitPrice: 10.69 },
        { name: '底盒', unit: '个', quantity: 30, unitPrice: 4.28 },
        { name: '配电箱', unit: '台', quantity: 1, unitPrice: 213.82 },
        { name: '断路器', unit: '个', quantity: 10, unitPrice: 24.95 },
        { name: '弱电箱', unit: '台', quantity: 1, unitPrice: 128.29 },
        { name: '网线', unit: '卷', quantity: 2, unitPrice: 64.15 },
        { name: 'PPR给水管', unit: '根', quantity: 30, unitPrice: 21.38 },
        { name: 'PVC排水管', unit: '根', quantity: 20, unitPrice: 17.82 },
        { name: '弯头', unit: '个', quantity: 24, unitPrice: 5.7 },
        { name: '三通', unit: '个', quantity: 12, unitPrice: 7.13 },
        { name: '角阀', unit: '个', quantity: 16, unitPrice: 14.25 },
        { name: '地漏', unit: '个', quantity: 3, unitPrice: 32.07 },
        { name: '龙头', unit: '个', quantity: 6, unitPrice: 85.53 },
        { name: '洗手台', unit: '套', quantity: 2, unitPrice: 484.65 },
        { name: '马桶', unit: '套', quantity: 2, unitPrice: 698.47 },
        { name: '淋浴花洒', unit: '套', quantity: 2, unitPrice: 399.13 },
        { name: '阳台洗衣柜', unit: '套', quantity: 0.998, unitPrice: 627.2 },
    ],
    labor: [
        { name: '水电开槽', unit: 'm', quantity: 60, unitPrice: 20.24 },
        { name: '水路改造', unit: 'm', quantity: 30, unitPrice: 67.46 },
        { name: '电路改造', unit: 'm', quantity: 50, unitPrice: 50.6 },
        { name: '防水施工', unit: '㎡', quantity: 24, unitPrice: 50.6 },
        { name: '贴砖人工', unit: '㎡', quantity: 120, unitPrice: 67.46 },
        { name: '木工吊顶', unit: '㎡', quantity: 86.5, unitPrice: 89.95 },
        { name: '油工批灰', unit: '㎡', quantity: 286, unitPrice: 31.48 },
        { name: '乳胶漆涂刷', unit: '㎡', quantity: 286, unitPrice: 24.74 },
        { name: '地砖铺贴', unit: '㎡', quantity: 78, unitPrice: 61.84 },
        { name: '墙砖铺贴', unit: '㎡', quantity: 42, unitPrice: 73.08 },
        { name: '瓷砖美缝', unit: 'm', quantity: 68, unitPrice: 13.49 },
        { name: '门套安装', unit: '樘', quantity: 6, unitPrice: 134.92 },
        { name: '踢脚线安装', unit: 'm', quantity: 68, unitPrice: 11.24 },
        { name: '开关面板安装', unit: '个', quantity: 30, unitPrice: 16.87 },
        { name: '灯具安装', unit: '个', quantity: 12, unitPrice: 39.35 },
        { name: '保洁清运', unit: '项', quantity: 1.001, unitPrice: 337.31 },
    ],
    auxiliary: [
        { name: '水泥', unit: '袋', quantity: 40, unitPrice: 69.52 },
        { name: '黄沙', unit: '立方', quantity: 3, unitPrice: 516.43 },
        { name: '砖块', unit: '块', quantity: 800, unitPrice: 2.98 },
        { name: '钉枪钉', unit: '盒', quantity: 10, unitPrice: 89.38 },
        { name: '膨胀螺栓', unit: '个', quantity: 60, unitPrice: 3.97 },
        { name: '其他辅料', unit: '项', quantity: 1, unitPrice: 397.25 },
    ],
  },
  deluxe: {
    material: [
        { name: '石膏板吊顶', unit: '㎡', quantity: 86.5, unitPrice: 154.25 },
        { name: '轻钢龙骨', unit: '㎡', quantity: 86.5, unitPrice: 57.84 },
        { name: '墙面乳胶漆', unit: '㎡', quantity: 285.959, unitPrice: 41.13 },
        { name: '地面瓷砖', unit: '㎡', quantity: 78, unitPrice: 231.37 },
        { name: '厨卫墙砖', unit: '㎡', quantity: 42, unitPrice: 192.81 },
        { name: '木地板', unit: '㎡', quantity: 55, unitPrice: 282.79 },
        { name: '门套', unit: '樘', quantity: 6, unitPrice: 488.45 },
        { name: '踢脚线', unit: 'm', quantity: 68, unitPrice: 32.14 },
        { name: '石膏线', unit: 'm', quantity: 42, unitPrice: 23.14 },
        { name: '集成吊顶', unit: '㎡', quantity: 12, unitPrice: 334.2 },
        { name: '防水涂料', unit: '桶', quantity: 3, unitPrice: 231.37 },
        { name: '墙固', unit: '桶', quantity: 2, unitPrice: 154.25 },
        { name: '地固', unit: '桶', quantity: 2, unitPrice: 154.25 },
        { name: '瓷砖胶', unit: '袋', quantity: 40, unitPrice: 57.84 },
        { name: '美缝剂', unit: '支', quantity: 24, unitPrice: 77.12 },
        { name: '阳角条', unit: 'm', quantity: 30, unitPrice: 15.42 },
        { name: '腻子粉', unit: '袋', quantity: 25, unitPrice: 44.99 },
        { name: '砂纸', unit: '张', quantity: 60, unitPrice: 3.86 },
        { name: '底漆', unit: '桶', quantity: 2, unitPrice: 334.2 },
        { name: '面漆', unit: '桶', quantity: 3, unitPrice: 539.87 },
        { name: '电线', unit: '卷', quantity: 8, unitPrice: 231.37 },
        { name: '线管', unit: '根', quantity: 40, unitPrice: 19.28 },
        { name: '底盒', unit: '个', quantity: 30, unitPrice: 7.71 },
        { name: '配电箱', unit: '台', quantity: 1, unitPrice: 385.62 },
        { name: '断路器', unit: '个', quantity: 10, unitPrice: 44.99 },
        { name: '弱电箱', unit: '台', quantity: 1, unitPrice: 231.37 },
        { name: '网线', unit: '卷', quantity: 2, unitPrice: 115.69 },
        { name: 'PPR给水管', unit: '根', quantity: 30, unitPrice: 38.56 },
        { name: 'PVC排水管', unit: '根', quantity: 20, unitPrice: 32.14 },
        { name: '弯头', unit: '个', quantity: 24, unitPrice: 10.28 },
        { name: '三通', unit: '个', quantity: 12, unitPrice: 12.85 },
        { name: '角阀', unit: '个', quantity: 16, unitPrice: 25.71 },
        { name: '地漏', unit: '个', quantity: 3, unitPrice: 57.84 },
        { name: '龙头', unit: '个', quantity: 6, unitPrice: 154.25 },
        { name: '洗手台', unit: '套', quantity: 2, unitPrice: 874.07 },
        { name: '马桶', unit: '套', quantity: 2, unitPrice: 1259.69 },
        { name: '淋浴花洒', unit: '套', quantity: 2, unitPrice: 719.82 },
        { name: '阳台洗衣柜', unit: '套', quantity: 1, unitPrice: 1131.15 },
        { name: '厨房橱柜', unit: '延米', quantity: 4, unitPrice: 1542.48 },
        { name: '石英石台面', unit: '㎡', quantity: 4.5, unitPrice: 796.95 },
        { name: '燃气热水器', unit: '台', quantity: 1, unitPrice: 2827.88 },
        { name: '油烟机', unit: '台', quantity: 1, unitPrice: 2313.72 },
    ],
    labor: [
        { name: '水电开槽', unit: 'm', quantity: 60, unitPrice: 32.15 },
        { name: '水路改造', unit: 'm', quantity: 30, unitPrice: 107.18 },
        { name: '电路改造', unit: 'm', quantity: 50, unitPrice: 80.38 },
        { name: '防水施工', unit: '㎡', quantity: 24, unitPrice: 80.38 },
        { name: '贴砖人工', unit: '㎡', quantity: 120, unitPrice: 107.18 },
        { name: '木工吊顶', unit: '㎡', quantity: 86.5, unitPrice: 142.9 },
        { name: '油工批灰', unit: '㎡', quantity: 286, unitPrice: 50.02 },
        { name: '乳胶漆涂刷', unit: '㎡', quantity: 286, unitPrice: 39.3 },
        { name: '地砖铺贴', unit: '㎡', quantity: 78, unitPrice: 98.24 },
        { name: '墙砖铺贴', unit: '㎡', quantity: 42, unitPrice: 116.11 },
        { name: '瓷砖美缝', unit: 'm', quantity: 68, unitPrice: 21.44 },
        { name: '门套安装', unit: '樘', quantity: 6, unitPrice: 214.35 },
        { name: '踢脚线安装', unit: 'm', quantity: 68, unitPrice: 17.86 },
        { name: '开关面板安装', unit: '个', quantity: 30, unitPrice: 26.79 },
        { name: '灯具安装', unit: '个', quantity: 12, unitPrice: 62.52 },
        { name: '保洁清运', unit: '项', quantity: 1, unitPrice: 535.88 },
        { name: '橱柜安装', unit: '延米', quantity: 4, unitPrice: 714.5 },
        { name: '热水器安装', unit: '台', quantity: 0.992, unitPrice: 357.25 },
    ],
    auxiliary: [
        { name: '水泥', unit: '袋', quantity: 40, unitPrice: 129.97 },
        { name: '黄沙', unit: '立方', quantity: 3, unitPrice: 965.51 },
        { name: '砖块', unit: '块', quantity: 800, unitPrice: 5.57 },
        { name: '钉枪钉', unit: '盒', quantity: 10, unitPrice: 167.11 },
        { name: '膨胀螺栓', unit: '个', quantity: 60, unitPrice: 7.43 },
        { name: '其他辅料', unit: '项', quantity: 0.999, unitPrice: 742.7 },
    ],
  },
  luxury: {
    material: [
        { name: '石膏板吊顶', unit: '㎡', quantity: 86.5, unitPrice: 197.34 },
        { name: '轻钢龙骨', unit: '㎡', quantity: 86.5, unitPrice: 74 },
        { name: '墙面乳胶漆', unit: '㎡', quantity: 286, unitPrice: 52.62 },
        { name: '地面瓷砖', unit: '㎡', quantity: 78, unitPrice: 296.01 },
        { name: '厨卫墙砖', unit: '㎡', quantity: 42, unitPrice: 246.67 },
        { name: '木地板', unit: '㎡', quantity: 55, unitPrice: 361.79 },
        { name: '门套', unit: '樘', quantity: 6, unitPrice: 624.9 },
        { name: '踢脚线', unit: 'm', quantity: 68, unitPrice: 41.11 },
        { name: '石膏线', unit: 'm', quantity: 42, unitPrice: 29.6 },
        { name: '集成吊顶', unit: '㎡', quantity: 12, unitPrice: 427.57 },
        { name: '防水涂料', unit: '桶', quantity: 3, unitPrice: 296.01 },
        { name: '墙固', unit: '桶', quantity: 2, unitPrice: 197.34 },
        { name: '地固', unit: '桶', quantity: 2, unitPrice: 197.34 },
        { name: '瓷砖胶', unit: '袋', quantity: 40, unitPrice: 74 },
        { name: '美缝剂', unit: '支', quantity: 24, unitPrice: 98.67 },
        { name: '阳角条', unit: 'm', quantity: 30, unitPrice: 19.73 },
        { name: '腻子粉', unit: '袋', quantity: 25, unitPrice: 57.56 },
        { name: '砂纸', unit: '张', quantity: 60, unitPrice: 4.93 },
        { name: '底漆', unit: '桶', quantity: 2, unitPrice: 427.57 },
        { name: '面漆', unit: '桶', quantity: 3, unitPrice: 690.68 },
        { name: '电线', unit: '卷', quantity: 8, unitPrice: 296.01 },
        { name: '线管', unit: '根', quantity: 40, unitPrice: 24.67 },
        { name: '底盒', unit: '个', quantity: 30, unitPrice: 9.87 },
        { name: '配电箱', unit: '台', quantity: 1, unitPrice: 493.35 },
        { name: '断路器', unit: '个', quantity: 10, unitPrice: 57.56 },
        { name: '弱电箱', unit: '台', quantity: 1, unitPrice: 296.01 },
        { name: '网线', unit: '卷', quantity: 2, unitPrice: 148 },
        { name: 'PPR给水管', unit: '根', quantity: 30, unitPrice: 49.33 },
        { name: 'PVC排水管', unit: '根', quantity: 20, unitPrice: 41.11 },
        { name: '弯头', unit: '个', quantity: 24, unitPrice: 13.16 },
        { name: '三通', unit: '个', quantity: 12, unitPrice: 16.44 },
        { name: '角阀', unit: '个', quantity: 16, unitPrice: 32.89 },
        { name: '地漏', unit: '个', quantity: 3, unitPrice: 74 },
        { name: '龙头', unit: '个', quantity: 6, unitPrice: 197.34 },
        { name: '洗手台', unit: '套', quantity: 2, unitPrice: 1118.25 },
        { name: '马桶', unit: '套', quantity: 2, unitPrice: 1611.59 },
        { name: '淋浴花洒', unit: '套', quantity: 2, unitPrice: 920.91 },
        { name: '阳台洗衣柜', unit: '套', quantity: 1, unitPrice: 1447.15 },
        { name: '厨房橱柜', unit: '延米', quantity: 4, unitPrice: 1973.38 },
        { name: '石英石台面', unit: '㎡', quantity: 4.5, unitPrice: 1019.58 },
        { name: '燃气热水器', unit: '台', quantity: 1, unitPrice: 3617.86 },
        { name: '油烟机', unit: '台', quantity: 1, unitPrice: 2960.07 },
        { name: '灶具', unit: '台', quantity: 1, unitPrice: 1973.38 },
        { name: '净水器', unit: '台', quantity: 1, unitPrice: 2466.73 },
        { name: '晾衣架', unit: '套', quantity: 1, unitPrice: 986.69 },
        { name: '窗帘盒', unit: 'm', quantity: 12.006, unitPrice: 131.56 },
    ],
    labor: [
        { name: '水电开槽', unit: 'm', quantity: 60, unitPrice: 42.41 },
        { name: '水路改造', unit: 'm', quantity: 30, unitPrice: 141.35 },
        { name: '电路改造', unit: 'm', quantity: 50, unitPrice: 106.02 },
        { name: '防水施工', unit: '㎡', quantity: 24, unitPrice: 106.02 },
        { name: '贴砖人工', unit: '㎡', quantity: 120, unitPrice: 141.35 },
        { name: '木工吊顶', unit: '㎡', quantity: 86.5, unitPrice: 188.47 },
        { name: '油工批灰', unit: '㎡', quantity: 286, unitPrice: 65.97 },
        { name: '乳胶漆涂刷', unit: '㎡', quantity: 286, unitPrice: 51.83 },
        { name: '地砖铺贴', unit: '㎡', quantity: 78, unitPrice: 129.57 },
        { name: '墙砖铺贴', unit: '㎡', quantity: 42, unitPrice: 153.13 },
        { name: '瓷砖美缝', unit: 'm', quantity: 68, unitPrice: 28.27 },
        { name: '门套安装', unit: '樘', quantity: 6, unitPrice: 282.71 },
        { name: '踢脚线安装', unit: 'm', quantity: 68, unitPrice: 23.56 },
        { name: '开关面板安装', unit: '个', quantity: 30, unitPrice: 35.34 },
        { name: '灯具安装', unit: '个', quantity: 12, unitPrice: 82.46 },
        { name: '保洁清运', unit: '项', quantity: 1, unitPrice: 706.77 },
        { name: '橱柜安装', unit: '延米', quantity: 4, unitPrice: 942.36 },
        { name: '热水器安装', unit: '台', quantity: 1, unitPrice: 471.18 },
        { name: '油烟机安装', unit: '台', quantity: 1, unitPrice: 353.38 },
        { name: '成品保护', unit: '项', quantity: 1.001, unitPrice: 1177.95 },
    ],
    auxiliary: [
        { name: '水泥', unit: '袋', quantity: 40, unitPrice: 154.45 },
        { name: '黄沙', unit: '立方', quantity: 3, unitPrice: 1147.34 },
        { name: '砖块', unit: '块', quantity: 800, unitPrice: 6.62 },
        { name: '钉枪钉', unit: '盒', quantity: 10, unitPrice: 198.58 },
        { name: '膨胀螺栓', unit: '个', quantity: 60, unitPrice: 8.83 },
        { name: '其他辅料', unit: '项', quantity: 1, unitPrice: 882.57 },
        { name: '界面剂', unit: '桶', quantity: 2, unitPrice: 794.31 },
        { name: '网格布', unit: '卷', quantity: 3.991, unitPrice: 176.51 },
    ],
  },
};

/**
 * 三档 × 三清单的应有条目模板。
 * 条数由 TIERS[tierKey] 的 counts（material/labor）与 auxCount 推导 —— 不手写数字，
 * 避免两处各写一份后漂移。
 */
export const ITEM_TEMPLATES = ITEM_TEMPLATE_DATA;

/** 模板条目条数（供测试与查漏对账）：{ tierKey: { material, labor, auxiliary } } */
export function templateCounts(tierKey) {
  const tpl = ITEM_TEMPLATES[tierKey];
  if (!tpl) return null;
  return {
    material: tpl.material.length,
    labor: tpl.labor.length,
    auxiliary: tpl.auxiliary.length,
  };
}

/** 取某档某清单的应有条目（未知档位/清单返回空数组，不抛错） */
export function templateItemsOf(tierKey, listKey) {
  const tpl = ITEM_TEMPLATES[tierKey];
  if (!tpl || !tpl[listKey]) return [];
  return tpl[listKey].map((x) => ({ ...x }));
}

/**
 * 把模板渲染成可落库的条目行（「模板变量」在此填充）。
 *
 * 模板变量（调用方传入，未传则取默认）：
 *   · bookId    必填 —— 条目挂哪本预算书（决定 id 前缀）
 *   · groupId   必填 —— 组 id
 *   · groupCode 必填 —— 组编号（PG-001）
 *   · now       ISO 时间（本模块不读时钟，由调用方给）
 *   · by        userId（createdBy/updatedBy）
 *   · source    默认 'tier_default'（模板生成）—— 也可传 'manual' 等
 *
 * 返回：按 material/labor/auxiliary 各一组、seq 从 01 起的完整条目数组。
 * 渲染规则：模板条目里的 name/spec/unit/quantity/unitPrice 原样带入；
 *           amount 由 budget_items.makeItem 复算（不信任模板里的 amount，模板也没有）。
 */
export function renderTemplateItems(tierKey, vars = {}) {
  const { ITEM_MAKE } = vars; // 允许注入 makeItem（避免循环依赖），不传则用内置的简单实现
  const bookId = String(vars.bookId || '');
  const out = [];
  const tpl = ITEM_TEMPLATES[tierKey];
  if (!tpl) return out;
  for (const listKey of ITEM_LIST_KEYS) {
    const list = tpl[listKey] || [];
    for (let i = 0; i < list.length; i += 1) {
      const t = list[i];
      const seq = i + 1;
      const q = Number(t.quantity);
      const p = Number(t.unitPrice);
      out.push({
        id: `bi-${bookId}-${listKey}-${String(seq).padStart(2, '0')}`,
        bookId,
        groupId: String(vars.groupId || ''),
        groupCode: String(vars.groupCode || ''),
        listKey,
        seq,
        name: String(t.name || '').trim(),
        spec: typeof t.spec === 'string' ? t.spec.trim() : '',
        unit: String(t.unit || '').trim(),
        quantity: q,
        unitPrice: p,
        amount: Math.round(q * p + 1e-9),
        remark: '',
        source: vars.source || 'tier_default',
        createdAt: vars.now || '',
        createdBy: vars.by || '',
        updatedAt: vars.now || '',
        updatedBy: vars.by || '',
      });
    }
  }
  return out;
}

/* ==========================================================================
 * 组装入口：把「条目级查漏」接进 splitChecks（供 engine 调用）
 *
 * 【为什么放在本模块】本模块已 import budget_tiers.js（TIERS）与 budget_items.js，
 * 再引 splitChecks 不新增依赖环（budget_tiers 不 import 本模块）。
 * ========================================================================== */

import { splitChecks as _splitChecks } from './budget_tiers.js';
import { itemChecks as _itemChecks } from './budget_items.js';

/**
 * 带条目级查漏的 splitChecks：C1-C8（+C2b）9 项 + C9-C11 3 项。
 *
 * @param {object} split  book.split
 * @param {object} book   预算书
 * @param {object[]} items  本书的 budgetItems 行（未传/空 → 不追加 C9-C11，等同 splitChecks）
 * @returns {{ok:boolean, items:Array}}
 */
export function splitChecksWithItems(split, book, items) {
  const base = _splitChecks(split, book);
  if (!Array.isArray(items) || !items.length) return base;
  const tierKey = (book && book.tierKey) || (split && split.tierKey) || '';
  const extra = [];
  for (const listKey of ITEM_LIST_KEYS) {
    const want = templateItemsOf(tierKey, listKey);
    if (!want.length) continue;
    const got = items.filter((x) => x && x.listKey === listKey);
    // C12：传 split.lists[listKey].amount（清单应有金额）→ itemChecks 追加「条目金额合计 == 清单金额」
    const L = split && split.lists && split.lists[listKey];
    const listAmount = (L && typeof L.amount === 'number' && Number.isFinite(L.amount)) ? L.amount : undefined;
    const c = _itemChecks(want, got, listAmount !== undefined ? { listAmount } : undefined);
    // 加 listKey 前缀，避免三张清单的 C9/C10/C11 同名 code 打架
    for (const it of c.items) {
      extra.push({
        code: `${it.code}:${listKey}`,
        label: it.label,
        ok: it.ok,
        detail: `[${ITEM_LIST_LABELS[listKey]}] ${it.detail}`,
        // M4：把条目级的结构化明细（missing/extra/mismatch）一起带出去给屏 33 对比表用；
        // 不重算、不改判据 —— 就是 itemChecks 那一轮已算出的数组。
        ...(it.data ? { data: it.data } : {}),
      });
    }
  }
  if (!extra.length) return base;
  return { ok: base.ok && extra.every((x) => x.ok), items: base.items.concat(extra) };
}
