#!/usr/bin/env node
/**
 * bpq — 编排器命令行（需求工程 → 软件设计 → 工作流编排）。
 *
 * 对运行中的编排器 Web 服务（默认 http://127.0.0.1:4190）做编排查询与扩展审计：
 *   status / engines / templates / workflows / workflow / runs / run / gate / report /
 *   extensions（plugins）/ presets / skills；bench 读取本地 V-Bench 结果
 *
 * 认证：`--token` / 环境变量 `ORCH_TOKEN`，或自动读取
 *   <cwd>/workflow-orchestrator/.orchestrator/web-access-token、
 *   <cwd>/.orchestrator/web-access-token、<CLI 所在仓库>/.orchestrator/web-access-token
 *   （服务端 `scripts/serve-web.mjs` 首次启动会把访问令牌写入该文件）。
 *
 * 说明：Node 的 fetch 会把 4190 当作禁用端口（bad port），因此这里统一使用 node:http(s)。
 */
import http from 'node:http';
import https from 'node:https';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {detectCliAgents} from './detect-agents.ts';

const VERSION = '0.2.0';
const DEFAULT_BASE_URL = 'http://127.0.0.1:4190';

const HELP = `bpq ${VERSION} — 编排器命令行（需求工程 → 软件设计 → 工作流编排）

用法:
  bpq <command> [参数] [选项]

命令:
  status                         工作台健康、执行引擎、基础设施与运行概览
  engines                        本机编码 CLI 探测（opencode/claude/codex/gemini/…）+ 编排器当前执行引擎
  templates                      内置案例 / 模板库（3 个通用案例 + 3 个复杂案例）
  workflows                      列出工作流
  workflow <id|code>             工作流详情（规模、校验、验收标准、节点）
  runs [--limit N]               列出运行（状态、进度、返工、花费）
  run <runId>                    运行详情（节点状态表、尝试统计、人工门禁）
  gate <runId>                   门禁结果（AC 验收、独立浏览器门禁、产物快照）；通过退出 0，否则 1
  report <runId> [--out FILE]    生成 Markdown 验收报告（默认打印到 stdout）
  run-case <spec.md> [选项]      一键整案：导入规格 → 规划校验 → 试运行 → 锁版 → 执行 → 自动批准预算预检门禁 → 轮询到终态 → 门禁判定/产物清单/ZIP
  bench [--dir DIR]              读取 V-Bench v2.1 三评估轴结果（本地文件，无需工作台）；全部检出退出 0，否则 1
  extensions|plugins [run [id...] [--dir DIR]]
                                 扩展注册中心：列出插件与启用状态；run 对目录执行审计，有阻断/严重发现或失败退出 1
  presets [<id>]                 API 预设目录（多供应商/协议/默认模型/密钥环境变量）
  skills                         技能库（沉淀的工程技能与使用次数）

通用选项:
  --base-url <url>   编排器地址（默认 $ORCH_BASE_URL 或 ${DEFAULT_BASE_URL}）
  --token <token>    访问令牌（默认 $ORCH_TOKEN 或自动读取 .orchestrator/web-access-token）
  --json             输出原始 JSON（便于脚本消费）
  --timeout <ms>     单次请求超时（默认 15000）
  -h, --help         显示帮助
  -v, --version      显示版本

run-case 选项:
  --engine cli|native           任务执行引擎（默认 cli：导入后把全部任务节点切到 CLI 线程 agent-coder）
  --workspace <id|名称>         复用已有工作区（与 --workspace-root 二选一）
  --workspace-root <目录>       新建工作区（必须是已初始化 git 的目录）
  --workspace-name <名称>       新工作区名称（默认 run-case · 规格标题）
  --title <标题>                工作流标题（默认取规格一级标题）
  --verify <命令>               验收命令（默认沿用工作区 verifyCommand 或 node --test）
  --max-rework <N>              最大返工轮次（默认 3）
  --parallel <N>                最大并行工作线程（默认 3）
  --budget <USD>                预算上限（默认 20）
  --timeout-seconds <N>         整案等待上限（默认 14400 秒）
  --out <file.zip>              完成后自动下载产物快照 ZIP
  --json                        输出原始 JSON 摘要

示例:
  bpq status
  bpq workflow WF-002
  bpq runs --limit 5
  bpq gate run-c8fb557e
  bpq report run-c8fb557e --out acceptance-run-c8fb557e.md
  bpq run-case specs/campus-market-v3.md --workspace-root D:/runs/ws-v3 --out campus-v3.zip
  bpq bench                       # V-Bench v2.1：3 套件 × 67 突变体（57 缺陷 + 10 对照）
  bpq extensions                  # 扩展注册中心：16 个内置插件
  bpq extensions run --dir 送审/04-验收材料/unzipped-product
  bpq presets                     # 29 个多供应商 API 预设
  bpq skills                      # 技能库
`;

interface CliOptions {
  command: string;
  positionals: string[];
  baseUrl: string;
  token: string;
  json: boolean;
  timeoutMs: number;
  limit: number;
  out: string;
  benchDir: string;
  engine: string;
  workspace: string;
  workspaceRoot: string;
  workspaceName: string;
  title: string;
  verify: string;
  maxRework: number;
  parallel: number;
  budget: number;
  deadlineSec: number;
}

const VALUE_OPTIONS = [
  '--base-url',
  '--token',
  '--timeout',
  '--limit',
  '--out',
  '--dir',
  '--engine',
  '--workspace',
  '--workspace-root',
  '--workspace-name',
  '--title',
  '--verify',
  '--max-rework',
  '--parallel',
  '--budget',
  '--timeout-seconds',
] as const;

class CliError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

function parseCli(argv: string[]): CliOptions {
  const opts: CliOptions = {
    command: '',
    positionals: [],
    baseUrl: (process.env['ORCH_BASE_URL'] ?? DEFAULT_BASE_URL).replace(/\/+$/, ''),
    token: process.env['ORCH_TOKEN'] ?? '',
    json: false,
    timeoutMs: 15_000,
    limit: 10,
    out: '',
    benchDir: process.env['BPQ_BENCH_DIR'] ?? '',
    engine: 'cli',
    workspace: '',
    workspaceRoot: '',
    workspaceName: '',
    title: '',
    verify: '',
    maxRework: 3,
    parallel: 3,
    budget: 20,
    deadlineSec: 14_400,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '-h' || arg === '--help') {
      opts.command = 'help';
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      opts.command = 'version';
      continue;
    }
    if (arg === '--json') {
      opts.json = true;
      continue;
    }
    if ((VALUE_OPTIONS as readonly string[]).includes(arg)) {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new CliError(`选项 ${arg} 缺少取值`, 2);
      }
      i += 1;
      applyValueOption(opts, arg, value);
      continue;
    }
    if (VALUE_OPTIONS.some(name => arg.startsWith(`${name}=`))) {
      const eq = arg.indexOf('=');
      applyValueOption(opts, arg.slice(0, eq), arg.slice(eq + 1));
      continue;
    }
    if (arg.startsWith('-')) {
      throw new CliError(`未知选项：${arg}（bpq --help 查看用法）`, 2);
    }
    if (!opts.command) {
      opts.command = arg;
    } else {
      opts.positionals.push(arg);
    }
  }
  return opts;
}

function applyValueOption(opts: CliOptions, name: string, value: string): void {
  switch (name) {
    case '--base-url':
      opts.baseUrl = value.replace(/\/+$/, '');
      break;
    case '--token':
      opts.token = value;
      break;
    case '--timeout': {
      const ms = Number(value);
      if (!Number.isFinite(ms) || ms <= 0) throw new CliError(`--timeout 必须为正数毫秒：${value}`, 2);
      opts.timeoutMs = ms;
      break;
    }
    case '--limit': {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1) throw new CliError(`--limit 必须为正整数：${value}`, 2);
      opts.limit = n;
      break;
    }
    case '--out':
      opts.out = value;
      break;
    case '--dir':
      opts.benchDir = value;
      break;
    case '--engine':
      if (value !== 'cli' && value !== 'native') throw new CliError(`--engine 只能是 cli 或 native：${value}`, 2);
      opts.engine = value;
      break;
    case '--workspace':
      opts.workspace = value;
      break;
    case '--workspace-root':
      opts.workspaceRoot = value;
      break;
    case '--workspace-name':
      opts.workspaceName = value;
      break;
    case '--title':
      opts.title = value;
      break;
    case '--verify':
      opts.verify = value;
      break;
    case '--max-rework': {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 20) throw new CliError(`--max-rework 必须为 1–20 的整数：${value}`, 2);
      opts.maxRework = n;
      break;
    }
    case '--parallel': {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 16) throw new CliError(`--parallel 必须为 1–16 的整数：${value}`, 2);
      opts.parallel = n;
      break;
    }
    case '--budget': {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) throw new CliError(`--budget 必须为正数：${value}`, 2);
      opts.budget = n;
      break;
    }
    case '--timeout-seconds': {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) throw new CliError(`--timeout-seconds 必须为正数：${value}`, 2);
      opts.deadlineSec = n;
      break;
    }
    default:
      throw new CliError(`未知选项：${name}`, 2);
  }
}

