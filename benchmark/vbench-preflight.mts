/**
 * 编排器 V-Bench v2.1 · 第三评估轴运行器：静态项目结构预检（preflight）突变基准。
 *
 * 用法（在 orchestrator 仓库根目录）：
 *   node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-preflight.mts
 * 产物：
 *   benchmark/results/vbench-preflight-results.json
 *   benchmark/results/vbench-preflight-report.md
 *
 * 每个突变体：复制 benchmark/fixtures/mini-shop → 注入一处结构缺陷 → 调用
 * `inspectProjectStructure`（workflow-orchestrator/src/engines/project-integrity.ts）→ 检查诊断。
 * 缺陷：期望 category 全部命中且 path 命中期望文件 → caught；对照：0 诊断 → ok，否则 false-positive。
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PREFLIGHT_BENCHMARK, PREFLIGHT_MUTANTS } from './mutants-preflight.mjs';
import { inspectProjectStructure, type ProjectIntegrityDiagnostic } from '../workflow-orchestrator/src/engines/project-integrity.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const FIXTURE = resolve(HERE, 'fixtures/mini-shop');
const OUT_DIR = resolve(REPO_ROOT, 'benchmark/results');

interface Edit { file: string; find: string; replace: string; replaceAll?: boolean }
interface Mutant {
  id: string; kind: 'control' | 'benign' | 'defect'; layer: string; category: string; title: string;
  expect?: string; expectCategories?: string[]; expectPaths?: string[]; edits: Edit[];
}
interface PreflightResult {
  id: string; kind: string; layer: string; category: string; title: string;
  verdict: 'caught' | 'missed' | 'ok' | 'false-positive' | 'error';
  expectedCategories: string[]; expectedPaths: string[];
  diagnostics: Array<{category: string; path: string; relatedPath?: string; message: string}>;
  durationMs: number; note?: string;
}

function applyEdits(dir: string, edits: Edit[]): void {
  for (const edit of edits) {
    const file = join(dir, edit.file);
    const before = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const occurrences = before.split(edit.find).length - 1;
    if (edit.replaceAll) {
      if (occurrences < 1) throw new Error(`突变未命中：${edit.file} 找不到 ${edit.find.slice(0, 40)}`);
      writeFileSync(file, before.split(edit.find).join(edit.replace), 'utf8');
    } else {
      if (occurrences !== 1) throw new Error(`突变命中次数异常：${edit.file} 命中 ${occurrences} 次（应为 1）`);
      writeFileSync(file, before.replace(edit.find, edit.replace), 'utf8');
    }
  }
}

if (!existsSync(FIXTURE)) { console.error('找不到预检夹具：', FIXTURE); process.exit(2); }
const tmpRoot = mkdtempSync(join(tmpdir(), 'bpq-preflight-'));
const startedAt = Date.now();
const results: PreflightResult[] = [];

console.log(`V-Bench [preflight]：${PREFLIGHT_MUTANTS.length} 个突变体 · 夹具 ${FIXTURE}`);
PREFLIGHT_MUTANTS.forEach((m, index) => {
  const dir = join(tmpRoot, m.id);
  const base = {
    id: m.id, kind: m.kind, layer: m.layer, category: m.category, title: m.title,
    expectedCategories: m.expectCategories ?? [], expectedPaths: m.expectPaths ?? [],
  };
  const t0 = Date.now();
  try {
    cpSync(FIXTURE, dir, { recursive: true });
    applyEdits(dir, m.edits);
    const raw: ProjectIntegrityDiagnostic[] = inspectProjectStructure(dir);
    const diagnostics = raw.map(d => ({ category: d.category, path: d.path, relatedPath: d.relatedPath, message: d.message }));
    let verdict: PreflightResult['verdict'];
    if (m.kind === 'defect') {
      const cats = new Set(diagnostics.map(d => d.category));
      const paths = new Set(diagnostics.map(d => d.path));
      const catsOk = base.expectedCategories.every(c => cats.has(c));
      const pathsOk = base.expectedPaths.length === 0 || base.expectedPaths.every(p => paths.has(p));
      verdict = catsOk && pathsOk ? 'caught' : 'missed';
    } else {
      verdict = diagnostics.length === 0 ? 'ok' : 'false-positive';
    }
    results.push({ ...base, verdict, diagnostics, durationMs: Date.now() - t0 });
    const flag = verdict === 'caught' ? 'CAUGHT' : verdict === 'ok' ? 'OK' : verdict.toUpperCase();
    console.log(`[${String(index + 1).padStart(2)}/${PREFLIGHT_MUTANTS.length}] ${m.id.padEnd(36)} ${flag.padEnd(14)} diagnostics=${diagnostics.length} ${diagnostics.map(d => d.category).join(',') || '—'}`);
  } catch (e) {
    results.push({ ...base, verdict: 'error', diagnostics: [], durationMs: Date.now() - t0, note: e instanceof Error ? e.message : String(e) });
    console.log(`[${String(index + 1).padStart(2)}/${PREFLIGHT_MUTANTS.length}] ${m.id.padEnd(36)} ERROR          ${e instanceof Error ? e.message : String(e)}`);
  }
});
try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }

const defects = results.filter(r => r.kind === 'defect');
const controls = results.filter(r => r.kind !== 'defect');
const summary = {
  benchmark: PREFLIGHT_BENCHMARK.name,
  suite: 'preflight',
  generatedAt: new Date().toISOString(),
  node: process.version,
  platform: `${process.platform} ${process.arch}`,
  product: 'benchmark/fixtures/mini-shop',
  productFiles: 6,
  totalDurationSec: Math.round((Date.now() - startedAt) / 1000) || 1,
  defects: {
    total: defects.length,
    caughtEither: defects.filter(r => r.verdict === 'caught').length,
    caughtByTests: 0, caughtByBrowser: 0, caughtByBoth: 0, testsOnly: 0, browserOnly: 0,
    missed: defects.filter(r => r.verdict !== 'caught').length,
  },
  controls: {
    total: controls.length,
    ok: controls.filter(r => r.verdict === 'ok').length,
    falsePositives: controls.filter(r => r.verdict !== 'ok').length,
  },
  timing: { avgTestsSec: 0, avgBrowserSec: 0, avgEitherSec: 0, avgPreflightSec: Math.round(results.reduce((s, r) => s + r.durationMs, 0) / Math.max(1, results.length) / 10) / 100 },
};

const pct = (n: number, d: number) => d === 0 ? '—' : `${Math.round((n / d) * 100)}%`;
const md: string[] = [];
md.push('# 编排器 V-Bench v2.1 · 第三评估轴：静态项目结构预检（preflight）', '');
md.push(`- 生成时间：${summary.generatedAt}`);
md.push(`- 被测夹具：\`${summary.product}\`（${summary.productFiles} 个文件）`);
md.push(`- 评估器：\`workflow-orchestrator/src/engines/project-integrity.ts\` · \`inspectProjectStructure\`（P3.GATE 静态预检）`);
md.push(`- 基准：${PREFLIGHT_BENCHMARK.name} —— ${PREFLIGHT_BENCHMARK.product}`);
md.push('');
md.push('## 汇总', '');
md.push('| 指标 | 数值 |', '| --- | --- |');
md.push(`| 种子缺陷总数 | ${defects.length} |`);
md.push(`| 检出（诊断包含期望 category 且 path 命中） | **${summary.defects.caughtEither} / ${defects.length}（${pct(summary.defects.caughtEither, defects.length)}）** |`);
md.push(`| 漏检 | ${summary.defects.missed} |`);
md.push(`| 对照（干净 / 注释 / 重命名 / 无扩展名导入） | **${summary.controls.ok} / ${controls.length} 通过 · 误报 ${summary.controls.falsePositives}** |`);
md.push(`| 平均耗时 | ${summary.timing.avgPreflightSec}s / 突变体 |`);
md.push('');
md.push('## 逐突变体明细', '');
md.push('| # | 突变体 | 类别 | 期望诊断 | 实际诊断（category @ path） | 判定 |');
md.push('| --- | --- | --- | --- | --- | --- |');
results.forEach((r, i) => {
  const expected = r.expectedCategories.length ? r.expectedCategories.join(', ') : '（无诊断）';
  const actual = r.diagnostics.length ? r.diagnostics.map(d => `${d.category} @ ${d.path}`).join('<br>') : '—';
  const verdict = r.verdict === 'caught' ? '✅ 检出' : r.verdict === 'ok' ? '✅ 通过' : r.verdict === 'missed' ? '❌ 漏检' : r.verdict === 'false-positive' ? '❌ 误报' : '⚠ 错误';
  md.push(`| ${i + 1} | \`${r.id}\` ${r.title} | ${r.category} | ${expected} | ${actual} | ${verdict}${r.note ? `（${r.note}）` : ''} |`);
});
md.push('');
md.push('## 说明', '');
md.push('- 这是对「静态预检引擎自身」的突变测试：缺陷 = 预检必须打出期望类别的诊断并定位到 importer / HTML / manifest 文件（可被缺陷台账按路径派单）；对照 = 必须 0 诊断。');
md.push('- 预检是**确定性、毫秒级**的第三评估轴：不运行测试、不启动浏览器，与 AC 测试层 / 独立浏览器门禁互补（预检拦截「结构性问题」，测试与门禁验证「行为正确性」）。');
md.push('- 复跑：`node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-preflight.mts`；夹具见 `benchmark/fixtures/mini-shop/`。');
md.push('');

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, 'vbench-preflight-results.json'), JSON.stringify({ summary, results }, null, 2) + '\n', 'utf8');
writeFileSync(join(OUT_DIR, 'vbench-preflight-report.md'), md.join('\n'), 'utf8');
console.log(`完成 [preflight]：缺陷 ${summary.defects.caughtEither}/${defects.length} 检出 · 漏检 ${summary.defects.missed} · 对照 ${summary.controls.ok}/${controls.length} · 误报 ${summary.controls.falsePositives}`);
console.log('结果：', join(OUT_DIR, 'vbench-preflight-results.json'), '|', join(OUT_DIR, 'vbench-preflight-report.md'));
process.exit(summary.defects.missed === 0 && summary.controls.falsePositives === 0 ? 0 : 1);
