/**
 * 项目结构静态预检回归：
 *   - 本地导入可解析（含扩展名/index）→ 通过；指向不存在文件 → import_missing（带 importer 路径，可派单）；
 *   - 外部包未在 package.json 声明 → dependency_missing；声明后通过；node: 内置模块不误报；
 *   - package.json 非法 JSON → manifest_invalid；
 *   - 静态 HTML：module 入口脚本/样式表缺失 → html_entry_missing / html_style_missing；
 *   - 空工作区 / 纯文档工作区返回空数组（不误伤最小夹具）。
 * 只用临时目录夹具，不访问外网。
 */
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  formatProjectIntegrityDiagnostics,
  inspectProjectStructure,
} from '../src/engines/project-integrity.ts';

function write(root: string, rel: string, content: string): void {
  const file = join(root, rel);
  mkdirSync(join(file, '..'), {recursive: true});
  writeFileSync(file, content, 'utf8');
}

async function run(): Promise<void> {
  const base = mkdtempSync(join(tmpdir(), 'project-integrity-'));
  try {
    // 1) 干净工作区：相对导入存在、只 import node: 内置模块 → 无诊断
    const clean = join(base, 'clean');
    mkdirSync(clean, {recursive: true});
    write(clean, 'package.json', JSON.stringify({name: 'clean', type: 'module', scripts: {start: 'node src/main.mjs'}}));
    write(clean, 'src/main.mjs', "import {helper} from './lib/helper.mjs';\nimport {readFileSync} from 'node:fs';\nimport path from 'path';\nconsole.log(helper, readFileSync, path);\n");
    write(clean, 'src/lib/helper.mjs', 'export const helper = () => 1;\n');
    write(clean, 'src/lib/index.mjs', 'export const dir = true;\n');
    assert.deepEqual(inspectProjectStructure(clean), [], '干净工作区不应有诊断');

    // 2) 本地导入缺失（带 importer 路径，供缺陷台账按 fileScope 派单）
    const brokenImport = join(base, 'broken-import');
    mkdirSync(brokenImport, {recursive: true});
    write(brokenImport, 'package.json', JSON.stringify({name: 'x', type: 'module'}));
    write(brokenImport, 'src/web/pages.mjs', "import {x} from '../search/related.mjs';\nexport const y = x;\n");
    const importGaps = inspectProjectStructure(brokenImport);
    assert.equal(importGaps.length, 1, JSON.stringify(importGaps));
    assert.equal(importGaps[0]!.category, 'import_missing');
    assert.equal(importGaps[0]!.path, 'src/web/pages.mjs');
    assert.match(importGaps[0]!.message, /^✖ 项目结构预检：src\/web\/pages\.mjs 的本地导入 "\.\.\/search\/related\.mjs" 无法解析/u);
    assert.match(formatProjectIntegrityDiagnostics(importGaps)[0]!, /✖/u);

    // 3) 外部包未声明 → dependency_missing；声明后通过
    const deps = join(base, 'deps');
    mkdirSync(deps, {recursive: true});
    write(deps, 'package.json', JSON.stringify({name: 'x', type: 'module'}));
    write(deps, 'src/a.mjs', "import express from 'express';\nimport {z} from 'zod';\nexport {express, z};\n");
    const depGaps = inspectProjectStructure(deps);
    assert.deepEqual(depGaps.map(d => [d.category, d.path, d.relatedPath]).sort(), [
      ['dependency_missing', 'src/a.mjs', 'express'],
      ['dependency_missing', 'src/a.mjs', 'zod'],
    ]);
    assert.match(depGaps[0]!.message, /未声明该依赖/u);
    write(deps, 'package.json', JSON.stringify({name: 'x', type: 'module', dependencies: {express: '^5.0.0'}, devDependencies: {zod: '^3.0.0'}}));
    assert.deepEqual(inspectProjectStructure(deps), [], '补齐依赖声明后不应再报 dependency_missing');

    // 4) package.json 非法 JSON
    const invalid = join(base, 'invalid');
    mkdirSync(invalid, {recursive: true});
    write(invalid, 'package.json', '{ name: bad json');
    const invalidGaps = inspectProjectStructure(invalid);
    assert.equal(invalidGaps.length, 1);
    assert.equal(invalidGaps[0]!.category, 'manifest_invalid');
    assert.match(invalidGaps[0]!.message, /package\.json 不是有效 JSON/u);

    // 5) 静态 HTML：入口脚本与样式表缺失
    const html = join(base, 'html');
    mkdirSync(html, {recursive: true});
    write(html, 'index.html', '<!doctype html><html><head><link rel="stylesheet" href="/styles/app.css"></head><body><div id="app"></div><script type="module" src="/src/main.js"></script></body></html>');
    const htmlGaps = inspectProjectStructure(html);
    assert.deepEqual(htmlGaps.map(d => d.category).sort(), ['html_entry_missing', 'html_style_missing']);
    assert.ok(htmlGaps.every(d => d.path === 'index.html'));
    write(html, 'styles/app.css', 'body{margin:0}\n');
    write(html, 'src/main.js', 'console.log("ok");\n');
    assert.deepEqual(inspectProjectStructure(html), [], '补齐静态资源后不应再报 HTML 诊断');

    // 6) 空工作区 / 无 src 的纯文档工作区 → 空数组
    const empty = join(base, 'empty');
    mkdirSync(empty, {recursive: true});
    assert.deepEqual(inspectProjectStructure(empty), []);
    write(empty, 'README.md', '# docs only\n');
    assert.deepEqual(inspectProjectStructure(empty), []);

    // 7) 注释中的使用示例（`import ... from './src/x/index.mjs'`）不得被当作真实导入
    const commented = join(base, 'commented');
    mkdirSync(join(commented, 'src', 'data'), {recursive: true});
    write(commented, 'package.json', JSON.stringify({name: 'commented', type: 'module'}));
    write(
      commented,
      'src/data/index.mjs',
      [
        '/**',
        " * Usage: import { openStore } from './src/data/index.mjs';",
        " * 示例：require('./src/not-there.mjs')",
        ' */',
        '// 单行示例 import x from "./src/also-missing.mjs"',
        "export {openConnection} from './connection.mjs';",
        "export const url = 'https://example.test/path';",
        '',
      ].join('\n'),
    );
    write(commented, 'src/data/connection.mjs', 'export function openConnection(){return null;}\n');
    assert.deepEqual(
      inspectProjectStructure(commented),
      [],
      '注释中的导入示例不应触发 import_missing',
    );
    // 真实导入仍必须被拦截
    write(
      commented,
      'src/data/index.mjs',
      "export {openConnection} from './missing-real.mjs';\n",
    );
    const realGaps = inspectProjectStructure(commented);
    assert.equal(realGaps.length, 1);
    assert.equal(realGaps[0]!.category, 'import_missing');
    assert.match(realGaps[0]!.message, /missing-real\.mjs/u);

    console.log('[PASS] project-integrity: 本地导入/依赖声明/package.json/静态 HTML 预检与零误报夹具全部通过');
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
}

void run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
