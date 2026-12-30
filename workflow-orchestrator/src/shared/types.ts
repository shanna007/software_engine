/**
 * Canonical domain types for the Requirements-to-Execution Real-Time Workflow
 * Orchestration Subsystem (Specification, Planning, Twin-Graph, Trial/Version,
 * Live Run Orchestrator, Capabilities, Recovery, and Audit).
 */

export type PermissionTier = 'turbo' | 'supervised' | 'strict';

export type ExecutorKind = 'agent' | 'agent-coder' | 'tool' | 'human' | 'control';

/**
 * 节点在需求上的角色，是「谁对某条需求负责」的唯一依据：
 * - `implements`：真正实现该需求的实施切片，缺陷派单与覆盖判定只认它；
 * - `verifies`：验证/审校节点；
 * - `supports`：契约、汇聚、检查点等支撑节点（即使引用了全部需求，也不代表它实现需求）。
 *
 * 设计契约、安全检查、汇聚屏障都会引用全部需求以保证上下文完整，因此
 * `requirementRefs` 不能被当作「需求归属」。没有本字段的旧图按既有生成约定回退推断。
 */
export type RequirementOwnership = 'implements' | 'verifies' | 'supports';

/**
 * 节点验证分级：
 * - deterministic：契约明确、可用确定性命令复验；
 * - exploratory：探索性实现，先保留产出与最小证据，再转正；
 * - high_risk：安全、权限、资金、人工审批等高风险节点。
 */
export type NodeVerificationClass =
  | 'deterministic'
  | 'exploratory'
  | 'high_risk';

/**
 * 节点验收证据类别。节点不再只交付文件/说明，而必须交付可复验的证据。
 */
export type EvidenceKind =
  | 'artifact'
  | 'tests'
  | 'browser'
  | 'gate'
  | 'qa'
  | 'human'
  | 'selfcheck'
  | 'rollback';

export interface EvidenceRequirement {
  readonly kind: EvidenceKind;
  readonly required: boolean;
  readonly description: string;
}

export interface NodeEvidenceResult {
  readonly nodeCode: string;
  readonly kind: EvidenceKind;
  readonly status: 'passed' | 'failed' | 'missing';
  readonly summary: string;
}

export type AdapterTransport =
  | 'acp-stdio'
  | 'cli-stream'
  | 'native-api'
  | 'local-tool'
  | 'human-gate'
  | 'control-plane';

export type AgentRole = 'lead' | 'worker' | 'evaluator' | 'specialist';

export type ValidationSeverity = 'error' | 'warning' | 'info';

export type AssumptionSource = 'doc' | 'suggested' | 'user_confirmed';

export type WorkflowStatus = 'draft' | 'validated' | 'trial_passed' | 'locked';

export type WorkflowNodeKind =
  | 'phase_container'
  | 'start'
  | 'task'
  | 'decision'
  | 'join'
  | 'gate_shell'
  | 'selfcheck'
  | 'qa_audit'
  | 'human_gate'
  | 'checkpoint'
  | 'restore'
  | 'ghost'
  | 'done';

export type GraphNodeStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'waiting_human'
  | 'rewound'
  | 'waived';

export type GraphEdgeKind = 'dep' | 'pass' | 'fail' | 'loop';

export type RunStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'waiting_human'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export interface GoalRequirement {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly description: string;
  readonly priority: 'must' | 'should';
  readonly verifyHint: string;
}

export interface AcceptanceCriterion {
  readonly id: string;
  readonly code: string;
  readonly label: string;
  readonly requirementId?: string;
  readonly verifyCommand?: string;
  readonly verified: boolean;
  readonly evidenceNodeId?: string;
}

export interface GoalAssumption {
  readonly id: string;
  readonly text: string;
  readonly source: AssumptionSource;
  readonly rationale: string;
}

export type WorkflowTemplatePreset =
  'fullstack_se' | 'microservice_hardened' | 'rapid_ui_api' | 'custom';

/** Router 的静态路由策略；baseline 完全保持现有工作流路径。 */
export type RouterPolicy = 'baseline' | 'risk_aware';

export interface WorkflowCustomization {
  readonly templatePreset: WorkflowTemplatePreset;
  readonly includeHumanGate: boolean;
  readonly includeSecurityPass: boolean;
  readonly includeQaAudit: boolean;
  readonly maxParallelWorkers: number;
  readonly dddStrictCheck: boolean;
  readonly pmAgentMode: 'hybrid_llm' | 'structural';
  readonly budgetUsdLimit: number;
  readonly routerPolicy?: RouterPolicy;
}

export interface DesignSpecModule {
  readonly name: string;
  readonly layer:
    'contract' | 'backend' | 'frontend' | 'data' | 'security' | 'integration';
  readonly summary: string;
  readonly artifacts: readonly string[];
  readonly relatedFrCodes: readonly string[];
}

