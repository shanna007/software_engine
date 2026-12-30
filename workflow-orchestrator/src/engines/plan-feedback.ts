/**
 * 方案反馈闭环服务（Plan Review & Feedback Loop Service）。
 *
 * 把「评审 → 反馈 → 返工 → 复评」串成一条可追溯的闭环：
 *
 *  1. `reviewPlan` 对当前方案做确定性五维评审，得到评分、问题清单与复杂度画像；
 *  2. 评审发现可一键转为反馈条目（也可人工补充、或从执行结果回收）；
 *  3. `applyFeedback` 把已接受的反馈编译成确定性补丁，通过既有的
 *     `updateGoalSpec` / `updateDraftGraph` 接口落到方案上，而不是静默重写整张图；
 *  4. 返工后自动复评，形成「反馈前 → 反馈后」的前后对比与采纳率度量。
 *
 * 所有写入都走 `store.savepoint`，并在审计台账留下记录，便于向老师展示证据链。
 */

import {randomUUID} from 'node:crypto';
import {
  buildReworkPlan,
  computeFeedbackMetrics,
  computePlanTargetHash,
  feedbackDraftsFromRun,
  reviewPlan,
} from '../core/plan-review.ts';
import {
  computeRunInvalidation,
  summarizeInvalidation,
} from '../core/change-invalidation.ts';
import {canCloseReview, computeDefectClosure} from '../core/defect-ledger.ts';
import type {
  AcceptanceCriterion,
  GoalRequirement,
  GraphNode,
  InvalidationReport,
  PlanFeedbackCategory,
  PlanFeedbackItem,
  PlanFeedbackSeverity,
  PlanFeedbackStatus,
  PlanReviewRecord,
  PlanReviewReport,
  PlanReviewSnapshot,
  RunInvalidation,
} from '../shared/types.ts';
import {OrchestratorError} from '../shared/errors.ts';
import type {OrchestratorStore} from '../store/database.ts';
import type {WorkflowPlannerEngine} from './planner.ts';
import type {ProductManager} from './product-manager.ts';

const CATEGORIES: readonly PlanFeedbackCategory[] = [
  'requirement_coverage',
  'task_granularity',
  'dependency_parallelism',
  'gate_risk',
  'acceptance_verifiability',
  'scope_boundary',
  'custom',
];

const SEVERITIES: readonly PlanFeedbackSeverity[] = [
  'blocking',
  'major',
  'minor',
  'suggestion',
];

const STATUSES: readonly PlanFeedbackStatus[] = [
  'open',
  'accepted',
  'rejected',
  'resolved',
  'stale',
];

export function asPlanFeedbackCategory(value: unknown): PlanFeedbackCategory {
  return CATEGORIES.includes(value as PlanFeedbackCategory)
    ? (value as PlanFeedbackCategory)
    : 'custom';
}

export function asPlanFeedbackSeverity(value: unknown): PlanFeedbackSeverity {
  return SEVERITIES.includes(value as PlanFeedbackSeverity)
    ? (value as PlanFeedbackSeverity)
    : 'major';
}

export function asPlanFeedbackStatus(value: unknown): PlanFeedbackStatus {
  return STATUSES.includes(value as PlanFeedbackStatus)
    ? (value as PlanFeedbackStatus)
    : 'open';
}

export interface PlanFeedbackEngineDeps {
  readonly store: OrchestratorStore;
  readonly planner: WorkflowPlannerEngine;
  readonly products: ProductManager;
  readonly broadcast?: (workflowId: string, payload: Record<string, unknown>) => void;
}

export interface AddFeedbackInput {
  readonly category: PlanFeedbackCategory;
  readonly severity: PlanFeedbackSeverity;
  readonly target?: string;
  readonly title: string;
  readonly detail?: string;
  readonly recommendation?: string;
  readonly reviewId?: string | null;
}

export class PlanFeedbackEngine {
  private readonly store: OrchestratorStore;
  private readonly planner: WorkflowPlannerEngine;
  private readonly products: ProductManager;
  private readonly broadcast?: (
    workflowId: string,
    payload: Record<string, unknown>,
  ) => void;

  constructor(deps: PlanFeedbackEngineDeps) {
    this.store = deps.store;
    this.planner = deps.planner;
    this.products = deps.products;
    this.broadcast = deps.broadcast;
  }

  /** 实时评审（不落库），用于页面预览与「评审前先看分」。 */
  preview(workflowId: string): PlanReviewReport {
    const detail = this.planner.getWorkflowDetail(workflowId);
    return reviewPlan({
      workflowId,
      workflowCode: detail.workflow.code,
      workflowTitle: detail.workflow.title,
      goalSpec: detail.goalSpec,
      nodes: detail.nodes,
      edges: detail.edges,
      permissionTier: detail.workflow.permissionTier,
    });
  }

