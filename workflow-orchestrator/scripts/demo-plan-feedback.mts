/**
 * 方案反馈 + 复杂方案制作 一键演示脚本。
 *
 * 两种用法：
 *
 * 1) 对着已经跑起来的 Web 工作台演示（推荐，不写新数据目录）：
 *      npm start                       # 终端会打印带 token 的完整地址
 *      node --experimental-transform-types scripts/demo-plan-feedback.mts \
 *        --base-url http://127.0.0.1:4190 --token <启动时打印的 token>
 *
 * 2) 独立开一个演示实例（使用独立数据目录 .orchestrator-demo，不与正在运行的服务冲突）：
 *      node --experimental-transform-types scripts/demo-plan-feedback.mts --serve
 *    然后打开打印的地址，切到顶部「方案反馈」页面。
 *
 * 脚本会依次完成：导入复杂规格 → 五维评审 → 结构化反馈 → 返工补丁 → 自动复评，
 * 并把「方案评审与反馈报告」写到 work/ 目录，方便直接交给老师。
 */

import {mkdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {BUILTIN_COMPLEX_SPEC_PRESETS} from '../src/core/complex-presets.ts';
import type {BootstrapSnapshot, WorkflowDetailSnapshot} from '../src/shared/api.ts';
import type {
  PlanReviewReport,
  PlanReviewSnapshot,
  PlanReworkPlan,
} from '../src/shared/types.ts';

interface Target {
  readonly baseUrl: string;
  readonly token: string;
  readonly stop: () => Promise<void>;
}

function readFlag(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) {
    return null;
  }
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : '';
}

async function resolveTarget(): Promise<Target> {
  const baseUrl = readFlag('base-url');
  const token = readFlag('token');
  if (baseUrl !== null && token) {
    return {baseUrl: baseUrl || 'http://127.0.0.1:4190', token, stop: async () => {}};
  }
  if (baseUrl !== null && !token) {
    throw new Error('使用 --base-url 时必须同时提供 --token（见 npm start 打印的地址）');
  }
  const {createOrchestratorRuntime} = await import('../src/server/runtime.ts');
  const serve = process.argv.includes('--serve');
  const dataDir = resolve(
    readFlag('data-dir') || join(process.cwd(), '.orchestrator-demo'),
  );
  const runtime = await createOrchestratorRuntime({
    dataDir,
    port: serve ? 4199 : 0,
    staticDir: serve ? resolve(process.cwd(), 'dist/renderer') : null,
    seedSample: true,
  });
  if (serve) {
    console.log(
      `\n演示实例已启动：${runtime.baseUrl}/?token=${runtime.sessionToken}`,
    );
    console.log('打开上面的地址 → 顶部「方案反馈」查看评审与反馈闭环。按 Ctrl+C 结束。\n');
  }
  return {
    baseUrl: runtime.baseUrl,
    token: runtime.sessionToken,
    stop: async () => {
      await runtime.stop();
    },
  };
}

