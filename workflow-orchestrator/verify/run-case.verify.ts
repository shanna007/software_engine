/**
 * `bpq run-case` 一键整案回归（离线夹具，不访问真实编排器、不消耗模型额度）：
 * 模拟完整链路：新建工作区 → 导入规格 → 校验 → 试运行 → 锁版 → 启动运行 →
 * 自动批准预算预检人工门禁 → 轮询到终态 → 门禁判定/AC/产物清单/下载 ZIP。
 * 同时验证试运行失败与运行失败时的非零退出码。
 */

import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const root = resolve(import.meta.dirname, '..');
const cli = resolve(root, 'src/cli/bpq.ts');
const TOKEN = 'verify-run-case-token';

interface Recorded {
  workspaces: any[];
  imports: any[];
  confirms: any[];
  runs: any[];
  resolves: any[];
  patches: any[];
}

const recorded: Recorded = {workspaces: [], imports: [], confirms: [], runs: [], resolves: [], patches: []};
const runState = new Map<string, {poll: number; approved: boolean}>();
const trialFailureTitle = '试运行失败整案';
const failedRunTitle = '失败整案';

function runDetail(id: string, status: string, completed: number, options: {gateStatus?: string; browser?: boolean; failure?: string} = {}): any {
  return {
    run: {
      id,
      workflowId: 'wf-rc',
      versionId: 'ver-rc',
      versionTag: 'v1.0',
      title: id,
      status,
      permissionTier: 'supervised',
      reworkCount: 0,
      maxReworkIterations: 4,
      completedNodes: completed,
      totalNodes: 8,
      failedNodes: options.failure ? 1 : 0,
      skippedNodes: 0,
      spentUsd: 0,
      startedAt: '2026-12-28T15:00:00.000Z',
      finishedAt: status === 'running' || status === 'waiting_human' ? undefined : '2026-12-28T15:20:00.000Z',
      worktreePath: 'C:/tmp/worktree',
    },
    nodes: [
      {id: 'n-gate', code: 'P3.GATE', kind: 'gate_shell', status: options.gateStatus ?? (status === 'succeeded' ? 'succeeded' : 'running'), attemptCount: 1, outputSummary: options.gateStatus === 'failed' ? '门禁失败' : options.browser ? '独立浏览器验收通过：页面渲染、登录、加购与下单流程均通过' : '门禁通过'},
      {id: 'n-sc', code: 'P3.SC', kind: 'selfcheck', status: status === 'succeeded' ? 'succeeded' : 'pending', attemptCount: 1, outputSummary: '自检通过'},
    ],
    attempts: [],
    interventions: [],
  };
}

