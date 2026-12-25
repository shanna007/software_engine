import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {formatProjectIntegrityDiagnostics, inspectProjectStructure, selectProjectRepairNode, selectProjectRepairNodes} from '../src/engines/project-integrity.ts';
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

    // Keep this single-owner assertion focused on UI-local structure. External dependency diagnostics require the separate package.json owner exercised below.
    const output = formatProjectIntegrityDiagnostics(diagnostics.filter(item => item.category !== 'dependency_missing'));
    const nodes = [
      makeNode('P2.LOGIC', ['src/core/**']),
      makeNode('P2.UI', ['index.html', 'styles.css', 'src/**', 'src/main.tsx', 'src/App.tsx', 'src/App.css']),
    ];
    assert.equal(selectProjectRepairNode(nodes, output)?.code, 'P2.UI',
      'the repair router must choose the Phase 2 slice whose file scope owns the broken import');
    assert.equal(selectProjectRepairNode(nodes,
      "src/App.tsx(1,8): error TS2307: Cannot find module './App.css' or its corresponding type declarations.")?.code,
    'P2.UI', 'TypeScript compiler diagnostics must route to the task owning the failing source file');
    assert.equal(selectProjectRepairNode(nodes,
      "src/core/timer.ts(12,3): error TS2339: Property 'start' does not exist.")?.code,
    'P2.LOGIC', 'core logic compiler failures must route to the core module owner');
    const multiOwnerNodes = [
      ...nodes,
      makeNode('P2.TEST', ['tests/**']),
      makeNode('P2.PKG', ['package.json']),
      makeNode('P2.CSS', ['src/index.css']),
    ];
    const multiOwnerOutput = [
      '[PROJECT_INTEGRITY] {"category":"style_missing","path":"src/main.tsx","relatedPath":"./index.css","message":"missing css"}',
      '[PROJECT_INTEGRITY] {"category":"dependency_missing","path":"tests/setup.ts","relatedPath":"@testing-library/jest-dom","message":"missing test dependency"}',
    ].join(String.fromCharCode(10));
    assert.deepEqual(selectProjectRepairNodes(multiOwnerNodes, multiOwnerOutput).map(node => node.code).sort(),
      ['P2.CSS', 'P2.PKG', 'P2.TEST', 'P2.UI'],
      'one integrity report must route importers, missing local files, and the package manifest to all responsible owners in one repair iteration');

    const scaffoldOnlyOwners = [
      makeNode('P1.SCAFFOLD', ['package.json', 'index.html']),
      makeNode('P2.UI', ['src/**']),
    ];
    const missingRootFiles = [
      '[PROJECT_INTEGRITY] {"category":"manifest_missing","path":"package.json","message":"missing manifest"}',
      '[PROJECT_INTEGRITY] {"category":"entry_undefined","path":"index.html","message":"module entry has no src"}',
    ].join(String.fromCharCode(10));
    assert.deepEqual(selectProjectRepairNodes(scaffoldOnlyOwners, missingRootFiles), [],
      'P1 scaffold ownership must not be mistaken for an authorized P2 repair task; unresolved root-file ownership must escalate instead of rerunning the gate');

    const mixedStructureOwners = [
      makeNode('P2.ROOT', ['package.json', 'index.html']),
      makeNode('P2.CORE', ['src/core/**']),
    ];
    const mixedStructureDiagnostics = [
      '[PROJECT_INTEGRITY] {"category":"manifest_missing","path":"package.json","message":"missing manifest"}',
      '[PROJECT_INTEGRITY] {"category":"import_missing","path":"src/core/timer.js","relatedPath":"./core/timer","message":"missing local module"}',
    ].join(String.fromCharCode(10));
    const entryUndefinedDiagnostic = '[PROJECT_INTEGRITY] {"category":"entry_undefined","path":"index.html","message":"module entry has no src"}';
    assert.deepEqual(
      selectProjectRepairNodes(mixedStructureOwners, entryUndefinedDiagnostic).map(node => node.code),
      ['P2.ROOT'],
      'an undefined HTML module entry must route exclusively to the explicit root integration owner',
    );
    assert.deepEqual(
      selectProjectRepairNodes(mixedStructureOwners, mixedStructureDiagnostics).map(node => node.code).sort(),
      ['P2.CORE', 'P2.ROOT'],
      'a single P2.INT report must route the missing manifest to P2.ROOT and the broken local import to its src/core owner in the same repair iteration',
    );
    const partialStructureOwners = [
      makeNode('P2.CORE', ['src/core/**']),
      makeNode('P2.UI', ['src/**']),
    ];
    assert.deepEqual(
      selectProjectRepairNodes(partialStructureOwners, mixedStructureDiagnostics),
      [],
      'a known src/core owner must not trigger a partial retry while package.json has no Phase 2 owner',
    );

    const rootSetupOwners = [
      makeNode('P2.TEST.ROOT', ['**/*.setup.ts']),
      makeNode('P2.PKG.ROOT', ['package.json']),
    ];
    const rootSetupDiagnostic =
      '[PROJECT_INTEGRITY] {"category":"dependency_missing","path":"vitest.setup.ts","relatedPath":"@testing-library/jest-dom","message":"root test setup imports an undeclared test dependency"}';
    assert.deepEqual(
      selectProjectRepairNodes(rootSetupOwners, rootSetupDiagnostic).map(node => node.code).sort(),
      ['P2.PKG.ROOT', 'P2.TEST.ROOT'],
      '**/*.setup.ts must match root-level test setup files as well as nested setup files, and dependency repair must route both setup and package owners',
    );
    const nestedSetupDiagnostic =
      '[PROJECT_INTEGRITY] {"category":"dependency_missing","path":"tests/vitest.setup.ts","relatedPath":"@testing-library/jest-dom","message":"nested test setup imports an undeclared test dependency"}';
    assert.deepEqual(
      selectProjectRepairNodes(rootSetupOwners, nestedSetupDiagnostic).map(node => node.code).sort(),
      ['P2.PKG.ROOT', 'P2.TEST.ROOT'],
      '**/*.setup.ts must also match nested setup files',
    );

    const apiOwnerNodes = [
      makeNode('P2.VIEW', ['src/viewModel.ts']),
      makeNode('P2.CORE', ['src/core/**']),
      makeNode('P2.TEST', ['tests/**']),
    ];
    const apiMismatchOutput = [
      "src/viewModel.ts(2,10): error TS2305: Module '\"./core/timerCore\"' has no exported member 'TimerState'.",
      "tests/viewModel.test.ts(3,10): error TS2305: Module '\"../src/core/timerCore\"' has no exported member 'getAppliedDurationMs'.",
      "src/viewModel.ts(4,24): error TS2307: Cannot find module './core/timer-types' or its corresponding type declarations.",
    ].join(String.fromCharCode(10));
    assert.deepEqual(selectProjectRepairNodes(apiOwnerNodes, apiMismatchOutput).map(node => node.code).sort(),
      ['P2.CORE', 'P2.TEST', 'P2.VIEW'],
      'cross-module TypeScript export and missing-module diagnostics must route both importer and provider owners');

    writeFileSync(join(root, 'index.html'),
      '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>');
    rmSync(join(root, 'src/main.tsx'));
    writeFileSync(join(root, 'src/index.ts'), "import {createRoot} from 'react-dom/client'; import App from './App'; createRoot(document.getElementById('root')!).render(App);");
    const missingEntry = inspectProjectStructure(root, goal);
    const missingEntryDiagnostic = missingEntry.find(item => item.category === 'entry_missing' && item.path === 'src/main.tsx');
    assert.ok(missingEntryDiagnostic);
    assert.deepEqual(missingEntryDiagnostic.candidatePaths, ['src/index.ts'],
      'a missing HTML entry should report existing conventional bootstrap candidates instead of encouraging duplicate entry creation');
    assert.equal(selectProjectRepairNode(nodes,
      formatProjectIntegrityDiagnostics(missingEntry.filter(item => item.category !== 'dependency_missing')))?.code, 'P2.UI',
      'entry repair routing is tested independently from the separate package owner required by the missing react-dom dependency');

    writeFileSync(join(root, 'package.json'), '{ invalid json');
    assert.equal(inspectProjectStructure(root, goal)[0]?.category, 'manifest_invalid');
    console.log('Project integration preflight and targeted repair routing checks passed.');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

void run();
