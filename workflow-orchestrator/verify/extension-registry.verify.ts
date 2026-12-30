/**
 * 扩展注册中心回归（离线夹具）：
 *   1) 清单校验：合法清单通过、缺字段/非法分类/非法版本/非法 entry/目录名不一致被拒绝；
 *   2) 目录发现：有效插件入列，非法插件与缺入口文件记入 issues，忽略文件与 _ 前缀目录；
 *   3) 插件执行：finding 归一化（严重度兜底、路径/行号/提示）、异常只影响自身、目录不存在报错；
 *   4) 真实内置插件：仓库 plugins/ 89 个插件、5 个分类、清单全部有效；
 *   5) 全量审计：缺陷夹具上 89 个插件全部命中；干净夹具上 0 发现（含阻断/严重均为 0）；
 *   6) 状态持久化：OrchestratorStore 启用/禁用写入 SQLite，重开数据库后保持；
 *   7) HTTP 端到端：/api/extensions、toggle、/api/extensions/run（启用集 / 指定 id / 未知 id 404 / 目录不存在 404）、/api/api-presets。
 */
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {
  discoverExtensions,
  makeExtensionRunContext,
  resolvePluginsDir,
  runExtension,
  runExtensions,
  summarizeExtensionRun,
  validateExtensionManifest,
} from '../src/engines/extension-registry.ts';
import {API_PRESETS} from '../src/engines/api-presets.ts';
import {createOrchestratorRuntime} from '../src/server/runtime.ts';
import {OrchestratorStore} from '../src/store/database.ts';

const REPO_PLUGINS_DIR = resolve(import.meta.dirname, '..', '..', 'plugins');

function writeFile(path: string, content: string): void {
  mkdirSync(resolve(path, '..'), {recursive: true});
  writeFileSync(path, content, 'utf8');
}

function manifest(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: `夹具插件 ${id}`,
    version: '1.0.0',
    category: 'verification',
    description: '夹具插件，用于验证扩展注册中心行为。',
    entry: 'index.mjs',
    defaultEnabled: true,
    tags: ['fixture'],
    rules: ['fixture-rule'],
    ...overrides,
  };
}

