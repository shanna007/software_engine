/**
 * 插件契约自测回归（离线）：
 *   - 仓库根 plugins/ 共 89 个插件包，每个都包含 plugin.json / index.mjs / index.test.mjs；
 *   - 清单通过 validateExtensionManifest（id 与目录一致、分类合法、rules 非空）；
 *   - 一次性运行全部 index.test.mjs（node --test），每个插件 2 个用例（清单字段 + 空目录运行契约），共 178 个用例全部通过。
 */
import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {validateExtensionManifest} from '../src/engines/extension-registry.ts';

const REPO_PLUGINS_DIR = resolve(import.meta.dirname, '..', '..', 'plugins');

function main(): void {
  assert.ok(existsSync(REPO_PLUGINS_DIR) && statSync(REPO_PLUGINS_DIR).isDirectory(), 'plugins 目录应存在');
  const dirs = readdirSync(REPO_PLUGINS_DIR, {withFileTypes: true})
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && !entry.name.startsWith('_'))
    .map(entry => entry.name)
    .sort();
  assert.equal(dirs.length, 89, `插件目录应为 89 个（当前 ${dirs.length}）`);

  const testFiles: string[] = [];
  const categories: Record<string, number> = {};
  for (const id of dirs) {
    const dir = join(REPO_PLUGINS_DIR, id);
    const manifestPath = join(dir, 'plugin.json');
    const testPath = join(dir, 'index.test.mjs');
    assert.ok(existsSync(manifestPath), `${id}: 缺少 plugin.json`);
    assert.ok(existsSync(join(dir, 'index.mjs')), `${id}: 缺少 index.mjs`);
    assert.ok(existsSync(testPath), `${id}: 缺少 index.test.mjs`);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (error) {
      assert.fail(`${id}: plugin.json 不是合法 JSON（${error instanceof Error ? error.message : String(error)}）`);
    }
    const validated = validateExtensionManifest(raw, id);
    assert.equal(validated.ok, true, `${id}: 清单校验失败 ${validated.ok ? '' : validated.error}`);
    const cat = validated.ok ? validated.manifest.category : 'unknown';
    categories[cat] = (categories[cat] ?? 0) + 1;
    testFiles.push(testPath);
  }
  assert.deepEqual(categories, {verification: 31, quality: 35, documentation: 8, workflow: 14, integration: 1});

  const res = spawnSync(process.execPath, ['--test', ...testFiles], {
    cwd: REPO_PLUGINS_DIR,
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(res.status, 0, `插件契约自测应全部通过：\n${(res.stdout ?? '').slice(-2000)}\n${res.stderr ?? ''}`);
  const passMatch = /pass (\d+)/.exec(res.stdout ?? '');
  const failMatch = /fail (\d+)/.exec(res.stdout ?? '');
  assert.ok(passMatch, '应能在输出中找到 pass 统计');
  assert.equal(Number(passMatch[1]), dirs.length * 2, `用例数应为 2 × ${dirs.length}`);
  assert.ok(failMatch && Number(failMatch[1]) === 0, '不应有失败用例');

  console.log(
    `[PASS] plugins-contract: ${dirs.length} 个插件包（各含 plugin.json / index.mjs / index.test.mjs）· 清单全部通过 validateExtensionManifest · 一次性运行 ${testFiles.length} 个测试文件 / ${passMatch[1]} 个用例全部通过 · 分类 ${Object.entries(categories).map(([k, v]) => `${k} ${v}`).join(' · ')}`,
  );
}

main();
