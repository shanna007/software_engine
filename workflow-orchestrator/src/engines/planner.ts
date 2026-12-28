/**
 * Specification, Decomposition, Validation, Change Impact, Trial Run & Version
 * Snapshot Engine.
 */

import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {ProviderSecretLookup} from '../adapters/contracts.ts';
import {
  analyzeChangeImpact,
  parseRequirementsMarkdown,
  planTwinGraphFromGoalSpec,
  runTrialSimulation,
  validateWorkflowSpec,
} from '../core/index.ts';
import type {
  ConfirmVersionRequest,
  ImportRequirementsRequest,
  UpdateDraftGraphRequest,
  UpdateGoalSpecRequest,
  WorkflowDetailSnapshot,
} from '../shared/api.ts';
import {OrchestratorError} from '../shared/errors.ts';
import type {
  GoalSpec,
  GraphEdge,
  GraphNode,
  PmDecompositionReport,
  WorkflowCustomization,
  WorkflowVersionSnapshot,
} from '../shared/types.ts';
import type {OrchestratorStore} from '../store/database.ts';
import {PmAgentDecomposer} from './pm-agent.ts';

function projectScaffoldFileScopes(goalSpec: GoalSpec): string[] {
  const context = [goalSpec.title, goalSpec.goal, goalSpec.rawMarkdown, ...goalSpec.constraints].join(' ').toLowerCase();
  const configured = fallback.trim();
  if (configured && !/^(?:npm\s+(?:run\s+build|test))(?:\s*&&\s*npm\s+(?:run\s+build|test))*$/i.test(configured)) return configured;
  const configured = fallback.trim();
  if (configured && !/^(?:npm\s+(?:run\s+build|test))(?:\s*&&\s*npm\s+(?:run\s+build|test))*$/i.test(configured)) return configured;
  // Keep an explicitly configured command (including a single-file Node verifier).
  // Only infer generic language gates when the caller supplied no concrete command.
  const configured = fallback.trim();
  if (configured && !/^(?:npm\\s+(?:run\\s+build|test))(?:\\s*&&\\s*npm\\s+(?:run\\s+build|test))*$/i.test(configured)) return configured;
  if (/网页|网站|web端|web app|website|browser|浏览器|前端|react|vue|typescript|vite/.test(context)) {
    return ['package.json', 'package-lock.json', 'index.html', 'vite.config.ts', 'tsconfig.json',
      'vitest.config.ts', '.gitignore', '.env.example', 'README.md', 'src/main.ts', 'src/main.tsx',
      'src/App.tsx', 'src/App.css', 'src/index.css', 'tests/**', 'test/**', '__tests__/**'];
  }
  if (/python|fastapi|django|flask/.test(context)) {
    return ['pyproject.toml', 'requirements.txt', 'main.py', 'app.py', '.gitignore', '.env.example', 'README.md', 'tests/**'];
  }
  if (/node(?:\.js)?|javascript|express|nestjs|后端服务/.test(context)) {
    return ['package.json', 'package-lock.json', 'tsconfig.json', '.gitignore', '.env.example', 'README.md',
      'src/index.ts', 'src/server.ts', 'src/app.ts', 'tests/**', 'test/**', '__tests__/**'];
  }
  if (/golang|go 语言/.test(context)) return ['go.mod', 'go.sum', '.gitignore', '.env.example', 'README.md', 'main.go', 'cmd/**', 'internal/**'];
  if (/java|spring boot|maven/.test(context)) return ['pom.xml', 'mvnw', '.mvn/**', '.gitignore', '.env.example', 'README.md', 'src/main/java/**', 'src/test/**'];
  if (/rust|cargo/.test(context)) return ['Cargo.toml', 'Cargo.lock', '.gitignore', '.env.example', 'README.md', 'src/main.rs', 'tests/**'];
  if (/\.net|csharp|c#|asp\.net/.test(context)) return ['*.sln', '*.csproj', '.gitignore', '.env.example', 'README.md', 'Program.cs', 'tests/**'];
  return [];
}

export function projectVerificationCommand(
  goalSpec: GoalSpec,
  fallback: string,
  projectRoot?: string,
): string {
  const context = [goalSpec.title, goalSpec.goal, goalSpec.rawMarkdown, ...goalSpec.constraints].join(' ').toLowerCase();
  const configured = fallback.trim();
  if (configured && !/^(?:npm\s+(?:run\s+build|test))(?:\s*&&\s*npm\s+(?:run\s+build|test))*$/i.test(configured)) return configured;
  let npmScripts: Record<string, unknown> | null = null;
  if (projectRoot && existsSync(join(projectRoot, 'package.json'))) {
    try {
      const manifest = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')) as {
        scripts?: Record<string, unknown>;
      };
      npmScripts = manifest.scripts ?? {};
    } catch {
      // P2.INT reports malformed package.json; preserve the configured fallback.
    }
  }
  const npmGate = (): string => {
    if (!npmScripts) return 'npm run build && npm test';
    const commands: string[] = [];
    if (typeof npmScripts.build === 'string' && npmScripts.build.trim()) commands.push('npm run build');
    if (typeof npmScripts.test === 'string' && npmScripts.test.trim()) commands.push('npm test');
    return commands.length ? commands.join(' && ') : fallback;
  };
  if (/网页|网站|web端|web app|website|browser|浏览器|前端|react|vue|vite/.test(context)) return npmGate();
  if (/python|fastapi|django|flask/.test(context)) {
    if (!projectRoot || ['pyproject.toml', 'pytest.ini', 'setup.cfg', 'tox.ini', 'tests']
      .some(file => existsSync(join(projectRoot, file)))) return 'python -m pytest';
    return fallback;
  }
  if (/golang|go 语言/.test(context)) return !projectRoot || existsSync(join(projectRoot, 'go.mod')) ? 'go test ./...' : fallback;
  if (/java|spring boot|maven/.test(context)) return !projectRoot || existsSync(join(projectRoot, 'pom.xml')) ? 'mvn test' : fallback;
  if (/rust|cargo/.test(context)) return !projectRoot || existsSync(join(projectRoot, 'Cargo.toml')) ? 'cargo test' : fallback;
  if (/\.net|csharp|c#|asp\.net/.test(context)) return !projectRoot ||
    existsSync(join(projectRoot, 'global.json')) || existsSync(join(projectRoot, 'Directory.Build.props')) ||
    existsSync(join(projectRoot, 'tests')) ? 'dotnet test' : fallback;
  if (/node(?:\.js)?|javascript|express|nestjs|后端服务/.test(context)) return npmGate();
  return fallback;
}
export function ensureProjectScaffoldScopes(goalSpec: GoalSpec, report: PmDecompositionReport): PmDecompositionReport {
  const required = projectScaffoldFileScopes(goalSpec);
  if (required.length === 0 || report.slices.length === 0) return report;
  const targetIndex = Math.max(0, report.slices.findIndex(slice => slice.executorKind === 'agent' && slice.assignedRole !== 'evaluator'));
  const target = report.slices[targetIndex]!;
  const otherScopes = report.slices.filter((_, index) => index !== targetIndex).flatMap(slice => slice.fileScope);
  const overlaps = (a: string, b: string) => a === b || a === '**' || b === '**' ||
    (a.endsWith('/**') && b.startsWith(a.slice(0, -2))) ||
    (b.endsWith('/**') && a.startsWith(b.slice(0, -2)));
  const safeRequired = required.filter(scope => !otherScopes.some(other => overlaps(scope, other)));
  const next = [...report.slices];
  next[targetIndex] = {...target, fileScope: [...new Set([...target.fileScope, ...safeRequired])],
    rationale: `${target.rationale}\n该任务同时负责建立可运行工程脚手架，必须交付：${required.join(', ')}。`};
  return {...report, slices: next};
}
export class WorkflowPlannerEngine {
  private readonly store: OrchestratorStore;
  private readonly pmAgent: PmAgentDecomposer;
  private readonly onBroadcast: (
    type: 'workflow.updated' | 'audit.appended',
    workflowId: string,
    payload: Record<string, unknown>,
  ) => void;

  constructor(
    store: OrchestratorStore,
    onBroadcast: (
      type: 'workflow.updated' | 'audit.appended',
      workflowId: string,
      payload: Record<string, unknown>,
    ) => void,
    resolveProvider?: ProviderSecretLookup,
  ) {
    this.store = store;
    this.pmAgent = new PmAgentDecomposer(store, resolveProvider);
    this.onBroadcast = onBroadcast;
  }

  private persistImportedWorkflow(args: {
    readonly workflowId: string;
    readonly workspaceId: string;
    readonly verifyCommand: string;
    readonly permissionTier: 'turbo' | 'supervised' | 'strict';
    readonly maxReworkIterations: number;
    readonly goalSpec: GoalSpec;
    readonly report: PmDecompositionReport;
    readonly customization: WorkflowCustomization;
    readonly deferBroadcast?: (publish: () => void) => void;
  }): WorkflowDetailSnapshot {
    const {
      workflowId,
      workspaceId,
      verifyCommand,
      permissionTier,
      maxReworkIterations,
      goalSpec,
      report,
      customization,
    } = args;
    const capabilities = this.store.listCapabilities();
    const health = this.store.listCapabilityHealth();
    const domainTerms = this.store.listDomainTerms(workspaceId);
    const effectiveReport = ensureProjectScaffoldScopes(goalSpec, report);
    const workspace = this.store.getWorkspace(workspaceId);
    const effectiveVerifyCommand = projectVerificationCommand(goalSpec, verifyCommand, workspace.rootPath);
    const planned = planTwinGraphFromGoalSpec({
      scopeId: workflowId,
      goalSpec,
      capabilities,
      healthProfiles: health,
      permissionTier,
      verifyCommand: effectiveVerifyCommand,
      customization,
      pmSlices: effectiveReport.slices,
      domainTerms: customization.dddStrictCheck ? domainTerms : [],
    });

    const validation = validateWorkflowSpec({
      workflowId,
      goalSpec,
      nodes: planned.nodes,
      edges: planned.edges,
      capabilities,
      healthProfiles: health,
      permissionTier,
      maxReworkIterations,
      domainTerms,
      dddStrictCheck: customization.dddStrictCheck,
    });

    this.store.savepoint(() => {
      const wf = this.store.createWorkflowRecord({
        id: workflowId,
        workspaceId,
        title: goalSpec.title,
        description: goalSpec.goal,
        permissionTier,
        verifyCommand: effectiveVerifyCommand,
        maxReworkIterations,
        customization,
      });
      this.store.updateWorkflowMeta(wf.id, {
        status: validation.valid ? 'validated' : 'draft',
        customization,
      });
      this.store.saveGoalSpec(goalSpec);
      this.store.savePmReport(effectiveReport);
      this.store.replaceGraph(wf.id, planned.nodes, planned.edges);
      this.store.saveValidationReport(validation);
      this.store.appendAudit({
        workflowId: wf.id,
        runId: null,
        category: 'spec',
        author: `项目管理智能体（${report.mode})`,
        title: `已导入设计规格并规划 ${planned.nodes.length} 个节点`,
        detail: `${report.pmNarrative} (${goalSpec.requirements.length} 项功能需求，${goalSpec.acceptanceCriteria.length} 项验收标准，${validation.errorCount} 项阻断错误，${validation.warningCount} 项警告）。`,
      });
    });

    const publish = () => this.onBroadcast('workflow.updated', workflowId, {action: 'imported'});
    if (args.deferBroadcast) args.deferBroadcast(publish);
    else publish();
    return this.getWorkflowDetail(workflowId);
  }

  importRequirements(req: ImportRequirementsRequest): WorkflowDetailSnapshot {
    const workspace = this.store.getWorkspace(req.workspaceId);
    const workflowId = `wf-${randomUUID().slice(0, 8)}`;
    const verifyCommand = req.verifyCommand?.trim() || workspace.verifyCommand;
    const permissionTier = req.permissionTier ?? 'supervised';
    const maxReworkIterations = req.maxReworkIterations ?? 3;

    const goalSpec = parseRequirementsMarkdown({
      workflowId,
      rawMarkdown: req.markdown,
      titleHint: req.title,
      defaultVerifyCommand: verifyCommand,
    });

    const {report, customization} = this.pmAgent.decomposeStructural({
      workflowId,
      goalSpec,
      customization: req.customization,
      permissionTier,
    });

    return this.persistImportedWorkflow({
      workflowId,
      workspaceId: workspace.id,
      verifyCommand,
      permissionTier,
      maxReworkIterations,
      goalSpec,
      report,
      customization,
    });
  }

  async importRequirementsSmart(
    req: ImportRequirementsRequest,
  ): Promise<WorkflowDetailSnapshot> {
    const workspace = this.store.getWorkspace(req.workspaceId);
    const workflowId = `wf-${randomUUID().slice(0, 8)}`;
    const verifyCommand = req.verifyCommand?.trim() || workspace.verifyCommand;
    const permissionTier = req.permissionTier ?? 'supervised';
    const maxReworkIterations = req.maxReworkIterations ?? 3;

    const goalSpec = parseRequirementsMarkdown({
      workflowId,
      rawMarkdown: req.markdown,
      titleHint: req.title,
      defaultVerifyCommand: verifyCommand,
    });

    const {report, customization} = await this.pmAgent.decomposeHybrid({
      workflowId,
      goalSpec,
      customization: req.customization,
      permissionTier,
    });

    return this.persistImportedWorkflow({
      workflowId,
      workspaceId: workspace.id,
      verifyCommand,
      permissionTier,
      maxReworkIterations,
      goalSpec,
      report,
      customization,
    });
  }

  importStructuredRequirements(
    workspaceId: string,
    source: Omit<GoalSpec, 'id' | 'workflowId' | 'updatedAt'>,
    // Owners of an outer transaction must queue this notification until COMMIT succeeds.
    options?: {readonly deferBroadcast: (publish: () => void) => void},
  ): WorkflowDetailSnapshot {
    const workspace = this.store.getWorkspace(workspaceId);
    const workflowId = `wf-${randomUUID().slice(0, 8)}`;
    const goalSpec: GoalSpec = {...source, id: `goal-${workflowId}`, workflowId,
      updatedAt: new Date().toISOString()};
    const permissionTier = 'supervised';
    const {report, customization} = this.pmAgent.decomposeStructural({workflowId, goalSpec, permissionTier});
    return this.persistImportedWorkflow({
      workspaceId, workflowId, goalSpec, report, customization, permissionTier,
      verifyCommand: workspace.verifyCommand, maxReworkIterations: 3, deferBroadcast: options?.deferBroadcast,
    });
  }

  async prepareStructuredRequirementsLive(
    workspaceId: string,
    source: Omit<GoalSpec, 'id' | 'workflowId' | 'updatedAt'>,
    maxAttempts?: number,
  ): Promise<(deferBroadcast: (publish: () => void) => void) => WorkflowDetailSnapshot> {
    const workspace = this.store.getWorkspace(workspaceId);
    const workflowId = `wf-${randomUUID().slice(0, 8)}`;
    const goalSpec: GoalSpec = {...source, id: `goal-${workflowId}`, workflowId, updatedAt: new Date().toISOString()};
    const {report, customization} = await this.pmAgent.decomposeHybrid({workflowId, goalSpec,
      permissionTier: 'supervised', customization: {pmAgentMode: 'hybrid_llm'}, requireDeepSeek: true, maxAttempts});
    // Network work is finished. The handoff owner commits this prepared result synchronously.
    return deferBroadcast => this.persistImportedWorkflow({workspaceId, workflowId, goalSpec, report, customization,
      permissionTier: 'supervised', verifyCommand: workspace.verifyCommand, maxReworkIterations: 3, deferBroadcast});
  }

  updateGoalSpec(
    workflowId: string,
    patch: UpdateGoalSpecRequest,
  ): WorkflowDetailSnapshot {
    const wf = this.store.getWorkflow(workflowId);
    const curr = this.store.getGoalSpec(workflowId);
    const next: GoalSpec = {
      ...curr,
      title: patch.title ?? curr.title,
      goal: patch.goal ?? curr.goal,
      rawMarkdown: patch.rawMarkdown ?? curr.rawMarkdown,
      inputs: patch.inputs ?? curr.inputs,
      outputs: patch.outputs ?? curr.outputs,
      constraints: patch.constraints ?? curr.constraints,
      domainRules: patch.domainRules ?? curr.domainRules,
      assumptions: patch.assumptions ?? curr.assumptions,
      requirements: patch.requirements ?? curr.requirements,
      acceptanceCriteria: patch.acceptanceCriteria ?? curr.acceptanceCriteria,
      updatedAt: new Date().toISOString(),
    };

    const nodes = this.store.listGraphNodes(workflowId);
    const edges = this.store.listGraphEdges(workflowId);
    const domainTerms = this.store.listDomainTerms(wf.workspaceId);
    const validation = validateWorkflowSpec({
      workflowId,
      goalSpec: next,
      nodes,
      edges,
      capabilities: this.store.listCapabilities(),
      healthProfiles: this.store.listCapabilityHealth(),
      permissionTier: wf.permissionTier,
      maxReworkIterations: wf.maxReworkIterations,
      domainTerms,
      dddStrictCheck: wf.customization?.dddStrictCheck ?? true,
    });

    this.store.savepoint(() => {
      this.store.saveGoalSpec(next);
      this.store.updateWorkflowMeta(workflowId, {
        title: next.title,
        description: next.goal,
        status: validation.valid ? 'validated' : 'draft',
      });
      this.store.saveValidationReport(validation);
      this.store.appendAudit({
        workflowId,
        runId: null,
        category: 'spec',
        author: '设计编辑器',
        title: '已更新目标规格',
        detail: `已重新校验规格（${validation.errorCount} 项错误，${validation.warningCount} 项警告）。`,
      });
    });

    this.onBroadcast('workflow.updated', workflowId, {action: 'spec_updated'});
    return this.getWorkflowDetail(workflowId);
  }

  replanFromGoalSpec(workflowId: string): WorkflowDetailSnapshot {
    const wf = this.store.getWorkflow(workflowId);
    const spec = this.store.getGoalSpec(workflowId);
    const prevNodes = this.store.listGraphNodes(workflowId);
    const prevEdges = this.store.listGraphEdges(workflowId);
    const capabilities = this.store.listCapabilities();
    const health = this.store.listCapabilityHealth();

    const domainTerms = this.store.listDomainTerms(wf.workspaceId);
    const {report, customization} = this.pmAgent.decomposeStructural({
      workflowId,
      goalSpec: spec,
      customization: wf.customization,
      permissionTier: wf.permissionTier,
    });

    const planned = planTwinGraphFromGoalSpec({
      scopeId: workflowId,
      goalSpec: spec,
      capabilities,
      healthProfiles: health,
      permissionTier: wf.permissionTier,
      verifyCommand: wf.verifyCommand,
      customization,
      pmSlices: report.slices,
      domainTerms: customization.dddStrictCheck ? domainTerms : [],
    });

    const impact = analyzeChangeImpact({
      workflowId,
      prevNodes,
      prevEdges,
      nextNodes: planned.nodes,
      nextEdges: planned.edges,
    });
    const validation = validateWorkflowSpec({
      workflowId,
      goalSpec: spec,
      nodes: planned.nodes,
      edges: planned.edges,
      capabilities,
      healthProfiles: health,
      permissionTier: wf.permissionTier,
      maxReworkIterations: wf.maxReworkIterations,
      domainTerms,
      dddStrictCheck: customization.dddStrictCheck,
    });

    this.store.savepoint(() => {
      this.store.savePmReport(report);
      this.store.replaceGraph(workflowId, planned.nodes, planned.edges);
      this.store.saveImpactReport(impact);
      this.store.saveValidationReport(validation);
      this.store.updateWorkflowMeta(workflowId, {
        status: validation.valid ? 'validated' : 'draft',
      });
      this.store.appendAudit({
        workflowId,
        runId: null,
        category: 'plan',
        author: 'WorkflowPlannerEngine',
        title: '已从目标规格重新编译孪生图',
        detail: impact.summary,
      });
    });

    this.onBroadcast('workflow.updated', workflowId, {action: 'replanned'});
    return this.getWorkflowDetail(workflowId);
  }

  updateDraftGraph(
    workflowId: string,
    req: UpdateDraftGraphRequest,
  ): WorkflowDetailSnapshot {
    const wf = this.store.getWorkflow(workflowId);
    const spec = this.store.getGoalSpec(workflowId);
    const prevNodes = this.store.listGraphNodes(workflowId);
    const prevEdges = this.store.listGraphEdges(workflowId);
    const now = new Date().toISOString();

    let nextNodes: GraphNode[] = [...prevNodes];
    let nextEdges: GraphEdge[] = [...prevEdges];

    if (req.nodePatches) {
      const patchMap = new Map(req.nodePatches.map(p => [p.id, p]));
      nextNodes = nextNodes.map(n => {
        const p = patchMap.get(n.id);
        if (!p) {
          return n;
        }
        return {
          ...n,
          title: p.title ?? n.title,
          description: p.description ?? n.description,
          planningRationale: p.planningRationale ?? n.planningRationale,
          capabilityId: p.capabilityId ?? n.capabilityId,
          assignedModel:
            p.assignedModel !== undefined ? p.assignedModel : n.assignedModel,
          executorKind: p.executorKind ?? n.executorKind,
          requirementRefs: p.requirementRefs ?? n.requirementRefs,
          inputContract: p.inputContract ?? n.inputContract,
          outputContract: p.outputContract ?? n.outputContract,
          fileScope: p.fileScope ?? n.fileScope,
          gateCommand:
            p.gateCommand !== undefined ? p.gateCommand : n.gateCommand,
          branchCondition:
            p.branchCondition !== undefined
              ? p.branchCondition
              : n.branchCondition,
          positionX: p.positionX ?? n.positionX,
          positionY: p.positionY ?? n.positionY,
          updatedAt: now,
        };
      });
    }

    if (req.addNodes) {
      for (const add of req.addNodes) {
        const newId = `node-${randomUUID().slice(0, 8)}`;
        const anchor = add.afterNodeId
          ? nextNodes.find(n => n.id === add.afterNodeId)
          : nextNodes.find(n => n.kind === 'phase_container');
        nextNodes.push({
          id: newId,
          scopeId: workflowId,
          code: add.code,
          parentWbsId: add.parentWbsId ?? anchor?.parentWbsId ?? null,
          containerNodeId:
            add.containerNodeId ??
            anchor?.containerNodeId ??
            anchor?.id ??
            null,
          phaseId: add.phaseId ?? anchor?.phaseId ?? null,
          phaseTitle: add.phaseTitle ?? anchor?.phaseTitle ?? '自定义阶段',
          depth: 1,
          kind: add.kind,
          executorKind: add.executorKind,
          capabilityId: add.capabilityId,
          assignedRole: 'worker',
          assignedModel: null,
          title: add.title,
          description: add.description,
          planningRationale: add.planningRationale,
          requirementRefs: add.requirementRefs ?? [],
          inputContract: add.inputContract ?? '上游上下文',
          outputContract: add.outputContract ?? '步骤输出',
          fileScope: add.fileScope ?? [],
          gateCommand: add.gateCommand ?? null,
          branchCondition: null,
          status: 'pending',
          attemptCount: 0,
          maxAttempts: 3,
          collapsed: false,
          positionX: (anchor?.positionX ?? 120) + 40,
          positionY: (anchor?.positionY ?? 120) + 96,
          width: 220,
          height: 76,
          outputSummary: '',
          restoreTargetCheckpointId: null,
          updatedAt: now,
        });
        if (add.afterNodeId) {
          nextEdges.push({
            id: `edge-${randomUUID().slice(0, 8)}`,
            scopeId: workflowId,
            sourceNodeId: add.afterNodeId,
            targetNodeId: newId,
            kind: 'dep',
            label: 'dep',
            conditionExpr: null,
          });
        }
      }
    }

    if (req.removeNodeIds && req.removeNodeIds.length > 0) {
      const rmSet = new Set(req.removeNodeIds);
      nextNodes = nextNodes.filter(n => !rmSet.has(n.id));
      nextEdges = nextEdges.filter(
        e => !rmSet.has(e.sourceNodeId) && !rmSet.has(e.targetNodeId),
      );
    }

    if (req.removeEdgeIds && req.removeEdgeIds.length > 0) {
      const rmEdgeSet = new Set(req.removeEdgeIds);
      nextEdges = nextEdges.filter(e => !rmEdgeSet.has(e.id));
    }

    if (req.addEdges) {
      for (const e of req.addEdges) {
        nextEdges.push({
          id: `edge-${randomUUID().slice(0, 8)}`,
          scopeId: workflowId,
          sourceNodeId: e.sourceNodeId,
          targetNodeId: e.targetNodeId,
          kind: e.kind,
          label: e.label ?? e.kind,
          conditionExpr: e.conditionExpr ?? null,
        });
      }
    }

    const impact = analyzeChangeImpact({
      workflowId,
      prevNodes,
      prevEdges,
      nextNodes,
      nextEdges,
    });
    const validation = validateWorkflowSpec({
      workflowId,
      goalSpec: spec,
      nodes: nextNodes,
      edges: nextEdges,
      capabilities: this.store.listCapabilities(),
      healthProfiles: this.store.listCapabilityHealth(),
      permissionTier: wf.permissionTier,
      maxReworkIterations: wf.maxReworkIterations,
      domainTerms: this.store.listDomainTerms(wf.workspaceId),
      dddStrictCheck: wf.customization?.dddStrictCheck ?? true,
    });

    this.store.savepoint(() => {
      this.store.replaceGraph(workflowId, nextNodes, nextEdges);
      this.store.saveImpactReport(impact);
      this.store.saveValidationReport(validation);
      this.store.updateWorkflowMeta(workflowId, {
        status: validation.valid ? 'validated' : 'draft',
      });
      this.store.appendAudit({
        workflowId,
        runId: null,
        category: 'validation',
        author: '编排设计台',
        title: '已编辑孪生图草稿',
        detail: `${impact.summary} | 校验错误=${validation.errorCount}`,
      });
    });

    this.onBroadcast('workflow.updated', workflowId, {action: 'graph_edited'});
    return this.getWorkflowDetail(workflowId);
  }

  runTrial(workflowId: string): WorkflowDetailSnapshot {
    const wf = this.store.getWorkflow(workflowId);
    const spec = this.store.getGoalSpec(workflowId);
    const nodes = this.store.listGraphNodes(workflowId);
    const edges = this.store.listGraphEdges(workflowId);
    const validation = validateWorkflowSpec({
      workflowId,
      goalSpec: spec,
      nodes,
      edges,
      capabilities: this.store.listCapabilities(),
      healthProfiles: this.store.listCapabilityHealth(),
      permissionTier: wf.permissionTier,
      maxReworkIterations: wf.maxReworkIterations,
      domainTerms: this.store.listDomainTerms(wf.workspaceId),
      dddStrictCheck: wf.customization?.dddStrictCheck ?? true,
    });

    const trial = runTrialSimulation({
      workflowId,
      goalSpec: spec,
      nodes,
      edges,
      validation,
    });

    this.store.savepoint(() => {
      this.store.saveValidationReport(validation);
      this.store.saveTrialReport(trial);
      this.store.updateWorkflowMeta(workflowId, {
        status: trial.passed
          ? 'trial_passed'
          : validation.valid
            ? 'validated'
            : 'draft',
      });
      this.store.appendAudit({
        workflowId,
        runId: null,
        category: 'trial',
        author: '试运行模拟器',
        title: trial.passed
          ? `试运行通过（${trial.simulatedPath.length} 个活动节点，${trial.skippedNodes.length} 个跳过）`
          : `试运行被阻断（${trial.blockingIssues.length} 项错误）`,
        detail: `路径：${trial.simulatedPath.join(' -> ')}`,
      });
    });

    this.onBroadcast('workflow.updated', workflowId, {action: 'trial_ran'});
    return this.getWorkflowDetail(workflowId);
  }

  confirmVersion(
    workflowId: string,
    req: ConfirmVersionRequest = {},
  ): WorkflowVersionSnapshot {
    const wf = this.store.getWorkflow(workflowId);
    const spec = this.store.getGoalSpec(workflowId);
    const nodes = this.store.listGraphNodes(workflowId);
    const edges = this.store.listGraphEdges(workflowId);
    const validation = validateWorkflowSpec({
      workflowId,
      goalSpec: spec,
      nodes,
      edges,
      capabilities: this.store.listCapabilities(),
      healthProfiles: this.store.listCapabilityHealth(),
      permissionTier: wf.permissionTier,
      maxReworkIterations: wf.maxReworkIterations,
      domainTerms: this.store.listDomainTerms(wf.workspaceId),
      dddStrictCheck: wf.customization?.dddStrictCheck ?? true,
    });

    if (!validation.valid) {
      throw new OrchestratorError(
        'SPEC_INVALID',
        `无法锁定工作流版本：${validation.errorCount} 项阻断性校验错误尚未解决。`,
        400,
        {issues: validation.issues},
      );
    }

    const nextNum = wf.currentVersionNumber + 1;
    const versionTag = `v${nextNum}.0`;
    const latestTrial = this.store.getLatestTrialReport(workflowId);
    const versionId = `ver-${randomUUID().slice(0, 8)}`;

    const snapshot: WorkflowVersionSnapshot = {
      id: versionId,
      workflowId,
      versionNumber: nextNum,
      versionTag,
      label: req.label?.trim() || `${wf.code} ${versionTag}`,
      goalSpec: spec,
      nodes: nodes.map(n => ({...n, scopeId: versionId, status: 'pending'})),
      edges: edges.map(e => ({...e, scopeId: versionId})),
      validation,
      trial: latestTrial,
      frozenBy: req.frozenBy?.trim() || 'User',
      createdAt: new Date().toISOString(),
    };

    this.store.savepoint(() => {
      this.store.saveValidationReport(validation);
      this.store.createVersionSnapshot(snapshot);
      this.store.updateWorkflowMeta(workflowId, {
        currentVersionNumber: nextNum,
        status: 'locked',
      });
      this.store.appendAudit({
        workflowId,
        runId: null,
        category: 'version',
        author: snapshot.frozenBy,
        title: `已锁定不可变快照 ${versionTag}`,
        detail: `${snapshot.nodes.length} 个节点与目标规格已冻结至 ${versionId}.`,
      });
    });

    this.onBroadcast('workflow.updated', workflowId, {
      action: 'version_locked',
      versionId,
      versionTag,
    });
    return snapshot;
  }

  getWorkflowDetail(workflowId: string): WorkflowDetailSnapshot {
    const workflow = this.store.getWorkflow(workflowId);
    return {
      workflow,
      goalSpec: this.store.getGoalSpec(workflowId),
      nodes: this.store.listGraphNodes(workflowId),
      edges: this.store.listGraphEdges(workflowId),
      validation: this.store.getValidationReport(workflowId),
      latestTrial: this.store.getLatestTrialReport(workflowId),
      lastImpact: this.store.getImpactReport(workflowId),
      versions: this.store.listVersions(workflowId),
      pmReport: this.store.getPmReport(workflowId),
    };
  }
}
