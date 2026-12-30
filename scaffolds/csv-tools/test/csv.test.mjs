import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCsv, toCsv} from '../src/csv.mjs';

test('解析引号与转义', () => {
  assert.deepEqual(parseCsv('a,b\n1,"x,y"\n'), [['a', 'b'], ['1', 'x,y']]);
  assert.deepEqual(parseCsv('a\n"he said ""hi"""\n'), [['a'], ['he said "hi"']]);
});
test('序列化必要时加引号', () => {
  assert.equal(toCsv([['a', 'b'], ['1', 'x,y']]), 'a,b\n1,"x,y"\n');
});
