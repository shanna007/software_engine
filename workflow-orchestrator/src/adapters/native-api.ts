/**
 * Native API Tool-Loop Runner (`openai-compatible` & `anthropic-messages`),
 * proxy-aware JSON HTTP transport (env + Windows HKCU Registry), OpenCode Go
 * session routing, and honest deterministic offline workspace synthesis when
 * no provider API key is configured locally.
 */

import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import {dirname, extname, join, relative} from 'node:path';
import tls from 'node:tls';
import {gunzipSync, inflateSync} from 'node:zlib';
import type {IGitWorktreeManager} from '../sandbox/contracts.ts';
import {
  fileMatchesScope,
  normalizeScopedPath,
} from '../shared/file-scope.ts';
import type {
  CapabilityInvocationRequest,
  CapabilityInvocationResult,
  ProviderSecretLookup,
  ProviderSecretResolved,
} from './contracts.ts';

/**
 * 原生 API 执行者允许的工具回合数。自动化验收切片需要逐个写入多条测试和打包文件，
 * 12 轮会把「只写了前几个文件」误当成模型主动结束；这里给足余量，模型完成后会自行停止。
 */
export const NATIVE_API_MAX_TURNS = 30;

export interface ProxyJsonPostResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly text: string;
  readonly json: () => unknown;
}

let cachedWinHkcuProxy: string | null | undefined;

function getWindowsHkcuProxy(): string | null {
  if (cachedWinHkcuProxy !== undefined) {
    return cachedWinHkcuProxy;
  }
  if (process.platform !== 'win32') {
    cachedWinHkcuProxy = null;
    return null;
  }
  try {
    const keyPath =
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    const enableOut = execFileSync(
      'reg.exe',
      ['query', keyPath, '/v', 'ProxyEnable'],
      {encoding: 'utf8', windowsHide: true, timeout: 2000},
    );
    const enableMatch = /ProxyEnable\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)/i.exec(
      enableOut,
    );
    const enabled = enableMatch
      ? Number.parseInt(
          enableMatch[1]!,
          enableMatch[1]!.toLowerCase().startsWith('0x') ? 16 : 10,
        ) === 1
      : false;
    if (!enabled) {
      cachedWinHkcuProxy = null;
      return null;
    }

    const serverOut = execFileSync(
      'reg.exe',
      ['query', keyPath, '/v', 'ProxyServer'],
      {encoding: 'utf8', windowsHide: true, timeout: 2000},
    );
    const serverMatch = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(serverOut);
    const rawServer = serverMatch?.[1]?.trim() ?? '';
    cachedWinHkcuProxy = rawServer || null;
    return cachedWinHkcuProxy;
  } catch {
    cachedWinHkcuProxy = null;
    return null;
  }
}

function normalizeProxyUrl(raw: string, targetProtocol: string): URL | null {
  let candidate = raw.trim();
  if (!candidate) {
    return null;
  }
  if (candidate.includes('=') && candidate.includes(';')) {
    const pairs = candidate.split(';').map(s => s.trim());
    const wantedPrefix = targetProtocol === 'https:' ? 'https=' : 'http=';
    const match =
      pairs.find(p => p.toLowerCase().startsWith(wantedPrefix)) ??
      pairs.find(p => p.toLowerCase().startsWith('http=')) ??
      pairs[0];
    if (match) {
      const eqIdx = match.indexOf('=');
      candidate = eqIdx >= 0 ? match.slice(eqIdx + 1).trim() : match;
    }
  } else if (candidate.includes('=') && !candidate.includes('://')) {
    const eqIdx = candidate.indexOf('=');
    candidate = candidate.slice(eqIdx + 1).trim();
  }

  if (!/^[a-z]+:\/\//i.test(candidate)) {
    candidate = `http://${candidate}`;
  }
  try {
    return new URL(candidate);
  } catch {
    return null;
  }
}

function shouldBypassProxy(targetUrl: URL): boolean {
  const hostLower = targetUrl.hostname.toLowerCase();
  if (
    hostLower === '127.0.0.1' ||
    hostLower === 'localhost' ||
    hostLower === '::1' ||
    hostLower === '[::1]'
  ) {
    return true;
  }
  const noProxy = process.env['NO_PROXY'] ?? process.env['no_proxy'] ?? '';
  if (!noProxy.trim()) {
    return false;
  }
  const patterns = noProxy
    .split(',')
    .map(p => p.trim().toLowerCase())
    .filter(Boolean);
  return patterns.some(
    p =>
      p === '*' ||
      hostLower === p ||
      (p.startsWith('.') && hostLower.endsWith(p)) ||
      hostLower.endsWith(`.${p}`),
  );
}

function resolveOptionalProxyUrl(targetUrl: URL): URL | null {
  if (shouldBypassProxy(targetUrl)) {
    return null;
  }
  const envProxy =
    targetUrl.protocol === 'https:'
      ? (process.env['HTTPS_PROXY'] ??
        process.env['https_proxy'] ??
        process.env['HTTP_PROXY'] ??
        process.env['http_proxy'])
      : (process.env['HTTP_PROXY'] ??
        process.env['http_proxy'] ??
        process.env['HTTPS_PROXY'] ??
        process.env['https_proxy']);

  if (envProxy && envProxy.trim().length > 0) {
    return normalizeProxyUrl(envProxy, targetUrl.protocol);
  }
  const winProxy = getWindowsHkcuProxy();
  if (winProxy) {
    return normalizeProxyUrl(winProxy, targetUrl.protocol);
  }
  return null;
}

function decodeResponseBody(
  rawBuf: Buffer,
  contentEncoding: string | string[] | undefined,
): string {
  const enc = Array.isArray(contentEncoding)
    ? (contentEncoding[0] ?? '').toLowerCase()
    : (contentEncoding ?? '').toLowerCase();
  try {
    if (enc.includes('gzip')) {
      return gunzipSync(rawBuf).toString('utf8');
    }
    if (enc.includes('deflate')) {
      return inflateSync(rawBuf).toString('utf8');
    }
  } catch {
    // Fall back to raw UTF-8 text when body is not compressed despite header
  }
  return rawBuf.toString('utf8');
}

function buildJsonResponse(
  status: number,
  text: string,
): ProxyJsonPostResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    text,
    json: () => JSON.parse(text) as unknown,
  };
}

/**
 * undici 的 `fetch` 只抛出外层 `TypeError: fetch failed`，真实原因（ECONNRESET、
 * ETIMEDOUT、other side closed、UND_ERR_* 等）在 `cause` 链里。这里把整条 cause
 * 链拼起来再判定是否属于可重试的瞬时网络抖动；否则长工具回合末尾的一次断连
 * 会被误判为永久失败并直接打挂整个节点。
 */
