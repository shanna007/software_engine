#!/usr/bin/env node
/**
 * P2.T15 acceptance runner: executes every AC command listed in the task
 * contract one by one against the real production modules (each test file
 * starts src/web/server.mjs or opens real node:sqlite files on temp DB_PATH).
 *
 * Usage: node scripts/acceptance.mjs [AC-01 AC-13 ...]
 * No npm dependencies; exits non-zero as soon as any AC test file fails.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

export const ACCEPTANCE = [
  { ac: 'AC-01', fr: 'FR-01', file: 'test/auth.test.mjs', title: '学号绑定与令牌签发' },
  { ac: 'AC-02', fr: 'FR-02', file: 'test/catalog.test.mjs', title: '商品发布与图片上传' },
  { ac: 'AC-03', fr: 'FR-03', file: 'test/search.test.mjs', title: 'SQLite 索引组合筛选与排序' },
  { ac: 'AC-04', fr: 'FR-04', file: 'test/cart-order.test.mjs', title: '事务原子预占库存与超卖拒绝' },
  { ac: 'AC-05', fr: 'FR-05', file: 'test/order-state.test.mjs', title: '六态订单状态机与非法迁移' },
  { ac: 'AC-06', fr: 'FR-06', file: 'test/payment-idempotent.test.mjs', title: '支付回调签名与持久化幂等去重' },
  { ac: 'AC-07', fr: 'FR-09', file: 'test/review-complaint.test.mjs', title: '双向评价与投诉工单升级' },
  { ac: 'AC-08', fr: 'FR-11', file: 'test/admin-audit.test.mjs', title: '商品审核、下架与运营看板' },
  { ac: 'AC-09', fr: 'FR-13', file: 'test/permission-403.test.mjs', title: '越权访问返回 403 并记审计' },
  { ac: 'AC-10', fr: 'NFR-02', file: 'test/money-integer.test.mjs', title: '金额整数分存储与运算' },
  { ac: 'AC-11', fr: 'FR-15', file: 'test/ui-smoke.test.mjs', title: '五个浏览器页面与移动端交互' },
  { ac: 'AC-12', fr: 'FR-16', file: 'test/health-restart.test.mjs', title: '健康检查与异常重启恢复' },
  { ac: 'AC-13', fr: 'NFR-07', file: 'test/persistence.test.mjs', title: 'SQLite 迁移与跨重启持久化' },
  { ac: 'AC-14', fr: 'NFR-03/05', file: 'test/concurrency.test.mjs', title: '并发下单不超卖与并发回调幂等' },
  { ac: 'AC-15', fr: 'NFR-01', file: 'test/search-performance.test.mjs', title: '万级 SQLite 商品索引搜索 p95' },
];

const args = process.argv.slice(2);
const selected = args.length
  ? ACCEPTANCE.filter((item) => args.some((arg) => arg.toUpperCase() === item.ac || arg === item.file))
  : ACCEPTANCE;

if (selected.length === 0) {
  console.error(`未匹配到验收项。可用：${ACCEPTANCE.map((item) => item.ac).join(' ')}`);
  process.exit(2);
}

const results = [];
for (const item of selected) {
  const started = performance.now();
  const run = spawnSync(
    process.execPath,
    ['--test', '--test-force-exit', '--test-timeout=30000', item.file],
    { cwd: ROOT, encoding: 'utf8', env: process.env },
  );
  const durationMs = performance.now() - started;
  const ok = run.status === 0;
  const summary = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  const pass = /pass (\d+)/.exec(summary)?.[1] ?? '?';
  const fail = /fail (\d+)/.exec(summary)?.[1] ?? '?';
  results.push({ ...item, ok, pass, fail, durationMs });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${item.ac} ${item.fr} ${item.file} (pass=${pass} fail=${fail} ${durationMs.toFixed(0)}ms) ${item.title}`);
  if (!ok) console.error(summary.split('\n').slice(-40).join('\n'));
}

const failed = results.filter((item) => !item.ok);
console.log(`\n验收汇总：${results.length - failed.length}/${results.length} 通过${failed.length ? `，失败：${failed.map((item) => item.ac).join(', ')}` : ''}`);
process.exit(failed.length ? 1 : 0);
