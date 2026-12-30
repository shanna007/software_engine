import {existsSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import type {GoalSpec, GraphNode, WebContract} from '../shared/types.ts';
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

const RUNNABLE_SPEC_PATTERN =
  /必须交付可运行|不得以设计文档|不得以.*deliverable\.md.*代替实现/iu;

function formatWebContractGuidance(contract: WebContract): string[] {
  const entry = contract.entry || 'src/web/server.mjs';
  const fields = contract.loginFields.length > 0 ? contract.loginFields : ['studentId', 'name'];
  const search = contract.search ?? {path: '/products', field: 'keyword'};
  const pages = contract.pages
    .map(page => (page.name ? `${page.path}（${page.name}）` : page.path))
    .join('、');
  const guarded = contract.authGuardedPages.length > 0
    ? contract.authGuardedPages.join('、')
    : '需要登录的页面';
  const minSeed = contract.minSeedProducts ?? 3;
  const lines = [
    `- 浏览器 Web 契约：入口 \`${entry}\` 必须能直接用 node 运行并尊重 \`PORT\`/\`HOST\`/\`DB_PATH\`；提供页面 ${pages} 与 \`/healthz\`、\`/readyz\`；登录页 \`${contract.loginPage}\` 提供登录表单（${fields.map(field => `\`name="${field}"\``).join('、')} 与登录按钮），未登录访问 ${guarded} 时引导登录；\`${search.path}\` 提供 \`name="${search.field}"\` 的可提交 GET 搜索表单并真实过滤数据；\`${contract.addToCart.path}\` 提供匹配 /${contract.addToCart.labelPattern}/ 的可加购控件；\`${contract.cartPath}\` 提供匹配 /${contract.placeOrder.labelPattern}/ 的下单控件，提交后在 \`${contract.ordersPath}\` 可见新订单。`,
    `- 空库种子商品：独立浏览器门禁用全新临时 \`DB_PATH\` 启动服务、不预置任何数据；迁移/启动时遇到空库必须幂等预置至少 ${minSeed} 件已发布（\`status='published'\`、库存大于 0）的种子商品并写入 SQLite，保证空库下 \`${search.path}\` 搜索前即可看到并加购；不得只在内存里返回硬编码样例数组。`,
  ];
  if (contract.minProductImages && contract.minProductImages > 0) {
    lines.push(
      `- 商品图片：商品列表页 \`${search.path}\` 搜索前至少渲染 ${contract.minProductImages} 张商品图片（真实 \`<img src>\` 地址，不得只有文字占位或空图）。`,
    );
  }
  if (contract.forbiddenText && contract.forbiddenText.length > 0) {
    lines.push(
      `- 文案禁忌：所有页面可见文本不得出现以下字样：${contract.forbiddenText.map(item => `「${item}」`).join('、')}；界面文案面向普通用户，不暴露内部编号、技术栈或流程枚举。`,
    );
  }
  lines.push(
    `- 浏览器验收测试（涉及页面/UI 的 AC）：用 \`child_process\` 启动真实 \`${entry}\`（或 package.json 的 scripts.start），在测试文件或其 import 的本地 helper 中通过 \`fetch\`/\`http.request\` 发起真实 HTTP 请求并断言：页面可打开、登录表单含 ${fields.join('/')} 输入与登录按钮、\`${search.field}\` 搜索真实过滤、未登录加购/下单引导登录、登录→加购→下单流程、重启后会话与订单仍在；不能只直接 POST 登录接口或只调用 render 函数。`,
  );
  return lines;
}

/**
 * 宿主门禁契约（提示词版）：把 P3.GATE 会检查的验收/打包/浏览器启发式提前告诉执行者，
 * 避免 CLI 线程（agent-coder）写出「黑盒 HTTP 测试 / 未预置空库种子商品 / package.json
 * 缺 test 安全标志 / 只交说明文档」等被门禁打回、却在多轮返工里反复出现的产物形态。
 * 与 native-api 的 toolGuidance 同一口径；仅在规格存在时返回。
 */
