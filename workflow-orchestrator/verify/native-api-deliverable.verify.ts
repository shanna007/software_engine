import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, existsSync, symlinkSync, mkdirSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {CapabilityInvocationRequest} from '../src/adapters/contracts.ts';
import {
  NATIVE_API_MAX_TURNS,
  runNativeApiCapability,
} from '../src/adapters/native-api.ts';
import {createOrchestratorRuntime} from '../src/server/runtime.ts';
import type {BootstrapSnapshot, RunDetailSnapshot, WorkflowDetailSnapshot} from '../src/shared/api.ts';

type Message = Record<string, unknown>;
type Request = {messages: Message[]; tool_choice?: unknown; tools?: unknown};

async function run(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'orch-deliverable-'));
  const requests: Request[] = [];
  let respond: (body: Request) => Message = () => ({content: '模型实际交付文本'});
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Request;
    requests.push(body);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      choices: [{message: {role: 'assistant', ...respond(body)}}],
      usage: {prompt_tokens: 2, completion_tokens: 3},
    }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const runtime = await createOrchestratorRuntime({
    dataDir: join(root, 'data'), seedSample: true, port: 0,
  });
  try {
    const capability = runtime.store.listCapabilities().find(c => c.id === 'native-api')!;
    const chunks: string[] = [];
    const req: CapabilityInvocationRequest = {
      sessionId: 'fixture', runId: 'fixture', nodeId: 'fixture', nodeCode: 'P2.TEST',
      role: 'worker', capability, model: 'deepseek-flash', permissionTier: 'supervised',
      cwd: join(root, 'workspace'), systemPrompt: '执行任务', userPrompt: '生成交付文件',
      fileScope: ['docs/**'], readOnly: false,
      onChunk: (_role, content) => { chunks.push(content); },
    };
    mkdirSync(req.cwd, {recursive: true});
    const lookup = () => ({
      providerId: 'deepseek', protocol: 'openai-compatible' as const,
      baseUrl, apiKey: 'fixture-key',
    });
    const invoke = (overrides: Partial<CapabilityInvocationRequest> = {}) =>
      runNativeApiCapability({...req, ...overrides}, runtime.worktrees, lookup);
    const target = 'docs/p2.test.deliverable.md';

    // 三轮纯文本后保留原文，且明确记录适配器行为。
    let result = await invoke();
    assert.equal(result.outcome, 'completed');
    assert.deepEqual(result.modifiedFiles, [target]);
    assert.equal(readFileSync(join(req.cwd, target), 'utf8'), '模型实际交付文本');
    assert.equal(requests.length, 3);
    assert.deepEqual(requests[0]!.tool_choice, {type: 'function', function: {name: 'write_file'}});
    assert.equal(requests[1]!.tool_choice, undefined);
    assert.match(JSON.stringify(requests[1]!.messages), /请立即调用 write_file/);
    assert.match(result.finalText, /已由适配器确定性落盘保底/);
    assert.ok(chunks.some(text => text.includes('已由适配器确定性落盘保底')));

    const tool = (args: string): Message => ({
      tool_calls: [{id: `call-${requests.length}`, type: 'function',
        function: {name: 'write_file', arguments: args}}],
    });
    const toolNamed = (name: string, args: unknown): Message => ({
      tool_calls: [{id: `call-${requests.length}`, type: 'function',
        function: {name, arguments: JSON.stringify(args)}}],
    });

    // 节点本地证据：只写了无关测试文件时，宿主必须退回补齐 AC 声明的测试文件。
    requests.length = 0;
    respond = () => requests.length === 1
      ? tool(JSON.stringify({
          path: 'test/partial.test.mjs',
          content: "import {test} from 'node:test';\ntest('partial', () => {});\n",
        }))
      : requests.length === 2
        ? {content: '测试初稿完成'}
        : requests.length === 3
          ? tool(JSON.stringify({
              path: 'test/expected.test.mjs',
              content: "import {test} from 'node:test';\ntest('expected', () => {});\n",
            }))
          : {content: '验收测试补齐完成'};
    result = await invoke({
      nodeCode: 'P2.T15',
      fileScope: ['test/**'],
      userPrompt: '必须为验收标准 AC-01 写入 test/expected.test.mjs。',
      evidenceRequirements: [
        {kind: 'tests', required: true, description: 'AC 测试文件必须真实落盘'},
      ],
    });
    assert.equal(result.outcome, 'completed');
    assert.equal(requests.length, 4);
    assert.match(
      JSON.stringify(requests[2]!.messages),
      /尚未产出必需的本地验收证据.*test\/expected\.test\.mjs/s,
      '缺少 AC 测试文件时必须退回模型补齐',
    );
    assert.equal(
      existsSync(join(req.cwd, 'test/expected.test.mjs')),
      true,
      '被证据检查退回后，模型写入的测试文件必须落盘',
    );
    assert.match(result.finalText, /验收测试补齐完成/u);

    requests.length = 0;
    respond = () => requests.length === 1
      ? {reasoning_content: '需要先规划', content: null}
      : requests.length === 2
        ? tool('{"path":')
        : requests.length === 3
          ? tool(JSON.stringify({path: '../../escape.md', content: '不可写入'}))
          : requests.length === 4
            ? tool(JSON.stringify({path: target, content: '纠正后真正调用工具'}))
            : {content: '已完成'};
    result = await invoke();
    assert.equal(result.outcome, 'completed');
    assert.equal(requests.length, 5);
    assert.match(JSON.stringify(requests[1]!.messages), /请立即调用 write_file/);
    assert.match(JSON.stringify(requests[2]!.messages), /最简单的合法调用示例/);
    assert.match(JSON.stringify(requests[3]!.messages), /请用该相对路径重新调用 write_file/);
    assert.equal(readFileSync(join(req.cwd, target), 'utf8'), '纠正后真正调用工具');
    assert.doesNotMatch(result.finalText, /确定性落盘保底/);
    assert.equal(existsSync(join(root, 'escape.md')), false);

    requests.length = 0;
    respond = () => requests.length === 1
      ? tool(JSON.stringify({path: 'src/checkme.mjs', content: 'export const check = 1;\n'}))
      : requests.length === 2
        ? toolNamed('run_node', {mode: 'check', paths: ['src/checkme.mjs']})
        : {content: '自检完成'};
    result = await invoke({fileScope: ['src/**']});
    assert.equal(result.outcome, 'completed');
    assert.equal(requests.length, 3);
    assert.match(JSON.stringify(requests[2]!.messages), /自检 mode=check.*退出码 0/s);

    requests.length = 0;
    respond = () => requests.length === 1
      ? tool(JSON.stringify({
          path: 'test/sample.test.mjs',
          content: "import {test} from 'node:test';\ntest('sample', () => {});\n",
        }))
      : requests.length === 2
        ? toolNamed('run_node', {mode: 'test', paths: ['test/sample.test.mjs']})
        : {content: '验收自检完成'};
    result = await invoke({fileScope: ['test/**']});
    assert.equal(result.outcome, 'completed');
    assert.equal(requests.length, 3);
    assert.match(JSON.stringify(requests[2]!.messages), /自检 mode=test.*退出码 0/s);

    requests.length = 0;
    respond = () => requests.length === 1
      ? tool(JSON.stringify({path: 'src/web/server.mjs', content: 'export const web = true;\n'}))
      : {content: 'Web 入口完成'};
    result = await invoke({
      nodeCode: 'P2.T12',
      fileScope: ['src/web/**'],
      userPrompt:
        '实现前端页面。必须交付可在浏览器中操作的 Web 页面：`npm start` 必须启动 `src/web/server.mjs`。',
    });
    assert.equal(result.outcome, 'completed');
    assert.deepEqual(result.modifiedFiles, ['src/web/server.mjs']);
    assert.match(JSON.stringify(requests[0]!.messages), /本节点负责浏览器前端与 Web 服务入口/);
    assert.match(JSON.stringify(requests[0]!.messages), /个人中心必须提供浏览器登录表单/);
    assert.match(JSON.stringify(requests[0]!.messages), /已交付真实实现文件与导出/);

    requests.length = 0;
    respond = () => requests.length === 1
      ? tool(JSON.stringify({
          path: 'test/ui-smoke.test.mjs',
          content:
            "import {test} from 'node:test';\nimport {spawn} from 'node:child_process';\ntest('ui', () => { spawn(process.execPath, ['src/web/server.mjs']); });\n",
        }))
      : {content: '浏览器验收完成'};
    result = await invoke({
      nodeCode: 'P2.T15',
      fileScope: ['test/**', 'package.json', 'README.md', 'scripts/**'],
      userPrompt:
        '实现 UI 验收。必须交付可在浏览器中操作的 Web 页面：`npm start` 必须启动 `src/web/server.mjs`；测试 test/ui-smoke.test.mjs 必须验证真实页面。',
    });
    assert.equal(result.outcome, 'completed');
    assert.match(JSON.stringify(requests[0]!.messages), /浏览器验收/);
    assert.match(JSON.stringify(requests[0]!.messages), /必须断言个人中心\/登录页.*登录表单/s);
    assert.match(
      JSON.stringify(requests[0]!.messages),
      /scripts\.start.*node src\/web\/server\.mjs/s,
    );

    // DeepSeek 偶发把工具调用以 DSML 文本返回；不能把它当最终交付直接结束。
    requests.length = 0;
    respond = () => requests.length === 1
      ? {
          content:
            '<｜｜DSML｜｜tool_calls>\n<｜｜DSML｜｜invoke name="write_file">\n' +
            '<｜｜DSML｜｜parameter name="path" string="true">src/from-dsml.mjs</｜｜DSML｜｜parameter>\n' +
            '</｜｜DSML｜｜invoke>\n</｜｜DSML｜｜tool_calls>',
        }
      : requests.length === 2
        ? tool(JSON.stringify({path: 'src/from-dsml.mjs', content: 'export const retried = true;\n'}))
        : {content: 'DSML 修正后完成'};
    result = await invoke({fileScope: ['src/**']});
    assert.equal(result.outcome, 'completed');
    assert.equal(requests.length, 3);
    assert.match(JSON.stringify(requests[1]!.messages), /DSML\/XML 文本/);
    assert.equal(
      readFileSync(join(req.cwd, 'src/from-dsml.mjs'), 'utf8'),
      'export const retried = true;\n',
    );
    assert.match(result.finalText, /DSML 修正后完成/);

    requests.length = 0;
    respond = () => requests.length === 1
      ? tool(JSON.stringify({path: 'src/rework.mjs', content: 'export const fixed = 1;\n'}))
      : {content: '返工完成'};
    result = await invoke({
      fileScope: ['src/**'],
      userPrompt: '本次返工必须逐条修复并核销以下 1 条缺陷：- [BUG-R1-01] 指向 test/order-state.test.mjs：测试失败。',
    });
    assert.equal(result.outcome, 'completed');
    assert.equal(requests.length, 2);
    assert.match(JSON.stringify(requests[0]!.messages), /本轮是返工/);
    assert.match(JSON.stringify(requests[0]!.messages), /缺陷简报中的测试命令必须用 run_node/);

    requests.length = 0;
    respond = () => ({
      ...tool('{"path":'), content: '工具参数截断前的实际交付文本',
    });
    result = await invoke();
    assert.equal(requests.length, NATIVE_API_MAX_TURNS);
    assert.ok(requests[NATIVE_API_MAX_TURNS - 1]!.tools);
    assert.equal(result.outcome, 'completed');
    assert.equal(readFileSync(join(req.cwd, target), 'utf8'), '工具参数截断前的实际交付文本');

    const cancelled = new AbortController();
    requests.length = 0;
    respond = () => ({content: '取消后不得落盘'});
    result = await invoke({
      signal: cancelled.signal, nodeCode: 'CANCELLED',
      onChunk: () => {if (requests.length === 3) cancelled.abort();},
    });
    assert.equal(result.outcome, 'task_failure');
    assert.equal(existsSync(join(req.cwd, 'docs/cancelled.deliverable.md')), false);

    requests.length = 0;
    respond = () => ({reasoning_content: '只有推理，没有交付'});
    result = await invoke();
    assert.equal(requests.length, 3);
    assert.equal(result.outcome, 'task_failure');
    assert.equal(result.errorMessage, '模型未写入任务交付文件，请重试此节点。');
    assert.deepEqual(result.modifiedFiles, []);

    // textOnly/只读仍只请求一轮，不要求工具，也不生成文件。
    respond = () => ({content: '只读文本'});
    for (const overrides of [{readOnly: true}, {textOnly: true}]) {
      requests.length = 0;
      result = await invoke(overrides);
      assert.equal(result.outcome, 'completed');
      assert.equal(requests.length, 1);
      assert.equal(requests[0]!.tool_choice, undefined);
      assert.deepEqual(result.modifiedFiles, []);
    }
    result = await invoke({fileScope: ['src/index.ts']});
    assert.deepEqual(result.modifiedFiles, ['src/index.ts']);
    result = await invoke({fileScope: ['../../outside/**']});
    assert.equal(result.outcome, 'task_failure');
    assert.match(result.errorMessage, /SANDBOX_ESCAPE/);
    mkdirSync(join(req.cwd, 'other'), {recursive: true});
    // Windows 未开启开发者模式/管理员时创建符号链接会 EPERM。该项只验证「符号链接不进入
    // 产物快照」，在无符号链接权限的机器上跳过而不是让整条门禁失败。
    let symlinkReady = true;
    try {
      symlinkSync(join(req.cwd, 'other'), join(req.cwd, 'linked'));
    } catch {
      symlinkReady = false;
    }
    if (symlinkReady) {
      result = await invoke({fileScope: ['linked/**']});
      assert.equal(result.outcome, 'task_failure');
      assert.match(result.errorMessage, /fileScope/);
      assert.equal(existsSync(join(req.cwd, 'other/p2.test.deliverable.md')), false);
    }
    // 规格要求真实实现时，首写提示必须给源码路径；越界写文件必须被宿主拒绝并给出合法建议。
    requests.length = 0;
    respond = () => requests.length === 1
      ? tool(JSON.stringify({path: 'test/other.test.mjs', content: '越界测试'}))
      : requests.length === 2
        ? tool(JSON.stringify({path: 'src/search/search.mjs', content: 'export const search = () => [];\n'}))
        : {content: '已完成搜索实现'};
    result = await invoke({
      nodeCode: 'P2.T3',
      fileScope: ['src/search/**'],
      userPrompt: '实现搜索模块。验收标准：AC-01 FR-01 `node --test test/auth.test.mjs`',
    });
    assert.equal(result.outcome, 'completed');
    assert.match(
      JSON.stringify(requests[0]!.messages),
      /建议先写入：src\/search\/p2-t3-impl\.mjs/,
      '源码切片的默认写入提示必须是 fileScope 内的源码路径',
    );
    assert.ok(
      requests.some(request => JSON.stringify(request.messages).includes('POLICY_DENIED')),
      '越界写 fileScope 外文件必须被宿主拒绝',
    );
    assert.equal(existsSync(join(req.cwd, 'test/other.test.mjs')), false);
    assert.equal(readFileSync(join(req.cwd, 'src/search/search.mjs'), 'utf8'),
      'export const search = () => [];\n');

    // 验收切片的建议路径应指向 AC 声明的测试文件，并提醒逐条覆盖。
    requests.length = 0;
    respond = () => ({content: '测试文件稍后补齐'});
    result = await invoke({
      nodeCode: 'P2.T15',
      fileScope: ['test/**', 'package.json', 'README.md', 'scripts/**'],
      userPrompt: '为每条验收标准编写 node --test 测试。AC-01 `node --test test/auth.test.mjs`；AC-02 `node --test test/catalog.test.mjs`',
    });
    const acceptanceRequest = JSON.stringify(requests[0]!.messages);
    assert.match(acceptanceRequest, /建议先写入：test\/auth\.test\.mjs/);
    assert.match(acceptanceRequest, /每个测试文件逐一写入真实测试/);

    result = await runNativeApiCapability(req, runtime.worktrees, () => null);
    assert.equal(result.outcome, 'completed');
    assert.match(result.finalText, /离线确定性模式/);

    // 与独立调试页相同的 HTTP 链路：示例 → 导入 → 试运行 → 锁版 → 实时执行。
    runtime.store.updateProviderBaseUrl('deepseek', baseUrl);
    runtime.vault.setApiKey('deepseek', 'fixture-key');
    const headers = {Authorization: `Bearer ${runtime.sessionToken}`, 'Content-Type': 'application/json'};
    const api = async <T = unknown>(path: string, body?: unknown): Promise<T> => {
      const response = await fetch(`${runtime.baseUrl}/api${path}`, {
        headers, ...(body === undefined ? {} : {method: 'POST', body: JSON.stringify(body)}),
      });
      assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
      return response.json() as Promise<T>;
    };
    const bootstrap = await api<BootstrapSnapshot>('/bootstrap');
    const preset = bootstrap.designSpecPresets[0]!;
    let mode: 'text' | 'retry' | 'empty' = 'text';
    respond = body => {
      const system = String(body.messages[0]?.content ?? '');
      if (system.includes('只读评估者')) {
        return {content: JSON.stringify({passed: true, score: 0.95, findings: ['夹具评估']})};
      }
      const retried = JSON.stringify(body.messages).includes('自动重试 1/1');
      if (mode === 'empty' || (mode === 'retry' && !retried)) {
        return {reasoning_content: '没有最终文本'};
      }
      return {content: '夹具模型仅输出文本交付，不调用工具。'};
    };
    for (const scenario of ['text', 'retry', 'empty'] as const) {
      mode = scenario;
      requests.length = 0;
      const wf = await api<WorkflowDetailSnapshot>('/workflows/import-requirements', {
        workspaceId: bootstrap.workspaces[0]!.id, title: `交付保底-${scenario}`,
        markdown: preset.markdown, permissionTier: 'supervised',
        verifyCommand: 'node -e "process.exit(0)"',
        customization: {templatePreset: preset.recommendedTemplate, pmAgentMode: 'structural'},
      });
      const trial = await api<WorkflowDetailSnapshot>(`/workflows/${wf.workflow.id}/trial`, {});
      assert.equal(trial.latestTrial?.passed, true);
      await api(`/workflows/${wf.workflow.id}/confirm-version`, {});
      let detail = await api<RunDetailSnapshot>('/runs', {workflowId: wf.workflow.id});
      const deadline = Date.now() + 30_000;
      while (!['succeeded', 'failed'].includes(detail.run.status) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
        detail = await api<RunDetailSnapshot>(`/runs/${detail.run.id}`);
      }
      assert.equal(detail.run.status, scenario === 'empty' ? 'failed' : 'succeeded');
      const taskNodes = detail.nodes.filter((n: {kind: string; status: string}) =>
        n.kind === 'task' && n.status !== 'skipped');
      assert.ok(taskNodes.length > 0);
      if (scenario !== 'empty') {
        for (const node of taskNodes) {
          assert.equal(node.status, 'succeeded');
          assert.match(node.outputSummary, /已由适配器确定性落盘保底/);
          const path = /落盘保底：(.+?)（/.exec(node.outputSummary)?.[1];
          assert.ok(path);
          assert.equal(readFileSync(join(detail.run.worktreePath, path), 'utf8'),
            '夹具模型仅输出文本交付，不调用工具。');
        }
        const evidence = await api<{hits: unknown[]}>(`/evidence/search?q=${encodeURIComponent('已由适配器确定性落盘保底')}`);
        assert.ok(evidence.hits.length > 0);
      }
      const retryMessages = runtime.store.db.prepare(
        "SELECT content FROM session_messages WHERE content LIKE '%自动重试 1/1%' AND role = 'user'",
      ).all();
      if (scenario === 'text') assert.equal(retryMessages.length, 0);
      else assert.ok(retryMessages.length > 0);
      if (scenario === 'empty') {
        // 每个被执行的节点最多两次调用，每次三个空回合。
        const callsByNode = new Map<string, number>();
        for (const request of requests) {
          const prompt = String(request.messages[1]?.content ?? '').split('上次未落盘')[0]!;
          const node = /节点：([^\n]+)/.exec(prompt)?.[1] ?? prompt;
          callsByNode.set(node, (callsByNode.get(node) ?? 0) + 1);
        }
        assert.ok(callsByNode.size > 0);
        for (const calls of callsByNode.values()) assert.equal(calls, 6);
      }
      console.log(`[PASS] 独立第二部分 ${scenario}: ${detail.run.id} ${detail.run.status}`);
    }
    console.log('[PASS] native-api-deliverable: 纯文本保底、reasoning、工具纠错、范围、只读、离线、整图和有界重试');
  } finally {
    await runtime.stop();
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    rmSync(root, {recursive: true, force: true});
  }
}

void run().catch(err => {console.error(err); process.exitCode = 1;});
