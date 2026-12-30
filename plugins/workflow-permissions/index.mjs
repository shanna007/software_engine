/**
 * CI 工作流权限声明检查（workflow-permissions · workflow）
 *
 * 检查 .github/workflows/*.yml 是否缺少显式 permissions 声明。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：workflow-permissions
 */
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';

const SKIP = new Set(['node_modules', '.git', 'dist', 'release']);

function walk(dir, out = [], depth = 0) {
  if (depth > 8) return out;
  let names;
  try { names = readdirSync(dir); } catch { return out; }
  for (const name of names) {
    if (SKIP.has(name)) continue;
    const abs = join(dir, name);
    let st;
    try { st = statSync(abs); } catch { continue; }
    if (st.isDirectory()) walk(abs, out, depth + 1);
    else if (/\.ya?ml$/i.test(name)) out.push(abs);
  }
  return out;
}

export function run(ctx) {
  const findings = [];
  for (const abs of walk(ctx.rootDir)) {
    const relPath = relative(ctx.rootDir, abs).replaceAll('\\', '/');
    if (!/^\.github\/workflows\/[^/]+\.ya?ml$/i.test(relPath)) continue;
    let text = '';
    try { text = readFileSync(abs, 'utf8'); } catch { continue; }
    if (/^\s*permissions\s*:/m.test(text)) continue;
    findings.push({rule: 'workflow-permissions', severity: 'minor', message: '工作流未声明 permissions（默认可能过宽）', path: relPath, hint: '显式声明 contents: read 等最小权限'});
    if (findings.length >= 10) break;
  }
  return findings;
}
