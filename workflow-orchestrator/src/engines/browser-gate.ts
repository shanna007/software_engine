/**
 * Independent browser gate for generated web UIs.
 *
 * Model-written tests can exercise HTTP endpoints and still miss that a page
 * does not actually render in a browser. This gate starts the product's
 * canonical web entry on a free loopback port and drives a real Edge/Chrome
 * headless browser through the basic browser journey: render the required
 * pages, log in through the visible form, add a product to the cart and place
 * an order. The evidence comes from the browser DOM, not from model-authored
 * tests.
 */

import {spawn, type ChildProcess} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {get as httpGet} from 'node:http';
import {createServer as createNetServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {WebContract} from '../shared/types.ts';

const WEB_ENTRY = 'src/web/server.mjs';
const BROWSER_TIMEOUT_MS = 20_000;
const CDP_COMMAND_TIMEOUT_MS = 10_000;
const LOGIN_NAME = '浏览器验收同学';

const DEFAULT_PAGES: readonly {
  readonly path: string;
  readonly markers: readonly RegExp[];
}[] = [
  {path: '/', markers: [/校园二手|商品|首页/]},
  {path: '/products', markers: [/商品/]},
  {path: '/cart', markers: [/购物车|登录/]},
  {path: '/orders', markers: [/订单|登录/]},
  {path: '/profile', markers: [/个人中心/]},
];

export interface BrowserGateResult {
  readonly passed: boolean;
  readonly summary: string;
  readonly output: string;
  readonly findings: readonly string[];
}

export interface BrowserGateOptions {
  /**
   * 当规格要求真实 SQLite 持久化时启用：设置 DB_PATH、检查数据库文件、
   * 重启服务验证会话与订单，并禁止仅依赖浏览器本地存储/内存状态。
   */
  readonly requirePersistentSqlite?: boolean;
  /**
   * 规格驱动的通用 Web 契约（`## Web 契约`）。未提供时回退到原有校园二手默认契约，
   * 保证既有门禁与回归用例不改变行为。
   */
  readonly contract?: WebContract;
}

interface WebSocketEvent {
  readonly data?: unknown;
}
interface WebSocketLike {
  addEventListener(
    type: string,
    listener: (event: WebSocketEvent) => void,
    options?: {once?: boolean},
  ): void;
  send(data: string): void;
  close(): void;
}
type WebSocketConstructor = new (url: string) => WebSocketLike;

interface DebugTarget {
  readonly type?: string;
  readonly url?: string;
  readonly webSocketDebuggerUrl?: string;
}
interface CdpResponse {
  readonly id?: number;
  readonly result?: unknown;
  readonly error?: {readonly message?: string};
}
interface PageSnapshot {
  readonly href?: string;
  readonly title?: string;
  readonly text?: string;
}
interface LoginFormState {
  readonly found?: boolean;
  readonly submit?: boolean;
}
interface SqliteSummary {
  readonly ok: boolean;
  readonly tables: number;
  readonly rows: number;
  readonly error?: string;
}

const LEGACY_AUTH_GUARDED_PAGES = ['/cart', '/orders'];
const LEGACY_LOGIN_FIELDS = ['studentId', 'name'];
const LEGACY_LOGGED_IN_PATTERN = '退出登录|注销|退出';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * 页面脚本里用到的字段选择器/标签正则统一从契约生成；禁止把规格文本直接拼进
 * JS 字符串字面量，防止引号/换行破坏脚本。
 */
function buildLoginFormFinder(fields: readonly string[]): string {
  const selectors = fields.map(field => `input[name=${JSON.stringify(field)}]`);
  return `
  const loginSelectors = ${JSON.stringify(selectors)};
  const loginForm = Array.from(document.querySelectorAll('form')).find((item) =>
    loginSelectors.every((selector) => item.querySelector(selector)));`;
}

function loginFormInfoExpression(fields: readonly string[]): string {
  return `(() => {${buildLoginFormFinder(fields)}
  if (!loginForm) return {found: false, submit: false};
  return {found: true, submit: Boolean(loginForm.querySelector('button[type="submit"], input[type="submit"], button'))};
})()`;
}

function loginFormLookupExpression(fields: readonly string[]): string {
  return `(() => {${buildLoginFormFinder(fields)}
  return Boolean(loginForm);
})()`;
}

function loginSubmitExpression(fields: readonly string[], values: readonly string[]): string {
  return `(() => {${buildLoginFormFinder(fields)}
  if (!loginForm) return 'missing-form';
  const names = ${JSON.stringify(fields)};
  const values = ${JSON.stringify(values)};
  for (let index = 0; index < names.length; index += 1) {
    const input = loginForm.querySelector('input[name=' + JSON.stringify(names[index]) + ']');
    if (!input) return 'missing-field';
    const value = values[index] ?? values[values.length - 1] ?? '';
    const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
    if (descriptor && descriptor.set) descriptor.set.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.dispatchEvent(new Event('change', {bubbles: true}));
  }
  const submit = loginForm.querySelector('button[type="submit"], input[type="submit"], button');
  if (submit) submit.click();
  else if (typeof loginForm.requestSubmit === 'function') loginForm.requestSubmit();
  else loginForm.submit();
  return 'submitted';
})()`;
}

function searchFormExpression(field: string): string {
  return `
(() => {
  const field = ${JSON.stringify(field)};
  const form = Array.from(document.querySelectorAll('form')).find((item) => {
    return Boolean(item.querySelector('input[name="' + field + '"]'));
  });
  if (!form) return {found: false};
  const input = form.querySelector('input[name="' + field + '"]');
  const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
  if (descriptor && descriptor.set) descriptor.set.call(input, 'zzzz-no-such-product-zx9');
  else input.value = 'zzzz-no-such-product-zx9';
  input.dispatchEvent(new Event('input', {bubbles: true}));
  input.dispatchEvent(new Event('change', {bubbles: true}));
  const submit = form.querySelector('button[type="submit"], input[type="submit"], button');
  if (submit) submit.click();
  else if (typeof form.requestSubmit === 'function') form.requestSubmit();
  else form.submit();
  return {found: true};
})()
`;
}

function addControlCountExpression(labelPattern: string, actionPattern: string): string {
  return `
(() => {
  const labelRe = new RegExp(${JSON.stringify(labelPattern)}, 'i');
  const actionRe = new RegExp(${JSON.stringify(actionPattern)}, 'i');
  const controls = new Set();
  for (const form of document.querySelectorAll('form')) {
    if (actionRe.test(form.getAttribute('action') || '') ||
        Array.from(form.querySelectorAll('button, a')).some((element) => labelRe.test(element.textContent || ''))) {
      controls.add(form);
    }
  }
  for (const element of document.querySelectorAll('button, a')) {
    if (labelRe.test(element.textContent || '')) controls.add(element.closest('form') || element);
  }
  return controls.size;
})()
`;
}

function addToCartExpression(labelPattern: string, actionPattern: string, detailHrefPattern: string): string {
  return `
(() => {
  const labelRe = new RegExp(${JSON.stringify(labelPattern)}, 'i');
  const actionRe = new RegExp(${JSON.stringify(actionPattern)}, 'i');
  const forms = Array.from(document.querySelectorAll('form'));
  let form = forms.find((item) => actionRe.test(item.getAttribute('action') || '') ||
    Array.from(item.querySelectorAll('button, a')).some((element) => labelRe.test(element.textContent || '')));
  let clickable = null;
  if (!form) clickable = Array.from(document.querySelectorAll('button, a')).find((element) => labelRe.test(element.textContent || ''));
  const control = form || clickable;
  if (!control) return {found: false, title: ''};
  const scope = control.closest('.card, .product-card, .product, li, article') || control.parentElement;
  let title = '';
  if (scope) {
    const link = scope.querySelector('a[href*=' + JSON.stringify(${JSON.stringify(detailHrefPattern)}) + ']');
    const heading = scope.querySelector('h1, h2, h3, h4, h5, h6');
    title = ((link && link.textContent) || (heading && heading.textContent) || '').trim();
  }
  if (form) {
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.submit();
  } else {
    clickable.click();
  }
  return {found: true, title};
})()
`;
}

function placeOrderExpression(labelPattern: string): string {
  return `
(() => {
  const labelRe = new RegExp(${JSON.stringify(labelPattern)}, 'i');
  const forms = Array.from(document.querySelectorAll('form'));
  let form = forms.find((item) => /order|checkout|place/i.test(item.getAttribute('action') || '') ||
    Array.from(item.querySelectorAll('button, a')).some((element) => labelRe.test(element.textContent || '')));
  let clickable = null;
  if (!form) clickable = Array.from(document.querySelectorAll('button, a')).find((element) => labelRe.test(element.textContent || ''));
  const control = form || clickable;
  if (!control) return 'missing-control';
  if (form) {
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.submit();
  } else {
    clickable.click();
  }
  return 'submitted';
})()
`;
}

const PRODUCT_IMAGE_COUNT_EXPRESSION = `
(() => Array.from(document.querySelectorAll('img[src]')).filter((img) =>
  Boolean(img.getAttribute('src')) && (!img.complete || img.naturalWidth > 0)).length)()
`;

export function findBrowserExecutable(): string | null {
  const configured = process.env['ORCH_BROWSER_PATH']?.trim();
  const candidates = [
    configured,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/microsoft-edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  return candidates.find(candidate => candidate && existsSync(candidate)) ?? null;
}

function sleep(ms: number): Promise<void> {
  return new Promise<void>(resolveWait => setTimeout(resolveWait, ms));
}

function reserveLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port =
        typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => {
        if (port > 0) resolvePort(port);
        else reject(new Error('无法分配浏览器验收端口'));
      });
    });
  });
}

