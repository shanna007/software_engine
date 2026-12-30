/**
 * 变更失效传播（Change Invalidation）。
 *
 * 真实项目里需求是会变的：方案一改，上一次跑完的产物并不自动作废，但如果继续
 * 拿旧产物当真，就会得到「文档说 A、代码做 B」的错位。
 *
 * 这里把「当前方案」与「某次运行当时执行的那份方案（版本快照）」逐项对齐，
 * 算出三件事：
 *   1. 哪些节点必须重跑（需求新增/修改/删除、契约与门禁变化）；
 *   2. 哪些节点可以复用上一轮产物（未受影响，不必烧钱重跑）；
 *   3. 哪些验收口径已作废，必须重新验证。
 *
 * 纯函数，无 IO，便于离线回归。
 */

import type {
  GoalSpec,
  GraphEdge,
  GraphNode,
  InvalidationReport,
  InvalidationStrategy,
  PlanDiff,
  RunInvalidation,
  WorkflowRunRecord,
} from '../shared/types.ts';

interface PlanSnapshot {
  readonly goalSpec: GoalSpec;
  readonly nodes: readonly GraphNode[];
}

function execNodes(nodes: readonly GraphNode[]): readonly GraphNode[] {
  return nodes.filter(n => n.kind !== 'phase_container');
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((value, index) => value === right[index]);
}

export function diffPlans(before: PlanSnapshot, after: PlanSnapshot): PlanDiff {
  // ---- 需求 ----
  const beforeReq = new Map(before.goalSpec.requirements.map(r => [r.code.toUpperCase(), r]));
  const afterReq = new Map(after.goalSpec.requirements.map(r => [r.code.toUpperCase(), r]));
  const addedRequirements = [...afterReq.keys()].filter(code => !beforeReq.has(code));
  const removedRequirements = [...beforeReq.keys()].filter(code => !afterReq.has(code));
  const modifiedRequirements = [...afterReq.keys()].filter(code => {
    const prev = beforeReq.get(code);
    const next = afterReq.get(code);
    if (!prev || !next) {
      return false;
    }
    return (
      prev.title !== next.title ||
      prev.description !== next.description ||
      prev.priority !== next.priority ||
      prev.verifyHint !== next.verifyHint
    );
  });

  // ---- 验收 ----
  const beforeAc = new Map(before.goalSpec.acceptanceCriteria.map(a => [a.code.toUpperCase(), a]));
  const afterAc = new Map(after.goalSpec.acceptanceCriteria.map(a => [a.code.toUpperCase(), a]));
  const addedAcceptance = [...afterAc.keys()].filter(code => !beforeAc.has(code));
  const removedAcceptance = [...beforeAc.keys()].filter(code => !afterAc.has(code));
  const reverifyAcceptance = [...afterAc.keys()].filter(code => {
    const prev = beforeAc.get(code);
    const next = afterAc.get(code);
    if (!prev || !next) {
      return false;
    }
    return prev.verifyCommand !== next.verifyCommand || prev.label !== next.label;
  });

  // ---- 节点 ----
  const beforeNodes = new Map(execNodes(before.nodes).map(n => [n.code, n]));
  const afterNodes = new Map(execNodes(after.nodes).map(n => [n.code, n]));
  const addedNodeCodes = [...afterNodes.keys()].filter(code => !beforeNodes.has(code));
  const removedNodeCodes = [...beforeNodes.keys()].filter(code => !afterNodes.has(code));
  const modifiedNodeCodes = [...afterNodes.keys()].filter(code => {
    const prev = beforeNodes.get(code);
    const next = afterNodes.get(code);
    if (!prev || !next) {
      return false;
    }
    return (
      prev.title !== next.title ||
      prev.description !== next.description ||
      prev.inputContract !== next.inputContract ||
      prev.outputContract !== next.outputContract ||
      prev.gateCommand !== next.gateCommand ||
      prev.capabilityId !== next.capabilityId ||
      !sameList(prev.requirementRefs, next.requirementRefs) ||
      !sameList(prev.fileScope, next.fileScope)
    );
  });

  return {
    addedRequirements,
    removedRequirements,
    modifiedRequirements,
    addedAcceptance,
    removedAcceptance,
    reverifyAcceptance,
    addedNodeCodes,
    removedNodeCodes,
    modifiedNodeCodes,
    changed:
      addedRequirements.length +
        removedRequirements.length +
        modifiedRequirements.length +
        addedAcceptance.length +
        removedAcceptance.length +
        reverifyAcceptance.length +
        addedNodeCodes.length +
        removedNodeCodes.length +
        modifiedNodeCodes.length >
      0,
  };
}

/** 需要重跑的非任务节点：门禁、自检、质量审校都必须在新产物上重新验证。 */
const VERIFICATION_NODE_CODES = /^(P3\.(GATE|SC|QA))$/u;

