# 编排器 V-Bench v2.1 · 三评估轴验证基准（seeded-defect benchmark）

> 一句话：**给验证系统自己出题**——对**两个独立实现**的「校园二手交易平台」注入 **48 个种子缺陷**（另加 6 个对照），用 **AC 测试层** 与 **独立浏览器门禁** 评测；再加**第三评估轴**：对 `mini-shop` 静态工程夹具注入 **9 个结构缺陷**（另加 4 个对照），评测**静态项目结构预检**引擎本身。
> 最新结果（2026-12-28）：**3 套件 × 67 突变体（57 缺陷 + 10 对照）→ 57/57 检出（100%）· 漏检 0 · 误报 0**；全量约 3.5 分钟（jobs=3，preflight 毫秒级）。

编排器的差异化优势是**验证体系**（证据契约、独立浏览器门禁、缺陷台账、项目结构静态预检），所以基准直接考「验证系统本身靠不靠谱」——用**两个不同执行线程独立写出的产物**检验跨产物可复用性，用**第三评估轴**检验静态预检引擎既拦得住结构缺陷也不误伤良性改动。

## 1 · 被测对象与判定口径

| 层 | 实现 | 判定「检出」 | 适用套件 |
| --- | --- | --- | --- |
| **AC 测试层** | 产物自带测试（`node --test --test-force-exit --test-timeout=30000`；A：16 文件 / 73 用例；C：17 个 test 文件 + 3 个模块内测试 / 43 用例） | 退出码非 0 | `campus-v2`、`cli-r2` |
| **独立浏览器门禁** | `workflow-orchestrator/src/engines/browser-gate.ts` · `runBrowserGate(dir, {requirePersistentSqlite:true})`：真实 Edge/Chromium 打开 `/`、`/products`、`/cart`、`/orders`、`/profile`，完成 登录 → 关键词搜索 → 加购 → 下单 → 检查 SQLite 表/行数增长 → 换端口重启 → 会话与订单仍在 | `passed=false` | `campus-v2`、`cli-r2` |
| **静态项目结构预检（第三轴）** | `workflow-orchestrator/src/engines/project-integrity.ts` · `inspectProjectStructure(dir)`：`package.json` 合法性、`src/**` 相对导入可解析、外部包是否在 `package.json` 声明、静态 HTML module 入口与样式表引用（不跑测试、不启浏览器，毫秒级、确定性） | 诊断包含期望 `category` 且 `path` 命中期望文件 | `preflight`（`mini-shop` 夹具） |

- **检出（并集）**：任一层判定失败；**误报**：零缺陷产物或良性改动（仅注释、局部变量重命名）被任一层判失败。
- 每个突变体都是对产物源码的**最小精确字符串替换**；`find` 未命中或（非 `replaceAll` 时）命中次数 ≠ 1 直接报错，避免「突变没生效」的假结果。注入前把文件统一为 LF（R2 快照 ZIP 在 Windows 解压可能是 CRLF）。
- 测试层与浏览器门禁在同一突变体副本上**并行**执行；对照组与缺陷组用同一流程、同一命令。

### 两个独立产物

| 套件 | 来源 | 规模 | 测试 | 缺陷（web / domain） | 对照 |
| --- | --- | --- | --- | --- | --- |
| `campus-v2`（Product A） | native-api 工具回路交付的 v2 加厚版（`run-c8fb557e`） | 113 文件 | 16 文件 / 73 用例 | 31（9 / 22） | 3 |
| `cli-r2`（Product C） | 原生 CLI Agent 线程 R2 独立实现（`run-e445001c`，WF-009，最终快照 172 文件） | 172 文件 | 17 + 3 文件 / 43 用例 | 17（5 / 12） | 3 |

两份产物由不同执行线程从同一需求规格从零写出，模块划分完全不同（A：`src/data/*` 仓库 + 页面；C：`src/services/*` 分层 + `src/shared/index.mjs` 统一导出），因此同一套基准跨产物复用检验的是**验证系统**而不是某一份代码。

## 2 · 缺陷目录（48 个）

