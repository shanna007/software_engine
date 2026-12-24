import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, existsSync, symlinkSync, mkdirSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {CapabilityInvocationRequest} from '../src/adapters/contracts.ts';
import {runNativeApiCapability} from '../src/adapters/native-api.ts';
import {createOrchestratorRuntime} from '../src/server/runtime.ts';
import type {BootstrapSnapshot, RunDetailSnapshot, WorkflowDetailSnapshot} from '../src/shared/api.ts';

type Message = Record<string, unknown>;
type Request = {messages: Message[]; tool_choice?: unknown; tools?: unknown};

async function run(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'orch-deliverable-'));
  const requests: Request[] = [];
  let respond: (body: Request) => Message = () => ({content: '模型实际交付文本'});
  let forcedHttpStatus = 200;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Request;
    requests.push(body);
    res.setHeader('Content-Type', 'application/json');
    if (forcedHttpStatus === 402) {
      res.statusCode = 402;
      res.end(JSON.stringify({error: {message: 'Insufficient Balance', code: 'insufficient_balance_error', request_id: 'fixture-request-402'}}));
      return;
    }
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
    forcedHttpStatus = 402;
    let balanceResult = await invoke();
    assert.equal(balanceResult.outcome, 'env_fault');
    assert.match(balanceResult.errorMessage, /HTTP 402/);
    assert.match(balanceResult.errorMessage, /insufficient_balance_error|Insufficient Balance/);
    assert.match(balanceResult.errorMessage, /fixture-request-402/);
    // The 402 probe is an independent scenario; do not count it in the
    // subsequent three-turn text-fallback assertion.
    requests.length = 0;
    forcedHttpStatus = 200;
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
    respond = () => ({
      ...tool('{"path":'), content: '工具参数截断前的实际交付文本',
    });
    result = await invoke();
    assert.equal(requests.length, 12);
    assert.ok(requests[11]!.tools);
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
    // Windows directory symlinks require elevated privileges; junctions do not.
    // Node reports junctions as symbolic links, so the sandbox escape check remains covered.
    symlinkSync(
      join(req.cwd, 'other'),
      join(req.cwd, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    result = await invoke({fileScope: ['linked/**']});
    assert.equal(result.outcome, 'task_failure');
    assert.match(result.errorMessage, /fileScope/);
    assert.equal(existsSync(join(req.cwd, 'other/p2.test.deliverable.md')), false);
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
    let mode: 'text' | 'retry' | 'empty' | 'balance' = 'text';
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
    for (const scenario of ['text', 'retry', 'empty', 'balance'] as const) {
      const retryMessageCountBefore = runtime.store.db.prepare(
        "SELECT content FROM session_messages WHERE content LIKE '%自动重试 1/1%' AND role = 'user'",
      ).all().length;
      mode = scenario;
      forcedHttpStatus = scenario === 'balance' ? 402 : 200;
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
      while (!['succeeded', 'failed', 'waiting_human'].includes(detail.run.status) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
        detail = await api<RunDetailSnapshot>(`/runs/${detail.run.id}`);
      }
      assert.equal(detail.run.status, scenario === 'empty' ? 'failed' : scenario === 'balance' ? 'waiting_human' : 'succeeded');
      const taskNodes = detail.nodes.filter((n: {kind: string; status: string}) =>
        n.kind === 'task' && n.status !== 'skipped');
      if (scenario === 'balance') {
        const waitingNode = detail.nodes.find((n: {status: string; code: string}) => n.status === 'waiting_human');
        assert.ok(waitingNode, 'HTTP 402 must park the failed node for human recovery');
        const intervention = detail.interventions.find(item => item.status === 'open' &&
          item.question.includes('模型服务暂不可用'));
        assert.ok(intervention, 'HTTP 402 must create a manual retry intervention');
        const reworkCountBefore = detail.run.reworkCount;
        forcedHttpStatus = 200;
        await api(`/interventions/${intervention.id}/resolve`, {
          resolution: '已补充模型服务余额，允许重新执行当前节点。', action: 'approve',
        });
        const retryDeadline = Date.now() + 30_000;
        do {
          await new Promise(resolve => setTimeout(resolve, 50));
          detail = await api<RunDetailSnapshot>(`/runs/${detail.run.id}`);
        } while (!['succeeded', 'failed'].includes(detail.run.status) && Date.now() < retryDeadline);
        assert.equal(detail.run.status, 'succeeded', 'manual retry after provider recovery must resume the workflow');
        assert.equal(detail.run.reworkCount, reworkCountBefore,
          'provider recovery must not consume the project rework budget');
      }
      assert.ok(taskNodes.length > 0);
      if (scenario !== 'empty' && scenario !== 'balance') {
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
      const retryMessageDelta = retryMessages.length - retryMessageCountBefore;
      if (scenario === 'text' || scenario === 'balance') assert.equal(retryMessageDelta, 0);
      else assert.ok(retryMessageDelta > 0);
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
      forcedHttpStatus = 200;
    }
    console.log('[PASS] native-api-deliverable: 纯文本保底、reasoning、工具纠错、范围、只读、离线、整图、余额故障人工恢复');
  } finally {
    await runtime.stop();
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    rmSync(root, {recursive: true, force: true});
  }
}

void run().catch(err => {console.error(err); process.exitCode = 1;});
