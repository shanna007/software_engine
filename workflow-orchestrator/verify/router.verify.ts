/**
 * 静态 Router 壳回归：
 * - 默认策略完全保持现有标准分支；
 * - 风险感知策略只在发现高风险实施任务时追加 extended 分支；
 * - 多分支路由不会丢弃标准集成路径；
 * - Router 的扩展分支语义能被 twin-graph 正确调度。
 */

import assert from 'node:assert/strict';
import {resolveWorkflowCustomization} from '../src/core/pm-planner.ts';
import {
  resolveRouterPolicy,
  routeDecisionNode,
} from '../src/core/router.ts';
import {
  computeNextFrontier,
  doesDecisionEdgeMatch,
} from '../src/core/twin-graph.ts';
import type {GraphEdge, GraphNode} from '../src/shared/types.ts';

const baseNode: GraphNode = {
  id: 'base',
  scopeId: 'scope',
  code: 'P2.BASE',
  parentWbsId: null,
  containerNodeId: null,
  phaseId: null,
  phaseTitle: '',
  depth: 1,
  kind: 'task',
  executorKind: 'agent',
  capabilityId: 'native-api',
  assignedRole: 'worker',
  assignedModel: null,
  title: '',
  description: '',
  planningRationale: '',
  requirementRefs: [],
  requirementOwnership: 'supports',
  inputContract: '',
  outputContract: '',
  fileScope: [],
  gateCommand: null,
  branchCondition: null,
  status: 'pending',
  attemptCount: 0,
  maxAttempts: 1,
  collapsed: false,
  positionX: 0,
  positionY: 0,
  width: 0,
  height: 0,
  outputSummary: '',
  restoreTargetCheckpointId: null,
  updatedAt: new Date().toISOString(),
};

function makeNode(overrides: Partial<GraphNode>): GraphNode {
  return {...baseNode, ...overrides};
}

function makeEdge(
  source: string,
  target: string,
  conditionExpr: string | null,
): GraphEdge {
  return {
    id: `edge-${source}-${target}`,
    scopeId: 'scope',
    sourceNodeId: source,
    targetNodeId: target,
    kind: source === 'd1' ? 'pass' : 'dep',
    label: conditionExpr ?? 'dep',
    conditionExpr,
  };
}

const decisionNode = makeNode({
  id: 'd1',
  code: 'P2.D1',
  kind: 'decision',
  executorKind: 'control',
  capabilityId: 'control-plane',
  assignedRole: 'lead',
  branchCondition: 'standard',
});
const highRiskImplementation = makeNode({
  id: 'auth',
  code: 'P2.T1',
  title: '校园身份认证',
  requirementOwnership: 'implements',
  verificationClass: 'high_risk',
});
const highRiskVerifier = makeNode({
  id: 'verify',
  code: 'P3.QA',
  title: '安全审校',
  kind: 'qa_audit',
  requirementOwnership: 'verifies',
  verificationClass: 'high_risk',
});

const branches = ['standard', 'extended'];
const baseline = routeDecisionNode({
  decisionNode,
  nodes: [decisionNode, highRiskImplementation, highRiskVerifier],
  availableBranches: branches,
  policy: 'baseline',
});
assert.deepEqual(
  baseline.selectedBranches,
  ['standard'],
  '基线策略必须保持原有标准分支，不得追加扩展分支',
);
assert.equal(baseline.addedBranches.length, 0);
assert.equal(resolveRouterPolicy(undefined), 'baseline');
assert.equal(resolveRouterPolicy('risk_aware'), 'risk_aware');
assert.equal(
  resolveWorkflowCustomization({}, 'supervised').routerPolicy,
  'baseline',
  '未配置 Router 策略时必须落回基线',
);
assert.equal(
  resolveWorkflowCustomization(
    {routerPolicy: 'risk_aware'},
    'supervised',
  ).routerPolicy,
  'risk_aware',
  '导入 customization 中的 Router 策略必须保留',
);

const riskAware = routeDecisionNode({
  decisionNode,
  nodes: [decisionNode, highRiskImplementation, highRiskVerifier],
  availableBranches: branches,
  policy: 'risk_aware',
});
assert.equal(riskAware.policy, 'risk_aware');
assert.deepEqual(riskAware.selectedBranches, ['standard', 'extended']);
assert.deepEqual(riskAware.addedBranches, ['extended']);
assert.deepEqual(riskAware.highRiskImplementationCodes, ['P2.T1']);
assert.match(riskAware.reason, /高风险实施节点 P2\.T1/u);
assert.equal(
  riskAware.selectedBranches.includes('standard'),
  true,
  '扩展验证只能追加，不能替换标准集成',
);

const noHighRisk = routeDecisionNode({
  decisionNode,
  nodes: [decisionNode, highRiskVerifier],
  availableBranches: branches,
  policy: 'risk_aware',
});
assert.deepEqual(noHighRisk.selectedBranches, ['standard']);
assert.equal(noHighRisk.addedBranches.length, 0);

const noExtendedBranch = routeDecisionNode({
  decisionNode,
  nodes: [decisionNode, highRiskImplementation],
  availableBranches: ['standard'],
  policy: 'risk_aware',
});
assert.deepEqual(noExtendedBranch.selectedBranches, ['standard']);
assert.match(noExtendedBranch.reason, /没有 extended 分支/u);

const standardTask = makeNode({id: 'std', code: 'P2.STD', status: 'pending'});
const extendedTask = makeNode({id: 'ext', code: 'P2.EXT', status: 'pending'});
const selectedDecision = makeNode({
  ...decisionNode,
  status: 'succeeded',
  outputSummary: JSON.stringify({
    selectedBranch: 'standard',
    selectedBranches: ['standard', 'extended'],
  }),
});
const edges = [
  makeEdge(decisionNode.id, standardTask.id, 'standard'),
  makeEdge(decisionNode.id, extendedTask.id, 'extended'),
];
assert.equal(
  doesDecisionEdgeMatch(selectedDecision, edges[0]!),
  true,
  'selectedBranches 中的 standard 必须匹配标准边',
);
assert.equal(
  doesDecisionEdgeMatch(selectedDecision, edges[1]!),
  true,
  'selectedBranches 中的 extended 必须匹配扩展边',
);

const frontier = computeNextFrontier(
  [selectedDecision, standardTask, extendedTask],
  edges,
);
assert.deepEqual(
  [...frontier.readyNodeIds].sort(),
  ['ext', 'std'],
  '追加 extended 后标准分支与扩展验证必须同时就绪',
);
assert.equal(frontier.skipNodeIds.length, 0);

const baselineDecision = makeNode({
  ...selectedDecision,
  outputSummary: JSON.stringify({selectedBranch: 'standard'}),
});
const baselineFrontier = computeNextFrontier(
  [baselineDecision, standardTask, extendedTask],
  edges,
);
assert.deepEqual(baselineFrontier.readyNodeIds, ['std']);
assert.deepEqual(baselineFrontier.skipNodeIds, ['ext']);

console.log(
  '[PASS] router: 基线保持、风险感知追加分支、twin-graph 多分支调度断言通过',
);