### 2.1 Product A `campus-v2`（31 个 = v1 的 20 个 + v2 新增 11 个）

| 组 | 突变体 | 缺陷 | 预期 |
| --- | --- | --- | --- |
| 端到端 / 浏览器可见（9） | `M01` | `/profile` 登录表单缺学号输入框 | 测试 + 门禁 |
| | `M02` | 空库不再预置种子商品 | **仅门禁** |
| | `M03` | 未登录访问 `/cart` 不引导登录 | 测试 |
| | `M04` | 购物车缺少「提交订单」按钮 | **仅门禁** |
| | `M05` | 「我的订单」恒为空列表 | 测试 + 门禁 |
| | `M06` | 会话只存进程内 Map（重启丢失） | 测试 + 门禁 |
| | `M07` | 商品列表页忽略 `keyword` | 测试 + 门禁 |
| | `M20` | 列表「加入购物车」按钮提交到失效路由 | **仅门禁** |
| | `M08` | `/readyz` 恒返回 `{status:"ok"}` | 仅测试 |
| 领域 / 服务层（11） | `M09` | 支付回调跳过 `callback_token` 幂等去重 | 仅测试 |
| | `M10` | 元转分只取角位（`12.34 → 1230`） | 仅测试 |
| | `M11` | 支付回调跳过 HMAC-SHA256 验签 | 仅测试 |
| | `M12` | 学生访问运营接口不再 403 | 仅测试 |
| | `M13` | 订单状态机非法迁移放行 | 仅测试 |
| | `M14` | 下单预占库存不做余量校验与原子扣减 | 仅测试 |
| | `M15` | `appendAudit` 不落审计日志 | 仅测试 |
| | `M16` | 重复评价改为覆盖写入 | 仅测试 |
| | `M17` | 取消「最多 9 张图片」上限（服务层 + 数据层同时缺失） | 仅测试 |
| | `M18` | 搜索 `buildSearchPlan` 忽略 `keyword` | 仅测试 |
| | `M19` | 超时投诉工单不再自动升级 | 仅测试 |
| v2 新增（11） | `M21` | 评价信用分权重全部归零 | 仅测试 |
| | `M22` | 未完成订单也可评价 | 仅测试 |
| | `M23` | 登出不撤销会话（revoked 写 0） | 仅测试 |
| | `M24` | 刷新会话不撤销旧会话 | 仅测试 |
| | `M25` | 学号脱敏失效（原样返回完整学号） | 仅测试 |
| | `M26` | 状态迁移判定 `canTransition` 恒 false（合法链被判非法） | 仅测试 |
| | `M27` | 搜索忽略最高价上限 `maxCents` | 仅测试 |
| | `M28` | 价格升序排序写反（`price_asc` 实际降序） | 仅测试 |
| | `M29` | 图片 MIME 白名单校验被移除 | 仅测试 |
| | `M30` | 站内消息会话不校验参与人（非买卖双方可看） | 仅测试 |
| | `M31` | 已下架商品仍可加入购物车 | 仅测试 |

> 说明：`M30`/`M31` 走 HTTP 路由层，只有 AC 测试里的 HTTP 集成测试覆盖，因此 `layer` 记为 `domain`（测试层主检）。

### 2.2 Product C `cli-r2`（17 个）

