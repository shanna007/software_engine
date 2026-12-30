# src/ops — P2.T14 部署与健康检查模块（FR-16 / NFR-07）

真实可运行的部署运维层：健康/就绪判定、HTTP 探针、崩溃自动重启监督器、部署预检与上线在线备份。
只使用 Node.js 24 内置模块（`node:child_process`、`node:sqlite`、`node:http` 的 `fetch`），不持有任何业务状态——
账号、会话、商品、库存、购物车、订单与支付幂等结果全部在 `DB_PATH` 指向的 SQLite 文件中，重启后由服务自身恢复。

## 文件

| 文件 | 职责 |
|---|---|
| `health.mjs` | `evaluateLiveness()`、`evaluateReadiness(db)`（`SELECT 1` + `schema_migrations` 达到最新版本 + 9 张核心业务表存在）、`createHealthHandlers()`、`registerHealthRoutes(router, ctx)` |
| `probe.mjs` | `probeHttp(baseUrl)` / `probeRuntime({host,port})` 通过真实 `/healthz` 与 `/readyz` 判定健康，`waitForReady()` 轮询直到就绪 |
| `events.mjs` | `SUPERVISOR_EVENTS`、子进程 stdout/stderr 行分帧 `createLineSplitter()`、结构化事件解析 `parseEventLine()`、重启退避 `computeRestartDelay()` |
| `supervisor.mjs` | `createSupervisor()`：`spawn(node src/web/server.mjs)`，解析 `server.listening`，通过 `/healthz`+`/readyz` 才标记 ready；异常退出按指数退避自动重启，滑动窗口内超过 `maxRestarts` 才放弃（防崩溃循环）；`stop()` 先 SIGTERM 再 SIGKILL |
| `preflight.mjs` | `runPreflight()`：经共享 `getRuntimeConfig` 校验 `DB_PATH`/`PORT`/`HOST`，创建并检查 SQLite 目录与 `UPLOAD_DIR` 可写，拒绝 `:memory:` |
| `backup.mjs` | `backupDatabase()`：对运行中的 SQLite 文件执行 `VACUUM INTO` 一致性快照，并用 `PRAGMA integrity_check` 校验 |
| `start.mjs` | 部署启动器与 CLI（`--check` / `--probe` / `--backup` / 默认监督模式） |
| `index.mjs` | 统一导出 |
| `deploy/start.cmd`、`deploy/start.sh` | 一键启动脚本（检查 `DB_PATH` 后 `exec node src/ops/start.mjs`） |
| `deploy/campus-market.service` | systemd 单元：`Restart=always`、`ExecStart=/usr/bin/node src/web/server.mjs`，密钥经 `EnvironmentFile` 注入 |

## 用法

```bash
# 1) 标准启动（交付包契约，不经过监督器）
DB_PATH=./data/app.db npm start            # = node src/web/server.mjs

# 2) 无 systemd/Windows 服务时的自治重启启动器（FR-16）
DB_PATH=./data/app.db node src/ops/start.mjs
#    Windows: set DB_PATH=.\data\app.db && src\ops\deploy\start.cmd
#    POSIX:   DB_PATH=./data/app.db src/ops/deploy/start.sh

# 3) 部署前预检（不监听端口，输出 JSON 计划）
DB_PATH=./data/app.db PORT=3000 node src/ops/start.mjs --check

# 4) 对运行中的服务做健康探针
node src/ops/start.mjs --probe http://127.0.0.1:3000

# 5) 在线备份（默认写到 DB 同级的 backups/ 目录）
DB_PATH=./data/app.db node src/ops/start.mjs --backup
```

## 监督器事件（stdout 单行 JSON）

`ops.deployment.starting` → 子进程 `server.listening` → `ops.child.listening` → `ops.child.ready`（探针通过）→ `ops.deployment.ready`；
异常退出时输出 `ops.child.restart_scheduled`（`attempt`、`delayMs`、`lastCode`/`lastSignal`）并重新拉起子进程；
就绪探针超时输出 `ops.child.unhealthy` 并杀掉该代进程后重启；窗口内重启次数超限输出 `ops.supervisor.gave_up` 并以退出码 1 结束。
`SIGINT`/`SIGTERM` 时停止子进程并输出 `ops.deployment.stopped`。

## 探针契约

- `GET /healthz` → `200 {"ok":true,"status":"ok"}`（仅证明 HTTP 进程可响应）。
- `GET /readyz` → 数据库可查询、`schema_migrations` 达到 `LATEST_SCHEMA_VERSION (3)`、核心表齐全时
  `200 {"ok":true,"status":"ready","schemaVersion":3}`；否则 `503 {"ok":false,"status":"not_ready","schemaVersion":n}`。
- 监督器把监听地址 `0.0.0.0` 映射为 `127.0.0.1`、`::` 映射为 `[::1]` 后再探测；`PORT=0` 时使用 `server.listening` 报告的实际端口。

## 约束

- 不引入 npm 依赖；不写入密钥或 `.env`（`campus-market.service` 仅以注释提示 `EnvironmentFile`）。
- 不以监督器内存状态代替数据库：重启后的数据恢复完全依赖 `DB_PATH` 的 SQLite 文件与启动时的幂等迁移/种子。
- 既有 `src/web/server.mjs` 已提供 `/healthz`、`/readyz` 与 `npm start`；本模块的 `registerHealthRoutes` 为更严格（含核心表校验）的可选覆盖实现，供后续装配使用。
