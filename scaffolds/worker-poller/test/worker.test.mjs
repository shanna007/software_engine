import test from 'node:test';
import assert from 'node:assert/strict';
import {createQueue, runOnce} from '../src/worker.mjs';

test('成功与重试统计', async () => {
  const queue = createQueue();
  queue.push({id: 1});
  queue.push({id: 2, maxAttempts: 2});
  let fails = 0;
  const stats = await runOnce(queue, async job => {
    if (job.id === 2 && fails === 0) { fails += 1; throw new Error('transient'); }
  });
  assert.equal(stats.processed, 2);
  assert.equal(stats.retried, 1);
  assert.equal(stats.failed, 0);
  const failing = createQueue();
  failing.push({id: 3, maxAttempts: 1});
  const stats2 = await runOnce(failing, async () => { throw new Error('permanent'); });
  assert.equal(stats2.processed, 0);
  assert.equal(stats2.failed, 1);
});
