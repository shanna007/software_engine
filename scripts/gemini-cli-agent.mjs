#!/usr/bin/env node
/**
 * gemini-cli-agent.mjs — 原生 CLI Agent 线程（Google Gemini CLI）包装器。
 *
 * 用法：ORCH_AGENT_CMD=node <repo>/scripts/gemini-cli-agent.mjs
 * 行为：
 *   - `--version` → 打印版本并退出；
 *   - 否则从 stdin 读提示词 → `gemini -p <prompt> --yolo [-m <model>] [extra]`，
 *     stdout 事件原样透传（Gemini CLI 的 -p 模式为非交互执行）。
 * 环境变量：GEMINI_CLI_PATH / GEMINI_CLI_CMD / GEMINI_CLI_MODEL / GEMINI_CLI_ARGS。
 */
import {homedir} from 'node:os';
import {join} from 'node:path';
import {runCliAgent} from './cli-agent-core.mjs';

await runCliAgent({
  name: 'gemini',
  label: 'Gemini CLI',
  envPrefix: 'GEMINI',
  binaryName: 'gemini',
  version: 'gemini-cli-agent 1.0.0 (native CLI agent thread · Gemini CLI)',
  defaultModel: '',
  candidates: () => [
    join(homedir(), '.local', 'bin', 'gemini.exe'),
    join(homedir(), 'AppData', 'Roaming', 'npm', 'gemini.cmd'),
  ],
  buildArgs: ({model, prompt, extraArgs}) => ({
    args: [
      '-p',
      prompt,
      '--yolo',
      ...(model ? ['-m', model] : []),
      ...extraArgs,
    ],
  }),
});