  snapshot(workflowId: string): PlanReviewSnapshot {
    // 确保工作流存在（不存在会抛 404）。
    this.planner.getWorkflowDetail(workflowId);
    const reviews = this.store.listPlanReviews(workflowId);
    const feedback = this.store.listPlanFeedback(workflowId);
    return {
      workflowId,
      reviews,
      feedback,
      metrics: computeFeedbackMetrics(feedback, reviews),
      latest: reviews.length > 0 ? reviews[reviews.length - 1]! : null,
    };
  }

  /**
   * 生成一次正式评审。`adoptFindings=true` 时把评审发现同步落成待处理反馈，
   * 使「评审意见」本身成为可追踪、可采纳、可统计的反馈条目。
   */
  review(
    workflowId: string,
    input: {
      readonly reviewer?: string;
      readonly note?: string;
      readonly adoptFindings?: boolean;
    } = {},
  ): PlanReviewSnapshot {
    const report = this.preview(workflowId);
    const reviewNo = this.store.nextPlanReviewNo(workflowId);
    const reviewId = `prv-${randomUUID().slice(0, 8)}`;
    const createdAt = new Date().toISOString();
    const reviewer = (input.reviewer ?? '本地方案评审员').slice(0, 120);
    const note = (input.note ?? '').slice(0, 6000);

    this.store.savepoint(() => {
      this.store.createPlanReview(
        {...report, reviewer, note},
        {id: reviewId, reviewNo, createdAt},
      );
      if (input.adoptFindings !== false) {
        const existing = this.store.listPlanFeedback(workflowId);
        const seen = new Set(
          existing
            .filter(item => item.status === 'open' || item.status === 'accepted')
            .map(item => `${item.category}|${item.target}|${item.title}`),
        );
        const fresh: PlanFeedbackItem[] = report.findings
          .filter(f => !seen.has(`${f.category}|${f.target}|${f.title}`))
          .map(f => ({
            id: `pfb-${randomUUID().slice(0, 8)}`,
            workflowId,
            reviewId,
            category: f.category,
            severity: f.severity,
            origin: 'review',
            status: 'open',
            target: f.target.slice(0, 120),
            title: f.title.slice(0, 300),
            detail: f.detail.slice(0, 4000),
            recommendation: f.recommendation.slice(0, 2000),
            resolution: '',
            linkedNodeCodes: /^P\d/.test(f.target) ? [f.target] : [],
            linkedRequirementCodes: /^[A-Z]{2,4}-\d+$/.test(f.target)
              ? [f.target]
              : [],
            appliedReviewNo: null,
            createdBy: reviewer,
            createdAt,
            updatedAt: createdAt,
          }));
        if (fresh.length > 0) {
          this.store.savePlanFeedback(fresh);
        }
      }
      this.store.appendAudit({
        workflowId,
        runId: null,
        category: 'plan',
        author: reviewer,
        title: `方案评审 #${reviewNo}：${report.overallScore} 分（${report.grade} 级）`,
        detail:
          `${report.summary} 复杂度=${report.complexity.tier}（${report.complexity.score}），`
          + `问题 ${report.findings.length} 项。${note}`.trim(),
      });
    });

    this.broadcast?.(workflowId, {
      action: 'plan_reviewed',
      reviewId,
      reviewNo,
      overallScore: report.overallScore,
    });
    return this.snapshot(workflowId);
  }

  addFeedback(
    workflowId: string,
    items: readonly AddFeedbackInput[],
    createdBy = '本地方案评审员',
  ): PlanReviewSnapshot {
    this.planner.getWorkflowDetail(workflowId);
    if (items.length === 0) {
      throw new OrchestratorError(
        'VALIDATION_ERROR',
        '请至少提供一条方案反馈',
        422,
      );
    }
    const now = new Date().toISOString();
    const records: PlanFeedbackItem[] = items.map(item => ({
      id: `pfb-${randomUUID().slice(0, 8)}`,
      workflowId,
      reviewId: item.reviewId ?? null,
      category: item.category,
      severity: item.severity,
      origin: 'human',
      status: 'open',
      target: (item.target ?? '').slice(0, 120),
      title: item.title.slice(0, 300),
      detail: (item.detail ?? '').slice(0, 4000),
      recommendation: (item.recommendation ?? '').slice(0, 2000),
      resolution: '',
      linkedNodeCodes: item.target && /^P\d/.test(item.target) ? [item.target] : [],
      linkedRequirementCodes:
        item.target && /^[A-Z]{2,4}-\d+$/.test(item.target) ? [item.target] : [],
      appliedReviewNo: null,
      createdBy: createdBy.slice(0, 120),
      createdAt: now,
      updatedAt: now,
    }));
    this.store.savepoint(() => {
      this.store.savePlanFeedback(records);
      this.store.appendAudit({
        workflowId,
        runId: null,
        category: 'plan',
        author: createdBy,
        title: `记录方案反馈 ${records.length} 条`,
        detail: records.map(r => `[${r.severity}] ${r.title}`).join('；').slice(0, 4000),
      });
    });
    this.broadcast?.(workflowId, {
      action: 'plan_feedback_added',
      count: records.length,
    });
    return this.snapshot(workflowId);
  }

