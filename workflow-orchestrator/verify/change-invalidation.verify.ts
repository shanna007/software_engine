/**
 * 变更失效传播验证门禁。
 *
 * 回答「改一条需求，到底要重跑多少」：把当前方案与某次运行当时锁定的方案对齐，
 * 算出作废产物、可复用节点与必须重验的验收标准。
 *
 * 覆盖：纯函数差分（需求/验收/节点增删改）、策略判定（none/patch/partial/full）、
 * 复用率、下游闭包重跑集合，以及真实 HTTP + SQLite（改规格 → 扫描 → 登记）。
 */

import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  computeRunInvalidation,
  diffPlans,
  rerunResetSet,
  summarizeInvalidation,
} from '../src/core/change-invalidation.ts';
import type {
  GoalSpec,
  GraphEdge,
  GraphNode,
  WorkflowRunRecord,
} from '../src/shared/types.ts';
import {createOrchestratorRuntime} from '../src/server/runtime.ts';
import type {BootstrapSnapshot, WorkflowDetailSnapshot} from '../src/shared/api.ts';

function goalSpec(overrides: Partial<GoalSpec> = {}): GoalSpec {
  return {
    id: 'goal-1',
    workflowId: 'wf-test',
    rawMarkdown: '',
    title: '变更失效测试',
    goal: '验证变更失效传播',
    inputs: [],
    outputs: [],
    constraints: [],
    domainRules: [],
    requirements: [
      {id: 'r1', code: 'FR-01', title: '登录', description: '学号登录', priority: 'must', verifyHint: 'x'},
      {id: 'r2', code: 'FR-02', title: '下单', description: '下单扣库存', priority: 'must', verifyHint: 'x'},
      {id: 'r3', code: 'FR-03', title: '检索', description: '关键词检索', priority: 'must', verifyHint: 'x'},
    ],
    acceptanceCriteria: [
      {id: 'a1', code: 'AC-01', label: '登录通过', requirementId: 'r1', verifyCommand: 'node --test test/auth.test.mjs', verified: false},
      {id: 'a2', code: 'AC-02', label: '下单通过', requirementId: 'r2', verifyCommand: 'node --test test/order.test.mjs', verified: false},
      {id: 'a3', code: 'AC-03', label: '检索通过', requirementId: 'r3', verifyCommand: 'node --test test/search.test.mjs', verified: false},
    ],
    assumptions: [],
    updatedAt: '2026-12-12T00:00:00.000Z',
    ...overrides,
  };
}

function taskNode(code: string, id: string, refs: string[]): GraphNode {
  return {
    id,
    scopeId: 'wf-test',
    code,
    parentWbsId: null,
    containerNodeId: null,
    phaseId: null,
    phaseTitle: '阶段 2',
    depth: 1,
    kind: 'task',
    executorKind: 'agent',
    capabilityId: 'native-api',
    assignedRole: 'worker',
    assignedModel: null,
    title: code,
    description: '',
    planningRationale: '理由',
    requirementRefs: refs,
    inputContract: '上游',
    outputContract: '产物',
    fileScope: [`src/${code.toLowerCase()}/**`],
    gateCommand: null,
    branchCondition: null,
    status: 'pending',
    attemptCount: 0,
    maxAttempts: 3,
    collapsed: false,
    positionX: 0,
    positionY: 0,
    width: 200,
    height: 70,
    outputSummary: '',
    restoreTargetCheckpointId: null,
    updatedAt: '2026-12-12T00:00:00.000Z',
  };
}

function controlNode(code: string, id: string, kind: GraphNode['kind']): GraphNode {
  return {...taskNode(code, id, []), kind, fileScope: [], gateCommand: kind === 'gate_shell' ? 'node --test test/' : null};
}

