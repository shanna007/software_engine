/**
 * 守护进程 PID 文件工具（FR-16）。
 *
 * 契约（docs/blocks/w2-contract.md §3）：
 *   - 子进程 PID 写入 `<dirname(DB_PATH)>/server.pid`；
 *   - 每次重启覆盖，正常退出删除；
 *   - 测试通过读取该文件获得守护子进程 PID 并强杀它以验证自动重启。
 * 只使用 Node.js 内置模块；路径一律由 `loadConfig(env)` 解析，与 DB 位置保持一致。
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../shared/config.mjs';

export const PID_FILE_NAME = 'server.pid';

/** 将合法 PID 归一化为正整数，非法返回 null。 */
export function normalizePid(value) {
  const numeric = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
}

/**
 * 解析 PID 文件路径：`<dirname(DB_PATH)>/server.pid`。
 * 接受 loadConfig() 结果、DB 路径字符串或 env 对象。
 */
export function resolvePidFilePath(configOrEnv = process.env) {
  let dbPath;
  if (typeof configOrEnv === 'string' && configOrEnv.trim()) {
    dbPath = path.resolve(configOrEnv.trim());
  } else if (configOrEnv && typeof configOrEnv === 'object' && typeof configOrEnv.dbPath === 'string') {
    dbPath = path.resolve(configOrEnv.dbPath);
  } else {
    const env = configOrEnv && typeof configOrEnv === 'object' ? configOrEnv : process.env;
    dbPath = loadConfig(env).dbPath;
  }
  return path.join(path.dirname(dbPath), PID_FILE_NAME);
}

/** 覆盖写入 PID 文件（自动创建父目录）。 */
export function writePidFile(filePath, pid) {
  const normalized = normalizePid(pid);
  if (normalized === null) throw new TypeError(`无效的 PID：${String(pid)}`);
  const target = path.resolve(String(filePath));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${normalized}\n`, 'utf8');
  return target;
}

/** 读取 PID 文件；不存在或内容非法返回 null。 */
export function readPidFile(filePath) {
  try {
    const text = fs.readFileSync(path.resolve(String(filePath)), 'utf8').trim();
    return /^\d+$/.test(text) ? normalizePid(text) : null;
  } catch {
    return null;
  }
}

/**
 * 删除 PID 文件。
 * 传入 expectedPid 时仅当文件内容仍是该 PID 才删除，避免误删新子进程的 PID 文件。
 */
export function removePidFile(filePath, expectedPid) {
  const target = path.resolve(String(filePath));
  try {
    if (expectedPid !== undefined && expectedPid !== null) {
      // 文件在退出竞态中可能短暂不可读：重试一次。
      let current = readPidFile(target);
      if (current === null && fs.existsSync(target)) current = readPidFile(target);
      if (current === null || current !== normalizePid(expectedPid)) return false;
    }
    fs.unlinkSync(target);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    return false;
  }
}

/** 进程是否存活（EPERM 表示存在但无权发信号，同样视为存活）。 */
export function isProcessAlive(pid) {
  const normalized = normalizePid(pid);
  if (normalized === null) return false;
  try {
    process.kill(normalized, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}
