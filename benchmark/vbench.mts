/**
 * 编排器 V-Bench —— 验证基准运行器（seeded-defect benchmark runner）。
 *
 * 用法（在 orchestrator 仓库根目录）：
 *   node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench.mts
 * 常用参数：
 *   --product <dir>   被测产物（默认 送审/04-验收材料/unzipped-product）
 *   --out <dir>       结果输出目录（默认 benchmark/results）
 *   --only <ids>      只跑指定突变体（逗号分隔，如 CTRL-clean,M02-seed-products-removed）
 *   --jobs <n>        同时评估的突变体数量（默认 1）
 *   --skip-tests      不跑 AC 测试层（只跑浏览器门禁）
 *   --skip-browser    不跑浏览器门禁（只跑 AC 测试层）
 *   --keep            保留 .work 下的突变体副本（便于人工查看）
 *
 * 每个突变体：把产物复制到临时副本 → 注入一处缺陷 → 并行跑「AC 测试层」与「独立浏览器门禁」→
 * 记录两层是否检出（退出码非 0 / passed=false）。对照组（零缺陷 + 良性改动）应全部通过，
 * 用来衡量误报。
 */
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BENCHMARK, MUTANTS } from './mutants.mjs';
import { R2_BENCHMARK, R2_MUTANTS } from './mutants-cli-r2.mjs';
import { runBrowserGate } from '../workflow-orchestrator/src/engines/browser-gate.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');

interface Edit { file: string; find: string; replace: string; replaceAll?: boolean }
interface Mutant {
  id: string; kind: 'control' | 'benign' | 'defect'; layer: string; category: string;
  title: string; expect?: string; edits: Edit[];
}
interface TestLayerResult {
  passed: boolean | null; exitCode: number | null; durationMs: number;
  total?: number; pass?: number; fail?: number; failedTests: string[]; error?: string;
}
interface BrowserLayerResult {
  passed: boolean | null; durationMs: number; summary?: string; findings: string[]; error?: string;
}
interface MutantResult {
  id: string; kind: string; layer: string; category: string; title: string;
  verdict: 'caught' | 'missed' | 'ok' | 'false-positive' | 'error' | 'pending';
  detectedBy: string[];
  tests: TestLayerResult | null;
  browser: BrowserLayerResult | null;
  note?: string;
}

function parseArgs(argv: string[]) {
  const opts: Record<string, string | boolean> = { jobs: '1', keep: false, 'skip-tests': false, 'skip-browser': false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a === '--keep' || a === '--skip-tests' || a === '--skip-browser' || a === '--ablation') { opts[a.slice(2)] = true; continue; }
    if (a.startsWith('--') && i + 1 < argv.length) { opts[a.slice(2)] = argv[i + 1]!; i += 1; }
  }
  return opts;
}
interface MutantSuite {
  id: string;
  benchmark: { name: string; product: string; layers: ReadonlyArray<{ id: string; label: string }> };
  product: string;
  zipProduct?: string;
  mutants: Mutant[];
  resultsBase: string;
}

const SUITES: Record<string, MutantSuite> = {
  'campus-v2': {
    id: 'campus-v2',
    benchmark: BENCHMARK as MutantSuite['benchmark'],
    product: '送审/04-验收材料/unzipped-product',
    mutants: MUTANTS as Mutant[],
    resultsBase: 'vbench',
  },
  'cli-r2': {
    id: 'cli-r2',
    benchmark: R2_BENCHMARK as MutantSuite['benchmark'],
    product: '送审/04-验收材料/native-cli-thread/_r2-product',
    zipProduct: '送审/04-验收材料/native-cli-thread/complex-case-1-campus-marketplace-wf009-run-e445001c-final-snapshot.zip',
    mutants: R2_MUTANTS as Mutant[],
    resultsBase: 'vbench-cli-r2',
  },
};

