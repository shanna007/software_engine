/**
 * Real-Time Parallel & Conditional Workflow Orchestrator Engine.
 *
 * Responsibilities:
 * - Launches immutable Version Snapshots inside isolated Git Worktrees
 * - Computes ready frontiers concurrently (parallel tasks + conditional branch skipping + Join barriers)
 * - Dispatches `agent` / `tool` / `human` / `control` nodes
 * - Supports Pause / Resume / Retry / Human Gate resolution / Runtime GhostNode splicing
 * - Executes bounded Rework loops via non-destructive Git Rescue Refs
 */

import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import {dirname, join, normalize} from 'node:path';
import {executeAgentCoder, getAgentCoderConfig, RunConcurrencyLimiter} from '../adapters/agent-coder.ts';
import {buildAgentTaskPrompt, collectPreviousFailureReason} from './agent-prompt.ts';
import {selectProjectRepairNodes} from './project-integrity.ts';
import {createFailureFingerprint, isNoOpFailureRetry} from './failure-fingerprint.ts';
import {ProductManager, type ProductAcResult} from './product-manager.ts';
import {hasNoTestExecutionEvidence, resolveAcceptanceVerificationCommand} from './acceptance-policy.ts';
import {buildRehydrationCapsule} from '../core/cognitive.ts';
import {renderUbiquitousLanguageSection} from '../core/ddd.ts';
import {
  computeNextFrontier,
  computeRewindSet,
  spliceGhostNode,
} from '../core/twin-graph.ts';
import type {CapabilityInvocationRequest, ICapabilityHub} from '../adapters/contracts.ts';
import type {IGitWorktreeManager} from '../sandbox/contracts.ts';
import type {
  ProposeGhostNodeRequest,
  ResolveInterventionRequest,
  RunDetailSnapshot,
  StartRunRequest,
} from '../shared/api.ts';
import {OrchestratorError} from '../shared/errors.ts';
import type {
  CheckpointRecord,
  GoalSpec,
  GraphNode,
  NodeAttemptRecord,
  WorkflowRunRecord,
} from '../shared/types.ts';
import type {OrchestratorStore} from '../store/database.ts';
import type {ExecutionCertifier} from './certifier.ts';
import type {WorkflowHandler, WorkflowStepContext, WorkflowStepResult} from './workflow-handler.ts';

const AGENT_PREFLIGHT_QUESTION = '编码智能体预算预检';
const AGENT_RETRY_QUESTION = '编码智能体三轮验收失败';

export class WorkflowOrchestratorEngine {
  readonly productManager: ProductManager;
  private readonly agentLimiter = new RunConcurrencyLimiter();
  private readonly activeAgentNodes = new Set<string>();
  private readonly store: OrchestratorStore;
  private readonly worktrees: IGitWorktreeManager;
  private readonly hub: ICapabilityHub;
  private readonly certifier: ExecutionCertifier;
  private readonly worktreesRoot: string;
  private readonly broadcast: (
    type:
      | 'run.status'
      | 'node.status'
      | 'attempt.updated'
      | 'checkpoint.created'
      | 'intervention.created'
      | 'intervention.resolved'
      | 'session.chunk'
      | 'audit.appended',
    ids: {
      readonly workflowId?: string;
      readonly runId: string;
      readonly nodeId?: string;
    },
    payload: Record<string, unknown>,
  ) => void;

  private readonly activeAbortByRun = new Map<string, AbortController>();
  private readonly activeTaskCountByRun = new Map<string, number>();
  private readonly finalizingProductRuns = new Set<string>();
  private readonly handlers: WorkflowHandler[] = [];
  private stopping = false;
  private readonly tasks = new Set<Promise<void>>();

