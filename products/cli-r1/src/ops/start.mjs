/**
 * 守护启动入口（FR-16）：`node src/ops/start.mjs`。
 * 以当前 Node 可执行文件启动 src/web/server.mjs 子进程并在异常退出时自动重启。
 * 前台单进程运行仍使用 `npm start`（等价于 `node src/web/server.mjs`）。
 */
import { runSupervisorCli } from './supervisor.mjs';

runSupervisorCli();