function makeMessyFixture(root: string): void {
  writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'messy-fixture',
      version: '1.0.0',
      scripts: {test: "echo 'Error: no test specified' && exit 1"},
      dependencies: {'left-pad': '*'},
    }),
  );
  writeFile(
    join(root, 'src', 'app.mjs'),
    [
      "export const openaiKey = 'sk-abcdefghijklmnopqrstuvwx123456';",
      'export const fallbackToken = process.env.API_TOKEN || \'dev-secret\';',
      "const digest = createHash('md5').update('x').digest('hex');",
      'export function run(el, html, target) {',
      "  console.log('debug');",
      '  // TODO: 清理这段逻辑',
      '  debugger;',
      '  try { go(); } catch {}',
      "  fetch('http://example.com/api');",
      '  eval(html);',
      '  el.innerHTML = html;',
      "  execSync('ls ' + target);",
      "  res.setHeader('Access-Control-Allow-Origin', '*');",
      "  res.setHeader('Set-Cookie', 'sid=abc; Path=/');",
      "  const fallbackHost = '203.0.113.10';",
      "  alert('hi');",
      "  document.write('x');",
      "  localStorage.setItem('token', value);",
      '  var legacy = 1;',
      '}',
      '',
    ].join('\n'),
  );
  writeFile(join(root, 'src', 'types.ts'), '// @ts-ignore\nexport const n: number = 1;\n');
  writeFile(join(root, 'tsconfig.json'), JSON.stringify({compilerOptions: {strict: false}}));
  writeFile(join(root, 'broken.json'), '{"name": "broken",');
  writeFile(join(root, 'big.js'), '// big\n'.repeat(22000));
  writeFile(join(root, '.env'), 'API_URL=https://example.com\nFEATURE_FLAG=on\n');
  writeFile(
    join(root, 'web', 'index.html'),
    [
      '<html>',
      '<head></head>',
      '<body>',
      '  <h1 id="dup">Hi</h1><p id="dup">dup</p>',
      '  <img src="a.png">',
      '  <button>Go</button>',
      '  <a href="https://example.com" target="_blank">out</a>',
      '  <div tabindex="1">t</div><a href="#">empty</a>',
      '</body>',
      '</html>',
      '',
    ].join('\n'),
  );
  writeFile(
    join(root, 'py', 'app.py'),
    [
      'print("debug")',
      'try:',
      '    go()',
      'except:',
      '    pass',
      'eval(code)',
      'os.system("ls")',
      'subprocess.run(cmd, shell=True)',
      'cursor.execute(f"SELECT * FROM t WHERE id={x}")',
      'requests.get(url, verify=False)',
      'from os import *',
      '',
    ].join('\n'),
  );
  writeFile(
    join(root, 'go', 'main.go'),
    [
      'package main',
      'func main() {',
      '  fmt.Println("debug")',
      '  panic("boom")',
      '  ctx := context.TODO()',
      '  tls := &tls.Config{InsecureSkipVerify: true}',
      '  rows, _ := db.Query(sql + id)',
      '  client := &http.Client{}',
      '}',
      '',
    ].join('\n'),
  );
  writeFile(
    join(root, 'java', 'App.java'),
    [
      'class App {',
      '  void run() {',
      '    System.out.println("debug");',
      '    try { work(); } catch (Exception e) {}',
      '    e.printStackTrace();',
      '    Thread.sleep(10);',
      '  }',
      '}',
      '',
    ].join('\n'),
  );
  writeFile(
    join(root, 'db', 'queries.sql'),
    ['SELECT * FROM users;', 'DROP TABLE users;', 'DELETE FROM users;', "UPDATE users SET name = 'x';", ''].join('\n'),
  );
  writeFile(join(root, 'Dockerfile'), ['FROM node:latest', 'ADD . /app', 'RUN apt-get install -y curl', ''].join('\n'));
  writeFile(
    join(root, 'docker-compose.yml'),
    ['services:', '  app:', '    image: nginx:latest', '    privileged: true', ''].join('\n'),
  );
  writeFile(
    join(root, '.github', 'workflows', 'ci.yml'),
    ['name: ci', 'on: push', 'jobs:', '  build:', '    steps:', '      - uses: actions/checkout@v4', ''].join('\n'),
  );
  writeFile(join(root, 'deploy.yml'), 'debug: true\n');
  writeFile(
    join(root, 'deploy.sh'),
    ['#!/bin/sh', 'curl http://example.com/install.sh | sh', 'rm -rf $DIR', 'eval "$CMD"', ''].join('\n'),
  );
  writeFile(join(root, 'infra', 'main.tf'), 'cidr_blocks = ["0.0.0.0/0"]\n');
  writeFile(join(root, 'nginx.conf'), 'server_tokens on;\n');
  writeFile(join(root, 'web', 'style.css'), 'button { outline: none; color: red !important; }\n');
  writeFile(join(root, 'notes.md'), '# notes\n\n```js\nconst a = 1;\n');
  writeFile(join(root, 'config.json'), '{"apiKey": "changeme"}\n');
}

