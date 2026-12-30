# 复杂案例一浏览器页面复验报告（WF-020 / run-aad0198f，2026-12-22）

## 范围与结论

- 运行：`run-aad0198f`；工作流 `wf-684acf6d`（WF-020 v1.0）；规格为内置复杂案例一
  「校园二手交易平台」（22 需求 / 12 验收 / 15 模块）。
- 配置：`templatePreset=microservice_hardened`，`maxParallelWorkers=3`，
  `maxReworkIterations=3`，`budgetUsdLimit=8`；`includeHumanGate=false`、
  `includeSecurityPass=false`、`includeQaAudit=false`。
- **结论：succeeded。** 38 个执行节点 succeeded、2 个条件节点
  （`P2.EXT`、`P3.RST`）跳过、0 failed；共 2 轮有界返工；记录花费 **$5.168**，
  在 $8 预算上限内；完成时间 2026-12-21T19:01:41Z（本地 2026-12-22 03:01:41）。

## 本轮新验证的浏览器能力

- `src/web/server.mjs` 由前端模块生成，提供真实 HTML 服务：
  `/`、`/products`、`/products/:id`、`/cart`、`/orders`、`/profile`；
  `/healthz`、`/readyz`。
- `package.json` 的 `scripts.start` 为 `node src/web/server.mjs`。
- 个人中心 `/profile` 有浏览器可见的登录表单（学号 `studentId`、姓名 `name` 与登录按钮），
  提交到 `POST /login` 后设置 `sid` 会话 Cookie；登录后可加入购物车、批量下单并在订单页查看。
- `test/ui-smoke.test.mjs` 通过真实 HTTP 启动服务，验证五个页面、登录表单、通过登录入口建立
  会话、搜索/价格筛选、加购、下单与响应式页面。它不是 render 函数测试，也不再绕过界面直接
  调用登录 API。
- 规格、前端提示、验收提示与 P3.GATE 的登录表单检查在本次暂停/恢复前已更新；因为
  WF-020 已锁定旧版规格，新要求以运行时的浏览器页面提示与门禁校验生效，并已实际通过。

## 证据

- 产物清单：`12/12` 条 AC 状态为 `passed`；产物快照 49 个文件、338,528 字节，
  `startCommand=npm start`。
- `npm test`：**81 tests / pass 81 / fail 0**；对从 ZIP 重新解压的目录再次运行也通过。
- 人工检查：
  - 首页（商品列表、搜索筛选、加购按钮）：[wf020-home.png](wf020-home.png)
  - 个人中心登录表单：[wf020-profile.png](wf020-profile.png)
  - 实际 POST 表单登录后 `/profile` 显示登录姓名，`/login` 返回 302 并设置会话 Cookie。
- 发布包：`D:\test\complex-case-1-campus-marketplace-wf020-final.zip`（49 文件；
  SHA-256 `36cd07115325d1ded6876a8fd70e1a6399fd2de5cbbfac2ab74dbaff2197c17f`）。

## 两轮返工

1. **第一轮**（18:37 UTC）：门禁发现 2 条缺陷。`P2.T1` 学号重复绑定没有做到幂等；
   `P2.T4` 下单库存不足时回滚两次，测试期望库存 10 实际 15。第一轮只重置 30 个下游节点，
   之后在 18:38 UTC 被暂停。恢复前补充了浏览器登录表单的规格、提示与门禁，并在 18:48 UTC
   恢复运行。
2. **第二轮**（18:55 UTC）：`AC-02` catalog 测试抛 `ReferenceError`，责任节点 `P2.T2`；
   第二轮只重置 21 个下游节点。修复后 19:01 UTC 门禁通过并生成产物快照。

## 限制

- 本次没有人工门禁、LLM QA 审计和安全评审；不能替代完整默认模板的验收。
- UI 验收是真实 HTTP 表单/页面测试，但本次没有再做独立的 Edge/Chromium 点击自动化；
  登录表单、会话 Cookie、页面和操作路径均由测试实际走通。
- 运行仍使用受限原生 API 工具回路（本地自检仅 `run_node`），不是完整原生 CLI 线程。
- 另有一个 `WF-019`（43 节点）停在人工签核（`P1.GATE`），与本次运行无关，若不需要建议取消。
