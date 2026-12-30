# products/ · 两个原生 CLI 线程独立实现的校园二手交易平台（可直接审阅）

V-Bench v2.1 的两个真实产物原先以快照 ZIP 形式归档在 `送审/04-验收材料/native-cli-thread/`；
这里把它们原样解压为可逐文件审阅的目录，便于对照源码与 V-Bench 报告：

| 目录 | 来源快照 ZIP | 文件数 | 说明 |
| --- | --- | --- | --- |
| `cli-r1/` | `complex-case-1-campus-marketplace-wf007-run-1a9e8c24-p2-snapshot.zip` | 175 | 原生 CLI 线程首轮整案（WF-007）产物快照，对应 V-Bench 真实产物评估 Product B（自写 34 测试通过、独立浏览器门禁未过） |
| `cli-r2/` | `complex-case-1-campus-marketplace-wf009-run-e445001c-final-snapshot.zip` | 172 | 原生 CLI 线程契约对齐后 R2（WF-009）**succeeded** 产物，对应 V-Bench `cli-r2` 评估轴（17 缺陷 17/17 检出，独立复验 43/43 测试） |

- Product A（native-api v2 产物）的解压副本在 `送审/04-验收材料/unzipped-product/`（113 文件 / 73 测试）。
- 两份目录均为快照原样解压，未做任何代码修改；V-Bench 的 `cli-r2` 套件仍从 ZIP 自动解压以保持与报告一致。
- 对应报告：`benchmark/results/vbench-v2.md`、`benchmark/results/vbench-cli-r2-report.md`、`benchmark/results/productb-cli-thread-snapshot.md`。
