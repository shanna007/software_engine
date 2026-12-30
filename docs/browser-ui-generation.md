# 浏览器可操作页面的自动生成约束

## 这次要解决的缺口

复杂案例一原来的 AC-11 只验证 `src/web/p2-t12-impl.mjs` 的 render 函数。生成的产物可以有
77 个通过的后端测试，但 `npm start` 只启动 `/healthz` 与 `/readyz`——浏览器里没有可操作的
页面。新的规格把「浏览器可操作页面」变成产品要求、实施要求和门禁要求，而不是只写在提示里。

## 规格层

复杂案例一规格 (`workflow-orchestrator/src/core/complex-presets.ts`) 现在要求：

- `FR-15`：`npm start` 后浏览器打开商品列表、详情、购物车、订单、个人中心五个页面，并能完成
  浏览、搜索筛选、加入购物车、查看订单等基础操作。
- 前端模块必须在 `src/web/server.mjs` 提供可直接运行的 HTTP 服务，尊重 `PORT`/`HOST`，
  返回真实 HTML，而不是只导出 render 函数。
- 个人中心必须提供浏览器可提交的登录表单，字段 `studentId`、`name` 与登录按钮；登录后建立
  会话，未登录加购/下单时引导到登录入口。
- `package.json` 的 `scripts.start` 必须是 `node src/web/server.mjs`；验收模块负责把它接上。
- AC-11 测试文件必须启动实际服务并发出 HTTP 请求；只调用 render 函数不算。

常量：

- 页面入口：`src/web/server.mjs`
- 页面：`/`、`/products`、`/products/:id`、`/cart`、`/orders`、`/profile`
- 健康接口：`/healthz`、`/readyz`

## 执行层

`P2.T12` 前端切片（在 `P2.T15` 自动化验收切片之前执行）会得到：

- 完整的最终需求与约束；
- 新的首写路径提示（`src/web/server.mjs`）；
- 现有源码文件与导出清单，避免猜测后端 API；
- 明确的 HTTP/HTML/交互要求，包括个人中心的浏览器登录表单。

`P2.T15` 自动化验收切片会得到：

- 「`scripts.start` 必须为 `node src/web/server.mjs`」的明确要求；
- UI 测试必须启动实际服务（可通过 `child_process` 或真实 server 工厂）并用 HTTP 请求验证页面，
  不得只调用 render 函数；
- UI 测试必须断言个人中心/登录页上的登录表单，并通过真实登录入口建立会话后再验证加购和下单，
  不能只直接调用 `/api/login`；
- `run_node` 本地自检与 900 秒验收窗口。

## 门禁层（确定性，不依赖模型自报）

`P3.GATE` 在可运行规格上增加三类检查：

1. **发布包入口**：如果规格要求浏览器页面，`package.json.scripts.start` 必须包含
   `src/web/server.mjs`，否则产生按 `package.json` 派单的缺陷（测试/打包切片负责）。
2. **UI 测试真实性**：对应 AC 的测试文件必须同时满足：
   - 启动 HTTP 服务（`createWebServer`/`listen`/`spawn` 等）；
   - 发出 HTTP 请求（`fetch`/`http.request`）；
   - 引用真实入口 `src/web/server.mjs` 或 `package.json` 的 `scripts.start`。

   只调用 render 函数、只起一个假的本地 server、或只读渲染函数返回值，会以
   `verification_gap` 被门禁拦截并派给验收切片。
3. **浏览器登录表单**：UI 测试文件必须断言登录表单（如 `login-form`、`studentId` 输入）而不是
   只调用登录 API。缺少登录表单验证同样以 `verification_gap` 返回验收切片。
4. **非玩具化浏览器路线**：校园案例还必须通过独立浏览器门禁的 `keyword` 搜索、
   未登录访问的登录引导、`DB_PATH` 指向 SQLite 的落库检查，以及服务重启后
   浏览器会话和订单仍存在的检查。只有内存 Map、样例数据、浏览器本地存储或
   搜索表单不生效的实现会被直接阻止。详见 [non-toy-campus-upgrade](non-toy-campus-upgrade.md)。

这些检查是 spec 驱动的：只有 GoalSpec 中出现 `src/web/server.mjs` 的浏览器页面约束时启用，
所以不影响原有后端-only 规格。登录表单的运行时提示与门禁同时适用于已经锁定的浏览器页面
工作流：UI/验收节点重跑时会重新获得这条约束。

## 如何生成

在「编排设计台」按之前的步骤导入复杂案例一。若目标是生成非玩具最终产物，建议保留
QA/安全/术语门禁并为 SQLite、事务和浏览器持久化验收准备更充足的预算；历史上为压低
首次验证成本而关闭 QA/安全/术语门禁的设置，不应直接照搬到最终产物生成。然后：

1. 导入并编排；
2. 校验通过后点击「发布并实时执行」；
3. 生成完成后，产物中应有 `src/web/server.mjs`，`scripts.start` 为
   `node src/web/server.mjs`；
4. 解压产物后 `npm start`，打开 `http://127.0.0.1:3000/` 或 `/products`，
   可看到商品列表并导航到详情、购物车、订单、个人中心。

注意：

- 已有的 `run-e8ddf221` 是旧规格生成的后端产物，没有浏览器页面；新规格需要新一次的生成。
- WF-020 (`run-aad0198f`) 是升级前的演示产物，浏览器页面、登录表单、加购和下单已经跑通，
  但核心数据仍是内存态 Map、样例商品，没有 SQLite 持久化或重启恢复；它不会满足当前
  校园案例新增的 AC-13/AC-14/AC-15 与持久化门禁。详见
  [WF-020 浏览器页面复验](acceptance/2026-12-22/WF-020-REPORT.md)。
- 本次生成的页面与登录表单均来自模型运行，不是对旧 ZIP 的手工补丁。官方发布包：
  `D:\test\complex-case-1-campus-marketplace-wf020-final.zip`。
- `run-e8ddf221` 对应的后端-only 约束仍保留在历史报告中；本能力只对已声明该约束的规格启用。

## 产物真实预览

`产物预览` 按钮的旧逻辑会把 `src/index.ts` 打包成浏览器脚本；对 Node 服务端渲染产物，
这个脚本无法挂载页面，所以只会显示顶部 AC 状态横幅。现在预览路由会在已有规范 Web 入口时
按需启动 `src/web/server.mjs` 的真实服务；快照产品运行在随机本地端口，新标签页直接打开
真实页面，只有没有该入口的产品才使用静态打包预览。预览进程随工作台重启清理，重复打开
复用同一进程。

工作台访问 token 持久化到 `<数据目录>/web-access-token`，重启不再改变访问链接。