export interface PmDecompositionSlice {
  readonly code: string;
  readonly title: string;
  readonly phase: 'P1' | 'P2' | 'P3';
  /**
   * 并行波次（从 1 开始）。同一波次内的切片文件范围互斥、可并发执行；
   * 波次之间按分层依赖串行推进。缺省视为第 1 波，保持原有单波次行为。
   */
  readonly wave?: number;
  readonly layer: DesignSpecModule['layer'];
  readonly requirementRefs: readonly string[];
  readonly dependsOnCodes: readonly string[];
  readonly assignedRole: AgentRole;
  readonly executorKind: ExecutorKind;
  readonly fileScope: readonly string[];
  readonly rationale: string;
}

export interface PmDecompositionReport {
  readonly modelAttempts?: readonly {attempt: number; startedAt: string; durationMs: number; outcome: string;
    model: string | null; inputTokens: number | null; outputTokens: number | null; diagnostic: string}[];
  readonly id: string;
  readonly workflowId: string;
  readonly mode: 'llm_assisted' | 'structural_pm';
  readonly templatePreset: WorkflowTemplatePreset;
  readonly detectedModules: readonly DesignSpecModule[];
  readonly slices: readonly PmDecompositionSlice[];
  readonly pmNarrative: string;
  readonly skillsApplied: readonly string[];
  readonly createdAt: string;
}

export interface WebContractPage {
  readonly path: string;
  readonly name?: string;
  /** 页面必须出现的文案/正则（字符串，运行时编译为 u 标志正则）。 */
  readonly markers: readonly string[];
  /** 未登录访问时必须引导登录的页面。 */
  readonly authGuarded?: boolean;
}

/**
 * 规格驱动的通用 Web 契约（规格 Markdown `## Web 契约` 章节解析结果）。
 * 浏览器门禁与执行提示词按此驱动页面、登录、搜索、加购、下单与种子数据检查；
 * 未声明契约时两者回退到原有校园二手默认行为，保证既有门禁不回归。
 */
export interface WebContract {
  readonly entry: string;
  readonly pages: readonly WebContractPage[];
  readonly loginPage: string;
  readonly loginFields: readonly string[];
  readonly loggedInPattern?: string;
  readonly search?: {readonly path: string; readonly field: string};
  readonly addToCart: {readonly path: string; readonly labelPattern: string};
  readonly placeOrder: {readonly path: string; readonly labelPattern: string};
  readonly cartPath: string;
  readonly ordersPath: string;
  readonly authGuardedPages: readonly string[];
  readonly minSeedProducts?: number;
  readonly minProductImages?: number;
  /** 页面可见文本中不得出现的禁用词（如内部术语、技术栈字样）。 */
  readonly forbiddenText?: readonly string[];
  readonly persistentSqlite?: boolean;
}

export interface GoalSpec {
  readonly id: string;
  readonly workflowId: string;
  readonly rawMarkdown: string;
  readonly requirementsBaseline?: {
    readonly id: string;
    readonly projectId: string;
    readonly revision: number;
    readonly sha256: string;
  };
  readonly title: string;
  readonly goal: string;
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  readonly constraints: readonly string[];
  readonly domainRules: readonly string[];
  readonly modules?: readonly DesignSpecModule[];
  readonly webContract?: WebContract;
  readonly requirements: readonly GoalRequirement[];
  readonly acceptanceCriteria: readonly AcceptanceCriterion[];
  readonly assumptions: readonly GoalAssumption[];
  readonly updatedAt: string;
}

export interface GraphNode {
  readonly id: string;
  readonly scopeId: string;
  readonly code: string;
  readonly parentWbsId: string | null;
  readonly containerNodeId: string | null;
  readonly phaseId: string | null;
  readonly phaseTitle: string;
  readonly depth: number;
  readonly kind: WorkflowNodeKind;
  readonly executorKind: ExecutorKind;
  readonly capabilityId: string;
  readonly assignedRole: AgentRole;
  readonly assignedModel: string | null;
  readonly title: string;
  readonly description: string;
  readonly planningRationale: string;
  readonly requirementRefs: readonly string[];
  /** 需求归属角色；缺省时按旧图生成约定回退推断（见 isRequirementOwner）。 */
  readonly requirementOwnership?: RequirementOwnership;
  readonly inputContract: string;
  readonly outputContract: string;
  readonly fileScope: readonly string[];
  /** 节点验证分级；旧图缺省时由验证契约推导。 */
  readonly verificationClass?: NodeVerificationClass;
  /** 节点必须交付的证据；写入方案后随版本锁定。 */
  readonly evidenceRequirements?: readonly EvidenceRequirement[];
  readonly gateCommand: string | null;
  readonly branchCondition: string | null;
  readonly status: GraphNodeStatus;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly collapsed: boolean;
  readonly positionX: number;
  readonly positionY: number;
  readonly width: number;
  readonly height: number;
  readonly outputSummary: string;
  readonly restoreTargetCheckpointId: string | null;
  readonly updatedAt: string;
}