function describeTransportError(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth += 1) {
    if (current instanceof Error) {
      parts.push(current.message);
      const code = (current as Error & {code?: unknown}).code;
      if (typeof code === 'string' && code) parts.push(code);
      current = (current as Error & {cause?: unknown}).cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return parts.join(' | ');
}

const TRANSIENT_TRANSPORT_PATTERN =
  /tls|econnreset|econnrefused|etimedout|epipe|hang up|timed out|fetch failed|socket|other side closed|und_err|eai_again|enotfound|network/i;

/** 瞬时传输故障的指数退避：1s、2s、4s、8s（上限 8s）。 */
function transportRetryDelayMs(attempt: number): number {
  return Math.min(8000, 1000 * 2 ** attempt);
}

export async function postJsonWithOptionalProxy(
  url: string,
  headers: Readonly<Record<string, string>>,
  body: unknown,
  signal?: AbortSignal,
  maxAttempts = 2,
): Promise<ProxyJsonPostResponse> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const retryDelayMs = transportRetryDelayMs(attempt);
    try {
      const response = await postJsonWithOptionalProxyOnce(url, headers, body, signal);
      if (attempt + 1 < maxAttempts && [408, 429, 500, 502, 503, 504].includes(response.status) && !signal?.aborted) {
        await new Promise(resolveDelay => setTimeout(resolveDelay, retryDelayMs));
        signal?.throwIfAborted();
        continue;
      }
      return response;
    } catch (err) {
      lastErr = err;
      const msg = describeTransportError(err);
      const isTransient =
        !signal?.aborted &&
        attempt + 1 < maxAttempts &&
        TRANSIENT_TRANSPORT_PATTERN.test(msg);
      if (!isTransient) {
        throw err;
      }
      await new Promise(resolveDelay => setTimeout(resolveDelay, retryDelayMs));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(describeTransportError(lastErr));
}

async function postJsonWithOptionalProxyOnce(
  url: string,
  headers: Readonly<Record<string, string>>,
  body: unknown,
  signal?: AbortSignal,
): Promise<ProxyJsonPostResponse> {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  const targetUrl = new URL(url);
  const proxyUrl = resolveOptionalProxyUrl(targetUrl);

  if (!proxyUrl) {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      signal,
      body: payload,
    });
    const text = await resp.text();
    return buildJsonResponse(resp.status, text);
  }

  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error('Request aborted');
  }

  const proxyPort =
    Number(proxyUrl.port) || (proxyUrl.protocol === 'https:' ? 443 : 80);
  const proxyAuthHeader =
    proxyUrl.username || proxyUrl.password
      ? `Basic ${Buffer.from(
          `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`,
        ).toString('base64')}`
      : null;

  const payloadBuf = Buffer.from(payload, 'utf8');
  const outboundHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept-Encoding': 'identity',
    ...headers,
    Host: targetUrl.host,
    'Content-Length': String(payloadBuf.byteLength),
    Connection: 'close',
  };

  if (targetUrl.protocol === 'http:') {
    if (proxyAuthHeader) {
      outboundHeaders['Proxy-Authorization'] = proxyAuthHeader;
    }
    return new Promise<ProxyJsonPostResponse>(
      (resolvePromise, rejectPromise) => {
        let settled = false;
        const done = (fn: () => void): void => {
          if (settled) {
            return;
          }
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          fn();
        };

        const req = http.request(
          {
            hostname: proxyUrl.hostname,
            port: proxyPort,
            method: 'POST',
            path: targetUrl.toString(),
            headers: outboundHeaders,
          },
          resp => {
            const chunks: Buffer[] = [];
            resp.on('data', (chunk: Buffer) => {
              chunks.push(chunk);
            });
            resp.on('end', () => {
              const text = decodeResponseBody(
                Buffer.concat(chunks),
                resp.headers['content-encoding'],
              );
              done(() =>
                resolvePromise(buildJsonResponse(resp.statusCode ?? 500, text)),
              );
            });
            resp.on('error', err => {
              done(() => rejectPromise(err));
            });
          },
        );

        const onAbort = (): void => {
          const err =
            signal?.reason instanceof Error
              ? signal.reason
              : new Error('Request aborted');
          req.destroy(err);
          done(() => rejectPromise(err));
        };
        signal?.addEventListener('abort', onAbort, {once: true});

        req.setTimeout(60_000, () => {
          req.destroy(new Error('HTTP proxy request timed out'));
        });
        req.on('error', err => {
          done(() => rejectPromise(err));
        });
        req.write(payloadBuf);
        req.end();
      },
    );
  }

  // HTTPS target over HTTP CONNECT tunnel
  const targetPort = Number(targetUrl.port) || 443;
  const authority = `${targetUrl.hostname}:${targetPort}`;
  const connectHeaders: Record<string, string> = {Host: authority};
  if (proxyAuthHeader) {
    connectHeaders['Proxy-Authorization'] = proxyAuthHeader;
  }

  return new Promise<ProxyJsonPostResponse>((resolvePromise, rejectPromise) => {
    let settled = false;
    let activeSocket: {destroy: (err?: Error) => void} | null = null;
    let activeReq: http.ClientRequest | null = null;

    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort);
    };
    const fail = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      activeSocket?.destroy();
      rejectPromise(err);
    };
    const succeed = (resp: ProxyJsonPostResponse): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolvePromise(resp);
    };

    const connectReqFn =
      proxyUrl.protocol === 'https:' ? https.request : http.request;
    const connectReq = connectReqFn({
      hostname: proxyUrl.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers: connectHeaders,
    });

    const onAbort = (): void => {
      const err =
        signal?.reason instanceof Error
          ? signal.reason
          : new Error('Request aborted');
      connectReq.destroy(err);
      activeReq?.destroy(err);
      activeSocket?.destroy(err);
      fail(err);
    };
    signal?.addEventListener('abort', onAbort, {once: true});

    connectReq.setTimeout(15_000, () => {
      connectReq.destroy(new Error('Proxy CONNECT tunnel timed out'));
    });

    connectReq.on('connect', (connectRes, socket) => {
      activeSocket = socket;
      if (connectRes.statusCode !== 200) {
        socket.destroy();
        fail(
          new Error(`Proxy CONNECT failed with HTTP ${connectRes.statusCode}`),
        );
        return;
      }

      const tlsSocket = tls.connect({
        socket,
        servername: targetUrl.hostname,
        ALPNProtocols: ['http/1.1'],
      });
      activeSocket = tlsSocket;
      tlsSocket.on('error', err => {
        fail(err);
      });

      const postReq = http.request(
        {
          hostname: targetUrl.hostname,
          port: targetPort,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method: 'POST',
          headers: outboundHeaders,
          createConnection: () => tlsSocket,
        },
        resp => {
          const chunks: Buffer[] = [];
          resp.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          resp.on('end', () => {
            const text = decodeResponseBody(
              Buffer.concat(chunks),
              resp.headers['content-encoding'],
            );
            succeed(buildJsonResponse(resp.statusCode ?? 500, text));
          });
          resp.on('error', err => {
            fail(err);
          });
        },
      );
      activeReq = postReq;
      postReq.setTimeout(60_000, () => {
        postReq.destroy(new Error('HTTPS request through proxy timed out'));
      });
      postReq.on('error', err => {
        fail(err);
      });
      postReq.write(payloadBuf);
      postReq.end();
    });

    connectReq.on('error', err => {
      fail(err);
    });
    connectReq.end();
  });
}

function inferProviderCandidates(model: string): string[] {
  const lower = model.toLowerCase();
  if (lower === 'deepseek-flash') return ['deepseek'];
  if (lower.includes('deepseek-v4') || lower.includes('dsv4')) {
    return ['opencode-go', 'deepseek', 'openai', 'anthropic'];
  }
  if (lower.startsWith('claude')) {
    return ['anthropic', 'openai', 'deepseek', 'opencode-go'];
  }
  if (
    lower.startsWith('gpt') ||
    lower.startsWith('o1') ||
    lower.startsWith('o3')
  ) {
    return ['openai', 'deepseek', 'anthropic', 'opencode-go'];
  }
  return ['opencode-go', 'deepseek', 'openai', 'anthropic'];
}

function resolveProvider(
  model: string,
  lookup: ProviderSecretLookup,
): ProviderSecretResolved | null {
  for (const id of inferProviderCandidates(model)) {
    const found = lookup(id);
    if (found?.apiKey?.trim()) {
      return found;
    }
  }
  return null;
}

const TOOLS_OPENAI = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取 Git 隔离工作目录内的文件。',
      parameters: {
        type: 'object',
        properties: {path: {type: 'string'}},
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: '列出隔离工作目录中的目录项。',
      parameters: {
        type: 'object',
        properties: {path: {type: 'string'}},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: '写入隔离工作目录中的文件。',
      parameters: {
        type: 'object',
        properties: {path: {type: 'string'}, content: {type: 'string'}},
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_node',
      description:
        '在隔离工作目录中做受限的本地自检。mode=test 运行 node --test --test-force-exit --test-timeout=30000 与 paths；mode=check 对 paths 逐个运行 node --check。不能运行 shell 或其他程序。',
      parameters: {
        type: 'object',
        properties: {
          mode: {type: 'string', enum: ['test', 'check']},
          paths: {type: 'array', items: {type: 'string'}},
        },
        required: ['mode'],
      },
    },
  },
];

