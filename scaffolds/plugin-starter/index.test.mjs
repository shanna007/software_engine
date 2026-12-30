import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {run} from './index.mjs';

test('缺少 README 时提示，存在时通过', () => {
  const dir = mkdtempSync(join(tmpdir(), 'starter-guard-'));
  try {
    assert.equal(run({rootDir: dir}).length, 1);
    writeFileSync(join(dir, 'README.md'), '# ok\n');
    assert.equal(run({rootDir: dir}).length, 0);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
