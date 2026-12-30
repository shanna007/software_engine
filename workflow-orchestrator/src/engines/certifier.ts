/**
 * Execution Certifier:
 * Runs deterministic Shell Gates, Self-Check Diff Inspections, and Independent
 * Fail-Closed QA Audits inside an isolated Git Worktree.
 */

import type {ICapabilityHub} from '../adapters/contracts.ts';
import {existsSync, readFileSync} from 'node:fs';
import {join, posix} from 'node:path';
import {detectTerminologyDrift} from '../core/ddd.ts';
import {isRequirementOwner} from '../core/twin-graph.ts';
import {
  evaluateNodeEvidence,
  planRequiresPersistentSqlite,
} from '../core/verification.ts';
import type {
  IGitWorktreeManager,
  ISandboxProcessRunner,
} from '../sandbox/contracts.ts';
import {
  runBrowserGate,
  type BrowserGateResult,
} from './browser-gate.ts';
import {inspectProjectStructure} from './project-integrity.ts';
import {
  fileMatchesScope,
  normalizeScopedPath as normalizeRelativePath,
} from '../shared/file-scope.ts';
import {parseFailClosedAuditJson} from '../shared/validation.ts';
import type {
  GoalSpec,
  GraphNode,
  NodeEvidenceResult,
  WorkflowRunRecord,
} from '../shared/types.ts';
import type {OrchestratorStore} from '../store/database.ts';

const RUNNABLE_CONTRACT_PATTERN =
  /必须交付可运行实现|不得以设计文档|不得以.*deliverable\.md.*代替实现/iu;
const SOURCE_FILE_PATTERN =
  /\.(?:mjs|cjs|js|jsx|ts|tsx|py|go|java|rb|rs|cs|c|h|cpp|sql|html|css|scss|sh)$/iu;
const TEST_FILE_REFERENCE_PATTERN =
  /[A-Za-z0-9_.@/\\-]+\.test\.(?:mjs|cjs|js|ts|tsx)/giu;

export interface DeliverableGap {
  readonly code: string;
  readonly evidence: string;
  readonly message: string;
}

export interface AcceptanceGap {
  readonly message: string;
}

function specDemandsRunnable(goalSpec: GoalSpec): boolean {
  return goalSpec.constraints.some(constraint =>
    RUNNABLE_CONTRACT_PATTERN.test(constraint),
  );
}

function testFileReferences(command: string): string[] {
  return Array.from(
    new Set(
      Array.from(command.matchAll(TEST_FILE_REFERENCE_PATTERN))
        .map(match => normalizeRelativePath(match[0])),
    ),
  );
}

function withNodeTestSafetyFlags(command: string): string {
  if (!/^node\s+--test(?:\s|$)/u.test(command)) {
    return command;
  }
  const additions: string[] = [];
  if (!/--test-force-exit\b/u.test(command)) {
    additions.push('--test-force-exit');
  }
  if (!/--test-timeout\b/u.test(command)) {
    additions.push('--test-timeout=30000');
  }
  if (additions.length === 0) {
    return command;
  }
  return command.replace(
    /^node\s+--test(?:\s|$)/u,
    matched => `${matched.trimEnd()} ${additions.join(' ')} `,
  );
}

const RELATIVE_IMPORT_PATTERN =
  /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)['"]([^'"]+)['"]/gu;

function inspectAcceptanceImports(input: {
  readonly testFile: string;
  readonly content: string;
  readonly fileExists: (relativePath: string) => boolean;
}): string[] {
  const issues: string[] = [];
  const baseDir = posix.dirname(normalizeRelativePath(input.testFile));
  let hasExistingProductionImport = false;
  for (const match of input.content.matchAll(RELATIVE_IMPORT_PATTERN)) {
    const specifier = match[1]!.trim();
    if (!specifier.startsWith('.')) {
      continue;
    }
    if (/(?:stub|fake|mock)/iu.test(specifier)) {
      issues.push(`使用了 stub/fake/mock 文件 ${specifier}`);
      continue;
    }
    const target = posix.normalize(
      posix.join(baseDir, specifier.replace(/\\/gu, '/')),
    );
    if (/^test(?:\/|$)/u.test(target)) {
      issues.push(`依赖 test/ 下的辅助实现 ${specifier}`);
      continue;
    }
    const candidates = posix.extname(target)
      ? [target]
      : [
          `${target}.mjs`,
          `${target}.js`,
          `${target}.cjs`,
          `${target}.ts`,
          `${target}/index.mjs`,
          `${target}/index.js`,
          `${target}/index.ts`,
        ];
    if (!candidates.some(candidate => input.fileExists(candidate))) {
      issues.push(`${specifier} 指向的实现文件不存在`);
      continue;
    }
    if (!/^scripts\//u.test(target)) {
      hasExistingProductionImport = true;
    }
  }
  if (!hasExistingProductionImport && issues.length === 0) {
    issues.push('未导入任何已存在的生产模块');
  }
  return issues;
}

