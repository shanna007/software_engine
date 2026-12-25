import assert from 'node:assert/strict';
import {buildStructuralPmSlices, planCustomizableTwinGraph, resolveWorkflowCustomization} from '../src/core/pm-planner.ts';
import {validateStrictPmOutput} from '../src/engines/pm-agent.ts';
import type {GoalSpec} from '../src/shared/types.ts';

const modules = [
  {id: 'ui', name: '页面与交互', layer: 'frontend', summary: '实现静态页面和交互',
    artifacts: ['index.html', 'css/style.css'], relatedFrCodes: ['FR-01']},
  {id: 'timer', name: '计时器逻辑', layer: 'backend', summary: '实现倒计时状态机',
    artifacts: ['js/timer.js'], relatedFrCodes: ['FR-02']},
  {id: 'storage', name: '本地数据', layer: 'data', summary: '实现本地偏好持久化',
    artifacts: ['js/storage.js'], relatedFrCodes: ['FR-03']},
] as const;

const goal = {
  id: 'goal-p7', workflowId: 'wf-p7', title: '番茄钟', goal: '创建可用番茄钟', rawMarkdown: '',
  inputs: [], outputs: [], constraints: [], domainRules: [], assumptions: [],
  requirements: [
    {id: 'FR-01', code: 'FR-01', title: '页面', description: '显示计时器'},
    {id: 'FR-02', code: 'FR-02', title: '计时', description: '倒计时运行'},
    {id: 'FR-03', code: 'FR-03', title: '保存', description: '保存偏好'},
  ],
  acceptanceCriteria: [], updatedAt: new Date(0).toISOString(),
  modules,
  engineeringBlueprint: {
    productType: 'static_web', complexity: 'simple', rationale: '浏览器本地运行',
    architecture: {frontendFramework: 'vanilla_html_css_js', backendFramework: 'none', database: 'none',
      buildTool: 'none', packageManager: 'none', runtime: 'browser', startCommand: '', buildCommand: '', testCommand: ''},
    files: [
      {path: 'index.html', purpose: '页面入口', required: true, ownerModuleId: 'ui', action: 'create'},
      {path: 'css/style.css', purpose: '页面样式', required: true, ownerModuleId: 'ui', action: 'create'},
      {path: 'js/timer.js', purpose: '计时逻辑', required: true, ownerModuleId: 'timer', action: 'create'},
      {path: 'js/storage.js', purpose: '本地偏好', required: true, ownerModuleId: 'storage', action: 'create'},
    ],
    designSystem: {visualDirection: '简洁温暖', colorTokens: ['--primary'], typography: ['16px body'],
      spacing: ['8px', '16px'], layout: '单列布局', components: ['Timer', 'Controls'],
      interactionStates: ['idle', 'running', 'paused'], responsiveRules: ['窄屏单列'], accessibility: ['按钮有名称']},
    interfaces: [{id:'timer-start', name:'startTimer', providerModuleId:'timer', consumerModuleIds:['ui'],
      kind:'function', sourceFile:'js/timer.js', input:'durationSeconds: number', result:'TimerHandle',
      failure:'throws RangeError for invalid duration', sideEffects:'starts one interval'}],
    namingConventions: {fileNaming:'kebab-case', functionNaming:'camelCase', typeNaming:'PascalCase',
      componentNaming:'PascalCase', cssClassNaming:'kebab-case', cssTokenNaming:'--kebab-case',
      apiPathNaming:'/api + kebab-case', jsonFieldNaming:'camelCase'},
    rules: {must: ['所有文件遵循蓝图所有权'], mustNot: ['不得引入构建工具']},
  },
} as unknown as GoalSpec;

const customization = resolveWorkflowCustomization({maxParallelWorkers: 2}, 'supervised');
const slices = buildStructuralPmSlices({goalSpec: goal, customization});
assert.equal(slices.length, 3, 'worker concurrency cap must not merge confirmed design modules');
assert.deepEqual(slices.map(s => s.moduleId), ['ui', 'timer', 'storage']);
assert.deepEqual(slices.map(s => s.fileScope), [
  ['css/style.css'], ['js/timer.js'], ['js/storage.js'],
]);
assert.deepEqual(slices.map(s => s.requirementRefs), [['FR-01'], ['FR-02'], ['FR-03']]);
assert.ok(slices.find(s => s.moduleId === 'timer')?.rationale.includes('timer-start'), 'provider task receives its explicit interface contract');
assert.ok(slices.find(s => s.moduleId === 'ui')?.rationale.includes('timer-start'), 'consumer task receives the same explicit interface contract');
const graph = planCustomizableTwinGraph({
  scopeId: 'wf-p7',
  goalSpec: goal,
  capabilities: [],
  healthProfiles: [],
  permissionTier: 'supervised',
  verifyCommand: 'echo ok',
});
const scaffold = graph.nodes.find(node => node.code === 'P1.SCAFFOLD');
const scaffoldCheckpoint = graph.nodes.find(node => node.code === 'P1.CKPT');
assert.ok(scaffold, 'a blueprint with required create files must receive an explicit scaffold node');
assert.ok(scaffoldCheckpoint, 'the scaffold must be committed at the P1 checkpoint');
const rootIntegrator = graph.nodes.find(node => node.code === 'P2.ROOT');
const phase2Join = graph.nodes.find(node => node.code === 'P2.JOIN');
const phase2Checkpoint = graph.nodes.find(node => node.code === 'P2.CKPT');
assert.ok(rootIntegrator, 'required root-level blueprint files must receive a dedicated Phase 2 integration owner');
assert.deepEqual(rootIntegrator.fileScope, ['index.html'],
  'P2.ROOT must exclusively own root files while feature slices own only their module files');