function resolveToken(explicit: string): string {
  if (explicit) return explicit;
  const candidates: string[] = [];
  if (process.env['ORCH_TOKEN_FILE']) candidates.push(process.env['ORCH_TOKEN_FILE']);
  if (process.env['ORCH_DATA_DIR']) candidates.push(resolve(process.env['ORCH_DATA_DIR'], 'web-access-token'));
  candidates.push(resolve(process.cwd(), 'workflow-orchestrator', '.orchestrator', 'web-access-token'));
  candidates.push(resolve(process.cwd(), '.orchestrator', 'web-access-token'));
  const moduleDir = typeof import.meta.dirname === 'string' ? import.meta.dirname : dirname(process.argv[1] ?? process.cwd());
  candidates.push(resolve(moduleDir, '..', '..', '.orchestrator', 'web-access-token'));
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) {
        const token = readFileSync(candidate, 'utf8').trim();
        if (token) return token;
      }
    } catch {
      // 继续尝试下一个候选路径
    }
  }
  return '';
}

interface HttpResult {
  status: number;
  json: any;
  text: string;
}

function requestJson(opts: CliOptions, path: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<HttpResult> {
  const url = new URL(path, `${opts.baseUrl}/`);
  const isHttps = url.protocol === 'https:';
  const client = isHttps ? https : http;
  const token = resolveToken(opts.token);
  const headers: Record<string, string> = {Accept: 'application/json'};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
  if (payload) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = String(payload.length);
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const req = client.request(
      {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        timeout: opts.timeoutMs,
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: any = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolvePromise({status: res.statusCode ?? 0, json, text});
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new CliError(`请求超时（>${opts.timeoutMs}ms）：${opts.baseUrl}${path}`));
    });
    req.on('error', error => {
      if (error instanceof CliError) {
        rejectPromise(error);
        return;
      }
      const code = (error as NodeJS.ErrnoException).code ?? '';
      rejectPromise(
        new CliError(
          `无法连接编排器 ${opts.baseUrl}${code ? `（${code}）` : ''}：请确认工作台已启动（npm run start:web），或设置 --base-url / ORCH_BASE_URL。`,
        ),
      );
    });
    req.end(payload);
  });
}

async function getJson(opts: CliOptions, path: string, allowStatus: number[] = []): Promise<HttpResult> {
  const res = await requestJson(opts, path);
  if (res.status === 401) {
    throw new CliError(
      '未授权（401）：访问令牌缺失或无效。请用 --token / ORCH_TOKEN 指定，或确认已从工作台数据目录读取 .orchestrator/web-access-token。',
    );
  }
  if (res.status >= 400 && !allowStatus.includes(res.status)) {
    const message = res.json?.error ?? res.json?.code ?? res.text.slice(0, 200);
    throw new CliError(`请求失败 HTTP ${res.status}：${path} — ${message}`);
  }
  return res;
}

async function postJson(opts: CliOptions, path: string, body: unknown, allowStatus: number[] = []): Promise<HttpResult> {
  const res = await requestJson(opts, path, 'POST', body);
  if (res.status === 401) {
    throw new CliError(
      '未授权（401）：访问令牌缺失或无效。请用 --token / ORCH_TOKEN 指定，或确认已从工作台数据目录读取 .orchestrator/web-access-token。',
    );
  }
  if (res.status >= 400 && !allowStatus.includes(res.status)) {
    const message = res.json?.error ?? res.json?.code ?? res.text.slice(0, 200);
    throw new CliError(`请求失败 HTTP ${res.status}：${path} — ${message}`);
  }
  return res;
}

function requestRaw(opts: CliOptions, path: string): Promise<{status: number; body: Buffer; contentType: string}> {
  const url = new URL(path, `${opts.baseUrl}/`);
  const isHttps = url.protocol === 'https:';
  const client = isHttps ? https : http;
  const token = resolveToken(opts.token);
  const headers: Record<string, string> = {Accept: '*/*'};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return new Promise((resolvePromise, rejectPromise) => {
    const req = client.request(
      {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers,
        timeout: Math.max(opts.timeoutMs, 120_000),
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks),
            contentType: String(res.headers['content-type'] ?? ''),
          });
        });
      },
    );
    req.on('timeout', () => req.destroy(new CliError(`下载超时：${opts.baseUrl}${path}`)));
    req.on('error', error => {
      if (error instanceof CliError) rejectPromise(error);
      else rejectPromise(new CliError(`无法连接编排器 ${opts.baseUrl}：${error.message}`));
    });
    req.end();
  });
}

function sleepMs(ms: number): Promise<void> {
  return new Promise<void>(resolveSleep => setTimeout(resolveSleep, ms));
}

// ---------------------------------------------------------------------------
// 文本排版（中文按 2 列宽度对齐）
// ---------------------------------------------------------------------------
function charWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code === 0) return 0;
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff)
  ) {
    return 2;
  }
  return 1;
}

function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += charWidth(ch);
  return width;
}

function padEnd(text: string, width: number): string {
  const diff = width - displayWidth(text);
  return diff > 0 ? text + ' '.repeat(diff) : text;
}

function padStart(text: string, width: number): string {
  const diff = width - displayWidth(text);
  return diff > 0 ? ' '.repeat(diff) + text : text;
}

function truncate(text: string, maxWidth: number): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (displayWidth(clean) <= maxWidth) return clean;
  let out = '';
  let width = 0;
  for (const ch of clean) {
    const w = charWidth(ch);
    if (width + w > maxWidth - 1) break;
    out += ch;
    width += w;
  }
  return `${out}…`;
}

function table(headers: string[], rows: string[][], align: Array<'l' | 'r'> = []): string {
  const widths = headers.map((h, i) => Math.max(displayWidth(h), ...rows.map(r => displayWidth(r[i] ?? ''))));
  const line = (cells: string[]): string =>
    cells
      .map((cell, i) => {
        const c = cell ?? '';
        return align[i] === 'r' ? padStart(c, widths[i]!) : padEnd(c, widths[i]!);
      })
      .join('  ')
      .trimEnd();
  return [line(headers), widths.map(w => '-'.repeat(w)).join('  '), ...rows.map(r => line(r))].join('\n');
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const text = String(iso);
  if (text.length >= 16) return `${text.slice(0, 10)} ${text.slice(11, 19)}Z`;
  return text;
}