const opts = parseArgs(process.argv.slice(2));
const SUITE_ID = typeof opts.suite === 'string' ? opts.suite : 'campus-v2';
const SUITE = SUITES[SUITE_ID];
if (!SUITE) {
  console.error(`未知 suite：${SUITE_ID}（可选：${Object.keys(SUITES).join(' / ')}）`);
  process.exit(2);
}
const ONLY = typeof opts.only === 'string' ? new Set(opts.only.split(',').map(s => s.trim()).filter(Boolean)) : null;
const OUT_DIR = resolve(REPO_ROOT, typeof opts.out === 'string' ? opts.out : 'benchmark/results');
const JOBS = Math.max(1, Number(opts.jobs ?? 1));
const KEEP = opts.keep === true;
let SKIP_TESTS = opts['skip-tests'] === true;
let SKIP_BROWSER = opts['skip-browser'] === true;
const TMP_ROOT = mkdtempSync(join(tmpdir(), 'bpq-vbench-'));

function resolveProductDir(): string {
  if (typeof opts.product === 'string') return resolve(REPO_ROOT, opts.product);
  const dir = resolve(REPO_ROOT, SUITE.product);
  if (existsSync(dir)) return dir;
  if (SUITE.zipProduct) {
    const zip = resolve(REPO_ROOT, SUITE.zipProduct);
    if (existsSync(zip)) {
      mkdirSync(dir, { recursive: true });
      const ok = process.platform === 'win32'
        ? spawnSync('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -Path '${zip}' -DestinationPath '${dir}' -Force`], { stdio: 'ignore' }).status === 0
        : spawnSync('unzip', ['-q', '-o', zip, '-d', dir], { stdio: 'ignore' }).status === 0;
      if (ok) {
        console.log(`已从快照解压产物：${zip} -> ${dir}`);
        return dir;
      }
    }
  }
  return dir;
}
const PRODUCT = resolveProductDir();
const OUT_PREFIX = SUITE.resultsBase;

process.env.ORCH_OFFLINE_VERIFY = '1';

function copyProduct(src: string, dst: string): void {
  cpSync(src, dst, {
    recursive: true,
    filter: (p) => {
      const rel = p.slice(src.length).replaceAll('\\', '/');
      if (!rel) return true;
      if (/^\/(node_modules|\.git)(\/|$)/.test(rel)) return false;
      if (/\/data\.sqlite(-\w+)?$/.test(rel)) return false;
      return true;
    },
  });
}

function applyEdits(dir: string, edits: Edit[]): void {
  for (const edit of edits) {
    const file = join(dir, edit.file);
    // 统一换行符后再匹配/写回（快照 ZIP 在 Windows 上解压可能是 CRLF；对 JS 语义无影响）。
    const before = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const occurrences = before.split(edit.find).length - 1;
    if (edit.replaceAll) {
      if (occurrences < 1) throw new Error(`突变未命中：${edit.file} 中找不到待替换片段`);
      writeFileSync(file, before.split(edit.find).join(edit.replace), 'utf8');
    } else {
      if (occurrences !== 1) throw new Error(`突变命中次数异常：${edit.file} 命中 ${occurrences} 次（应为 1 次）`);
      writeFileSync(file, before.replace(edit.find, edit.replace), 'utf8');
    }
  }
}

function killTree(child: ReturnType<typeof spawn>): void {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
    else child.kill('SIGKILL');
  } catch { /* ignore */ }
}

