/**
 * Markdown 代码块闭合检查（markdown-unclosed-fence · documentation）
 *
 * 统计 Markdown 中 ``` 围栏数量，数量为奇数说明存在未闭合代码块。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：markdown-unclosed-fence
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
    else if (/\.(?:md|mdx)$/i.test(name)) out.push(abs);
  }
  return out;
}
export function run(ctx) {
  const findings = [];
  for (const abs of walk(ctx.rootDir)) {
    const relPath = relative(ctx.rootDir, abs).replaceAll('\\', '/');
    let text = '';
    try { text = readFileSync(abs, 'utf8'); } catch { continue; }
    const fences = (text.match(/^\s*```/gm) || []).length;
    if (fences % 2 === 0) continue;
    findings.push({rule: 'markdown-unclosed-fence', severity: 'minor', message: 'Markdown 代码块围栏数量为奇数（' + fences + '），存在未闭合代码块', path: relPath, hint: '补齐结束的代码围栏（三个反引号）'});
    if (findings.length >= 10) break;
  }
  return findings;
}
