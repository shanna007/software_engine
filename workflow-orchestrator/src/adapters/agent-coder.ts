import {spawn, type ChildProcess} from 'node:child_process';
import {resolve} from 'node:path';
import {resolveAgentRolesDir} from '../engines/agent-prompt.ts';
import {OrchestratorError} from '../shared/errors.ts';

export interface AgentCoderConfig {
  command: string;
  model?: string;
  concurrency: number;
  timeoutMs: number;
  rolesDir: string;
  preflightEnabled: boolean;
}

export function getAgentCoderConfig(
  env: NodeJS.ProcessEnv = process.env,
): AgentCoderConfig {
  const command = env['ORCH_AGENT_CMD']?.trim() ||
    'claude -p --dangerously-skip-permissions';
  const configuredConcurrency = Number.parseInt(
    env['ORCH_AGENT_CONCURRENCY'] ?? '',
    10,
  );
  const configuredTimeout = Number.parseInt(
    env['ORCH_AGENT_TIMEOUT_MS'] ?? '',
    10,
  );
  const model = env['ORCH_AGENT_MODEL']?.trim();
  return {
    command,
    ...(model ? {model} : {}),
    concurrency: Number.isFinite(configuredConcurrency)
      ? Math.max(1, configuredConcurrency)
      : 1,
    timeoutMs: Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? configuredTimeout
      : 1_800_000,
    rolesDir: resolveAgentRolesDir(env['ORCH_AGENT_ROLES_DIR']),
    preflightEnabled: env['ORCH_AGENT_PREFLIGHT'] !== '0',
  };
}

export function parseCommandLine(cmd: string): {
  executable: string;
  args: string[];
} {
  const tokens: string[] = [];
  let current = '';
  let quoted: '"' | "'" | null = null;
  let inToken = false;
  for (let index = 0; index < cmd.length; index += 1) {
    const char = cmd[index]!;
    if (quoted) {
      if (char === '\\' && quoted === '"' && index + 1 < cmd.length) {
        const next = cmd[index + 1]!;
        if (next === '"' || next === '\\') {
          current += next;
          index += 1;
          continue;
        }
      }
      if (char === quoted) {
        quoted = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quoted = char;
      inToken = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }
    current += char;
    inToken = true;
  }
  if (quoted) {
    throw new OrchestratorError(
      'VALIDATION_ERROR',
      `智能体命令存在未闭合引号：${cmd}`,
    );
  }
  if (inToken) {
    tokens.push(current);
  }
  if (tokens.length === 0 || !tokens[0]) {
    throw new OrchestratorError('VALIDATION_ERROR', '智能体命令不能为空。');
  }
  return {executable: tokens[0]!, args: tokens.slice(1)};
}

export interface AgentEngineHealthResult {
  available: boolean;
  command: string;
  executable: string;
  version?: string;
  reason?: string;
  checkedAt: string;
  config: {
    concurrency: number;
    timeoutMs: number;
    rolesDir: string;
    model?: string;
    preflightEnabled: boolean;
  };
}

export async function checkAgentEngineHealth(
  env: NodeJS.ProcessEnv = process.env,
): Promise<AgentEngineHealthResult> {
  const config = getAgentCoderConfig(env);
  let parsed: ReturnType<typeof parseCommandLine>;
  try {
    parsed = parseCommandLine(config.command);
  } catch (error) {
    return healthUnavailable(config, '', errorMessage(error));
  }
  const args = [...parsed.args];
  if (
    parsed.executable.toLowerCase() === 'node' &&
    args[0] &&
    !args[0].startsWith('-')
  ) {
    args.push('--version');
  } else {
    args.length = 0;
    args.push('--version');
  }

  const checkedAt = new Date().toISOString();
  return new Promise(resolveHealth => {
    let child: ChildProcess;
    let output = '';
    let finished = false;
    const finish = (result: AgentEngineHealthResult): void => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      resolveHealth(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // 进程可能已结束。
      }
      finish(healthUnavailable(config, parsed.executable,
        `健康检查超时（5 秒）。请检查 ORCH_AGENT_CMD 配置，并通过 GET /api/agent-engine/health 查看执行引擎状态。`));
    }, 5_000);

    try {
      child = spawn(parsed.executable, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
        windowsHide: true,
      });
    } catch (error) {
      finish(healthUnavailable(config, parsed.executable,
        `无法启动编码智能体命令：${errorMessage(error)}。请检查 ORCH_AGENT_CMD 配置，并通过 GET /api/agent-engine/health 查看执行引擎状态。`));
      return;
    }
    child.stdout?.setEncoding('utf8').on('data', chunk => {
      output += String(chunk);
    });
    child.stderr?.setEncoding('utf8').on('data', chunk => {
      output += String(chunk);
    });
    child.once('error', error => finish(healthUnavailable(
      config,
      parsed.executable,
      `编码智能体命令不可用：${error.message}。请检查 ORCH_AGENT_CMD 配置，并通过 GET /api/agent-engine/health 查看执行引擎状态。`,
    )));
    child.once('close', code => {
      const version = output.trim().split(/\r?\n/).find(line => line.trim())?.trim();
      if (code === 0 && version) {
        finish({
          available: true,
          command: config.command,
          executable: parsed.executable,
          version,
          checkedAt,
          config: healthConfig(config),
        });
      } else {
        finish(healthUnavailable(
          config,
          parsed.executable,
          `编码智能体健康检查失败（退出码 ${code ?? '未知'}）。请检查 ORCH_AGENT_CMD 配置，并通过 GET /api/agent-engine/health 查看执行引擎状态。${output.trim() ? ` 输出：${output.trim()}` : ''}`,
        ));
      }
    });
  });
}