| 组 | 突变体 | 缺陷 | 预期 |
| --- | --- | --- | --- |
| 端到端 / 浏览器可见（5） | `R2-M01` | `/profile` 登录表单缺学号输入框 | 测试 + 门禁 |
| | `R2-M02` | 空库不再预置种子商品 | 测试 + 门禁 |
| | `R2-M03` | 购物车缺少「提交订单」按钮 | 测试（门禁未检出，如实记录） |
| | `R2-M04` | 列表「加入购物车」表单提交到失效路由 | 测试 + 门禁 |
| | `R2-M05` | 共享搜索构造器忽略 keyword | 测试 + 门禁 |
| 领域 / 服务层（12） | `R2-M06` | 支付回调跳过 HMAC-SHA256 验签 | 仅测试 |
| | `R2-M07` | 同 token 不同载荷不再 409（冲突被吞） | 仅测试 |
| | `R2-M08` | 支付回调跳过 `callback_token` 幂等去重 | 仅测试 |
| | `R2-M09` | 元转分丢弃分位 | 仅测试 |
| | `R2-M10` | 角色守卫不再校验角色 | 仅测试 |
| | `R2-M11` | 订单访问守卫对任意用户放行 | 仅测试 |
| | `R2-M12` | 订单非法状态迁移返回 cancelled 而非 409 | 仅测试 |
| | `R2-M13` | `appendAuditLog` 直接返回 0 | 仅测试 |
| | `R2-M14` | 超时投诉不再自动升级 | 仅测试 |
| | `R2-M15` | 会话解析忽略 `revoked_at`（登出后仍有效） | 仅测试 |
| | `R2-M16` | 图片数量上限校验移除 | 仅测试 |
| | `R2-M17` | 下单预占库存失败后不再拒绝（超卖） | 仅测试 |

### 2.3 Product P（第三评估轴）`preflight`：mini-shop 静态工程夹具（9 个结构缺陷 + 4 个对照）

被测夹具 `benchmark/fixtures/mini-shop/`：最小但完整的 Node/ESM + 静态 HTML 工程（`package.json` 声明 `dayjs`；`index.html` 引用 `styles/app.css` 与 module 入口 `src/main.js`；`src/main.js → src/lib/format.js → src/lib/money.js`）。

| 突变体 | 类别 | 注入的结构缺陷 | 期望诊断（category @ path） |
| --- | --- | --- | --- |
| `PF-M01` | 本地导入 | 直接导入指向不存在的 `./lib/format-missing.js` | `import_missing` @ `src/main.js` |
| `PF-M02` | 本地导入 | 传递导入指向不存在的 `./money-v2.js` | `import_missing` @ `src/lib/format.js` |
| `PF-M03` | 依赖声明 | 导入未声明的外部包 `lodash` | `dependency_missing` @ `src/main.js` |
| `PF-M04` | 依赖声明 | 导入未声明的 scoped 包 `@acme/zod` | `dependency_missing` @ `src/main.js` |
| `PF-M05` | 清单合法性 | `package.json` 非法 JSON（多余逗号） | `manifest_invalid` @ `package.json` |
| `PF-M06` | 静态 HTML | module 入口脚本指向不存在的 `/src/app.js` | `html_entry_missing` @ `index.html` |
| `PF-M07` | 静态 HTML | 样式表指向不存在的 `/styles/theme.css` | `html_style_missing` @ `index.html` |
| `PF-M08` | 静态 HTML | `<script type="module">` 没有 `src` | `html_entry_missing` @ `index.html` |
| `PF-M09` | 依赖声明 | 删除 `dayjs` 声明但源码仍导入 | `dependency_missing` @ `src/main.js` |

对照 4 个：`PF-CTRL-clean`（干净工程）、`PF-B01-comment-only`（仅加注释）、`PF-B02-local-rename`（局部变量 `cents → amount` 重命名）、`PF-B03-extensionless-import`（无扩展名相对导入 `./lib/format`，预检应能解析到 `format.js`）——都必须 0 诊断。

### 2.4 对照（每个产物 3 个）

`CTRL-clean` / `R2-CTRL-clean`（零缺陷）、`B01-comment-only` / `R2-B01-comment-only`（仅新增一行注释）、`B02-local-rename` / `R2-B02-local-rename`（局部变量重命名）。

### 2.4 设计过程中踩过的坑

1. 首版 campus 有 9 个突变体「漏检」，排查发现产物里存在**并行实现**——测试走 `src/data/*` 数据层，而切片文件 `src/payment/p2-t6-impl.mjs` 等并未接入；改到测试真正执行的路径后全部检出。
2. `M17` 需要同时移除服务层与数据层的两道校验才构成真实缺陷（纵深防御生效）；`M09` 早期版本是等价突变，已替换为真正的幂等缺陷。
3. v2 首轮 `M26` 改 `src/order/p2-t5-impl.mjs` 的 `transitionOrder` 漏检（`data.transitionOrder` 走 `src/data/orders.mjs`），改成同文件被测试直接调用的 `canTransition` 后检出。
4. R2 快照 ZIP 解压后是 CRLF，多行 `find` 必须先统一换行；`applyEdits` 已统一 `\r\n → \n`。

