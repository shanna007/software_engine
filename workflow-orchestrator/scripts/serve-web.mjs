import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import process from 'node:process';

const root = resolve(import.meta.dirname, '..');
const runtimeEntry = resolve(root, 'dist/server/runtime.cjs');

if (!existsSync(runtimeEntry)) {
  console.error('dist/server/runtime.cjs missing. Run `npm run build` first.');
  process.exit(1);
}

const require = createRequire(import.meta.url);
const {createOrchestratorRuntime} = require(runtimeEntry);

const rendererDir = resolve(root, 'dist/renderer');
// 4190 在 Chromium/Edge 的禁用端口列表里，浏览器 fetch 会报 Failed to fetch；默认用 4191。
const port = Number(process.env['ORCH_PORT'] ?? '4191');
const dataDir =
  process.env['ORCH_DATA_DIR'] ?? resolve(root, '.orchestrator');

function resolveSessionToken() {
  const configured = process.env['ORCH_TOKEN']?.trim();
  if (configured) return configured;
  const tokenFile = resolve(dataDir, 'web-access-token');
  try {
    if (existsSync(tokenFile)) {
      const saved = readFileSync(tokenFile, 'utf8').trim();
      if (saved) return saved;
    }
  } catch {
    // 无法读取时生成新 token，仅影响本次访问链接。
  }
  const generated = randomUUID().replace(/-/g, '');
  try {
    mkdirSync(dataDir, {recursive: true});
    writeFileSync(tokenFile, `${generated}\n`, {encoding: 'utf8', mode: 0o600});
  } catch {
    // 文件不可写不阻断本地工作台启动。
  }
  return generated;
}

// 固定访问 token，避免每次重启工作台都让已打开的编排器链接失效。
process.env['ORCH_TOKEN'] = resolveSessionToken();

const runtime = await createOrchestratorRuntime({
  dataDir,
  port: Number.isFinite(port) ? port : 4191,
  staticDir: existsSync(rendererDir) ? rendererDir : null,
  seedSample: true,
});

const url = `${runtime.baseUrl}/?apiBaseUrl=${encodeURIComponent(runtime.baseUrl)}&token=${encodeURIComponent(runtime.sessionToken)}`;
console.log(`Workflow Orchestrator Web Workbench ready:\n${url}`);

if (process.env['ORCH_SMOKE_EXIT'] === '1') {
  const res = await fetch(`${runtime.baseUrl}/api/health`);
  console.log(`Smoke /api/health HTTP ${res.status}`);
  await runtime.stop();
  process.exit(res.ok ? 0 : 1);
}

if (process.argv.includes('--open')) {
  try {
    if (process.platform === 'win32') {
      // 用 PowerShell Start-Process 打开默认浏览器：避免 cmd start 在 URL 含 &/% 时
      // 把命令拆坏（曾弹出“Windows 找不到 '\\' 文件”且无法自动打开页面）。
      spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `Start-Process '${url.replace(/'/g, "''")}'`],
        {detached: true, stdio: 'ignore', windowsHide: true},
      ).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], {detached: true, stdio: 'ignore'}).unref();
    } else {
      spawn('xdg-open', [url], {detached: true, stdio: 'ignore'}).unref();
    }
  } catch {
    // Non-fatal if browser open is unsupported in headless environments
  }
}

const shutdown = async () => {
  await runtime.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
