/**
 * 真实模型端到端跑一个多模块复杂项目，并把证据落盘。
 *
 * 用法：
 *   node --experimental-transform-types scripts/run-live-complex.mts
 *
 * 行为：
 *   1. 用真实 DeepSeek 密钥（来自 .orchestrator/secrets.json 或环境变量）启动本地编排器；
 *   2. 导入 scripts/live-complex-spec.md → 锁版 → 发布执行；
 *   3. 运行期间自动处理人工门禁（记录在证据里，明确标记为脚本代批）；
 *   4. 结束后保存运行明细、产物清单、逐条 AC 结果，并在产物快照里**独立重跑**每条 AC 命令；
 *   5. 输出 work/live-complex-evidence.{json,md}。
 */

import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {createOrchestratorRuntime} from '../src/server/runtime.ts';
import type {
  BootstrapSnapshot,
  RunDetailSnapshot,
  WorkflowDetailSnapshot,
} from '../src/shared/api.ts';
import type {
  PlanReviewSnapshot,
  ProductManifest,
} from '../src/shared/types.ts';

// 运行数据放在仓库外：worktree 里会生成真实源码，落在仓库内会污染参考一致性扫描。
const DATA_DIR = resolve('D:\\test\\live-orchestrator-data');
const SPEC_PATH = resolve(import.meta.dirname, 'live-complex-spec.md');
const OUT_DIR = resolve(process.cwd(), 'work');
const POLL_MS = 6000;
const MAX_WAIT_MS = 75 * 60 * 1000;