function makeCleanFixture(root: string): void {
  writeFile(
    join(root, 'README.md'),
    `# Clean Fixture\n\n${'Install the package, then run the checks. A small project used to verify that built-in audit plugins produce no findings on a tidy delivery; usage notes and reproducible checks are included. '.repeat(3)}\n`,
  );
  writeFile(
    join(root, 'CHANGELOG.md'),
    `# Changelog\n\n${'- 1.0.0 · initial release with verification notes and reproducible checks.\n'.repeat(5)}`,
  );
  writeFile(
    join(root, 'LICENSE'),
    `MIT License\n\nCopyright (c) 2026 Clean Fixture\n\n${'Permission is hereby granted, free of charge, to any person obtaining a copy of this software. '.repeat(3)}\n`,
  );
  writeFile(
    join(root, '.gitignore'),
    'node_modules\n.env\n*.log\ndist\n',
  );
  writeFile(join(root, '.editorconfig'), 'root = true\n[*]\nindent_style = space\nindent_size = 2\n');
  writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'clean-fixture',
      version: '1.0.0',
      description: 'Clean fixture for extension plugin verification.',
      license: 'MIT',
      engines: {node: '>=24'},
      scripts: {start: 'node src/index.mjs', test: 'node --test'},
      dependencies: {'left-pad': '1.3.0'},
    }),
  );
  writeFile(join(root, 'package-lock.json'), JSON.stringify({name: 'clean-fixture', version: '1.0.0', lockfileVersion: 3, requires: true, packages: {}}));
  writeFile(join(root, '.env'), 'API_URL=https://example.com\nFEATURE_FLAG=on\n');
  writeFile(join(root, '.env.example'), 'API_URL=\nFEATURE_FLAG=\n');
  writeFile(
    join(root, 'src', 'index.mjs'),
    "/** Clean entry module. */\nexport function greet(name) {\n  return 'hello ' + name;\n}\n",
  );
  writeFile(
    join(root, 'test', 'index.test.mjs'),
    "/** Clean tests. */\nimport assert from 'node:assert/strict';\nimport {greet} from '../src/index.mjs';\nassert.equal(greet('a'), 'hello a');\n",
  );
}