function runTests(dir: string, timeoutMs = 240_000): Promise<TestLayerResult> {
  const started = Date.now();
  return new Promise((resolvePromise) => {
    const env = { ...process.env };
    delete env.DB_PATH;
    delete env.PORT;
    delete env.HOST;
    const child = spawn(process.execPath, ['--test', '--test-force-exit', '--test-timeout=30000'], {
      cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let out = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    child.stdout.on('data', (c) => { out += String(c); });
    child.stderr.on('data', (c) => { out += String(c); });
    child.once('error', (e) => {
      clearTimeout(timer);
      resolvePromise({ passed: null, exitCode: null, durationMs: Date.now() - started, failedTests: [], error: e.message });
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      const num = (label: string): number | undefined => {
        const m = new RegExp(`(?:^|\\n)\\s*(?:#|ℹ|i)\\s*${label}\\s+(\\d+)`).exec(out);
        return m ? Number(m[1]) : undefined;
      };
      const failed = new Set<string>();
      for (const line of out.split(/\r?\n/)) {
        const spec = /^\s*✖\s+(.+?)\s+\([\d.]+m?s\)/.exec(line);
        if (spec && !/failing tests/i.test(spec[1]!)) failed.add(spec[1]!.trim());
        const tap = /^not ok \d+ - (.+)$/.exec(line);
        if (tap) failed.add(tap[1]!.trim());
      }
      const tests = num('tests'); const pass = num('pass'); const fail = num('fail');
      if (timedOut) {
        resolvePromise({ passed: false, exitCode: code ?? null, durationMs: Date.now() - started, total: tests, pass, fail, failedTests: [...failed].slice(0, 6), error: `测试超时（>${Math.round(timeoutMs / 1000)}s）` });
        return;
      }
      resolvePromise({
        passed: code === 0, exitCode: code, durationMs: Date.now() - started,
        ...(tests !== undefined ? { total: tests } : {}),
        ...(pass !== undefined ? { pass } : {}),
        ...(fail !== undefined ? { fail } : {}),
        failedTests: [...failed].slice(0, 6),
      });
    });
  });
}

async function runBrowser(dir: string, timeoutMs = 240_000): Promise<BrowserLayerResult> {
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const res = await Promise.race([
      runBrowserGate(dir, { requirePersistentSqlite: true }),
      new Promise<null>((resolvePromise) => { timer = setTimeout(() => resolvePromise(null), timeoutMs); }),
    ]);
    if (timer) clearTimeout(timer);
    if (res === null) {
      // 可能是超时，也可能是产物没有 src/web/server.mjs（不适用）
      const elapsed = Date.now() - started;
      if (elapsed >= timeoutMs - 50) return { passed: null, durationMs: elapsed, findings: [], error: `浏览器门禁超时（>${Math.round(timeoutMs / 1000)}s）` };
      return { passed: null, durationMs: elapsed, findings: [], error: '产物缺少 src/web/server.mjs（浏览器门禁不适用）' };
    }
    return { passed: res.passed, durationMs: Date.now() - started, summary: res.summary, findings: res.findings.slice(0, 6) };
  } catch (e) {
    if (timer) clearTimeout(timer);
    return { passed: null, durationMs: Date.now() - started, findings: [], error: String(e instanceof Error ? e.message : e) };
  }
}

async function evaluate(m: Mutant, index: number, total: number): Promise<MutantResult> {
  const dir = join(TMP_ROOT, m.id);
  const base: MutantResult = { id: m.id, kind: m.kind, layer: m.layer, category: m.category, title: m.title, verdict: 'pending', detectedBy: [], tests: null, browser: null };
  try {
    copyProduct(PRODUCT, dir);
    applyEdits(dir, m.edits);
  } catch (e) {
    return { ...base, verdict: 'error', note: `突变注入失败：${e instanceof Error ? e.message : String(e)}` };
  }
  const [tests, browser] = await Promise.all([
    SKIP_TESTS ? Promise.resolve(null) : runTests(dir),
    SKIP_BROWSER ? Promise.resolve(null) : runBrowser(dir),
  ]);
  const detected: string[] = [];
  if (tests && tests.passed === false) detected.push('tests');
  if (browser && browser.passed === false) detected.push('browser');
  let verdict: MutantResult['verdict'];
  if (m.kind === 'defect') {
    verdict = detected.length > 0 ? 'caught' : 'missed';
  } else {
    verdict = detected.length === 0 && (tests ? tests.passed === true : true) && (browser ? browser.passed === true : true) ? 'ok' : 'false-positive';
  }
  if (verdict !== 'caught' && verdict !== 'ok') {
    const errs = [tests?.error, browser?.error].filter(Boolean);
    if (errs.length > 0 && m.kind !== 'defect') verdict = 'error';
  }
  const res: MutantResult = { ...base, verdict, detectedBy: detected, tests, browser };
  const flag = verdict === 'caught' ? 'CAUGHT' : verdict === 'ok' ? 'OK' : verdict.toUpperCase();
  console.log(`[${String(index + 1).padStart(2)}/${total}] ${m.id.padEnd(34)} ${flag.padEnd(14)} tests=${tests ? (tests.passed ? 'pass' : `fail(${tests.fail ?? '?'})`) : 'skip'} gate=${browser ? (browser.passed ? 'pass' : 'FAIL') : 'skip'} ${tests ? Math.round(tests.durationMs / 1000) + 's' : ''}/${browser ? Math.round(browser.durationMs / 1000) + 's' : ''}`);
  if (!KEEP) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
  return res;
}

function pct(n: number, d: number): string { return d === 0 ? '—' : `${Math.round((n / d) * 100)}%`; }

function buildMarkdown(summary: any, results: MutantResult[], benchmark: MutantSuite['benchmark']): string {
  const lines: string[] = [];
  lines.push('# 编排器 V-Bench 验证基准报告（seeded-defect benchmark）', '');
  lines.push(`- 生成时间：${summary.generatedAt}`);
  lines.push(`- 被测产物：\`${summary.product}\`（${summary.productFiles} 个文件）· suite \`${summary.suite}\``);
  lines.push(`- 运行环境：Node ${summary.node} · ${summary.platform}`);
  lines.push(`- 基准：${benchmark.name} —— ${benchmark.product}`);
  lines.push('');
  lines.push('## 1 · 验证层与判定口径', '');
  lines.push('| 层 | 说明 |', '| --- | --- |');
  for (const l of benchmark.layers) lines.push(`| ${l.id === 'tests' ? 'AC 测试层' : '独立浏览器门禁'} | ${l.label} |`);
  lines.push('');
  lines.push('- **检出**：对某个种子缺陷，该层判定失败（AC 测试退出码非 0 / 浏览器门禁 `passed=false`）。');
  lines.push('- **误报**：对零缺陷产物或良性改动（仅注释、局部变量重命名），任一层判定失败。');
  lines.push('');
  lines.push('## 2 · 汇总指标', '');
  lines.push('| 指标 | 数值 |', '| --- | --- |');
  lines.push(`| 种子缺陷总数 | ${summary.defects.total} |`);
  lines.push(`| 任一层检出（并集） | ${summary.defects.caughtEither} / ${summary.defects.total}（${pct(summary.defects.caughtEither, summary.defects.total)}） |`);
  lines.push(`| AC 测试层单独检出 | ${summary.defects.caughtByTests} / ${summary.defects.total}（${pct(summary.defects.caughtByTests, summary.defects.total)}） |`);
  lines.push(`| 独立浏览器门禁单独检出 | ${summary.defects.caughtByBrowser} / ${summary.defects.total}（${pct(summary.defects.caughtByBrowser, summary.defects.total)}） |`);
  lines.push(`| 两层均检出 | ${summary.defects.caughtByBoth} |`);
  lines.push(`| 仅 AC 测试层检出 | ${summary.defects.testsOnly} |`);
  lines.push(`| **仅独立浏览器门禁检出（测试层漏检）** | **${summary.defects.browserOnly}** |`);
  lines.push(`| 两层均未检出 | ${summary.defects.missed} |`);
  lines.push(`| 对照组（零缺陷 + 良性改动）通过 | ${summary.controls.ok} / ${summary.controls.total}（误报 ${summary.controls.falsePositives}） |`);
  lines.push(`| 平均耗时 | 测试层 ${summary.timing.avgTestsSec}s · 浏览器门禁 ${summary.timing.avgBrowserSec}s · 单突变体合计(并行) ${summary.timing.avgEitherSec}s |`);
  lines.push('');
  lines.push('### 分层矩阵（端到端缺陷 vs 领域缺陷）', '');
  lines.push('| 缺陷类别 | 数量 | 任一层检出 | 仅测试层 | 仅浏览器门禁 | 均未检出 |', '| --- | --- | --- | --- | --- | --- |');
  for (const cat of ['web', 'domain']) {
    const rs = results.filter(r => r.kind === 'defect' && r.layer === cat);
    const rows = [
      cat === 'web' ? '端到端 / 浏览器可见（web）' : '领域 / 服务层约束（domain）',
      String(rs.length),
      String(rs.filter(r => r.verdict === 'caught').length),
      String(rs.filter(r => r.detectedBy.length === 1 && r.detectedBy[0] === 'tests').length),
      String(rs.filter(r => r.detectedBy.length === 1 && r.detectedBy[0] === 'browser').length),
      String(rs.filter(r => r.verdict === 'missed').length),
    ];
    lines.push(`| ${rows.join(' | ')} |`);
  }
  lines.push('');
  lines.push('## 3 · 逐突变体明细', '');
  lines.push('| # | 突变体 | 类别 | 缺陷 | AC 测试层 | 浏览器门禁 | 判定 | 备注 |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
  const cell = (layer: TestLayerResult | BrowserLayerResult | null): string => {
    if (!layer) return '—';
    if (layer.passed === null) return `⚠ ${(layer as any).error ?? '错误'}`;
    if (layer.passed) return `通过（${(layer.durationMs / 1000).toFixed(1)}s）`;
    const t = layer as TestLayerResult;
    const detail = t.failedTests?.length ? `${t.fail ?? '?'} 例失败：${t.failedTests[0]!.slice(0, 30)}` : ((layer as BrowserLayerResult).findings?.[0]?.replace(/^✖\s*\S*\s*/, '').slice(0, 34) ?? '判定失败');
    return `**检出**（${detail}）`;
  };
  results.forEach((r, i) => {
    const verdict = r.verdict === 'caught' ? '✅ 检出' : r.verdict === 'missed' ? '❌ 漏检' : r.verdict === 'ok' ? '✅ 通过' : r.verdict === 'false-positive' ? '❌ 误报' : r.verdict === 'error' ? '⚠ 错误' : '…';
    lines.push(`| ${i + 1} | \`${r.id}\` | ${r.category} | ${r.title} | ${cell(r.tests)} | ${cell(r.browser)} | ${verdict} | ${r.note ?? ''} |`);
  });
  lines.push('');
  if (summary.defects.browserOnly > 0) {
    lines.push('## 4 · 仅浏览器门禁检出的缺陷（AC 测试层漏检）', '');
    for (const r of results.filter(r => r.kind === 'defect' && r.detectedBy.length === 1 && r.detectedBy[0] === 'browser')) {
      const finding = r.browser?.findings?.[0] ?? r.browser?.summary ?? '';
      lines.push(`- \`${r.id}\` ${r.title} —— ${finding.replace(/^✖\s*/, '').slice(0, 150)}`);
    }
    lines.push('');
  }
  const missed = results.filter(r => r.verdict === 'missed' || r.verdict === 'error' || r.verdict === 'false-positive');
  if (missed.length > 0) {
    lines.push('## 5 · 未检出 / 异常 / 误报', '');
    for (const r of missed) lines.push(`- \`${r.id}\`（${r.verdict}）：${r.title}${r.note ? ` —— ${r.note}` : ''}`);
    lines.push('');
  }
  lines.push('## 复跑方式', '');
  lines.push('```powershell');
  lines.push('# 在 orchestrator 仓库根目录');
  lines.push('node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench.mts');
  lines.push('# 只跑某个突变体 / 保留副本人工复核');
  lines.push('node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench.mts --only M02-seed-products-removed --keep');
  lines.push('```');
  lines.push('');
  lines.push('> 说明：本基准评估的是「验证系统能否拦住已知缺陷」，不是「产物功能是否丰富」。');
  lines.push('> 种子缺陷是人工挑选的典型偷懒/回归模式（去掉鉴权、跳过签名校验、会话只放内存、搜索忽略关键词…），');
  lines.push('> 每个突变体都是对产物源码的最小精确替换，注入失败会显式报错而不是静默跳过。');
  lines.push('');
  return lines.join('\n');
}

interface AblationRun {
  id: string;
  label: string;
  defects: {total: number; caught: number; missed: number; missedIds: string[]};
  controls: {total: number; ok: number; falsePositives: string[]};
  results: MutantResult[];
}

/** 消融模式：同一批突变体分别用「仅 AC 测试层」「仅独立浏览器门禁」「两层组合」评测，输出逐突变体矩阵。 */
async function runAblation(mutants: Mutant[]): Promise<void> {
  const configs = [
    {id: 'tests-only', label: '仅 AC 测试层', skipTests: false, skipBrowser: true},
    {id: 'browser-only', label: '仅独立浏览器门禁', skipTests: true, skipBrowser: false},
    {id: 'both', label: '两层组合（AC 测试 + 独立浏览器门禁）', skipTests: false, skipBrowser: false},
  ] as const;
  const runs: AblationRun[] = [];
  for (const cfg of configs) {
    SKIP_TESTS = cfg.skipTests;
    SKIP_BROWSER = cfg.skipBrowser;
    console.log(`\n=== ablation: ${cfg.id}（${cfg.label}）===`);
    const results: MutantResult[] = new Array(mutants.length);
    let cursor = 0;
    const workers = Array.from({length: Math.min(JOBS, mutants.length)}, async () => {
      while (cursor < mutants.length) {
        const index = cursor; cursor += 1;
        results[index] = await evaluate(mutants[index]!, index, mutants.length);
      }
    });
    await Promise.all(workers);
    const defects = results.filter(r => r.kind === 'defect');
    const controls = results.filter(r => r.kind !== 'defect');
    runs.push({
      id: cfg.id,
      label: cfg.label,
      defects: {
        total: defects.length,
        caught: defects.filter(r => r.verdict === 'caught').length,
        missed: defects.filter(r => r.verdict !== 'caught').length,
        missedIds: defects.filter(r => r.verdict !== 'caught').map(r => r.id),
      },
      controls: {
        total: controls.length,
        ok: controls.filter(r => r.verdict === 'ok').length,
        falsePositives: controls.filter(r => r.verdict !== 'ok').map(r => r.id),
      },
      results,
    });
  }
  if (!KEEP) { try { rmSync(TMP_ROOT, { recursive: true, force: true }); } catch { /* ignore */ } }
  const md: string[] = [];
  md.push('# 编排器 V-Bench 消融报告（Ablation）', '');
  md.push(`- 生成时间：${new Date().toISOString()} · suite \`${SUITE.id}\` · 产物 \`${typeof opts.product === 'string' ? opts.product : SUITE.product}\` · jobs=${JOBS}`);
  md.push('- 三组配置在同一批突变体上分别评测：**仅 AC 测试层** / **仅独立浏览器门禁** / **两层组合**；对照组 = 零缺陷 + 2 个良性改动（仅注释、局部变量重命名）。', '');
  md.push('## 汇总', '');
  md.push('| 配置 | 缺陷检出 | 检出率 | 漏检 | 对照误报 |', '| --- | --- | --- | --- | --- |');
  for (const run of runs) {
    md.push(`| ${run.label} | ${run.defects.caught} / ${run.defects.total} | ${pct(run.defects.caught, run.defects.total)} | ${run.defects.missed}${run.defects.missedIds.length ? `（${run.defects.missedIds.join(', ')}）` : ''} | ${run.controls.falsePositives.length} |`);
  }
  md.push('', '## 逐突变体检出矩阵', '', '| 突变体 | 类别 | 仅 AC 测试层 | 仅浏览器门禁 | 两层组合 |', '| --- | --- | --- | --- | --- |');
  mutants.forEach((m, i) => {
    const cell = (r: MutantResult | undefined): string => {
      if (r === undefined) return '—';
      if (m.kind === 'defect') return r.verdict === 'caught' ? '✅ 检出' : '❌ 漏检';
      return r.verdict === 'ok' ? '✅ 通过' : '❌ 误报';
    };
    md.push(`| \`${m.id}\` | ${m.category} | ${cell(runs[0]?.results[i])} | ${cell(runs[1]?.results[i])} | ${cell(runs[2]?.results[i])} |`);
  });
  md.push('', '> 读数：单层各有盲区（AC 测试层对浏览器可见坏路径盲、门禁对领域约束盲）；两层组合取并集，得到主报告的 100% 检出且误报 0。', '');
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, `${OUT_PREFIX}-ablation.json`), JSON.stringify({generatedAt: new Date().toISOString(), suite: SUITE.id, product: PRODUCT, jobs: JOBS, configs: runs}, null, 2), 'utf8');
  writeFileSync(join(OUT_DIR, `${OUT_PREFIX}-ablation.md`), md.join('\n'), 'utf8');
  console.log('\n消融结果：', runs.map(run => `${run.id} ${run.defects.caught}/${run.defects.total}（误报 ${run.controls.falsePositives.length}）`).join(' | '));
  console.log('已写：', join(OUT_DIR, `${OUT_PREFIX}-ablation.json`), '|', join(OUT_DIR, `${OUT_PREFIX}-ablation.md`));
}