  setFeedbackStatus(
    workflowId: string,
    feedbackId: string,
    status: PlanFeedbackStatus,
    resolution = '',
  ): PlanReviewSnapshot {
    this.planner.getWorkflowDetail(workflowId);
    const item = this.store
      .listPlanFeedback(workflowId)
      .find(entry => entry.id === feedbackId);
    if (!item) {
      throw new OrchestratorError('NOT_FOUND', `方案反馈 ${feedbackId} 不存在`, 404);
    }
    this.store.savepoint(() => {
      this.store.updatePlanFeedbackStatus(feedbackId, {
        status,
        resolution: resolution.slice(0, 4000),
        appliedReviewNo: status === 'resolved' ? item.appliedReviewNo : null,
      });
      this.store.appendAudit({
        workflowId,
        runId: null,
        category: 'plan',
        author: item.createdBy || '本地方案评审员',
        title: `方案反馈状态更新：${status}`,
        detail: `${item.title}${resolution ? `；说明：${resolution}` : ''}`.slice(
          0,
          4000,
        ),
      });
    });
    this.broadcast?.(workflowId, {action: 'plan_feedback_updated', feedbackId});
    return this.snapshot(workflowId);
  }

  /**
   * 把已接受/待处理的反馈编译成确定性补丁并应用到方案上，然后自动复评。
   * 这是「方案反馈 → 方案改进」的核心闭环动作。
   */
  applyFeedback(
    workflowId: string,
    input: {
      readonly feedbackIds?: readonly string[];
      readonly actor?: string;
      readonly autoReview?: boolean;
    } = {},
  ): PlanReviewSnapshot & {readonly rework: ReturnType<typeof buildReworkPlan>} {
    const actor = (input.actor ?? '本地方案评审员').slice(0, 120);
    const detail = this.planner.getWorkflowDetail(workflowId);
    const all = this.store.listPlanFeedback(workflowId);
    const selected =
      input.feedbackIds && input.feedbackIds.length > 0
        ? all.filter(item => input.feedbackIds!.includes(item.id))
        : all.filter(item => item.status === 'accepted' || item.status === 'open');

    if (selected.length === 0) {
      throw new OrchestratorError(
        'VALIDATION_ERROR',
        '没有可落地的方案反馈：请先接受反馈或新增反馈条目',
        422,
      );
    }

    const rework = buildReworkPlan({
      workflowId,
      goalSpec: detail.goalSpec,
      nodes: detail.nodes,
      edges: detail.edges,
      feedback: selected.map(item => ({...item, status: 'accepted' as const})),
      verifyCommand: detail.workflow.verifyCommand,
    });

    const patch = rework.patch;
    const hasGoalSpecChange =
      patch.acceptanceAdditions.length > 0 ||
      patch.acceptancePatches.length > 0 ||
      patch.requirementAdditions.length > 0;
    const hasGraphChange =
      patch.requirementRefAdditions.length > 0 ||
      patch.contractPatches.length > 0 ||
      patch.taskAdditions.length > 0 ||
      patch.edgeAdditions.length > 0;

    if (!hasGoalSpecChange && !hasGraphChange) {
      throw new OrchestratorError(
        'VALIDATION_ERROR',
        `本次反馈没有可机械落地的补丁：${rework.summary}`,
        422,
      );
    }

    const reviewNo = this.store.nextPlanReviewNo(workflowId);

    // ---- 1) 目标规格补丁：补齐验收标准 / 验收命令 / 新增需求 ----
    if (hasGoalSpecChange) {
      const acceptance = [...detail.goalSpec.acceptanceCriteria];
      const requirementByCode = new Map(
        detail.goalSpec.requirements.map(r => [r.code.toUpperCase(), r.id]),
      );
      for (const addition of patch.acceptanceAdditions) {
        const requirementId = requirementByCode.get(
          addition.requirementCode.toUpperCase(),
        );
        const next: AcceptanceCriterion = {
          id: `ac-${addition.code.toLowerCase()}-${randomUUID().slice(0, 6)}`,
          code: addition.code,
          label: addition.label,
          ...(requirementId ? {requirementId} : {}),
          verifyCommand: addition.verifyCommand,
          verified: false,
        };
        acceptance.push(next);
      }
      for (const acPatch of patch.acceptancePatches) {
        const index = acceptance.findIndex(
          a => a.code.toUpperCase() === acPatch.code.toUpperCase(),
        );
        const current = acceptance[index];
        if (!current) {
          continue;
        }
        acceptance[index] = {
          ...current,
          ...(acPatch.label ? {label: acPatch.label} : {}),
          ...(acPatch.verifyCommand
            ? {verifyCommand: acPatch.verifyCommand}
            : {}),
        };
      }
      const requirements = [...detail.goalSpec.requirements];
      for (const addition of patch.requirementAdditions) {
        if (
          requirements.some(
            r => r.code.toUpperCase() === addition.code.toUpperCase(),
          )
        ) {
          continue;
        }
        const next: GoalRequirement = {
          id: `req-${addition.code.toLowerCase()}-${randomUUID().slice(0, 6)}`,
          code: addition.code,
          title: addition.title,
          description: addition.description,
          priority: addition.priority,
          verifyHint: detail.workflow.verifyCommand,
        };
        requirements.push(next);
      }
      this.planner.updateGoalSpec(workflowId, {requirements, acceptanceCriteria: acceptance});
      // 规格变更后必须先重编译孪生图，再叠加图补丁：反过来的话重编译会覆盖图补丁。
      this.planner.replanFromGoalSpec(workflowId);
    }

    // ---- 2) 图补丁：需求引用 / 契约 / 新增任务 / 补依赖边 ----
    if (hasGraphChange) {
      const current = this.planner.getWorkflowDetail(workflowId);
      const nodeByCode = new Map(current.nodes.map(n => [n.code, n]));
      const nodePatches: {
        id: string;
        requirementRefs?: readonly string[];
        inputContract?: string;
        outputContract?: string;
        planningRationale?: string;
      }[] = [];
      for (const addition of patch.requirementRefAdditions) {
        const node = nodeByCode.get(addition.nodeCode);
        if (!node) {
          continue;
        }
        const merged = Array.from(
          new Set([...node.requirementRefs, ...addition.requirementCodes]),
        );
        const existing = nodePatches.find(p => p.id === node.id);
        if (existing) {
          existing.requirementRefs = merged;
        } else {
          nodePatches.push({id: node.id, requirementRefs: merged});
        }
      }
      for (const contractPatch of patch.contractPatches) {
        const node = nodeByCode.get(contractPatch.nodeCode);
        if (!node) {
          continue;
        }
        const existing = nodePatches.find(p => p.id === node.id);
        const nextPatch = {
          ...(contractPatch.inputContract
            ? {inputContract: contractPatch.inputContract}
            : {}),
          ...(contractPatch.outputContract
            ? {outputContract: contractPatch.outputContract}
            : {}),
          ...(contractPatch.planningRationale
            ? {planningRationale: contractPatch.planningRationale}
            : {}),
        };
        if (existing) {
          Object.assign(existing, nextPatch);
        } else {
          nodePatches.push({id: node.id, ...nextPatch});
        }
      }

      const addNodes = patch.taskAdditions.map(addition => {
        const anchor = nodeByCode.get(addition.afterNodeCode);
        return {
          code: addition.code,
          title: addition.title,
          description: addition.description,
          planningRationale: addition.rationale,
          kind: 'task' as const,
          executorKind: 'agent' as const,
          capabilityId: 'native-api',
          requirementRefs: addition.requirementRefs,
          inputContract: addition.inputContract,
          outputContract: addition.outputContract,
          fileScope: addition.fileScope,
          afterNodeId: anchor?.id ?? null,
        };
      });

      const addEdges = patch.edgeAdditions
        .map(edge => {
          const from = nodeByCode.get(edge.fromNodeCode);
          const to = nodeByCode.get(edge.toNodeCode);
          if (!from || !to) {
            return null;
          }
          return {
            sourceNodeId: from.id,
            targetNodeId: to.id,
            kind: 'dep' as const,
            label: edge.label,
          };
        })
        .filter((edge): edge is NonNullable<typeof edge> => edge !== null);

      this.planner.updateDraftGraph(workflowId, {
        ...(nodePatches.length > 0 ? {nodePatches} : {}),
        ...(addNodes.length > 0 ? {addNodes} : {}),
        ...(addEdges.length > 0 ? {addEdges} : {}),
      });
    }

    // ---- 3) 反馈状态收口 + 审计 ----
    const appliedIds = selected
      .filter(item => !rework.manualFeedbackIds.includes(item.id))
      .map(item => item.id);
    this.store.savepoint(() => {
      for (const id of appliedIds) {
        const item = this.store.listPlanFeedback(workflowId).find(f => f.id === id);
        this.store.updatePlanFeedbackStatus(id, {
          status: 'resolved',
          resolution: `已通过第 ${reviewNo} 次返工落地：${rework.summary}`.slice(0, 4000),
          appliedReviewNo: reviewNo,
          linkedNodeCodes: item ? item.linkedNodeCodes : [],
        });
      }
      for (const id of rework.manualFeedbackIds) {
        this.store.updatePlanFeedbackStatus(id, {
          status: 'accepted',
          resolution: '需要人工改写方案，无法自动落地。',
        });
      }
      this.store.appendAudit({
        workflowId,
        runId: null,
        category: 'plan',
        author: actor,
        title: `方案返工：落地 ${appliedIds.length} 条反馈`,
        detail: `${rework.summary} 操作：${rework.operations.join('；').slice(0, 3000)}`,
      });
    });

    // 只做图补丁（补需求引用/契约/依赖边）时不能再重编译孪生图：
    // replanFromGoalSpec 会按模块重新生成节点，把刚打上的图补丁冲掉。
    // 规格补丁已在上面「先重编译、后打图补丁」的顺序里处理完毕。

    if (input.autoReview !== false) {
      this.review(workflowId, {
        reviewer: actor,
        note: `第 ${reviewNo} 次返工后自动复评`,
        adoptFindings: false,
      });
    }

    this.broadcast?.(workflowId, {
      action: 'plan_feedback_applied',
      applied: appliedIds.length,
      reviewNo,
    });

    return {...this.snapshot(workflowId), rework};
  }

