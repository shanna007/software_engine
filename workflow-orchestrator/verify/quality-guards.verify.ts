/**
 * 质量门禁加固回归：
 *  1. 审校模型在 JSON 后追加未加引号的 score_note 等字段时，仍能恢复
 *     passed / score / findings 三个结论字段；结构损坏仍 fail-closed。
 *  2. 规格明确要求「必须交付可运行实现」时，只写了 *.deliverable.md
 *     没有源码文件的实施切片要在门禁阶段（P3.GATE）就判失败并给出可派单路径，
 *     而不是等到 QA 审校之后。
 */

import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ICapabilityHub} from '../src/adapters/contracts.ts';
import {
  ExecutionCertifier,
  detectAcceptanceGaps,
  detectDeliverableOnlySlices,
  detectPackagingGaps,
} from '../src/engines/certifier.ts';
import type {IGitWorktreeManager, ISandboxProcessRunner} from '../src/sandbox/contracts.ts';
import {buildAcResults} from '../src/engines/product-manager.ts';
import {computeCapabilityHealthProfile} from '../src/core/telemetry.ts';
import type {
  CapabilityAdapterManifest,
  GoalSpec,
  GraphNode,
  NodeAttemptRecord,
  WorkflowRunRecord,
} from '../src/shared/types.ts';
import {parseFailClosedAuditJson} from '../src/shared/validation.ts';
import type {OrchestratorStore} from '../src/store/database.ts';

function makeNode(overrides: Partial<GraphNode> & {code: string}): GraphNode {
  const base: GraphNode = {
    id: `node-${overrides.code}`,
    scopeId: 'run-quality',
    code: overrides.code,
    parentWbsId: null,
    containerNodeId: null,
    phaseId: null,
    phaseTitle: '阶段 2 · 并行任务执行',
    depth: 1,
    kind: 'task',
    executorKind: 'agent',
    capabilityId: 'native-api',
    assignedRole: 'worker',
    assignedModel: null,
    title: `${overrides.code} 任务`,
    description: '',
    planningRationale: '回归夹具',
    requirementRefs: [],
    requirementOwnership: 'implements',
    inputContract: '上游输入',
    outputContract: '交付物',
    fileScope: [],
    gateCommand: null,
    branchCondition: null,
    status: 'succeeded',
    attemptCount: 1,
    maxAttempts: 3,
    collapsed: false,
    positionX: 0,
    positionY: 0,
    width: 0,
    height: 0,
    outputSummary: '',
    restoreTargetCheckpointId: null,
    updatedAt: '2026-12-15T00:00:00.000Z',
  };
  return {...base, ...overrides};
}