function healthConfig(config: AgentCoderConfig): AgentEngineHealthResult['config'] {
  return {
    concurrency: config.concurrency,
    timeoutMs: config.timeoutMs,
    rolesDir: config.rolesDir,
    ...(config.model ? {model: config.model} : {}),
    preflightEnabled: config.preflightEnabled,
  };
}

function healthUnavailable(
  config: AgentCoderConfig,
  executable: string,
  reason: string,
): AgentEngineHealthResult {
  return {
    available: false,
    command: config.command,
    executable,
    reason,
    checkedAt: new Date().toISOString(),
    config: healthConfig(config),
  };
}

export class RunConcurrencyLimiter {
  private readonly activeByRun = new Map<string, number>();
  private readonly queues = new Map<
    string,
    Array<{
      resolve: (release: () => void) => void;
      reject: (error: Error) => void;
      signal?: AbortSignal;
      abortHandler?: () => void;
    }>
  >();

  async acquire(
    runId: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<() => void> {
    if (signal?.aborted) {
      throw abortError();
    }
    const maxActive = Math.max(1, Math.floor(limit) || 1);
    const active = this.activeByRun.get(runId) ?? 0;
    if (active < maxActive) {
      this.activeByRun.set(runId, active + 1);
      return this.createRelease(runId);
    }
    return new Promise((resolvePermit, rejectPermit) => {
      const entry: {
        resolve: (release: () => void) => void;
        reject: (error: Error) => void;
        signal?: AbortSignal;
        abortHandler?: () => void;
      } = {resolve: resolvePermit, reject: rejectPermit};
      if (signal) {
        entry.signal = signal;
        entry.abortHandler = () => {
          const queue = this.queues.get(runId);
          if (queue) {
            const index = queue.indexOf(entry);
            if (index >= 0) {
              queue.splice(index, 1);
            }
            if (queue.length === 0) {
              this.queues.delete(runId);
            }
          }
          rejectPermit(abortError());
        };
        signal.addEventListener('abort', entry.abortHandler, {once: true});
      }
      const queue = this.queues.get(runId) ?? [];
      queue.push(entry);
      this.queues.set(runId, queue);
    });
  }

  private createRelease(runId: string): () => void {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const queue = this.queues.get(runId);
      while (queue?.length) {
        const next = queue.shift()!;
        if (next.signal?.aborted) {
          next.signal.removeEventListener('abort', next.abortHandler!);
          next.reject(abortError());
          continue;
        }
        if (next.signal && next.abortHandler) {
          next.signal.removeEventListener('abort', next.abortHandler);
        }
        next.resolve(this.createRelease(runId));
        return;
      }
      if (queue?.length === 0) {
        this.queues.delete(runId);
      }
      const active = this.activeByRun.get(runId) ?? 0;
      if (active <= 1) {
        this.activeByRun.delete(runId);
      } else {
        this.activeByRun.set(runId, active - 1);
      }
    };
  }
}

export interface AgentCoderExecutionRequest {
  runId: string;
  worktreePath: string;
  prompt: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  concurrency?: number;
  onChunk?: (stream: 'stdout' | 'stderr', chunk: string) => void;
}

export interface AgentCoderExecutionResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
  commandSummary: string;
  errorMessage?: string;
}

export async function executeAgentCoder(
  req: AgentCoderExecutionRequest,
  limiter = new RunConcurrencyLimiter(),
): Promise<AgentCoderExecutionResult> {
  const startedAt = Date.now();
  const env = {...process.env, ...req.env};
  const config = getAgentCoderConfig(env);
  let parsed: ReturnType<typeof parseCommandLine>;
  try {
    parsed = parseCommandLine(config.command);
  } catch (error) {
    return failedResult(startedAt, config.command, errorMessage(error));
  }
  const args = [...parsed.args];
  if (config.model) {
    args.push('--model', config.model);
  }
  const commandSummary = [parsed.executable, ...args].join(' ');
  let release: (() => void) | undefined;
  try {
    release = await limiter.acquire(
      req.runId,
      req.concurrency ?? config.concurrency,
      req.signal,
    );
  } catch (error) {
    return {
      ...failedResult(startedAt, commandSummary, errorMessage(error)),
      aborted: req.signal?.aborted ?? false,
    };
  }

  try {
    return await runAgentProcess(req, env, parsed.executable, args, commandSummary, startedAt,
      req.timeoutMs ?? config.timeoutMs);
  } finally {
    release();
  }
}

