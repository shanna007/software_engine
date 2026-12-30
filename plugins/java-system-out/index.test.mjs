/**
 * Java 标准输出调试检查 契约自测（空目录运行 + 清单字段 + finding 结构）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {run} from './index.mjs';

const MANIFEST = JSON.parse(readFileSync(new URL('./plugin.json', import.meta.url), 'utf8'));

test('java-system-out 清单字段完整且与目录一致', () => {
  assert.equal(MANIFEST.id, 'java-system-out');
  assert.match(MANIFEST.version, /^\d+\.\d+\.\d+$/);
  assert.ok(['verification', 'quality', 'documentation', 'workflow', 'integration'].includes(MANIFEST.category));
  assert.ok(Array.isArray(MANIFEST.rules) && MANIFEST.rules.length > 0);
  assert.equal(MANIFEST.entry, 'index.mjs');
  assert.equal(typeof MANIFEST.description, 'string');
  assert.ok(MANIFEST.description.length >= 4);
});

test('java-system-out run(ctx) 在空目录返回合法 finding 数组', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-java-system-out-'));
  try {
    const out = run({rootDir: dir, now: '2026-12-28T00:00:00.000Z'});
    assert.ok(Array.isArray(out));
    for (const finding of out) {
      assert.equal(typeof finding.rule, 'string');
      assert.ok(['blocker', 'major', 'minor', 'info'].includes(finding.severity));
      assert.equal(typeof finding.message, 'string');
      assert.ok(finding.message.length > 0);
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
