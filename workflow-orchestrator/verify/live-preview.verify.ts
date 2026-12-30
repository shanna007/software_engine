/**
 * 产物真实浏览器预览回归：
 * 服务端渲染的项目不能只打包 src/index.ts；snapshot 预览器应识别标准
 * src/web/server.mjs 启动入口，按需启动真实服务并返回可访问 URL。
 */

import assert from 'node:assert/strict';
import {get as httpGet} from 'node:http';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ProductManager} from '../src/engines/product-manager.ts';

const SERVER_SOURCE = `
import http from 'node:http';
const port = Number(process.env.PORT);
http.createServer((request, response) => {
  response.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
  response.end('<!doctype html><html><body>真实浏览器应用</body></html>');
}).listen(port, '127.0.0.1');
`;

function makeProduct(
  root: string,
  workflowId: string,
  runId: string,
  previewPath: string,
): string {
  const runDir = join(root, 'products', workflowId, runId);
  const filesDir = join(runDir, 'files');
  mkdirSync(join(filesDir, 'src', 'web'), {recursive: true});
  writeFileSync(
    join(filesDir, 'package.json'),
    JSON.stringify({
      name: 'live-preview-fixture',
      type: 'module',
      scripts: {start: 'node src/web/server.mjs'},
    }),
  );
  writeFileSync(join(filesDir, 'src', 'web', 'server.mjs'), SERVER_SOURCE);
  writeFileSync(
    join(runDir, 'product-manifest.json'),
    JSON.stringify({
      workflowId,
      workflowCode: 'WF-LIVE',
      workflowTitle: '实机预览回归',
      runId,
      versionNumber: 1,
      tasks: [],
      acResults: [],
      readmePath: null,
      startCommand: 'npm start',
      previewPath,
      generatedAt: new Date().toISOString(),
      fileCount: 2,
      totalBytes: 0,
    }),
  );
  return filesDir;
}

function fetchHtml(url: string): Promise<string> {
  return new Promise((resolveFetch, rejectFetch) => {
    const request = httpGet(url, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => (body += chunk));
      response.on('end', () => resolveFetch(body));
    });
    request.on('error', rejectFetch);
  });
}

const dataDir = mkdtempSync(join(tmpdir(), 'live-preview-verify-'));
const manager = new ProductManager(dataDir);
try {
  makeProduct(dataDir, 'wf-live', 'run-live', '_preview/index.html');
  makeProduct(dataDir, 'wf-static', 'run-static', 'index.html');

  const liveUrl = await manager.ensureLivePreview('run-live');
  assert.ok(liveUrl, '服务端渲染产物必须能启动真实预览服务');
  assert.match(liveUrl, /^http:\/\/127\.0\.0\.1:\d+\/$/u);
  assert.match(
    await fetchHtml(liveUrl),
    /真实浏览器应用/,
    '真实预览服务必须响应可视页面',
  );
  assert.equal(
    await manager.ensureLivePreview('run-live'),
    liveUrl,
    '重复打开应复用同一预览服务',
  );
  assert.equal(
    await manager.ensureLivePreview('run-static'),
    null,
    '已有真实静态入口的产品应保留静态预览',
  );
  console.log(
    `[PASS] live-preview: 服务端渲染产物可按需启动真实浏览器预览 (${liveUrl})`,
  );
} finally {
  manager.stopLivePreviews();
  await new Promise<void>(resolveWait => setTimeout(resolveWait, 300));
  rmSync(dataDir, {recursive: true, force: true});
}
