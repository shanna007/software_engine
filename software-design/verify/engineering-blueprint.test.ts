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
