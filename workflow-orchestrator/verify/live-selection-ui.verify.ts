import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Render the actual React components using the renderer's JSX configuration.
execFileSync(process.execPath, [
  fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url)),
  '--tsconfig', fileURLToPath(new URL('../tsconfig.renderer.json', import.meta.url)),
  fileURLToPath(new URL('./live-selection-ui.fixture.tsx', import.meta.url)),
], {stdio: 'inherit'});
