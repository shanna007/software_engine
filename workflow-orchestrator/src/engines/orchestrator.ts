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
import {existsSync, mkdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {executeAgentCoder, getAgentCoderConfig, RunConcurrencyLimiter} from '../adapters/agent-coder.ts';
import {buildAgentTaskPrompt} from './agent-prompt.ts';
import {ProductManager} from './product-manager.ts';
import {buildRehydrationCapsule} from '../core/cognitive.ts';
/**
 * 从门禁输出里抽取可核销的缺陷条目：测试运行器会把失败用例名与出错文件行号
 * 打在输出里，抽出来就能派单到对应文件范围的责任节点。
 */
function extractGateFindings(output: string): string[] {
  const lines = output.split(/\r?\n/);
  const findings: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    // 被测代码的 JSON 运行日志经常自带 "error":"Error: ..."，它不是测试失败，
    // 但会被下面的 Error 关键字误抓成无路径缺陷并触发整包回退。日志行不建档。
    if (
      /\{\s*"(?:ts|timestamp|level)"\s*:/u.test(line) &&
      /"(?:level|error|message)"\s*:/u.test(line)
    ) {
      continue;
    }
    if (!/[✖✗×]|FAIL|AssertionError|Error:|not ok/u.test(line)) {
      continue;
    }
    // 向下最多看 20 行，找同一个失败用例的定位信息（file://...:line:col）。
    // Node 的测试输出会把断言差异（actual/expected/diff）放在测试名与堆栈之间，
    // 6 行窗口看不到定位信息，会让缺陷因「无路径」而无法派单并退回整包回退。
    const context: string[] = [line.trim()];
    for (let look = index + 1; look < Math.min(lines.length, index + 20); look += 1) {
      const next = lines[look]!;
      if (/file:\/\/|[A-Za-z]:\\|\.(?:mjs|js|ts|cjs):\d+/u.test(next)) {
        context.push(next.trim());
        break;
      }
      if (/[✖✗×]|FAIL|not ok/u.test(next)) {
        break;
      }
    }
    const text = context.join(' ').replace(/\s+/g, ' ').trim();
    if (text.length > 8 && !findings.some(existing => existing.includes(text.slice(0, 40)))) {
      findings.push(`测试失败：${text}`.slice(0, 900));
    }
    if (findings.length >= 12) {
      break;
    }
  }
  return findings;
}
import {
  carryForwardDefects,
  computeTargetedRewind,
  normalizeDefects,
  renderOwnerBrief,
} from '../core/defect-ledger.ts';
import {renderUbiquitousLanguageSection} from '../core/ddd.ts';
import {
  resolveRouterPolicy,
  routeDecisionNode,
} from '../core/router.ts';
import {planRequiresPersistentSqlite} from '../core/verification.ts';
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
  // 运行成功时产物快照是异步写入的；记录进行中的快照 Promise，
  // 让产物 HTTP 路由先等它落盘，避免刚 succeeded 就取 manifest 偶发 404。
  private readonly pendingProductSnapshots = new Map<string, Promise<void>>();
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

    if (item.nodeId) {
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
          this.store.updateRun(runId, {
            status: 'succeeded',
            finishedAt: new Date().toISOString(),
          });
          const snapshot: Promise<void> = this.snapshotProduct(runId);
          this.pendingProductSnapshots.set(runId, snapshot);
          void snapshot.finally(() => {
            if (this.pendingProductSnapshots.get(runId) === snapshot) {
              this.pendingProductSnapshots.delete(runId);
            }
          });
          this.broadcast(
            'run.status',
            {workflowId: run.workflowId, runId},
            {status: 'succeeded'},
          );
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
        const workflow = this.store.getWorkflow(run.workflowId);
        const routes = this.store
          .listGraphEdges(runId)
          .filter(edge => edge.sourceNodeId === node.id && edge.conditionExpr)
          .map(edge => edge.conditionExpr!.trim())
          .filter(Boolean);
        const route = routeDecisionNode({
          decisionNode: node,
          nodes: this.store.listGraphNodes(runId),
          availableBranches: routes,
          policy: resolveRouterPolicy(workflow.customization?.routerPolicy),
        });
        const summary = JSON.stringify({
          selectedBranch: route.selectedBranch,
          selectedBranches: route.selectedBranches,
          router: {
            policy: route.policy,
            addedBranches: route.addedBranches,
            highRiskImplementationCodes: route.highRiskImplementationCodes,
            reason: route.reason,
          },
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
        this.store.appendAudit({
          workflowId: run.workflowId,
          runId,
          category: 'execution',
          author: 'Router',
          title: `Router 路由 ${node.code}：${route.selectedBranches.join(' + ')}`,
          detail: `${route.reason}（策略：${route.policy}）`,
        });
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
        if (run.reworkCount >= run.maxReworkIterations) {
          this.finishNodeFailure(
            runId,
            run.workflowId,
            node,
            attemptId,
            startedAt,
            1,
            `有界返工额度已耗尽（${run.reworkCount}/${run.maxReworkIterations}).`,
            null,
          );
          this.store.createIntervention({
            runId,
            nodeId: node.id,
            kind: 'escalation',
            question: `已达到返工上限（${run.maxReworkIterations}），位置：${node.code}`,
            contextSnippet:
              '请选择手动重试门禁，或终止运行。',
            options: ['手动重试门禁', '取消运行'],
          });
          this.store.updateRun(runId, {status: 'waiting_human'});
          return;
        }

        const cps = this.store.listCheckpoints(runId);
        const latestCp = cps[0];
        const targetSha = latestCp?.gitCommitSha ?? run.baseCommitSha;
        const rewound = await this.worktrees.rewindToCheckpoint({
          worktreePath: run.worktreePath,
          runCode: run.id,
          targetCommitSha: targetSha,
        });

        const edges = this.store.listGraphEdges(runId);
        const loopEdge = edges.find(
          e => e.sourceNodeId === node.id && e.kind === 'loop',
        );
        const targetNodeId =
          node.restoreTargetCheckpointId ?? loopEdge?.targetNodeId ?? node.id;
        const allNodes = this.store.listGraphNodes(runId);
        // 逐条核销：能派单的缺陷只回退责任节点及其下游，其余已通过节点保留成果。
        const openDefects = this.store
          .listReviewDefects(runId)
          .filter(d => d.status === 'open' || d.status === 'dispatched');
        const owners = Array.from(
          new Set(
            openDefects
              .map(d => d.ownerNodeCode)
              .filter((code): code is string => typeof code === 'string'),
          ),
        );
        const unassignedBugIds = openDefects
          .filter(d => !d.ownerNodeCode)
          .map(d => d.bugId);
        const boundary =
          allNodes.find(n => n.kind === 'qa_audit') ??
          allNodes.find(n => n.id === node.id);
        const rewindPlan = computeTargetedRewind({
          owners,
          unassignedBugIds,
          nodes: allNodes,
          edges,
          boundaryNodeId: boundary?.id ?? node.id,
          fullRewindTargetNodeId: targetNodeId,
        });
        const resetSet = rewindPlan.applicable
          ? new Set(rewindPlan.targetedNodeIds)
          : computeRewindSet(allNodes, edges, targetNodeId);

        // 关键修正：如果回退集合里没有任何实现任务，返工就不可能改变代码，
        // 门禁/审校会在同一份产物上反复失败（实测中 4 轮返工 1.5 秒跑完）。
        // 这种情况必须上移到阶段 1 检查点，让阶段 2 的实现任务真正重跑。
        const byId = new Map(allNodes.map(n => [n.id, n]));
        const includesTask = Array.from(resetSet).some(
          id => byId.get(id)?.kind === 'task',
        );
        if (!includesTask) {
          const earliestCheckpoint =
            allNodes.find(n => n.code === 'P1.CKPT') ??
            allNodes.find(n => n.kind === 'checkpoint');
          if (earliestCheckpoint) {
            const widened = computeRewindSet(allNodes, edges, earliestCheckpoint.id);
            this.store.appendAudit({
              workflowId: run.workflowId,
              runId,
              category: 'checkpoint',
              author: 'RecoveryController',
              title: `返工上移到 ${earliestCheckpoint.code}`,
              detail: `原回退集合不含实现任务（${resetSet.size} 个节点），无法改变产物；改为从 ${earliestCheckpoint.code} 回退 ${widened.size} 个节点。`,
            });
            resetSet.clear();
            for (const id of widened) {
              resetSet.add(id);
            }
          }
        }

        this.store.savepoint(() => {
          for (const id of resetSet) {
            this.store.updateNodeState(id, {status: 'pending'});
          }
          this.store.updateRun(runId, {reworkCount: run.reworkCount + 1});
          this.store.appendAudit({
            workflowId: run.workflowId,
            runId,
            category: 'checkpoint',
            author: 'RecoveryController',
            // 标题保持既有格式（审计检索契约），回退范围写进 detail。
            title: `有界返工 #${run.reworkCount + 1} 已通过以下引用回退：${rewound.rescueRef}`,
            detail: `${rewindPlan.reason} 已重置 ${resetSet.size} 个节点（整包回退需 ${rewindPlan.fullNodeIds.length} 个），起点为 ${node.code}`,
          });
        });

        const summary = `${rewindPlan.applicable ? '局部' : '整包'}回退 ${resetSet.size} 个节点`
          + `（整包需 ${rewindPlan.fullNodeIds.length} 个，节省 ${rewindPlan.savedNodeCount} 个），`
          + `使用恢复引用 ${rewound.rescueRef}`;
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
          // 门禁失败同样进入缺陷台账：从测试输出里抽取失败用例与文件，
          // 让返工变成「逐条核销 + 局部回退」而不是整包重来。
          const findings = extractGateFindings(res.output ?? res.summary);
          if (findings.length > 0) {
            const round = run.reworkCount + 1;
            const fresh = normalizeDefects({
              runId,
              workflowId: run.workflowId,
              sourceNodeCode: node.code,
              round,
              findings,
              nodes: this.store.listGraphNodes(runId),
              goalSpec,
            });
            const carried = carryForwardDefects({
              previous: this.store.listReviewDefects(runId),
              fresh,
              round,
            });
            this.store.savepoint(() => {
              this.store.saveReviewDefects(carried);
              this.store.appendAudit({
                workflowId: run.workflowId,
                runId,
                category: 'validation',
                author: '缺陷核销台账',
                title: `第 ${round} 轮门禁失败：从输出抽取 ${fresh.length} 条缺陷`,
                detail: carried
                  .map(d => `${d.bugId} [${d.severity}] ${d.ownerNodeCode ?? '未派单'} ← ${d.title.slice(0, 80)}`)
                  .join('；')
                  .slice(0, 3000),
              });
            });
          }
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

      if (node.kind === 'selfcheck') {
        const res = await this.certifier.runSelfCheck(run, goalSpec);
        this.finishNodeSuccess(
          runId,
          run.workflowId,
          node,
          attemptId,
          startedAt,
          res.summary,
          res.sessionId,
        );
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
          // 审校通过：把本轮未再出现的缺陷标记为已核销（verified）。
          const previous = this.store.listReviewDefects(runId);
          if (previous.length > 0) {
            const closure = carryForwardDefects({
              previous,
              fresh: [],
              round: run.reworkCount + 1,
            });
            this.store.savepoint(() => {
              this.store.saveReviewDefects(closure);
              this.store.appendAudit({
                workflowId: run.workflowId,
                runId,
                category: 'validation',
                author: '缺陷核销台账',
                title: `审校通过：核销 ${closure.filter(d => d.status === 'verified').length} 条缺陷`,
                detail: `累计 ${closure.length} 条缺陷：核销 ${closure.filter(d => d.status === 'verified').length}，`
                  + `豁免 ${closure.filter(d => d.status === 'waived').length}，`
                  + `未核销 ${closure.filter(d => d.status === 'open' || d.status === 'dispatched').length}。`,
              });
            });
          }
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
          // 审校失败：把混合缺陷逐条建档、派单，作为局部回退与逐条核销的依据。
          const round = run.reworkCount + 1;
          const findings = res.findings.length > 0
            ? res.findings
            : [res.errorMessage || res.summary || '质量审校未通过'];
          const fresh = normalizeDefects({
            runId,
            workflowId: run.workflowId,
            sourceNodeCode: node.code,
            round,
            findings,
            nodes: this.store.listGraphNodes(runId),
            goalSpec,
          });
          const carried = carryForwardDefects({
            previous: this.store.listReviewDefects(runId),
            fresh,
            round,
          });
          this.store.savepoint(() => {
            this.store.saveReviewDefects(carried);
            const blocking = carried.filter(
              d => d.severity === 'blocking' && d.status !== 'verified' && d.status !== 'waived',
            );
            this.store.appendAudit({
              workflowId: run.workflowId,
              runId,
              category: 'validation',
              author: '缺陷核销台账',
              title: `第 ${round} 轮审校失败：建档 ${carried.length} 条缺陷（阻塞 ${blocking.length}）`,
              detail: carried
                .map(d => `${d.bugId} [${d.severity}/${d.category}] ${d.ownerNodeCode ?? '未派单'} ← ${d.title.slice(0, 80)}`)
                .join('；')
                .slice(0, 4000),
            });
          });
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
      // 逐条核销：本次返工只把「属于本节点」的缺陷清单塞进提示词，
      // 而不是把整份审校报告灌进来（避免上下文爆炸与报告洪水）。
      // 传入 fileScope：缺陷目标落在本节点文件范围内的（如 test/** 的验收切片）
      // 也会收到共担简报，测试自身的缺陷才有机会由能改该文件的节点修复。
      const defectBrief = renderOwnerBrief(
        this.store.listReviewDefects(runId),
        node.code,
        undefined,
        node.fileScope,
      );
      const userPrompt = [
        `工作流目标：${goalSpec.goal}`,
        `节点：${node.code} — ${node.title}`,
        `说明：${node.description}`,
        `需求：${node.requirementRefs.join(', ') || 'General'}`,
        `已批准需求（优先于上游摘要）：${JSON.stringify(goalSpec.requirements)}`,
        `验收标准：${JSON.stringify(goalSpec.acceptanceCriteria)}`,
        `约束：${JSON.stringify(goalSpec.constraints)}`,
        `规划理由：${node.planningRationale}`,

        `输入契约：${node.inputContract}`,
        `输出契约：${node.outputContract}`,
        `节点证据要求：${
          (node.evidenceRequirements ?? [])
            .filter(item => item.required)
            .map(item => `${item.kind}（${item.description}）`)
            .join('；') || '无'
        }`,
        ...(defectBrief ? [defectBrief] : []),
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
        evidenceRequirements: node.evidenceRequirements,
        readOnly: false,
        // 自动化验收切片要写十余个测试文件和打包文件；带 run_node 自检后实现切片
        // 也需要更长的本地修错窗口。浏览器页面/服务入口切片还要额外写路由与交互。
        ...((() => {
          if (node.fileScope.some(scope => /^test(?:\/|$)/iu.test(scope))) {
            return {timeoutMs: 900_000};
          }
          // 2026-12-27：SQLite 非玩具实现切片在返工排查中单次 600s 仍会被截断
          // （P2.T4 并发缺陷排查），与测试切片对齐为 900s。
          if (planRequiresPersistentSqlite(goalSpec)) {
            return {timeoutMs: 900_000};
          }
          if (node.fileScope.some(scope => /^src\/web(?:\/|$)/iu.test(scope))) {
            return {timeoutMs: 600_000};
          }
          return {timeoutMs: 300_000};
        })()),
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
    let previousFailureReason = this.store.listAttempts(run.id)
      .find(attempt => attempt.nodeId === node.id && attempt.status === 'failed')?.errorMessage;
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
      previousFailureReason = failure;
      if (round === 3) {
        this.waitForAgentGate(run, node, `${AGENT_RETRY_QUESTION}：${node.code}`, failure);
        return;
      }
    }
  }

  /**
   * 等待该运行进行中的产物快照落盘（如果没有进行中的快照则立即返回）。
   * 供产物 HTTP 路由在读取 manifest / tree / file / zip 前调用，消除
   * 「运行刚 succeeded 就取 manifest 偶发 404」的时序竞争。
   */
  async waitForProductSnapshot(runId: string): Promise<void> {
    await this.pendingProductSnapshots.get(runId);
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
