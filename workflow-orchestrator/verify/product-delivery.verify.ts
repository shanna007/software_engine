import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ProductManager} from '../src/engines/product-manager.ts';
import {buildAgentTaskPrompt} from '../src/engines/agent-prompt.ts';
import {ensureProjectScaffoldScopes, projectVerificationCommand} from '../src/engines/planner.ts';
import type {GoalSpec, GraphNode} from '../src/shared/types.ts';

async function run(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'product-delivery-verify-'));
  try {
    const worktree = join(root, 'workspace');
    const dataDir = join(root, 'data');
    const {mkdirSync} = await import('node:fs');
    mkdirSync(worktree, {recursive: true});
    writeFileSync(join(worktree, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>');
    mkdirSync(join(worktree, 'dist', 'assets'), {recursive: true});
    writeFileSync(join(worktree, 'dist', 'index.html'),
      '<!doctype html><html><head><link rel="stylesheet" href="/assets/app.css"></head><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>');
    writeFileSync(join(worktree, 'dist', 'assets', 'app.js'), 'document.body.dataset.previewLoaded = "true"; import("/assets/lazy.js");');
    writeFileSync(join(worktree, 'dist', 'assets', 'app.css'), 'body { color: #123456; background-image: url(/assets/font.woff2); }');
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({scripts: {dev: 'vite', build: 'tsc -b && vite build', test: 'vitest run'}}));
    const goalSpec = {title: '网页端番茄钟', goal: '构建一个可运行的浏览器端番茄钟', rawMarkdown: '# 已确认需求\n\n实现基础番茄钟。',
      constraints: [], acceptanceCriteria: [], requirements: []} as unknown as GoalSpec;
  assert.equal(projectVerificationCommand(goalSpec, 'node src/index.mjs', '/nonexistent-workspace'), 'node src/index.mjs',
    'an explicitly configured Node verifier must survive web-project gate inference');
    assert.equal(projectVerificationCommand(goalSpec, 'echo Verification gate passed'), 'npm run build && npm test',
      'web projects must pass a real build and test gate, not the workspace echo placeholder');
    const scoped = ensureProjectScaffoldScopes(goalSpec, {slices: [{executorKind: 'agent', assignedRole: 'worker',
      fileScope: ['src/components/**'], rationale: 'Implement the feature'}]} as never);
    const scaffoldScope = scoped.slices[0]!.fileScope;
    for (const required of ['package.json', 'index.html', 'vite.config.ts', 'tsconfig.json', 'README.md', 'src/main.tsx']) {
      assert.ok(scaffoldScope.includes(required), `the first implementation slice must be allowed to create ${required}`);
    }

    const scriptWorkspace = join(root, 'script-workspace');
    mkdirSync(scriptWorkspace, {recursive: true});
    writeFileSync(join(scriptWorkspace, 'package.json'), JSON.stringify({scripts: {build: 'vite build', dev: 'vite'}}));
    assert.equal(projectVerificationCommand(goalSpec, 'echo fallback', scriptWorkspace), 'npm run build',
      'P3 must not invoke npm test when the existing project does not declare a test script');
    writeFileSync(join(scriptWorkspace, 'package.json'), JSON.stringify({scripts: {test: 'vitest run'}}));
    assert.equal(projectVerificationCommand(goalSpec, 'echo fallback', scriptWorkspace), 'npm test',
      'P3 should run the declared test script when no build script exists');
    writeFileSync(join(scriptWorkspace, 'package.json'), JSON.stringify({scripts: {build: 'vite build', test: 'vitest run'}}));
    assert.equal(projectVerificationCommand(goalSpec, 'echo fallback', scriptWorkspace), 'npm run build && npm test');

    const manager = new ProductManager(dataDir);
    const manifest = await manager.snapshotRunProduct({workflowId: 'wf-test', workflowTitle: '网页端番茄钟', runId: 'run-test',
      versionNumber: 1, worktreePath: worktree, nodes: [], attempts: [], goalSpec});
    assert.equal(manifest.readmePath, 'README.md', 'approved PRD should be used when the agent did not write a README');
    assert.equal(manifest.startCommand, 'npm run dev', 'the development script should be offered as the launch command');
    assert.equal(manifest.previewPath, 'dist/index.html', 'the production build entry should be preferred over the source HTML entry');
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
    const noAcZip = manager.buildZip('run-test');
    assert.ok(noAcZip.buffer.length > 0,
      'a generated product snapshot must be downloadable even when no AC is defined');
    const readme = readFileSync(join(dataDir, 'products', 'wf-test', 'run-test', 'files', 'README.md'), 'utf8');
    assert.match(readme, /已确认需求/);
    assert.match(readme, /npm install/);
    const failedAcceptance = await manager.updateAcceptanceResults('run-test', [
      {id: 'AC-01', criterion: '番茄钟可以启动', status: 'failed', gateCommand: 'npm test -- -t AC-01', evidence: 'test failed'},
    ]);
    assert.equal(failedAcceptance.acResults[0]?.status, 'failed');
    const failedAcZip = manager.buildZip('run-test');
    assert.ok(failedAcZip.buffer.length > 0,
      'failed AC status must remain visible but must not block ZIP snapshot download');
    const unverifiedAcceptance = await manager.updateAcceptanceResults('run-test', [
      {id: 'AC-01', criterion: '番茄钟可以启动', status: 'unverified', evidence: 'not run'},
    ]);
    assert.equal(unverifiedAcceptance.acResults[0]?.status, 'unverified');
    const unverifiedAcZip = manager.buildZip('run-test');
    assert.ok(unverifiedAcZip.buffer.length > 0,
      'unverified AC status must not block ZIP snapshot download');
    const updated = await manager.updateAcceptanceResults('run-test', [{id: 'AC-01', criterion: '番茄钟可以启动', status: 'passed', gateCommand: 'npm test -- -t AC-01', evidence: '1 test passed'}]);
    assert.equal(updated.acResults[0]?.status, 'passed');
    assert.equal(manager.getManifest('run-test').acResults[0]?.evidence, '1 test passed', 'verification evidence must persist in the manifest');
    const downloadableZip = manager.buildZip('run-test');
    assert.ok(downloadableZip.buffer.length > 0, 'ZIP remains downloadable after ACs are independently verified');

    const htmlTsxWorktree = join(root, 'html-tsx-workspace');
    mkdirSync(join(htmlTsxWorktree, 'src'), {recursive: true});
    writeFileSync(join(htmlTsxWorktree, 'index.html'),
      '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>');
    writeFileSync(join(htmlTsxWorktree, 'src', 'main.tsx'),
      "const root = document.getElementById('root'); if (root) root.textContent = 'HTML TSX preview works';");
    const htmlTsxManifest = await manager.snapshotRunProduct({workflowId: 'wf-html-tsx', workflowTitle: 'HTML TSX fixture',
      runId: 'run-html-tsx', versionNumber: 1, worktreePath: htmlTsxWorktree, nodes: [], attempts: [], goalSpec});
    assert.equal(htmlTsxManifest.previewPath, 'index.html',
      'source HTML that points at TSX must keep its DOM shell while compiling the TSX module');
    const htmlTsxPreview = manager.readSiteFile('run-html-tsx', '')?.content.toString('utf8') ?? '';
    assert.ok(htmlTsxPreview.includes('HTML TSX preview works'));
    assert.ok(!htmlTsxPreview.includes('/src/main.tsx'));

    const tsxWorktree = join(root, 'tsx-workspace');
    mkdirSync(join(tsxWorktree, 'src'), {recursive: true});
    mkdirSync(join(tsxWorktree, 'node_modules', 'react'), {recursive: true});
    writeFileSync(join(tsxWorktree, 'package.json'), JSON.stringify({scripts: {build: 'vite build'}, dependencies: {react: '^19.0.0'}}));
    writeFileSync(join(tsxWorktree, 'node_modules', 'react', 'jsx-runtime.js'),
      'exports.jsx = (type, props) => ({type, props}); exports.jsxs = exports.jsx;');
    writeFileSync(join(tsxWorktree, 'src', 'main.tsx'),
      "const root = document.getElementById('root'); if (root) root.textContent = 'TSX preview works';");
    const tsxManifest = await manager.snapshotRunProduct({workflowId: 'wf-tsx', workflowTitle: 'TSX fixture',
      runId: 'run-tsx', versionNumber: 1, worktreePath: tsxWorktree, nodes: [], attempts: [], goalSpec});
    assert.equal(tsxManifest.previewPath, '_preview/index.html',
      'a TSX-only product with resolvable project dependencies must receive a browser preview');
    assert.ok(manager.readSiteFile('run-tsx', '')?.content.toString('utf8').includes('TSX preview works'));

    const node = {code: 'WEB.01', title: '搭建网页应用', description: '实现网页端应用', kind: 'task',
      assignedRole: 'worker', outputContract: '完整网页工程', fileScope: []} as unknown as GraphNode;
    const prompt = buildAgentTaskPrompt({node, goalSpec, upstreamLines: [], worktreePath: worktree, roleName: 'frontend'}).prompt;
    for (const required of ['package.json', 'index.html', 'vite.config.ts', 'src/main.tsx', 'npm run dev', 'npm run build', 'AC 编号', '大小写必须与文件名完全一致', '禁止留下悬空 import']) {
      assert.ok(prompt.includes(required), `frontend delivery contract should mention ${required}`);
    }
    console.log('Product delivery and acceptance verification checks passed.');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

void run();
