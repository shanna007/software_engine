/**
 * README 使用说明检查（readme-usage-guard · documentation）
 *
 * 检查 README 是否包含安装与运行/使用说明（关键词：install/安装、run/start/使用）。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：readme-usage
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
  const file = entries.find(n => /^readme\.md$/i.test(n));
  if (!file) return [{rule: 'readme-usage', severity: 'minor', message: 'README 缺失，无法核对安装/运行说明', hint: '补充安装与启动步骤'}];
  const text = readText(join(ctx.rootDir, file)) || '';
  const hasInstall = /(install|安装|npm i\b|npm ci|pnpm install|yarn install)/i.test(text);
  const hasRun = /(run|start|启动|运行|usage|使用)/i.test(text);
  if (hasInstall && hasRun) return [];
  return [{rule: 'readme-usage', severity: 'minor', message: 'README 未包含' + (hasInstall ? '' : '安装') + (hasInstall && hasRun ? '' : hasInstall || hasRun ? '' : '与') + (hasRun ? '' : '运行/使用') + '说明', path: file, hint: '补充安装命令与启动/使用方式'}];
}
