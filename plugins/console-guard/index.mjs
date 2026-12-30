/**
 * 生产日志调用检查（console-guard · quality）
 *
 * 检查业务源码中直接调用的 console.log / console.debug（跳过脚本、CLI 与测试）。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：no-console-log
 */
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'release', 'coverage', '.orchestrator', 'worktrees', 'tmp', '.vite', '.next', 'screenshots', 'assets']);
const CODE_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|py|go|rs|java|rb|php|sh)$/;
const TEST_RE = /(?:\.(?:test|spec|verify)\.[cm]?[jt]sx?$)|(?:(?:^|\/)(?:tests?|__tests__|verify|fixtures?|samples?)\/)/i;

function walk(root, out = [], depth = 0) {
  if (depth > 12) return out;
  let names;
  try { names = readdirSync(root); } catch { return out; }
  for (const name of names.sort()) {
    if (SKIP_DIRS.has(name)) continue;
    const abs = join(root, name);
    let st;
    try { st = statSync(abs); } catch { continue; }
    if (st.isDirectory()) walk(abs, out, depth + 1);
    else if (st.isFile()) out.push({abs, size: st.size});
    if (out.length >= 4000) break;
  }
  return out;
}
function rel(root, abs) { return relative(root, abs).replaceAll('\\', '/'); }
function readText(abs, maxBytes = 524288) {
  try {
    const buf = readFileSync(abs);
    if (buf.length > maxBytes || buf.includes(0)) return null;
    return buf.toString('utf8');
  } catch { return null; }
}
function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}
function inTest(path) { return TEST_RE.test(path); }

export function run(ctx) {
  const findings = [];
  for (const f of walk(ctx.rootDir)) {
    const relPath = rel(ctx.rootDir, f.abs);
    if (!/\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(f.abs) || inTest(relPath)) continue;
    if (/(?:^|\/)(?:scripts?|cli|bin)\//.test(relPath)) continue;
    const text = readText(f.abs);
    if (text == null) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!/console\.(log|debug)\s*\(/.test(line)) continue;
      findings.push({rule: 'no-console-log', severity: 'minor', message: '生产代码中出现 console 调试调用：' + line.trim().slice(0, 70), path: relPath, line: i + 1, hint: '改用统一日志器或删除'});
      if (findings.length >= 15) return findings;
    }
  }
  return findings;
}
