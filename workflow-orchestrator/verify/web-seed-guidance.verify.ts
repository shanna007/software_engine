/**
 * 空库种子商品提示回归（2026-12-27）：
 * 独立浏览器门禁用全新临时 DB_PATH 启动服务、不预置任何数据；规格与 Web 生成提示必须
 * 明确要求「空库首次启动幂等预置已发布种子商品并写入 SQLite」，否则生成的实现会在
 * 空库上显示不了可加购商品（实测：/products 搜索前没有可加购商品）。
 * 只用本机回环夹具，不访问外网、不消耗模型额度。
 */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BUILTIN_COMPLEX_SPEC_PRESETS} from '../src/core/complex-presets.ts';
import {runNativeApiCapability} from '../src/adapters/native-api.ts';
import {createOrchestratorRuntime} from '../src/server/runtime.ts';
import type {CapabilityInvocationRequest} from '../src/adapters/contracts.ts';

async function run(): Promise<void> {
  // 1) 校园案例规格预设必须声明空库种子商品约束。
  const campus = BUILTIN_COMPLEX_SPEC_PRESETS.find(p => p.id === 'complex-campus-marketplace');
  assert.ok(campus, '必须存在校园案例预设');
  assert.match(campus.markdown, /空库种子商品/u, '规格必须包含空库种子商品约束');
  assert.match(campus.markdown, /全新临时 \\?`?DB_PATH/u, '规格必须说明浏览器门禁用全新临时 DB_PATH');
  assert.match(campus.markdown, /幂等预置 3–5 件已发布/u, '规格必须说明空库幂等预置已发布商品');
  console.log('[PASS] web-seed-guidance: 校园规格声明空库种子商品约束');

  // 2) Web 生成提示（native-api webScope && browserUiSpec 分支）必须把该约束带给模型。
  const requests: Array<{messages: Array<{role: string; content: string}>}> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      choices: [{message: {role: 'assistant', content: '已完成 Web 前端与种子商品。'}}],
      usage: {prompt_tokens: 2, completion_tokens: 3},
    }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const root = mkdtempSync(join(tmpdir(), 'orch-seed-guidance-'));
  const runtime = await createOrchestratorRuntime({dataDir: join(root, 'data'), seedSample: false, port: 0});
  try {
    const capability = runtime.store.listCapabilities().find(c => c.id === 'native-api')!;
    const cwd = join(root, 'workspace');
    mkdirSync(cwd, {recursive: true});
    const req: CapabilityInvocationRequest = {
      sessionId: 'fixture', runId: 'fixture', nodeId: 'fixture', nodeCode: 'P2.T12',
      role: 'worker', capability, model: 'deepseek-flash', permissionTier: 'supervised',
      cwd, systemPrompt: '执行任务',
      userPrompt: '实现浏览器前端页面。入口 src/web/server.mjs，提供 /products 与 keyword 可提交搜索表单并支持加购。',
      fileScope: ['src/web/**'], readOnly: false,
    };
    const lookup = () => ({
      providerId: 'deepseek', protocol: 'openai-compatible' as const,
      baseUrl: `http://127.0.0.1:${address.port}`, apiKey: 'fixture-key',
    });
    const result = await runNativeApiCapability(req, runtime.worktrees, lookup);
    assert.equal(result.outcome, 'completed');
    assert.ok(requests.length >= 1, '必须发出至少一次模型请求');
    const firstPrompt = JSON.stringify(requests[0]!.messages);
    assert.match(firstPrompt, /空库种子商品/u, 'Web 生成提示必须包含空库种子商品要求');
    assert.match(firstPrompt, /SELECT COUNT\(\*\) FROM products/u, '提示应给出幂等判空口径');
    assert.match(firstPrompt, /status='published'|status=\\?'published\\?'/u, '提示必须要求种子商品为已发布状态');
    assert.match(firstPrompt, /不得只在内存里返回硬编码数组/u, '提示必须禁止仅内存硬编码样例');
    console.log('[PASS] web-seed-guidance: Web 节点提示词包含空库种子商品要求');
  } finally {
    await runtime.stop();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, {recursive: true, force: true});
  }
}

void run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
