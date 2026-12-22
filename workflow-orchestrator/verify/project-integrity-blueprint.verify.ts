import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {GoalSpec} from '../src/shared/types.ts';
import {inspectProjectStructure} from '../src/engines/project-integrity.ts';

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
} finally {
  rmSync(root, {recursive: true, force: true});
}
