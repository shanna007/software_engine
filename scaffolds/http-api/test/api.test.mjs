import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHandler} from '../src/server.mjs';

async function withServer(fn) {
  const server = createServer(createHandler());
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const {port} = server.address();
  try { await fn('http://127.0.0.1:' + port); } finally { await new Promise(r => server.close(r)); }
}

test('health 与 items 增查', async () => {
  await withServer(async base => {
    const health = await fetch(base + '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), {ok: true});
    const created = await fetch(base + '/items', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({name: '笔'})});
    assert.equal(created.status, 201);
    const list = await fetch(base + '/items').then(r => r.json());
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].name, '笔');
  });
});
