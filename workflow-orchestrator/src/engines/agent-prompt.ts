import {existsSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import type {GoalSpec, GraphNode} from '../shared/types.ts';
import {OrchestratorError} from '../shared/errors.ts';

const ROLE_NAMES = new Set([
  'requirements',
  'designer',
  'scaffold',
  'backend',
  'persistence',
  'frontend',
  'tester',
  'integrator',
  'reviewer',
  'rework',
]);

export interface AgentPromptBuildInput {
  node: GraphNode;
  goalSpec?: GoalSpec | null;
  upstreamLines: string[];
  worktreePath: string;
  rolesDir?: string;
  roleName?: string;
  previousFailureReason?: string;
  attemptIndex?: number;
}

export interface BuiltAgentPrompt {
  roleName: string;
  roleFilePath: string;
  prompt: string;
}

export function resolveAgentRolesDir(overrideDir?: string): string {
  if (overrideDir) {
    return resolve(overrideDir);
  }
  const configuredDir = process.env['ORCH_AGENT_ROLES_DIR'];
  if (configuredDir) {
    return resolve(configuredDir);
  }

  const defaultDir = resolve(process.cwd(), '.claude/agents');
  if (existsSync(defaultDir)) {
    return defaultDir;
  }
  if (process.cwd().split(/[\\/]/).at(-1) === 'workflow-orchestrator') {
    const repositoryDir = resolve(process.cwd(), '..', '.claude/agents');
    if (existsSync(repositoryDir)) {
      return repositoryDir;
    }
  }
  return defaultDir;
}

type RoleResolutionNode =
  Pick<
    GraphNode,
    | 'code'
    | 'title'
    | 'description'
    | 'kind'
    | 'assignedRole'
    | 'outputContract'
    | 'fileScope'
  > & {role?: string; assignedRole?: string};

export function resolveOrchestrationRole(node: RoleResolutionNode): string {
  const suppliedRole = node.role?.trim().toLowerCase();
  if (suppliedRole && ROLE_NAMES.has(suppliedRole)) {
    return suppliedRole;
  }
  const assignedRole = node.assignedRole?.trim().toLowerCase();
  if (assignedRole && ROLE_NAMES.has(assignedRole)) {
    return assignedRole;
  }

  const text = [
    node.code,
    node.title,
    node.description,
    node.kind,
    node.outputContract,
    ...node.fileScope,
  ].join(' ').toLowerCase();
  const rules: Array<[RegExp, string]> = [
    [/需求|requirement|prd/, 'requirements'],
    [/设计|架构|design|architecture/, 'designer'],
    [/脚手架|初始化|scaffold|bootstrap/, 'scaffold'],
    [/持久化|数据库|存储|persistence|database|storage/, 'persistence'],
    [/前端|界面|页面|frontend|ui|renderer/, 'frontend'],
    [/测试|验收|qa|test|verify/, 'tester'],
    [/集成|联调|integrat/, 'integrator'],
    [/评审|审查|review/, 'reviewer'],
    [/返工|整改|rework|修复|fix/, 'rework'],
  ];
  for (const [pattern, roleName] of rules) {
    if (pattern.test(text)) {
      return roleName;
    }
  }
  return 'backend';
}

export function loadRoleDefinition(
  roleName: string,
  rolesDir?: string,
): {roleName: string; roleFilePath: string; content: string} {
  const directory = resolveAgentRolesDir(rolesDir);
  const roleFilePath = resolve(directory, `orchestration-${roleName}.md`);
  try {
    return {
      roleName,
      roleFilePath,
      content: readFileSync(roleFilePath, 'utf8'),
    };
  } catch {
    throw new OrchestratorError(
      'VALIDATION_ERROR',
      `缺少智能体角色定义文件 orchestration-${roleName}.md，角色目录为 ${directory}。请检查 ORCH_AGENT_ROLES_DIR 配置。`,
    );
  }
}

function formatRequirements(
  goalSpec: GoalSpec | null | undefined,
  requirementRefs: readonly string[],
): string {
  if (!goalSpec) {
    return '无';
  }
  const matches = goalSpec.requirements.filter(requirement =>
    requirementRefs.includes(requirement.code) ||
    requirementRefs.includes(requirement.id),
  );
  const requirements = matches.length > 0 ? matches : goalSpec.requirements;
  return requirements.length > 0
    ? requirements
        .map(item => `${item.code}：${item.title} - ${item.description}`)
        .join('\n')
    : '无';
}

function formatAcceptanceCriteria(
  goalSpec: GoalSpec | null | undefined,
  requirementRefs: readonly string[],
): string {
  if (!goalSpec) {
    return '无';
  }
  const criteria = goalSpec.acceptanceCriteria
    .filter(item =>
      !item.requirementId ||
      requirementRefs.length === 0 ||
      requirementRefs.includes(item.requirementId) ||
      goalSpec.requirements.some(
        requirement =>
          requirementRefs.includes(requirement.code) &&
          requirement.id === item.requirementId,
      ),
    )
    .map(item => `${item.code}：${item.label}${item.verifyCommand ? `（${item.verifyCommand}）` : ''}`);
  const constraints = goalSpec.constraints.map(item => `约束：${item}`);
  return [...criteria, ...constraints].join('\n') || '无';
}

export function buildAgentTaskPrompt(
  input: AgentPromptBuildInput,
): BuiltAgentPrompt {
  const {node} = input;
  const roleName = input.roleName
    ? input.roleName
    : resolveOrchestrationRole(node);
  const role = loadRoleDefinition(roleName, input.rolesDir);
  const absoluteWorktreePath = resolve(input.worktreePath);
  const fileScope = node.fileScope.length > 0 ? node.fileScope.join('、') : '未指定';
  const description = node.description.trim() || node.outputContract;
  const sections = [
    `你是 ${roleName} 智能体。你的角色定义（必须遵守）：\n\n${role.content}`,
    `任务：${node.code} ${node.title}`,
    `目标：${description}`,
    `工作目录：${absoluteWorktreePath}。你只能在该目录内读写文件，不得访问目录外任何路径。`,
    `输入契约：${node.inputContract}`,
    `输出契约：${node.outputContract}（文件范围：${fileScope}）`,
    `已批准需求：${formatRequirements(input.goalSpec, node.requirementRefs)}`,
    `验收标准：${formatAcceptanceCriteria(input.goalSpec, node.requirementRefs)}`,
    `验收命令：${node.gateCommand ?? '无'} —— 该命令由编排器在你结束后于沙箱运行，你必须保证它全部通过。`,
    `上游已完成输出：${input.upstreamLines.length > 0 ? input.upstreamLines.join('\n') : '无'}`,
  ];

  if (input.previousFailureReason?.trim()) {
    const previousAttempt = Math.max(0, (input.attemptIndex ?? 1) - 1);
    sections.push(
      `上次失败原因（第 ${previousAttempt} 轮，请先修复以下问题再完成任务）：\n${input.previousFailureReason}`,
    );
  }

  sections.push(
    '禁止事项：修改文件范围之外的任何文件；引入 npm 依赖（除非当次需求明确要求）；伪造测试输出或修改验收命令；写入密钥或 .env。',
    '完成前请逐条运行验收命令并确认全部通过，然后结束。',
  );

  return {
    roleName,
    roleFilePath: role.roleFilePath,
    prompt: sections.join('\n\n'),
  };
}
