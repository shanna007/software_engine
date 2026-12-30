/** 零依赖 JSON HTTP API（/health 与 /items）。 */
import {createServer} from 'node:http';
export function createHandler() {
  const items = [];
  return (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (status, body) => { res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'}); res.end(JSON.stringify(body)); };
    if (req.method === 'GET' && url.pathname === '/health') return json(200, {ok: true});
    if (req.method === 'GET' && url.pathname === '/items') return json(200, {items});
    if (req.method === 'POST' && url.pathname === '/items') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          if (!body.name) return json(400, {error: 'name is required'});
          const item = {id: items.length + 1, name: String(body.name)};
          items.push(item);
          json(201, {item});
        } catch { json(400, {error: 'invalid json'}); }
      });
      return undefined;
    }
    return json(404, {error: 'not found'});
  };
}
if (process.argv[1] && process.argv[1].endsWith('server.mjs')) {
  const port = Number(process.env.PORT ?? 3000);
  createServer(createHandler()).listen(port, '127.0.0.1', () => console.log('listening on http://127.0.0.1:' + port));
}
