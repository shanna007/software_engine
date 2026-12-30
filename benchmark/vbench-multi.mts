/**
 * 编排器 V-Bench v2.1 · 多产物 + 三评估轴基准总运行器。
 *
 * 依次运行三个套件（各自输出逐突变体报告），再汇总为一份总报告：
 *   - campus-v2 : Product A · native-api 交付的校园二手 v2（113 文件 / 73 测试 / 31 缺陷 + 3 对照）
 *                 —— 评估轴：AC 测试层 × 独立浏览器门禁
 *   - cli-r2    : Product C · 原生 CLI 线程 R2 独立实现（172 文件 / 43 测试 / 17 缺陷 + 3 对照）
 *                 —— 评估轴：AC 测试层 × 独立浏览器门禁
 *   - preflight : mini-shop 静态工程夹具（6 文件 / 9 结构缺陷 + 4 对照）
 *                 —— 第三评估轴：静态项目结构预检 inspectProjectStructure（毫秒级、确定性）
 *
 * 用法（在 orchestrator 仓库根目录）：
 *   node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --jobs 3
 * 可选：
 *   --ablation        对两个真实产物套件追加三配置消融（preflight 无消融）
 *   --only-suites a,b 只跑部分套件（默认 campus-v2,cli-r2,preflight）
 *   --reuse           不重跑，仅用已有 benchmark/results/vbench*.json 重新汇总
 * 产物：
 *   benchmark/results/vbench-results.json / vbench-report.md                 （campus-v2）
 *   benchmark/results/vbench-cli-r2-results.json / vbench-cli-r2-report.md   （cli-r2）
 *   benchmark/results/vbench-preflight-results.json / vbench-preflight-report.md（preflight）
 *   benchmark/results/vbench-v2.json / vbench-v2.md                           （总报告）
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const OUT_DIR = resolve(REPO_ROOT, 'benchmark/results');
const TSX = resolve(REPO_ROOT, 'workflow-orchestrator/node_modules/tsx/dist/cli.mjs');
const VBENCH = resolve(HERE, 'vbench.mts');
const VBENCH_PREFLIGHT = resolve(HERE, 'vbench-preflight.mts');

const argv = process.argv.slice(2);
const hasFlag = (name: string): boolean => argv.includes(`--${name}`);
const opt = (name: string, fallback: string): string => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1]! : fallback;
};
const JOBS = opt('jobs', '3');
const ABLATION = hasFlag('ablation');
const REUSE = hasFlag('reuse');
const ONLY_SUITES = opt('only-suites', 'campus-v2,cli-r2,preflight').split(',').map(s => s.trim()).filter(Boolean);

interface SuiteDef {
  id: string;
  kind: 'product' | 'preflight';
  label: string;
  product: string;
  resultsBase: string;
  defects: number;
  controls: number;
}

const SUITES: SuiteDef[] = [
  {
    id: 'campus-v2',
    kind: 'product',
    label: 'Product A · 校园二手交易平台 v2（native-api 交付，113 文件 / 73 测试）',
    product: '送审/04-验收材料/unzipped-product',
    resultsBase: 'vbench',
    defects: 31,
    controls: 3,
  },
  {
    id: 'cli-r2',
    kind: 'product',
    label: 'Product C · 校园二手交易平台 R2（原生 CLI 线程独立实现，172 文件 / 43 测试）',
    product: '送审/04-验收材料/native-cli-thread/complex-case-1-campus-marketplace-wf009-run-e445001c-final-snapshot.zip',
    resultsBase: 'vbench-cli-r2',
    defects: 17,
    controls: 3,
  },
  {
    id: 'preflight',
    kind: 'preflight',
    label: '第三评估轴 · 静态项目结构预检（mini-shop 夹具，6 文件 / 9 结构缺陷 + 4 对照）',
    product: 'benchmark/fixtures/mini-shop',
    resultsBase: 'vbench-preflight',
    defects: 9,
    controls: 4,
  },
];

function runSuite(suite: SuiteDef, ablation: boolean): number {
  console.log(`\n===== suite ${suite.id}${ablation ? '（ablation）' : ''} =====`);
  if (suite.kind === 'preflight') {
    const res = spawnSync(process.execPath, [TSX, VBENCH_PREFLIGHT], { cwd: REPO_ROOT, stdio: 'inherit' });
    return res.status ?? 1;
  }
  const args = [TSX, VBENCH, '--suite', suite.id, '--jobs', JOBS];
  if (ablation) args.push('--ablation');
  const res = spawnSync(process.execPath, args, { cwd: REPO_ROOT, stdio: 'inherit' });
  return res.status ?? 1;
}

if (!REUSE) {
  for (const suite of SUITES) {
    if (!ONLY_SUITES.includes(suite.id)) continue;
    const code = runSuite(suite, false);
    if (code !== 0) console.log(`[warn] suite ${suite.id} 退出码 ${code}（有漏检或误报，继续汇总）`);
    if (ABLATION && suite.kind === 'product') {
      const acode = runSuite(suite, true);
      if (acode !== 0) console.log(`[warn] suite ${suite.id} ablation 退出码 ${acode}`);
    }
  }
}

interface MutantResult {
  id: string; kind: string; layer: string; category: string; title: string;
  verdict: string; detectedBy: string[];
  tests: { passed: boolean | null; durationMs: number } | null;
  browser: { passed: boolean | null; durationMs: number } | null;
  expectedCategories?: string[]; expectedPaths?: string[];
  diagnostics?: Array<{ category: string; path: string; relatedPath?: string; message: string }>;
}
interface SuiteResultFile {
  summary: any;
  results: MutantResult[];
}

const perSuite: Array<{ def: SuiteDef; summary: any; results: MutantResult[] }> = [];
for (const def of SUITES) {
  const file = join(OUT_DIR, `${def.resultsBase}-results.json`);
  if (!existsSync(file)) { console.log(`[skip] 缺少 ${file}`); continue; }
  const j = JSON.parse(readFileSync(file, 'utf8')) as SuiteResultFile;
  perSuite.push({ def, summary: j.summary, results: j.results });
}
if (perSuite.length === 0) { console.error('没有可汇总的 V-Bench 结果'); process.exit(2); }

const ablations: Record<string, any> = {};
for (const def of SUITES) {
  if (def.kind !== 'product') continue;
  const af = join(OUT_DIR, `${def.resultsBase}-ablation.json`);
  if (existsSync(af)) {
    try { ablations[def.id] = JSON.parse(readFileSync(af, 'utf8')); } catch { /* ignore */ }
  }
}

