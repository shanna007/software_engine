/**
 * V-Bench 突变体清单校验：不跑测试/浏览器，只检查每个突变体的 edit 是否能
 * 在对应产物源码里精确命中（唯一命中，或 replaceAll 至少 1 次）。
 *
 * 用法（在 orchestrator 仓库根目录）：
 *   node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/validate-mutants.mts [--suite campus-v2|cli-r2]
 * 若 cli-r2 产物尚未解压，可用 --r2-dir <已解压目录> 指定，或默认使用已解压的
 * 送审/04-验收材料/native-cli-thread/_r2-product（由 prepare-products 解压）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MUTANTS } from './mutants.mjs';
import { R2_MUTANTS } from './mutants-cli-r2.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const args = process.argv.slice(2);
const opt = (name: string, fallback?: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const only = opt('suite', 'all');

interface Suite {
  id: string;
  product: string;
  mutants: Array<{id: string; kind: string; edits: Array<{file: string; find: string; replace: string; replaceAll?: boolean}>}>;
}

const suites: Record<string, Suite> = {
  'campus-v2': {
    id: 'campus-v2',
    product: resolve(REPO_ROOT, opt('campus-dir', '送审/04-验收材料/unzipped-product')!),
    mutants: MUTANTS as Suite['mutants'],
  },
  'cli-r2': {
    id: 'cli-r2',
    product: resolve(REPO_ROOT, opt('r2-dir', '送审/04-验收材料/native-cli-thread/_r2-product')!),
    mutants: R2_MUTANTS as Suite['mutants'],
  },
};

let failed = 0;
let checkedEdits = 0;
for (const suite of Object.values(suites)) {
  if (only !== 'all' && only !== suite.id) continue;
  if (!existsSync(suite.product)) {
    console.log(`[SKIP] ${suite.id}: 产物目录不存在 ${suite.product}`);
    continue;
  }
  let bad = 0;
  for (const m of suite.mutants) {
    for (const edit of m.edits) {
      checkedEdits += 1;
      const file = join(suite.product, edit.file);
      if (!existsSync(file)) {
        console.log(`✖ ${suite.id} ${m.id}: 文件不存在 ${edit.file}`);
        bad += 1;
        continue;
      }
      const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      const hits = text.split(edit.find).length - 1;
      if (edit.replaceAll ? hits < 1 : hits !== 1) {
        console.log(`✖ ${suite.id} ${m.id}: ${edit.file} 命中 ${hits} 次（${edit.replaceAll ? '应 >=1' : '应 =1'}） find=${JSON.stringify(edit.find.slice(0, 70))}`);
        bad += 1;
      }
    }
  }
  const defects = suite.mutants.filter(m => m.kind === 'defect').length;
  console.log(`${bad === 0 ? '[PASS]' : '[FAIL]'} ${suite.id}: ${suite.mutants.length} 个突变体（缺陷 ${defects} + 对照 ${suite.mutants.length - defects}），edit 全部精确命中=${bad === 0}${bad ? `（${bad} 处异常）` : ''}`);
  failed += bad;
}
console.log(`checked edits: ${checkedEdits} | failures: ${failed}`);
if (failed > 0) process.exit(1);
