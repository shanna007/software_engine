/**
 * 节点验收契约回归：
 * - 前端/验收/门禁节点必须带验证分级与证据要求；
 * - 最终门禁必须能按证据要求判定成功与缺失；
 * - 不依赖模型自报，证据由宿主按文件、AC 命令、浏览器检查计算。
 */

import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  applyVerificationContracts,
  evaluateNodeEvidence,
  planRequiresBrowserUi,
} from '../src/core/verification.ts';
import {OrchestratorStore} from '../src/store/database.ts';
import type {GoalSpec, GraphNode} from '../src/shared/types.ts';

const browserGoal = {
  id: 'goal',
  title: '校园二手交易平台',
  goal: '可浏览器操作的校园二手交易平台',
  constraints: [
    '必须交付可在浏览器中操作的 Web 页面：`npm start` 必须启动 `src/web/server.mjs`。',
  ],
  requirements: [
    {
      id: 'r15',
      code: 'FR-15',
      title: '前端页面',
      description: '浏览器提供商品、购物车、订单、个人中心页面。',
      priority: 'must',
      verifyHint: 'node --test test/ui-smoke.test.mjs',
    },
  ],
  acceptanceCriteria: [
    {
      id: 'ac11',
      code: 'AC-11',
      label: 'FR-15 五个浏览器可操作页面与登录表单',
      requirementId: 'r15',
      verifyCommand: 'node --test test/ui-smoke.test.mjs',
      verified: false,
    },
  ],
  inputs: [],
  outputs: [],
  domainRules: [],
  assumptions: [],
  updatedAt: '2026-12-22T00:00:00.000Z',
} as unknown as GoalSpec;

function makeNode(overrides: Partial<GraphNode>): GraphNode {
  return {
    id: `node-${overrides.code ?? 'x'}`,
    scopeId: 'scope',
    code: 'P2.T12',
    parentWbsId: null,
    containerNodeId: null,
    phaseId: null,
    phaseTitle: '',
    depth: 1,
    kind: 'task',
    executorKind: 'agent',
    capabilityId: 'native-api',
    assignedRole: 'worker',
    assignedModel: null,
    title: '',
    description: '',
    planningRationale: '',
    requirementRefs: ['FR-15'],
    requirementOwnership: 'implements',
    inputContract: 'input',
    outputContract: 'output',
    fileScope: ['src/web/**'],
    gateCommand: null,
    branchCondition: null,
    status: 'succeeded',
    attemptCount: 1,
    maxAttempts: 2,
    collapsed: false,
    positionX: 0,
    positionY: 0,
    width: 1,
    height: 1,
    outputSummary: '',
    restoreTargetCheckpointId: null,
    updatedAt: '2026-12-22T00:00:00.000Z',
    ...overrides,
  };
}

assert.equal(planRequiresBrowserUi(browserGoal), true);

const frontend = makeNode({code: 'P2.T12', title: '前端页面'});
const acceptance = makeNode({
  code: 'P2.T15',
  title: '自动化验收模块',
  requirementOwnership: 'verifies',
  fileScope: ['test/**', 'package.json', 'README.md', 'scripts/**'],
});
const gate = makeNode({
  code: 'P3.GATE',
  kind: 'gate_shell',
  executorKind: 'tool',
  capabilityId: 'tool:shell',
  requirementOwnership: 'verifies',
  fileScope: [],
});
const auth = makeNode({
  code: 'P2.T1',
  title: '账号与校园身份认证',
  fileScope: ['src/auth/**'],
});

const contracted = applyVerificationContracts(
  [frontend, acceptance, gate, auth],
  browserGoal,
);
const frontendContract = contracted.find(node => node.code === 'P2.T12')!;
assert.equal(frontendContract.verificationClass, 'deterministic');
assert.ok(
  frontendContract.evidenceRequirements?.some(item => item.kind === 'artifact'),
  '前端节点必须要求产物证据',
);
assert.ok(
  frontendContract.evidenceRequirements?.some(item => item.kind === 'browser'),
  '浏览器页面节点必须要求浏览器证据',
);
const acceptanceContract = contracted.find(node => node.code === 'P3.GATE')!;
assert.ok(
  acceptanceContract.evidenceRequirements?.some(item => item.kind === 'gate'),
  '门禁节点必须要求命令门禁证据',
);
assert.ok(
  acceptanceContract.evidenceRequirements?.some(item => item.kind === 'tests'),
  '门禁节点必须要求测试证据',
);
assert.ok(
  acceptanceContract.evidenceRequirements?.some(item => item.kind === 'browser'),
  '浏览器规格的门禁节点必须要求浏览器证据',
);
assert.equal(
  contracted.find(node => node.code === 'P2.T15')?.evidenceRequirements?.some(
    item => item.kind === 'tests',
  ),
  true,
);
assert.equal(
  contracted.find(node => node.code === 'P2.T1')?.verificationClass,
  'high_risk',
);