let activeRunId = 'run-rc';
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
  req.on('end', () => {
    const bodyText = Buffer.concat(chunks).toString('utf8');
    let body: any = {};
    try {
      body = bodyText ? JSON.parse(bodyText) : {};
    } catch {
      body = {};
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    const send = (status: number, payload: unknown): void => {
      res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'});
      res.end(JSON.stringify(payload));
    };
    if (path === '/api/health') return send(200, {ok: true, version: '0.2.0'});
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      return send(401, {code: 'UNAUTHORIZED', error: 'Bearer 令牌缺失或无效'});
    }
    if (path === '/api/bootstrap') {
      return send(200, {
        workspaces: [
          {id: 'ws-1', name: '夹具工作区', rootPath: 'C:/tmp/ws-1', verifyCommand: 'node --test'},
        ],
      });
    }
    if (path === '/api/workspaces' && req.method === 'POST') {
      recorded.workspaces.push(body);
      const created = {
        id: 'ws-new',
        name: body.name,
        rootPath: body.rootPath,
        verifyCommand: body.verifyCommand ?? 'node --test',
      };
      return send(201, {workspace: created});
    }
    if (path === '/api/workflows/import-requirements' && req.method === 'POST') {
      recorded.imports.push(body);
      const title = String(body.title ?? '');
      const workflowId = title === trialFailureTitle ? 'wf-trial-bad' : title === failedRunTitle ? 'wf-run-bad' : 'wf-rc';
      return send(201, {
        workflow: {id: workflowId, code: workflowId === 'wf-rc' ? 'WF-201' : 'WF-202', title},
        goalSpec: {
          requirements: [{id: 'r1', code: 'FR-01'}, {id: 'r2', code: 'FR-02'}],
          acceptanceCriteria: [{id: 'a1', code: 'AC-01'}, {id: 'a2', code: 'AC-02'}],
        },
        nodes: [
          {id: 'n1', kind: 'task', executorKind: 'agent', capabilityId: 'native-api'},
          {id: 'n2', kind: 'task', executorKind: 'agent', capabilityId: 'native-api'},
          {id: 'n3', kind: 'task', executorKind: 'agent', capabilityId: 'native-api'},
        ],
        validation: {valid: true},
      });
    }
    if (/^\/api\/workflows\/[^/]+\/draft-graph$/.test(path) && req.method === 'POST') {
      recorded.patches.push({path, body});
      const nodePatches: any[] = Array.isArray(body.nodePatches) ? body.nodePatches : [];
      return send(200, {
        workflow: {id: path.split('/')[3], code: 'WF-201', title: '在线课程平台整案'},
        goalSpec: {
          requirements: [{id: 'r1', code: 'FR-01'}, {id: 'r2', code: 'FR-02'}],
          acceptanceCriteria: [{id: 'a1', code: 'AC-01'}, {id: 'a2', code: 'AC-02'}],
        },
        nodes: nodePatches.map(patch => ({
          id: patch.id,
          kind: 'task',
          executorKind: patch.executorKind,
          capabilityId: patch.capabilityId,
        })),
        validation: {valid: true},
      });
    }
    if (/^\/api\/workflows\/[^/]+\/trial$/.test(path) && req.method === 'POST') {
      if (path.includes('wf-trial-bad')) return send(200, {latestTrial: {passed: false, issues: ['夹具试运行失败']}});
      return send(200, {latestTrial: {passed: true}});
    }
    if (/^\/api\/workflows\/[^/]+\/confirm-version$/.test(path) && req.method === 'POST') {
      recorded.confirms.push({path, body});
      return send(201, {version: {id: 'ver-rc', versionTag: 'v1.0'}});
    }
    if (path === '/api/runs' && req.method === 'POST') {
      recorded.runs.push(body);
      activeRunId = String(body.workflowId) === 'wf-run-bad' ? 'run-bad' : 'run-rc';
      runState.set(activeRunId, {poll: 0, approved: false});
      return send(201, runDetail(activeRunId, 'running', 0));
    }
    if (path.startsWith('/api/interventions/') && path.endsWith('/resolve') && req.method === 'POST') {
      recorded.resolves.push({path, body});
      const state = runState.get(activeRunId);
      if (state) state.approved = true;
      return send(200, runDetail(activeRunId, 'running', 2));
    }
    if (/^\/api\/runs\/[^/]+$/.test(path) && req.method === 'GET') {
      const id = decodeURIComponent(path.split('/')[3]!);
      if (id === 'run-bad') {
        return send(200, runDetail('run-bad', 'failed', 6, {gateStatus: 'failed', failure: 'boomed'}));
      }
      const state = runState.get(id) ?? {poll: 0, approved: false};
      runState.set(id, state);
      state.poll += 1;
      if (!state.approved) {
        const detail = runDetail(id, 'waiting_human', 2);
        detail.interventions = [
          {id: 'int-1', kind: 'human_gate', status: 'open', question: '编码智能体预算预检', nodeId: 'n1'},
        ];
        return send(200, detail);
      }
      if (state.poll <= 2) return send(200, runDetail(id, 'running', 5));
      return send(200, runDetail(id, 'succeeded', 8, {browser: true}));
    }
    if (/^\/api\/runs\/[^/]+\/product\/manifest$/.test(path)) {
      const id = decodeURIComponent(path.split('/')[3]!);
      if (id === 'run-bad') return send(200, {fileCount: 3, totalBytes: 100, generatedAt: '2026-12-28T15:20:00.000Z', acResults: [{id: 'AC-01', status: 'failed', criterion: '失败'}], tasks: []});
      return send(200, {
        fileCount: 172,
        totalBytes: 456862,
        generatedAt: '2026-12-28T15:20:00.000Z',
        acResults: [
          {id: 'AC-01', status: 'passed', criterion: '课程浏览'},
          {id: 'AC-02', status: 'passed', criterion: '课程报名'},
        ],
        tasks: [{code: 'P2.T1', status: 'succeeded'}],
      });
    }
    if (/^\/api\/runs\/[^/]+\/product\/zip$/.test(path)) {
      const zip = Buffer.from('PK\u0003\u0004run-case-fixture-zip');
      res.writeHead(200, {'Content-Type': 'application/zip', 'Content-Length': String(zip.length)});
      res.end(zip);
      return;
    }
    return send(404, {code: 'NOT_FOUND', error: `no stub for ${req.method} ${path}`});
  });
});

