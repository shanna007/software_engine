# 编排器 V-Bench v2.1 · 三评估轴验证基准总报告

- 生成时间：2026-12-28T08:35:42.715Z
- 套件数：**3**（真实产物 2 个 × 双层门禁 + 静态预检轴 1 个）
- 突变体总数：**67**（种子缺陷 **57** + 对照 **10**）
- 检出：**57 / 57（100%）** · 漏检 **0** · 对照通过 **10 / 10**（误报 **0**）

## 1 · 汇总（三评估轴）

| 套件 | 说明 | 文件数 | 缺陷 | 检出 | 漏检 | 对照通过 | 误报 | 用时 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `campus-v2` | Product A · 校园二手交易平台 v2（native-api 交付，113 文件 / 73 测试） | 113 | 31 | 31 / 31（100%） | 0 | 3 / 3 | 0 | 139s |
| `cli-r2` | Product C · 校园二手交易平台 R2（原生 CLI 线程独立实现，172 文件 / 43 测试） | 172 | 17 | 17 / 17（100%） | 0 | 3 / 3 | 0 | 89s |
| `preflight` | 第三评估轴 · 静态项目结构预检（mini-shop 夹具，6 文件 / 9 结构缺陷 + 4 对照） | 6 | 9 | 9 / 9（100%） | 0 | 4 / 4 | 0 | 1s |

## 2 · 评估轴互补（两个真实产物：AC 测试层 × 独立浏览器门禁）

| 指标 | 合计 |
| --- | --- |
| 种子缺陷 | 48 |
| AC 测试层检出（含与门禁同时） | 45 / 48（94%） |
| 独立浏览器门禁检出（含与测试同时） | 11 / 48（23%） |
| 仅 AC 测试层检出 | 37 |
| **仅独立浏览器门禁检出（测试层漏检）** | **3** |
| 两层均检出 | 8 |
| 两层均未检出 | 0 |

## 2.1 · 第三评估轴：静态项目结构预检（preflight）

- 夹具：`benchmark/fixtures/mini-shop`（6 个文件）· 评估器：`workflow-orchestrator/src/engines/project-integrity.ts` `inspectProjectStructure`（P3.GATE 静态预检，毫秒级、确定性）
- 结果：**9 / 9 结构缺陷检出**（期望 category + path 文件全部命中）· 对照 **4 / 4** 通过 · 误报 **0**（含干净工程 / 仅注释 / 局部变量重命名 / 无扩展名但可解析的导入）
- 逐突变体明细：`benchmark/results/vbench-preflight-report.md` / `vbench-preflight-results.json`。

## 2.2 · 三配置消融（两个真实产物：仅 AC 测试层 / 仅独立浏览器门禁 / 两层组合）

| 产物 | 仅 AC 测试层 | 仅独立浏览器门禁 | 两层组合 |
| --- | --- | --- | --- |
| `campus-v2` | 28 / 31（漏检 3 · 对照误报 0） | 7 / 31（漏检 24 · 对照误报 0） | **31 / 31（漏检 0 · 对照误报 0）** |
| `cli-r2` | 17 / 17（漏检 0 · 对照误报 0） | 4 / 17（漏检 13 · 对照误报 0） | **17 / 17（漏检 0 · 对照误报 0）** |

> 消融文件：`benchmark/results/vbench-ablation.md` · `benchmark/results/vbench-cli-r2-ablation.md`

## 3 · 逐套件报告

- `campus-v2`：`benchmark/results/vbench-report.md`（逐突变体明细）· JSON：`benchmark/results/vbench-results.json`
- `cli-r2`：`benchmark/results/vbench-cli-r2-report.md`（逐突变体明细）· JSON：`benchmark/results/vbench-cli-r2-results.json`
- `preflight`：`benchmark/results/vbench-preflight-report.md`（逐突变体明细）· JSON：`benchmark/results/vbench-preflight-results.json`

## 4 · 复跑

```powershell
# 在 orchestrator 仓库根目录（约 4 分钟，含 preflight 毫秒级）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --jobs 3
# 追加三配置消融（仅测试 / 仅门禁 / 组合；只对两个真实产物）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --jobs 3 --ablation
# 仅重算汇总（使用已有 JSON）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --reuse --ablation
# 只跑静态预检轴 / 只跑某产物
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-preflight.mts
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --only-suites cli-r2 --jobs 3
```

> 两个真实产物由不同执行线程（native-api 工具回路 vs 原生 CLI Agent 线程）从同一份需求规格独立实现，模块划分与测试组织完全不同；
> 同一套 V-Bench 突变体注入与双层验证（AC 测试层 + 独立浏览器门禁）直接跨产物复用；第三评估轴（静态结构预检）是对预检引擎自身的突变测试，
> 拦截结构性问题（导入/依赖/清单/HTML 入口）而不运行测试或浏览器，与行为验证互补。
