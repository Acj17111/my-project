/**
 * T4 算量技能卡片（屏 32 只读 · 新增「算量技能」卡片）测试
 *
 * 对应 docs/AI预算员现阶段及后续工作计划_20261220_v1.md 的 T4（裁决 1 算量执行）
 * 按「新增卡片」做的**前端只读展示**：
 *   · 列已登记技能（GET /api/v2/ai/skills，4 条）
 *   · 「执行状态」恒为「未启用（execute:false）」——takeoff_adapter.TAKEOFF_EXECUTE_DEFAULT=false
 *   · 无权限（403）→ 卡片降级显示「无权查看」，不阻断屏 32 其它数据
 *
 * 覆盖：
 *   ① index.html 有「算量技能」卡片 + skill-head / skill-exec 占位 + data-ov-rows="skills"
 *   ② skeleton.js 有 renderSkills，读取 S32_SKILLS；执行状态写「未启用（execute:false）」
 *   ③ 沙箱渲染：有技能 → 列出 4 个 + 执行状态；S32_SKILLS=null → 无权查看
 *   ④ loadBooks 有调 /api/v2/ai/skills 且 catch 降级
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSkeleton } from './helpers/skeleton_sandbox.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HTML = fs.readFileSync(path.join(ROOT, 'public/v2/index.html'), 'utf8');
const SKEL = fs.readFileSync(path.join(ROOT, 'public/v2/skeleton.js'), 'utf8');

/* ---------- ① index.html 有「算量技能」卡片 ---------- */
test('T4 · index.html 屏 32 有「算量技能」卡片与占位', () => {
  assert.ok(HTML.includes('算量技能'), '应有「算量技能」卡片标题');
  assert.ok(HTML.includes('data-ov="skill-head"'), '应有占位 data-ov="skill-head"');
  assert.ok(HTML.includes('data-ov="skill-exec"'), '应有占位 data-ov="skill-exec"');
  assert.ok(HTML.includes('data-ov-rows="skills"'), '应有行容器 data-ov-rows="skills"');
  assert.ok(HTML.includes('s32-skill-err'), '应有错误提示区 s32-skill-err');
  // 只读：技能卡片不含输入控件
  const i0 = HTML.indexOf('算量技能');
  const block = HTML.slice(i0, HTML.indexOf('data-ov="ap-head"', i0));
  assert.ok(!/<input|<textarea|<select/i.test(block), '算量技能卡片应为只读，不含可编辑控件');
  assert.ok(!/execute\s*[:=]\s*true/i.test(block), '卡片不应出现 execute:true 的调用');
});

/* ---------- ② skeleton.js 有 renderSkills + 执行状态 ---------- */
test('T4 · skeleton.js 有 renderSkills 且执行状态写「未启用（execute:false）」', () => {
  assert.ok(SKEL.includes('function renderSkills'), '应有 renderSkills 函数');
  assert.ok(SKEL.includes('S32_SKILLS'), '应读取 S32_SKILLS');
  assert.ok(SKEL.includes('未启用（execute:false）'), '执行状态应写「未启用（execute:false）」');
  // loadBooks 调 /api/v2/ai/skills 并有 catch 降级
  assert.ok(SKEL.includes("api('/api/v2/ai/skills')"), 'loadBooks 应调 GET /api/v2/ai/skills');
  assert.ok(SKEL.includes('S32_SKILLS_ERR'), '应有降级原因记录');
});

/* ---------- ③ 沙箱渲染 ---------- */
function makeBoxEl() {
  const boxes = {};
  const rows = {};
  const get = (sel) => (boxes[sel] || (boxes[sel] = { innerHTML: '', textContent: '', hidden: false }));
  const getRow = (sel) => (rows[sel] || (rows[sel] = { innerHTML: '', textContent: '', hidden: false }));
  return {
    el: {
      querySelector: (sel) => (/data-ov-rows=/.test(sel) ? getRow(sel) : get(sel)),
      querySelectorAll: () => [],
    },
    read: (k) => (boxes['[data-ov="' + k + '"]'] || {}).innerHTML,
    readRow: (k) => (rows['[data-ov-rows="' + k + '"]'] || {}).innerHTML,
  };
}

test('T4 · renderSkills：有技能 → 列出技能 + 执行状态未启用', () => {
  const { fn, evalIn } = loadSkeleton();
  const { el, read, readRow } = makeBoxEl();
  const skills = [
    { id: 'cost-auditor', name: '造价稽核官 CostAuditor（免费版）', priorityLabel: '高' },
    { id: 'drawing-takeoff-budget', name: '施工图纸审查与工程量计算及预算清单编制', priorityLabel: '高' },
    { id: 'dsh-plugin-developer', name: 'DeepSeek Harness 插件开发', priorityLabel: '低' },
    { id: 'openopc-ai-company', name: 'AI 员工公司 · 287 开源员工免费编排', priorityLabel: '低' },
  ];
  evalIn('S32_SKILLS = ' + JSON.stringify(skills) + '; S32_SKILLS_ERR = "";');
  fn('renderSkills')(el);
  assert.ok(read('skill-head').includes('4 个'), 'skill-head 应显示 4 个');
  assert.ok(read('skill-exec').includes('未启用（execute:false）'), 'skill-exec 应显示未启用');
  const rowsHtml = readRow('skills');
  assert.ok(rowsHtml.includes('cost-auditor'), '应列出 cost-auditor');
  assert.ok(rowsHtml.includes('drawing-takeoff-budget'), '应列出 drawing-takeoff-budget');
  assert.ok(rowsHtml.includes('dsh-plugin-developer'), '应列出 dsh-plugin-developer');
  assert.ok(rowsHtml.includes('openopc-ai-company'), '应列出 openopc-ai-company');
});

test('T4 · renderSkills：S32_SKILLS=null（无权/失败）→ 降级提示，不抛错', () => {
  const { fn, evalIn } = loadSkeleton();
  const { el, read, readRow } = makeBoxEl();
  evalIn('S32_SKILLS = null; S32_SKILLS_ERR = "无权查看（仅业主 / 项目管理员 / 平台管理员 / AI 智能体可见）";');
  fn('renderSkills')(el);
  assert.ok(read('skill-head').includes('—'), 'skill-head 应为 —');
  assert.ok(read('skill-exec').includes('—'), 'skill-exec 应为 —');
  assert.ok(readRow('skills').includes('无权查看'), 'skills 行应显示无权查看');
});