async function main(): Promise<void> {
  const baseNodes = [
    taskNode('P2.T1', 'n1', ['FR-01']),
    taskNode('P2.T2', 'n2', ['FR-02']),
    taskNode('P2.T3', 'n3', ['FR-03']),
    controlNode('P3.GATE', 'g', 'gate_shell'),
    controlNode('P3.QA', 'q', 'qa_audit'),
  ];

  // ---- 1. 纯差分 --------------------------------------------------------
  const sameDiff = diffPlans({goalSpec: goalSpec(), nodes: baseNodes}, {goalSpec: goalSpec(), nodes: baseNodes});
  assert.equal(sameDiff.changed, false, '完全一致时不应判定为变化');

  const addedSpec = goalSpec({
    requirements: [
      ...goalSpec().requirements,
      {id: 'r4', code: 'FR-04', title: '评价', description: '双向评价', priority: 'must', verifyHint: 'x'},
    ],
    acceptanceCriteria: [
      ...goalSpec().acceptanceCriteria,
      {id: 'a4', code: 'AC-04', label: '评价通过', requirementId: 'r4', verifyCommand: 'node --test test/review.test.mjs', verified: false},
    ],
  });
  const addedDiff = diffPlans({goalSpec: goalSpec(), nodes: baseNodes}, {goalSpec: addedSpec, nodes: baseNodes});
  assert.deepEqual(addedDiff.addedRequirements, ['FR-04']);
  assert.deepEqual(addedDiff.addedAcceptance, ['AC-04']);
  assert.equal(addedDiff.removedRequirements.length, 0);
  assert.equal(addedDiff.changed, true);

  const modifiedSpec = goalSpec({
    requirements: goalSpec().requirements.map(r =>
      r.code === 'FR-02' ? {...r, description: '下单扣库存并要求幂等'} : r,
    ),
    acceptanceCriteria: goalSpec().acceptanceCriteria.map(a =>
      a.code === 'AC-02' ? {...a, verifyCommand: 'node --test test/order-v2.test.mjs'} : a,
    ),
  });
  const modifiedDiff = diffPlans({goalSpec: goalSpec(), nodes: baseNodes}, {goalSpec: modifiedSpec, nodes: baseNodes});
  assert.deepEqual(modifiedDiff.modifiedRequirements, ['FR-02']);
  assert.deepEqual(modifiedDiff.reverifyAcceptance, ['AC-02']);
  assert.equal(modifiedDiff.addedRequirements.length, 0);

  const removedDiff = diffPlans(
    {goalSpec: goalSpec(), nodes: baseNodes},
    {
      goalSpec: goalSpec({
        requirements: goalSpec().requirements.filter(r => r.code !== 'FR-03'),
        acceptanceCriteria: goalSpec().acceptanceCriteria.filter(a => a.code !== 'AC-03'),
      }),
      nodes: baseNodes.filter(n => n.code !== 'P2.T3'),
    },
  );
  assert.deepEqual(removedDiff.removedRequirements, ['FR-03']);
  assert.deepEqual(removedDiff.removedNodeCodes, ['P2.T3']);

  // ---- 2. 策略判定与复用率 ----------------------------------------------
  const runRecord: WorkflowRunRecord = {
    id: 'run-test',
    workflowId: 'wf-test',
    versionId: 'ver-test',
    versionTag: 'v1.0',
    title: 't',
    status: 'succeeded',
    permissionTier: 'supervised',
    worktreePath: '',
    gitBranch: '',
    baseCommitSha: '',
    verifyCommand: 'node --test test/',
    maxReworkIterations: 3,
    reworkCount: 0,
    totalNodes: baseNodes.length,
    completedNodes: baseNodes.length,
    failedNodes: 0,
    skippedNodes: 0,
    startedAt: '2026-12-12T00:00:00.000Z',
    finishedAt: '2026-12-12T00:05:00.000Z',
    updatedAt: '2026-12-12T00:05:00.000Z',
  };
  const runNodes = baseNodes.map(n => ({...n, status: 'succeeded' as const}));

  const none = computeRunInvalidation({
    run: runRecord,
    before: {goalSpec: goalSpec(), nodes: baseNodes},
    after: {goalSpec: goalSpec(), nodes: baseNodes},
    runNodes,
  });
  assert.equal(none.strategy, 'none', '方案未变时不应要求重跑');
  assert.equal(none.rerunNodeCodes.length, 0);
  assert.equal(none.reuseRate, 1, '方案未变时复用率应为 1');

  const partial = computeRunInvalidation({
    run: runRecord,
    before: {goalSpec: goalSpec(), nodes: baseNodes},
    after: {goalSpec: modifiedSpec, nodes: baseNodes},
    runNodes,
  });
  assert.equal(partial.strategy, 'partial', '只改一条需求应得到局部重跑');
  assert.ok(partial.rerunNodeCodes.includes('P2.T2'), '受影响需求对应的任务必须重跑');
  assert.ok(!partial.rerunNodeCodes.includes('P2.T1'), '不受影响的任务不得重跑');
  assert.ok(
    partial.rerunNodeCodes.includes('P3.GATE') && partial.rerunNodeCodes.includes('P3.QA'),
    '验证类节点必须重跑',
  );
  assert.equal(partial.reusableNodeCodes.length, 2, '另外两个任务可复用');
  assert.ok(partial.reuseRate > 0 && partial.reuseRate < 1);
  assert.deepEqual([...partial.invalidatedAcceptanceCodes].sort(), ['AC-02']);
  assert.match(partial.summary, /partial/);

  const patch = computeRunInvalidation({
    run: runRecord,
    before: {goalSpec: goalSpec(), nodes: baseNodes},
    after: {goalSpec: addedSpec, nodes: baseNodes},
    runNodes,
  });
  assert.equal(patch.strategy, 'patch', '纯新增需求且不改既有节点时应为补丁级');
  assert.ok(patch.rerunNodeCodes.includes('P3.GATE'));

  const full = computeRunInvalidation({
    run: runRecord,
    before: {goalSpec: goalSpec(), nodes: baseNodes},
    after: {
      goalSpec: goalSpec({
        requirements: goalSpec().requirements.map(r => ({...r, description: `${r.description}（改）`})),
      }),
      nodes: baseNodes,
    },
    runNodes,
  });
  assert.equal(full.strategy, 'full', '全部需求都变时应判为整包重跑');

  const report = summarizeInvalidation('wf-test', [none, partial, patch]);
  assert.match(report.summary, /3 次历史运行中有 2 次受本次变更影响/);

  // ---- 3. 下游闭包重跑集合 ----------------------------------------------
  const edges: GraphEdge[] = [
    {id: 'e1', scopeId: 'wf-test', sourceNodeId: 'n2', targetNodeId: 'g', kind: 'dep', label: 'dep', conditionExpr: null},
    {id: 'e2', scopeId: 'wf-test', sourceNodeId: 'g', targetNodeId: 'q', kind: 'dep', label: 'dep', conditionExpr: null},
  ];
  const resetIds = rerunResetSet(partial, baseNodes, edges);
  assert.ok(resetIds.includes('n2'), '受影响节点必须重置');
  assert.ok(resetIds.includes('g') && resetIds.includes('q'), '下游必须一并重置');
  assert.ok(!resetIds.includes('n1') && !resetIds.includes('n3'), '无关节点不得重置');

  // ---- 4. 真实 HTTP + SQLite --------------------------------------------
  const tempRoot = mkdtempSync(join(tmpdir(), 'orch-verify-invalidation-'));
  const runtime = await createOrchestratorRuntime({
    dataDir: tempRoot,
    port: 0,
    staticDir: null,
    seedSample: true,
  });
  try {
    const headers = {
      Authorization: `Bearer ${runtime.sessionToken}`,
      'Content-Type': 'application/json',
    };
    const call = async <T>(path: string, init?: {method?: string; body?: unknown}, expected = 200): Promise<T> => {
      const res = await fetch(`${runtime.baseUrl}${path}`, {
        method: init?.method ?? 'GET',
        headers,
        ...(init?.body === undefined ? {} : {body: JSON.stringify(init.body)}),
      });
      const text = await res.text();
      assert.equal(res.status, expected, `${init?.method ?? 'GET'} ${path} → ${res.status}: ${text.slice(0, 300)}`);
      return JSON.parse(text) as T;
    };

    const bootstrap = await call<BootstrapSnapshot>('/api/bootstrap');
    const workflowId = bootstrap.workflows[0]!.id;
    const detail = await call<WorkflowDetailSnapshot>(`/api/workflows/${workflowId}`);
    const version = await call<{version: {id: string; versionTag: string}}>(
      `/api/workflows/${workflowId}/confirm-version`,
      {method: 'POST', body: {frozenBy: '变更门禁'}},
      201,
    );
    const fakeRun: WorkflowRunRecord = {
      ...runRecord,
      id: 'run-inv01',
      workflowId,
      versionId: version.version.id,
      versionTag: version.version.versionTag,
      status: 'succeeded',
      totalNodes: detail.nodes.length,
      completedNodes: detail.nodes.length,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      updatedAt: new Date().toISOString(),
    };
    runtime.store.createRun(fakeRun);

    const before = await call<{summary: string; runs: {strategy: string}[]}>(
      `/api/workflows/${workflowId}/invalidations`,
    );
    assert.equal(before.runs[0]?.strategy, 'none', '未改动前应为 none');

    // 改一条需求的描述 → 触发局部重跑
    const targetReq = detail.goalSpec.requirements[0]!;
    await call<WorkflowDetailSnapshot>(`/api/workflows/${workflowId}/spec`, {
      method: 'POST',
      body: {
        requirements: detail.goalSpec.requirements.map(r =>
          r.id === targetReq.id ? {...r, description: `${r.description}（需求变更：需支持并发）`} : r,
        ),
      },
    });

    const after = await call<{runs: {strategy: string; rerunNodeCodes: string[]; reuseRate: number}[]}>(
      `/api/workflows/${workflowId}/invalidations`,
    );
    assert.notEqual(after.runs[0]?.strategy, 'none', '改需求后必须判定为受影响');
    assert.ok((after.runs[0]?.rerunNodeCodes.length ?? 0) > 0, '必须给出需要重跑的节点');
    assert.ok(
      (after.runs[0]?.reuseRate ?? 0) < 1,
      '存在重跑节点时复用率必须小于 1',
    );

    const scanned = await call<{summary: string}>(
      `/api/workflows/${workflowId}/invalidations/scan`,
      {method: 'POST', body: {actor: '课程教师'}},
    );
    assert.match(scanned.summary, /受本次变更影响/);
    const persisted = runtime.store.listInvalidations(workflowId);
    assert.equal(persisted.length, 1, '扫描结果必须持久化');
    assert.notEqual(persisted[0]!.strategy, 'none');
    const audit = runtime.store
      .listRecentAudit(30)
      .find(entry => entry.title.includes('变更失效传播扫描'));
    assert.ok(audit, '扫描必须写入审计台账');

    console.log(`[PASS] 变更差分：需求 +1/-1/改 1、验收 +1/重验 1、节点 +0/-1 均被准确识别`);
    console.log(`[PASS] 失效判定：none/patch/partial/full 四档策略与复用率计算正确`);
    console.log(
      `[PASS] 局部重跑：改 1 条需求只重跑 ${partial.rerunNodeCodes.length} 个节点，`
        + `复用 ${partial.reusableNodeCodes.length}/3 任务（复用率 ${Math.round(partial.reuseRate * 100)}%）`,
    );
    console.log('[PASS] HTTP + SQLite：改规格 → 扫描 → 登记 → 审计链路可用');
  } finally {
    await runtime.stop();
    rmSync(tempRoot, {recursive: true, force: true});
  }
}

await main();
console.log('[PASS] change-invalidation：变更失效传播全部断言通过');
