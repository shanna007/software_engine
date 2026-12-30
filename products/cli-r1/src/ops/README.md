# src/ops —— 部署与健康检查模块（FR-16 / NFR-07）

本模块只使用 Node.js 24 内置模块与 `src/shared/**` 冻结契约，负责：

- 健康检查：`GET /healthz`（存活，不查库）与 `GET /readyz`（真实探测 SQLite 就绪）；
- 守护启动：子进程运行 `src/web/server.mjs`，异常退出自动重启，PID 写入 `<dirname(DB_PATH)>/server.pid`；
- 探测工具：解析 `server.started` 就绪日志、轮询 `/readyz`、部署自检 CLI。

## 文件

| 文件 | 职责 |
| --- | --- |
| `health.mjs` | `healthRoutes`（`GET /healthz`、`GET /readyz` 路由定义）、`checkReadiness(db)`、`buildLivenessPayload()`、`createHealthRoutes()` |
| `supervisor.mjs` | `createSupervisor(options)`、`runSupervisorCli(options)`、`DEFAULT_SERVER_ENTRY` |
| `start.mjs` | 守护启动 CLI 入口：`node src/ops/start.mjs` |
| `pid-file.mjs` | `resolvePidFilePath()`、`writePidFile()`、`readPidFile()`、`removePidFile()`、`isProcessAlive()` |
| `probe.mjs` | `parseServerStartedLine()`、`probeEndpoint()`、`probeService()`、`waitForReady()` |
| `healthcheck.mjs` | 部署自检 CLI：`node src/ops/healthcheck.mjs --base http://127.0.0.1:$PORT` |
| `index.mjs` | 以上模块统一导出 |

## 健康检查契约

- `GET /healthz` → `200 { "status": "ok", "uptimeSeconds": <整数 ≥ 0> }`，不访问数据库。
- `GET /readyz` → 执行 `SELECT 1`、读取 `schema_migrations` 最高版本（≥ 1）并核对 15 张契约业务表齐全：
  - 就绪：`200 { "status": "ready", "db": "ok", "migrations": <整数> }`
  - 数据库关闭/不可查询/未迁移/缺表：`503 { "status": "not_ready", "db": "error" }`

接入方式（`src/web/routes/health.mjs` 或 `server.mjs` 装配）：

```js
import { healthRoutes } from '../../ops/health.mjs';
export const routes = [...healthRoutes];
```

`healthRoutes` 的 handler 使用 `ctx.db`（由 `server.mjs` 注入的 `DatabaseSync`）与 `ctx.res`。

## 启动方式与守护启动（`node src/ops/start.mjs`）

两种启动入口（均遵守 `DB_PATH`/`PORT`/`HOST` 等环境变量，`npm start` 等价于 `node src/web/server.mjs`）：

| 命令 | 行为 |
| --- | --- |
| `npm start`（`node src/web/server.mjs`） | 前台直接运行 Web 服务（单进程）；收到 `SIGTERM`/`SIGINT`/`SIGBREAK` 后关闭 HTTP 与 SQLite 并退出 |
| `node src/ops/start.mjs` | 守护模式（FR-16）：由守护进程拉起 `src/web/server.mjs` 子进程，异常退出后无人工干预自动重启 |

`src/ops/start.mjs` 只是 `runSupervisorCli()` 的 CLI 入口：

```js
import { runSupervisorCli } from './supervisor.mjs';
runSupervisorCli();
```

行为：

1. 以 `process.execPath` 启动 `<repo>/src/web/server.mjs`，继承 `env` 与 `stdio`（`HOST`/`PORT`/`DB_PATH`/`LOG_LEVEL` 等原样传递）。
2. 子进程启动后把 PID 写入 `<dirname(DB_PATH)>/server.pid`；每次重启覆盖，子进程退出与正常停止时删除。
3. 未收到停止信号时子进程退出（非零码/信号/强杀）→ 自动重启：首次延迟 200ms，之后指数退避（400/800/1600/2000ms 封顶）；子进程稳定运行 ≥1s 后重置回 200ms。
4. 收到 `SIGINT`/`SIGTERM`/`SIGBREAK`（及 `SIGHUP`）→ 转发给子进程，最多等待 3s，仍未退出则强杀，清理 PID 文件后守护进程以 0 退出且不再重启。第二次信号立即强杀。

注意：`PORT=0` 时每次重启端口会变化；验证重启请使用显式空闲端口，或解析新的 `server.started` 行与 `server.pid`。

## 探测工具示例

```js
import { waitForReady, probeService } from './src/ops/probe.mjs';

await waitForReady('http://127.0.0.1:3100', { timeoutMs: 10000 });
const status = await probeService('http://127.0.0.1:3100');
```

```powershell
node src/ops/healthcheck.mjs --base http://127.0.0.1:3100
```
