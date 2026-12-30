import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {PlanReviewView} from '../renderer/src/views/PlanReviewView.tsx';
import type {
  PlanReviewReport,
  PlanReviewSnapshot,
  WorkflowRecord,
  WorkflowRunRecord,
} from '../src/shared/types.ts';

// 离线渲染「方案反馈」视图：直接以确定性数据渲染首屏，验证老师要求的
// 五维评分、复杂度画像、覆盖矩阵、反馈清单与度量都能真正出现在页面上。

const workflow: WorkflowRecord = {
  id: 'wf-demo0001',
  workspaceId: 'ws-demo',
  code: 'WF-900',
  title: '校园二手交易平台',
  description: '复杂方案演示',
  status: 'validated',
  currentVersionNumber: 0,
  permissionTier: 'supervised',
  verifyCommand: 'node --test test/all.test.mjs',
  maxReworkIterations: 3,
  createdAt: '2026-12-12T00:00:00.000Z',
  updatedAt: '2026-12-12T00:00:00.000Z',
};

const run: WorkflowRunRecord = {
  id: 'run-demo0001',
  workflowId: workflow.id,
  versionId: 'ver-demo0001',
  versionTag: 'v1.0',
  title: '演示运行',
  status: 'succeeded',
  permissionTier: 'supervised',
  worktreePath: '',
  gitBranch: '',
  baseCommitSha: '',
  verifyCommand: workflow.verifyCommand,
  maxReworkIterations: 3,
  reworkCount: 0,
  totalNodes: 14,
  completedNodes: 14,
  failedNodes: 0,
  skippedNodes: 0,
  startedAt: '2026-12-12T01:00:00.000Z',
  finishedAt: '2026-12-12T01:10:00.000Z',
  updatedAt: '2026-12-12T01:10:00.000Z',
};

const preview = {
  workflowId: workflow.id,
  workflowCode: workflow.code,
  workflowTitle: workflow.title,
  targetHash: 'a'.repeat(64),
  overallScore: 89,
  grade: 'A',
  verdict: 'ready',
  summary: '综合 89 分（A 级），可直接进入试运行与锁版；复杂度 epic（指数 78）。',
  scores: [
    {dimension: 'requirement_coverage', label: '需求覆盖度', score: 100, weight: 0.25, summary: 'must 覆盖 22/22', evidence: []},
    {dimension: 'task_granularity', label: '任务粒度与可执行性', score: 97, weight: 0.2, summary: '任务 18 个', evidence: []},
    {dimension: 'dependency_parallelism', label: '依赖与并行结构', score: 87, weight: 0.2, summary: '波次 8 层', evidence: []},
    {dimension: 'gate_risk', label: '门禁与风险控制', score: 70, weight: 0.15, summary: '门禁 3 个', evidence: []},
    {dimension: 'acceptance_verifiability', label: '验收可验证性', score: 91, weight: 0.2, summary: 'AC 12 条', evidence: []},
  ],
  findings: [
    {
      id: 'find-demo0001',
      category: 'gate_risk' as const,
      severity: 'major' as const,
      title: '1 个门禁节点没有真实验证命令',
      detail: '以下门禁只绑定占位命令。',
      recommendation: '替换为真实测试命令。',
      target: 'P3.GATE',
      evidence: [],
    },
  ],
  complexity: {
    tier: 'epic' as const,
    score: 78,
    moduleCount: 14,
    requirementCount: 22,
    mustRequirementCount: 22,
    acceptanceCount: 12,
    sliceCount: 14,
    waveCount: 5,
    nodeCount: 37,
    taskNodeCount: 18,
    edgeCount: 46,
    gateCount: 3,
    humanGateCount: 0,
    checkpointCount: 3,
    maxParallelWidth: 7,
    criticalPathLength: 23,
    layerCount: 6,
    drivers: ['22 项需求（must 22）', '14 个设计模块'],
  },
  coverage: {
    totalRequirements: 2,
    coveredRequirements: 2,
    mustRequirements: 2,
    coveredMustRequirements: 2,
    uncoveredRequirementCodes: [],
    rows: [
      {code: 'FR-01', title: '学号绑定与登录', priority: 'must' as const, nodeCodes: ['P2.T1'], acceptanceCodes: ['AC-01'], covered: true},
      {code: 'FR-02', title: '商品发布', priority: 'must' as const, nodeCodes: ['P2.T2'], acceptanceCodes: ['AC-02'], covered: true},
    ],
  },
  reviewedAt: '2026-12-12T02:00:00.000Z',
} satisfies PlanReviewReport;