export function computeRunInvalidation(input: {
  readonly run: WorkflowRunRecord;
  readonly before: PlanSnapshot;
  readonly after: PlanSnapshot;
  readonly runNodes: readonly GraphNode[];
  readonly now?: string;
}): RunInvalidation {
  const now = input.now ?? new Date().toISOString();
  const diff = diffPlans(input.before, input.after);
  const afterTasks = execNodes(input.after.nodes).filter(n => n.kind === 'task');
  const affectedRequirements = new Set<string>([
    ...diff.addedRequirements,
    ...diff.modifiedRequirements,
    ...diff.removedRequirements,
  ]);
  const affectedAcceptance = new Set<string>([
    ...diff.addedAcceptance,
    ...diff.reverifyAcceptance,
    ...diff.removedAcceptance,
  ]);

  const rerun = new Set<string>();
  for (const node of execNodes(input.after.nodes)) {
    const refs = node.requirementRefs.map(r => r.toUpperCase());
    const touchesChangedRequirement = refs.some(code => affectedRequirements.has(code));
    if (
      diff.addedNodeCodes.includes(node.code) ||
      diff.modifiedNodeCodes.includes(node.code) ||
      (node.kind === 'task' && touchesChangedRequirement)
    ) {
      rerun.add(node.code);
      continue;
    }
    // 验收口径变了或新增验收：验证类节点必须重跑。
    if (
      (diff.addedAcceptance.length > 0 || diff.reverifyAcceptance.length > 0) &&
      VERIFICATION_NODE_CODES.test(node.code)
    ) {
      rerun.add(node.code);
    }
    // 有任意变化时，门禁/审校都不得沿用旧结论。
    if (diff.changed && /^P3\.(GATE|SC|QA)$/u.test(node.code)) {
      rerun.add(node.code);
    }
  }

  // 可复用：上一轮跑成功、且不在重跑集合里的任务节点。
  const succeededCodes = new Set(
    input.runNodes
      .filter(n => n.kind === 'task' && (n.status === 'succeeded' || n.status === 'waived'))
      .map(n => n.code),
  );
  const reusable = afterTasks
    .filter(n => succeededCodes.has(n.code) && !rerun.has(n.code))
    .map(n => n.code);

  // 作废的验收 = 新增 + 口径变更 + 归属于受影响需求的验收。
  const requirementIdByCode = new Map(
    input.after.goalSpec.requirements.map(r => [r.code.toUpperCase(), r.id]),
  );
  const affectedRequirementIds = new Set(
    [...affectedRequirements]
      .map(code => requirementIdByCode.get(code))
      .filter((id): id is string => typeof id === 'string'),
  );
  const invalidatedAcceptance = input.after.goalSpec.acceptanceCriteria
    .filter(ac => {
      if (affectedAcceptance.has(ac.code.toUpperCase())) {
        return true;
      }
      return ac.requirementId !== undefined && affectedRequirementIds.has(ac.requirementId);
    })
    .map(ac => ac.code);

  const rerunTasks = [...rerun].filter(code => afterTasks.some(n => n.code === code));
  const totalTasks = afterTasks.length;
  const strategy: InvalidationStrategy = !diff.changed
    ? 'none'
    : diff.removedRequirements.length === 0 &&
        diff.removedNodeCodes.length === 0 &&
        diff.modifiedRequirements.length === 0 &&
        diff.modifiedNodeCodes.length === 0
      ? 'patch'
      : rerunTasks.length >= totalTasks
        ? 'full'
        : 'partial';

  const reuseRate =
    totalTasks === 0 ? 0 : Math.round((reusable.length / totalTasks) * 100) / 100;

  const summary =
    strategy === 'none'
      ? `运行 ${input.run.id} 所依据的方案与当前一致，产物无需作废（任务 ${totalTasks} 个可全部复用）。`
      : `方案已变化（需求 +${diff.addedRequirements.length}/~${diff.modifiedRequirements.length}/-${diff.removedRequirements.length}，`
        + `验收 +${diff.addedAcceptance.length}/重验 ${diff.reverifyAcceptance.length}，`
        + `节点 +${diff.addedNodeCodes.length}/~${diff.modifiedNodeCodes.length}/-${diff.removedNodeCodes.length}）：`
        + `策略 ${strategy}，需重跑 ${rerunTasks.length} 个任务，可复用 ${reusable.length}/${totalTasks}（复用率 ${Math.round(reuseRate * 100)}%），`
        + `作废验收 ${invalidatedAcceptance.length} 条。`;

  return {
    workflowId: input.run.workflowId,
    runId: input.run.id,
    runStatus: input.run.status,
    versionId: input.run.versionId,
    versionTag: input.run.versionTag,
    diff,
    rerunNodeCodes: [...rerun].sort(),
    reusableNodeCodes: reusable,
    invalidatedAcceptanceCodes: invalidatedAcceptance,
    strategy,
    reuseRate,
    summary,
    scannedAt: now,
  };
}

export function summarizeInvalidation(
  workflowId: string,
  runs: readonly RunInvalidation[],
  now = new Date().toISOString(),
): InvalidationReport {
  const changed = runs.filter(r => r.strategy !== 'none');
  const summary =
    runs.length === 0
      ? '该方案还没有历史运行，无需传播变更失效。'
      : changed.length === 0
        ? `${runs.length} 次历史运行所依据的方案与当前一致，无需重跑。`
        : `${runs.length} 次历史运行中有 ${changed.length} 次受本次变更影响：`
          + `${changed
              .map(r => `${r.runId}(${r.strategy}, 重跑 ${r.rerunNodeCodes.length})`)
              .join('；')}`;
  return {workflowId, runs, scannedAt: now, summary};
}

/** 供「变更 → 局部重跑」复用：把必须重跑的节点换算成可直接重置的节点集合。 */
export function rerunResetSet(
  invalidation: RunInvalidation,
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): string[] {
  const targetCodes = new Set(invalidation.rerunNodeCodes);
  const ids = new Set(
    nodes.filter(n => targetCodes.has(n.code)).map(n => n.id),
  );
  // 下游依赖也必须重跑（产物由上游决定），直到 DONE 之前。
  const forward = new Map<string, string[]>();
  for (const node of nodes) {
    forward.set(node.id, []);
  }
  for (const edge of edges) {
    if (edge.kind === 'loop') {
      continue;
    }
    forward.get(edge.sourceNodeId)?.push(edge.targetNodeId);
  }
  const queue = [...ids];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of forward.get(current) ?? []) {
      if (!ids.has(next)) {
        ids.add(next);
        queue.push(next);
      }
    }
  }
  return [...ids];
}
