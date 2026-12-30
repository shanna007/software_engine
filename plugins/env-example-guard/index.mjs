/**
 * 环境变量模板检查（env-example-guard · integration）
 *
 * 存在 .env 但缺少 .env.example 时告警，并对比两份文件的配置项是否齐全。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：env-example / env-example-keys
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

function keysOf(text) {
  const keys = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line);
    if (m) keys.push(m[1]);
  }
  return keys;
}
export function run(ctx) {
  const entries = readdirSync(ctx.rootDir);
  if (!entries.includes('.env')) return [];
  const example = entries.find(n => n === '.env.example' || n === '.env.sample');
  if (!example) {
    return [{rule: 'env-example', severity: 'major', message: '根目录存在 .env 但缺少 .env.example 模板', path: '.env', hint: '提供脱敏模板，方便他人配置环境'}];
  }
  const envText = readText(join(ctx.rootDir, '.env')) || '';
  const exampleText = readText(join(ctx.rootDir, example)) || '';
  const exampleKeys = new Set(keysOf(exampleText));
  const findings = [];
  const seen = new Set();
  for (const key of keysOf(envText)) {
    if (exampleKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    findings.push({rule: 'env-example-keys', severity: 'minor', message: '.env 中的配置项未写入 ' + example + '：' + key, path: '.env', hint: '同步补充到环境变量模板'});
    if (findings.length >= 15) break;
  }
  return findings;
}