export function formatVerificationContract(
  goalSpec: GoalSpec | null | undefined,
  node: GraphNode,
): string {
  if (!goalSpec) {
    return '';
  }
  const constraints = goalSpec.constraints ?? [];
  const specText = [
    ...constraints,
    ...(goalSpec.requirements ?? []).flatMap(requirement => [
      requirement.title,
      requirement.description,
    ]),
  ].join('\n');
  const nodeText = [
    node.code,
    node.title,
    node.description,
    node.fileScope.join(' '),
    node.inputContract,
    node.outputContract,
  ].join('\n');
  const runnable = constraints.some(constraint =>
    RUNNABLE_SPEC_PATTERN.test(constraint),
  );
  const webContract = goalSpec.webContract;
  const webSpec = Boolean(webContract) || /\bsrc\/web\/server\.mjs\b/u.test(`${specText}\n${nodeText}`);
  const webEntry = webContract?.entry ?? 'src/web/server.mjs';
  const persistentSqlite =
    webContract?.persistentSqlite === true ||
    /\bnode:sqlite\b|\bDB_PATH\b/u.test(`${specText}\n${nodeText}`);
  const keywordSearch = webContract
    ? Boolean(webContract.search?.field)
    : /\bkeyword\b/u.test(`${specText}\n${nodeText}`);
  const lines: string[] = [
    '宿主门禁契约（必须同时遵守；P3.GATE 会用验收命令 + 交付物/打包/测试完整性/独立浏览器门禁逐条核查，违反会被打回为可派单缺陷）：',
  ];
  if (runnable) {
    lines.push(
      '- 交付形态：每个实施切片必须在 fileScope 内写入真实源码/配置/测试文件，不能只写 README/*.md 说明文件（会被判「只交付了说明性文件」）。P2.STD 的 `src/index.ts` 必须是真实可运行或可被 import 的入口（不能只写说明注释）。',
    );
    lines.push(
      `- 交付包：根目录 \`package.json\` 的 \`scripts.start\` 在 Web 规格下必须是 \`node ${webEntry}\`；\`scripts.test\` 必须写成 \`node --test --test-force-exit --test-timeout=30000\`（不要给 node --test 追加目录/文件名/通配符参数）；\`README.md\` 写明启动命令。`,
    );
    lines.push(
      '- 验收测试：每条 AC 声明的 `test/*.test.mjs` 必须包含真实 `test()`/`it()` 用例，并且测试文件顶部必须直接 `import` 至少一个已存在的生产模块（例如 `import { ... } from "../src/..."`）。只在 helper 里封装启动/请求而不直接 import 生产模块，会被判「未导入任何已存在的生产模块」；依赖 `test/` 下的辅助实现或 stub/fake/mock 文件同样会被拒绝。',
    );
  }
  if (webContract) {
    lines.push(...formatWebContractGuidance(webContract));
  } else if (webSpec) {
    lines.push(
      '- 浏览器 Web 契约：`src/web/server.mjs` 必须能直接用 node 运行并尊重 `PORT`/`HOST`/`DB_PATH`；提供 `/`、`/products`、`/products/:id`、`/cart`、`/orders`、`/profile` 与 `/healthz`、`/readyz`；个人中心提供学号/姓名登录表单（`name="studentId"`、`name="name"` 与登录按钮），未登录访问 `/cart`、`/orders` 时引导登录；`/products` 提供 `name="keyword"` 的可提交 GET 搜索表单并真实过滤 SQLite 结果；商品列表/详情有可用的「加入购物车」按钮，购物车有「提交订单」表单。',
    );
    lines.push(
      '- 空库种子商品：独立浏览器门禁用全新临时 `DB_PATH` 启动服务、不预置任何数据；迁移/启动时遇到空库（`SELECT COUNT(*) FROM products` 为 0）必须幂等预置 3–5 件已发布（`status=\'published\'`、库存大于 0）的种子商品并写入 SQLite，保证空库下 `/products` 直接有可加购商品；不得只在内存里返回硬编码样例数组。',
    );
    lines.push(
      '- 浏览器验收测试（涉及页面/AC-11 等）：用 `child_process` 启动真实 `src/web/server.mjs`（或 package.json 的 scripts.start），在测试文件或其 import 的本地 helper 中通过 `fetch`/`http.request` 发起真实 HTTP 请求并断言：五个页面可打开、登录表单含 studentId/name 输入与登录按钮、`keyword` 搜索真实过滤、未登录加购/下单引导登录、登录→加购→下单流程、重启后会话与订单仍在；不能只直接 POST /api/login 或只调用 render 函数。',
    );
  }
  if (persistentSqlite) {
    lines.push(
      '- SQLite 持久化：使用 Node 内置 `node:sqlite`、尊重 `DB_PATH`、启动时幂等迁移；禁止把进程内 Map/数组或 sampleProducts() 等硬编码样例作为唯一业务数据源；账号、会话、订单与支付幂等状态必须跨服务重启保留。',
    );
  }
  if (keywordSearch) {
    const searchPath = webContract?.search?.path ?? '/products';
    const searchField = webContract?.search?.field ?? 'keyword';
    lines.push(
      `- 搜索：\`${searchPath}\` 的 \`${searchField}\` 搜索必须是真实查询过滤（不是忽略参数或前端假过滤）。`,
    );
  }
  return lines.length > 1 ? lines.join('\n') : '';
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
  const verificationContract = formatVerificationContract(input.goalSpec, node);
  if (verificationContract) {
    sections.push(verificationContract);
  }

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