assert.ok(graph.edges.some(edge => edge.sourceNodeId === phase2Join?.id && edge.targetNodeId === rootIntegrator.id),
  'root integration must run after all Phase 2 module and branch work has joined');
assert.ok(graph.edges.some(edge => edge.sourceNodeId === rootIntegrator.id && edge.targetNodeId === phase2Checkpoint?.id),
  'the Phase 2 checkpoint must wait for root integration to finish');

const buildGoal = {...goal, engineeringBlueprint: {
  ...goal.engineeringBlueprint,
  productType: 'complex_web',
  architecture: {...goal.engineeringBlueprint!.architecture,
    frontendFramework: 'react', buildTool: 'vite', packageManager: 'npm'},
  files: [...goal.engineeringBlueprint!.files,
    {path:'package.json', purpose:'package manifest', required:true, ownerModuleId:'root', action:'create'}],
}} as unknown as GoalSpec;
const buildGraph = planCustomizableTwinGraph({
  scopeId: 'wf-p7-build', goalSpec: buildGoal, capabilities: [], healthProfiles: [],
  permissionTier: 'supervised', verifyCommand: 'npm run build',
});
assert.deepEqual(buildGraph.nodes.find(node => node.code === 'P2.ROOT')?.fileScope,
  ['index.html', 'package.json'],
  'P2.ROOT must own the blueprint-declared package manifest as well as the HTML entry');

const entryOwnerGoal = {...buildGoal, engineeringBlueprint: {
  ...buildGoal.engineeringBlueprint!,
  files: [...buildGoal.engineeringBlueprint!.files,
    {path:'src/index.ts', purpose:'runtime entry and DOM bootstrap', required:false, ownerModuleId:'ui', action:'modify'}],
}} as unknown as GoalSpec;
const entryOwnerGraph = planCustomizableTwinGraph({
  scopeId: 'wf-p7-entry-owner', goalSpec: entryOwnerGoal, capabilities: [], healthProfiles: [],
  permissionTier: 'supervised', verifyCommand: 'npm run build',
});
assert.ok(entryOwnerGraph.nodes.find(node => node.code === 'P2.ROOT')?.fileScope.includes('src/index.ts'),
  'P2.ROOT must own declared runtime entry files even when the blueprint marks them optional or assigns them to a feature layer');
assert.ok(!entryOwnerGraph.nodes.filter(node => node.code.startsWith('P2.T')).some(node =>
  node.fileScope.includes('src/index.ts')),
  'runtime entry files must not be assigned to ordinary feature modules');
const implicitBuildGoal = {...buildGoal, engineeringBlueprint: {
  ...buildGoal.engineeringBlueprint!,
  files: buildGoal.engineeringBlueprint!.files.filter(file => !['index.html', 'package.json'].includes(file.path)),
}} as unknown as GoalSpec;
const implicitBuildGraph = planCustomizableTwinGraph({
  scopeId: 'wf-p7-build-implicit', goalSpec: implicitBuildGoal, capabilities: [], healthProfiles: [],
  permissionTier: 'supervised', verifyCommand: 'npm run build',
});
assert.deepEqual(implicitBuildGraph.nodes.find(node => node.code === 'P2.ROOT')?.fileScope,
  ['index.html', 'package.json'],
  'web architecture must synthesize explicit root ownership even when the LLM file list omits required infrastructure files');
assert.ok(implicitBuildGraph.nodes.filter(node => node.code.startsWith('P2.T')).every(node =>
  !node.fileScope.some(path => ['index.html', 'package.json'].includes(path))),
  'feature module slices must never receive package.json or index.html ownership');
assert.deepEqual(scaffold.fileScope, ['index.html', 'css/style.css', 'js/timer.js', 'js/storage.js'],
  'scaffold scope must contain only required files marked create in the blueprint');
assert.ok(graph.edges.some(edge => edge.sourceNodeId === scaffold.id && edge.targetNodeId === scaffoldCheckpoint.id),
  'P1.CKPT must wait for scaffold completion before module workers fork');
assert.equal(scaffold.executorKind, 'agent');
assert.equal(scaffold.kind, 'task');

const legacyGoal = {...goal, engineeringBlueprint: undefined} as unknown as GoalSpec;
const legacyGraph = planCustomizableTwinGraph({
  scopeId: 'wf-legacy',
  goalSpec: legacyGoal,
  capabilities: [],
  healthProfiles: [],
  permissionTier: 'supervised',
  verifyCommand: 'echo ok',
});
assert.ok(!legacyGraph.nodes.some(node => node.code === 'P1.SCAFFOLD'),
  'legacy workflows without a blueprint must retain their previous graph shape');


const modelOutput = {narrative: '每个设计模块独立实现', slices: slices.map(s => ({
  moduleId: s.moduleId, title: s.title, layer: s.layer, fileScope: [...s.fileScope],
  requirementRefs: [...s.requirementRefs], rationale: s.rationale,
}))};
const parsed = validateStrictPmOutput(modelOutput, goal, 2);
assert.equal(parsed.length, 3);
assert.throws(() => validateStrictPmOutput({
  narrative: '错误跨模块分配',
  slices: modelOutput.slices.map((s, i) => i === 0 ? {...s, fileScope: [...s.fileScope, 'js/timer.js']} : s),
}, goal, 2), /fileScope/);
assert.throws(() => validateStrictPmOutput({
  narrative: '缺少模块',
  slices: modelOutput.slices.slice(0, 2),
}, goal, 2), /模块恰好一个切片/);

console.log('[PASS] P7 blueprint: module IDs preserved, exact file ownership enforced, concurrency cap does not merge design modules.');
