/**
 * 方案评审与反馈闭环引擎（确定性、可复现、零模型依赖）。
 *
 * 输入一份已编排的方案（目标规格 + 孪生图），输出：
 * 1. 五维独立评分与问题清单（需求覆盖、任务粒度、依赖并行、门禁风险、验收可验证性）；
 * 2. 复杂度画像（把「番茄钟级」与「平台级」方案量化区分开）；
 * 3. 覆盖矩阵（需求 → 节点 → 验收的可追溯关系）。
 *
 * 反馈落地采用「机械可判定的补丁集」：`buildReworkPlan` 只产出能确定生成的
 * 补丁（补齐需求引用、补验收命令、补契约、补节点、补依赖边），其余交人工改写，
 * 保证返工过程可解释、可回滚，不会静默重写整张图。
 */

import {createHash, randomUUID} from 'node:crypto';
import type {
  GoalSpec,
  GraphEdge,
  GraphNode,
  PermissionTier,
  PlanComplexityProfile,
  PlanComplexityTier,
  PlanCoverageMatrixRow,
  PlanFeedbackCategory,
  PlanFeedbackItem,
  PlanFeedbackMetrics,
  PlanFeedbackSeverity,
  PlanReviewCoverage,
  PlanReviewDimension,
  PlanReviewFinding,
  PlanReviewRecord,
  PlanReviewReport,
  PlanReviewScore,
  PlanReworkPatch,
  PlanReworkPlan,
} from '../shared/types.ts';
import {hasForwardCycle, isRequirementOwner} from './twin-graph.ts';

const DIMENSIONS: Readonly<
  Record<PlanReviewDimension, {readonly label: string; readonly weight: number}>
> = {
  requirement_coverage: {label: '需求覆盖度', weight: 0.25},
  task_granularity: {label: '任务粒度与可执行性', weight: 0.2},
  dependency_parallelism: {label: '依赖与并行结构', weight: 0.2},
  gate_risk: {label: '门禁与风险控制', weight: 0.15},
  acceptance_verifiability: {label: '验收可验证性', weight: 0.2},
};

const DIMENSION_ORDER: readonly PlanReviewDimension[] = [
  'requirement_coverage',
  'task_granularity',
  'dependency_parallelism',
  'gate_risk',
  'acceptance_verifiability',
];

const REQUIREMENT_CODE = /^[A-Z]{2,4}-\d+$/;
const ACCEPTANCE_CODE = /^AC-\d+$/;

function percent(numerator: number, denominator: number): number {
  if (denominator <= 0) {
    return 1;
  }
  return Math.max(0, Math.min(1, numerator / denominator));
}

