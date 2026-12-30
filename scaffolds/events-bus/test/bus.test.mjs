import test from 'node:test';
import assert from 'node:assert/strict';
import {createBus} from '../src/bus.mjs';

test('订阅、发布与一次性监听', () => {
  const bus = createBus();
  const seen = [];
  const dispose = bus.on('tick', n => seen.push(n));
  bus.once('tick', n => seen.push('once:' + n));
  assert.equal(bus.emit('tick', 1), 2);
  dispose();
  bus.emit('tick', 2);
  assert.deepEqual(seen, [1, 'once:1']);
});