function fmtDuration(startIso: string | null | undefined, endIso: string | null | undefined): string {
  if (!startIso) return '—';
  const start = Date.parse(startIso);
  const end = endIso ? Date.parse(endIso) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '—';
  const sec = Math.max(0, Math.round((end - start) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min < 60) return `${min}m${rem}s`;
  return `${Math.floor(min / 60)}h${min % 60}m`;
}

function num(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function output(opts: CliOptions, payload: any, human: () => string): void {
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(`${human()}\n`);
  }
}

function wrap(text: string, width: number, indent = ''): string {
  const paragraphs = String(text ?? '').split(/\r?\n/);
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (para.trim() === '') {
      lines.push('');
      continue;
    }
    let current = '';
    let w = 0;
    for (const ch of para) {
      const cw = charWidth(ch);
      if (w + cw > width && current) {
        lines.push(indent + current);
        current = ch === ' ' ? '' : ch;
        w = ch === ' ' ? 0 : cw;
      } else {
        current += ch;
        w += cw;
      }
    }
    if (current) lines.push(indent + current);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 命令实现
// ---------------------------------------------------------------------------
async function loadBootstrap(opts: CliOptions): Promise<any> {
  const res = await getJson(opts, '/api/bootstrap');
  if (!res.json || typeof res.json !== 'object') throw new CliError('编排器返回的 /api/bootstrap 不是有效 JSON');
  return res.json;
}

function findWorkflow(workflows: any[], ref: string): any {
  const key = ref.trim();
  if (!key) return null;
  const lower = key.toLowerCase();
  return (
    workflows.find(w => String(w.id).toLowerCase() === lower) ??
    workflows.find(w => String(w.code ?? '').toLowerCase() === lower) ??
    null
  );
}

function workflowByAny(bootstrap: any, ref: string): any {
  const found = findWorkflow(bootstrap.workflows ?? [], ref);
  if (found) return found;
  if (/^(wf-|wf_)/i.test(ref)) return {id: ref};
  return null;
}

async function cmdStatus(opts: CliOptions): Promise<number> {
  const [health, bootstrap] = await Promise.all([getJson(opts, '/api/health'), loadBootstrap(opts)]);
  const engine = await getJson(opts, '/api/agent-engine/health', [404, 500]);
  const workflowsByI = new Map<string, any>((bootstrap.workflows ?? []).map((w: any) => [w.id, w]));
  const runs: any[] = [...(bootstrap.runs ?? [])].sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')));
  const active = runs.filter(r => ['running', 'waiting_human', 'paused', 'queued'].includes(r.status));
  const infra = bootstrap.infraStatus ?? {};
  const slots = bootstrap.slots ?? {};
  const engineHealth = engine.status === 200 ? engine.json : null;
  const payload = {
    health: health.json,
    baseUrl: opts.baseUrl,
    daemonVersion: bootstrap.daemonVersion,
    startedAt: bootstrap.startedAt,
    engine: engineHealth,
    infraStatus: infra,
    slots,
    counts: {
      workspaces: (bootstrap.workspaces ?? []).length,
      workflows: (bootstrap.workflows ?? []).length,
      versions: (bootstrap.versions ?? []).length,
      runs: runs.length,
      activeRuns: active.length,
      openInterventions: (bootstrap.openInterventions ?? []).length,
      templates: (bootstrap.designSpecPresets ?? []).length,
    },
    activeRuns: active.map(r => ({id: r.id, workflow: workflowsByI.get(r.workflowId)?.code ?? r.workflowId, status: r.status, completedNodes: r.completedNodes, totalNodes: r.totalNodes, reworkCount: r.reworkCount})),
    recentRuns: runs.slice(0, 5).map(r => ({id: r.id, workflow: workflowsByI.get(r.workflowId)?.code ?? r.workflowId, status: r.status, runAt: r.startedAt})),
  };
  output(opts, payload, () => {
    const lines: string[] = [];
    lines.push(`编排器 v${health.json?.version ?? bootstrap.daemonVersion ?? '?'} · ${opts.baseUrl}`);
    lines.push(`健康检查: ${health.json?.ok ? 'ok' : '异常'} · 已运行 ${fmtDuration(bootstrap.startedAt, null)}（启动于 ${fmtTime(bootstrap.startedAt)}）`);
    if (engineHealth) {
      const cfg = engineHealth.config ?? {};
      lines.push(
        `执行引擎: ${engineHealth.available ? '可用' : '不可用'} · ${engineHealth.version ?? engineHealth.executable ?? '?'} · 模型 ${cfg.model ?? '—'} · 并发 ${cfg.concurrency ?? '—'} · 超时 ${Math.round(num(cfg.timeoutMs) / 1000)}s`,
      );
      if (engineHealth.reason) lines.push(`引擎说明: ${truncate(engineHealth.reason, 140)}`);
      lines.push(`执行命令: ${truncate(String(engineHealth.command ?? '—'), 140)}`);
    } else {
      lines.push(`执行引擎: 未提供 /api/agent-engine/health（HTTP ${engine.status}）`);
    }
    lines.push(
      `基础设施: opencode-go ${infra.opencodeGoConfigured ? '已配置' : '未配置'} · 默认模型 ${infra.defaultModel ?? '—'} · git ${infra.gitReady ? '就绪' : '不可用'} · 代理 ${infra.proxyConfigured ? '开' : '关'}`,
    );
    lines.push(
      `资源: 工作区 ${payload.counts.workspaces} · 工作流 ${payload.counts.workflows} · 版本 ${payload.counts.versions} · 运行 ${payload.counts.runs} · 待处理人工门禁 ${payload.counts.openInterventions} · 模板/案例 ${payload.counts.templates}`,
    );
    lines.push(`并发槽: ${num(slots.activeWorkerSlots)}/${num(slots.maxWorkerSlots)} 活动 · 排队 ${num(slots.queuedWorkerTasks)}`);
    if (active.length > 0) {
      lines.push('运行中:');
      for (const r of payload.activeRuns) lines.push(`  ${r.id}  ${r.workflow}  ${r.status}  ${num(r.completedNodes)}/${num(r.totalNodes)} 节点 · 返工 ${r.reworkCount}`);
    } else {
      lines.push('运行中: 无');
    }
    if (payload.recentRuns.length > 0) {
      lines.push('最近运行:');
      for (const r of payload.recentRuns) lines.push(`  ${r.id}  ${r.workflow}  ${r.status}  ${fmtTime(r.runAt)}`);
    }
    return lines.join('\n');
  });
  return 0;
}

async function cmdEngines(opts: CliOptions): Promise<number> {
  const local = detectCliAgents();
  let serverEngine: any = null;
  let serverReachable = true;
  try {
    const res = await getJson(opts, '/api/agent-engine/health', [404, 500]);
    serverEngine = res.status === 200 ? res.json : {available: false, reason: `HTTP ${res.status}`};
  } catch (error) {
    serverReachable = false;
    serverEngine = {available: false, reason: error instanceof Error ? error.message : String(error)};
  }
  const available = local.filter(item => item.available);
  const wrapped = local.filter(item => item.available && item.wrapper !== '—');
  const payload = {local, summary: {total: local.length, available: available.length, wrapped: wrapped.length}, serverReachable, serverEngine};
  output(opts, payload, () => {
    const lines: string[] = [];
    lines.push(`本机编码 CLI 探测（${local.length} 个候选 · 可用 ${available.length} · 有原生包装器且可用 ${wrapped.length}）:`);
    const rows = local.map(item => [
      item.id,
      item.available ? '可用' : '未安装',
      truncate(item.version || item.note || '—', 46),
      item.wrapper === '—' ? '—' : item.wrapper.replace(/^scripts\//, ''),
    ]);
    lines.push(table(['id', '状态', '版本', '包装器（ORCH_AGENT_CMD）'], rows));
    lines.push('');
    lines.push('接入方式：ORCH_AGENT_CMD=node <仓库>/scripts/<id>-cli-agent.mjs（opencode / claude / codex / gemini 有包装器；其余可作交互终端使用）');
    lines.push('');
    if (!serverReachable) {
      lines.push(`编排器当前执行引擎: 无法连接 ${opts.baseUrl}（${truncate(String(serverEngine?.reason ?? ''), 80)}）——仅显示本机探测结果`);
    } else if (serverEngine?.available) {
      const cfg = serverEngine.config ?? {};
      lines.push('编排器当前执行引擎:');
      lines.push(`  可用 · ${serverEngine.version ?? serverEngine.executable ?? '?'} · 模型 ${cfg.model ?? '—'} · 并发 ${cfg.concurrency ?? '—'} · 超时 ${Math.round(num(cfg.timeoutMs) / 1000)}s`);
      lines.push(`  命令: ${truncate(String(serverEngine.command ?? '—'), 120)}`);
    } else {
      lines.push(`编排器当前执行引擎: 不可用（${truncate(String(serverEngine?.reason ?? '未配置'), 100)}）`);
    }
    return lines.join('\n');
  });
  return 0;
}

function countSpec(markdown: string): {reqs: number; acs: number; modules: number} {
  const text = String(markdown ?? '');
  return {
    reqs: (text.match(/^-\s+\*\*(?:FR|NFR)-\d+\*\*/gm) ?? []).length,
    acs: (text.match(/^-\s+\*\*AC-\d+\*\*/gm) ?? []).length,
    modules: (text.match(/^-\s+\*\*[^*\n]+\*\*\s*\(`/gm) ?? []).length,
  };
}

async function cmdTemplates(opts: CliOptions): Promise<number> {
  const bootstrap = await loadBootstrap(opts);
  const presets: any[] = bootstrap.designSpecPresets ?? [];
  const rows = presets.map(p => {
    const c = countSpec(p.markdown);
    return {
      id: p.id,
      name: p.nameZh ?? p.nameEn ?? p.id,
      category: p.categoryZh ?? p.categoryEn ?? '',
      template: p.recommendedTemplate ?? '',
      reqs: c.reqs,
      acs: c.acs,
      modules: c.modules,
      markdownChars: String(p.markdown ?? '').length,
    };
  });
  output(opts, {templates: rows}, () => {
    if (rows.length === 0) return '没有内置模板/案例。';
    const body = rows.map(r => [r.id, truncate(r.name, 34), truncate(r.category, 22), r.template, String(r.reqs), String(r.acs), String(r.modules)]);
    return [
      `内置案例 / 模板库（${rows.length} 个）:`,
      table(['id', '名称', '分类', '推荐模板', 'FR/NFR', 'AC', '模块'], body, ['l', 'l', 'l', 'l', 'r', 'r', 'r']),
    ].join('\n');
  });
  return 0;
}

async function cmdWorkflows(opts: CliOptions): Promise<number> {
  const bootstrap = await loadBootstrap(opts);
  const workflows: any[] = [...(bootstrap.workflows ?? [])].sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
  const versions: any[] = bootstrap.versions ?? [];
  const rows = workflows.map(w => {
    const wfVersions = versions.filter(v => v.workflowId === w.id);
    const latest = wfVersions.sort((a, b) => num(b.versionNumber) - num(a.versionNumber))[0];
    return {
      id: w.id,
      code: w.code,
      title: w.title,
      status: w.status,
      currentVersionNumber: w.currentVersionNumber,
      latestVersionId: latest?.id ?? null,
      latestVersionTag: latest?.versionTag ?? null,
      permissionTier: w.permissionTier,
      maxReworkIterations: w.maxReworkIterations,
      updatedAt: w.updatedAt,
    };
  });
  output(opts, {workflows: rows}, () => {
    if (rows.length === 0) return '没有工作流。';
    const body = rows.map(r => [r.code, r.id, truncate(r.title, 40), r.status, r.latestVersionId ? `${r.latestVersionTag} (${r.latestVersionId})` : '—', r.permissionTier ?? '—', fmtTime(r.updatedAt)]);
    return table(['编号', 'id', '标题', '状态', '当前版本', '权限', '更新时间'], body);
  });
  return 0;
}

async function cmdWorkflow(opts: CliOptions): Promise<number> {
  const ref = opts.positionals[0];
  if (!ref) throw new CliError('用法：bpq workflow <id|code>', 2);
  const bootstrap = await loadBootstrap(opts);
  const found = workflowByAny(bootstrap, ref);
  if (!found) throw new CliError(`找不到工作流：${ref}（可用 bpq workflows 查看）`);
  const detailRes = await getJson(opts, `/api/workflows/${encodeURIComponent(found.id)}`);
  const detail = detailRes.json;
  const wf = detail.workflow ?? {};
  const gs = detail.goalSpec ?? {};
  const nodes: any[] = detail.nodes ?? [];
  const edges: any[] = detail.edges ?? [];
  const execNodes = nodes.filter(n => n.kind !== 'phase_container');
  const tasks = execNodes.filter(n => n.kind === 'task');
  const byKind: Record<string, number> = {};
  for (const n of execNodes) byKind[n.kind] = (byKind[n.kind] ?? 0) + 1;
  const byExecutor: Record<string, number> = {};
  for (const n of execNodes) byExecutor[n.executorKind] = (byExecutor[n.executorKind] ?? 0) + 1;
  const versions: any[] = detail.versions ?? [];
  const currentVersion = versions.sort((a, b) => num(b.versionNumber) - num(a.versionNumber))[0];
  const validation = detail.validation ?? {};
  const payload = {
    workflow: wf,
    goal: {title: gs.title, requirements: (gs.requirements ?? []).length, acceptanceCriteria: (gs.acceptanceCriteria ?? []).length},
    stats: {nodes: nodes.length, execNodes: execNodes.length, tasks: tasks.length, edges: edges.length, byKind, byExecutor},
    validation: {valid: validation.valid, errorCount: validation.errorCount, warningCount: validation.warningCount, infoCount: validation.infoCount},
    latestTrial: detail.latestTrial ?? null,
    currentVersion: currentVersion ?? null,
    acceptanceCriteria: (gs.acceptanceCriteria ?? []).map((a: any) => ({code: a.code, label: a.label ?? a.criterion, verifyCommand: a.verifyCommand})),
    requirements: (gs.requirements ?? []).map((r: any) => ({code: r.code, title: r.title})),
    nodes: execNodes.map(n => ({code: n.code, kind: n.kind, executorKind: n.executorKind, capabilityId: n.capabilityId, title: n.title, fileScope: n.fileScope, requirementRefs: n.requirementRefs, gateCommand: n.gateCommand})),
  };
  output(opts, payload, () => {
    const lines: string[] = [];
    lines.push(`${wf.code ?? '?'} · ${truncate(String(wf.title ?? ''), 80)}`);
    lines.push(`工作流 ${wf.id} · 状态 ${wf.status ?? '—'} · 当前版本 ${wf.currentVersionNumber != null ? `v${wf.currentVersionNumber}` : '—'}${currentVersion ? ` (${currentVersion.id})` : ''} · 权限 ${wf.permissionTier ?? '—'} · 最大返工 ${wf.maxReworkIterations ?? '—'}`);
    lines.push(`目标: ${truncate(String(gs.goal ?? wf.description ?? ''), 150)}`);
    const kindText = Object.entries(byKind).map(([k, v]) => `${k} ${v}`).join(' / ');
    const execText = Object.entries(byExecutor).map(([k, v]) => `${k} ${v}`).join(' / ');
    lines.push(`规模: 需求 ${payload.goal.requirements} · 验收标准 ${payload.goal.acceptanceCriteria} · 节点 ${nodes.length}（可执行 ${execNodes.length}：${kindText}）· 边 ${edges.length}`);
    lines.push(`执行线程: ${execText}`);
    lines.push(`校验: ${validation.valid ? '通过' : '未通过'}（错误 ${validation.errorCount ?? 0} · 警告 ${validation.warningCount ?? 0} · 提示 ${validation.infoCount ?? 0}）· 试运行: ${detail.latestTrial ? (detail.latestTrial.passed ? '通过' : '未通过') : '未试运行'}`);
    if (payload.acceptanceCriteria.length > 0) {
      lines.push('验收标准:');
      for (const ac of payload.acceptanceCriteria) {
        lines.push(`  ${padEnd(ac.code ?? '', 7)} ${truncate(String(ac.label ?? ''), 76)} → ${ac.verifyCommand ?? '—'}`);
      }
    }
    if (tasks.length > 0) {
      lines.push('任务节点:');
      const rows = tasks.map(n => [
        n.code ?? '',
        n.executorKind ?? '',
        n.capabilityId ?? '',
        truncate(String(n.title ?? ''), 46),
        String((n.requirementRefs ?? []).length),
        (n.fileScope ?? []).length > 0 ? truncate((n.fileScope ?? []).join(','), 28) : '—',
      ]);
      lines.push(table(['code', 'executor', 'capability', '标题', 'reqs', 'fileScope'], rows, ['l', 'l', 'l', 'l', 'r', 'l']).split('\n').map(l => `  ${l}`).join('\n'));
    }
    return lines.join('\n');
  });
  return 0;
}

async function cmdRuns(opts: CliOptions): Promise<number> {
  const bootstrap = await loadBootstrap(opts);
  const wfById = new Map<string, any>((bootstrap.workflows ?? []).map((w: any) => [w.id, w]));
  const runs: any[] = [...(bootstrap.runs ?? [])].sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? ''))).slice(0, opts.limit);
  const rows = runs.map(r => ({
    id: r.id,
    workflowId: r.workflowId,
    workflow: wfById.get(r.workflowId)?.code ?? r.workflowId,
    title: r.title,
    versionTag: r.versionTag,
    status: r.status,
    completedNodes: r.completedNodes,
    totalNodes: r.totalNodes,
    failedNodes: r.failedNodes,
    skippedNodes: r.skippedNodes,
    reworkCount: r.reworkCount,
    maxReworkIterations: r.maxReworkIterations,
    spentUsd: r.spentUsd,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
  }));
  output(opts, {runs: rows}, () => {
    if (rows.length === 0) return '还没有运行记录。';
    const body = rows.map(r => [
      r.id,
      r.workflow,
      r.versionTag ?? '—',
      r.status,
      `${num(r.completedNodes)}/${num(r.totalNodes)}`,
      `${num(r.reworkCount)}/${num(r.maxReworkIterations)}`,
      `$${num(r.spentUsd).toFixed(2)}`,
      fmtTime(r.startedAt),
      r.finishedAt ? fmtDuration(r.startedAt, r.finishedAt) : '进行中',
    ]);
    return table(['runId', '工作流', '版本', '状态', '进度', '返工', '花费', '开始(UTC)', '耗时'], body, ['l', 'l', 'l', 'l', 'r', 'r', 'r', 'l', 'r']);
  });
  return 0;
}

async function cmdRun(opts: CliOptions): Promise<number> {
  const runId = opts.positionals[0];
  if (!runId) throw new CliError('用法：bpq run <runId>', 2);
  const detail = (await getJson(opts, `/api/runs/${encodeURIComponent(runId)}`)).json;
  if (!detail?.run) throw new CliError(`运行不存在：${runId}`);
  const run = detail.run;
  const nodes: any[] = detail.nodes ?? [];
  const attempts: any[] = detail.attempts ?? [];
  const interventions: any[] = detail.interventions ?? [];
  const wf = detail.version?.goalSpec ? null : null;
  const execNodes = nodes.filter(n => !['phase_container', 'phase'].includes(n.kind));
  const agentAttempts = attempts.filter(a => a.executorKind === 'agent-coder' || a.executorKind === 'agent' || a.executorKind === 'tool');
  const payload = {
    run,
    version: detail.version ? {id: detail.version.id, versionTag: detail.version.versionTag, label: detail.version.label} : null,
    nodes: execNodes.map(n => ({code: n.code, kind: n.kind, executorKind: n.executorKind, capabilityId: n.capabilityId, status: n.status, attemptCount: n.attemptCount, outputSummary: n.outputSummary})),
    attempts: attempts.map(a => ({nodeCode: a.nodeCode, attemptNumber: a.attemptNumber, executorKind: a.executorKind, model: a.model, status: a.status, exitCode: a.exitCode, durationSec: a.durationSec, inputTokens: a.inputTokens, outputTokens: a.outputTokens, costUsd: a.costUsd, errorMessage: a.errorMessage})),
    interventions: interventions.map(i => ({id: i.id, kind: i.kind, status: i.status, question: i.question, resolution: i.resolution, nodeId: i.nodeId})),
  };
  output(opts, payload, () => {
    const lines: string[] = [];
    lines.push(`${run.id} · ${run.title ?? ''} · ${run.status}${run.finishedAt ? '' : '（进行中）'}`);
    lines.push(`工作流 ${run.workflowId} · 版本 ${run.versionTag} (${run.versionId}) · 权限 ${run.permissionTier} · 返工 ${num(run.reworkCount)}/${num(run.maxReworkIterations)} · 最大进度节点 ${num(run.totalNodes)}`);
    lines.push(`节点: 完成 ${num(run.completedNodes)} · 失败 ${num(run.failedNodes)} · 跳过 ${num(run.skippedNodes)} · 进行中 ${execNodes.filter(n => n.status === 'running').length} · 待执行 ${execNodes.filter(n => n.status === 'pending').length}`);
    lines.push(`花费: $${num(run.spentUsd).toFixed(4)} / 预算 $${num(run.budgetUsdLimit).toFixed(2)} · tokens in ${num(run.inputTokens)} / cached ${num(run.cachedTokens)} / out ${num(run.outputTokens)}`);
    lines.push(`时间: ${fmtTime(run.startedAt)} → ${run.finishedAt ? fmtTime(run.finishedAt) : '进行中'}（${fmtDuration(run.startedAt, run.finishedAt)}）`);
    lines.push(`工作树: ${run.worktreePath ?? '—'} · 基线 ${String(run.baseCommitSha ?? '—').slice(0, 10)} · 分支 ${run.gitBranch ?? '—'}`);
    const okAttempts = agentAttempts.filter(a => a.status === 'succeeded').length;
    const avgDur = agentAttempts.length > 0 ? Math.round(agentAttempts.reduce((s, a) => s + num(a.durationSec), 0) / agentAttempts.length) : 0;
    lines.push(`执行尝试: ${agentAttempts.length} 次（成功 ${okAttempts} · 失败/其他 ${agentAttempts.length - okAttempts}）· 平均 ${avgDur}s`);
    if (execNodes.length > 0) {
      lines.push('节点:');
      const rows = execNodes.map(n => [
        n.code ?? '',
        n.kind ?? '',
        n.executorKind ?? '',
        n.status ?? '',
        String(num(n.attemptCount)),
        truncate(String(n.outputSummary ?? ''), 64),
      ]);
      lines.push(table(['code', 'kind', 'executor', 'status', 'att', 'outputSummary'], rows, ['l', 'l', 'l', 'l', 'r', 'l']).split('\n').map(l => `  ${l}`).join('\n'));
    }
    if (interventions.length > 0) {
      lines.push('人工门禁 / 干预:');
      for (const i of interventions) lines.push(`  ${i.id}  ${i.kind}  ${i.status}  ${truncate(String(i.question ?? ''), 48)}${i.resolution ? ` → ${truncate(String(i.resolution), 48)}` : ''}`);
    } else {
      lines.push('人工门禁 / 干预: 无');
    }
    return lines.join('\n');
  });
  return 0;
}

async function loadGate(opts: CliOptions, runId: string): Promise<{detail: any; manifest: any; manifestStatus: number}> {
  const detail = (await getJson(opts, `/api/runs/${encodeURIComponent(runId)}`)).json;
  if (!detail?.run) throw new CliError(`运行不存在：${runId}`);
  const m = await getJson(opts, `/api/runs/${encodeURIComponent(runId)}/product/manifest`, [404]);
  return {detail, manifest: m.status === 200 ? m.json : null, manifestStatus: m.status};
}

function gateVerdict(detail: any, manifest: any): {ok: boolean; reasons: string[]} {
  const reasons: string[] = [];
  const run = detail.run ?? {};
  if (run.status !== 'succeeded') reasons.push(`运行状态为 ${run.status}`);
  const nodes: any[] = detail.nodes ?? [];
  const gateNodes = nodes.filter(n => n.kind === 'gate_shell' || n.kind === 'selfcheck');
  for (const n of gateNodes) {
    if (n.status !== 'succeeded') reasons.push(`门禁节点 ${n.code} 状态为 ${n.status}`);
  }
  if (manifest) {
    const acs: any[] = manifest.acResults ?? [];
    const failed = acs.filter(a => a.status !== 'passed');
    if (failed.length > 0) reasons.push(`AC 未通过 ${failed.length} 条：${failed.map(a => a.id ?? a.criterion).join(', ').slice(0, 120)}`);
    for (const n of gateNodes) {
      const summary = String(n.outputSummary ?? '');
      if (/独立浏览器验收失败/.test(summary)) reasons.push(`独立浏览器门禁失败（${n.code}）`);
    }
  }
  return {ok: reasons.length === 0, reasons};
}

async function cmdGate(opts: CliOptions): Promise<number> {
  const runId = opts.positionals[0];
  if (!runId) throw new CliError('用法：bpq gate <runId>', 2);
  const {detail, manifest, manifestStatus} = await loadGate(opts, runId);
  const run = detail.run;
  const nodes: any[] = detail.nodes ?? [];
  const attempts: any[] = detail.attempts ?? [];
  const gateNodes = nodes.filter(n => n.kind === 'gate_shell' || n.kind === 'selfcheck');
  const verdict = gateVerdict(detail, manifest);
  const browserText = gateNodes
    .map(n => String(n.outputSummary ?? ''))
    .find(t => t.includes('独立浏览器')) ?? '';
  const browserPassed = browserText ? /独立浏览器验收通过/.test(browserText) : null;
  const payload = {
    runId: run.id,
    workflowId: run.workflowId,
    status: run.status,
    versionTag: run.versionTag,
    reworkCount: run.reworkCount,
    spentUsd: run.spentUsd,
    gateNodes: gateNodes.map(n => ({code: n.code, kind: n.kind, status: n.status, attemptCount: n.attemptCount, outputSummary: n.outputSummary})),
    gateAttempts: attempts.filter(a => gateNodes.some(n => n.id === a.nodeId)).map(a => ({nodeCode: a.nodeCode, attemptNumber: a.attemptNumber, executorKind: a.executorKind, status: a.status, exitCode: a.exitCode, durationSec: a.durationSec})),
    browserGate: browserPassed === null ? null : {passed: browserPassed, evidence: truncate(browserText, 200)},
    manifest: manifest
      ? {
          status: manifestStatus,
          fileCount: manifest.fileCount,
          totalBytes: manifest.totalBytes,
          generatedAt: manifest.generatedAt,
          acResults: (manifest.acResults ?? []).map((a: any) => ({id: a.id, criterion: a.criterion, status: a.status, gateCommand: a.gateCommand})),
          tasks: (manifest.tasks ?? []).length,
          failedTasks: (manifest.tasks ?? []).filter((t: any) => t.status !== 'succeeded').map((t: any) => t.code),
        }
      : {status: manifestStatus, available: false},
    verdict,
  };
  output(opts, payload, () => {
    const lines: string[] = [];
    lines.push(`门禁 · ${run.id}（${run.title ?? ''}）· 运行状态 ${run.status} · 返工 ${num(run.reworkCount)}`);
    for (const n of gateNodes) {
      lines.push('');
      lines.push(`[${n.code}] ${n.kind} · ${n.status} · 尝试 ${num(n.attemptCount)} · 摘要:`);
      lines.push(wrap(String(n.outputSummary ?? '（无摘要）'), 110, '  '));
    }
    lines.push('');
    if (browserPassed !== null) {
      lines.push(`独立浏览器门禁: ${browserPassed ? '通过' : '失败'}（来自门禁摘要）`);
    } else {
      lines.push('独立浏览器门禁: 摘要中未记录');
    }
    if (manifest) {
      lines.push(`产物快照: ${num(manifest.fileCount)} 个文件 · ${num(manifest.totalBytes)} 字节 · 生成于 ${fmtTime(manifest.generatedAt)}`);
      const acs: any[] = manifest.acResults ?? [];
      if (acs.length > 0) {
        lines.push(`AC 验收（${acs.filter(a => a.status === 'passed').length}/${acs.length} 通过）:`);
        const rows = acs.map(a => [String(a.id ?? '').padEnd(6).trim(), a.status === 'passed' ? '通过' : String(a.status ?? '未通过'), truncate(String(a.criterion ?? ''), 40), truncate(String(a.gateCommand ?? ''), 44)]);
        lines.push(table(['id', '结果', '验收标准', '命令'], rows).split('\n').map(l => `  ${l}`).join('\n'));
      }
    } else {
      lines.push(`产物快照: 尚未生成（HTTP ${manifestStatus}）`);
    }
    lines.push('');
    lines.push(`门禁判定: ${verdict.ok ? '通过' : `未通过（${verdict.reasons.join('；')}）`}`);
    return lines.join('\n');
  });
  return verdict.ok ? 0 : 1;
}

async function cmdReport(opts: CliOptions): Promise<number> {
  const runId = opts.positionals[0];
  if (!runId) throw new CliError('用法：bpq report <runId> [--out FILE]', 2);
  const {detail, manifest, manifestStatus} = await loadGate(opts, runId);
  const run = detail.run;
  const nodes: any[] = detail.nodes ?? [];
  const attempts: any[] = detail.attempts ?? [];
  const interventions: any[] = detail.interventions ?? [];
  const gateNodes = nodes.filter(n => n.kind === 'gate_shell' || n.kind === 'selfcheck');
  const verdict = gateVerdict(detail, manifest);
  const browserText = gateNodes.map(n => String(n.outputSummary ?? '')).find(t => t.includes('独立浏览器')) ?? '';
  const md: string[] = [];
  md.push(`# 验收报告 · ${run.id}（${run.title ?? ''}）`, '');
  md.push(`- 生成时间：${new Date().toISOString()}（\`bpq report\`）`);
  md.push(`- 工作流：${run.workflowId} · 版本 ${run.versionTag}（${run.versionId}）· 权限 ${run.permissionTier}`);
  md.push(`- 运行状态：**${run.status}** · 返工 ${num(run.reworkCount)}/${num(run.maxReworkIterations)} · 花费 $${num(run.spentUsd).toFixed(4)} / 预算 $${num(run.budgetUsdLimit).toFixed(2)}`);
  md.push(`- 时间：${fmtTime(run.startedAt)} → ${run.finishedAt ? fmtTime(run.finishedAt) : '进行中'}（${fmtDuration(run.startedAt, run.finishedAt)}）`);
  md.push(`- tokens：input ${num(run.inputTokens)} · cached ${num(run.cachedTokens)} · output ${num(run.outputTokens)}`);
  md.push(`- 工作树：\`${run.worktreePath ?? '—'}\` · 基线 \`${String(run.baseCommitSha ?? '—').slice(0, 12)}\` · 分支 \`${run.gitBranch ?? '—'}\``);
  md.push(`- 门禁判定：**${verdict.ok ? '通过' : `未通过（${verdict.reasons.join('；')}）`}**`);
  md.push('');
  md.push('## 1 · 门禁结果', '');
  for (const n of gateNodes) {
    md.push(`### ${n.code}（${n.kind}）· ${n.status} · 尝试 ${num(n.attemptCount)}`, '');
    md.push('```text');
    md.push(String(n.outputSummary ?? '（无摘要）').slice(0, 1600));
    md.push('```', '');
  }
  if (browserText) md.push(`- 独立浏览器门禁：${/独立浏览器验收通过/.test(browserText) ? '通过' : '失败'}`, '');
  if (manifest) {
    md.push(`- 产物快照：${num(manifest.fileCount)} 个文件 · ${num(manifest.totalBytes)} 字节 · 生成于 ${fmtTime(manifest.generatedAt)}`, '');
    const acs: any[] = manifest.acResults ?? [];
    if (acs.length > 0) {
      md.push(`### AC 验收（${acs.filter(a => a.status === 'passed').length}/${acs.length} 通过）`, '');
      md.push('| 编号 | 结果 | 验收标准 | 命令 |', '| --- | --- | --- | --- |');
      for (const a of acs) md.push(`| ${a.id ?? ''} | ${a.status === 'passed' ? '通过' : String(a.status ?? '未通过')} | ${String(a.criterion ?? '').replaceAll('|', '\\|').slice(0, 120)} | \`${String(a.gateCommand ?? '').replaceAll('|', '\\|')}\` |`);
      md.push('');
    }
  } else {
    md.push(`- 产物快照：尚未生成（HTTP ${manifestStatus}）`, '');
  }
  md.push('## 2 · 节点执行', '');
  md.push('| 节点 | 类型 | 执行线程 | 状态 | 尝试 | 摘要 |', '| --- | --- | --- | --- | --- | --- |');
  for (const n of nodes.filter(n => n.kind !== 'phase_container')) {
    md.push(`| \`${n.code}\` | ${n.kind} | ${n.executorKind} | ${n.status} | ${num(n.attemptCount)} | ${String(n.outputSummary ?? '').replace(/\s+/g, ' ').replaceAll('|', '\\|').slice(0, 90)} |`);
  }
  md.push('');
  md.push('## 3 · 智能体 / 工具尝试明细', '');
  md.push('| 节点 | # | 执行线程 | 模型 | 状态 | 退出码 | 耗时(s) | tokens(in/out) | 花费($) | 错误 |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const a of attempts.filter(a => ['agent-coder', 'agent', 'tool'].includes(a.executorKind))) {
    md.push(`| \`${a.nodeCode}\` | ${a.attemptNumber} | ${a.executorKind} | ${a.model || '—'} | ${a.status} | ${a.exitCode ?? '—'} | ${Math.round(num(a.durationSec))} | ${num(a.inputTokens)}/${num(a.outputTokens)} | ${num(a.costUsd).toFixed(4)} | ${String(a.errorMessage ?? '').replace(/\s+/g, ' ').replaceAll('|', '\\|').slice(0, 80)} |`);
  }
  md.push('');
  md.push('## 4 · 人工门禁与干预', '');
  if (interventions.length === 0) md.push('- 无');
  for (const i of interventions) md.push(`- \`${i.id}\` · ${i.kind} · ${i.status} · ${String(i.question ?? '').replace(/\s+/g, ' ').slice(0, 120)}${i.resolution ? ` → ${String(i.resolution).slice(0, 120)}` : ''}`);
  md.push('');
  const markdown = md.join('\n');
  if (opts.json) {
    output(opts, {runId: run.id, status: run.status, verdict, markdown}, () => markdown);
  } else if (opts.out) {
    writeFileSync(resolve(process.cwd(), opts.out), markdown, 'utf8');
    process.stdout.write(`已写入 ${resolve(process.cwd(), opts.out)}（${markdown.length} 字符）\n`);
  } else {
    process.stdout.write(`${markdown}\n`);
  }
  return 0;
}

function resolveBenchmarkDir(opts: CliOptions): string {
  if (opts.benchDir) {
    const explicit = resolve(process.cwd(), opts.benchDir);
    if (existsSync(resolve(explicit, 'vbench-v2.json'))) return explicit;
    throw new CliError(`--dir 指定的目录里没有 vbench-v2.json：${explicit}`, 1);
  }
  const candidates: string[] = [];
  candidates.push(resolve(process.cwd(), 'benchmark', 'results'));
  candidates.push(resolve(process.cwd(), 'workflow-orchestrator', '..', 'benchmark', 'results'));
  const moduleDir = typeof import.meta.dirname === 'string' ? import.meta.dirname : dirname(process.argv[1] ?? process.cwd());
  candidates.push(resolve(moduleDir, '..', '..', 'benchmark', 'results'));
  candidates.push(resolve(moduleDir, '..', '..', '..', 'benchmark', 'results'));
  for (const dir of candidates) {
    if (existsSync(resolve(dir, 'vbench-v2.json'))) return dir;
  }
  throw new CliError('找不到 V-Bench 结果 vbench-v2.json（可用 --dir <benchmark/results 目录> 或环境变量 BPQ_BENCH_DIR 指定）', 1);
}

function cmdBench(opts: CliOptions): number {
  const dir = resolveBenchmarkDir(opts);
  const file = resolve(dir, 'vbench-v2.json');
  let data: any;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new CliError(`无法解析 ${file}：${error instanceof Error ? error.message : String(error)}`, 1);
  }
  const totals = data.totals ?? {};
  const suites: any[] = Array.isArray(data.suites) ? data.suites : [];
  const clean = num(totals.missed) === 0 && num(totals.falsePositives) === 0;
  const human = (): string => {
    const lines: string[] = [];
    lines.push(`V-Bench 三评估轴结果 · ${data.benchmark ?? '编排器 V-Bench'} · ${fmtTime(data.generatedAt)}`);
    lines.push(`来源: ${file}`);
    lines.push(`总览: ${num(totals.suites)} 套件 · ${num(totals.mutants)} 突变体（种子缺陷 ${num(totals.defects)} + 对照 ${num(totals.controls)}）`);
    lines.push(`检出: ${num(totals.caughtEither)}/${num(totals.defects)} · 漏检 ${num(totals.missed)} · 对照通过 ${num(totals.controlsOk)}/${num(totals.controls)} · 误报 ${num(totals.falsePositives)} · 判定 ${clean ? 'PASS' : 'FAIL'}`);
    lines.push('');
    const rows = suites.map(s => {
      const sm = s.summary ?? {};
      const kind = s.kind === 'preflight' ? 'preflight' : 'product';
      return [
        String(s.id ?? '—'),
        kind,
        String(num(sm.defects?.total)),
        `${num(sm.defects?.caughtEither)}/${num(sm.defects?.total)}`,
        `${num(sm.controls?.ok)}/${num(sm.controls?.total)}`,
        String(num(sm.controls?.falsePositives)),
        `${num(sm.totalDurationSec)}s`,
      ];
    });
    lines.push(table(['套件', '类型', '缺陷', '检出', '对照', '误报', '用时'], rows, ['l', 'l', 'r', 'r', 'r', 'r', 'r']));
    if (totals.products !== undefined) {
      lines.push('');
      lines.push(`两真实产物分层（AC 测试层 × 独立浏览器门禁）: 种子缺陷 ${num(totals.productDefects)} · 测试层 ${num(totals.caughtByTests)} · 浏览器门禁 ${num(totals.caughtByBrowser)} · 两层均检出 ${num(totals.caughtByBoth)} · 仅测试 ${num(totals.testsOnly)} · 仅门禁 ${num(totals.browserOnly)}`);
    }
    const ablation = data.ablation && typeof data.ablation === 'object' ? Object.entries(data.ablation) : [];
    if (ablation.length > 0) {
      lines.push('');
      lines.push('三配置消融（仅 AC 测试层 / 仅独立浏览器门禁 / 两层组合）:');
      for (const [id, configs] of ablation) {
        const list = Array.isArray(configs) ? configs : [];
        lines.push(`  ${id}: ${list.map((c: any) => `${c.id} ${c.caught}/${c.total}`).join(' · ')}`);
      }
    }
    return `${lines.join('\n')}\n`;
  };
  output(opts, data, human);
  return clean ? 0 : 1;
}

async function cmdExtensions(opts: CliOptions): Promise<number> {
  const sub = (opts.positionals[0] ?? '').toLowerCase();
  if (sub === 'run') {
    const ids = opts.positionals.slice(1);
    const dir = resolve(opts.benchDir || process.cwd());
    const body: Record<string, unknown> = {dir};
    if (ids.length > 0) body['ids'] = ids;
    const res = await postJson(opts, '/api/extensions/run', body);
    const data = res.json ?? {};
    const summary = data.summary ?? {};
    const results: any[] = Array.isArray(data.results) ? data.results : [];
    const hardFail = num(summary.blockers) > 0 || num(summary.failed) > 0;
    const verdict = hardFail ? 'BLOCKED' : num(summary.majors) > 0 ? 'WARN' : 'PASS';
    const human = (): string => {
      const lines: string[] = [];
      lines.push(`扩展审计 · ${fmtTime(data.ranAt)} · 目录: ${data.dir ?? dir}`);
      lines.push(`执行: ${num(summary.extensions)} 个插件（成功 ${num(summary.succeeded)} · 失败 ${num(summary.failed)}）· 用时 ${num(summary.durationMs)}ms`);
      lines.push(`发现: ${num(summary.findings)} 条（阻断 ${num(summary.blockers)} / 严重 ${num(summary.majors)} / 轻微 ${num(summary.minors)} / 提示 ${num(summary.infos)}）· 判定 ${verdict}`);
      for (const r of results) {
        const findings: any[] = Array.isArray(r.findings) ? r.findings : [];
        lines.push('');
        lines.push(`${r.ok ? '✓' : '✗'} ${r.extensionId} · ${r.name} [${r.category}] — ${findings.length} 条 · ${num(r.durationMs)}ms${r.ok ? '' : ` · 失败: ${r.error ?? ''}`}`);
        for (const f of findings) {
          const loc = f.path ? ` · ${f.path}${f.line ? `:${f.line}` : ''}` : '';
          lines.push(`  [${f.severity}] ${f.rule}${loc} — ${f.message}`);
          if (f.hint) lines.push(`      提示: ${f.hint}`);
        }
      }
      return `${lines.join('\n')}\n`;
    };
    output(opts, data, human);
    return verdict === 'PASS' ? 0 : 1;
  }
  if (sub && sub !== 'list') {
    throw new CliError(`未知子命令：bpq extensions ${opts.positionals[0]}（用法：bpq extensions [run [id...] [--dir DIR]]）`, 2);
  }
  const res = await getJson(opts, '/api/extensions');
  const data = res.json ?? {};
  const summary = data.summary ?? {};
  const extensions: any[] = Array.isArray(data.extensions) ? data.extensions : [];
  const issues: any[] = Array.isArray(data.issues) ? data.issues : [];
  const human = (): string => {
    const lines: string[] = [];
    lines.push(`扩展注册中心 · ${num(summary.total)} 个插件（已启用 ${num(summary.enabled)}）· 目录: ${data.pluginsDir ?? '—'}`);
    const cats = (summary.categories ?? {}) as Record<string, number>;
    lines.push(`分类: ${Object.entries(cats).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
    lines.push(table(['状态', '分类', 'id', '名称', '版本', '标签'], extensions.map(e => [
      e.enabled ? '启用' : '停用',
      String(e.category ?? '—'),
      String(e.id ?? '—'),
      truncate(String(e.name ?? ''), 26),
      `v${String(e.version ?? '—')}`,
      (Array.isArray(e.tags) ? e.tags : []).join('/'),
    ])));
    if (issues.length > 0) {
      lines.push('');
      lines.push(`插件清单问题（${issues.length}）:`);
      for (const issue of issues) lines.push(`  - ${issue.dir}: ${issue.error}`);
    }
    lines.push('');
    lines.push('执行审计: bpq extensions run [id...] [--dir DIR]');
    return `${lines.join('\n')}\n`;
  };
  output(opts, data, human);
  return 0;
}

async function cmdPresets(opts: CliOptions): Promise<number> {
  const res = await getJson(opts, '/api/api-presets');
  const data = res.json ?? {};
  const presets: any[] = Array.isArray(data.presets) ? data.presets : [];
  const summary = data.summary ?? {};
  const wanted = (opts.positionals[0] ?? '').trim().toLowerCase();
  if (wanted) {
    const preset = presets.find(p => String(p.id ?? '').toLowerCase() === wanted);
    if (!preset) throw new CliError(`未知 API 预设：${opts.positionals[0]}（bpq presets 查看全部 id）`, 1);
    const human = (): string => {
      const lines: string[] = [];
      lines.push(`${preset.id} · ${preset.name}`);
      lines.push(`协议: ${preset.protocol} · 区域: ${preset.region} · 默认模型: ${preset.defaultModel}`);
      lines.push(`Base URL: ${preset.baseUrl}`);
      lines.push(`密钥环境变量: ${(preset.envKeys ?? []).join(', ') || '—（本地无需密钥）'}`);
      lines.push(`候选模型: ${(preset.models ?? []).map((m: any) => `${m.id}（${m.tier}）`).join(' · ')}`);
      if (preset.notes) lines.push(`说明: ${preset.notes}`);
      return `${lines.join('\n')}\n`;
    };
    output(opts, preset, human);
    return 0;
  }
  const human = (): string => {
    const lines: string[] = [];
    lines.push(`API 预设目录 · ${num(summary.total)} 个预设 · 模型 ${num(summary.models)} · 本地 ${num(summary.local)}`);
    const proto = (summary.protocols ?? {}) as Record<string, number>;
    lines.push(`协议: ${Object.entries(proto).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
    lines.push(table(['id', '名称', '协议', '区域', '默认模型', '密钥环境变量'], presets.map(p => [
      String(p.id ?? '—'),
      truncate(String(p.name ?? ''), 24),
      String(p.protocol ?? '—'),
      String(p.region ?? '—'),
      truncate(String(p.defaultModel ?? ''), 26),
      (Array.isArray(p.envKeys) ? p.envKeys : []).join(',') || '—',
    ])));
    lines.push('');
    lines.push('查看单个预设详情: bpq presets <id>');
    return `${lines.join('\n')}\n`;
  };
  output(opts, data, human);
  return 0;
}

async function cmdSkills(opts: CliOptions): Promise<number> {
  const res = await getJson(opts, '/api/skills');
  const data = res.json ?? {};
  const skills: any[] = Array.isArray(data.skills) ? data.skills : [];
  const human = (): string => {
    const lines: string[] = [];
    lines.push(`技能库 · ${skills.length} 条`);
    lines.push(table(['分类', 'slug', '标题', '使用', '稳定(h)'], skills.map(s => [
      String(s.category ?? '—'),
      String(s.slug ?? '—'),
      truncate(String(s.title ?? ''), 30),
      String(num(s.timesUsed)),
      String(num(s.stabilityHours)),
    ]), ['l', 'l', 'l', 'r', 'r']));
    return `${lines.join('\n')}\n`;
  };
  output(opts, data, human);
  return 0;
}

function deriveTitle(markdown: string): string {
  const heading = /^#\s+(.+)$/mu.exec(markdown);
  return heading?.[1]?.trim() || '一键整案';
}

async function cmdRunCase(opts: CliOptions): Promise<number> {
  const specArg = opts.positionals[0];
  if (!specArg) {
    throw new CliError('用法：bpq run-case <spec.md> (--workspace <id|名称> | --workspace-root <git目录>) [选项]', 2);
  }
  const specPath = resolve(specArg);
  if (!existsSync(specPath)) throw new CliError(`找不到规格文件：${specPath}`);
  const markdown = readFileSync(specPath, 'utf8');
  const title = opts.title.trim() || deriveTitle(markdown);

  let workspaceId = '';
  let workspace: any = null;
  if (opts.workspace) {
    const boot = await loadBootstrap(opts);
    workspace = (boot.workspaces ?? []).find((item: any) =>
      item.id === opts.workspace || item.name === opts.workspace,
    );
    if (!workspace) throw new CliError(`找不到工作区：${opts.workspace}（可用 bpq status 或 API /api/bootstrap 查看）`);
    workspaceId = String(workspace.id);
  } else if (opts.workspaceRoot) {
    const root = resolve(opts.workspaceRoot);
    if (!existsSync(join(root, '.git'))) {
      throw new CliError(`--workspace-root 必须指向已初始化 git 的目录（缺少 .git）：${root}`);
    }
    const created = await postJson(opts, '/api/workspaces', {
      name: opts.workspaceName.trim() || `run-case · ${title}`,
      rootPath: root.replaceAll('\\', '/'),
      defaultBranch: 'main',
      verifyCommand: opts.verify.trim() || 'node --test',
    });
    workspace = created.json?.workspace;
    workspaceId = String(workspace?.id ?? '');
    if (!workspaceId) throw new CliError('创建工作区失败：响应缺少 workspace.id');
  } else {
    throw new CliError('请指定 --workspace-root <git目录>（新建工作区）或 --workspace <id|名称>（复用已有工作区）', 2);
  }

  const verifyCommand = opts.verify.trim() || String(workspace.verifyCommand ?? '').trim() || 'node --test';
  process.stderr.write(`[run-case] 导入规格 ${specPath} → 工作区 ${workspaceId}（${workspace.name ?? ''}）\n`);
  const imported = await postJson(opts, '/api/workflows/import-requirements', {
    workspaceId,
    title,
    markdown,
    verifyCommand,
    permissionTier: 'supervised',
    maxReworkIterations: opts.maxRework,
    customization: {
      templatePreset: 'fullstack_se',
      includeHumanGate: false,
      includeSecurityPass: false,
      includeQaAudit: false,
      routerPolicy: 'baseline',
      maxParallelWorkers: opts.parallel,
      budgetUsdLimit: opts.budget,
      pmAgentMode: 'structural',
    },
  });
  const importedDetail = imported.json ?? {};
  const workflow = importedDetail.workflow;
  if (!workflow?.id) throw new CliError('导入规格后未返回 workflow.id');
  const workflowId = String(workflow.id);
  let plannedDetail = importedDetail;
  if (opts.engine === 'cli') {
    const nativeTasks: any[] = (importedDetail.nodes ?? []).filter(
      (node: any) => node.kind === 'task' && node.executorKind !== 'agent-coder',
    );
    if (nativeTasks.length > 0) {
      const patched = await postJson(
        opts,
        `/api/workflows/${encodeURIComponent(workflowId)}/draft-graph`,
        {
          nodePatches: nativeTasks.map((node: any) => ({
            id: node.id,
            executorKind: 'agent-coder',
            capabilityId: 'agent-coder',
          })),
        },
      );
      plannedDetail = patched.json ?? plannedDetail;
      process.stderr.write(`[run-case] 已切换 ${nativeTasks.length} 个任务节点到 CLI 线程（agent-coder）\n`);
    } else {
      process.stderr.write(`[run-case] 全部任务节点已是 CLI 线程（agent-coder）\n`);
    }
  }
  const validation = plannedDetail.validation ?? importedDetail.validation ?? {};
  process.stderr.write(`[run-case] 工作流 ${workflow.code ?? workflowId}：需求 ${plannedDetail.goalSpec?.requirements?.length ?? importedDetail.goalSpec?.requirements?.length ?? 0} · AC ${plannedDetail.goalSpec?.acceptanceCriteria?.length ?? importedDetail.goalSpec?.acceptanceCriteria?.length ?? 0} · 节点 ${(plannedDetail.nodes ?? importedDetail.nodes ?? []).length} · 引擎 ${opts.engine} · 校验 ${validation.valid ? '通过' : '未通过'}\n`);
  if (validation.valid !== true) {
    const issues = (validation.errors ?? validation.issues ?? []).slice(0, 8);
    throw new CliError(`工作流校验未通过，已停止整案执行：${JSON.stringify(issues).slice(0, 800)}`);
  }

  const trialRes = await postJson(opts, `/api/workflows/${encodeURIComponent(workflowId)}/trial`, {});
  const trial = trialRes.json?.latestTrial ?? trialRes.json?.trial ?? trialRes.json ?? {};
  if (trial.passed !== true) {
    throw new CliError(`试运行未通过，已停止整案执行：${JSON.stringify(trial).slice(0, 800)}`);
  }
  process.stderr.write('[run-case] 试运行通过，锁版…\n');

  const confirmed = await postJson(opts, `/api/workflows/${encodeURIComponent(workflowId)}/confirm-version`, {
    label: 'v1.0 · 一键整案',
    frozenBy: 'bpq run-case',
  });
  const version = confirmed.json?.version;
  if (!version?.id) throw new CliError('锁版失败：响应缺少 version.id');

  const started = await postJson(opts, '/api/runs', {
    workflowId,
    versionId: version.id,
    title: `${title} · run-case`,
  });
  const runId = String(started.json?.run?.id ?? started.json?.id ?? '');
  if (!runId) throw new CliError('启动运行失败：响应缺少 run.id');
  process.stderr.write(`[run-case] 运行 ${runId} 已启动（版本 ${version.versionTag ?? version.id}）\n`);

  const pollMs = Math.max(250, Number(process.env['BPQ_RUN_CASE_POLL_MS'] ?? 5_000) || 5_000);
  const deadline = Date.now() + opts.deadlineSec * 1000;
  const autoApproved: Array<{id: string; question: string}> = [];
  const approvedIds = new Set<string>();
  let detail: any = started.json;
  let lastProgress = '';
  for (;;) {
    detail = (await getJson(opts, `/api/runs/${encodeURIComponent(runId)}`)).json;
    const run = detail?.run ?? {};
    const status = String(run.status ?? '');
    const openInterventions: any[] = (detail?.interventions ?? []).filter((item: any) => item.status === 'open');
    let resolvedAny = false;
    for (const item of openInterventions) {
      if (approvedIds.has(item.id)) continue;
      const question = String(item.question ?? '');
      const retryQuestion = question.startsWith('编码智能体三轮验收失败');
      const retryAlreadyApproved = retryQuestion &&
        autoApproved.some(entry => entry.question === question);
      const autoApprovable = item.kind === 'human_gate' &&
        (question.includes('预算预检') ||
          question.includes('重新执行') ||
          (retryQuestion && !retryAlreadyApproved));
      if (!autoApprovable) {
        throw new CliError(`运行 ${runId} 出现需要人工处理的干预 ${item.id}：${question}；请在控制台处理后执行 bpq run ${runId} 查看`);
      }
      await postJson(opts, `/api/interventions/${encodeURIComponent(item.id)}/resolve`, {
        action: 'approve',
        resolution: `bpq run-case 自动批准：${question}（已写入审计）`,
      });
      approvedIds.add(item.id);
      autoApproved.push({id: String(item.id), question});
      resolvedAny = true;
      process.stderr.write(`[run-case] 已批准人工门禁：${question}\n`);
    }
    if (resolvedAny) {
      await sleepMs(pollMs);
      continue;
    }
    const progress = `${status} ${num(run.completedNodes)}/${num(run.totalNodes)} 返工 ${num(run.reworkCount)}/${num(run.maxReworkIterations)}`;
    if (progress !== lastProgress) {
      lastProgress = progress;
      process.stderr.write(`[run-case] ${runId} ${progress}\n`);
    }
    if (status === 'paused') {
      throw new CliError(`运行 ${runId} 已暂停；请在控制台恢复后执行 bpq run ${runId} 查看`);
    }
    if (status && !['queued', 'pending', 'running', 'waiting_human', 'paused'].includes(status)) break;
    if (Date.now() > deadline) {
      throw new CliError(`等待运行 ${runId} 超时（>${opts.deadlineSec}s），当前状态 ${status || '未知'}`);
    }
    await sleepMs(pollMs);
  }

  const {detail: finalDetail, manifest, manifestStatus} = await loadGate(opts, runId);
  const run = finalDetail.run ?? {};
  const verdict = gateVerdict(finalDetail, manifest);
  const gateNodes: any[] = (finalDetail.nodes ?? []).filter((node: any) => node.kind === 'gate_shell' || node.kind === 'selfcheck');
  const browserText = gateNodes
    .map((node: any) => String(node.outputSummary ?? ''))
    .find((text: string) => text.includes('独立浏览器')) ?? '';
  const browserGate = browserText
    ? {passed: /独立浏览器验收通过/.test(browserText), evidence: truncate(browserText, 240)}
    : null;
  const acs: any[] = manifest?.acResults ?? [];
  const acPassed = acs.filter((item: any) => item.status === 'passed').length;

  let zipFile = '';
  let zipBytes = 0;
  if (opts.out.trim()) {
    const zip = await requestRaw(opts, `/api/runs/${encodeURIComponent(runId)}/product/zip`);
    if (zip.status !== 200) {
      throw new CliError(`下载产物快照失败 HTTP ${zip.status}：/api/runs/${runId}/product/zip`);
    }
    zipFile = resolve(opts.out);
    mkdirSync(dirname(zipFile), {recursive: true});
    writeFileSync(zipFile, zip.body);
    zipBytes = zip.body.length;
  }

  const payload = {
    workspace: {id: workspaceId, name: workspace.name ?? '', rootPath: workspace.rootPath ?? ''},
    workflow: {id: workflowId, code: workflow.code ?? '', title: workflow.title ?? title},
    version: {id: version.id, tag: version.versionTag ?? ''},
    run: {
      id: runId,
      status: run.status,
      reworkCount: run.reworkCount,
      spentUsd: run.spentUsd,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      worktreePath: run.worktreePath ?? '',
    },
    nodes: {
      completed: run.completedNodes,
      total: run.totalNodes,
      failed: run.failedNodes,
      skipped: run.skippedNodes,
    },
    autoApproved,
    acceptance: {
      passed: acPassed,
      total: acs.length,
      results: acs.map((item: any) => ({id: item.id, status: item.status, criterion: item.criterion})),
    },
    browserGate,
    manifest: manifest
      ? {status: manifestStatus, fileCount: manifest.fileCount, totalBytes: manifest.totalBytes, generatedAt: manifest.generatedAt}
      : {status: manifestStatus, available: false},
    verdict,
    zipFile: zipFile || null,
    zipBytes,
  };
  output(opts, payload, () => {
    const lines: string[] = [];
    lines.push(`一键整案 · ${payload.workflow.code} ${payload.workflow.title}`);
    lines.push(`工作区 ${payload.workspace.id} · 工作流 ${workflowId} · 版本 ${payload.version.tag} (${payload.version.id})`);
    lines.push(`运行 ${runId} · 状态 ${run.status} · 返工 ${num(run.reworkCount)}/${num(run.maxReworkIterations)} · 花费 $${num(run.spentUsd).toFixed(4)}`);
    lines.push(`节点 完成 ${num(run.completedNodes)} / ${num(run.totalNodes)} · 失败 ${num(run.failedNodes)} · 跳过 ${num(run.skippedNodes)}`);
    lines.push(`时间 ${fmtTime(run.startedAt)} → ${run.finishedAt ? fmtTime(run.finishedAt) : '—'}（${fmtDuration(run.startedAt, run.finishedAt)}）`);
    if (run.worktreePath) lines.push(`工作树 ${run.worktreePath}`);
    if (autoApproved.length > 0) lines.push(`自动批准人工门禁 ${autoApproved.length} 次：${autoApproved.map(item => item.question).join('；')}`);
    if (acs.length > 0) lines.push(`AC 验收 ${acPassed}/${acs.length} 通过`);
    if (browserGate) lines.push(`独立浏览器门禁 ${browserGate.passed ? '通过' : '失败'}：${browserGate.evidence}`);
    if (manifest) lines.push(`产物快照 ${num(manifest.fileCount)} 个文件 · ${num(manifest.totalBytes)} 字节 · 生成于 ${fmtTime(manifest.generatedAt)}`);
    else lines.push(`产物快照 尚未生成（HTTP ${manifestStatus}）`);
    if (zipFile) lines.push(`产物 ZIP ${zipFile}（${zipBytes} 字节）`);
    lines.push(`门禁判定 ${verdict.ok ? '通过' : `未通过（${verdict.reasons.join('；')}）`}`);
    return lines.join('\n');
  });
  return verdict.ok ? 0 : 1;
}

async function main(): Promise<number> {
  let opts: CliOptions;
  try {
    opts = parseCli(process.argv.slice(2));
  } catch (error) {
    if (error instanceof CliError) {
      process.stderr.write(`bpq: ${error.message}\n`);
      return error.exitCode;
    }
    throw error;
  }
  switch (opts.command) {
    case '':
    case 'help':
      process.stdout.write(HELP);
      return 0;
    case 'version':
      process.stdout.write(`bpq ${VERSION}\n`);
      return 0;
    case 'status':
      return cmdStatus(opts);
    case 'engines':
      return cmdEngines(opts);
    case 'templates':
    case 'cases':
      return cmdTemplates(opts);
    case 'workflows':
      return cmdWorkflows(opts);
    case 'workflow':
      return cmdWorkflow(opts);
    case 'runs':
      return cmdRuns(opts);
    case 'run':
      return cmdRun(opts);
    case 'gate':
      return cmdGate(opts);
    case 'report':
      return cmdReport(opts);
    case 'run-case':
    case 'runcase':
      return cmdRunCase(opts);
    case 'bench':
      return cmdBench(opts);
    case 'extensions':
    case 'plugins':
      return cmdExtensions(opts);
    case 'presets':
      return cmdPresets(opts);
    case 'skills':
      return cmdSkills(opts);
    default:
      process.stderr.write(`bpq: 未知命令 "${opts.command}"（bpq --help 查看用法）\n`);
      return 2;
  }
}

main()
  .then(code => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    if (error instanceof CliError) {
      process.stderr.write(`bpq: ${error.message}\n`);
      process.exitCode = error.exitCode;
      return;
    }
    process.stderr.write(`bpq: 未预期错误：${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  });
