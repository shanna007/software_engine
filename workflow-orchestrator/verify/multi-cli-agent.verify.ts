/**
 * 多 CLI 原生线程包装器回归（2026-12-28）：claude / codex / gemini 三个包装器共用
 * scripts/cli-agent-core.mjs，与 opencode-cli-agent 相同的执行桥契约：
 *   --version 健康检查；stdin 提示词；模型/额外参数/退出码透传；缺失 CLI → 127；空提示词 → 2。
 * 只用临时假 CLI 离线夹具，不调用真实模型。
 */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const repoRoot = resolve(import.meta.dirname, '..', '..');

const FAKE_CLI = `#!/usr/bin/env node
import {readFileSync, writeFileSync} from 'node:fs';
const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('fake-cli 9.9.9'); process.exit(0); }
let stdin = '';
try { stdin = readFileSync(0, 'utf8'); } catch { stdin = ''; }
if (process.env.FAKE_CAPTURE) {
  writeFileSync(process.env.FAKE_CAPTURE, JSON.stringify({argv, stdin}), 'utf8');
}
console.log(JSON.stringify({type: 'thread.started', tool: 'fake'}));
console.error('fake subtle stderr line');
console.log(JSON.stringify({type: 'result', ok: true}));
process.exit(Number(process.env.FAKE_EXIT ?? 0));
`;

interface RunResult { code: number | null; stdout: string; stderr: string }
function run(args: string[], opts: {env?: Record<string, string>; input?: string; cwd?: string} = {}): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const env: NodeJS.ProcessEnv = {...process.env};
    for (const key of Object.keys(env)) {
      if (/^(?:CLAUDE|CODEX|GEMINI)_CLI_(?:CMD|PATH|MODEL|ARGS)$/.test(key)) delete env[key];
    }
    Object.assign(env, opts.env ?? {});
    const child = spawn(process.execPath, args, {cwd: opts.cwd ?? repoRoot, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true});
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.once('error', reject);
    child.once('close', code => resolvePromise({code, stdout, stderr}));
    if (opts.input !== undefined) child.stdin.write(opts.input);
    child.stdin.end();
  });
}

async function checkProvider(input: {
  prefix: 'CLAUDE' | 'CODEX' | 'GEMINI';
  script: string;
  versionText: string;
  expectArgs: (model: string) => string[];
  promptInArgs: boolean;
}): Promise<void> {
  const wrapper = join(repoRoot, 'scripts', input.script);
  const version = await run([wrapper, '--version']);
  assert.equal(version.code, 0, version.stderr);
  assert.equal(version.stdout.trim(), input.versionText);

  const dir = mkdtempSync(join(tmpdir(), `multi-cli-${input.prefix.toLowerCase()}-`));
  try {
    const fake = join(dir, 'fake-cli.mjs');
    const capture = join(dir, 'capture.json');
    writeFileSync(fake, FAKE_CLI, 'utf8');
    const baseEnv = {
      [`${input.prefix}_CLI_CMD`]: `${process.execPath} ${fake}`,
      [`${input.prefix}_CLI_MODEL`]: 'env-model',
      [`${input.prefix}_CLI_ARGS`]: '--extra-flag value',
      FAKE_CAPTURE: capture,
    };
    const prompt = '请实现模块并运行验收命令';

    // 1) 默认模型（env）+ 额外参数 + 提示词 + stdout/stderr 透传
    let res = await run([wrapper], {env: baseEnv, input: prompt});
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /thread\.started/);
    assert.match(res.stdout, /"ok":true/);
    assert.match(res.stderr, /fake subtle stderr line/);
    let captured = JSON.parse(readFileSync(capture, 'utf8')) as {argv: string[]; stdin: string};
    assert.deepEqual(captured.argv, input.expectArgs('env-model'));
    assert.equal(captured.stdin, input.promptInArgs ? '' : prompt);

    // 2) --model 参数优先于 env
    res = await run([wrapper, '--model', 'argv-model'], {env: baseEnv, input: prompt});
    assert.equal(res.code, 0, res.stderr);
    captured = JSON.parse(readFileSync(capture, 'utf8')) as {argv: string[]; stdin: string};
    assert.deepEqual(captured.argv, input.expectArgs('argv-model'));

    // 3) 退出码透传
    res = await run([wrapper], {env: {...baseEnv, FAKE_EXIT: '7'}, input: prompt});
    assert.equal(res.code, 7, '子 CLI 退出码必须原样透传');

    // 4) 缺失 CLI → 127
    res = await run([wrapper], {env: {[`${input.prefix}_CLI_CMD`]: 'definitely-missing-cli-xyz-123'}, input: prompt});
    assert.equal(res.code, 127, '找不到 CLI 必须退出 127');
    assert.match(res.stderr, /无法启动|未找到/);

    // 5) 空提示词 → 2
    res = await run([wrapper], {env: baseEnv, input: '   \n'});
    assert.equal(res.code, 2, '空提示词必须退出 2');
    assert.match(res.stderr, /未从 stdin 读取到任务提示词/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

async function main(): Promise<void> {
  await checkProvider({
    prefix: 'CLAUDE', script: 'claude-cli-agent.mjs',
    versionText: 'claude-cli-agent 1.0.0 (native CLI agent thread · Claude Code)',
    expectArgs: model => ['-p', '--dangerously-skip-permissions', '--output-format', 'stream-json', '--verbose', '--model', model, '--extra-flag', 'value'],
    promptInArgs: false,
  });
  console.log('[PASS] claude-cli-agent: --version / stdin 提示词 / --model 与 env 模型 / 额外参数 / 退出码 / 缺失 127 / 空提示词 2');

  await checkProvider({
    prefix: 'CODEX', script: 'codex-cli-agent.mjs',
    versionText: 'codex-cli-agent 1.0.0 (native CLI agent thread · OpenAI Codex CLI)',
    expectArgs: model => ['exec', '--json', '--full-auto', '--skip-git-repo-check', '-m', model, '--extra-flag', 'value', '-'],
    promptInArgs: false,
  });
  console.log('[PASS] codex-cli-agent: --version / stdin 提示词（codex exec -） / -m 模型 / 额外参数 / 退出码 / 缺失 127 / 空提示词 2');

  await checkProvider({
    prefix: 'GEMINI', script: 'gemini-cli-agent.mjs',
    versionText: 'gemini-cli-agent 1.0.0 (native CLI agent thread · Gemini CLI)',
    expectArgs: model => ['-p', '请实现模块并运行验收命令', '--yolo', '-m', model, '--extra-flag', 'value'],
    promptInArgs: true,
  });
  console.log('[PASS] gemini-cli-agent: --version / -p 提示词 / --yolo / -m 模型 / 额外参数 / 退出码 / 缺失 127 / 空提示词 2');

  // 默认（未安装）时 --version 仍可用于健康检查，且不会因缺少二进制而失败。
  for (const script of ['claude-cli-agent.mjs', 'codex-cli-agent.mjs', 'gemini-cli-agent.mjs']) {
    const res = await run([join(repoRoot, 'scripts', script), '--version']);
    assert.equal(res.code, 0);
    assert.ok(!existsSync(join(repoRoot, 'scripts', 'not-a-file')));
  }
  console.log('[PASS] multi-cli-agent: 三个原生 CLI 线程包装器全部断言通过');
}

void main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