function probeHttp(port: number): Promise<boolean> {
  return new Promise(resolveProbe => {
    const request = httpGet(
      {host: '127.0.0.1', port, path: '/', agent: false, timeout: 1_000},
      response => {
        response.resume();
        resolveProbe((response.statusCode ?? 500) < 500);
      },
    );
    request.on('timeout', () => {
      request.destroy();
      resolveProbe(false);
    });
    request.on('error', () => resolveProbe(false));
  });
}

function stopChild(child: ChildProcess): void {
  try {
    child.kill();
  } catch {
    // 已退出的子进程无需处理。
  }
}

async function stopChildAndWait(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  stopChild(child);
  await new Promise<void>(resolveStop => {
    const timer = setTimeout(resolveStop, 2_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolveStop();
    });
  });
}

function removeTempDirectory(profileDir: string): void {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(profileDir, {recursive: true, force: true});
      return;
    } catch {
      // Edge may still hold profile locks briefly after exit.
    }
  }
}

function inspectSqliteDatabase(dbPath: string): SqliteSummary {
  if (!existsSync(dbPath)) {
    return {ok: false, tables: 0, rows: 0, error: '数据库文件不存在'};
  }
  try {
    const header = readFileSync(dbPath).subarray(0, 16).toString('utf8');
    if (header !== 'SQLite format 3\u0000') {
      return {ok: false, tables: 0, rows: 0, error: '文件头不是 SQLite 格式'};
    }
    const database = new DatabaseSync(dbPath, {readOnly: true});
    try {
      const tableRows = database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table'",
        )
        .all() as Array<{readonly name?: unknown}>;
      let tables = 0;
      let rows = 0;
      for (const table of tableRows) {
        const name = typeof table.name === 'string' ? table.name : '';
        if (!name || name.startsWith('sqlite_')) continue;
        tables += 1;
        const escaped = name.replaceAll('"', '""');
        const count = database
          .prepare(`SELECT COUNT(*) AS c FROM "${escaped}"`)
          .get() as {readonly c?: unknown};
        rows += Number(count.c ?? 0);
      }
      return {ok: true, tables, rows};
    } finally {
      database.close();
    }
  } catch (error) {
    return {
      ok: false,
      tables: 0,
      rows: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function waitForServer(
  child: ChildProcess,
  port: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return false;
    if (await probeHttp(port)) return true;
    await sleep(150);
  }
  return false;
}

function getDebugJson<T>(port: number, path: string): Promise<T | null> {
  return new Promise(resolveJson => {
    const request = httpGet(
      {host: '127.0.0.1', port, path, agent: false, timeout: 1_000},
      response => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => (body += chunk));
        response.on('end', () => {
          try {
            resolveJson(JSON.parse(body) as T);
          } catch {
            resolveJson(null);
          }
        });
      },
    );
    request.on('timeout', () => {
      request.destroy();
      resolveJson(null);
    });
    request.on('error', () => resolveJson(null));
  });
}