  /** 执行结果回收：把失败的验收标准与失败节点转成反馈，形成「成品 → 方案」回路。 */
  ingestRun(
    runId: string,
    actor = '执行结果回收',
  ): PlanReviewSnapshot & {readonly added: number} {
    const run = this.store.getRun(runId);
    const workflowId = run.workflowId;
    let acceptance: {
      code: string;
      status: 'passed' | 'failed' | 'unverified';
      evidence?: string;
    }[] = [];
    try {
      const manifest = this.products.getManifest(runId);
      acceptance = manifest.acResults.map(ac => ({
        code: ac.id,
        status: ac.status,
        ...(ac.evidence ? {evidence: ac.evidence} : {}),
      }));
    } catch {
      acceptance = [];
    }
    const detail = this.planner.getWorkflowDetail(workflowId);
    const failedNodeCodes = detail.nodes
      .filter(n => n.status === 'failed')
      .map(n => n.code);
    const drafts = feedbackDraftsFromRun({
      workflowId,
      runId,
      runTitle: run.title || run.id,
      acceptance,
      failedNodeCodes,
    });
    if (drafts.length === 0) {
      return {...this.snapshot(workflowId), added: 0};
    }
    const now = new Date().toISOString();
    const records: PlanFeedbackItem[] = drafts.map(draft => ({
      id: `pfb-${randomUUID().slice(0, 8)}`,
      workflowId,
      reviewId: null,
      category: draft.category,
      severity: draft.severity,
      origin: 'run',
      status: 'open',
      target: draft.target.slice(0, 120),
      title: draft.title.slice(0, 300),
      detail: draft.detail.slice(0, 4000),
      recommendation: draft.recommendation.slice(0, 2000),
      resolution: '',
      linkedNodeCodes: /^P\d/.test(draft.target) ? [draft.target] : [],
      linkedRequirementCodes: [],
      appliedReviewNo: null,
      createdBy: actor.slice(0, 120),
      createdAt: now,
      updatedAt: now,
    }));
    this.store.savepoint(() => {
      this.store.savePlanFeedback(records);
      this.store.appendAudit({
        workflowId,
        runId,
        category: 'plan',
        author: actor,
        title: `从运行 ${runId} 回收方案反馈 ${records.length} 条`,
        detail: records.map(r => `[${r.severity}] ${r.title}`).join('；').slice(0, 4000),
      });
    });
    this.broadcast?.(workflowId, {
      action: 'plan_feedback_added',
      count: records.length,
      runId,
    });
    return {...this.snapshot(workflowId), added: records.length};
  }