export interface GraphEdge {
  readonly id: string;
  readonly scopeId: string;
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly kind: GraphEdgeKind;
  readonly label: string;
  readonly conditionExpr: string | null;
}

export type ValidationCategory =
  | 'structure'
  | 'spec_coverage'
  | 'contract'
  | 'capability'
  | 'policy'
  | 'conflict'
  | 'ddd_drift';

export interface ValidationIssue {
  readonly id: string;
  readonly level: ValidationSeverity;
  readonly category: ValidationCategory;
  readonly nodeCode: string | null;
  readonly requirementCode: string | null;
  readonly message: string;
  readonly suggestion: string;
}

export interface ValidationReport {
  readonly workflowId: string;
  readonly valid: boolean;
  readonly errorCount: number;
  readonly warningCount: number;
  readonly infoCount: number;
  readonly issues: readonly ValidationIssue[];
  readonly checkedAt: string;
}

export interface ChangeImpactReport {
  readonly workflowId: string;
  readonly modifiedNodeCodes: readonly string[];
  readonly addedNodeCodes: readonly string[];
  readonly removedNodeCodes: readonly string[];
  readonly affectedDownstreamCodes: readonly string[];
  readonly impactedRequirementCodes: readonly string[];
  readonly requiresRevalidation: boolean;
  readonly requiresRetrial: boolean;
  readonly summary: string;
  readonly analyzedAt: string;
}

export interface TrialStepTrace {
  readonly nodeCode: string;
  readonly title: string;
  readonly executorKind: ExecutorKind;
  readonly capabilityId: string;
  readonly simulatedStatus:
    'succeeded' | 'skipped' | 'waiting_human' | 'failed';
  readonly branchDecision: string | null;
  readonly note: string;
}

export interface TrialRunReport {
  readonly id: string;
  readonly workflowId: string;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly simulatedPath: readonly string[];
  readonly skippedNodes: readonly string[];
  readonly blockingIssues: readonly ValidationIssue[];
  readonly steps: readonly TrialStepTrace[];
  readonly ranAt: string;
}

export interface WorkspaceEntry {
  readonly id: string;
  readonly name: string;
  readonly rootPath: string;
  readonly defaultBranch: string;
  readonly verifyCommand: string;
  readonly description: string;
  readonly createdAt: string;
}

export interface WorkflowRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly code: string;
  readonly title: string;
  readonly description: string;
  readonly status: WorkflowStatus;
  readonly currentVersionNumber: number;
  readonly permissionTier: PermissionTier;
  readonly verifyCommand: string;
  readonly maxReworkIterations: number;
  readonly customization?: WorkflowCustomization;
  readonly lastHumanReviewedAt?: string;
  readonly spacedReviewCount?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkflowVersionSnapshot {
  readonly id: string;
  readonly workflowId: string;
  readonly versionNumber: number;
  readonly versionTag: string;
  readonly label: string;
  readonly goalSpec: GoalSpec;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly validation: ValidationReport;
  readonly trial: TrialRunReport | null;
  readonly frozenBy: string;
  readonly createdAt: string;
}

export interface WorkflowRunRecord {
  readonly id: string;
  readonly workflowId: string;
  readonly versionId: string;
  readonly versionTag: string;
  readonly title: string;
  readonly status: RunStatus;
  readonly permissionTier: PermissionTier;
  readonly worktreePath: string;
  readonly gitBranch: string;
  readonly baseCommitSha: string;
  readonly verifyCommand: string;
  readonly maxReworkIterations: number;
  readonly reworkCount: number;
  readonly totalNodes: number;
  readonly completedNodes: number;
  readonly failedNodes: number;
  readonly skippedNodes: number;
  readonly budgetUsdLimit?: number;
  readonly spentUsd?: number;
  readonly inputTokens?: number;
  readonly cachedTokens?: number;
  readonly outputTokens?: number;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly updatedAt: string;
}

