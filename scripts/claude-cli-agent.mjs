#!/usr/bin/env node
/**
 * claude-cli-agent.mjs — 原生 CLI Agent 线程（Claude Code CLI）包装器。
 *
 * 用法（编排器 agent-coder 执行桥）：
 *   ORCH_AGENT_CMD=node <repo>/scripts/claude-cli-agent.mjs
 * 行为：
 *   - `--version` → 打印版本并退出；
 *   - 否则从 stdin 读提示词 → `claude -p --dangerously-skip-permissions --output-format stream-json --verbose [--model <m>] [extra]`，
 *     提示词经 stdin 传入（`-p` 无位置参数时读取 stdin），stdout 的 JSONL 事件原样透传。
 * 环境变量：CLAUDE_CLI_PATH / CLAUDE_CLI_CMD / CLAUDE_CLI_MODEL / CLAUDE_CLI_ARGS。
 */
import {homedir} from 'node:os';
import {join} from 'node:path';
import {runCliAgent} from './cli-agent-core.mjs';

const local = process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local');

await runCliAgent({
  name: 'claude',
  label: 'Claude Code CLI',
  envPrefix: 'CLAUDE',
  binaryName: 'claude',
  version: 'claude-cli-agent 1.0.0 (native CLI agent thread · Claude Code)',
  defaultModel: '',
  candidates: () => [
    join(homedir(), '.local', 'bin', 'claude.exe'),
    join(homedir(), '.claude', 'local', 'claude.exe'),
    join(local, 'Programs', 'claude', 'claude.exe'),
    join(homedir(), '.local', 'bin', 'claude'),
  ],
  buildArgs: ({model, prompt, extraArgs}) => ({
    args: [
      '-p',
      '--dangerously-skip-permissions',
      '--output-format',
      'stream-json',
      '--verbose',
      ...(model ? ['--model', model] : []),
      ...extraArgs,
    ],
    stdin: prompt,
  }),
});
