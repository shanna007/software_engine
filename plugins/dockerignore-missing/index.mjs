/**
 * .dockerignore 缺失检查（dockerignore-missing · workflow）
 *
 * 存在 Dockerfile 但缺少 .dockerignore 时提醒，避免把 node_modules / .env 打进构建上下文。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：dockerignore-missing
 */
import {existsSync, readdirSync} from 'node:fs';
export function run(ctx) {
  let entries;
  try { entries = readdirSync(ctx.rootDir); } catch { return []; }
  const hasDockerfile = entries.some(n => /^(?:Dockerfile|Containerfile)$/i.test(n));
  if (!hasDockerfile || entries.includes('.dockerignore')) return [];
  return [{rule: 'dockerignore-missing', severity: 'minor', message: '存在 Dockerfile 但缺少 .dockerignore', path: 'Dockerfile', hint: '忽略 node_modules / .git / .env / dist'}];
}