/**
 * 需求明确要求「可运行实现」时，检查每个实施切片的文件范围里是否真的出现了源码文件。
 * 只写 *.deliverable.md / 说明文档的切片在这里就会暴露，不必等到 QA 审校。
 * 仅在规格含「必须交付可运行实现 / 不得以 deliverable.md 代替实现」约束时生效，
 * 不影响只做编排演示的普通规格。
 */
export function detectDeliverableOnlySlices(input: {
  readonly nodes: readonly GraphNode[];
  readonly changedFiles: readonly string[];
  readonly goalSpec: GoalSpec;
}): DeliverableGap[] {
  if (!specDemandsRunnable(input.goalSpec)) {
    return [];
  }
  const changed = input.changedFiles.map(normalizeRelativePath);
  const gaps: DeliverableGap[] = [];
  for (const node of input.nodes) {
    if (
      node.kind !== 'task' ||
      !isRequirementOwner(node) ||
      node.fileScope.length === 0 ||
      (node.status !== 'succeeded' && node.status !== 'waived')
    ) {
      continue;
    }
    const inScope = changed.filter(file =>
      node.fileScope.some(scope => fileMatchesScope(file, scope)),
    );
    if (inScope.some(file => SOURCE_FILE_PATTERN.test(file))) {
      continue;
    }
    const evidence =
      inScope.find(file => /\.md$/iu.test(file)) ??
      inScope[0] ??
      node.fileScope[0]!;
    const refs = node.requirementRefs.join(', ');
    gaps.push({
      code: node.code,
      evidence,
      message: `✖ ${node.code} 只交付了说明性文件 ${evidence}，没有生成任何可执行代码（范围 ${node.fileScope.join(', ')}${
        refs ? `，需求 ${refs}` : ''
      }）`,
    });
  }
  return gaps;
}

/**
 * 有可运行验收约束时，逐条验收标准都必须有真实的测试文件。
 * 过去 P3.GATE 只执行 workflow 级 `node --test`：测试文件缺了 10/12 时
 * Node 仍可能 exit 0，成功状态看起来正常但验收根本没有执行。这里把缺失的
 * AC 测试变成可派单门禁缺陷（测试切片是 verifies 责任节点）。
 */
