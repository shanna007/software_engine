/**
 * 导出「校园二手交易平台 v3 种子目录」公开数据集：
 * 从送审/04-验收材料/unzipped-product/src/web/server.mjs 的 SEED_CATALOG 提取 31 件种子商品，
 * 统计院系 / 分类 / 校区 / 成色覆盖度，写入 benchmark/dataset/campus-catalog-v3.json。
 * 用法：node benchmark/export-catalog.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const serverFile = resolve(ROOT, '送审/04-验收材料/unzipped-product/src/web/server.mjs');
const source = readFileSync(serverFile, 'utf8');
const m = /const SEED_CATALOG = (\[[\s\S]*?\n\]);/.exec(source);
if (!m) { console.error('SEED_CATALOG not found'); process.exit(1); }
const catalog = (0, eval)(m[1]);
const sellers = ['SEED-SELLER 校园小站', 'SEED-SELLER-2 东区学长', 'SEED-SELLER-3 西区学姐', 'SEED-SELLER-4 南区同学'];
const conditions = { new: '全新', like_new: '几乎全新', good: '成色良好', fair: '有使用痕迹' };
const items = catalog.map(([title, description, condition, priceCents, campus, department, category, stock, sellerIndex], i) => ({
  id: i + 1, title, description, condition, conditionLabel: conditions[condition] || condition,
  priceCents, priceYuan: (priceCents / 100).toFixed(2), campus, department, category, stock,
  seller: sellers[sellerIndex] || sellers[0],
}));
const uniq = (xs) => [...new Set(xs)].sort((a, b) => a.localeCompare(b, 'zh-CN'));
const count = (xs) => xs.reduce((acc, x) => { acc[x] = (acc[x] || 0) + 1; return acc; }, {});
const dataset = {
  name: 'Campus Marketplace v3 · Seed Catalog Dataset',
  version: '3.0.0',
  generatedAt: new Date().toISOString(),
  source: '送审/04-验收材料/unzipped-product/src/web/server.mjs · SEED_CATALOG',
  description: '31 件校园二手种子商品目录，覆盖 20 个院系、12 个分类、5 个校区、4 种成色与 4 个种子卖家；用于商品列表筛选、分类浏览、关键词搜索与运营治理演示。',
  coverage: {
    total: items.length,
    departments: uniq(items.map(i => i.department)),
    categories: uniq(items.map(i => i.category)),
    campuses: uniq(items.map(i => i.campus)),
    conditions: uniq(items.map(i => i.condition)),
    sellers: sellers,
    byCategory: count(items.map(i => i.category)),
    byDepartment: count(items.map(i => i.department)),
    byCampus: count(items.map(i => i.campus)),
    byCondition: count(items.map(i => i.condition)),
  },
  items,
};
const out = resolve(HERE, 'dataset/campus-catalog-v3.json');
writeFileSync(out, JSON.stringify(dataset, null, 2) + '\n', 'utf8');
console.log(`catalog dataset written: ${out} | items=${items.length} departments=${dataset.coverage.departments.length} categories=${dataset.coverage.categories.length} campuses=${dataset.coverage.campuses.length} conditions=${dataset.coverage.conditions.length}`);
