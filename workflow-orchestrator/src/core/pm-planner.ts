import {randomUUID} from 'node:crypto';
import type {
  CapabilityAdapterManifest,
  CapabilityHealthProfile,
  DesignSpecModule,
  DomainTermEntry,
  GoalSpec,
  GraphEdge,
  GraphNode,
  PermissionTier,
  PmDecompositionReport,
  PmDecompositionSlice,
  WorkflowCustomization,
  WorkflowTemplatePreset,
} from '../shared/types.ts';
import {DEFAULT_WORKFLOW_CUSTOMIZATION} from './presets.ts';
import {selectHealthyCapability} from './telemetry.ts';

function makeNodeId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

const ROOT_INTEGRATION_PATHS = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'index.html',
  'tsconfig.json', 'tsconfig.base.json', 'vite.config.ts', 'vite.config.js',
  'vitest.config.ts', 'vitest.config.js', 'src/index.ts', 'src/main.ts', 'src/main.tsx',
]);

function isRootIntegrationFile(path: string): boolean {
  return ROOT_INTEGRATION_PATHS.has(path);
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
  };
}

export function buildStructuralPmSlices(input: {
  readonly goalSpec: GoalSpec;
  readonly customization: WorkflowCustomization;
  readonly domainTerms?: readonly DomainTermEntry[];
}): PmDecompositionSlice[] {
  const {goalSpec, customization, domainTerms} = input;
  const capLimit = Math.max(2, Math.min(5, customization.maxParallelWorkers));
  const modules: readonly DesignSpecModule[] =
    goalSpec.modules && goalSpec.modules.length > 0
      ? goalSpec.modules
      : synthesizeFallbackModules(goalSpec);

  // A blueprint assigns every file to one stable module owner. Never merge these
  // modules to satisfy the parallel-worker limit: concurrency is a scheduler
  // concern, while task count and file ownership are part of the design contract.
  const blueprint = goalSpec.engineeringBlueprint;
  const webProduct = Boolean(blueprint &&
    ['static_web', 'lightweight_app', 'complex_web', 'fullstack_app'].includes(blueprint.productType));
  const rootIntegrationPaths = new Set<string>([
    ...(blueprint && (blueprint.architecture.packageManager !== 'none' || blueprint.architecture.buildTool !== 'none')
      ? ['package.json'] : []),
    ...(webProduct ? ['index.html'] : []),
    ...(blueprint?.files.filter(file => isRootIntegrationFile(file.path)).map(file => file.path) ?? []),
  ]);
  const integrationOwnedPaths = new Set(blueprint?.files
    .filter(file => isRootIntegrationFile(file.path) &&
      modules.some(mod => mod.id === file.ownerModuleId && mod.layer === 'integration'))
    .map(file => file.path) ?? []);
  const unownedRootIntegrationPaths = [...rootIntegrationPaths]
    .filter(path => !integrationOwnedPaths.has(path));
  const syntheticRootIntegrationId = '__p7_root_integration__';
  const syntheticRootIntegration: DesignSpecModule | null = blueprint && unownedRootIntegrationPaths.length > 0
    ? {
        id: syntheticRootIntegrationId,
        name: '工程入口与构建配置集成',
        layer: 'integration',
        summary: '专门负责工程清单、页面入口、构建配置及应用启动入口。不得承接普通业务逻辑。',
        artifacts: unownedRootIntegrationPaths,
        relatedFrCodes: goalSpec.requirements.map(requirement => requirement.code).slice(0, 8),
      }
    : null;
  const plannedModules = blueprint
    ? [...modules, ...(syntheticRootIntegration ? [syntheticRootIntegration] : [])]
    : compactModulesToCap(modules, capLimit);
  const termsHint =
    domainTerms && domainTerms.length > 0
      ? `遵循领域驱动设计规范术语（${domainTerms
          .slice(0, 3)
          .map(t => t.canonicalTerm)
          .join(', ')}).`
      : '保持模块接口强类型约束，并隔离模块边界。';

  const usedScopes = new Set<string>();
  return plannedModules.map((mod, idx) => {
    const ownedBlueprintFiles = blueprint && mod.id
      ? mod.id === syntheticRootIntegrationId
        ? [...mod.artifacts]
        : blueprint.files.filter(file => file.ownerModuleId === mod.id &&
          (!isRootIntegrationFile(file.path) || mod.layer === 'integration')).map(file => file.path)
      : [];
    const scope = blueprint
      ? ownedBlueprintFiles
      : deduplicateScope(
          mod.artifacts,
          `src/${slugifyModule(mod.name, idx + 1)}/**`,
          usedScopes,
        );
    const reqRefs =
      mod.relatedFrCodes.length > 0
        ? mod.relatedFrCodes
        : goalSpec.requirements
            .filter((_, rIdx) => rIdx % plannedModules.length === idx)
            .map(r => r.code);
    const finalRefs =
      reqRefs.length > 0
        ? reqRefs
        : [goalSpec.requirements[0]?.code ?? 'FR-01'];

    const isSecurity = mod.layer === 'security';
    return {
      ...(mod.id ? {moduleId: mod.id} : {}),
      code: `P2.T${idx + 1}`,
      title: mod.name.slice(0, 46),
      phase: 'P2',
      layer: mod.layer,
      requirementRefs: finalRefs,
      dependsOnCodes: ['P1.T1'],
      assignedRole: isSecurity ? 'evaluator' : 'worker',
      executorKind: 'agent',
      fileScope: scope,
      rationale: [
        mod.summary,
        `设计模块：${mod.id ?? mod.name}；分层=${mod.layer}；文件所有权=${scope.join(', ') || '无文件'}。`,
        blueprint ? `产品架构：${blueprint.productType}/${blueprint.complexity}；技术栈：${JSON.stringify(blueprint.architecture)}。` : '',
        blueprint ? `设计系统：${blueprint.designSystem.visualDirection}；布局：${blueprint.designSystem.layout}；组件：${blueprint.designSystem.components.join('、')}；交互状态：${blueprint.designSystem.interactionStates.join('、')}。` : '',
        blueprint ? `本模块关联的正式接口契约：${JSON.stringify((blueprint.interfaces ?? []).filter(contract => contract.providerModuleId === (mod.id ?? '') || contract.consumerModuleIds.includes(mod.id ?? '')))}` : '',
        blueprint?.namingConventions ? `全局命名规范（禁止自行变更）：${JSON.stringify(blueprint.namingConventions)}` : '',
        blueprint ? `全局规则：必须 ${blueprint.rules.must.join('；')}；禁止 ${blueprint.rules.mustNot.join('；')}。` : '',
        `[分层=${mod.layer}，范围=${scope.join(', ')}]. ${termsHint}`,
      ].filter(Boolean).join(' '),
    };
  });
}

