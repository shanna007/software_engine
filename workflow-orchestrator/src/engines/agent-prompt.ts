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

/**
 * Recover the exact gate failure attached to a repair owner after a restore.
 * Keep ordinary node summaries out of retry context; only explicit repair
 * envelopes (and legacy PROJECT_INTEGRITY reports) are treated as diagnostics.
 */
export function collectPreviousFailureReason(
  priorAttemptFailure?: string | null,
  nodeOutputSummary?: string | null,
): string {
  const summary = nodeOutputSummary?.trim() ?? '';
  const isRepairContext = /^\[REPAIR_CONTEXT source=(?:P2\.INT|P3\.GATE)\]/m.test(summary) ||
    summary.includes('[PROJECT_INTEGRITY]');
  return [priorAttemptFailure?.trim(), isRepairContext ? summary : '']
    .filter(Boolean)
    .join('\n\n');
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
  const blueprint = goalSpec.engineeringBlueprint;
  if (blueprint) {
    const files = blueprint.files.map(file =>
      `- ${file.path} [${file.required ? 'required' : 'optional'}; owner=${file.ownerModuleId}; action=${file.action}]: ${file.purpose}`).join('\n');
    return [
      '产品工程蓝图（唯一权威工程契约；优先级高于 Agent 默认模板和个人偏好）：',
      `产品类型：${blueprint.productType}；复杂度：${blueprint.complexity}；判断依据：${blueprint.rationale}`,
      `技术架构：${JSON.stringify(blueprint.architecture)}`,
      '目标文件清单（不得自行增加/删除/改名文件；需要变更必须先更新已确认蓝图）：',
      files,
      '跨模块接口契约（唯一权威定义；不得自行重命名、改参数、改返回值或创建平行接口）：',
      JSON.stringify(blueprint.interfaces ?? [], null, 2),
      '全局命名规范（所有模块必须一致）：',
      JSON.stringify(blueprint.namingConventions ?? {fileNaming:'kebab-case',functionNaming:'camelCase',typeNaming:'PascalCase',componentNaming:'PascalCase',cssClassNaming:'kebab-case',cssTokenNaming:'--kebab-case',apiPathNaming:'/api + kebab-case',jsonFieldNaming:'camelCase'}, null, 2),
      'UI/UX 设计系统：',
      `视觉方向：${blueprint.designSystem.visualDirection}`,
      `颜色 Token：${blueprint.designSystem.colorTokens.join('；')}`,
      `字体：${blueprint.designSystem.typography.join('；')}`,
      `间距：${blueprint.designSystem.spacing.join('；')}`,
      `布局：${blueprint.designSystem.layout}`,
      `组件：${blueprint.designSystem.components.join('；')}`,
      `交互状态：${blueprint.designSystem.interactionStates.join('；')}`,
      `响应式：${blueprint.designSystem.responsiveRules.join('；')}`,
      `可访问性：${blueprint.designSystem.accessibility.join('；')}`,
      `必须遵守：${blueprint.rules.must.join('；')}`,
      `禁止事项：${blueprint.rules.mustNot.join('；')}`,
      '不得擅自更换框架、包管理器、构建工具、数据存储、公共接口、视觉 Token 或文件所有权。简单静态网页不需要 package.json/React/Vite/TypeScript，除非蓝图明确指定。',
      '只有 fullstack_app 且蓝图明确声明 HTTP 接口时才实现本项目后端 API；static_web、lightweight_app、complex_web 可以完全没有后端。前端模块之间的 function/file/event 接口属于模块契约，不等于 HTTP API。',
      'HTTP API 约束：只有蓝图中 kind=http 的接口才生成服务端路由；每个接口必须明确 method、path、request schema、response schema、错误响应、鉴权要求和副作用。路径统一 /api/<resource>（kebab-case 复数资源名），JSON 字段统一 camelCase，错误统一 {code,message,details?}；不得将前端函数调用、LocalStorage 读写或模块间事件伪装成 HTTP API。非 HTTP 接口必须写明导出符号、源文件、参数/输入、返回/输出、失败语义和副作用。',
      '只修改当前任务 fileScope 中由你负责的文件；跨模块调用严格遵循已确认接口。若蓝图与已批准需求冲突，停止并报告，不得自行猜测。',
      `统一命令：start=${blueprint.architecture.startCommand || '不适用'}；build=${blueprint.architecture.buildCommand || '不适用'}；test=${blueprint.architecture.testCommand || '按 AC 指定验证'}`,
    ].join('\n');
  }
  const context = [goalSpec.title, goalSpec.goal, goalSpec.rawMarkdown, ...goalSpec.constraints].join(' ').toLowerCase();
  const isWeb = /网页|网站|web app|website|browser|浏览器|前端|react|vue|typescript|vite/.test(context);
  const isBackend = /后端|服务端|api 服务|api server|数据库|全栈|full.?stack|backend|python|fastapi|django|flask|node(?:\.js)?|express|nestjs|golang|java|spring boot|rust|cargo|\.net|asp\.net/.test(context);
  if (!isWeb && !isBackend) return '';
  const lines = [
    '项目级交付约束（优先级高于一般编码便利性）：',
    '最终交付必须是可运行、可验证的完整产品，而不是孤立源码片段。先检查工作区现状，再按已确认产品类型选择最小必要工程结构；不得把所有网页默认升级为 Node/React/Vite 工程。',
    '必须提供 README.md，说明产品类型、实际技术栈、目录结构、运行/预览和验证方法；只有存在依赖管理或环境变量时才要求安装说明、.gitignore 与 .env.example。不得为纯静态网页虚构安装、构建或后端配置。',
    '提交前必须核对所有源码 import、CSS import、tsconfig compilerOptions.types、测试 setupFiles/setupFilesAfterEnv 与 package.json：每个外部包都必须声明在正确的 dependencies/devDependencies/peerDependencies 中；测试专用包（例如 @testing-library/jest-dom）应声明为 devDependency。package.json、现有锁文件（package-lock.json / pnpm-lock.yaml / yarn.lock）必须使用同一包管理器并保持一致；不得只补 import 或 tsconfig types 而遗漏依赖清单，也不得直接安装 latest。',
    '测试运行器、测试代码和 package.json scripts.test 必须使用同一套技术：若测试文件导入 node:test，test script 必须使用 node --test；若 test script 使用 vitest，测试必须从 vitest 导入 test/expect，不得混用 node:test 与 Vitest。AC verifyCommand 必须是项目真实可执行的命令，并使用当前测试运行器支持的筛选参数；不得用 Vitest 的 -t 参数调用 Node 原生测试，或反向混用。至少先运行完整 test script，再逐条运行 AC 命令，保存真实退出码与输出，只有退出码为 0 且目标断言确实被执行时才标记 passed。',
    '每条 AC 必须对应至少一个真实测试用例，测试名称/标题中必须包含 AC 编号（例如 AC-01），不能只在代码注释中写 AC 编号；verifyCommand 的筛选表达式必须能匹配该测试名称。执行结果必须证明至少一个目标测试被发现并执行；零测试、零匹配或仅输出“成功”但没有目标断言的命令不得作为 AC 通过证据。',
    '每个本地 CSS/SCSS/Sass 导入都必须对应真实存在的文件（例如 src/main.tsx 中的 import \'./index.css\' 必须有 src/index.css）；缺失时创建有实际基础样式和设计 Token 的文件，若确实不需要该样式则删除对应 import。禁止留下悬空样式引用。',
    '修复 PROJECT_INTEGRITY 时必须逐条处理报告中的所有诊断，不得只修复第一条；跨文件问题要同时更新每个责任文件、依赖清单和锁文件，随后重新执行完整性检查、build 与 test。',
    '网页交付必须验证真实交互而不只是静态渲染：至少覆盖主操作按钮、输入事件、状态变化、定时器启动/停止和页面初始化；交互型页面必须有 DOM/浏览器集成测试，真实触发 click/input 并断言页面状态变化，不能只测试脱离页面的业务状态机。若产品使用 type="module" 或模块 import，不得在 README 中声称双击 file:// 即可运行，必须提供 HTTP 静态服务器启动方式；若需求要求双击打开，则交付经典脚本或自包含 bundle，确保无需模块服务器也能执行。',
    '浏览器原生 static_web/lightweight_app 若 buildTool=none，HTML 只能加载浏览器可执行的 .js/.mjs 脚本；严禁把 .ts/.tsx 直接写入 script src，也不得把 interface/type/as 等 TypeScript 语法写进浏览器原生 JS。若确需 TypeScript，必须先在确认蓝图中配置真实构建工具和编译入口，不能靠 README 要求浏览器自行编译。',
    '网页入口不得只交付空的 #app/#root 容器：必须提供真实的页面结构或由入口脚本明确创建并挂载全部必要控件。入口、UI 选择器、按钮 ID、输入 ID、模块导入导出和状态枚举必须逐一与实现文件核对；所有具名 import 都必须在提供方真实导出，禁止从一个模块导入其不存在的 reducer/API。',
    '状态机只能有一个权威实现与一套状态枚举；UI、adapter、timer 和测试必须导入同一状态常量与公开方法，不得分别维护 WAITING/AWAITING_NEXT/AWAITING_NEXT_ROUND 等同义状态，也不得通过 void 未定义标识符或死代码掩盖未实现分支。',
    '模块集成必须以接口契约为准：消费者只能调用 provider 在契约 sourceFile 中真实实现的函数或对象方法；不得在 index.ts/index.js、UI adapter 或 integrator 中重新定义同名引擎、reducer、状态机或 fallback API。对象工厂返回的公开方法（例如 startRest）必须在 provider 中有真实方法体，不能仅凭 typeof 检查或空函数占位。若需要新增/修改接口，先更新已确认蓝图并同步全部消费者。',
    'DOM 也是模块接口：页面骨架和运行时入口必须共享同一份精确、大小写敏感的 ID 清单；HTML id 必须唯一，getElementById/querySelector 引用必须对应页面已声明或由入口明确创建的节点。禁止一侧使用 focusMinutes、另一侧使用 focus-minutes 等近似命名；bootstrap 找不到必需控件时必须输出可见错误，不得静默 return。',
    'AC 测试追踪必须落到真实测试文件：每条带 verifyCommand 的 AC 都要在 test()/it() 测试标题中包含完整 AC 编号；npm test 命令必须对应 package.json scripts.test。静态预检只确认测试追踪存在，最终 passed 仍必须由测试运行器实际发现并执行目标用例、断言成功及退出码 0 的证据产生；零测试、空测试、跳过测试、命令失败均不得认证通过。',
    '完成编码后必须执行真实入口链验证：从 index.html 的 script src 出发逐级核对所有模块，执行项目指定 build/typecheck；浏览器原生 JS 至少执行 node --check，且启动 HTTP 静态服务器验证页面加载。若环境支持浏览器自动化，必须点击主操作并观察页面状态变化；若不支持，UI AC 标记 unverified，不得仅凭静态检查宣称通过。'
  ];
  if (isWeb && goalSpec.engineeringBlueprint) lines.push(
    '网页工程必须服从已确认蓝图中的产品类型与架构：static_web 使用 index.html + CSS + 原生 JS，默认无 package.json、无构建工具、无 React/Vue/TypeScript、无后端 API；lightweight_app 仅在依赖/组件复杂度确有需要时采用前端工程，默认优先浏览器本地存储；complex_web 使用 React/Vue 等完整前端工程，但后端仍默认为 none，除非需求明确需要远程服务；fullstack_app 才按需求采用前后端与数据库。不得仅因产品是网页就推导出 HTTP API。',
    '验证命令必须与架构一致：无构建工具的静态网页使用浏览器打开/静态服务器预览及真实浏览器或脚本验收，不得强制 npm run dev/build/test；有 package.json 的工程才按其实际 scripts 执行启动、构建和测试。不得用 echo、空测试或永远通过的占位命令伪造验收。',
    '采用 TypeScript/Vite 时，必须把 HTML 入口、唯一真实挂载入口、依赖、模块解析、构建配置和启动命令一并交付；Vite 项目的 base 应按部署目标配置，只有需要子路径/静态预览兼容时才使用相对路径（./）。',
  );
  if (isWeb && !goalSpec.engineeringBlueprint) lines.push(
    '当前没有结构化工程蓝图：先检查已有文件、入口和依赖，再选择满足需求的最小架构；在实现前明确记录产品类型、框架、构建工具、是否需要后端/API、目标文件入口和验证命令，不得按通用模板批量创建 main.tsx、App.tsx、App.css、index.css 或 shared/types。',
    '简单静态网页优先 HTML/CSS/原生 JS；轻量交互应用优先浏览器原生技术与 LocalStorage/IndexedDB；复杂前端才引入 React/Vue 和构建工具；只有明确需要服务端能力时才采用全栈架构并定义 HTTP API。',
    '只有项目实际使用 package.json 时才要求包管理器、锁文件和依赖清单；只有采用 TypeScript/React/Vue 时才要求对应配置与真实入口挂载。纯 HTML/CSS/JS 应验证 HTML 引用的脚本/样式路径和浏览器交互，不得强制 npm run dev/build/test。',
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
    '每一条验收标准都必须对应可执行的测试或验证方法；测试名称或报告必须包含对应 AC 编号，便于逐条追踪。只有架构定义了 build/test 命令时才执行这些命令；未执行的验证必须标记为未验证，不得声称通过。',
    '仅允许引入当前蓝图明确需要的依赖。纯静态网页不得为了统一模板而创建 package.json 或安装框架；选择依赖前检查现有 manifest、锁文件和版本兼容性。',
  );
  return lines.join('\n');
}
function buildIntegrityReworkContract(previousFailureReason?: string): string {
  const raw = previousFailureReason ?? '';
  const hasProjectIntegrity = raw.includes('[PROJECT_INTEGRITY]');
  const hasTypeScriptErrors = /\berror TS\d{4,5}\s*:/i.test(raw);
  if (!hasProjectIntegrity && !hasTypeScriptErrors) return '';
  const diagnostics: Array<{category?: string; path?: string; relatedPath?: string; candidatePaths?: string[]; message?: string}> = [];
  for (const line of raw.split(/\r?\n/)) {
    const marker = line.match(/\[PROJECT_INTEGRITY\]\s+(\{.*\})/);
    if (!marker) continue;
    try { diagnostics.push(JSON.parse(marker[1]!) as typeof diagnostics[number]); } catch { /* keep other diagnostics */ }
  }
  const missingDependencies = diagnostics.filter(item => item.category === 'dependency_missing');
  const missingEntries = diagnostics.filter(item => item.category === 'entry_missing');
  const missingStyles = diagnostics.filter(item => item.category === 'style_missing');
  const missingImports = diagnostics.filter(item => item.category === 'import_missing');
  const missingManifests = diagnostics.filter(item => item.category === 'manifest_missing' || item.category === 'manifest_invalid');
  const invalidConfigs = diagnostics.filter(item => item.category === 'config_invalid');
  const architectureConflicts = diagnostics.filter(item => item.category === 'architecture_conflict');
  const lines = [
    '本轮是上一次项目整合/构建门禁失败后的定向返工。必须逐条处理失败报告中的全部诊断，并在结束前重新运行原失败命令、完整性检查、构建和测试；不能只回复分析或只修第一条。',
    `本轮共收到 ${diagnostics.length} 条结构诊断。以下清单是本轮必须全部关闭的事项（不能按顺序只处理第一条）：`,
    ...diagnostics.map((item, index) => `${index + 1}. [${item.category ?? 'unknown'}] ${item.path ?? '(no path)'}${item.relatedPath ? ` -> ${item.relatedPath}` : ''}: ${item.message ?? '请检查诊断原文'}${item.candidatePaths?.length ? `；候选入口：${item.candidatePaths.join(', ')}` : ''}`),
    '严格按实际工程架构修复，不得通过新增重复入口、删除必要测试、使用 @ts-ignore/any 掩盖类型错误或关闭 TypeScript 检查来消除诊断。',
    '一次性完成本轮所有相互关联的修复：修改完后重新扫描全部诊断；若某条诊断仍存在，必须继续修复，不能以“已处理其他文件”作为完成理由。',
  ];
  if (hasTypeScriptErrors) lines.push(
    'TypeScript 编译错误返工：逐条读取 TSxxxx 错误及其文件/行列号；对 TS2305/TS2459 等导出错误，同时检查导入方和导出方的真实源码、公共类型定义与函数签名，统一为一份 API 契约。不得只在调用方改名、伪造空导出、复制第二套类型或用 any 强行通过。对 TS2307，确认模块路径、大小写、扩展名、实际文件和 tsconfig paths；若错误来自测试文件，还必须检查测试与源码使用的是同一公共 API。修复后再次执行原始 build/test 命令，并确认全部相关调用点通过类型检查。',
  );
  if (missingDependencies.length > 0) lines.push(
    '依赖修复（严格遵守文件所有权）：先读取 package.json、锁文件、包管理器配置和完整 ERESOLVE/peer dependency 输出，确认冲突双方、要求范围、当前版本及其所属框架。禁止猜版本、安装 latest、使用 --force/--legacy-peer-deps 掩盖冲突或无依据升级主版本。测试专用包放入 devDependencies；package.json 与锁文件必须由蓝图/任务 fileScope 中明确拥有它们的唯一任务修改。若 package.json 或锁文件不属于当前任务 fileScope，禁止越权修改；输出结构化阻塞说明（缺少的包、建议版本依据、需要修改的文件及其责任模块），让编排器路由给对应所有者。不得要求多个 Agent 同时修改依赖清单。修改后使用原包管理器生成锁文件并验证干净安装。',
  );
  if (missingEntries.length > 0) lines.push(
    '入口修复：逐条检查 index.html 的 module script、现存候选入口（如诊断给出的 candidatePaths）、src/index.ts/src/main.tsx、应用组件、createRoot/hydrateRoot 挂载代码和 Vite/其他构建配置。若现存文件已是唯一真实挂载入口，只修正 HTML 引用；若现存文件只是 barrel/export、并未挂载应用，则在既定架构和 fileScope 内补齐真正入口并确保只存在一条启动链。不得仅因文件名常见就盲目改引用，也不得创建重复 main/index 入口。',
  );
  if (missingManifests.length > 0) lines.push(
    '工程清单修复：检查已确认蓝图的 productType、buildTool、packageManager 和命令。只有蓝图要求包管理/构建时才创建或修复 package.json；必须保留现有依赖、scripts、版本约束及锁文件对应的包管理器，不能用最小空 manifest 覆盖已有工程，也不能为静态无构建项目强行引入 Node 工程。',
  );
  if (missingStyles.length > 0) lines.push(
    '样式修复：逐条检查诊断中的 HTML/CSS 导入方与目标路径。优先复用项目现有的真实样式文件并修正引用；若确实缺少样式文件，则创建符合现有设计 Token、组件样式和页面布局的实际样式内容，不得创建空白占位文件或删除样式导入来规避检查。HTML 的 href 与源码 import 必须分别按其解析基准核对。',
  );
  if (missingImports.length > 0) lines.push(
    '本地模块修复：逐条核对导入方相对路径、大小写、扩展名、目录 index 和真实文件；优先修正错误引用或恢复唯一模块，不得通过重复创建同名文件、空模块或伪造导出绕过检查。',
  );
  if (invalidConfigs.length > 0) lines.push(
    '配置修复：检查 JSON/JSONC 语法、tsconfig extends 继承链、compilerOptions.types/typeRoots、测试配置和构建配置；保留既定框架语义，修复真实缺项，不得删除必要配置以压制诊断。',
  );
  if (architectureConflicts.length > 0) lines.push(
    '架构冲突修复：对照已确认蓝图检查入口挂载、框架依赖、HTML 容器和构建工具。必须修复冲突根因，不得同时保留两套启动入口或混用不同框架模板。',
  );
  lines.push(
    '跨模块修复协议（消除并行 Agent 的文件竞争）：先将每条诊断映射到真实文件及唯一 ownerModuleId，再按 owner 分组；当前 Agent 只修复自己 fileScope 覆盖的文件。需要其他模块修改时，禁止直接改写对方文件，必须在结果中列出 blocker、目标文件、目标 owner、所需接口/变更和复验方式，交由编排器定向派发。不得把同一 package.json、锁文件、公共类型或入口文件分配给多个 Agent。',
    '修复顺序：①读取当前分支真实目录与 manifest；②逐条定位诊断根因；③先修复本任务拥有的文件；④检查导入/导出双方和公共接口；⑤重新运行结构预检并确认本任务负责的诊断消失；⑥运行蓝图声明的 build/test 命令。环境安装失败、网络错误、权限错误必须作为环境阻塞报告，不得伪装成源码修复。',
    '交付报告必须包含：修改文件清单、每个文件的修改目的、涉及的公共接口及其调用方、未解决诊断及责任 owner、实际执行的命令和退出码。没有实际执行的命令必须标记“未执行”，不得声称通过。',
  );
  return lines.join('\n');
}

