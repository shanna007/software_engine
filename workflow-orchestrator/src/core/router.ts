/**
 * Static Router shell for the existing twin-graph workflow.
 *
 * The Router owns decision-node branch selection so execution policy is no longer
 * hard-coded in the orchestrator. The baseline policy reproduces the previous
 * behavior exactly. The opt-in risk-aware policy only *adds* the existing
 * `extended` verification branch for high-risk implementation nodes; it never
 * replaces the standard integration path.
 */

import type {GraphNode, RouterPolicy} from '../shared/types.ts';
import {classifyNodeVerification} from './verification.ts';
import {requirementOwnershipOf} from './twin-graph.ts';

export interface RouterDecisionInput {
  readonly decisionNode: GraphNode;
  readonly nodes: readonly GraphNode[];
  readonly availableBranches: readonly string[];
  readonly policy: RouterPolicy;
}

export interface RouterDecision {
  readonly selectedBranch: string;
  readonly selectedBranches: readonly string[];
  readonly policy: RouterPolicy;
  readonly addedBranches: readonly string[];
  readonly highRiskImplementationCodes: readonly string[];
  readonly reason: string;
}

export function resolveRouterPolicy(
  value: RouterPolicy | undefined,
): RouterPolicy {
  return value === 'risk_aware' ? 'risk_aware' : 'baseline';
}

export function routeDecisionNode(input: RouterDecisionInput): RouterDecision {
  const branches = Array.from(
    new Set(
      input.availableBranches
        .map(branch => branch.trim())
        .filter(Boolean),
    ),
  );
  const preferred = input.decisionNode.branchCondition?.trim() ?? '';
  const selectedBranch = branches.includes(preferred)
    ? preferred
    : branches.includes('standard')
      ? 'standard'
      : branches[0] ?? preferred ?? 'standard';
  const highRiskImplementationCodes = input.nodes
    .filter(
      node =>
        node.kind === 'task' &&
        requirementOwnershipOf(node) === 'implements' &&
        (node.verificationClass ?? classifyNodeVerification(node)) ===
          'high_risk',
    )
    .map(node => node.code)
    .sort();
  const canAddExtended =
    input.policy === 'risk_aware' &&
    highRiskImplementationCodes.length > 0 &&
    branches.includes('standard') &&
    branches.includes('extended') &&
    selectedBranch === 'standard';
  const addedBranches = canAddExtended ? ['extended'] : [];
  const selectedBranches = [
    selectedBranch,
    ...addedBranches.filter(branch => branch !== selectedBranch),
  ];

  let reason: string;
  if (input.policy === 'baseline') {
    reason = `基线策略：沿用默认分支 ${selectedBranch}，不追加路由分支。`;
  } else if (selectedBranches.length > 1) {
    reason =
      `风险感知策略：发现高风险实施节点 ${highRiskImplementationCodes.join('、')}，` +
      `在保留 ${selectedBranch} 集成路径的同时追加 extended 验证分支。`;
  } else if (highRiskImplementationCodes.length === 0) {
    reason = `风险感知策略：未发现高风险实施任务，沿用默认分支 ${selectedBranch}。`;
  } else if (!branches.includes('extended')) {
    reason =
      `风险感知策略：发现高风险实施节点 ${highRiskImplementationCodes.join('、')}，` +
      `但当前决策没有 extended 分支，沿用默认分支 ${selectedBranch}。`;
  } else if (selectedBranch !== 'standard') {
    reason =
      `风险感知策略：默认分支为 ${selectedBranch}，当前按既有分支执行。`;
  } else {
    reason = `风险感知策略：未追加分支，沿用默认分支 ${selectedBranch}。`;
  }

  return {
    selectedBranch,
    selectedBranches,
    policy: input.policy,
    addedBranches,
    highRiskImplementationCodes,
    reason,
  };
}
