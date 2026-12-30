import test from 'node:test';
import assert from 'node:assert/strict';
import {clamp, slugify, sum} from '../src/index.mjs';

test('slugify 规范化', () => {
  assert.equal(slugify('  Hello World  '), 'hello-world');
});
test('clamp 边界', () => {
  assert.equal(clamp(12, 0, 10), 10);
  assert.equal(clamp(-1, 0, 10), 0);
});
test('sum 求和', () => {
  assert.equal(sum([1, 2, 3]), 6);
});
