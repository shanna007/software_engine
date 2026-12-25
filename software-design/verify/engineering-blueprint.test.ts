import assert from 'node:assert/strict';
import test from 'node:test';
import {engineeringBlueprintSchema} from '../src/design-schema.ts';

const staticBlueprint = {
  productType: 'static_web', complexity: 'simple', rationale: '单页计时器，无远程服务和持久化',
  architecture: {frontendFramework: 'vanilla_html_css_js', backendFramework: 'none', database: 'none',
    buildTool: 'none', packageManager: 'none', runtime: 'browser', startCommand: '', buildCommand: '', testCommand: ''},
  files: [{path: 'index.html', purpose: '页面入口', required: true, ownerModuleId: 'ui', action: 'create'}],
  designSystem: {visualDirection: '温暖、简洁', colorTokens: ['--color-primary: #e76f51'],
    typography: ['标题 28px', '正文 16px'], spacing: ['8px', '16px', '24px'], layout: '居中单列布局',
    components: ['计时器', '开始/暂停按钮'], interactionStates: ['idle', 'running', 'paused'],
    responsiveRules: ['窄屏单列'], accessibility: ['按钮有可访问名称']},
  rules: {must: ['保持单文件静态部署'], mustNot: ['不得引入构建工具']},
};

test('engineering blueprint accepts minimal static web without package manager or build tool', () => {
  const parsed = engineeringBlueprintSchema.parse(staticBlueprint);
  assert.equal(parsed.productType, 'static_web');
  assert.equal(parsed.architecture.packageManager, 'none');
  assert.equal(parsed.architecture.buildTool, 'none');
});

test('engineering blueprint rejects unknown product archetypes', () => {
  assert.throws(() => engineeringBlueprintSchema.parse({...staticBlueprint, productType: 'universal_web'}));
});

test('new blueprints require structured interface and naming fields in the generation schema', () => {
  const complete = {...staticBlueprint,
    interfaces: [{id:'timer-start', name:'startTimer', providerModuleId:'timer', consumerModuleIds:['ui'],
      kind:'function', sourceFile:'js/timer.js', input:'durationSeconds: number',
      result:'TimerHandle', failure:'throws RangeError for invalid duration', sideEffects:'starts one interval'}],
    namingConventions: {fileNaming:'kebab-case', functionNaming:'camelCase', typeNaming:'PascalCase',
      componentNaming:'PascalCase', cssClassNaming:'kebab-case', cssTokenNaming:'--kebab-case',
      apiPathNaming:'/api + kebab-case', jsonFieldNaming:'camelCase'}};
  const parsed = engineeringBlueprintSchema.parse(complete);
  assert.equal(parsed.interfaces?.[0]?.name, 'startTimer');
  assert.equal(parsed.namingConventions?.functionNaming, 'camelCase');
  assert.ok((engineeringBlueprintSchema.json as {required:string[]}).required.includes('interfaces'));
  assert.ok((engineeringBlueprintSchema.json as {required:string[]}).required.includes('namingConventions'));
});

test('legacy frozen blueprints without interface extensions remain readable', () => {
  const parsed = engineeringBlueprintSchema.parse(staticBlueprint);
  assert.equal(parsed.interfaces, undefined);
  assert.equal(parsed.namingConventions, undefined);
});