function log(message: string): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${message}`);
}

async function main(): Promise<void> {
  const spec = readFileSync(SPEC_PATH, 'utf8');
  mkdirSync(OUT_DIR, {recursive: true});
  const runtime = await createOrchestratorRuntime({
    dataDir: DATA_DIR,
    port: 0,
    staticDir: null,
    seedSample: true,
  });
  const base = runtime.baseUrl;
  const headers = {
    Authorization: `Bearer ${runtime.sessionToken}`,
    'Content-Type': 'application/json',
  };
  const call = async <T>(
    path: string,
    init?: {method?: string; body?: unknown},
    expected = 200,
  ): Promise<T> => {
    const res = await fetch(`${base}${path}`, {
      method: init?.method ?? 'GET',
      headers,
      ...(init?.body === undefined ? {} : {body: JSON.stringify(init.body)}),
    });
    const text = await res.text();
    if (res.status !== expected) {
      throw new Error(`${init?.method ?? 'GET'} ${path} → ${res.status}: ${text.slice(0, 500)}`);
    }
    return JSON.parse(text) as T;
  };

  const approvedGates: {id: string; question: string; at: string}[] = [];
  try {
    const bootstrap = await call<BootstrapSnapshot>('/api/bootstrap');
    const workspaceId = bootstrap.workspaces[0]!.id;

    log('导入复杂规格…');
    const detail = await call<WorkflowDetailSnapshot>(
      '/api/workflows/import-requirements',
      {
        method: 'POST',
        body: {
          workspaceId,
          title: '校园二手交易平台 MVP（真实模型端到端）',
          markdown: spec,
          verifyCommand: 'node --test',
          permissionTier: 'supervised',
          maxReworkIterations: 4,
          customization: {
            pmAgentMode: 'structural',
            maxParallelWorkers: 3,
            includeHumanGate: false,
            includeSecurityPass: false,
            includeQaAudit: true,
            budgetUsdLimit: 6,
          },
        },
      },
      201,
    );
    const slices = detail.pmReport?.slices ?? [];
    log(
      `方案：${detail.goalSpec.requirements.length} 需求 / ${detail.goalSpec.acceptanceCriteria.length} 验收 / `
      + `${slices.length} 切片 / ${detail.nodes.length} 节点 / 校验错误 ${detail.validation.errorCount}`,
    );

    const trial = await call<WorkflowDetailSnapshot>(
      `/api/workflows/${detail.workflow.id}/trial`,
      {method: 'POST', body: {}},
    );
    log(`试运行：${trial.latestTrial?.passed ? 'PASS' : 'FAIL'}`);

    const locked = await call<{version: {id: string}}>(
      `/api/workflows/${detail.workflow.id}/confirm-version`,
      {method: 'POST', body: {frozenBy: '真实跑通验收'}},
      201,
    );
    log(`锁版：${locked.version.id}`);

    const started = await call<RunDetailSnapshot>('/api/runs', {
      method: 'POST',
      body: {
        workflowId: detail.workflow.id,
        versionId: locked.version.id,
        permissionTier: 'supervised',
      },
    }, 201);
    const runId = started.run.id;
    log(`已发布执行：${runId}`);

    const deadline = Date.now() + MAX_WAIT_MS;
    let lastStatus = '';
    let detailSnapshot: RunDetailSnapshot | null = null;
    while (Date.now() < deadline) {
      detailSnapshot = await call<RunDetailSnapshot>(`/api/runs/${runId}`);
      const run = detailSnapshot.run;
      const statusLine =
        `${run.status} 节点 ${run.completedNodes}/${run.totalNodes} 失败 ${run.failedNodes} `
        + `返工 ${run.reworkCount} 花费 $${(run.spentUsd ?? 0).toFixed(3)}`;
      if (statusLine !== lastStatus) {
        log(statusLine);
        lastStatus = statusLine;
      }
      for (const item of detailSnapshot.interventions.filter(i => i.status === 'open')) {
        log(`人工门禁：${item.question.slice(0, 80)} → 脚本代批`);
        approvedGates.push({id: item.id, question: item.question, at: new Date().toISOString()});
        await call(`/api/interventions/${item.id}/resolve`, {
          method: 'POST',
          body: {
            resolution: '真实跑通验收脚本代批（人工门禁内容已记入证据文件）',
            action: 'approve',
          },
        });
      }
      if (['succeeded', 'failed', 'cancelled'].includes(run.status)) {
        break;
      }
      await new Promise(r => setTimeout(r, POLL_MS));
    }

    if (!detailSnapshot) {
      throw new Error('未能获取运行明细');
    }
    const run = detailSnapshot.run;
    log(`结束：${run.status}，花费 $${(run.spentUsd ?? 0).toFixed(3)}`);

    // ---- 产物与独立复核 ----
    let manifest: ProductManifest | null = null;
    try {
      manifest = await call<ProductManifest>(`/api/runs/${runId}/product/manifest`);
    } catch (error) {
      log(`产物清单不可用：${error instanceof Error ? error.message : String(error)}`);
    }
    const productRoot = join(DATA_DIR, 'products', run.workflowId, runId, 'files');
    const results: {code: string; command: string; exit: number; output: string}[] = [];
    if (existsSync(productRoot)) {
      const {execFileSync} = await import('node:child_process');
      for (const ac of detail.goalSpec.acceptanceCriteria) {
        const command = ac.verifyCommand ?? '';
        if (!command) {
          continue;
        }
        try {
          const out = execFileSync(process.platform === 'win32' ? 'cmd.exe' : '/bin/sh',
            process.platform === 'win32' ? ['/c', command] : ['-c', command],
            {cwd: productRoot, timeout: 120_000, encoding: 'utf8', stdio: 'pipe'});
          results.push({code: ac.code, command, exit: 0, output: String(out).slice(0, 1500)});
        } catch (error) {
          const err = error as {status?: number; stdout?: string; stderr?: string};
          results.push({
            code: ac.code,
            command,
            exit: err.status ?? 1,
            output: `${err.stdout ?? ''}\n${err.stderr ?? ''}`.slice(0, 1500),
          });
        }
        log(`独立复核 ${ac.code}: exit ${results.at(-1)!.exit}`);
      }
    }

    let review: PlanReviewSnapshot | null = null;
    try {
      review = await call<PlanReviewSnapshot>(
        `/api/workflows/${run.workflowId}/plan-review/snapshot`,
      );
    } catch {
      review = null;
    }
    let defects: unknown = null;
    try {
      defects = await call(`/api/runs/${runId}/defects`);
    } catch {
      defects = null;
    }

    const evidence = {
      generatedAt: new Date().toISOString(),
      model: {provider: 'deepseek', model: 'deepseek-flash', via: 'native-api'},
      workflowId: run.workflowId,
      runId,
      status: run.status,
      spentUsd: run.spentUsd ?? 0,
      tokens: {
        input: run.inputTokens ?? 0,
        cached: run.cachedTokens ?? 0,
        output: run.outputTokens ?? 0,
      },
      reworkCount: run.reworkCount,
      nodes: detailSnapshot.nodes.map(n => ({
        code: n.code,
        kind: n.kind,
        status: n.status,
        attempts: n.attemptCount,
        summary: n.outputSummary.slice(0, 300),
      })),
      plan: {
        requirements: detail.goalSpec.requirements.length,
        acceptance: detail.goalSpec.acceptanceCriteria.length,
        slices: slices.length,
        nodes: detail.nodes.length,
        validationErrors: detail.validation.errorCount,
      },
      approvedGates,
      product: manifest
        ? {
            fileCount: manifest.fileCount,
            totalBytes: manifest.totalBytes,
            readmePath: manifest.readmePath,
            startCommand: manifest.startCommand,
            acResults: manifest.acResults,
          }
        : null,
      independentRecheck: results,
      planReview: review
        ? {reviews: review.reviews.length, metrics: review.metrics, latestScore: review.latest?.overallScore}
        : null,
      defects,
    };
    writeFileSync(join(OUT_DIR, 'live-complex-evidence.json'), JSON.stringify(evidence, null, 2), 'utf8');

    const passed = results.filter(r => r.exit === 0).length;
    const md: string[] = [
      '# 真实模型端到端跑通记录：校园二手交易平台 MVP',
      '',
      `- 生成时间：${evidence.generatedAt}`,
      `- 模型：DeepSeek（deepseek-flash，native-api 适配器，真实计费）`,
      `- 工作流：${run.workflowId} · 运行：${runId}`,
      `- 运行结果：**${run.status}**，返工 ${run.reworkCount} 次，花费 $${(run.spentUsd ?? 0).toFixed(3)}`,
      `- Token：输入 ${run.inputTokens ?? 0} / 缓存 ${run.cachedTokens ?? 0} / 输出 ${run.outputTokens ?? 0}`,
      '',
      '## 1. 方案规模（多模块复杂方案）',
      '',
      `- 需求 ${detail.goalSpec.requirements.length} 条，验收 ${detail.goalSpec.acceptanceCriteria.length} 条`,
      `- 阶段 2 切片 ${slices.length} 个，节点 ${detail.nodes.length} 个，校验错误 ${detail.validation.errorCount} 项`,
      '',
      '## 2. 产物',
      '',
      manifest
        ? `- 文件 ${manifest.fileCount} 个，共 ${manifest.totalBytes} 字节\n- README：\`${manifest.readmePath ?? '未找到'}\`\n- 启动命令：\`${manifest.startCommand ?? '未找到'}\``
        : '- 未生成产物清单',
      '',
      '## 3. 逐条验收（脚本在产物快照里独立重跑，不采信运行时的自评）',
      '',
      '| 验收 | 命令 | 退出码 | 结论 |',
      '| --- | --- | --- | --- |',
      ...results.map(r => `| ${r.code} | \`${r.command}\` | ${r.exit} | ${r.exit === 0 ? '通过' : '失败'} |`),
      '',
      `**独立复核：${passed}/${results.length} 条通过。**`,
      '',
      '## 4. 节点执行明细',
      '',
      '| 节点 | 类型 | 状态 | 尝试 | 摘要 |',
      '| --- | --- | --- | --- | --- |',
      ...detailSnapshot.nodes
        .filter(n => n.kind !== 'phase_container')
        .map(n => `| ${n.code} | ${n.kind} | ${n.status} | ${n.attemptCount} | ${(n.outputSummary ?? '').replaceAll('|', '／').slice(0, 120)} |`),
      '',
      '## 5. 人工门禁',
      '',
      approvedGates.length > 0
        ? approvedGates.map(g => `- ${g.at} \`${g.id}\`：${g.question}`).join('\n')
        : '- 本次运行未触发人工门禁。',
      '',
      '## 6. 说明与边界',
      '',
      '- 本记录是**真实模型调用**，非离线夹具；但模型输出具有随机性，重跑结果可能不同。',
      '- 人工门禁由验收脚本代批并在此登记，不冒充人工点击。',
      '- 验收结论以脚本在产物快照中的独立重跑为准；运行时的 AC 自评仅作对照。',
      '',
    ];
    writeFileSync(join(OUT_DIR, 'live-complex-evidence.md'), md.join('\n'), 'utf8');
    log(`证据已写入 ${join(OUT_DIR, 'live-complex-evidence.md')}`);
    log(`独立复核通过 ${passed}/${results.length}`);
  } finally {
    await runtime.stop();
  }
}

await main();