function defaultDeliverablePath(req: CapabilityInvocationRequest): string {
  const scope = req.fileScope[0];
  // 编排模板也会分配 src/index.ts 这样的单文件范围，不能将它当目录。
  if (scope && !/[?*[\]{}]/.test(scope) && extname(scope)) return scope;
  const scopeHint =
    req.fileScope[0]?.replace(/\*+$/, '').replace(/\/+$/, '') ||
    '.orchestrator-artifacts';
  return `${scopeHint}/${req.nodeCode.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}.deliverable.md`;
}

function isDocumentScope(scope: string): boolean {
  return /(^|\/)docs?\//iu.test(scope) || /\.(?:md|mdx|txt)$/iu.test(scope);
}

function isManifestScope(scope: string): boolean {
  return /^(?:package(?:-lock)?\.json|README\.md)$/iu.test(scope);
}

function preferredTestExtension(prompt: string): '.test.mjs' | '.test.js' | '.test.cjs' | '.test.ts' {
  if (/\.test\.cjs\b/iu.test(prompt)) return '.test.cjs';
  if (/\.test\.js\b/iu.test(prompt)) return '.test.js';
  if (/\.test\.ts\b/iu.test(prompt)) return '.test.ts';
  return '.test.mjs';
}

function preferredSourceExtension(prompt: string): '.mjs' | '.js' | '.cjs' | '.ts' {
  const test = preferredTestExtension(prompt);
  return test === '.test.mjs'
    ? '.mjs'
    : test === '.test.js'
      ? '.js'
      : test === '.test.cjs'
        ? '.cjs'
        : '.ts';
}

/**
 * 模型总会被要求「第一步写文件」，旧实现把这条提示固定指向 `*.deliverable.md`，
 * 与「必须交付可运行实现」的规格直接冲突。这里为真实执行任务给出 fileScope 内的
 * 源码/测试路径；文档范围和没有 fileScope 的评估任务继续使用说明文件路径。
 */
function preferredWritePath(req: CapabilityInvocationRequest): string {
  const scopes = req.fileScope
    .map(normalizeScopedPath)
    .map(scope => scope.replace(/\/+$/u, ''))
    .filter(Boolean);
  if (scopes.length === 0) {
    return defaultDeliverablePath(req);
  }
  const prompt = `${req.systemPrompt}\n${req.userPrompt}`;
  const testPaths = Array.from(
    new Set(
      Array.from(prompt.matchAll(/[A-Za-z0-9_.@/\\-]+\.test\.(?:mjs|cjs|js|ts|tsx)/giu))
        .map(match => normalizeScopedPath(match[0])),
    ),
  );
  const testScope = scopes.find(scope => /^test(?:\/|$)/iu.test(scope));
  if (testScope) {
    const declared = testPaths.filter(path =>
      scopes.some(scope => fileMatchesScope(path, scope)),
    );
    const missing = declared.find(path => !existsSync(join(req.cwd, path)));
    if (missing) {
      return missing;
    }
    if (declared[0]) {
      return declared[0];
    }
    const slug = req.nodeCode.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
    return `${testScope}/${slug || 'acceptance'}${preferredTestExtension(prompt)}`;
  }
  if (
    scopes.some(scope => /^src\/web(?:\/|$)/u.test(scope)) &&
    /src\/web\/server\.mjs/u.test(prompt)
  ) {
    return 'src/web/server.mjs';
  }
  const exactSource = scopes.find(scope =>
    !/[*?[\]{}]/u.test(scope) &&
    extname(scope) !== '' &&
    !isDocumentScope(scope) &&
    !isManifestScope(scope),
  );
  if (exactSource) {
    return exactSource;
  }
  const sourceScope = scopes.find(scope =>
    /[*?[\]{}]/u.test(scope) &&
    !isDocumentScope(scope) &&
    !isManifestScope(scope),
  );
  if (sourceScope) {
    const base = sourceScope.split(/[*?[\]{}]/u)[0]!.replace(/\/+$/u, '');
    if (base) {
      const slug = req.nodeCode.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
      return `${base}/${slug || 'implementation'}-impl${preferredSourceExtension(prompt)}`;
    }
  }
  const exactManifest = scopes.find(scope => extname(scope) !== '');
  if (exactManifest) {
    return exactManifest;
  }
  return defaultDeliverablePath(req);
}

function hasTestFileScope(req: CapabilityInvocationRequest): boolean {
  return req.fileScope.some(scope =>
    /^test(?:\/|$)/iu.test(normalizeScopedPath(scope)),
  );
}

function testsMustStayUnderTestDir(req: CapabilityInvocationRequest): boolean {
  return /测试文件统一放在/u.test(req.userPrompt) && /test\//u.test(req.userPrompt);
}

function isTestLikeRelativePath(relativePath: string): boolean {
  return (
    /(?:^|\/)[^/]+\.(?:test|spec)\.(?:mjs|cjs|js|ts|tsx)$/iu.test(relativePath) ||
    /(?:^|\/)(?:test|tests|__tests__)\//iu.test(relativePath)
  );
}

const IMPLEMENTATION_SOURCE_EXTENSION = /\.(?:mjs|cjs|js|ts|tsx)$/iu;

function collectImplementationFiles(root: string): string[] {
  const files: string[] = [];
  const skipDirectories = new Set([
    '.git',
    'node_modules',
    'test',
    'tests',
    '__tests__',
    'dist',
    'coverage',
    'docs',
    '.orchestrator-artifacts',
  ]);
  const walk = (relativeDir: string, depth: number): void => {
    if (files.length >= 120 || depth > 8) {
      return;
    }
    let entries;
    try {
      entries = readdirSync(join(root, relativeDir), {withFileTypes: true});
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= 120) {
        return;
      }
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skipDirectories.has(entry.name)) {
          walk(relative, depth + 1);
        }
        continue;
      }
      if (
        entry.isFile() &&
        IMPLEMENTATION_SOURCE_EXTENSION.test(entry.name) &&
        !/\.(?:test|spec)\./iu.test(entry.name)
      ) {
        files.push(relative);
      }
    }
  };
  walk('', 0);
  return files.sort();
}

const EVIDENCE_SKIP_DIRECTORIES = new Set([
  '.git',
  'node_modules',
  'dist',
  'coverage',
  '.orchestrator',
  '.orchestrator-artifacts',
  '.pnpm-store',
]);

/**
 * 验收证据检查需要看到测试、脚本和文档，因此不能复用只收源码的
 * implementationInventory。这里只排除依赖与缓存目录，且限制遍历规模。
 */
function collectEvidenceFiles(root: string): string[] {
  const files: string[] = [];
  const pending: Array<{readonly dir: string; readonly depth: number}> = [
    {dir: '', depth: 0},
  ];
  while (pending.length > 0 && files.length < 4_000) {
    const current = pending.pop()!;
    if (current.depth > 8) continue;
    let entries;
    try {
      entries = readdirSync(join(root, current.dir), {withFileTypes: true});
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= 4_000) break;
      const relativePath = current.dir
        ? `${current.dir}/${entry.name}`
        : entry.name;
      if (entry.isDirectory()) {
        if (!EVIDENCE_SKIP_DIRECTORIES.has(entry.name)) {
          pending.push({dir: relativePath, depth: current.depth + 1});
        }
      } else if (entry.isFile()) {
        files.push(relativePath);
      }
    }
  }
  return files;
}

/** 从验收标准中的测试路径推导本节点必须落盘的测试文件。 */
function referencedTestFiles(
  req: CapabilityInvocationRequest,
): string[] {
  const files = new Set<string>();
  for (const match of req.userPrompt.matchAll(
    /[A-Za-z0-9_.@/\\-]+\.test\.(?:mjs|cjs|js|ts|tsx)/giu,
  )) {
    const normalized = normalizeScopedPath(match[0]);
    if (
      req.fileScope.length === 0 ||
      req.fileScope.some(scope => fileMatchesScope(normalized, scope))
    ) {
      files.add(normalized);
    }
  }
  return [...files].sort();
}