  /**
   * 变更失效传播扫描：把当前方案与每次历史运行当时执行的那份方案对齐，
   * 算出哪些产物作废、哪些节点可复用、哪些验收必须重验。
   */
  scanInvalidation(
    workflowId: string,
    options: {readonly persist?: boolean; readonly actor?: string} = {},
  ): InvalidationReport {
    const detail = this.planner.getWorkflowDetail(workflowId);
    const current = {goalSpec: detail.goalSpec, nodes: detail.nodes};
    const runs = this.store.listRuns(workflowId);
    const perRun: RunInvalidation[] = [];
    for (const run of runs) {
      let version;
      try {
        version = this.store.getVersion(run.versionId);
      } catch {
        continue;
      }
      perRun.push(
        computeRunInvalidation({
          run,
          before: {goalSpec: version.goalSpec, nodes: version.nodes},
          after: current,
          runNodes: this.store.listGraphNodes(run.id),
        }),
      );
    }
    const report = summarizeInvalidation(workflowId, perRun);
    if (options.persist) {
      const actor = (options.actor ?? '变更失效扫描').slice(0, 120);
      this.store.savepoint(() => {
        this.store.saveInvalidations(perRun, report.scannedAt);
        this.store.appendAudit({
          workflowId,
          runId: null,
          category: 'validation',
          author: actor,
          title: `变更失效传播扫描：${perRun.filter(r => r.strategy !== 'none').length}/${perRun.length} 次运行受影响`,
          detail: report.summary.slice(0, 4000),
        });
      });
      this.broadcast?.(workflowId, {
        action: 'invalidation_scanned',
        affected: perRun.filter(r => r.strategy !== 'none').length,
      });
    }
    return report;
  }

