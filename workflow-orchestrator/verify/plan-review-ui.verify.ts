import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// 使用 renderer 的 JSX 配置真实渲染「方案反馈」视图，验证老师要求的能力确实出现在页面上。
execFileSync(process.execPath, [
  fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url)),
  '--tsconfig', fileURLToPath(new URL('../tsconfig.renderer.json', import.meta.url)),
  fileURLToPath(new URL('./plan-review-ui.fixture.tsx', import.meta.url)),
], {stdio: 'inherit'});
