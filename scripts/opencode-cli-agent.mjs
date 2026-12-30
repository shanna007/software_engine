#!/usr/bin/env node
/**
 * opencode-cli-agent.mjs — 原生 CLI Agent 线程（OpenCode CLI）包装器。
 *
 * 供编排器 `agent-coder` 执行桥通过 ORCH_AGENT_CMD 调用：
 *   ORCH_AGENT_CMD=node <repo>/scripts/opencode-cli-agent.mjs
 *
 * 契约（与 executeAgentCoder 对齐）：
 *   - `--version`：打印版本并退出（健康检查 / API /api/agent-engine/health 使用）；
 *   - 否则：从 stdin 读取完整任务提示词，转成 `opencode run --format json --auto -m <model> <prompt>`，
 *     在 cwd（隔离 git worktree）里以原生 CLI 线程执行（完整工具调用轨迹、会话记录），
 *     stdout/stderr 原样透传给执行桥做流式会话块与尾部摘要，退出码原样透传。
 *
 * 环境变量：
 *   OPENCODE_CLI_PATH   显式指定 opencode-cli 可执行文件
 *   OPENCODE_CLI_CMD    完整命令前缀（空格分隔，如 "node fake-cli.mjs"，便于离线夹具测试）
 *   OPENCODE_CLI_MODEL  模型（默认 opencode-go/deepseek-v4.1-flash；也接受 --model 参数）
 *   OPENCODE_CLI_ARGS   追加到 opencode run 的额外参数（空格分隔）
 */
import {spawn} from 'node:child_process';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const VERSION = 'opencode-cli-agent 1.0.0 (native CLI agent thread · OpenCode CLI)';
const argv = process.argv.slice(2);

if (argv.includes('--version') || argv.includes('-v')) {
  console.log(VERSION);
  process.exit(0);
}

function findCli() {
  const envCmd = process.env['OPENCODE_CLI_CMD']?.trim();
  if (envCmd) {
    const parts = envCmd.split(/\s+/).filter(Boolean);
    return {command: parts[0], prefix: parts.slice(1)};
  }
  const explicit = process.env['OPENCODE_CLI_PATH']?.trim();
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.platform === 'win32') {
    const local = process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local');
    candidates.push(join(local, 'Programs', 'ai.opencode.desktop', 'opencode-cli.exe'));
    const appData = process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming');
    const runeDir = join(appData, 'rune-opencode.stable', 'cli');
    try {
      if (existsSync(runeDir)) {
        for (const ver of readdirSync(runeDir)) {
          const dir = join(runeDir, ver);
          for (const exe of readdirSync(dir)) {
            if (/^opencode-cli(\.exe)?$/i.test(exe)) candidates.push(join(dir, exe));
          }
        }
      }
    } catch {
      // 忽略目录不可读
    }
  }
  candidates.push('opencode-cli', 'opencode');
  const found = candidates.find(candidate => candidate === 'opencode-cli' || candidate === 'opencode' || existsSync(candidate));
  if (!found) {
    return null;
  }
  return {command: found, prefix: []};
}

function readStdin() {
  return new Promise((resolveStdin, rejectStdin) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => { data += chunk; });
    process.stdin.on('end', () => resolveStdin(data));
    process.stdin.on('error', rejectStdin);
  });
}

function optionValue(args, name) {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === name && args[i + 1]) return args[i + 1];
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return '';
}

async function main() {
  const cli = findCli();
  if (!cli) {
    console.error('未找到 opencode-cli：请设置 OPENCODE_CLI_PATH，或安装 OpenCode 桌面端（含 opencode-cli.exe）。');
    process.exit(127);
  }
  let model = optionValue(argv, '--model') || process.env['OPENCODE_CLI_MODEL']?.trim() || 'opencode-go/deepseek-v4.1-flash';
  if (!model.includes('/')) model = `opencode-go/${model}`;
  const prompt = (await readStdin()).trim();
  if (!prompt) {
    console.error('opencode-cli-agent: 未从 stdin 读取到任务提示词。');
    process.exit(2);
  }
  const extraArgs = (process.env['OPENCODE_CLI_ARGS'] ?? '').split(/\s+/).filter(Boolean);
  const args = [
    ...cli.prefix,
    'run', '--format', 'json', '--auto', '--model', model,
    ...extraArgs,
    prompt,
  ];
  const child = spawn(cli.command, args, {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: process.env,
  });
  child.stdout.on('data', chunk => process.stdout.write(chunk));
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  const forward = signal => {
    try { child.kill(signal); } catch { /* ignore */ }
  };
  process.on('SIGTERM', () => forward('SIGTERM'));
  process.on('SIGINT', () => forward('SIGINT'));
  child.on('error', error => {
    console.error(`opencode-cli-agent: 无法启动 ${cli.command}：${error.message}`);
    process.exit(127);
  });
  child.on('close', (code, signal) => {
    process.exit(code ?? (signal ? 1 : 0));
  });
}

main().catch(error => {
  console.error(`opencode-cli-agent: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
