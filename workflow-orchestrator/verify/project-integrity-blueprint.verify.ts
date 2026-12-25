import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {GoalSpec} from '../src/shared/types.ts';
import {inspectProjectStructure, selectProjectRepairNodes} from '../src/engines/project-integrity.ts';

const root = mkdtempSync(join(tmpdir(), 'p7-static-web-'));
try {
  mkdirSync(join(root, 'css'), {recursive: true});
  mkdirSync(join(root, 'js'), {recursive: true});
  writeFileSync(join(root, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="./css/style.css"></head><body><main id="app"></main><script src="./js/app.js"></script></body></html>');
  writeFileSync(join(root, 'css/style.css'), 'body { margin: 0; }');
  writeFileSync(join(root, 'js/app.js'), "document.querySelector('#app').textContent = 'Ready';");
  const goal = {
    title: '番茄钟静态网页', goal: '实现一个纯浏览器番茄钟', rawMarkdown: '静态网页',
    constraints: [], engineeringBlueprint: {
      productType: 'static_web', complexity: 'simple', rationale: '无服务端、无持久化',
      architecture: {frontendFramework: 'vanilla_html_css_js', backendFramework: 'none', database: 'none',
        buildTool: 'none', packageManager: 'none', runtime: 'browser', startCommand: '', buildCommand: '', testCommand: ''},
      files: [
        {path: 'index.html', purpose: '页面入口', required: true, ownerModuleId: 'page', action: 'create'},
        {path: 'css/style.css', purpose: '样式', required: true, ownerModuleId: 'page', action: 'create'},
        {path: 'js/app.js', purpose: '交互逻辑', required: true, ownerModuleId: 'page', action: 'create'},
      ],
      designSystem: {visualDirection: '', colorTokens: [], typography: [], spacing: [], layout: '',
        components: [], interactionStates: [], responsiveRules: [], accessibility: []},
      rules: {must: [], mustNot: []},
    },
  } as unknown as GoalSpec;
  const diagnostics = inspectProjectStructure(root, goal);
  assert.deepEqual(diagnostics, [], 'static HTML/CSS/JS must not require package.json, Vite or module scripts');
  const lightweightGoal = {
    ...goal,
    engineeringBlueprint: {...goal.engineeringBlueprint, productType:'lightweight_app'},
  } as unknown as GoalSpec;
  assert.deepEqual(inspectProjectStructure(root, lightweightGoal), [],
    'browser-native lightweight apps must not be forced to add package.json or a bundler');
  const tokenGoal = {
    ...goal,
    engineeringBlueprint: {
      ...goal.engineeringBlueprint,
      designSystem: {...goal.engineeringBlueprint!.designSystem, colorTokens: ['--color-primary: #e76f51']},
    },
  } as GoalSpec;
  assert.ok(inspectProjectStructure(root, tokenGoal).some(d => d.category === 'design_token_missing'),
    'missing CSS custom properties must fail the design-system integrity check');
  writeFileSync(join(root, 'css/style.css'), ':root { --color-primary: #e76f51; } body { margin: 0; }');
  assert.deepEqual(inspectProjectStructure(root, tokenGoal), [],
    'declared design-system tokens must be present in a shared stylesheet');
  const noEntryRoot = join(root, 'empty-static');
  mkdirSync(noEntryRoot, {recursive: true});
  writeFileSync(join(noEntryRoot, 'index.html'), '<!doctype html><html><body><div id="app"></div><noscript>Enable JavaScript</noscript></body></html>');
  const emptyStaticDiagnostics = inspectProjectStructure(noEntryRoot, goal);
  assert.ok(emptyStaticDiagnostics.some(d => d.category === 'entry_undefined'),
    'a static web product with an empty mount and no executable script must fail preflight');

  const tsEntryRoot = join(root, 'typescript-static');
  mkdirSync(join(tsEntryRoot, 'src'), {recursive: true});
  writeFileSync(join(tsEntryRoot, 'index.html'), '<!doctype html><html><body><div id="app"></div><script type="module" src="./src/index.ts"></script></body></html>');
  writeFileSync(join(tsEntryRoot, 'src/index.ts'), 'interface State { count: number }; document.getElementById("app");');
  const tsEntryDiagnostics = inspectProjectStructure(tsEntryRoot, goal);
  assert.ok(tsEntryDiagnostics.some(d => d.category === 'architecture_conflict' && d.relatedPath === './src/index.ts'),
    'a no-build browser-native project must reject a TypeScript HTML entry');

  const mismatchRoot = join(root, 'mismatched-module');
  mkdirSync(join(mismatchRoot, 'js'), {recursive: true});
  writeFileSync(join(mismatchRoot, 'index.html'), '<html><body><div id="app"></div><script type="module" src="./js/app.js"></script></body></html>');
  writeFileSync(join(mismatchRoot, 'js/app.js'), "import { createInitialState } from './timer.js'; document.getElementById('app');");
  writeFileSync(join(mismatchRoot, 'js/timer.js'), 'export function createPomodoroTimer() { return {}; }');
  const mismatchDiagnostics = inspectProjectStructure(mismatchRoot, goal);
  assert.ok(mismatchDiagnostics.some(d => d.category === 'import_missing' && d.relatedPath === './timer.js'),
    'a consumer importing an unexported provider symbol must fail preflight');

  const interfaceRoot = join(root, 'interface-project');
  mkdirSync(join(interfaceRoot, 'js'), {recursive: true});
  writeFileSync(join(interfaceRoot, 'index.html'), '<html><body><div id="app"></div><script type="module" src="./js/app.js"></script></body></html>');
  writeFileSync(join(interfaceRoot, 'js/app.js'), "import { startTimer } from './timer.js'; document.getElementById('app'); void startTimer;");
  writeFileSync(join(interfaceRoot, 'js/timer.js'),
    'export function startTimer(durationSeconds) { return durationSeconds; } export function createTimerEngine() { return { startRest() { return true; } }; }');
  writeFileSync(join(interfaceRoot, 'js/types.ts'), 'export interface TaskRecord { id: string; }');
  const interfaceGoal = {
    ...goal,
    engineeringBlueprint: {...goal.engineeringBlueprint,
      files: [
        {path:'index.html', purpose:'entry', required:true, ownerModuleId:'ui', action:'create'},
        {path:'js/timer.js', purpose:'timer module', required:true, ownerModuleId:'timer', action:'create'},
        {path:'js/types.ts', purpose:'shared type definitions', required:true, ownerModuleId:'types', action:'create'},
      ],
      interfaces: [
        {id:'timer-start', name:'startTimer', providerModuleId:'timer', consumerModuleIds:['ui'],
          kind:'function', sourceFile:'js/timer.js', input:'durationSeconds: number', result:'number',
          failure:'throws RangeError for invalid duration', sideEffects:'starts one interval'},
        {id:'task-record-type', name:'TaskRecord', providerModuleId:'types', consumerModuleIds:['ui'],
          kind:'type', sourceFile:'js/types.ts', input:'id: string', result:'TaskRecord',
          failure:'compile-time type mismatch', sideEffects:'none'},
        {id:'timer-rest-method', name:'startRest', providerModuleId:'timer', consumerModuleIds:['ui'],
          kind:'function', sourceFile:'js/timer.js', input:'durationSeconds: number', result:'void',
          failure:'invalid duration rejected', sideEffects:'starts rest countdown'},
      ]},
  } as unknown as GoalSpec;
  assert.deepEqual(inspectProjectStructure(interfaceRoot, interfaceGoal), [],
    'declared module function must exist and be exported by its provider source file');
  writeFileSync(join(interfaceRoot, 'js/timer.js'),
    'export function startTimer(durationSeconds) { return durationSeconds; } export function createTimerEngine() { return {}; }');
  assert.ok(inspectProjectStructure(interfaceRoot, interfaceGoal).some(d =>
    d.category === 'architecture_conflict' && d.relatedPath === 'startRest'),
    'a declared engine object method must exist in the provider implementation');
  writeFileSync(join(interfaceRoot, 'js/timer.js'), 'function startTimer(durationSeconds) { return durationSeconds; }');
  assert.ok(inspectProjectStructure(interfaceRoot, interfaceGoal).some(d =>
    d.category === 'architecture_conflict' && d.relatedPath === 'startTimer'),
    'missing named exports must fail the interface contract preflight');
  writeFileSync(join(interfaceRoot, 'js/types.ts'), 'type TaskRecord = { id: string; };');
  assert.ok(inspectProjectStructure(interfaceRoot, interfaceGoal).some(d =>
    d.category === 'architecture_conflict' && d.relatedPath === 'TaskRecord'),
    'missing named type exports must fail the interface contract preflight');




  const domMismatchRoot = join(root, 'dom-mismatch');
  mkdirSync(join(domMismatchRoot, 'js'), {recursive: true});
  writeFileSync(join(domMismatchRoot, 'index.html'),
    '<html><body><input id="focusMinutes"><input id="breakMinutes"><div id="clock"></div><script src="./js/app.js"></script></body></html>');
  writeFileSync(join(domMismatchRoot, 'js/app.js'),
    "const focus = document.getElementById('focus-minutes'); const clock = document.getElementById('timer-display');");
  const domMismatchDiagnostics = inspectProjectStructure(domMismatchRoot, goal);
  assert.ok(domMismatchDiagnostics.some(d => d.category === 'architecture_conflict' &&
    d.path === 'js/app.js' && d.relatedPath === 'focus-minutes'),
    'runtime selectors absent from the HTML/created DOM contract must fail preflight');

  const tsDomRoot = join(root, 'typescript-dom-mismatch');
  mkdirSync(join(tsDomRoot, 'src'), {recursive: true});
  writeFileSync(join(tsDomRoot, 'index.html'),
    '<html><body><div id="root"></div><script type="module" src="./src/index.ts"></script></body></html>');
  writeFileSync(join(tsDomRoot, 'src/index.ts'), "document.querySelector('#app');");
  const tsDomDiagnostics = inspectProjectStructure(tsDomRoot, goal);
  assert.ok(tsDomDiagnostics.some(d => d.category === 'architecture_conflict' &&
    d.path === 'src/index.ts' && d.relatedPath === 'app'),
    'a TypeScript application entry referencing an undeclared DOM mount must produce a routable app-contract diagnostic');

  const acRoot = join(root, 'ac-coverage');
  mkdirSync(join(acRoot, 'js'), {recursive: true});
  mkdirSync(join(acRoot, 'tests'), {recursive: true});
  writeFileSync(join(acRoot, 'index.html'),
    '<html><body><main id="app"></main><script type="module" src="./js/app.js"></script></body></html>');
  writeFileSync(join(acRoot, 'js/app.js'), "document.getElementById('app');");
  writeFileSync(join(acRoot, 'package.json'), JSON.stringify({name:'ac-fixture',version:'1.0.0',scripts:{test:'node --test'}}));
  const acGoalWrongRunner = {
    title: 'Web app acceptance coverage', goal: 'A browser web app', rawMarkdown: '',
    constraints: [], requirements: [], assumptions: [],
    acceptanceCriteria: [{id:'ac-1',code:'AC-123456',label:'Start timer works',
      verifyCommand:'npm test -- -t AC-123456',verified:false}],
  } as unknown as GoalSpec;
  assert.ok(inspectProjectStructure(acRoot, acGoalWrongRunner).some(d =>
    d.category === 'config_invalid' && d.relatedPath === 'scripts.test'),
    'Node native test runner must reject the incompatible -t filter flag');
  const acGoal = {
    ...acGoalWrongRunner,
    acceptanceCriteria: [{...acGoalWrongRunner.acceptanceCriteria[0],
      verifyCommand:'npm test -- --test-name-pattern=AC-123456'}],
  } as unknown as GoalSpec;
  const missingAcTest = inspectProjectStructure(acRoot, acGoal);
  assert.ok(missingAcTest.some(d => d.category === 'architecture_conflict' &&
    d.relatedPath === 'AC-123456' && d.path === 'tests/AC-123456.test.ts'),
    'a missing AC test must produce a concrete path that can be routed to the test owner');
  writeFileSync(join(acRoot, 'tests/app.test.js'),
    "import test from 'node:test'; test('AC-123456 starts the timer', () => {});");
  assert.ok(!inspectProjectStructure(acRoot, acGoal).some(d =>
    d.category === 'architecture_conflict' && d.relatedPath === 'AC-123456'),
    'a named AC test case must satisfy the static traceability preflight');

  const tsRoot = join(root, 'ts-project'); mkdirSync(tsRoot, {recursive: true});
  writeFileSync(join(tsRoot, 'index.html'), '<html><body></body></html>');
  writeFileSync(join(tsRoot, 'package.json'), JSON.stringify({name:'fixture',version:'1.0.0',devDependencies:{vitest:'^2.1.9'}}));
  writeFileSync(join(tsRoot, 'tsconfig.base.json'), '// JSONC inherited types\n{ "compilerOptions": { "types": ["vitest/globals", "@testing-library/jest-dom"], }, }');
  writeFileSync(join(tsRoot, 'tsconfig.json'), '{ "extends":"./tsconfig.base.json", "compilerOptions":{"typeRoots":["./missing-types"]} }');
  mkdirSync(join(tsRoot, 'src/shared'), {recursive: true});
  writeFileSync(join(tsRoot, 'src/index.ts'), "import type {Task} from './shared/types'; export type {Task};");
  writeFileSync(join(tsRoot, 'src/shared/types.d.ts'), 'export interface Task { id: string; }');
  const declarationDiagnostics = inspectProjectStructure(tsRoot);
  assert.ok(!declarationDiagnostics.some(d => d.category === 'import_missing' && d.path === 'src/index.ts'),
    'extensionless local type imports must resolve matching .d.ts declaration files');
  const tsDiagnostics = inspectProjectStructure(tsRoot);
  assert.ok(tsDiagnostics.some(d => d.category === 'dependency_missing' && d.relatedPath === '@testing-library/jest-dom'),
    'inherited JSONC types must be checked against package declarations');
  assert.ok(!tsDiagnostics.some(d => d.category === 'dependency_missing' && d.relatedPath === 'vitest'),
    'vitest/globals maps to the vitest package');
  assert.ok(tsDiagnostics.some(d => d.category === 'config_invalid' && d.relatedPath === './missing-types'),
    'missing custom typeRoots must be diagnosed');
  const fixtureManifest = JSON.parse(readFileSync(join(tsRoot, 'package.json'), 'utf8')) as {devDependencies: Record<string,string>};
  fixtureManifest.devDependencies['@testing-library/jest-dom'] = '^7.0.1';
  writeFileSync(join(tsRoot, 'package.json'), JSON.stringify(fixtureManifest));
  assert.ok(!inspectProjectStructure(tsRoot).some(d => d.category === 'dependency_missing' && d.relatedPath === '@testing-library/jest-dom'));

  const repairNode = (id: string, code: string, title: string, role: string, fileScope: string[]) =>
    ({id, code, title, assignedRole: role, planningRationale: '', executorKind: 'agent-coder',
      status: 'succeeded', fileScope} as unknown as import('../src/shared/types.ts').GraphNode);
  const ownerA = repairNode('a', 'P2.A', '前端模块', 'frontend', ['src/a.ts', 'src/missing-a']);
  const ownerB = repairNode('b', 'P2.B', '后端模块', 'backend', ['src/b.ts', 'src/missing-b']);
  const integrator = repairNode('c', 'P2.INTG', '项目集成', 'integrator', ['README.md']);
  const multiFileDiagnostics = [
    '[PROJECT_INTEGRITY] {"category":"import_missing","path":"src/a.ts","relatedPath":"./missing-a"}',
    '[PROJECT_INTEGRITY] {"category":"import_missing","path":"src/b.ts","relatedPath":"./missing-b"}',
  ].join('\n');
  assert.deepEqual(selectProjectRepairNodes([ownerA, ownerB, integrator], multiFileDiagnostics).map(node => node.id), ['a', 'b'],
    'diagnostics for separately owned files must route only to their explicit owners');
  const unclassifiedDiagnostic = '[PROJECT_INTEGRITY] {"category":"config_invalid","path":"unknown-config.json","message":"unknown"}';
  assert.deepEqual(selectProjectRepairNodes([ownerA, ownerB, integrator], unclassifiedDiagnostic), [],
    'an unmatched diagnostic without explicit file-scope ownership must stop for escalation, not infer permission from an integration title');

} finally {
  rmSync(root, {recursive: true, force: true});
}