  /**
   * 一页纸验收报告：把「方案质量 / 反馈闭环 / 执行结果 / 缺陷核销 / 变更失效 / 门禁证据」
   * 压成一页，答辩与归档时不用翻代码。
   */
  renderOnePager(workflowId: string): string {
    const detail = this.planner.getWorkflowDetail(workflowId);
    const preview = this.preview(workflowId);
    const snapshot = this.snapshot(workflowId);
    const runs = this.store.listRuns(workflowId).sort(
      (a, b) => b.startedAt.localeCompare(a.startedAt),
    );
    const latestRun = runs[0];
    const defects = latestRun
      ? computeDefectClosure(latestRun.id, latestRun.reworkCount + 1, this.store.listReviewDefects(latestRun.id))
      : null;
    const gate = defects ? canCloseReview(defects.defects) : null;
    let manifest: import('./product-manager.ts').ProductManifest | null = null;
    if (latestRun) {
      try {
        manifest = this.products.getManifest(latestRun.id);
      } catch {
        manifest = null;
      }
    }
    const invalidation = this.scanInvalidation(workflowId);
    const blockLeads = detail.nodes.filter(n => /^P2\.W\d+\.LEAD$/u.test(n.code));
    const waves = new Set(
      (detail.pmReport?.slices ?? []).map(slice => slice.wave ?? 1),
    );

    const lines: string[] = [
      `# 一页纸验收报告：${detail.workflow.title}`,
      '',
      `> ${detail.workflow.code}（${detail.workflow.id}） · 生成于 ${new Date().toLocaleString('zh-CN')}`,
      '',
      '## 1. 方案质量',
      '',
      `| 指标 | 值 |`,
      `| --- | --- |`,
      `| 需求 / 验收 | ${detail.goalSpec.requirements.length} / ${detail.goalSpec.acceptanceCriteria.length} |`,
      `| 模块 / 阶段 2 切片 / 多波次 | ${detail.goalSpec.modules?.length ?? 0} / ${(detail.pmReport?.slices ?? []).length} / ${waves.size} |`,
      `| 区块统一入口（区块主 DEV） | ${blockLeads.length} 个 |`,
      `| 节点 / 边 | ${preview.complexity.nodeCount} / ${preview.complexity.edgeCount} |`,
      `| 复杂度 | **${preview.complexity.tier}**（指数 ${preview.complexity.score}） |`,
      `| 五维综合分 | **${preview.overallScore}（${preview.grade} 级，${preview.verdict}）** |`,
      `| 校验 | ${detail.validation.errorCount} 错误 / ${detail.validation.warningCount} 警告 |`,
      '',
      '| 维度 | 得分 | 摘要 |',
      '| --- | --- | --- |',
      ...preview.scores.map(s => `| ${s.label} | ${s.score} | ${s.summary} |`),
      '',
      '## 2. 方案反馈闭环',
      '',
      `- 评审 ${snapshot.metrics.reviewCount} 次；反馈 ${snapshot.metrics.total} 条`
        + `（待处理 ${snapshot.metrics.open} / 已接受 ${snapshot.metrics.accepted} / 已落地 ${snapshot.metrics.resolved} / 驳回 ${snapshot.metrics.rejected}）`,
      `- 采纳率 ${Math.round(snapshot.metrics.adoptionRate * 100)}%，闭环率 ${Math.round(snapshot.metrics.closureRate * 100)}%`,
      snapshot.metrics.scoreTrend.length > 0
        ? `- 得分演进：${snapshot.metrics.scoreTrend.map(t => `#${t.reviewNo} ${t.overallScore}(${t.grade})`).join(' → ')}`
        : '- 尚未产生评审记录',
      snapshot.metrics.comparison
        ? `- 前后对比：#${snapshot.metrics.comparison.beforeReviewNo} → #${snapshot.metrics.comparison.afterReviewNo}，`
          + `分数 ${snapshot.metrics.comparison.scoreDelta >= 0 ? '+' : ''}${snapshot.metrics.comparison.scoreDelta}，`
          + `问题 ${snapshot.metrics.comparison.findingsDelta >= 0 ? '+' : ''}${snapshot.metrics.comparison.findingsDelta}，`
          + `已覆盖需求 ${snapshot.metrics.comparison.coveredRequirementDelta >= 0 ? '+' : ''}${snapshot.metrics.comparison.coveredRequirementDelta}`
        : '- 代表性反馈：无',
      '',
      '## 3. 执行结果',
      '',
      latestRun
        ? `- 最近运行 \`${latestRun.id}\`（${latestRun.versionTag}）：**${latestRun.status}**，`
          + `节点 ${latestRun.completedNodes}/${latestRun.totalNodes}，失败 ${latestRun.failedNodes}，返工 ${latestRun.reworkCount} 次`
          + `\n- 花费 $${(latestRun.spentUsd ?? 0).toFixed(3)}；token 输入 ${latestRun.inputTokens ?? 0} / 缓存 ${latestRun.cachedTokens ?? 0} / 输出 ${latestRun.outputTokens ?? 0}`
        : '- 尚未执行过运行',
      manifest
        ? `- 产物：${manifest.fileCount} 个文件 / ${manifest.totalBytes} 字节；README \`${manifest.readmePath ?? '未找到'}\`；启动命令 \`${manifest.startCommand ?? '未找到'}\``
        : '- 产物清单：无',
      manifest && manifest.acResults.length > 0
        ? `- 逐条验收：通过 ${manifest.acResults.filter(a => a.status === 'passed').length} / `
          + `失败 ${manifest.acResults.filter(a => a.status === 'failed').length} / `
          + `未验证 ${manifest.acResults.filter(a => a.status === 'unverified').length}（共 ${manifest.acResults.length} 条）`
        : '- 逐条验收：未产生 AC 结果',
      '',
      '## 4. 执行期缺陷核销',
      '',
      defects
        ? `- 缺陷 ${defects.total} 条（阻塞未核销 ${defects.blockingOpen}），已核销 ${defects.verified}、豁免 ${defects.waived}，核销率 ${Math.round(defects.closureRate * 100)}%\n`
          + `- 关闭门槛：${gate?.pass ? '可关闭' : '未通过'}（${gate?.reason ?? '—'}）\n`
          + (defects.perOwner.length > 0
            ? `- 派单分布：${defects.perOwner.map(r => `${r.nodeCode} ${r.verified}/${r.total}`).join(' · ')}`
            : '- 派单分布：无')
        : '- 该方案尚未产生执行期缺陷台账',
      '',
      '## 5. 变更失效传播',
      '',
      `- ${invalidation.summary}`,
      invalidation.runs.length > 0
        ? `- 最近影响：${invalidation.runs
            .filter(r => r.strategy !== 'none')
            .slice(0, 3)
            .map(r => `${r.runId}（${r.strategy}，需重跑 ${r.rerunNodeCodes.length} 个任务，复用率 ${Math.round(r.reuseRate * 100)}%）`)
            .join('；') || '无'}`
        : '- 无历史运行',
      '',
      '## 6. 门禁与审计证据',
      '',
      '| 时间 | 类别 | 标题 |',
      '| --- | --- | --- |',
      ...this.store
        .listRecentAudit(12, undefined)
        .filter(entry => entry.workflowId === workflowId || entry.workflowId === null)
        .slice(0, 10)
        .map(entry => `| ${entry.createdAt} | ${entry.category} | ${entry.title.replaceAll('|', '／').slice(0, 90)} |`),
      '',
      '## 7. 结论与边界',
      '',
      `- 方案侧：${preview.verdict === 'ready' ? '可进入执行' : preview.verdict === 'needs_review' ? '建议人工复核' : '需先返工'}。`,
      `- 执行侧：${latestRun ? (latestRun.status === 'succeeded' ? '已跑通' : `当前状态 ${latestRun.status}`) : '未执行'}。`,
      '- 五维评分衡量方案结构质量，不等同于业务正确性；成品结论以验收命令的实际退出码为准。',
      '- 按策略计分与实际门禁输出均可复核：所有判定由规则完成，模型只负责生产内容。',
      '',
    ];
    return lines.join('\n');
  }

