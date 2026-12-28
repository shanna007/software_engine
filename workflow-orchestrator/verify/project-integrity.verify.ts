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
    writeFileSync(join(root, 'src/index.ts'), "import { App } from './App';");
    writeFileSync(join(root, 'src/App.tsx'),
      "import './App.css'; import './missing-module'; import axios from 'axios'; export default App;");
    const goal = {title: '网页番茄钟', goal: '构建浏览器端 React 应用', constraints: [], rawMarkdown: ''} as unknown as GoalSpec;
    const diagnostics = inspectProjectStructure(root, goal);
    assert.ok(diagnostics.some(item => item.category === 'style_missing' && item.relatedPath === './App.css'));
    assert.ok(diagnostics.some(item => item.category === 'style_missing' && item.relatedPath === '/styles.css'));
    assert.ok(diagnostics.some(item => item.category === 'import_missing' && item.relatedPath === './missing-module'));
    assert.ok(diagnostics.some(item => item.category === 'dependency_missing' && item.relatedPath === 'axios'));
    assert.ok(diagnostics.some(item => item.category === 'export_missing' && item.path === 'src/index.ts' &&
      item.relatedPath === './App' && /命名导出 App/.test(item.message)),
    'named import of App must be rejected when App.tsx only provides a default export');
    assert.ok(diagnostics.some(item => item.category === 'export_missing' &&
      item.path === 'src/index.ts' && item.targetPath === 'src/App.tsx'),
    'export diagnostics must include the resolved target module so its owner can be routed too');
    assert.ok(!diagnostics.some(item => item.category === 'entry_missing'), 'existing HTML module entry must resolve');
    assert.ok(diagnostics.some(item => item.category === 'architecture_conflict' && item.path === 'src/main.tsx'),
      'a React/TSX entry without a ReactDOM mount must be rejected before the build gate');

    const output = formatProjectIntegrityDiagnostics(diagnostics);
    const nodes = [
      makeNode('P2.LOGIC', ['src/core/**']),
      makeNode('P2.UI', ['index.html', 'src/**', 'src/main.tsx', 'src/App.tsx', 'src/App.css']),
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
      makeNode('P2.CORE', ['src/core/**']),
      makeNode('P2.TESTS', ['tests/**']),
      makeNode('P2.MANIFEST', ['package.json', 'package-lock.json']),
    ];
    const multiFileDiagnostics = [
      '[PROJECT_INTEGRITY] {"category":"export_missing","path":"src/core/p1.contract.spec.ts","relatedPath":"./index","message":"missing export"}',
      '[PROJECT_INTEGRITY] {"category":"export_missing","path":"src/core/pomodoro.test.ts","relatedPath":"./index","message":"missing export"}',
      '[PROJECT_INTEGRITY] {"category":"dependency_missing","path":"tests/setup.ts","relatedPath":"@testing-library/jest-dom","message":"missing dependency"}',
      '[PROJECT_INTEGRITY] {"category":"import_missing","path":"tests/runner.ts","relatedPath":"./helper","message":"missing local module"}',
    ].join(String.fromCharCode(10));
    assert.deepEqual(
      selectProjectRepairNodes(multiOwnerNodes, multiFileDiagnostics).map(node => node.code).sort(),
      ['P2.CORE', 'P2.MANIFEST', 'P2.TESTS'],
      'one diagnostic batch must route each failing source/test/manifest path to its owning P2 task',
    );

    writeFileSync(join(root, 'index.html'),
      '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>');
    rmSync(join(root, 'src/main.tsx'));
    const missingEntry = inspectProjectStructure(root, goal);
    const missingEntryDiagnostic = missingEntry.find(item => item.category === 'entry_missing' && item.path === 'src/main.tsx');
    assert.ok(missingEntryDiagnostic);
    assert.deepEqual(missingEntryDiagnostic.candidatePaths, ['src/index.ts'],
      'a missing HTML entry should report the existing entry candidate instead of suggesting a duplicate blindly');
    assert.equal(selectProjectRepairNode(nodes, formatProjectIntegrityDiagnostics(missingEntry))?.code, 'P2.UI');

    writeFileSync(join(root, 'package.json'), '{ invalid json');
    assert.equal(inspectProjectStructure(root, goal)[0]?.category, 'manifest_invalid');
    console.log('Project integration preflight and targeted repair routing checks passed.');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

void run();