function scaled(value: number, low: number, high: number): number {
  if (high <= low) {
    return 0;
  }
  return Math.round(100 * Math.max(0, Math.min(1, (value - low) / (high - low))));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function isPlaceholderCommand(command: string | null | undefined): boolean {
  const value = (command ?? '').trim();
  if (!value) {
    return true;
  }
  return /^echo(\s|$)/i.test(value);
}

function execNodes(nodes: readonly GraphNode[]): readonly GraphNode[] {
  return nodes.filter(n => n.kind !== 'phase_container');
}

/** 方案内容指纹：只取会改变方案语义的字段，忽略坐标与时间戳。 */
export function computePlanTargetHash(
  goalSpec: GoalSpec,
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): string {
  const projection = {
    title: goalSpec.title,
    goal: goalSpec.goal,
    requirements: goalSpec.requirements.map(r => [r.code, r.title, r.priority]),
    acceptance: goalSpec.acceptanceCriteria.map(a => [
      a.code,
      a.label,
      a.verifyCommand ?? null,
      a.requirementId ?? null,
    ]),
    constraints: goalSpec.constraints,
    nodes: execNodes(nodes)
      .map(n => [
        n.code,
        n.kind,
        n.title,
        n.requirementRefs,
        n.fileScope,
        n.inputContract,
        n.outputContract,
        n.gateCommand ?? null,
        n.planningRationale,
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    edges: edges
      .map(e => [e.sourceNodeId, e.targetNodeId, e.kind, e.conditionExpr ?? null])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  };
  return createHash('sha256').update(JSON.stringify(projection)).digest('hex');
}

interface GraphMetrics {
  readonly forwardLevels: ReadonlyMap<string, number>;
  readonly waveCount: number;
  readonly maxParallelWidth: number;
  readonly criticalPathLength: number;
  readonly orphanCodes: readonly string[];
  readonly acyclic: boolean;
  readonly reachableToDone: boolean;
}

function computeGraphMetrics(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): GraphMetrics {
  const exec = execNodes(nodes);
  const idSet = new Set(exec.map(n => n.id));
  const preds = new Map<string, string[]>();
  for (const n of exec) {
    preds.set(n.id, []);
  }
  for (const e of edges) {
    if (e.kind === 'loop') {
      continue;
    }
    if (idSet.has(e.sourceNodeId) && idSet.has(e.targetNodeId)) {
      preds.get(e.targetNodeId)?.push(e.sourceNodeId);
    }
  }

  // 迭代松弛求最长路径层级；带守卫，遇到前向环时退化为全零而不是死循环。
  const levels = new Map<string, number>(exec.map(n => [n.id, 0]));
  for (let guard = 0; guard <= exec.length + 1; guard += 1) {
    let changed = false;
    for (const n of exec) {
      const incoming = preds.get(n.id) ?? [];
      const candidate =
        incoming.length === 0
          ? 0
          : Math.max(...incoming.map(id => levels.get(id) ?? 0)) + 1;
      if (candidate > (levels.get(n.id) ?? 0)) {
        levels.set(n.id, candidate);
        changed = true;
      }
    }
    if (!changed) {
      break;
    }
  }

  const byLevel = new Map<number, string[]>();
  for (const [id, level] of levels) {
    const list = byLevel.get(level) ?? [];
    list.push(id);
    byLevel.set(level, list);
  }
  const waveSizes = Array.from(byLevel.values()).map(v => v.length);

  // 并行结构只按「任务节点」统计：门禁/检查点/汇聚也占层级，但把它们算进波次
  // 会让任何方案的波次都接近节点数，无法区分串行流水线与真正并行的方案。
  const taskLevels = new Map<number, string[]>();
  for (const n of exec) {
    if (n.kind !== 'task') {
      continue;
    }
    const level = levels.get(n.id) ?? 0;
    const list = taskLevels.get(level) ?? [];
    list.push(n.id);
    taskLevels.set(level, list);
  }
  const taskWaveSizes = Array.from(taskLevels.values()).map(v => v.length);

  const forwardAdj = new Map<string, string[]>();
  for (const n of exec) {
    forwardAdj.set(n.id, []);
  }
  for (const e of edges) {
    if (e.kind === 'loop') {
      continue;
    }
    forwardAdj.get(e.sourceNodeId)?.push(e.targetNodeId);
  }
  const reachable = new Set<string>();
  for (const n of exec) {
    if (n.kind === 'start') {
      const queue = [n.id];
      while (queue.length > 0) {
        const curr = queue.shift()!;
        if (reachable.has(curr)) {
          continue;
        }
        reachable.add(curr);
        for (const next of forwardAdj.get(curr) ?? []) {
          queue.push(next);
        }
      }
    }
  }
  const doneIds = exec.filter(n => n.kind === 'done').map(n => n.id);
  const hasStart = exec.some(n => n.kind === 'start');
  const reachableToDone =
    doneIds.length > 0 && doneIds.every(id => reachable.has(id));

  const orphanCodes = hasStart
    ? exec
        .filter(n => n.kind !== 'ghost' && n.kind !== 'start' && !reachable.has(n.id))
        .map(n => n.code)
    : [];

  return {
    forwardLevels: levels,
    waveCount: taskWaveSizes.length,
    maxParallelWidth:
      taskWaveSizes.length > 0 ? Math.max(...taskWaveSizes) : 0,
    criticalPathLength: waveSizes.length,
    orphanCodes,
    acyclic: !hasForwardCycle(nodes, edges),
    reachableToDone,
  };
}

function distinctLayers(goalSpec: GoalSpec): number {
  const modules = goalSpec.modules ?? [];
  const layers = new Set(modules.map(m => m.layer));
  if (layers.size > 0) {
    return layers.size;
  }
  const topDirs = new Set<string>();
  for (const req of goalSpec.requirements) {
    const match = /(?:^|\s)([a-z][\w-]*\/[\w*./-]+)/.exec(req.description);
    if (match?.[1]) {
      topDirs.add(match[1].split('/')[0] ?? match[1]);
    }
  }
  return Math.max(layers.size, topDirs.size);
}

export function computePlanComplexity(
  goalSpec: GoalSpec,
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): PlanComplexityProfile {
  const exec = execNodes(nodes);
  const metrics = computeGraphMetrics(nodes, edges);
  const moduleCount = goalSpec.modules?.length ?? 0;
  const requirementCount = goalSpec.requirements.length;
  const mustRequirementCount = goalSpec.requirements.filter(
    r => r.priority === 'must',
  ).length;
  const acceptanceCount = goalSpec.acceptanceCriteria.length;
  const taskNodes = exec.filter(n => n.kind === 'task');
  // 只统计需求实施责任节点；路由/标准/扩展/安全等平台任务不算切片。
  const sliceCount = taskNodes.filter(isRequirementOwner).length;
  const layerCount = distinctLayers(goalSpec);
  const gateCount = exec.filter(n =>
    ['gate_shell', 'selfcheck', 'qa_audit'].includes(n.kind),
  ).length;
  const humanGateCount = exec.filter(n => n.kind === 'human_gate').length;
  const checkpointCount = exec.filter(n => n.kind === 'checkpoint').length;

  const score = Math.round(
    0.2 * scaled(requirementCount, 3, 30) +
      0.15 * scaled(moduleCount, 2, 12) +
      0.15 * scaled(metrics.waveCount, 2, 8) +
      0.15 * scaled(sliceCount, 3, 16) +
      0.1 * scaled(exec.length, 10, 80) +
      0.1 * scaled(layerCount, 2, 6) +
      0.1 * scaled(acceptanceCount, 2, 24) +
      0.05 * scaled(gateCount, 2, 10),
  );

  const tier: PlanComplexityTier =
    score < 25
      ? 'basic'
      : score < 50
        ? 'standard'
        : score < 78
          ? 'complex'
          : 'epic';

  const drivers = [
    `${requirementCount} 项需求（must ${mustRequirementCount}）`,
    `${moduleCount} 个设计模块 / ${layerCount} 个分层`,
    `${sliceCount} 个阶段 2 任务切片，分布在 ${metrics.waveCount} 个并行波次`,
    `${acceptanceCount} 条验收标准，${gateCount} 个验证门禁`,
    `关键路径 ${metrics.criticalPathLength} 层，最大并行宽度 ${metrics.maxParallelWidth}`,
  ];

  return {
    tier,
    score,
    moduleCount,
    requirementCount,
    mustRequirementCount,
    acceptanceCount,
    sliceCount,
    waveCount: metrics.waveCount,
    nodeCount: exec.length,
    taskNodeCount: taskNodes.length,
    edgeCount: edges.length,
    gateCount,
    humanGateCount,
    checkpointCount,
    maxParallelWidth: metrics.maxParallelWidth,
    criticalPathLength: metrics.criticalPathLength,
    layerCount,
    drivers,
  };
}

function buildCoverage(
  goalSpec: GoalSpec,
  nodes: readonly GraphNode[],
): PlanReviewCoverage {
  const exec = execNodes(nodes);
  // 覆盖判定只认「实施责任节点」：共享契约与安全扫描节点引用全部需求只是上下文，
  // 若把它们算作覆盖，任何方案的需求覆盖度都会自动满分，评审就失去意义。
  const implementTasks = exec.filter(
    n => n.kind === 'task' && isRequirementOwner(n),
  );
  const evidenceNodes =
    implementTasks.length > 0
      ? implementTasks
      : exec.filter(n => n.kind === 'task');
  const rows: PlanCoverageMatrixRow[] = goalSpec.requirements.map(req => {
    const covering = evidenceNodes.filter(n =>
      n.requirementRefs.map(r => r.toUpperCase()).includes(req.code.toUpperCase()),
    );
    const acceptanceCodes = goalSpec.acceptanceCriteria
      .filter(a => a.requirementId === req.id)
      .map(a => a.code);
    return {
      code: req.code,
      title: req.title,
      priority: req.priority,
      nodeCodes: covering.map(n => n.code),
      acceptanceCodes,
      covered: covering.length > 0,
    };
  });

  const mustRows = rows.filter(r => r.priority === 'must');
  return {
    totalRequirements: rows.length,
    coveredRequirements: rows.filter(r => r.covered).length,
    mustRequirements: mustRows.length,
    coveredMustRequirements: mustRows.filter(r => r.covered).length,
    uncoveredRequirementCodes: rows.filter(r => !r.covered).map(r => r.code),
    rows,
  };
}

interface ReviewInput {
  readonly workflowId: string;
  readonly workflowCode: string;
  readonly workflowTitle: string;
  readonly goalSpec: GoalSpec;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly permissionTier?: PermissionTier;
}

export function reviewPlan(input: ReviewInput): PlanReviewReport {
  const {goalSpec, nodes, edges} = input;
  const exec = execNodes(nodes);
  const metrics = computeGraphMetrics(nodes, edges);
  const complexity = computePlanComplexity(goalSpec, nodes, edges);
  const coverage = buildCoverage(goalSpec, nodes);
  const findings: PlanReviewFinding[] = [];

  const addFinding = (
    category: PlanFeedbackCategory,
    severity: PlanFeedbackSeverity,
    title: string,
    detail: string,
    recommendation: string,
    target: string,
    evidence: readonly string[],
  ): void => {
    findings.push({
      id: `find-${randomUUID().slice(0, 8)}`,
      category,
      severity,
      title,
      detail,
      recommendation,
      target,
      evidence,
    });
  };

  const taskNodes = exec.filter(n => n.kind === 'task');
  const tasks = taskNodes;
  // 只有实施责任节点计入「单任务需求占比」：契约/安全节点引用全部需求只是上下文。
  const sliceTasks = tasks.filter(isRequirementOwner);
  const p2Tasks = tasks.filter(n => n.code.startsWith('P2.'));
  const grainTasks =
    sliceTasks.length > 0 ? sliceTasks : p2Tasks.length > 0 ? p2Tasks : tasks;
  const scores: PlanReviewScore[] = [];

  // ---- 1. 需求覆盖度 ------------------------------------------------------
  {
    const mustRows = coverage.rows.filter(r => r.priority === 'must');
    const shouldRows = coverage.rows.filter(r => r.priority === 'should');
    const mustRatio = percent(
      coverage.coveredMustRequirements,
      coverage.mustRequirements,
    );
    const shouldRatio = percent(
      shouldRows.filter(r => r.covered).length,
      shouldRows.length,
    );
    const acLinked = goalSpec.acceptanceCriteria.filter(a =>
      goalSpec.requirements.some(r => r.id === a.requirementId),
    ).length;
    const acLinkRatio = percent(acLinked, goalSpec.acceptanceCriteria.length);
    const score = Math.round(
      100 * (0.65 * mustRatio + 0.2 * shouldRatio + 0.15 * acLinkRatio),
    );

    for (const row of mustRows.filter(r => !r.covered)) {
      addFinding(
        'requirement_coverage',
        'blocking',
        `需求 ${row.code} 未被任何节点覆盖`,
        `需求「${row.title}」是 must 级需求，但孪生图中没有任何节点把它纳入 requirementRefs，`
          + '执行阶段不会有人负责实现它，最终成品必然缺失该功能。',
        `将 ${row.code} 纳入相关任务节点的 requirementRefs，或为它新增专用任务节点与验收标准。`,
        row.code,
        [`需求优先级：must`, `当前覆盖：0 个节点`],
      );
    }
    for (const row of shouldRows.filter(r => !r.covered)) {
      addFinding(
        'requirement_coverage',
        'minor',
        `需求 ${row.code}（should）未被覆盖`,
        `需求「${row.title}」优先级为 should，当前没有节点覆盖。可在资源允许时补充节点或写入范围说明。`,
        `确认 ${row.code} 是否本迭代交付；若不交付，请在方案的范围取舍中显式说明。`,
        row.code,
        ['需求优先级：should'],
      );
    }
    if (acLinked === 0 && goalSpec.acceptanceCriteria.length > 0) {
      addFinding(
        'acceptance_verifiability',
        'major',
        '验收标准未挂接到任何需求',
        '所有验收标准都没有 requirementId 归属，无法证明「每条需求都有可验证口径」。',
        '为每条验收标准补齐 requirementId，或在 PRD 中用「需求 → AC」编号对齐。',
        'graph',
        [`验收标准 ${goalSpec.acceptanceCriteria.length} 条，挂接 0 条`],
      );
    }

    scores.push({
      dimension: 'requirement_coverage',
      label: DIMENSIONS.requirement_coverage.label,
      score,
      weight: DIMENSIONS.requirement_coverage.weight,
      summary: `must 覆盖 ${coverage.coveredMustRequirements}/${coverage.mustRequirements}，`
        + `should 覆盖 ${shouldRows.filter(r => r.covered).length}/${shouldRows.length}，`
        + `AC 挂接 ${acLinked}/${goalSpec.acceptanceCriteria.length}`,
      evidence: [
        `总需求 ${coverage.totalRequirements} 项`,
        `已覆盖 ${coverage.coveredRequirements} 项`,
        coverage.uncoveredRequirementCodes.length > 0
          ? `未覆盖：${coverage.uncoveredRequirementCodes.join(', ')}`
          : '全部需求均有节点承接',
      ],
    });
  }

  // ---- 2. 任务粒度与可执行性 ----------------------------------------------
  {
    const contractOk = tasks.filter(
      n => n.inputContract.trim() && n.outputContract.trim(),
    ).length;
    const rationaleOk = tasks.filter(n => n.planningRationale.trim()).length;
    const scopeOk = tasks.filter(n => n.fileScope.length > 0).length;
    const broadScope = tasks.filter(n =>
      n.fileScope.some(s => /^src\/\*\*$|^\*\*$/.test(s)),
    );
    const contractRatio = percent(contractOk, tasks.length);
    const rationaleRatio = percent(rationaleOk, tasks.length);
    const scopeRatio = percent(scopeOk, tasks.length);
    const concentration =
      grainTasks.length === 0
        ? 0
        : Math.max(...grainTasks.map(n => n.requirementRefs.length)) /
          Math.max(1, goalSpec.requirements.length);
    const expectedTasks = Math.max(
      3,
      Math.ceil(goalSpec.requirements.length / 3),
    );
    const densityRatio = percent(grainTasks.length, expectedTasks);
    const score = Math.round(
      100 *
        (0.28 * contractRatio +
          0.2 * rationaleRatio +
          0.22 * scopeRatio +
          0.15 * densityRatio +
          0.15 * (1 - Math.min(1, concentration))),
    );

    if (tasks.length === 0) {
      addFinding(
        'task_granularity',
        'blocking',
        '方案中没有可执行任务节点',
        '孪生图缺少 task 类型的节点，执行引擎没有可调度的实施步骤。',
        '重新编译孪生图，或手动补充任务节点后再次评审。',
        'graph',
        ['task 节点数 0'],
      );
    }
    if (tasks.length > 0 && contractRatio < 1) {
      const offenders = tasks
        .filter(n => !n.inputContract.trim() || !n.outputContract.trim())
        .map(n => n.code);
      addFinding(
        'task_granularity',
        'major',
        `${offenders.length} 个任务缺少输入/输出契约`,
        `缺少契约的任务无法判断上游交接什么、下游期待什么：${offenders.join(', ')}。`,
        '为本节点补齐 inputContract 与 outputContract，声明产出文件与接口边界。',
        offenders[0] ?? 'graph',
        offenders.slice(0, 8).map(code => `缺契约：${code}`),
      );
    }
    const heaviestGrain = [...grainTasks].sort(
      (a, b) => b.requirementRefs.length - a.requirementRefs.length,
    )[0];
    if (tasks.length > 0 && densityRatio < 1) {
      addFinding(
        'task_granularity',
        'major',
        `任务粒度过粗：${grainTasks.length} 个任务承载 ${goalSpec.requirements.length} 项需求`,
        `按当前需求规模，方案至少应拆出 ${expectedTasks} 个可独立验证的任务；`
          + '当前任务偏少，单个任务要同时实现多个功能，验收失败时难以定位与局部返工。',
        `把跨多个需求的任务按模块边界再拆分，使每个任务对应 1–3 条需求，并各自具备验收命令。`,
        heaviestGrain?.code ?? tasks[0]?.code ?? 'graph',
        [`期望任务数 ≥ ${expectedTasks}`, `当前任务数 ${grainTasks.length}`],
      );
    }
    if (concentration > 0.6) {
      const heaviest = [...tasks].sort(
        (a, b) => b.requirementRefs.length - a.requirementRefs.length,
      )[0];
      addFinding(
        'task_granularity',
        'major',
        `任务 ${heaviest?.code ?? ''} 承担了 ${Math.round(concentration * 100)}% 的需求`,
        '单个任务覆盖了绝大多数需求，等于把整个方案压成一个「大爆炸式」任务，'
          + '既无法并行，也无法在部分失败时局部回退。',
        '按模块/分层把这个任务拆成多个互斥文件范围的子任务。',
        heaviest?.code ?? 'graph',
        [`该任务引用 ${heaviest?.requirementRefs.length ?? 0} 条需求`],
      );
    }
    if (broadScope.length > 0) {
      addFinding(
        'scope_boundary',
        'minor',
        `${broadScope.length} 个任务的文件范围过宽`,
        `任务 ${broadScope.map(n => n.code).join(', ')} 使用 \`src/**\` 级别的通配范围，`
          + '并行执行时容易与其他任务写同一批文件产生冲突。',
        '把文件范围收敛到具体目录，例如 `src/<module>/**`，保证并行任务互斥。',
        broadScope[0]?.code ?? 'graph',
        broadScope.map(n => `${n.code}: ${n.fileScope.join(', ')}`),
      );
    }

    scores.push({
      dimension: 'task_granularity',
      label: DIMENSIONS.task_granularity.label,
      score,
      weight: DIMENSIONS.task_granularity.weight,
      summary: `任务 ${tasks.length} 个（期望 ≥ ${expectedTasks}），`
        + `契约完整率 ${Math.round(contractRatio * 100)}%，`
        + `最大单任务需求占比 ${Math.round(concentration * 100)}%`,
      evidence: [
        `有输入输出契约 ${contractOk}/${tasks.length}`,
        `有规划理由 ${rationaleOk}/${tasks.length}`,
        `有文件范围 ${scopeOk}/${tasks.length}`,
      ],
    });
  }

  // ---- 3. 依赖与并行结构 --------------------------------------------------
  {
    const hasStart = exec.some(n => n.kind === 'start');
    const hasDone = exec.some(n => n.kind === 'done');
    const parallelGain =
      metrics.waveCount === 0
        ? 0
        : grainTasks.length / metrics.waveCount;
    const parallelScore = Math.min(1, Math.max(0, (parallelGain - 1) / 2));
    const score = Math.round(
      100 *
        (0.3 * (metrics.acyclic ? 1 : 0) +
          0.2 * (metrics.reachableToDone && hasStart && hasDone ? 1 : 0) +
          0.3 * parallelScore +
          0.2 * (1 - percent(metrics.orphanCodes.length, exec.length))),
    );

    if (!metrics.acyclic) {
      addFinding(
        'dependency_parallelism',
        'blocking',
        '孪生图存在前向环',
        '前向依赖中存在环，执行器无法确定拓扑顺序，运行会在就绪判定处挂死。',
        '移除构成环的 dep/pass/fail 边，或把反馈边改为 loop 类型。',
        'graph',
        ['hasForwardCycle = true'],
      );
    }
    if (!hasStart || !hasDone) {
      addFinding(
        'dependency_parallelism',
        'blocking',
        '方案缺少 START 或 DONE 节点',
        '缺少确定入口或交付终点，执行器无法判定方案是否真正完成。',
        '补齐 START 起点与 DONE 终点，并把验证门禁连到 DONE。',
        'graph',
        [`start=${String(hasStart)}`, `done=${String(hasDone)}`],
      );
    }
    if (metrics.orphanCodes.length > 0) {
      addFinding(
        'dependency_parallelism',
        'major',
        `${metrics.orphanCodes.length} 个节点无法从 START 到达`,
        `孤立节点永远不会执行：${metrics.orphanCodes.slice(0, 8).join(', ')}。`,
        '为孤立节点补入向依赖边，或从方案中移除。',
        metrics.orphanCodes[0] ?? 'graph',
        metrics.orphanCodes.slice(0, 8),
      );
    }
    if (
      (complexity.tier === 'complex' || complexity.tier === 'epic') &&
      metrics.waveCount < 2
    ) {
      addFinding(
        'dependency_parallelism',
        'major',
        '复杂方案没有并行波次',
        `复杂度等级为 ${complexity.tier}（指数 ${complexity.score}），但全部任务落在同一波次，`
          + '等于一条串行流水线，既浪费并发能力也放大交付风险。',
        '按模块依赖分层，把互不依赖的模块放进同一波次并行，形成多波次推进。',
        'graph',
        [`waveCount=${metrics.waveCount}`, `taskCount=${tasks.length}`],
      );
    }
    if (tasks.length >= 4 && parallelScore < 0.34) {
      addFinding(
        'dependency_parallelism',
        'minor',
        '并行度偏低',
        `${tasks.length} 个任务只有 ${metrics.criticalPathLength} 层关键路径，`
          + `峰值并行宽度 ${metrics.maxParallelWidth}，方案接近串行执行。`,
        '检查任务切片的依赖声明，解除本可并行的模块间人为串行。',
        'graph',
        [`parallelGain=${round1(parallelGain)}`],
      );
    }

    scores.push({
      dimension: 'dependency_parallelism',
      label: DIMENSIONS.dependency_parallelism.label,
      score,
      weight: DIMENSIONS.dependency_parallelism.weight,
      summary: `合并无环=${String(metrics.acyclic)}，波次 ${metrics.waveCount} 层，`
        + `峰值并行宽度 ${metrics.maxParallelWidth}，孤立节点 ${metrics.orphanCodes.length}`,
      evidence: [
        `可执行节点 ${exec.length} 个`,
        `前向边 ${edges.filter(e => e.kind !== 'loop').length} 条`,
      ],
    });
  }

  // ---- 4. 门禁与风险控制 --------------------------------------------------
  {
    const gateNodes = exec.filter(n =>
      ['gate_shell', 'selfcheck', 'qa_audit', 'human_gate'].includes(n.kind),
    );
    const withCommand = gateNodes.filter(n => !isPlaceholderCommand(n.gateCommand))
      .length;
    const commandRatio = percent(withCommand, gateNodes.length);
    const checkpointRatio = percent(metrics.criticalPathLength, 2) === 1 ? 1 : 0.5;
    const bounded = tasks.filter(n => n.maxAttempts >= 1 && n.maxAttempts <= 5);
    const retryRatio = percent(bounded.length, tasks.length);
    const needsHuman =
      input.permissionTier === 'strict' &&
      goalSpec.requirements.filter(r => r.priority === 'must').length >= 3;
    const humanOk =
      !needsHuman || exec.some(n => n.kind === 'human_gate') ? 1 : 0;
    const constraintText = exec
      .map(n => `${n.description} ${n.planningRationale} ${n.outputContract}`)
      .join('\n');
    const coveredConstraints = goalSpec.constraints.filter(c => {
      const token = c.trim().slice(0, 12);
      return token.length >= 4 && constraintText.includes(token);
    }).length;
    const constraintRatio = percent(
      coveredConstraints,
      goalSpec.constraints.length,
    );

    const score = Math.round(
      100 *
        (0.3 * commandRatio +
          0.15 * checkpointRatio +
          0.2 * retryRatio +
          0.15 * humanOk +
          0.2 * constraintRatio),
    );

    if (gateNodes.length === 0) {
      addFinding(
        'gate_risk',
        'blocking',
        '方案没有任何验证门禁',
        '没有命令门禁或质量审校节点，方案无法证明「完成」是客观成立的。',
        '添加确定性的命令门禁节点（gate_shell）并绑定真实的验收命令。',
        'graph',
        ['gate 节点数 0'],
      );
    } else if (commandRatio < 1) {
      const missing = gateNodes
        .filter(n => isPlaceholderCommand(n.gateCommand))
        .map(n => n.code);
      addFinding(
        'gate_risk',
        'major',
        `${missing.length} 个门禁节点没有真实验证命令`,
        `以下门禁只绑定占位命令（如 echo），执行成功不能证明功能成立：${missing.join(', ')}。`,
        '为每个门禁绑定可执行的测试/构建命令，并确认真实失败时会返回非零退出码。',
        missing[0] ?? 'graph',
        missing.slice(0, 8).map(code => `占位门禁：${code}`),
      );
    }
    if (complexity.checkpointCount < 2) {
      addFinding(
        'gate_risk',
        'major',
        '检查点数量不足，失败无法局部回退',
        `当前只有 ${complexity.checkpointCount} 个检查点。多波次方案应在阶段边界留有检查点，`
          + '否则一次失败就要整体重跑。',
        '在阶段/波次边界补 checkpoint 节点，保留可恢复的 Git 基线。',
        'graph',
        [`checkpoint=${complexity.checkpointCount}`],
      );
    }
    if (retryRatio < 1) {
      addFinding(
        'gate_risk',
        'minor',
        '部分任务的重试上限越界',
        '有任务的 maxAttempts 不在 1..5 之间，可能无限重试或直接放弃。',
        '把任务重试上限调整到 1..5，并让失败最终进入人工门禁。',
        tasks.find(n => n.maxAttempts < 1 || n.maxAttempts > 5)?.code ?? 'graph',
        tasks
          .filter(n => n.maxAttempts < 1 || n.maxAttempts > 5)
          .map(n => `${n.code}: maxAttempts=${n.maxAttempts}`),
      );
    }
    if (humanOk === 0) {
      addFinding(
        'gate_risk',
        'major',
        '严格权限级别缺少人工门禁',
        'permissionTier=strict 且 must 需求不少于 3 条，但方案中没有人工签核节点。',
        '添加 human_gate 节点，在并行编辑或发布前要求操作员确认。',
        'graph',
        ['permissionTier=strict'],
      );
    }
    if (constraintRatio < 0.5 && goalSpec.constraints.length > 0) {
      const uncovered = goalSpec.constraints
        .filter(c => {
          const token = c.trim().slice(0, 12);
          return token.length < 4 || !constraintText.includes(token);
        })
        .slice(0, 5);
      addFinding(
        'gate_risk',
        'major',
        `约束覆盖不足：${uncovered.length} 条约束未落到任何节点`,
        '目标规格中的约束/非功能要求没有出现在任何节点的描述、理由或输出契约里，'
          + '执行时智能体不会主动满足它们。',
        '把每条约束写入对应节点的 planningRationale 或 outputContract，并补充可验证口径。',
        'graph',
        uncovered,
      );
    }

    scores.push({
      dimension: 'gate_risk',
      label: DIMENSIONS.gate_risk.label,
      score,
      weight: DIMENSIONS.gate_risk.weight,
      summary: `门禁 ${gateNodes.length} 个（真实命令 ${withCommand}），`
        + `检查点 ${complexity.checkpointCount}，约束覆盖 `
        + `${coveredConstraints}/${goalSpec.constraints.length}`,
      evidence: [
        `人工门禁 ${complexity.humanGateCount} 个`,
        `任务重试上限合法率 ${Math.round(retryRatio * 100)}%`,
      ],
    });
  }

  // ---- 5. 验收可验证性 ----------------------------------------------------
  {
    const acs = goalSpec.acceptanceCriteria;
    const acWithCommand = acs.filter(a => !isPlaceholderCommand(a.verifyCommand)).length;
    const placeholders = acs.filter(a => isPlaceholderCommand(a.verifyCommand));
    const linked = acs.filter(a =>
      goalSpec.requirements.some(r => r.id === a.requirementId),
    ).length;
    const commandRatio = percent(acWithCommand, acs.length);
    const placeholderRatio = percent(placeholders.length, acs.length);
    const linkRatio = percent(linked, acs.length);
    const densityRatio = percent(acs.length, goalSpec.requirements.length);
    const score = Math.round(
      100 *
        (0.4 * commandRatio +
          0.2 * (1 - placeholderRatio) +
          0.2 * linkRatio +
          0.2 * densityRatio),
    );

    if (acs.length === 0) {
      addFinding(
        'acceptance_verifiability',
        'blocking',
        '方案没有验收标准',
        '没有 AC 就无法判定成品是否满足需求，也无法把失败反馈回具体需求。',
        '为每条需求至少补一条 Given/When/Then 验收标准，并绑定验证命令。',
        'graph',
        ['acceptanceCriteria = 0'],
      );
    }
    if (placeholders.length > 0) {
      addFinding(
        'acceptance_verifiability',
        'major',
        `${placeholders.length} 条验收标准使用占位命令`,
        `以下验收标准只绑定 echo 占位命令，永远返回 0，无法发现真实缺陷：`
          + `${placeholders.map(a => a.code).join(', ')}。`,
        '为这些验收标准替换为真实测试命令（如 node --test / npm test），并确认失败时退出码非零。',
        placeholders[0]?.code ?? 'graph',
        placeholders.slice(0, 8).map(a => `${a.code}: ${a.verifyCommand ?? '(空)'}`),
      );
    }
    if (densityRatio < 1) {
      addFinding(
        'acceptance_verifiability',
        'major',
        `验收标准少于需求数（${acs.length}/${goalSpec.requirements.length}）`,
        '存在没有对应验收口径的需求，这些需求是否正确实现无法判定。',
        '为缺少 AC 的需求补充验收标准，并挂接 requirementId。',
        'graph',
        [`AC ${acs.length} 条`, `需求 ${goalSpec.requirements.length} 条`],
      );
    }
    if (linkRatio < 1) {
      addFinding(
        'acceptance_verifiability',
        'minor',
        `${acs.length - linked} 条验收标准未挂接需求`,
        '未挂接需求的 AC 无法在返工时定位到受影响需求。',
        '为每条 AC 填写 requirementId，形成「需求 → AC → 节点」追踪链。',
        acs.find(a => !goalSpec.requirements.some(r => r.id === a.requirementId))
          ?.code ?? 'graph',
        [`挂接率 ${Math.round(linkRatio * 100)}%`],
      );
    }

    scores.push({
      dimension: 'acceptance_verifiability',
      label: DIMENSIONS.acceptance_verifiability.label,
      score,
      weight: DIMENSIONS.acceptance_verifiability.weight,
      summary: `AC ${acs.length} 条，真实命令 ${acWithCommand}，挂接需求 ${linked}，`
        + `占位命令 ${placeholders.length}`,
      evidence: [
        `AC/需求密度 ${round1(acs.length / Math.max(1, goalSpec.requirements.length))}`,
        `占位命令比例 ${Math.round(placeholderRatio * 100)}%`,
      ],
    });
  }

  const ordered = DIMENSION_ORDER.map(
    dimension => scores.find(s => s.dimension === dimension)!,
  );
  const overallScore = Math.round(
    ordered.reduce((sum, s) => sum + s.score * s.weight, 0),
  );
  const blocking = findings.filter(f => f.severity === 'blocking').length;
  const grade: PlanReviewReport['grade'] =
    overallScore >= 85 && blocking === 0
      ? 'A'
      : overallScore >= 70 && blocking === 0
        ? 'B'
        : overallScore >= 55
          ? 'C'
          : 'D';
  const verdict: PlanReviewReport['verdict'] =
    blocking === 0 && overallScore >= 80
      ? 'ready'
      : blocking > 0 || overallScore < 60
        ? 'needs_rework'
        : 'needs_review';

  const summary =
    `综合 ${overallScore} 分（${grade} 级），${verdict === 'ready' ? '可直接进入试运行与锁版' : verdict === 'needs_review' ? '建议人工复核后进入执行' : '需先按反馈返工'}；`
    + `复杂度 ${complexity.tier}（指数 ${complexity.score}），`
    + `阻断问题 ${blocking} 项，其余提示 ${findings.length - blocking} 项。`;

  return {
    workflowId: input.workflowId,
    workflowCode: input.workflowCode,
    workflowTitle: input.workflowTitle,
    targetHash: computePlanTargetHash(goalSpec, nodes, edges),
    overallScore,
    grade,
    verdict,
    summary,
    scores: ordered,
    findings,
    complexity,
    coverage,
    reviewedAt: new Date().toISOString(),
  };
}

export interface ReworkPlanInput {
  readonly workflowId: string;
  readonly goalSpec: GoalSpec;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly feedback: readonly PlanFeedbackItem[];
  readonly verifyCommand: string;
}

/** 把「已接受」的反馈转换为确定可应用的返工补丁。 */
export function buildReworkPlan(input: ReworkPlanInput): PlanReworkPlan {
  const {goalSpec, nodes, edges, verifyCommand} = input;
  const exec = execNodes(nodes);
  const selected = input.feedback.filter(
    f => f.status === 'accepted' || f.status === 'open',
  );
  const manualFeedbackIds: string[] = [];
  const operations: string[] = [];

  const requirementRefAdditions: PlanReworkPatch['requirementRefAdditions'][number][] =
    [];
  const requirementRefBuffer = new Map<string, string[]>();
  const acceptanceAdditions: PlanReworkPatch['acceptanceAdditions'][number][] = [];
  const acceptancePatches: PlanReworkPatch['acceptancePatches'][number][] = [];
  const requirementAdditions: PlanReworkPatch['requirementAdditions'][number][] = [];
  const contractPatches: PlanReworkPatch['contractPatches'][number][] = [];
  const edgeAdditions: PlanReworkPatch['edgeAdditions'][number][] = [];
  const taskAdditions: PlanReworkPatch['taskAdditions'][number][] = [];

  const knownRequirementCodes = new Set(
    goalSpec.requirements.map(r => r.code.toUpperCase()),
  );
  const knownAcceptanceCodes = new Set(
    goalSpec.acceptanceCriteria.map(a => a.code.toUpperCase()),
  );
  const allTasks = exec.filter(n => n.kind === 'task');
  const implSlices = allTasks.filter(isRequirementOwner);
  // 补引用时优先落到实施责任节点上：契约/安全节点引用全部需求，改它们不解决问题。
  const tasks = implSlices.length > 0 ? implSlices : allTasks;
  // 覆盖判定必须与评审一致：只有实施责任节点算覆盖，否则缺口永远修不上。
  const coveredCodes = new Set(
    tasks.flatMap(n => n.requirementRefs.map(r => r.toUpperCase())),
  );

  let nextAcceptanceIndex = goalSpec.acceptanceCriteria.length + 1;
  const newAcceptanceCode = (): string => {
    let candidate = `AC-${String(nextAcceptanceIndex).padStart(2, '0')}`;
    while (knownAcceptanceCodes.has(candidate)) {
      nextAcceptanceIndex += 1;
      candidate = `AC-${String(nextAcceptanceIndex).padStart(2, '0')}`;
    }
    knownAcceptanceCodes.add(candidate);
    nextAcceptanceIndex += 1;
    return candidate;
  };
  let nextRequirementIndex = goalSpec.requirements.length + 1;

  const pickTargetTask = (hint: string): GraphNode | undefined => {
    const tokens = hint
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fa5]+/)
      .filter(t => t.length >= 2);
    let best: {node: GraphNode; score: number} | undefined;
    for (const node of tasks) {
      const text = `${node.title} ${node.description}`.toLowerCase();
      const score = tokens.filter(t => text.includes(t)).length;
      if (!best || score > best.score) {
        best = {node, score};
      }
    }
    return best && best.score > 0 ? best.node : tasks[0];
  };

  const addAcceptanceFor = (requirementCode: string, title: string): void => {
    const existing = goalSpec.acceptanceCriteria.some(
      a =>
        a.code.toUpperCase() === requirementCode.toUpperCase() ||
        (a.requirementId &&
          goalSpec.requirements.find(r => r.code === requirementCode)?.id ===
            a.requirementId),
    );
    if (existing) {
      return;
    }
    const code = newAcceptanceCode();
    acceptanceAdditions.push({
      code,
      label: `${requirementCode} 可验证：${title.slice(0, 120)}`,
      requirementCode,
      verifyCommand,
    });
    operations.push(`新增验收标准 ${code} 并绑定 ${requirementCode} 的真实验证命令`);
  };

  for (const item of selected) {
    const target = item.target.trim().toUpperCase();
    const targetIsRequirement = REQUIREMENT_CODE.test(target);
    const targetIsAcceptance = ACCEPTANCE_CODE.test(target);
    const targetNode = exec.find(n => n.code.toUpperCase() === target);

    if (item.category === 'requirement_coverage' && targetIsRequirement) {
      if (coveredCodes.has(target)) {
        operations.push(`${target} 已被覆盖，无需补引用`);
        continue;
      }
      const requirement = goalSpec.requirements.find(
        r => r.code.toUpperCase() === target,
      );
      const node = pickTargetTask(`${requirement?.title ?? ''} ${target}`);
      if (node) {
        const buffer = requirementRefBuffer.get(node.code) ?? [];
        if (!buffer.includes(target)) {
          buffer.push(target);
          requirementRefBuffer.set(node.code, buffer);
        }
        coveredCodes.add(target);
        operations.push(`把 ${target} 纳入节点 ${node.code} 的覆盖范围`);
        addAcceptanceFor(target, requirement?.title ?? target);
      } else {
        taskAdditions.push({
          code: `P2.RW${taskAdditions.length + 1}`,
          title: `补实现 ${target}：${requirement?.title ?? ''}`.slice(0, 60),
          description: requirement?.description ?? `实现 ${target} 并补齐验收证据。`,
          rationale:
            '原方案没有节点承接该 must 需求，按反馈补充专用任务节点，避免成品缺失功能。',
          requirementRefs: [target],
          inputContract: '阶段 1 已验证的共享契约',
          outputContract: `${target} 的实现差异与验收证据`,
          fileScope: [`src/${target.toLowerCase()}/**`],
          afterNodeCode: tasks[0]?.code ?? 'P1.CKPT',
        });
        coveredCodes.add(target);
        operations.push(`新增任务节点承接 ${target}（原方案无对应任务）`);
        addAcceptanceFor(target, requirement?.title ?? target);
      }
      continue;
    }

    if (item.category === 'acceptance_verifiability') {
      if (targetIsAcceptance) {
        const ac = goalSpec.acceptanceCriteria.find(
          a => a.code.toUpperCase() === target,
        );
        // 一条「占位验收命令」反馈面向的是同类问题，因此统一替换所有占位命令，
        // 而不是只修被点名的那一条，避免反馈闭环反复处理重复缺陷。
        const placeholders = goalSpec.acceptanceCriteria.filter(candidate =>
          isPlaceholderCommand(candidate.verifyCommand),
        );
        const targets = placeholders.length > 0
          ? placeholders
          : ac
            ? [ac]
            : [];
        for (const candidate of targets) {
          if (acceptancePatches.some(p => p.code === candidate.code)) {
            continue;
          }
          acceptancePatches.push({code: candidate.code, verifyCommand});
          operations.push(
            `把 ${candidate.code} 的占位命令替换为真实验证命令 ${verifyCommand}`,
          );
        }
        if (targets.length === 0) {
          operations.push(`${target} 已有真实验证命令`);
        }
        continue;
      }
      if (targetIsRequirement) {
        const requirement = goalSpec.requirements.find(
          r => r.code.toUpperCase() === target,
        );
        addAcceptanceFor(target, requirement?.title ?? target);
        continue;
      }
      // 「验收标准少于需求数」这类面向整体的反馈：为所有没有验收口径的需求补齐 AC。
      const requirementsWithoutAc = goalSpec.requirements.filter(
        requirement =>
          !goalSpec.acceptanceCriteria.some(
            ac => ac.requirementId === requirement.id,
          ),
      );
      if (requirementsWithoutAc.length === 0) {
        manualFeedbackIds.push(item.id);
        continue;
      }
      for (const requirement of requirementsWithoutAc) {
        addAcceptanceFor(requirement.code, requirement.title);
      }
      operations.push(
        `为 ${requirementsWithoutAc.length} 条缺少验收口径的需求补齐验收标准`,
      );
      continue;
    }

    if (item.category === 'task_granularity') {
      const node = targetNode ?? pickTargetTask(item.title);
      if (!node) {
        manualFeedbackIds.push(item.id);
        continue;
      }
      const patch: {
        nodeCode: string;
        inputContract?: string;
        outputContract?: string;
        planningRationale?: string;
      } = {nodeCode: node.code};
      if (!node.inputContract.trim()) {
        patch.inputContract = '上游交付物与本节点依赖的共享契约';
      }
      if (!node.outputContract.trim()) {
        patch.outputContract = `${node.title} 的实现差异与可核验产出`;
      }
      if (!node.planningRationale.trim()) {
        patch.planningRationale = item.recommendation || '按方案反馈补充规划理由。';
      }
      if (Object.keys(patch).length > 1) {
        contractPatches.push(patch);
        operations.push(`补齐节点 ${node.code} 的输入/输出契约`);
      } else {
        manualFeedbackIds.push(item.id);
      }
      continue;
    }

    if (item.category === 'dependency_parallelism') {
      const orphans = exec.filter(n => {
        const hasIncoming = edges.some(
          e => e.targetNodeId === n.id && e.kind !== 'loop',
        );
        return n.kind !== 'start' && n.kind !== 'ghost' && !hasIncoming;
      });
      if (orphans.length > 0) {
        const anchor = exec.find(n => n.kind === 'checkpoint');
        if (anchor) {
          for (const orphan of orphans) {
            edgeAdditions.push({
              fromNodeCode: anchor.code,
              toNodeCode: orphan.code,
              label: 'reattach',
            });
            operations.push(`把孤立节点 ${orphan.code} 重新接入 ${anchor.code} 之后`);
          }
        } else {
          manualFeedbackIds.push(item.id);
        }
      } else {
        manualFeedbackIds.push(item.id);
      }
      continue;
    }

    if (item.category === 'scope_boundary' && targetNode) {
      const narrow = targetNode.fileScope.filter(s => !/^\*\*$|^src\/\*\*$/.test(s));
      if (narrow.length > 0) {
        operations.push(`节点 ${targetNode.code} 的文件范围已收敛为 ${narrow.join(', ')}`);
      } else {
        manualFeedbackIds.push(item.id);
      }
      continue;
    }

    if (item.category === 'custom' && !targetIsRequirement && !targetIsAcceptance) {
      // 人工自由文本反馈无法机械判定落点，保留人工改写。
      manualFeedbackIds.push(item.id);
      continue;
    }

    manualFeedbackIds.push(item.id);
  }

  const patch: PlanReworkPatch = {
    requirementRefAdditions: Array.from(requirementRefBuffer.entries()).map(
      ([nodeCode, requirementCodes]) => ({nodeCode, requirementCodes}),
    ),
    acceptanceAdditions,
    acceptancePatches,
    requirementAdditions,
    taskAdditions,
    contractPatches,
    edgeAdditions,
  };

  const changeCount =
    requirementRefBuffer.size +
    acceptanceAdditions.length +
    acceptancePatches.length +
    requirementAdditions.length +
    taskAdditions.length +
    contractPatches.length +
    edgeAdditions.length;

  return {
    workflowId: input.workflowId,
    feedbackIds: selected.map(f => f.id),
    patch,
    summary:
      changeCount === 0
        ? '本次反馈没有可机械落地的补丁，需人工改写方案。'
        : `本次返工将应用 ${changeCount} 处确定性补丁（需求引用 ${requirementRefBuffer.size}、`
          + `新增验收 ${acceptanceAdditions.length}、验收命令修正 ${acceptancePatches.length}、`
          + `新增任务 ${taskAdditions.length}、契约补齐 ${contractPatches.length}、`
          + `依赖补边 ${edgeAdditions.length}），另有 ${manualFeedbackIds.length} 条反馈需人工改写。`,
    operations,
    manualFeedbackIds,
  };
}

export function computeFeedbackMetrics(
  feedback: readonly PlanFeedbackItem[],
  reviews: readonly PlanReviewRecord[],
): PlanFeedbackMetrics {
  const count = (status: string): number =>
    feedback.filter(f => f.status === status).length;
  const total = feedback.length;
  const open = count('open');
  const accepted = count('accepted');
  const rejected = count('rejected');
  const resolved = count('resolved');
  const stale = count('stale');

  const categories = Array.from(new Set(feedback.map(f => f.category)));
  const severities = Array.from(new Set(feedback.map(f => f.severity)));

  const sortedReviews = [...reviews].sort((a, b) => a.reviewNo - b.reviewNo);
  const scoreTrend = sortedReviews.map(r => ({
    reviewNo: r.reviewNo,
    overallScore: r.overallScore,
    grade: r.grade,
    createdAt: r.createdAt,
  }));

  const before = sortedReviews[sortedReviews.length - 2];
  const after = sortedReviews[sortedReviews.length - 1];
  const comparison =
    before && after
      ? {
          beforeReviewNo: before.reviewNo,
          afterReviewNo: after.reviewNo,
          scoreDelta: after.overallScore - before.overallScore,
          findingsDelta: after.findings.length - before.findings.length,
          nodeDelta: after.complexity.nodeCount - before.complexity.nodeCount,
          coveredRequirementDelta:
            after.coverage.coveredRequirements - before.coverage.coveredRequirements,
        }
      : null;

  return {
    total,
    open,
    accepted,
    rejected,
    resolved,
    stale,
    adoptionRate: total === 0 ? 0 : round1(((accepted + resolved) / total) * 100) / 100,
    closureRate: total === 0 ? 0 : round1((resolved / total) * 100) / 100,
    byCategory: categories.map(category => ({
      category,
      total: feedback.filter(f => f.category === category).length,
      resolved: feedback.filter(f => f.category === category && f.status === 'resolved')
        .length,
      open: feedback.filter(f => f.category === category && f.status === 'open').length,
    })),
    bySeverity: severities.map(severity => ({
      severity,
      total: feedback.filter(f => f.severity === severity).length,
      resolved: feedback.filter(
        f => f.severity === severity && f.status === 'resolved',
      ).length,
    })),
    reviewCount: scoreTrend.length,
    scoreTrend,
    comparison,
  };
}

/** 执行结果回收：把失败的验收标准与失败节点转成待确认的反馈草稿。 */
export function feedbackDraftsFromRun(input: {
  readonly workflowId: string;
  readonly runId: string;
  readonly runTitle: string;
  readonly acceptance: readonly {
    readonly code: string;
    readonly status: 'passed' | 'failed' | 'unverified';
    readonly evidence?: string;
  }[];
  readonly failedNodeCodes: readonly string[];
}): readonly {
  category: PlanFeedbackCategory;
  severity: PlanFeedbackSeverity;
  target: string;
  title: string;
  detail: string;
  recommendation: string;
}[] {
  const drafts: {
    category: PlanFeedbackCategory;
    severity: PlanFeedbackSeverity;
    target: string;
    title: string;
    detail: string;
    recommendation: string;
  }[] = [];

  for (const ac of input.acceptance) {
    if (ac.status === 'passed') {
      continue;
    }
    drafts.push({
      category: 'acceptance_verifiability',
      severity: ac.status === 'failed' ? 'blocking' : 'major',
      target: ac.code,
      title:
        ac.status === 'failed'
          ? `验收 ${ac.code} 在执行中失败`
          : `验收 ${ac.code} 未被执行验证`,
      detail: `运行 ${input.runTitle}（${input.runId}）中，${ac.code} 状态为 ${ac.status}。`
        + `${ac.evidence ? ` 证据：${ac.evidence.slice(0, 400)}` : ''}`,
      recommendation:
        '依据失败证据修正实现或验收命令，然后重新执行；不要直接放行未验证的验收标准。',
    });
  }

  for (const code of input.failedNodeCodes) {
    drafts.push({
      category: 'task_granularity',
      severity: 'major',
      target: code,
      title: `节点 ${code} 执行失败`,
      detail: `运行 ${input.runTitle} 中节点 ${code} 未通过。`,
      recommendation: '复核该节点的输入契约、文件范围与验收命令，必要时拆分或补充上下文。',
    });
  }

  return drafts;
}
