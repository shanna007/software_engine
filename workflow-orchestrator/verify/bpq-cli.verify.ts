/**
 * bpq CLI 回归（离线夹具）：不访问真实编排器、不消耗模型额度。
 *
 * 用本机回环 HTTP 桩模拟编排器 API（Bearer 鉴权），逐条校验：
 *   1) --version / --help 与未知命令 / 缺少参数的退出码；
 *   2) status / templates / workflows / workflow（按 code 解析）/ runs / run；
 *   3) gate：成功运行退出 0、失败运行退出 1（含 AC 未通过），--json 可机读；
 *   4) report --out 写出 Markdown 验收报告；
 *   5) 401 未授权、连接被拒的错误提示与退出码；web-access-token 文件自动发现；
 *   6) engines 探测、bench 三评估轴结果（本地）；
 *   7) extensions（插件列表 / run 审计退出码 / 别名 / 404）、presets、skills。
 */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const root = resolve(import.meta.dirname, '..');
const cli = resolve(root, 'src/cli/bpq.ts');
const TOKEN = 'verify-token-123';

const workflows = [
  {id: 'wf-1', workspaceId: 'ws-1', code: 'WF-101', title: '夹具工作流 · 校园集市', status: 'locked', currentVersionNumber: 1, permissionTier: 'supervised', maxReworkIterations: 3, updatedAt: '2026-12-27T10:00:00.000Z'},
];
const versions = [
  {id: 'ver-1', workflowId: 'wf-1', versionNumber: 1, versionTag: 'v1.0', label: '夹具 v1'},
];
const runs = [
  {id: 'run-x1', workflowId: 'wf-1', versionId: 'ver-1', versionTag: 'v1.0', title: 'WF-101 · v1.0', status: 'succeeded', permissionTier: 'supervised', reworkCount: 1, maxReworkIterations: 3, totalNodes: 3, completedNodes: 3, failedNodes: 0, skippedNodes: 0, budgetUsdLimit: 20, spentUsd: 1.25, inputTokens: 1200, cachedTokens: 100, outputTokens: 300, startedAt: '2026-12-27T10:00:00.000Z', finishedAt: '2026-12-27T10:05:00.000Z', updatedAt: '2026-12-27T10:05:00.000Z', worktreePath: 'C:/tmp/wt-x1', gitBranch: 'orchestrator/run-x1', baseCommitSha: 'abcdef1234567890'},
  {id: 'run-bad', workflowId: 'wf-1', versionId: 'ver-1', versionTag: 'v1.0', title: 'WF-101 · v1.0', status: 'failed', permissionTier: 'supervised', reworkCount: 3, maxReworkIterations: 3, totalNodes: 3, completedNodes: 2, failedNodes: 1, skippedNodes: 0, budgetUsdLimit: 20, spentUsd: 2.5, inputTokens: 2000, cachedTokens: 0, outputTokens: 500, startedAt: '2026-12-27T11:00:00.000Z', finishedAt: '2026-12-27T11:10:00.000Z', updatedAt: '2026-12-27T11:10:00.000Z', worktreePath: 'C:/tmp/wt-bad', gitBranch: 'orchestrator/run-bad', baseCommitSha: 'abcdef1234567890'},
];
const bootstrap = {
  daemonVersion: '0.2.0',
  startedAt: '2026-12-27T09:00:00.000Z',
  slots: {maxWorkerSlots: 4, activeWorkerSlots: 0, queuedWorkerTasks: 0},
  workspaces: [{id: 'ws-1', name: '夹具工作区'}],
  workflows,
  versions,
  runs,
  openInterventions: [],
  capabilities: [{id: 'agent-coder', label: '编码智能体'}],
  capabilityHealth: [],
  modelProviders: [],
  recentAudit: [],
  domainTerms: [],
  skills: [],
  mcpServers: [],
  constitution: {},
  rehydrationCapsules: [],
  designSpecPresets: [
    {id: 'preset-a', nameZh: '案例一：夹具通用案例', categoryZh: '研发效能', recommendedTemplate: 'microservice_hardened', markdown: '# 目标\n- **FR-01** 甲\n- **FR-02** 乙\n- **NFR-01** 丙\n- **AC-01** 丁 `node --test test/a.test.mjs`\n- **AC-02** 戊 `node --test test/b.test.mjs`\n- **模块甲** (`src/a/**`): 说明\n'},
    {id: 'preset-b', nameZh: '复杂案例一：夹具复杂案例', categoryZh: '电商交易', recommendedTemplate: 'rapid_ui_api', markdown: '- **FR-01** 甲\n- **AC-01** 丁 `node --test test/c.test.mjs`\n'},
  ],
  infraStatus: {opencodeGoConfigured: true, defaultModel: 'deepseek-v4.1-flash', proxyConfigured: false, gitReady: true},
};
const workflowDetail = {
  workflow: workflows[0],
  goalSpec: {
    title: '夹具工作流',
    goal: '构建夹具校园集市。',
    requirements: [{code: 'FR-01', title: '甲'}, {code: 'FR-02', title: '乙'}],
    acceptanceCriteria: [
      {code: 'AC-01', label: '夹具验收一 `node --test test/a.test.mjs`', verifyCommand: 'node --test test/a.test.mjs'},
      {code: 'AC-02', label: '夹具验收二 `node --test test/b.test.mjs`', verifyCommand: 'node --test test/b.test.mjs'},
    ],
  },
  nodes: [
    {id: 'n1', code: 'START', kind: 'start', executorKind: 'control', capabilityId: 'control:plane', title: '开始', fileScope: [], requirementRefs: []},
    {id: 'n2', code: 'P1.T1', kind: 'task', executorKind: 'agent-coder', capabilityId: 'agent-coder', title: '实现夹具模块', fileScope: ['src/a/**'], requirementRefs: ['FR-01', 'AC-01'], gateCommand: 'node --test test/a.test.mjs'},
    {id: 'n3', code: 'P2.GATE', kind: 'gate_shell', executorKind: 'tool', capabilityId: 'tool:shell', title: '门禁', fileScope: [], requirementRefs: ['AC-01'], gateCommand: 'node --test test/a.test.mjs'},
    {id: 'n4', code: 'DONE', kind: 'done', executorKind: 'control', capabilityId: 'control:plane', title: '结束', fileScope: [], requirementRefs: []},
  ],
  edges: [{id: 'e1'}, {id: 'e2'}, {id: 'e3'}],
  validation: {valid: true, errorCount: 0, warningCount: 0, infoCount: 1, issues: []},
  latestTrial: {passed: true},
  versions: versions.map(v => ({...v, workflowId: 'wf-1'})),
  pmReport: null,
};
const makeRunDetail = (ok: boolean) => ({
  run: ok ? runs[0] : runs[1],
  version: {id: 'ver-1', versionTag: 'v1.0', label: '夹具 v1'},
  nodes: [
    {id: 'n1', code: 'START', kind: 'start', executorKind: 'control', status: 'succeeded', attemptCount: 1, outputSummary: 'START 控制同步完成。'},
    {id: 'n2', code: 'P1.T1', kind: 'task', executorKind: 'agent-coder', status: 'succeeded', attemptCount: ok ? 1 : 3, outputSummary: '已交付 src/a/index.mjs 并通过自检。'},
    {id: 'n3', code: 'P2.GATE', kind: 'gate_shell', executorKind: 'tool', status: ok ? 'succeeded' : 'failed', attemptCount: ok ? 1 : 2, outputSummary: ok ? '门禁通过（AC 验收命令（2 条）；独立浏览器验收通过): ok' : '门禁失败：AC-02 未通过'},
    {id: 'n4', code: 'DONE', kind: 'done', executorKind: 'control', status: ok ? 'succeeded' : 'pending', attemptCount: ok ? 1 : 0, outputSummary: ok ? '所有上游门禁和检查点均已认证，运行完成。' : ''},
  ],
  edges: [],
  attempts: [
    {id: 'a1', nodeId: 'n2', nodeCode: 'P1.T1', attemptNumber: 1, executorKind: 'agent-coder', model: 'deepseek-v4.1-flash', status: ok ? 'succeeded' : 'failed', exitCode: ok ? 0 : 1, durationSec: 42.5, inputTokens: 1200, outputTokens: 300, costUsd: 1.25, errorMessage: ok ? '' : '自检失败'},
    {id: 'a2', nodeId: 'n3', nodeCode: 'P2.GATE', attemptNumber: 1, executorKind: 'tool', model: '', status: ok ? 'succeeded' : 'failed', exitCode: ok ? 0 : 1, durationSec: 3, inputTokens: 0, outputTokens: 0, costUsd: 0, errorMessage: ''},
  ],
  checkpoints: [],
  interventions: [{id: 'int-1', kind: 'human_gate', status: 'resolved', question: '编码智能体预算预检', resolution: '批准执行', nodeId: 'n2'}],
  sessions: [],
  recentAudit: [],
  rehydrationCapsule: null,
  liveLogs: [],
});
const manifestOk = {
  runId: 'run-x1', fileCount: 12, totalBytes: 3456, generatedAt: '2026-12-27T10:05:00.000Z',
  tasks: [{code: 'P1.T1', status: 'succeeded'}],
  acResults: [
    {id: 'ac-1', criterion: '夹具验收一', status: 'passed', gateCommand: 'node --test test/a.test.mjs'},
    {id: 'ac-2', criterion: '夹具验收二', status: 'passed', gateCommand: 'node --test test/b.test.mjs'},
  ],
};
const manifestBad = {
  runId: 'run-bad', fileCount: 9, totalBytes: 2000, generatedAt: '2026-12-27T11:10:00.000Z',
  tasks: [{code: 'P1.T1', status: 'succeeded'}],
  acResults: [
    {id: 'ac-1', criterion: '夹具验收一', status: 'passed', gateCommand: 'node --test test/a.test.mjs'},
    {id: 'ac-2', criterion: '夹具验收二', status: 'failed', gateCommand: 'node --test test/b.test.mjs'},
  ],
};

