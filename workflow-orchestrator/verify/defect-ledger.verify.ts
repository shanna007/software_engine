/**
 * 执行期缺陷台账（逐条核销）验证门禁。
 *
 * 对应老师指出的问题：REVIEW 节点会返回「混合缺陷」，整包回退不是最佳返工方式。
 * 本门禁验证：
 *   1. 混合缺陷被规范化成有分类 / 严重度 / 指向 / 证据 / 回归测试的结构化条目；
 *   2. 每条缺陷被派单到唯一责任节点；
 *   3. 回退范围从「整包」收缩到「责任节点及其下游」，并保留未受影响的兄弟分支；
 *   4. 缺陷跨轮次核销：复发保留编号并升级，未再出现即 verified；
 *   5. 派给单个节点的返工简报只含它自己的缺陷且长度受限（控制上下文爆炸）；
 *   6. 阻塞缺陷必须逐条核销或人工豁免，文档类缺陷按确定性规则永不阻塞；
 *   7. HTTP 接口与 SQLite 持久化的真实读写。
 */

import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  canCloseReview,
  carryForwardDefects,
  MAX_BRIEF_CHARS,
  MAX_DEFECTS_PER_ROUND,
  classifyDefect,
  classifySeverity,
  computeDefectClosure,
  computeTargetedRewind,
  normalizeDefects,
  renderOwnerBrief,
} from '../src/core/defect-ledger.ts';
import type {
  GoalSpec,
  GraphEdge,
  GraphNode,
  ReviewDefect,
  WorkflowRunRecord,
} from '../src/shared/types.ts';
import {createOrchestratorRuntime} from '../src/server/runtime.ts';
import type {BootstrapSnapshot, WorkflowDetailSnapshot} from '../src/shared/api.ts';

function node(overrides: Partial<GraphNode> & {id: string; code: string}): GraphNode {
  return {
    scopeId: 'wf-test',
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
    title: overrides.code,
    description: '',
    planningRationale: '理由',
    requirementRefs: [],
    inputContract: '上游',
    outputContract: '产物',
    fileScope: [],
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
    ...overrides,
  } as GraphNode;
}

function edge(source: string, target: string, kind: GraphEdge['kind'] = 'dep'): GraphEdge {
  return {
    id: `${source}->${target}`,
    scopeId: 'wf-test',
    sourceNodeId: source,
    targetNodeId: target,
    kind,
    label: kind,
    conditionExpr: null,
  };
}

const goalSpec = {
  id: 'goal-1',
  workflowId: 'wf-test',
  rawMarkdown: '',
  title: '测试方案',
  goal: '验证逐条核销',
  inputs: [],
  outputs: [],
  constraints: [],
  domainRules: [],
  requirements: [
    {id: 'r1', code: 'FR-01', title: '登录', description: '登录', priority: 'must', verifyHint: 'x'},
    {id: 'r2', code: 'FR-02', title: '下单', description: '下单', priority: 'must', verifyHint: 'x'},
  ],
  acceptanceCriteria: [],
  assumptions: [],
  updatedAt: '2026-12-12T00:00:00.000Z',
} as GoalSpec;

