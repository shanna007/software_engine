/**
 * 3-Level Consistency & Structural Validator + Change Impact Analyzer.
 *
 * Level 1 (Structure): Forward DAG acyclicity, Start -> Done reachability,
 *   bounded rework configuration, orphan node check.
 * Level 2 (Spec & Contract): Requirement (FR-xx) coverage across nodes,
 *   Planning Rationale presence, I/O contract continuity, suggested assumptions.
 * Level 3 (Capability, Conflict & Policy): Assigned capability availability and
 *   circuit breaker status (`open` -> blocking Error), parallel mutable `fileScope`
 *   overlap warnings, strict-tier Human Gate enforcement.
 */

import {randomUUID} from 'node:crypto';
import type {
  CapabilityAdapterManifest,
  CapabilityHealthProfile,
  ChangeImpactReport,
  DomainTermEntry,
  GoalSpec,
  GraphEdge,
  GraphNode,
  PermissionTier,
  ValidationIssue,
  ValidationReport,
} from '../shared/types.ts';
import {detectTerminologyDrift} from './ddd.ts';
import {computeDownstreamBlastRadius, hasForwardCycle, isRequirementOwner} from './twin-graph.ts';

function issue(
  level: ValidationIssue['level'],
  category: ValidationIssue['category'],
  message: string,
  suggestion: string,
  nodeCode: string | null = null,
  requirementCode: string | null = null,
): ValidationIssue {
  return {
    id: `val-${randomUUID().slice(0, 8)}`,
    level,
    category,
    nodeCode,
    requirementCode,
    message,
    suggestion,
  };
}

function globsOverlap(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\*+/g, '').replace(/\/+$/, '').trim();
  const pa = norm(a);
  const pb = norm(b);
  if (!pa || !pb) {
    return false;
  }
  return pa.startsWith(pb) || pb.startsWith(pa);
}

