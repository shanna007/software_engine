/**
 * Unified Capability Hub routing `local-tool`, `native-api`, `cli-stream`, and
 * `acp-stdio` capabilities under bounded ResourceSlotBroker concurrency.
 */

import type {
  IGitWorktreeManager,
  ISandboxProcessRunner,
} from '../sandbox/contracts.ts';
import {assertNever} from '../shared/errors.ts';
import type {
  CapabilityAdapterManifest,
  CapabilityHealthProfile,
  SlotLoadSnapshot,
} from '../shared/types.ts';
import type {OrchestratorStore} from '../store/database.ts';
import {runAcpCapability} from './acp-client.ts';
import {checkAgentEngineHealth} from './agent-coder.ts';
import {runCliStreamCapability} from './cli-stream.ts';
import type {
  CapabilityInvocationRequest,
  CapabilityInvocationResult,
  ICapabilityHub,
  ProviderSecretLookup,
} from './contracts.ts';
import {runNativeApiCapability} from './native-api.ts';
import {ResourceSlotBroker} from './resource-broker.ts';
import {runLocalToolCapability} from './tool-runner.ts';

export * from './acp-client.ts';
export * from './agent-coder.ts';
export * from './cli-stream.ts';
export * from './contracts.ts';
export * from './native-api.ts';
export * from './resource-broker.ts';
export * from './tool-runner.ts';

export class CapabilityHub implements ICapabilityHub {
  private readonly store: OrchestratorStore;
  private readonly runner: ISandboxProcessRunner;
  private readonly worktrees: IGitWorktreeManager;
  private readonly lookupProvider: ProviderSecretLookup;
  private readonly broker: ResourceSlotBroker;

  constructor(
    store: OrchestratorStore,
    runner: ISandboxProcessRunner,
    worktrees: IGitWorktreeManager,
    lookupProvider: ProviderSecretLookup,
    maxWorkerSlots = 4,
  ) {
    this.store = store;
    this.runner = runner;
    this.worktrees = worktrees;
    this.lookupProvider = lookupProvider;
    this.broker = new ResourceSlotBroker(maxWorkerSlots);
  }

  async probeCapability(
    manifest: CapabilityAdapterManifest,
  ): Promise<{readonly ok: boolean; readonly message: string}> {
    if (manifest.executorKind === 'agent-coder') {
      const health = await checkAgentEngineHealth();
      const message = health.available
        ? `编码智能体已就绪：${health.version}`
        : health.reason ?? '编码智能体不可用，请检查 ORCH_AGENT_CMD 配置。';
      this.store.setCapabilityProbe(manifest.id, health.available, message);
      return {ok: health.available, message};
    }
    if (
      manifest.transport === 'native-api' ||
      manifest.transport === 'local-tool' ||
      manifest.transport === 'human-gate' ||
      manifest.transport === 'control-plane'
    ) {
      const msg = `Built-in ${manifest.transport} 能力已就绪`;
      this.store.setCapabilityProbe(manifest.id, true, msg);
      return {ok: true, message: msg};
    }

    const resolved = this.runner.resolveExecutable(manifest.command);
    if (!resolved) {
      const msg = `可执行文件 "${manifest.command}" 未在 PATH 中找到`;
      this.store.setCapabilityProbe(manifest.id, false, msg, false);
      return {ok: false, message: msg};
    }

    const args =
      manifest.healthProbeArgs.length > 0
        ? manifest.healthProbeArgs
        : ['--version'];
    const res = await this.runner.run({
      executable: manifest.command,
      args,
      cwd: process.cwd(),
      envAllowlist: manifest.envAllowlist,
      timeoutMs: 8_000,
    });
    const ok = res.exitCode === 0 && !res.timedOut;
    const rawLine = (res.stdout || res.stderr).trim().split(/\r?\n/)[0] ?? '';
    const msg = ok
      ? `${resolved}${rawLine ? ` (${rawLine.slice(0, 72)})` : ''}`
      : `探测失败（${res.exitCode}): ${rawLine.slice(0, 120)}`;
    this.store.setCapabilityProbe(manifest.id, ok, msg, ok);
    return {ok, message: msg};
  }

  async probeAllCapabilities(): Promise<readonly CapabilityHealthProfile[]> {
    const caps = this.store.listCapabilities();
    for (const c of caps) {
      await this.probeCapability(c);
    }
    return this.store.listCapabilityHealth();
  }

  async invokeCapability(
    req: CapabilityInvocationRequest,
  ): Promise<CapabilityInvocationResult> {
    if (req.capability.executorKind === 'agent-coder') {
      throw new Error('编码智能体必须由工作流编排器执行，以应用预算预检、任务提示词与验收重试。');
    }
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new Error('模型调用超时（包含资源等待时间）')), req.timeoutMs ?? 180_000);
    req = {...req, signal: req.signal ? AbortSignal.any([req.signal, deadline.signal]) : deadline.signal};
    let release: (() => void) | undefined;
    try {
      release = req.prioritySlot
        ? await this.broker.acquireHumanPrioritySlot(req.signal)
        : await this.broker.acquireWorkerSlot(req.signal);
      req.signal?.throwIfAborted();
      const transport = req.capability.transport;
      switch (transport) {
        case 'local-tool':
          return await runLocalToolCapability(req, this.runner, this.worktrees);
        case 'native-api': {
          // Only HamaAgents.call and DesignGenerator.generate own three-attempt outer loops.
          // Use the persisted workflow identity; ordinary text-only requests retain transport retries.
          // 工作流节点是长工具回合：单次 429/网络抖动就会打挂整节点，因此非 textOnly 的工作流节点
          // 给 4 次传输尝试（指数退避）；已有外层重试的调用仍为 1 次，普通 textOnly 调用保持 2 次。
          const workflowId = req.textOnly
            ? this.store.db.prepare('SELECT workflow_id FROM workflow_runs WHERE id=?').get(req.runId)?.['workflow_id']
            : undefined;
          const outerRetries = req.textOnly && (req.nodeCode === 'software-design' ||
            (typeof workflowId === 'string' && workflowId.startsWith('wf-hama-')));
          const transportAttempts = outerRetries ? 1 : req.textOnly ? 2 : 4;
          return await runNativeApiCapability(
            req,
            this.worktrees,
            this.lookupProvider,
            transportAttempts,
          );
        }
        case 'cli-stream':
          return await runCliStreamCapability(req, this.runner);
        case 'acp-stdio':
          return await runAcpCapability(req, this.runner);
        case 'human-gate':
        case 'control-plane':
          return {
            outcome: 'completed',
            exitCode: 0,
            finalText: '控制节点 / 人工节点由编排器直接处理。',
            modifiedFiles: [],
            inputTokens: 0,
            cachedTokens: 0,
            outputTokens: 0,
            durationSec: 0.01,
            errorMessage: '',
          };
        default:
          return assertNever(transport);
      }
    } finally {
      release?.();
      clearTimeout(timer);
    }
  }

  getSlotSnapshot(): SlotLoadSnapshot {
    return this.broker.getSnapshot();
  }
}
