import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {inflateRawSync} from 'node:zlib';
import {setTimeout as delay} from 'node:timers/promises';
import {checkAgentEngineHealth, executeAgentCoder} from '../src/adapters/agent-coder.ts';
import {runNativeApiCapability} from '../src/adapters/native-api.ts';
import {buildAgentTaskPrompt, collectPreviousFailureReason, loadRoleDefinition} from '../src/engines/agent-prompt.ts';
import {createOrchestratorRuntime, type OrchestratorRuntime} from '../src/server/runtime.ts';
import type {
  AgentEngineHealthResult, OrchestratorSseEvent, ProductFileContent,
  ProductListResponse, ProductManifest, ProductTreeResponse,
  RunDetailSnapshot, WorkflowDetailSnapshot,
} from '../src/shared/api.ts';
import type {NodeAttemptRecord, WorkspaceEntry} from '../src/shared/types.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
const fixture = join(repoRoot, 'scripts/agent-fixture.mjs');
const rolesDir = join(repoRoot, '.claude/agents');
const command = `node "${fixture}"`;
const verifyCommand = 'node src/index.mjs';
const markdown = [
  '# 编码执行桥夹具',
  '## Goal',
  '交付可以通过 Node 验收的确定性工程。',
  '## Functional Requirements',
  '- FR-01: 生成可执行模块与说明文档',
  '## Acceptance Criteria',
  `- AC-01: Given 已生成工程 When 执行 \`${verifyCommand}\` Then 退出码为 0`,
].join('\n');

