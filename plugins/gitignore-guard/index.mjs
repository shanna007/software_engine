/**
 * .gitignore 覆盖检查（gitignore-guard · workflow）
 *
 * 检查项目是否提供 .gitignore；存在 .env 时进一步核对 .env 已被忽略。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：gitignore-present / gitignore-env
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
  const entries = readdirSync(ctx.rootDir);
  const hasEnv = entries.includes('.env');
  const hasPkg = entries.includes('package.json');
  if (!entries.includes('.gitignore')) {
    const findings = [];
    if (hasPkg || hasEnv) {
      findings.push({rule: 'gitignore-present', severity: 'minor', message: '缺少 .gitignore（应忽略 node_modules / 构建产物 / .env）', hint: '提交最小 .gitignore'});
    }
    if (hasEnv) {
      findings.push({rule: 'gitignore-env', severity: 'major', message: '存在 .env 但缺少 .gitignore，敏感配置可能被提交', path: '.env', hint: '在 .gitignore 中加入 .env'});
    }
    return findings;
  }
  if (!hasEnv) return [];
  const text = readText(join(ctx.rootDir, '.gitignore')) || '';
  if (/^\s*(?:\*\*\/)?\.env(?:\.\*)?\s*$/m.test(text) || /\.env/.test(text)) return [];
  return [{rule: 'gitignore-env', severity: 'major', message: '存在 .env 但 .gitignore 未忽略 .env', path: '.env', hint: '在 .gitignore 中加入 .env'}];
}