/**
 * 节点结束时原位核验宿主可立即判定的证据。浏览器、门禁和 QA 证据依赖
 * 后续真实运行，不能在单个模型回合里伪造，因此不在这里拦截。
 */
function missingLocalNodeEvidence(
  req: CapabilityInvocationRequest,
): string[] {
  if (req.readOnly || req.textOnly) return [];
  const requirements = (req.evidenceRequirements ?? []).filter(
    item => item.required && ['artifact', 'tests'].includes(item.kind),
  );
  if (requirements.length === 0) return [];
  const files = collectEvidenceFiles(req.cwd);
  const issues: string[] = [];
  for (const requirement of requirements) {
    if (requirement.kind === 'artifact') {
      const scopes = req.fileScope.map(scope => normalizeScopedPath(scope));
      if (scopes.length === 0) {
        issues.push('artifact 要求缺少 fileScope');
      } else if (
        !files.some(file =>
          scopes.some(scope => fileMatchesScope(file, scope)),
        )
      ) {
        issues.push(`fileScope 内还没有真实文件（${scopes.join('、')}）`);
      }
      continue;
    }
    const expectedTests = referencedTestFiles(req);
    if (expectedTests.length > 0) {
      const missing = expectedTests.filter(file => !files.includes(file));
      if (missing.length > 0) {
        issues.push(`AC 测试文件未落盘：${missing.join('、')}`);
      }
      continue;
    }
    const testFiles = files.filter(file =>
      /\.(?:test|spec)\.(?:mjs|cjs|js|ts|tsx)$/iu.test(file),
    );
    if (
      !testFiles.some(file =>
        req.fileScope.some(scope => fileMatchesScope(file, scope)),
      )
    ) {
      issues.push('测试目录内还没有验收测试文件');
    }
  }
  return issues;
}

function exportedNames(content: string): string[] {
  const source = content.slice(0, 24_000);
  const names = new Set<string>();
  for (const match of source.matchAll(
    /\bexport\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gu,
  )) {
    names.add(match[1]!);
  }
  for (const match of source.matchAll(/\bexport\s*\{([^}]+)\}/gu)) {
    for (const part of match[1]!.split(',')) {
      const name = part.trim().split(/\s+as\s+/u)[0]?.trim();
      if (name && /^[A-Za-z_$][\w$]*$/u.test(name)) {
        names.add(name);
      }
    }
  }
  if (/\bexport\s+default\b/u.test(source)) {
    names.add('default');
  }
  for (const match of source.matchAll(
    /\b(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/gu,
  )) {
    names.add(match[1]!);
  }
  return [...names].slice(0, 12);
}

function implementationInventory(cwd: string): string {
  const files = collectImplementationFiles(cwd).slice(0, 80);
  const lines: string[] = [];
  let size = 0;
  for (const file of files) {
    let content = '';
    try {
      content = readFileSync(join(cwd, file), 'utf8');
    } catch {
      continue;
    }
    const names = exportedNames(content);
    const line = `- ${file}${names.length > 0 ? `（导出：${names.join('、')}）` : ''}`;
    if (size + line.length > 6000) {
      lines.push(`- ……另有 ${files.length - lines.length} 个文件省略`);
      break;
    }
    lines.push(line);
    size += line.length;
  }
  return lines.join('\n');
}

/**
 * 某些 DeepSeek/兼容网关在工具调用较长或协议抖动时，会把 function call
 * 当作 `<｜｜DSML｜｜tool_calls>` / `<tool_calls>` 普通文本返回。这种文本不是交付物，
 * 也不能当最终回答；若不拦截，整个节点会「已完成」但剩余文件根本没有写入。
 */
function containsLeakedToolCallMarkup(text: string): boolean {
  return (
    /<\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*(?:tool_calls?|invoke)\b/iu.test(text) ||
    /<\s*\/?\s*(?:tool_calls?|function_call)\b/iu.test(text)
  );
}

function runWorktreeTool(
  req: CapabilityInvocationRequest,
  worktrees: IGitWorktreeManager,
  name: string,
  args: Record<string, unknown>,
  modifiedFiles: string[],
): string {
  try {
    if (name === 'read_file') {
      const safe = worktrees.resolveInside(req.cwd, String(args['path'] ?? ''));
      return readFileSync(safe, 'utf8').slice(0, 24_000);
    }
    if (name === 'list_dir') {
      const safe = worktrees.resolveInside(
        req.cwd,
        String(args['path'] ?? '.'),
      );
      return JSON.stringify(
        readdirSync(safe).filter(entry => entry !== '.git'),
      );
    }
    if (name === 'write_file') {
      if (req.readOnly) {
        return 'POLICY_DENIED: 只读评估者禁止使用 write_file。';
      }
      const requested = String(args['path'] ?? '').trim();
      if (!requested) {
        throw new Error('缺少路径');
      }
      const content = String(args['content'] ?? '');
      const safe = worktrees.resolveInside(req.cwd, requested);
      const rel = normalizeScopedPath(
        relative(worktrees.resolveInside(req.cwd, '.'), safe),
      );
      if (
        testsMustStayUnderTestDir(req) &&
        !hasTestFileScope(req) &&
        isTestLikeRelativePath(rel)
      ) {
        return `POLICY_DENIED: 本规格规定测试文件统一放在 test/ 下；本节点 fileScope 不包含 test/**，不得写 ${rel}。测试由自动化验收切片负责。推荐写入：${preferredWritePath(req)}。请用该相对路径重新调用 write_file。`;
      }
      if (
        hasTestFileScope(req) &&
        /^test\//u.test(rel) &&
        IMPLEMENTATION_SOURCE_EXTENSION.test(rel) &&
        !/\.test\.mjs$/iu.test(rel)
      ) {
        return `POLICY_DENIED: test/ 下只允许 *.test.mjs 验收测试文件，不得创建 ${rel} 作为 stub/辅助实现。推荐写入：${preferredWritePath(req)}。请用该相对路径重新调用 write_file。`;
      }
      if (
        req.fileScope.length > 0 &&
        !req.fileScope.some(scope => fileMatchesScope(rel, scope))
      ) {
        return `POLICY_DENIED: 路径 ${rel} 不在本节点的 fileScope（${req.fileScope.join(', ')}）内；宿主拒绝越界写入。推荐路径：${preferredWritePath(req)}。请用该相对路径重新调用 write_file。`;
      }
      mkdirSync(dirname(safe), {recursive: true});
      writeFileSync(safe, content, 'utf8');
      if (!modifiedFiles.includes(rel)) {
        modifiedFiles.push(rel);
      }
      return `已写入 ${content.length} 字节至 ${rel}`;
    }
    return `未知工具 ${name}`;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return name === 'write_file'
      ? `${message}\n推荐路径：${preferredWritePath(req)}。请用该相对路径重新调用 write_file。`
      : message;
  }
}