const totals = {
  suites: perSuite.length,
  products: perSuite.filter(x => x.def.kind === 'product').length,
  mutants: 0, defects: 0, caughtEither: 0, missed: 0,
  controls: 0, controlsOk: 0, falsePositives: 0,
  // 仅两个真实产物（AC 测试层 × 独立浏览器门禁）的分层统计
  productDefects: 0, caughtByTests: 0, caughtByBrowser: 0, caughtByBoth: 0, testsOnly: 0, browserOnly: 0,
  preflightDefects: 0, preflightCaught: 0,
};
for (const { def, summary } of perSuite) {
  totals.mutants += summary.defects.total + summary.controls.total;
  totals.defects += summary.defects.total;
  totals.caughtEither += summary.defects.caughtEither;
  totals.missed += summary.defects.missed;
  totals.controls += summary.controls.total;
  totals.controlsOk += summary.controls.ok;
  totals.falsePositives += summary.controls.falsePositives;
  if (def.kind === 'product') {
    totals.productDefects += summary.defects.total;
    totals.caughtByTests += summary.defects.caughtByTests;
    totals.caughtByBrowser += summary.defects.caughtByBrowser;
    totals.caughtByBoth += summary.defects.caughtByBoth;
    totals.testsOnly += summary.defects.testsOnly;
    totals.browserOnly += summary.defects.browserOnly;
  } else {
    totals.preflightDefects += summary.defects.total;
    totals.preflightCaught += summary.defects.caughtEither;
  }
}
const pct = (n: number, d: number): string => d === 0 ? '—' : `${Math.round((n / d) * 100)}%`;
const now = new Date().toISOString();

