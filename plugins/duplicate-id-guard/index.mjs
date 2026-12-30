/**
 * HTML 重复 id 检查（duplicate-id-guard · quality）
 *
 * 检查单个 HTML 文件内是否存在重复的 id 属性。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：html-duplicate-id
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
    if (!/\.html?$/i.test(f.abs)) continue;
    const text = readText(f.abs);
    if (text == null) continue;
    const re = /\bid\s*=\s*["']([^"']+)["']/g;
    const seen = new Set();
    const dup = new Set();
    let m;
    while ((m = re.exec(text)) !== null) {
      const id = m[1];
      if (seen.has(id)) dup.add(id);
      seen.add(id);
    }
    for (const id of dup) {
      findings.push({rule: 'html-duplicate-id', severity: 'minor', message: '重复的 id="' + id + '"', path: relPath, hint: '保证 id 在文档内唯一'});
      if (findings.length >= 15) return findings;
    }
  }
  return findings;
}
