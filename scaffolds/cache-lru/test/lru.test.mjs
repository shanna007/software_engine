import test from 'node:test';
import assert from 'node:assert/strict';
import {createLru} from '../src/lru.mjs';

test('容量淘汰与访问提升', () => {
  const lru = createLru(2);
  lru.set('a', 1);
  lru.set('b', 2);
  assert.equal(lru.get('a'), 1);
  lru.set('c', 3);
  assert.equal(lru.has('b'), false);
  assert.deepEqual(lru.keys(), ['a', 'c']);
});