const snapshot = {
  workflowId: workflow.id,
  reviews: [
    {...preview, id: 'prv-1', reviewNo: 1, reviewer: '课程验收评审员', note: '', createdAt: '2026-12-12T02:00:00.000Z', overallScore: 62, grade: 'C' as const, verdict: 'needs_rework' as const},
    {...preview, id: 'prv-2', reviewNo: 2, reviewer: '课程验收评审员', note: '返工后复评', createdAt: '2026-12-12T03:00:00.000Z'},
  ],
  feedback: [
    {
      id: 'pfb-demo0001',
      workflowId: workflow.id,
      reviewId: 'prv-1',
      category: 'requirement_coverage' as const,
      severity: 'blocking' as const,
      origin: 'review' as const,
      status: 'resolved' as const,
      target: 'FR-04',
      title: '需求 FR-04 未被任何节点覆盖',
      detail: 'must 需求没有节点承接。',
      recommendation: '把 FR-04 纳入相关任务节点。',
      resolution: '已通过第 2 次返工落地。',
      linkedNodeCodes: [],
      linkedRequirementCodes: ['FR-04'],
      appliedReviewNo: 2,
      createdBy: '课程验收评审员',
      createdAt: '2026-12-12T02:00:00.000Z',
      updatedAt: '2026-12-12T03:00:00.000Z',
    },
  ],
  metrics: {
    total: 9,
    open: 0,
    accepted: 1,
    rejected: 0,
    resolved: 8,
    stale: 0,
    adoptionRate: 1,
    closureRate: 0.89,
    byCategory: [],
    bySeverity: [],
    reviewCount: 2,
    scoreTrend: [
      {reviewNo: 1, overallScore: 62, grade: 'C', createdAt: '2026-12-12T02:00:00.000Z'},
      {reviewNo: 2, overallScore: 89, grade: 'A', createdAt: '2026-12-12T03:00:00.000Z'},
    ],
    comparison: {
      beforeReviewNo: 1,
      afterReviewNo: 2,
      scoreDelta: 27,
      findingsDelta: -3,
      nodeDelta: 4,
      coveredRequirementDelta: 1,
    },
  },
  latest: preview,
} satisfies PlanReviewSnapshot;

const zh = renderToStaticMarkup(
  createElement(PlanReviewView, {
    lang: 'ZH',
    workflows: [workflow],
    runs: [run],
    selectedWorkflowId: workflow.id,
    onSelectWorkflow: () => {},
    initialPreview: preview,
    initialSnapshot: snapshot,
  }),
);

assert.match(zh, /方案反馈闭环/, '页面标题');
assert.match(zh, /WF-900/, '工作流选择器应列出方案编号');
for (const label of [
  '需求覆盖度',
  '任务粒度与可执行性',
  '依赖与并行结构',
  '门禁与风险控制',
  '验收可验证性',
]) {
  assert.ok(zh.includes(label), `五维评分类目缺失：${label}`);
}
assert.ok(zh.includes('89'), '综合分必须呈现');
assert.ok(zh.includes('epic'), '复杂度等级必须呈现');
assert.ok(zh.includes('需求覆盖矩阵'), '覆盖矩阵标题');
assert.ok(zh.includes('FR-01'), '覆盖矩阵必须列出需求编号');
assert.ok(zh.includes('评估发现') === false, '');
assert.ok(zh.includes('评审发现'), '评审发现标题');
assert.ok(zh.includes('采纳率'), '采纳率必须呈现');
assert.ok(zh.includes('闭环率'), '闭环率必须呈现');
assert.ok(zh.includes('#1 → #2'), '前后对比必须呈现');
assert.ok(zh.includes('反馈清单'), '反馈清单标题');
assert.ok(zh.includes('需求 FR-04 未被任何节点覆盖'), '反馈条目必须呈现');
assert.ok(zh.includes('新增人工反馈'), '人工反馈入口');
assert.ok(zh.includes('应用反馈并返工 + 自动复评'), '返工按钮');
assert.ok(zh.includes('从执行结果回收反馈'), '执行结果回收按钮');
assert.ok(zh.includes('导出方案反馈报告'), '报告导出按钮');

