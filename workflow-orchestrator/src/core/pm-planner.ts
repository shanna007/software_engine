import {randomUUID} from 'node:crypto';
import type {
  CapabilityAdapterManifest,
  CapabilityHealthProfile,
  DesignSpecModule,
  DomainTermEntry,
  GoalRequirement,
  GoalSpec,
  GraphEdge,
  GraphNode,
  PermissionTier,
  PmDecompositionReport,
  PmDecompositionSlice,
  RequirementOwnership,
  WorkflowCustomization,
  WorkflowTemplatePreset,
} from '../shared/types.ts';
import {normalizeScopedPath} from '../shared/file-scope.ts';
import {DEFAULT_WORKFLOW_CUSTOMIZATION} from './presets.ts';
import {selectHealthyCapability} from './telemetry.ts';
import {applyVerificationContracts} from './verification.ts';

function makeNodeId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

function slugifyModule(value: string, fallbackIndex: number): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.slice(0, 22) || `module-${fallbackIndex}`;
}

export function resolveWorkflowCustomization(
  partial: Partial<WorkflowCustomization> | undefined,
  permissionTier: PermissionTier,
): WorkflowCustomization {
  const preset: WorkflowTemplatePreset =
    partial?.templatePreset ?? DEFAULT_WORKFLOW_CUSTOMIZATION.templatePreset;

  const presetBase: WorkflowCustomization =
    preset === 'microservice_hardened'
      ? {
          templatePreset: preset,
          includeHumanGate: true,
          includeSecurityPass: true,
          includeQaAudit: true,
          maxParallelWorkers: 4,
          dddStrictCheck: true,
          pmAgentMode: 'hybrid_llm',
          budgetUsdLimit: 4.0,
          routerPolicy: 'baseline',
        }
      : preset === 'rapid_ui_api'
        ? {
            templatePreset: preset,
            includeHumanGate: false,
            includeSecurityPass: false,
            includeQaAudit: true,
            maxParallelWorkers: 2,
            dddStrictCheck: false,
            pmAgentMode: 'hybrid_llm',
            budgetUsdLimit: 1.5,
            routerPolicy: 'baseline',
          }
        : {
            ...DEFAULT_WORKFLOW_CUSTOMIZATION,
            templatePreset: preset,
            includeHumanGate: permissionTier === 'strict',
          };

  return {
    templatePreset: preset,
    includeHumanGate:
      partial?.includeHumanGate !== undefined
        ? partial.includeHumanGate
        : presetBase.includeHumanGate,
    includeSecurityPass:
      partial?.includeSecurityPass ?? presetBase.includeSecurityPass,
    includeQaAudit: partial?.includeQaAudit ?? presetBase.includeQaAudit,
    maxParallelWorkers: Math.max(
      2,
      Math.min(
        5,
        Math.round(
          partial?.maxParallelWorkers ?? presetBase.maxParallelWorkers,
        ),
      ),
    ),
    dddStrictCheck: partial?.dddStrictCheck ?? presetBase.dddStrictCheck,
    pmAgentMode: partial?.pmAgentMode ?? presetBase.pmAgentMode,
    budgetUsdLimit: Number(
      Math.max(
        0.2,
        Math.min(25, partial?.budgetUsdLimit ?? presetBase.budgetUsdLimit),
      ).toFixed(2),
    ),
    routerPolicy: partial?.routerPolicy ?? presetBase.routerPolicy ?? 'baseline',
  };
}

/**
 * 单一波次的并行上限（同时受 maxParallelWorkers 约束）。
 * 复杂方案不再把模块压扁到 5 个切片，而是分波次保留完整任务宽度。
 */
const WAVE_CAPACITY = 5;
/** 防爆护栏：极端规格最多展开 16 个阶段 2 任务切片。 */
const MAX_SLICES = 16;
const FINAL_VERIFICATION_RANK = 99;

/** 分层到波次的自然顺序：契约 → 数据/安全 → 后端 → 前端 → 集成。 */
const LAYER_WAVE_RANK: Readonly<Record<DesignSpecModule['layer'], number>> = {
  contract: 1,
  data: 2,
  security: 2,
  backend: 3,
  frontend: 4,
  integration: 5,
};

/**
 * 自动化验收模块必须排在所有实现之后：它要按 AC 写测试并核对真实接口，
 * 而不是在实现同一波里凭猜测写导入路径。实现与独立验收分离，
 * 本编排器的测试代码由独立切片实现。
 */
function isAutomationAcceptanceIdentity(
  name: string,
  summary: string,
  scopes: readonly string[],
): boolean {
  return (
    scopes.some(scope => /^test(?:\/|$)/iu.test(normalizeScopedPath(scope))) &&
    /自动化验收|验收测试/iu.test(`${name}\n${summary}`)
  );
}

const LAYER_DIR: Readonly<Record<DesignSpecModule['layer'], string>> = {
  contract: 'shared',
  data: 'data',
  security: 'security',
  backend: 'core',
  frontend: 'ui',
  integration: 'adapters',
};

function inferLayerFromText(text: string): DesignSpecModule['layer'] {
  if (/security|auth|rbac|合规|安全|权限|审计|鉴权/i.test(text)) {
    return 'security';
  }
  if (/ui|portal|frontend|view|page|界面|前端|页面|可视化|大屏/i.test(text)) {
    return 'frontend';
  }
  if (
    /store|db|sqlite|postgres|schema|persistence|table|持久化|数据库|表结构|存储/i.test(
      text,
    )
  ) {
    return 'data';
  }
  if (
    /api|webhook|adapter|gateway|integration|接入|网关|对接|回调|消息/i.test(
      text,
    )
  ) {
    return 'integration';
  }
  if (/contract|shared|type|spec|契约|接口定义|协议/i.test(text)) {
    return 'contract';
  }
  return 'backend';
}

/**
 * 按分层依赖为任务切片分配并行波次。
 *
 * 只有切片数超过单波次容量（WAVE_CAPACITY）的「复杂规格」才分波；
 * 小规格保持原有单波次平面布局，避免改变既有方案形态与节点数量。
 */
function assignWaves(
  modules: readonly DesignSpecModule[],
  capacity: number,
): number[] {
  const singleWaveLimit = Math.max(capacity, WAVE_CAPACITY);
  if (modules.length <= singleWaveLimit) {
    return modules.map(() => 1);
  }
  const ranks = modules.map(m =>
    isAutomationAcceptanceIdentity(m.name, m.summary, m.artifacts)
      ? FINAL_VERIFICATION_RANK
      : LAYER_WAVE_RANK[m.layer],
  );
  const distinct = Array.from(new Set(ranks)).sort((a, b) => a - b);
  const remap = new Map(distinct.map((rank, index) => [rank, index + 1]));
  return ranks.map(rank => remap.get(rank) ?? 1);
}