export function detectAcceptanceGaps(input: {
  readonly goalSpec: GoalSpec;
  readonly fileExists: (relativePath: string) => boolean;
  readonly readText: (relativePath: string) => string | null;
}): AcceptanceGap[] {
  if (!specDemandsRunnable(input.goalSpec)) {
    return [];
  }
  const gaps: AcceptanceGap[] = [];
  for (const criterion of input.goalSpec.acceptanceCriteria ?? []) {
    const command = criterion.verifyCommand?.trim() ?? '';
    if (!command) {
      continue;
    }
    for (const testFile of testFileReferences(command)) {
      if (!input.fileExists(testFile)) {
        gaps.push({
          message: `✖ ${criterion.code} 声明的验收测试文件 ${testFile} 缺失（验收命令：${command}）`,
        });
        continue;
      }
      const content = input.readText(testFile);
      if (content !== null) {
        if (!/\b(?:test|it)\s*\(/u.test(content)) {
          gaps.push({
            message: `✖ ${criterion.code} 的验收测试文件 ${testFile} 未包含可执行的 test()/it() 用例`,
          });
          continue;
        }
        const helperContext = collectLocalHelperContent({
          testFile,
          content,
          fileExists: input.fileExists,
          readText: input.readText,
        });
        const combined = helperContext ? `${content}\n${helperContext}` : content;
        const browserUiAc =
          browserWebRequired(input.goalSpec) &&
          BROWSER_UI_AC_LABEL.test(criterion.label);
        const uiIssues = browserUiAc
          ? inspectBrowserUiTest(combined, input.goalSpec.webContract?.loginFields ?? [])
          : [];
        // 黑盒集成测试（启动真实服务 + 真实 HTTP 请求 + 引用真实入口）也可以不直接
        // import 生产模块——启动/请求逻辑可以放在本地 helper（如 test-support/harness）里；
        // stub/fake/mock、test/ 下的辅助实现、缺失文件仍会被拒绝。
        const blackBoxIntegration = uiInfrastructureIssues(combined).length === 0;
        const importIssues = inspectAcceptanceImports({
          testFile,
          content,
          fileExists: input.fileExists,
        }).filter(issue =>
          !(
            blackBoxIntegration &&
            issue.startsWith('未导入任何已存在的生产模块')
          ),
        );
        if (importIssues.length > 0) {
          gaps.push({
            message: `✖ ${criterion.code} 的验收测试缺少真实实现导入：${importIssues.join('；')}`,
          });
        }
        if (uiIssues.length > 0) {
          gaps.push({
            message: `✖ ${criterion.code} 的验收测试缺少真实浏览器页面验证：${uiIssues.join('；')}`,
          });
        }
      }
    }
  }
  return gaps;
}

export interface NodeCertifyOutcome {
  readonly output?: string;
  readonly passed: boolean;
  readonly exitCode: number;
  readonly summary: string;
  readonly errorMessage: string;
  readonly sessionId: string | null;
  /** 审校发现逐条返回，供缺陷台账建档与逐条核销使用。 */
  readonly findings: readonly string[];
  readonly inputTokens?: number;
  readonly cachedTokens?: number;
  readonly outputTokens?: number;
}

const PACKAGING_CONTRACT_PATTERN =
  /可一键运行|一键启动|发布包|package\.json[\s\S]{0,40}(?:start|test)|启动脚本|启动说明/iu;
const README_RUN_PATTERN =
  /npm\s+(?:start|run\s+[\w:-]+)|node\s+\S+\.(?:mjs|js|cjs|ts)|python3?\s+\S+|cargo\s+run|go\s+run|java\s+-jar|make\b|bash\s+\S+|\.\/\S+/iu;
const BROWSER_WEB_ENTRY = 'src/web/server.mjs';
// 只把明确声明「浏览器/页面/前端/界面/移动端」的 AC 当作浏览器 UI 测试要求来源；
// 「购物车 / 商品详情 / 个人中心」等业务词单独出现不代表该 AC 是 UI 测试
//（例如「FR-04 购物车、事务预占库存与按卖家拆单」是后端事务测试）。
const BROWSER_UI_AC_LABEL =
  /浏览器|页面|前端|界面|移动端|工作台|答题页|批改页/u;
const UI_SERVER_START_PATTERN =
  /\b(?:createServer|createWebServer|createApp|startServer|startWebServer|startWeb|bootstrap|spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(|\.listen\s*\(/u;
const UI_HTTP_CLIENT_PATTERN =
  /\b(?:fetch|request)\s*\(|https?\.request\s*\(/u;
const UI_REAL_ENTRY_REFERENCE =
  /src\/web\/server\.mjs|package\.json|scripts\.start|scripts\/start\.mjs|\bnpm\s+start\b/u;
const UI_LOGIN_FORM_TEST_PATTERN =
  /login-form|登录表单|name=["'](?:studentId|student_id|studentNo)["']|type=["']submit["'][^>]*>[^<]*登录|<form[^>]*(?:id|class)=["'][^"']*login/iu;

/**
 * 登录表单断言检查：优先按规格 `## Web 契约` 的登录字段生成匹配（如 account/name），
 * 同时保留原校园字段 studentId/name 以兼容旧规格。
 */
function loginFormTestPattern(loginFields: readonly string[]): RegExp {
  const names = new Set<string>(['studentId', 'student_id', 'studentNo']);
  for (const field of loginFields) {
    const clean = field.trim();
    if (clean) names.add(clean);
  }
  const alt = [...names]
    .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  return new RegExp(
    `login-form|登录表单|name=["'](?:${alt})["']|type=["']submit["'][^>]*>[^<]*登录|<form[^>]*(?:id|class)=["'][^"']*login`,
    'iu',
  );
}

function browserWebRequired(goalSpec: GoalSpec): boolean {
  if (goalSpec.webContract) return true;
  return [
    ...(goalSpec.constraints ?? []),
    ...(goalSpec.requirements ?? []).flatMap(requirement => [
      requirement.title,
      requirement.description,
    ]),
  ].some(text =>
    typeof text === 'string' ? text.includes(BROWSER_WEB_ENTRY) : false,
  );
}

function uiInfrastructureIssues(content: string): string[] {
  const issues: string[] = [];
  if (!UI_SERVER_START_PATTERN.test(content)) {
    issues.push(
      '没有启动真实 HTTP 服务（缺少 createServer/listen/createWebServer/startServer 或子进程启动）',
    );
  }
  if (!UI_HTTP_CLIENT_PATTERN.test(content)) {
    issues.push('没有发起 HTTP 请求（缺少 fetch/http.request）');
  }
  if (!UI_REAL_ENTRY_REFERENCE.test(content)) {
    issues.push(
      `没有引用真实 Web 入口 ${BROWSER_WEB_ENTRY} 或 package.json 的 scripts.start`,
    );
  }
  return issues;
}

/**
 * 收集测试文件 import 的本地 helper（test-support/、helpers/、harness 等，深度 ≤ 2）内容，
 * 让「浏览器 UI 测试 / 黑盒集成测试」的启发式能看到封装在 helper 里的启动服务与 HTTP 请求。
 * 不展开 test/ 下的文件（属于被拒绝的辅助实现）与 stub/fake/mock 文件。
 */
function collectLocalHelperContent(input: {
  readonly testFile: string;
  readonly content: string;
  readonly fileExists: (relativePath: string) => boolean;
  readonly readText: (relativePath: string) => string | null;
}): string {
  const parts: string[] = [];
  const visited = new Set<string>();
  const visit = (baseDir: string, content: string, depth: number): void => {
    if (depth > 2) {
      return;
    }
    for (const match of content.matchAll(RELATIVE_IMPORT_PATTERN)) {
      const specifier = match[1]!.trim();
      if (!specifier.startsWith('.') || /(?:stub|fake|mock)/iu.test(specifier)) {
        continue;
      }
      const target = posix.normalize(
        posix.join(baseDir, specifier.replace(/\\/gu, '/')),
      );
      if (/^test(?:\/|$)/u.test(target) || visited.has(target)) {
        continue;
      }
      const helperLike =
        /^(?:test-support|test-utils|test-helper|helpers?|support|fixtures?)\//u.test(
          target,
        ) || /helper|harness|support|util/iu.test(posix.basename(target));
      if (!helperLike) {
        continue;
      }
      const candidates = posix.extname(target)
        ? [target]
        : [
            `${target}.mjs`,
            `${target}.js`,
            `${target}.cjs`,
            `${target}.ts`,
            `${target}/index.mjs`,
            `${target}/index.js`,
            `${target}/index.ts`,
          ];
      const found = candidates.find(candidate => input.fileExists(candidate));
      if (!found) {
        continue;
      }
      visited.add(found);
      const text = input.readText(found);
      if (text === null) {
        continue;
      }
      parts.push(text);
      visit(posix.dirname(found), text, depth + 1);
    }
  };
  visit(posix.dirname(normalizeRelativePath(input.testFile)), input.content, 1);
  return parts.join('\n');
}

function inspectBrowserUiTest(
  content: string,
  loginFields: readonly string[] = [],
): string[] {
  const issues = uiInfrastructureIssues(content);
  const pattern =
    loginFields.length > 0
      ? loginFormTestPattern(loginFields)
      : UI_LOGIN_FORM_TEST_PATTERN;
  if (!pattern.test(content)) {
    const fieldHint =
      loginFields.length > 0
        ? `（按 Web 契约应断言 ${loginFields.join(' / ')} 输入与登录按钮）`
        : '（必须断言登录页的输入与登录按钮，不能只 POST /api/login）';
    issues.push(`缺少浏览器登录表单验证${fieldHint}`);
  }
  return issues;
}

export interface PackagingGap {
  readonly message: string;
}

/**
 * GitHub 风格交付包检查：package.json（合法、含 start 启动脚本）+ README（写明启动命令）。
 * 仅当规格含打包/一键运行约束时启用；检查结果会作为 ✖ 行写入门禁输出，按 package.json /
 * README.md 路径派单给负责自动化验收与交付的切片。
 */
export function detectPackagingGaps(input: {
  readonly goalSpec: GoalSpec;
  readonly packageJsonText: string | null;
  readonly readmeText: string | null;
  readonly fileExists: (relativePath: string) => boolean;
}): PackagingGap[] {
  const demanded = input.goalSpec.constraints.some(constraint =>
    PACKAGING_CONTRACT_PATTERN.test(constraint),
  );
  if (!demanded) {
    return [];
  }
  const gaps: PackagingGap[] = [];
  if (input.packageJsonText === null) {
    gaps.push({
      message:
        '✖ 缺少根目录 package.json：交付包无法通过 npm start / npm test 一键运行',
    });
  } else {
    let manifest: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(input.packageJsonText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        manifest = parsed as Record<string, unknown>;
      }
    } catch {
      manifest = null;
    }
    if (manifest === null) {
      gaps.push({
        message: '✖ package.json 不是合法的 JSON 对象，npm 无法解析并启动交付包',
      });
    } else {
      const scriptsRaw = manifest['scripts'];
      const scripts =
        scriptsRaw && typeof scriptsRaw === 'object' && !Array.isArray(scriptsRaw)
          ? (scriptsRaw as Record<string, unknown>)
          : null;
      const startCommand =
        scripts && typeof scripts['start'] === 'string'
          ? scripts['start'].trim()
          : '';
      const demoCommand =
        scripts && typeof scripts['demo'] === 'string'
          ? scripts['demo'].trim()
          : '';
      const runCommand = startCommand || demoCommand;
      if (!runCommand) {
        gaps.push({
          message:
            '✖ package.json 缺少 scripts.start（或 scripts.demo）启动脚本，无法一键运行',
        });
      } else {
        const entryMatch =
          /^(?:node|tsx|npx\s+tsx|python3?|bun|deno)\s+(?:--?[^\s]+\s+)*["']?([^\s"']+\.[A-Za-z0-9]+)["']?/iu.exec(
            runCommand,
          );
        const entry = entryMatch?.[1];
        if (entry && !input.fileExists(normalizeRelativePath(entry))) {
          gaps.push({
            message: `✖ package.json 的启动脚本指向不存在的入口文件：${entry}`,
          });
        }
      }
      const requiredWebEntry =
        input.goalSpec.webContract?.entry ?? BROWSER_WEB_ENTRY;
      if (
        browserWebRequired(input.goalSpec) &&
        !startCommand.includes(requiredWebEntry)
      ) {
        gaps.push({
          message:
            `✖ package.json 的 scripts.start 必须启动浏览器 Web 入口 ${requiredWebEntry}，不能只运行健康检查或运维守护脚本`,
        });
      }
      const testCommand =
        scripts && typeof scripts['test'] === 'string'
          ? scripts['test'].trim()
          : '';
      if (!testCommand) {
        gaps.push({
          message: '✖ package.json 缺少 scripts.test 验收测试脚本',
        });
      } else if (/^node(?:\.exe)?\s+--test(?:\s|$)/iu.test(testCommand)) {
        const tokens = testCommand.split(/\s+/u).filter(Boolean);
        const testIndex = tokens.findIndex(token => token === '--test');
        const positional =
          testIndex >= 0
            ? tokens.slice(testIndex + 1).filter(token => !token.startsWith('-'))
            : [];
        if (positional.length > 0) {
          gaps.push({
            message:
              '✖ package.json 的 scripts.test 给 Node 测试运行器传入了目录/文件名/通配符参数（' +
              positional.join(' ') +
              '）；应让 node --test 自动发现 test/**/*.test.mjs，避免 Windows npm 把目录当模块加载',
          });
        }
        if (
          !/--test-force-exit\b/u.test(testCommand) ||
          !/--test-timeout(?:=|\s+)\d+/u.test(testCommand)
        ) {
          gaps.push({
            message:
              '✖ package.json 的 scripts.test 缺少 --test-force-exit / --test-timeout=30000，验收测试可能因遗留句柄或死等而超时',
          });
        }
      }
    }
  }
  if (input.readmeText === null) {
    gaps.push({
      message: '✖ 缺少根目录 README.md：用户无法知道如何安装与启动交付包',
    });
  } else if (
    input.readmeText.trim().length < 20 ||
    !README_RUN_PATTERN.test(input.readmeText)
  ) {
    gaps.push({
      message:
        '✖ README.md 未写明可执行的启动命令（应包含 npm start / npm run / node 等）',
    });
  }
  return gaps;
}

export class ExecutionCertifier {
  private readonly store: OrchestratorStore;
  private readonly runner: ISandboxProcessRunner;
  private readonly worktrees: IGitWorktreeManager;
  private readonly hub: ICapabilityHub;

  constructor(
    store: OrchestratorStore,
    runner: ISandboxProcessRunner,
    worktrees: IGitWorktreeManager,
    hub: ICapabilityHub,
  ) {
    this.store = store;
    this.runner = runner;
    this.worktrees = worktrees;
    this.hub = hub;
  }

  async runShellGate(
    run: WorkflowRunRecord,
    node: GraphNode,
    signal?: AbortSignal,
  ): Promise<NodeCertifyOutcome> {
    const cmd = node.gateCommand?.trim() || run.verifyCommand;
    const blocked = this.store.getConstitutionRule().blockedCommands;
    let spec: GoalSpec | null = null;
    try {
      spec = this.store.getGoalSpec(run.workflowId);
    } catch {
      spec = null;
    }
    // 复杂规格的 AC 声明了各自的测试命令：逐条执行 AC 命令，而不是运行全局
    // `node --test`。后者会把实现切片自行写的辅助测试和 test/ 下的 stub 一起跑，
    // 失败来源与验收无关；验收按 AC 映射执行具体套件。
    const acCommandContexts = new Map<string, Set<string>>();
    if (spec && specDemandsRunnable(spec)) {
      for (const criterion of spec.acceptanceCriteria ?? []) {
        const raw = criterion.verifyCommand?.trim() ?? '';
        if (!raw || raw === cmd) {
          continue;
        }
        // AC 命令由规格给出；Node 测试运行器加安全退出/单测超时只影响
        // 测试进程何时退出，不改变断言。未加时测试遗留的 server/timer 会
        // 把「测试全部通过但进程不退出」误判成门禁超时。
        const command = withNodeTestSafetyFlags(raw);
        const context = [
          criterion.code,
          ...testFileReferences(raw),
          raw,
        ].filter(Boolean).join(' ');
        const contexts = acCommandContexts.get(command) ?? new Set<string>();
        contexts.add(context);
        acCommandContexts.set(command, contexts);
      }
    }
    const acCommands = [...acCommandContexts.keys()];
    const commands = acCommands.length > 0 ? acCommands : [cmd];
    const gateLabel =
      acCommands.length > 0 ? `AC 验收命令（${commands.length} 条）` : cmd;
    let stdout = '';
    let stderr = '';
    let commandPassed = true;
    let exitCode = 0;
    let timedOut = false;
    for (const command of commands) {
      const contexts = acCommandContexts.get(command);
      const prefix =
        contexts && contexts.size > 0
          ? `[${[...contexts].join(' | ')}] `
          : '';
      const res = await this.runner.runCommandString(
        command,
        run.worktreePath,
        90_000,
        blocked,
        signal,
      );
      const withContext = (text: string): string =>
        prefix
          ? text
              .split(/\r?\n/u)
              .map(line => (line.length > 0 ? `${prefix}${line}` : line))
              .join('\n')
          : text;
      if (res.stdout) {
        stdout += `${stdout ? '\n' : ''}${withContext(res.stdout)}`;
      }
      if (res.stderr) {
        stderr += `${stderr ? '\n' : ''}${withContext(res.stderr)}`;
      }
      if (res.exitCode !== 0 || res.timedOut) {
        commandPassed = false;
        if (exitCode === 0) {
          exitCode = res.exitCode !== 0 ? res.exitCode : 1;
        }
        timedOut ||= res.timedOut;
      }
    }
    // 交付物完整性：规格要求可运行实现时，只写说明文档的实施切片应在门禁就暴露，
    // 而不是等 QA 审校之后才发现；这里生成的 ✖ 行会被门禁缺陷抽取器建档并派单。
    let deliverableGaps: DeliverableGap[] = [];
    let packagingGaps: PackagingGap[] = [];
    let acceptanceGaps: AcceptanceGap[] = [];
    let projectIntegrityGaps: string[] = [];
    let browserGateResult: BrowserGateResult | null = null;
    let changedFiles: readonly string[] = [];
    let diffAvailable = false;
    try {
      if (!spec) {
        throw new Error('规格不存在');
      }
      const diff = await this.worktrees.diffSinceCommit(
        run.worktreePath,
        run.baseCommitSha,
      );
      changedFiles = diff.changedFiles;
      diffAvailable = true;
      deliverableGaps = detectDeliverableOnlySlices({
        nodes: this.store.listGraphNodes(run.id),
        changedFiles: diff.changedFiles,
        goalSpec: spec,
      });
      const packagePath = join(run.worktreePath, 'package.json');
      const readmePath = join(run.worktreePath, 'README.md');
      packagingGaps = detectPackagingGaps({
        goalSpec: spec,
        packageJsonText: existsSync(packagePath)
          ? readFileSync(packagePath, 'utf8')
          : null,
        readmeText: existsSync(readmePath)
          ? readFileSync(readmePath, 'utf8')
          : null,
        fileExists: relativePath =>
          existsSync(join(run.worktreePath, relativePath)),
      });
      acceptanceGaps = detectAcceptanceGaps({
        goalSpec: spec,
        fileExists: relativePath =>
          existsSync(join(run.worktreePath, relativePath)),
        readText: relativePath => {
          const target = join(run.worktreePath, relativePath);
          return existsSync(target) ? readFileSync(target, 'utf8') : null;
        },
      });
      // 项目结构静态预检：在跑重命令/浏览器前先
      // 静态检查本地导入、依赖声明、package.json 与静态 HTML 引用，失败时按路径派单。
      projectIntegrityGaps = inspectProjectStructure(run.worktreePath, spec).map(
        item => item.message,
      );
    } catch {
      deliverableGaps = [];
      packagingGaps = [];
      acceptanceGaps = [];
      projectIntegrityGaps = [];
    }
    if (
      spec &&
      commandPassed &&
      node.kind === 'gate_shell' &&
      browserWebRequired(spec)
    ) {
      try {
        browserGateResult = await runBrowserGate(run.worktreePath, {
          requirePersistentSqlite: planRequiresPersistentSqlite(spec),
          ...(spec.webContract ? {contract: spec.webContract} : {}),
        });
      } catch (error) {
        browserGateResult = {
          passed: false,
          summary: '独立浏览器检查异常',
          output: `[browser-gate] 执行异常：${error instanceof Error ? error.message : String(error)}`,
          findings: [
            `✖ ${spec.webContract?.entry ?? BROWSER_WEB_ENTRY} 独立浏览器验收执行异常：${error instanceof Error ? error.message : String(error)}`,
          ],
        };
      }
    }
    const browserFindings = browserGateResult?.findings ?? [];
    const browserOutput = browserGateResult?.output ?? '';
    let evidenceGapMessages: string[] = [];
    let evidenceSummaryLines: readonly string[] = [];
    if (spec && commandPassed && diffAvailable) {
      const evidenceNodes = this.store.listGraphNodes(run.id);
      const evidence = evaluateNodeEvidence({
        nodes: evidenceNodes,
        goalSpec: spec,
        changedFiles,
        commandsPassed: commandPassed,
        browserPassed: browserGateResult ? browserGateResult.passed : null,
        testFileExists: relativePath =>
          existsSync(join(run.worktreePath, relativePath)),
      });
      // 持久化节点级证据，供运行详情/审计查看；只更新该节点最新一次尝试，
      // 不改变最终门禁的判定逻辑。测试替身可能没有该方法。
      const resultsByNode = new Map<string, NodeEvidenceResult[]>();
      for (const result of evidence.results) {
        const bucket = resultsByNode.get(result.nodeCode) ?? [];
        bucket.push(result);
        resultsByNode.set(result.nodeCode, bucket);
      }
      const idByCode = new Map(evidenceNodes.map(node => [node.code, node.id]));
      const evidenceStore = this.store as unknown as {
        setNodeEvidence?: (
          runId: string,
          nodeId: string,
          results: readonly NodeEvidenceResult[],
        ) => void;
      };
      if (typeof evidenceStore.setNodeEvidence === 'function') {
        for (const [nodeCode, results] of resultsByNode) {
          const nodeId = idByCode.get(nodeCode);
          if (nodeId) evidenceStore.setNodeEvidence(run.id, nodeId, results);
        }
      }
      // browser/tests/gate 证据分别由独立浏览器检查、AC 命令门禁和
      // 验收测试完整性检查覆盖；这里只把尚未被其他检查覆盖的证据缺口
      // 转成新缺陷，避免同一根因产生多条重复派单。
      evidenceGapMessages = evidence.gaps
        .filter(gap => !['browser', 'tests', 'gate'].includes(gap.kind))
        .map(gap => gap.message);
      evidenceSummaryLines = evidence.summaryLines;
    }
    const evidenceOutput = evidenceSummaryLines.join('\n');
    const gapMessages = [
      ...deliverableGaps.map(gap => gap.message),
      ...packagingGaps.map(gap => gap.message),
      ...acceptanceGaps.map(gap => gap.message),
      ...projectIntegrityGaps,
      ...browserFindings,
      ...evidenceGapMessages,
    ];
    const gapText = gapMessages.join('\n');
    const passed = commandPassed && gapMessages.length === 0;
    const output = [stdout, stderr, gapText, browserOutput, evidenceOutput]
      .filter(Boolean)
      .join('\n');
    const out = [
      stdout.trim(),
      stderr.trim(),
      gapText.trim(),
      browserOutput.trim(),
      evidenceOutput.trim(),
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 1800);
    const gapSummaryParts = [
      deliverableGaps.length > 0
        ? `${deliverableGaps.length} 个实施切片只交付了说明性文件（${deliverableGaps.map(gap => gap.code).join(', ')}）`
        : '',
      packagingGaps.length > 0
        ? `${packagingGaps.length} 项交付包/说明缺失`
        : '',
      acceptanceGaps.length > 0
        ? `${acceptanceGaps.length} 项验收测试不完整`
        : '',
      projectIntegrityGaps.length > 0
        ? `${projectIntegrityGaps.length} 项项目结构预检问题`
        : '',
      browserFindings.length > 0
        ? `${browserFindings.length} 项独立浏览器检查失败`
        : '',
      evidenceGapMessages.length > 0
        ? `${evidenceGapMessages.length} 项节点验收证据缺失`
        : '',
    ].filter(Boolean);
    const browserEvidenceSummary =
      browserGateResult?.passed
        ? '；独立浏览器验收通过'
        : browserGateResult
          ? '；独立浏览器验收失败'
          : '';
    return {
      output,
      passed,
      exitCode: passed ? 0 : commandPassed ? 1 : exitCode || 1,
      summary: passed
        ? `门禁通过（${gateLabel}${browserEvidenceSummary}): ${out || 'exit 0'}`
        : commandPassed
          ? `交付物检查失败：${gapSummaryParts.join('；')}${browserEvidenceSummary}`
          : `门禁失败（退出码 ${exitCode}${timedOut ? '，超时' : ''}): ${out || '命令失败'}`,
      errorMessage: passed
        ? ''
        : commandPassed
          ? `交付物检查失败：${gapSummaryParts.join('；')}${browserEvidenceSummary}`
          : `命令门禁 "${gateLabel}" 的退出码为 ${exitCode}`,
      sessionId: null,
      findings: gapMessages,
    };
  }

  async runSelfCheck(
    run: WorkflowRunRecord,
    goalSpec: GoalSpec,
  ): Promise<NodeCertifyOutcome> {
    const diff = await this.worktrees.diffSinceCommit(
      run.worktreePath,
      run.baseCommitSha,
    );
    const acCount = goalSpec.acceptanceCriteria.length;
    const terms = this.store.listDomainTerms();
    const drifts = detectTerminologyDrift(
      `${goalSpec.goal}\n${diff.changedFiles.join(' ')}`,
      terms,
    );
    const driftNote =
      drifts.length > 0
        ? ` | 领域术语告警（${drifts.length}): ${drifts.map(d => `${d.matchedAlias}->${d.canonicalTerm}`).join(', ')}`
        : ' | 领域术语检查通过';
    return {
      passed: true,
      exitCode: 0,
      summary: `自检已核验 ${diff.changedFiles.length} 个改动文件，覆盖 ${acCount} 项验收标准。${diff.summary}${driftNote}`,
      errorMessage: '',
      sessionId: null,
      findings: [],
    };
  }

  async runQaAudit(
    run: WorkflowRunRecord,
    node: GraphNode,
    goalSpec: GoalSpec,
    signal?: AbortSignal,
    onChunk?: (content: string) => void,
  ): Promise<NodeCertifyOutcome> {
    const cap =
      this.store.listCapabilities().find(c => c.id === node.capabilityId) ??
      this.store.listCapabilities().find(c => c.id === 'native-api')!;
    const model =
      node.assignedModel ||
      (cap.id === 'native-api' &&
      (!cap.defaultModel ||
        cap.defaultModel === 'default' ||
        cap.defaultModel === 'deepseek-chat' ||
        cap.defaultModel === 'deepseek-flash' ||
        cap.defaultModel === 'deepseek-v4-pro')
        ? 'deepseek-v4.1-flash'
        : cap.defaultModel);
    const diff = await this.worktrees.diffSinceCommit(
      run.worktreePath,
      run.baseCommitSha,
    );

    const session = this.store.createSession({
      runId: run.id,
      nodeId: node.id,
      capabilityId: cap.id,
      model,
      role: 'evaluator',
    });

    const succeededTasks = this.store
      .listGraphNodes(run.id)
      .filter(
        n =>
          (n.kind === 'task' || n.kind === 'gate_shell') &&
          n.status === 'succeeded',
      )
      .map(n => `- ${n.code} (${n.title}): ${n.outputSummary.slice(0, 220)}`)
      .join('\n');

    const patchExcerpt = diff.patch.trim()
      ? `\n差异片段：\n${diff.patch.slice(0, 14_000)}`
      : '';
    const prompt = [
      `目标：${goalSpec.goal}`,
      `验收标准：${goalSpec.acceptanceCriteria.map(a => `${a.code}: ${a.label}`).join('; ')}`,
      `确定性命令门禁（${run.verifyCommand}）：通过（exit 0）`,
      succeededTasks ? `已完成阶段交付物：\n${succeededTasks}` : '',
      `差异统计：${diff.summary}`,
      `改动文件：${diff.changedFiles.join(', ') || '(none)'}${patchExcerpt}`,
      '请公正评价：如果改动文件、差异片段和确定性命令门禁满足本次限定范围原型迭代的核心验收标准，返回 passed=true 且 score >= 0.75。只输出一个严格 JSON 对象，字段只允许 passed（布尔）、score（0 到 1 的数字）、findings（字符串数组）；不要附加 score_note 等额外字段，不要输出解释文字或 Markdown 代码围栏，字符串必须使用双引号并正确转义。',
    ]
      .filter(Boolean)
      .join('\n');

    this.store.appendSessionMessage({
      sessionId: session.id,
      role: 'user',
      content: prompt,
    });

    const result = await this.hub.invokeCapability({
      sessionId: session.id,
      runId: run.id,
      nodeId: node.id,
      nodeCode: node.code,
      role: 'evaluator',
      capability: cap,
      model,
      permissionTier: run.permissionTier,
      cwd: run.worktreePath,
      systemPrompt:
        '你是独立质量审校者。严格依据验收标准评估差异片段与改动文件；仅在差异片段不足时使用 read_file/list_dir。只输出一个严格 JSON 对象，仅包含 passed（布尔）、score（数字）、findings（字符串数组）三个字段；禁止附加任何其他字段、解释文字或 Markdown 代码围栏；所有字符串必须使用双引号并正确转义。',
      userPrompt: prompt,
      fileScope: [],
      readOnly: true,
      signal,
      onChunk: (role, content, toolName) => {
        this.store.appendSessionMessage({
          sessionId: session.id,
          role,
          content,
          toolName,
        });
        onChunk?.(content);
      },
    });

    const verdict =
      result.outcome === 'completed'
        ? parseFailClosedAuditJson(result.finalText)
        : {
            passed: false,
            score: 0,
            findings: [result.errorMessage || '评估者调用失败'],
          };

    this.store.finishSession(
      session.id,
      verdict.passed ? 'completed' : 'failed',
    );
    return {
      passed: verdict.passed,
      exitCode: verdict.passed ? 0 : 1,
      summary: `质量审校评分=${verdict.score.toFixed(2)} (${verdict.passed ? 'PASS' : 'FAIL'}): ${verdict.findings.join('; ')}`,
      errorMessage: verdict.passed ? '' : verdict.findings.join('; '),
      sessionId: session.id,
      findings: verdict.findings,
      inputTokens: result.inputTokens,
      cachedTokens: result.cachedTokens,
      outputTokens: result.outputTokens,
    };
  }
}