async function main(): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), 'orch-ext-verify-'));
  const previousPluginsEnv = process.env['BPQ_PLUGINS_DIR'];
  try {
    // 1) 清单校验
    const valid = validateExtensionManifest(manifest('good-one'), 'good-one');
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.manifest.entry, 'index.mjs');
      assert.equal(valid.manifest.defaultEnabled, true);
      assert.deepEqual(valid.manifest.rules, ['fixture-rule']);
    }
    const minimal = validateExtensionManifest({
      id: 'min-one',
      name: '最小清单',
      version: '0.1.0',
      category: 'quality',
      description: '缺省 entry / defaultEnabled / tags。',
    });
    assert.equal(minimal.ok, true);
    if (minimal.ok) {
      assert.equal(minimal.manifest.entry, 'index.mjs');
      assert.equal(minimal.manifest.defaultEnabled, true);
      assert.deepEqual(minimal.manifest.tags, []);
    }
    const invalidCases: Array<[string, unknown, string?]> = [
      ['非对象', 'not-an-object'],
      ['id 缺失', manifest('good-one', {id: ''}), 'good-one'],
      ['id 与目录名不一致', manifest('other-id'), 'dir-name'],
      ['分类非法', manifest('good-one', {category: 'unknown'}), 'good-one'],
      ['版本非法', manifest('good-one', {version: 'v1'}), 'good-one'],
      ['entry 路径穿越', manifest('good-one', {entry: '../evil.mjs'}), 'good-one'],
      ['name 缺失', manifest('good-one', {name: ''}), 'good-one'],
      ['tags 非数组', manifest('good-one', {tags: 'x'}), 'good-one'],
      ['description 过短', manifest('good-one', {description: 'x'}), 'good-one'],
    ];
    for (const [label, raw, dir] of invalidCases) {
      const result = validateExtensionManifest(raw, dir);
      assert.equal(result.ok, false, `应拒绝：${label}`);
    }

    // 2) 目录发现（含非法夹具）
    const fixturePlugins = join(work, 'fixture-plugins');
    writeFile(join(fixturePlugins, 'good-a', 'plugin.json'), JSON.stringify(manifest('good-a', {category: 'verification'})));
    writeFile(
      join(fixturePlugins, 'good-a', 'index.mjs'),
      "export function run(ctx) {\n  return [\n    {rule: 'hit', severity: 'major', message: '命中 ' + ctx.rootDir, path: 'a.txt', line: 3, hint: '修复'},\n    {rule: 'fallback', severity: 'weird', message: '未知严重度兜底'},\n    'not-an-object',\n  ];\n}\n",
    );
    writeFile(join(fixturePlugins, 'good-b', 'plugin.json'), JSON.stringify(manifest('good-b', {category: 'documentation', defaultEnabled: false, name: 'B 插件'})));
    writeFile(join(fixturePlugins, 'good-b', 'index.mjs'), "export function run() { throw new Error('boom'); }\n");
    writeFile(join(fixturePlugins, 'bad-json', 'plugin.json'), '{ not json');
    writeFile(join(fixturePlugins, 'bad-json', 'index.mjs'), 'export function run() { return []; }\n');
    writeFile(join(fixturePlugins, 'bad-cat', 'plugin.json'), JSON.stringify(manifest('bad-cat', {category: 'nope'})));
    writeFile(join(fixturePlugins, 'missing-entry', 'plugin.json'), JSON.stringify(manifest('missing-entry')));
    writeFile(join(fixturePlugins, 'mismatch', 'plugin.json'), JSON.stringify(manifest('other-id')));
    writeFile(join(fixturePlugins, 'mismatch', 'index.mjs'), 'export function run() { return []; }\n');
    writeFile(join(fixturePlugins, '_ignored', 'plugin.json'), JSON.stringify(manifest('_ignored')));
    writeFile(join(fixturePlugins, 'notes.txt'), 'ignored file');

    const discovery = discoverExtensions(fixturePlugins);
    assert.equal(discovery.extensions.length, 2, '仅 good-a / good-b 有效');
    assert.equal(discovery.issues.length, 4, 'bad-json / bad-cat / missing-entry / mismatch 各 1 个');
    assert.deepEqual(
      discovery.extensions.map(e => e.manifest.id),
      ['good-a', 'good-b'],
      '按分类顺序排列（verification 在 documentation 之前）',
    );
    const issueDirs = discovery.issues.map(i => i.dir).sort();
    assert.deepEqual(issueDirs, ['bad-cat', 'bad-json', 'mismatch', 'missing-entry']);
    const missingDir = discoverExtensions(join(work, 'no-such-plugins'));
    assert.equal(missingDir.extensions.length, 0);
    assert.match(missingDir.issues[0]?.error ?? '', /插件目录不存在/);

    // 3) 插件执行：归一化 + 异常隔离 + 目标目录不存在
    const targetA = join(work, 'target-a');
    mkdirSync(targetA, {recursive: true});
    const goodA = discovery.extensions[0]!;
    const goodB = discovery.extensions[1]!;
    const ctxA = makeExtensionRunContext({rootDir: targetA, now: '2026-12-28T00:00:00.000Z'});
    const resultA = await runExtension(goodA, ctxA);
    assert.equal(resultA.ok, true);
    assert.equal(resultA.extensionId, 'good-a');
    assert.equal(resultA.findings.length, 2, '非对象 finding 被丢弃');
    assert.equal(resultA.findings[0]?.severity, 'major');
    assert.equal(resultA.findings[0]?.path, 'a.txt');
    assert.equal(resultA.findings[0]?.line, 3);
    assert.equal(resultA.findings[0]?.hint, '修复');
    assert.equal(resultA.findings[0]?.extensionId, 'good-a');
    assert.equal(resultA.findings[1]?.severity, 'minor', '未知严重度回退为 minor');
    assert.ok(resultA.durationMs >= 0);
    const resultB = await runExtension(goodB, ctxA);
    assert.equal(resultB.ok, false);
    assert.match(resultB.error ?? '', /boom/);
    assert.equal(resultB.findings.length, 0);
    const resultsAB = await runExtensions(discovery.extensions, ctxA);
    assert.equal(resultsAB.length, 2);
    assert.equal(resultsAB[0]?.ok, true);
    assert.equal(resultsAB[1]?.ok, false, '单个插件抛错不影响前一个插件结果');
    const missingTarget = await runExtension(goodA, makeExtensionRunContext({rootDir: join(work, 'nope-target')}));
    assert.equal(missingTarget.ok, false);
    assert.match(missingTarget.error ?? '', /目标目录不存在/);

    // 4) 真实内置插件
    assert.equal(resolvePluginsDir(REPO_PLUGINS_DIR), REPO_PLUGINS_DIR, '显式插件目录优先');
    delete process.env['BPQ_PLUGINS_DIR'];
    const resolvedDefault = resolvePluginsDir();
    assert.equal(resolvedDefault, REPO_PLUGINS_DIR, '默认应解析到仓库根 plugins/');
    const builtin = discoverExtensions(REPO_PLUGINS_DIR);
    assert.equal(builtin.issues.length, 0, `内置插件清单应全部有效：${JSON.stringify(builtin.issues)}`);
    assert.equal(builtin.extensions.length, 89, '内置插件应为 89 个');
    const catCounts: Record<string, number> = {};
    for (const ext of builtin.extensions) {
      catCounts[ext.manifest.category] = (catCounts[ext.manifest.category] ?? 0) + 1;
      assert.equal(ext.manifest.version, '1.0.0');
      assert.ok((ext.manifest.rules?.length ?? 0) >= 1, `${ext.manifest.id}: 需声明 rules`);
      assert.ok(ext.manifest.tags.length >= 1);
    }
    assert.deepEqual(catCounts, {verification: 31, quality: 35, documentation: 8, workflow: 14, integration: 1});
    assert.ok(builtin.extensions.every(ext => ext.manifest.defaultEnabled === true));

    // 5) 全量审计：缺陷夹具 vs 干净夹具
    const messy = join(work, 'messy');
    const clean = join(work, 'clean');
    makeMessyFixture(messy);
    makeCleanFixture(clean);
    const messyResults = await runExtensions(builtin.extensions, makeExtensionRunContext({rootDir: messy}));
    const messySummary = summarizeExtensionRun(messyResults);
    assert.equal(messySummary.extensions, 89);
    assert.equal(messySummary.failed, 0, `内置插件不应执行失败：${JSON.stringify(messyResults.filter(r => !r.ok))}`);
    assert.equal(messySummary.succeeded, 89);
    for (const result of messyResults) {
      assert.ok(result.findings.length >= 1, `缺陷夹具上插件 ${result.extensionId} 应至少命中 1 条`);
    }
    const rulesHit = new Set(messyResults.flatMap(r => r.findings.map(f => `${f.extensionId}/${f.rule}`)));
    for (const expected of [
      'secret-scan/secret.api-key-sk',
      'debugger-guard/no-debugger',
      'empty-catch-guard/no-empty-catch',
      'test-presence-guard/tests-present',
      'dependency-pin-guard/pinned-dependencies',
      'type-suppression-guard/no-type-suppression',
      'todo-guard/no-todo',
      'console-guard/no-console-log',
      'large-file-guard/large-file',
      'http-url-guard/no-insecure-http',
      'readme-guard/readme-present',
      'changelog-guard/changelog-present',
      'license-guard/license-present',
      'file-header-guard/file-header',
      'package-script-guard/package-scripts',
      'env-example-guard/env-example',
      'py-bare-except/py-bare-except',
      'go-insecure-tls/go-insecure-tls',
      'java-empty-catch/java-empty-catch',
      'sql-drop-table/sql-drop-table',
      'dockerfile-latest-tag/dockerfile-latest-tag',
      'workflow-permissions/workflow-permissions',
      'shell-curl-pipe-sh/shell-curl-pipe-sh',
      'terraform-open-cidr/terraform-open-cidr',
      'css-outline-none/css-outline-none',
      'html-tabindex-positive/html-tabindex-positive',
      'js-document-write/js-document-write',
      'markdown-unclosed-fence/markdown-unclosed-fence',
      'json-placeholder-value/json-placeholder-value',
      'editorconfig-missing/editorconfig-missing',
      'html-doctype-guard/html-doctype',
      'html-title-guard/html-title',
      'html-lang-guard/html-lang',
      'html-viewport-guard/html-viewport',
      'html-img-alt-guard/html-img-alt',
      'html-button-type-guard/html-button-type',
      'anchor-blank-rel-guard/anchor-blank-rel',
      'duplicate-id-guard/html-duplicate-id',
      'package-meta-guard/package-meta',
      'package-engines-guard/engines-field',
      'lockfile-presence-guard/lockfile-present',
      'gitignore-guard/gitignore-present',
      'gitignore-guard/gitignore-env',
      'json-validity-guard/valid-json',
      'placeholder-test-script-guard/placeholder-test-script',
      'tsconfig-strict-guard/tsconfig-strict',
      'readme-usage-guard/readme-usage',
      'no-eval-guard/no-eval',
      'no-innerhtml-guard/no-innerhtml',
      'weak-hash-guard/weak-hash',
      'shell-injection-guard/shell-injection',
      'secret-fallback-guard/secret-fallback',
      'cors-wildcard-guard/cors-wildcard',
      'cookie-flags-guard/cookie-flags',
      'hardcoded-ip-guard/hardcoded-ip',
    ]) {
      assert.ok(rulesHit.has(expected), `缺陷夹具应命中规则 ${expected}`);
    }
    assert.ok(messySummary.blockers >= 1, '密钥命中应计入阻断');
    assert.ok(messySummary.majors >= 15, `缺陷夹具严重发现数 ${messySummary.majors} 应 >= 15`);
    assert.ok(messySummary.findings >= 40, `缺陷夹具发现数 ${messySummary.findings} 应 >= 40`);
    const cleanResults = await runExtensions(builtin.extensions, makeExtensionRunContext({rootDir: clean}));
    const cleanSummary = summarizeExtensionRun(cleanResults);
    const cleanResidual = cleanResults.flatMap(r => r.findings.map(f => `${r.extensionId}/${f.rule}: ${f.path ?? ''} ${f.message}`));
    assert.equal(cleanSummary.failed, 0);
    assert.equal(cleanSummary.findings, 0, `干净夹具不应有任何发现：\n${cleanResidual.join('\n')}`);
    assert.equal(cleanSummary.blockers + cleanSummary.majors, 0);

    // 6) 状态持久化（SQLite）
    const dbPath = join(work, 'state.sqlite');
    const store = new OrchestratorStore(dbPath);
    assert.deepEqual(store.listExtensionStates(), []);
    const saved = store.setExtensionEnabled('secret-scan', false);
    assert.equal(saved.enabled, false);
    assert.equal(store.listExtensionStates().length, 1);
    assert.equal(store.listExtensionStates()[0]?.enabled, false);
    store.close();
    const reopened = new OrchestratorStore(dbPath);
    assert.equal(reopened.listExtensionStates()[0]?.id, 'secret-scan');
    assert.equal(reopened.listExtensionStates()[0]?.enabled, false, '重开数据库后停用状态保持');
    reopened.setExtensionEnabled('secret-scan', true);
    assert.equal(reopened.listExtensionStates()[0]?.enabled, true);
    reopened.close();

    // 7) HTTP 端到端（真 runtime + 真内置插件）
    process.env['BPQ_PLUGINS_DIR'] = REPO_PLUGINS_DIR;
    const dataDir = join(work, 'runtime-data');
    const runtime = await createOrchestratorRuntime({dataDir, port: 0, staticDir: null, seedSample: false});
    try {
      const headers = {
        Authorization: `Bearer ${runtime.sessionToken}`,
        'Content-Type': 'application/json',
      };
      const getJson = async (path: string, init?: RequestInit): Promise<{status: number; body: any}> => {
        const res = await fetch(`${runtime.baseUrl}${path}`, {headers, ...init});
        return {status: res.status, body: await res.json()};
      };
      const list = await getJson('/api/extensions');
      assert.equal(list.status, 200);
      assert.equal(list.body.extensions.length, 89);
      assert.equal(list.body.summary.total, 89);
      assert.equal(list.body.summary.enabled, 89);
      assert.equal(list.body.issues.length, 0);
      assert.equal(list.body.pluginsDir, REPO_PLUGINS_DIR);
      assert.equal(list.body.extensions[0].path.startsWith('plugins/'), true);

      const toggled = await getJson('/api/extensions/secret-scan/toggle', {
        method: 'POST',
        body: JSON.stringify({enabled: false}),
      });
      assert.equal(toggled.status, 200);
      assert.equal(toggled.body.state.enabled, false);
      assert.equal(toggled.body.summary.enabled, 88);
      const listedAfter = await getJson('/api/extensions');
      assert.equal(listedAfter.body.extensions.find((e: any) => e.id === 'secret-scan').enabled, false);

      const runEnabled = await getJson('/api/extensions/run', {method: 'POST', body: JSON.stringify({dir: messy})});
      assert.equal(runEnabled.status, 200);
      assert.equal(runEnabled.body.summary.extensions, 88, '默认只运行已启用插件');
      assert.equal(runEnabled.body.results.some((r: any) => r.extensionId === 'secret-scan'), false);
      assert.ok(runEnabled.body.summary.blockers === 0, '停用密钥扫描后不再有阻断');
      assert.ok(runEnabled.body.summary.findings >= 80, `停用密钥扫描后应剩 >= 80 条，实际 ${runEnabled.body.summary.findings}`);

      const runExplicit = await getJson('/api/extensions/run', {
        method: 'POST',
        body: JSON.stringify({dir: messy, ids: ['secret-scan']}),
      });
      assert.equal(runExplicit.status, 200);
      assert.equal(runExplicit.body.results.length, 1, 'ids 可显式运行已停用插件');
      assert.ok(runExplicit.body.summary.blockers >= 1);
      assert.equal(runExplicit.body.results[0].findings[0].extensionId, 'secret-scan');

      const runUnknown = await getJson('/api/extensions/run', {
        method: 'POST',
        body: JSON.stringify({dir: messy, ids: ['no-such-plugin']}),
      });
      assert.equal(runUnknown.status, 404);
      const runMissingDir = await getJson('/api/extensions/run', {
        method: 'POST',
        body: JSON.stringify({dir: join(work, 'missing-dir')}),
      });
      assert.equal(runMissingDir.status, 404);
      const toggleUnknown = await getJson('/api/extensions/no-such-plugin/toggle', {
        method: 'POST',
        body: JSON.stringify({enabled: true}),
      });
      assert.equal(toggleUnknown.status, 404);

      const presets = await getJson('/api/api-presets');
      assert.equal(presets.status, 200);
      assert.equal(presets.body.presets.length, API_PRESETS.length);
      assert.equal(presets.body.summary.total, API_PRESETS.length);
      assert.ok(presets.body.summary.protocols['openai-compatible'] >= 20);
      assert.equal(presets.body.summary.local, 3);

      const audit = runtime.store.listRecentAudit(20);
      assert.ok(audit.some(entry => entry.title.includes('执行扩展审计')), '运行审计应写入审计台账');
    } finally {
      await runtime.stop();
    }

    console.log(
      `[PASS] extension-registry: 清单校验 · 目录发现（2 有效 / 4 问题）· finding 归一化与异常隔离 · ${builtin.extensions.length} 个内置插件（5 分类）· 缺陷夹具 ${messySummary.succeeded}/${messySummary.extensions} 命中（${messySummary.findings} 条：阻断 ${messySummary.blockers} / 严重 ${messySummary.majors} / 轻微 ${messySummary.minors} / 提示 ${messySummary.infos}）· 干净夹具 0 发现 · SQLite 状态持久化 · HTTP 端到端（列表/toggle/run/404/API 预设/审计台账）`,
    );
  } finally {
    if (previousPluginsEnv === undefined) delete process.env['BPQ_PLUGINS_DIR'];
    else process.env['BPQ_PLUGINS_DIR'] = previousPluginsEnv;
    rmSync(work, {recursive: true, force: true});
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
