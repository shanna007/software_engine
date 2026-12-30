import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {nextLabel} from '../src/app.mjs';

test('首页包含基本语义标签', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /<title>/);
  assert.match(html, /lang="zh-CN"/);
});
test('计数文案', () => {
  assert.equal(nextLabel(0), '点击计数：0');
  assert.equal(nextLabel(3), '点击计数：3');
});