async function waitForPageTarget(
  debugPort: number,
  browser: ChildProcess,
  timeoutMs: number,
): Promise<DebugTarget> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (browser.exitCode !== null) {
      throw new Error(`浏览器进程已提前退出（退出码 ${browser.exitCode}）`);
    }
    const targets = await getDebugJson<DebugTarget[]>(debugPort, '/json/list');
    const page = targets?.find(
      target => target.type === 'page' && target.webSocketDebuggerUrl,
    );
    if (page) return page;
    await sleep(150);
  }
  throw new Error('浏览器调试端口未就绪');
}

async function openWebSocket(socket: WebSocketLike): Promise<void> {
  await new Promise<void>((resolveOpen, rejectOpen) => {
    const timer = setTimeout(
      () => rejectOpen(new Error('CDP WebSocket 连接超时')),
      CDP_COMMAND_TIMEOUT_MS,
    );
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        resolveOpen();
      },
      {once: true},
    );
    socket.addEventListener(
      'error',
      () => {
        clearTimeout(timer);
        rejectOpen(new Error('CDP WebSocket 连接失败'));
      },
      {once: true},
    );
  });
}

class CdpClient {
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: Error) => void;
    }
  >();

  constructor(private readonly socket: WebSocketLike) {
    socket.addEventListener('message', event => {
      const raw =
        typeof event.data === 'string'
          ? event.data
          : event.data === undefined || event.data === null
            ? ''
            : String(event.data);
      let message: CdpResponse;
      try {
        message = JSON.parse(raw) as CdpResponse;
      } catch {
        return;
      }
      if (typeof message.id !== 'number') return;
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) {
        waiter.reject(new Error(message.error.message ?? 'CDP 命令失败'));
      } else {
        waiter.resolve(message.result);
      }
    });
    socket.addEventListener('close', () =>
      this.rejectPending('CDP 连接已关闭'),
    );
    socket.addEventListener('error', () =>
      this.rejectPending('CDP 连接错误'),
    );
  }

  send<T>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error('CDP 连接已关闭'));
    return new Promise<T>((resolveSend, rejectSend) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectSend(new Error(`CDP 命令超时：${method}`));
      }, CDP_COMMAND_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: value => {
          clearTimeout(timer);
          resolveSend(value as T);
        },
        reject: error => {
          clearTimeout(timer);
          rejectSend(error);
        },
      });
      this.socket.send(JSON.stringify({id, method, params}));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const response = await this.send<{
      result?: {value?: T};
      exceptionDetails?: {text?: string};
    }>('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.exceptionDetails) {
      throw new Error(response.exceptionDetails.text ?? '浏览器脚本执行失败');
    }
    return response.result?.value as T;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending('CDP 连接已关闭');
    try {
      this.socket.close();
    } catch {
      // 忽略关闭时的连接错误。
    }
  }

  private rejectPending(message: string): void {
    this.closed = true;
    for (const waiter of this.pending.values()) {
      waiter.reject(new Error(message));
    }
    this.pending.clear();
  }
}