async function main(): Promise<void> {
  // ---- 1. 审校 JSON 解析宽容与 fail-closed --------------------------------
  const valid = parseFailClosedAuditJson(
    '{"passed": true, "score": 0.95, "findings": ["没有问题"]}',
  );
  assert.equal(valid.passed, true);
  assert.equal(valid.score, 0.95);
  assert.deepEqual(valid.findings, ['没有问题']);

  const fenced = parseFailClosedAuditJson(
    '```json\n{"passed": false, "score": 0.4, "findings": ["缺测试"]}\n```',
  );
  assert.equal(fenced.passed, false);
  assert.equal(fenced.score, 0.4);
  assert.deepEqual(fenced.findings, ['缺测试']);

  // 真实故障形态：合法 JSON 后追加了未加引号的 score_note
  const malformed =
    '{"passed": false, "score": 0.2, "findings": ["AC 测试文件缺失", "只有说明文件"], "score_note": 0.2 仅反映部分模块骨架存在}';
  const recovered = parseFailClosedAuditJson(malformed);
  assert.equal(recovered.passed, false, '应恢复 passed=false');
  assert.equal(recovered.score, 0.2, '应恢复 score');
  assert.deepEqual(
    recovered.findings,
    ['AC 测试文件缺失', '只有说明文件'],
    '应恢复 findings 数组',
  );
  assert.ok(
    !recovered.findings.some(item => item.includes('JSON 错误')),
    '恢复成功时不应再返回 JSON 解析错误',
  );

  const missingPassed = parseFailClosedAuditJson('{"score": 0.5, "findings": []}');
  assert.equal(missingPassed.passed, false, '缺少布尔 passed 时必须 fail-closed');
  assert.match(missingPassed.findings[0]!, /passed/);

  const unparseable = parseFailClosedAuditJson('这不是 JSON');
  assert.equal(unparseable.passed, false);
  assert.match(unparseable.findings[0]!, /未包含 JSON 结论对象/);

  // findings 数组本身损坏时，不允许靠恢复 passed 蒙混过关
  const brokenFindings = parseFailClosedAuditJson(
    '{"passed": true, "score": 0.8, "findings": ["未闭合], "x": 1}',
  );
  assert.equal(brokenFindings.passed, false, 'findings 损坏时必须 fail-closed');
  assert.match(brokenFindings.findings[0]!, /审校 JSON 错误/);

  const wrongType = parseFailClosedAuditJson(
    '{"passed": "true", "score": 0.5, "findings": []}',
  );
  assert.equal(wrongType.passed, false, 'passed 不是布尔值时必须 fail-closed');

  // ---- 2. 只有说明文件的实施切片在门禁阶段即失败 -------------------------
  const runnableGoal = {
    constraints: [
      '**必须交付可运行实现与可执行的 `node --test` 用例；不得以设计文档或 `*.deliverable.md` 代替实现。**',
      '测试文件统一放在 `test/` 下，文件名以 `.test.mjs` 结尾；只使用 Node.js 内置模块。',
    ],
  } as unknown as GoalSpec;

  const nodes = [
    makeNode({
      code: 'P2.T6',
      title: '支付与退款回调模块',
      requirementRefs: ['FR-08'],
      fileScope: ['src/payment/**'],
    }),
    makeNode({
      code: 'P2.T1',
      title: '账号与校园身份认证模块',
      requirementRefs: ['FR-01'],
      fileScope: ['src/auth/**'],
    }),
    makeNode({
      code: 'P2.T15',
      title: '自动化验收模块',
      requirementRefs: ['NFR-05'],
      fileScope: ['test/**', 'README.md'],
    }),
    makeNode({
      code: 'P2.W5.LEAD',
      title: '第 5 波区块主 DEV',
      requirementOwnership: 'supports',
      fileScope: ['docs/blocks/w5-contract.md'],
    }),
  ];
  const changedFiles = [
    'src/payment/p2.t6.deliverable.md',
    'src/auth/service.mjs',
    'test/auth.test.mjs',
    'README.md',
    'docs/blocks/w5-contract.md',
  ];
  const gaps = detectDeliverableOnlySlices({
    nodes,
    changedFiles,
    goalSpec: runnableGoal,
  });
  assert.equal(gaps.length, 1, '只有 P2.T6 缺源码文件，应恰好报 1 条');
  assert.equal(gaps[0]!.code, 'P2.T6');
  assert.match(gaps[0]!.message, /✖ P2\.T6/);
  assert.ok(
    gaps[0]!.message.includes('src/payment/p2.t6.deliverable.md'),
    '发现文本必须带有可派单的路径',
  );
  assert.ok(
    !/文档/.test(gaps[0]!.message),
    '缺陷文本不得包含「文档」关键词，否则会被误判为文档类小问题',
  );

  const withCode = detectDeliverableOnlySlices({
    nodes,
    changedFiles: [...changedFiles, 'src/payment/service.mjs'],
    goalSpec: runnableGoal,
  });
  assert.equal(withCode.length, 0, '有源码文件后不应再报缺实现');

  const exemptGoal = {
    constraints: ['不引入付费第三方服务，支付使用沙箱环境。'],
  } as unknown as GoalSpec;
  assert.equal(
    detectDeliverableOnlySlices({
      nodes,
      changedFiles,
      goalSpec: exemptGoal,
    }).length,
    0,
    '规格未要求可运行实现时不得拦截纯编排演示',
  );

  // ---- 2b. 发布包检查：package.json / README / 启动入口 ---------------------
  const packagingGoal = {
    constraints: [
      '**必须交付可运行实现与可执行的 `node --test` 用例；不得以设计文档或 `*.deliverable.md` 代替实现。**',
      '交付包必须可一键运行：根目录提供 `package.json`（含 `start` 与 `test` 脚本）和写明启动命令的 `README.md`。',
    ],
  } as unknown as GoalSpec;
  const validPackage = JSON.stringify({
    name: 'quality-demo',
    type: 'module',
    scripts: {
      start: 'node index.mjs',
      test: 'node --test --test-force-exit --test-timeout=30000',
    },
  });
  const validReadme =
    '# Quality Demo\n\n## Run\n\n```bash\nnpm start\nnpm test\n```\n';
  assert.equal(
    detectPackagingGaps({
      goalSpec: packagingGoal,
      packageJsonText: validPackage,
      readmeText: validReadme,
      fileExists: relative => relative === 'index.mjs',
    }).length,
    0,
    '有 package.json、README 启动命令与入口文件时不应报缺失',
  );
  const missingPackaging = detectPackagingGaps({
    goalSpec: packagingGoal,
    packageJsonText: null,
    readmeText: null,
    fileExists: () => false,
  });
  assert.equal(missingPackaging.length, 2);
  assert.ok(missingPackaging.some(gap => gap.message.includes('package.json')));
  assert.ok(missingPackaging.some(gap => gap.message.includes('README.md')));
  const noStartScript = detectPackagingGaps({
    goalSpec: packagingGoal,
    packageJsonText: JSON.stringify({name: 'x', scripts: {test: 'node --test'}}),
    readmeText: validReadme,
    fileExists: () => true,
  });
  assert.ok(noStartScript.some(gap => gap.message.includes('scripts.start')));
  const noTestScript = detectPackagingGaps({
    goalSpec: packagingGoal,
    packageJsonText: JSON.stringify({name: 'x', scripts: {start: 'node index.mjs'}}),
    readmeText: validReadme,
    fileExists: () => true,
  });
  assert.ok(noTestScript.some(gap => gap.message.includes('scripts.test')));
  const directoryTestScript = detectPackagingGaps({
    goalSpec: packagingGoal,
    packageJsonText: JSON.stringify({
      name: 'x',
      scripts: {
        start: 'node index.mjs',
        test: 'node --test --test-force-exit --test-timeout=30000 test/',
      },
    }),
    readmeText: validReadme,
    fileExists: () => true,
  });
  assert.ok(
    directoryTestScript.some(gap => gap.message.includes('scripts.test')),
    'scripts.test 传目录参数会被 Node 当模块加载，必须在门禁阻断',
  );
  const missingEntry = detectPackagingGaps({
    goalSpec: packagingGoal,
    packageJsonText: JSON.stringify({
      name: 'x',
      scripts: {start: 'node src/missing.mjs'},
    }),
    readmeText: validReadme,
    fileExists: () => false,
  });
  assert.ok(missingEntry.some(gap => gap.message.includes('src/missing.mjs')));
  const readmeWithoutRun = detectPackagingGaps({
    goalSpec: packagingGoal,
    packageJsonText: validPackage,
    readmeText: '# Quality Demo\n\n这里只有一段很长的介绍，但没有写怎么运行。',
    fileExists: () => true,
  });
  assert.ok(readmeWithoutRun.some(gap => gap.message.includes('README.md')));
  assert.equal(
    detectPackagingGaps({
      goalSpec: exemptGoal,
      packageJsonText: null,
      readmeText: null,
      fileExists: () => false,
    }).length,
    0,
    '未声明可一键运行约束时不得强制打包文件',
  );
  const browserPackagingGoal = {
    constraints: [
      ...packagingGoal.constraints,
      '必须交付可在浏览器中操作的 Web 页面：`npm start` 必须启动 `src/web/server.mjs`。',
    ],
  } as unknown as GoalSpec;
  const browserWrongStart = detectPackagingGaps({
    goalSpec: browserPackagingGoal,
    packageJsonText: JSON.stringify({
      name: 'x',
      scripts: {
        start: 'node scripts/start.mjs',
        test: 'node --test --test-force-exit --test-timeout=30000',
      },
    }),
    readmeText: validReadme,
    fileExists: () => true,
  });
  assert.ok(
    browserWrongStart.some(gap => gap.message.includes('src/web/server.mjs')),
    '浏览器规格的 npm start 必须启动 Web 入口，不能只启动运维/健康检查脚本',
  );
  const browserGoodStart = detectPackagingGaps({
    goalSpec: browserPackagingGoal,
    packageJsonText: JSON.stringify({
      name: 'x',
      scripts: {
        start: 'node src/web/server.mjs',
        test: 'node --test --test-force-exit --test-timeout=30000',
      },
    }),
    readmeText: validReadme,
    fileExists: relative => relative === 'src/web/server.mjs',
  });
  assert.equal(
    browserGoodStart.length,
    0,
    '浏览器规格的启动入口正确且文件存在时发布包检查应通过',
  );

  // 探测成功就是显式熔断复位：旧尝试在 probedAt 之前，不应阻止重新导入方案。
  const probedCapability = {
    id: 'tool:shell',
    enabled: true,
    probeOk: true,
    probeMessage: 'ok',
    probedAt: '2026-12-21T00:00:00.000Z',
  } as unknown as CapabilityAdapterManifest;
  const failedAttempt = (startedAt: string): NodeAttemptRecord =>
    ({
      capabilityId: 'tool:shell',
      startedAt,
      status: 'failed',
      durationSec: 1,
      errorMessage: 'old gate failure',
    }) as unknown as NodeAttemptRecord;
  assert.equal(
    computeCapabilityHealthProfile(probedCapability, [
      failedAttempt('2026-12-20T23:59:58.000Z'),
      failedAttempt('2026-12-20T23:59:59.000Z'),
      failedAttempt('2026-12-20T23:59:57.000Z'),
    ]).circuitState,
    'closed',
    '探测成功后的旧失败不应永久锁死能力',
  );
  assert.equal(
    computeCapabilityHealthProfile(
      {...probedCapability, probedAt: '2026-12-20T20:00:00.000Z'} as CapabilityAdapterManifest,
      [
        failedAttempt('2026-12-21T00:00:01.000Z'),
        failedAttempt('2026-12-21T00:00:02.000Z'),
        failedAttempt('2026-12-21T00:00:03.000Z'),
      ],
    ).circuitState,
    'open',
    '探测之后的连续失败仍应断开熔断器',
  );

  // 原生 API 执行节点的 attempt 没有 gatePassed；产物 AC 状态必须由 gate_shell
  // 判定，否则真实门禁全绿也会在产物清单里显示 unverified。
  const productGoal = {
    requirements: [{id: 'r1', code: 'FR-01'}],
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
  } as unknown as GoalSpec;
  const productNodes = [
    makeNode({code: 'P2.T1', requirementRefs: ['FR-01']}),
    makeNode({
      code: 'P3.GATE',
      kind: 'gate_shell',
      executorKind: 'tool',
      requirementOwnership: 'verifies',
      requirementRefs: ['FR-01'],
      gateCommand: 'node --test',
      status: 'succeeded',
    }),
    makeNode({
      code: 'P2.T15',
      requirementOwnership: 'verifies',
      requirementRefs: ['FR-01'],
      fileScope: ['test/**'],
      status: 'succeeded',
    }),
  ];
  const productAttempts = productNodes.map(node => ({
    runId: 'run-product',
    nodeId: node.id,
    attemptNumber: 1,
    startedAt: '2026-12-21T00:00:00.000Z',
    status: 'succeeded',
    durationSec: 1,
    gateOutput: node.kind === 'gate_shell' ? '门禁通过（AC 验收命令（12 条））' : '',
  })) as unknown as NodeAttemptRecord[];
  assert.equal(
    buildAcResults(
      {runId: 'run-product', goalSpec: productGoal, attempts: productAttempts} as never,
      productNodes,
    )[0]!.status,
    'passed',
    '门禁成功时 AC 产物状态应为 passed，即使实现节点没有 gatePassed 字段',
  );

  // ---- 2c. AC 测试文件完整性：缺测试/空测试要在门禁暴露 -------------------
  const acceptanceGoal = {
    constraints: [
      '**必须交付可运行实现与可执行的 `node --test` 用例；不得以设计文档或 `*.deliverable.md` 代替实现。**',
    ],
    acceptanceCriteria: [
      {
        id: 'ac-1',
        code: 'AC-01',
        label: 'FR-01 登录',
        verifyCommand: 'node --test test/auth.test.mjs',
        verified: false,
      },
    ],
  } as unknown as GoalSpec;
  const missingAcceptance = detectAcceptanceGaps({
    goalSpec: acceptanceGoal,
    fileExists: () => false,
    readText: () => null,
  });
  assert.equal(missingAcceptance.length, 1);
  assert.match(missingAcceptance[0]!.message, /AC-01/);
  assert.match(missingAcceptance[0]!.message, /test\/auth\.test\.mjs/);
  const emptyAcceptance = detectAcceptanceGaps({
    goalSpec: acceptanceGoal,
    fileExists: () => true,
    readText: () => 'export {};\n',
  });
  assert.equal(emptyAcceptance.length, 1);
  assert.match(emptyAcceptance[0]!.message, /未包含/);
  assert.equal(
    detectAcceptanceGaps({
      goalSpec: acceptanceGoal,
      fileExists: () => true,
      readText: () =>
        "import {test} from 'node:test';\nimport {ok} from '../src/auth/impl.mjs';\ntest('login', () => { if (!ok) throw new Error('x'); });\n",
    }).length,
    0,
    '导入真实实现且包含 test() 用例时应通过完整性检查',
  );
  const stubAcceptance = detectAcceptanceGaps({
    goalSpec: acceptanceGoal,
    fileExists: () => true,
    readText: () =>
      "import {test} from 'node:test';\nimport fake from './_auth-stub.mjs';\ntest('login', () => { fake(); });\n",
  });
  assert.ok(
    stubAcceptance.some(gap => gap.message.includes('stub')),
    '验收测试不得依赖 stub/fake/mock 代替真实实现',
  );
  assert.equal(
    detectAcceptanceGaps({
      goalSpec: exemptGoal,
      fileExists: () => false,
      readText: () => null,
    }).length,
    0,
    '未要求可运行实现时不得强制 AC 测试文件',
  );

  const browserUiGoal = {
    constraints: [
      '**必须交付可运行实现与可执行的 `node --test` 用例；不得以设计文档或 `*.deliverable.md` 代替实现。**',
      '必须交付可在浏览器中操作的 Web 页面：`npm start` 必须启动 `src/web/server.mjs`。',
    ],
    requirements: [
      {
        id: 'r-ui',
        code: 'FR-15',
        title: '前端页面',
        description: '浏览器页面由 src/web/server.mjs 提供。',
      },
    ],
    acceptanceCriteria: [
      {
        id: 'ac-ui',
        code: 'AC-11',
        label: 'FR-15 五个浏览器可操作页面、真实 HTTP 入口与移动端交互',
        requirementId: 'r-ui',
        verifyCommand: 'node --test test/ui-smoke.test.mjs',
        verified: false,
      },
    ],
  } as unknown as GoalSpec;
  const renderOnlyUiTest = detectAcceptanceGaps({
    goalSpec: browserUiGoal,
    fileExists: () => true,
    readText: () =>
      "import {test} from 'node:test';\nimport {renderProductList} from '../src/web/p2-t12-impl.mjs';\ntest('pages', () => { renderProductList([]); });\n",
  });
  assert.ok(
    renderOnlyUiTest.some(gap => gap.message.includes('真实浏览器页面验证')),
    'UI 验收只调用 render 函数必须在门禁被拦截',
  );
  const realHttpUiTest = detectAcceptanceGaps({
    goalSpec: browserUiGoal,
    fileExists: () => true,
    readText: () =>
      "import {test} from 'node:test';\n" +
      "import assert from 'node:assert/strict';\n" +
      "import {spawn} from 'node:child_process';\n" +
      "test('pages', async () => {\n" +
      "  const child = spawn(process.execPath, ['src/web/server.mjs']);\n" +
      "  const res = await fetch('http://127.0.0.1:3000/products');\n" +
      "  assert.match(await res.text(), /<html/);\n" +
      "  const profile = await fetch('http://127.0.0.1:3000/profile');\n" +
      "  const profileHtml = await profile.text();\n" +
      "  assert.match(profileHtml, /id=\"login-form\"/);\n" +
      "  assert.match(profileHtml, /name=\"studentId\"/);\n" +
      "  child.kill();\n" +
      "});\n",
  });
  assert.equal(
    realHttpUiTest.length,
    0,
    '启动真实 Web 入口、发起 HTTP 请求并验证浏览器登录表单的 UI 测试应通过（不强制 import 业务模块）',
  );
  const noLoginFormUiTest = detectAcceptanceGaps({
    goalSpec: browserUiGoal,
    fileExists: () => true,
    readText: () =>
      "import {test} from 'node:test';\n" +
      "import assert from 'node:assert/strict';\n" +
      "import {spawn} from 'node:child_process';\n" +
      "test('pages', async () => {\n" +
      "  const child = spawn(process.execPath, ['src/web/server.mjs']);\n" +
      "  const res = await fetch('http://127.0.0.1:3000/products');\n" +
      "  assert.match(await res.text(), /<html/);\n" +
      "  child.kill();\n" +
      "});\n",
  });
  assert.ok(
    noLoginFormUiTest.some(gap => gap.message.includes('浏览器登录表单')),
    'UI 验收必须断言个人中心/登录页的浏览器登录表单，不能只直接调用登录 API',
  );

  // ---- 3. 门禁实际执行路径集成 ------------------------------------------
  const tempWorktree = mkdtempSync(join(tmpdir(), 'quality-gate-'));
  try {
    writeFileSync(
      join(tempWorktree, 'package.json'),
      JSON.stringify({
        name: 'quality-demo',
        type: 'module',
        scripts: {
          start: 'node index.mjs',
          test: 'node --test --test-force-exit --test-timeout=30000',
        },
      }),
      'utf8',
    );
    writeFileSync(
      join(tempWorktree, 'README.md'),
      '# Quality Demo\n\n```bash\nnpm start\nnpm test\n```\n',
      'utf8',
    );
    writeFileSync(join(tempWorktree, 'index.mjs'), 'console.log("ok");\n', 'utf8');

    const fakeStore = {
      getConstitutionRule: () => ({blockedCommands: []}),
      getGoalSpec: () => packagingGoal,
      listGraphNodes: () => nodes,
    } as unknown as OrchestratorStore;
    const commandsRun: string[] = [];
    const fakeRunner = {
      runCommandString: async (command: string) => {
        commandsRun.push(command);
        return {
        stdout: 'ℹ tests 13\nℹ pass 13\nℹ fail 0',
        stderr: '',
        exitCode: 0,
        timedOut: false,
        };
      },
    } as unknown as ISandboxProcessRunner;
    const fakeWorktrees = {
      diffSinceCommit: async () => ({
        summary: '5 changed files',
        patch: '',
        changedFiles,
      }),
    } as unknown as IGitWorktreeManager;
    const certifier = new ExecutionCertifier(
      fakeStore,
      fakeRunner,
      fakeWorktrees,
      {} as ICapabilityHub,
    );
    const run = {
      id: 'run-quality',
      workflowId: 'wf-quality',
      worktreePath: tempWorktree,
      baseCommitSha: 'abc123',
      verifyCommand: 'node --test',
    } as unknown as WorkflowRunRecord;
    const gateNode = makeNode({
      code: 'P3.GATE',
      kind: 'gate_shell',
      requirementOwnership: 'verifies',
      gateCommand: 'node --test',
    });

    const outcome = await certifier.runShellGate(run, gateNode);
    assert.equal(outcome.passed, false, '命令 exit 0 但交付物残缺时门禁必须失败');
    assert.match(outcome.errorMessage, /交付物检查失败/);
    assert.match(outcome.output ?? '', /✖ P2\.T6/);
    assert.equal(outcome.findings.length, 1);
    assert.ok(outcome.findings[0]!.includes('src/payment/p2.t6.deliverable.md'));
    assert.ok(
      !outcome.findings.some(item => item.includes('package.json')),
      '打包文件完整时不应误报打包缺失',
    );

    rmSync(join(tempWorktree, 'README.md'));
    const missingReadme = await certifier.runShellGate(run, gateNode);
    assert.equal(missingReadme.passed, false);
    assert.ok(
      missingReadme.findings.some(item => item.includes('README.md')),
      '删除 README 后应在门禁发现打包缺失',
    );
    assert.match(missingReadme.errorMessage, /交付物检查失败/);

    // AC 测试文件缺失会让 `node --test` 仍以 exit 0 通过；门禁必须显式失败。
    const acceptanceStore = {
      ...fakeStore,
      getGoalSpec: () => acceptanceGoal,
      listGraphNodes: () => [],
    } as unknown as OrchestratorStore;
    const acceptanceCertifier = new ExecutionCertifier(
      acceptanceStore,
      fakeRunner,
      fakeWorktrees,
      {} as ICapabilityHub,
    );
    const gateMissingAcceptance = await acceptanceCertifier.runShellGate(run, gateNode);
    assert.equal(gateMissingAcceptance.passed, false);
    assert.match(gateMissingAcceptance.errorMessage, /验收测试不完整/);
    assert.ok(
      gateMissingAcceptance.findings.some(item => item.includes('test/auth.test.mjs')),
    );
    mkdirSync(join(tempWorktree, 'test'), {recursive: true});
    writeFileSync(
      join(tempWorktree, 'test', 'auth.test.mjs'),
      "import {test} from 'node:test';\nimport {ok} from '../src/auth/impl.mjs';\ntest('auth', () => { if (!ok) throw new Error('x'); });\n",
      'utf8',
    );
    mkdirSync(join(tempWorktree, 'src', 'auth'), {recursive: true});
    writeFileSync(
      join(tempWorktree, 'src', 'auth', 'impl.mjs'),
      'export const ok = true;\n',
      'utf8',
    );
    const completeAcceptance = await acceptanceCertifier.runShellGate(run, gateNode);
    assert.equal(completeAcceptance.passed, true, 'AC 测试文件齐全时应通过');
    assert.match(
      completeAcceptance.output ?? '',
      /\[AC-01 test\/auth\.test\.mjs node --test test\/auth\.test\.mjs\]/,
      'AC 命令输出必须带着 AC/测试文件/验证命令上下文，供缺陷派单和返工复现',
    );
    assert.equal(
      commandsRun.at(-1),
      'node --test --test-force-exit --test-timeout=30000 test/auth.test.mjs',
      '有 AC 指定命令时应逐条执行 AC 命令（并加安全退出/超时），而不是只跑全局 node --test',
    );

    const evidenceNode = makeNode({
      code: 'P2.TX',
      requirementRefs: ['FR-01'],
      requirementOwnership: 'implements',
      fileScope: ['src/missing/**'],
      verificationClass: 'deterministic',
      evidenceRequirements: [
        {
          kind: 'artifact',
          required: true,
          description: 'fileScope 内存在可核验的产出文件',
        },
      ],
    });
    const persistedEvidence: Array<{nodeId: string; status: string}> = [];
    const evidenceStore = {
      ...fakeStore,
      getGoalSpec: () => acceptanceGoal,
      listGraphNodes: () => [evidenceNode],
      setNodeEvidence: (
        _runId: string,
        nodeId: string,
        results: readonly {status: string}[],
      ) => {
        for (const result of results) {
          persistedEvidence.push({nodeId, status: result.status});
        }
      },
    } as unknown as OrchestratorStore;
    const evidenceCertifier = new ExecutionCertifier(
      evidenceStore,
      fakeRunner,
      fakeWorktrees,
      {} as ICapabilityHub,
    );
    const evidenceOutcome = await evidenceCertifier.runShellGate(run, gateNode);
    assert.equal(
      evidenceOutcome.passed,
      false,
      '命令与打包都通过、但节点缺少必需证据时门禁必须失败',
    );
    assert.ok(
      evidenceOutcome.findings.some(finding =>
        finding.includes('缺少必需验收证据'),
      ),
      '节点证据缺失必须进入可派单 findings',
    );
    assert.match(
      evidenceOutcome.output ?? '',
      /\[evidence\] P2\.TX deterministic MISSING artifact=missing/,
      '门禁输出必须记录每个节点的结构化证据摘要',
    );
    assert.ok(
      persistedEvidence.some(
        item => item.nodeId === evidenceNode.id && item.status === 'missing',
      ),
      '门禁计算出的节点证据必须写回该节点最新尝试',
    );

    console.log(
      `[PASS] 门禁集成：命令 exit 0 但 P2.T6 缺实现时 → passed=${outcome.passed}，${outcome.errorMessage}`,
    );
    console.log('[PASS] 发布包检查：package.json / README / 入口缺失均在 P3.GATE 失败');
    console.log('[PASS] AC 测试完整性：缺失测试文件会阻断，真实 test() 文件可通过');
  } finally {
    rmSync(tempWorktree, {recursive: true, force: true});
  }

  console.log('[PASS] 审校 JSON 容错：不规范的 score_note 可恢复；缺 passed / findings 损坏仍 fail-closed');
  console.log('[PASS] 交付物完整性：只写说明文件的实施切片在门禁阶段失败并被标记为可派单路径');
}

await main();
console.log('[PASS] quality-guards：审校 JSON 容错与交付物完整性门禁全部断言通过');
