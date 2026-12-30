/**
 * 本机编码 CLI 探测（bpq engines 与 /api/agent-engine/health 的本地补充）。
 *
 * 只做只读探测：对候选项运行 `<command> --version`（带超时），返回是否可用与版本首行。
 * 通过环境变量 `BPQ_CLI_CANDIDATES_JSON` 可注入候选列表做离线回归（见 verify/bpq-cli.verify.ts），
 * `BPQ_CLI_PROBE_TIMEOUT_MS` 可调探测超时（默认 5000）。
 */
import {existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

export interface CliAgentCandidate {
  readonly id: string;
  readonly label: string;
  readonly wrapper: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly envPathKey?: string;
  /** 常见安装位置（不存在则继续尝试 PATH）。 */
  readonly paths?: readonly string[];
}

export interface DetectedCliAgent {
  readonly id: string;
  readonly label: string;
  readonly wrapper: string;
  readonly available: boolean;
  readonly command: string;
  readonly version: string;
  readonly note: string;
}

export function defaultCliAgents(env: NodeJS.ProcessEnv = process.env): readonly CliAgentCandidate[] {
  const local = env['LOCALAPPDATA'] ?? '';
  const appData = env['APPDATA'] ?? '';
  const home = env['USERPROFILE'] ?? env['HOME'] ?? '';
  const win = (base: string, parts: string[]): string => (base ? [base, ...parts].join('\\') : '');
  return [
    {
      id: 'opencode', label: 'OpenCode CLI', wrapper: 'scripts/opencode-cli-agent.mjs',
      command: 'opencode-cli', args: ['--version'], envPathKey: 'OPENCODE_CLI_PATH',
      paths: [
        win(local, ['Programs', 'ai.opencode.desktop', 'opencode-cli.exe']),
        win(appData, ['npm', 'opencode-cli.cmd']),
      ].filter(Boolean),
    },
    {
      id: 'claude', label: 'Claude Code', wrapper: 'scripts/claude-cli-agent.mjs',
      command: 'claude', args: ['--version'], envPathKey: 'CLAUDE_CLI_PATH',
      paths: [
        win(home, ['.local', 'bin', 'claude.exe']),
        win(home, ['.claude', 'local', 'claude.exe']),
        win(local, ['Programs', 'claude', 'claude.exe']),
        win(home, ['.local', 'bin', 'claude']),
      ].filter(Boolean),
    },
    {
      id: 'codex', label: 'OpenAI Codex CLI', wrapper: 'scripts/codex-cli-agent.mjs',
      command: 'codex', args: ['--version'], envPathKey: 'CODEX_CLI_PATH',
      paths: [
        win(local, ['Programs', 'codex', 'codex.exe']),
        win(home, ['.codex', 'bin', 'codex.exe']),
        win(home, ['.local', 'bin', 'codex.exe']),
        win(home, ['.local', 'bin', 'codex']),
      ].filter(Boolean),
    },
    {
      id: 'gemini', label: 'Gemini CLI', wrapper: 'scripts/gemini-cli-agent.mjs',
      command: 'gemini', args: ['--version'], envPathKey: 'GEMINI_CLI_PATH',
      paths: [
        win(home, ['.local', 'bin', 'gemini.exe']),
        win(appData, ['npm', 'gemini.cmd']),
      ].filter(Boolean),
    },
    {id: 'cursor-agent', label: 'Cursor Agent', wrapper: '—', command: 'cursor-agent', args: ['--version'], paths: [win(local, ['Programs', 'cursor', 'cursor-agent.exe'])].filter(Boolean)},
    {id: 'qwen', label: 'Qwen Code', wrapper: '—', command: 'qwen', args: ['--version'], paths: [win(appData, ['npm', 'qwen.cmd'])].filter(Boolean)},
    {id: 'kimi', label: 'Kimi Code CLI', wrapper: '—', command: 'kimi', args: ['--version'], paths: [win(home, ['.local', 'bin', 'kimi.exe'])].filter(Boolean)},
    {id: 'copilot', label: 'GitHub Copilot CLI', wrapper: '—', command: 'copilot', args: ['--version'], paths: [win(appData, ['npm', 'copilot.cmd'])].filter(Boolean)},
    {id: 'aider', label: 'Aider', wrapper: '—', command: 'aider', args: ['--version']},
    {id: 'goose', label: 'Goose', wrapper: '—', command: 'goose', args: ['--version']},
    {id: 'amp', label: 'Amp', wrapper: '—', command: 'amp', args: ['--version']},
    {id: 'crush', label: 'Crush', wrapper: '—', command: 'crush', args: ['--version']},
  ];
}

function candidateList(env: NodeJS.ProcessEnv): readonly CliAgentCandidate[] {
  const override = env['BPQ_CLI_CANDIDATES_JSON']?.trim();
  if (!override) return defaultCliAgents(env);
  try {
    const parsed = JSON.parse(override) as Array<Record<string, unknown>>;
    if (!Array.isArray(parsed)) return defaultCliAgents(env);
    return parsed
      .filter(item => item && typeof item.id === 'string' && typeof item.command === 'string')
      .map(item => ({
        id: String(item['id']),
        label: String(item['label'] ?? item['id']),
        wrapper: String(item['wrapper'] ?? '—'),
        command: String(item['command']),
        args: Array.isArray(item['args']) ? (item['args'] as unknown[]).map(String) : ['--version'],
        ...(typeof item['envPathKey'] === 'string' ? {envPathKey: item['envPathKey']} : {}),
        ...(Array.isArray(item['paths']) ? {paths: (item['paths'] as unknown[]).map(String)} : {}),
      }));
  } catch {
    return defaultCliAgents(env);
  }
}

interface SpawnAttempt {
  command: string;
  shell: boolean;
  result?: ReturnType<typeof spawnSync> & {error?: NodeJS.ErrnoException};
}

function trySpawn(command: string, args: readonly string[], viaShell: boolean, env: NodeJS.ProcessEnv, timeout: number): SpawnAttempt {
  const options = {
    encoding: 'utf8' as const,
    timeout,
    windowsHide: true,
    env: {...process.env, ...env},
    stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
  };
  const result = (viaShell
    ? spawnSync(process.env['ComSpec'] ?? 'cmd.exe', ['/d', '/s', '/c', `"${command}" ${args.join(' ')}`], options)
    : spawnSync(command, [...args], options)) as ReturnType<typeof spawnSync> & {error?: NodeJS.ErrnoException};
  return {command, shell: viaShell, result};
}

function resolveAndRun(candidate: CliAgentCandidate, env: NodeJS.ProcessEnv, timeout: number): SpawnAttempt | null {
  const explicit = candidate.envPathKey ? env[candidate.envPathKey]?.trim() : '';
  if (explicit) {
    if (!existsSync(explicit)) return null;
    const shell = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(explicit);
    return trySpawn(explicit, candidate.args, shell, env, timeout);
  }
  for (const candidatePath of candidate.paths ?? []) {
    if (!existsSync(candidatePath)) continue;
    const viaShell = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(candidatePath);
    return trySpawn(candidatePath, candidate.args, viaShell, env, timeout);
  }
  const names = [candidate.command];
  if (process.platform === 'win32' && !/[\\/]/.test(candidate.command) && !/\.(?:exe|cmd|bat)$/i.test(candidate.command)) {
    names.push(`${candidate.command}.exe`, `${candidate.command}.cmd`);
  }
  let last: SpawnAttempt | null = null;
  for (const name of names) {
    const shell = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(name);
    const attempt = trySpawn(name, candidate.args, shell, env, timeout);
    last = attempt;
    if (attempt.result?.error?.code !== 'ENOENT') return attempt;
  }
  return last;
}

export function detectCliAgents(env: NodeJS.ProcessEnv = process.env): DetectedCliAgent[] {
  const timeout = Number(env['BPQ_CLI_PROBE_TIMEOUT_MS'] ?? '') || 5000;
  return candidateList(env).map(candidate => {
    const base = {id: candidate.id, label: candidate.label, wrapper: candidate.wrapper, command: candidate.command};
    const attempt = resolveAndRun(candidate, env, timeout);
    if (!attempt) {
      return {...base, available: false, version: '', note: '路径不存在'};
    }
    const result = attempt.result;
    if (!result || result.error) {
      const code = result?.error?.code ?? '';
      return {...base, available: false, version: '', note: code === 'ENOENT' ? '未安装或不在 PATH' : String(result?.error?.message ?? '探测失败').slice(0, 80)};
    }
    const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(line => line.length > 0) ?? '';
    const version = text.slice(0, 100);
    const available = result.status === 0 || /^v?\d+\.\d+(?:\.\d+)?\b/u.test(text);
    return {
      ...base,
      available,
      version: available ? version : '',
      note: available ? '' : `未安装或不在 PATH（--version 退出码 ${result.status ?? '未知'}）`,
    };
  });
}
