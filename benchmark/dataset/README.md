# V-Bench v2.1 数据集（`benchmark/dataset/vbench-v2.json`）

> 公开的三评估轴种子缺陷验证基准数据集：**3 个套件 × 67 个突变体 = 57 个种子缺陷 + 10 个对照**
> （2 个独立真实产物 × 48 缺陷 + 6 对照，经 AC 测试层 × 独立浏览器门禁评测；1 个静态工程夹具 × 9 结构缺陷 + 4 对照，经静态项目结构预检评测）。
> 配套说明：`benchmark/README.md`（方法）、`benchmark/results/vbench-v2.md`（总报告）。

## 1 · 这是什么

V-Bench 评估的不是「产品功能多不多」，而是**验证系统能不能拦住已知缺陷且不误报**。同一份「校园二手交易平台」需求有两份独立实现，再加一条对静态预检引擎自身的评测轴：

| 套件 `product` | 类型 | 来源 / 夹具 | 规模 | 测试 | 缺陷 | 对照 | 评估轴 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `campus-v2` | 真实产物（Product A） | native-api 工具回路交付的 v2 加厚版（`run-c8fb557e`） | 113 文件 | 16 文件 / 73 用例 | 31 | 3 | AC 测试层 × 独立浏览器门禁 |
| `cli-r2` | 真实产物（Product C） | 原生 CLI Agent 线程 R2 独立实现（`run-e445001c`，WF-009） | 172 文件 | 17 个 test 文件 + 3 个模块内测试 / 43 用例 | 17 | 3 | AC 测试层 × 独立浏览器门禁 |
| `preflight` | 静态工程夹具（第三评估轴） | `benchmark/fixtures/mini-shop/`（最小 Node/ESM + 静态 HTML 工程） | 6 文件 | —（静态扫描） | 9 | 4 | 静态项目结构预检 `inspectProjectStructure` |

两份真实产物的模块划分、命名、测试组织完全不同（`data/*` 仓库 vs `services/*` 分层 + `shared/index.mjs`），**同一套突变注入/评估方式直接跨产物复用**；第三评估轴则用 13 个突变体检验静态预检（导入路径 / 依赖声明 / package.json 合法性 / 静态 HTML 入口与样式）既拦得住结构缺陷也不误伤良性改动，检验的是验证体系本身而不是某份代码。

## 2 · JSON Schema

顶层字段：

| 字段 | 说明 |
| --- | --- |
| `name` / `version` / `generatedAt` | 数据集标识与生成时间（由 `benchmark/build-dataset.mts` 生成） |
| `evaluation` | 三评估轴口径（`tests` = `node --test --test-force-exit --test-timeout=30000`；`browser` = 独立真实 Edge/Chromium 门禁；`preflight` = `inspectProjectStructure` 静态预检）与判定规则 |
| `schema` | 突变体条目的字段说明 |
| `products[]` | 三个套件的元数据：`id`、`kind`（`product` / `preflight`）、`name`、`benchmark`、`productPath`、`productFiles`、`tests`、`mutants/defects/controls` 计数、`defectsByLayer`、`layers` |
| `mutants[]` | 67 个突变体条目（57 缺陷 + 10 对照），见下表 |

`mutants[]` 条目：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `product` | `"campus-v2" \| "cli-r2" \| "preflight"` | 所属套件 |
| `id` | string | 突变体编号（套件内唯一；`M**` / `R2-M**` / `PF-M**` 为缺陷，`B**` / `R2-B**` / `PF-B**` 良性，`CTRL-clean` / `R2-CTRL-clean` / `PF-CTRL-clean` 零缺陷） |
| `kind` | `"defect" \| "benign" \| "control"` | 缺陷 / 良性改动 / 零缺陷对照 |
| `layer` | `"web" \| "domain" \| "preflight" \| "benign" \| "control"` | 缺陷层：端到端浏览器可见（web）、领域/服务层约束（domain）或静态预检（preflight） |
| `category` | string | 缺陷类别（中文，用于报告中的分层矩阵） |
| `title` | string | 人类可读的缺陷描述 |
| `expectation` | string | 产物套件：缺陷 `caught-by-either-layer` / 对照 `pass-no-false-positive`；预检套件：缺陷 `preflight-diagnostic-category-and-path-match` / 对照 `pass-zero-diagnostics` |
| `expectCategories` | string[]（仅 preflight） | 期望诊断类别：`import_missing` / `dependency_missing` / `manifest_invalid` / `html_entry_missing` / `html_style_missing` |
| `expectPaths` | string[]（仅 preflight） | 期望诊断命中的文件路径（importer / HTML / `package.json`） |
| `edits[]` | array | `{file, find, replace, replaceAll?}`：对产物/夹具源码的最小精确字符串替换；`find` 未命中或命中次数异常（非 `replaceAll` 时 ≠1）时运行器显式报错，绝不静默跳过 |

## 3 · 突变体分布

| 套件 | web 缺陷 | domain 缺陷 | preflight 缺陷 | 缺陷小计 | 对照（control + benign） | 合计 |
| --- | --- | --- | --- | --- | --- | --- |
| `campus-v2` | 9 | 22 | 0 | **31** | 3（1 + 2） | **34** |
| `cli-r2` | 5 | 12 | 0 | **17** | 3（1 + 2） | **20** |
| `preflight` | 0 | 0 | 9 | **9** | 4（1 + 3） | **13** |
| 合计 | 14 | 34 | 9 | **57** | 10 | **67** |