interface BrowserSession {
  readonly child: ChildProcess;
  readonly profileDir: string;
  readonly client: CdpClient;
}

async function launchBrowser(browserExecutable: string): Promise<BrowserSession> {
  const webSocketCtor = (
    globalThis as unknown as {WebSocket?: WebSocketConstructor}
  ).WebSocket;
  if (!webSocketCtor) {
    throw new Error('当前 Node 运行时不支持 WebSocket，无法驱动浏览器彩排');
  }
  const debugPort = await reserveLoopbackPort();
  const profileDir = mkdtempSync(join(tmpdir(), 'orch-browser-gate-'));
  const child = spawn(
    browserExecutable,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${debugPort}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    {stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true},
  );
  let stderr = '';
  child.stderr?.on('data', chunk => {
    stderr = `${stderr}${String(chunk)}`.slice(-4_000);
  });
  try {
    const target = await waitForPageTarget(debugPort, child, BROWSER_TIMEOUT_MS);
    const socket = new webSocketCtor(target.webSocketDebuggerUrl!);
    await openWebSocket(socket);
    const client = new CdpClient(socket);
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Network.enable');
    await client.send('Network.setCacheDisabled', {cacheDisabled: true});
    await client.send('Page.addScriptToEvaluateOnNewDocument', {
      source:
        'window.alert = function () {}; window.confirm = function () { return true; };',
    });
    return {child, profileDir, client};
  } catch (error) {
    await stopChildAndWait(child);
    removeTempDirectory(profileDir);
    throw new Error(
      `无法启动无头浏览器：${error instanceof Error ? error.message : String(error)}` +
        (stderr.trim() ? `；${stderr.trim().slice(-500)}` : ''),
    );
  }
}

async function waitForPageReady(client: CdpClient): Promise<void> {
  await sleep(300);
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    try {
      const ready = await client.evaluate<string>('document.readyState');
      if (ready === 'complete') {
        await sleep(150);
        return;
      }
    } catch {
      // Navigation may replace the execution context; retry.
    }
    await sleep(100);
  }
  throw new Error('页面加载超时');
}

