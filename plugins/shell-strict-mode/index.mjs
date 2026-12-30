/**
 * Shell 严格模式检查（shell-strict-mode · workflow）
 *
 * 检查 shell 脚本是否缺少 set -e / set -euo pipefail 严格模式。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：shell-strict-mode
 */
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';
const SKIP = new Set(['node_modules', '.git', 'dist', 'release', 'coverage', '.orchestrator']);
function walk(dir, out = [], depth = 0) {
  if (depth > 10) return out;
  let names;
  try { names = readdirSync(dir); } catch { return out; }
  for (const name of names) {
    if (SKIP.has(name)) continue;
    const abs = join(dir, name);
    let st;
    try { st = statSync(abs); } catch { continue; }
    if (st.isDirectory()) walk(abs, out, depth + 1);
    else if (/\.(?:sh|bash)$/i.test(name)) out.push(abs);
  }
  return out;
}
export function run(ctx) {
  const findings = [];
  for (const abs of walk(ctx.rootDir)) {
    const relPath = relative(ctx.rootDir, abs).replaceAll('\\', '/');
    let text = '';
    try { text = readFileSync(abs, 'utf8'); } catch { continue; }
    if (/^\s*set\s+-[a-z]*e/m.test(text)) continue;
    findings.push({rule: 'shell-strict-mode', severity: 'minor', message: 'shell 脚本未启用 set -e 严格模式', path: relPath, hint: '在脚本开头添加 set -euo pipefail'});
    if (findings.length >= 10) break;
  }
  return findings;
}