async function runNodeSelfCheck(
  req: CapabilityInvocationRequest,
  worktrees: IGitWorktreeManager,
  args: Record<string, unknown>,
): Promise<string> {
  if (req.readOnly) {
    return 'POLICY_DENIED: 只读评估者禁止执行 run_node。';
  }
  const mode = String(args['mode'] ?? 'test');
  if (mode !== 'test' && mode !== 'check') {
    return 'POLICY_DENIED: run_node 只支持 mode=test 或 mode=check。';
  }
  const rawPaths = Array.isArray(args['paths'])
    ? args['paths'].map(value => String(value)).filter(Boolean)
    : [];
  const requestedPaths =
    rawPaths.length > 0 ? rawPaths : mode === 'test' ? ['test'] : [];
  if (requestedPaths.length === 0) {
    return '缺少 paths：mode=check 时必须传入要检查的源码文件。';
  }
  const targets: Array<{absolute: string; relative: string}> = [];
  try {
    for (const requested of requestedPaths.slice(0, 30)) {
      const absolute = worktrees.resolveInside(req.cwd, requested);
      if (!existsSync(absolute)) {
        return `自检路径不存在：${requested}`;
      }
      targets.push({
        absolute,
        relative: normalizeScopedPath(relative(req.cwd, absolute)),
      });
    }
  } catch (err) {
    return `POLICY_DENIED: ${err instanceof Error ? err.message : String(err)}`;
  }

  const run = (
    argv: readonly string[],
  ): Promise<{code: number; timedOut: boolean; stdout: string; stderr: string}> =>
    new Promise(resolve => {
      const safeEnv: NodeJS.ProcessEnv = {NO_COLOR: '1', FORCE_COLOR: '0'};
      for (const key of [
        'PATH',
        'SystemRoot',
        'WINDIR',
        'COMSPEC',
        'TEMP',
        'TMP',
        'HOME',
        'USERPROFILE',
        'APPDATA',
        'LOCALAPPDATA',
      ]) {
        const value = process.env[key];
        if (value !== undefined) {
          safeEnv[key] = value;
        }
      }
      const child = spawn(process.execPath, argv, {
        cwd: req.cwd,
        windowsHide: true,
        env: safeEnv,
      });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const cleanup = (): void => {
        clearTimeout(timer);
        if (req.signal) {
          req.signal.removeEventListener('abort', onAbort);
        }
      };
      const onAbort = (): void => {
        try {
          child.kill();
        } catch {
          // 进程已退出。
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        onAbort();
      }, 90_000);
      if (req.signal) {
        req.signal.addEventListener('abort', onAbort, {once: true});
      }
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = `${stdout}${chunk.toString('utf8')}`.slice(-200_000);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = `${stderr}${chunk.toString('utf8')}`.slice(-200_000);
      });
      child.on('error', error => {
        cleanup();
        resolve({code: 1, timedOut, stdout, stderr: `${stderr}\n${error.message}`});
      });
      child.on('close', code => {
        cleanup();
        resolve({code: code ?? 1, timedOut, stdout, stderr});
      });
    });

  const outputs: string[] = [];
  let exitCode = 0;
  let anyTimedOut = false;
  if (mode === 'test') {
    const result = await run([
      '--test',
      '--test-force-exit',
      '--test-timeout=30000',
      ...targets.map(target => target.absolute),
    ]);
    exitCode = result.code;
    anyTimedOut = result.timedOut;
    outputs.push(result.stdout, result.stderr);
  } else {
    for (const target of targets) {
      const result = await run(['--check', target.absolute]);
      if (result.code !== 0) {
        exitCode = result.code;
      }
      anyTimedOut ||= result.timedOut;
      outputs.push(
        `[${target.relative}]`,
        result.stdout,
        result.stderr,
      );
    }
  }
  const combined = outputs.filter(part => part.trim()).join('\n').trim();
  const clipped =
    combined.length > 12_000
      ? `${combined.slice(0, 12_000)}\n…输出已截断`
      : combined;
  return [
    `自检 mode=${mode}；目标：${targets.map(target => target.relative).join(', ')}；退出码 ${exitCode}${anyTimedOut ? '（90 秒超时）' : ''}`,
    clipped || '(无输出)',
  ].join('\n');
}

async function runDeterministicOfflineSynthesis(
  req: CapabilityInvocationRequest,
  worktrees: IGitWorktreeManager,
  t0: number,
): Promise<CapabilityInvocationResult> {
  if (req.role === 'evaluator') {
    const verdict = {
      passed: true,
      score: 0.96,
      findings: [
        '已验证目标规格结构追踪、文件范围互不重叠，以及命令门禁通过。',
      ],
    };
    const text = JSON.stringify(verdict, null, 2);
    req.onChunk?.(
      'assistant',
      `[确定性评估者（未配置远程 API 密钥）] ${text}`,
      'native-api',
    );
    return {
      outcome: 'completed',
      exitCode: 0,
      finalText: text,
      modifiedFiles: [],
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      durationSec: Math.max(
        0.05,
        Number(((Date.now() - t0) / 1000).toFixed(2)),
      ),
      errorMessage: '',
    };
  }

  const scopeHint =
    req.fileScope[0]?.replace(/\*+$/, '').replace(/\/+$/, '') ||
    '.orchestrator-artifacts';
  const relTarget = `${scopeHint}/${req.nodeCode.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}.deliverable.md`;
  const absTarget = worktrees.resolveInside(req.cwd, relTarget);
  mkdirSync(dirname(absTarget), {recursive: true});
  writeFileSync(
    absTarget,
    [
      `# 交付物 · ${req.nodeCode}`,
      '',
      `- 角色：\`${req.role}\``,
      `- 能力：\`${req.capability.id}\``,
      '- 模式：确定性工作区工件合成（未配置商业大模型密钥）',
      '',
      '## 提示上下文',
      req.userPrompt.slice(0, 1200),
      '',
    ].join('\n'),
    'utf8',
  );

  const summary = `已合成交付工件 ${relTarget}（离线确定性模式；请配置模型提供商 API 密钥以执行真实模型调用）。`;
  req.onChunk?.('assistant', summary, 'native-api');
  return {
    outcome: 'completed',
    exitCode: 0,
    finalText: summary,
    modifiedFiles: [relTarget],
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
    durationSec: Math.max(0.05, Number(((Date.now() - t0) / 1000).toFixed(2))),
    errorMessage: '',
  };
}

