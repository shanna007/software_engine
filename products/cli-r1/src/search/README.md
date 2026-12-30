# src/search — 搜索与筛选引擎（P2.T3 / FR-03 / NFR-01）

在 SQLite 内部完成「关键词 + 分类 + 院系 + 价格区间」组合筛选、发布时间/价格排序与分页的查询引擎。
所有匹配、排序、分页均由 SQLite 执行（FTS5 trigram / 参数化 `LIKE` / 复合索引），
不存在进程内数组过滤、硬编码样例或应用层锁。

## 模块布局

| 文件 | 职责 |
| --- | --- |
| `keyword.mjs` | 关键词分类：≥3 字符走 `products_fts MATCH ?`（FTS5 trigram 短语），1–2 字符走参数化 `LIKE ? ESCAPE '\'`（`%`/`_`/`\` 转义为字面量） |
| `sort.mjs` | 排序白名单（`newest` / `price_asc` / `price_desc`）与表别名校验，`ORDER BY` 只来自固定映射 |
| `query-builder.mjs` | 由 `parseProductSearchQuery` 的结果编译参数化 SQL 计划：WHERE 子句 + 绑定参数、计数语句、明细语句（含卖家展示字段 JOIN） |
| `engine.mjs` | `searchProducts(db, rawQuery)`、`countOnSaleProducts(db, filters)`、计数/取行辅助 |
| `explain.mjs` | 对引擎真实生成的语句执行 `EXPLAIN QUERY PLAN`，汇总是否命中 products 索引 / FTS5 / 全表扫描 |
| `index.mjs` | 统一出口（具名导出 + `search` 聚合对象 + 默认导出） |

## 对外 API

```js
import { searchProducts, countOnSaleProducts, explainSearch } from '../search/index.mjs';

const result = searchProducts(db, {
  keyword: '数据结构',        // 或 q；≥3 字符 FTS5 trigram，1–2 字符参数化 LIKE
  category: '教材',           // 可选
  department: '计算机',       // 可选
  minPrice: '10',             // 元（最多两位小数）或 minPriceCents: '1000'
  maxPrice: '200',            // 元或 maxPriceCents: '20000'
  sort: 'price_asc',          // newest（默认）| price_asc | price_desc 及 shared/query.mjs 中别名
  page: 1,
  pageSize: 20,               // 1–100，超出截断为 100
});
// → { items, page, pageSize, total, totalPages, sort }
```

- 入参解析、校验与错误码（`400 VALIDATION_ERROR` / `MONEY_INVALID_AMOUNT`）统一复用
  `src/shared/query.mjs` 的 `parseProductSearchQuery`，与 `GET /api/products`、`/products` 页面完全一致。
- `rawQuery` 可为普通对象、`URLSearchParams` 实例或查询串（可带前导 `?`），由 `normalizeSearchInput` / `parseSearchInput`
  归一化；重复键取最后一次出现的值，与路由层 `Object.fromEntries(searchParams.entries())` 语义一致。
- 结果只包含 `status = 'on_sale'` 的商品；`items` 默认经 `src/data/products.mjs` 的 `loadViews` 映射为商品视图
  （卖家公开信息 + 图片），可通过 `options.mapRows` 替换映射函数。
- 返回结构与 `src/data/search.mjs` 的 `searchProducts` 完全一致，可直接委托替换。

## 查询与索引对应关系

| 场景 | 主要访问路径 |
| --- | --- |
| 无筛选 / 最新发布 | `idx_products_status_published(status, published_at DESC, id DESC)` |
| 价格升序 / 降序 | `idx_products_status_price_asc` / `idx_products_status_price_desc`（`price_cents` 范围与排序同索引） |
| 分类 / 院系筛选 | `idx_products_status_category` / `idx_products_status_department`（计数可走覆盖索引） |
| 关键词 ≥3 字符 | `products_fts` 虚表 `MATCH`（trigram）→ `p.rowid IN (...)` 主键回表，再按 `status` / 范围过滤 |
| 关键词 1–2 字符 | `LIKE '%…%' ESCAPE '\'`（转义通配符）+ status 索引，万级数据 p95 远低于 300ms |

`explainSearch(db, rawQuery)` 返回：

```js
{
  sort, keyword,
  items: [{ id, parent, detail }],   // 明细语句的 EXPLAIN QUERY PLAN 行
  count: [{ id, parent, detail }],   // 计数语句的 EXPLAIN QUERY PLAN 行
  summary: {
    items: { usesProductsIndex, usesFts, fullScanProducts, details },
    count: { usesProductsIndex, usesFts, fullScanProducts, details },
    usesProductsIndex, usesFts, fullScanProducts,
  },
}
```

诊断与 `searchProducts` 使用同一个 `buildSearchPlan`，保证看到的就是真实执行的 SQL 与绑定参数。

## 约束与不变量

- 所有外部输入只作为绑定参数进入 SQL；`ORDER BY` 来自 `SORT_COLUMNS` 白名单，表别名经 `assertAlias` 校验。
- 计数查询不 JOIN 卖家表，不携带 `LIMIT/OFFSET`；明细查询 `LIMIT ? OFFSET ?` 绑定，`page` 超出范围返回空 `items` 且保留真实 `total`。
- `buildSearchPlan` 对直接调用也做防御性边界：`page ≥ 1`、`pageSize ∈ [1, 100]`（与 `parseProductSearchQuery` 的截断规则一致）。
- `searchProducts` 通过 `runInReadSnapshot` 在同一个 SQLite 读事务（`BEGIN DEFERRED`）中执行「计数 + 当前页 + 视图映射」，并发写入时 `total` 与 `items` 来自同一快照；若调用方已处于事务中（`db.isTransaction === true`）则直接复用，不嵌套事务。
- 不写数据库、不缓存结果：直接修改 SQLite（含触发器同步 FTS）后下一次调用立即生效。

## 验证

- `node --test test/search.test.mjs`（AC-03：组合筛选、排序、分页、非法参数、实时性、索引计划、`/products` 表单）
- `node --test test/search-performance.test.mjs`（AC-15：1 万条在售商品 6 类场景各 40 次采样 p95 < 300ms，EXPLAIN 命中复合索引与 FTS5）
