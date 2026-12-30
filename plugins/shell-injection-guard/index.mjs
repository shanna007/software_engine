/**
 * 命令注入面检查（shell-injection-guard · verification）
 *
 * 扫描 exec / execSync / execFileSync 中拼接变量或模板字符串的调用。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：shell-injection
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
  const re = /(?<![.\w])(?:exec|execSync|execFileSync)\s*\([^)]*(?:\$\{|\+\s*[A-Za-z_$])/;
  for (const f of walk(ctx.rootDir)) {
    const relPath = rel(ctx.rootDir, f.abs);
    if (!CODE_RE.test(f.abs) || inTest(relPath)) continue;
    const text = readText(f.abs);
    if (text == null) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
      if (!re.test(lines[i])) continue;
      findings.push({rule: 'shell-injection', severity: 'major', message: '命令拼接变量，存在注入风险：' + trimmed.slice(0, 90), path: relPath, line: i + 1, hint: '改用 execFile/spawn 参数数组并校验输入'});
      if (findings.length >= 15) return findings;
    }
  }
  return findings;
}
