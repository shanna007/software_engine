import {spawn} from 'node:child_process';
import {mkdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {chromium} from 'playwright';

const root = resolve(import.meta.dirname, '..');
const port = Number(process.env['P7_BROWSER_PORT'] ?? '4198');
const dataDir = join(tmpdir(), `p7-browser-${process.pid}-${Date.now()}`);
const evidenceDir = resolve(root, '..', 'work', 'p7-browser-evidence');
mkdirSync(evidenceDir, {recursive: true});
const env = {...process.env, ORCH_PORT: String(port), ORCH_DATA_DIR: dataDir};
const server = spawn(process.execPath, ['scripts/serve-web.mjs'], {
  cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOutput = '';
server.stdout.setEncoding('utf8').on('data', chunk => { serverOutput += chunk; });
server.stderr.setEncoding('utf8').on('data', chunk => { serverOutput += chunk; });
let browser;
const failures = [];
const wait = ms => new Promise(resolveWait => setTimeout(resolveWait, ms));

try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Web runtime exited early:\n${serverOutput}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) { ready = true; break; }
    } catch { /* server is still starting */ }
    await wait(500);
  }
  if (!ready) throw new Error(`Web runtime did not become healthy:\n${serverOutput}`);
  const readyUrl = serverOutput.split('\\n').find(line => line.startsWith(`http://127.0.0.1:${port}/`));
  if (!readyUrl) throw new Error(`Runtime did not publish its authenticated browser URL:\\n${serverOutput}`);
  const url = readyUrl.trim();
  browser = await chromium.launch({headless: true, args: ['--no-sandbox']});
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const consoleErrors = [];
  page.on('pageerror', error => consoleErrors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  await page.goto(url, {waitUntil: 'domcontentloaded'});
  await page.locator('.app-shell').waitFor({state: 'visible', timeout: 20000});
  await page.locator('.main-body').waitFor({state: 'visible'});
  await page.screenshot({path: join(evidenceDir, 'desktop.png'), fullPage: true});
  const desktop = await page.evaluate(() => ({
    title: document.title,
    viewport: {width: innerWidth, height: innerHeight},
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
    rootHeight: document.querySelector('#root')?.getBoundingClientRect().height ?? 0,
    appText: document.querySelector('#root')?.innerText?.slice(0, 1000) ?? '',
  }));
  if (desktop.rootHeight <= 0) failures.push('Desktop: React root has no rendered height.');
  if (desktop.documentWidth > desktop.viewport.width) {
    failures.push(`Desktop: horizontal overflow ${desktop.documentWidth}px > ${desktop.viewport.width}px.`);
  }

  for (const label of ['需求工程', '实时编排控制台', '基础设施与模型池']) {
    const button = page.getByRole('button', {name: new RegExp(label)});
    await button.first().click();
    await page.locator('.main-body').waitFor({state: 'visible'});
  }
  await page.keyboard.press('Control+k');
  await page.locator('.modal-card input').waitFor({state: 'visible'});
  await page.keyboard.press('Escape');

  await page.setViewportSize({width: 390, height: 844});
  await page.goto(url, {waitUntil: 'domcontentloaded'});
  await page.locator('.app-shell').waitFor({state: 'visible', timeout: 20000});
  await page.screenshot({path: join(evidenceDir, 'mobile-390.png'), fullPage: true});
  const mobile = await page.evaluate(() => ({
    viewport: {width: innerWidth, height: innerHeight},
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
    rootHeight: document.querySelector('#root')?.getBoundingClientRect().height ?? 0,
  }));
  if (mobile.rootHeight <= 0) failures.push('Mobile: React root has no rendered height.');
  if (mobile.documentWidth > mobile.viewport.width) {
    failures.push(`Mobile: horizontal overflow ${mobile.documentWidth}px > ${mobile.viewport.width}px.`);
  }
  if (consoleErrors.length) failures.push(`Browser console errors:\n${consoleErrors.join('\n')}`);

  const report = {
    status: failures.length ? 'failed' : 'passed',
    browser: 'Chromium (Playwright)',
    url,
    viewports: {desktop, mobile},
    navigationChecks: ['需求工程', '实时编排控制台', '基础设施与模型池', 'Ctrl+K command palette'],
    consoleErrors,
    screenshots: ['work/p7-browser-evidence/desktop.png', 'work/p7-browser-evidence/mobile-390.png'],
    failures,
    generatedAt: new Date().toISOString(),
  };
  const {writeFileSync} = await import('node:fs');
  writeFileSync(join(evidenceDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  if (failures.length) process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (server.exitCode === null) {
    server.kill('SIGTERM');
    await Promise.race([
      new Promise(resolveExit => server.once('exit', resolveExit)),
      wait(5000),
    ]);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
  rmSync(dataDir, {recursive: true, force: true});
}
