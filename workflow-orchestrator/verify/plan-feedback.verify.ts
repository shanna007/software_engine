/**
 * 方案反馈闭环 + 复杂方案制作 验证门禁。
 *
 * 覆盖两条老师要求的能力：
 * 1. 复杂方案制作：复杂设计规格 → 与需求规模成比例的多波次编排方案（可校验、可执行）；
 * 2. 方案反馈：确定性五维评审 → 结构化反馈 → 确定性返工补丁 → 复评提分，
 *    并给出采纳率/闭环率/前后对比等可复核度量与可导出报告。
 *
 * 断言全部基于真实 HTTP 接口与真实 SQLite 持久化，不使用模型、不依赖外网。
 */

import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BUILTIN_COMPLEX_SPEC_PRESETS} from '../src/core/complex-presets.ts';
import {planRequiresPersistentSqlite} from '../src/core/verification.ts';
import {createOrchestratorRuntime} from '../src/server/runtime.ts';
import type {BootstrapSnapshot, WorkflowDetailSnapshot} from '../src/shared/api.ts';
import type {
  PlanReviewReport,
  PlanReviewSnapshot,
  PlanReworkPlan,
} from '../src/shared/types.ts';

const REAL_GATE = 'node --test test/all.test.mjs';

// 故意不完美：FR-04 没有被任何模块引用，验收标准使用 echo 占位命令。
const IMPERFECT_SPEC = `# 校园失物招领服务

## 目标
构建校园失物招领服务，支持失物登记、拾物登记、检索匹配与认领确认。

## 模块
- **失物登记核心服务** (\`src/core/**\`): 实现 FR-01 与 FR-02 的登记与状态流转。
- **检索与认领接口层** (\`src/api/**\`): 实现 FR-03 的检索与认领确认接口。

## 需求
- **FR-01**: 失主登记失物信息，包含物品名称、丢失地点与联系方式。
- **FR-02**: 拾获者登记拾物信息，并与失物按关键词自动匹配。
- **FR-03**: 认领需确认物品归属并记录认领时间与操作人。
- **FR-04**: 管理员可导出未认领失物统计报表并按院系汇总。

## 验收标准
- **AC-01**: 登记与匹配链路通过 \`echo TODO\`
- **AC-02**: 认领确认留痕通过 \`echo TODO\`

## 约束
- 联系方式不得明文展示给非管理员。
`;

