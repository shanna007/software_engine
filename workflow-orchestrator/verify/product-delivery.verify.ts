import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ProductManager} from '../src/engines/product-manager.ts';
import {hasNoTestExecutionEvidence, resolveAcceptanceVerificationCommand} from '../src/engines/acceptance-policy.ts';
import {buildAgentTaskPrompt} from '../src/engines/agent-prompt.ts';
import {buildProductPreviewUrl} from '../renderer/src/utils/product-preview-url.ts';
import {ensureProjectScaffoldScopes, projectVerificationCommand} from '../src/engines/planner.ts';
import type {GoalSpec, GraphNode} from '../src/shared/types.ts';

async function run(): Promise<void> {
  assert.equal(resolveAcceptanceVerificationCommand({verifyCommand: ' npm test -- -t AC-01 '}), 'npm test -- -t AC-01');
  assert.equal(resolveAcceptanceVerificationCommand({verifyCommand: '   '}), null,
    'blank AC verification commands must remain unverified');
  assert.equal(resolveAcceptanceVerificationCommand({}), null,
    'a linked module gate must never be substituted for a missing AC-owned command');
  assert.equal(hasNoTestExecutionEvidence('# tests 0\n# pass 0'), true,
    'a zero-test Node TAP run must not count as a passed AC');
  assert.equal(hasNoTestExecutionEvidence('No test files found'), true,
    'a test runner that discovers no files must not count as a passed AC');
  assert.equal(hasNoTestExecutionEvidence('# tests 14\n# pass 14'), false,
    'a test run with executed cases may be evaluated by its real exit code');
  const root = mkdtempSync(join(tmpdir(), 'product-delivery-verify-'));
  try {
    const worktree = join(root, 'workspace');
    const dataDir = join(root, 'data');
    const {mkdirSync} = await import('node:fs');
    mkdirSync(worktree, {recursive: true});
    writeFileSync(join(worktree, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>');
    mkdirSync(join(worktree, 'node_modules', 'fixture-package'), {recursive: true});
    writeFileSync(join(worktree, 'node_modules', 'fixture-package', 'index.js'), 'throw new Error("must not ship node_modules");');
    mkdirSync(join(worktree, '.git'), {recursive: true});
    writeFileSync(join(worktree, '.git', 'config'), '[core]\\nrepositoryformatversion = 0\\n');
    mkdirSync(join(worktree, 'dist', 'assets'), {recursive: true});
    writeFileSync(join(worktree, 'dist', 'index.html'),
      '<!doctype html><html><head><link rel="stylesheet" href="/assets/app.css"></head><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>');
    writeFileSync(join(worktree, 'dist', 'assets', 'app.js'), 'document.body.dataset.previewLoaded = "true"; import("/assets/lazy.js");');
    writeFileSync(join(worktree, 'dist', 'assets', 'app.css'), 'body { color: #123456; background-image: url(/assets/font.woff2); }');
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({scripts: {dev: 'vite', build: 'tsc -b && vite build', test: 'vitest run'}}));
    assert.equal(resolveAcceptanceVerificationCommand({id: 'AC-01', code: 'AC-01'}, worktree),
      'npm test -- -t "AC-01"', 'Vitest projects should receive an AC-name filter when no explicit command is stored');
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({scripts: {test: 'node --test src/**/*.test.mjs'}}));
    assert.equal(resolveAcceptanceVerificationCommand({id: 'AC-02', code: 'AC-02'}, worktree),
      'node --test --test-name-pattern="AC-02"', 'Node native test projects should use Node test-name filtering');
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({scripts: {dev: 'vite', build: 'tsc -b && vite build', test: 'vitest run'}}));
    assert.equal(resolveAcceptanceVerificationCommand({id: 'AC 03', code: 'AC 03'}, worktree), null,
      'AC identifiers must be shell-safe before command inference');
    assert.equal(buildProductPreviewUrl('run-test', {
      search: '?apiBaseUrl=http%3A%2F%2F127.0.0.1%3A4190&token=secret',
      rendererOrigin: 'http://127.0.0.1:5173',
    }), 'http://127.0.0.1:4190/api/products/run-test/preview?token=secret',
    'product preview must use the configured API origin, not the Vite renderer SPA origin');
    const goalSpec = {title: 'React 网页端番茄钟', goal: '使用 React、Vite 和 TypeScript 构建一个可运行的浏览器端番茄钟', rawMarkdown: '# 已确认需求\n\n使用 React + Vite + TypeScript 实现基础番茄钟。',
      constraints: [], acceptanceCriteria: [{id: 'AC-01', code: 'AC-01', label: '番茄钟可以启动',
        verifyCommand: 'npm test -- -t AC-01', verified: false}], requirements: []} as unknown as GoalSpec;
    assert.equal(projectVerificationCommand(goalSpec, 'echo Verification gate passed'), 'echo Verification gate passed',
      'without an engineering blueprint, a web keyword must not invent npm build/test commands');
    const scoped = ensureProjectScaffoldScopes(goalSpec, {slices: [{executorKind: 'agent', assignedRole: 'worker',
      fileScope: ['src/components/**'], rationale: 'Implement the feature'}]} as never);
    const scaffoldScope = scoped.slices[0]!.fileScope;
    for (const required of ['package.json', 'index.html', 'vite.config.ts', 'tsconfig.json', 'README.md', 'src/main.tsx']) {
      assert.ok(scaffoldScope.includes(required), `the first implementation slice must be allowed to create ${required}`);
    }

    const manager = new ProductManager(dataDir);
    const manifest = await manager.snapshotRunProduct({workflowId: 'wf-test', workflowTitle: '网页端番茄钟', runId: 'run-test',
      versionNumber: 1, worktreePath: worktree, nodes: [], attempts: [], goalSpec});
    assert.equal(manifest.readmePath, 'README.md', 'approved PRD should be used when the agent did not write a README');
    assert.equal(manifest.startCommand, 'npm run dev', 'the development script should be offered as the launch command');
    assert.equal(manifest.acResults[0]?.status, 'unverified',
      'an AC must not pass before its explicit AC verification has run');
    assert.equal(manifest.previewPath, 'dist/index.html', 'the production build entry should be preferred over the source HTML entry');
    const snapshotRootNames = manager.getTree('run-test').tree.map(node => node.name);
    assert.ok(!snapshotRootNames.includes('node_modules') && !snapshotRootNames.includes('.git'),
      'product snapshots and ZIP exports must exclude workspace dependencies and Git internals');
    const noAcGoalSpec = {...goalSpec, acceptanceCriteria: []} as unknown as GoalSpec;
    const noAcManifest = await manager.snapshotRunProduct({workflowId: 'wf-test', workflowTitle: '网页端番茄钟',
      runId: 'run-no-ac', versionNumber: 1, worktreePath: worktree, nodes: [], attempts: [], goalSpec: noAcGoalSpec});
    assert.equal(noAcManifest.acResults.length, 0);
    assert.ok(manager.buildZip('run-no-ac').buffer.length > 0,
      'ZIP export must remain available even when the requirements contain no AC');
    const previewHtml = manager.readSiteFile('run-test', '');
    const previewHtmlText = previewHtml?.content.toString('utf8') ?? '';
    assert.ok(previewHtmlText.includes('__bpq-preview-banner'));
    assert.match(previewHtmlText, /src="\.\/assets\/app\.js"/,
      'root-absolute HTML script URLs must become preview-relative URLs');
    const previewJs = manager.readSiteFile('run-test', 'assets/app.js');
    assert.ok(previewJs?.content.toString('utf8').includes('previewLoaded'),
      'root-absolute Vite /assets URLs must resolve against dist/assets');
    assert.match(previewJs?.content.toString('utf8') ?? '', /import\("\.\/lazy\.js"\)/,
      'dynamic chunk imports must remain inside the product preview route');
    const previewCss = manager.readSiteFile('run-test', 'assets/app.css');
    assert.ok(previewCss?.mime.startsWith('text/css'));
    assert.match(previewCss?.content.toString('utf8') ?? '', /url\(\.\/font\.woff2\)/,
      'CSS root-absolute asset URLs must be rewritten relative to the stylesheet');
    assert.equal(manager.readSiteFile('run-test', 'assets/missing.js'), null);
    assert.ok(manager.buildZip('run-test').buffer.length > 0,
      'ZIP must be downloadable while ACs are still unverified');
    const readme = readFileSync(join(dataDir, 'products', 'wf-test', 'run-test', 'files', 'README.md'), 'utf8');
    assert.match(readme, /已确认需求/);
    assert.match(readme, /npm install/);
    const failedAcceptance = await manager.updateAcceptanceResults('run-test', [
      {id: 'AC-01', criterion: '番茄钟可以启动', status: 'failed', gateCommand: 'npm test -- -t AC-01', evidence: 'test failed'},
    ]);
    assert.equal(failedAcceptance.acResults[0]?.status, 'failed');
    await assert.rejects(() => manager.updateAcceptanceResults('run-test', []), /一一对应/,
      'acceptance updates must not omit a criterion');
    await assert.rejects(() => manager.updateAcceptanceResults('run-test', [
      {id: 'AC-01', criterion: '重复项', status: 'failed'},
      {id: 'AC-01', criterion: '重复项', status: 'failed'},
    ]), /一一对应/, 'acceptance updates must reject duplicate criterion IDs');
    await assert.rejects(() => manager.updateAcceptanceResults('run-test', [
      {id: 'AC-01', criterion: '番茄钟可以启动', status: 'passed'},
    ]), /独立验收命令和非空执行证据/, 'a pass without command and evidence must be rejected');
    assert.ok(manager.buildZip('run-test').buffer.length > 0,
      'ZIP must remain downloadable when an AC has failed; acceptance status is informational');
    const updated = await manager.updateAcceptanceResults('run-test', [{id: 'AC-01', criterion: '番茄钟可以启动', status: 'passed', gateCommand: 'npm test -- -t AC-01', evidence: '1 test passed'}]);
    assert.equal(updated.acResults[0]?.status, 'passed');
    assert.equal(manager.getManifest('run-test').acResults[0]?.evidence, '1 test passed', 'verification evidence must persist in the manifest');
    const downloadableZip = manager.buildZip('run-test');
    assert.ok(downloadableZip.buffer.length > 0, 'ZIP remains available regardless of the AC status');

    const node = {code: 'WEB.01', title: '搭建网页应用', description: '实现网页端应用', kind: 'task',
      assignedRole: 'worker', outputContract: '完整网页工程', fileScope: scaffoldScope} as unknown as GraphNode;
    const prompt = buildAgentTaskPrompt({node, goalSpec, upstreamLines: [], worktreePath: worktree, roleName: 'frontend'}).prompt;
    for (const required of ['package.json', 'index.html', 'vite.config.ts', 'src/main.tsx', 'AC 编号', 'DOM/浏览器集成测试']) {
      assert.ok(prompt.includes(required), `frontend delivery contract should mention ${required}`);
    }
    console.log('Product delivery and acceptance verification checks passed.');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

void run();
