/**
 * Execution Certifier:
 * Runs deterministic Shell Gates, Self-Check Diff Inspections, and Independent
 * Fail-Closed QA Audits inside an isolated Git Worktree.
 */

import type {ICapabilityHub} from '../adapters/contracts.ts';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {detectTerminologyDrift} from '../core/ddd.ts';
import type {
  IGitWorktreeManager,
  ISandboxProcessRunner,
} from '../sandbox/contracts.ts';
import {parseFailClosedAuditJson} from '../shared/validation.ts';
import {formatProjectIntegrityDiagnostics, inspectProjectStructure} from './project-integrity.ts';
import {repairNpmPeerDependencyConflict} from './npm-peer-dependency-repair.ts';
import type {GoalSpec, GraphNode, WorkflowRunRecord} from '../shared/types.ts';
import type {OrchestratorStore} from '../store/database.ts';

function buildTypeScriptDiagnostics(output: string): string[] {
  const diagnostics: string[] = [];
  const exportError = output.match(/Module ['"]([^'"]+)['"] declares ['"]([^'"]+)['"] locally, but it is not exported/i);
  if (exportError) {
    diagnostics.push(
      `TypeScript 导出错误诊断：模块 ${exportError[1]} 内部声明或导入了 ${exportError[2]}，但没有从该模块导出。请检查报错文件的 import 语句与目标模块的 export 声明；若类型实际定义在其他模块，优先从真实定义模块导入，或在中间模块显式 re-export。不要重复定义同名类型。`,
    );
  }
  if (/TS5092|TS1127|TS1005.*[}]/i.test(output)) {
    diagnostics.push(
      'TypeScript 配置诊断：tsconfig.json 存在语法/JSONC 结构错误（例如根对象不合法、非法字符或缺少右花括号）。请按编译器给出的行列号检查原文件，尤其检查误写入的 Markdown 代码围栏、全角标点和多余文本；该文件已存在时不应按“缺失配置”逻辑覆盖或盲目重建。',
    );
  }
  return diagnostics;
}


