#!/usr/bin/env node
// P2.T15 自动化验收总入口：逐条独立执行 15 个 AC 的 node --test 命令并汇总结果。
// 用法：node scripts/verify-ac.mjs [--bail]   仅使用 Node.js 内置模块。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 与 docs / README / 编排验收命令一一对应的 AC 清单。 */
export const ACCEPTANCE = [
  { ac: 'AC-01', refs: 'FR-01', file: 'test/auth.test.mjs' },
  { ac: 'AC-02', refs: 'FR-02', file: 'test/catalog.test.mjs' },
  { ac: 'AC-03', refs: 'FR-03', file: 'test/search.test.mjs' },
  { ac: 'AC-04', refs: 'FR-04', file: 'test/cart-order.test.mjs' },
  { ac: 'AC-05', refs: 'FR-05', file: 'test/order-state.test.mjs' },
  { ac: 'AC-06', refs: 'FR-06', file: 'test/payment-idempotent.test.mjs' },
  { ac: 'AC-07', refs: 'FR-09', file: 'test/review-complaint.test.mjs' },
  { ac: 'AC-08', refs: 'FR-11', file: 'test/admin-audit.test.mjs' },
  { ac: 'AC-09', refs: 'FR-13', file: 'test/permission-403.test.mjs' },
  { ac: 'AC-10', refs: 'NFR-02', file: 'test/money-integer.test.mjs' },
  { ac: 'AC-11', refs: 'FR-15', file: 'test/ui-smoke.test.mjs' },
  { ac: 'AC-12', refs: 'FR-16', file: 'test/health-restart.test.mjs' },
  { ac: 'AC-13', refs: 'NFR-07/FR-01/FR-06/FR-16', file: 'test/persistence.test.mjs' },
  { ac: 'AC-14', refs: 'NFR-03/NFR-05/FR-04', file: 'test/concurrency.test.mjs' },
  { ac: 'AC-15', refs: 'NFR-01', file: 'test/search-performance.test.mjs' },
];

function parseSummary(output) {
  const pick = (key) => {
    const m = output.match(new RegExp(`(?:ℹ|#)\\s*${key}\\s+(\\d+)`));
    return m ? Number(m[1]) : null;
  };
  return { tests: pick('tests'), pass: pick('pass'), fail: pick('fail'), skipped: pick('skipped') };
}

export function runAcceptance(entries = ACCEPTANCE, { bail = false } = {}) {
  const results = [];
  for (const entry of entries) {
    const started = Date.now();
    const child = spawnSync(process.execPath, ['--test', entry.file], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024,
    });
    const output = `${child.stdout ?? ''}\n${child.stderr ?? ''}`;
    const summary = parseSummary(output);
    const ok = child.status === 0 && (summary.fail ?? 0) === 0 && (summary.skipped ?? 0) === 0;
    const result = { ...entry, ok, exitCode: child.status, ms: Date.now() - started, ...summary };
    results.push(result);
    const status = ok ? 'PASS' : 'FAIL';
    console.log(`${status} ${entry.ac} [${entry.refs}] node --test ${entry.file} (${result.ms}ms, tests=${summary.tests ?? '?'}, pass=${summary.pass ?? '?'}, fail=${summary.fail ?? '?'}, skipped=${summary.skipped ?? '?'})`);
    if (!ok) {
      const tail = output.trim().split(/\r?\n/).slice(-40).join('\n');
      console.error(`\n--- ${entry.ac} 失败输出（末尾 40 行）---\n${tail}\n`);
      if (bail) break;
    }
  }
  return results;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const bail = process.argv.includes('--bail');
  const results = runAcceptance(ACCEPTANCE, { bail });
  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  console.log(`\n自动化验收汇总：${passed}/${results.length} 条 AC 通过${failed.length ? `，失败：${failed.map((r) => r.ac).join(', ')}` : ''}`);
  process.exitCode = failed.length === 0 && results.length === ACCEPTANCE.length ? 0 : 1;
}