function synthesizeFallbackModules(goalSpec: GoalSpec): DesignSpecModule[] {
  const half = Math.max(1, Math.ceil(goalSpec.requirements.length / 2));
  const aReqs = goalSpec.requirements.slice(0, half);
  const bReqs = goalSpec.requirements.slice(half);
  return [
    {
      name: aReqs[0]?.title.slice(0, 42) || '核心领域与服务逻辑',
      layer: 'backend',
      summary:
        aReqs.map(r => `${r.code}: ${r.description}`).join('\n') ||
        goalSpec.goal,
      artifacts: ['src/core/**'],
      relatedFrCodes: aReqs.length > 0 ? aReqs.map(r => r.code) : ['FR-01'],
    },
    {
      name:
        bReqs[0]?.title.slice(0, 42) || '适配器集成与 API 处理',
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
      ?.id ?? 'human:reviewer';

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

  const p1ContainerId = makeNodeId('p1');
  const p1CkptId = makeNodeId('p1ckpt');
  const p2ContainerId = makeNodeId('p2');
  const p2CkptId = makeNodeId('p2ckpt');
  const p3ContainerId = makeNodeId('p3');

  const p1Top = 20;
  const p1Width = 840;
  const scaffoldFiles = goalSpec.engineeringBlueprint?.files
    .filter(file => file.required && file.action === 'create')
    .map(file => file.path) ?? [];
  const p1Height = scaffoldFiles.length > 0 ? 264 : 174;
  const p1CkptY = p1Top + p1Height + 54;
  const p2Top = p1CkptY + 68 + 72;
  const p2Width = Math.max(840, 24 + slices.length * 272);
  const p2Height = 424;
  const p2CkptY = p2Top + p2Height + 50; // 862
  const p3Top = p2CkptY + 68 + 72; // 1002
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
      description: `生成共享契约与接口边界，覆盖 ${allReqCodes.join(', ')}.${dddNote}`,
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

  // A confirmed blueprint gets a deterministic scaffold task before the first
  // module worker is forked. It runs after contract approval and is committed by
  // P1.CKPT, so every parallel module starts from the same runnable skeleton.
  if (scaffoldFiles.length > 0) {
    const scaffoldId = makeNodeId('p1scaffold');
    nodes.push({
      id: scaffoldId,
      scopeId,
      code: 'P1.SCAFFOLD',
      parentWbsId: p1ContainerId,
      containerNodeId: p1ContainerId,
      phaseId: p1ContainerId,
      phaseTitle: '阶段 1 · 设计规格与契约计划',
      depth: 1,
      kind: 'task',
      executorKind: 'agent',
      capabilityId: workerCap,
      assignedRole: 'worker',
      assignedModel: null,
      title: '按工程蓝图初始化最小骨架',
      description: '严格按已确认 Product Engineering Blueprint 创建 required=true 且 action=create 的文件及必要目录；只建立最小可运行骨架，不实现业务功能、不增加蓝图外文件或依赖。',
      planningRationale: '先确定入口、配置和目录结构，再创建 P1.CKPT；所有并行模块从同一脚手架基线分叉，避免各 Agent 重复生成或采用不同工程模板。',
      requirementRefs: allReqCodes,
      inputContract: '已验证的共享契约与 Product Engineering Blueprint',
      outputContract: '与蓝图一致的最小工程骨架、文件清单及初始化结果',
      fileScope: scaffoldFiles,
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 2,
      collapsed: false,
      positionX: 336,
      positionY: p1Top + 154,
      width: 212,
      height: 72,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    });
    edges.push({
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: phase1ExitId,
      targetNodeId: scaffoldId,
      kind: 'dep',
      label: 'scaffold',
      conditionExpr: null,
    });
    phase1ExitId = scaffoldId;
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
  const p2DecisionId = makeNodeId('p2d1');
  const p2StandardId = makeNodeId('p2std');
  const p2ExtendedId = makeNodeId('p2ext');
  const p2SecurityId = resolved.includeSecurityPass
    ? makeNodeId('p2sec')
    : null;
  const p2JoinId = makeNodeId('p2join');

  const p2Row1Y = p2Top + 58;
  const p2Row2Y = p2Top + 190;
  const p2Row3Y = p2Top + 322;

  const sliceNodeIds: string[] = [];
  slices.forEach((slice, index) => {
    const nodeId = makeNodeId(`p2t${index + 1}`);
    sliceNodeIds.push(nodeId);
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
      phaseTitle: '阶段 2 · 并行任务执行',
      depth: 1,
      kind: 'task',
      executorKind: slice.executorKind || 'agent',
      capabilityId: assignedCap,
      assignedRole: slice.assignedRole || 'worker',
      assignedModel: null,
      title: slice.title,
      description: `实现 [${slice.layer}] 模块任务切片，目标为 ${slice.requirementRefs.join(', ') || allReqCodes[0]}`,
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
      positionX: 64 + index * 272,
      positionY: p2Row1Y,
      width: 212,
      height: 76,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    });
    edges.push({
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: p1CkptId,
      targetNodeId: nodeId,
      kind: 'dep',
      label: `fork-${index + 1}`,
      conditionExpr: null,
    });
  });

  const firstSliceId = sliceNodeIds[0]!;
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
        '根据改动范围，选择标准集成路径或扩展验证路径。',
      planningRationale:
        '标准改动走快速路径，复杂改动进入扩展加固路径。',
      requirementRefs: allReqCodes.slice(0, 1),
      inputContract: '主要任务切片输出',
      outputContract: '路由决定（standard | extended）',
      fileScope: [],
      gateCommand: null,
      branchCondition: 'standard',
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 1,
      collapsed: false,
      positionX: 64,
      positionY: p2Row2Y,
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
      positionY: p2Row2Y,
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
      positionY: p2Row3Y,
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
      positionY: p2Row2Y,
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
    positionY: p2Row3Y,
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
      sourceNodeId: firstSliceId,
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

  for (const id of sliceNodeIds.slice(1)) {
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

  // Root-level engineering integration is a Phase 2 responsibility, distinct
  // from P1 scaffold creation. It owns reconciliation of the manifest and HTML
  // bootstrap after all feature slices have been integrated, so P2.INT can route
  // missing package.json/index.html diagnostics without reopening P1 or borrowing
  // an unrelated feature module's file scope.
  const engineeringBlueprint = goalSpec.engineeringBlueprint;
  const isWebProduct = Boolean(engineeringBlueprint &&
    ['static_web', 'lightweight_app', 'complex_web', 'fullstack_app'].includes(engineeringBlueprint.productType));
  const isStaticNativeWeb = Boolean(engineeringBlueprint &&
    ['static_web', 'lightweight_app'].includes(engineeringBlueprint.productType) &&
    ['none', 'vanilla_html_css_js'].includes(engineeringBlueprint.architecture.frontendFramework) &&
    engineeringBlueprint.architecture.backendFramework === 'none' &&
    engineeringBlueprint.architecture.database === 'none' &&
    engineeringBlueprint.architecture.buildTool === 'none' &&
    engineeringBlueprint.architecture.packageManager === 'none');
  const requiresPackageManifest = Boolean(engineeringBlueprint &&
    ((isWebProduct && !isStaticNativeWeb) ||
      engineeringBlueprint.architecture.packageManager !== 'none' ||
      engineeringBlueprint.architecture.buildTool !== 'none'));
  const declaredRootFiles = engineeringBlueprint?.files
    .filter(file => file.required && isRootIntegrationFile(file.path))
    .map(file => file.path) ?? [];
  // Root infrastructure ownership is derived from the confirmed architecture,
  // not left optional for an LLM-generated file list to omit. These files are
  // excluded from feature slices above and owned only by P2.ROOT.
  const rootIntegrationFiles = [...new Set([
    ...declaredRootFiles,
    ...(isWebProduct ? ['index.html'] : []),
    ...(requiresPackageManifest ? ['package.json'] : []),
  ])];
  const rootIntegrationId = rootIntegrationFiles.length > 0 ? makeNodeId('p2root') : null;
  if (rootIntegrationId) {
    nodes.push({
      id: rootIntegrationId,
      scopeId,
      code: 'P2.ROOT',
      parentWbsId: p2ContainerId,
      containerNodeId: p2ContainerId,
      phaseId: p2ContainerId,
      phaseTitle: '阶段 2 · 工程根文件集成',
      depth: 1,
      kind: 'task',
      executorKind: 'agent',
      capabilityId: workerCap,
      assignedRole: 'worker',
      assignedModel: null,
      title: '工程清单与启动入口集成',
      description: '核对并修复已确认蓝图要求的根目录工程清单、HTML 启动入口及应用 bootstrap；不得更换技术栈，不得新增蓝图外依赖。',
      planningRationale: 'P1.SCAFFOLD 负责首次创建；P2.ROOT 负责模块集成后的根文件一致性修复，作为 package.json/index.html 等结构诊断的明确返工责任人。',
      requirementRefs: allReqCodes,
      inputContract: 'P2.JOIN 汇聚后的模块集成快照与已确认 Product Engineering Blueprint',
      outputContract: '符合蓝图的根目录工程清单、HTML 入口及 bootstrap',
      fileScope: rootIntegrationFiles,
      gateCommand: null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 2,
      collapsed: false,
      positionX: 64,
      positionY: p2CkptY - 130,
      width: 248,
      height: 76,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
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
    targetNodeId: rootIntegrationId ?? p2CkptId,
    kind: 'dep',
    label: rootIntegrationId ? 'root-integration' : 'checkpoint',
    conditionExpr: null,
  });
  if (rootIntegrationId) {
    edges.push({
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: rootIntegrationId,
      targetNodeId: p2CkptId,
      kind: 'dep',
      label: 'checkpoint',
      conditionExpr: null,
    });
  }

  // Project integration preflight is a deterministic, fail-closed gate between
  // the Phase 2 integration checkpoint and the ordinary build/test gate.
  const integrityId = makeNodeId('p2integrity');
  nodes.push({
    id: integrityId,
    scopeId,
    code: 'P2.INT',
    parentWbsId: p3ContainerId,
    containerNodeId: p3ContainerId,
    phaseId: p3ContainerId,
    phaseTitle: '阶段 2 → 阶段 3 项目整合预检',
    depth: 1,
    kind: 'selfcheck',
    executorKind: 'control',
    capabilityId: controlCap,
    assignedRole: 'evaluator',
    assignedModel: null,
    title: '项目整合与结构预检',
    description: '检查 HTML 启动入口、本地模块导入、样式文件、依赖声明及入口架构一致性；失败时按文件范围定向返回责任编码任务。',
    planningRationale: '在安装依赖和运行构建前识别静态工程结构错误，避免把源代码缺陷误判为依赖故障。',
    requirementRefs: allReqCodes,
    inputContract: 'P2.CKPT 阶段 2 集成快照',
    outputContract: '结构检查报告及可路由诊断',
    fileScope: [],
    gateCommand: null,
    branchCondition: null,
    status: 'pending',
    attemptCount: 0,
    maxAttempts: 1,
    collapsed: false,
    positionX: 64,
    positionY: p3Top + 8,
    width: 248,
    height: 48,
    outputSummary: '',
    restoreTargetCheckpointId: null,
    updatedAt: now,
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
      description: `执行验证命令：${verifyCommand}`,
      planningRationale:
        '质量审校前先检查客观退出码，防止自行判定通过。',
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
      // Self-check runs inside the orchestrator; it does not invoke the shell adapter.
      executorKind: 'control',
      capabilityId: controlCap,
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
      restoreTargetCheckpointId: null,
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
      targetNodeId: integrityId,
      kind: 'dep',
      label: 'project preflight',
      conditionExpr: null,
    },
    {
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: integrityId,
      targetNodeId: gateId,
      kind: 'pass',
      label: 'structure passed',
      conditionExpr: null,
    },
    {
      id: makeNodeId('edge'),
      scopeId,
      sourceNodeId: integrityId,
      targetNodeId: restoreId,
      kind: 'fail',
      label: 'targeted integration repair',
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
      targetNodeId: gateId,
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

  return {nodes, edges, resolvedCustomization: resolved, slices};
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

  lines.push('## 5. 可执行任务分配', '',
    '| 任务 | 智能体角色 / 能力 | 输入 | 输出 | 依赖（边类型） | 验证 | 人工门禁 |',
    '| --- | --- | --- | --- | --- | --- | --- |');
  for (const n of execNodes) {
    const dependencies = args.edges.filter(e => e.targetNodeId === n.id).map(e =>
      `${nodeById.get(e.sourceNodeId)?.code ?? e.sourceNodeId} (${e.kind}${e.conditionExpr ? `: ${e.conditionExpr}` : ''})`).join('; ');
    lines.push(`| ${[`${n.code}: ${n.title}`, `${n.assignedRole} / ${n.capabilityId} (${n.executorKind})`,
      n.inputContract || '—', n.outputContract || '—', dependencies || '—',
      n.gateCommand || args.goalSpec.requirements.filter(r => n.requirementRefs.includes(r.code)).map(r => `${r.code}: ${r.verifyHint}`).join('; ') || '节点完成记录',
      n.kind === 'human_gate' || n.executorKind === 'human' ? '需操作员确认' : '—'].map(cell).join(' | ')} |`);
  }
  lines.push('', '## 6. 执行顺序与条件', '',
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
  lines.push('', '## 7. 人工门禁与验收', '',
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
