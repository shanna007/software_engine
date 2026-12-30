/**
 * 密钥与凭据扫描（secret-scan · verification）
 *
 * 扫描交付目录中疑似泄露的私钥、云访问密钥、API Key、GitHub Token 与硬编码口令，命中即阻断。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：secret.private-key / secret.aws-access-key / secret.api-key-sk / secret.github-token / secret.hardcoded-credential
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

const RULES = [
  ['secret.private-key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/, '疑似私钥文件内容'],
  ['secret.aws-access-key', /\bAKIA[0-9A-Z]{16}\b/, '疑似 AWS Access Key'],
  ['secret.api-key-sk', /\bsk-[A-Za-z0-9_-]{20,}\b/, '疑似 sk- API Key'],
  ['secret.github-token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/, '疑似 GitHub Token'],
  ['secret.hardcoded-credential', /(?:api[_-]?key|secret[_-]?key|access[_-]?token|password|passwd)\s*[:=]\s*['"][A-Za-z0-9_\-./+]{12,}['"]/i, '疑似硬编码凭据'],
];
const SKIP_FILE = /(?:^|\/)(?:\.env\.example|\.env\.sample|.*\.md|.*\.lock)$/i;

export function run(ctx) {
  const findings = [];
  for (const f of walk(ctx.rootDir)) {
    const relPath = rel(ctx.rootDir, f.abs);
    if (SKIP_FILE.test(relPath) || /(?:^|\/)(?:tests?|verify|fixtures?|samples?)\//i.test(relPath) || f.size > 524288) continue;
    const text = readText(f.abs);
    if (text == null) continue;
    for (const [rule, re, label] of RULES) {
      const m = re.exec(text);
      if (!m) continue;
      const masked = m[0].replace(/[A-Za-z0-9_-]{6,}/g, s => s.slice(0, 4) + '…');
      findings.push({rule, severity: 'blocker', message: label + '：' + masked.slice(0, 24), path: relPath, line: lineOf(text, m.index), hint: '移出仓库并改用环境变量或密钥库注入'});
      if (findings.length >= 20) return findings;
    }
  }
  return findings;
}
