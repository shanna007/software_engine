/**
 * JS localStorage 敏感值检查（js-localstorage-secret · verification）
 *
 * 检查把 token 写入 localStorage 的调用。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：js-localstorage-secret
 */
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'release', 'coverage', '.orchestrator', 'worktrees', 'tmp', '.vite', '.next', 'screenshots', 'assets']);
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
    else if (st.isFile()) out.push(abs);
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
function checkFiles(files, root, exts, names) {
  if (!exts && !names) return files;
  return files.filter(abs => {
    const base = abs.replaceAll('\\', '/').split('/').pop() || '';
    if (names && names.includes(base)) return true;
    const lower = base.toLowerCase();
    return (exts || []).some(ext => lower.endsWith(String(ext).toLowerCase()));
  });
}

const RE = new RegExp("localStorage\\.setItem\\s*\\([^)]*token", "i");
const EXTS = ["ts","tsx","js","jsx","mjs","cjs","mts","cts"];
const NAMES = null;

export function run(ctx) {
  const findings = [];
  const files = checkFiles(walk(ctx.rootDir), ctx.rootDir, EXTS, NAMES);
  for (const abs of files) {
    const relPath = rel(ctx.rootDir, abs);
    if (TEST_RE.test(relPath)) continue;
    const text = readText(abs);
    if (text == null) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*') || trimmed.startsWith('--')) continue;
      if (!RE.test(lines[i])) continue;
      findings.push({rule: "js-localstorage-secret", severity: "major", message: "localStorage 存储 token：" + trimmed.slice(0, 70), path: relPath, line: i + 1, hint: "改用 HttpOnly Cookie 或内存态会话"});
      if (findings.length >= 15) return findings;
    }
  }
  return findings;
}
