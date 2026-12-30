#!/usr/bin/env node
/**
 * codex-cli-agent.mjs — 原生 CLI Agent 线程（OpenAI Codex CLI）包装器。
 *
 * 用法：ORCH_AGENT_CMD=node <repo>/scripts/codex-cli-agent.mjs
 * 行为：
 *   - `--version` → 打印版本并退出；
 *   - 否则从 stdin 读提示词 → `codex exec --json --full-auto --skip-git-repo-check [-m <model>] [extra] -`，
 *     提示词经 stdin 传入（`-` 表示从 stdin 读取提示词），stdout 的 JSONL 事件原样透传。
 * 环境变量：CODEX_CLI_PATH / CODEX_CLI_CMD / CODEX_CLI_MODEL / CODEX_CLI_ARGS。
 */
import {homedir} from 'node:os';
import {join} from 'node:path';
import {runCliAgent} from './cli-agent-core.mjs';

const local = process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local');

await runCliAgent({
  name: 'codex',
  label: 'OpenAI Codex CLI',
  envPrefix: 'CODEX',
  binaryName: 'codex',
  version: 'codex-cli-agent 1.0.0 (native CLI agent thread · OpenAI Codex CLI)',
  defaultModel: '',
  candidates: () => [
    join(local, 'Programs', 'codex', 'codex.exe'),
    join(homedir(), '.codex', 'bin', 'codex.exe'),
    join(homedir(), '.local', 'bin', 'codex.exe'),
    join(homedir(), '.local', 'bin', 'codex'),
  ],
  buildArgs: ({model, prompt, extraArgs}) => ({
    args: [
      'exec',
      '--json',
      '--full-auto',
      '--skip-git-repo-check',
      ...(model ? ['-m', model] : []),
      ...extraArgs,
      '-',
    ],
    stdin: prompt,
  }),
});