export function buildStructuralPmSlices(input: {
  readonly goalSpec: GoalSpec;
  readonly customization: WorkflowCustomization;
  readonly domainTerms?: readonly DomainTermEntry[];
}): PmDecompositionSlice[] {
  const {goalSpec, customization, domainTerms} = input;
  const capacity = Math.max(
    2,
    Math.min(WAVE_CAPACITY, customization.maxParallelWorkers),
  );
  const modules: readonly DesignSpecModule[] =
    goalSpec.modules && goalSpec.modules.length > 0
      ? goalSpec.modules
      : synthesizeFallbackModules(goalSpec);

  // 不再压扁到单波次容量：合并只发生在 16 切片的防爆上限处，保证需求覆盖不丢。
  const mergedModules = compactModulesToCap(modules, MAX_SLICES);
  const waves = assignWaves(mergedModules, capacity);
  const termsHint =
    domainTerms && domainTerms.length > 0
      ? `遵循领域驱动设计规范术语（${domainTerms
          .slice(0, 3)
          .map(t => t.canonicalTerm)
          .join(', ')}).`
      : '保持模块接口强类型约束，并隔离模块边界。';

  const usedScopes = new Set<string>();
  const slices: PmDecompositionSlice[] = mergedModules.map((mod, idx) => {
    const scope = deduplicateScope(
      mod.artifacts,
      `src/${slugifyModule(mod.name, idx + 1)}/**`,
      usedScopes,
    );
    const reqRefs =
      mod.relatedFrCodes.length > 0
        ? mod.relatedFrCodes
        : goalSpec.requirements
            .filter((_, rIdx) => rIdx % mergedModules.length === idx)
            .map(r => r.code);
    const finalRefs =
      reqRefs.length > 0
        ? reqRefs
        : [goalSpec.requirements[0]?.code ?? 'FR-01'];

    const isSecurity = mod.layer === 'security';
    const wave = waves[idx] ?? 1;
    return {
      code: `P2.T${idx + 1}`,
      title: mod.name.slice(0, 46),
      phase: 'P2',
      wave,
      layer: mod.layer,
      requirementRefs: finalRefs,
      dependsOnCodes: wave === 1 ? ['P1.T1'] : [],
      assignedRole: isSecurity ? 'evaluator' : 'worker',
      executorKind: 'agent',
      fileScope: scope,
      rationale: `${mod.summary} [分层=${mod.layer}，波次=${wave}，范围=${scope.join(', ')}]. ${termsHint}`,
    };
  });

  // 同一波次内的切片可并发；跨波次依赖上一波次的全部切片。
  const byWave = new Map<number, string[]>();
  for (const slice of slices) {
    const wave = slice.wave ?? 1;
    const list = byWave.get(wave) ?? [];
    list.push(slice.code);
    byWave.set(wave, list);
  }
  return slices.map(slice => {
    const wave = slice.wave ?? 1;
    if (wave <= 1) {
      return slice;
    }
    return {...slice, dependsOnCodes: byWave.get(wave - 1) ?? []};
  });
}

function synthesizeFallbackModules(goalSpec: GoalSpec): DesignSpecModule[] {
  const reqs = goalSpec.requirements;
  if (reqs.length === 0) {
    return [
      {
        name: '核心领域与服务逻辑',
        layer: 'backend',
        summary: goalSpec.goal,
        artifacts: ['src/core/**'],
        relatedFrCodes: ['FR-01'],
      },
      {
        name: '适配器集成与 API 处理',
        layer: 'integration',
        summary: '集成适配器端点、校验模式和错误边界。',
        artifacts: ['src/adapters/**', 'src/api/**'],
        relatedFrCodes: ['FR-01'],
      },
    ];
  }

  // 小规格（≤4 条需求）维持原有的 2 模块切分，避免过度拆分。
  if (reqs.length <= 4) {
    const half = Math.max(1, Math.ceil(reqs.length / 2));
    const aReqs = reqs.slice(0, half);
    const bReqs = reqs.slice(half);
    return [
      {
        name: aReqs[0]?.title.slice(0, 42) || '核心领域与服务逻辑',
        layer: 'backend',
        summary:
          aReqs.map(r => `${r.code}: ${r.description}`).join('\n') ||
          goalSpec.goal,
        artifacts: ['src/core/**'],
        relatedFrCodes: aReqs.map(r => r.code),
      },
      {
        name: bReqs[0]?.title.slice(0, 42) || '适配器集成与 API 处理',
        layer: 'integration',
        summary:
          bReqs.map(r => `${r.code}: ${r.description}`).join('\n') ||
          '集成适配器端点、校验模式和错误边界。',
        artifacts: ['src/adapters/**', 'src/api/**'],
        relatedFrCodes:
          bReqs.length > 0 ? bReqs.map(r => r.code) : aReqs.map(r => r.code),
      },
    ];
  }

  // 复杂规格：按「推断分层 + 需求密度」比例切分模块，模块数与需求规模成比例。
  const targetCount = Math.max(2, Math.min(12, Math.ceil(reqs.length / 2)));
  const buckets = new Map<DesignSpecModule['layer'], GoalRequirement[]>();
  for (const req of reqs) {
    const layer = inferLayerFromText(`${req.title} ${req.description}`);
    const list = buckets.get(layer) ?? [];
    list.push(req);
    buckets.set(layer, list);
  }
  const ordered = Array.from(buckets.entries()).sort(
    (a, b) => LAYER_WAVE_RANK[a[0]] - LAYER_WAVE_RANK[b[0]],
  );
  const chunks: {layer: DesignSpecModule['layer']; reqs: GoalRequirement[]}[] =
    [];
  for (const [layer, list] of ordered) {
    const share = Math.max(
      1,
      Math.round((targetCount * list.length) / reqs.length),
    );
    const size = Math.max(1, Math.ceil(list.length / share));
    for (let i = 0; i < list.length; i += size) {
      chunks.push({layer, reqs: list.slice(i, i + size)});
    }
  }

  return chunks.map((chunk, idx) => {
    const slug = slugifyModule(`${chunk.layer}-${idx + 1}`, idx + 1);
    return {
      name: (chunk.reqs[0]?.title ?? `模块 ${idx + 1}`).slice(0, 42),
      layer: chunk.layer,
      summary: chunk.reqs.map(r => `${r.code}: ${r.description}`).join('\n'),
      artifacts: [`src/${LAYER_DIR[chunk.layer]}/${slug}/**`],
      relatedFrCodes: chunk.reqs.map(r => r.code),
    };
  });
}

function compactModulesToCap(
  modules: readonly DesignSpecModule[],
  cap: number,
): DesignSpecModule[] {
  if (modules.length <= cap) {
    return [...modules];
  }
  const buckets: DesignSpecModule[] = modules.slice(0, cap).map(m => ({
    ...m,
    artifacts: [...m.artifacts],
    relatedFrCodes: [...m.relatedFrCodes],
  }));
  for (let i = cap; i < modules.length; i += 1) {
    const target = buckets[i % cap]!;
    const extra = modules[i]!;
    buckets[i % cap] = {
      ...target,
      summary: `${target.summary}\n+ ${extra.name}: ${extra.summary}`,
      artifacts: Array.from(new Set([...target.artifacts, ...extra.artifacts])),
      relatedFrCodes: Array.from(
        new Set([...target.relatedFrCodes, ...extra.relatedFrCodes]),
      ),
    };
  }
  return buckets;
}

function deduplicateScope(
  proposed: readonly string[],
  fallbackGlob: string,
  used: Set<string>,
): string[] {
  const unique = proposed.filter(s => s && !used.has(s));
  const chosen = unique.length > 0 ? unique : [fallbackGlob];
  for (const s of chosen) {
    used.add(s);
  }
  return chosen;
}