// Each scenario restores its environment, including the outer verify runner's
// offline flag. No host key or external fetch is needed for this gate.
async function withEnv<T>(
  values: Record<string, string | undefined>, action: () => Promise<T>,
): Promise<T> {
  const previous = new Map(Object.keys(values).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await action();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function api<T>(
  runtime: OrchestratorRuntime, path: string, body?: unknown, status = 200,
): Promise<T> {
  const response = await fetch(`${runtime.baseUrl}/api${path}`, {
    headers: {
      Authorization: `Bearer ${runtime.sessionToken}`,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : {method: 'POST', body: JSON.stringify(body)}),
  });
  assert.equal(response.status, status, `${path}: ${await response.clone().text()}`);
  return response.json() as Promise<T>;
}

async function waitForRun(
  runtime: OrchestratorRuntime, runId: string,
  predicate: (detail: RunDetailSnapshot) => boolean,
): Promise<RunDetailSnapshot> {
  const deadline = Date.now() + 15_000;
  let detail: RunDetailSnapshot;
  do {
    detail = await api<RunDetailSnapshot>(runtime, `/runs/${runId}`);
    if (predicate(detail)) return detail;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail(`运行等待超时：${JSON.stringify({
    status: detail.run.status, nodes: detail.nodes.map(n => [n.code, n.status, n.outputSummary]),
  })}`);
}

const coderAttempts = (detail: RunDetailSnapshot): NodeAttemptRecord[] =>
  detail.attempts.filter(a => a.executorKind === 'agent-coder')
    .sort((a, b) => a.attemptNumber - b.attemptNumber);

async function makeWorkflow(
  runtime: OrchestratorRuntime, workspaceId: string, title: string, parallel = false,
): Promise<WorkflowDetailSnapshot> {
  let workflow = await api<WorkflowDetailSnapshot>(runtime, '/workflows/import-requirements', {
    workspaceId, title, markdown, verifyCommand, permissionTier: 'supervised',
    preferAiPlanner: false,
    customization: {pmAgentMode: 'structural', maxParallelWorkers: 2},
  }, 201);
  assert.ok(workflow.goalSpec.requirements.some(r => r.code === 'FR-01'));
  assert.ok(workflow.goalSpec.acceptanceCriteria.some(a =>
    a.code === 'AC-01' && a.verifyCommand === verifyCommand));
  const start = workflow.nodes.find(n => n.kind === 'start')!;
  const done = workflow.nodes.find(n => n.kind === 'done')!;
  const task = workflow.nodes.find(n => n.kind === 'task')!;
  assert.ok(start && done && task);
  const refs = [
    ...workflow.goalSpec.requirements.map(r => r.code),
    ...workflow.goalSpec.acceptanceCriteria.map(a => a.code),
  ];
  // Keep the imported FR/AC and START/DONE, replacing the large generated plan
  // with the smallest executable graph whose results this test can inspect.
  workflow = await api<WorkflowDetailSnapshot>(
    runtime, `/workflows/${workflow.workflow.id}/draft-graph`, {
      removeNodeIds: workflow.nodes.filter(n => ![start.id, done.id, task.id].includes(n.id))
        .map(n => n.id),
      removeEdgeIds: workflow.edges.map(e => e.id),
      nodePatches: [{
        id: task.id, title: '后端夹具任务', description: '生成确定性工程',
        executorKind: 'agent-coder', capabilityId: 'agent-coder',
        requirementRefs: refs, inputContract: '已批准 FR-01',
        outputContract: 'README.md package.json src/index.mjs',
        fileScope: ['README.md', 'package.json', 'src/index.mjs'],
        gateCommand: verifyCommand,
      }],
      addEdges: [
        {sourceNodeId: start.id, targetNodeId: task.id, kind: 'dep'},
        {sourceNodeId: task.id, targetNodeId: done.id, kind: 'dep'},
      ],
    },
  );
  if (parallel) {
    workflow = await api<WorkflowDetailSnapshot>(
      runtime, `/workflows/${workflow.workflow.id}/draft-graph`, {
        addNodes: [{
          code: 'BRIDGE.PARALLEL', title: '第二个后端任务', description: '生成独立产物',
          planningRationale: '验证同一运行的并发限制', kind: 'task',
          executorKind: 'agent-coder', capabilityId: 'agent-coder',
          requirementRefs: refs, inputContract: '已批准 FR-01',
          outputContract: 'other/result.mjs', fileScope: ['other/result.mjs'],
          gateCommand: 'node other/result.mjs', afterNodeId: start.id,
        }],
      },
    );
    const second = workflow.nodes.find(n => n.code === 'BRIDGE.PARALLEL')!;
    workflow = await api<WorkflowDetailSnapshot>(
      runtime, `/workflows/${workflow.workflow.id}/draft-graph`, {
        addEdges: [{sourceNodeId: second.id, targetNodeId: done.id, kind: 'dep'}],
      },
    );
  }
  assert.equal(workflow.validation.valid, true, JSON.stringify(workflow.validation.issues));
  const trial = await api<WorkflowDetailSnapshot>(
    runtime, `/workflows/${workflow.workflow.id}/trial`, {},
  );
  assert.equal(trial.latestTrial?.passed, true, JSON.stringify(trial.latestTrial));
  await api(runtime, `/workflows/${workflow.workflow.id}/confirm-version`, {
    label: 'Bridge fixture v1', frozenBy: 'agent-coder-bridge.verify',
  }, 201);
  return workflow;
}

async function startAndApprove(
  runtime: OrchestratorRuntime, workflowId: string,
): Promise<RunDetailSnapshot> {
  const started = await api<RunDetailSnapshot>(runtime, '/runs', {workflowId}, 201);
  const waiting = await waitForRun(runtime, started.run.id, d => d.run.status === 'waiting_human');
  assert.equal(coderAttempts(waiting).length, 0, '预检获批前不得启动编码进程');
  const gate = waiting.interventions.find(i => i.kind === 'human_gate' && i.status === 'open');
  assert.ok(gate, JSON.stringify(waiting.interventions));
  assert.match(gate.contextSnippet, /ORCH_AGENT_CONCURRENCY/);
  assert.match(gate.contextSnippet, /ORCH_AGENT_CMD/);
  await api(runtime, `/interventions/${gate.id}/resolve`, {
    action: 'approve', resolution: '夹具测试批准本次编码执行预算',
  });
  return started;
}

async function terminalRun(runtime: OrchestratorRuntime, workflowId: string) {
  const started = await startAndApprove(runtime, workflowId);
  return waitForRun(runtime, started.run.id, d =>
    ['succeeded', 'failed', 'waiting_human'].includes(d.run.status));
}

function verifyPrompts(workflow: WorkflowDetailSnapshot, worktreePath: string): void {
  const node = workflow.nodes.find(n => n.executorKind === 'agent-coder')!;
  const input = {
    node, goalSpec: workflow.goalSpec, upstreamLines: ['上游接口摘要：已冻结字段 ok'],
    worktreePath, rolesDir, roleName: 'backend',
  };
  const built = buildAgentTaskPrompt(input);
  assert.equal(built.roleFilePath, join(rolesDir, 'orchestration-backend.md'));
  assert.ok(built.prompt.includes(readFileSync(built.roleFilePath, 'utf8')),
    '角色模板必须全文原样内嵌，包括 frontmatter');
  for (const text of [
    `输入契约：${node.inputContract}`, `输出契约：${node.outputContract}`,
    `文件范围：${node.fileScope.join('、')}`, '已批准需求：',
    workflow.goalSpec.requirements[0]!.description, '验收标准：',
    workflow.goalSpec.acceptanceCriteria[0]!.label, `验收命令：${verifyCommand}`,
    resolve(worktreePath), '上游已完成输出：上游接口摘要：已冻结字段 ok',
  ]) assert.ok(built.prompt.includes(text), `提示词缺失：${text}`);
  assert.doesNotMatch(built.prompt, /上次失败原因/);
  const failure = '验收命令：node src/index.mjs\nAssertionError: 原文必须保留';
  const retry = buildAgentTaskPrompt({...input, previousFailureReason: failure, attemptIndex: 2});
  assert.ok(retry.prompt.includes(`上次失败原因（第 1 轮，请先修复以下问题再完成任务）：\n${failure}`));

  const p3GateFailure = [
    '[REPAIR_CONTEXT source=P3.GATE]',
    '门禁命令：npm run build && npm test',
    `src/viewModel.ts(2,10): error TS2305: Module '"./core/timerCore"' has no exported member 'TimerState'.`,
    `tests/viewModel.test.ts(3,10): error TS2305: Module '"../src/core/timerCore"' has no exported member 'getAppliedDurationMs'.`,
    `src/viewModel.ts(4,24): error TS2307: Cannot find module './core/timer-types' or its corresponding type declarations.`,
  ].join('\n');
  const carriedFailure = collectPreviousFailureReason(undefined, p3GateFailure);
  assert.equal(carriedFailure, p3GateFailure,
    'P3.GATE diagnostics saved on a repair owner must enter the next coder prompt');
  const p3Retry = buildAgentTaskPrompt({
    ...input, previousFailureReason: carriedFailure, attemptIndex: 2,
  });
  for (const text of [
    '[REPAIR_CONTEXT source=P3.GATE]', 'error TS2305', 'error TS2307',
    'TypeScript 编译错误返工', '导入方和导出方', '一份 API 契约',
    'npm run build && npm test',
  ]) assert.ok(p3Retry.prompt.includes(text), `P3.GATE 返工提示缺失：${text}`);
  assert.equal(collectPreviousFailureReason(undefined, '普通成功节点摘要'), '',
    'ordinary node output must not leak into a repair prompt');
  const missing = (error: unknown): boolean => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /缺少智能体角色定义文件 orchestration-backend\.md/);
    assert.match(error.message, /ORCH_AGENT_ROLES_DIR/);
    assert.equal((error as Error & {code: string}).code, 'VALIDATION_ERROR');
    return true;
  };
  assert.throws(() => buildAgentTaskPrompt({...input, rolesDir: join(worktreePath, 'missing')}), missing);
  assert.throws(() => loadRoleDefinition('missing-role', rolesDir),
    /orchestration-missing-role\.md/);
  assert.throws(() => buildAgentTaskPrompt({...input, roleName: 'missing-role'}),
    /orchestration-missing-role\.md/);
  console.log('[PASS] agent-coder-bridge: 提示词全文、契约、FR/AC、重试反馈与缺失角色');
}

async function collectSse(runtime: OrchestratorRuntime) {
  const abort = new AbortController();
  const response = await fetch(
    `${runtime.baseUrl}/api/events?token=${encodeURIComponent(runtime.sessionToken)}`,
    {signal: abort.signal},
  );
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const events: OrchestratorSseEvent[] = [];
  const decoder = new TextDecoder();
  let buffer = '';
  let failure: unknown;
  const consuming = (async () => {
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, {stream: true});
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = frame.split('\n').find(line => line.startsWith('data: '));
          if (data && !frame.startsWith('event: connected')) {
            events.push(JSON.parse(data.slice(6)) as OrchestratorSseEvent);
          }
        }
      }
    } catch (error) {
      if (!abort.signal.aborted) failure = error;
    } finally {
      reader.releaseLock();
    }
  })();
  return {
    events,
    async stop() {
      abort.abort();
      await consuming;
      if (failure) throw failure;
    },
  };
}

