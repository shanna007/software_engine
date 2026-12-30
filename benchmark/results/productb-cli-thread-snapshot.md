# V-Bench 真实产物评估 · Product B（整案 CLI 线程首轮快照）

- 目标：`run-1a9e8c24` 首轮快照（`P2.CKPT` `ba6d0265`）—— 由 OpenCode CLI 线程在空工作区从零生成的 175 文件校园集市产物（17 测试文件 / 34 用例）
- 归档：`送审/04-验收材料/native-cli-thread/complex-case-1-campus-marketplace-wf007-run-1a9e8c24-p2-snapshot.zip`

| 层 | 结果 | 耗时 | 明细 |
| --- | --- | --- | --- |
| AC 测试层（产物自写 `node --test`） | **通过** 34/34 | 3.9s | 自写测试全绿，但未覆盖「空库首屏」场景 |
| 独立浏览器门禁（真实 Edge + 持久化 SQLite + 重启） | **失败** | 8s | src/web/server.mjs 浏览器实测失败：/products 搜索前没有可加购商品；src/web/server.mjs 浏览器实测失败：/products 缺少可用的加购控件 |

**解读**：这是「验证系统为什么需要独立门禁」的真实证据——CLI 线程写出的 34 个测试全部通过，但独立门禁在全新空库上启动服务时发现 `/products` 没有可加购商品（未实现空库种子商品）。与主基准（20 个种子缺陷，3 个仅门禁可检出）相互印证。