## 3 · 结果（2026-12-28，Node v24.21.0 · win32 x64 · jobs=3）

### 3.0 总览（三评估轴）

| 套件 / 评估轴 | 缺陷 | 检出 | 对照通过 / 误报 | 用时 |
| --- | --- | --- | --- | --- |
| Product A `campus-v2`（AC 测试层 × 独立浏览器门禁） | 31 | **31 / 31（100%）** | 3 / 3 · 0 | 123s |
| Product C `cli-r2`（AC 测试层 × 独立浏览器门禁） | 17 | **17 / 17（100%）** | 3 / 3 · 0 | 89s |
| 第三评估轴 `preflight`（静态项目结构预检） | 9 | **9 / 9（100%）** | 4 / 4 · 0 | <1s |
| **合计** | **57** | **57 / 57（100%）** | **10 / 10 · 0** | 约 3.5 分钟 |

### 3.1 两个真实产物（AC 测试层 × 独立浏览器门禁）

| 指标 | Product A `campus-v2` | Product C `cli-r2` | 合计 |
| --- | --- | --- | --- |
| 产物 / 文件 / 测试 | native-api v2 · 113 · 73 用例 | CLI 线程 R2 · 172 · 43 用例 | 2 产物 |
| 种子缺陷 | 31 | 17 | **48** |
| 任一层检出（并集） | **31 / 31（100%）** | **17 / 17（100%）** | **48 / 48（100%）** |
| AC 测试层检出 | 28 | 17 | 45（94%） |
| 独立浏览器门禁检出 | 7 | 4 | 11（23%） |
| 两层均检出 | 4 | 4 | 8 |
| 仅 AC 测试层检出 | 24 | 13 | 37 |
| **仅独立浏览器门禁检出** | **3**（`M02`、`M04`、`M20`） | 0 | **3** |
| 两层均未检出 | 0 | 0 | **0** |
| 对照组通过 / 误报 | 3 / 3 · 0 | 3 / 3 · 0 | **6 / 6 · 0** |
| 用时 | 123s | 89s | 约 3.5 分钟 |
| 平均耗时（单突变体） | 测试 ~1s · 门禁 ~10s | 测试 ~4s · 门禁 ~12s | — |

分层矩阵：

| 产物 | 缺陷类别 | 数量 | 任一层检出 | 仅测试层 | 仅浏览器门禁 | 均未检出 |
| --- | --- | --- | --- | --- | --- | --- |
| `campus-v2` | 端到端 / 浏览器可见（web） | 9 | 9 | 2 | 3 | 0 |
| `campus-v2` | 领域 / 服务层约束（domain） | 22 | 22 | 22 | 0 | 0 |
| `cli-r2` | 端到端 / 浏览器可见（web） | 5 | 5 | 1 | 0 | 0 |
| `cli-r2` | 领域 / 服务层约束（domain） | 12 | 12 | 12 | 0 | 0 |

结论：
- **两层互补**：领域约束主要靠 AC 测试（domain 34/34 由测试层检出）；Product A 有 3 个端到端坏路径（种子商品、下单按钮、列表加购按钮）只有真实浏览器门禁能拦住——门禁存在的理由。
- **跨产物可复用**：同一套注入/评估流程对第二份独立实现直接生效（17/17、误报 0）。
- **零误报**：两份产物的注释/重命名良性改动全部通过。
- **可复验**：两产物全量约 3.5 分钟，数据集 JSON 可离线校验。

### 3.2 三配置消融（`--ablation`，2026-12-28 重跑）

同一批突变体分别用三种配置评测（`benchmark/results/vbench-ablation.*`、`benchmark/results/vbench-cli-r2-ablation.*`）：