  constructor(input: {
    readonly store: OrchestratorStore;
    readonly worktrees: IGitWorktreeManager;
    readonly hub: ICapabilityHub;
    readonly certifier: ExecutionCertifier;
    readonly worktreesRoot: string;
    readonly dataDir?: string;
    readonly broadcast: (
      type:
        | 'run.status'
        | 'node.status'
        | 'attempt.updated'
        | 'checkpoint.created'
        | 'intervention.created'
        | 'intervention.resolved'
        | 'session.chunk'
        | 'audit.appended',
      ids: {
        readonly workflowId?: string;
        readonly runId: string;
        readonly nodeId?: string;
      },
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.store = input.store;
    this.worktrees = input.worktrees;
    this.hub = input.hub;
    this.certifier = input.certifier;
    this.worktreesRoot = input.worktreesRoot;
    this.productManager = new ProductManager(input.dataDir ?? dirname(input.worktreesRoot));
    this.broadcast = input.broadcast;
  }

  registerHandler(handler: WorkflowHandler): void {
    this.handlers.push(handler);
  }

  hasHandler(workflowId: string): boolean {
    return this.handler(workflowId) !== undefined;
  }

  private handler(workflowId: string): WorkflowHandler | undefined {
    return this.handlers.find(handler => handler.matches(workflowId));
  }

  private requireNativeRun(workflowId: string): void {
    if (this.hasHandler(workflowId)) {
      throw new OrchestratorError('POLICY_DENIED', '请使用已注册的工作流控制操作。', 403);
    }
  }

  async startRun(
    req: StartRunRequest,
    initialize?: (run: WorkflowRunRecord) => void,
  ): Promise<RunDetailSnapshot> {
    const wf = this.store.getWorkflow(req.workflowId);
    const registered = this.hasHandler(wf.id);
    if (registered && !initialize) this.requireNativeRun(wf.id);
    const versions = this.store.listVersions(wf.id);
    const version = req.versionId
      ? this.store.getVersion(req.versionId)
      : versions[0];

    if (!version || version.workflowId !== wf.id) {
      throw new OrchestratorError(
        'SPEC_INVALID',
        '尚无已锁定的版本快照。请先完成校验并锁定版本，再执行。',
        400,
      );
    }

    const workspace = this.store.getWorkspace(wf.workspaceId);
    const runId = `run-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    const documentPath = join(this.worktreesRoot, '..', 'document-runs', runId);
    if (registered) mkdirSync(documentPath, {recursive: true});
    const wt = registered
      ? {worktreePath: documentPath, branchName: '', baseCommitSha: ''}
      : await this.worktrees.provisionWorktree({
          repoPath: workspace.rootPath,
          worktreesRoot: this.worktreesRoot,
          repoId: workspace.id,
          runCode: runId,
          baseRef: workspace.defaultBranch,
        });

    const execNodes = version.nodes.filter(n => n.kind !== 'phase_container');
    const runRecord: WorkflowRunRecord = {
      id: runId,
      workflowId: wf.id,
      versionId: version.id,
      versionTag: version.versionTag,
      title: req.title?.trim() || `${wf.code} · ${version.versionTag}`,
      status: 'running',
      permissionTier: req.permissionTier ?? wf.permissionTier,
      worktreePath: wt.worktreePath,
      gitBranch: wt.branchName,
      baseCommitSha: wt.baseCommitSha,
      verifyCommand: wf.verifyCommand,
      maxReworkIterations: wf.maxReworkIterations,
      reworkCount: 0,
      totalNodes: execNodes.length,
      completedNodes: 0,
      failedNodes: 0,
      skippedNodes: 0,
      budgetUsdLimit: wf.customization?.budgetUsdLimit ?? 2.5,
      spentUsd: 0,
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      startedAt: now,
      finishedAt: null,
      updatedAt: now,
    };

    const clonedNodes = version.nodes.map(n => ({
      ...n,
      scopeId: runId,
      status: 'pending' as const,
      attemptCount: 0,
      outputSummary: n.kind === 'decision' ? n.outputSummary : '',
      updatedAt: now,
    }));
    const clonedEdges = version.edges.map(e => ({
      ...e,
      id: `re-${randomUUID().slice(0, 8)}-${e.id.slice(0, 6)}`,
      scopeId: runId,
    }));
    const idRemap = new Map(version.nodes.map(n => [n.id, `${runId}-${n.id}`]));
    const remappedNodes = clonedNodes.map(n => ({
      ...n,
      id: idRemap.get(n.id) ?? n.id,
      parentWbsId: n.parentWbsId
        ? (idRemap.get(n.parentWbsId) ?? n.parentWbsId)
        : null,
      containerNodeId: n.containerNodeId
        ? (idRemap.get(n.containerNodeId) ?? n.containerNodeId)
        : null,
      phaseId: n.phaseId ? (idRemap.get(n.phaseId) ?? n.phaseId) : null,
      restoreTargetCheckpointId: n.restoreTargetCheckpointId
        ? (idRemap.get(n.restoreTargetCheckpointId) ??
          n.restoreTargetCheckpointId)
        : null,
    }));
    const remappedEdges = clonedEdges.map(e => ({
      ...e,
      sourceNodeId: idRemap.get(e.sourceNodeId) ?? e.sourceNodeId,
      targetNodeId: idRemap.get(e.targetNodeId) ?? e.targetNodeId,
    }));

    this.store.savepoint(() => {
      this.store.createRun(runRecord);
      this.store.replaceGraph(runId, remappedNodes, remappedEdges);
      initialize?.(runRecord);
      if (!registered) this.store.createCheckpoint({
        id: `cp-${randomUUID().slice(0, 8)}`,
        runId,
        nodeId: remappedNodes.find(n => n.kind === 'start')?.id ?? runId,
        label: `初始基线（${version.versionTag})`,
        gitCommitSha: wt.baseCommitSha,
        gitTag: `orchestrator/${runId}/base`,
        rescueRef: null,
        completedNodeCount: 0,
        totalNodeCount: execNodes.length,
        engineSnapshotJson: JSON.stringify({versionTag: version.versionTag}),
        createdAt: now,
      });
      this.store.appendAudit({
        workflowId: wf.id,
        runId,
        category: 'execution',
        author: 'OrchestratorEngine',
        title: `已启动运行 ${runId} (${version.versionTag})`,
        detail: `Worktree=${wt.worktreePath} 分支=${wt.branchName}`,
      });
    });

    this.broadcast(
      'run.status',
      {workflowId: wf.id, runId},
      {status: 'running', versionTag: version.versionTag},
    );

    queueMicrotask(() => {
      this.schedulePump(runId);
    });

    return this.getRunDetail(runId);
  }

  pauseRun(runId: string): RunDetailSnapshot {
    const run = this.store.getRun(runId);
    if (run.status !== 'running' && run.status !== 'waiting_human') {
      return this.getRunDetail(runId);
    }

    this.activeAbortByRun.get(runId)?.abort();
    this.activeAbortByRun.delete(runId);

    // Revert any actively interrupted running nodes cleanly to `pending` so Resume continues seamlessly
    const nodes = this.store.listGraphNodes(runId);
    for (const n of nodes) {
      if (n.status === 'running') {
        this.store.updateNodeState(n.id, {status: 'pending'});
      }
    }

    this.store.updateRun(runId, {status: 'paused'});
    this.store.appendAudit({
      workflowId: run.workflowId,
      runId,
      category: 'execution',
      author: 'Operator',
      title: '已暂停工作流运行',
      detail: '已中断的活动任务已安全返回待执行队列。',
    });
    this.broadcast(
      'run.status',
      {workflowId: run.workflowId, runId},
      {status: 'paused'},
    );
    return this.getRunDetail(runId);
  }

  resumeRun(runId: string): RunDetailSnapshot {
    const run = this.store.getRun(runId);
    if (run.status !== 'paused' && run.status !== 'waiting_human') {
      return this.getRunDetail(runId);
    }
    this.store.updateRun(runId, {status: 'running'});
    this.store.appendAudit({
      workflowId: run.workflowId,
      runId,
      category: 'execution',
      author: 'Operator',
      title: '已恢复工作流运行',
      detail: '正在重新评估孪生图的待执行节点。',
    });
    this.broadcast(
      'run.status',
      {workflowId: run.workflowId, runId},
      {status: 'running'},
    );
    this.schedulePump(runId);
    return this.getRunDetail(runId);
  }

  cancelRun(runId: string): RunDetailSnapshot {
    const run = this.store.getRun(runId);
    if (this.hasHandler(run.workflowId)) {
      if (['succeeded', 'cancelled'].includes(run.status)) return this.getRunDetail(runId);
      if (this.store.listInterventions(runId).some(i => i.status === 'open')) {
        throw new OrchestratorError('CONFLICT', '请处理绑定当前版本的待决事项，以结束本次运行。', 409);
      }
    }
    this.activeAbortByRun.get(runId)?.abort();
    this.activeAbortByRun.delete(runId);
    this.store.updateRun(runId, {
      status: 'cancelled',
      finishedAt: new Date().toISOString(),
    });
    this.broadcast(
      'run.status',
      {workflowId: run.workflowId, runId},
      {status: 'cancelled'},
    );
    return this.getRunDetail(runId);
  }

  async verifyProductAcceptance(runId: string): Promise<import('./product-manager.ts').ProductManifest> {
    const run = this.store.getRun(runId);
    if (run.status === 'running' || run.status === 'waiting_human') {
      throw new OrchestratorError('CONFLICT', '请先等待本轮产品生成结束，再开始逐条验收。', 409);
    }
    const version = this.store.getVersion(run.versionId);
    const nodes = this.store.listGraphNodes(runId);
    const results: ProductAcResult[] = [];
    for (const ac of version.goalSpec.acceptanceCriteria) {
      const requirement = version.goalSpec.requirements.find(item =>
        item.id === ac.requirementId || item.code === ac.requirementId);
      const linked = nodes.filter(node => node.id === ac.evidenceNodeId ||
        node.requirementRefs.includes(ac.id) || node.requirementRefs.includes(ac.code) ||
        (!!requirement && (node.requirementRefs.includes(requirement.id) || node.requirementRefs.includes(requirement.code))));
      const command = resolveAcceptanceVerificationCommand(ac, run.worktreePath);
      const base = {id: ac.id, criterion: ac.label, nodeCode: linked.map(node => node.code).join(', ') || undefined, gateCommand: command || undefined};
      if (!command) {
        results.push({...base, status: 'unverified', evidence: '没有为该验收标准配置独立可执行的 verifyCommand，不能将其计为通过。请在需求/测试任务中补充对应 AC 测试命令。'});
        continue;
      }
      const outcome = await this.certifier.runShellGate(run, {gateCommand: command});
      const executionEvidence = [outcome.summary, outcome.output].filter(Boolean).join('\n');
      const noTestsExecuted = hasNoTestExecutionEvidence(executionEvidence);
      results.push({...base, status: outcome.passed && outcome.exitCode === 0 && !noTestsExecuted ? 'passed' : 'failed',
        evidence: ['验收命令：' + command, '退出码：' + outcome.exitCode, outcome.summary,
          noTestsExecuted ? '验收命令未执行任何测试用例，拒绝标记通过。' : '',
          outcome.output?.slice(0, 1200)].filter(Boolean).join('\n')});
    }
    return this.productManager.updateAcceptanceResults(runId, results);
  }

  reworkFailedAcceptance(runId: string): RunDetailSnapshot {
    const run = this.store.getRun(runId);
    if (run.status === 'running' || run.status === 'waiting_human') {
      throw new OrchestratorError('CONFLICT', '当前运行仍在执行，请等待完成后再发起验收返工。', 409);
    }
    const manifest = this.productManager.getManifest(runId);
    const failed = manifest.acResults.filter(item => item.status !== 'passed');
    if (!failed.length) throw new OrchestratorError('CONFLICT', '所有验收项均已通过，无需返工。', 409);
    const version = this.store.getVersion(run.versionId);
    const context = [version.goalSpec.title, version.goalSpec.goal, version.goalSpec.rawMarkdown].join(' ').toLowerCase();
    let verifyCommand = '';
    // Select only commands that are actually declared by the target project.
    try {
      const pkg = JSON.parse(readFileSync(join(run.worktreePath, 'package.json'), 'utf8')) as {scripts?: Record<string, unknown>};
      const hasBuild = typeof pkg.scripts?.build === 'string';
      const hasTest = typeof pkg.scripts?.test === 'string';
      if (hasBuild && hasTest) verifyCommand = 'npm run build && npm test';
      else if (hasBuild) verifyCommand = 'npm run build';
      else if (hasTest) verifyCommand = 'npm test';
    } catch { /* inspect language-specific project manifests below */ }
    if (!verifyCommand && /python|fastapi|django|flask/.test(context) &&
        ['pyproject.toml', 'pytest.ini', 'setup.cfg', 'tox.ini'].some(file => existsSync(join(run.worktreePath, file)))) {
      verifyCommand = 'python -m pytest';
    } else if (!verifyCommand && /golang|\bgo\b/.test(context) && existsSync(join(run.worktreePath, 'go.mod'))) {
      verifyCommand = 'go test ./...';
    } else if (!verifyCommand && /java|spring boot|maven/.test(context) && existsSync(join(run.worktreePath, 'pom.xml'))) {
      verifyCommand = 'mvn test';
    } else if (!verifyCommand && /rust|cargo/.test(context) && existsSync(join(run.worktreePath, 'Cargo.toml'))) {
      verifyCommand = 'cargo test';
    } else if (!verifyCommand && /\.net|csharp|c#|asp\.net/.test(context) &&
        (existsSync(join(run.worktreePath, 'global.json')) || existsSync(join(run.worktreePath, 'Directory.Build.props')))) {
      verifyCommand = 'dotnet test';
    }
    const done = this.store.listGraphNodes(runId).find(node => node.kind === 'done');
    const description = [
      '产品逐条验收未达到 100%，请直接修复现有工程，不要只解释问题。',
      '失败/未核验 AC：',
      ...failed.map(item => `${item.id}：${item.criterion}；状态=${item.status}；原验收命令=${item.gateCommand ?? '缺失'}；证据=${item.evidence ?? '无'}`),
      '要求：逐条定位原因，补齐缺失工程文件和测试；每个 AC 都必须有真实测试及独立可执行命令。先检查目标工程真实存在的清单文件与 scripts，再选择可执行门禁；不得假定 npm test、pytest 或其他命令存在。缺少脚本时先补齐脚本和测试，再执行验证。',
    ].join('\n');
    this.store.updateRun(runId, {status: 'running', finishedAt: null});
    try {
      return this.proposeGhostNode(runId, {title: '修复未通过的 AC 验收项并重新生成产品', description,
        executorKind: 'agent-coder', capabilityId: 'native-api', gateCommand: verifyCommand || undefined,
        insertBeforeNodeId: done?.id ?? null});
    } catch (error) {
      this.store.updateRun(runId, {status: run.status, finishedAt: run.finishedAt});
      throw error;
    }
  }
  retryNode(runId: string, nodeId: string): RunDetailSnapshot {
    const run = this.store.getRun(runId);
    const node = this.store.listGraphNodes(runId).find(n => n.id === nodeId);
    if (!node) {
      throw new OrchestratorError('NOT_FOUND', `节点 ${nodeId} 不存在`, 404);
    }
    if (this.hasHandler(run.workflowId) &&
        (run.status !== 'failed' || node.status !== 'failed')) {
      throw new OrchestratorError('CONFLICT', '仅可重试执行失败的步骤。', 409);
    }
    this.store.updateNodeState(node.id, {status: 'pending'});
    this.store.updateRun(runId, {status: 'running', finishedAt: null});
    this.store.appendAudit({
      workflowId: run.workflowId,
      runId,
      category: 'execution',
      author: 'Operator',
      title: `已为以下节点排入手动重试：${node.code}`,
      detail: `已重置 ${node.code} 为待执行，并恢复调度。`,
    });
    this.broadcast(
      'node.status',
      {workflowId: run.workflowId, runId, nodeId},
      {status: 'pending'},
    );
    this.schedulePump(runId);
    return this.getRunDetail(runId);
  }

  resolveIntervention(
    interventionId: string,
    req: ResolveInterventionRequest,
  ): RunDetailSnapshot {
    // A closed registered intervention must also be ineligible for the legacy resolver.
    const owner = this.store.db.prepare('SELECT run_id FROM interventions WHERE id = ?')
      .get(interventionId);
    if (owner) this.requireNativeRun(this.store.getRun(String(owner['run_id'])).workflowId);
    const action = req.action ?? 'approve';
    const item = this.store.resolveIntervention(
      interventionId,
      req.resolution,
      action === 'reject',
    );
    const run = this.store.getRun(item.runId);

    const reworkLimitGateRetry =
      item.kind === 'escalation' &&
      item.question.startsWith('已达到返工上限');
    if (item.nodeId && reworkLimitGateRetry &&
        (action === 'approve' || action === 'override')) {
      // Grant exactly one additional recovery iteration. If the failure has
      // source-level diagnostics, requeue its owning Phase 2 coder and only its
      // downstream dependants; otherwise retain the existing shell-gate retry.
      const nodes = this.store.listGraphNodes(run.id);
      const integrityFailure = nodes.find(node => node.code === 'P2.INT' && node.status === 'failed');
      const gateFailure = nodes.find(node => node.code === 'P3.GATE' && node.status === 'failed');
      const gateOutput = gateFailure?.outputSummary ?? '';
      const environmentFailure = /前置依赖安装失败|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network timeout|registry.*unavailable/i.test(gateOutput);
      const diagnosticOutput = integrityFailure?.outputSummary ??
        (!environmentFailure ? gateOutput : '');
      const repairTargets = diagnosticOutput
        ? selectProjectRepairNodes(nodes, diagnosticOutput)
        : [];
      const failedGates = nodes.filter(node =>
        node.kind === 'gate_shell' && node.status === 'failed',
      );
      this.store.updateRun(run.id, {
        maxReworkIterations: run.maxReworkIterations + 1,
      });
      const edges = this.store.listGraphEdges(run.id);
      const retryNodeIds = repairTargets.length > 0
        ? new Set(repairTargets.flatMap(target =>
          [...computeRewindSet(nodes, edges, target.id)]))
        : new Set(failedGates.map(node => node.id));
      for (const retryNodeId of retryNodeIds) {
        this.store.updateNodeState(retryNodeId, {
          status: 'pending',
          outputSummary: repairTargets.length > 0
            ? `人工授权多文件定向返工（${repairTargets.map(target => target.code).join(', ')}）：\n${diagnosticOutput}`
            : '人工授权一次额外门禁重试。',
        });
      }
      this.store.updateNodeState(item.nodeId, {
        status: 'pending',
        outputSummary: `人工授权额外返工额度（${run.maxReworkIterations + 1}）：${req.resolution}`,
      });
      this.store.recountRunProgress(run.id);
      this.store.appendAudit({
        workflowId: run.workflowId,
        runId: run.id,
        category: 'checkpoint',
        author: 'Operator',
        title: repairTargets.length > 0 ? '人工授权一次多文件定向代码返工' : '人工授权一次额外门禁重试',
        detail: repairTargets.length > 0
          ? `返工上限由 ${run.maxReworkIterations} 增至 ${run.maxReworkIterations + 1}；责任任务 ${repairTargets.map(target => target.code).join(', ')} 已重新排队，并保留无关阶段交付物。`
          : `返工上限由 ${run.maxReworkIterations} 增至 ${run.maxReworkIterations + 1}；已重新排队 ${failedGates.map(node => node.code).join(', ') || '失败门禁'}。`,
      });
    } else if (item.kind === 'escalation' &&
        (item.question.startsWith('P2.INT 检测到未分配的工程文件责任') ||
          item.question.startsWith('P2.INT 结构诊断没有匹配的 P2 文件责任人')) &&
        (action === 'approve' || action === 'override')) {
      // Approval authorizes narrowly-scoped repair workers for every diagnosed
      // file group. Root infrastructure and ordinary source files remain
      // separate tasks; approval never broadens an existing business module.
      const diagnosticOutput = item.contextSnippet ?? '';
      const rootFiles = new Set<string>();
      const importFiles = new Set<string>();
      const testFiles = new Set<string>();
      const appContractFiles = new Set<string>();
      let unsupportedDiagnostic = false;
      let diagnosticCount = 0;
      const safeProjectPath = (value: string): string | null => {
        const normalized = normalize(value).replaceAll('\\', '/');
        if (!normalized || normalized.startsWith('/') || normalized === '..' || normalized.startsWith('../') ||
            normalized.split('/').some(part => part === '..')) return null;
        return normalized.replace(/^\.\//, '');
      };
      for (const line of diagnosticOutput.split('\n')) {
        const marker = line.match(/\[PROJECT_INTEGRITY\]\s+(\{.*\})/);
        if (!marker) continue;
        try {
          const diagnostic = JSON.parse(marker[1]!) as {category?: string; path?: string; relatedPath?: string};
          diagnosticCount += 1;
          const diagnosticPath = diagnostic.path ? safeProjectPath(diagnostic.path) : null;
          const isTestPath = (value: string) =>
            /^(?:tests?|__tests__)\//.test(value) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(value);
          if (!diagnosticPath) unsupportedDiagnostic = true;
          else if (['manifest_missing', 'manifest_invalid'].includes(diagnostic.category ?? '') && diagnosticPath === 'package.json') rootFiles.add('package.json');
          else if (diagnostic.category === 'config_invalid' && diagnosticPath === 'package.json') rootFiles.add('package.json');
          else if (['entry_undefined', 'entry_missing'].includes(diagnostic.category ?? '') && diagnosticPath === 'index.html') rootFiles.add('index.html');
          else if (diagnostic.category === 'dependency_missing') rootFiles.add('package.json');
          else if (isTestPath(diagnosticPath) && ['architecture_conflict', 'config_invalid', 'entry_missing'].includes(diagnostic.category ?? '')) testFiles.add(diagnosticPath);
          else if (diagnostic.category === 'architecture_conflict' && /^(?:src|app|pages|components)\//.test(diagnosticPath)) {
            appContractFiles.add(diagnosticPath);
            // A DOM contract spans the runtime selector and the HTML declaration.
            if (diagnostic.relatedPath && /^[A-Za-z][\w:.-]*$/.test(diagnostic.relatedPath)) appContractFiles.add('index.html');
          }
          else if (diagnostic.category === 'import_missing' && diagnostic.relatedPath?.startsWith('.')) {
            const importer = diagnosticPath;
            const provider = safeProjectPath(normalize(join(dirname(diagnosticPath), diagnostic.relatedPath)));
            if (!provider) unsupportedDiagnostic = true;
            else { importFiles.add(importer); importFiles.add(provider); }
          } else unsupportedDiagnostic = true;
        } catch { unsupportedDiagnostic = true; }
      }
      // A DOM contract repair owns index.html together with the runtime selector; avoid overlapping root-task ownership.
      if (appContractFiles.size > 0) {
        rootFiles.delete('index.html');
        appContractFiles.add('index.html');
      }
      const nodes = this.store.listGraphNodes(run.id);
      const edges = this.store.listGraphEdges(run.id);
      const joinNode = nodes.find(node => node.code === 'P2.JOIN');
      const checkpoint = nodes.find(node => node.code === 'P2.CKPT');
      const restoreNode = nodes.find(node => node.id === item.nodeId);
      if (unsupportedDiagnostic || diagnosticCount === 0 || (rootFiles.size === 0 && importFiles.size === 0 && testFiles.size === 0 && appContractFiles.size === 0) || !joinNode || !checkpoint || !restoreNode) {
        this.store.updateNodeState(item.nodeId!, {status: 'failed', outputSummary: '批准未执行：诊断包含不支持的文件类型、越界路径或缺少 P2 汇聚/检查点；未授予任何额外写权限。请修正蓝图后重新生成工作流。'});
        this.store.updateRun(run.id, {status: 'failed', finishedAt: new Date().toISOString()});
        this.store.appendAudit({workflowId: run.workflowId, runId: run.id, category: 'checkpoint', author: 'RecoveryController', title: '批准范围校验失败，安全停止', detail: '仅允许 package.json/index.html、AC 测试文件、可安全解析的本地 import_missing，以及 src/app/pages/components 下明确的 DOM/入口契约诊断；拒绝越界路径或未知诊断。'});
      } else {
        const p2Container = nodes.find(node => node.code === 'P2');
        const worker = nodes.find(node => node.code.startsWith('P2.T') && (node.executorKind === 'agent' || node.executorKind === 'agent-coder'));
        const rootExisting = nodes.find(node => node.code === 'P2.ROOT');
        const importExisting = nodes.find(node => node.code === 'P2.INT.REPAIR');
        const testExisting = nodes.find(node => node.code === 'P2.TEST.REPAIR');
        const appExisting = nodes.find(node => node.code === 'P2.APP.REPAIR');
        const repairNodes: GraphNode[] = [];
        const now = new Date().toISOString();
        if (rootFiles.size > 0) {
          const rootId = rootExisting?.id ?? 'p2root-repair-' + randomUUID().slice(0, 8);
          repairNodes.push({id: rootId, scopeId: run.id, code: 'P2.ROOT', parentWbsId: p2Container?.id ?? null,
            containerNodeId: p2Container?.id ?? joinNode.containerNodeId, phaseId: p2Container?.phaseId ?? joinNode.phaseId,
            phaseTitle: joinNode.phaseTitle, depth: 1, kind: 'task', executorKind: 'agent',
            capabilityId: worker?.capabilityId ?? 'native-api', assignedRole: 'worker', assignedModel: worker?.assignedModel ?? null,
            title: '工程根文件责任修复',
            description: '仅修复经人工批准的 package.json / index.html 结构诊断；遵循已确认技术栈，不得修改业务模块或蓝图外文件。',
            planningRationale: '人工批准后创建独立根文件责任任务，权限仅覆盖本次诊断命中的根文件。',
            requirementRefs: joinNode.requirementRefs, inputContract: 'P2.INT 原始结构诊断与已确认工程蓝图',
            outputContract: '修复后的根工程清单与 HTML 入口', fileScope: [...rootFiles],
            gateCommand: null, branchCondition: null, status: 'pending', attemptCount: 0, maxAttempts: 2, collapsed: false,
            positionX: rootExisting?.positionX ?? 64, positionY: checkpoint.positionY - 120, width: 248, height: 76,
            outputSummary: '人工批准的根文件修复范围：' + [...rootFiles].join(', ') + '\n' + diagnosticOutput,
            restoreTargetCheckpointId: null, updatedAt: now});
        }
        if (importFiles.size > 0) {
          const importId = importExisting?.id ?? 'p2import-repair-' + randomUUID().slice(0, 8);
          repairNodes.push({id: importId, scopeId: run.id, code: 'P2.INT.REPAIR', parentWbsId: p2Container?.id ?? null,
            containerNodeId: p2Container?.id ?? joinNode.containerNodeId, phaseId: p2Container?.phaseId ?? joinNode.phaseId,
            phaseTitle: joinNode.phaseTitle, depth: 1, kind: 'task', executorKind: 'agent',
            capabilityId: worker?.capabilityId ?? 'native-api', assignedRole: 'worker', assignedModel: worker?.assignedModel ?? null,
            title: '本地模块导入与文件责任修复',
            description: '仅修复经人工批准的本地模块导入缺失；fileScope 精确包含诊断中的导入方与解析后的目标文件，不得修改其他文件。',
            planningRationale: '当前蓝图没有完整覆盖导入方/提供方，人工批准后创建一次性、精确路径的修复责任任务。',
            requirementRefs: joinNode.requirementRefs, inputContract: 'P2.INT import_missing 诊断及本地相对路径解析结果',
            outputContract: '修复导入引用或补齐对应目标模块', fileScope: [...new Set([...(importExisting?.fileScope ?? []), ...importFiles])],
            gateCommand: null, branchCondition: null, status: 'pending', attemptCount: 0, maxAttempts: 2, collapsed: false,
            positionX: importExisting?.positionX ?? 340, positionY: checkpoint.positionY - 120, width: 280, height: 76,
            outputSummary: '人工批准的本地导入修复范围：' + [...importFiles].join(', ') + '\\n' + diagnosticOutput,
            restoreTargetCheckpointId: null, updatedAt: now});
        }
        if (testFiles.size > 0) {
          const testId = testExisting?.id ?? 'p2test-repair-' + randomUUID().slice(0, 8);
          repairNodes.push({id: testId, scopeId: run.id, code: 'P2.TEST.REPAIR', parentWbsId: p2Container?.id ?? null,
            containerNodeId: p2Container?.id ?? joinNode.containerNodeId, phaseId: p2Container?.phaseId ?? joinNode.phaseId,
            phaseTitle: joinNode.phaseTitle, depth: 1, kind: 'task', executorKind: 'agent',
            capabilityId: worker?.capabilityId ?? 'native-api', assignedRole: 'worker', assignedModel: worker?.assignedModel ?? null,
            title: 'AC 测试责任修复',
            description: '仅修复人工批准的 tests/**、test/**、__tests__/** 或 *.test.* / *.spec.* 文件。每条 AC 必须有真实 test()/it() 用例标题并可由 verifyCommand 筛选执行；不得修改业务实现、package.json 或蓝图外文件。',
            planningRationale: 'AC 测试缺失或测试结构不匹配时，使用独立测试责任任务，避免将测试文件写权限授予普通业务模块。',
            requirementRefs: joinNode.requirementRefs, inputContract: 'P2.INT AC 测试结构诊断与已确认 AC 清单',
            outputContract: '每条 AC 对应可筛选、可执行的真实测试用例', fileScope: [...testFiles],
            gateCommand: null, branchCondition: null, status: 'pending', attemptCount: 0, maxAttempts: 2, collapsed: false,
            positionX: testExisting?.positionX ?? 640, positionY: checkpoint.positionY - 120, width: 280, height: 76,
            outputSummary: '人工批准的 AC 测试文件修复范围：' + [...testFiles].join(', ') + '\n' + diagnosticOutput,
            restoreTargetCheckpointId: null, updatedAt: now});
        }
        if (appContractFiles.size > 0) {
          const appId = appExisting?.id ?? 'p2app-repair-' + randomUUID().slice(0, 8);
          repairNodes.push({id: appId, scopeId: run.id, code: 'P2.APP.REPAIR', parentWbsId: p2Container?.id ?? null,
            containerNodeId: p2Container?.id ?? joinNode.containerNodeId, phaseId: p2Container?.phaseId ?? joinNode.phaseId,
            phaseTitle: joinNode.phaseTitle, depth: 1, kind: 'task', executorKind: 'agent',
            capabilityId: worker?.capabilityId ?? 'native-api', assignedRole: 'worker', assignedModel: worker?.assignedModel ?? null,
            title: '应用入口与页面契约修复',
            description: '仅修复人工批准的应用入口/DOM 契约文件；使 index.html 的 module script src、运行时入口文件及 DOM 容器 ID 一致。不得修改 package.json、测试文件或其他业务模块。',
            planningRationale: 'DOM 入口诊断涉及页面声明与运行时选择器两个责任边界，使用独立集成任务，避免普通业务模块越权。',
            requirementRefs: joinNode.requirementRefs, inputContract: 'P2.INT 应用入口与 DOM 契约诊断',
            outputContract: 'HTML 入口和运行时 DOM 选择器一致且可启动', fileScope: [...appContractFiles],
            gateCommand: null, branchCondition: null, status: 'pending', attemptCount: 0, maxAttempts: 2, collapsed: false,
            positionX: appExisting?.positionX ?? 940, positionY: checkpoint.positionY - 120, width: 300, height: 76,
            outputSummary: '人工批准的应用契约修复范围：' + [...appContractFiles].join(', ') + '\\n' + diagnosticOutput,
            restoreTargetCheckpointId: null, updatedAt: now});
        }
        const repairIds = new Set(repairNodes.map(node => node.id));
        const nextNodes = nodes.filter(node => !repairIds.has(node.id)).concat(repairNodes);
        const nextEdges = edges.filter(edge => !(edge.sourceNodeId === joinNode.id && edge.targetNodeId === checkpoint.id && edge.kind === 'dep') && !repairIds.has(edge.sourceNodeId) && !repairIds.has(edge.targetNodeId));
        for (const repairNode of repairNodes) {
          nextEdges.push({id: 'edge-' + repairNode.id + '-from-join', scopeId: run.id, sourceNodeId: joinNode.id, targetNodeId: repairNode.id, kind: 'dep', label: 'approved-exact-file-owner', conditionExpr: null});
          nextEdges.push({id: 'edge-' + repairNode.id + '-to-checkpoint', scopeId: run.id, sourceNodeId: repairNode.id, targetNodeId: checkpoint.id, kind: 'dep', label: 'repair-complete', conditionExpr: null});
        }
        this.store.replaceGraph(run.id, nextNodes, nextEdges);
        const resetIds = new Set(repairNodes.flatMap(node => [...computeRewindSet(nextNodes, nextEdges, node.id)]));
        for (const id of resetIds) this.store.updateNodeState(id, {status: 'pending', outputSummary: repairIds.has(id) ? repairNodes.find(node => node.id === id)?.outputSummary ?? '' : '因人工批准的 P2 精确文件责任修复而重新执行的下游验证节点。'});
        this.store.updateNodeState(restoreNode.id, {status: 'succeeded', outputSummary: '批准已生效，已创建专属修复任务：' + repairNodes.map(node => node.code + '[' + node.fileScope.join(', ') + ']').join('；') + '。'});
        this.store.updateRun(run.id, {status: 'running', finishedAt: null, maxReworkIterations: run.maxReworkIterations + 1, reworkCount: run.reworkCount + 1});
        this.store.recountRunProgress(run.id);
        this.store.appendAudit({workflowId: run.workflowId, runId: run.id, category: 'checkpoint', author: 'RecoveryController', title: '人工批准已转化为精确文件修复任务', detail: '已排入 ' + repairNodes.map(node => node.code + ': ' + node.fileScope.join(', ')).join('；') + '；根文件与普通源码使用不同责任任务，P2.CKPT/P2.INT 及后续验证重新排队。'});
      }
    } else if (item.nodeId) {
      if (action === 'approve' || action === 'override') {
        const coderGate = item.kind === 'human_gate' &&
          (item.question === AGENT_PREFLIGHT_QUESTION ||
            item.question.startsWith(`${AGENT_RETRY_QUESTION}：`));
        this.store.updateNodeState(item.nodeId, {
          status: coderGate && (action === 'approve' || item.question === AGENT_PREFLIGHT_QUESTION)
            ? 'pending'
            : action === 'override' ? 'waived' : 'succeeded',
          outputSummary: `人工决定（${action}): ${req.resolution}`,
        });
      } else {
        this.store.updateNodeState(item.nodeId, {
          status: 'failed',
          outputSummary: `人工拒绝：${req.resolution}`,
        });
      }
    }

    const openRemaining = this.store
      .listInterventions(run.id)
      .filter(i => i.status === 'open');
    if (action === 'reject') {
      this.store.updateRun(run.id, {
        status: 'failed',
        finishedAt: new Date().toISOString(),
      });
    } else if (openRemaining.length === 0 && run.status !== 'paused') {
      this.store.updateRun(run.id, {status: 'running'});
      this.schedulePump(run.id);
    }

    this.broadcast(
      'intervention.resolved',
      {
        workflowId: run.workflowId,
        runId: run.id,
        nodeId: item.nodeId ?? undefined,
      },
      {interventionId, action, resolution: req.resolution},
    );
    return this.getRunDetail(run.id);
  }

  proposeGhostNode(
    runId: string,
    req: ProposeGhostNodeRequest,
  ): RunDetailSnapshot {
    const run = this.store.getRun(runId);
    this.requireNativeRun(run.workflowId);
    const nodes = this.store.listGraphNodes(runId);
    const edges = this.store.listGraphEdges(runId);
    const now = new Date().toISOString();
    const ghostId = `ghost-${randomUUID().slice(0, 8)}`;

    const ghostNode: GraphNode = {
      id: ghostId,
      scopeId: runId,
      code: `GHOST.${nodes.filter(n => n.kind === 'ghost').length + 1}`,
      parentWbsId: null,
      containerNodeId: null,
      phaseId: null,
      phaseTitle: '运行时修正',
      depth: 1,
      kind: 'ghost',
      executorKind: req.executorKind ?? 'agent',
      capabilityId: req.capabilityId ?? 'native-api',
      assignedRole: 'specialist',
      assignedModel: null,
      title: req.title,
      description: req.description,
      planningRationale:
        '已插入动态运行时修正，未更改锁定版本快照。',
      requirementRefs: [],
      inputContract: '当前隔离工作目录状态',
      outputContract: '修正工件与差异',
      fileScope: [],
      gateCommand: req.gateCommand ?? null,
      branchCondition: null,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 2,
      collapsed: false,
      positionX: 520,
      positionY: 20,
      width: 220,
      height: 74,
      outputSummary: '',
      restoreTargetCheckpointId: null,
      updatedAt: now,
    };

    const spliced = spliceGhostNode({
      scopeId: runId,
      nodes,
      edges,
      ghostNode,
      insertBeforeNodeId: req.insertBeforeNodeId,
    });

    this.store.savepoint(() => {
      this.store.replaceGraph(runId, spliced.nodes, spliced.edges);
      this.store.recountRunProgress(runId);
      this.store.appendAudit({
        workflowId: run.workflowId,
        runId,
        category: 'execution',
        author: 'Operator',
        title: `已插入运行时修正节点 ${ghostNode.code}`,
        detail: `${req.title}（锁定版本快照未变）。`,
      });
    });

    if (run.status === 'running') {
      this.schedulePump(runId);
    }
    return this.getRunDetail(runId);
  }

  async manualRestoreCheckpoint(
    runId: string,
    checkpointId: string,
  ): Promise<RunDetailSnapshot> {
    const run = this.store.getRun(runId);
    this.requireNativeRun(run.workflowId);
    const cp = this.store
      .listCheckpoints(runId)
      .find(c => c.id === checkpointId);
    if (!cp) {
      throw new OrchestratorError(
        'NOT_FOUND',
        `检查点 ${checkpointId} 不存在`,
        404,
      );
    }

    this.activeAbortByRun.get(runId)?.abort();
    const rewound = await this.worktrees.rewindToCheckpoint({
      worktreePath: run.worktreePath,
      runCode: run.id,
      targetCommitSha: cp.gitCommitSha,
    });

    const nodes = this.store.listGraphNodes(runId);
    const edges = this.store.listGraphEdges(runId);
    const rewindIds = computeRewindSet(nodes, edges, cp.nodeId);

    this.store.savepoint(() => {
      for (const n of nodes) {
        if (rewindIds.has(n.id)) {
          this.store.updateNodeState(n.id, {
            status: 'pending',
            outputSummary: `已通过恢复引用回退：${rewound.rescueRef}`,
          });
        }
      }
      this.store.createCheckpoint({
        id: `cp-${randomUUID().slice(0, 8)}`,
        runId,
        nodeId: cp.nodeId,
        label: `已回退 → ${cp.label}`,
        gitCommitSha: rewound.restoredCommitSha,
        gitTag: `orchestrator/${runId}/rewind-${Date.now()}`,
        rescueRef: rewound.rescueRef,
        completedNodeCount: run.completedNodes,
        totalNodeCount: run.totalNodes,
        engineSnapshotJson: JSON.stringify({rewoundFrom: checkpointId}),
        createdAt: new Date().toISOString(),
      });
      this.store.updateRun(runId, {status: 'running', finishedAt: null});
      this.store.recountRunProgress(runId);
      this.store.appendAudit({
        workflowId: run.workflowId,
        runId,
        category: 'checkpoint',
        author: 'RecoveryController',
        title: `已将隔离工作目录恢复至 ${cp.label}`,
        detail: `已保留恢复引用：${rewound.rescueRef}`,
      });
    });

    this.schedulePump(runId);
    return this.getRunDetail(runId);
  }

  getRunDetail(runId: string): RunDetailSnapshot {
    const run = this.store.getRun(runId);
    const version = this.store.getVersion(run.versionId);
    const nodes = this.store.listGraphNodes(runId);
    const workflow = this.store.getWorkflow(run.workflowId);
    return {
      run,
      version,
      nodes,
      edges: this.store.listGraphEdges(runId),
      attempts: this.store.listAttempts(runId),
      checkpoints: this.store.listCheckpoints(runId),
      interventions: this.store.listInterventions(runId),
      sessions: this.store.listSessionsForRun(runId),
      recentAudit: this.store.listRecentAudit(50, runId),
      rehydrationCapsule: buildRehydrationCapsule({
        workflow,
        goalSpec: version.goalSpec,
        nodes,
        latestRun: run,
      }),
    };
  }

  schedulePump(runId: string): void {
    if (this.stopping) return;
    const run = this.store.getRun(runId);
    if (run.status !== 'running') {
      return;
    }

    const openInterventions = this.store
      .listInterventions(runId)
      .filter(i => i.status === 'open');
    if (openInterventions.length > 0) {
      this.store.updateRun(runId, {status: 'waiting_human'});
      this.broadcast(
        'run.status',
        {workflowId: run.workflowId, runId},
        {status: 'waiting_human'},
      );
      return;
    }

    const nodesNow = this.store.listGraphNodes(runId);
    const edges = this.store.listGraphEdges(runId);
    const toLaunch: GraphNode[] = [];

    for (let wave = 0; wave < 24; wave += 1) {
      const latestNodes = this.store.listGraphNodes(runId);
      const frontier = computeNextFrontier(latestNodes, edges);
      if (frontier.skipNodeIds.length > 0) {
        for (const skipId of frontier.skipNodeIds) {
          const updated = this.store.updateNodeState(skipId, {
            status: 'skipped',
            outputSummary: '已根据条件分支选择跳过。',
          });
          this.store.recordAttempt({
            id: `att-${randomUUID().slice(0, 8)}`,
            runId,
            nodeId: updated.id,
            nodeCode: updated.code,
            attemptNumber: updated.attemptCount,
            executorKind: updated.executorKind,
            capabilityId: updated.capabilityId,
            model: updated.assignedModel ?? '',
            status: 'skipped',
            exitCode: 0,
            durationSec: 0,
            inputSnapshotJson: '{}',
            outputSummary: updated.outputSummary,
            errorMessage: '',
            sessionId: null,
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
          });
          this.broadcast(
            'node.status',
            {workflowId: run.workflowId, runId, nodeId: updated.id},
            {status: 'skipped', code: updated.code},
          );
        }
        continue;
      }

      const readyCoder = latestNodes.find(node =>
        node.executorKind === 'agent-coder' && node.status === 'pending' &&
        frontier.readyNodeIds.includes(node.id),
      );
      if (readyCoder && getAgentCoderConfig().preflightEnabled &&
          !this.store.listInterventions(runId).some(item =>
            item.kind === 'human_gate' && item.question === AGENT_PREFLIGHT_QUESTION &&
            item.status === 'resolved',
          )) {
        const config = getAgentCoderConfig();
        this.waitForAgentGate(run, readyCoder, AGENT_PREFLIGHT_QUESTION, [
          `本次编码任务数：${latestNodes.filter(node => node.executorKind === 'agent-coder').length}`,
          `并发上限 ORCH_AGENT_CONCURRENCY：${config.concurrency}`,
          `单任务超时 ORCH_AGENT_TIMEOUT_MS：${config.timeoutMs} 毫秒`,
          `执行命令 ORCH_AGENT_CMD：${config.command}`,
          `模型 ORCH_AGENT_MODEL：${config.model || '命令默认模型'}`,
          '批准后开始执行；同一运行仅确认一次。',
        ].join('\n'));
        return;
      }

      for (const readyId of frontier.readyNodeIds) {
        const node = latestNodes.find(n => n.id === readyId);
        if (!node || node.status !== 'pending' || this.activeAgentNodes.has(node.id)) {
          continue;
        }
        const claimed = this.store.updateNodeState(node.id, {
          status: 'running',
          attemptCount: node.attemptCount + 1,
        });
        this.broadcast(
          'node.status',
          {workflowId: run.workflowId, runId, nodeId: claimed.id},
          {status: 'running', code: claimed.code},
        );
        toLaunch.push(claimed);
      }
      break;
    }

    if (toLaunch.length === 0) {
      const runningCount = nodesNow.filter(n => n.status === 'running').length;
      const inFlight = this.activeTaskCountByRun.get(runId) ?? 0;
      const doneNode = this.store
        .listGraphNodes(runId)
        .find(n => n.kind === 'done');
      if (runningCount === 0 && inFlight === 0) {
        const updatedRun = this.store.recountRunProgress(runId);
        if (doneNode?.status === 'succeeded') {
          // Product APIs must not observe a succeeded run before its immutable
          // product snapshot exists. Keep the run in "running" while snapshotting.
          if (!this.finalizingProductRuns.has(runId)) {
            this.finalizingProductRuns.add(runId);
            void this.finalizeSuccessfulRun(runId, run.workflowId);
          }
        } else if (updatedRun.failedNodes > 0) {
          this.store.updateRun(runId, {
            status: 'failed',
            finishedAt: new Date().toISOString(),
          });
          this.broadcast(
            'run.status',
            {workflowId: run.workflowId, runId},
            {status: 'failed'},
          );
        }
      }
      return;
    }

    let controller = this.activeAbortByRun.get(runId);
    if (!controller || controller.signal.aborted) {
      controller = new AbortController();
      this.activeAbortByRun.set(runId, controller);
    }

    for (const node of toLaunch) {
      this.activeTaskCountByRun.set(
        runId,
        (this.activeTaskCountByRun.get(runId) ?? 0) + 1,
      );
      const task = this.executeNode(runId, node, controller.signal).finally(() => {
        this.tasks.delete(task);
        const nextCount = Math.max(
          0,
          (this.activeTaskCountByRun.get(runId) ?? 1) - 1,
        );
        this.activeTaskCountByRun.set(runId, nextCount);
        const latestRun = this.store.getRun(runId);
        if (latestRun.status === 'running') {
          this.schedulePump(runId);
        }
      });
      this.tasks.add(task);
    }
  }

  private async executeNode(
    runId: string,
    node: GraphNode,
    signal: AbortSignal,
  ): Promise<void> {
    const run = this.store.getRun(runId);
    const version = this.store.getVersion(run.versionId);
    const goalSpec: GoalSpec = version.goalSpec;
    const attemptId = `att-${randomUUID().slice(0, 8)}`;
    const startedAt = new Date().toISOString();

    this.store.recordAttempt({
      id: attemptId,
      runId,
      nodeId: node.id,
      nodeCode: node.code,
      attemptNumber: node.attemptCount,
      executorKind: node.executorKind,
      capabilityId: node.capabilityId,
      model: node.assignedModel ?? '',
      status: 'running',
      exitCode: null,
      durationSec: 0,
      inputSnapshotJson: JSON.stringify({
        inputContract: node.inputContract,
        requirementRefs: node.requirementRefs,
      }),
      outputSummary: '',
      errorMessage: '',
      sessionId: null,
      startedAt,
      finishedAt: null,
    });

    try {
      if (signal.aborted || this.store.getRun(runId).status !== 'running') {
        this.store.updateNodeState(node.id, {status: 'pending'});
        return;
      }

      const handler = this.handler(run.workflowId);
      if (handler?.handles(node)) {
        const context = {run, node, attemptId};
        const result = await handler.execute(context, signal);
        if (this.isCurrentRegisteredAttempt(context, signal)) {
          this.store.savepoint(() => this.finishRegisteredStep(context, result, startedAt));
        } else {
          this.markInterrupted(attemptId);
        }
        return;
      }

      if (node.executorKind === 'agent-coder') {
        this.activeAgentNodes.add(node.id);
        try {
          await this.executeCoderNode(run, node, goalSpec, attemptId, startedAt, signal);
        } finally {
          this.activeAgentNodes.delete(node.id);
        }
        return;
      }

      if (
        node.kind === 'start' ||
        node.kind === 'join' ||
        node.kind === 'done'
      ) {
        const summary =
          node.kind === 'done'
            ? '所有上游门禁和检查点均已认证，运行完成。'
            : `${node.code} 控制同步完成。`;
        this.finishNodeSuccess(
          runId,
          run.workflowId,
          node,
          attemptId,
          startedAt,
          summary,
          null,
        );
        return;
      }

      if (node.kind === 'decision') {
        const summary =
          node.outputSummary.trim() ||
          JSON.stringify({
            selectedBranch: node.branchCondition || 'standard',
          });
        this.finishNodeSuccess(
          runId,
          run.workflowId,
          node,
          attemptId,
          startedAt,
          summary,
          null,
        );
        return;
      }

      if (node.kind === 'human_gate') {
        const intItem = this.store.createIntervention({
          runId,
          nodeId: node.id,
          kind: 'human_gate',
          question: `人工门禁（${node.code}): ${node.title}`,
          contextSnippet: `${node.description}\n输入契约：${node.inputContract}`,
          options: ['批准并继续', '豁免门禁', '拒绝并停止'],
          recommendedIndex: 0,
          downstreamBlockedCount: 1,
        });
        this.store.updateNodeState(node.id, {status: 'waiting_human'});
        this.store.updateRun(runId, {status: 'waiting_human'});
        this.broadcast(
          'intervention.created',
          {workflowId: run.workflowId, runId, nodeId: node.id},
          {interventionId: intItem.id, question: intItem.question},
        );
        return;
      }

      if (node.kind === 'checkpoint') {
        const commitRes = await this.worktrees.createCheckpoint({
          worktreePath: run.worktreePath,
          runCode: run.id,
          nodeCode: node.code,
          message: `chore(${run.id}）：检查点 ${node.code} 已验证`,
        });
        const progressed = this.store.recountRunProgress(runId);
        const cp: CheckpointRecord = {
          id: `cp-${randomUUID().slice(0, 8)}`,
          runId,
          nodeId: node.id,
          label: `${node.code} 已验证快照`,
          gitCommitSha: commitRes.commitSha,
          gitTag: commitRes.gitTag,
          rescueRef: null,
          completedNodeCount: progressed.completedNodes,
          totalNodeCount: progressed.totalNodes,
          engineSnapshotJson: JSON.stringify({
            changedFiles: commitRes.changedFiles,
          }),
          createdAt: new Date().toISOString(),
        };
        this.store.createCheckpoint(cp);
        this.broadcast(
          'checkpoint.created',
          {workflowId: run.workflowId, runId, nodeId: node.id},
          {checkpointId: cp.id, gitTag: cp.gitTag},
        );
        this.finishNodeSuccess(
          runId,
          run.workflowId,
          node,
          attemptId,
          startedAt,
          `已创建 Git 检查点 ${commitRes.gitTag} (${commitRes.commitSha.slice(0, 8)})`,
          null,
        );
        return;
      }

      if (node.kind === 'restore') {
        const cps = this.store.listCheckpoints(runId);
        const latestCp = cps[0];
        const targetSha = latestCp?.gitCommitSha ?? run.baseCommitSha;
        const rewound = await this.worktrees.rewindToCheckpoint({
          worktreePath: run.worktreePath,
          runCode: run.id,
          targetCommitSha: targetSha,
        });

        const edges = this.store.listGraphEdges(runId);
        const currentNodes = this.store.listGraphNodes(runId);
        const integrityFailure = currentNodes.find(
          item => item.code === 'P2.INT' && item.status === 'failed',
        );
        const buildFailure = currentNodes.find(
          item => item.code === 'P3.GATE' && item.status === 'failed',
        );
        const buildOutput = buildFailure?.outputSummary ?? '';
        const environmentFailure = /前置依赖安装失败|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network timeout|registry.*unavailable/i.test(buildOutput);
        const diagnosticOutput = integrityFailure?.outputSummary?.trim() ||
          (!environmentFailure ? buildOutput : '');
        const diagnosticSource = integrityFailure && diagnosticOutput ? 'P2.INT'
          : buildFailure && diagnosticOutput ? 'P3.GATE' : '';
        const repairTargets = diagnosticOutput
          ? selectProjectRepairNodes(currentNodes, diagnosticOutput)
          : [];

        // A deterministic P2.INT report must never fall through to the generic
        // checkpoint loop when no Phase 2 owner is authorized for the diagnosed
        // files. That would replay the same control-plane check without changing
        // the workspace (for example, package.json/index.html owned only by P1).
        // The restore operation has already preserved the pre-restore HEAD in
        // rewound.rescueRef, so park the run for an explicit ownership decision.
        if (integrityFailure && diagnosticOutput && repairTargets.length === 0) {
          const reason = [
            'P2.INT 检测到结构问题，但当前阶段没有任何已完成且文件范围匹配的 P2 编码责任任务。',
            '为避免重复执行相同预检，已停止自动回退/重试。',
            '请检查蓝图文件 owner 与 P2 fileScope；不得让普通业务模块越权修改 package.json、index.html 或其他未授权文件。',
            `诊断：\n${diagnosticOutput}`,
            `已保全恢复引用：${rewound.rescueRef}`,
          ].join('\n');
          this.finishNodeFailure(
            runId, run.workflowId, node, attemptId, startedAt, 1, reason, null,
          );
          this.store.createIntervention({
            runId,
            nodeId: node.id,
            kind: 'escalation',
            question: 'P2.INT 检测到未分配的工程文件责任，是否创建隔离的精确范围修复任务？',
            contextSnippet: reason,
            options: ['确认责任范围并继续（自动创建专属修复任务）', '停止本次运行'],
            recommendedIndex: 0,
          });
          this.store.updateRun(runId, {status: 'waiting_human'});
          this.store.appendAudit({
            workflowId: run.workflowId,
            runId,
            category: 'checkpoint',
            author: 'RecoveryController',
            title: 'P2.INT 无匹配责任人，已停止无效重试',
            detail: reason,
          });
          return;
        }

        const loopEdge = edges.find(
          e => e.sourceNodeId === node.id && e.kind === 'loop',
        );
        // A single integrity report can span several independently-owned files.
        // Rewind every matching owner slice in one bounded iteration.
        const targetNodeIds = repairTargets.length > 0
          ? repairTargets.map(target => target.id)
          : [node.restoreTargetCheckpointId ?? loopEdge?.targetNodeId ?? node.id];
        const resetSet = new Set(targetNodeIds.flatMap(targetNodeId =>
          [...computeRewindSet(this.store.listGraphNodes(runId), edges, targetNodeId)]));

        // Recovery preservation is not a rework iteration. Even when the
        // automatic retry budget is exhausted, first preserve the current HEAD
        // behind a rescue ref and record the restored execution checkpoint.
        if (run.reworkCount >= run.maxReworkIterations) {
          const recoveryCheckpoint: CheckpointRecord = {
            id: `cp-${randomUUID().slice(0, 8)}`,
            runId,
            nodeId: node.id,
            label: `返工额度耗尽前保全（${node.code}）`,
            gitCommitSha: rewound.restoredCommitSha,
            gitTag: `orchestrator/${run.id}/recovery-limit-${Date.now()}`,
            rescueRef: rewound.rescueRef,
            completedNodeCount: run.completedNodes,
            totalNodeCount: run.totalNodes,
            engineSnapshotJson: JSON.stringify({
              reason: 'rework_limit_exhausted',
              reworkCount: run.reworkCount,
              maxReworkIterations: run.maxReworkIterations,
              restoredFrom: latestCp?.id ?? null,
              reenabledNodeIds: [...resetSet],
            }),
            createdAt: new Date().toISOString(),
          };
          this.store.savepoint(() => {
            this.store.createCheckpoint(recoveryCheckpoint);
            this.store.appendAudit({
              workflowId: run.workflowId,
              runId,
              category: 'checkpoint',
              author: 'RecoveryController',
              title: `返工额度耗尽，已保全恢复引用：${rewound.rescueRef}`,
              detail: `已恢复至 ${rewound.restoredCommitSha}；待人工授权后重新排队：${[...resetSet].join(', ') || node.code}。当前自动额度 ${run.reworkCount}/${run.maxReworkIterations} 未增加。`,
            });
          });
          // Keep the concrete rescue ref in the restore-node record; the human prompt stays concise.
          this.finishNodeFailure(
            runId,
            run.workflowId,
            node,
            attemptId,
            startedAt,
            1,
            `已创建恢复引用 ${rewound.rescueRef}；返工额度已耗尽（${run.reworkCount}/${run.maxReworkIterations}）。恢复点已保存，等待人工授权。`,
            null,
          );
          this.store.createIntervention({
            runId,
            nodeId: node.id,
            kind: 'escalation',
            question: `已达到返工上限（${run.maxReworkIterations}），位置：${node.code}`,
            contextSnippet: '恢复点已保存。批准后增加 1 次返工额度并继续；取消则终止本次运行。',
            options: ['批准增加一次返工额度并继续', '取消运行'],
          });
          this.store.updateRun(runId, {status: 'waiting_human'});
          return;
        }

        this.store.savepoint(() => {
          const repairTargetIds = new Set(repairTargets.map(target => target.id));
          for (const id of resetSet) {
            this.store.updateNodeState(id, {
              status: 'pending',
              outputSummary: repairTargetIds.has(id) && diagnosticOutput
                ? `[REPAIR_CONTEXT source=${diagnosticSource || 'P3.GATE'}]\n${diagnosticOutput}`
                : repairTargets.length > 0 ? '因项目完整性/构建门禁定向返工而重新启用的下游节点。' : '',
            });
          }
          this.store.updateRun(runId, {reworkCount: run.reworkCount + 1});
          this.store.appendAudit({
            workflowId: run.workflowId,
            runId,
            category: 'checkpoint',
            author: 'RecoveryController',
            title: `有界返工 #${run.reworkCount + 1} 已通过以下引用回退：${rewound.rescueRef}`,
            detail: (integrityFailure || buildFailure) && repairTargets.length > 0
              ? `项目诊断已定向路由至 ${repairTargets.map(target => target.code).join(', ')}；保留其他并行切片，仅重置 ${resetSet.size} 个相关节点。`
              : `已重置 ${resetSet.size} 个节点，起点为 ${node.code}`,
          });
        });

        const summary = (integrityFailure || buildFailure) && repairTargets.length > 0
          ? `项目诊断多文件定向返工：${repairTargets.map(target => target.code).join(', ')}；已保留无关阶段交付物，恢复引用 ${rewound.rescueRef}`
          : `已回退 ${resetSet.size} 个节点，使用恢复引用 ${rewound.rescueRef}`;
        this.finishNodeSuccess(
          runId,
          run.workflowId,
          node,
          attemptId,
          startedAt,
          summary,
          null,
        );
        // Re-arm restore node so subsequent rework iterations within budget still trigger,
        // and clean gate/QA passes skip it automatically.
        this.store.updateNodeState(node.id, {
          status: 'pending',
          outputSummary: summary,
        });
        this.store.recountRunProgress(runId);
        return;
      }

      if (node.kind === 'gate_shell') {
        const res = await this.certifier.runShellGate(run, node);
        if (res.passed) {
          this.finishNodeSuccess(
            runId,
            run.workflowId,
            node,
            attemptId,
            startedAt,
            res.summary,
            res.sessionId,
          );
        } else {
          this.finishNodeFailure(
            runId,
            run.workflowId,
            node,
            attemptId,
            startedAt,
            res.exitCode,
            res.errorMessage,
            res.sessionId,
            undefined,
            {gatePassed: res.passed, gateOutput: res.output ?? res.summary},
          );
        }
        return;
      }

      if (node.kind === 'selfcheck') {
        const res = node.code === 'P2.INT'
          ? this.certifier.runProjectIntegrityGate(run, goalSpec)
          : await this.certifier.runSelfCheck(run, goalSpec);
        if (res.passed) {
          this.finishNodeSuccess(
            runId,
            run.workflowId,
            node,
            attemptId,
            startedAt,
            res.summary,
            res.sessionId,
          );
        } else {
          this.finishNodeFailure(
            runId,
            run.workflowId,
            node,
            attemptId,
            startedAt,
            res.exitCode,
            res.errorMessage,
            res.sessionId,
          );
        }
        return;
      }

      if (node.kind === 'qa_audit') {
        const res = await this.certifier.runQaAudit(
          run,
          node,
          goalSpec,
          signal,
          chunk => {
            this.broadcast(
              'session.chunk',
              {workflowId: run.workflowId, runId, nodeId: node.id},
              {chunk},
            );
          },
        );
        if (res.passed) {
          this.finishNodeSuccess(
            runId,
            run.workflowId,
            node,
            attemptId,
            startedAt,
            res.summary,
            res.sessionId,
            {
              inputTokens: res.inputTokens,
              cachedTokens: res.cachedTokens,
              outputTokens: res.outputTokens,
            },
          );
        } else {
          this.finishNodeFailure(
            runId,
            run.workflowId,
            node,
            attemptId,
            startedAt,
            res.exitCode,
            res.errorMessage,
            res.sessionId,
            {
              inputTokens: res.inputTokens,
              cachedTokens: res.cachedTokens,
              outputTokens: res.outputTokens,
            },
          );
        }
        return;
      }

      // `task` or `ghost`
      const cap =
        this.store.listCapabilities().find(c => c.id === node.capabilityId) ??
        this.store.listCapabilities().find(c => c.id === 'native-api')!;
      const model = node.assignedModel || cap.defaultModel;
      const session = this.store.createSession({
        runId,
        nodeId: node.id,
        capabilityId: cap.id,
        model,
        role: node.assignedRole,
      });

      const dddGlossary = renderUbiquitousLanguageSection(
        this.store.listDomainTerms().slice(0, 5),
      );
      const constitution = this.store.getConstitutionRule();
      const topSkills = this.store
        .listSkills()
        .slice(0, 2)
        .map(s => `- ${s.title}: ${s.content}`)
        .join('\n');
      const systemPrompt = [
        cap.sovereignSoul,
        constitution.markdown
          ? `工程宪法：\n${constitution.markdown}`
          : '',
        dddGlossary,
        topSkills ? `当前技能库模式：\n${topSkills}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const upstreamLines = this.buildUpstreamSummaryLines(runId, node.id);
      const userPrompt = [
        `工作流目标：${goalSpec.goal}`,
        `节点：${node.code} — ${node.title}`,
        `说明：${node.description}`,
        `需求：${node.requirementRefs.join(', ') || 'General'}`,
        `已批准需求（优先于上游摘要）：${JSON.stringify(goalSpec.requirements)}`,
        `验收标准：${JSON.stringify(goalSpec.acceptanceCriteria)}`,
        `约束：${JSON.stringify(goalSpec.constraints)}`,
        `规划理由：${node.planningRationale}`,
        ...(node.outputSummary.includes('[PROJECT_INTEGRITY]') ? [`P2.INT 完整性诊断定向返工要求：\n${node.outputSummary}`] : []),

        `输入契约：${node.inputContract}`,
        `输出契约：${node.outputContract}`,
        ...(upstreamLines.length > 0
          ? ['上游已完成输出：', ...upstreamLines]
          : []),
      ].join('\n');

      this.store.appendSessionMessage({
        sessionId: session.id,
        role: 'user',
        content: userPrompt,
      });

      const request: CapabilityInvocationRequest = {
        sessionId: session.id,
        runId,
        nodeId: node.id,
        nodeCode: node.code,
        role: node.assignedRole,
        capability: cap,
        model,
        permissionTier: run.permissionTier,
        cwd: run.worktreePath,
        systemPrompt,
        userPrompt,
        gateCommand: node.gateCommand,
        fileScope: node.fileScope,
        readOnly: false,
        signal,
        onChunk: (role, content, toolName) => {
          this.store.appendSessionMessage({
            sessionId: session.id,
            role,
            content,
            toolName,
          });
          this.broadcast(
            'session.chunk',
            {workflowId: run.workflowId, runId, nodeId: node.id},
            {sessionId: session.id, role, content},
          );
        },
      };
      let result = await this.hub.invokeCapability(request);
      // 仅对原生执行者缺少交付文件重试一次，沿用当前会话和取消信号。
      if (cap.transport === 'native-api' &&
          result.outcome === 'task_failure' &&
          result.errorMessage === '模型未写入任务交付文件，请重试此节点。' &&
          !signal.aborted && this.store.getRun(runId).status !== 'paused') {
        const correction = '上次未落盘，本轮必须调用 write_file。自动重试 1/1。';
        this.store.appendSessionMessage({
          sessionId: session.id,
          role: 'user',
          content: correction,
        });
        this.broadcast(
          'session.chunk',
          {workflowId: run.workflowId, runId, nodeId: node.id},
          {sessionId: session.id, role: 'user', content: correction},
        );
        const retried = await this.hub.invokeCapability({
          ...request,
          userPrompt: `${userPrompt}\n${correction}`,
        });
        result = {
          ...retried,
          inputTokens: result.inputTokens + retried.inputTokens,
          cachedTokens: result.cachedTokens + retried.cachedTokens,
          outputTokens: result.outputTokens + retried.outputTokens,
          durationSec: result.durationSec + retried.durationSec,
        };
      }

      if (signal.aborted || this.store.getRun(runId).status === 'paused') {
        this.store.finishSession(session.id, 'failed');
        this.store.updateNodeState(node.id, {status: 'pending'});
        return;
      }

      if (result.outcome === 'completed') {
        this.store.finishSession(session.id, 'completed');
        this.finishNodeSuccess(
          runId,
          run.workflowId,
          node,
          attemptId,
          startedAt,
          result.finalText.slice(0, 1200),
          session.id,
          {
            inputTokens: result.inputTokens,
            cachedTokens: result.cachedTokens,
            outputTokens: result.outputTokens,
          },
        );
      } else {
        this.store.finishSession(session.id, 'failed');
        this.finishNodeFailure(
          runId,
          run.workflowId,
          node,
          attemptId,
          startedAt,
          result.exitCode,
          result.errorMessage || result.outcome,
          session.id,
          {
            inputTokens: result.inputTokens,
            cachedTokens: result.cachedTokens,
            outputTokens: result.outputTokens,
          },
        );

        // Provider-side balance/configuration faults are not product-code failures.
        // Preserve the failed attempt, but park the node for an explicit human
        // retry after the provider account has been repaired. This path does not
        // consume the project rework budget.
        if (result.outcome === 'env_fault' && !signal.aborted) {
          this.waitForAgentGate(
            run,
            node,
            `${AGENT_RETRY_QUESTION}：模型服务暂不可用（${node.code}）`,
            [
              result.errorMessage || '模型提供商暂不可用。',
              '',
              '请先处理模型服务问题（例如充值、修正 API Key 或切换可用 Provider），确认服务恢复后选择“批准重新执行”。',
              '此恢复操作只重新执行当前节点，不回退已完成的上游节点，也不消耗项目返工次数。',
            ].join('\n'),
          );
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (this.hasHandler(run.workflowId) &&
          !this.isCurrentRegisteredAttempt({run, node, attemptId}, signal)) {
        this.markInterrupted(attemptId);
        return;
      }
      if (signal.aborted || this.store.getRun(runId).status === 'paused') {
        this.store.updateNodeState(node.id, {status: 'pending'});
        return;
      }
      this.finishNodeFailure(
        runId,
        run.workflowId,
        node,
        attemptId,
        startedAt,
        1,
        msg,
        null,
      );
    }
  }

  private waitForAgentGate(
    run: WorkflowRunRecord,
    node: GraphNode,
    question: string,
    contextSnippet: string,
  ): void {
    const item = this.store.createIntervention({
      runId: run.id, nodeId: node.id, kind: 'human_gate', question, contextSnippet,
      options: question === AGENT_PREFLIGHT_QUESTION
        ? ['确认预算并开始执行', '拒绝并停止']
        : ['批准重新执行', '人工豁免', '拒绝并停止'],
      recommendedIndex: 0,
      downstreamBlockedCount: 1,
    });
    this.store.updateNodeState(node.id, {status: 'waiting_human'});
    // 已暂停的运行仍需等待用户主动恢复。
    const paused = this.store.getRun(run.id).status === 'paused';
    if (!paused) this.store.updateRun(run.id, {status: 'waiting_human'});
    const ids = {workflowId: run.workflowId, runId: run.id, nodeId: node.id};
    this.store.appendAudit({
      ...ids, category: 'execution', author: '编码智能体',
      title: question, detail: contextSnippet,
    });
    this.broadcast('intervention.created', ids, {
      interventionId: item.id, question, contextSnippet,
    });
    this.broadcast('node.status', ids, {status: 'waiting_human', code: node.code});
    this.broadcast('run.status', ids, {status: paused ? 'paused' : 'waiting_human'});
  }

  private async executeCoderNode(
    run: WorkflowRunRecord,
    initialNode: GraphNode,
    goalSpec: GoalSpec,
    initialAttemptId: string,
    initialStartedAt: string,
    signal: AbortSignal,
  ): Promise<void> {
    let node = initialNode;
    const priorAttemptFailure = this.store.listAttempts(run.id)
      .filter(attempt => attempt.nodeId === node.id && attempt.status === 'failed')
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]?.errorMessage;
    // A restore node stores the failed gate report on the repair owner. Carry
    // that report into the next coder prompt even when it came from P3.GATE
    // (whose raw TypeScript diagnostics do not use the P2.INT marker).
    let previousFailureReason = collectPreviousFailureReason(priorAttemptFailure, node.outputSummary);
    let previousFailureFingerprint: string | null = null;
    let previousFailurePatch: string | null = null;
    for (let round = 1; round <= 3; round += 1) {
      if (signal.aborted) return;
      const attemptId = round === 1 ? initialAttemptId : `att-${randomUUID().slice(0, 8)}`;
      const startedAt = round === 1 ? initialStartedAt : new Date().toISOString();
      if (round > 1) {
        node = this.store.updateNodeState(node.id, {status: 'running', attemptCount: node.attemptCount + 1});
      }
      const config = getAgentCoderConfig();
      const session = this.store.createSession({
        runId: run.id, nodeId: node.id, capabilityId: 'agent-coder',
        model: config.model ?? '', role: node.assignedRole,
      });
      const attempt: NodeAttemptRecord = {
        id: attemptId, runId: run.id, nodeId: node.id, nodeCode: node.code,
        attemptNumber: node.attemptCount, executorKind: 'agent-coder',
        capabilityId: 'agent-coder', model: config.model ?? '',
        status: 'running', exitCode: null, durationSec: 0,
        inputSnapshotJson: JSON.stringify({inputContract: node.inputContract, previousFailureReason}),
        outputSummary: '', errorMessage: '', sessionId: session.id, startedAt, finishedAt: null,
      };
      this.store.recordAttempt(attempt);
      const ids = {workflowId: run.workflowId, runId: run.id, nodeId: node.id};
      this.broadcast('attempt.updated', ids, {attemptId, status: 'running', attemptNumber: node.attemptCount});
      const appendChunk = (role: 'assistant' | 'tool', content: string): void => {
        this.store.appendSessionMessage({sessionId: session.id, role, content});
        this.broadcast('session.chunk', ids, {sessionId: session.id, role, content});
      };
      let passed = false;
      let exitCode = 1;
      let failure = '';
      let summary = '';
      let gatePassed: boolean | null = null;
      let gateOutput: string | null = null;
      let retryable = false;
      try {
        const built = buildAgentTaskPrompt({
          node, goalSpec, upstreamLines: this.buildUpstreamSummaryLines(run.id, node.id),
          worktreePath: run.worktreePath, previousFailureReason, attemptIndex: node.attemptCount,
        });
        this.store.appendSessionMessage({sessionId: session.id, role: 'user', content: built.prompt});
        const result = await executeAgentCoder({
          runId: run.id, worktreePath: run.worktreePath, prompt: built.prompt, signal,
          onChunk: (stream, chunk) => appendChunk(stream === 'stderr' ? 'tool' : 'assistant', chunk),
        }, this.agentLimiter);
        summary = [result.stdout, result.stderr].filter(Boolean).join('\n').slice(-8000);
        exitCode = result.exitCode ?? 1;
        passed = result.ok;
        // 启动失败不会盲目重试，运行超时和非零退出才进入反馈循环。
        retryable = result.timedOut || result.exitCode !== null;
        failure = result.errorMessage ?? '';
        if (passed && node.gateCommand?.trim() && !signal.aborted) {
          retryable = true;
          const gate = await this.certifier.runShellGate(run, node, signal);
          gatePassed = gate.passed;
          gateOutput = gate.output ?? gate.summary;
          appendChunk('tool', `验收命令：${node.gateCommand}\n${gateOutput}`);
          passed = gate.passed;
          exitCode = gate.exitCode;
          if (!passed) failure = `${gate.errorMessage}\n验收命令输出原文：\n${gateOutput}`;
        }
      } catch (error) {
        passed = false;
        exitCode = 1;
        failure = error instanceof Error ? error.message : String(error);
        if (retryable && node.gateCommand) {
          gatePassed = false;
          gateOutput = failure;
        }
      }
      const interrupted = signal.aborted || ['paused', 'cancelled'].includes(this.store.getRun(run.id).status);
      if (interrupted) {
        passed = false;
        exitCode = 1;
        failure = '编码任务已因暂停或取消中止。';
      }
      if (!passed && summary) failure += `\n智能体输出摘要：\n${summary}`;
      const finishedAt = new Date().toISOString();
      const status = passed ? 'succeeded' : 'failed';
      this.store.finishSession(session.id, passed ? 'completed' : 'failed');
      this.store.recordAttempt({
        ...attempt, status, exitCode: passed ? 0 : exitCode,
        durationSec: (Date.parse(finishedAt) - Date.parse(startedAt)) / 1000,
        outputSummary: summary, errorMessage: failure, gatePassed, gateOutput, finishedAt,
      });
      this.broadcast('attempt.updated', ids, {attemptId, status, gatePassed, gateOutput});
      if (interrupted) return;
      this.store.updateNodeState(node.id, {status, outputSummary: passed ? summary || '编码任务已完成。' : failure});
      this.store.recountRunProgress(run.id);
      this.broadcast('node.status', ids, {status, code: node.code, summary, errorMessage: failure});
      this.store.appendAudit({
        ...ids, category: 'execution', author: '编码智能体',
        title: `节点 ${node.code} 第 ${node.attemptCount} 轮${passed ? '通过' : '失败'}`,
        detail: passed ? summary || '编码任务已完成。' : failure,
      });
      if (passed || !retryable) return;

      // Do not spend another Agent round reproducing the same diagnostics
      // against an identical worktree. A changed patch is evidence of a real
      // repair attempt and is allowed to proceed even if the diagnostic persists.
      let currentPatch: string | null = null;
      if (run.baseCommitSha) {
        try {
          currentPatch = (await this.worktrees.diffSinceCommit(
            run.worktreePath, run.baseCommitSha,
          )).patch;
        } catch {
          // If Git cannot provide a trustworthy diff, keep the bounded retry
          // policy rather than incorrectly classifying the attempt as a no-op.
          currentPatch = null;
        }
      }
      const currentFingerprint = createFailureFingerprint([failure, gateOutput ?? ''].join('\n'));
      if (previousFailureFingerprint !== null && previousFailurePatch !== null &&
          currentPatch !== null && isNoOpFailureRetry(
            previousFailureFingerprint, currentFingerprint, previousFailurePatch, currentPatch,
          )) {
        const stopReason = [
          '检测到连续两轮门禁失败指纹完全相同，且 Git 工作区差异没有任何变化。',
          `失败指纹：${currentFingerprint}`,
          '已停止无效自动重试，避免重复消耗 Agent 轮次；请由人工检查失败日志并指定责任文件/Owner。',
        ].join('\n');
        this.waitForAgentGate(run, node, `${AGENT_RETRY_QUESTION}（无变更重复失败）：${node.code}`,
          `${stopReason}\n\n${failure}`);
        return;
      }
      if (currentPatch !== null) {
        previousFailureFingerprint = currentFingerprint;
        previousFailurePatch = currentPatch;
      }
      previousFailureReason = failure;
      if (round === 3) {
        this.waitForAgentGate(run, node, `${AGENT_RETRY_QUESTION}：${node.code}`, failure);
        return;
      }
    }
  }

  private async finalizeSuccessfulRun(runId: string, workflowId: string): Promise<void> {
    try {
      await this.snapshotProduct(runId);
      this.store.updateRun(runId, {
        status: 'succeeded',
        finishedAt: new Date().toISOString(),
      });
      this.broadcast('run.status', {workflowId, runId}, {status: 'succeeded'});
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.store.updateRun(runId, {
        status: 'failed',
        finishedAt: new Date().toISOString(),
      });
      this.appendProductAudit(workflowId, runId, '产物快照失败，运行未标记成功', message);
      this.broadcast('run.status', {workflowId, runId}, {
        status: 'failed', reason: 'product_snapshot_failed', errorMessage: message,
      });
    } finally {
      this.finalizingProductRuns.delete(runId);
    }
  }

  private async snapshotProduct(runId: string): Promise<void> {
    const run = this.store.getRun(runId);
    if (!run.worktreePath || !existsSync(run.worktreePath)) return;
    const workflow = this.store.getWorkflow(run.workflowId);
    const version = this.store.getVersion(run.versionId);
    try {
      const manifest = await this.productManager.snapshotRunProduct({
        workflowId: workflow.id, workflowCode: workflow.code, workflowTitle: workflow.title,
        runId, versionNumber: version.versionNumber, versionLabel: version.label,
        worktreePath: run.worktreePath, nodes: this.store.listGraphNodes(runId),
        attempts: this.store.listAttempts(runId), goalSpec: version.goalSpec,
      });
      this.appendProductAudit(
        workflow.id, runId, '产物快照已生成',
        `已保存 ${manifest.fileCount} 个文件和产物清单。`,
      );
    } catch (error) {
      this.appendProductAudit(
        workflow.id, runId, '产物快照失败',
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }
  }

  /**
   * 快照含异步打包步骤，可能在宿主拆除（数据库关闭）后完成；
   * 审计是尽力而为的旁路记录，不因库已关闭而抛出未处理异常。
   */
  private appendProductAudit(
    workflowId: string, runId: string, title: string, detail: string,
  ): void {
    try {
      this.store.appendAudit({
        workflowId, runId, category: 'execution', author: '产物管理器',
        title, detail,
      });
    } catch {
      // 数据库已关闭或写入失败：放弃本次审计记录。
    }
  }

  private isCurrentRegisteredAttempt(context: WorkflowStepContext, signal: AbortSignal): boolean {
    const {run, node} = context;
    const status = this.store.getRun(run.id).status;
    const current = this.store.listGraphNodes(run.id).find(item => item.id === node.id);
    return !signal.aborted && (status === 'running' || status === 'waiting_human') &&
      current?.status === 'running' && current.attemptCount === node.attemptCount;
  }

  private markInterrupted(attemptId: string): void {
    this.store.db.prepare(`UPDATE node_attempts SET status = 'failed', exit_code = 1,
      error_message = 'Execution interrupted', finished_at = ? WHERE id = ? AND status = 'running'`)
      .run(new Date().toISOString(), attemptId);
  }

  recoverRegisteredRuns(): void {
    for (const run of this.store.listRuns().filter(run => this.hasHandler(run.workflowId))) {
      if (!['running', 'paused', 'waiting_human'].includes(run.status)) continue;
      this.store.savepoint(() => {
        for (const node of this.store.listGraphNodes(run.id)) {
          if (node.status === 'running') this.store.updateNodeState(node.id, {status: 'pending'});
        }
        const waiting = new Set(this.store.listGraphNodes(run.id)
          .filter(node => node.status === 'waiting_human').map(node => node.id));
        for (const attempt of this.store.listAttempts(run.id)) {
          if (attempt.status === 'running' && !waiting.has(attempt.nodeId)) this.markInterrupted(attempt.id);
        }
      });
      if (run.status === 'running') queueMicrotask(() => this.schedulePump(run.id));
    }
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    for (const controller of this.activeAbortByRun.values()) controller.abort();
    await Promise.allSettled(this.tasks);
  }

  resolveRegisteredIntervention(runId: string, interventionId: string, input: unknown): RunDetailSnapshot {
    this.store.savepoint(() => {
      const run = this.store.getRun(runId);
      const handler = this.handler(run.workflowId);
      const item = this.store.listInterventions(runId).find(entry => entry.id === interventionId);
      const node = this.store.listGraphNodes(runId).find(entry => entry.id === item?.nodeId);
      const attempt = this.store.listAttempts(runId)
        .find(entry => entry.nodeId === node?.id && entry.attemptNumber === node?.attemptCount);
      if (!handler || !item || !node || !attempt) {
        throw new OrchestratorError('NOT_FOUND', '未找到已注册的人工干预记录。', 404);
      }
      const context = {run, node, attemptId: attempt.id};
      const result = handler.resolve(context, interventionId, input);
      if (!result) return;
      if (item.status !== 'open' || node.status !== 'waiting_human' ||
          !['waiting_human', 'paused'].includes(run.status)) {
        throw new OrchestratorError('CONFLICT', '此人工干预已失效。', 409);
      }
      this.store.resolveIntervention(item.id, result.summary, result.stop);
      if (run.status !== 'paused') this.store.updateRun(run.id, {status: 'running'});
      this.finishRegisteredStep(context, result, attempt.startedAt);
      this.broadcast('intervention.resolved', {workflowId: run.workflowId, runId, nodeId: node.id},
        {interventionId});
    });
    this.schedulePump(runId);
    return this.getRunDetail(runId);
  }

  private finishRegisteredStep(context: WorkflowStepContext, result: WorkflowStepResult, startedAt: string): void {
    const {run, node, attemptId} = context;
    const ids = {workflowId: run.workflowId, runId: run.id, nodeId: node.id};
    result.commit?.();
    if (result.wait) {
      const item = this.store.createIntervention({
        runId: run.id, nodeId: node.id, kind: 'human_gate',
        question: result.wait.question, contextSnippet: result.wait.contextSnippet,
        options: result.wait.options,
      });
      result.wait.bind(item.id);
      this.store.updateNodeState(node.id, {status: 'waiting_human', outputSummary: result.summary});
      if (this.store.getRun(run.id).status !== 'paused') this.store.updateRun(run.id, {status: 'waiting_human'});
      this.broadcast('intervention.created', ids, {interventionId: item.id, question: item.question});
      return;
    }
    const summary = result.selectedBranch === undefined ? result.summary :
      JSON.stringify({selectedBranch: result.selectedBranch, summary: result.summary});
    this.finishNodeSuccess(run.id, run.workflowId, node, attemptId, startedAt, summary, null);
    if (result.stop) {
      this.store.updateRun(run.id, {status: 'cancelled', finishedAt: new Date().toISOString()});
      this.broadcast('run.status', ids, {status: 'cancelled'});
    }
    if (result.repeatFrom) {
      const nodes = this.store.listGraphNodes(run.id);
      const target = nodes.find(item => item.code === result.repeatFrom);
      if (!target) throw new Error('已注册工作流缺少重复执行目标');
      const reset = new Set([target.id]);
      const edges = this.store.listGraphEdges(run.id).filter(edge => edge.kind !== 'loop');
      for (const id of reset) {
        for (const edge of edges) if (edge.sourceNodeId === id) reset.add(edge.targetNodeId);
      }
      for (const id of reset) this.store.updateNodeState(id, {status: 'pending', outputSummary: ''});
      const current = this.store.getRun(run.id);
      if (result.countRework !== false) this.store.updateRun(run.id, {reworkCount: current.reworkCount + 1});
      this.store.recountRunProgress(run.id);
      this.broadcast('run.status', ids, {status: current.status, repeatFrom: result.repeatFrom});
    }
  }

  private buildUpstreamSummaryLines(runId: string, nodeId: string): string[] {
    const allNodes = this.store.listGraphNodes(runId);
    const allEdges = this.store.listGraphEdges(runId);
    const byId = new Map(allNodes.map(n => [n.id, n]));

    const incomingSources = new Map<string, string[]>();
    for (const e of allEdges) {
      if (e.kind === 'loop') {
        continue;
      }
      const list = incomingSources.get(e.targetNodeId) ?? [];
      list.push(e.sourceNodeId);
      incomingSources.set(e.targetNodeId, list);
    }

    const directParentIds = new Set(incomingSources.get(nodeId) ?? []);
    const visited = new Set<string>([nodeId]);
    const queue = [...directParentIds];
    const collected: GraphNode[] = [];

    while (queue.length > 0) {
      const srcId = queue.shift()!;
      if (visited.has(srcId)) {
        continue;
      }
      visited.add(srcId);
      const src = byId.get(srcId);
      if (!src) {
        continue;
      }
      const isDone = src.status === 'succeeded' || src.status === 'waived';
      const hasSummary = src.outputSummary.trim().length > 0;
      if (
        isDone &&
        hasSummary &&
        (directParentIds.has(src.id) ||
          src.kind === 'task' ||
          src.kind === 'ghost')
      ) {
        collected.push(src);
      }
      for (const parentId of incomingSources.get(srcId) ?? []) {
        if (!visited.has(parentId)) {
          queue.push(parentId);
        }
      }
    }

    return collected.slice(0, 6).map(src => {
      const snippet = src.outputSummary
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 240);
      return `- ${src.code} (${src.title}): ${snippet}`;
    });
  }

  private computeAttemptCost(
    modelId: string,
    usage?: {
      readonly inputTokens?: number;
      readonly cachedTokens?: number;
      readonly outputTokens?: number;
    },
  ): {
    readonly inputTokens: number;
    readonly cachedTokens: number;
    readonly outputTokens: number;
    readonly costUsd: number;
  } {
    const inputTokens = usage?.inputTokens ?? 0;
    const cachedTokens = usage?.cachedTokens ?? 0;
    const outputTokens = usage?.outputTokens ?? 0;
    if (inputTokens === 0 && cachedTokens === 0 && outputTokens === 0) {
      return {inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0};
    }

    const providers = this.store.listModelProviders(() => ({
      hasApiKey: false,
      maskedKeyHint: '',
    }));
    let inRate = 0.55;
    let cacheRate = 0.14;
    let outRate = 2.19;
    for (const p of providers) {
      const m = p.models.find(item => item.id === modelId);
      if (m) {
        inRate = m.inputUsdPerMillion;
        cacheRate = m.cachedInputUsdPerMillion;
        outRate = m.outputUsdPerMillion;
        break;
      }
    }
    const costUsd = Number(
      (
        (inputTokens * inRate +
          cachedTokens * cacheRate +
          outputTokens * outRate) /
        1_000_000
      ).toFixed(6),
    );
    return {inputTokens, cachedTokens, outputTokens, costUsd};
  }

  private addRunUsage(
    runId: string,
    metrics: {
      readonly inputTokens: number;
      readonly cachedTokens: number;
      readonly outputTokens: number;
      readonly costUsd: number;
    },
  ): void {
    if (
      metrics.inputTokens === 0 &&
      metrics.cachedTokens === 0 &&
      metrics.outputTokens === 0 &&
      metrics.costUsd === 0
    ) {
      return;
    }
    const curr = this.store.getRun(runId);
    this.store.updateRun(runId, {
      spentUsd: Number(((curr.spentUsd ?? 0) + metrics.costUsd).toFixed(6)),
      inputTokens: (curr.inputTokens ?? 0) + metrics.inputTokens,
      cachedTokens: (curr.cachedTokens ?? 0) + metrics.cachedTokens,
      outputTokens: (curr.outputTokens ?? 0) + metrics.outputTokens,
    });
  }

  private finishNodeSuccess(
    runId: string,
    workflowId: string,
    node: GraphNode,
    attemptId: string,
    startedAt: string,
    summary: string,
    sessionId: string | null,
    usage?: {
      readonly inputTokens?: number;
      readonly cachedTokens?: number;
      readonly outputTokens?: number;
    },
    gate?: {readonly gatePassed: boolean; readonly gateOutput: string},
  ): void {
    const finishedAt = new Date().toISOString();
    const durationSec = Math.max(
      0.01,
      Number(
        ((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000).toFixed(2),
      ),
    );
    const metrics = this.computeAttemptCost(node.assignedModel ?? '', usage);
    this.store.updateNodeState(node.id, {
      status: 'succeeded',
      outputSummary: summary,
    });
    this.store.recordAttempt({
      id: attemptId,
      runId,
      nodeId: node.id,
      nodeCode: node.code,
      attemptNumber: node.attemptCount,
      executorKind: node.executorKind,
      capabilityId: node.capabilityId,
      model: node.assignedModel ?? '',
      status: 'succeeded',
      exitCode: 0,
      durationSec,
      inputSnapshotJson: JSON.stringify({inputContract: node.inputContract}),
      outputSummary: summary,
      errorMessage: '',
      sessionId,
      inputTokens: metrics.inputTokens,
      cachedTokens: metrics.cachedTokens,
      outputTokens: metrics.outputTokens,
      costUsd: metrics.costUsd,
      gatePassed: gate?.gatePassed ?? null,
      gateOutput: gate?.gateOutput ?? null,
      startedAt,
      finishedAt,
    });
    this.addRunUsage(runId, metrics);
    this.store.recountRunProgress(runId);
    this.broadcast(
      'node.status',
      {workflowId, runId, nodeId: node.id},
      {status: 'succeeded', code: node.code, summary},
    );
  }

  private finishNodeFailure(
    runId: string,
    workflowId: string,
    node: GraphNode,
    attemptId: string,
    startedAt: string,
    exitCode: number,
    errorMessage: string,
    sessionId: string | null,
    usage?: {
      readonly inputTokens?: number;
      readonly cachedTokens?: number;
      readonly outputTokens?: number;
    },
    gateResult?: {
      readonly gatePassed?: boolean | null;
      readonly gateOutput?: string | null;
    },
  ): void {
    const finishedAt = new Date().toISOString();
    const durationSec = Math.max(
      0.01,
      Number(
        ((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000).toFixed(2),
      ),
    );
    const metrics = this.computeAttemptCost(node.assignedModel ?? '', usage);
    this.store.updateNodeState(node.id, {
      status: 'failed',
      outputSummary: errorMessage,
    });
    this.store.recordAttempt({
      id: attemptId,
      runId,
      nodeId: node.id,
      nodeCode: node.code,
      attemptNumber: node.attemptCount,
      executorKind: node.executorKind,
      capabilityId: node.capabilityId,
      model: node.assignedModel ?? '',
      status: 'failed',
      exitCode,
      durationSec,
      inputSnapshotJson: JSON.stringify({inputContract: node.inputContract}),
      outputSummary: '',
      errorMessage,
      sessionId,
      inputTokens: metrics.inputTokens,
      cachedTokens: metrics.cachedTokens,
      outputTokens: metrics.outputTokens,
      costUsd: metrics.costUsd,
      gatePassed: gateResult?.gatePassed,
      gateOutput: gateResult?.gateOutput,
      startedAt,
      finishedAt,
    });
    this.addRunUsage(runId, metrics);
    this.store.recountRunProgress(runId);
    this.store.appendAudit({
      workflowId,
      runId,
      category: 'execution',
      author: 'OrchestratorEngine',
      title: `节点 ${node.code} 失败`,
      detail: errorMessage,
    });
    this.broadcast(
      'node.status',
      {workflowId, runId, nodeId: node.id},
      {status: 'failed', code: node.code, errorMessage},
    );
  }
}
