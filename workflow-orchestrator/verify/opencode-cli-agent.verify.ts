/**
 * 原生 CLI Agent 线程（scripts/opencode-cli-agent.mjs）包装器回归：
 * - `--version` 供 agent-coder 健康检查；
 * - 从 stdin 读取提示词，转成 `opencode run --format json --auto -m <model> <prompt>`；
 * - stdout 透传、退出码透传、--model 参数转发与默认模型前缀；
 * - CLI 不存在时以 127 退出并给出明确错误。
 * 用本机临时“假 CLI”做离线夹具，不调用真实 OpenCode CLI、不消耗模型额度。
 */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const repoRoot = resolve(import.meta.dirname, '../..');
const wrapper = join(repoRoot, 'scripts', 'opencode-cli-agent.mjs');

function runWrapper(args: string[], opts: {cwd?: string; input?: string; env?: Record<string, string>} = {}) {
  return spawnSync(process.execPath, [wrapper, ...args], {
    cwd: opts.cwd ?? repoRoot,
    input: opts.input ?? '',
    encoding: 'utf8',
    timeout: 20_000,
    env: {...process.env, ...opts.env},
  });
}

const root = mkdtempSync(join(tmpdir(), 'orch-opencode-cli-'));
try {
  // 1) --version
  const version = runWrapper(['--version']);
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /opencode-cli-agent 1\.0\.0/);
  console.log('[PASS] opencode-cli-agent: --version 可用于 agent-coder 健康检查');

  // 2) 假 CLI 夹具：记录 argv / cwd，回显一行 JSON
  const fake = join(root, 'fake-cli.mjs');
  writeFileSync(fake, [
    "import {writeFileSync} from 'node:fs';",
    "const argv = process.argv.slice(2);",
    "writeFileSync('fake-cli-capture.json', JSON.stringify({argv, cwd: process.cwd()}));",
    "console.log(JSON.stringify({type: 'text', part: {text: 'fake cli ok'}}));",
    "process.exit(Number(process.env.FAKE_EXIT || 0));",
  ].join('\n'));
  const cmd = `${process.execPath} ${fake}`;

  const prompt = '请完成前端商品详情页的相似商品推荐区块，并保证全部测试通过。';
  const res = runWrapper([], {cwd: root, input: prompt, env: {OPENCODE_CLI_CMD: cmd, FAKE_EXIT: '0'}});
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /fake cli ok/, 'CLI stdout 必须透传给执行桥');
  const cap = JSON.parse(readFileSync(join(root, 'fake-cli-capture.json'), 'utf8'));
  assert.equal(cap.cwd, root, '原生 CLI 必须在执行桥 cwd（隔离 worktree）里运行');
  assert.deepEqual(cap.argv.slice(0, 7), ['run', '--format', 'json', '--auto', '--model', 'opencode-go/deepseek-v4.1-flash', prompt]);
  console.log('[PASS] opencode-cli-agent: stdin 提示词 → opencode run --format json --auto -m … <prompt>，stdout 透传');

  // 3) --model 转发（executeAgentCoder 在 ORCH_AGENT_MODEL 存在时追加 --model）
  const res2 = runWrapper(['--model', 'deepseek-v4-pro'], {cwd: root, input: 'x', env: {OPENCODE_CLI_CMD: cmd}});
  assert.equal(res2.status, 0, res2.stderr);
  const cap2 = JSON.parse(readFileSync(join(root, 'fake-cli-capture.json'), 'utf8'));
  assert.equal(cap2.argv[cap2.argv.indexOf('--model') + 1], 'opencode-go/deepseek-v4-pro');

  // 4) 退出码透传
  const res3 = runWrapper([], {cwd: root, input: 'x', env: {OPENCODE_CLI_CMD: cmd, FAKE_EXIT: '7'}});
  assert.equal(res3.status, 7, 'CLI 非零退出码必须原样透传给执行桥');

  // 5) CLI 不存在 → 127 + 明确错误
  const res4 = runWrapper([], {cwd: root, input: 'x', env: {OPENCODE_CLI_CMD: 'definitely-not-an-opencode-cli-xyz-123'}});
  assert.equal(res4.status, 127);
  assert.match(`${res4.stderr}`, /opencode-cli-agent: 无法启动/);
  console.log('[PASS] opencode-cli-agent: --model 转发、退出码透传、缺失 CLI 明确报错');
} finally {
  rmSync(root, {recursive: true, force: true});
}
console.log('[PASS] opencode-cli-agent: 原生 CLI Agent 线程包装器全部断言通过');