interface CliRun {code: number; stdout: string; stderr: string}
function runCli(args: string[], opts: {baseUrl: string; cwd: string}): Promise<CliRun> {
  return new Promise((resolvePromise, rejectPromise) => {
    const env: NodeJS.ProcessEnv = {...process.env};
    delete env['ORCH_TOKEN'];
    delete env['ORCH_BASE_URL'];
    delete env['ORCH_DATA_DIR'];
    delete env['ORCH_TOKEN_FILE'];
    env['ORCH_TOKEN'] = TOKEN;
    env['BPQ_RUN_CASE_POLL_MS'] = '120';
    const fullArgs = [...args, '--base-url', opts.baseUrl];
    const child = spawn(process.execPath, [cli, ...fullArgs], {
      cwd: opts.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.once('error', rejectPromise);
    child.once('close', code => resolvePromise({code: code ?? -1, stdout, stderr}));
  });
}

async function run(): Promise<void> {
  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const work = mkdtempSync(join(tmpdir(), 'run-case-verify-'));
  try {
    const cliBase = {baseUrl, cwd: work};
    const specOk = join(work, 'ok-spec.md');
    writeFileSync(specOk, '# 在线课程平台整案\n\n## Web 契约\n- 入口: src/web/server.mjs\n', 'utf8');
    const specTrialFail = join(work, 'trial-fail.md');
    writeFileSync(specTrialFail, `# ${trialFailureTitle}\n`, 'utf8');
    const specRunFail = join(work, 'run-fail.md');
    writeFileSync(specRunFail, `# ${failedRunTitle}\n`, 'utf8');
    const wsRoot = join(work, 'ws-git');
    mkdirSync(join(wsRoot, '.git'), {recursive: true});

    // 1) 用法错误
    let r = await runCli(['run-case'], cliBase);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /用法：bpq run-case/);
    r = await runCli(['run-case', join(work, 'missing.md')], cliBase);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /找不到规格文件/);
    r = await runCli(['run-case', specOk], cliBase);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /--workspace-root/);
    const notGit = join(work, 'not-git');
    mkdirSync(notGit, {recursive: true});
    r = await runCli(['run-case', specOk, '--workspace-root', notGit], cliBase);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /缺少 \.git/);

    // 2) 成功整案（新建工作区 → 锁版 → 自动批准预检 → 轮询 → 门禁 → 下载 ZIP）
    const outZip = join(work, 'dist', 'product.zip');
    r = await runCli([
      'run-case', specOk,
      '--workspace-root', wsRoot,
      '--max-rework', '4',
      '--parallel', '2',
      '--budget', '15',
      '--out', outZip,
      '--json',
    ], cliBase);
    assert.equal(r.code, 0, `run-case 应成功退出 0：${r.stderr}\n${r.stdout}`);
    const summary = JSON.parse(r.stdout);
    assert.equal(summary.workflow.id, 'wf-rc');
    assert.equal(summary.workflow.code, 'WF-201');
    assert.equal(summary.version.tag, 'v1.0');
    assert.equal(summary.run.id, 'run-rc');
    assert.equal(summary.run.status, 'succeeded');
    assert.equal(summary.acceptance.passed, 2);
    assert.equal(summary.acceptance.total, 2);
    assert.equal(summary.browserGate.passed, true);
    assert.equal(summary.manifest.fileCount, 172);
    assert.equal(summary.manifest.totalBytes, 456862);
    assert.equal(summary.autoApproved.length, 1);
    assert.match(summary.autoApproved[0].question, /预算预检/);
    assert.equal(summary.verdict.ok, true);
    assert.equal(summary.zipFile, outZip);
    assert.ok(summary.zipBytes > 0);
    assert.equal(existsSync(outZip), true, '应下载产物 ZIP 到 --out');
    assert.equal(readFileSync(outZip).toString('utf8'), 'PK\u0003\u0004run-case-fixture-zip');

    assert.equal(recorded.workspaces.length, 1);
    assert.equal(recorded.workspaces[0].name, 'run-case · 在线课程平台整案');
    assert.equal(recorded.workspaces[0].verifyCommand, 'node --test');
    assert.equal(recorded.imports.length, 1);
    assert.equal(recorded.imports[0].workspaceId, 'ws-new');
    assert.equal(recorded.imports[0].title, '在线课程平台整案');
    assert.equal(recorded.imports[0].verifyCommand, 'node --test');
    assert.equal(recorded.imports[0].maxReworkIterations, 4);
    assert.equal(recorded.imports[0].customization.maxParallelWorkers, 2);
    assert.equal(recorded.imports[0].customization.budgetUsdLimit, 15);
    assert.match(recorded.imports[0].markdown, /## Web 契约/u);
    assert.equal(recorded.patches.length, 1, '默认 cli 引擎应把任务节点切到 CLI 线程');
    assert.equal(recorded.patches[0].body.nodePatches.length, 3);
    for (const patch of recorded.patches[0].body.nodePatches) {
      assert.equal(patch.executorKind, 'agent-coder');
      assert.equal(patch.capabilityId, 'agent-coder');
    }
    assert.match(r.stderr, /已切换 3 个任务节点到 CLI 线程/u);
    assert.equal(recorded.confirms[0].body.label, 'v1.0 · 一键整案');
    assert.equal(recorded.runs[0].workflowId, 'wf-rc');
    assert.equal(recorded.runs[0].versionId, 'ver-rc');
    assert.equal(recorded.resolves.length, 1);
    assert.equal(recorded.resolves[0].body.action, 'approve');
    assert.match(recorded.resolves[0].body.resolution, /bpq run-case 自动批准/u);
    assert.match(r.stderr, /已批准人工门禁：编码智能体预算预检/u);
    assert.match(r.stderr, /run-rc succeeded/u);

    // 3) 试运行未通过 → 停止并退出 1
    r = await runCli(['run-case', specTrialFail, '--workspace-root', wsRoot], cliBase);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /试运行未通过/u);

    // 4) 运行终态失败 → 门禁未通过并退出 1
    r = await runCli(['run-case', specRunFail, '--workspace-root', wsRoot, '--json'], cliBase);
    assert.equal(r.code, 1);
    const failedSummary = JSON.parse(r.stdout);
    assert.equal(failedSummary.run.status, 'failed');
    assert.equal(failedSummary.verdict.ok, false);
    assert.ok(failedSummary.verdict.reasons.some((reason: string) => reason.includes('failed')));

    // 5) 复用已有工作区（不再调用 POST /api/workspaces）；--engine native 不切换执行器
    const before = recorded.workspaces.length;
    const patchesBefore = recorded.patches.length;
    r = await runCli(['run-case', specOk, '--workspace', '夹具工作区', '--title', '复用工作区整案', '--engine', 'native', '--json'], cliBase);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(recorded.workspaces.length, before);
    assert.equal(recorded.patches.length, patchesBefore, '--engine native 不应切换任务执行器');
    assert.equal(recorded.imports[recorded.imports.length - 1].workspaceId, 'ws-1');
    assert.equal(recorded.imports[recorded.imports.length - 1].title, '复用工作区整案');
    assert.equal(recorded.imports[recorded.imports.length - 1].maxReworkIterations, 3);
    console.log('[PASS] run-case: 一键整案（导入→校验→试运行→锁版→自动批准预检→轮询→门禁→ZIP）与失败路径通过');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        rmSync(work, {recursive: true, force: true});
        break;
      } catch {
        await new Promise<void>(resolveWait => setTimeout(resolveWait, 200));
      }
    }
  }
}

void run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
