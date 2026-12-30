import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {formatProjectIntegrityDiagnostics, inspectProjectStructure, selectProjectRepairNode, selectProjectRepairNodes} from '../src/engines/project-integrity.ts';
import {resolveRuntimeProjectGateCommand} from '../src/engines/certifier.ts';
import type {GoalSpec, GraphNode} from '../src/shared/types.ts';

function makeNode(code: string, fileScope: string[]): GraphNode {
  return {
    id: code, scopeId: 'run-test', code, parentWbsId: null, containerNodeId: null,
    phaseId: null, phaseTitle: '阶段 2', depth: 1, kind: 'task', executorKind: 'agent',
    capabilityId: 'native-api', assignedRole: 'worker', assignedModel: null,
    title: code === 'P2.UI' ? '前端入口与页面' : '业务逻辑',
    description: '', planningRationale: '', requirementRefs: [], inputContract: '',
    outputContract: '', fileScope, gateCommand: null, branchCondition: null,
    status: 'succeeded', attemptCount: 1, maxAttempts: 3, collapsed: false,
    positionX: 0, positionY: 0, width: 220, height: 76, outputSummary: '',
    restoreTargetCheckpointId: null, updatedAt: new Date().toISOString(),
  };
}

async function run(): Promise<void> {
  const explicitGateRoot = mkdtempSync(join(tmpdir(), 'explicit-runtime-gate-'));
  try {
    writeFileSync(join(explicitGateRoot, 'package.json'), JSON.stringify({scripts: {}}));
    assert.equal(resolveRuntimeProjectGateCommand(explicitGateRoot, 'node src/index.mjs'), 'node src/index.mjs');
    writeFileSync(join(explicitGateRoot, 'package.json'), JSON.stringify({scripts: {build: 'vite build'}}));
    assert.equal(resolveRuntimeProjectGateCommand(explicitGateRoot, 'npm run build && npm test'), 'npm run build');
  } finally { rmSync(explicitGateRoot, {recursive: true, force: true}); }
  const gateRoot = mkdtempSync(join(tmpdir(), 'runtime-gate-verify-'));
  try {
    writeFileSync(join(gateRoot, 'package.json'), JSON.stringify({scripts: {build: 'vite build'}}));
    assert.equal(resolveRuntimeProjectGateCommand(gateRoot, 'npm run build && npm test'), 'npm run build',
      'runtime P3 gate must not call an undeclared npm test script');
    writeFileSync(join(gateRoot, 'package.json'), JSON.stringify({scripts: {build: 'vite build', test: 'vitest run'}}));
    assert.equal(resolveRuntimeProjectGateCommand(gateRoot, 'npm run build && npm test'), 'npm run build && npm test');
    writeFileSync(join(gateRoot, 'package.json'), JSON.stringify({scripts: {}}));
    assert.equal(resolveRuntimeProjectGateCommand(gateRoot, 'npm run build && npm test'), null,
      'a project without build/test scripts must fail closed');
  } finally {
    rmSync(gateRoot, {recursive: true, force: true});
  }
  const root = mkdtempSync(join(tmpdir(), 'project-integrity-verify-'));
  try {
    mkdirSync(join(root, 'src'), {recursive: true});
    writeFileSync(join(root, 'package.json'), JSON.stringify({
      scripts: {dev: 'vite', build: 'vite build', test: 'vitest run'},
      dependencies: {react: '^19.0.0'},
      devDependencies: {vite: '^8.0.0'},
    }));
    writeFileSync(join(root, 'index.html'),
      '<!doctype html><html><head><link rel="stylesheet" href="/styles.css"></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>');
    writeFileSync(join(root, 'src/main.tsx'), "import React from 'react'; import App from './App';");
    writeFileSync(join(root, 'src/App.tsx'),
      "import './App.css'; import './missing-module'; import axios from 'axios'; export default App;");
    const goal = {title: '网页番茄钟', goal: '构建浏览器端 React 应用', constraints: [], rawMarkdown: ''} as unknown as GoalSpec;
    const diagnostics = inspectProjectStructure(root, goal);
    assert.ok(diagnostics.some(item => item.category === 'style_missing' && item.relatedPath === './App.css'));
    assert.ok(diagnostics.some(item => item.category === 'style_missing' && item.relatedPath === '/styles.css'));
    assert.ok(diagnostics.some(item => item.category === 'import_missing' && item.relatedPath === './missing-module'));
    assert.ok(diagnostics.some(item => item.category === 'dependency_missing' && item.relatedPath === 'axios'));
    assert.ok(!diagnostics.some(item => item.category === 'entry_missing'), 'existing HTML module entry must resolve');
    assert.ok(diagnostics.some(item => item.category === 'architecture_conflict' && item.path === 'src/main.tsx'),
      'a React/TSX entry without a ReactDOM mount must be rejected before the build gate');

    mkdirSync(join(root, 'src/core'), {recursive: true});
    // A source file can exist while a named export is absent. The checker
    // must follow multi-hop Barrel exports rather than stopping at file resolution.
    writeFileSync(join(root, 'src/core/index.ts'),
      "export * from './barrel.js';");
    writeFileSync(join(root, 'src/core/barrel.ts'),
      "export { createCoreStore } from './store.js';");
    writeFileSync(join(root, 'src/core/store.ts'),
      "export function createCoreStore() { return {}; }");
    writeFileSync(join(root, 'src/core/consumer.ts'),
      "import { bootstrapCoreDemo } from './index.js'; export const boot = bootstrapCoreDemo;");
    const missingExport = inspectProjectStructure(root, goal).find(item =>
      item.category === 'export_missing' && item.path === 'src/core/consumer.ts' &&
      item.relatedPath === './index.js');
    assert.ok(missingExport,
      'P2.INT must report a missing named export through a multi-level Barrel chain');
    const exportOwners = selectProjectRepairNodes([
      makeNode('P2.CONSUMER', ['src/core/consumer.ts']),
      makeNode('P2.STORE', ['src/core/store.ts']),
    ], formatProjectIntegrityDiagnostics([missingExport]));
    assert.deepEqual(exportOwners.map(node => node.code).sort(),
      ['P2.CONSUMER', 'P2.STORE'],
      'missing export diagnostics must route to both importer and target module owners');

    writeFileSync(join(root, 'src/core/consumer.ts'),
      "import { createCoreStore } from './index.js'; export const store = createCoreStore;");
    const validBarrel = inspectProjectStructure(root, goal);
    assert.ok(!validBarrel.some(item => item.category === 'export_missing' &&
      item.path === 'src/core/consumer.ts'),
    'valid named exports re-exported through multiple Barrel files must pass');

    // NodeNext TypeScript source may import emitted .js paths while the
    // worktree contains only the corresponding .ts source files.
    mkdirSync(join(root, 'src/core'), {recursive: true});
    writeFileSync(join(root, 'src/core/index.ts'),
      "export { usePomodoro } from './pomodoro.js'; export * from './session.js'; export * from './ticker.js';");
    writeFileSync(join(root, 'src/core/pomodoro.ts'), 'export function usePomodoro() { return {}; }');
    writeFileSync(join(root, 'src/core/session.ts'),
      "import { usePomodoro } from './pomodoro.js'; export const createSession = usePomodoro;");
    writeFileSync(join(root, 'src/core/ticker.ts'),
      "import { usePomodoro } from './pomodoro.js'; export const createTicker = usePomodoro;");
    const nodeNextImports = inspectProjectStructure(root, goal);
    assert.ok(!nodeNextImports.some(item => item.category === 'import_missing' &&
      item.path.startsWith('src/core/')),
    'runtime .js specifiers must resolve to matching TypeScript source files');

    writeFileSync(join(root, 'src/core/legacy.js'),
      "import { usePomodoro } from './pomodoro.js'; export const legacy = usePomodoro;");
    const mixedSourceDiagnostics = inspectProjectStructure(root, goal);
    assert.ok(mixedSourceDiagnostics.some(item => item.category === 'import_missing' &&
      item.path === 'src/core/legacy.js' && item.relatedPath === './pomodoro.js'),
    'plain JavaScript imports must not silently resolve to TypeScript-only source files');

    rmSync(join(root, 'src/core/pomodoro.ts'));
    const genuinelyMissingCore = inspectProjectStructure(root, goal);
    const missingPomodoro = genuinelyMissingCore.find(item =>
      item.category === 'import_missing' && item.path === 'src/core/index.ts' &&
      item.relatedPath === './pomodoro.js');
    assert.ok(missingPomodoro, 'a .js import with no .js/.ts/.tsx target must remain a real integrity error');
    const coreOwner = makeNode('P2.CORE', ['src/core/pomodoro.ts']);
    const uiOwner = makeNode('P2.UI', ['src/App.tsx']);
    assert.equal(selectProjectRepairNode([coreOwner, uiOwner],
      formatProjectIntegrityDiagnostics([missingPomodoro]))?.code, 'P2.CORE',
    'missing relative imports must route to the task owning the resolved target source path');
    assert.equal(selectProjectRepairNode([coreOwner, uiOwner],
      '✘ [ERROR] No matching export in "src/core/index.ts" for import "usePomodoro"')?.code, 'P2.CORE',
    'esbuild missing-export errors must route to the owner of the exporting module');
    const scaffoldOwner = makeNode('P2.SCAFFOLD', ['package.json', 'index.html']);
    const testOwner = makeNode('P2.TEST', ['tests/**']);
    const uiModuleOwner = makeNode('P2.UI-MODULE', ['src/ui/**']);
    const coreModuleOwner = makeNode('P2.CORE-MODULE', ['src/core/**']);
    const indexOwner = makeNode('P2.INDEX', ['src/index.ts']);
    const multiDiagnostics = [
      '[PROJECT_INTEGRITY] {"category":"entry_missing","path":"index.html","message":"missing html"}',
      '[PROJECT_INTEGRITY] {"category":"import_missing","path":"src/index.ts","relatedPath":"./core/state","message":"missing core"}',
      '[PROJECT_INTEGRITY] {"category":"import_missing","path":"src/index.ts","relatedPath":"./ui/mount","message":"missing ui"}',
      '[PROJECT_INTEGRITY] {"category":"dependency_missing","path":"tests/setup.ts","relatedPath":"vitest","message":"missing test dependency"}',
    ].join('\n');
    const multiOwners = selectProjectRepairNodes(
      [scaffoldOwner, testOwner, uiModuleOwner, coreModuleOwner, indexOwner],
      multiDiagnostics,
    );
    assert.deepEqual(multiOwners.map(node => node.code).sort(),
      ['P2.CORE-MODULE', 'P2.INDEX', 'P2.SCAFFOLD', 'P2.TEST', 'P2.UI-MODULE'].sort(),
      'one integrity report must route every independently-owned missing file/dependency to its P2 owner');

    // Local import paths must preserve exact case even on case-insensitive Windows filesystems.
    writeFileSync(join(root, 'src/main.tsx'),
      "import { StrictMode } from 'react'; import { createRoot } from 'react-dom/client'; import App from './app'; const root = document.getElementById('root'); if (root) createRoot(root).render(<StrictMode><App /></StrictMode>);");
    const caseMismatch = inspectProjectStructure(root, goal);
    assert.ok(caseMismatch.some(item => item.category === 'import_missing' &&
      item.path === 'src/main.tsx' && item.relatedPath === './app'),
    'P2.INT must reject local imports whose path casing differs from the real file on Windows too');

    // Reproduce the reported Vite failure: main.tsx imports ./App, but App.tsx
    // was omitted from the generated product snapshot.
    rmSync(join(root, 'src/App.tsx'));
    writeFileSync(join(root, 'src/main.tsx'),
      "import { StrictMode } from 'react'; import { createRoot } from 'react-dom/client'; import App from './App'; const root = document.getElementById('root'); if (root) createRoot(root).render(<StrictMode><App /></StrictMode>);");
    const missingAppDiagnostics = inspectProjectStructure(root, goal);
    const missingAppImport = missingAppDiagnostics.find(item =>
      item.category === 'import_missing' && item.path === 'src/main.tsx' &&
      item.relatedPath === './App');
    assert.ok(missingAppImport,
      'P2.INT must report a Vite main.tsx import whose App component file is missing');
    const appRepairOwners = selectProjectRepairNodes([
      makeNode('P2.ENTRY', ['src/main.tsx']),
      makeNode('P2.APP', ['src/App.tsx']),
    ], formatProjectIntegrityDiagnostics([missingAppImport]));
    assert.deepEqual(appRepairOwners.map(node => node.code).sort(), ['P2.APP', 'P2.ENTRY'],
      'missing App.tsx must route to both the importer and the missing component file owners');

    const output = formatProjectIntegrityDiagnostics(diagnostics);
    const nodes = [
      makeNode('P2.LOGIC', ['src/core/**']),
      makeNode('P2.UI', ['index.html', 'src/**', 'src/main.tsx', 'src/App.tsx', 'src/App.css']),
    ];
    assert.equal(selectProjectRepairNode(nodes,
      '[PROJECT_INTEGRITY] {"path":"src\\App.tsx","relatedPath":".\\App.css","message":"Windows path diagnostic"}')?.code,
    'P2.UI', 'Windows-style diagnostic paths must normalize before file-scope routing');
    assert.equal(selectProjectRepairNode(nodes, output)?.code, 'P2.UI',
      'the repair router must choose the Phase 2 slice whose file scope owns the broken import');
    assert.equal(selectProjectRepairNode(nodes,
      "src/App.tsx(1,8): error TS2307: Cannot find module './App.css' or its corresponding type declarations.")?.code,
    'P2.UI', 'TypeScript compiler diagnostics must route to the task owning the failing source file');
    assert.equal(selectProjectRepairNode(nodes,
      "src/core/timer.ts(12,3): error TS2339: Property 'start' does not exist.")?.code,
    'P2.LOGIC', 'core logic compiler failures must route to the core module owner');

    writeFileSync(join(root, 'index.html'),
      '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>');
    rmSync(join(root, 'src/main.tsx'));
    const missingEntry = inspectProjectStructure(root, goal);
    assert.ok(missingEntry.some(item => item.category === 'entry_missing' && item.path === 'src/main.tsx'));
    assert.equal(selectProjectRepairNode(nodes, formatProjectIntegrityDiagnostics(missingEntry))?.code, 'P2.UI');

    writeFileSync(join(root, 'package.json'), '{ invalid json');
    assert.equal(inspectProjectStructure(root, goal)[0]?.category, 'manifest_invalid');
    console.log('Project integration preflight and targeted repair routing checks passed.');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

void run();