function zipEntries(zip: Buffer): Map<string, Buffer> {
  assert.equal(zip.readUInt32LE(0), 0x04034b50, 'ZIP 必须有 PK 本地文件头');
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50, 'ZIP 必须有完整 EOCD');
  assert.equal(zip.readUInt16LE(end + 20), 0);
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  assert.equal(offset + zip.readUInt32LE(end + 12), end);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(offset), 0x02014b50);
    const nameLength = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    const local = zip.readUInt32LE(offset + 42);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    assert.equal(zip.readUInt16LE(offset + 10), 8);
    const dataStart = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const content = inflateRawSync(zip.subarray(dataStart,
      dataStart + zip.readUInt32LE(offset + 20)));
    assert.equal(content.length, zip.readUInt32LE(offset + 24));
    // Independently calculate IEEE CRC-32 to catch corrupt payloads even when
    // unzip is unavailable on the host.
    let crc = 0xffffffff;
    for (const byte of content) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    assert.equal((crc ^ 0xffffffff) >>> 0, zip.readUInt32LE(offset + 16));
    entries.set(name, content);
    offset += 46 + nameLength + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
  }
  assert.equal(offset, end);
  assert.equal(entries.size, count);
  return entries;
}

async function verifyProduct(
  runtime: OrchestratorRuntime, detail: RunDetailSnapshot, root: string,
): Promise<void> {
  const path = `/runs/${detail.run.id}/product`;
  for (const route of [
    '/agent-engine/health', '/products', `${path}/manifest`, `${path}/tree`,
    `${path}/file?path=README.md`, `${path}/zip`,
  ]) {
    const response = await fetch(`${runtime.baseUrl}/api${route}`);
    assert.equal(response.status, 401, route);
    await response.arrayBuffer();
  }
  const health = await api<AgentEngineHealthResult>(runtime, '/agent-engine/health');
  assert.equal(health.available, true);
  assert.equal(health.version, 'agent-fixture 1.0.0');
  assert.equal(health.command, command);
  assert.equal(health.config.concurrency, 1);
  assert.equal(health.config.timeoutMs, 5_000);
  assert.equal(health.config.rolesDir, rolesDir);
  assert.equal(health.config.preflightEnabled, true);
  const manifest = await api<ProductManifest>(runtime, `${path}/manifest`);
  assert.equal(manifest.runId, detail.run.id);
  assert.ok(manifest.acResults.length > 0);
  assert.ok(manifest.acResults.every(ac => ac.status === 'passed'), JSON.stringify(manifest.acResults));
  assert.ok(manifest.acResults.every(ac => ac.gateCommand === verifyCommand && ac.evidence));
  assert.equal(manifest.readmePath, 'README.md');
  assert.equal(manifest.startCommand, 'npm start');
  const tree = await api<ProductTreeResponse>(runtime, `${path}/tree`);
  const flatten = (nodes: ProductTreeResponse['tree']): string[] =>
    nodes.flatMap(n => [n.path, ...flatten(n.children ?? [])]);
  const paths = flatten(tree.tree);
  assert.ok(paths.includes('src/index.mjs'));
  for (const excluded of ['.git', '.env', 'node_modules']) {
    assert.ok(existsSync(join(detail.run.worktreePath, excluded)), `${excluded} 排除测试需要真实输入`);
    assert.ok(!paths.some(p => p.split('/').includes(excluded)));
  }
  assert.equal(tree.totalFiles, manifest.fileCount);
  const file = await api<ProductFileContent>(runtime, `${path}/file?path=src/index.mjs`);
  assert.equal(file.content, readFileSync(join(detail.run.worktreePath, 'src/index.mjs'), 'utf8'));
  assert.match(file.content, /export const ok = true/);
  for (const unsafe of ['../secret', '../../etc/passwd']) {
    await api(runtime, `${path}/file?path=${encodeURIComponent(unsafe)}`, undefined, 400);
  }
  const response = await fetch(`${runtime.baseUrl}/api${path}/zip`, {
    headers: {Authorization: `Bearer ${runtime.sessionToken}`},
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^application\/zip/);
  const zip = Buffer.from(await response.arrayBuffer());
  const entries = zipEntries(zip);
  for (const expected of ['README.md', 'package.json', 'src/index.mjs']) assert.ok(entries.has(expected));
  for (const name of entries.keys()) assert.doesNotMatch(name, /(?:^|\/)(?:\.git|\.env|node_modules)(?:\/|$)/);
  assert.equal(entries.get('src/index.mjs')!.toString('utf8'), file.content);
  const zipPath = join(root, 'product.zip');
  writeFileSync(zipPath, zip);
  const unzip = spawnSync('unzip', ['-t', zipPath], {encoding: 'utf8', timeout: 5_000});
  if ((unzip.error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
    assert.equal(unzip.status, 0, `${unzip.stdout}\n${unzip.stderr}`);
  }
  const products = await api<ProductListResponse>(runtime, '/products');
  const product = products.products.find(p => p.runId === detail.run.id);
  assert.ok(product);
  assert.ok(product.acTotal > 0 && product.acPassed === product.acTotal);
  console.log('[PASS] agent-coder-bridge: HTTP 鉴权、路径穿越、ZIP/CRC/排除项、PRD→Trial→锁版→预检→执行→AC 全绿');
}

type ProcessEvent = {pid: number; event: 'start' | 'exit'; time: number};
function processEvents(worktree: string): ProcessEvent[] {
  return readFileSync(join(worktree, 'fixture-processes.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line) as ProcessEvent);
}

function assertExited(pid: number): void {
  assert.throws(() => process.kill(pid, 0), (error: unknown) =>
    (error as NodeJS.ErrnoException).code === 'ESRCH', `夹具子进程 ${pid} 仍存活`);
}

async function verifyExecutors(
  runtime: OrchestratorRuntime, root: string,
): Promise<void> {
  // Failure attempts legitimately trip the global capability circuit breaker.
  // Give independent scenarios independent stores rather than resetting history.
  const scenario = async (
    env: Record<string, string | undefined>,
    action: (runtime: OrchestratorRuntime, workspaceId: string) => Promise<void>,
  ) => withEnv(env, async () => {
    const directory = mkdtempSync(join(root, 'scenario-'));
    let isolated: OrchestratorRuntime | undefined;
    try {
      isolated = await createOrchestratorRuntime({
        dataDir: join(directory, 'data'), seedSample: false, port: 0,
      });
      for (const provider of isolated.store.listModelProviders(() => ({hasApiKey: false, maskedKeyHint: ''}))) {
        isolated.vault.setApiKey(provider.id, '', 'memory');
      }
      const {workspace} = await api<{workspace: WorkspaceEntry}>(isolated, '/workspaces', {
        name: 'Isolated bridge scenario', rootPath: join(directory, 'workspace'),
        defaultBranch: 'main', verifyCommand,
      }, 201);
      await action(isolated, workspace.id);
    } finally {
      await isolated?.stop();
      rmSync(directory, {recursive: true, force: true});
    }
  });
  for (const mode of ['FIXTURE_FAIL', 'FIXTURE_AC_FAIL'] as const) {
    await scenario({[mode]: '1'}, async (runtime, workspaceId) => {
      const workflow = await makeWorkflow(runtime, workspaceId, mode);
      const detail = await terminalRun(runtime, workflow.workflow.id);
      assert.equal(detail.run.status, 'waiting_human');
      const attempts = coderAttempts(detail);
      assert.equal(attempts.length, 2,
        'Identical failures with an unchanged worktree must stop before a third Agent attempt');
      assert.deepEqual(attempts.map(a => a.attemptNumber), [1, 2]);
      assert.ok(attempts.every(a => a.status === 'failed' && a.exitCode !== 0));
      for (let index = 1; index < attempts.length; index++) {
        const previous = attempts[index - 1]!;
        const next = attempts[index]!;
        const prompt = runtime.store.getSessionTranscript(next.sessionId!)
          .messages.find(m => m.role === 'user')!.content;
        assert.ok(prompt.includes(previous.errorMessage), '上次失败输出必须原样反馈');
        assert.ok(prompt.includes(`验收命令：${verifyCommand}`));
        assert.match(prompt, /上次失败原因/);
        assert.match(prompt, mode === 'FIXTURE_FAIL' ? /夹具模拟执行失败/ : /FIXTURE_AC_FAIL=1/);
        assert.equal(JSON.parse(next.inputSnapshotJson).previousFailureReason, previous.errorMessage);
      }
      if (mode === 'FIXTURE_AC_FAIL') {
        assert.ok(attempts.every(a => a.gatePassed === false && a.gateOutput?.includes('AssertionError')));
        assert.ok(attempts.every(a => a.errorMessage.includes(verifyCommand)));
      }
      const gate = detail.interventions.find(i => i.kind === 'human_gate' && i.status === 'open');
      assert.ok(gate);
      assert.ok(gate.contextSnippet.includes(attempts[1]!.errorMessage));
      assert.match(gate.contextSnippet, /失败指纹|工作区差异没有任何变化/);
      assert.equal(detail.nodes.find(n => n.kind === 'done')!.status, 'pending');
      await delay(150);
      const stillWaiting = await api<RunDetailSnapshot>(runtime, `/runs/${detail.run.id}`);
      assert.equal(stillWaiting.run.status, 'waiting_human', '三轮失败后不得自动放行');
      assert.equal(coderAttempts(stillWaiting).length, 2);
      console.log(`[PASS] agent-coder-bridge: ${mode} 相同失败且无代码变化时停止重试并等待人工门禁`);
    });
  }
  await scenario({FIXTURE_FAIL_UNTIL: '2'}, async (runtime, workspaceId) => {
    const workflow = await makeWorkflow(runtime, workspaceId, '第二轮恢复');
    const detail = await terminalRun(runtime, workflow.workflow.id);
    assert.equal(detail.run.status, 'succeeded');
    assert.deepEqual(coderAttempts(detail).map(a => a.status), ['failed', 'succeeded']);
    assert.ok(!detail.interventions.some(i => i.status === 'open'));
    assert.match(readFileSync(join(detail.run.worktreePath, 'src/index.mjs'), 'utf8'), /ok = true/);
  });
  // A preload only observes the real fixture process; it does not replace its
  // implementation, outputs, timing, or exit code.
  const observer = join(root, 'observe-fixture.mjs');
  writeFileSync(observer, [
    "import {appendFileSync} from 'node:fs';",
    `if (process.argv[1] === ${JSON.stringify(fixture)}) {`,
    "  const emit = event => appendFileSync('fixture-processes.jsonl',",
    "    JSON.stringify({pid: process.pid, event, time: performance.timeOrigin + performance.now()}) + '\\n');",
    "  emit('start'); process.on('exit', () => emit('exit'));",
    '}',
  ].join('\n'));
  const observed = {NODE_OPTIONS: `--import=${pathToFileURL(observer).href}`};
  await scenario({...observed, FIXTURE_SLEEP_MS: '2000', ORCH_AGENT_TIMEOUT_MS: '180'}, async (runtime, workspaceId) => {
    const workspace = join(root, 'timeout-adapter');
    mkdirSync(workspace);
    const result = await executeAgentCoder({
      runId: 'timeout-adapter', worktreePath: workspace,
      prompt: '任务：超时夹具\n输出契约：late.mjs\n文件范围：late.mjs',
    });
    assert.equal(result.ok, false);
    assert.equal(result.timedOut, true);
    assert.match(result.errorMessage ?? '', /超过 180 毫秒，已终止/);
    // Windows taskkill /T /F may need extra process-startup time after the
    // 1.5s graceful-termination window; keep the bound platform-aware.
    const terminationBudgetMs = process.platform === 'win32' ? 4_000 : 1_800;
    assert.ok(
      result.durationMs < terminationBudgetMs,
      `超时进程终止耗时 ${result.durationMs}ms，超过 ${terminationBudgetMs}ms 上限`,
    );
    const directEvents = processEvents(workspace);
    assert.equal(directEvents.filter(e => e.event === 'start').length, 1);
    directEvents.forEach(e => assertExited(e.pid));
    assert.equal(existsSync(join(workspace, 'late.mjs')), false);
    const workflow = await makeWorkflow(runtime, workspaceId, '超时记录');
    const detail = await terminalRun(runtime, workflow.workflow.id);
    assert.equal(detail.run.status, 'waiting_human');
    const attempts = coderAttempts(detail);
    assert.equal(attempts.length, 3);
    assert.ok(attempts.every(a => a.status === 'failed' && /超|终止/.test(a.errorMessage)));
    const events = processEvents(detail.run.worktreePath);
    assert.equal(events.filter(e => e.event === 'start').length, 3);
    events.forEach(e => assertExited(e.pid));
    assert.equal(existsSync(join(detail.run.worktreePath, 'src/index.mjs')), false);
  });
  await scenario({...observed, FIXTURE_SLEEP_MS: '250', ORCH_AGENT_CONCURRENCY: '1'}, async (runtime, workspaceId) => {
    const workflow = await makeWorkflow(runtime, workspaceId, '同一运行并行节点', true);
    const coderNodes = workflow.nodes.filter(n => n.executorKind === 'agent-coder');
    assert.equal(coderNodes.length, 2);
    const start = workflow.nodes.find(n => n.kind === 'start')!;
    assert.ok(coderNodes.every(n => workflow.edges.some(e =>
      e.sourceNodeId === start.id && e.targetNodeId === n.id)));
    const detail = await terminalRun(runtime, workflow.workflow.id);
    assert.equal(detail.run.status, 'succeeded');
    assert.equal(coderAttempts(detail).length, 2);
    const events = processEvents(detail.run.worktreePath);
    const intervals = events.filter(e => e.event === 'start').map(started => {
      const exited = events.find(e => e.pid === started.pid && e.event === 'exit');
      assert.ok(exited);
      assert.ok(exited.time - started.time >= 250);
      assertExited(started.pid);
      return {start: started.time, end: exited.time};
    }).sort((a, b) => a.start - b.start);
    assert.equal(intervals.length, 2);
    assert.ok(intervals[0]!.end <= intervals[1]!.start, JSON.stringify(intervals));
  });
  await scenario({ORCH_AGENT_CMD: 'nonexistent-agent-cli-xyz-12345'}, async (runtime, workspaceId) => {
    const health = await checkAgentEngineHealth();
    assert.equal(health.available, false);
    assert.match(health.reason ?? '', /ORCH_AGENT_CMD/);
    assert.match(health.reason ?? '', /\/api\/agent-engine\/health/);
    const viaHttp = await api<AgentEngineHealthResult>(runtime, '/agent-engine/health');
    assert.equal(viaHttp.available, false);
    const workflow = await makeWorkflow(runtime, workspaceId, 'CLI 缺失');
    const detail = await terminalRun(runtime, workflow.workflow.id);
    assert.equal(detail.run.status, 'failed');
    const attempts = coderAttempts(detail);
    assert.equal(attempts.length, 1, 'CLI 缺失必须直接失败，不能重试或合成成功');
    assert.match(attempts[0]!.errorMessage, /编码智能体 CLI 不可用/);
    assert.match(attempts[0]!.errorMessage, /ORCH_AGENT_CMD/);
    assert.match(attempts[0]!.errorMessage, /\/api\/agent-engine\/health/);
    for (const path of ['README.md', 'package.json', 'src/index.mjs']) {
      assert.equal(existsSync(join(detail.run.worktreePath, path)), false);
    }
  });
  const capability = runtime.store.listCapabilities().find(c => c.id === 'native-api')!;
  for (const offline of [undefined, '0']) {
    await withEnv({ORCH_OFFLINE_VERIFY: offline}, async () => {
      const cwd = join(root, `no-synthesis-${offline ?? 'unset'}`);
      mkdirSync(cwd);
      for (const model of ['', 'deepseek-flash']) {
        const result = await runNativeApiCapability({
          sessionId: 'no-synthesis', runId: 'no-synthesis', nodeId: 'no-synthesis',
          nodeCode: 'BRIDGE.NO_MODEL', role: 'worker', capability, model,
          permissionTier: 'supervised', cwd, systemPrompt: '生成产物', userPrompt: '生成工程',
          fileScope: ['src/index.mjs'], readOnly: false,
        }, runtime.worktrees, () => null);
        assert.equal(result.outcome, 'task_failure');
        assert.match(result.errorMessage, /尚未配置原生模型凭据/);
        assert.deepEqual(result.modifiedFiles, []);
        assert.equal(result.finalText, '');
        assert.deepEqual(readdirSync(cwd), []);
      }
    });
  }
  console.log('[PASS] agent-coder-bridge: 第二轮恢复、超时杀进程/失败 attempt、并发 1、缺失 CLI、生产路径不合成');
}

function verifyScripts(root: string): void {
  const scripts = join(repoRoot, 'scripts/orchestration');
  const prd = join(root, 'PRD.md');
  const design = join(root, 'design.md');
  writeFileSync(prd, 'FR-01\nNFR-01\nAC-01\nAC-02\n');
  writeFileSync(design, 'FR-01 NFR-01 AC-01 AC-02');
  const check = () => spawnSync(process.execPath, [join(scripts, 'check-coverage.mjs'), prd, design],
    {encoding: 'utf8', timeout: 5_000});
  let result = check();
  assert.equal(result.status, 0, result.stderr);
  writeFileSync(design, 'FR-01 NFR-01 AC-01');
  result = check();
  assert.equal(result.status, 1);
  assert.match(`${result.stdout}${result.stderr}`, /缺失覆盖: AC-02/);
  for (const populated of [false, true]) {
    const dir = join(root, `dashboard-${populated}`);
    mkdirSync(dir);
    if (populated) {
      writeFileSync(join(dir, 'summary.json'), JSON.stringify({
        tasks: [{taskId: 'T-01', status: 'succeeded'}],
        testResults: [{acId: 'AC-01', status: 'passed'}],
      }));
      writeFileSync(join(dir, 'logs.jsonl'), '{"phase":"E","event":"succeeded","detail":"夹具动作"}\n');
    }
    const render = spawnSync(process.execPath, [join(scripts, 'render-dashboard.mjs'), dir],
      {encoding: 'utf8', timeout: 5_000});
    assert.equal(render.status, 0, render.stderr);
    const html = readFileSync(join(dir, 'dashboard.html'), 'utf8');
    assert.match(html, /<!doctype html>/i);
    assert.match(html, /<style>/);
    assert.match(html, /无数据/);
    assert.doesNotMatch(html, /(?:src|href)\s*=\s*["'](?:https?:)?\/\//i);
    assert.doesNotMatch(html, /@import|url\s*\(\s*["']?(?:https?:)?\/\//i);
    assert.deepEqual(readdirSync(dir).filter(path => path.endsWith('.html')), ['dashboard.html']);
    if (populated) {
      assert.match(html, /T-01/);
      assert.match(html, /AC-01/);
      assert.match(html, /夹具动作/);
    }
  }
  console.log('[PASS] agent-coder-bridge: 覆盖检查 exit 0/1、独立 HTML 看板、缺字段容错');
}

async function run(): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-agent-bridge-')));
  const originalFetch = globalThis.fetch;
  let runtime: OrchestratorRuntime | undefined;
  let sse: Awaited<ReturnType<typeof collectSse>> | undefined;
  // Enforce loopback-only HTTP even if a future planner change tries a model API.
  globalThis.fetch = ((input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.hostname, '127.0.0.1', `禁止外网请求：${url.origin}`);
    return originalFetch(input, init);
  }) as typeof fetch;
  try {
    await withEnv({
      ORCH_AGENT_CMD: command, ORCH_AGENT_ROLES_DIR: rolesDir,
      ORCH_AGENT_CONCURRENCY: '1', ORCH_AGENT_TIMEOUT_MS: '5000',
      ORCH_AGENT_PREFLIGHT: '1', ORCH_AGENT_MODEL: undefined, ORCH_OFFLINE_VERIFY: undefined,
      FIXTURE_FAIL: undefined, FIXTURE_AC_FAIL: undefined, FIXTURE_FAIL_UNTIL: undefined,
      FIXTURE_SLEEP_MS: undefined, NODE_OPTIONS: undefined,
      OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined,
      DEEPSEEK_API_KEY: undefined, OPENCODE_API_KEY: undefined,
    }, async () => {
      runtime = await createOrchestratorRuntime({
        dataDir: join(root, 'data'), seedSample: false, port: 0,
      });
      for (const provider of runtime.store.listModelProviders(() => ({hasApiKey: false, maskedKeyHint: ''}))) {
        runtime.vault.setApiKey(provider.id, '', 'memory');
      }
      const workspacePath = join(root, 'workspace');
      mkdirSync(workspacePath);
      // These real source entries prove snapshots exclude secrets/dependencies.
      // The Git repository is initialized only under this temporary test root.
      writeFileSync(join(workspacePath, '.env'), 'FIXTURE_NOT_A_SECRET=excluded\n');
      mkdirSync(join(workspacePath, 'node_modules'));
      writeFileSync(join(workspacePath, 'node_modules/fixture.txt'), 'excluded');
      const {workspace} = await api<{workspace: WorkspaceEntry}>(runtime, '/workspaces', {
        name: 'Agent bridge temporary Git workspace', rootPath: workspacePath,
        defaultBranch: 'main', verifyCommand,
      }, 201);
      const workflow = await makeWorkflow(runtime, workspace.id, 'HTTP 全链路');
      verifyPrompts(workflow, workspacePath);
      sse = await collectSse(runtime);
      const detail = await terminalRun(runtime, workflow.workflow.id);
      assert.equal(detail.run.status, 'succeeded');
      assert.ok(existsSync(join(workspacePath, '.git')));
      assert.ok(detail.run.worktreePath.startsWith(join(root, 'data/worktrees')));
      assert.ok(existsSync(join(detail.run.worktreePath, 'src/index.mjs')));
      const attempts = coderAttempts(detail);
      assert.equal(attempts.length, 1);
      assert.equal(attempts[0]!.gatePassed, true);
      const messages = runtime.store.getSessionTranscript(attempts[0]!.sessionId!).messages;
      const streamed = messages.filter(m => m.role === 'assistant');
      assert.ok(streamed.length >= 2, 'stdout 应分段写入 session');
      assert.ok(streamed.some(m => m.content.includes('夹具开始')));
      assert.ok(streamed.some(m => m.content.includes('夹具完成')));
      const deadline = Date.now() + 2_000;
      while (!sse.events.some(e => e.type === 'session.chunk' && e.runId === detail.run.id &&
        String(e.payload.content).includes('夹具完成')) && Date.now() < deadline) await delay(10);
      const chunks = sse.events.filter(e => e.type === 'session.chunk' && e.runId === detail.run.id);
      assert.ok(chunks.length >= 2);
      assert.ok(chunks.some(e => String(e.payload.content).includes('夹具开始')));
      assert.ok(chunks.some(e => String(e.payload.content).includes('夹具完成')));
      await sse.stop();
      sse = undefined;
      await verifyProduct(runtime, detail, root);
      await verifyExecutors(runtime, root);
      verifyScripts(root);
    });
  } finally {
    try {
      await sse?.stop();
      await runtime?.stop();
    } finally {
      globalThis.fetch = originalFetch;
      rmSync(root, {recursive: true, force: true});
    }
  }
  assert.equal(existsSync(root), false, '临时目录必须彻底清理');
  console.log('[PASS] agent-coder-bridge: 全部五组断言通过；本地服务、子进程和临时目录已清理');
}

void run().catch(error => {console.error(error); process.exitCode = 1;});
