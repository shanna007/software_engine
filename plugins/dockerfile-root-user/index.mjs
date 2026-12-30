/**
 * Dockerfile 非 root 用户检查（dockerfile-root-user · workflow）
 *
 * 检查存在 Dockerfile 但未通过 USER 指令切换到非 root 用户。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：dockerfile-root-user
 */
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
export function run(ctx) {
  let entries;
  try { entries = readdirSync(ctx.rootDir); } catch { return []; }
  const dockerfile = entries.find(n => /^(?:Dockerfile|Containerfile)$/i.test(n));
  if (!dockerfile) return [];
  let text = '';
  try { text = readFileSync(join(ctx.rootDir, dockerfile), 'utf8'); } catch { return []; }
  if (/^\s*USER\s+\S+/m.test(text)) return [];
  return [{rule: 'dockerfile-root-user', severity: 'minor', message: dockerfile + ' 未声明 USER，容器默认以 root 运行', path: dockerfile, hint: '创建非特权用户并添加 USER 指令'}];
}