| 产物 | 仅 AC 测试层 | 仅独立浏览器门禁 | 两层组合 |
| --- | --- | --- | --- |
| `campus-v2`（31 缺陷 + 3 对照） | 28 / 31（漏检 3：`M02`/`M04`/`M20` · 误报 0） | 7 / 31（漏检 24 · 误报 0） | **31 / 31（漏检 0 · 误报 0）** |
| `cli-r2`（17 缺陷 + 3 对照） | 17 / 17（漏检 0 · 误报 0） | 4 / 17（漏检 13 · 误报 0） | **17 / 17（漏检 0 · 误报 0）** |

> 历史（v1）：单产物 20 缺陷时消融为 仅测试 17/20 → 仅门禁 7/20 → 组合 20/20。

### 3.3 第三评估轴结果：静态结构预检 `preflight`

`benchmark/results/vbench-preflight-report.md` / `vbench-preflight-results.json`：9 / 9 结构缺陷全部检出（每个突变体恰好 1 条诊断，category 与 path 文件均命中期望，可被缺陷台账按路径派单）；4 / 4 对照 0 诊断、误报 0（含无扩展名导入的可解析性验证）；平均 <1ms / 突变体（毫秒级、确定性，不运行测试或浏览器）。

> 第三轴的意义：AC 测试与浏览器门禁验证「行为正确性」，静态预检在重命令/浏览器之前拦截「结构性问题」（导入路径、外部依赖声明、清单合法性、HTML 入口/样式）——三者互补，构成 V-Bench 的三评估轴。

### 3.4 真实产物评估：Product B（整案 CLI 线程 R1 首轮快照）

`benchmark/results/productb-cli-thread-snapshot.md` / `.json`：用同一套两层验证评估 `run-1a9e8c24` 首轮快照
（`送审/04-验收材料/native-cli-thread/complex-case-1-campus-marketplace-wf007-run-1a9e8c24-p2-snapshot.zip`，175 文件 / 17 测试文件 / 34 用例）：

| 层 | 结果 | 明细 |
| --- | --- | --- |
| AC 测试层（产物自写） | **通过 34 / 34**（3.9s） | 自写测试全绿，但没覆盖「空库首屏」 |
| 独立浏览器门禁 | **失败**（8.0s） | `/products 搜索前没有可加购商品`、`/products 缺少可用的加购控件`（空库未预置种子商品） |

这是「为什么需要独立门禁」的第二个真实证据：产物自己写的 34 个测试全过，独立门禁在全新空库上启动服务仍然抓到真实缺口；其改进后的实现即 Product C（R2，17/17 检出）。

### 3.5 公开数据集

`benchmark/dataset/vbench-v2.json`（约 48 KB）：**67 个突变体**（57 缺陷 + 10 对照）的完整 `edits`（`file / find / replace / replaceAll`）+ 三个套件元数据（含 `defectsByLayer`；preflight 条目带 `expectCategories` / `expectPaths`）+ 三评估轴口径 + Schema 说明；由 `benchmark/build-dataset.mts` 生成，说明见 [`dataset/README.md`](dataset/README.md)。

## 4 · 复跑与扩展

在 orchestrator 仓库根目录执行：

```powershell
# 校验产物套件 54 个突变体 edit 在对应产物源码中精确命中（不跑测试/门禁）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/validate-mutants.mts

# 两产物 + 预检三套件完整基准并汇总（约 3.5 分钟，jobs=3）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --jobs 3
# 只跑第三评估轴（静态预检，毫秒级）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-preflight.mts
# 追加两产物 × 三配置消融（约 8 分钟）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --jobs 3 --ablation
# 仅用已有 JSON 重新汇总（约 1 秒）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --reuse --ablation

# 单产物（campus-v2 默认 / cli-r2 首次自动从 R2 快照 ZIP 解压到 _r2-product）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench.mts --suite cli-r2 --jobs 3
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench.mts --suite campus-v2 --ablation --jobs 3
# 只跑某个突变体并保留副本人工复核 / 只跑一层
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench.mts --suite campus-v2 --only M02-seed-products-removed --keep
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench.mts --suite cli-r2 --skip-browser
```