const extensionListFixture = {
  pluginsDir: 'C:/bpq/plugins',
  extensions: [
    {id: 'debugger-guard', name: '调试断点拦截', version: '1.0.0', category: 'verification', description: '检查 debugger 语句。', entry: 'index.mjs', defaultEnabled: true, tags: ['缺陷', '交付'], rules: ['no-debugger'], enabled: true, path: 'plugins/debugger-guard', updatedAt: null},
    {id: 'todo-guard', name: '遗留 TODO 注释统计', version: '1.0.0', category: 'quality', description: '统计 TODO 注释。', entry: 'index.mjs', defaultEnabled: true, tags: ['技术债'], rules: ['no-todo'], enabled: false, path: 'plugins/todo-guard', updatedAt: '2026-12-28T09:00:00.000Z'},
  ],
  issues: [],
  summary: {total: 2, enabled: 1, categories: {verification: 1, quality: 1, documentation: 0, workflow: 0, integration: 0}},
};
const extensionRunFixture = (dir: string, dirty: boolean) => ({
  dir,
  ranAt: '2026-12-28T09:30:00.000Z',
  results: [
    {extensionId: 'debugger-guard', name: '调试断点拦截', category: 'verification', ok: true, durationMs: 4, findings: dirty ? [{extensionId: 'debugger-guard', rule: 'no-debugger', severity: 'major', message: '发现 debugger 语句：debugger;', path: 'src/app.mjs', line: 7, hint: '删除断点'}] : []},
    {extensionId: 'todo-guard', name: '遗留 TODO 注释统计', category: 'quality', ok: true, durationMs: 2, findings: []},
  ],
  summary: dirty
    ? {extensions: 2, succeeded: 2, failed: 0, findings: 1, blockers: 0, majors: 1, minors: 0, infos: 0, durationMs: 6}
    : {extensions: 2, succeeded: 2, failed: 0, findings: 0, blockers: 0, majors: 0, minors: 0, infos: 0, durationMs: 5},
});
const presetsFixture = {
  presets: [
    {id: 'opencode-go', name: 'OpenCode Go（订阅直连）', protocol: 'openai-compatible', baseUrl: 'https://opencode.ai/inference/go/openai/v1', envKeys: ['OPENCODE_GO_API_KEY'], defaultModel: 'deepseek-v4.1-flash', models: [{id: 'deepseek-v4.1-flash', label: 'Flash', tier: 'fast'}, {id: 'deepseek-v4-pro', label: 'Pro', tier: 'strong'}], region: '国际', tags: ['默认通道'], notes: '默认通道。'},
    {id: 'deepseek', name: 'DeepSeek 官方', protocol: 'openai-compatible', baseUrl: 'https://api.deepseek.com/v1', envKeys: ['DEEPSEEK_API_KEY'], defaultModel: 'deepseek-v4.1-flash', models: [{id: 'deepseek-v4.1-flash', label: 'Flash', tier: 'fast'}, {id: 'deepseek-v4-pro', label: 'Pro', tier: 'strong'}], region: '国内', tags: ['直连'], notes: '直连。'},
    {id: 'anthropic', name: 'Anthropic Claude', protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com/v1', envKeys: ['ANTHROPIC_API_KEY'], defaultModel: 'claude-sonnet-4-5', models: [{id: 'claude-sonnet-4-5', label: 'Sonnet', tier: 'balanced'}], region: '国际', tags: ['Messages'], notes: 'Messages 协议。'},
  ],
  summary: {total: 3, protocols: {'openai-compatible': 2, 'anthropic-messages': 1, gemini: 0, ollama: 0}, local: 0, models: 5},
};
const skillsFixture = {
  skills: [
    {id: 'skill-1', slug: 'fail-closed-gates', title: '失败即阻断的验证与有界返工', category: 'qa', content: '退出码非零必须阻断。', timesUsed: 4, stabilityHours: 64, createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z'},
  ],
};

let serverHits = 0;
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
  req.on('end', () => {
    handleStub(req, res, Buffer.concat(chunks).toString('utf8'));
  });
});