export function validateWorkflowSpec(input: {
  readonly workflowId: string;
  readonly goalSpec: GoalSpec;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly capabilities: readonly CapabilityAdapterManifest[];
  readonly healthProfiles: readonly CapabilityHealthProfile[];
  readonly permissionTier: PermissionTier;
  readonly maxReworkIterations: number;
  readonly domainTerms?: readonly DomainTermEntry[];
  readonly dddStrictCheck?: boolean;
}): ValidationReport {
  const issues: ValidationIssue[] = [];
  const execNodes = input.nodes.filter(n => n.kind !== 'phase_container');
  const capById = new Map(input.capabilities.map(c => [c.id, c]));
  const healthById = new Map(
    input.healthProfiles.map(h => [h.capabilityId, h]),
  );

  // Level 1: Structural invariants
  if (execNodes.length === 0) {
    issues.push(
      issue(
        'error',
        'structure',
        '工作流图中没有可执行节点。',
        '请从目标规格生成孪生图，或添加任务节点。',
      ),
    );
  }

  if (hasForwardCycle(input.nodes, input.edges)) {
    issues.push(
      issue(
        'error',
        'structure',
        '孪生图的前向依赖中存在环，且不属于显式返工边。',
        '请移除构成环的 dep/pass/fail 边，或将反馈边改为 `loop`。',
      ),
    );
  }

  const startNode = execNodes.find(n => n.kind === 'start');
  const doneNode = execNodes.find(n => n.kind === 'done');
  if (!startNode) {
    issues.push(
      issue(
        'error',
        'structure',
        '孪生图缺少 START 起点节点。',
        '请添加 START 起点节点，建立确定的执行入口。',
      ),
    );
  }
  if (!doneNode) {
    issues.push(
      issue(
        'error',
        'structure',
        '孪生图缺少 DONE 终点节点。',
        '请添加可从验证门禁到达的 DONE 交付终点节点。',
      ),
    );
  }

  if (startNode && doneNode) {
    const forwardAdj = new Map<string, string[]>();
    for (const n of execNodes) {
      forwardAdj.set(n.id, []);
    }
    for (const e of input.edges) {
      if (e.kind !== 'loop') {
        forwardAdj.get(e.sourceNodeId)?.push(e.targetNodeId);
      }
    }
    const reachable = new Set<string>([startNode.id]);
    const queue = [startNode.id];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const nxt of forwardAdj.get(curr) ?? []) {
        if (!reachable.has(nxt)) {
          reachable.add(nxt);
          queue.push(nxt);
        }
      }
    }
    if (!reachable.has(doneNode.id)) {
      issues.push(
        issue(
          'error',
          'structure',
          '无法沿前向边从 START 到达 DONE 节点。',
          '请通过汇聚节点和门禁，将中间阶段连接至 DONE。',
          doneNode.code,
        ),
      );
    }
    for (const n of execNodes) {
      if (!reachable.has(n.id) && n.kind !== 'ghost') {
        issues.push(
          issue(
            'warning',
            'structure',
            `节点 ${n.code} ("${n.title}"）无法从 START 到达。`,
            '请连接入向依赖边，或移除孤立节点。',
            n.code,
          ),
        );
      }
    }
  }

  // 多层编排：每个并行波次都必须有区块级统一入口（区块主 DEV），
  // 否则跨区块衔接只能靠「知道对方内部结构」，编排自由度受限。
  const waveJoins = execNodes.filter(n => /^P2\.W(\d+)\.JOIN$/u.test(n.code));
  for (const join of waveJoins) {
    const wave = /^P2\.W(\d+)\.JOIN$/u.exec(join.code)?.[1];
    if (!wave) {
      continue;
    }
    if (!execNodes.some(n => n.code === `P2.W${wave}.LEAD`)) {
      issues.push(
        issue(
          'warning',
          'structure',
          `第 ${wave} 波缺少区块主 DEV 统一入口节点（P2.W${wave}.LEAD）。`,
          '为每个并行波次补充统一入口节点，让区块对外只暴露一个契约，降低跨区块耦合。',
          join.code,
        ),
      );
    }
  }

  if (input.maxReworkIterations < 1 || input.maxReworkIterations > 20) {    issues.push(
      issue(
        'error',
        'structure',
        `返工次数上限（${input.maxReworkIterations}）必须在 1 到 20 之间。`,
        '请将 maxReworkIterations 设置在安全范围内，避免无限循环。',
      ),
    );
  }

  // Level 2: Spec coverage, rationale & contracts
  if (!input.goalSpec.goal.trim()) {
    issues.push(
      issue(
        'error',
        'spec_coverage',
        '目标规格缺少明确的目标说明。',
        '编译或运行前，请填写工作流目标。',
      ),
    );
  }

  const coveredReqs = new Set<string>();
  for (const node of execNodes) {
    // 覆盖只认「实施责任节点」：契约/安全/汇聚节点虽引用全部需求，但只是上下文引用，
    // 若把它们算作覆盖，缺失实施责任的需求永远不会被发现。
    if (isRequirementOwner(node)) {
      for (const ref of node.requirementRefs) {
        coveredReqs.add(ref.toUpperCase());
      }
    }
    if (
      (node.kind === 'task' || node.kind === 'qa_audit') &&
      !node.planningRationale.trim()
    ) {
      issues.push(
        issue(
          'warning',
          'spec_coverage',
          `节点 ${node.code} 缺少规划理由。`,
          '请说明在此处拆解该任务的原因，以及它满足的约束。',
          node.code,
        ),
      );
    }
    if (
      node.kind === 'task' &&
      (!node.inputContract.trim() || !node.outputContract.trim())
    ) {
      issues.push(
        issue(
          'warning',
          'contract',
          `任务 ${node.code} 缺少明确的输入输出契约。`,
          '请定义 inputContract 和 outputContract，确保数据交接可靠。',
          node.code,
        ),
      );
    }
  }

  for (const req of input.goalSpec.requirements) {
    if (!coveredReqs.has(req.code.toUpperCase())) {
      issues.push(
        issue(
          req.priority === 'must' ? 'error' : 'warning',
          'spec_coverage',
          `需求 ${req.code} ("${req.title}"）未映射到任何孪生图节点。`,
          `请将 ${req.code} 加入已有任务的 requirementRefs，或添加专用任务。`,
          null,
          req.code,
        ),
      );
    }
  }

  for (const asm of input.goalSpec.assumptions) {
    if (asm.source === 'suggested') {
      issues.push(
        issue(
          'info',
          'spec_coverage',
          `尚未确认的建议假设："${asm.text}"`,
          '请检查并确认或替换目标规格中自动提出的假设。',
        ),
      );
    }
  }

  // Level 3: Capabilities, Parallel Write Conflict & Policy
  for (const node of execNodes) {
    if (node.executorKind === 'control' || node.executorKind === 'human') {
      continue;
    }
    const cap = capById.get(node.capabilityId);
    if (!cap) {
      issues.push(
        issue(
          'error',
          'capability',
          `节点 ${node.code} 绑定了未知能力 "${node.capabilityId}".`,
          '请在节点检查器中分配已注册且已启用的能力。',
          node.code,
        ),
      );
      continue;
    }
    if (!cap.enabled) {
      issues.push(
        issue(
          'error',
          'capability',
          `节点 ${node.code} 绑定了已禁用能力 "${cap.label}".`,
          '请启用该能力，或将节点切换至可用能力。',
          node.code,
        ),
      );
      continue;
    }
    const health = healthById.get(cap.id);
    if (health?.circuitState === 'open') {
      issues.push(
        issue(
          'error',
          'capability',
          `能力 "${cap.label}" 已分配给 ${node.code}，熔断器已断开（${health.lastError || '近期连续失败'}).`,
          '请切换其他能力，或在能力池中重置并重新探测熔断状态。',
          node.code,
        ),
      );
    }
  }

  if (input.permissionTier === 'strict') {
    const hasHumanGate = execNodes.some(n => n.kind === 'human_gate');
    if (!hasHumanGate) {
      issues.push(
        issue(
          'warning',
          'policy',
          '当前权限为严格级别，但图中没有 human_gate 节点。',
          '修改或发布工件前，请添加人工门禁。',
        ),
      );
    }
  }

  // Parallel siblings conflict check (nodes sharing same incoming predecessor)
  const parentsMap = new Map<string, string[]>();
  for (const e of input.edges) {
    if (e.kind !== 'loop') {
      const arr = parentsMap.get(e.targetNodeId) ?? [];
      arr.push(e.sourceNodeId);
      parentsMap.set(e.targetNodeId, arr);
    }
  }

  const taskNodes = execNodes.filter(
    n => n.kind === 'task' && n.fileScope.length > 0,
  );
  for (let i = 0; i < taskNodes.length; i += 1) {
    for (let j = i + 1; j < taskNodes.length; j += 1) {
      const a = taskNodes[i]!;
      const b = taskNodes[j]!;
      const aParents = parentsMap.get(a.id) ?? [];
      const bParents = parentsMap.get(b.id) ?? [];
      const sharesParent = aParents.some(p => bParents.includes(p));
      if (!sharesParent) {
        continue;
      }
      const conflict = a.fileScope.find(sa =>
        b.fileScope.some(sb => globsOverlap(sa, sb)),
      );
      if (conflict) {
        issues.push(
          issue(
            'warning',
            'conflict',
            `同级并行任务 ${a.code} 和 ${b.code} 的文件范围 fileScope 重叠（"${conflict}").`,
            '互不重叠的文件范围可避免并发执行时的竞态。',
            b.code,
          ),
        );
      }
    }
  }

  // Level 4: DDD Ubiquitous Language terminology drift check
  if (
    input.dddStrictCheck !== false &&
    input.domainTerms &&
    input.domainTerms.length > 0
  ) {
    const goalAndReqText = [
      input.goalSpec.goal,
      ...input.goalSpec.requirements.map(r => `${r.title} ${r.description}`),
    ].join('\n');
    for (const drift of detectTerminologyDrift(
      goalAndReqText,
      input.domainTerms,
    )) {
      issues.push(
        issue(
          'warning',
          'ddd_drift',
          `目标规格中存在领域术语漂移（${drift.boundedContext}）：发现不建议使用的别名 "${drift.matchedAlias}"，应使用 "${drift.canonicalTerm}".`,
          `请将 "${drift.matchedAlias}" 替换为规范领域术语 "${drift.canonicalTerm}".`,
        ),
      );
    }
    for (const node of execNodes) {
      const nodeText = `${node.title} ${node.description} ${node.outputContract}`;
      for (const drift of detectTerminologyDrift(nodeText, input.domainTerms)) {
        issues.push(
          issue(
            'warning',
            'ddd_drift',
            `节点 ${node.code} 使用了不建议的别名 "${drift.matchedAlias}"，应使用规范领域术语 "${drift.canonicalTerm}".`,
            `请重命名为 "${drift.canonicalTerm}"，防止智能体之间发生语义漂移。`,
            node.code,
          ),
        );
      }
    }
  }

  const errorCount = issues.filter(i => i.level === 'error').length;
  const warningCount = issues.filter(i => i.level === 'warning').length;
  const infoCount = issues.filter(i => i.level === 'info').length;

  return {
    workflowId: input.workflowId,
    valid: errorCount === 0,
    errorCount,
    warningCount,
    infoCount,
    issues,
    checkedAt: new Date().toISOString(),
  };
}

