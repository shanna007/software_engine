#!/usr/bin/env node
/**
 * cli-agent-core.mjs — 原生 CLI Agent 线程包装器的共享核心（Claude Code / Codex CLI / Gemini CLI …）。
 *
 * 与 scripts/opencode-cli-agent.mjs 相同的执行桥契约（agent-coder / ORCH_AGENT_CMD）：
 *   - `--version`：打印版本并退出（/api/agent-engine/health 健康检查使用）；
 *   - 否则：从 stdin 读取任务提示词，按 provider 组装参数拉起本机 CLI，stdout/stderr 原样透传
 *     （流式 JSONL / 文本事件进入会话块与 SSE），退出码原样透传；
 *   - 找不到 CLI → 打印原因并退出 127；空提示词 → 退出 2。
 *
 * 每个 provider 用环境变量覆盖：
 *   <PREFIX>_CLI_PATH    显式指定可执行文件
 *   <PREFIX>_CLI_CMD     完整命令前缀（空格分隔，如 "node fake-cli.mjs"，便于离线夹具测试）
 *   <PREFIX>_CLI_MODEL   模型（也可用 `--model <m>` 传入；默认值见各 provider）
 *   <PREFIX>_CLI_ARGS    追加到命令行的额外参数（空格分隔）
 */
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

export function optionValue(args, name) {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === name && args[i + 1]) return args[i + 1];
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return '';
}

export function readStdin() {
  return new Promise((resolveStdin, rejectStdin) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
      data += chunk;
    });
    process.stdin.on('end', () => resolveStdin(data));
    process.stdin.on('error', rejectStdin);
  });
}

function envPrefix(spec, key) {
  return process.env[`${spec.envPrefix}_CLI_${key}`]?.trim() ?? '';
}

function expandHome(path) {
  if (!path) return path;
  if (path === '~') return homedir();
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2));
  return path;
}

export function locateCli(spec) {
  const envCmd = envPrefix(spec, 'CMD');
  if (envCmd) {
    const parts = envCmd.split(/\s+/).filter(Boolean);
    return {command: parts[0], prefix: parts.slice(1)};
  }
  const explicit = expandHome(envPrefix(spec, 'PATH'));
  const candidates = [];
  if (explicit) candidates.push(explicit);
  for (const candidate of spec.candidates?.() ?? []) {
    if (candidate) candidates.push(expandHome(candidate));
  }
  for (const name of spec.binaries ?? [spec.binaryName]) {
    candidates.push(name);
    if (process.platform === 'win32') {
      candidates.push(`${name}.cmd`, `${name}.exe`);
    }
  }
  const passthrough = new Set((spec.binaries ?? [spec.binaryName]).flatMap(name => process.platform === 'win32' ? [name, `${name}.cmd`, `${name}.exe`] : [name]));
  const found = candidates.find(candidate => passthrough.has(candidate) || existsSync(candidate));
  if (!found) return null;
  return {command: found, prefix: []};
}

export async function runCliAgent(spec) {
  const argv = process.argv.slice(2);
  if (argv.includes('--version') || argv.includes('-v')) {
    console.log(spec.version);
    process.exit(0);
  }
  const cli = locateCli(spec);
  if (!cli) {
    console.error(
      `未找到 ${spec.binaryName} CLI：请设置 ${spec.envPrefix}_CLI_PATH，或安装 ${spec.label} 并加入 PATH。`,
    );
    process.exit(127);
  }
  const prompt = (await readStdin()).trim();
  if (!prompt) {
    console.error(`${spec.name}-cli-agent: 未从 stdin 读取到任务提示词。`);
    process.exit(2);
  }
  const model = optionValue(argv, '--model') || envPrefix(spec, 'MODEL') || spec.defaultModel || '';
  const extraArgs = envPrefix(spec, 'ARGS').split(/\s+/).filter(Boolean);
  const {args, stdin} = spec.buildArgs({cli, model, prompt, extraArgs, argv});
  const child = spawn(cli.command, [...cli.prefix, ...args], {
    cwd: process.cwd(),
    stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: process.env,
  });
  child.stdout.on('data', chunk => process.stdout.write(chunk));
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  const forward = signal => {
    try {
      child.kill(signal);
    } catch {
      /* ignore */
    }
  };
  process.on('SIGTERM', () => forward('SIGTERM'));
  process.on('SIGINT', () => forward('SIGINT'));
  child.on('error', error => {
    console.error(`${spec.name}-cli-agent: 无法启动 ${cli.command}：${error.message}`);
    process.exit(127);
  });
  if (stdin !== undefined && child.stdin) {
    try {
      child.stdin.write(stdin);
      child.stdin.end();
    } catch {
      /* ignore */
    }
  }
  child.on('close', code => {
    process.exit(code ?? 1);
  });
}