const en = renderToStaticMarkup(
  createElement(PlanReviewView, {
    lang: 'EN',
    workflows: [workflow],
    runs: [],
    selectedWorkflowId: workflow.id,
    onSelectWorkflow: () => {},
    initialPreview: preview,
    initialSnapshot: snapshot,
  }),
);
assert.match(en, /Plan Feedback Loop/, '英文标题');
assert.ok(en.includes('Requirement coverage'), '英文五维标签');

// 执行期缺陷核销：混合缺陷逐条建档、派单、核销与人工豁免。
const defectBase = {
  runId: run.id,
  workflowId: workflow.id,
  sourceNodeCode: 'P3.QA',
  round: 1,
  seq: 1,
  target: 'src/auth/login.ts',
  detail: '会话校验存在越权风险',
  evidence: ['第 1 轮审校'],
  regressionTests: ['npm run test:unit'],
  attempts: 2,
  waivedBy: '',
  waiverReason: '',
  firstSeenAt: '2026-12-12T02:00:00.000Z',
  updatedAt: '2026-12-12T03:00:00.000Z',
};
const ledger = {
  runId: run.id,
  round: 2,
  total: 3,
  open: 1,
  dispatched: 0,
  fixed: 0,
  verified: 1,
  waived: 1,
  blockingOpen: 1,
  closureRate: 0.33,
  perOwner: [
    {nodeCode: 'P2.T1', total: 2, open: 1, verified: 1},
    {nodeCode: 'P2.T3', total: 1, open: 0, verified: 0},
  ],
  defects: [
    {...defectBase, id: 'dfx-1', bugId: 'BUG-R1-01', category: 'code_defect', severity: 'blocking', status: 'dispatched', title: '会话校验存在越权风险', ownerNodeCode: 'P2.T1'},
    {...defectBase, id: 'dfx-2', bugId: 'BUG-R1-02', category: 'code_defect', severity: 'major', status: 'verified', title: '金额使用浮点数计算', ownerNodeCode: 'P2.T1', seq: 2, target: 'src/order/cart.ts'},
    {...defectBase, id: 'dfx-3', bugId: 'BUG-R1-03', category: 'documentation_evidence', severity: 'detail', status: 'waived', title: 'README 缺少部署步骤', ownerNodeCode: 'P2.T3', seq: 3, target: 'README.md'},
  ],
  gate: {pass: false, reason: '仍有 1 条阻塞缺陷未核销：BUG-R1-01'},
};

const withLedger = renderToStaticMarkup(
  createElement(PlanReviewView, {
    lang: 'ZH',
    workflows: [workflow],
    runs: [run],
    selectedWorkflowId: workflow.id,
    onSelectWorkflow: () => {},
    initialPreview: preview,
    initialSnapshot: snapshot,
    initialDefects: ledger,
  }),
);
assert.ok(withLedger.includes('执行期缺陷核销'), '缺陷核销卡片标题');
assert.ok(withLedger.includes('BUG-R1-01'), '必须展示缺陷编号');
assert.ok(withLedger.includes('BUG-R1-03'), '必须展示文档类缺陷');
assert.ok(withLedger.includes('P2.T1'), '必须展示责任节点（派单）');
assert.ok(withLedger.includes('核销率'), '必须展示逐条核销率');
assert.ok(withLedger.includes('仍有 1 条阻塞缺陷未核销'), '必须展示关闭门槛原因');
assert.ok(withLedger.includes('人工豁免'), '必须提供人工豁免入口');
assert.ok(withLedger.includes('复发'), '复发缺陷必须有标记');
assert.ok(withLedger.includes('逐条核销'), '必须说明逐条核销策略');

console.log('[PASS] UI rendering: 方案反馈视图展示五维评分、复杂度、覆盖矩阵、反馈清单与采纳率度量');
console.log('[PASS] UI rendering: 执行期缺陷核销展示缺陷编号、派单节点、核销率、复发标记与人工豁免');