const passingEvidence = evaluateNodeEvidence({
  nodes: contracted,
  goalSpec: browserGoal,
  changedFiles: [
    'src/web/server.mjs',
    'src/auth/student-identity.mjs',
    'test/ui-smoke.test.mjs',
  ],
  commandsPassed: true,
  browserPassed: true,
  testFileExists: relativePath => relativePath.endsWith('.test.mjs'),
});
assert.equal(
  passingEvidence.gaps.length,
  0,
  '产物、AC 测试和浏览器证据齐全时不应报证据缺口',
);
assert.ok(
  passingEvidence.summaryLines.some(line =>
    line.includes('P2.T12') && line.includes('browser=passed'),
  ),
);

const missingArtifact = evaluateNodeEvidence({
  nodes: contracted,
  goalSpec: browserGoal,
  changedFiles: [],
  commandsPassed: true,
  browserPassed: true,
  testFileExists: relativePath => relativePath.endsWith('.test.mjs'),
});
assert.ok(
  missingArtifact.gaps.some(
    gap => gap.nodeCode === 'P2.T12' && gap.kind === 'artifact',
  ),
  '节点没有 fileScope 产物时必须产生 artifact 证据缺口',
);
assert.ok(
  missingArtifact.gaps.some(gap => gap.message.includes('FR-15')),
  '证据缺口必须带需求定位信息，便于派单',
);

const browserMissing = evaluateNodeEvidence({
  nodes: contracted,
  goalSpec: browserGoal,
  changedFiles: [
    'src/web/server.mjs',
    'src/auth/student-identity.mjs',
    'test/ui-smoke.test.mjs',
  ],
  commandsPassed: true,
  browserPassed: false,
  testFileExists: relativePath => relativePath.endsWith('.test.mjs'),
});
assert.ok(
  browserMissing.gaps.some(
    gap => gap.nodeCode === 'P2.T12' && gap.kind === 'browser',
  ),
  '浏览器证据失败必须记录在节点证据结果中',
);

const evidenceDb = mkdtempSync(join(tmpdir(), 'orch-node-evidence-'));
let evidenceStore: OrchestratorStore | null = null;
try {
  evidenceStore = new OrchestratorStore(join(evidenceDb, 'evidence.sqlite'));
  const store = evidenceStore;
  const now = new Date().toISOString();
  const workspace = store.createWorkspace({
    name: 'Evidence Workspace',
    rootPath: join(evidenceDb, 'workspace'),
    defaultBranch: 'main',
    verifyCommand: 'node -e "process.exit(0)"',
  });
  const workflow = store.createWorkflowRecord({
    workspaceId: workspace.id,
    title: 'Evidence Workflow',
    description: '节点证据持久化回归',
    permissionTier: 'supervised',
    verifyCommand: 'node -e "process.exit(0)"',
    maxReworkIterations: 1,
  });
  store.db
    .prepare(
      `INSERT INTO workflow_versions (
        id, workflow_id, version_number, version_tag, label,
        payload_json, frozen_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      'version-evidence',
      workflow.id,
      1,
      'v1',
      'evidence',
      '{}',
      'test',
      now,
    );
  store.createRun({
    id: 'run-evidence',
    workflowId: workflow.id,
    versionId: 'version-evidence',
    versionTag: 'v1',
    title: 'Evidence Run',
    status: 'running',
    permissionTier: 'supervised',
    worktreePath: join(evidenceDb, 'worktree'),
    gitBranch: 'main',
    baseCommitSha: '',
    verifyCommand: 'node -e "process.exit(0)"',
    maxReworkIterations: 1,
    reworkCount: 0,
    totalNodes: 1,
    completedNodes: 0,
    failedNodes: 0,
    skippedNodes: 0,
    startedAt: now,
    finishedAt: null,
    updatedAt: now,
  });
  const baseAttempt = {
    runId: 'run-evidence',
    nodeId: 'node-evidence',
    nodeCode: 'P2.TEVID',
    executorKind: 'agent' as const,
    capabilityId: 'native-api',
    model: 'fixture',
    status: 'succeeded' as const,
    exitCode: 0,
    durationSec: 0.1,
    inputSnapshotJson: '{}',
    outputSummary: '',
    errorMessage: '',
    sessionId: null,
    startedAt: now,
    finishedAt: now,
  };
  store.recordAttempt({...baseAttempt, id: 'att-ev-1', attemptNumber: 1});
  store.recordAttempt({...baseAttempt, id: 'att-ev-2', attemptNumber: 2});
  const evidence = [
    {
      nodeCode: 'P2.TEVID',
      kind: 'artifact' as const,
      status: 'passed' as const,
      summary: 'fileScope 内发现真实产物',
    },
  ];
  store.setNodeEvidence('run-evidence', 'node-evidence', evidence);
  const attempts = store.listAttempts('run-evidence')
    .filter(attempt => attempt.nodeId === 'node-evidence')
    .sort((a, b) => a.attemptNumber - b.attemptNumber);
  assert.deepEqual(
    attempts.find(attempt => attempt.attemptNumber === 2)?.evidence,
    evidence,
    '节点证据必须持久化到最新一次尝试',
  );
  assert.equal(
    attempts.find(attempt => attempt.attemptNumber === 1)?.evidence,
    undefined,
    '节点证据不应回填到旧尝试',
  );
} finally {
  evidenceStore?.close();
  rmSync(evidenceDb, {recursive: true, force: true});
}

console.log(
  '[PASS] verification: 节点验证分级、证据要求与宿主机证据判定全部断言通过',
);
