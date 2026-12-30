/**
 * 生成 V-Bench v2.1 公开数据集清单：benchmark/dataset/vbench-v2.json
 * 用法：node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/build-dataset.mts
 * 数据来源：benchmark/mutants.mjs（campus-v2）、mutants-cli-r2.mjs（cli-r2）、mutants-preflight.mjs（preflight）。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BENCHMARK, MUTANTS } from './mutants.mjs';
import { R2_BENCHMARK, R2_MUTANTS } from './mutants-cli-r2.mjs';
import { PREFLIGHT_BENCHMARK, PREFLIGHT_MUTANTS } from './mutants-preflight.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(HERE, 'dataset');

interface Mutant {
  id: string; kind: 'control' | 'benign' | 'defect'; layer: string; category: string;
  title: string; expect?: string;
  expectCategories?: string[]; expectPaths?: string[];
  edits: Array<{file: string; find: string; replace: string; replaceAll?: boolean}>;
}

const toEntry = (product: string, m: Mutant, preflight = false) => ({
  product,
  id: m.id,
  kind: m.kind,
  layer: m.layer,
  category: m.category,
  title: m.title,
  expectation: preflight
    ? (m.kind === 'defect' ? 'preflight-diagnostic-category-and-path-match' : 'pass-zero-diagnostics')
    : (m.kind === 'defect' ? 'caught-by-either-layer' : 'pass-no-false-positive'),
  ...(preflight ? { expectCategories: m.expectCategories ?? [], expectPaths: m.expectPaths ?? [] } : {}),
  edits: m.edits,
});

const dataset = {
  name: '编排器 V-Bench v2.1',
  version: '2.1.0',
  generatedAt: new Date().toISOString(),
  description: 'Three-axis seeded-defect verification benchmark for agent delivery pipelines: (1) AC test layer (node --test) and (2) independent real-browser gate (Edge/Chromium + persistent SQLite) on two independent implementations of the same campus second-hand marketplace requirement, plus (3) a deterministic static project-integrity preflight axis on a minimal Node/ESM + static HTML fixture.',
  evaluation: {
    layers: [
      {id: 'tests', label: 'AC test layer: node --test --test-force-exit --test-timeout=30000 (campus-v2, cli-r2)'},
      {id: 'browser', label: 'Independent browser gate: real Edge/Chromium login -> search -> add-to-cart -> checkout -> orders -> restart persistence (campus-v2, cli-r2)'},
      {id: 'preflight', label: 'Static project-integrity preflight: inspectProjectStructure (package.json validity, local import resolution, declared external deps, static HTML module entry/stylesheet) (preflight)'},
    ],
    verdict: {
      productDefect: 'caught if tests exit code != 0 OR browser gate passed=false; otherwise missed',
      productControl: 'ok if both layers pass; otherwise false-positive',
      preflightDefect: 'caught if every expectCategories entry appears in diagnostics AND every expectPaths entry is among diagnostic paths; otherwise missed',
      preflightControl: 'ok if diagnostics.length == 0; otherwise false-positive',
    },
    injection: 'copy product/fixture to temp dir, normalize CRLF to LF, apply exact string replacements; injection fails loudly if find hits != 1 (or < 1 when replaceAll)',
  },
  schema: {
    product: 'suite id (campus-v2 | cli-r2 | preflight)',
    id: 'mutant id (unique within suite)',
    kind: 'defect | benign | control',
    layer: 'web | domain | preflight | benign | control',
    category: 'defect category (Chinese label used in reports)',
    title: 'human-readable defect description',
    expectation: 'caught-by-either-layer / pass-no-false-positive (product suites); preflight-diagnostic-category-and-path-match / pass-zero-diagnostics (preflight suite)',
    expectCategories: 'preflight only: expected diagnostic categories (import_missing | dependency_missing | manifest_invalid | html_entry_missing | html_style_missing)',
    expectPaths: 'preflight only: expected diagnostic file paths (importer / HTML / package.json)',
    edits: 'array of {file, find, replace, replaceAll?} exact edits relative to product/fixture root',
  },
  products: [
    {
      id: 'campus-v2',
      kind: 'product',
      name: BENCHMARK.product,
      benchmark: BENCHMARK.name,
      productPath: '送审/04-验收材料/unzipped-product',
      productFiles: 113,
      tests: {files: 16, cases: 73},
      mutants: 34,
      defects: 31,
      controls: 3,
      layers: BENCHMARK.layers,
    },
    {
      id: 'cli-r2',
      kind: 'product',
      name: R2_BENCHMARK.product,
      benchmark: R2_BENCHMARK.name,
      productPath: '送审/04-验收材料/native-cli-thread/complex-case-1-campus-marketplace-wf009-run-e445001c-final-snapshot.zip',
      productFiles: 172,
      tests: {testFiles: 17, moduleTestFiles: 3, cases: 43},
      mutants: 20,
      defects: 17,
      controls: 3,
      layers: R2_BENCHMARK.layers,
    },
    {
      id: 'preflight',
      kind: 'preflight',
      name: PREFLIGHT_BENCHMARK.product,
      benchmark: PREFLIGHT_BENCHMARK.name,
      productPath: 'benchmark/fixtures/mini-shop',
      productFiles: 6,
      tests: null,
      mutants: 13,
      defects: 9,
      controls: 4,
      layers: PREFLIGHT_BENCHMARK.layers,
    },
  ],
  mutants: [
    ...(MUTANTS as Mutant[]).map(m => toEntry('campus-v2', m)),
    ...(R2_MUTANTS as Mutant[]).map(m => toEntry('cli-r2', m)),
    ...(PREFLIGHT_MUTANTS as Mutant[]).map(m => toEntry('preflight', m, true)),
  ],
};

for (const prod of dataset.products) {
  const own = dataset.mutants.filter(m => m.product === prod.id && m.kind === 'defect');
  (prod as Record<string, unknown>).defectsByLayer = {
    web: own.filter(m => m.layer === 'web').length,
    domain: own.filter(m => m.layer === 'domain').length,
    preflight: own.filter(m => m.layer === 'preflight').length,
  };
}
const defects = dataset.mutants.filter(m => m.kind === 'defect').length;
const controls = dataset.mutants.length - defects;
mkdirSync(OUT_DIR, {recursive: true});
writeFileSync(resolve(OUT_DIR, 'vbench-v2.json'), JSON.stringify(dataset, null, 2) + '\n', 'utf8');
console.log(`V-Bench v2.1 dataset written: ${OUT_DIR}\\vbench-v2.json | suites=${dataset.products.length} mutants=${dataset.mutants.length} defects=${defects} controls=${controls}`);