const md: string[] = [];
md.push('# 编排器 V-Bench v2.1 · 三评估轴验证基准总报告', '');
md.push(`- 生成时间：${now}`);
md.push(`- 套件数：**${totals.suites}**（真实产物 ${totals.products} 个 × 双层门禁 + 静态预检轴 1 个）`);
md.push(`- 突变体总数：**${totals.mutants}**（种子缺陷 **${totals.defects}** + 对照 **${totals.controls}**）`);
md.push(`- 检出：**${totals.caughtEither} / ${totals.defects}（${pct(totals.caughtEither, totals.defects)}）** · 漏检 **${totals.missed}** · 对照通过 **${totals.controlsOk} / ${totals.controls}**（误报 **${totals.falsePositives}**）`);
md.push('');
md.push('## 1 · 汇总（三评估轴）', '');
md.push('| 套件 | 说明 | 文件数 | 缺陷 | 检出 | 漏检 | 对照通过 | 误报 | 用时 |');
md.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const { def, summary } of perSuite) {
  md.push(`| \`${def.id}\` | ${def.label} | ${summary.productFiles} | ${summary.defects.total} | ${summary.defects.caughtEither} / ${summary.defects.total}（${pct(summary.defects.caughtEither, summary.defects.total)}） | ${summary.defects.missed} | ${summary.controls.ok} / ${summary.controls.total} | ${summary.controls.falsePositives} | ${summary.totalDurationSec}s |`);
}
md.push('');
md.push('## 2 · 评估轴互补（两个真实产物：AC 测试层 × 独立浏览器门禁）', '');
md.push('| 指标 | 合计 |');
md.push('| --- | --- |');
md.push(`| 种子缺陷 | ${totals.productDefects} |`);
md.push(`| AC 测试层检出（含与门禁同时） | ${totals.caughtByTests} / ${totals.productDefects}（${pct(totals.caughtByTests, totals.productDefects)}） |`);
md.push(`| 独立浏览器门禁检出（含与测试同时） | ${totals.caughtByBrowser} / ${totals.productDefects}（${pct(totals.caughtByBrowser, totals.productDefects)}） |`);
md.push(`| 仅 AC 测试层检出 | ${totals.testsOnly} |`);
md.push(`| **仅独立浏览器门禁检出（测试层漏检）** | **${totals.browserOnly}** |`);
md.push(`| 两层均检出 | ${totals.caughtByBoth} |`);
md.push(`| 两层均未检出 | ${totals.missed} |`);
md.push('');
const pf = perSuite.find(x => x.def.kind === 'preflight');
if (pf) {
  md.push('## 2.1 · 第三评估轴：静态项目结构预检（preflight）', '');
  md.push(`- 夹具：\`${pf.def.product}\`（${pf.summary.productFiles} 个文件）· 评估器：\`workflow-orchestrator/src/engines/project-integrity.ts\` \`inspectProjectStructure\`（P3.GATE 静态预检，毫秒级、确定性）`);
  md.push(`- 结果：**${pf.summary.defects.caughtEither} / ${pf.summary.defects.total} 结构缺陷检出**（期望 category + path 文件全部命中）· 对照 **${pf.summary.controls.ok} / ${pf.summary.controls.total}** 通过 · 误报 **${pf.summary.controls.falsePositives}**（含干净工程 / 仅注释 / 局部变量重命名 / 无扩展名但可解析的导入）`);
  md.push('- 逐突变体明细：`benchmark/results/vbench-preflight-report.md` / `vbench-preflight-results.json`。');
  md.push('');
}
if (Object.keys(ablations).length > 0) {
  md.push('## 2.2 · 三配置消融（两个真实产物：仅 AC 测试层 / 仅独立浏览器门禁 / 两层组合）', '');
  md.push('| 产物 | 仅 AC 测试层 | 仅独立浏览器门禁 | 两层组合 |');
  md.push('| --- | --- | --- | --- |');
  for (const { def } of perSuite) {
    if (def.kind !== 'product') continue;
    const ab = ablations[def.id];
    if (!ab) { md.push(`| \`${def.id}\` | — | — | — |`); continue; }
    const fpOf = (c: any): number => Array.isArray(c.controls.falsePositives) ? c.controls.falsePositives.length : Number(c.controls.falsePositives ?? 0);
    const cell = (id: string): string => {
      const c = ab.configs.find((x: any) => x.id === id);
      return c ? `${c.defects.caught} / ${c.defects.total}（漏检 ${c.defects.missed} · 对照误报 ${fpOf(c)}）` : '—';
    };
    md.push(`| \`${def.id}\` | ${cell('tests-only')} | ${cell('browser-only')} | **${cell('both')}** |`);
  }
  md.push('');
  md.push('> 消融文件：' + Object.keys(ablations).map(id => `\`benchmark/results/${SUITES.find(s => s.id === id)!.resultsBase}-ablation.md\``).join(' · '));
  md.push('');
}
md.push('## 3 · 逐套件报告', '');
for (const { def } of perSuite) {
  md.push(`- \`${def.id}\`：\`benchmark/results/${def.resultsBase}-report.md\`（逐突变体明细）· JSON：\`benchmark/results/${def.resultsBase}-results.json\``);
}
md.push('');
md.push('## 4 · 复跑', '');
md.push('```powershell');
md.push('# 在 orchestrator 仓库根目录（约 4 分钟，含 preflight 毫秒级）');
md.push('node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --jobs 3');
md.push('# 追加三配置消融（仅测试 / 仅门禁 / 组合；只对两个真实产物）');
md.push('node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --jobs 3 --ablation');
md.push('# 仅重算汇总（使用已有 JSON）');
md.push('node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --reuse --ablation');
md.push('# 只跑静态预检轴 / 只跑某产物');
md.push('node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-preflight.mts');
md.push('node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --only-suites cli-r2 --jobs 3');
md.push('```');
md.push('');
md.push('> 两个真实产物由不同执行线程（native-api 工具回路 vs 原生 CLI Agent 线程）从同一份需求规格独立实现，模块划分与测试组织完全不同；');
md.push('> 同一套 V-Bench 突变体注入与双层验证（AC 测试层 + 独立浏览器门禁）直接跨产物复用；第三评估轴（静态结构预检）是对预检引擎自身的突变测试，');
md.push('> 拦截结构性问题（导入/依赖/清单/HTML 入口）而不运行测试或浏览器，与行为验证互补。');
md.push('');

