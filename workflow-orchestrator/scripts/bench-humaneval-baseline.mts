/**
 * HumanEval 基线：同一个模型、同一批任务、同样的隐藏测试，但不经过编排流程
 * （单次 API 调用直接写 solution.py），用于把「流程」的贡献从模型能力中分离出来。
 *
 * 用法（在 workflow-orchestrator 目录）：
 *   node --experimental-transform-types scripts/bench-humaneval-baseline.mts --limit 20 --step 8
 *   # 可选 --pipeline work/benchmarks/humaneval-<stamp>.json 生成对比
 */

import {existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';

interface HumanEvalTask {
  readonly task_id: string;
  readonly prompt: string;
  readonly entry_point: string;
  readonly canonical_solution: string;
  readonly test: string;
}

interface BaselineResult {
  readonly taskId: string;
  readonly entryPoint: string;
  readonly passed: boolean;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly error: string;
}

interface Options {
  readonly dataset: string;
  readonly limit: number;
  readonly offset: number;
  readonly step: number;
  readonly model: string;
  readonly python: string;
  readonly maxTokens: number;
  readonly outDir: string;
  readonly pipeline: string | null;
}

function parseOptions(): Options {
  const argv = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const at = argv.indexOf(name);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const num = (name: string, fallback: number): number => {
    const raw = flag(name);
    const n = raw === undefined ? NaN : Number(raw);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    dataset:
      flag('--dataset') ??
      resolve(import.meta.dirname, 'benchmarks', 'HumanEval.jsonl.gz'),
    limit: Math.max(1, Math.floor(num('--limit', 20))),
    offset: Math.max(0, Math.floor(num('--offset', 0))),
    step: Math.max(1, Math.floor(num('--step', 8))),
    model: flag('--model') ?? 'deepseek-v4-pro',
    python:
      flag('--python') ??
      process.env['BENCH_PYTHON'] ??
      'D:\\ProgramData\\miniconda3\\python.exe',
    maxTokens: Math.max(256, Math.floor(num('--max-tokens', 4096))),
    outDir: flag('--out-dir') ?? resolve(process.cwd(), 'work', 'benchmarks'),
    pipeline: flag('--pipeline') ?? null,
  };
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

function stripFences(text: string): string {
  const fence = /```(?:python|py)?\s*\n([\s\S]*?)```/i.exec(text);
  return (fence ? fence[1]! : text).trim();
}

function hasGatePassed(taskCount: number, passed: number): string {
  return `${passed}/${taskCount}`;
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
    throw new Error(`找不到 Python 解释器：${options.python}`);
  }
  const secretsPath = resolve(import.meta.dirname, '..', '.orchestrator', 'secrets.json');
  const secrets = JSON.parse(readFileSync(secretsPath, 'utf8')) as {
    keys?: Record<string, string>;
  };
  const apiKey = secrets.keys?.['deepseek'];
  if (!apiKey) {
    throw new Error('主配置文件里没有 deepseek 密钥');
  }
  const workDir = mkdtempSync(join(tmpdir(), 'bpq-humaneval-baseline-'));
  mkdirSync(options.outDir, {recursive: true});
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const results: BaselineResult[] = [];
  for (const task of tasks) {
    const taskStart = Date.now();
    const solution = join(workDir, 'solution.py');
    const checker = join(workDir, 'check.py');
    writeFileSync(checker, buildChecker(task), 'utf8');
    let passed = false;
    let exitCode = 1;
    let error = '';
    let inputTokens = 0;
    let outputTokens = 0;
    try {
      const res = await fetch('https://api.deepseek.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: options.model,
          max_tokens: options.maxTokens,
          thinking: {type: 'disabled'},
          messages: [
            {
              role: 'system',
              content:
                'You are a Python 3 coding assistant. Implement the requested function completely and self-contained. Use only the Python standard library. Return only the code of solution.py, with no markdown fences or explanations.',
            },
            {
              role: 'user',
              content: `${task.prompt}\n\nWrite the complete solution.py with imports and the function ${task.entry_point}.`,
            },
          ],
        }),
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`API ${res.status}: ${text.slice(0, 300)}`);
      }
      const payload = JSON.parse(text) as {
        choices?: {message?: {content?: string}}[];
        usage?: {prompt_tokens?: number; completion_tokens?: number};
      };
      const content = payload.choices?.[0]?.message?.content ?? '';
      inputTokens = payload.usage?.prompt_tokens ?? 0;
      outputTokens = payload.usage?.completion_tokens ?? 0;
      writeFileSync(solution, stripFences(content), 'utf8');
      const run = spawnSync(options.python, [checker], {
        cwd: workDir,
        encoding: 'utf8',
        timeout: 60_000,
        windowsHide: true,
      });
      exitCode = run.status ?? 1;
      passed = exitCode === 0;
      if (!passed) {
        error = `${run.stdout ?? ''}\n${run.stderr ?? ''}`.trim().slice(0, 600);
      }
    } catch (err) {
      exitCode = 1;
      error = err instanceof Error ? err.message : String(err);
    }
    const isFlash = options.model.toLowerCase().includes('flash');
    const inputRate = isFlash ? 0.3 : 0.55;
    const outputRate = isFlash ? 1.2 : 2.19;
    const costUsd = Number(
      ((inputTokens * inputRate + outputTokens * outputRate) / 1_000_000).toFixed(6),
    );
    results.push({
      taskId: task.task_id,
      entryPoint: task.entry_point,
      passed,
      exitCode,
      durationMs: Date.now() - taskStart,
      inputTokens,
      outputTokens,
      costUsd,
      error,
    });
    console.log(
      `[baseline] ${results.length}/${tasks.length} ${task.task_id}: ${passed ? 'PASS' : 'FAIL'} (${(Date.now() - taskStart) / 1000}s, $${costUsd.toFixed(4)})`,
    );
  }

  let pipelineSummary: unknown = null;
  if (options.pipeline) {
    const pipeline = JSON.parse(readFileSync(options.pipeline, 'utf8')) as {
      meta?: unknown;
      results?: readonly {
        taskId: string;
        passed: boolean;
        reworkCount: number;
        spentUsd: number;
      }[];
    };
    const baselineById = new Map(results.map(r => [r.taskId, r]));
    const pipelineResults = pipeline.results ?? [];
    pipelineSummary = {
      meta: pipeline.meta,
      pairs: pipelineResults.map(item => ({
        taskId: item.taskId,
        pipelinePassed: item.passed,
        baselinePassed: baselineById.get(item.taskId)?.passed ?? null,
        pipelineRework: item.reworkCount,
        pipelineCostUsd: item.spentUsd,
      })),
      pipelinePassed: pipelineResults.filter(item => item.passed).length,
      baselinePassed: results.filter(item => item.passed).length,
      both: pipelineResults.filter(item => item.passed && baselineById.get(item.taskId)?.passed).length,
      pipelineOnly: pipelineResults.filter(item => item.passed && !baselineById.get(item.taskId)?.passed).length,
      baselineOnly: pipelineResults.filter(item => !item.passed && baselineById.get(item.taskId)?.passed).length,
      neither: pipelineResults.filter(item => !item.passed && !baselineById.get(item.taskId)?.passed).length,
    };
  }
  const passedCount = results.filter(item => item.passed).length;
  const totalCost = results.reduce((sum, item) => sum + item.costUsd, 0);
  const meta = {
    model: options.model,
    dataset: options.dataset,
    startedAt,
    durationMs: Date.now() - started,
  };
  const stamp = startedAt.replaceAll(':', '-').replace(/\..+$/, '');
  const jsonPath = join(options.outDir, `humaneval-baseline-${stamp}.json`);
  const mdPath = join(options.outDir, `humaneval-baseline-${stamp}.md`);
  writeFileSync(
    jsonPath,
    JSON.stringify({meta, options, results, pipelineSummary}, null, 2),
    'utf8',
  );
  const lines = [
    '# HumanEval 单次调用基线',
    '',
    `- 模型：\`${options.model}\``,
    `- 通过：${hasGatePassed(results.length, passedCount)}，总费用：$${totalCost.toFixed(4)}`,
    '',
    '| 任务 | 结果 | 耗时(s) | 费用(USD) |',
    '| --- | --- | --- | --- |',
    ...results.map(item =>
      `| ${item.taskId} | ${item.passed ? 'PASS' : 'FAIL'} | ${(item.durationMs / 1000).toFixed(1)} | ${item.costUsd.toFixed(4)} |`,
    ),
    '',
  ];
  if (pipelineSummary) {
    lines.push('## 与编排流程对比', '');
    lines.push('```json', JSON.stringify(pipelineSummary, null, 2), '```', '');
  }
  writeFileSync(mdPath, lines.join('\n'), 'utf8');
  console.log(`[baseline] pass ${passedCount}/${results.length}, cost $${totalCost.toFixed(4)}`);
  console.log(`[baseline] report: ${mdPath}`);
}

await main();