function handleStub(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, bodyText: string): void {
  serverHits += 1;
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const path = url.pathname;
  const send = (status: number, body: unknown): void => {
    res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'});
    res.end(JSON.stringify(body));
  };
  if (path === '/api/health') {
    send(200, {ok: true, version: '0.2.0'});
    return;
  }
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    send(401, {code: 'UNAUTHORIZED', error: 'Bearer 令牌缺失或无效'});
    return;
  }
  if (path === '/api/bootstrap') return send(200, bootstrap);
  if (path === '/api/agent-engine/health') {
    return send(200, {available: true, command: 'node opencode-cli-agent.mjs', executable: 'node', version: 'opencode-cli-agent 1.0.0 (夹具)', checkedAt: '2026-12-27T10:00:00.000Z', config: {concurrency: 2, timeoutMs: 600000, rolesDir: 'roles', model: 'deepseek-v4.1-flash', preflightEnabled: true}});
  }
  if (path === '/api/workflows/wf-1') return send(200, workflowDetail);
  if (path === '/api/runs/run-x1') return send(200, makeRunDetail(true));
  if (path === '/api/runs/run-bad') return send(200, makeRunDetail(false));
  if (path === '/api/runs/run-x1/product/manifest') return send(200, manifestOk);
  if (path === '/api/runs/run-bad/product/manifest') return send(200, manifestBad);
  if (path === '/api/runs/run-nomanifest') return send(200, {...makeRunDetail(true), run: {...runs[0], id: 'run-nomanifest'}});
  if (path === '/api/runs/run-nomanifest/product/manifest') return send(404, {code: 'NOT_FOUND', error: '未找到该运行的产物记录'});
  if (path === '/api/extensions' && req.method === 'GET') return send(200, extensionListFixture);
  if (path === '/api/extensions/run' && req.method === 'POST') {
    let body: any = {};
    try { body = JSON.parse(bodyText || '{}'); } catch { body = {}; }
    const ids: string[] = Array.isArray(body.ids) ? body.ids : [];
    if (ids.includes('nope')) return send(404, {code: 'NOT_FOUND', error: '未知扩展：nope'});
    const dir = String(body.dir ?? '');
    return send(200, extensionRunFixture(dir, dir.endsWith('dirty')));
  }
  if (path === '/api/api-presets' && req.method === 'GET') return send(200, presetsFixture);
  if (path === '/api/skills' && req.method === 'GET') return send(200, skillsFixture);
  send(404, {code: 'NOT_FOUND', error: `no stub for ${path}`});
}