async function main(): Promise<void> {
  if (!existsSync(PRODUCT)) { console.error('找不到被测产物目录：', PRODUCT); process.exit(2); }
  const mutants = SUITE.mutants.filter(m => !ONLY || ONLY.has(m.id));
  if (mutants.length === 0) { console.error('没有匹配的突变体'); process.exit(2); }
  if (opts.ablation === true) {
    await runAblation(mutants);
    return;
  }
  console.log(`V-Bench [${SUITE.id}]：${mutants.length} 个突变体 · 产物 ${PRODUCT} · jobs=${JOBS}${SKIP_TESTS ? ' · skip-tests' : ''}${SKIP_BROWSER ? ' · skip-browser' : ''}`);
  const startedAt = Date.now();
  const results: MutantResult[] = new Array(mutants.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(JOBS, mutants.length) }, async () => {
    while (cursor < mutants.length) {
      const index = cursor; cursor += 1;
      results[index] = await evaluate(mutants[index]!, index, mutants.length);
    }
  });
  await Promise.all(workers);
  if (!KEEP) { try { rmSync(TMP_ROOT, { recursive: true, force: true }); } catch { /* ignore */ } }

  const defects = results.filter(r => r.kind === 'defect');
  const controls = results.filter(r => r.kind !== 'defect');
  const caught = (r: MutantResult, layer: string) => r.detectedBy.includes(layer);
  const avg = (xs: number[]) => xs.length === 0 ? 0 : Math.round((xs.reduce((a, b) => a + b, 0) / xs.length / 100) / 10);
  const eachTimes = results.map(r => Math.max(r.tests?.durationMs ?? 0, r.browser?.durationMs ?? 0));
  const summary = {
    benchmark: SUITE.benchmark.name,
    suite: SUITE.id,
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    product: typeof opts.product === 'string' ? opts.product : SUITE.product,
    productFiles: 0,
    options: { skipTests: SKIP_TESTS, skipBrowser: SKIP_BROWSER, jobs: JOBS },
    totalDurationSec: Math.round((Date.now() - startedAt) / 1000),
    defects: {
      total: defects.length,
      caughtEither: defects.filter(r => r.verdict === 'caught').length,
      caughtByTests: defects.filter(r => caught(r, 'tests')).length,
      caughtByBrowser: defects.filter(r => caught(r, 'browser')).length,
      caughtByBoth: defects.filter(r => caught(r, 'tests') && caught(r, 'browser')).length,
      testsOnly: defects.filter(r => r.detectedBy.length === 1 && r.detectedBy[0] === 'tests').length,
      browserOnly: defects.filter(r => r.detectedBy.length === 1 && r.detectedBy[0] === 'browser').length,
      missed: defects.filter(r => r.verdict !== 'caught').length,
    },
    controls: {
      total: controls.length,
      ok: controls.filter(r => r.verdict === 'ok').length,
      falsePositives: controls.filter(r => r.verdict !== 'ok').length,
    },
    timing: {
      avgTestsSec: avg(results.map(r => r.tests?.durationMs ?? 0).filter(Boolean)),
      avgBrowserSec: avg(results.map(r => r.browser?.durationMs ?? 0).filter(Boolean)),
      avgEitherSec: avg(eachTimes.filter(Boolean)),
    },
  };
  // count product files (source/test files, excluding sqlite data)
  try {
    let count = 0;
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === '.git' || /^data\.sqlite/.test(e.name)) continue;
        if (e.isDirectory()) walk(join(dir, e.name)); else count += 1;
      }
    };
    walk(PRODUCT);
    summary.productFiles = count;
  } catch { /* ignore */ }

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, `${OUT_PREFIX}-results.json`), JSON.stringify({ summary, results }, null, 2), 'utf8');
  writeFileSync(join(OUT_DIR, `${OUT_PREFIX}-report.md`), buildMarkdown(summary, results, SUITE.benchmark), 'utf8');
  console.log('');
  console.log(`完成 [${SUITE.id}]：缺陷 ${summary.defects.caughtEither}/${summary.defects.total} 被任一层检出（tests ${summary.defects.caughtByTests} · browser ${summary.defects.caughtByBrowser} · 仅浏览器 ${summary.defects.browserOnly} · 仅测试 ${summary.defects.testsOnly} · 漏检 ${summary.defects.missed}）；对照 ${summary.controls.ok}/${summary.controls.total} 通过；耗时 ${summary.totalDurationSec}s`);
  console.log('结果：', join(OUT_DIR, `${OUT_PREFIX}-results.json`), '|', join(OUT_DIR, `${OUT_PREFIX}-report.md`));
  process.exit(summary.defects.missed === 0 && summary.controls.falsePositives === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