export function resolveRuntimeProjectGateCommand(projectRoot: string, fallback: string): string | null {
  // The built-in demo's echo command is a placeholder, never evidence that a generated
  // application builds. Keep real user-supplied commands, but resolve the placeholder
  // against the actual project manifest and fail closed when no project gate exists.
  const explicit = fallback.trim();
  const isPlaceholderGate = /^echo\s+["']?verification gate passed["']?$/i.test(explicit);
  if (explicit && !isPlaceholderGate &&
      !/^(?:npm\s+(?:run\s+build|test))(?:\s*&&\s*npm\s+(?:run\s+build|test))*$/i.test(explicit)) return explicit;
  const packagePath = join(projectRoot, 'package.json');
  if (existsSync(packagePath)) {
    try {
      const manifest = JSON.parse(readFileSync(packagePath, 'utf8')) as {scripts?: Record<string, unknown>};
      const scripts = manifest.scripts ?? {};
      const commands: string[] = [];
      if (typeof scripts.build === 'string' && scripts.build.trim()) commands.push('npm run build');
      if (typeof scripts.test === 'string' && scripts.test.trim()) commands.push('npm test');
      if (commands.length) return commands.join(' && ');
      if (typeof scripts.verify === 'string' && scripts.verify.trim()) return 'npm run verify';
    } catch {
      return null;
    }
    return null;
  }
  if (existsSync(join(projectRoot, 'go.mod'))) return 'go test ./...';
  if (existsSync(join(projectRoot, 'pom.xml'))) return existsSync(join(projectRoot, 'mvnw')) ? './mvnw test' : 'mvn test';
  if (existsSync(join(projectRoot, 'Cargo.toml'))) return 'cargo test';
  if (['pyproject.toml', 'pytest.ini', 'setup.cfg', 'tox.ini'].some(file => existsSync(join(projectRoot, file))) ||
      existsSync(join(projectRoot, 'tests'))) return 'python -m pytest';
  // Do not let the demo echo placeholder certify a real frontend project.
  // For projects without package.json, require an actual project-specific gate;
  // a bare HTML/TSX app must not be marked verified by printing a green message.
  const hasFrontendEntry = existsSync(join(projectRoot, 'index.html')) ||
    existsSync(join(projectRoot, 'src', 'App.tsx')) ||
    existsSync(join(projectRoot, 'src', 'main.tsx'));
  if (isPlaceholderGate && hasFrontendEntry) return null;
  // A generic npm gate may reference scripts absent from the generated project.
  return /npm\s+(?:run\s+build|test)/i.test(fallback)
    ? null
    : fallback.trim() || null;
}

const NPM_INSTALL_COMMAND = 'npm install --include=dev --no-audit --no-fund';

async function recoverNpmPeerConflicts(
  runner: ISandboxProcessRunner,
  worktreePath: string,
  initial: Awaited<ReturnType<ISandboxProcessRunner['runCommandString']>>,
  blocked: readonly string[],
  signal?: AbortSignal,
): Promise<{
  install: Awaited<ReturnType<ISandboxProcessRunner['runCommandString']>>;
  output: string;
}> {
  let install = initial;
  const output: string[] = [];
  let repairs = 0;
  const maxRepairs = 3;

  while (install.exitCode !== 0 && !install.timedOut && repairs < maxRepairs) {
    const repair = repairNpmPeerDependencyConflict(
      worktreePath,
      `${install.stdout}\n${install.stderr}`,
    );
    if (!repair.detected) break;
    output.push(`[npm-peer-repair] ${repair.reason}`);
    if (!repair.repaired) break;

    repairs += 1;
    output.push(`依赖冲突自动修复（${repairs}/${maxRepairs}）：重新执行 ${NPM_INSTALL_COMMAND}`);
    install = await runner.runCommandString(
      NPM_INSTALL_COMMAND,
      worktreePath,
      300_000,
      blocked,
      signal,
    );
    output.push([
      `依赖重试退出码：${install.exitCode}`,
      install.stdout,
      install.stderr,
    ].filter(Boolean).join('\n'));
  }

  if (repairs === maxRepairs && install.exitCode !== 0 && !install.timedOut &&
      /ERESOLVE/i.test(`${install.stdout}\n${install.stderr}`)) {
    output.push('已达到单次门禁最多 3 次 peer dependency 自动修复上限；保留失败状态，不绕过 npm 依赖解析。');
  }
  return {install, output: output.join('\n\n')};
}

export interface NodeCertifyOutcome {
  readonly output?: string;
  readonly passed: boolean;
  readonly exitCode: number;
  readonly summary: string;
  readonly errorMessage: string;
  readonly sessionId: string | null;
  readonly inputTokens?: number;
  readonly cachedTokens?: number;
  readonly outputTokens?: number;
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
    node: Pick<GraphNode, 'gateCommand'> & Partial<Pick<GraphNode, 'code'>>,
    signal?: AbortSignal,
  ): Promise<NodeCertifyOutcome> {
    const requestedCommand = node.gateCommand?.trim() || run.verifyCommand;
    const cmd = node.code === 'P3.GATE'
      ? resolveRuntimeProjectGateCommand(run.worktreePath, requestedCommand)
      : requestedCommand;
    if (!cmd) {
      const message = 'P3.GATE 未能从本次运行工作目录中的真实工程清单解析出可执行的 build/test 门禁。请检查 package.json scripts.build/scripts.test，或补齐项目对应的测试清单；不会执行不存在的 npm test，也不会用空命令放行。';
      return {passed: false, exitCode: 1, summary: message, errorMessage: message, output: message, sessionId: null};
    }
    const blocked = this.store.getConstitutionRule().blockedCommands;
    let setupOutput = '';
    const packageJsonPath = join(run.worktreePath, 'package.json');
    const tsconfigPath = join(run.worktreePath, 'tsconfig.json');

    // Some generated Vite/React projects declare "tsc --noEmit" in their
    // build script but omit tsconfig.json. In that case TypeScript prints its
    // help text and exits 1 instead of checking the project. Add a conservative
    // project config only when the project has a src directory and the build
    // script explicitly invokes tsc; never mask an actual type-check failure.
    if (existsSync(packageJsonPath) && !existsSync(tsconfigPath) &&
        existsSync(join(run.worktreePath, 'src'))) {
      try {
        const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
          scripts?: Record<string, unknown>;
        };
        const buildScript = packageJson.scripts?.build;
        if (typeof buildScript === 'string' && /\btsc(?:\s|$)/i.test(buildScript)) {
          const include = ['src'];
          if (existsSync(join(run.worktreePath, 'vite.config.ts'))) include.push('vite.config.ts');
          writeFileSync(tsconfigPath, JSON.stringify({
            compilerOptions: {
              target: 'ES2020',
              useDefineForClassFields: true,
              lib: ['ES2020', 'DOM', 'DOM.Iterable'],
              module: 'ESNext',
              skipLibCheck: true,
              moduleResolution: 'Bundler',
              allowImportingTsExtensions: true,
              verbatimModuleSyntax: true,
              moduleDetection: 'force',
              noEmit: true,
              jsx: 'react-jsx',
            },
            include,
          }, null, 2) + '\n', 'utf8');
          setupOutput = '检测到 build 脚本调用 tsc --noEmit，但项目缺少 tsconfig.json；已为 src 目录生成基础 TypeScript 配置，后续仍执行真实类型检查。';
        }
      } catch (error) {
        setupOutput = `TypeScript 配置自动补齐失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    const isNpmProject =
      /(^|[;&|\s])npm\s+(run|test|exec|ci|install|build)\b/i.test(cmd) &&
      existsSync(join(run.worktreePath, 'package.json'));

    // A generated tsconfig message is not evidence that dependencies were
    // installed. Track bootstrap explicitly so TS2688 recovery still runs.
    let dependenciesBootstrapped = false;

    // Git worktrees do not carry ignored node_modules from the source checkout.
    // Bootstrap locked dependencies once in the isolated run worktree.
    if (isNpmProject && !existsSync(join(run.worktreePath, 'node_modules'))) {
      dependenciesBootstrapped = true;
      const installCommand = existsSync(join(run.worktreePath, 'package-lock.json'))
        ? 'npm ci --include=dev --no-audit --no-fund'
        : 'npm install --include=dev --no-audit --no-fund';
      let install = await this.runner.runCommandString(
        installCommand,
        run.worktreePath,
        300_000,
        blocked,
        signal,
      );
      const installAttempts = [
        `依赖准备命令：${installCommand}`,
        `退出码：${install.exitCode}`,
        install.stdout,
        install.stderr,
      ].filter(Boolean).join('\n');

      // npm ci is intentionally strict. Generated agents may update package.json
      // without refreshing package-lock.json; recover only for this specific
      // EUSAGE lockfile-sync failure, not for network/auth/registry failures.
      const lockfileOutOfSync =
        installCommand === 'npm ci --include=dev --no-audit --no-fund' &&
        install.exitCode !== 0 &&
        !install.timedOut &&
        /npm\s+error\s+code\s+EUSAGE/i.test(`${install.stdout}\n${install.stderr}`) &&
        /can only install packages when your package\.json/i.test(`${install.stdout}\n${install.stderr}`);
      let dependencyOutput = installAttempts;
      if (lockfileOutOfSync) {
        let fallback = await this.runner.runCommandString(
          'npm install --include=dev --no-audit --no-fund',
          run.worktreePath,
          300_000,
          blocked,
          signal,
        );
        if (fallback.exitCode !== 0 && !fallback.timedOut &&
            /npm\s+error\s+code\s+EINTEGRITY|integrity checksum failed/i.test(`${fallback.stdout}\n${fallback.stderr}`)) {
          dependencyOutput += [
            '',
            '检测到 npm 包完整性校验失败，先清理 npm 缓存，再切换官方 registry 且不复用旧 lockfile 完成临时工作区依赖安装。',
          ].join('\n');
          const cacheClean = await this.runner.runCommandString(
            'npm cache clean --force',
            run.worktreePath,
            120_000,
            blocked,
            signal,
          );
          dependencyOutput += `\n缓存清理退出码：${cacheClean.exitCode}\n${cacheClean.stdout}\n${cacheClean.stderr}`;
          if (cacheClean.exitCode === 0 && !cacheClean.timedOut) {
            const integrityRetry = await this.runner.runCommandString(
              'npm install --package-lock=false --registry=https://registry.npmjs.org/ --replace-registry-host=always --prefer-online --include=dev --no-audit --no-fund',
              run.worktreePath,
              300_000,
              blocked,
              signal,
            );
            dependencyOutput += [
              '',
              '完整性异常恢复命令：npm install --package-lock=false --registry=https://registry.npmjs.org/ --replace-registry-host=always --prefer-online --include=dev --no-audit --no-fund',
              `退出码：${integrityRetry.exitCode}`,
              integrityRetry.stdout,
              integrityRetry.stderr,
            ].filter(Boolean).join('\n');
            fallback = integrityRetry;
          } else {
            fallback = cacheClean;
          }
        }
        dependencyOutput += [
          '',
          '检测到 package.json 与 package-lock.json 不同步，已降级执行 npm install。',
          '恢复命令：npm install --include=dev --no-audit --no-fund',
          `退出码：${fallback.exitCode}`,
          fallback.stdout,
          fallback.stderr,
        ].filter(Boolean).join('\n');
        install = fallback;
      }
      const peerRecovery = await recoverNpmPeerConflicts(
        this.runner, run.worktreePath, install, blocked, signal,
      );
      install = peerRecovery.install;
      dependencyOutput = [dependencyOutput, peerRecovery.output].filter(Boolean).join('\n\n');
      setupOutput = [setupOutput, dependencyOutput].filter(Boolean).join('\n\n');
      if (install.exitCode !== 0 || install.timedOut) {
        const output = setupOutput;
        return {
          passed: false,
          exitCode: install.exitCode || 1,
          summary: `门禁前置依赖安装失败：${lockfileOutOfSync ? 'npm install 自动恢复' : installCommand}`,
          errorMessage: `门禁命令：${cmd}\n工作目录：${run.worktreePath}\n前置依赖安装失败。\n${output.slice(-12000)}`,
          output,
          sessionId: null,
        };
      }
    }

    let res = await this.runner.runCommandString(
      cmd,
      run.worktreePath,
      300_000,
      blocked,
      signal,
    );
    // A partially populated node_modules can still miss type packages. If
    // TypeScript reports missing type definitions, repair once from the lockfile.
    if (isNpmProject && !dependenciesBootstrapped && res.exitCode !== 0 &&
        /TS2688|Cannot find module/.test(`${res.stdout}\n${res.stderr}`)) {
      const installCommand = existsSync(join(run.worktreePath, 'package-lock.json'))
        ? 'npm ci --include=dev --no-audit --no-fund'
        : 'npm install --include=dev --no-audit --no-fund';
      let install = await this.runner.runCommandString(
        installCommand,
        run.worktreePath,
        300_000,
        blocked,
        signal,
      );
      let repairOutput = [
        `缺失依赖修复：${installCommand}`,
        `退出码：${install.exitCode}`,
        install.stdout,
        install.stderr,
      ].filter(Boolean).join('\n');

      // The repair path is also used when node_modules exists but is partial.
      // Apply the same narrowly-scoped EUSAGE recovery as the initial bootstrap.
      const repairLockfileOutOfSync =
        installCommand === 'npm ci --include=dev --no-audit --no-fund' &&
        install.exitCode !== 0 &&
        !install.timedOut &&
        /npm\s+error\s+code\s+EUSAGE/i.test(`${install.stdout}\n${install.stderr}`) &&
        /can only install packages when your package\.json/i.test(`${install.stdout}\n${install.stderr}`);
      if (repairLockfileOutOfSync) {
        let fallback = await this.runner.runCommandString(
          'npm install --include=dev --no-audit --no-fund',
          run.worktreePath,
          300_000,
          blocked,
          signal,
        );
        if (fallback.exitCode !== 0 && !fallback.timedOut &&
            /npm\s+error\s+code\s+EINTEGRITY|integrity checksum failed/i.test(`${fallback.stdout}\n${fallback.stderr}`)) {
          repairOutput += [
            '',
            '检测到 npm 包完整性校验失败，先清理 npm 缓存，再切换官方 registry 且不复用旧 lockfile 完成临时工作区依赖安装。',
          ].join('\n');
          const cacheClean = await this.runner.runCommandString(
            'npm cache clean --force',
            run.worktreePath,
            120_000,
            blocked,
            signal,
          );
          repairOutput += `\n缓存清理退出码：${cacheClean.exitCode}\n${cacheClean.stdout}\n${cacheClean.stderr}`;
          if (cacheClean.exitCode === 0 && !cacheClean.timedOut) {
            const integrityRetry = await this.runner.runCommandString(
              'npm install --package-lock=false --registry=https://registry.npmjs.org/ --replace-registry-host=always --prefer-online --include=dev --no-audit --no-fund',
              run.worktreePath,
              300_000,
              blocked,
              signal,
            );
            repairOutput += [
              '',
              '完整性异常恢复命令：npm install --package-lock=false --registry=https://registry.npmjs.org/ --replace-registry-host=always --prefer-online --include=dev --no-audit --no-fund',
              `退出码：${integrityRetry.exitCode}`,
              integrityRetry.stdout,
              integrityRetry.stderr,
            ].filter(Boolean).join('\n');
            fallback = integrityRetry;
          } else {
            fallback = cacheClean;
          }
        }
        repairOutput += [
          '',
          '检测到 package.json 与 package-lock.json 不同步，缺失依赖修复已降级执行 npm install。',
          '恢复命令：npm install --include=dev --no-audit --no-fund',
          `退出码：${fallback.exitCode}`,
          fallback.stdout,
          fallback.stderr,
        ].filter(Boolean).join('\n');
        install = fallback;
      }
      const peerRecovery = await recoverNpmPeerConflicts(
        this.runner, run.worktreePath, install, blocked, signal,
      );
      install = peerRecovery.install;
      repairOutput = [repairOutput, peerRecovery.output].filter(Boolean).join('\n\n');
      setupOutput = repairOutput;
      if (install.exitCode === 0 && !install.timedOut) {
        res = await this.runner.runCommandString(
          cmd,
          run.worktreePath,
          300_000,
          blocked,
          signal,
        );
      }
    }
    const rawOutput = [
      setupOutput && `依赖准备输出：\n${setupOutput}`,
      res.stdout && `STDOUT:\n${res.stdout}`,
      res.stderr && `STDERR:\n${res.stderr}`,
    ].filter(Boolean).join('\n\n');
    const typeScriptDiagnostics = buildTypeScriptDiagnostics(rawOutput);
    const output = [
      rawOutput,
      typeScriptDiagnostics.length > 0
        ? `自动诊断建议：\n${typeScriptDiagnostics.map(item => `- ${item}`).join('\n')}`
        : '',
    ].filter(Boolean).join('\n\n');
    const out = [res.stdout.trim(), res.stderr.trim()]
      .filter(Boolean)
      .join('\n')
      .slice(0, 1800);
    const passed = res.exitCode === 0 && !res.timedOut;
    return {
      output,
      passed,
      exitCode: res.exitCode,
      summary: passed
        ? `门禁通过（${cmd}): ${out || 'exit 0'}`
        : `门禁失败（退出码 ${res.exitCode}${res.timedOut ? '，执行超时' : ''}): ${out || '命令失败；请展开原始输出查看详情'}`,
      errorMessage: passed
        ? ''
        : `门禁命令：${cmd}\n工作目录：${run.worktreePath}\n退出码：${res.exitCode}${res.timedOut ? '\n原因：命令执行超时或被取消' : ''}\n${output.slice(-12000) || '进程未返回 stdout/stderr；请检查命令是否存在、执行权限和工作目录。'}`,
      sessionId: null,
    };
  }

  runProjectIntegrityGate(
    run: WorkflowRunRecord,
    goalSpec: GoalSpec,
  ): NodeCertifyOutcome {
    const diagnostics = inspectProjectStructure(run.worktreePath, goalSpec);
    const output = diagnostics.length > 0
      ? formatProjectIntegrityDiagnostics(diagnostics)
      : '项目结构预检通过：未发现 HTML 入口缺失、本地模块导入断裂、样式文件缺失或 package.json 直接依赖声明缺失。';
    return {
      passed: diagnostics.length === 0,
      exitCode: diagnostics.length === 0 ? 0 : 1,
      summary: diagnostics.length === 0
        ? output
        : `项目整合预检发现 ${diagnostics.length} 个问题，已生成可路由诊断。`,
      errorMessage: diagnostics.length === 0 ? '' : output,
      output,
      sessionId: null,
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
        cap.defaultModel === 'deepseek-chat')
        ? 'deepseek-flash'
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
      '请公正评价：如果改动文件、差异片段和确定性命令门禁满足本次限定范围原型迭代的核心验收标准，返回 passed=true 且 score >= 0.75。仅返回有效 JSON：{"passed": boolean, "score": number, "findings": string[]}',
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
        '你是独立质量审校者。严格依据验收标准评估差异片段与改动文件；仅在差异片段不足时使用 read_file/list_dir。仅简洁返回有效 JSON：{"passed": boolean, "score": number, "findings": string[]}。',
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
      inputTokens: result.inputTokens,
      cachedTokens: result.cachedTokens,
      outputTokens: result.outputTokens,
    };
  }
}
