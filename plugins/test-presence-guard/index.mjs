/**
 * 测试资产存在性（test-presence-guard · verification）
 *
 * 项目含代码文件但没有任何测试文件（*.test.* / tests/ / verify/）时给出阻断信号。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：tests-present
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
  const files = walk(ctx.rootDir);
  let codeFiles = 0;
  let testFiles = 0;
  for (const f of files) {
    const relPath = rel(ctx.rootDir, f.abs);
    if (!CODE_RE.test(f.abs)) continue;
    if (TEST_RE.test(relPath)) testFiles += 1;
    else codeFiles += 1;
  }
  if (codeFiles === 0 || testFiles > 0) return [];
  return [{rule: 'tests-present', severity: 'major', message: '发现 ' + codeFiles + ' 个代码文件但没有任何测试文件（*.test.* / tests/ / verify/）', hint: '至少补一个可执行的自动化测试'}];
}
