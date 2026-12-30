# src/search — 搜索与筛选引擎（FR-03 / NFR-01）

基于 `node:sqlite` 的 SQLite 查询引擎，面向 `products` 表与 `product_fts`
FTS5 trigram 虚拟表。过滤、排序、分页、分面统计全部在 SQLite 内完成，
不使用进程内数组过滤或结果缓存；直接写入 SQLite 文件后下一次查询立即可见。

## 模块

| 文件 | 职责 |
|---|---|
| `filters.mjs` | 复用 `parseSearchFilters` 校验关键词/分类/院系/校区/价格区间（整数分）/分页/排序；推导关键词匹配模式（`none` / `like` / `fts`）；生成保留筛选条件的分页查询串 |
| `query.mjs` | 参数化 SQL 生成：`buildSearchWhere`、`buildSearchPlan`、`explainSearchPlan`；FTS 短语转义、LIKE 通配符转义；排序 SQL |
| `engine.mjs` | 执行查询：`searchProducts`、`countProducts`、`computeSearchFacets`、`searchProductsWithFacets`、`explainSearch`、`inspectSearchIndexUsage`、`measureSearchLatency` |
| `index.mjs` | 公共导出入口 |

## 查询策略

- 关键词 ≥ 3 个 Unicode 码点：`p.id IN (SELECT rowid FROM product_fts WHERE product_fts MATCH ?)`，
  命中 FTS5 trigram 索引 `product_fts`。
- 关键词 1–2 个码点（常见中文短词）：`LIKE ... ESCAPE '\'`（转义 `% _ \`），
  与 `status/category/campus/department` 复合索引组合，1 万行数据下仍远低于 p95 300ms。
- 分类 / 院系 / 校区 / 价格区间 / 发布时间与价格排序：命中迁移 001 中的
  `idx_products_category_*`、`idx_products_campus_*`、`idx_products_department_*`、
  `idx_products_published_time`、`idx_products_status_price` 等索引。
- 仅返回 `status = 'published'` 的商品；所有用户输入以 `?` 绑定，绝不拼接 SQL。
- 价格以整数分传输与比较，`filtersToQuery` 仅用整数运算格式化元字符串。

## 分面

`computeSearchFacets(db, filters)` / `searchProductsWithFacets(db, input)` 在 SQLite 中
按维度聚合计数：计算某一维度的分面时省略该维度自身的筛选、保留其余全部条件
（关键词、其它维度、价格区间）；价格统计忽略价格上下限以给出可选范围。

## 诊断

`explainSearchPlan` 解析 `EXPLAIN QUERY PLAN`，返回 `usesFts`、`indexNames`、
`fullScanProducts` 等标记，可用于验收索引使用情况。
