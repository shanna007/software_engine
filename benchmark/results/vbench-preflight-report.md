# 编排器 V-Bench v2.1 · 第三评估轴：静态项目结构预检（preflight）

- 生成时间：2026-12-28T06:24:21.541Z
- 被测夹具：`benchmark/fixtures/mini-shop`（6 个文件）
- 评估器：`workflow-orchestrator/src/engines/project-integrity.ts` · `inspectProjectStructure`（P3.GATE 静态预检）
- 基准：编排器 V-Bench v2.1 · preflight —— mini-shop 静态工程夹具（benchmark/fixtures/mini-shop，package.json + index.html + src/** 5 个文件）

## 汇总

| 指标 | 数值 |
| --- | --- |
| 种子缺陷总数 | 9 |
| 检出（诊断包含期望 category 且 path 命中） | **9 / 9（100%）** |
| 漏检 | 0 |
| 对照（干净 / 注释 / 重命名 / 无扩展名导入） | **4 / 4 通过 · 误报 0** |
| 平均耗时 | 0.03s / 突变体 |

## 逐突变体明细

| # | 突变体 | 类别 | 期望诊断 | 实际诊断（category @ path） | 判定 |
| --- | --- | --- | --- | --- | --- |
| 1 | `PF-CTRL-clean` 干净 mini-shop 工程（0 诊断） | 对照 | （无诊断） | — | ✅ 通过 |
| 2 | `PF-B01-comment-only` 仅新增一行注释 | 良性改动 | （无诊断） | — | ✅ 通过 |
| 3 | `PF-B02-local-rename` 局部变量重命名（cents → amount） | 良性改动 | （无诊断） | — | ✅ 通过 |
| 4 | `PF-B03-extensionless-import` 无扩展名相对导入（./lib/format 应可解析到 format.js） | 良性改动 | （无诊断） | — | ✅ 通过 |
| 5 | `PF-M01-import-path-missing` 直接导入指向不存在的文件（src/main.js → ./lib/format-missing.js） | 本地导入 | import_missing | import_missing @ src/main.js | ✅ 检出 |
| 6 | `PF-M02-transitive-import-missing` 传递导入缺失（src/lib/format.js → ./money-v2.js） | 本地导入 | import_missing | import_missing @ src/lib/format.js | ✅ 检出 |
| 7 | `PF-M03-external-dep-undeclared` 导入了未在 package.json 声明的外部包 lodash | 依赖声明 | dependency_missing | dependency_missing @ src/main.js | ✅ 检出 |
| 8 | `PF-M04-scoped-dep-undeclared` 导入了未声明的 scoped 包 @acme/zod | 依赖声明 | dependency_missing | dependency_missing @ src/main.js | ✅ 检出 |
| 9 | `PF-M05-manifest-invalid-json` package.json 不是有效 JSON（多了一个逗号） | 清单合法性 | manifest_invalid | manifest_invalid @ package.json | ✅ 检出 |
| 10 | `PF-M06-html-entry-missing` index.html 的 module 入口脚本指向不存在的 /src/app.js | 静态 HTML | html_entry_missing | html_entry_missing @ index.html | ✅ 检出 |
| 11 | `PF-M07-html-style-missing` index.html 的样式表指向不存在的 /styles/theme.css | 静态 HTML | html_style_missing | html_style_missing @ index.html | ✅ 检出 |
| 12 | `PF-M08-html-module-src-missing` index.html 存在没有 src 的 module script（没有真实入口文件） | 静态 HTML | html_entry_missing | html_entry_missing @ index.html | ✅ 检出 |
| 13 | `PF-M09-declaration-removed` package.json 删掉 dayjs 声明，但源码仍导入 dayjs | 依赖声明 | dependency_missing | dependency_missing @ src/main.js | ✅ 检出 |

## 说明

- 这是对「静态预检引擎自身」的突变测试：缺陷 = 预检必须打出期望类别的诊断并定位到 importer / HTML / manifest 文件（可被缺陷台账按路径派单）；对照 = 必须 0 诊断。
- 预检是**确定性、毫秒级**的第三评估轴：不运行测试、不启动浏览器，与 AC 测试层 / 独立浏览器门禁互补（预检拦截「结构性问题」，测试与门禁验证「行为正确性」）。
- 复跑：`node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-preflight.mts`；夹具见 `benchmark/fixtures/mini-shop/`。
