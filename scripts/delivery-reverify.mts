/**
 * 交付包干净目录复验（delivery re-verification）：
 *   解压交付 ZIP → 校验 SHA-256（对照 送审/04-验收材料/SHA256.txt）→ 干净临时目录跑全量测试
 *   → 启动真实服务做健康/种子商品冒烟 → 独立浏览器门禁（真实 Edge/Chromium + 持久化 SQLite 校验）
 *   → 输出 report.md + result.json（默认写入 送审/04-验收材料/delivery-reverify/）。
 *
 * 用法（orchestrator 仓库根目录）：
 *   node workflow-orchestrator/node_modules/tsx/dist/cli.mjs scripts/delivery-reverify.mts
 *   ... --zip <zip 路径> --out <输出目录> [--keep]
 */
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runBrowserGate} from '../workflow-orchestrator/src/engines/browser-gate.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
process.env.ORCH_OFFLINE_VERIFY = '1';

const args = process.argv.slice(2);
const opt = (name: string, fallback: string): string => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
};
const ZIP = resolve(REPO_ROOT, opt('--zip', '送审/04-验收材料/complex-case-1-campus-marketplace-wf002-run-c8fb557e-v2-extended.zip'));
const OUT = resolve(REPO_ROOT, opt('--out', '送审/04-验收材料/delivery-reverify'));
const KEEP = args.includes('--keep');
const SHA_FILE = resolve(dirname(ZIP), 'SHA256.txt');

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}
function walkStats(dir: string): {files: number; bytes: number} {
  let files = 0; let bytes = 0;
  const walk = (d: string): void => {
    for (const e of readdirSync(d, {withFileTypes: true})) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p); else { files += 1; bytes += statSync(p).size; }
    }
  };
  walk(dir);
  return {files, bytes};
}
function run(cmd: string, cmdArgs: string[], cwd: string, timeoutMs = 300_000): {code: number | null; out: string; durMs: number} {
  const t0 = Date.now();
  const r = spawnSync(cmd, cmdArgs, {cwd, encoding: 'utf8', timeout: timeoutMs, env: {...process.env, ORCH_OFFLINE_VERIFY: '1'}, windowsHide: true});
  return {code: r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}`, durMs: Date.now() - t0};
}

interface SmokeResult {ok: boolean; details: string[]; output: string[]}
async function serverSmoke(productDir: string): Promise<SmokeResult> {
  const details: string[] = [];
  const output: string[] = [];
  const dbDir = mkdtempSync(join(tmpdir(), 'delivery-smoke-db-'));
  const probePort = 41_000 + Math.floor(Math.random() * 500);
  const child = spawn(process.execPath, ['src/web/server.mjs'], {
    cwd: productDir,
    env: {...process.env, PORT: String(probePort), HOST: '127.0.0.1', DB_PATH: join(dbDir, 'smoke.sqlite')},
    stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true,
  });
  try {
    let ready = false;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${probePort}/healthz`);
        if (r.ok) { ready = true; break; }
      } catch { /* retry */ }
      await new Promise(r => setTimeout(r, 150));
    }
    if (!ready) return {ok: false, details: ['服务 15s 内未就绪'], output};
    const health = await (await fetch(`http://127.0.0.1:${probePort}/healthz`)).json();
    const readyz = await (await fetch(`http://127.0.0.1:${probePort}/readyz`)).json();
    const productsHtml = await (await fetch(`http://127.0.0.1:${probePort}/products`)).text();
    const detailRes = await fetch(`http://127.0.0.1:${probePort}/products/1`);
    const detailHtml = await detailRes.text();
    const hasSeed = productsHtml.includes('二手 iPhone 13');
    const ok = health?.status === 'ok' && readyz?.status === 'ready' && hasSeed && detailRes.status === 200;
    details.push(`GET /healthz → ${JSON.stringify(health)}`);
    details.push(`GET /readyz → ${JSON.stringify(readyz)}`);
    details.push(`GET /products 含种子商品「二手 iPhone 13」→ ${hasSeed}`);
    details.push(`GET /products/1 → HTTP ${detailRes.status}，含商品标题 → ${detailHtml.includes('二手 iPhone 13')}`);
    output.push(JSON.stringify({health, readyz, hasSeed, detailStatus: detailRes.status}));
    return {ok, details, output};
  } finally {
    try { child.kill(); } catch { /* ignore */ }
    if (process.platform === 'win32' && child.pid) {
      try { spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], {stdio: 'ignore', windowsHide: true}); } catch { /* ignore */ }
    }
    await new Promise(r => setTimeout(r, 400));
    try { rmSync(dbDir, {recursive: true, force: true}); } catch { /* ignore */ }
  }
}