function runAgentProcess(
  req: AgentCoderExecutionRequest,
  env: NodeJS.ProcessEnv,
  executable: string,
  args: string[],
  commandSummary: string,
  startedAt: number,
  timeoutMs: number,
): Promise<AgentCoderExecutionResult> {
  return new Promise(resolveResult => {
    let child: ChildProcess;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let finished = false;
    let killTimer: NodeJS.Timeout | undefined;
    const finish = (result: AgentCoderExecutionResult): void => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timeoutTimer);
      if (killTimer) {
        // 主进程先退出时，仍需清理忽略 SIGTERM 的后代，不能只撤销强杀计时器。
        if (aborted || timedOut) killProcessTree(child, true);
        clearTimeout(killTimer);
      }
      req.signal?.removeEventListener('abort', abortHandler);
      resolveResult(result);
    };
    const terminate = (kind: 'timeout' | 'abort'): void => {
      if (finished) {
        return;
      }
      if (kind === 'timeout') {
        timedOut = true;
      } else {
        aborted = true;
      }
      if (child) {
        killProcessTree(child);
        killTimer = setTimeout(() => killProcessTree(child, true), 1_500);
        killTimer.unref();
      }
    };
    const abortHandler = (): void => terminate('abort');
    const timeoutTimer = setTimeout(() => terminate('timeout'), timeoutMs);
    timeoutTimer.unref();

    try {
      child = spawn(executable, args, {
        cwd: resolve(req.worktreePath),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        env,
        windowsHide: true,
      });
    } catch (error) {
      finish(failedResult(startedAt, commandSummary,
        `无法启动编码智能体：${errorMessage(error)}。请检查 ORCH_AGENT_CMD 配置，并通过 GET /api/agent-engine/health 查看执行引擎状态。`));
      return;
    }
    child.stdout?.setEncoding('utf8').on('data', chunk => {
      const text = String(chunk);
      stdout += text;
      req.onChunk?.('stdout', text);
    });
    child.stderr?.setEncoding('utf8').on('data', chunk => {
      const text = String(chunk);
      stderr += text;
      req.onChunk?.('stderr', text);
    });
    child.once('error', error => finish(failedResult(
      startedAt,
      commandSummary,
      `编码智能体 CLI 不可用：${error.message}。请检查 ORCH_AGENT_CMD 配置，并通过 GET /api/agent-engine/health 查看执行引擎状态。`,
      stdout,
      stderr,
    )));
    child.once('close', code => {
      const errorMessageText = aborted
        ? '编码任务已中止。'
        : timedOut
          ? `编码任务超过 ${timeoutMs} 毫秒，已终止。`
          : code === 0
            ? undefined
            : stderr.trim() || `编码智能体退出码为 ${code ?? '未知'}。`;
      finish({
        ok: code === 0 && !aborted && !timedOut,
        exitCode: code,
        timedOut,
        aborted,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
        commandSummary,
        ...(errorMessageText ? {errorMessage: errorMessageText} : {}),
      });
    });

    if (req.signal?.aborted) {
      terminate('abort');
    } else {
      req.signal?.addEventListener('abort', abortHandler, {once: true});
    }
    try {
      child.stdin?.write(req.prompt);
      child.stdin?.end();
    } catch (error) {
      terminate('abort');
      finish(failedResult(startedAt, commandSummary,
        `无法向编码智能体传入任务提示词：${errorMessage(error)}`, stdout, stderr));
    }
  });
}

function killProcessTree(child: ChildProcess, force = false): void {
  if (!child.pid) {
    return;
  }
  const signal: NodeJS.Signals = force ? 'SIGKILL' : 'SIGTERM';
  if (process.platform === 'win32') {
    try {
      const killer = spawn(
        'taskkill',
        ['/T', '/F', '/PID', String(child.pid)],
        {stdio: 'ignore', windowsHide: true},
      );
      killer.unref();
    } catch {
      child.kill(signal);
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

function failedResult(
  startedAt: number,
  commandSummary: string,
  errorMessageText: string,
  stdout = '',
  stderr = '',
): AgentCoderExecutionResult {
  return {
    ok: false,
    exitCode: null,
    timedOut: false,
    aborted: false,
    stdout,
    stderr,
    durationMs: Date.now() - startedAt,
    commandSummary,
    errorMessage: errorMessageText,
  };
}

function abortError(): Error {
  const error = new Error('编码任务已中止。');
  error.name = 'AbortError';
  return error;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