新增突变体：在 [`mutants.mjs`](mutants.mjs)（campus-v2）或 [`mutants-cli-r2.mjs`](mutants-cli-r2.mjs)（cli-r2）追加一条 `{ id, kind, layer, category, title, edits }`；新增产物：在 `vbench.mts` 的 `SUITES` 登记一份新套件 + 突变目录。改完先跑 `validate-mutants.mts`。

退出码：`0` 表示所有缺陷被检出且对照组无误报；`1` 表示存在漏检/误报/异常。

## 5 · 文件

| 文件 | 说明 |
| --- | --- |
| `benchmark/mutants.mjs` | Product A `campus-v2` 突变目录（3 对照 + 31 缺陷） |
| `benchmark/mutants-cli-r2.mjs` | Product C `cli-r2` 突变目录（3 对照 + 17 缺陷） |
| `benchmark/mutants-preflight.mjs` | 第三评估轴 `preflight` 突变目录（4 对照 + 9 结构缺陷） |
| `benchmark/fixtures/mini-shop/` | 静态预检轴被测夹具（6 文件最小工程） |
| `benchmark/vbench-preflight.mts` | 第三评估轴运行器（调用 `inspectProjectStructure`，毫秒级） |
| `benchmark/results/vbench-preflight-report.md` / `.json` | 第三评估轴逐突变体报告 |
| `benchmark/vbench.mts` | 运行器（复制/解压产物 → 注入 → 并行跑两层 → 汇总；`--suite`、`--ablation`、`--only`、`--keep`、`--jobs`、`--skip-*`） |
| `benchmark/vbench-multi.mts` | 多产物总运行器与汇总（`vbench-v2.md/.json`，含消融表） |
| `benchmark/validate-mutants.mts` | 54 个突变体 edit 精确命中校验（58 处 edit） |
| `benchmark/build-dataset.mts` | 生成 `benchmark/dataset/vbench-v2.json` |
| `benchmark/dataset/vbench-v2.json` / `README.md` | 公开数据集清单 + Schema / 分布 / 复跑 / 局限 |
| `benchmark/results/vbench-v2.md` / `.json` | 多产物总报告（本文件 §3 数据来源） |
| `benchmark/results/vbench-report.md` / `vbench-results.json` | Product A 逐突变体报告（34 个突变体） |
| `benchmark/results/vbench-cli-r2-report.md` / `vbench-cli-r2-results.json` | Product C 逐突变体报告（20 个突变体） |
| `benchmark/results/vbench-ablation.md` / `.json` | Product A 三配置消融（34 个突变体） |
| `benchmark/results/vbench-cli-r2-ablation.md` / `.json` | Product C 三配置消融（20 个突变体） |
| `benchmark/results/productb-cli-thread-snapshot.md` / `.json` | 真实产物 Product B 评估（§3.2） |
| `送审/04-验收材料/benchmark/` | 送审副本（报告 + 消融 + 数据集 + JSON） |

## 6 · 局限（如实）

- 种子缺陷是人工挑选的典型违规/偷懒模式（去鉴权、跳验签、吞幂等、忽略过滤条件、删按钮…），不是对缺陷空间的穷举；「100%」应读作「对这些已知模式有效」。
- 两个真实产物属于同一需求领域（校园二手），跨领域泛化（纯前端、数据管线、移动端或另外 2 个复杂案例）尚未覆盖；套件接口（`--suite` / `mutants-*.mjs`）已为新增产物准备好。第三评估轴（preflight）的夹具是人工构造的最小工程（不来自模型实跑），只用于检验静态预检引擎本身。
- 基准只评估「AC 测试层 + 独立浏览器门禁」两层，不评估界面美观、性能（除产物自带 1 万条搜索性能测试）与安全渗透。
- Product C 的 `R2-M03`（删下单按钮）由测试层拦住，浏览器门禁未检出——门禁的下单控件识别仍有收紧空间。