`preflight` 的 9 个结构缺陷：直接导入缺失（`PF-M01`）、传递导入缺失（`PF-M02`）、未声明外部包 `lodash`（`PF-M03`）、未声明 scoped 包 `@acme/zod`（`PF-M04`）、`package.json` 非法 JSON（`PF-M05`）、HTML module 入口缺失（`PF-M06`）、样式表缺失（`PF-M07`）、module script 无 `src`（`PF-M08`）、删除 `dayjs` 声明但源码仍导入（`PF-M09`）。4 个对照：干净工程、仅注释、局部变量重命名、无扩展名但可解析的导入。

campus-v2 的 web 缺陷（9，浏览器端到端可见）：`M01` 登录表单、`M02` 种子商品、`M03` 购物车登录引导、`M04` 下单按钮、`M05` 订单列表、`M06` 会话仅内存、`M07` 关键词搜索、`M08` 就绪探针、`M20` 列表加购按钮。其余 22 个为 domain 层（领域/服务/HTTP 路由约束，由 AC 测试层主检），其中 v2 新增了站内消息参与人绕过（`M30`）、下架商品仍可加购（`M31`）等。
cli-r2 的 web 缺陷（5）：登录表单、种子商品、下单按钮、列表加购表单、共享搜索构造器忽略 keyword。

> 缺陷类别覆盖：登录与会话、种子数据、下单流程、加购流程、搜索筛选/排序、支付安全与幂等、金额整数、权限控制与资源隔离、订单状态机、库存一致性、审计追溯、评价与信用、隐私脱敏、消息隔离、下架约束、图片/发布校验、投诉工单 SLA 等。

## 4 · 复跑与校验

```powershell
# 在 orchestrator 仓库根目录
# (1) 校验所有 edit 在对应产物源码里精确命中（不跑测试/浏览器）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/validate-mutants.mts
# (2) 跑全部三个套件并汇总（jobs=3，约 3.5 分钟；preflight 毫秒级）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --jobs 3
# 只跑第三评估轴（静态预检）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-preflight.mts
# (3) 只跑单个产物 / 单个突变体
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench.mts --suite campus-v2
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench.mts --suite cli-r2 --only R2-M08-payment-idempotency-dropped
# (4) 三配置消融
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --jobs 3 --ablation
# (5) 重新生成本数据集 JSON
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/build-dataset.mts
```

产物位置：`campus-v2` 使用 `送审/04-验收材料/unzipped-product/`；`cli-r2` 使用 `送审/04-验收材料/native-cli-thread/complex-case-1-campus-marketplace-wf009-run-e445001c-final-snapshot.zip`（运行器首次会自动解压到同目录 `_r2-product/`）。

结果文件：`benchmark/results/vbench-v2.md` / `vbench-v2.json`（汇总）、`vbench-report.md` / `vbench-cli-r2-report.md` / `vbench-preflight-report.md`（逐套件明细）、`vbench-ablation.md` / `vbench-cli-r2-ablation.md`（消融，如运行过）。

## 4.1 · 附：校园二手 v3 种子目录数据集（`campus-catalog-v3.json`）

产物 v3 种子目录同时导出为公开数据集：`benchmark/dataset/campus-catalog-v3.json`（由 `benchmark/export-catalog.mjs` 从 `送审/04-验收材料/unzipped-product/src/web/server.mjs` 的 `SEED_CATALOG` 生成）。

- **规模**：31 件种子商品（+ 演示中用户新发布的 1 件 = 列表页 32 件）· **20 个院系**（计算机学院 / 软件学院 / 数学学院 / 物理学院 / 化学化工学院 / 生命科学学院 / 机械工程学院 / 电子信息工程学院 / 经济管理学院 / 外国语学院 / 文学与传媒学院 / 法学院 / 艺术学院 / 体育学院 / 教育学院 / 土木工程学院 / 环境科学与工程学院 / 医学院 / 马克思主义学院 / 国际教育学院）· **12 个分类**（数码 5 / 图书 5 / 出行 4 / 服饰 4 / 生活 3 / 家具 2 / 乐器 2 / 运动 2 / 美妆 / 文具 / 票券 / 其他）· **5 个校区**（主 / 东 / 西 / 南 / 北）· **4 种成色** · **4 个种子卖家**。
- **字段**：`id / title / description / condition / conditionLabel / priceCents / priceYuan / campus / department / category / stock / seller` + `coverage`（`departments / categories / campuses / conditions / byCategory / byDepartment / byCampus / byCondition`）。
- **用途**：产物列表页的院系 / 分类下拉、分类快捷 chips、关键词搜索、价格区间与运营治理演示全部基于该目录；复跑 `node benchmark/export-catalog.mjs` 可重新导出并校验覆盖度。

## 5 · 局限（如实）

- 种子缺陷是人工挑选的典型违规/偷懒模式（去鉴权、跳验签、吞幂等、忽略过滤条件、删按钮…），不是对缺陷空间的穷举；「检出率 100%」应读作「对这些已知模式有效」。
- 两个真实产物同一需求领域（校园二手），跨领域泛化（如纯前端、数据管线、移动端）尚未覆盖；V-Bench 的套件接口（`--suite`）已为新增产物准备好。
- 第三评估轴 `preflight` 的夹具是人工构造的最小工程（不来自模型实跑），只检验静态预检引擎本身；它不评估运行时行为（由另外两轴覆盖）。
- 基准不评估界面美观、性能（除产物自带 1 万条搜索性能测试）与安全渗透，只看「AC 测试层 + 独立浏览器门禁」两层。