  /** 生成可交付的「方案反馈报告」（Markdown），供老师查看与归档。 */
  renderReport(workflowId: string): string {    const snapshot = this.snapshot(workflowId);
    const detail = this.planner.getWorkflowDetail(workflowId);
    const preview = this.preview(workflowId);
    const currentHash = computePlanTargetHash(
      detail.goalSpec,
      detail.nodes,
      detail.edges,
    );
    const lines: string[] = [
      `# 方案评审与反馈报告：${detail.workflow.title}`,
      '',
      `> 工作流 ${detail.workflow.code}（${detail.workflow.id}） · 方案指纹 \`${currentHash.slice(0, 16)}\` · 生成于 ${new Date().toISOString()}`,
      '',
      '## 1. 当前方案概览',
      '',
      `- 目标：${detail.goalSpec.goal}`,
      `- 需求 ${detail.goalSpec.requirements.length} 项（must ${preview.complexity.mustRequirementCount}）/ 验收 ${detail.goalSpec.acceptanceCriteria.length} 条`,
      `- 节点 ${preview.complexity.nodeCount} 个（任务 ${preview.complexity.taskNodeCount}）/ 边 ${preview.complexity.edgeCount} 条`,
      `- 阶段 2 切片 ${preview.complexity.sliceCount} 个，跨 ${preview.complexity.waveCount} 个并行波次`,
      `- 复杂度等级：**${preview.complexity.tier}**（指数 ${preview.complexity.score}/100）`,
      '',
      '## 2. 五维评审',
      '',
      '| 维度 | 得分 | 权重 | 摘要 |',
      '| --- | --- | --- | --- |',
      ...preview.scores.map(
        s => `| ${s.label} | ${s.score} | ${s.weight} | ${s.summary} |`,
      ),
      '',
      `**综合得分 ${preview.overallScore}（${preview.grade} 级）· 结论：${preview.verdict}**`,
      '',
      preview.summary,
      '',
      '## 3. 需求覆盖矩阵',
      '',
      '| 需求 | 优先级 | 承接节点 | 验收标准 | 状态 |',
      '| --- | --- | --- | --- | --- |',
      ...preview.coverage.rows.map(
        row =>
          `| ${row.code} ${row.title} | ${row.priority} | ${row.nodeCodes.join(', ') || '—'} | ${row.acceptanceCodes.join(', ') || '—'} | ${row.covered ? '已覆盖' : '未覆盖'} |`,
      ),
      '',
      '## 4. 评审发现',
      '',
      ...(preview.findings.length === 0
        ? ['当前方案未发现需要整改的问题。']
        : preview.findings.map(
            f =>
              `- **${f.severity}** · ${f.category} · \`${f.target}\` — ${f.title}\n  - 原因：${f.detail}\n  - 建议：${f.recommendation}`,
          )),
      '',
      '## 5. 反馈闭环记录',
      '',
      `- 评审次数：${snapshot.metrics.reviewCount}`,
      `- 反馈总数：${snapshot.metrics.total}（open ${snapshot.metrics.open} / accepted ${snapshot.metrics.accepted} / resolved ${snapshot.metrics.resolved} / rejected ${snapshot.metrics.rejected}）`,
      `- 反馈采纳率：${Math.round(snapshot.metrics.adoptionRate * 100)}%，闭环率：${Math.round(snapshot.metrics.closureRate * 100)}%`,
      '',
    ];
    if (snapshot.reviews.length > 0) {
      lines.push(
        '### 评审与得分演进',
        '',
        '| 序号 | 时间 | 综合分 | 等级 | 问题数 | 节点数 | 已覆盖需求 | 评审人 |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |',
        ...snapshot.reviews.map(
          r =>
            `| #${r.reviewNo} | ${r.createdAt} | ${r.overallScore} | ${r.grade} | ${r.findings.length} | ${r.complexity.nodeCount} | ${r.coverage.coveredRequirements}/${r.coverage.totalRequirements} | ${r.reviewer || '—'} |`,
        ),
        '',
      );
    }
    if (snapshot.metrics.comparison) {
      const c = snapshot.metrics.comparison;
      lines.push(
        '### 反馈前后对比',
        '',
        `- 第 ${c.beforeReviewNo} 次 → 第 ${c.afterReviewNo} 次评审：综合分 ${c.scoreDelta >= 0 ? '+' : ''}${c.scoreDelta}，问题数 ${c.findingsDelta >= 0 ? '+' : ''}${c.findingsDelta}，节点数 ${c.nodeDelta >= 0 ? '+' : ''}${c.nodeDelta}，已覆盖需求 ${c.coveredRequirementDelta >= 0 ? '+' : ''}${c.coveredRequirementDelta}`,
        '',
      );
    }
    if (snapshot.feedback.length > 0) {
      lines.push(
        '### 反馈条目',
        '',
        '| # | 来源 | 分类 | 严重度 | 对象 | 标题 | 状态 | 落地评审 |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |',
        ...snapshot.feedback.map(
          (item, index) =>
            `| ${index + 1} | ${item.origin} | ${item.category} | ${item.severity} | \`${item.target || '—'}\` | ${item.title} | ${item.status} | ${item.appliedReviewNo ?? '—'} |`,
        ),
        '',
      );
    }
    lines.push(
      '## 6. 可复核性说明',
      '',
      '- 评分由确定性规则计算（覆盖度、契约完整率、波次结构、门禁绑定、验收命令真实性），不依赖模型输出，可重复复现。',
      '- 反馈落地只应用可机械判定的补丁（补需求引用、补验收命令、补契约、补任务、补依赖边），其余反馈保留为「需人工改写」。',
      '- 每次评审与每次返工均写入审计台账，可按时间回溯「反馈 → 变更 → 复评」的因果链。',
      '',
    );
    return lines.join('\n');
  }
}