interface CliRun {code: number; stdout: string; stderr: string}
function runCli(args: string[], opts: {baseUrl: string; cwd: string; token?: string; env?: Record<string, string>}): Promise<CliRun> {
  return new Promise((resolvePromise, rejectPromise) => {
    const env: NodeJS.ProcessEnv = {...process.env};
    delete env['ORCH_TOKEN'];
    delete env['ORCH_BASE_URL'];
    delete env['ORCH_DATA_DIR'];
    delete env['ORCH_TOKEN_FILE'];
    delete env['BPQ_CLI_CANDIDATES_JSON'];
    if (opts.token !== undefined) env['ORCH_TOKEN'] = opts.token;
    Object.assign(env, opts.env ?? {});
    const fullArgs = args.includes('--base-url') ? args : [...args, '--base-url', opts.baseUrl];
    const child = spawn(process.execPath, [cli, ...fullArgs], {cwd: opts.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true});
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', c => { stdout += String(c); });
    child.stderr.on('data', c => { stderr += String(c); });
    child.once('error', rejectPromise);
    child.once('close', code => resolvePromise({code: code ?? -1, stdout, stderr}));
  });
}

async function main(): Promise<void> {
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const work = mkdtempSync(join(tmpdir(), 'bpq-cli-verify-'));
  const ok = (args: string[], token = TOKEN) => runCli(args, {baseUrl, cwd: work, token});
  try {
    // 1) 帮助 / 版本 / 用法错误
    let r = await runCli(['--version'], {baseUrl, cwd: work});
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^bpq \d+\.\d+\.\d+/);
    r = await runCli(['--help'], {baseUrl, cwd: work});
    assert.equal(r.code, 0);
    for (const cmd of ['status', 'engines', 'templates', 'workflows', 'workflow', 'runs', 'run', 'gate', 'report', 'bench', 'extensions', 'presets', 'skills']) assert.ok(r.stdout.includes(cmd), `帮助中缺少命令 ${cmd}`);
    r = await runCli(['nope'], {baseUrl, cwd: work});
    assert.equal(r.code, 2, '未知命令应退出 2');
    r = await ok(['workflow']);
    assert.equal(r.code, 2, 'workflow 缺少参数应退出 2');
    assert.match(r.stderr, /用法：bpq workflow/);

    // 2) status（人读 + JSON）
    r = await ok(['status']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /编排器 v0\.2\.0/);
    assert.match(r.stdout, /执行引擎: 可用 · opencode-cli-agent 1\.0\.0/);
    assert.match(r.stdout, /运行中: 无/);
    assert.match(r.stdout, /工作流 1/);
    r = await ok(['status', '--json']);
    assert.equal(r.code, 0, r.stderr);
    const statusJson = JSON.parse(r.stdout);
    assert.equal(statusJson.health.ok, true);
    assert.equal(statusJson.engine.available, true);
    assert.equal(statusJson.counts.workflows, 1);
    assert.equal(statusJson.counts.runs, 2);

    // 3) templates
    r = await ok(['templates']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /内置案例 \/ 模板库（2 个）/);
    assert.match(r.stdout, /preset-a/);
    assert.match(r.stdout, /夹具复杂案例/);
    const tpl = JSON.parse((await ok(['templates', '--json'])).stdout);
    assert.equal(tpl.templates[0].reqs, 3);
    assert.equal(tpl.templates[0].acs, 2);
    assert.equal(tpl.templates[0].modules, 1);

    // 4) workflows / workflow（按 code 解析）
    r = await ok(['workflows']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /WF-101/);
    assert.match(r.stdout, /wf-1/);
    r = await ok(['workflow', 'WF-101']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /WF-101 · 夹具工作流 · 校园集市/);
    assert.match(r.stdout, /规模: 需求 2 · 验收标准 2 · 节点 4（可执行 4/);
    assert.match(r.stdout, /agent-coder 1/);
    assert.match(r.stdout, /AC-01/);
    assert.match(r.stdout, /P1\.T1/);
    const wfJson = JSON.parse((await ok(['workflow', 'wf-1', '--json'])).stdout);
    assert.equal(wfJson.stats.tasks, 1);
    assert.equal(wfJson.acceptanceCriteria.length, 2);

    // 5) runs / run
    r = await ok(['runs', '--limit', '1']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /run-bad/);
    assert.doesNotMatch(r.stdout, /run-x1/);
    const runsJson = JSON.parse((await ok(['runs', '--json'])).stdout);
    assert.equal(runsJson.runs.length, 2);
    assert.equal(runsJson.runs[0].id, 'run-bad', '按开始时间倒序，最新运行排在最前');
    assert.equal(runsJson.runs[1].id, 'run-x1');
    r = await ok(['run', 'run-bad']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /run-bad · WF-101 · v1\.0 · failed/);
    assert.match(r.stdout, /P2\.GATE/);
    assert.match(r.stdout, /编码智能体预算预检/);
    assert.match(r.stdout, /\$2\.5000/);

    // 6) gate：成功退出 0 / 失败退出 1 / 产物未生成
    r = await ok(['gate', 'run-x1']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /门禁判定: 通过/);
    assert.match(r.stdout, /独立浏览器门禁: 通过/);
    assert.match(r.stdout, /AC 验收（2\/2 通过）/);
    assert.match(r.stdout, /产物快照: 12 个文件/);
    const gateJson = JSON.parse((await ok(['gate', 'run-x1', '--json'])).stdout);
    assert.equal(gateJson.verdict.ok, true);
    assert.equal(gateJson.browserGate.passed, true);
    assert.equal(gateJson.manifest.acResults.length, 2);
    r = await ok(['gate', 'run-bad']);
    assert.equal(r.code, 1, '失败运行 gate 应退出 1');
    assert.match(r.stdout, /门禁判定: 未通过/);
    assert.match(r.stdout, /运行状态为 failed/);
    assert.match(r.stdout, /AC 未通过 1 条/);
    r = await ok(['gate', 'run-nomanifest']);
    assert.equal(r.code, 0, '无产物清单但运行成功时门禁仍判通过');
    assert.match(r.stdout, /产物快照: 尚未生成（HTTP 404）/);

    // 7) report --out
    const outFile = join(work, 'report.md');
    r = await ok(['report', 'run-x1', '--out', outFile]);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(existsSync(outFile), 'report 应写出文件');
    const md = readFileSync(outFile, 'utf8');
    assert.match(md, /# 验收报告 · run-x1/);
    assert.match(md, /## 1 · 门禁结果/);
    assert.match(md, /AC 验收（2\/2 通过）/);
    assert.match(md, /## 2 · 节点执行/);
    assert.match(md, /门禁判定：\*\*通过\*\*/);
    r = await ok(['report', 'run-x1']);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /# 验收报告 · run-x1/);

    // 8) 401 与连接被拒
    r = await ok(['status'], 'wrong-token');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /未授权（401）/);
    const closed = createServer();
    await new Promise<void>(res => closed.listen(0, '127.0.0.1', res));
    const closedAddr = closed.address();
    assert.ok(closedAddr && typeof closedAddr !== 'string');
    const deadUrl = `http://127.0.0.1:${closedAddr.port}`;
    await new Promise<void>(res => closed.close(() => res()));
    r = await runCli(['status', '--base-url', deadUrl, '--timeout', '1500'], {baseUrl, cwd: work, token: TOKEN});
    assert.equal(r.code, 1);
    assert.match(r.stderr, /无法连接编排器/);

    // 9) 无 --token 时自动读取 <cwd>/.orchestrator/web-access-token
    const tokenWork = mkdtempSync(join(tmpdir(), 'bpq-cli-token-'));
    mkdirSync(join(tokenWork, '.orchestrator'), {recursive: true});
    writeFileSync(join(tokenWork, '.orchestrator', 'web-access-token'), `${TOKEN}\n`, 'utf8');
    try {
      r = await runCli(['status'], {baseUrl, cwd: tokenWork});
      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stdout, /健康检查: ok/);
    } finally {
      rmSync(tokenWork, {recursive: true, force: true});
    }

    // 10) engines：本机 CLI 探测（用 BPQ_CLI_CANDIDATES_JSON 注入夹具：可用 + 缺失各一）+ 编排器当前引擎
    const fakeCli = join(work, 'fake-cli.mjs');
    writeFileSync(fakeCli, "if (process.argv.includes('--version')) { console.log('fake-agent-cli 4.2.0'); process.exit(0); }\n", 'utf8');
    const candidates = JSON.stringify([
      {id: 'fake', label: '夹具 CLI', wrapper: 'scripts/claude-cli-agent.mjs', command: process.execPath, args: [fakeCli, '--version']},
      {id: 'missing', label: '缺失 CLI', wrapper: '—', command: 'definitely-missing-bpq-cli-xyz-000', args: ['--version']},
    ]);
    r = await runCli(['engines'], {baseUrl, cwd: work, token: TOKEN, env: {BPQ_CLI_CANDIDATES_JSON: candidates}});
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /本机编码 CLI 探测（2 个候选 · 可用 1 · 有原生包装器且可用 1）/);
    assert.match(r.stdout, /fake-agent-cli 4\.2\.0/);
    assert.match(r.stdout, /未安装/);
    assert.match(r.stdout, /编排器当前执行引擎:/);
    assert.match(r.stdout, /opencode-cli-agent 1\.0\.0/);
    const enginesJson = JSON.parse((await runCli(['engines', '--json'], {baseUrl, cwd: work, token: TOKEN, env: {BPQ_CLI_CANDIDATES_JSON: candidates}})).stdout);
    assert.equal(enginesJson.local.length, 2);
    assert.equal(enginesJson.local[0].available, true);
    assert.equal(enginesJson.local[0].version, 'fake-agent-cli 4.2.0');
    assert.equal(enginesJson.local[1].available, false);
    assert.equal(enginesJson.summary.available, 1);
    assert.equal(enginesJson.serverEngine.available, true);
    // 编排器不可达时仍返回本机探测结果（不因服务未启动而失败）
    r = await runCli(['engines', '--json', '--base-url', deadUrl, '--timeout', '1200'], {baseUrl, cwd: work, token: TOKEN, env: {BPQ_CLI_CANDIDATES_JSON: candidates}});
    assert.equal(r.code, 0, 'engines 在编排器不可达时必须仍输出本机探测（退出 0）');
    const offlineEngines = JSON.parse(r.stdout);
    assert.equal(offlineEngines.serverReachable, false);
    assert.equal(offlineEngines.summary.available, 1);
    assert.ok(serverHits > 10, '桩服务器应被多次访问');

    // 11) bench：读取 V-Bench 三评估轴结果（本地文件，无需工作台）；全检出退出 0，有漏检退出 1，缺文件报错退出 1
    const benchDir = join(work, 'bench-results');
    mkdirSync(benchDir, {recursive: true});
    const benchFixture = {
      benchmark: '编排器 V-Bench v2.1 · multi-product + preflight',
      generatedAt: '2026-12-28T06:25:00.000Z',
      totals: {suites: 3, products: 2, mutants: 67, defects: 57, caughtEither: 57, missed: 0, controls: 10, controlsOk: 10, falsePositives: 0, productDefects: 48, caughtByTests: 45, caughtByBrowser: 11, caughtByBoth: 8, testsOnly: 37, browserOnly: 3},
      suites: [
        {id: 'campus-v2', kind: 'product', summary: {defects: {total: 31, caughtEither: 31}, controls: {total: 3, ok: 3, falsePositives: 0}, totalDurationSec: 123}},
        {id: 'cli-r2', kind: 'product', summary: {defects: {total: 17, caughtEither: 17}, controls: {total: 3, ok: 3, falsePositives: 0}, totalDurationSec: 89}},
        {id: 'preflight', kind: 'preflight', summary: {defects: {total: 9, caughtEither: 9}, controls: {total: 4, ok: 4, falsePositives: 0}, totalDurationSec: 1}},
      ],
      ablation: { 'campus-v2': [{id: 'tests-only', caught: 28, total: 31}, {id: 'browser-only', caught: 7, total: 31}, {id: 'both', caught: 31, total: 31}] },
    };
    writeFileSync(join(benchDir, 'vbench-v2.json'), JSON.stringify(benchFixture, null, 2), 'utf8');
    r = await runCli(['bench', '--dir', benchDir], {baseUrl, cwd: work, token: TOKEN});
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /V-Bench 三评估轴结果 · 编排器 V-Bench v2\.1/);
    assert.match(r.stdout, /总览: 3 套件 · 67 突变体（种子缺陷 57 \+ 对照 10）/);
    assert.match(r.stdout, /检出: 57\/57 · 漏检 0 · 对照通过 10\/10 · 误报 0 · 判定 PASS/);
    assert.match(r.stdout, /campus-v2\s+product\s+31\s+31\/31/);
    assert.match(r.stdout, /preflight\s+preflight\s+9\s+9\/9/);
    assert.match(r.stdout, /campus-v2: tests-only 28\/31 · browser-only 7\/31 · both 31\/31/);
    const benchJson = JSON.parse((await runCli(['bench', '--dir', benchDir, '--json'], {baseUrl, cwd: work, token: TOKEN})).stdout);
    assert.equal(benchJson.totals.caughtEither, 57);
    assert.equal(benchJson.suites.length, 3);
    // 有漏检 → 退出 1
    const badDir = join(work, 'bench-bad');
    mkdirSync(badDir, {recursive: true});
    writeFileSync(join(badDir, 'vbench-v2.json'), JSON.stringify({...benchFixture, totals: {...benchFixture.totals, caughtEither: 56, missed: 1}}, null, 2), 'utf8');
    r = await runCli(['bench', '--dir', badDir], {baseUrl, cwd: work, token: TOKEN});
    assert.equal(r.code, 1, '有漏检时 bench 应退出 1');
    assert.match(r.stdout, /漏检 1/);
    // 指定目录不存在 → 退出 1 + 报错
    r = await runCli(['bench', '--dir', join(work, 'no-such-bench')], {baseUrl, cwd: work, token: TOKEN});
    assert.equal(r.code, 1);
    assert.match(r.stderr, /没有 vbench-v2\.json/);
    // 帮助里列出 bench 命令
    r = await runCli(['--help'], {baseUrl, cwd: work, token: TOKEN});
    assert.match(r.stdout, /bench \[--dir DIR\]/);

    // 12) extensions：扩展注册中心（列表 / run 审计退出码 / JSON / 别名 plugins / 未知子命令 / 404）
    r = await ok(['extensions']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /扩展注册中心 · 2 个插件（已启用 1）· 目录: C:\/bpq\/plugins/);
    assert.match(r.stdout, /分类: verification 1 · quality 1/);
    assert.match(r.stdout, /debugger-guard/);
    assert.match(r.stdout, /启用/);
    assert.match(r.stdout, /停用/);
    const extJson = JSON.parse((await ok(['extensions', '--json'])).stdout);
    assert.equal(extJson.summary.total, 2);
    assert.equal(extJson.extensions[1].enabled, false);
    const aliasRun = await ok(['plugins']);
    assert.equal(aliasRun.code, 0, 'plugins 是 extensions 的别名');
    r = await ok(['extensions', 'run', '--dir', join(work, 'dirty')]);
    assert.equal(r.code, 1, '有严重/阻断发现时审计应退出 1');
    assert.match(r.stdout, /扩展审计/);
    assert.match(r.stdout, /判定 WARN/);
    assert.match(r.stdout, /发现: 1 条（阻断 0 \/ 严重 1 \/ 轻微 0 \/ 提示 0）/);
    assert.match(r.stdout, /\[major\] no-debugger · src\/app\.mjs:7 — 发现 debugger 语句/);
    assert.match(r.stdout, /提示: 删除断点/);
    r = await ok(['extensions', 'run', '--dir', join(work, 'clean')]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /判定 PASS/);
    assert.match(r.stdout, /发现: 0 条/);
    const runJson = JSON.parse((await ok(['extensions', 'run', '--dir', join(work, 'dirty'), '--json'])).stdout);
    assert.equal(runJson.summary.majors, 1);
    assert.equal(runJson.results[0].extensionId, 'debugger-guard');
    r = await ok(['extensions', 'run', '--dir', join(work, 'clean'), 'nope']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /请求失败 HTTP 404.*未知扩展：nope/);
    r = await ok(['extensions', 'bogus']);
    assert.equal(r.code, 2, '未知子命令应退出 2');
    assert.match(r.stderr, /未知子命令：bpq extensions bogus/);

    // 13) presets：多供应商 API 预设（列表 / 详情 / JSON / 未知 id）
    r = await ok(['presets']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /API 预设目录 · 3 个预设 · 模型 5 · 本地 0/);
    assert.match(r.stdout, /openai-compatible 2 · anthropic-messages 1/);
    assert.match(r.stdout, /opencode-go/);
    assert.match(r.stdout, /deepseek-v4\.1-flash/);
    assert.match(r.stdout, /ANTHROPIC_API_KEY/);
    r = await ok(['presets', 'deepseek']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /deepseek · DeepSeek 官方/);
    assert.match(r.stdout, /Base URL: https:\/\/api\.deepseek\.com\/v1/);
    assert.match(r.stdout, /密钥环境变量: DEEPSEEK_API_KEY/);
    assert.match(r.stdout, /候选模型: deepseek-v4\.1-flash（fast） · deepseek-v4-pro（strong）/);
    const presetsJson = JSON.parse((await ok(['presets', '--json'])).stdout);
    assert.equal(presetsJson.presets.length, 3);
    assert.equal(presetsJson.summary.protocols['anthropic-messages'], 1);
    r = await ok(['presets', 'no-such-preset']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /未知 API 预设：no-such-preset/);

    // 14) skills：技能库
    r = await ok(['skills']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /技能库 · 1 条/);
    assert.match(r.stdout, /fail-closed-gates/);
    assert.match(r.stdout, /失败即阻断的验证与有界返工/);
    const skillsJson = JSON.parse((await ok(['skills', '--json'])).stdout);
    assert.equal(skillsJson.skills[0].timesUsed, 4);

    console.log('[PASS] bpq-cli: 14 组用例（帮助/用法、status、engines、templates、workflow(s)、run(s)、gate 通过/失败/无快照、report、401/断连、令牌文件自动发现、bench 三评估轴结果/漏检退出码/缺文件报错、extensions 列表/审计退出码/别名/404/未知子命令、presets 列表/详情/未知 id、skills）');
  } finally {
    await new Promise<void>(res => server.close(() => res()));
    rmSync(work, {recursive: true, force: true});
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