export function planCustomizableTwinGraph(input: {
  readonly scopeId: string;
  readonly goalSpec: GoalSpec;
  readonly capabilities: readonly CapabilityAdapterManifest[];
  readonly healthProfiles: readonly CapabilityHealthProfile[];
  readonly permissionTier: PermissionTier;
  readonly verifyCommand: string;
  readonly customization?: Partial<WorkflowCustomization>;
  readonly pmSlices?: readonly PmDecompositionSlice[];
  readonly domainTerms?: readonly DomainTermEntry[];
}): {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly resolvedCustomization: WorkflowCustomization;
  readonly slices: readonly PmDecompositionSlice[];
} {
  const {
    scopeId,
    goalSpec,
    capabilities,
    healthProfiles,
    permissionTier,
    verifyCommand,
  } = input;
  const now = new Date().toISOString();
  const resolved = resolveWorkflowCustomization(
    input.customization,
    permissionTier,
  );

  const leadCap =
    selectHealthyCapability(capabilities, healthProfiles, 'agent', 'lead')
      ?.id ?? 'native-api';
  const workerCap =
    selectHealthyCapability(capabilities, healthProfiles, 'agent', 'worker')
      ?.id ?? leadCap;
  const evalCap =
    selectHealthyCapability(capabilities, healthProfiles, 'agent', 'evaluator')
      ?.id ?? leadCap;
  const shellCap =
    selectHealthyCapability(capabilities, healthProfiles, 'tool', 'evaluator')
      ?.id ?? 'tool:shell';
  const controlCap =
    selectHealthyCapability(
      capabilities,
      healthProfiles,
      'control',
      'evaluator',
    )?.id ?? 'control:plane';
  const humanCap =
    selectHealthyCapability(capabilities, healthProfiles, 'human', 'lead')
      ?.id ?? 'human-gate';

  const slices =
    input.pmSlices && input.pmSlices.length > 0
      ? input.pmSlices
      : buildStructuralPmSlices({
          goalSpec,
          customization: resolved,
          domainTerms: input.domainTerms,
        });

  const allReqCodes =
    goalSpec.requirements.map(r => r.code).length > 0
      ? goalSpec.requirements.map(r => r.code)
      : ['FR-01'];
  const allAcCodes =
    goalSpec.acceptanceCriteria.map(a => a.code).length > 0
      ? goalSpec.acceptanceCriteria.map(a => a.code)
      : ['AC-01'];

  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];

  // 波次分组必须在阶段容器布局之前确定：容器的宽高随波次数增长。
  const waveList = Array.from(
    new Set(slices.map(slice => slice.wave ?? 1)),
  ).sort((a, b) => a - b);
  const waveCount = Math.max(1, waveList.length);
  const perWave = new Map<
    number,
    {slice: PmDecompositionSlice; index: number}[]
  >();
  slices.forEach((slice, index) => {
    const wave = slice.wave ?? 1;
    const list = perWave.get(wave) ?? [];
    list.push({slice, index});
    perWave.set(wave, list);
  });
  const maxPerWave = Math.max(
    1,
    ...Array.from(perWave.values()).map(list => list.length),
  );
  const waveRowGap = 132;

  const p1ContainerId = makeNodeId('p1');
  const p1CkptId = makeNodeId('p1ckpt');
  const p2ContainerId = makeNodeId('p2');
  const p2CkptId = makeNodeId('p2ckpt');
  const p3ContainerId = makeNodeId('p3');

  const p1Top = 20;
  const p1Width = 840;
  const p1Height = 174;
  const p1CkptY = p1Top + p1Height + 54; // 248
  const p2Top = p1CkptY + 68 + 72; // 388
  const p2Width = Math.max(
    840,
    24 + (waveCount > 1 ? (maxPerWave + 2) * 272 : slices.length * 272),
  );
  const p2Height = 424 + Math.max(0, waveCount - 1) * waveRowGap;
  const p2CkptY = p2Top + p2Height + 50;
  const p3Top = p2CkptY + 68 + 72;
  const p3Width = 840;
  const p3Height = 320;

  nodes.push(
    {
      id: p1ContainerId,
      scopeId,
      code: 'P1',
      parentWbsId: null,
      containerNodeId: null,
      phaseId: p1ContainerId,
      phaseTitle: '阶段 1 · 设计规格与契约计划',
      depth: 0,
      kind: 'phase_container',
      executorKind: 'control',
      capabilityId: controlCap,
      assignedRole: 'lead',
      assignedModel: null,
      title: '阶段 1 · 设计规格与契约',
      description: `汇总目标规格契约、领域驱动设计术语绑定及项目管理任务分解基线（${resolved.templatePreset}).`,
      planningRationale:
        '将架构规划和模式锁定与下游并行代码生成分开。',
      requirementRefs: allReqCodes.slice(0, 2),
      inputContract: goalSpec.inputs.join(' + '),
      outputContract: '已验证的共享契约与工作分解结构',
      fileScope: [],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 1,
      collapsed: false,
      positionX: 40,
      positionY: p1Top,
      width: p1Width,
      height: p1Height,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    },
    {
      id: p2ContainerId,
      scopeId,
      code: 'P2',
      parentWbsId: null,
      containerNodeId: null,
      phaseId: p2ContainerId,
      phaseTitle: '阶段 2 · 并行任务执行',
      depth: 0,
      kind: 'phase_container',
      executorKind: 'control',
      capabilityId: controlCap,
      assignedRole: 'worker',
      assignedModel: null,
      title: `阶段 2 · 并行任务（${slices.length} 路）`,
      description:
        '在互不重叠的文件范围内执行模块任务切片，并处理条件路由、可选安全检查和汇聚屏障。',
      planningRationale:
        '通过独立文件范围提高安全吞吐量，汇聚检查失败时阻断后续执行。',
      requirementRefs: allReqCodes,
      inputContract: '阶段 1 Git 基线 SHA',
      outputContract: '集成后的功能差异与工件',
      fileScope: [],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 1,
      collapsed: false,
      positionX: 40,
      positionY: p2Top,
      width: p2Width,
      height: p2Height,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    },
    {
      id: p3ContainerId,
      scopeId,
      code: 'P3',
      parentWbsId: null,
      containerNodeId: null,
      phaseId: p3ContainerId,
      phaseTitle: '阶段 3 · 验证与恢复',
      depth: 0,
      kind: 'phase_container',
      executorKind: 'control',
      capabilityId: controlCap,
      assignedRole: 'evaluator',
      assignedModel: null,
      title: '阶段 3 · 验证与恢复',
      description:
        '执行确定性命令门禁、领域术语与差异自检、可选独立质量审校、Git 检查点及有界回退循环。',
      planningRationale:
        '将客观命令门禁与独立质量审校分开，并限定自动回退次数。',
      requirementRefs: allAcCodes,
      inputContract: '阶段 2 集成提交 SHA',
      outputContract: goalSpec.outputs.join(' + '),
      fileScope: [],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 1,
      collapsed: false,
      positionX: 40,
      positionY: p3Top,
      width: p3Width,
      height: p3Height,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    },
  );

  // Phase 1 nodes (top clearance >= 56px inside P1)
  const startId = makeNodeId('start');
  const p1TaskId = makeNodeId('p1t1');
  const p1GateId = resolved.includeHumanGate ? makeNodeId('p1gate') : null;

  const dddNote =
    input.domainTerms && input.domainTerms.length > 0
      ? ` 严格遵循领域驱动设计术语表：${input.domainTerms.map(t => t.canonicalTerm).join(', ')}.`
      : '';

  // 约束/非功能要求必须落到具体节点的描述里，否则执行智能体不会主动满足它们，
  // 方案评审也会如实报出「约束覆盖不足」。
  const constraintNote =
    goalSpec.constraints.length > 0
      ? ` 必须满足以下约束：${goalSpec.constraints.join('；')}。`
      : '';

  nodes.push(
    {
      id: startId,
      scopeId,
      code: 'START',
      parentWbsId: p1ContainerId,
      containerNodeId: p1ContainerId,
      phaseId: p1ContainerId,
      phaseTitle: '阶段 1 · 设计规格与契约计划',
      depth: 1,
      kind: 'start',
      executorKind: 'control',
      capabilityId: controlCap,
      assignedRole: 'lead',
      assignedModel: null,
      title: '工作流起点',
      description: `固定初始 Git SHA 并冻结以下设计规格基线："${goalSpec.title}".`,
      planningRationale:
        '建立确定的初始状态及 Git 回退基准。',
      requirementRefs: allReqCodes.slice(0, 1),
      inputContract: goalSpec.inputs.join(' + '),
      outputContract: '基线提交基准',
      fileScope: [],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 1,
      collapsed: false,
      positionX: 64,
      positionY: p1Top + 56,
      width: 196,
      height: 72,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    },
    {
      id: p1TaskId,
      scopeId,
      code: 'P1.T1',
      parentWbsId: p1ContainerId,
      containerNodeId: p1ContainerId,
      phaseId: p1ContainerId,
      phaseTitle: '阶段 1 · 设计规格与契约计划',
      depth: 1,
      kind: 'task',
      executorKind: 'agent',
      capabilityId: leadCap,
      assignedRole: 'lead',
      assignedModel: null,
      title: '锁定接口与共享模式',
      description: `生成共享契约与接口边界，覆盖 ${allReqCodes.join(', ')}.${dddNote}${constraintNote}`,
      planningRationale:
        '提前定义共享契约，防止并行任务之间发生合并冲突。',
      requirementRefs: allReqCodes,
      inputContract: '基线提交基准',
      outputContract: '已验证的共享契约',
      fileScope: ['src/shared/**'],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 2,
      collapsed: false,
      positionX: 336,
      positionY: p1Top + 56,
      width: 212,
      height: 72,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    },
  );

  edges.push({
    id: makeNodeId('edge'),
    scopeId,
    sourceNodeId: startId,
    targetNodeId: p1TaskId,
    kind: 'dep',
    label: 'init',
    conditionExpr: null,
  });

  let phase1ExitId = p1TaskId;
  if (p1GateId) {
    nodes.push({
      id: p1GateId,
      scopeId,
      code: 'P1.GATE',
      parentWbsId: p1ContainerId,
      containerNodeId: p1ContainerId,
      phaseId: p1ContainerId,
      phaseTitle: '阶段 1 · 设计规格与契约计划',
      depth: 1,
      kind: 'human_gate',
      executorKind: 'human',
      capabilityId: humanCap,
      assignedRole: 'lead',
      assignedModel: null,
      title: '人工签核契约与计划',
      description:
        '并行编辑前，评审项目管理智能体的工作分解计划并批准共享契约。',
      planningRationale:
        '多个执行者修改代码前，必须先经人工签核。',
      requirementRefs: allReqCodes.slice(0, 1),
      inputContract: '已验证的共享契约',
      outputContract: '人工批准凭证',
      fileScope: [],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 1,
      collapsed: false,
      positionX: 608,
      positionY: p1Top + 56,
      width: 212,
      height: 72,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    });
    edges.push({
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: p1TaskId,
      targetNodeId: p1GateId,
      kind: 'dep',
      label: 'approve',
      conditionExpr: null,
    });
    phase1ExitId = p1GateId;
  }

  // Explicit Inter-Phase Checkpoint 1 (between Phase 1 & Phase 2)
  nodes.push({
    id: p1CkptId,
    scopeId,
    code: 'P1.CKPT',
    parentWbsId: null,
    containerNodeId: null,
    phaseId: null,
    phaseTitle: '阶段 1 → 阶段 2 物理检查点',
    depth: 1,
    kind: 'checkpoint',
    executorKind: 'control',
    capabilityId: controlCap,
    assignedRole: 'lead',
    assignedModel: null,
    title: '阶段 1 基线物理检查点',
    description:
      '提交阶段 1 设计契约，并在并行执行前创建可恢复的 Git 基线检查点。',
    planningRationale:
      '阶段 2 并行执行者修改隔离工作目录前，固定不可变的 Git 提交。',
    requirementRefs: allReqCodes.slice(0, 1),
    inputContract: p1GateId
      ? '人工批准凭证'
      : '已验证的共享契约',
    outputContract: '阶段 1 Git 基线 SHA',
    fileScope: [],
    gateCommand: null,
    branchCondition: null,
    status: 'pending',
    attemptCount: 0,
    maxAttempts: 1,
    collapsed: false,
    positionX: 336,
    positionY: p1CkptY,
    width: 212,
    height: 68,
    outputSummary: '',
    restoreTargetCheckpointId: null,
    updatedAt: now,
  });

  edges.push({
    id: makeNodeId('edge'),
    scopeId,
    sourceNodeId: phase1ExitId,
    targetNodeId: p1CkptId,
    kind: 'dep',
    label: 'anchor',
    conditionExpr: null,
  });

  // Phase 2 dynamic slices + decision routing + optional security gate + Join
  //
  // 复杂方案（切片跨多个波次）把阶段 2 组织成「波内并行 + 波间串行」：
  // 每波结束有一个汇聚点，下一波依赖上一波的汇聚结果。
  // 单波次方案保持原有的平面布局与节点形态，避免改变既有行为。
  const p2DecisionId = makeNodeId('p2d1');
  const p2StandardId = makeNodeId('p2std');
  const p2ExtendedId = makeNodeId('p2ext');
  const p2SecurityId = resolved.includeSecurityPass
    ? makeNodeId('p2sec')
    : null;
  const p2JoinId = makeNodeId('p2join');
  const waveJoinIds = new Map<number, string>();
  const blockLeadIds = new Map<number, string>();
  if (waveCount > 1) {
    for (const wave of waveList) {
      waveJoinIds.set(wave, makeNodeId(`p2w${wave}join`));
      // 区块级统一入口：每波一个「区块主 DEV」，对上只暴露一个契约，
      // 对上/对下都不需要知道区块内部有几个切片。
      blockLeadIds.set(wave, makeNodeId(`p2w${wave}lead`));
    }
  }

  const p2Row1Y = p2Top + 58;
  const p2Row2Y = p2Top + 190;
  const p2Row3Y = p2Top + 322;
  // 多波次时路由/分支/汇聚三行统一下移到最后一个波次之后。
  const waveExtraY = Math.max(0, waveCount - 1) * waveRowGap;
  const p2DecisionRowY = p2Row2Y + waveExtraY;
  const p2ExtendedRowY = p2Row3Y + waveExtraY;
  const lastWave = waveList[waveList.length - 1] ?? 1;

  const sliceNodeIds: string[] = [];
  slices.forEach((slice, index) => {
    const nodeId = makeNodeId(`p2t${index + 1}`);
    sliceNodeIds.push(nodeId);
    const wave = slice.wave ?? 1;
    const waveIndex = waveCount > 1 ? waveList.indexOf(wave) : 0;
    const localIndex = (perWave.get(wave) ?? []).findIndex(
      entry => entry.index === index,
    );
    const assignedCap =
      slice.executorKind === 'agent-coder' ? 'agent-coder' :
        slice.assignedRole === 'evaluator' ? evalCap : workerCap;
    nodes.push({
      id: nodeId,
      scopeId,
      code: slice.code || `P2.T${index + 1}`,
      parentWbsId: p2ContainerId,
      containerNodeId: p2ContainerId,
      phaseId: p2ContainerId,
      phaseTitle:
        waveCount > 1
          ? `阶段 2 · 第 ${wave} 波并行任务`
          : '阶段 2 · 并行任务执行',
      depth: 1,
      kind: 'task',
      executorKind: slice.executorKind || 'agent',
      capabilityId: assignedCap,
      assignedRole: slice.assignedRole || 'worker',
      assignedModel: null,
      title: slice.title,
      description: `实现 [${slice.layer}] 模块任务切片，目标为 ${slice.requirementRefs.join(', ') || allReqCodes[0]}${waveCount > 1 ? `（第 ${wave} 波）` : ''}`,
      planningRationale: slice.rationale,
      requirementRefs:
        slice.requirementRefs.length > 0
          ? slice.requirementRefs
          : [allReqCodes[0]!],
      inputContract: '阶段 1 Git 基线 SHA',
      outputContract: `${slice.title} 差异`,
      fileScope: slice.fileScope,
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 3,
      collapsed: false,
      positionX: 64 + (Math.max(0, localIndex) + (waveCount > 1 ? 1 : 0)) * 272,
      positionY: p2Row1Y + waveIndex * waveRowGap,
      width: 212,
      height: 76,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    });
    const previousWave = waveList[waveList.indexOf(wave) - 1];
    const forkSource =
      waveCount > 1
        ? (blockLeadIds.get(wave) ?? p1CkptId)
        : p1CkptId;
    edges.push({
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: forkSource,
      targetNodeId: nodeId,
      kind: 'dep',
      label: `fork-${index + 1}`,
      conditionExpr: null,
    });
    void previousWave;
  });

  // 多波次方案：每波生成「区块主 DEV」统一入口 + 汇聚点。
  if (waveCount > 1) {
    for (const wave of waveList) {
      const waveRow = waveList.indexOf(wave);
      const previousWave = waveList[waveRow - 1];
      const leadId = blockLeadIds.get(wave)!;
      const waveSlices = (perWave.get(wave) ?? []).map(entry => slices[entry.index]!);
      const waveRefs = Array.from(
        new Set(waveSlices.flatMap(slice => slice.requirementRefs)),
      );
      const upstream =
        previousWave === undefined
          ? '阶段 1 已验证的共享契约'
          : `第 ${previousWave} 波区块交付（P2.W${previousWave}.JOIN）`;
      nodes.push({
        id: leadId,
        scopeId,
        code: `P2.W${wave}.LEAD`,
        parentWbsId: p2ContainerId,
        containerNodeId: p2ContainerId,
        phaseId: p2ContainerId,
        phaseTitle: `阶段 2 · 第 ${wave} 波并行任务`,
        depth: 1,
        kind: 'task',
        executorKind: 'agent',
        capabilityId: leadCap,
        assignedRole: 'lead',
        assignedModel: null,
        title: `第 ${wave} 波区块主 DEV · 统一入口`,
        description:
          `作为第 ${wave} 波区块的唯一对外入口：接收「${upstream}」，`
          + `在本区块内组织 ${waveSlices.length} 个任务切片（${waveSlices.map(s => s.code).join(', ') || '无'}），`
          + '并只对外提交一份区块契约，其他区块与下游不需要了解本区块内部结构。',
        planningRationale:
          '区块对外只暴露一个契约，区块内部可以自由拆分与调整；这是多层编排（主 Router → 区块主 DEV → workers）中「区块间衔接统一入口」的落点。',
        requirementRefs: waveRefs.length > 0 ? waveRefs : allReqCodes,
        inputContract: upstream,
        outputContract: `区块契约文档 docs/blocks/w${wave}-contract.md：本波对外接口、输入输出、错误码与验收归属`,
        fileScope: [`docs/blocks/w${wave}-contract.md`],
        gateCommand: null,
        branchCondition: null,
        status: 'pending',
        attemptCount: 0,
        maxAttempts: 2,
        collapsed: false,
        positionX: 64,
        positionY: p2Row1Y + waveRow * waveRowGap,
        width: 212,
        height: 76,
        outputSummary: '',
        restoreTargetCheckpointId: null,
        updatedAt: now,
      });
      const leadSource =
        previousWave === undefined
          ? p1CkptId
          : (waveJoinIds.get(previousWave) ?? p1CkptId);
      edges.push({
        id: makeNodeId('edge'),
        scopeId,
        sourceNodeId: leadSource,
        targetNodeId: leadId,
        kind: 'dep',
        label: `block-${wave}-entry`,
        conditionExpr: null,
      });

      const joinId = waveJoinIds.get(wave)!;
      nodes.push({
        id: joinId,
        scopeId,
        code: `P2.W${wave}.JOIN`,
        parentWbsId: p2ContainerId,
        containerNodeId: p2ContainerId,
        phaseId: p2ContainerId,
        phaseTitle: `阶段 2 · 第 ${wave} 波并行任务`,
        depth: 1,
        kind: 'join',
        executorKind: 'control',
        capabilityId: controlCap,
        assignedRole: 'lead',
        assignedModel: null,
        title: `第 ${wave} 波汇聚屏障`,
        description: `等待第 ${wave} 波全部任务切片完成后，统一放行下一波次。`,
        planningRationale:
          '波次之间按分层依赖串行，波内保持并行，避免下游模块读到未完成的共享契约。',
        requirementRefs: allReqCodes,
        inputContract: `第 ${wave} 波任务切片输出`,
        outputContract: `第 ${wave} 波集成快照`,
        fileScope: [],
        gateCommand: null,
        branchCondition: null,
        status: 'pending',
        attemptCount: 0,
        maxAttempts: 1,
        collapsed: false,
        positionX: 64 + (maxPerWave + 1) * 272,
        positionY: p2Row1Y + waveRow * waveRowGap,
        width: 212,
        height: 76,
        outputSummary: '',
        restoreTargetCheckpointId: null,
        updatedAt: now,
      });
      for (const entry of perWave.get(wave) ?? []) {
        edges.push({
          id: makeNodeId('edge'),
          scopeId,
          sourceNodeId: sliceNodeIds[entry.index]!,
          targetNodeId: joinId,
          kind: 'dep',
          label: `wave-${wave}-sync`,
          conditionExpr: null,
        });
      }
    }
  }

  const firstSliceId = sliceNodeIds[0]!;
  // 多波次时路由从最后一波的汇聚点出发；单波次保持原样从首个切片出发。
  const phase2EntryId =
    waveCount > 1 ? (waveJoinIds.get(lastWave) ?? firstSliceId) : firstSliceId;
  const syncSourceIds =
    waveCount > 1
      ? (perWave.get(lastWave) ?? []).map(entry => sliceNodeIds[entry.index]!)
      : sliceNodeIds.slice(1);
  nodes.push(
    {
      id: p2DecisionId,
      scopeId,
      code: 'P2.D1',
      parentWbsId: p2ContainerId,
      containerNodeId: p2ContainerId,
      phaseId: p2ContainerId,
      phaseTitle: '阶段 2 · 并行任务执行',
      depth: 1,
      kind: 'decision',
      executorKind: 'control',
      capabilityId: controlCap,
      assignedRole: 'lead',
      assignedModel: null,
      title: '执行路径路由',
      description:
        '由 Router 选择标准集成路径，并在风险策略要求时追加扩展验证路径；标准集成不会被扩展验证替换。',
      planningRationale:
        '基线保持现有标准路径；风险感知策略在标准集成之外追加扩展验证，避免跳过高风险交付的集成步骤。',
      requirementRefs: allReqCodes.slice(0, 1),
      inputContract: '主要任务切片输出',
      outputContract: 'Router 路由决定（standard，可按策略叠加 extended）',
      fileScope: [],
      gateCommand: null,
      branchCondition: 'standard',
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 1,
      collapsed: false,
      positionX: 64,
      positionY: p2DecisionRowY,
      width: 212,
      height: 76,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    },
    {
      id: p2StandardId,
      scopeId,
      code: 'P2.STD',
      parentWbsId: p2ContainerId,
      containerNodeId: p2ContainerId,
      phaseId: p2ContainerId,
      phaseTitle: '阶段 2 · 并行任务执行',
      depth: 1,
      kind: 'task',
      executorKind: 'agent',
      capabilityId: workerCap,
      assignedRole: 'worker',
      assignedModel: null,
      title: '标准集成与文档',
      description: '连接跨模块接口，完成运行时集成。',
      planningRationale:
        '未触发扩展加固时，使用快速集成分支。',
      requirementRefs: allReqCodes.slice(0, 1),
      inputContract: '主要任务切片输出',
      outputContract: '标准集成差异',
      fileScope: ['src/index.ts'],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 2,
      collapsed: false,
      positionX: 336,
      positionY: p2DecisionRowY,
      width: 212,
      height: 76,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    },
    {
      id: p2ExtendedId,
      scopeId,
      code: 'P2.EXT',
      parentWbsId: p2ContainerId,
      containerNodeId: p2ContainerId,
      phaseId: p2ContainerId,
      phaseTitle: '阶段 2 · 并行任务执行',
      depth: 1,
      kind: 'task',
      executorKind: 'agent',
      capabilityId: evalCap,
      assignedRole: 'evaluator',
      assignedModel: null,
      title: '扩展契约与压力检查',
      description:
        '阶段 3 认证前，深入检查边界情况与故障恢复能力。',
      planningRationale:
        '为高风险迭代提供明确可选的条件分支。',
      requirementRefs: allReqCodes.slice(-1),
      inputContract: '主要任务切片输出',
      outputContract: '扩展验证记录',
      fileScope: ['docs/**'],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 2,
      collapsed: false,
      positionX: 336,
      positionY: p2ExtendedRowY,
      width: 212,
      height: 76,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    },
  );

  if (p2SecurityId) {
    nodes.push({
      id: p2SecurityId,
      scopeId,
      code: 'P2.SEC',
      parentWbsId: p2ContainerId,
      containerNodeId: p2ContainerId,
      phaseId: p2ContainerId,
      phaseTitle: '阶段 2 · 并行任务执行',
      depth: 1,
      kind: 'task',
      executorKind: 'agent',
      capabilityId: evalCap,
      assignedRole: 'evaluator',
      assignedModel: null,
      title: '安全与约束扫描',
      description:
        '检查阶段 2 全部改动是否遵循工程宪法、路径限制和授权边界。',
      planningRationale:
        '由工作流模板配置启用，确保合并前完成安全检查。',
      requirementRefs: allReqCodes,
      inputContract: '集成后的模块差异',
      outputContract: '安全检查',
      fileScope: [],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 2,
      collapsed: false,
      positionX: 608,
      positionY: p2DecisionRowY,
      width: 212,
      height: 76,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    });
  }

  nodes.push({
    id: p2JoinId,
    scopeId,
    code: 'P2.JOIN',
    parentWbsId: p2ContainerId,
    containerNodeId: p2ContainerId,
    phaseId: p2ContainerId,
    phaseTitle: '阶段 2 · 并行任务执行',
    depth: 1,
    kind: 'join',
    executorKind: 'control',
    capabilityId: controlCap,
    assignedRole: 'lead',
    assignedModel: null,
    title: '阶段 2 汇聚屏障',
    description:
      '同步并行任务切片及路由分支，形成统一的待验证快照。',
    planningRationale:
      '确保任务切片全部完成后才执行验证门禁。',
    requirementRefs: allReqCodes,
    inputContract: '阶段 2 所有活动分支工件',
    outputContract: '统一待验证快照',
    fileScope: [],
    gateCommand: null,
    branchCondition: null,
    status: 'pending',
    attemptCount: 0,
    maxAttempts: 1,
    collapsed: false,
    positionX: 608,
    positionY: p2ExtendedRowY,
    width: 212,
    height: 76,
    outputSummary: '',
    restoreTargetCheckpointId: null,
    updatedAt: now,
  });

  edges.push(
    {
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: phase2EntryId,
      targetNodeId: p2DecisionId,
      kind: 'dep',
      label: 'route',
      conditionExpr: null,
    },
    {
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: p2DecisionId,
      targetNodeId: p2StandardId,
      kind: 'pass',
      label: 'standard',
      conditionExpr: 'standard',
    },
    {
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: p2DecisionId,
      targetNodeId: p2ExtendedId,
      kind: 'pass',
      label: 'extended',
      conditionExpr: 'extended',
    },
  );

  for (const id of syncSourceIds) {
    edges.push({
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: id,
      targetNodeId: p2SecurityId ?? p2JoinId,
      kind: 'dep',
      label: 'sync',
      conditionExpr: null,
    });
  }
  edges.push(
    {
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: p2StandardId,
      targetNodeId: p2SecurityId ?? p2JoinId,
      kind: 'dep',
      label: 'sync',
      conditionExpr: null,
    },
    {
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: p2ExtendedId,
      targetNodeId: p2SecurityId ?? p2JoinId,
      kind: 'dep',
      label: 'sync',
      conditionExpr: null,
    },
  );
  if (p2SecurityId) {
    edges.push({
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: p2SecurityId,
      targetNodeId: p2JoinId,
      kind: 'dep',
      label: 'cleared',
      conditionExpr: null,
    });
  }

  // Explicit Inter-Phase Checkpoint 2 (between Phase 2 & Phase 3)
  nodes.push({
    id: p2CkptId,
    scopeId,
    code: 'P2.CKPT',
    parentWbsId: null,
    containerNodeId: null,
    phaseId: null,
    phaseTitle: '阶段 2 → 阶段 3 物理检查点',
    depth: 1,
    kind: 'checkpoint',
    executorKind: 'control',
    capabilityId: controlCap,
    assignedRole: 'evaluator',
    assignedModel: null,
    title: '阶段 2 集成物理检查点',
    description:
      '阶段 3 验证前，将阶段 2 并行任务的集成改动提交为干净的 Git 检查点。',
    planningRationale:
      '将实现状态与阶段 3 命令门禁及回退边界分开。',
    requirementRefs: allReqCodes,
    inputContract: '统一待验证快照',
    outputContract: '阶段 2 集成提交 SHA',
    fileScope: [],
    gateCommand: null,
    branchCondition: null,
    status: 'pending',
    attemptCount: 0,
    maxAttempts: 1,
    collapsed: false,
    positionX: 336,
    positionY: p2CkptY,
    width: 212,
    height: 68,
    outputSummary: '',
    restoreTargetCheckpointId: null,
    updatedAt: now,
  });

  edges.push({
    id: makeNodeId('edge'),
    scopeId,
    sourceNodeId: p2JoinId,
    targetNodeId: p2CkptId,
    kind: 'dep',
    label: 'checkpoint',
    conditionExpr: null,
  });

  // Phase 3 Verification, Audit & Recovery Loop
  const gateId = makeNodeId('p3gate');
  const selfcheckId = makeNodeId('p3sc');
  const qaId = resolved.includeQaAudit ? makeNodeId('p3qa') : null;
  const ckptId = makeNodeId('p3ckpt');
  const restoreId = makeNodeId('p3rst');
  const doneId = makeNodeId('p3done');

  const p3Row1Y = p3Top + 58;
  const p3Row2Y = p3Top + 194;

  nodes.push(
    {
      id: gateId,
      scopeId,
      code: 'P3.GATE',
      parentWbsId: p3ContainerId,
      containerNodeId: p3ContainerId,
      phaseId: p3ContainerId,
      phaseTitle: '阶段 3 · 验证与恢复',
      depth: 1,
      kind: 'gate_shell',
      executorKind: 'tool',
      capabilityId: shellCap,
      assignedRole: 'evaluator',
      assignedModel: null,
      title: '确定性命令门禁',
      description: `执行验证命令：${verifyCommand}${constraintNote}`,
      planningRationale:
        '质量审校前先检查客观退出码，防止自行判定通过，并逐条核对约束是否被覆盖。',
      requirementRefs: allAcCodes,
      inputContract: '阶段 2 集成提交 SHA',
      outputContract: '门禁退出码与日志',
      fileScope: [],
      gateCommand: verifyCommand,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 2,
      collapsed: false,
      positionX: 64,
      positionY: p3Row1Y,
      width: 212,
      height: 74,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    },
    {
      id: selfcheckId,
      scopeId,
      code: 'P3.SC',
      parentWbsId: p3ContainerId,
      containerNodeId: p3ContainerId,
      phaseId: p3ContainerId,
      phaseTitle: '阶段 3 · 验证与恢复',
      depth: 1,
      kind: 'selfcheck',
      executorKind: 'tool',
      capabilityId: shellCap,
      assignedRole: 'evaluator',
      assignedModel: null,
      title: '差异、验收标准与领域术语漂移检查',
      description:
        '检查 git diff、验收标准覆盖情况及领域驱动设计统一术语的一致性。',
      planningRationale:
        '提前发现术语漂移及验收证据缺失。',
      requirementRefs: allAcCodes,
      inputContract: '门禁退出码与日志',
      outputContract: '差异与领域术语证据清单',
      fileScope: [],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 2,
      collapsed: false,
      positionX: 336,
      positionY: p3Row1Y,
      width: 212,
      height: 74,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    },
  );

  if (qaId) {
    nodes.push({
      id: qaId,
      scopeId,
      code: 'P3.QA',
      parentWbsId: p3ContainerId,
      containerNodeId: p3ContainerId,
      phaseId: p3ContainerId,
      phaseTitle: '阶段 3 · 验证与恢复',
      depth: 1,
      kind: 'qa_audit',
      executorKind: 'agent',
      capabilityId: evalCap,
      assignedRole: 'evaluator',
      assignedModel: null,
      title: '独立质量审校',
      description:
        '严格依据目标规格的约束和验收标准评估交付物。',
      planningRationale:
        '依据独立评估结论，选择提交检查点或在限定次数内失败回退。',
      requirementRefs: allAcCodes,
      inputContract: '差异与领域术语证据清单',
      outputContract: '失败即阻断的 JSON 审校结论',
      fileScope: [],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 3,
      collapsed: false,
      positionX: 608,
      positionY: p3Row1Y,
      width: 212,
      height: 74,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    });
  }

  nodes.push(
    {
      id: ckptId,
      scopeId,
      code: 'P3.CKPT',
      parentWbsId: p3ContainerId,
      containerNodeId: p3ContainerId,
      phaseId: p3ContainerId,
      phaseTitle: '阶段 3 · 验证与恢复',
      depth: 1,
      kind: 'checkpoint',
      executorKind: 'control',
      capabilityId: controlCap,
      assignedRole: 'evaluator',
      assignedModel: null,
      title: 'Git 物理检查点',
      description: '提交已认证的隔离工作目录状态，并为持久快照打标签。',
      planningRationale:
        '验证通过后保存可恢复的里程碑快照。',
      requirementRefs: allAcCodes.slice(0, 1),
      inputContract: qaId ? '审校通过结论' : '已通过自检',
      outputContract: 'Git 提交 SHA 与标签',
      fileScope: [],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 1,
      collapsed: false,
      positionX: 336,
      positionY: p3Row2Y,
      width: 212,
      height: 74,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    },
    {
      id: restoreId,
      scopeId,
      code: 'P3.RST',
      parentWbsId: p3ContainerId,
      containerNodeId: p3ContainerId,
      phaseId: p3ContainerId,
      phaseTitle: '阶段 3 · 验证与恢复',
      depth: 1,
      kind: 'restore',
      executorKind: 'control',
      capabilityId: controlCap,
      assignedRole: 'evaluator',
      assignedModel: null,
      title: '有界恢复回退',
      description:
        '失败时创建非破坏性的 Git 恢复引用，并回退执行位置。',
      planningRationale:
        '将调试工件保留在恢复分支中，重试次数不超过 maxReworkIterations。',
      requirementRefs: allAcCodes.slice(0, 1),
      inputContract: '审校失败 / 门禁错误',
      outputContract: '恢复分支引用与重新启用的执行位置',
      fileScope: [],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 3,
      collapsed: false,
      positionX: 64,
      positionY: p3Row2Y,
      width: 212,
      height: 74,
      outputSummary: '',
      // 返工必须回到「阶段 2 之前」：只回退到门禁会把同一份产物反复重验，
      // 实现任务永远不重跑（实测 4 轮返工 1.5 秒空转）。这里显式声明回退起点。
      restoreTargetCheckpointId: p1CkptId,
      updatedAt: now,
    },
    {
      id: doneId,
      scopeId,
      code: 'DONE',
      parentWbsId: p3ContainerId,
      containerNodeId: p3ContainerId,
      phaseId: p3ContainerId,
      phaseTitle: '阶段 3 · 验证与恢复',
      depth: 1,
      kind: 'done',
      executorKind: 'control',
      capabilityId: controlCap,
      assignedRole: 'lead',
      assignedModel: null,
      title: '认证交付完成',
      description: '所有门禁、约束及验收标准均已满足。',
      planningRationale: '最终节点确认设计规格已全部落实。',
      requirementRefs: allAcCodes,
      inputContract: 'Git 提交 SHA 与标签',
      outputContract: goalSpec.outputs.join(' + '),
      fileScope: [],
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 1,
      collapsed: false,
      positionX: 608,
      positionY: p3Row2Y,
      width: 212,
      height: 74,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    },
  );

  edges.push(
    {
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: p2CkptId,
      targetNodeId: gateId,
      kind: 'dep',
      label: 'verify',
      conditionExpr: null,
    },
    {
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: gateId,
      targetNodeId: selfcheckId,
      kind: 'pass',
      label: 'exit 0',
      conditionExpr: null,
    },
    {
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: gateId,
      targetNodeId: restoreId,
      kind: 'fail',
      label: 'gate fail',
      conditionExpr: null,
    },
    ...(qaId
      ? [
          {
            id: makeNodeId('edge'),
            scopeId,
            sourceNodeId: selfcheckId,
            targetNodeId: qaId,
            kind: 'dep' as const,
            label: 'audit',
            conditionExpr: null,
          },
          {
            id: makeNodeId('edge'),
            scopeId,
            sourceNodeId: qaId,
            targetNodeId: ckptId,
            kind: 'pass' as const,
            label: 'pass',
            conditionExpr: null,
          },
          {
            id: makeNodeId('edge'),
            scopeId,
            sourceNodeId: qaId,
            targetNodeId: restoreId,
            kind: 'fail' as const,
            label: 'qa fail',
            conditionExpr: null,
          },
        ]
      : [
          {
            id: makeNodeId('edge'),
            scopeId,
            sourceNodeId: selfcheckId,
            targetNodeId: ckptId,
            kind: 'dep' as const,
            label: 'commit',
            conditionExpr: null,
          },
        ]),
    {
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: restoreId,
      targetNodeId: p1CkptId,
      kind: 'loop',
      label: 'rework',
      conditionExpr: null,
    },
    {
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: ckptId,
      targetNodeId: doneId,
      kind: 'dep',
      label: 'certify',
      conditionExpr: null,
    },
  );

  // 显式标注「需求归属」：只有阶段 2 实施切片对需求负责；契约、安全检查、
  // 汇聚屏障虽然引用全部需求，但只是上下文引用，不能据 requirementRefs 判定归属。
  const sliceIds = new Set(sliceNodeIds);
  // 自动化验收切片只验证 AC，不对业务需求承担「实现」责任；否则需求覆盖会被测试
  // 切片冒充，缺陷也会因 path 命中 test/** 被派给测试作者而不是真正的实现者。
  const verificationSliceCodes = new Set(
    slices
      .filter(slice =>
        isAutomationAcceptanceIdentity(
          slice.title,
          slice.rationale,
          slice.fileScope,
        ),
      )
      .map(slice => slice.code),
  );
  const nodesWithOwnership = nodes.map(node => {
    const requirementOwnership: RequirementOwnership = sliceIds.has(node.id)
      ? verificationSliceCodes.has(node.code)
        ? 'verifies'
        : 'implements'
      : node.kind === 'gate_shell' ||
          node.kind === 'selfcheck' ||
          node.kind === 'qa_audit' ||
          node.kind === 'human_gate' ||
          node.code === 'P2.SEC' ||
          node.code === 'P2.EXT'
        ? 'verifies'
        : 'supports';
    return {...node, requirementOwnership};
  });

  return {
    nodes: applyVerificationContracts(nodesWithOwnership, goalSpec),
    edges,
    resolvedCustomization: resolved,
    slices,
  };
}
export function exportWorkflowPlan(args: {
  readonly workflowTitle: string;
  readonly goalSpec: GoalSpec;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly customization?: WorkflowCustomization;
  readonly pmReport?: PmDecompositionReport | null;
}): {
  readonly markdown: string;
  readonly mermaid: string;
  readonly json: string;
} {
  const execNodes = args.nodes.filter(n => n.kind !== 'phase_container');
  const nodeById = new Map(args.nodes.map(n => [n.id, n]));

  // Index IDs avoid collisions (A.B vs A-B); encode punctuation in untrusted labels.
  const ids = new Map(execNodes.map((n, i) => [n.id, `n${i}`]));
  const mermaidText = (value: string) => value.replace(/[^\p{L}\p{N} _.,:—-]/gu,
    c => `#${c.codePointAt(0)};`).replace(/\r?\n/g, ' ');
  const cell = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\|/g, '&#124;').replace(/`/g, '&#96;').replace(/\r?\n/g, '<br>');
  const mermaidLines = ['flowchart LR'];
  for (const node of execNodes) {
    const id = ids.get(node.id)!;
    const label = mermaidText(`${node.code}: ${node.title} / ${node.assignedRole} / ${node.capabilityId}`);
    mermaidLines.push(node.kind === 'decision' ? `  ${id}{"${label}"}` : `  ${id}["${label}"]`);
  }
  for (const edge of args.edges) {
    const from = ids.get(edge.sourceNodeId), to = ids.get(edge.targetNodeId);
    if (!from || !to) continue;
    mermaidLines.push(`  ${from} ${edge.kind === 'loop' ? '-.->' : '-->'}|"${mermaidText(edge.label || edge.kind)}"| ${to}`);
  }
  const mermaid = mermaidLines.join('\n');

  const lines: string[] = [
    `# 软件工程工作流执行计划：${args.workflowTitle}`,
    '',
    `> **核心目标**：${args.goalSpec.goal}`,
    '',
  ];

  if (args.customization) {
    lines.push(
      '## 1. 工作流定制配置',
      `- 预设模板：\`${args.customization.templatePreset}\``,
      `- 人工契约门禁：\`${String(args.customization.includeHumanGate)}\``,
      `- 安全检查：\`${String(args.customization.includeSecurityPass)}\``,
      `- 独立质量审校：\`${String(args.customization.includeQaAudit)}\``,
      `- Router 策略：\`${args.customization.routerPolicy ?? 'baseline'}\``,
      `- 最大并行执行者数量：\`${args.customization.maxParallelWorkers}\``,
      `- 预算上限（USD）：\`$${args.customization.budgetUsdLimit.toFixed(2)}\``,
      '',
    );
  }

  if (args.pmReport) {
    lines.push(
      '## 2. 项目管理智能体任务分解',
      `- 模式：\`${args.pmReport.mode}\``,
      `- 说明：${args.pmReport.pmNarrative}`,
      '',
      '| 任务切片 | 分层 | 角色 | 文件范围 | 功能需求引用 | 规划理由 |',
      '| --- | --- | --- | --- | --- | --- |',
      ...args.pmReport.slices.map(
        s =>
          `| ${s.code} | ${s.layer} | ${s.assignedRole} | \`${s.fileScope.join(', ')}\` | ${s.requirementRefs.join(', ')} | ${cell(s.rationale)} |`,
      ),
      '',
    );
  }

  lines.push(
    '## 3. 孪生图工作分解节点',
    '| 编号 | 阶段 | 类型 | 能力 | 角色 | 追踪引用 | 理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...execNodes.map(
      n =>
        `| ${n.code} | ${n.phaseTitle} | ${n.kind} | ${n.capabilityId} | ${n.assignedRole} | ${n.requirementRefs.join(', ')} | ${cell(n.planningRationale)} |`,
    ),
    '',
    '## 4. 执行有向无环图（Mermaid）',
    '```mermaid',
    mermaid,
    '```',
    '',
  );

  const blockLeads = execNodes.filter(n => /^P2\.W\d+\.LEAD$/u.test(n.code));
  if (blockLeads.length > 0) {
    lines.push(
      '## 5. 区块统一入口（区块主 DEV）',
      '',
      '每个并行波次由一个区块主 DEV 统一对外：上游只看到下面的入口契约，不需要了解区块内部切片。',
      '',
      '| 区块 | 统一入口节点 | 输入契约（上游看到的） | 输出契约（区块承诺的） | 区块内切片 |',
      '| --- | --- | --- | --- | --- |',
      ...blockLeads.map(lead => {
        const wave = /^P2\.W(\d+)\.LEAD$/u.exec(lead.code)?.[1] ?? '';
        const inner = execNodes
          .filter(n => n.phaseTitle.includes(`第 ${wave} 波`) && /^P2\.T\d+$/u.test(n.code))
          .map(n => n.code)
          .join(', ');
        return `| 第 ${wave} 波 | ${lead.code} | ${cell(lead.inputContract)} | ${cell(lead.outputContract)} | ${inner || '—'} |`;
      }),
      '',
    );
  }

  lines.push('## 6. 可执行任务分配', '',
    '| 任务 | 智能体角色 / 能力 | 输入 | 输出 | 依赖（边类型） | 验证 | 人工门禁 |',
    '| --- | --- | --- | --- | --- | --- | --- |');  for (const n of execNodes) {
    const dependencies = args.edges.filter(e => e.targetNodeId === n.id).map(e =>
      `${nodeById.get(e.sourceNodeId)?.code ?? e.sourceNodeId} (${e.kind}${e.conditionExpr ? `: ${e.conditionExpr}` : ''})`).join('; ');
    lines.push(`| ${[`${n.code}: ${n.title}`, `${n.assignedRole} / ${n.capabilityId} (${n.executorKind})`,
      n.inputContract || '—', n.outputContract || '—', dependencies || '—',
      n.gateCommand || args.goalSpec.requirements.filter(r => n.requirementRefs.includes(r.code)).map(r => `${r.code}: ${r.verifyHint}`).join('; ') || '节点完成记录',
      n.kind === 'human_gate' || n.executorKind === 'human' ? '需操作员确认' : '—'].map(cell).join(' | ')} |`);
  }
  lines.push('', '## 7. 执行顺序与条件', '',
    '同一批可并行，受资源槽位约束。pass/fail 按结果选择，loop 为有界返工，不是普通前置依赖。',
    '同批节点可在资源限制内并发执行。通过或失败边按条件选择，循环边用于有界返工。', '');
  const remaining = new Set(execNodes.map(n => n.id));
  let batch = 1;
  while (remaining.size) {
    const ready = execNodes.filter(n => remaining.has(n.id) && !args.edges.some(e =>
      e.targetNodeId === n.id && e.kind !== 'loop' && remaining.has(e.sourceNodeId)));
    if (!ready.length) {
      lines.push('存在前向环，须先解决校验阻断再执行。');
      break;
    }
    lines.push(`${batch++}. ${ready.map(n => `${n.code} (${n.assignedRole} / ${n.capabilityId})`).join(' · ')}`);
    ready.forEach(n => remaining.delete(n.id));
  }
  lines.push('', '## 8. 人工门禁与验收', '',
    ...execNodes.filter(n => n.kind === 'human_gate' || n.executorKind === 'human').map(n => `- ${n.code}: ${n.title} — ${n.inputContract}`),
    ...args.goalSpec.acceptanceCriteria.map(a => `- ${a.code}${a.requirementId ? ` → ${a.requirementId}` : ''}: ${a.label}${a.verifyCommand ? `；命令：${a.verifyCommand}` : ''}`),
    '', '无模型时的合成执行与 echo 命令仅验证编排机制；业务交付须配置真实执行能力、项目测试和验收证据。',
    '合成执行与 echo 命令仅验证编排机制。业务交付需要真实执行能力、项目测试和验收证据。', '');

  const json = JSON.stringify(
    {
      workflowTitle: args.workflowTitle,
      goalSpec: args.goalSpec,
      customization: args.customization ?? null,
      pmReport: args.pmReport ?? null,
      nodes: execNodes,
      edges: args.edges,
    },
    null,
    2,
  );

  return {
    markdown: lines.join('\n'),
    mermaid,
    json,
  };
}