async function navigateTo(
  client: CdpClient,
  baseUrl: string,
  pagePath: string,
): Promise<void> {
  const result = await client.send<{errorText?: string}>('Page.navigate', {
    url: `${baseUrl}${pagePath}`,
  });
  if (result.errorText) throw new Error(result.errorText);
  await waitForPageReady(client);
}

async function pageSnapshot(client: CdpClient): Promise<PageSnapshot> {
  return client.evaluate<PageSnapshot>(
    '({href: location.href, title: document.title, text: document.body ? document.body.innerText : ""})',
  );
}

function normalizeText(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

/**
 * Start the product's canonical web entry and verify its browser journey.
 * Returns null when the worktree has no canonical web entry.
 */
export async function runBrowserGate(
  worktreePath: string,
  options: BrowserGateOptions = {},
): Promise<BrowserGateResult | null> {
  const contract = options.contract;
  const webEntry = contract?.entry?.trim() || WEB_ENTRY;
  if (!existsSync(join(worktreePath, webEntry))) return null;
  const browserExecutable = findBrowserExecutable();
  if (!browserExecutable) {
    return {
      passed: false,
      summary: '独立浏览器检查失败：未找到 Edge/Chrome',
      output:
        '[browser-gate] 未找到 Edge/Chrome；请设置 ORCH_BROWSER_PATH 或安装 Edge/Chrome',
      findings: [
        `✖ ${webEntry} 独立浏览器验收无法执行：未找到 Edge/Chrome（可设置 ORCH_BROWSER_PATH）`,
      ],
    };
  }
  const requirePersistentSqlite =
    options.requirePersistentSqlite === true ||
    contract?.persistentSqlite === true;
  const loginFields =
    contract && contract.loginFields.length > 0
      ? contract.loginFields
      : LEGACY_LOGIN_FIELDS;
  const loginPage = contract?.loginPage ?? '/profile';
  const authGuardedPages = contract
    ? contract.authGuardedPages
    : LEGACY_AUTH_GUARDED_PAGES;
  const search = contract?.search ?? {path: '/products', field: 'keyword'};
  const addToCart = contract?.addToCart ?? {
    path: '/products',
    labelPattern: '加入购物车|加购',
  };
  const placeOrder = contract?.placeOrder ?? {
    path: '/cart',
    labelPattern: '立即下单|下单|结算|去结算',
  };
  const cartPath = contract?.cartPath ?? '/cart';
  const ordersPath = contract?.ordersPath ?? '/orders';
  let loggedInPattern = new RegExp(LEGACY_LOGGED_IN_PATTERN, 'u');
  if (contract?.loggedInPattern) {
    try {
      loggedInPattern = new RegExp(contract.loggedInPattern, 'u');
    } catch {
      loggedInPattern = new RegExp(LEGACY_LOGGED_IN_PATTERN, 'u');
    }
  }
  const resolvedPages: Array<{
    readonly path: string;
    readonly markers: readonly RegExp[];
    readonly authGuarded: boolean;
  }> = (contract?.pages?.length ? contract.pages : DEFAULT_PAGES).map(page => ({
    path: page.path,
    markers: page.markers.map(marker => {
      if (marker instanceof RegExp) return marker;
      try {
        return new RegExp(marker, 'u');
      } catch {
        return /(?!) /u;
      }
    }),
    authGuarded:
      'authGuarded' in page && page.authGuarded !== undefined
        ? page.authGuarded === true
        : authGuardedPages.includes(page.path),
  }));
  const cartActionPattern = escapeRegExp(cartPath.replace(/^\/+/u, '')) || 'cart';
  const detailHrefPattern = `${addToCart.path.replace(/\/+$/u, '')}/`;
  const minSeedProducts = contract?.minSeedProducts ?? 0;
  const minProductImages = contract?.minProductImages ?? 0;
  const forbiddenText = contract?.forbiddenText ?? [];
  const dbDir = requirePersistentSqlite
    ? mkdtempSync(join(tmpdir(), 'orch-browser-db-'))
    : null;
  const dbPath = dbDir ? join(dbDir, 'browser-gate.sqlite') : null;
  const port = await reserveLoopbackPort();
  let serverError = '';
  const startServer = (listenPort: number): ChildProcess => {
    const child = spawn(process.execPath, [webEntry], {
      cwd: worktreePath,
      env: {
        ...process.env,
        PORT: String(listenPort),
        HOST: '127.0.0.1',
        ...(dbPath ? {DB_PATH: dbPath} : {}),
      },
      stdio: ['ignore', 'ignore', 'ignore'],
      windowsHide: true,
    });
    child.once('error', error => {
      serverError = error.message;
    });
    return child;
  };
  let server = startServer(port);
  let browser: BrowserSession | null = null;
  try {
    const ready = await waitForServer(server, port, 15_000);
    if (!ready) {
      return {
        passed: false,
        summary: '独立浏览器检查失败：无法启动真实 Web 服务',
        output:
          `[browser-gate] 无法启动 ${webEntry}${serverError ? `：${serverError}` : ''}`,
        findings: [
          `✖ ${webEntry} 无法启动，独立浏览器验收未执行`,
        ],
      };
    }
    browser = await launchBrowser(browserExecutable);
    const client = browser.client;
    const baseUrl = `http://127.0.0.1:${port}`;
    const findings: string[] = [];
    const details: string[] = [];
    const addFinding = (message: string): void => {
      findings.push(`✖ ${webEntry} 浏览器实测失败：${message}`);
    };
    let flowLoggedIn = false;
    let flowOrdered = false;
    let dbBaseline: SqliteSummary | null = null;

    for (const page of resolvedPages) {
      await navigateTo(client, baseUrl, page.path);
      const snapshot = await pageSnapshot(client);
      const haystack = `${snapshot.title ?? ''}\n${snapshot.text ?? ''}`;
      const missingMarker = page.markers.find(marker => !marker.test(haystack));
      if (missingMarker) {
        addFinding(`${page.path} 页面未渲染预期内容`);
        details.push(`${page.path} FAIL`);
      } else {
        details.push(`${page.path} PASS`);
      }
      if (page.authGuarded) {
        if (!/登录|login/iu.test(haystack)) {
          addFinding(`${page.path} 未登录时没有引导登录`);
          details.push(`${page.path} auth-guard FAIL`);
        } else {
          details.push(`${page.path} auth-guard PASS`);
        }
      }
      for (const forbidden of forbiddenText) {
        if (forbidden && haystack.includes(forbidden)) {
          addFinding(`${page.path} 页面出现契约禁止的文案「${forbidden}」`);
          details.push(`${page.path} forbidden-text FAIL`);
        }
      }
    }

    if (requirePersistentSqlite && dbPath) {
      dbBaseline = inspectSqliteDatabase(dbPath);
      if (!dbBaseline.ok) {
        addFinding(
          `DB_PATH 指定的 SQLite 数据库在流程开始前不可用：${dbBaseline.error ?? '未知错误'}`,
        );
        details.push('sqlite-baseline FAIL');
      } else if (dbBaseline.tables < 3) {
        addFinding(
          `DB_PATH 中仅发现 ${dbBaseline.tables} 张用户表，疑似演示级单表/JSON 存储`,
        );
        details.push('sqlite-baseline FAIL');
      } else {
        details.push(
          `sqlite-baseline PASS(${dbBaseline.tables} tables/${dbBaseline.rows} rows)`,
        );
      }
    }

    await navigateTo(client, baseUrl, loginPage);
    const loginForm = await client.evaluate<LoginFormState>(
      loginFormInfoExpression(loginFields),
    );
    if (!loginForm?.found) {
      findings.push(
        `✖ ${webEntry} 浏览器实测失败：${loginPage} 缺少浏览器登录表单（需要 ${loginFields.join('、')} 输入和登录按钮）`,
      );
      details.push('login-form FAIL');
    } else if (!loginForm.submit) {
      addFinding(`${loginPage} 登录表单缺少可提交的登录按钮`);
      details.push('login-form-submit FAIL');
    } else {
      details.push('login-form PASS');
      const loginStudentId = `2026${String(Date.now()).slice(-6)}`;
      const loginValues =
        loginFields.length > 1
          ? [loginStudentId, ...loginFields.slice(1).map(() => LOGIN_NAME)]
          : [LOGIN_NAME];
      const loginResult = await client.evaluate<string>(
        loginSubmitExpression(loginFields, loginValues),
      );
      if (loginResult !== 'submitted') {
        addFinding(`${loginPage} 登录表单无法提交（${loginResult}）`);
        details.push('login FAIL');
      } else {
        await sleep(800);
        await navigateTo(client, baseUrl, loginPage);
        const profile = await pageSnapshot(client);
        const stillHasForm = await client.evaluate<boolean>(
          loginFormLookupExpression(loginFields),
        );
        const loggedIn =
          Boolean(profile.text?.includes(LOGIN_NAME)) ||
          loggedInPattern.test(profile.text ?? '');
        if (!loggedIn || stillHasForm) {
          addFinding(`${loginPage} 登录流程未建立有效浏览器会话`);
          details.push('login FAIL');
        } else {
          details.push('login PASS');
          flowLoggedIn = true;
          await navigateTo(client, baseUrl, cartPath);
          const cartBefore = normalizeText((await pageSnapshot(client)).text ?? '');
          await navigateTo(client, baseUrl, ordersPath);
          const ordersBefore = normalizeText((await pageSnapshot(client)).text ?? '');

          await navigateTo(client, baseUrl, search.path);
          if (minProductImages > 0) {
            let imageCount = 0;
            const imageDeadline = Date.now() + 3_000;
            while (Date.now() < imageDeadline) {
              imageCount = await client.evaluate<number>(
                PRODUCT_IMAGE_COUNT_EXPRESSION,
              );
              if (imageCount >= minProductImages) break;
              await sleep(150);
            }
            if (imageCount < minProductImages) {
              addFinding(
                `${search.path} 仅渲染 ${imageCount} 张商品图片，少于契约要求的 ${minProductImages} 张`,
              );
              details.push('images FAIL');
            } else {
              details.push(`images PASS(${imageCount})`);
            }
          }
          const addControlsBeforeSearch = await client.evaluate<number>(
            addControlCountExpression(addToCart.labelPattern, cartActionPattern),
          );
          if (minSeedProducts > 0 && addControlsBeforeSearch < minSeedProducts) {
            addFinding(
              `${search.path} 搜索前仅有 ${addControlsBeforeSearch} 个可加购商品，少于契约要求的 ${minSeedProducts} 件种子商品`,
            );
            details.push('seed FAIL');
          } else if (minSeedProducts > 0) {
            details.push(`seed PASS(${addControlsBeforeSearch})`);
          }
          const searchForm = await client.evaluate<{found?: boolean}>(
            searchFormExpression(search.field),
          );
          if (!searchForm?.found) {
            addFinding(`${search.path} 缺少带 name="${search.field}" 的可提交搜索表单`);
            details.push('search FAIL');
          } else if (addControlsBeforeSearch === 0) {
            addFinding(`${search.path} 搜索前没有可加购商品`);
            details.push('search FAIL');
          } else {
            let addControlsAfterSearch = -1;
            const searchDeadline = Date.now() + 3_000;
            while (Date.now() < searchDeadline) {
              addControlsAfterSearch = await client.evaluate<number>(
                addControlCountExpression(addToCart.labelPattern, cartActionPattern),
              );
              if (addControlsAfterSearch === 0) break;
              await sleep(150);
            }
            if (addControlsAfterSearch === 0) {
              details.push('search PASS');
            } else {
              addFinding(`${search.path} 关键词搜索未过滤商品列表`);
              details.push('search FAIL');
            }
          }
          await navigateTo(client, baseUrl, addToCart.path);
          const addResult = await client.evaluate<{
            found?: boolean;
            title?: string;
          }>(addToCartExpression(addToCart.labelPattern, cartActionPattern, detailHrefPattern));
          if (!addResult?.found) {
            addFinding(`${addToCart.path} 缺少可用的加购控件`);
            details.push('add-to-cart FAIL');
          } else {
            await sleep(800);
            await navigateTo(client, baseUrl, cartPath);
            const cart = await pageSnapshot(client);
            const cartAfter = normalizeText(cart.text ?? '');
            const productTitle = normalizeText(addResult.title ?? '');
            const cartEmpty = /购物车为空|暂无商品|empty/iu.test(cartAfter);
            const cartHasTitle =
              productTitle.length > 0 && cartAfter.includes(productTitle);
            let checkoutPattern: RegExp;
            try {
              checkoutPattern = new RegExp(
                `${placeOrder.labelPattern}|checkout|order`,
                'iu',
              );
            } catch {
              checkoutPattern = /下单|结算|checkout|order/iu;
            }
            const cartHasCheckout = checkoutPattern.test(cartAfter);
            if (cartAfter === cartBefore || (cartEmpty && !cartHasTitle && !cartHasCheckout)) {
              addFinding(`${cartPath} 未显示已加购商品，加购流程未生效`);
              details.push('add-to-cart FAIL');
            } else {
              details.push('add-to-cart PASS');
              const orderControl = await client.evaluate<string>(
                placeOrderExpression(placeOrder.labelPattern),
              );
              if (orderControl !== 'submitted') {
                addFinding(`${cartPath} 缺少可用的下单控件`);
                details.push('order FAIL');
              } else {
                await sleep(800);
                await navigateTo(client, baseUrl, ordersPath);
                const ordersAfter = normalizeText((await pageSnapshot(client)).text ?? '');
                const ordersEmpty = /暂无订单|没有订单|empty/iu.test(ordersAfter);
                if (ordersAfter === ordersBefore || ordersEmpty) {
                  addFinding(`${ordersPath} 未显示新订单，下单流程未生效`);
                  details.push('order FAIL');
                } else {
                  details.push('order PASS');
                  flowOrdered = true;
                }
              }
            }
          }
        }
      }
    }

    if (requirePersistentSqlite && dbPath && flowLoggedIn && flowOrdered) {
      const dbAfter = inspectSqliteDatabase(dbPath);
      if (!dbAfter.ok) {
        addFinding(
          `DB_PATH 指定的 SQLite 数据库在流程后不可读：${dbAfter.error ?? '未知错误'}`,
        );
        details.push('sqlite FAIL');
      } else if (dbAfter.tables < 3) {
        addFinding(
          `DB_PATH 中仅发现 ${dbAfter.tables} 张用户表，疑似演示级单表/JSON 存储`,
        );
        details.push('sqlite FAIL');
      } else if (dbBaseline?.ok && dbAfter.rows <= dbBaseline.rows) {
        addFinding(
          `登录/加购/下单后 SQLite 行数没有增长（${dbBaseline.rows} -> ${dbAfter.rows}），疑似只写内存或浏览器存储`,
        );
        details.push('sqlite FAIL');
      } else {
        details.push(
          `sqlite PASS(${dbAfter.tables} tables/${dbAfter.rows} rows)`,
        );
      }

      // 换一个随机端口模拟进程重启；cookie 按 host 共享，localStorage 按 origin
      // 隔离，因此如果会话或订单只存在内存/浏览器存储，这一步会失败。
      await stopChildAndWait(server);
      serverError = '';
      const restartPort = await reserveLoopbackPort();
      server = startServer(restartPort);
      const restarted = await waitForServer(server, restartPort, 15_000);
      if (!restarted) {
        addFinding('SQLite 持久化检查时服务无法重启');
        details.push('restart FAIL');
      } else {
        const restartBaseUrl = `http://127.0.0.1:${restartPort}`;
        await navigateTo(client, restartBaseUrl, loginPage);
        const profileAfterRestart = await pageSnapshot(client);
        const stillHasLoginForm = await client.evaluate<boolean>(
          loginFormLookupExpression(loginFields),
        );
        const loggedInAfterRestart =
          !stillHasLoginForm &&
          (Boolean(profileAfterRestart.text?.includes(LOGIN_NAME)) ||
            loggedInPattern.test(profileAfterRestart.text ?? ''));
        if (!loggedInAfterRestart) {
          addFinding('服务重启后浏览器会话未持久化');
          details.push('restart-session FAIL');
        } else {
          details.push('restart-session PASS');
        }
        await navigateTo(client, restartBaseUrl, ordersPath);
        const ordersAfterRestart = normalizeText(
          (await pageSnapshot(client)).text ?? '',
        );
        const orderPageLost =
          /暂无订单|没有订单|empty/iu.test(ordersAfterRestart) ||
          /请先登录|请先登录后|前往个人中心登录/u.test(ordersAfterRestart) ||
          (await client.evaluate<boolean>(loginFormLookupExpression(loginFields)));
        if (orderPageLost) {
          addFinding('服务重启后订单数据或登录态丢失');
          details.push('restart-order FAIL');
        } else {
          details.push('restart-order PASS');
        }
      }
    } else if (requirePersistentSqlite) {
      details.push('sqlite/restart SKIP(未完成登录下单流程)');
    }

    const passed = findings.length === 0;
    return {
      passed,
      summary: passed
        ? '独立浏览器检查通过：页面渲染、登录、加购与下单流程均通过'
        : '独立浏览器检查失败',
      output: [
        `[browser-gate] ${passed ? 'PASS' : 'FAIL'}: ${details.join('; ')}`,
        ...findings,
      ].join('\n'),
      findings,
    };
  } catch (error) {
    return {
      passed: false,
      summary: '独立浏览器检查失败',
      output: `[browser-gate] 浏览器流程异常：${error instanceof Error ? error.message : String(error)}`,
      findings: [
        `✖ ${webEntry} 独立浏览器验收异常：${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  } finally {
    browser?.client.close();
    if (browser) {
      await stopChildAndWait(browser.child);
      removeTempDirectory(browser.profileDir);
    }
    await stopChildAndWait(server);
    if (dbDir) removeTempDirectory(dbDir);
  }
}