async function main(): Promise<void> {
  const target = await resolveTarget();
  const headers = {
    Authorization: `Bearer ${target.token}`,
    'Content-Type': 'application/json',
  };
  const call = async <T>(
    path: string,
    init?: {method?: string; body?: unknown},
    expected = 200,
  ): Promise<T> => {
    const res = await fetch(`${target.baseUrl}${path}`, {
      method: init?.method ?? 'GET',
      headers,
      ...(init?.body === undefined ? {} : {body: JSON.stringify(init.body)}),
    });
    const text = await res.text();
    if (res.status !== expected) {
      throw new Error(
        `${init?.method ?? 'GET'} ${path} -> ${res.status}: ${text.slice(0, 400)}`,
      );
    }
    return JSON.parse(text) as T;
  };

  try {
    const bootstrap = await call<BootstrapSnapshot>('/api/bootstrap');
    const workspaceId = bootstrap.workspaces[0]?.id;
    if (!workspaceId) {
      throw new Error('没有可用工作区，请先启动一次服务以初始化示例工程');
    }

    const preset =
      BUILTIN_COMPLEX_SPEC_PRESETS.find(
        item => '--preset' in process.argv ? true : item.id === 'complex-campus-marketplace',
      ) ?? BUILTIN_COMPLEX_SPEC_PRESETS[0]!;
    console.log(`\n=== 1. 复杂方案制作：导入「${preset.nameZh}」 ===`);
    const detail = await call<WorkflowDetailSnapshot>(
      '/api/workflows/import-requirements',
      {
        method: 'POST',
        body: {
          workspaceId,
          title: preset.nameZh,
          markdown: preset.markdown,
          verifyCommand: 'node --test test/all.test.mjs',
          permissionTier: 'supervised',
          customization: {pmAgentMode: 'structural', maxParallelWorkers: 3},
        },
      },
      201,
    );
    const slices = detail.pmReport?.slices ?? [];
    const waves = new Set(slices.map(slice => slice.wave ?? 1));
    console.log(
      `  需求 ${detail.goalSpec.requirements.length} 项，验收 ${detail.goalSpec.acceptanceCriteria.length} 条，`
      + `模块 ${detail.goalSpec.modules?.length ?? 0} 个`,
    );
    console.log(
      `  阶段 2 切片 ${slices.length} 个，并行波次 ${waves.size} 个，节点 ${detail.nodes.length} 个，`
      + `校验错误 ${detail.validation.errorCount} 项`,
    );

    const preview = await call<PlanReviewReport>(
      `/api/workflows/${detail.workflow.id}/plan-review`,
    );
    console.log(`\n=== 2. 五维方案评审（复杂度 ${preview.complexity.tier} / 指数 ${preview.complexity.score}） ===`);
    for (const score of preview.scores) {
      console.log(`  ${score.label.padEnd(12, ' ')} ${String(score.score).padStart(3, ' ')}  ${score.summary}`);
    }
    console.log(
      `  综合 ${preview.overallScore} 分（${preview.grade} 级）· ${preview.verdict} · 评审发现 ${preview.findings.length} 项`,
    );

    const reviewed = await call<PlanReviewSnapshot>(
      `/api/workflows/${detail.workflow.id}/plan-review/snapshot`,
      {
        method: 'POST',
        body: {reviewer: '演示评审员', note: '一键演示：首轮方案评审', adoptFindings: true},
      },
      201,
    );
    console.log(`\n=== 3. 反馈采集：评审发现已转为 ${reviewed.feedback.length} 条结构化反馈 ===`);
    for (const item of reviewed.feedback.slice(0, 5)) {
      console.log(`  [${item.severity}] ${item.target || '-'} ${item.title}`);
    }
    if (reviewed.feedback.length > 5) {
      console.log(`  …… 其余 ${reviewed.feedback.length - 5} 条`);
    }

    const withHuman = await call<PlanReviewSnapshot>(
      `/api/workflows/${detail.workflow.id}/plan-feedback`,
      {
        method: 'POST',
        body: {
          createdBy: '演示评审员',
          items: [
            {
              category: 'custom',
              severity: 'minor',
              target: 'graph',
              title: '建议在方案文档中补充上线回滚预案',
              detail: '人工反馈示例：方案缺少上线失败后的回滚步骤说明。',
              recommendation: '在 P3 验证阶段补充回滚演练任务与验收命令。',
            },
          ],
        },
      },
      201,
    );
    console.log(`  人工反馈已记录，当前反馈总数 ${withHuman.feedback.length} 条`);

    console.log('\n=== 4. 反馈落地：确定性返工补丁 + 自动复评 ===');
    let applied: {snapshot: PlanReviewSnapshot; rework: PlanReworkPlan} | null = null;
    try {
      applied = await call<{snapshot: PlanReviewSnapshot; rework: PlanReworkPlan}>(
        `/api/workflows/${detail.workflow.id}/plan-feedback/apply`,
        {method: 'POST', body: {actor: '演示评审员', autoReview: true}},
      );
    } catch (error) {
      console.log(
        `  该方案质量较高，没有可自动落地的补丁：${error instanceof Error ? error.message : String(error)}`,
      );
      console.log('  可直接在「方案反馈」页面手工改写方案，或换一个更简单的规格演示返工。');
      return;
    }
    for (const operation of applied.rework.operations) {
      console.log(`  · ${operation}`);
    }
    if (applied.rework.manualFeedbackIds.length > 0) {
      console.log(
        `  · ${applied.rework.manualFeedbackIds.length} 条反馈需要人工改写（已保留为「已接受」）`,
      );
    }

    const latest = applied.snapshot.latest;
    const first = applied.snapshot.reviews[0];
    console.log('\n=== 5. 反馈闭环度量 ===');
    console.log(
      `  综合分 ${first?.overallScore ?? '?'} → ${latest?.overallScore ?? '?'}，`
      + `已覆盖需求 ${first?.coverage.coveredRequirements ?? '?'} → ${latest?.coverage.coveredRequirements ?? '?'}`,
    );
    console.log(
      `  反馈 ${applied.snapshot.metrics.total} 条，已落地 ${applied.snapshot.metrics.resolved} 条，`
      + `采纳率 ${Math.round(applied.snapshot.metrics.adoptionRate * 100)}%，`
      + `闭环率 ${Math.round(applied.snapshot.metrics.closureRate * 100)}%`,
    );

    const reportRes = await fetch(
      `${target.baseUrl}/api/workflows/${detail.workflow.id}/plan-review/report`,
      {headers},
    );
    const report = await reportRes.text();
    const outDir = resolve(process.cwd(), 'work');
    mkdirSync(outDir, {recursive: true});
    const outFile = join(outDir, '方案评审与反馈报告.md');
    writeFileSync(outFile, report, 'utf8');
    console.log(`\n=== 6. 报告已导出：${outFile} ===`);
    console.log(
      `\n在工作台「方案反馈」页面可继续查看该方案（工作流 ${detail.workflow.code} · ${detail.workflow.id}）。`,
    );

    if (process.argv.includes('--serve')) {
      console.log('\n按 Ctrl+C 结束演示实例。');
      await new Promise(() => {});
    }
  } finally {
    if (!process.argv.includes('--serve')) {
      await target.stop();
    }
  }
}

await main();
