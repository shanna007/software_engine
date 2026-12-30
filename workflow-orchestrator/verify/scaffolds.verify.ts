/**
 * 项目脚手架库回归（离线）：
 *   1) 元数据校验：合法通过；id 不一致 / category 非法 / version 非法 / entry 非法 / testCommand 非 node --test 被拒绝；
 *   2) 目录发现：有效模板入列，缺 template.json / 缺入口 / 非法 JSON 记入 issues；
 *   3) 真实仓库 scaffolds/：15 个模板全部有效，覆盖 ≥4 个分类；
 *   4) 逐个复制到临时目录独立运行 `node --test`，断言全部模板自身测试通过（可复制、可运行、零外部依赖）。
 */
import assert from 'node:assert/strict';
import {cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {
  discoverScaffolds,
  resolveScaffoldsDir,
  validateScaffoldMeta,
} from '../src/engines/scaffold-library.ts';

const REPO_SCAFFOLDS_DIR = resolve(import.meta.dirname, '..', '..', 'scaffolds');

function writeFile(path: string, content: string): void {
  mkdirSync(resolve(path, '..'), {recursive: true});
  writeFileSync(path, content, 'utf8');
}

function metaRaw(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: '夹具脚手架',
    version: '1.0.0',
    category: 'library',
    description: '用于验证脚手架库加载器的夹具模板。',
    entry: 'src/index.mjs',
    engine: 'node>=24',
    testCommand: 'node --test',
    tags: ['fixture'],
    ...overrides,
  };
}

function main(): void {
  const work = mkdtempSync(join(tmpdir(), 'orch-scaffolds-verify-'));
  const previousEnv = process.env['BPQ_SCAFFOLDS_DIR'];
  try {
    // 1) 元数据校验
    assert.equal(validateScaffoldMeta(metaRaw('good-tpl'), 'good-tpl').ok, true);
    const invalid: Array<[string, unknown, string?]> = [
      ['非对象', 'x'],
      ['id 与目录不一致', metaRaw('other'), 'good-tpl'],
      ['category 非法', metaRaw('good-tpl', {category: 'unknown'}), 'good-tpl'],
      ['version 非法', metaRaw('good-tpl', {version: 'v1'}), 'good-tpl'],
      ['entry 路径穿越', metaRaw('good-tpl', {entry: '../x.mjs'}), 'good-tpl'],
      ['testCommand 非 node --test', metaRaw('good-tpl', {testCommand: 'npm test'}), 'good-tpl'],
      ['description 过短', metaRaw('good-tpl', {description: 'x'}), 'good-tpl'],
    ];
    for (const [label, raw, dir] of invalid) {
      assert.equal(validateScaffoldMeta(raw, dir).ok, false, `应拒绝：${label}`);
    }

    // 2) 目录发现
    const fixture = join(work, 'scaffolds');
    writeFile(join(fixture, 'good-tpl', 'template.json'), JSON.stringify(metaRaw('good-tpl')));
    writeFile(join(fixture, 'good-tpl', 'src', 'index.mjs'), 'export const ok = true;\n');
    writeFile(join(fixture, 'missing-entry', 'template.json'), JSON.stringify(metaRaw('missing-entry')));
    writeFile(join(fixture, 'bad-cat', 'template.json'), JSON.stringify(metaRaw('bad-cat', {category: 'nope'})));
    writeFile(join(fixture, 'bad-cat', 'src', 'index.mjs'), 'export {};\n');
    writeFile(join(fixture, 'bad-json', 'template.json'), '{ not json');
    writeFile(join(fixture, 'no-template', 'README.md'), 'x');
    const found = discoverScaffolds(fixture);
    assert.equal(found.scaffolds.length, 1);
    assert.equal(found.scaffolds[0]?.meta.id, 'good-tpl');
    assert.equal(found.issues.length, 4);
    assert.deepEqual(found.issues.map(i => i.dir).sort(), ['bad-cat', 'bad-json', 'missing-entry', 'no-template']);

    // 3) 真实仓库 scaffolds/
    assert.equal(resolveScaffoldsDir(REPO_SCAFFOLDS_DIR), REPO_SCAFFOLDS_DIR, '显式脚手架目录优先');
    delete process.env['BPQ_SCAFFOLDS_DIR'];
    assert.equal(resolveScaffoldsDir(), REPO_SCAFFOLDS_DIR, '默认应解析到仓库根 scaffolds/');
    const repo = discoverScaffolds(REPO_SCAFFOLDS_DIR);
    assert.equal(repo.issues.length, 0, `脚手架模板应全部有效：${JSON.stringify(repo.issues)}`);
    assert.equal(repo.scaffolds.length, 15, '仓库脚手架库应为 15 个模板');
    const categories = new Set(repo.scaffolds.map(s => s.meta.category));
    assert.ok(categories.size >= 4, `模板分类应覆盖 >= 4 类（当前 ${[...categories].join(', ')}）`);
    assert.equal(new Set(repo.scaffolds.map(s => s.meta.id)).size, repo.scaffolds.length);

    // 4) 逐个复制到临时目录运行 node --test
    const results: string[] = [];
    for (const scaffold of repo.scaffolds) {
      const copyDir = join(work, 'run', scaffold.meta.id);
      cpSync(scaffold.dir, copyDir, {recursive: true});
      const pkgPath = join(copyDir, 'package.json');
      if (existsSync(pkgPath)) {
        assert.ok(existsSync(join(copyDir, scaffold.meta.entry)) || scaffold.meta.entry === 'index.mjs' || scaffold.meta.entry.endsWith('.md'), `${scaffold.meta.id}: 入口应存在`);
      }
      const res = spawnSync(process.execPath, ['--test'], {
        cwd: copyDir,
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      });
      assert.equal(res.status, 0, `${scaffold.meta.id}: 模板自带测试应通过\n${res.stdout ?? ''}\n${res.stderr ?? ''}`);
      const passMatch = /pass (\d+)/.exec(res.stdout ?? '');
      assert.ok(passMatch && Number(passMatch[1]) >= 1, `${scaffold.meta.id}: 应至少 1 个用例通过`);
      results.push(`${scaffold.meta.id}:${passMatch[1]}`);
    }

    console.log(
      `[PASS] scaffolds: 元数据校验（7 类非法拒绝）· 目录发现（1 有效 / 4 问题）· 仓库脚手架 ${repo.scaffolds.length} 个模板 / ${categories.size} 个分类 · 逐个复制到临时目录运行 node --test 全部通过（${results.join(' · ')}）`,
    );
  } finally {
    if (previousEnv === undefined) delete process.env['BPQ_SCAFFOLDS_DIR'];
    else process.env['BPQ_SCAFFOLDS_DIR'] = previousEnv;
    rmSync(work, {recursive: true, force: true});
  }
}

main();