export function analyzeChangeImpact(input: {
  readonly workflowId: string;
  readonly prevNodes: readonly GraphNode[];
  readonly prevEdges: readonly GraphEdge[];
  readonly nextNodes: readonly GraphNode[];
  readonly nextEdges: readonly GraphEdge[];
}): ChangeImpactReport {
  const prevMap = new Map(input.prevNodes.map(n => [n.id, n]));
  const nextMap = new Map(input.nextNodes.map(n => [n.id, n]));

  const addedIds: string[] = [];
  const modifiedIds: string[] = [];
  const removedCodes: string[] = [];
  const impactedReqs = new Set<string>();

  for (const [id, next] of nextMap) {
    if (next.kind === 'phase_container') {
      continue;
    }
    const prev = prevMap.get(id);
    if (!prev) {
      addedIds.push(id);
      next.requirementRefs.forEach(r => impactedReqs.add(r));
      continue;
    }
    const changed =
      prev.title !== next.title ||
      prev.description !== next.description ||
      prev.capabilityId !== next.capabilityId ||
      prev.gateCommand !== next.gateCommand ||
      prev.inputContract !== next.inputContract ||
      prev.outputContract !== next.outputContract ||
      JSON.stringify(prev.requirementRefs) !==
        JSON.stringify(next.requirementRefs) ||
      JSON.stringify(prev.fileScope) !== JSON.stringify(next.fileScope);

    if (changed) {
      modifiedIds.push(id);
      prev.requirementRefs.forEach(r => impactedReqs.add(r));
      next.requirementRefs.forEach(r => impactedReqs.add(r));
    }
  }

  for (const [id, prev] of prevMap) {
    if (prev.kind !== 'phase_container' && !nextMap.has(id)) {
      removedCodes.push(prev.code);
      prev.requirementRefs.forEach(r => impactedReqs.add(r));
    }
  }

  // Also include edge changes on source nodes
  const prevEdgeSig = new Set(
    input.prevEdges.map(e => `${e.sourceNodeId}->${e.targetNodeId}:${e.kind}`),
  );
  const nextEdgeSig = new Set(
    input.nextEdges.map(e => `${e.sourceNodeId}->${e.targetNodeId}:${e.kind}`),
  );
  for (const e of input.nextEdges) {
    if (!prevEdgeSig.has(`${e.sourceNodeId}->${e.targetNodeId}:${e.kind}`)) {
      modifiedIds.push(e.targetNodeId);
    }
  }
  for (const e of input.prevEdges) {
    if (
      !nextEdgeSig.has(`${e.sourceNodeId}->${e.targetNodeId}:${e.kind}`) &&
      nextMap.has(e.targetNodeId)
    ) {
      modifiedIds.push(e.targetNodeId);
    }
  }

  const seedIds = Array.from(new Set([...addedIds, ...modifiedIds]));
  const downstreamCodes = computeDownstreamBlastRadius(
    input.nextNodes,
    input.nextEdges,
    seedIds,
  );
  const modifiedNodeCodes = modifiedIds
    .map(id => nextMap.get(id)?.code ?? '')
    .filter(Boolean);
  const addedNodeCodes = addedIds
    .map(id => nextMap.get(id)?.code ?? '')
    .filter(Boolean);

  const hasChanges =
    modifiedNodeCodes.length > 0 ||
    addedNodeCodes.length > 0 ||
    removedCodes.length > 0;

  return {
    workflowId: input.workflowId,
    modifiedNodeCodes: Array.from(new Set(modifiedNodeCodes)),
    addedNodeCodes,
    removedNodeCodes: removedCodes,
    affectedDownstreamCodes: downstreamCodes,
    impactedRequirementCodes: Array.from(impactedReqs),
    requiresRevalidation: hasChanges,
    requiresRetrial: hasChanges,
    summary: hasChanges
      ? `已修改 ${modifiedNodeCodes.length}，已新增 ${addedNodeCodes.length}，已移除 ${removedCodes.length}; ${downstreamCodes.length} 个下游节点受影响（${Array.from(impactedReqs).join(', ') || '功能需求无变化'}).`
      : '未检测到结构或语义变化。',
    analyzedAt: new Date().toISOString(),
  };
}