const aggregate = {
  benchmark: '编排器 V-Bench v2.1 · multi-product + preflight',
  generatedAt: now,
  jobs: Number(JOBS),
  ablationRequested: ABLATION,
  totals,
  ablation: Object.fromEntries(Object.entries(ablations).map(([id, ab]) => [id, (ab.configs as any[]).map(c => ({
    id: c.id, label: c.label, caught: c.defects.caught, total: c.defects.total, missed: c.defects.missed,
    falsePositives: Array.isArray(c.controls.falsePositives) ? c.controls.falsePositives.length : Number(c.controls.falsePositives ?? 0),
  }))])),
  suites: perSuite.map(({ def, summary, results }) => ({
    id: def.id,
    kind: def.kind,
    label: def.label,
    product: def.product,
    resultsBase: def.resultsBase,
    summary,
    mutants: results.map(r => ({
      id: r.id, kind: r.kind, layer: r.layer, category: r.category, title: r.title, verdict: r.verdict,
      ...(def.kind === 'product' ? { detectedBy: r.detectedBy } : { expectedCategories: r.expectedCategories, expectedPaths: r.expectedPaths, diagnostics: (r.diagnostics ?? []).map(d => ({category: d.category, path: d.path})) }),
    })),
  })),
};
writeFileSync(join(OUT_DIR, 'vbench-v2.json'), JSON.stringify(aggregate, null, 2) + '\n', 'utf8');
writeFileSync(join(OUT_DIR, 'vbench-v2.md'), md.join('\n'), 'utf8');
console.log(`\nV-Bench v2.1 汇总：${totals.suites} 套件（产物 ${totals.products} + 预检 1）· ${totals.mutants} 突变体（缺陷 ${totals.defects} + 对照 ${totals.controls}）· 检出 ${totals.caughtEither}/${totals.defects} · 漏检 ${totals.missed} · 误报 ${totals.falsePositives}`);
console.log('已写：', join(OUT_DIR, 'vbench-v2.json'), '|', join(OUT_DIR, 'vbench-v2.md'));
process.exit(totals.missed === 0 && totals.falsePositives === 0 ? 0 : 1);
