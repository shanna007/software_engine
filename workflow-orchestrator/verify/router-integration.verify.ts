/**
 * Router 与真实编排引擎的集成回归：
 * - 风险感知策略进入真实 run；
 * - P2.D1 输出 selectedBranches 同时包含 standard 与 extended；
 * - 标准集成和扩展验证都在真实工作树中执行；
 * - Router 决策写入审计。
 *
 * 该测试强制走原生执行器的离线确定性综合路径，不调用任何付费模型。
 */

import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createOrchestratorRuntime} from '../src/server/runtime.ts';

process.env['ORCH_OFFLINE_VERIFY'] = '1';
for (const key of [
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'DEEPSEEK_API_KEY',
  'OPENCODE_API_KEY',
]) {
  delete process.env[key];
}

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, ms));

const root = mkdtempSync(join(tmpdir(), 'orch-router-integration-'));
const runtime = await createOrchestratorRuntime({
  dataDir: join(root, 'data'),
  seedSample: false,
  port: 0,
});

try {
  const repo = join(root, 'repo');
  await runtime.worktrees.ensureGitRepoInitialized(repo, 'main');
  const workspace = runtime.store.createWorkspace({
    name: 'Router Integration',
    rootPath: repo,
    defaultBranch: 'main',
    verifyCommand: 'node -e "process.exit(0)"',
  });
  const markdown = `# 校园认证检索服务

## 目标
提供校园身份认证与商品检索服务，支持真实浏览器交互。

## 模块
- **账号认证模块** (\`src/auth/**\`): 学号绑定、登录认证与会话管理（需求 FR-01）。
- **搜索模块** (\`src/search/**\`): 关键词检索与筛选（需求 FR-02）。
- **自动化验收模块** (\`test/**\`, \`package.json\`, \`README.md\`): 为验收标准编写可独立执行的测试（需求 FR-01、FR-02）。

## 功能需求
- FR-01: 学生通过学号完成认证登录，并签发可刷新会话令牌。
- FR-02: 买家可按关键词检索商品并筛选结果。

## 验收标准
- AC-01: 认证与会话签发 \`node --test test/auth.test.mjs\`
- AC-02: 关键词检索与筛选 \`node --test test/search.test.mjs\`
`;
  const detail = runtime.planner.importRequirements({
    workspaceId: workspace.id,
    markdown,
    permissionTier: 'supervised',
    verifyCommand: 'node -e "process.exit(0)"',
    customization: {
      templatePreset: 'fullstack_se',
      includeHumanGate: false,
      includeSecurityPass: false,
      includeQaAudit: false,
      maxParallelWorkers: 2,
      dddStrictCheck: false,
      pmAgentMode: 'structural',
      budgetUsdLimit: 0.2,
      routerPolicy: 'risk_aware',
    },
  });
  assert.equal(detail.validation.errorCount, 0, '路由集成测试规格必须可锁定');
  assert.equal(detail.workflow.customization?.routerPolicy, 'risk_aware');
  const version = runtime.planner.confirmVersion(detail.workflow.id);
  const started = await runtime.orchestrator.startRun({
    workflowId: detail.workflow.id,
    versionId: version.id,
    title: 'Router risk-aware integration',
    permissionTier: 'supervised',
  });
  console.log(`[router-integration] started ${started.run.id}`);

  let last = started;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    last = runtime.orchestrator.getRunDetail(started.run.id);
    const decision = last.nodes.find(node => node.code === 'P2.D1');
    const standard = last.nodes.find(node => node.code === 'P2.STD');
    const extended = last.nodes.find(node => node.code === 'P2.EXT');
    if (
      decision?.status === 'succeeded' &&
      standard?.status === 'succeeded' &&
      extended?.status === 'succeeded'
    ) {
      break;
    }
    if (['failed', 'succeeded', 'cancelled'].includes(last.run.status)) break;
    await sleep(300);
  }

  const decision = last.nodes.find(node => node.code === 'P2.D1');
  const standard = last.nodes.find(node => node.code === 'P2.STD');
  const extended = last.nodes.find(node => node.code === 'P2.EXT');
  assert.equal(decision?.status, 'succeeded', 'P2.D1 必须执行完成');
  const decisionSummary = JSON.parse(decision.outputSummary) as {
    readonly selectedBranch?: string;
    readonly selectedBranches?: readonly string[];
    readonly router?: {
      readonly policy?: string;
      readonly addedBranches?: readonly string[];
      readonly highRiskImplementationCodes?: readonly string[];
    };
  };
  assert.deepEqual(
    decisionSummary.selectedBranches,
    ['standard', 'extended'],
    '风险感知 Router 必须同时保留标准集成并追加扩展验证',
  );
  assert.equal(decisionSummary.selectedBranch, 'standard');
  assert.equal(decisionSummary.router?.policy, 'risk_aware');
  assert.deepEqual(decisionSummary.router?.addedBranches, ['extended']);
  assert.ok(
    decisionSummary.router?.highRiskImplementationCodes?.includes('P2.T1'),
    'Router 必须识别高风险实施节点 P2.T1',
  );
  assert.equal(standard?.status, 'succeeded', '标准集成分支必须实际执行');
  assert.equal(
    extended?.status,
    'succeeded',
    '扩展验证分支必须被调度并实际执行，而不是被跳过',
  );
  assert.ok(
    runtime.store
      .listRecentAudit(200, started.run.id)
      .some(
        entry =>
          entry.author === 'Router' &&
          entry.title.includes('standard + extended'),
      ),
    'Router 决策必须进入运行审计',
  );
  console.log(
    '[PASS] router-integration: 真实编排中 standard + extended 双分支执行并记录审计',
  );
} finally {
  await runtime.stop();
  rmSync(root, {recursive: true, force: true});
}
