/**
 * 开源基准（HumanEval）端到端试点：用固定测试集验证设计规格 → 计划 → 执行 → 门禁/返工 → 审校流程。
 *
 * 数据来源：openai/human-eval（MIT），随附 `scripts/benchmarks/HumanEval.jsonl.gz`（164 题）。
 * 每题生成一份最小设计规格 → 由真实 DeepSeek 模型实现 `solution.py` → 隐藏的官方测试在
 * P3.GATE 中执行。测试文件放在工作区之外，通过门禁命令调用，模型的文件工具只能访问工作区。
 *
 * 用法（在 workflow-orchestrator 目录）：
 *   node --experimental-transform-types scripts/bench-humaneval.mts --limit 5 --step 32
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createOrchestratorRuntime} from '../src/server/runtime.ts';
import type {
  BootstrapSnapshot,
  RunDetailSnapshot,
  WorkflowDetailSnapshot,
} from '../src/shared/api.ts';

interface HumanEvalTask {
  readonly task_id: string;
  readonly prompt: string;
  readonly entry_point: string;
  readonly canonical_solution: string;
  readonly test: string;
}

interface TaskResult {
  readonly taskId: string;
  readonly entryPoint: string;
  readonly status: string;
  readonly passed: boolean;
  readonly reworkCount: number;
  readonly spentUsd: number;
  readonly durationMs: number;
  readonly runId: string | null;
  readonly workflowId: string | null;
  readonly error: string;
  readonly failedNodes: readonly string[];
  readonly approvedGates: number;
}

interface Options {
  readonly dataset: string;
  readonly limit: number;
  readonly offset: number;
  readonly step: number;
  readonly model: string;
  readonly python: string;
  readonly maxWaitMs: number;
  readonly maxRework: number;
  readonly decisionTimeoutMs: number;
  readonly dataDir: string;
  readonly outDir: string;
}

function parseOptions(): Options {
  const argv = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const at = argv.indexOf(name);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const numberFlag = (name: string, fallback: number): number => {
    const raw = flag(name);
    if (raw === undefined) {
      return fallback;
    }
    const value = Number(raw);
    return Number.isFinite(value) ? value : fallback;
  };
  const dataDir =
    flag('--data-dir') ??
    mkdtempSync(join(tmpdir(), 'bpq-humaneval-'));
  return {
    dataset:
      flag('--dataset') ??
      resolve(import.meta.dirname, 'benchmarks', 'HumanEval.jsonl.gz'),
    limit: mathMax(1, Math.floor(numberFlag('--limit', 5))),
    offset: mathMax(0, Math.floor(numberFlag('--offset', 0))),
    step: mathMax(1, Math.floor(numberFlag('--step', 1))),
    model: flag('--model') ?? 'deepseek-v4-pro',
    python:
      flag('--python') ??
      process.env['BENCH_PYTHON'] ??
      'D:\\ProgramData\\miniconda3\\python.exe',
    maxWaitMs: numberFlag('--max-wait-ms', 4 * 60 * 1000),
    maxRework: mathMax(0, Math.floor(numberFlag('--max-rework', 2))),
    decisionTimeoutMs: numberFlag('--decision-timeout-ms', 6000),
    dataDir,
    outDir: flag('--out-dir') ?? resolve(process.cwd(), 'work', 'benchmarks'),
  };
}

function mathMax(a: number, b: number): number {
  return Math.max(a, b);
}

function readTasks(datasetPath: string): HumanEvalTask[] {
  const compressed = readFileSync(datasetPath);
  const text = datasetPath.toLowerCase().endsWith('.gz')
    ? gunzipSync(compressed).toString('utf8')
    : compressed.toString('utf8');
  return text
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line) as HumanEvalTask);
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]+/g, '_');
}

function buildChecker(task: HumanEvalTask): string {
  return [
    '# Auto-generated HumanEval hidden checker.',
    'import traceback',
    '',
    'try:',
    '    source = open("solution.py", encoding="utf-8").read()',
    '    ns = {"__name__": "solution", "__file__": "solution.py"}',
    '    exec(compile(source, "solution.py", "exec"), ns)',
    '    globals().update(ns)',
    'except Exception:',
    '    traceback.print_exc()',
    '    raise SystemExit(1)',
    '',
    `candidate = globals().get(${JSON.stringify(task.entry_point)})`,
    'if candidate is None:',
    `    print("missing entry point: ${task.entry_point}")`,
    '    raise SystemExit(2)',
    '',
    task.test,
    '',
    'try:',
    '    check(candidate)',
    'except AssertionError:',
    '    traceback.print_exc()',
    '    raise SystemExit(1)',
    `print("HUMANEVAL_PASS ${task.task_id}")`,
    '',
  ].join('\n');
}

function buildSpec(task: HumanEvalTask, verifyCommand: string): string {
  const prompt = task.prompt.replace(/\s+/g, ' ').trim();
  return [
    `# HumanEval ${task.task_id}`,
    '',
    '## 目标',
    `在根目录 \`solution.py\` 中实现函数 \`${task.entry_point}\`，满足下方需求中的函数签名、文档字符串与行为说明。`,
    '',
    '## 模块',
    `- **逻辑实现模块** (\`solution.py\`): 实现 \`${task.entry_point}\` 函数。`,
    '',
    '## 需求',
    `- **FR-01**: ${prompt}`,
    '',
    '## 验收标准',
    `- **AC-01**: FR-01 通过 HumanEval 隐藏测试 \`${verifyCommand}\``,
    '',
    '## 约束',
    '- 只使用 Python 标准库，只实现根目录 `solution.py`。',
    '- 不要依赖或修改工作区之外的任何文件。',
    '',
  ].join('\n');
}

function toMarkdown(results: readonly TaskResult[], meta: {
  readonly model: string;
  readonly dataset: string;
  readonly startedAt: string;
  readonly durationMs: number;
}): string {
  const passed = results.filter(result => result.passed).length;
  const totalCost = results.reduce((sum, result) => sum + result.spentUsd, 0);
  const totalRework = results.reduce((sum, result) => sum + result.reworkCount, 0);
  const lines = [
    '# HumanEval 流程试点',
    '',
    `- 数据集：\`${meta.dataset}\`（openai/human-eval，MIT）`,
    `- 模型：\`${meta.model}\`（真实 DeepSeek API，经编排器执行）`,
    `- 开始时间：${meta.startedAt}`,
    `- 总耗时：${(meta.durationMs / 1000).toFixed(1)}s`,
    `- 通过：${passed}/${results.length}，总返工轮次：${totalRework}，总费用：$${totalCost.toFixed(4)}`,
    '',
    '| 任务 | 状态 | 返工 | 费用(USD) | 耗时(s) | 失败节点 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...results.map(result =>
      `| ${result.taskId} | ${result.status} | ${result.reworkCount} | ${result.spentUsd.toFixed(4)} | ${(result.durationMs / 1000).toFixed(1)} | ${result.failedNodes.join(', ') || '-'} |`,
    ),
    '',
    '说明：这是用官方 HumanEval 固定测试集做的首轮试点；隐藏测试通过门禁命令执行，不在模型可读的工作区内。',
    '',
  ];
  return lines.join('\n');
}

async function main(): Promise<void> {
  const options = parseOptions();
  const tasks = readTasks(options.dataset)
    .slice(options.offset)
    .filter((_, index) => index % options.step === 0)
    .slice(0, options.limit);
  if (tasks.length === 0) {
    throw new Error('没有选中任何 HumanEval 任务');
  }
  if (!existsSync(options.python)) {
    throw new Error(`找不到 Python 解释器：${options.python}（可用 --python 指定）`);
  }

  mkdirSync(options.dataDir, {recursive: true});
  const mainSecrets = resolve(import.meta.dirname, '..', '.orchestrator', 'secrets.json');
  const benchSecrets = join(options.dataDir, 'secrets.json');
  if (existsSync(mainSecrets) && !existsSync(benchSecrets)) {
    copyFileSync(mainSecrets, benchSecrets);
  }
  const runtime = await createOrchestratorRuntime({
    dataDir: options.dataDir,
    port: 0,
    staticDir: null,
    seedSample: false,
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
      throw new Error(
        `${init?.method ?? 'GET'} ${path} -> ${res.status}: ${text.slice(0, 500)}`,
      );
    }
    return JSON.parse(text) as T;
  };

  const startedAt = new Date().toISOString();
  const benchStart = Date.now();
  mkdirSync(options.outDir, {recursive: true});
  mkdirSync(join(options.dataDir, 'runners'), {recursive: true});
  const results: TaskResult[] = [];
  try {
    const bootstrap = await call<BootstrapSnapshot>('/api/bootstrap');
    const nativeApi = bootstrap.capabilities.find(c => c.id === 'native-api');
    if (!nativeApi) {
      throw new Error('默认运行时没有 native-api 能力');
    }
    if (nativeApi.defaultModel !== options.model) {
      runtime.store.upsertCapability({...nativeApi, defaultModel: options.model});
    }

    const workspacePath = join(options.dataDir, 'workspace');
    mkdirSync(workspacePath, {recursive: true});
    await runtime.worktrees.ensureGitRepoInitialized(workspacePath, 'main');
    const createdWorkspace = await call<{workspace: {id: string}}>(
      '/api/workspaces',
      {
        method: 'POST',
        body: {
          name: 'HumanEval benchmark',
          rootPath: workspacePath,
          defaultBranch: 'main',
          verifyCommand: 'echo benchmark',
          description: 'HumanEval benchmark workspace',
        },
      },
      201,
    );
    const workspaceId = createdWorkspace.workspace.id;
    console.log(`[bench] workspace ${workspaceId}, model ${options.model}, tasks ${tasks.length}`);

    for (const [index, task] of tasks.entries()) {
      const taskStart = Date.now();
      let runId: string | null = null;
      let workflowId: string | null = null;
      let failedNodes: string[] = [];
      let approvedGates = 0;
      let errorText = '';
      let status = 'not_started';
      let reworkCount = 0;
      let spentUsd = 0;
      try {
        const runnerPath = join(options.dataDir, 'runners', `${safeName(task.task_id)}.py`);
        writeFileSync(runnerPath, buildChecker(task), 'utf8');
        const python = options.python.replaceAll('\\', '/');
        const runner = runnerPath.replaceAll('\\', '/');
        const verifyCommand = `"${python}" "${runner}"`;
        const spec = buildSpec(task, verifyCommand);
        const detail = await call<WorkflowDetailSnapshot>(
          '/api/workflows/import-requirements',
          {
            method: 'POST',
            body: {
              workspaceId,
              title: `HumanEval ${task.task_id}`,
              markdown: spec,
              verifyCommand,
              permissionTier: 'supervised',
              maxReworkIterations: options.maxRework,
              customization: {
                templatePreset: 'rapid_ui_api',
                pmAgentMode: 'structural',
                maxParallelWorkers: 2,
                includeHumanGate: false,
                includeSecurityPass: false,
                includeQaAudit: false,
                dddStrictCheck: false,
                budgetUsdLimit: 3,
              },
            },
          },
          201,
        );
        workflowId = detail.workflow.id;
        if (detail.validation.errorCount > 0) {
          throw new Error(`计划校验失败：${detail.validation.errorCount} 项`);
        }
        const locked = await call<{version: {id: string}}>(
          `/api/workflows/${workflowId}/confirm-version`,
          {method: 'POST', body: {frozenBy: 'HumanEval benchmark'}},
          201,
        );
        const started = await call<RunDetailSnapshot>(
          '/api/runs',
          {
            method: 'POST',
            body: {
              workflowId,
              versionId: locked.version.id,
              permissionTier: 'supervised',
            },
          },
          201,
        );
        runId = started.run.id;
        console.log(`[bench] ${task.task_id} ${task.entry_point} run ${runId}`);

        const deadline = Date.now() + options.maxWaitMs;
        let snapshot = started;
        while (Date.now() < deadline) {
          snapshot = await call<RunDetailSnapshot>(`/api/runs/${runId}`);
          for (const item of snapshot.interventions.filter(i => i.status === 'open')) {
            await call(`/api/interventions/${item.id}/resolve`, {
              method: 'POST',
              body: {
                resolution: 'benchmark auto approval',
                action: 'approve',
              },
            });
            approvedGates += 1;
          }
          if (['succeeded', 'failed', 'cancelled'].includes(snapshot.run.status)) {
            break;
          }
          await new Promise(r => setTimeout(r, 2500));
        }
        status = snapshot.run.status;
        reworkCount = snapshot.run.reworkCount;
        spentUsd = snapshot.run.spentUsd ?? 0;
        failedNodes = snapshot.nodes
          .filter(node => node.status === 'failed')
          .map(node => node.code);
        if (!['succeeded', 'failed', 'cancelled'].includes(status)) {
          status = 'timeout';
          await call(`/api/runs/${runId}/cancel`, {method: 'POST', body: {}});
        }
      } catch (error) {
        status = 'error';
        errorText = error instanceof Error ? error.message : String(error);
        if (runId && !['succeeded', 'failed', 'cancelled'].includes(status)) {
          try {
            await call(`/api/runs/${runId}/cancel`, {method: 'POST', body: {}});
          } catch {
            // ignore cleanup failure
          }
        }
      }
      const durationMs = Date.now() - taskStart;
      results.push({
        taskId: task.task_id,
        entryPoint: task.entry_point,
        status,
        passed: status === 'succeeded',
        reworkCount,
        spentUsd,
        durationMs,
        runId,
        workflowId,
        error: errorText,
        failedNodes,
        approvedGates,
      });
      console.log(
        `[bench] ${index + 1}/${tasks.length} ${task.task_id}: ${status}, rework ${reworkCount}, $${spentUsd.toFixed(4)}, ${(durationMs / 1000).toFixed(1)}s${errorText ? `, ${errorText}` : ''}`,
      );
    }
  } finally {
    await runtime.stop();
  }

  const meta = {
    model: options.model,
    dataset: options.dataset,
    startedAt,
    durationMs: Date.now() - benchStart,
  };
  const stamp = startedAt.replaceAll(':', '-').replace(/\..+$/, '');
  const jsonPath = join(options.outDir, `humaneval-${stamp}.json`);
  const mdPath = join(options.outDir, `humaneval-${stamp}.md`);
  writeFileSync(
    jsonPath,
    JSON.stringify({meta, options, results}, null, 2),
    'utf8',
  );
  writeFileSync(mdPath, toMarkdown(results, meta), 'utf8');
  console.log(`[bench] report: ${mdPath}`);
  console.log(`[bench] data dir: ${options.dataDir}`);
}

await main();