export interface NodeAttemptRecord {
  readonly gatePassed?: boolean | null;
  readonly gateOutput?: string | null;
  readonly evidence?: readonly NodeEvidenceResult[];
  readonly id: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly nodeCode: string;
  readonly attemptNumber: number;
  readonly executorKind: ExecutorKind;
  readonly capabilityId: string;
  readonly model: string;
  readonly status: 'running' | 'succeeded' | 'failed' | 'skipped';
  readonly exitCode: number | null;
  readonly durationSec: number;
  readonly inputTokens?: number;
  readonly cachedTokens?: number;
  readonly outputTokens?: number;
  readonly costUsd?: number;
  readonly inputSnapshotJson: string;
  readonly outputSummary: string;
  readonly errorMessage: string;
  readonly sessionId: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

export interface CheckpointRecord {
  readonly id: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly label: string;
  readonly gitCommitSha: string;
  readonly gitTag: string;
  readonly rescueRef: string | null;
  readonly completedNodeCount: number;
  readonly totalNodeCount: number;
  readonly engineSnapshotJson: string;
  readonly createdAt: string;
}

export interface InterventionItem {
  readonly id: string;
  readonly runId: string;
  readonly nodeId: string | null;
  readonly kind:
    | 'human_gate'
    | 'ambiguity'
    | 'escalation'
    | 'ghost_amendment'
    | 'circuit_breaker';
  readonly question: string;
  readonly contextSnippet: string;
  readonly options: readonly string[];
  readonly recommendedIndex: number;
  readonly downstreamBlockedCount: number;
  readonly estimatedReadSeconds: number;
  readonly status: 'open' | 'resolved' | 'dismissed';
  readonly resolution: string | null;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

export interface CapabilityAdapterManifest {
  readonly id: string;
  readonly label: string;
  readonly executorKind: ExecutorKind;
  readonly specialty: string;
  readonly sovereignSoul: string;
  readonly transport: AdapterTransport;
  readonly command: string;
  readonly baseArgs: readonly string[];
  readonly healthProbeArgs: readonly string[];
  readonly mcpInjection:
    'acp-session' | 'claude-mcp-json' | 'codex-flag' | 'env-url' | 'none';
  readonly jsonlParser:
    | 'claude-stream'
    | 'codex-rpc'
    | 'opencode-json'
    | 'pi-json'
    | 'generic-jsonl'
    | 'none';
  readonly permissionFlags: {
    readonly turbo: readonly string[];
    readonly supervised: readonly string[];
    readonly strict: readonly string[];
  };
  readonly envAllowlist: readonly string[];
  readonly defaultModel: string;
  readonly supportedRoles: readonly AgentRole[];
  readonly maxConcurrentSlots: number;
  readonly enabled: boolean;
  readonly builtIn: boolean;
  readonly probeOk: boolean | null;
  readonly probeMessage: string;
  readonly probedAt: string | null;
}

export interface CapabilityHealthProfile {
  readonly capabilityId: string;
  readonly totalRuns: number;
  readonly recentFailureCount: number;
  readonly avgDurationSec: number;
  readonly successRate: number;
  readonly circuitState: 'closed' | 'half_open' | 'open';
  readonly lastCheckedAt: string | null;
  readonly lastError: string;
}

export interface ModelCatalogEntry {
  readonly id: string;
  readonly label: string;
  readonly tier: 'strong' | 'fast';
  readonly inputUsdPerMillion: number;
  readonly cachedInputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  readonly contextWindowTokens: number;
}

export interface ModelProviderConfig {
  readonly id: string;
  readonly name: string;
  readonly protocol: 'openai-compatible' | 'anthropic-messages';
  readonly baseUrl: string;
  readonly models: readonly ModelCatalogEntry[];
  readonly hasApiKey: boolean;
  readonly maskedKeyHint: string;
  readonly updatedAt: string;
}

export interface TranscriptSession {
  readonly id: string;
  readonly runId: string | null;
  readonly nodeId: string | null;
  readonly capabilityId: string;
  readonly model: string;
  readonly role: AgentRole;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly status: 'running' | 'completed' | 'failed';
}

export interface TranscriptMessage {
  readonly id: string;
  readonly sessionId: string;
  readonly seq: number;
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  readonly toolName: string | null;
  readonly isError: boolean;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  readonly createdAt: string;
}

export interface AuditLedgerEntry {
  readonly id: string;
  readonly workflowId: string | null;
  readonly runId: string | null;
  readonly category:
    | 'spec'
    | 'plan'
    | 'validation'
    | 'trial'
    | 'version'
    | 'execution'
    | 'checkpoint'
    | 'intervention'
    | 'capability'
    | 'governance'
    | 'dreaming';
  readonly author: string;
  readonly title: string;
  readonly detail: string;
  readonly createdAt: string;
}

export interface DomainTermEntry {
  readonly id: string;
  readonly workspaceId: string;
  readonly boundedContext: string;
  readonly canonicalTerm: string;
  readonly localLabel: string;
  readonly definition: string;
  readonly forbiddenAliases: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SkillEntry {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly category: 'pm_plan' | 'backend' | 'frontend' | 'qa' | 'governance';
  readonly content: string;
  readonly timesUsed: number;
  readonly stabilityHours: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface McpServerEntry {
  readonly id: string;
  readonly name: string;
  readonly transport: 'stdio' | 'http';
  readonly endpointOrCommand: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly toolsCount: number;
  readonly status: 'ready' | 'untested' | 'offline';
  readonly updatedAt: string;
}

export interface ConstitutionRule {
  readonly id: string;
  readonly markdown: string;
  readonly blockedCommands: readonly string[];
  readonly updatedAt: string;
}

export type RehydrationTier = 'warm' | 'delta_30s' | 'deep_reanchor';

export interface RehydrationCapsule {
  readonly workflowId: string;
  readonly workflowTitle: string;
  readonly workflowCode: string;
  readonly retentionScore: number;
  readonly stabilityHours: number;
  readonly elapsedHours: number;
  readonly mutationEntropy: number;
  readonly tier: RehydrationTier;
  readonly northStarGoal: string;
  readonly lastHumanAnchor: string;
  readonly autonomousDeltaBullets: readonly string[];
  readonly lockedDecisions: readonly string[];
  readonly nextDecisionPrompt: string | null;
  readonly generatedAt: string;
}

export interface BuiltinDesignSpecPreset {
  readonly id: string;
  readonly nameZh: string;
  readonly nameEn: string;
  readonly categoryZh: string;
  readonly categoryEn: string;
  readonly recommendedTemplate: WorkflowTemplatePreset;
  readonly markdown: string;
}

export interface SlotLoadSnapshot {
  readonly maxWorkerSlots: number;
  readonly activeWorkerSlots: number;
  readonly queuedWorkerTasks: number;
  readonly humanPrioritySlotBusy: boolean;
}

export interface EpistemicHandoff {
  readonly specConfirmedFacts: readonly string[];
  readonly agentHypotheses: readonly string[];
  readonly openConflicts: readonly string[];
  readonly uncertifiedCriteria: readonly string[];
}

/* ------------------------------------------------------------------------- *
 * 方案反馈闭环（Plan Review & Feedback Loop）
 *
 * 方案（编排方案 / PRD 投影）产出后，由确定性评审器给出多维评分与问题清单，
 * 人工或执行结果补充结构化反馈，反馈条目可被一次性转换为可执行的返工补丁，
 * 复评后形成「反馈 → 返工 → 复评」的可追溯闭环与采纳率度量。
 * ------------------------------------------------------------------------- */

/** 方案评审的五个独立维度，与方案质量的正交关注点一一对应。 */
export type PlanReviewDimension =
  | 'requirement_coverage'
  | 'task_granularity'
  | 'dependency_parallelism'
  | 'gate_risk'
  | 'acceptance_verifiability';

/** 反馈条目的问题分类；与评审维度同构，便于把评审发现直接转为反馈。 */
export type PlanFeedbackCategory =
  | PlanReviewDimension
  | 'scope_boundary'
  | 'custom';

export type PlanFeedbackSeverity =
  | 'blocking'
  | 'major'
  | 'minor'
  | 'suggestion';

export type PlanFeedbackStatus =
  | 'open'
  | 'accepted'
  | 'rejected'
  | 'resolved'
  | 'stale';

/** 反馈来源：评审器自动发现、人工填写、执行结果回收。 */
export type PlanFeedbackOrigin = 'review' | 'human' | 'run';

export type PlanComplexityTier = 'basic' | 'standard' | 'complex' | 'epic';

export interface PlanReviewScore {
  readonly dimension: PlanReviewDimension;
  readonly label: string;
  /** 0–100 分。 */
  readonly score: number;
  /** 加权求总分时的权重，五维合计为 1。 */
  readonly weight: number;
  readonly summary: string;
  readonly evidence: readonly string[];
}

export interface PlanComplexityProfile {
  readonly tier: PlanComplexityTier;
  /** 0–100 复杂度指数，用于区分「简单演示」与「复杂方案」。 */
  readonly score: number;
  readonly moduleCount: number;
  readonly requirementCount: number;
  readonly mustRequirementCount: number;
  readonly acceptanceCount: number;
  readonly sliceCount: number;
  readonly waveCount: number;
  readonly nodeCount: number;
  readonly taskNodeCount: number;
  readonly edgeCount: number;
  readonly gateCount: number;
  readonly humanGateCount: number;
  readonly checkpointCount: number;
  readonly maxParallelWidth: number;
  readonly criticalPathLength: number;
  readonly layerCount: number;
  readonly drivers: readonly string[];
}

export interface PlanCoverageMatrixRow {
  readonly code: string;
  readonly title: string;
  readonly priority: 'must' | 'should';
  readonly nodeCodes: readonly string[];
  readonly acceptanceCodes: readonly string[];
  readonly covered: boolean;
}

export interface PlanReviewCoverage {
  readonly totalRequirements: number;
  readonly coveredRequirements: number;
  readonly mustRequirements: number;
  readonly coveredMustRequirements: number;
  readonly uncoveredRequirementCodes: readonly string[];
  readonly rows: readonly PlanCoverageMatrixRow[];
}

export interface PlanReviewFinding {
  readonly id: string;
  readonly category: PlanFeedbackCategory;
  readonly severity: PlanFeedbackSeverity;
  readonly title: string;
  readonly detail: string;
  readonly recommendation: string;
  /** 反馈指向：需求编号、验收编号、节点编号或 graph。 */
  readonly target: string;
  readonly evidence: readonly string[];
}

export interface PlanReviewReport {
  readonly workflowId: string;
  readonly workflowCode: string;
  readonly workflowTitle: string;
  /** 被评审方案的内容指纹，用于判断评审是否已过期。 */
  readonly targetHash: string;
  readonly overallScore: number;
  readonly grade: 'A' | 'B' | 'C' | 'D';
  readonly verdict: 'ready' | 'needs_review' | 'needs_rework';
  readonly summary: string;
  readonly scores: readonly PlanReviewScore[];
  readonly findings: readonly PlanReviewFinding[];
  readonly complexity: PlanComplexityProfile;
  readonly coverage: PlanReviewCoverage;
  readonly reviewedAt: string;
}

export interface PlanReviewRecord extends PlanReviewReport {
  readonly id: string;
  readonly reviewNo: number;
  readonly reviewer: string;
  readonly note: string;
  readonly createdAt: string;
}

export interface PlanFeedbackItem {
  readonly id: string;
  readonly workflowId: string;
  readonly reviewId: string | null;
  readonly category: PlanFeedbackCategory;
  readonly severity: PlanFeedbackSeverity;
  readonly origin: PlanFeedbackOrigin;
  readonly status: PlanFeedbackStatus;
  readonly target: string;
  readonly title: string;
  readonly detail: string;
  readonly recommendation: string;
  readonly resolution: string;
  readonly linkedNodeCodes: readonly string[];
  readonly linkedRequirementCodes: readonly string[];
  /** 该反馈被哪一次返工落到方案上的 review 序号；未落地为 null。 */
  readonly appliedReviewNo: number | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 反馈落地时产生的机械性补丁集合；由既定 API 逐项应用，不做不可控重写。 */
export interface PlanReworkPatch {
  readonly requirementRefAdditions: readonly {
    readonly nodeCode: string;
    readonly requirementCodes: readonly string[];
  }[];
  readonly acceptanceAdditions: readonly {
    readonly code: string;
    readonly label: string;
    readonly requirementCode: string;
    readonly verifyCommand: string;
  }[];
  readonly acceptancePatches: readonly {
    readonly code: string;
    readonly label?: string;
    readonly verifyCommand?: string;
  }[];
  readonly requirementAdditions: readonly {
    readonly code: string;
    readonly title: string;
    readonly description: string;
    readonly priority: 'must' | 'should';
  }[];
  readonly taskAdditions: readonly {
    readonly code: string;
    readonly title: string;
    readonly description: string;
    readonly rationale: string;
    readonly requirementRefs: readonly string[];
    readonly inputContract: string;
    readonly outputContract: string;
    readonly fileScope: readonly string[];
    readonly afterNodeCode: string;
  }[];
  readonly contractPatches: readonly {
    readonly nodeCode: string;
    readonly inputContract?: string;
    readonly outputContract?: string;
    readonly planningRationale?: string;
  }[];
  readonly edgeAdditions: readonly {
    readonly fromNodeCode: string;
    readonly toNodeCode: string;
    readonly label: string;
  }[];
}

export interface PlanReworkPlan {
  readonly workflowId: string;
  readonly feedbackIds: readonly string[];
  readonly patch: PlanReworkPatch;
  readonly summary: string;
  readonly operations: readonly string[];
  /** 无法机械落地的反馈（需人工改写方案），仍保留为 open/需人工处理。 */
  readonly manualFeedbackIds: readonly string[];
}

export interface PlanFeedbackMetrics {
  readonly total: number;
  readonly open: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly resolved: number;
  readonly stale: number;
  /** (accepted + resolved) / total，衡量反馈被方案采纳的比例。 */
  readonly adoptionRate: number;
  /** resolved / total，衡量反馈真正闭环的比例。 */
  readonly closureRate: number;
  readonly byCategory: readonly {
    readonly category: PlanFeedbackCategory;
    readonly total: number;
    readonly resolved: number;
    readonly open: number;
  }[];
  readonly bySeverity: readonly {
    readonly severity: PlanFeedbackSeverity;
    readonly total: number;
    readonly resolved: number;
  }[];
  readonly reviewCount: number;
  readonly scoreTrend: readonly {
    readonly reviewNo: number;
    readonly overallScore: number;
    readonly grade: string;
    readonly createdAt: string;
  }[];
  /** 最近两次评审的前后对比，用于证明反馈带来了改进。 */
  readonly comparison: {
    readonly beforeReviewNo: number;
    readonly afterReviewNo: number;
    readonly scoreDelta: number;
    readonly findingsDelta: number;
    readonly nodeDelta: number;
    readonly coveredRequirementDelta: number;
  } | null;
}

export interface PlanReviewSnapshot {
  readonly workflowId: string;
  readonly reviews: readonly PlanReviewRecord[];
  readonly feedback: readonly PlanFeedbackItem[];
  readonly metrics: PlanFeedbackMetrics;
  readonly latest: PlanReviewReport | null;
}

/* ------------------------------------------------------------------------- *
 * 执行期缺陷台账（Review Defect Ledger）
 *
 * 质量审校节点（qa_audit）失败时往往返回「混合缺陷」：既有代码缺陷，也有验收
 * 口径缺失、文档证据不足、上下文不足。整包回退重跑会放大上下文与成本。这里把
 * 缺陷逐条建档、逐条派单、逐条核销，并只局部回退受影响的节点。
 * ------------------------------------------------------------------------- */

export type DefectCategory =
  | 'code_defect'
  | 'verification_gap'
  | 'documentation_evidence'
  | 'context_gap';

export type DefectSeverity = 'blocking' | 'major' | 'minor' | 'detail';

export type DefectStatus = 'open' | 'dispatched' | 'fixed' | 'verified' | 'waived';

export interface ReviewDefect {
  /** 稳定编号 `BUG-R{round}-{seq}`，跨轮次用于核销与复发判定。 */
  readonly bugId: string;
  readonly id: string;
  readonly runId: string;
  readonly workflowId: string;
  readonly sourceNodeCode: string;
  readonly round: number;
  readonly seq: number;
  readonly category: DefectCategory;
  readonly severity: DefectSeverity;
  readonly status: DefectStatus;
  /** 缺陷指向：文件路径 / FR-xx / AC-xx / 节点编号。 */
  readonly target: string;
  readonly title: string;
  readonly detail: string;
  readonly evidence: readonly string[];
  /** 派单归属：由文件范围或需求引用推导出的返工责任节点。 */
  readonly ownerNodeCode: string | null;
  readonly regressionTests: readonly string[];
  /** 复现次数：同一缺陷在多轮反复出现时累加。 */
  readonly attempts: number;
  readonly waivedBy: string;
  readonly waiverReason: string;
  readonly firstSeenAt: string;
  readonly updatedAt: string;
}

export interface DefectOwnerSummary {
  readonly nodeCode: string;
  readonly total: number;
  readonly open: number;
  readonly verified: number;
}

export interface DefectClosureReport {
  readonly runId: string;
  readonly round: number;
  readonly total: number;
  readonly open: number;
  readonly dispatched: number;
  readonly fixed: number;
  readonly verified: number;
  readonly waived: number;
  readonly blockingOpen: number;
  /** verified / total：逐条核销率。 */
  readonly closureRate: number;
  readonly perOwner: readonly DefectOwnerSummary[];
  readonly defects: readonly ReviewDefect[];
}

/** 局部回退方案：只重置缺陷责任节点及其下游，而不是整条阶段链。 */
export interface TargetedRewindPlan {
  readonly applicable: boolean;
  readonly owners: readonly string[];
  readonly targetedNodeIds: readonly string[];
  readonly fullNodeIds: readonly string[];
  /** 相比整包回退省下重跑的节点数。 */
  readonly savedNodeCount: number;
  readonly unassignedBugIds: readonly string[];
  readonly reason: string;
}

/* ------------------------------------------------------------------------- *
 * 变更失效传播（Change Invalidation）
 *
 * 需求或契约一旦变化，已经执行完成的产物并不自动失效。这里把「当前方案」与
 * 「某次运行当时执行的那份方案」逐项对齐，算出：哪些产物已经作废、哪些节点
 * 可以复用、哪些验收口径必须重验。用于回答「改一条需求，到底要重跑多少」。
 * ------------------------------------------------------------------------- */

export interface PlanDiff {
  readonly addedRequirements: readonly string[];
  readonly removedRequirements: readonly string[];
  readonly modifiedRequirements: readonly string[];
  readonly addedAcceptance: readonly string[];
  readonly removedAcceptance: readonly string[];
  readonly reverifyAcceptance: readonly string[];
  readonly addedNodeCodes: readonly string[];
  readonly removedNodeCodes: readonly string[];
  readonly modifiedNodeCodes: readonly string[];
  readonly changed: boolean;
}

export type InvalidationStrategy = 'none' | 'patch' | 'partial' | 'full';

export interface RunInvalidation {
  readonly workflowId: string;
  readonly runId: string;
  readonly runStatus: string;
  readonly versionId: string;
  readonly versionTag: string;
  readonly diff: PlanDiff;
  /** 必须重跑的节点（当前图里的编号）。 */
  readonly rerunNodeCodes: readonly string[];
  /** 可以复用上一轮产物的节点。 */
  readonly reusableNodeCodes: readonly string[];
  /** 已作废、需要重新验证的验收标准。 */
  readonly invalidatedAcceptanceCodes: readonly string[];
  readonly strategy: InvalidationStrategy;
  /** 复用率 = 可复用任务 / 全部任务。 */
  readonly reuseRate: number;
  readonly summary: string;
  readonly scannedAt: string;
}

export interface InvalidationReport {
  readonly workflowId: string;
  readonly runs: readonly RunInvalidation[];
  readonly scannedAt: string;
  readonly summary: string;
}

/* ------------------------------------------------------------------------- *
 * 扩展生态（插件 / 技能）与多供应商 API 预设
 * ------------------------------------------------------------------------- */

export type ExtensionCategory =
  | 'verification'
  | 'quality'
  | 'documentation'
  | 'workflow'
  | 'integration';

export type ExtensionSeverity = 'blocker' | 'major' | 'minor' | 'info';

/** plugins/<id>/plugin.json 的清单结构。 */
export interface ExtensionManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly category: ExtensionCategory;
  readonly description: string;
  readonly entry: string;
  readonly defaultEnabled: boolean;
  readonly tags: readonly string[];
  readonly rules?: readonly string[];
}

/** 列表视图条目：清单 + 持久化启用状态 + 展示路径。 */
export interface ExtensionEntry extends ExtensionManifest {
  readonly enabled: boolean;
  readonly path: string;
  readonly updatedAt: string | null;
}

export interface ExtensionIssue {
  readonly dir: string;
  readonly error: string;
}

export interface ExtensionListPayload {
  readonly pluginsDir: string;
  readonly extensions: readonly ExtensionEntry[];
  readonly issues: readonly ExtensionIssue[];
  readonly summary: {
    readonly total: number;
    readonly enabled: number;
    readonly categories: Record<ExtensionCategory, number>;
  };
}

export interface ExtensionRunContext {
  readonly rootDir: string;
  readonly now: string;
}

export interface ExtensionFinding {
  readonly extensionId: string;
  readonly rule: string;
  readonly severity: ExtensionSeverity;
  readonly message: string;
  readonly path?: string;
  readonly line?: number;
  readonly hint?: string;
}

export interface ExtensionRunResult {
  readonly extensionId: string;
  readonly name: string;
  readonly category: ExtensionCategory;
  readonly ok: boolean;
  readonly error?: string;
  readonly findings: readonly ExtensionFinding[];
  readonly durationMs: number;
}

export interface ExtensionRunSummary {
  readonly extensions: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly findings: number;
  readonly blockers: number;
  readonly majors: number;
  readonly minors: number;
  readonly infos: number;
  readonly durationMs: number;
}

export interface ExtensionRunPayload {
  readonly dir: string;
  readonly ranAt: string;
  readonly results: readonly ExtensionRunResult[];
  readonly summary: ExtensionRunSummary;
}

export interface ExtensionStateEntry {
  readonly id: string;
  readonly enabled: boolean;
  readonly updatedAt: string;
}

/* ---- 多供应商 API 预设 ---- */

export type ApiPresetProtocol =
  | 'openai-compatible'
  | 'anthropic-messages'
  | 'gemini'
  | 'ollama';

export interface ApiPresetModel {
  readonly id: string;
  readonly label: string;
  readonly tier: 'strong' | 'balanced' | 'fast';
}

export interface ApiPreset {
  readonly id: string;
  readonly name: string;
  readonly protocol: ApiPresetProtocol;
  readonly baseUrl: string;
  readonly envKeys: readonly string[];
  readonly defaultModel: string;
  readonly models: readonly ApiPresetModel[];
  readonly region: '国内' | '国际' | '本地';
  readonly tags: readonly string[];
  readonly notes: string;
}

export interface ApiPresetListPayload {
  readonly presets: readonly ApiPreset[];
  readonly summary: {
    readonly total: number;
    readonly protocols: Record<ApiPresetProtocol, number>;
    readonly local: number;
    readonly models: number;
  };
}