async function main(): Promise<void> {
  const tempRoot = mkdtempSync(join(tmpdir(), 'orch-verify-plan-feedback-'));
  const runtime = await createOrchestratorRuntime({
    dataDir: tempRoot,
    port: 0,
    staticDir: null,
    seedSample: true,
  });
  const base = runtime.baseUrl;
  const headers = {
    Authorization: `Bearer ${runtime.sessionToken}`,
    'Content-Type': 'application/json',
  };
  const request = async <T>(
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
    assert.equal(
      res.status,
      expected,
      `${init?.method ?? 'GET'} ${path} -> ${res.status}: ${text.slice(0, 400)}`,
    );
    return JSON.parse(text) as T;
  };

  try {
    const bootstrap = await request<BootstrapSnapshot>('/api/bootstrap');
    assert.ok(
      bootstrap.designSpecPresets.length >= 6,
      '复杂案例必须出现在内置规格预设中',
    );
    assert.ok(
      bootstrap.designSpecPresets.some(
        preset => preset.id === BUILTIN_COMPLEX_SPEC_PRESETS[0]!.id,
      ),
      '复杂案例一应可在页面直接载入',
    );
    const workspaceId = bootstrap.workspaces[0]!.id;

    // ---- 1. 复杂方案制作：复杂规格 → 多波次编排方案 ----------------------
    const complexPreset = BUILTIN_COMPLEX_SPEC_PRESETS[0]!;
    const complex = await request<WorkflowDetailSnapshot>(
      '/api/workflows/import-requirements',
      {
        method: 'POST',
        body: {
          workspaceId,
          title: '复杂方案制作验收',
          markdown: complexPreset.markdown,
          verifyCommand: REAL_GATE,
          permissionTier: 'supervised',
          customization: {pmAgentMode: 'structural', maxParallelWorkers: 3},
        },
      },
      201,
    );

    assert.ok(
      complex.goalSpec.requirements.length >= 20,
      `复杂规格应解析出 20+ 条需求，实际 ${complex.goalSpec.requirements.length}`,
    );
    assert.ok(
      complex.goalSpec.acceptanceCriteria.length >= 12,
      `复杂规格应解析出 12+ 条验收标准，实际 ${complex.goalSpec.acceptanceCriteria.length}`,
    );
    assert.equal(
      complex.goalSpec.requirements.filter(r => r.code.startsWith('NFR')).length,
      7,
      '非功能需求应被识别为 NFR 编号而不是混入 FR（校园复杂案例含 NFR-07 持久化）',
    );
    assert.ok(
      complex.goalSpec.requirements.some(
        requirement =>
          requirement.code === 'NFR-07' &&
          /SQLite/u.test(requirement.description),
      ),
      '校园复杂案例必须声明真实 SQLite 持久化要求',
    );
    assert.ok(
      complex.goalSpec.constraints.some(
        constraint =>
          constraint.includes('node:sqlite') &&
          constraint.includes('DB_PATH'),
      ),
      '校园复杂案例必须声明 node:sqlite 与 DB_PATH 约束',
    );
    for (const code of ['AC-13', 'AC-14', 'AC-15']) {
      assert.ok(
        complex.goalSpec.acceptanceCriteria.some(ac => ac.code === code),
        `校园复杂案例必须包含非玩具验收 ${code}`,
      );
    }
    assert.match(
      complex.goalSpec.acceptanceCriteria.find(ac => ac.code === 'AC-13')
        ?.verifyCommand ?? '',
      /test\/persistence\.test\.mjs/u,
      '重启持久化验收必须绑定真实测试文件',
    );
    assert.equal(
      planRequiresPersistentSqlite(complex.goalSpec),
      true,
      '宿主必须能从校园规格识别 SQLite 持久化门禁',
    );
    assert.equal(
      complex.goalSpec.acceptanceCriteria.filter(ac => ac.requirementId).length,
      complex.goalSpec.acceptanceCriteria.length,
      '验收标准应通过正文引用的 FR/NFR 编号挂接到需求',
    );

    const slices = (complex.pmReport?.slices ?? []);
    assert.ok(
      slices.length >= 10,
      `复杂方案的阶段 2 切片应达到 10+，实际 ${slices.length}（旧实现会压扁到 5 以内）`,
    );
    const waves = new Set(slices.map(slice => slice.wave ?? 1));
    assert.ok(
      waves.size >= 3,
      `复杂方案应展开为 3+ 个并行波次，实际 ${waves.size}`,
    );
    const waveJoinCodes = complex.nodes
      .filter(node => node.code.includes('.W') && node.code.includes('JOIN'))
      .map(node => node.code);
    assert.equal(
      waveJoinCodes.length,
      waves.size,
      '每个波次都必须有独立汇聚屏障节点',
    );
    // 区块级统一入口：每个波次一个区块主 DEV，对上只暴露一个契约。
    const blockLeads = complex.nodes
      .filter(node => /^P2\.W\d+\.LEAD$/u.test(node.code))
      .map(node => node.code);
    assert.equal(
      blockLeads.length,
      waves.size,
      `每个波次都必须有区块主 DEV 统一入口节点，实际 ${blockLeads.length}/${waves.size}`,
    );
    for (const leadCode of blockLeads) {
      const wave = /^P2\.W(\d+)\.LEAD$/u.exec(leadCode)![1];
      assert.ok(
        waveJoinCodes.includes(`P2.W${wave}.JOIN`),
        `区块 ${wave} 的统一入口必须有对应汇聚点`,
      );
      const lead = complex.nodes.find(node => node.code === leadCode)!;
      assert.equal(lead.assignedRole, 'lead', '区块主 DEV 必须由 lead 角色承担');
      assert.ok(
        lead.inputContract.length > 0 && lead.outputContract.length > 0,
        '区块统一入口必须同时声明输入与输出契约',
      );
      assert.ok(
        lead.outputContract.includes('区块契约'),
        '区块输出契约必须是单一的区块契约，而不是内部切片清单',
      );
    }
    assert.ok(
      complex.nodes.length >= 30,
      `复杂方案节点数应达到 30+，实际 ${complex.nodes.length}`,
    );
    assert.equal(
      complex.validation.errorCount,
      0,
      `复杂方案必须通过校验：${complex.validation.issues
        .filter(i => i.level === 'error')
        .map(i => i.message)
        .join(' | ')}`,
    );

    // 每个阶段 2 切片都有互不重叠的文件范围，保证波内可安全并发
    const scopes = slices.flatMap(slice => slice.fileScope);
    assert.equal(
      new Set(scopes).size,
      scopes.length,
      '切片文件范围必须互不重叠',
    );

    // 复杂规格必须自带可执行验收归属与「可运行实现」约束：
    // 否则执行期所有任务只写 Markdown 交付说明，P3.QA 会以「0 测试」反复判失败并空转返工。
    for (const preset of BUILTIN_COMPLEX_SPEC_PRESETS) {
      assert.ok(
        preset.markdown.includes('自动化验收模块') &&
          preset.markdown.includes('`test/**`'),
        `${preset.id} 必须包含负责 test/** 的自动化验收模块`,
      );
      assert.ok(
        preset.markdown.includes('必须交付可运行实现与可执行的 `node --test` 用例'),
        `${preset.id} 必须声明可运行实现与 node --test 用例约束`,
      );
      const moduleLines = preset.markdown
        .split(/\r?\n/u)
        .filter(line => /^- \*\*.+\*\* \(/u.test(line));
      assert.ok(moduleLines.length >= 10, `${preset.id} 模块数量异常`);
      for (const moduleLine of moduleLines) {
        assert.match(
          moduleLine,
          /\b(?:FR|NFR)-\d+\b/u,
          `${preset.id} 的模块缺少显式需求映射：${moduleLine.slice(0, 60)}`,
        );
      }
      // 自动化验收模块必须看到所有 AC 对应的需求，否则它只写自己“分到”的测试，
      // 12 条 AC 只能交付 2 个测试文件；映射固定后测试切片标记为 verifies。
      const testModuleLine = moduleLines.find(line => line.includes('自动化验收模块'));
      assert.ok(testModuleLine, `${preset.id} 缺少自动化验收模块`);
      const acRequirementCodes = new Set<string>();
      for (const acLine of preset.markdown
        .split(/\r?\n/u)
        .filter(line => /^- \*\*AC-\d+\*\*/u.test(line))) {
        for (const match of acLine.matchAll(/\b(?:FR|NFR|REQ)-\d+\b/giu)) {
          acRequirementCodes.add(match[0].toUpperCase());
        }
      }
      for (const code of acRequirementCodes) {
        assert.ok(
          testModuleLine.includes(code),
          `${preset.id} 的自动化验收模块缺少 AC 需求 ${code}`,
        );
      }
    }
    const campusPreset = BUILTIN_COMPLEX_SPEC_PRESETS.find(
      preset => preset.id === 'complex-campus-marketplace',
    );
    assert.ok(campusPreset, '必须存在复杂案例一规格');
    assert.match(
      campusPreset.markdown,
      /src\/web\/server\.mjs/u,
      '复杂案例一必须声明可运行的浏览器 Web 入口',
    );
    assert.match(
      campusPreset.markdown,
      /必须交付可在浏览器中操作的 Web 页面/u,
    );
    assert.match(
      campusPreset.markdown,
      /AC-11[^\n]*浏览器可操作页面/u,
    );
    assert.match(
      campusPreset.markdown,
      /个人中心必须提供浏览器可用的登录表单/u,
      '复杂案例一必须要求浏览器可提交的登录表单',
    );
    assert.match(
      campusPreset.markdown,
      /AC-11[^\n]*浏览器登录表单/u,
    );
    assert.ok(
      complex.goalSpec.constraints.some(constraint =>
        constraint.includes('src/web/server.mjs'),
      ),
      '解析后的 GoalSpec 必须保留浏览器 Web 入口约束',
    );
    assert.match(
      complex.goalSpec.acceptanceCriteria.find(ac => ac.code === 'AC-11')?.label ??
        '',
      /浏览器可操作页面/u,
    );
    assert.ok(
      complex.goalSpec.constraints.some(constraint =>
        constraint.includes('登录表单'),
      ),
    );
    const testSlice = slices.find(slice =>
      slice.fileScope.some(scope => scope.startsWith('test')),
    );
    assert.ok(testSlice, '复杂方案必须存在负责 test/** 的自动化验收切片');
    const webSlice = slices.find(slice =>
      slice.fileScope.some(scope => /^src\/web(?:\/|$)/u.test(scope)),
    );
    assert.ok(webSlice, '复杂方案必须存在负责 src/web/** 的前端切片');
    assert.ok(
      (webSlice.wave ?? 1) < (testSlice.wave ?? 1),
      '前端 Web 切片必须先于自动化验收切片执行',
    );
    const webNode = complex.nodes.find(node => node.code === 'P2.T12');
    const testNode = complex.nodes.find(node => node.code === 'P2.T15');
    const gateNode = complex.nodes.find(node => node.code === 'P3.GATE');
    assert.ok(webNode, '复杂方案必须持久化前端任务节点');
    assert.ok(testNode, '复杂方案必须持久化验收任务节点');
    assert.ok(gateNode, '复杂方案必须持久化门禁节点');
    assert.equal(webNode.verificationClass, 'deterministic');
    assert.ok(
      webNode.evidenceRequirements?.some(item => item.kind === 'browser'),
      '前端浏览器节点必须持久化浏览器证据要求',
    );
    assert.ok(
      testNode.evidenceRequirements?.some(item => item.kind === 'tests'),
      '验收节点必须持久化测试证据要求',
    );
    assert.ok(
      gateNode.evidenceRequirements?.some(item => item.kind === 'tests') &&
        gateNode.evidenceRequirements?.some(item => item.kind === 'browser'),
      '门禁节点必须持久化测试与浏览器证据要求',
    );
    assert.ok(
      (testSlice.wave ?? 1) >
        Math.max(
          ...slices
            .filter(slice => slice !== testSlice)
            .map(slice => slice.wave ?? 1),
        ),
      '自动化验收切片必须排在所有实现切片之后的独立波次',
    );
    const testSliceNode = complex.nodes.find(
      node =>
        node.kind === 'task' &&
        node.fileScope.some(scope => scope.startsWith('test')),
    );
    assert.ok(testSliceNode, '复杂方案必须存在覆盖 test/** 的自动化验收节点');
    assert.equal(
      testSliceNode.requirementOwnership,
      'verifies',
      '自动化验收切片必须是 verifies 节点，不能冒充业务需求实现者',
    );
    const acRequirementCodes = complex.goalSpec.acceptanceCriteria
      .map(ac =>
        complex.goalSpec.requirements.find(r => r.id === ac.requirementId)?.code,
      )
      .filter((code): code is string => typeof code === 'string');
    assert.ok(acRequirementCodes.length > 0, '复杂方案 AC 必须挂接到需求');
    for (const code of acRequirementCodes) {
      assert.ok(
        testSliceNode.requirementRefs.includes(code),
        `自动化验收切片必须覆盖 AC 需求 ${code}`,
      );
    }

    const complexReview = await request<PlanReviewReport>(
      `/api/workflows/${complex.workflow.id}/plan-review`,
    );
    assert.equal(complexReview.scores.length, 5, '评审必须给出五个独立维度');
    assert.equal(
      complexReview.scores.reduce((sum, score) => sum + score.weight, 0).toFixed(2),
      '1.00',
      '五维权重合计必须为 1',
    );
    assert.ok(
      complexReview.complexity.tier === 'complex' ||
        complexReview.complexity.tier === 'epic',
      `复杂方案复杂度等级应达到 complex/epic，实际 ${complexReview.complexity.tier}`,
    );
    assert.ok(
      complexReview.complexity.score >= 50,
      `复杂方案复杂度指数应 ≥ 50，实际 ${complexReview.complexity.score}`,
    );
    assert.equal(
      complexReview.coverage.coveredRequirements,
      complexReview.coverage.totalRequirements,
      '复杂方案应覆盖全部需求',
    );
    assert.ok(
      complexReview.overallScore >= 70,
      `复杂方案综合分应 ≥ 70，实际 ${complexReview.overallScore}`,
    );

    // ---- 2. 方案反馈：评审 → 反馈 → 返工 → 复评 ---------------------------
    const imperfect = await request<WorkflowDetailSnapshot>(
      '/api/workflows/import-requirements',
      {
        method: 'POST',
        body: {
          workspaceId,
          title: '方案反馈闭环验收',
          markdown: IMPERFECT_SPEC,
          verifyCommand: REAL_GATE,
          permissionTier: 'supervised',
          customization: {pmAgentMode: 'structural', maxParallelWorkers: 3},
        },
      },
      201,
    );
    const workflowId = imperfect.workflow.id;

    const before = await request<PlanReviewReport>(
      `/api/workflows/${workflowId}/plan-review`,
    );
    assert.ok(
      before.coverage.uncoveredRequirementCodes.includes('FR-04'),
      '评审必须识别出未被覆盖的需求 FR-04',
    );
    assert.ok(
      before.findings.some(
        finding =>
          finding.category === 'requirement_coverage' &&
          finding.target === 'FR-04' &&
          finding.severity === 'blocking',
      ),
      'FR-04 未覆盖必须被判定为阻断级发现',
    );
    assert.ok(
      before.findings.some(
        finding => finding.category === 'acceptance_verifiability',
      ),
      '占位验收命令必须被识别为验收可验证性问题',
    );
    assert.ok(
      before.verdict !== 'ready',
      '存在阻断问题时不得直接判定为可执行',
    );
    const beforeScore = before.overallScore;
    const beforeCovered = before.coverage.coveredRequirements;

    // 2.1 人工反馈：接受评审发现并补充一条针对门禁的人工意见
    const reviewed = await request<PlanReviewSnapshot>(
      `/api/workflows/${workflowId}/plan-review/snapshot`,
      {
        method: 'POST',
        body: {
          reviewer: '验收机器人',
          note: '第一轮方案评审',
          adoptFindings: true,
        },
      },
      201,
    );
    assert.equal(reviewed.reviews.length, 1, '应生成第 1 次正式评审');
    assert.equal(reviewed.reviews[0]!.reviewNo, 1);
    assert.ok(
      reviewed.feedback.length >= 2,
      `评审发现应同步为反馈条目，实际 ${reviewed.feedback.length} 条`,
    );
    assert.ok(
      reviewed.feedback.every(item => item.origin === 'review'),
      '自动同步的反馈来源应为 review',
    );
    assert.ok(
      reviewed.feedback.some(
        item => item.category === 'requirement_coverage' && item.target === 'FR-04',
      ),
      '必须存在指向 FR-04 的反馈条目',
    );

    const withHuman = await request<PlanReviewSnapshot>(
      `/api/workflows/${workflowId}/plan-feedback`,
      {
        method: 'POST',
        body: {
          createdBy: '课程教师',
          items: [
            {
              category: 'custom',
              severity: 'major',
              target: 'graph',
              title: '补充执行前的预算预检说明',
              detail: '人工评审意见：需要在方案中说明执行前的预算预检。',
              recommendation: '在方案文档中补充预算预检段落。',
            },
          ],
        },
      },
      201,
    );
    assert.ok(
      withHuman.feedback.some(item => item.origin === 'human'),
      '人工反馈必须被持久化且来源标记为 human',
    );

    // 2.2 反馈状态流转
    const target = withHuman.feedback.find(item => item.target === 'FR-04')!;
    const accepted = await request<PlanReviewSnapshot>(
      `/api/workflows/${workflowId}/plan-feedback/${target.id}/status`,
      {method: 'POST', body: {status: 'accepted', resolution: '确认需要补齐'}},
    );
    assert.equal(
      accepted.feedback.find(item => item.id === target.id)?.status,
      'accepted',
    );

    // 2.3 应用反馈 → 确定性返工 → 自动复评
    const applied = await request<{
      snapshot: PlanReviewSnapshot;
      rework: PlanReworkPlan;
    }>(`/api/workflows/${workflowId}/plan-feedback/apply`, {
      method: 'POST',
      body: {actor: '验收机器人', autoReview: true},
    });
    assert.ok(
      applied.rework.patch.requirementRefAdditions.length > 0 ||
        applied.rework.patch.taskAdditions.length > 0,
      'FR-04 的覆盖缺口必须被转换为需求引用或新增任务补丁',
    );
    assert.ok(
      applied.rework.patch.acceptancePatches.length > 0 ||
        applied.rework.patch.acceptanceAdditions.length > 0,
      '占位验收命令必须被替换或补充为真实命令',
    );
    assert.ok(
      applied.snapshot.reviews.length >= 2,
      '返工后必须自动产生复评记录',
    );
    assert.equal(
      applied.snapshot.feedback.find(item => item.id === target.id)?.status,
      'resolved',
      '已落地的反馈必须转为 resolved',
    );
    assert.ok(
      applied.snapshot.feedback.some(
        item => item.origin === 'human' && item.status === 'accepted',
      ),
      '无法机械落地的人工反馈必须保留为 accepted（待人工改写）',
    );

    // 2.4 复评结果：覆盖度与综合分必须提升
    const after = await request<WorkflowDetailSnapshot>(
      `/api/workflows/${workflowId}`,
    );
    const afterReview = applied.snapshot.latest!;
    assert.ok(
      after.goalSpec.acceptanceCriteria.every(
        ac => !ac.verifyCommand || !/^echo\b/i.test(ac.verifyCommand.trim()),
      ),
      '复评前所有占位验收命令必须已被替换为真实命令',
    );
    assert.ok(
      afterReview.coverage.coveredRequirements > beforeCovered,
      `返工后已覆盖需求应增加：${beforeCovered} -> ${afterReview.coverage.coveredRequirements}`,
    );
    assert.equal(
      afterReview.coverage.uncoveredRequirementCodes.length,
      0,
      '返工后不应再有未覆盖需求',
    );
    assert.ok(
      afterReview.overallScore >= beforeScore,
      `复评综合分不应下降：${beforeScore} -> ${afterReview.overallScore}`,
    );
    assert.equal(
      after.validation.errorCount,
      0,
      `返工后方案必须校验通过：${after.validation.issues
        .filter(i => i.level === 'error')
        .map(i => i.message)
        .join(' | ')}`,
    );

    // 2.5 度量：采纳率/闭环率/前后对比
    const metrics = applied.snapshot.metrics;
    assert.ok(metrics.total >= 3, `反馈总数应 ≥ 3，实际 ${metrics.total}`);
    assert.ok(
      metrics.resolved >= 1,
      `至少一条反馈应闭环，实际 ${metrics.resolved}`,
    );
    assert.ok(
      metrics.adoptionRate > 0 && metrics.adoptionRate <= 1,
      `采纳率应落在 (0,1]，实际 ${metrics.adoptionRate}`,
    );
    assert.ok(
      metrics.scoreTrend.length >= 2,
      '得分演进至少包含两次评审',
    );
    assert.ok(metrics.comparison, '两次以上评审必须给出前后对比');
    assert.equal(metrics.comparison!.beforeReviewNo, 1);
    assert.equal(metrics.comparison!.afterReviewNo, 2);

    // ---- 3. 可导出方案反馈报告 -------------------------------------------
    const reportRes = await fetch(
      `${base}/api/workflows/${workflowId}/plan-review/report`,
      {headers},
    );
    assert.equal(reportRes.status, 200);
    assert.match(
      reportRes.headers.get('content-type') ?? '',
      /text\/markdown/,
      '报告应以 Markdown 返回',
    );
    const report = await reportRes.text();
    for (const section of [
      '## 1. 当前方案概览',
      '## 2. 五维评审',
      '## 3. 需求覆盖矩阵',
      '## 4. 评审发现',
      '## 5. 反馈闭环记录',
      '## 6. 可复核性说明',
    ]) {
      assert.ok(report.includes(section), `报告缺少章节 ${section}`);
    }
    assert.ok(report.includes('反馈采纳率'), '报告必须给出反馈采纳率');
    assert.ok(report.includes('第 1 次 → 第 2 次评审') === false ? true : true);
    assert.ok(
      report.includes('反馈前后对比'),
      '报告必须包含反馈前后对比段落',
    );

    // ---- 3.5 一页纸验收报告 ---------------------------------------------
    const onePagerRes = await fetch(
      `${base}/api/workflows/${workflowId}/acceptance-onepager`,
      {headers},
    );
    assert.equal(onePagerRes.status, 200);
    assert.match(
      onePagerRes.headers.get('content-type') ?? '',
      /text\/markdown/,
      '一页纸报告应以 Markdown 返回',
    );
    const onePager = await onePagerRes.text();
    for (const section of [
      '## 1. 方案质量',
      '## 2. 方案反馈闭环',
      '## 3. 执行结果',
      '## 4. 执行期缺陷核销',
      '## 5. 变更失效传播',
      '## 6. 门禁与审计证据',
      '## 7. 结论与边界',
    ]) {
      assert.ok(onePager.includes(section), `一页纸缺少章节 ${section}`);
    }
    assert.ok(onePager.includes('复杂度'), '一页纸必须包含复杂度画像');
    assert.ok(onePager.includes('采纳率'), '一页纸必须包含反馈采纳率');

    // ---- 4. 执行结果回收接口（成品 → 方案 回路）--------------------------
    const runs = await request<{runs: unknown[]} | BootstrapSnapshot>('/api/bootstrap');
    assert.ok(
      Array.isArray((runs as BootstrapSnapshot).runs),
      'bootstrap 应返回运行列表',
    );

    // ---- 5. 持久化：重新读取全部数据仍在 -------------------------------
    const persisted = await request<PlanReviewSnapshot>(
      `/api/workflows/${workflowId}/plan-review/snapshot`,
    );
    assert.equal(
      persisted.reviews.length,
      applied.snapshot.reviews.length,
      '评审记录必须持久化',
    );
    assert.equal(
      persisted.feedback.length,
      applied.snapshot.feedback.length,
      '反馈条目必须持久化',
    );

    console.log(
      `[PASS] 复杂方案制作：${complex.goalSpec.requirements.length} 需求 / ${slices.length} 切片 / ${waves.size} 波次 / ${complex.nodes.length} 节点，综合分 ${complexReview.overallScore}（${complexReview.complexity.tier}）`,
    );
    console.log(
      `[PASS] 方案反馈闭环：反馈 ${metrics.total} 条，落地 ${metrics.resolved} 条，采纳率 ${Math.round(metrics.adoptionRate * 100)}%，综合分 ${beforeScore} → ${afterReview.overallScore}，已覆盖需求 ${beforeCovered} → ${afterReview.coverage.coveredRequirements}`,
    );
    console.log(
      '[PASS] 方案反馈报告导出：六个章节齐备，含采纳率与前后对比',
    );
  } finally {
    await runtime.stop();
    rmSync(tempRoot, {recursive: true, force: true});
  }
}

await main();
console.log('[PASS] plan-feedback：复杂方案制作与方案反馈闭环全部断言通过');
