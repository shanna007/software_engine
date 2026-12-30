/**
 * SQLite WAL Schema (SCHEMA_VERSION = 1) with FTS5 full-text indexes for
 * Requirements-to-Execution Workflow Orchestrator.
 */

import type {
  CapabilityAdapterManifest,
  ConstitutionRule,
  DomainTermEntry,
  McpServerEntry,
  ModelProviderConfig,
  SkillEntry,
} from '../shared/types.ts';

export const SCHEMA_VERSION = 1;

export const INITIAL_SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta_kv (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL,
  default_branch TEXT NOT NULL DEFAULT 'main',
  verify_command TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  current_version_number INTEGER NOT NULL DEFAULT 0,
  permission_tier TEXT NOT NULL DEFAULT 'supervised',
  verify_command TEXT NOT NULL,
  max_rework_iterations INTEGER NOT NULL DEFAULT 3,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS goal_specs (
  workflow_id TEXT PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS validation_reports (
  workflow_id TEXT PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
  payload_json TEXT NOT NULL,
  checked_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trial_reports (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  payload_json TEXT NOT NULL,
  ran_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trial_reports_wf
  ON trial_reports(workflow_id, ran_at DESC);

CREATE TABLE IF NOT EXISTS impact_reports (
  workflow_id TEXT PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
  payload_json TEXT NOT NULL,
  analyzed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_versions (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  version_tag TEXT NOT NULL,
  label TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  frozen_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wf_versions_num
  ON workflow_versions(workflow_id, version_number);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES workflow_versions(id) ON DELETE RESTRICT,
  version_tag TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  permission_tier TEXT NOT NULL DEFAULT 'supervised',
  worktree_path TEXT NOT NULL DEFAULT '',
  git_branch TEXT NOT NULL DEFAULT '',
  base_commit_sha TEXT NOT NULL DEFAULT '',
  verify_command TEXT NOT NULL,
  max_rework_iterations INTEGER NOT NULL DEFAULT 3,
  rework_count INTEGER NOT NULL DEFAULT 0,
  total_nodes INTEGER NOT NULL DEFAULT 0,
  completed_nodes INTEGER NOT NULL DEFAULT 0,
  failed_nodes INTEGER NOT NULL DEFAULT 0,
  skipped_nodes INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_runs_wf ON workflow_runs(workflow_id, started_at DESC);

CREATE TABLE IF NOT EXISTS graph_nodes (
  id TEXT PRIMARY KEY,
  scope_id TEXT NOT NULL,
  code TEXT NOT NULL,
  parent_wbs_id TEXT,
  container_node_id TEXT,
  phase_id TEXT,
  phase_title TEXT NOT NULL DEFAULT '',
  depth INTEGER NOT NULL DEFAULT 1,
  kind TEXT NOT NULL,
  executor_kind TEXT NOT NULL DEFAULT 'agent',
  capability_id TEXT NOT NULL DEFAULT 'native-api',
  assigned_role TEXT NOT NULL DEFAULT 'worker',
  assigned_model TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  planning_rationale TEXT NOT NULL DEFAULT '',
  requirement_refs_json TEXT NOT NULL DEFAULT '[]',
  requirement_ownership TEXT,
  input_contract TEXT NOT NULL DEFAULT '',
  output_contract TEXT NOT NULL DEFAULT '',
  file_scope_json TEXT NOT NULL DEFAULT '[]',
  gate_command TEXT,
  branch_condition TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  collapsed INTEGER NOT NULL DEFAULT 0,
  position_x REAL NOT NULL DEFAULT 0,
  position_y REAL NOT NULL DEFAULT 0,
  width REAL NOT NULL DEFAULT 220,
  height REAL NOT NULL DEFAULT 76,
  output_summary TEXT NOT NULL DEFAULT '',
  restore_target_checkpoint_id TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_graph_nodes_scope ON graph_nodes(scope_id);

CREATE TABLE IF NOT EXISTS graph_edges (
  id TEXT PRIMARY KEY,
  scope_id TEXT NOT NULL,
  source_node_id TEXT NOT NULL,
  target_node_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  condition_expr TEXT
);

CREATE INDEX IF NOT EXISTS idx_graph_edges_scope ON graph_edges(scope_id);

CREATE TABLE IF NOT EXISTS node_attempts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  node_code TEXT NOT NULL,
  attempt_number INTEGER NOT NULL,
  executor_kind TEXT NOT NULL,
  capability_id TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  exit_code INTEGER,
  duration_sec REAL NOT NULL DEFAULT 0,
  input_snapshot_json TEXT NOT NULL DEFAULT '{}',
  output_summary TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  session_id TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_attempts_run ON node_attempts(run_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_attempts_cap ON node_attempts(capability_id, started_at DESC);

CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  label TEXT NOT NULL,
  git_commit_sha TEXT NOT NULL,
  git_tag TEXT NOT NULL,
  rescue_ref TEXT,
  completed_node_count INTEGER NOT NULL DEFAULT 0,
  total_node_count INTEGER NOT NULL DEFAULT 0,
  engine_snapshot_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS interventions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id TEXT,
  kind TEXT NOT NULL,
  question TEXT NOT NULL,
  context_snippet TEXT NOT NULL DEFAULT '',
  options_json TEXT NOT NULL DEFAULT '[]',
  recommended_index INTEGER NOT NULL DEFAULT 0,
  downstream_blocked_count INTEGER NOT NULL DEFAULT 1,
  estimated_read_seconds INTEGER NOT NULL DEFAULT 25,
  status TEXT NOT NULL DEFAULT 'open',
  resolution TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_interventions_run ON interventions(run_id, status);

CREATE TABLE IF NOT EXISTS capabilities (
  id TEXT PRIMARY KEY,
  manifest_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  probe_ok INTEGER,
  probe_message TEXT NOT NULL DEFAULT 'Ready',
  probed_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  protocol TEXT NOT NULL,
  base_url TEXT NOT NULL,
  models_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  node_id TEXT,
  capability_id TEXT NOT NULL,
  model TEXT NOT NULL,
  role TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  status TEXT NOT NULL DEFAULT 'running'
);

CREATE TABLE IF NOT EXISTS session_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_name TEXT,
  is_error INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_session_messages ON session_messages(session_id, seq);

CREATE VIRTUAL TABLE IF NOT EXISTS session_messages_fts USING fts5(
  id UNINDEXED,
  session_id UNINDEXED,
  content,
  content=session_messages,
  content_rowid=rowid,
  tokenize='unicode61 remove_diacritics 1'
);

CREATE TRIGGER IF NOT EXISTS session_messages_fts_ai AFTER INSERT ON session_messages BEGIN
  INSERT INTO session_messages_fts(rowid, id, session_id, content)
  VALUES (new.rowid, new.id, new.session_id, new.content);
END;

CREATE TRIGGER IF NOT EXISTS session_messages_fts_ad AFTER DELETE ON session_messages BEGIN
  INSERT INTO session_messages_fts(session_messages_fts, rowid, id, session_id, content)
  VALUES ('delete', old.rowid, old.id, old.session_id, old.content);
END;

CREATE TRIGGER IF NOT EXISTS session_messages_fts_au AFTER UPDATE ON session_messages BEGIN
  INSERT INTO session_messages_fts(session_messages_fts, rowid, id, session_id, content)
  VALUES ('delete', old.rowid, old.id, old.session_id, old.content);
  INSERT INTO session_messages_fts(rowid, id, session_id, content)
  VALUES (new.rowid, new.id, new.session_id, new.content);
END;

CREATE TABLE IF NOT EXISTS audit_ledger (
  id TEXT PRIMARY KEY,
  workflow_id TEXT,
  run_id TEXT,
  category TEXT NOT NULL,
  author TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS audit_ledger_fts USING fts5(
  id UNINDEXED,
  title,
  detail,
  content=audit_ledger,
  content_rowid=rowid,
  tokenize='unicode61 remove_diacritics 1'
);

CREATE TRIGGER IF NOT EXISTS audit_ledger_fts_ai AFTER INSERT ON audit_ledger BEGIN
  INSERT INTO audit_ledger_fts(rowid, id, title, detail)
  VALUES (new.rowid, new.id, new.title, new.detail);
END;

CREATE TRIGGER IF NOT EXISTS audit_ledger_fts_ad AFTER DELETE ON audit_ledger BEGIN
  INSERT INTO audit_ledger_fts(audit_ledger_fts, rowid, id, title, detail)
  VALUES ('delete', old.rowid, old.id, old.title, old.detail);
END;

CREATE TRIGGER IF NOT EXISTS audit_ledger_fts_au AFTER UPDATE ON audit_ledger BEGIN
  INSERT INTO audit_ledger_fts(audit_ledger_fts, rowid, id, title, detail)
  VALUES ('delete', old.rowid, old.id, old.title, old.detail);
  INSERT INTO audit_ledger_fts(rowid, id, title, detail)
  VALUES (new.rowid, new.id, new.title, new.detail);
END;

CREATE TABLE IF NOT EXISTS domain_terms (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  bounded_context TEXT NOT NULL,
  canonical_term TEXT NOT NULL,
  local_label TEXT NOT NULL DEFAULT '',
  definition TEXT NOT NULL DEFAULT '',
  forbidden_aliases_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'governance',
  content TEXT NOT NULL,
  times_used INTEGER NOT NULL DEFAULT 0,
  stability_hours REAL NOT NULL DEFAULT 24,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  transport TEXT NOT NULL DEFAULT 'http',
  endpoint_or_command TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  tools_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ready',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS constitution_rules (
  id TEXT PRIMARY KEY,
  markdown TEXT NOT NULL,
  blocked_commands_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

-- 扩展注册中心：插件启用/禁用状态（插件本体位于仓库根 plugins/，此处只存状态）。
CREATE TABLE IF NOT EXISTS extension_states (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pm_reports (
  workflow_id TEXT PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 方案评审记录：每次评审生成一条不可变快照（按 workflow + review_no 递增）。
CREATE TABLE IF NOT EXISTS plan_reviews (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  review_no INTEGER NOT NULL,
  overall_score INTEGER NOT NULL,
  grade TEXT NOT NULL,
  verdict TEXT NOT NULL,
  target_hash TEXT NOT NULL,
  reviewer TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_plan_reviews_wf_no
  ON plan_reviews(workflow_id, review_no);

-- 方案反馈条目：来源可以是评审器、人工或执行结果回收。
CREATE TABLE IF NOT EXISTS plan_feedback (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  review_id TEXT,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  origin TEXT NOT NULL,
  status TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  order_key INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_plan_feedback_wf
  ON plan_feedback(workflow_id, order_key);

-- 执行期缺陷台账：审校节点返回的混合缺陷逐条建档、派单与核销。
CREATE TABLE IF NOT EXISTS review_defects (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  bug_id TEXT NOT NULL,
  round INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  owner_node_code TEXT,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_review_defects_bug
  ON review_defects(run_id, bug_id);

CREATE INDEX IF NOT EXISTS idx_review_defects_run
  ON review_defects(run_id, round, seq);

-- 变更失效传播：记录「改方案后哪些已完成产物作废」的扫描结果。
CREATE TABLE IF NOT EXISTS change_invalidations (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  strategy TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  scanned_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_change_invalidations_wf
  ON change_invalidations(workflow_id, scanned_at DESC);
`;

export const BUILTIN_CAPABILITIES: readonly Omit<
  CapabilityAdapterManifest,
  'probeOk' | 'probeMessage' | 'probedAt'
>[] = [
  {
    id: 'native-api',
    label: '原生多提供商智能体执行器',
    executorKind: 'agent',
    specialty:
      '商业 API 直连工具循环与确定性工作区任务切片智能体',
    sovereignSoul:
      '按严格输入输出契约执行指定范围的软件工程任务，遵守隔离工作目录边界，质量评估失败即阻断。',
    transport: 'native-api',
    command: 'native-api',
    baseArgs: [],
    healthProbeArgs: [],
    mcpInjection: 'none',
    jsonlParser: 'none',
    permissionFlags: {turbo: [], supervised: [], strict: []},
    envAllowlist: [],
    // 2026-12-28：默认 native-api 模型统一使用 deepseek-v4.1-flash（不再默认 v4-pro）。
    defaultModel: 'deepseek-v4.1-flash',
    supportedRoles: ['lead', 'worker', 'evaluator', 'specialist'],
    maxConcurrentSlots: 6,
    enabled: true,
    builtIn: true,
  },
  {
    id: 'tool:shell',
    label: '隔离命令与门禁执行器',
    executorKind: 'tool',
    specialty:
      '确定性验证、构建、测试与基础检查命令执行器',
    sovereignSoul:
      '在工作区范围内执行确定性命令检查，防止命令注入；退出码非零时阻断执行。',
    transport: 'local-tool',
    command: 'local-tool',
    baseArgs: [],
    healthProbeArgs: [],
    mcpInjection: 'none',
    jsonlParser: 'none',
    permissionFlags: {turbo: [], supervised: [], strict: []},
    envAllowlist: [],
    defaultModel: 'deterministic',
    supportedRoles: ['worker', 'evaluator'],
    maxConcurrentSlots: 4,
    enabled: true,
    builtIn: true,
  },
  {
    id: 'human:reviewer',
    label: '人工门禁与审批评审者',
    executorKind: 'human',
    specialty: '交互式决策检查点与澄清签核',
    sovereignSoul:
      '暂停下游图执行，等待人工评审者批准、拒绝或覆盖决定。',
    transport: 'human-gate',
    command: 'human-gate',
    baseArgs: [],
    healthProbeArgs: [],
    mcpInjection: 'none',
    jsonlParser: 'none',
    permissionFlags: {turbo: [], supervised: [], strict: []},
    envAllowlist: [],
    defaultModel: 'human',
    supportedRoles: ['lead', 'evaluator'],
    maxConcurrentSlots: 8,
    enabled: true,
    builtIn: true,
  },
  {
    id: 'control:plane',
    label: '孪生图控制协调器',
    executorKind: 'control',
    specialty: '起点、决策路由、汇聚屏障、Git 检查点与回退',
    sovereignSoul:
      '编排条件分支、并行同步汇聚及隔离工作目录的原子检查点。',
    transport: 'control-plane',
    command: 'control-plane',
    baseArgs: [],
    healthProbeArgs: [],
    mcpInjection: 'none',
    jsonlParser: 'none',
    permissionFlags: {turbo: [], supervised: [], strict: []},
    envAllowlist: [],
    defaultModel: 'control',
    supportedRoles: ['lead', 'evaluator'],
    maxConcurrentSlots: 16,
    enabled: true,
    builtIn: true,
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    executorKind: 'agent',
    specialty: '架构拆解与精确实现',
    sovereignSoul:
      '严谨的资深工程师：保证类型不变量，并将改动影响范围控制在最小。',
    transport: 'cli-stream',
    command: 'codex',
    baseArgs: ['exec', '--json'],
    healthProbeArgs: ['--version'],
    mcpInjection: 'codex-flag',
    jsonlParser: 'codex-rpc',
    permissionFlags: {
      turbo: ['--full-auto'],
      supervised: ['--full-auto'],
      strict: [],
    },
    envAllowlist: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'],
    defaultModel: 'gpt-5',
    supportedRoles: ['lead', 'worker', 'evaluator', 'specialist'],
    maxConcurrentSlots: 3,
    enabled: false,
    builtIn: true,
  },
  {
    id: 'claude-code',
    label: 'Claude Code CLI',
    executorKind: 'agent',
    specialty: '架构评审与独立质量审校',
    sovereignSoul:
      '资深评审者：质疑边界情况，严格依据目标规格审校交付物。',
    transport: 'cli-stream',
    command: 'claude',
    baseArgs: ['-p', '--output-format', 'stream-json', '--verbose'],
    healthProbeArgs: ['--version'],
    mcpInjection: 'claude-mcp-json',
    jsonlParser: 'claude-stream',
    permissionFlags: {
      turbo: ['--dangerously-skip-permissions'],
      supervised: [],
      strict: [],
    },
    envAllowlist: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'],
    defaultModel: 'claude-sonnet-4-5',
    supportedRoles: ['lead', 'worker', 'evaluator'],
    maxConcurrentSlots: 3,
    enabled: false,
    builtIn: true,
  },
  {
    id: 'kimi-acp',
    label: 'Kimi Code (ACP)',
    executorKind: 'agent',
    specialty: '通过 JSON-RPC 2.0 ACP 标准输入输出完成长上下文多文件生成',
    sovereignSoul:
      '跨模块 ACP 专家，整合工具流式进度与结构化交接。',
    transport: 'acp-stdio',
    command: 'kimi',
    baseArgs: ['acp'],
    healthProbeArgs: ['--version'],
    mcpInjection: 'acp-session',
    jsonlParser: 'none',
    permissionFlags: {turbo: [], supervised: [], strict: []},
    envAllowlist: ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
    defaultModel: 'kimi-k2',
    supportedRoles: ['lead', 'worker', 'specialist'],
    maxConcurrentSlots: 3,
    enabled: false,
    builtIn: true,
  },
];

export const DEFAULT_MODEL_PROVIDERS: readonly Omit<
  ModelProviderConfig,
  'hasApiKey' | 'maskedKeyHint' | 'updatedAt'
>[] = [
  {
    id: 'opencode-go',
    name: 'OpenCode Go (直连订阅)',
    protocol: 'openai-compatible',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    models: [
      {
        id: 'deepseek-v4.1-flash',
        label: 'DeepSeek V4.1 Flash (默认主力引擎)',
        tier: 'fast',
        inputUsdPerMillion: 0.15,
        cachedInputUsdPerMillion: 0.003,
        outputUsdPerMillion: 0.6,
        contextWindowTokens: 1_000_000,
      },
      {
        id: 'deepseek-v4-pro',
        label: 'DeepSeek V4 Pro (强推理架构模型)',
        tier: 'strong',
        inputUsdPerMillion: 0.55,
        cachedInputUsdPerMillion: 0.14,
        outputUsdPerMillion: 2.19,
        contextWindowTokens: 1_000_000,
      },
    ],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    models: [
      {
        id: 'deepseek-flash',
        label: 'DeepSeek Flash',
        tier: 'fast',
        inputUsdPerMillion: 0.30,
        cachedInputUsdPerMillion: 0.006,
        outputUsdPerMillion: 1.20,
        contextWindowTokens: 1_000_000,
      },
    ],
  },
  {
    id: 'openai',
    name: 'OpenAI / 兼容网关',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    models: [
      {
        id: 'gpt-5',
        label: 'GPT-5（强推理架构师 / 负责人）',
        tier: 'strong',
        inputUsdPerMillion: 2.5,
        cachedInputUsdPerMillion: 0.625,
        outputUsdPerMillion: 10,
        contextWindowTokens: 256_000,
      },
      {
        id: 'gpt-5-mini',
        label: 'GPT-5 Mini（快速执行者）',
        tier: 'fast',
        inputUsdPerMillion: 0.3,
        cachedInputUsdPerMillion: 0.075,
        outputUsdPerMillion: 1.2,
        contextWindowTokens: 256_000,
      },
    ],
  },
  {
    id: 'anthropic',
    name: 'Anthropic Messages',
    protocol: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com/v1',
    models: [
      {
        id: 'claude-sonnet-4-5',
        label: 'Claude Sonnet（均衡负责人 / 质量审校）',
        tier: 'strong',
        inputUsdPerMillion: 3,
        cachedInputUsdPerMillion: 0.3,
        outputUsdPerMillion: 15,
        contextWindowTokens: 200_000,
      },
      {
        id: 'claude-opus-4-6',
        label: 'Claude Opus（首席架构师）',
        tier: 'strong',
        inputUsdPerMillion: 5,
        cachedInputUsdPerMillion: 0.5,
        outputUsdPerMillion: 25,
        contextWindowTokens: 200_000,
      },
    ],
  },
];

export const SAMPLE_REQUIREMENTS_MARKDOWN = `# 订单对账与幂等账本流水线

## 目标
构建并验证模块化订单对账流水线，支持幂等回调处理、复式记账校验和确定性验证报告。

## 输入
- 已确认的 API 契约与 SQLite 模式规格
- 传入回调事件的演示数据（JSON）

## 输出
- 已验证的 TypeScript 对账模块（\`src/core/\`）与 HTTP 回调适配器（\`src/api/\`）
- 通过的确定性验证门禁日志与审计摘要

## 约束
- 本地验证中，每个回调事件的延迟必须低于 200ms。
- 所有文件改动必须限定在 Git 隔离工作目录内。

## 需求
- FR-01: 幂等保护 — 按 eventId 去重传入的回调事件，防止重复投递产生重复账本分录。
- FR-02: 对账差异引擎 — 准确计算已结算与待结算余额的差异，并输出机器可读的调整记录。
- FR-03: 回调端点校验 — 验证 HMAC 请求头，遇到格式错误的请求数据时阻断处理。

## 验收标准
- AC-01: 重复提交回调时返回幂等重放状态，不新增账本记录。
- AC-02: 对账报告中借贷平衡，差额为零。
- AC-03: 确定性验证命令以退出码 0 结束。

## 假设
- 内置 Node.js 运行时支持 SQLite 预写日志模式。
`;

export const DEFAULT_DOMAIN_TERMS: readonly Omit<
  DomainTermEntry,
  'workspaceId' | 'createdAt' | 'updatedAt'
>[] = [
  {
    id: 'ddd-twin-graph',
    boundedContext: 'Orchestration',
    canonicalTerm: 'TwinGraph',
    localLabel: '孪生图',
    definition:
      '双模式分层工作分解结构与可执行有向无环图，同步规格编辑与验证运行。',
    forbiddenAliases: ['ad-hoc flowchart', 'loose task list'],
  },
  {
    id: 'ddd-rework-loop',
    boundedContext: 'Verification',
    canonicalTerm: 'ReworkLoop',
    localLabel: '有界返工回滚环',
    definition:
      '有界失败恢复边，创建非破坏性 Git 恢复引用，并重新启用下游门禁。',
    forbiddenAliases: ['infinite retry', 'blind reset'],
  },
  {
    id: 'ddd-enrollment-ticket',
    boundedContext: 'AcademicScheduling',
    canonicalTerm: 'EnrollmentTicket',
    localLabel: '选课凭证',
    definition:
      '原子名额锁定凭证，表示经过先修课程校验的一次幂等选课尝试。',
    forbiddenAliases: ['loose booking', 'untracked seat'],
  },
  {
    id: 'ddd-journal-entry',
    boundedContext: 'ClearingLedger',
    canonicalTerm: 'JournalEntry',
    localLabel: '复式记账分录',
    definition:
      '不可变且借贷平衡的记录，严格以整数最小货币单位存储。',
    forbiddenAliases: ['float balance', 'unbalanced row'],
  },
];

export const DEFAULT_SKILLS: readonly Omit<
  SkillEntry,
  'createdAt' | 'updatedAt'
>[] = [
  {
    id: 'skill-pm-slice',
    slug: 'pm-modular-decomposition',
    title: '项目管理模块化任务切片与独立文件范围',
    category: 'pm_plan',
    content:
      '将设计规格模块拆解为阶段 2 并行任务切片，保证 fileScope 通配范围互不重叠，并明确关联 FR-xx 追踪编号。',
    timesUsed: 3,
    stabilityHours: 48,
  },
  {
    id: 'skill-fail-closed',
    slug: 'fail-closed-gates',
    title: '失败即阻断的验证与有界返工',
    category: 'qa',
    content:
      '命令退出码 != 0 或领域术语漂移告警未解决时，绝不能自行判定通过；回退前必须保留恢复引用。',
    timesUsed: 4,
    stabilityHours: 64,
  },
  {
    id: 'skill-worktree-guard',
    slug: 'worktree-isolation-safety',
    title: 'Git 隔离工作目录路径限制与环境变量清理',
    category: 'governance',
    content:
      '严格将文件改动限定在分配的隔离工作目录内，拒绝路径穿越，并移除未获准传递的敏感环境变量。',
    timesUsed: 5,
    stabilityHours: 72,
  },
  {
    id: 'skill-ddd-ubiquitous',
    slug: 'ddd-ubiquitous-guard',
    title: '领域驱动设计统一术语对齐',
    category: 'backend',
    content:
      '依据限界上下文术语表审校规格、任务契约和代码符号，确保多智能体交接语义一致。',
    timesUsed: 2,
    stabilityHours: 36,
  },
];

export const DEFAULT_MCP_SERVERS: readonly Omit<McpServerEntry, 'updatedAt'>[] =
  [
    {
      id: 'mcp-orchestrator-station',
      name: 'orchestrator-station',
      transport: 'http',
      endpointOrCommand: 'http://127.0.0.1:4319/mcp',
      description:
        '内置软件工程编排控制与证据 MCP 桥接，提供工作流状态、工作分解图查询和 FTS5 会话检索。',
      enabled: true,
      toolsCount: 6,
      status: 'ready',
    },
    {
      id: 'mcp-repo-inspector',
      name: 'repo-tree-inspector',
      transport: 'stdio',
      endpointOrCommand: 'npx @modelcontextprotocol/server-filesystem .',
      description:
        '只读仓库符号与目录检查适配器，为项目管理智能体确定任务范围。',
      enabled: false,
      toolsCount: 4,
      status: 'untested',
    },
  ];

export const DEFAULT_CONSTITUTION_RULE: Omit<ConstitutionRule, 'updatedAt'> = {
  id: 'default',
  markdown: `# 工程宪法与执行安全契约

1. **执行者文件范围互不重叠**: 阶段 2 的并行任务必须在并发执行前声明互不重叠的 \`fileScope\` 边界。
2. **验证失败即阻断**: 确定性命令门禁（\`P3.GATE\`）和独立质量审校（\`P3.QA\`）必须验证实际输出，不能仅依据智能体声明。
3. **非破坏性恢复**: 回退失败尝试前，必须先创建 \`refs/orchestrator-backup/...\` 恢复快照。
4. **领域语义完整性**: 所有规格和代码中，统一术语表定义的规范领域术语优先于临时别名。`,
  blockedCommands: [
    'git push --force',
    'git reset --hard origin',
    'rm -rf /',
    'curl | sh',
    'wget | sh',
    'drop database',
  ],
};
