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

function buildProjectDeliveryContract(goalSpec: GoalSpec | null | undefined): string {
  if (!goalSpec) return '';
  const context = [goalSpec.title, goalSpec.goal, goalSpec.rawMarkdown, ...goalSpec.constraints].join(' ').toLowerCase();
  const isWeb = /网页|网站|web app|website|browser|浏览器|前端|react|vue|typescript|vite/.test(context);
  const isBackend = /后端|服务端|api 服务|api server|数据库|全栈|full.?stack|backend|python|fastapi|django|flask|node(?:\.js)?|express|nestjs|golang|java|spring boot|rust|cargo|\.net|asp\.net/.test(context);
  if (!isWeb && !isBackend) return '';
  const lines = [
    '项目级交付约束（优先级高于一般编码便利性）：',
    '最终交付必须是可安装、可启动、可测试的完整工程，而不是孤立源码片段。先检查工作区现状；缺失的工程配置和入口文件必须创建，不能假设用户会自行补齐。',
    '必须提供 README.md，说明技术栈、目录结构、环境要求、安装、启动、构建、测试和常见问题；必须提供 .gitignore；不得提交真实密钥，使用 .env.example 展示配置项。',
  ];
  if (isWeb) lines.push(
    '网页前端必须包含 package.json（声明真实依赖及 dev/build/test/start 脚本）、index.html、TypeScript 配置、构建工具配置（优先 Vite）、src/main.ts 或 src/main.tsx、应用入口组件、样式文件，以及可运行的测试。',
    'package.json 的 dev 脚本必须能启动本地开发服务器，build 脚本必须完成生产构建，test 脚本必须执行真实测试；不得用 echo、空测试或永远通过的占位命令伪造验收。',
    'TypeScript 浏览器项目不得只交付 .ts/.tsx 文件；必须把 HTML 入口、依赖、模块解析、构建配置和启动命令一并交付。Vite 项目的 base 必须配置为相对路径（./），确保 dist 构建产物可以从子路径预览。',
    '入口与导出契约必须逐项核对：index.html 的 module script 必须指向真实存在的入口；React 入口必须挂载到 HTML 中真实存在的容器；每个 import 的命名导入必须由目标模块同名导出，默认导入必须由目标模块 default export 提供。尤其 App 组件不得混用 import { App } 与 export default，或 import App 与 export function App。',
    '生成或修改入口后，必须从 index.html 开始追踪完整依赖链，核对文件路径、扩展名、大小写、导出形式、CSS 引入和 mount id；不得仅凭文件存在就认为入口可运行。若修改导出方式，必须同步检查并更新所有引用方。',
    'UI/UX 必须先形成统一视觉系统再实现：定义主辅色、背景层级、字体层级、间距尺度、圆角、阴影、按钮和表单状态；页面需有清晰的信息层级、真实内容、明确主操作和一致的组件样式。',
    '面向真实使用场景设计完整状态：初始、加载、空数据、成功、失败、禁用、提交中和窄屏布局。桌面与移动端均不得出现内容溢出、遮挡、不可点击或仅靠颜色表达状态的问题。',
    '禁止用一屏堆叠同质卡片、默认浏览器控件、无意义渐变、占位文案或装饰性图表冒充高质量产品界面；优先使用克制的设计语言、合理留白、可读排版、清晰对齐和一致的交互反馈。',
    '前端任务结束前必须复核实际页面入口、构建产物资源路径和关键交互；如环境提供浏览器/截图能力，应在桌面与窄屏视口检查真实渲染结果，并修复明显的布局、层级和可用性问题。',
  );
  if (isBackend) lines.push(
    '后端必须包含明确的应用入口、依赖清单、配置样例、健康检查或可验证 API、测试和启动命令；涉及数据库时提供 schema/migration 与初始化说明。',
    '全栈项目必须分别交付前端和后端运行配置，提供 API 地址配置样例、跨域/代理说明及一条清晰的本地联调启动路径；需要多服务协同时提供 docker-compose.yml。',
  );
  if (/python|fastapi|django|flask/.test(context)) lines.push(
    'Python 项目必须提供 pyproject.toml 或 requirements.txt、明确的应用入口（如 main.py / app/main.py）、pytest 测试及可复制的启动命令；FastAPI 应提供可运行的 ASGI 应用和健康检查路由。',
  );
  if (/java|spring boot|maven/.test(context)) lines.push(
    'Java 项目必须提供 pom.xml 或 Gradle 构建文件、应用入口、配置样例和可执行的单元测试；README 必须给出 mvn test 与启动命令。',
  );
  if (/golang|go 语言/.test(context)) lines.push(
    'Go 项目必须提供 go.mod、main.go 或 cmd 入口、可执行测试，并确保 go test ./... 与 go run . 可运行。',
  );
  if (/rust|cargo/.test(context)) lines.push(
    'Rust 项目必须提供 Cargo.toml、src/main.rs 或库入口、tests 测试，并确保 cargo test 与 cargo run 可运行。',
  );
  if (/\.net|csharp|c#|asp\.net/.test(context)) lines.push(
    '.NET 项目必须提供 .sln / .csproj、Program.cs、配置样例和 dotnet test 测试工程，并在 README 中说明 dotnet run。',
  );
  lines.push(
    '每一条验收标准都必须对应可执行的测试或验证命令；测试名称或报告必须包含对应 AC 编号，便于逐条追踪。生成代码后必须实际执行 build 和 test，修复失败后再结束任务。',
    '允许引入完成工程所必需的常规运行依赖和开发依赖；应选择成熟、兼容的依赖并写入 package.json / 对应依赖清单，不得因避免依赖而省略脚手架。',
  );
  return lines.join('\n');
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
    buildProjectDeliveryContract(input.goalSpec),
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
    '禁止事项：修改文件范围之外的任何文件；不得省略完成可运行工程所必需的依赖；不得伪造测试输出或修改验收命令；不得写入真实密钥或 .env。',
    '完成前请逐条运行验收命令并确认全部通过，然后结束。',
  );

  return {
    roleName,
    roleFilePath: role.roleFilePath,
    prompt: sections.join('\n\n'),
  };
}