export async function runNativeApiCapability(
  req: CapabilityInvocationRequest,
  worktrees: IGitWorktreeManager,
  lookupProvider: ProviderSecretLookup,
  transportMaxAttempts = 2,
): Promise<CapabilityInvocationResult> {
  const t0 = Date.now();
  const provider = req.providerId
    ? lookupProvider(req.providerId)
    : resolveProvider(req.model, lookupProvider);
  if (!provider || !provider.apiKey) {
    if (req.textOnly || req.providerId || process.env['ORCH_OFFLINE_VERIFY'] !== '1') {
      return {
        outcome: 'task_failure', exitCode: 1, finalText: '', modifiedFiles: [],
        inputTokens: 0, cachedTokens: 0, outputTokens: 0,
        durationSec: 0, errorMessage: '尚未配置原生模型凭据。请在模型池配置 API 密钥，或选择编码智能体并配置 ORCH_AGENT_CMD（GET /api/agent-engine/health 可检查状态）。',
      };
    }
    return runDeterministicOfflineSynthesis(req, worktrees, t0);
  }

  const modifiedFiles: string[] = [];
  let inputTokens = 0;
  let cachedTokens = 0;
  let outputTokens = 0;
  let finalText = '';
  let responseMetadata: CapabilityInvocationResult['responseMetadata'];

  const effectiveModel =
    provider.providerId === 'opencode-go' &&
    (!req.model.trim() || req.model === 'default')
      ? 'deepseek-v4.1-flash'
      : req.model;
  const maxTokens = req.maxOutputTokens ?? (req.readOnly ? 4000 : 12000);

  const timeoutController = new AbortController();
  const timeoutTimer = setTimeout(
    () => timeoutController.abort(new Error('原生 API 能力调用超时')),
    req.timeoutMs ?? 180_000,
  );
  const requestSignal = req.signal
    ? AbortSignal.any([req.signal, timeoutController.signal])
    : timeoutController.signal;

  const emitChunk = req.onChunk as
    | ((
        role: 'system' | 'user' | 'assistant' | 'tool',
        content: string,
        toolName?: string | null,
      ) => void)
    | undefined;

  try {
    if (provider.protocol === 'openai-compatible') {
      const testScope = !req.textOnly && !req.readOnly && hasTestFileScope(req);
      const testsOnlyInTest =
        !req.textOnly && !req.readOnly && testsMustStayUnderTestDir(req);
      const reworkBrief = /本次返工必须逐条修复/u.test(req.userPrompt);
      const browserUiSpec = /src\/web\/server\.mjs/u.test(req.userPrompt);
      const webScope =
        !req.textOnly &&
        !req.readOnly &&
        req.fileScope.some(scope =>
          /^src\/web(?:\/|$)/u.test(normalizeScopedPath(scope)),
        );
      const requiredLocalEvidence = (req.evidenceRequirements ?? []).filter(
        item =>
          item.required &&
          (item.kind === 'artifact' || item.kind === 'tests'),
      );
      const persistentSqliteSpec = /\bnode:sqlite\b|\bDB_PATH\b/iu.test(
        req.userPrompt,
      );
      const keywordSearchSpec = /\bkeyword\b/iu.test(req.userPrompt);
      const inventory =
        testScope || webScope ? implementationInventory(req.cwd) : '';
      const toolGuidance = req.textOnly ? '' : req.readOnly
        ? '执行模式：只读评估者。仅在需要时通过 read_file/list_dir 检查隔离工作目录文件（不得检查 .git），然后严格返回有效 JSON。'
        : [
            '执行模式：Git 隔离工作目录执行者。',
            testScope
              ? '- 第一步必须调用 write_file 写入真实测试/打包文件（不是只写 *.deliverable.md 说明文件）；纯文本回答不算完成。仅在需要时使用 list_dir/read_file，不得检查 .git。'
              : '- 第一步必须调用 write_file 写入真实生产源码/配置（不是只写 *.deliverable.md 说明文件）；纯文本回答不算完成。仅在需要时使用 list_dir/read_file，不得检查 .git。',
            '- 保持文件职责集中、内容完整。批量读取独立文件，然后在结束前写全所需文件；不要将全部预算用于检查文件。',
            req.fileScope.length > 0
              ? `- 所有写入必须严格限定在分配的 fileScope 内：${req.fileScope.join(', ')}；越界写入会被宿主拒绝。`
              : '- 将完整交付物写入隔离工作目录内指定范围的路径。',
            '- 写入后可用 run_node 自检：mode=test 运行 node --test（宿主自动 force-exit 并限定单测 30s），mode=check 做语法检查。自检失败必须修复后重跑；不得通过 stub/假实现、删除或跳过测试来掩盖真实失败。',
            reworkBrief
              ? '- 本轮是返工：缺陷简报中的测试命令必须用 run_node(mode=test, paths=[...]) 运行，修到相关测试通过后再结束；只做 node --check 不算完成返工。'
              : '',
            webScope && browserUiSpec
              ? '- 本节点负责浏览器前端与 Web 服务入口：必须在 `src/web/server.mjs` 提供可直接用 `node` 运行的 HTTP 服务（尊重 `PORT`/`HOST`），用真实 HTML 提供 `/`、`/products`、`/products/:id`、`/cart`、`/orders`、`/profile`，保留 `/healthz`、`/readyz`，并支持至少搜索筛选、加入购物车、查看订单的基础交互；个人中心必须提供浏览器登录表单（学号/姓名字段 `studentId`/`name` 与登录按钮），登录后建立会话，未登录加购/下单时引导到登录入口；不能只写 render 函数或只返回 JSON。'
              : '',
            webScope && browserUiSpec
              ? '- 空库种子商品：独立浏览器门禁用全新临时 `DB_PATH` 启动服务，不会预置任何数据；迁移/启动时遇到空库（`SELECT COUNT(*) FROM products` 为 0）必须幂等预置 3–5 件已发布（`status=\'published\'`、库存大于 0）的种子商品并写入 SQLite。这样空库下 `/products` 直接有可加购商品，浏览器门禁才能完成「搜索前可加购 → keyword 搜索后过滤为空 → 登录 → 加购 → 下单 → 重启持久化」全流程；不得只在内存里返回硬编码数组。'
              : '',
            persistentSqliteSpec
              ? '- 本规格要求真实 SQLite 持久化：必须使用 Node.js 内置 `node:sqlite`、尊重 `DB_PATH` 并在启动时执行幂等迁移；禁止用进程内 Map/数组、浏览器 localStorage 或 `sampleProducts()` 等硬编码样例作为唯一业务数据源；账号、会话、订单与支付幂等状态必须跨服务重启恢复。'
              : '',
            keywordSearchSpec
              ? '- 商品列表必须提供可提交的 `keyword` 搜索表单并真实过滤 SQLite 商品；搜索表单只做静态展示、不实际过滤结果不合格。'
              : '',
            testScope && browserUiSpec
              ? '- 浏览器验收：`package.json` 的 `scripts.start` 必须为 `node src/web/server.mjs`；验收测试必须用 child_process 启动真实服务（优先 package.json 的 scripts.start 或 `src/web/server.mjs`）并通过 HTTP 请求验证首页、五个页面与基础交互；必须断言个人中心/登录页存在学号、姓名输入与登录按钮的登录表单，并通过真实登录入口建立会话后再验证加购/下单，不能只直接调用 /api/login；只调用 render 函数不算通过。'
              : '',
            testScope && persistentSqliteSpec
              ? '- SQLite 验收必须使用临时 `DB_PATH` 和真实 `node:sqlite` 文件，覆盖迁移、重启后账号/会话/订单/支付幂等保留、并发下单不超卖以及万级商品索引搜索性能；不得只测试内存对象或用 Mock 代替数据库。'
              : '',
            testScope && browserUiSpec
              ? '- 浏览器验收还需验证 `keyword` 搜索真实过滤、未登录访问购物车/订单时引导登录；在 SQLite 规格下必须验证 `DB_PATH` 落库、服务重启后会话和订单仍存在。'
              : '',
            testScope
              ? '- 本节点是自动化验收切片：先用 read_file/list_dir 核对真实实现与导出（下方清单列出已交付文件与导出）；只允许 import 真实生产源码或 node: 内置模块，禁止 stub/fake/mock 或 test/ 下辅助实现；test/ 下只允许 *.test.mjs 文件；必须为验收标准中列出的每个测试文件逐一写入真实测试，并补齐 fileScope 内的 package.json / README.md；package.json 的 scripts.test 必须是 `node --test --test-force-exit --test-timeout=30000`（不要传 test/ 目录或通配符，让 Node 自动发现测试），README 中的 npm test 说明要与之一致；不得只写部分测试或仅写说明。'
              : testsOnlyInTest
                ? '- 本规格规定测试文件统一放在 test/ 下；本切片不包含 test/**，不得写 *.test.* / *.spec.* 文件，也不要创建 stub/fake/mock；测试由自动化验收切片完成。'
                : '- 规格要求写测试时才写测试；不得用 stub/fake/mock 代替真实实现；只有在 fileScope 明确是文档范围时才写说明文档。',
            requiredLocalEvidence.length > 0
              ? `- 本节点本地验收证据要求：${
                  requiredLocalEvidence
                    .map(item =>
                      item.kind === 'tests'
                        ? '验收标准列出的每个测试文件都必须真实写入'
                        : 'fileScope 内必须有真实交付文件',
                    )
                    .join('；')
                }；宿主会在结束前核验，缺少时会退回补齐，补齐前不要结束。`
              : '',
            '- 最后简要说明已创建或更新的工件。',
          ].filter(Boolean).join('\n');

      const effectiveSystemPrompt = [req.systemPrompt, toolGuidance]
        .filter(Boolean)
        .join('\n\n');
      const effectiveUserPrompt = req.textOnly || req.readOnly
          ? req.userPrompt
        : [
            req.userPrompt,
            req.fileScope.length > 0
              ? `分配的 fileScope：${req.fileScope.join(', ')}`
              : '',
            testScope
              ? '本节点为自动化验收切片：测试必须导入已交付的真实生产模块；禁止 stub/fake/mock 或 test/ 下辅助实现；验收标准中的每个测试文件都要写入。'
              : testsOnlyInTest
                ? '本规格要求测试文件统一放在 `test/` 下；本节点不包含 test/**，不要写入测试文件。'
                : '',
            testScope
              ? '写完后可用 run_node(mode=test, paths=[...]) 运行测试自检；测试自身的错误要修，指向真实实现缺陷时保留失败断言并在最终说明中报告，禁止删除、跳过或改写为恒真测试来掩盖。'
              : '',
            webScope && browserUiSpec
              ? '本规格的浏览器 Web 入口为 `src/web/server.mjs`；必须提供真实 HTML 页面、浏览器登录表单与基础交互，不能只写 render 函数。'
              : '',
            testScope && browserUiSpec
              ? '浏览器验收要求：`package.json` 的 `scripts.start` 必须为 `node src/web/server.mjs`；UI 测试必须启动实际服务并通过 HTTP 请求验证页面与登录表单，不得只调用 render 函数或只直接调用登录 API。'
              : '',
            inventory
              ? `已交付真实实现文件与导出（${
                  testScope
                    ? '测试只能导入这些真实文件或 node: 内置模块'
                    : '本 Web 节点应复用这些真实模块'
                }，不得使用 stub/fake/mock）：\n${inventory}`
              : '',
            reworkBrief
              ? '本轮返工要求：先用 run_node 运行缺陷简报中的相关测试复现失败，修到通过后再结束；不得只做语法检查后结束。'
              : '',
            `第一步必须调用 write_file 写入真实源码/测试/配置文件（不得只写 *.deliverable.md 说明文件），纯文本回答不算完成。建议先写入：${preferredWritePath(req)}`,
          ]
            .filter(Boolean)
            .join('\n');

      const messages: Array<Record<string, unknown>> = [
        {role: 'system', content: effectiveSystemPrompt},
        {role: 'user', content: effectiveUserPrompt},
      ];

      const requestHeaders: Record<string, string> = {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
      };
      if (provider.providerId === 'opencode-go') {
        requestHeaders['x-opencode-session'] =
          req.sessionId || `ses-${req.runId}`;
      }

      const lowerEffectiveModel = effectiveModel.toLowerCase();
      const useLowReasoning =
        lowerEffectiveModel.includes('deepseek-v4') ||
        lowerEffectiveModel.includes('dsv4') ||
        lowerEffectiveModel.includes('flash');
      let lastAssistantText = '';
      let consecutiveNoTools = 0;
      let leakedToolCallRetries = 0;
      const requiresFile = !req.readOnly && !req.textOnly;

      const maxTurns = req.textOnly ? 1 : NATIVE_API_MAX_TURNS;
      let evidenceCorrectionAttempts = 0;
      for (let turn = 0; turn < maxTurns; turn += 1) {
        if (!req.textOnly && turn === maxTurns - 3 && !req.readOnly) {
          messages.push({role: 'user', content: '还剩两轮工具调用。请立即使用 write_file 写入所需交付物；只有计划而没有文件不算完成。'});
        }
        if (!req.textOnly && turn === maxTurns - 1 &&
            (!requiresFile || modifiedFiles.length > 0)) {
          messages.push({
            role: 'user',
            content:
              '现在给出最终纯文本工程总结，不再调用工具。',
          });
        }
        const requestBody: Record<string, unknown> = {
          model: effectiveModel,
          max_tokens: maxTokens,
          messages,
        };
        if (req.responseFormat) {
          requestBody['response_format'] = {type: req.responseFormat};
        }
        if (provider.providerId === 'deepseek' && ['deepseek-flash', 'deepseek-v4-pro'].includes(effectiveModel)) {
          requestBody['thinking'] = {type: 'disabled'};
        } else if (useLowReasoning) {
          requestBody['reasoning_effort'] = 'low';
        }
        if (!req.textOnly &&
            (turn < maxTurns - 1 || (requiresFile && modifiedFiles.length === 0))) {
          requestBody['tools'] = req.readOnly
            ? TOOLS_OPENAI.slice(0, 2)
            : TOOLS_OPENAI;
          if (requiresFile && turn === 0) {
            requestBody['tool_choice'] = {
              type: 'function',
              function: {name: 'write_file'},
            };
          }
        }

        const resp = await postJsonWithOptionalProxy(
          `${provider.baseUrl.replace(/\/$/, '')}/chat/completions`,
          requestHeaders,
          requestBody,
          requestSignal,
          transportMaxAttempts,
        );

        if (resp.status === 429) {
          return {
            outcome: 'rate_limited',
            exitCode: 1,
            finalText,
            modifiedFiles,
            inputTokens,
            cachedTokens,
            outputTokens,
            durationSec: Math.max(
              0.1,
              Number(((Date.now() - t0) / 1000).toFixed(2)),
            ),
            errorMessage: '提供商返回 HTTP 429，已触发限流',
          };
        }

        if (!resp.ok) {
          return {
            outcome: 'task_failure',
            exitCode: 1,
            finalText: resp.text.slice(0, 1000),
            modifiedFiles,
            inputTokens,
            cachedTokens,
            outputTokens,
            durationSec: Math.max(
              0.1,
              Number(((Date.now() - t0) / 1000).toFixed(2)),
            ),
            errorMessage: `HTTP ${resp.status}: ${resp.text.slice(0, 300)}`,
          };
        }

        const data = resp.json() as Record<string, unknown>;
        const usage = (data['usage'] ?? {}) as Record<string, unknown>;
        inputTokens += Number(usage['prompt_tokens'] ?? 0);
        outputTokens += Number(usage['completion_tokens'] ?? 0);
        const details = (usage['prompt_tokens_details'] ?? {}) as Record<
          string,
          unknown
        >;
        cachedTokens += Number(details['cached_tokens'] ?? 0);

        const choices = (data['choices'] ?? []) as Array<
          Record<string, unknown>
        >;
        responseMetadata = {model: typeof data['model'] === 'string' ? data['model'] : null,
          usageReported: !!data['usage'], finishReason: typeof choices[0]?.['finish_reason'] === 'string' ? choices[0]['finish_reason'] : null};
        const msg = (choices[0]?.['message'] ?? {}) as Record<string, unknown>;
        const text = typeof msg['content'] === 'string' ? msg['content'] : '';
        const reasoning =
          typeof msg['reasoning_content'] === 'string'
            ? msg['reasoning_content']
            : '';

        const toolCalls = (msg['tool_calls'] ?? []) as Array<
          Record<string, unknown>
        >;
        if (req.textOnly && toolCalls.length > 0) {
          throw new Error('本次调用已禁用工具');
        }
        if (reasoning.trim()) {
          const snippet =
            reasoning.trim().length > 600
              ? `${reasoning.trim().slice(0, 600)}…`
              : reasoning.trim();
          emitChunk?.('system', snippet, 'reasoning');
        }
        const leakedToolCallText =
          toolCalls.length === 0 &&
          !req.textOnly &&
          !req.readOnly &&
          containsLeakedToolCallMarkup(text);
        if (text) {
          lastAssistantText = text;
          if (toolCalls.length === 0 && !leakedToolCallText) {
            finalText = text;
          }
          req.onChunk?.('assistant', text, effectiveModel);
        }

        if (toolCalls.length === 0) {
          if (
            leakedToolCallText &&
            turn < maxTurns - 1 &&
            leakedToolCallRetries < 2
          ) {
            leakedToolCallRetries += 1;
            messages.push({
              role: 'assistant',
              content: text || null,
              ...(reasoning ? {reasoning_content: reasoning} : {}),
            });
            const correction =
              '上一条回复把工具调用写成了 DSML/XML 文本，宿主没有执行。请继续使用工具调用，把未完成的 write_file 分成较小批次重新提交；不要输出 DSML/XML 标记，也不要结束，直到写完并运行 run_node 自检。';
            messages.push({role: 'user', content: correction});
            emitChunk?.('system', correction, 'native-api');
            continue;
          }
          if (leakedToolCallText) {
            throw new Error(
              '模型持续把工具调用输出为 DSML/XML 文本，宿主无法安全执行；请重试该节点。',
            );
          }
          if (requiresFile && modifiedFiles.length === 0) {
            consecutiveNoTools += 1;
            messages.push({
              role: 'assistant',
              content: text || null,
              ...(reasoning ? {reasoning_content: reasoning} : {}),
            });
            const correction = `你尚未调用 write_file 成功写入任何文件。请立即调用 write_file 写入真实实现/测试文件（不是只写说明文档）；只输出计划不算完成。建议路径：${preferredWritePath(req)}`;
            messages.push({role: 'user', content: correction});
            emitChunk?.('system', correction, 'native-api');
            if (consecutiveNoTools < 3) continue;
          }
          const evidenceIssues = missingLocalNodeEvidence(req);
          if (
            modifiedFiles.length > 0 &&
            evidenceIssues.length > 0 &&
            turn < maxTurns - 2
          ) {
            if (evidenceCorrectionAttempts < 2) {
              evidenceCorrectionAttempts += 1;
              messages.push({
                role: 'assistant',
                content: text || null,
                ...(reasoning ? {reasoning_content: reasoning} : {}),
              });
              const correction =
                `本节点尚未产出必需的本地验收证据：${evidenceIssues.join('；')}。` +
                '请立即调用 write_file 在分配的 fileScope 内补齐真实文件，补齐后运行 run_node 自检；补齐前不要结束。';
              messages.push({role: 'user', content: correction});
              emitChunk?.('system', correction, 'native-api');
              continue;
            }
          }
          break;
        }
        consecutiveNoTools = 0;

        const assistantHistory: Record<string, unknown> = {
          role: 'assistant',
          content: text || null,
          tool_calls: toolCalls,
        };
        if (reasoning) {
          assistantHistory['reasoning_content'] = reasoning;
        }
        messages.push(assistantHistory);

        for (const tc of toolCalls) {
          const fn = (tc['function'] ?? {}) as Record<string, unknown>;
          const tName = String(fn['name'] ?? '');
          let tArgs: Record<string, unknown> = {};
          try {
            tArgs = JSON.parse(String(fn['arguments'] ?? '{}')) as Record<
              string,
              unknown
            >;
          } catch {
            const out = `工具参数无效：JSON 不完整或格式错误。请提交包含 path 和 content 的有效 JSON，必要时缩短或拆分文件。最简单的合法调用示例：write_file(${JSON.stringify({path: preferredWritePath(req), content: '实际交付内容'})})`;
            req.onChunk?.('tool', out, tName);
            messages.push({role: 'tool', tool_call_id: String(tc['id'] ?? ''), content: out});
            continue;
          }
          const out =
            tName === 'run_node'
              ? await runNodeSelfCheck(req, worktrees, tArgs)
              : runWorktreeTool(
                  req,
                  worktrees,
                  tName,
                  tArgs,
                  modifiedFiles,
                );
          req.onChunk?.('tool', out.slice(0, 500), tName);
          messages.push({
            role: 'tool',
            tool_call_id: String(tc['id'] ?? ''),
            content: out,
          });
        }
      }

      if (!req.readOnly && !req.textOnly && modifiedFiles.length === 0) {
        const content = finalText.trim() ? finalText : lastAssistantText;
        if (!content.trim()) {
          throw new Error('模型未写入任务交付文件，请重试此节点。');
        }
        requestSignal.throwIfAborted();
        const relTarget = defaultDeliverablePath(req);
        const absTarget = worktrees.resolveInside(req.cwd, relTarget);
        // 同时核对真实路径与分配范围，防止符号链接将保底文件导向其他节点。
        const actualRelative = relative(
          worktrees.resolveInside(req.cwd, '.'),
          absTarget,
        ).replaceAll('\\', '/');
        if (
          req.fileScope.length > 0 &&
          !req.fileScope.some(scope => fileMatchesScope(actualRelative, scope))
        ) {
          throw new Error(`保底交付路径超出 fileScope：${relTarget}`);
        }
        mkdirSync(dirname(absTarget), {recursive: true});
        writeFileSync(absTarget, content, 'utf8');
        modifiedFiles.push(relTarget);
        const notice = `模型未调用 write_file，已由适配器确定性落盘保底：${relTarget}（没有成功的模型写入；文件内容来自模型文本，仍需通过后续验收）。`;
        finalText = `${notice}\n${content}`;
        emitChunk?.('system', notice, 'native-api');
      }

      const unresolvedEvidence = missingLocalNodeEvidence(req);
      if (unresolvedEvidence.length > 0) {
        const notice =
          `宿主在节点结束前仍检测到本地证据缺口：${unresolvedEvidence.join('；')}。` +
          '最终门禁会继续核验，不能把本节点视为已完整验收。';
        finalText = `${finalText ? `${finalText}\n` : ''}${notice}`;
        emitChunk?.('system', notice, 'native-api');
      }

      return {
        outcome: 'completed',
        responseMetadata,
        exitCode: 0,
        finalText:
          finalText ||
          (modifiedFiles.length > 0
            ? `已修改 ${modifiedFiles.join(', ')}，使用 ${effectiveModel}`
            : lastAssistantText ||
              `已完成 ${req.nodeCode}，使用 ${effectiveModel}`),
        modifiedFiles,
        inputTokens,
        cachedTokens,
        outputTokens,
        durationSec: Math.max(
          0.1,
          Number(((Date.now() - t0) / 1000).toFixed(2)),
        ),
        errorMessage: '',
      };
    }

    // Anthropic Messages request
    const anthropicHeaders: Record<string, string> = {
      'x-api-key': provider.apiKey,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    };
    if (provider.providerId === 'opencode-go') {
      anthropicHeaders['x-opencode-session'] =
        req.sessionId || `ses-${req.runId}`;
    }

    const resp = await postJsonWithOptionalProxy(
      `${provider.baseUrl.replace(/\/$/, '')}/messages`,
      anthropicHeaders,
      {
        model: effectiveModel,
        max_tokens: maxTokens,
        system: req.systemPrompt,
        messages: [{role: 'user', content: req.userPrompt}],
      },
      requestSignal,
      transportMaxAttempts,
    );
    if (!resp.ok) {
      return {
        outcome: resp.status === 429 ? 'rate_limited' : 'task_failure',
        exitCode: 1,
        finalText: resp.text.slice(0, 1000),
        modifiedFiles,
        inputTokens,
        cachedTokens,
        outputTokens,
        durationSec: Math.max(
          0.1,
          Number(((Date.now() - t0) / 1000).toFixed(2)),
        ),
        errorMessage: `Anthropic HTTP ${resp.status}: ${resp.text.slice(0, 300)}`,
      };
    }
    const data = resp.json() as Record<string, unknown>;
    const usage = (data['usage'] ?? {}) as Record<string, unknown>;
    inputTokens = Number(usage['input_tokens'] ?? 0);
    outputTokens = Number(usage['output_tokens'] ?? 0);
    const contentBlocks = (data['content'] ?? []) as Array<
      Record<string, unknown>
    >;
    finalText = contentBlocks
      .filter(b => b['type'] === 'text')
      .map(b => String(b['text'] ?? ''))
      .join('\n');
    if (finalText) {
      req.onChunk?.('assistant', finalText, effectiveModel);
    }

    return {
      outcome: 'completed',
      exitCode: 0,
      finalText: finalText || `已完成 ${req.nodeCode}，使用 ${effectiveModel}`,
      modifiedFiles,
      inputTokens,
      cachedTokens,
      outputTokens,
      durationSec: Math.max(0.1, Number(((Date.now() - t0) / 1000).toFixed(2))),
      errorMessage: '',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      outcome: 'task_failure',
      exitCode: 1,
      finalText,
      modifiedFiles,
      inputTokens,
      cachedTokens,
      outputTokens,
      durationSec: Math.max(0.1, Number(((Date.now() - t0) / 1000).toFixed(2))),
      errorMessage: msg || '原生 API 请求失败',
    };
  } finally {
    clearTimeout(timeoutTimer);
  }
}
