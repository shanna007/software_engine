/**
 * package.json 脚本检查（package-script-guard · workflow）
 *
 * 校验 package.json 是否为合法 JSON，以及是否声明 test 与 start/dev/serve 入口脚本。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：package-json-valid / package-scripts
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
  const pkgPath = join(ctx.rootDir, 'package.json');
  if (!existsSync(pkgPath)) return [];
  let pkg;
  try { pkg = JSON.parse(readFileSync(pkgPath, 'utf8')); } catch (error) {
    return [{rule: 'package-json-valid', severity: 'major', message: 'package.json 不是合法 JSON：' + (error && error.message ? error.message : String(error)), path: 'package.json'}];
  }
  const scripts = pkg && typeof pkg === 'object' && pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  const findings = [];
  if (typeof scripts.test !== 'string' || !scripts.test.trim()) {
    findings.push({rule: 'package-scripts', severity: 'major', message: 'package.json 缺少 test 脚本', path: 'package.json', hint: '提供一键可复跑的测试入口'});
  }
  if (!['start', 'dev', 'serve', 'preview'].some(k => typeof scripts[k] === 'string' && scripts[k].trim())) {
    findings.push({rule: 'package-scripts', severity: 'major', message: 'package.json 缺少启动脚本（start / dev / serve）', path: 'package.json', hint: '提供本地启动入口'});
  }
  return findings;
}
