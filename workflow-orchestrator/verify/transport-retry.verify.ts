/**
 * 传输层重试加固回归（2026-12-27）：
 * - 429 等暂时性 HTTP 状态按指数退避重试，直到成功；
 * - undici 的 `TypeError: fetch failed`（cause 链里是 socket / other side closed）
 *   属于瞬时网络抖动，必须重试而不是直接打挂长工具回合节点；
 * - 认证/余额类 4xx 不重试。
 * 只用本机回环夹具，不访问外网、不消耗模型额度。
 */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {postJsonWithOptionalProxy} from '../src/adapters/native-api.ts';

async function run(): Promise<void> {
  const hits: number[] = [];
  let mode: 'rate-limit' | 'drop-socket' | 'unauthorized' = 'rate-limit';
  let seen = 0;

  const server = createServer((req, res) => {
    hits.push(Date.now());
    seen += 1;
    if (mode === 'drop-socket') {
      // 直接销毁连接：undici 抛出 `TypeError: fetch failed`，cause 为 socket 关闭。
      req.socket.destroy();
      return;
    }
    if (mode === 'unauthorized' || (mode === 'rate-limit' && seen <= 2)) {
      res.writeHead(mode === 'unauthorized' ? 401 : 429, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: mode === 'unauthorized' ? 'unauthorized' : 'rate limited'}));
      return;
    }
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({ok: true}));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/v1/chat/completions`;

  try {
    // 1) 429 两次后成功：共 3 次请求，退避间隔递增。
    mode = 'rate-limit';
    seen = 0;
    hits.length = 0;
    let response = await postJsonWithOptionalProxy(url, {}, {ping: 1}, undefined, 4);
    assert.equal(response.status, 200);
    assert.equal(hits.length, 3, `429 应重试到成功，实际请求 ${hits.length} 次`);
    assert.ok(hits[2]! - hits[0]! >= 2500, '429 重试应带指数退避（1s + 2s）');

    // 2) 对端销毁连接（fetch failed + cause）同样重试，直到成功。
    mode = 'drop-socket';
    seen = 0;
    hits.length = 0;
    let dropped = 0;
    const dropServer = createServer((req, res) => {
      hits.push(Date.now());
      dropped += 1;
      if (dropped <= 2) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({ok: true}));
    });
    await new Promise<void>(resolve => dropServer.listen(0, '127.0.0.1', resolve));
    const dropAddr = dropServer.address();
    assert.ok(dropAddr && typeof dropAddr !== 'string');
    try {
      response = await postJsonWithOptionalProxy(
        `http://127.0.0.1:${dropAddr.port}/v1/chat/completions`, {}, {ping: 1}, undefined, 4,
      );
      assert.equal(response.status, 200);
      assert.equal(dropped, 3, 'fetch failed 应重试到成功，实际请求应为 3 次');
    } finally {
      await new Promise<void>(resolve => dropServer.close(() => resolve()));
    }

    // 3) 401 认证错误不重试。
    mode = 'unauthorized';
    seen = 0;
    hits.length = 0;
    response = await postJsonWithOptionalProxy(url, {}, {ping: 1}, undefined, 4);
    assert.equal(response.status, 401);
    assert.equal(hits.length, 1, '401 不得重试');

    // 4) 持续 429 时耗尽 4 次尝试并返回最后一次响应。
    mode = 'rate-limit';
    seen = 0;
    hits.length = 0;
    const always429 = createServer((req, res) => {
      hits.push(Date.now());
      res.writeHead(429, {'Content-Type': 'application/json'});
      res.end('{}');
    });
    await new Promise<void>(resolve => always429.listen(0, '127.0.0.1', resolve));
    const addr = always429.address();
    assert.ok(addr && typeof addr !== 'string');
    try {
      response = await postJsonWithOptionalProxy(
        `http://127.0.0.1:${addr.port}/v1/chat/completions`, {}, {ping: 1}, undefined, 4,
      );
      assert.equal(response.status, 429);
      assert.equal(hits.length, 4, '持续 429 应耗尽 4 次尝试');
    } finally {
      await new Promise<void>(resolve => always429.close(() => resolve()));
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  console.log('[PASS] transport-retry: 429 指数退避、fetch failed cause 重试、401 不重试、持续 429 耗尽尝试');
}

void run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