async function main(): Promise<void> {
  // ---- 1. 混合缺陷规范化 ------------------------------------------------
  const findings = [
    'src/auth/login.ts 的会话校验存在越权风险（BLOCKING）',
    'src/order/cart.ts:42 金额使用浮点数计算，可能精度丢失',
    '文档 README 未说明部署步骤，建议补充',
    'AC-02 缺少对应的自动化测试，验收口径缺失',
    'src/auth/login.ts 的会话校验存在越权风险（BLOCKING）', // 重复项应被去重
    '上下文不足：缺少上游下单服务的接口契约',
  ];
  const nodes = [
    node({id: 'n-auth', code: 'P2.T1', requirementRefs: ['FR-01'], fileScope: ['src/auth/**']}),
    node({id: 'n-order', code: 'P2.T2', requirementRefs: ['FR-02'], fileScope: ['src/order/**']}),
    node({id: 'n-doc', code: 'P2.T3', requirementRefs: [], fileScope: ['docs/**']}),
    node({id: 'n-qa', code: 'P3.QA', kind: 'qa_audit', fileScope: []}),
  ];
  const defects = normalizeDefects({
    runId: 'run-1',
    workflowId: 'wf-test',
    sourceNodeCode: 'P3.QA',
    round: 1,
    findings,
    nodes,
    goalSpec,
  });
  assert.equal(defects.length, 5, '重复缺陷必须去重（6 条输入 → 5 条建档）');
  assert.ok(
    defects.length <= MAX_DEFECTS_PER_ROUND,
    '单轮建档数必须受上限保护',
  );
  assert.equal(new Set(defects.map(d => d.bugId)).size, defects.length, 'bugId 必须唯一');
  assert.deepEqual(
    defects.map(d => d.bugId).slice(0, 3),
    ['BUG-R1-01', 'BUG-R1-02', 'BUG-R1-03'],
    'bugId 必须按轮次稳定编号',
  );

  const authDefect = defects.find(d => d.target === 'src/auth/login.ts')!;
  assert.equal(authDefect.category, 'code_defect');
  assert.equal(authDefect.severity, 'blocking');
  assert.equal(authDefect.ownerNodeCode, 'P2.T1', '文件路径必须派单到匹配文件范围的任务');

  const orderDefect = defects.find(d => d.target === 'src/order/cart.ts')!;
  assert.equal(orderDefect.ownerNodeCode, 'P2.T2');
  assert.deepEqual(orderDefect.regressionTests, [], '无测试命令时不臆造回归测试');

  const docDefect = defects.find(d => d.category === 'documentation_evidence')!;
  assert.equal(docDefect.severity, 'detail', '文档类缺陷必须是 detail，永不阻塞');
  assert.equal(
    classifySeverity('文档缺失，且存在严重越权风险', 'documentation_evidence'),
    'detail',
    '文档类的非阻塞规则优先于关键词',
  );

  const gapDefect = defects.find(d => d.category === 'verification_gap')!;
  assert.equal(gapDefect.target, 'AC-02', '验收相关缺陷应指向验收编号');
  assert.equal(
    classifyDefect('AC-02 缺少测试，请执行 npm run test:unit 验证').regressionTests[0],
    'npm run test:unit',
    '缺陷中的测试命令应被提取为回归测试',
  );
  assert.equal(
    classifyDefect(
      '测试失败：[AC-03 test/search.test.mjs] AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: at TestContext.<anonymous>',
    ).category,
    'code_defect',
    'TestContext 堆栈里的 context 不应把断言失败误判为上下文缺口',
  );

  const contextDefect = defects.find(d => d.category === 'context_gap')!;
  assert.ok(contextDefect, '上下文不足应单独分类');
  assert.equal(contextDefect.ownerNodeCode, null, '无法定位时不得随意派单');

  // Windows 门禁/测试输出使用反斜杠路径，必须同样能派单到 test/** 责任节点；
  // 否则缺陷因无法派单而退回整包回退（真实跑通中曾因此多重置 35 个节点）。
  const winDefects = normalizeDefects({
    runId: 'run-win',
    workflowId: 'wf-test',
    sourceNodeCode: 'P3.GATE',
    round: 1,
    findings: ['测试失败：test\\shared-contracts.test.mjs:80:1 断言失败'],
    nodes: [
      node({id: 'n-test', code: 'P2.T15', requirementRefs: [], fileScope: ['test/**']}),
      node({id: 'n-auth2', code: 'P2.T1', requirementRefs: ['FR-01'], fileScope: ['src/auth/**']}),
    ],
    goalSpec,
  });
  assert.equal(
    winDefects[0]?.target,
    'test/shared-contracts.test.mjs',
    'Windows 反斜杠路径应被规范化',
  );
  assert.equal(
    winDefects[0]?.ownerNodeCode,
    'P2.T15',
    'Windows 反斜杠路径也必须派单到 test/** 责任节点',
  );

  // 测试切片是 verifies 后：AC 测试断言失败要追到对应实现者；缺测试文件派给验收切片；
  // package.json / README 这类交付文件仍能按路径回退到验收切片。
  const routingGoal = {
    ...goalSpec,
    acceptanceCriteria: [
      {
        id: 'ac-1',
        code: 'AC-01',
        label: 'FR-01 登录',
        requirementId: 'r1',
        verifyCommand: 'node --test test/auth.test.mjs',
        verified: false,
      },
    ],
  } as GoalSpec;
  const routingNodes = [
    node({
      id: 'n-auth3',
      code: 'P2.T1',
      requirementOwnership: 'implements',
      requirementRefs: ['FR-01'],
      fileScope: ['src/auth/**'],
    }),
    node({
      id: 'n-test3',
      code: 'P2.T15',
      requirementOwnership: 'verifies',
      requirementRefs: ['FR-01'],
      fileScope: ['test/**', 'package.json', 'README.md'],
    }),
  ];
  const routingDefects = normalizeDefects({
    runId: 'run-route',
    workflowId: 'wf-route',
    sourceNodeCode: 'P3.GATE',
    round: 1,
    findings: [
      '测试失败：test\\auth.test.mjs:12:1 断言失败',
      '测试失败：test/order-state.test.mjs ReferenceError: test is not defined at file:///tmp/test/order-state.test.mjs:1:1',
      '✖ AC-01 声明的验收测试文件 test/auth.test.mjs 缺失（验收命令：node --test test/auth.test.mjs）',
      '✖ 缺少根目录 package.json：交付包无法通过 npm start / npm test 一键运行',
    ],
    nodes: routingNodes,
    goalSpec: routingGoal,
  });
  const assertionFailure = routingDefects.find(
    defect => defect.title.includes('断言失败'),
  );
  assert.equal(
    assertionFailure?.ownerNodeCode,
    'P2.T1',
    'AC 测试文件断言失败应追到该 AC 对应的实现 owner，而不是测试作者',
  );
  const missingTest = routingDefects.find(
    defect => defect.category === 'verification_gap',
  );
  assert.equal(
    missingTest?.ownerNodeCode,
    'P2.T15',
    '缺失 AC 测试文件应派给 verifies 测试切片',
  );
  const packageGap = routingDefects.find(defect => defect.target === 'package.json');
  assert.equal(
    packageGap?.ownerNodeCode,
    'P2.T15',
    '交付包文件缺失应回退匹配到拥有 package.json 的验收切片',
  );
  const testHarnessFailure = routingDefects.find(
    defect => defect.title.includes('ReferenceError: test is not defined'),
  );
  assert.equal(
    testHarnessFailure?.ownerNodeCode,
    'P2.T15',
    '测试文件自身遗漏 test 导入应派给验收/测试切片，而不是实现 owner',
  );

  // ---- 2. 局部回退范围 ---------------------------------------------------
  // 图形：P1.CKPT → {T1(auth), T2(order), T3(doc)} → P2.JOIN → P3.QA
  const graphNodes = [
    node({id: 'ckpt', code: 'P1.CKPT', kind: 'checkpoint', fileScope: []}),
    node({id: 'n-auth', code: 'P2.T1', requirementRefs: ['FR-01'], fileScope: ['src/auth/**']}),
    node({id: 'n-order', code: 'P2.T2', requirementRefs: ['FR-02'], fileScope: ['src/order/**']}),
    node({id: 'n-doc', code: 'P2.T3', fileScope: ['docs/**']}),
    node({id: 'join', code: 'P2.JOIN', kind: 'join', fileScope: []}),
    node({id: 'n-qa', code: 'P3.QA', kind: 'qa_audit', fileScope: []}),
    node({id: 'done', code: 'DONE', kind: 'done', fileScope: []}),
  ];
  const graphEdges = [
    edge('ckpt', 'n-auth'),
    edge('ckpt', 'n-order'),
    edge('ckpt', 'n-doc'),
    edge('n-auth', 'join'),
    edge('n-order', 'join'),
    edge('n-doc', 'join'),
    edge('join', 'n-qa'),
    edge('n-qa', 'done'),
  ];
  const plan = computeTargetedRewind({
    owners: ['P2.T1'],
    unassignedBugIds: [],
    nodes: graphNodes,
    edges: graphEdges,
    boundaryNodeId: 'n-qa',
    fullRewindTargetNodeId: 'ckpt',
  });
  assert.equal(plan.applicable, true, '可派单时应启用局部回退');
  assert.ok(plan.savedNodeCount > 0, '局部回退必须比整包回退少重跑节点');
  assert.ok(
    plan.targetedNodeIds.includes('n-auth'),
    '责任节点必须重跑',
  );
  assert.ok(
    plan.targetedNodeIds.includes('join') && plan.targetedNodeIds.includes('n-qa'),
    '责任节点的下游（含审校节点）必须一并重跑',
  );
  assert.ok(
    !plan.targetedNodeIds.includes('n-order') && !plan.targetedNodeIds.includes('n-doc'),
    '与缺陷无关的兄弟分支不得被重跑',
  );
  assert.ok(
    plan.targetedNodeIds.length < plan.fullNodeIds.length,
    '局部集合必须是整包集合的真子集',
  );

  const noOwner = computeTargetedRewind({
    owners: [],
    unassignedBugIds: ['BUG-R1-05'],
    nodes: graphNodes,
    edges: graphEdges,
    boundaryNodeId: 'n-qa',
    fullRewindTargetNodeId: 'ckpt',
  });
  assert.equal(noOwner.applicable, false, '有未派单缺陷时必须退回整包回退');

  // ---- 3. 跨轮次核销 ----------------------------------------------------
  const round2Fresh = normalizeDefects({
    runId: 'run-1',
    workflowId: 'wf-test',
    sourceNodeCode: 'P3.QA',
    round: 2,
    findings: [
      'src/auth/login.ts 的会话校验存在越权风险（BLOCKING）', // 复发
      'src/order/cart.ts:42 金额使用浮点数计算，可能精度丢失', // 复发
    ],
    nodes,
    goalSpec,
  });
  const carried = carryForwardDefects({previous: defects, fresh: round2Fresh, round: 2});
  const recurring = carried.find(d => d.ownerNodeCode === 'P2.T1')!;
  assert.equal(recurring.bugId, 'BUG-R1-01', '复发缺陷必须沿用稳定编号');
  assert.equal(recurring.attempts, 2, '复发必须累加复现次数');
  assert.equal(recurring.severity, 'blocking', '严重度只升不降');
  const fixedDoc = carried.find(d => d.category === 'documentation_evidence')!;
  assert.equal(fixedDoc.status, 'verified', '本轮未再出现的缺陷应判定为已核销');
  const gapCarried = carried.find(d => d.category === 'verification_gap')!;
  assert.equal(gapCarried.status, 'verified', '未再出现的验收缺口同样核销');

  // ---- 4. 逐条派单简报（上下文控制）-------------------------------------
  const brief = renderOwnerBrief(carried, 'P2.T1');
  assert.match(brief, /BUG-R1-01/, '简报必须包含本节点缺陷编号');
  assert.ok(!brief.includes('BUG-R1-02'), '简报不得包含其他节点的缺陷');
  assert.ok(brief.length <= MAX_BRIEF_CHARS + 120, '简报长度必须受限');

  const many: ReviewDefect[] = Array.from({length: 30}, (_, i) => ({
    ...defects[0]!,
    bugId: `BUG-R9-${String(i + 1).padStart(2, '0')}`,
    ownerNodeCode: 'P2.T1',
    status: 'open',
    title: `缺陷 ${i + 1} `.repeat(6),
  }));
  const longBrief = renderOwnerBrief(many, 'P2.T1');
  assert.ok(longBrief.length <= MAX_BRIEF_CHARS + 200, '缺陷很多时简报必须被截断');

  // ---- 5. 关闭门槛 ------------------------------------------------------
  assert.equal(canCloseReview([]).pass, true, '无缺陷可直接关闭');
  assert.equal(canCloseReview(carried).pass, false, '仍有阻塞缺陷时不得关闭');
  const onlyDoc = defects.filter(d => d.category === 'documentation_evidence');
  assert.equal(canCloseReview(onlyDoc).pass, true, '只剩文档类缺陷时应允许关闭');
  const waived = defects.map(d => ({...d, status: 'waived' as const}));
  assert.equal(canCloseReview(waived).pass, true, '人工豁免后应允许关闭');

  // ---- 6. 度量 ----------------------------------------------------------
  const closure = computeDefectClosure('run-1', 2, carried);
  assert.equal(closure.total, carried.length);
  assert.ok(closure.closureRate > 0 && closure.closureRate <= 1, '核销率应在 (0,1]');
  assert.ok(closure.perOwner.length > 0, '必须有派单分布');
  assert.equal(
    closure.perOwner.reduce((sum, row) => sum + row.total, 0),
    carried.length,
    '派单分布总数必须与缺陷总数一致',
  );

  // ---- 7. 真实 HTTP + SQLite --------------------------------------------
  const tempRoot = mkdtempSync(join(tmpdir(), 'orch-verify-defects-'));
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
    const base = runtime.baseUrl;
    const call = async <T>(path: string, init?: {method?: string; body?: unknown}, expected = 200): Promise<T> => {
      const res = await fetch(`${base}${path}`, {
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
      {method: 'POST', body: {frozenBy: '缺陷门禁'}},
      201,
    );
    const runId = 'run-defectgate01';
    const run: WorkflowRunRecord = {
      id: runId,
      workflowId,
      versionId: version.version.id,
      versionTag: version.version.versionTag,
      title: '缺陷核销门禁运行',
      status: 'succeeded',
      permissionTier: detail.workflow.permissionTier,
      worktreePath: '',
      gitBranch: '',
      baseCommitSha: '',
      verifyCommand: detail.workflow.verifyCommand,
      maxReworkIterations: 3,
      reworkCount: 1,
      totalNodes: detail.nodes.length,
      completedNodes: detail.nodes.length,
      failedNodes: 0,
      skippedNodes: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      updatedAt: new Date().toISOString(),
    };
    runtime.store.createRun(run);
    runtime.store.saveReviewDefects(
      defects.map(defect => ({...defect, runId, workflowId})),
    );

    const listed = await call<{
      total: number;
      verified: number;
      blockingOpen: number;
      closureRate: number;
      gate: {pass: boolean; reason: string};
      defects: ReviewDefect[];
    }>(`/api/runs/${runId}/defects`);
    assert.equal(listed.total, defects.length, '缺陷必须持久化并可查询');
    assert.ok(listed.blockingOpen >= 1, '必须统计未核销的阻塞缺陷');
    assert.equal(listed.gate.pass, false, '存在阻塞缺陷时审校不可关闭');

    const blocked = await call<{defect: ReviewDefect; report: {waived: number}}>(
      `/api/runs/${runId}/defects/${authDefect.bugId}/waive`,
      {method: 'POST', body: {actor: '课程教师', reason: '已知风险，线下登记后放行'}},
    );
    assert.equal(blocked.defect.status, 'waived', '人工豁免必须落库');
    assert.equal(blocked.defect.waivedBy, '课程教师');
    assert.equal(blocked.report.waived, 1, '豁免数必须进入度量');

    await call(`/api/runs/${runId}/defects/BUG-R9-99/waive`, {
      method: 'POST',
      body: {actor: 'x', reason: 'y'},
    }, 404);

    const persisted = runtime.store.listReviewDefects(runId);
    assert.equal(persisted.length, defects.length, 'SQLite 中缺陷条数必须一致');
    assert.equal(
      persisted.find(d => d.bugId === authDefect.bugId)?.status,
      'waived',
      '豁免状态必须持久化',
    );

    const audit = runtime.store
      .listRecentAudit(50, runId)
      .find(entry => entry.title.includes(authDefect.bugId));
    assert.ok(audit, '人工豁免必须写入审计台账');

    console.log(
      `[PASS] 缺陷台账：${defects.length} 条混合缺陷建档、4 类分类、派单 ${defects.filter(d => d.ownerNodeCode).length} 条`,
    );
    console.log(
      `[PASS] 局部回退：责任节点 P2.T1 只重置 ${plan.targetedNodeIds.length} 个节点，`
        + `整包需 ${plan.fullNodeIds.length} 个，节省 ${plan.savedNodeCount} 个（兄弟分支不重跑）`,
    );
    console.log(
      `[PASS] 逐条核销：复发沿用 ${recurring.bugId} 且 attempts=${recurring.attempts}，`
        + `未再出现 ${carried.filter(d => d.status === 'verified').length} 条判定核销，核销率 ${closure.closureRate}`,
    );
    console.log('[PASS] 上下文控制：单节点派单简报只含本节点缺陷且长度受限');
    console.log('[PASS] HTTP + SQLite：缺陷查询、人工豁免、404 与审计均按预期');
  } finally {
    await runtime.stop();
    rmSync(tempRoot, {recursive: true, force: true});
  }
}

await main();
console.log('[PASS] defect-ledger：执行期混合缺陷的逐条核销与局部回退全部断言通过');