async function main(): Promise<void> {
  if (!existsSync(ZIP)) { console.error('找不到交付 ZIP：', ZIP); process.exit(2); }
  mkdirSync(OUT, {recursive: true});
  console.log('[1/6] 校验交付包 SHA-256…');
  const sha = sha256File(ZIP);
  const name = basename(ZIP);
  let expectedSha = '';
  if (existsSync(SHA_FILE)) {
    for (const line of readFileSync(SHA_FILE, 'utf8').split(/\r?\n/)) {
      if (line.toLowerCase().includes(name.toLowerCase())) {
        const m = /[a-f0-9]{64}/i.exec(line);
        if (m) expectedSha = m[0].toLowerCase();
      }
    }
  }
  const shaMatch = expectedSha !== '' && expectedSha === sha;
  console.log(`    sha256=${sha} · 对照 SHA256.txt=${expectedSha || '未登记'} · ${shaMatch ? '一致' : '不一致/未登记'}`);

  const work = mkdtempSync(join(tmpdir(), 'bpq-delivery-reverify-'));
  const extractDir = join(work, 'product');
  mkdirSync(extractDir, {recursive: true});
  try {
    console.log('[2/6] 解压到干净目录…');
    const tar = run('tar', ['-xf', ZIP, '-C', extractDir], work, 60_000);
    if (tar.code !== 0) throw new Error(`解压失败（tar exit ${tar.code}）：${tar.out.slice(0, 300)}`);
    const inv = walkStats(extractDir);
    const tests = existsSync(join(extractDir, 'test')) ? readdirSync(join(extractDir, 'test')).filter(f => f.endsWith('.test.mjs')).sort() : [];
    const inventory = {
      files: inv.files, bytes: inv.bytes, testFiles: tests.length,
      hasPackageJson: existsSync(join(extractDir, 'package.json')),
      hasReadme: existsSync(join(extractDir, 'README.md')),
      hasWebServer: existsSync(join(extractDir, 'src/web/server.mjs')),
    };
    console.log(`    ${inventory.files} 文件 / ${inventory.bytes} 字节 · 测试文件 ${inventory.testFiles} · server=${inventory.hasWebServer}`);

    console.log('[3/6] 干净目录全量测试（node --test）…');
    const testRun = run(process.execPath, ['--test', '--test-force-exit', '--test-timeout=30000'], extractDir, 300_000);
    const num = (label: string): number | null => {
      const m = new RegExp(`(?:^|\\n)\\s*(?:#|ℹ|i)\\s*${label}\\s+(\\d+)`).exec(testRun.out);
      return m ? Number(m[1]) : null;
    };
    const testsSummary = {exitCode: testRun.code, durationSec: Math.round(testRun.durMs / 100) / 10, total: num('tests'), pass: num('pass'), fail: num('fail'), passed: testRun.code === 0 && (num('fail') ?? 0) === 0};
    writeFileSync(join(OUT, 'tests.log'), testRun.out, 'utf8');
    console.log(`    exit=${testRun.code} · tests ${testsSummary.total} · pass ${testsSummary.pass} · fail ${testsSummary.fail} · ${testsSummary.durationSec}s`);

    console.log('[4/6] 真实服务冒烟（空库启动 + 健康检查 + 种子商品）…');
    const smoke = await serverSmoke(extractDir);
    console.log(`    ${smoke.ok ? '通过' : '失败'}：${smoke.details.join('；')}`);

    console.log('[5/6] 独立浏览器门禁（真实 Edge/Chromium + 持久化 SQLite + 重启校验）…');
    const t0 = Date.now();
    const gate = await runBrowserGate(extractDir, {requirePersistentSqlite: true});
    const gateDurationSec = Math.round((Date.now() - t0) / 100) / 10;
    const gateResult = {
      passed: gate?.passed ?? false,
      summary: gate?.summary ?? '浏览器门禁未返回结果',
      findings: gate?.findings ?? [],
      durationSec: gateDurationSec,
    };
    writeFileSync(join(OUT, 'browser-gate.log'), gate?.output ?? '（无输出）', 'utf8');
    console.log(`    ${gateResult.passed ? 'PASS' : 'FAIL'}：${gateResult.summary}（${gateDurationSec}s）`);

    const verdict = {
      ok: shaMatch && testsSummary.passed && smoke.ok && gateResult.passed,
      reasons: [
        ...(shaMatch ? [] : ['交付包 SHA-256 与 SHA256.txt 不一致或未登记']),
        ...(testsSummary.passed ? [] : [`测试未通过（exit ${testsSummary.exitCode}, fail ${testsSummary.fail}）`]),
        ...(smoke.ok ? [] : ['服务冒烟失败']),
        ...(gateResult.passed ? [] : ['独立浏览器门禁失败']),
      ],
    };
    const result = {
      generatedAt: new Date().toISOString(),
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      zip: name,
      zipSha256: sha,
      expectedSha256: expectedSha || null,
      shaMatch,
      inventory,
      tests: testsSummary,
      serverSmoke: {ok: smoke.ok, details: smoke.details},
      browserGate: gateResult,
      verdict,
      logs: ['tests.log', 'browser-gate.log'],
    };
    writeFileSync(join(OUT, 'result.json'), JSON.stringify(result, null, 2), 'utf8');

    const md: string[] = [];
    md.push(`# 交付包干净目录复验报告 · ${name}`, '');
    md.push(`- 生成时间：${result.generatedAt}（\`scripts/delivery-reverify.mts\`）`);
    md.push(`- 运行环境：Node ${result.node} · ${result.platform}`);
    md.push(`- 复验结论：**${verdict.ok ? '通过（PASS）' : `未通过（${verdict.reasons.join('；')}）`}**`, '');
    md.push('> 复验在系统临时目录中完成：解压交付 ZIP → 校验哈希 → 干净目录全量测试 → 真实服务冒烟 → 独立浏览器门禁。不复用工作树、不读取产物之外的任何状态。', '');
    md.push('## 1 · 交付包', '');
    md.push('| 项 | 值 |', '| --- | --- |');
    md.push(`| ZIP | \`${name}\` |`);
    md.push(`| SHA-256（复算） | \`${sha}\` |`);
    md.push(`| SHA-256（SHA256.txt） | \`${expectedSha || '未登记'}\` |`);
    md.push(`| 哈希一致 | ${shaMatch ? '是' : '否'} |`);
    md.push(`| 文件数 / 字节数 | ${inventory.files} / ${inventory.bytes} |`);
    md.push(`| 测试文件数 | ${inventory.testFiles} |`);
    md.push(`| package.json / README.md / src/web/server.mjs | ${inventory.hasPackageJson ? '有' : '无'} / ${inventory.hasReadme ? '有' : '无'} / ${inventory.hasWebServer ? '有' : '无'} |`, '');
    md.push('## 2 · 干净目录全量测试（`node --test`）', '');
    md.push('| 退出码 | tests | pass | fail | 耗时 | 结果 |', '| --- | --- | --- | --- | --- | --- |');
    md.push(`| ${testsSummary.exitCode} | ${testsSummary.total ?? '—'} | ${testsSummary.pass ?? '—'} | ${testsSummary.fail ?? '—'} | ${testsSummary.durationSec}s | ${testsSummary.passed ? '通过' : '失败'} |`, '');
    md.push('完整输出见 `tests.log`。', '');
    md.push('## 3 · 真实服务冒烟（空库启动）', '');
    for (const d of smoke.details) md.push(`- ${d}`);
    md.push('');
    md.push('## 4 · 独立浏览器门禁', '');
    md.push(`- 结果：**${gateResult.passed ? 'PASS' : 'FAIL'}** · ${gateResult.summary} · 耗时 ${gateDurationSec}s`);
    if (gateResult.findings.length > 0) for (const f of gateResult.findings) md.push(`- ${f}`);
    md.push('- 完整输出见 `browser-gate.log`（真实 Edge/Chromium：页面渲染 → 登录 → 关键词搜索 → 加购 → 下单 → SQLite 行数增长 → 换端口重启 → 会话/订单仍在）。', '');
    md.push('## 复跑方式', '');
    md.push('```powershell');
    md.push('# 在 orchestrator 仓库根目录');
    md.push('node workflow-orchestrator/node_modules/tsx/dist/cli.mjs scripts/delivery-reverify.mts');
    md.push('```', '');
    writeFileSync(join(OUT, 'report.md'), md.join('\n'), 'utf8');
    console.log(`[6/6] 结论：${verdict.ok ? 'PASS' : `FAIL（${verdict.reasons.join('；')}）`} → ${OUT}`);
    process.exitCode = verdict.ok ? 0 : 1;
  } finally {
    if (!KEEP) { try { rmSync(work, {recursive: true, force: true}); } catch { /* ignore */ } }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
