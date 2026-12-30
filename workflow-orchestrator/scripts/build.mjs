import {resolve} from 'node:path';
import {build as esbuild} from 'esbuild';
import {build as viteBuild} from 'vite';

const root = resolve(import.meta.dirname, '..');

await esbuild({
  entryPoints: [resolve(root, 'src/electron/main.ts')],
  outfile: resolve(root, 'dist/electron/main.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  sourcemap: true,
  define: {'import.meta.dirname': '__dirname'},
  external: ['electron', 'node:sqlite'],
});

await esbuild({
  entryPoints: [resolve(root, 'src/electron/preload.ts')],
  outfile: resolve(root, 'dist/electron/preload.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  sourcemap: true,
  external: ['electron'],
});

await esbuild({
  entryPoints: [resolve(root, 'src/server/runtime.ts')],
  outfile: resolve(root, 'dist/server/runtime.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  sourcemap: true,
  define: {'import.meta.dirname': '__dirname'},
  // esbuild 由产物管理器在运行时动态加载（生成可运行预览页），不打进服务端包。
  external: ['node:sqlite', 'esbuild'],
});

// 命令行入口：bpq（编排器 CLI，打包为单文件 CJS，package.json bin 指向 dist/cli/bpq.cjs）。
await esbuild({
  entryPoints: [resolve(root, 'src/cli/bpq.ts')],
  outfile: resolve(root, 'dist/cli/bpq.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  sourcemap: true,
  define: {'import.meta.dirname': '__dirname'},
  // 入口 src/cli/bpq.ts 自带 shebang，esbuild 会保留为输出第一行，无需再配 banner。
});

if (!process.argv.includes('--main-only')) {
  await viteBuild({
    configFile: resolve(root, 'renderer/vite.config.ts'),
  });
}