export function buildAgentTaskPrompt(
  input: AgentPromptBuildInput,
): BuiltAgentPrompt {
  const {node} = input;
  const inferredRole = resolveOrchestrationRole(node);
  const blueprint = input.goalSpec?.engineeringBlueprint;
  const browserOnlyProduct = Boolean(blueprint &&
    ['static_web', 'lightweight_app', 'complex_web'].includes(blueprint.productType) &&
    blueprint.architecture.backendFramework === 'none');
  // A browser-only product may contain domain/state/storage modules, but those
  // are still client-side code, not server or persistence-agent work.
  const roleName = input.roleName?.trim() ? input.roleName : (
    browserOnlyProduct && ['backend', 'persistence'].includes(inferredRole)
      ? 'frontend'
      : inferredRole
  );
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
    input.goalSpec?.engineeringBlueprint ? `共享工程蓝图 JSON（所有 Agent 必须遵循）：\n${JSON.stringify(input.goalSpec.engineeringBlueprint, null, 2)}` : '',
    buildProjectDeliveryContract(input.goalSpec),
    buildIntegrityReworkContract(input.previousFailureReason),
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
    '任务执行协议：开始修改前先读取相关源码、配置、调用方和上游交付；先确认本任务负责的文件与接口，不要凭文件名猜测模块职责。编码前检查所有上游公共契约，编码后检查所有调用点。若接口缺失或契约冲突，先报告并提出最小兼容方案，不得自行创建第二套接口。',
    '文件所有权是硬约束：只能修改 fileScope 覆盖且由当前任务负责的文件。需要修改其他模块文件时停止该部分操作并报告 owner，不得为了让本任务通过而越权修改。',
    '禁止事项：不得省略完成可运行工程所必需的依赖；不得伪造测试输出、修改验收命令、删除必要测试、使用 any/@ts-ignore 压制错误或写入真实密钥/.env。',
    '完成前逐条运行当前任务可执行的验证命令；明确区分“已执行通过”“已执行失败”“未执行”。最终输出修改文件、接口影响、验证命令/退出码及剩余阻塞项。',
  );

  return {
    roleName,
    roleFilePath: role.roleFilePath,
    prompt: sections.join('\n\n'),
  };
}
