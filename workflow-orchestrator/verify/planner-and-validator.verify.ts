import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseRequirementsMarkdown} from '../src/core/spec-parser.ts';
import {BUILTIN_DESIGN_SPEC_PRESETS} from '../src/core/presets.ts';
import {exportWorkflowPlan} from '../src/core/pm-planner.ts';
import {hasForwardCycle} from '../src/core/twin-graph.ts';
import {computeCapabilityHealthProfile} from '../src/core/telemetry.ts';
import type {GoalSpec, NodeAttemptRecord, PmDecompositionReport} from '../src/shared/types.ts';
import {CognitiveConsolidator} from '../src/engines/dreaming.ts';
import {ensureProjectScaffoldScopes, WorkflowPlannerEngine} from '../src/engines/planner.ts';
import {OrchestratorStore} from '../src/store/database.ts';

function run(): void {
  const tempRoot = mkdtempSync(join(tmpdir(), 'orch-verify-planner-'));
  const store = new OrchestratorStore(join(tempRoot, 'planner.sqlite'));

  try {
    const webGoal = {
      title: '网页番茄钟', goal: 'React 浏览器端应用', rawMarkdown: '', constraints: [],
    } as unknown as GoalSpec;
    const scaffoldSlice = {
      code: 'P2.UI', executorKind: 'agent', assignedRole: 'worker',
      fileScope: ['index.html'], rationale: '建立前端入口',
    };
    const unownedCore = ensureProjectScaffoldScopes(webGoal, {
      slices: [scaffoldSlice],
    } as unknown as PmDecompositionReport);
    assert.ok(unownedCore.slices[0]!.fileScope.includes('src/core/**'),
      'web scaffold ownership must cover otherwise-unowned core modules');
    const ownedCore = ensureProjectScaffoldScopes(webGoal, {
      slices: [scaffoldSlice, {
        ...scaffoldSlice, code: 'P2.CORE', fileScope: ['src/core/**'],
      }],
    } as unknown as PmDecompositionReport);
    assert.ok(!ownedCore.slices[0]!.fileScope.includes('src/core/**'),
      'the scaffold slice must not overlap a core module slice that already owns src/core/**');

    const ws = store.createWorkspace({
      name: 'Verify Repo',
      rootPath: join(tempRoot, 'repo'),
      defaultBranch: 'main',
      verifyCommand: 'node -e "process.exit(0)"',
    });

    const events: string[] = [];
    const planner = new WorkflowPlannerEngine(store, type => {
      events.push(type);
    });

    const markdown = [
      '# Order Reconciliation Service',
      '',
      '## Goal',
      'Automate ledger ingestion, anomaly detection, and audit report export.',
      '',
      '## Inputs',
      '- Settlement CSV feed',
      '- Tax rule table',
      '',
      '## Functional Requirements',
      '- FR-01: Parse incoming settlement batches idempotently.',
      '- FR-02: Route high-value variances to extended compliance check.',
      '- FR-03: Export signed reconciliation summary.',
      '',
      '## Acceptance Criteria',
      '- AC-01: Zero unhandled duplicate entries across rerun.',
      '- AC-02: Verification gate exits 0 with audit record persisted.',
      '',
      '## Assumptions',
      '- Settlement timestamps arrive in UTC.',
    ].join('\n');

    // Localized prose must preserve the original parser's layer and verification semantics.
    const presetLayers = [
      ['contract', 'backend', 'frontend', 'frontend'],
      ['backend', 'frontend', 'security', 'frontend'],
      ['data', 'backend', 'integration'],
    ];
    BUILTIN_DESIGN_SPEC_PRESETS.forEach((preset, index) => {
      const parsed = parseRequirementsMarkdown({workflowId: 'localized-preset', rawMarkdown: preset.markdown});
      assert.deepEqual(parsed.modules?.map(module => module.layer), presetLayers[index]);
      assert.equal(parsed.requirements.length, index === 2 ? 4 : 5);
      assert.ok(parsed.requirements.every(requirement => requirement.priority === 'must'));
      assert.equal(parsed.acceptanceCriteria.length, 3);
      assert.match(parsed.acceptanceCriteria[0]!.verifyCommand!, /^echo /);
      assert.ok(parsed.modules?.every(module => module.artifacts.length > 0));
    });

    // 1. Parse Requirements Document -> GoalSpec -> WBS + Twin-Graph
    const imported = planner.importRequirements({
      workspaceId: ws.id,
      markdown,
      verifyCommand: 'node -e "process.exit(0)"',
      permissionTier: 'supervised',
      maxReworkIterations: 2,
    });

    assert.equal(imported.goalSpec.requirements.length, 3);
    assert.equal(imported.goalSpec.acceptanceCriteria.length, 2);
    assert.ok(
      imported.goalSpec.assumptions.some(a => a.source === 'doc'),
      'Expected doc-tagged assumption from PRD',
    );
    assert.ok(
      imported.nodes.some(n => n.kind === 'phase_container'),
      'Expected hierarchical phase containers',
    );
    assert.ok(
      imported.nodes.every(
        n => n.kind === 'phase_container' || n.planningRationale.length > 0,
      ),
      'Every non-container node must carry a Planning Rationale',
    );
    assert.equal(imported.validation.valid, true);
    const integrityNode = imported.nodes.find(n => n.code === 'P2.INT');
    assert.equal(integrityNode?.kind, 'selfcheck');
    assert.equal(integrityNode?.executorKind, 'control');
    assert.ok(imported.edges.some(edge => edge.targetNodeId === integrityNode?.id &&
      edge.kind === 'dep'), 'P2.INT must run after the Phase 2 integration checkpoint');
    assert.ok(imported.edges.some(edge => edge.sourceNodeId === integrityNode?.id &&
      edge.kind === 'pass' && imported.nodes.find(n => n.id === edge.targetNodeId)?.code === 'P3.GATE'),
    'P3.GATE must be blocked until project structure preflight passes');
    assert.ok(imported.edges.some(edge => edge.sourceNodeId === integrityNode?.id &&
      edge.kind === 'fail' && imported.nodes.find(n => n.id === edge.targetNodeId)?.code === 'P3.RST'),
    'project structure failures must enter bounded targeted recovery');
    const gateNode = imported.nodes.find(n => n.code === 'P3.GATE');
    const selfCheckNode = imported.nodes.find(n => n.code === 'P3.SC');
    assert.equal(gateNode?.capabilityId, 'tool:shell');
    assert.equal(gateNode?.executorKind, 'tool');
    assert.equal(selfCheckNode?.capabilityId, 'control:plane');
    assert.equal(selfCheckNode?.executorKind, 'control');

    const attempt = (
      nodeCode: string,
      index: number,
      executorKind: NodeAttemptRecord['executorKind'] = 'tool',
    ): NodeAttemptRecord => ({
      id: `telemetry-${nodeCode}-${index}`,
      runId: 'telemetry-run',
      nodeId: `node-${nodeCode}`,
      nodeCode,
      attemptNumber: index + 1,
      executorKind,
      capabilityId: 'tool:shell',
      model: '',
      status: 'failed',
      exitCode: 1,
      durationSec: 1,
      inputSnapshotJson: '{}',
      outputSummary: '',
      errorMessage: 'npm run build && npm test exited with code 1',
      sessionId: null,
      startedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      finishedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index + 1)).toISOString(),
      gatePassed: false,
      gateOutput: 'project verification failed',
    });
    const shellCapability = store.listCapabilities().find(c => c.id === 'tool:shell');
    assert.ok(shellCapability);
    const projectFailures = [
      ...[0, 1, 2].map(i => attempt('P3.GATE', i)),
      ...[0, 1, 2].map(i => attempt('P3.SC', i)),
    ];
    const projectFailureHealth = computeCapabilityHealthProfile(shellCapability, projectFailures);
    assert.equal(projectFailureHealth.recentFailureCount, 0);
    assert.equal(projectFailureHealth.circuitState, 'closed');

    const executorFailures = [0, 1, 2].map(i => ({
      ...attempt('TOOL.RUN', i),
      gatePassed: undefined,
      gateOutput: undefined,
      errorMessage: 'shell process could not be spawned',
    }));
    const executorFailureHealth = computeCapabilityHealthProfile(shellCapability, executorFailures);
    assert.equal(executorFailureHealth.recentFailureCount, 3);
    assert.equal(executorFailureHealth.circuitState, 'open');
    for (const ckptCode of ['P1.CKPT', 'P2.CKPT', 'P3.CKPT']) {
      assert.ok(
        imported.nodes.some(
          n => n.code === ckptCode && n.kind === 'checkpoint',
        ),
        `Expected inter-phase checkpoint node ${ckptCode}`,
      );
    }
    const opencodeGo = store
      .listModelProviders(() => ({hasApiKey: false, maskedKeyHint: ''}))
      .find(p => p.id === 'opencode-go');
    assert.ok(
      opencodeGo?.models.some(m => m.id === 'deepseek-v4.1-flash'),
      'Expected opencode-go provider with deepseek-v4.1-flash model',
    );
    assert.equal(
      store.listCapabilities().find(c => c.id === 'native-api')?.defaultModel,
      'deepseek-flash',
    );

    // 2. Dual-mode edit + ChangeImpactReport + Fail-closed capability blocking
    const taskNode = imported.nodes.find(n => n.kind === 'task');
    assert.ok(taskNode, 'Expected at least one task node');

    const baseCap = store.listCapabilities()[0]!;
    store.upsertCapability({
      ...baseCap,
      id: 'cap-unstable',
      label: 'Unstable Adapter',
      enabled: false,
      builtIn: false,
    });
    store.setCapabilityProbe(
      'cap-unstable',
      false,
      'Disabled for check',
      false,
    );

    const blockedDraft = planner.updateDraftGraph(imported.workflow.id, {
      nodePatches: [
        {
          id: taskNode.id,
          capabilityId: 'cap-unstable',
          outputContract: 'Signed Variance Ledger + Checksum',
        },
      ],
    });
    assert.ok(
      blockedDraft.lastImpact,
      'Expected ChangeImpactReport after edit',
    );
    assert.ok(
      blockedDraft.lastImpact.modifiedNodeCodes.includes(taskNode.code),
    );
    assert.equal(blockedDraft.validation.valid, false);
    assert.throws(
      () => planner.confirmVersion(imported.workflow.id),
      /阻断性校验错误/,
      'confirmVersion must fail closed when Error-level validation issues exist',
    );

    // 3. Cycle guard distinguishes forward edges from rework loop edges
    assert.equal(
      hasForwardCycle(blockedDraft.nodes, blockedDraft.edges),
      false,
      'Bounded rework loop edge must not trigger forward cycle error',
    );
    const doneNode = blockedDraft.nodes.find(n => n.kind === 'done');
    const startNode = blockedDraft.nodes.find(n => n.kind === 'start');
    assert.ok(doneNode && startNode);
    assert.equal(
      hasForwardCycle(blockedDraft.nodes, [
        ...blockedDraft.edges,
        {
          id: 'synthetic-cycle',
          scopeId: imported.workflow.id,
          sourceNodeId: doneNode.id,
          targetNodeId: startNode.id,
          kind: 'dep',
          label: 'bad-cycle',
          conditionExpr: null,
        },
      ]),
      true,
      'Forward cycle back to START must be rejected',
    );

    // 4. Restore valid capability -> Trial Run -> Lock immutable v1.0
    const repaired = planner.updateDraftGraph(imported.workflow.id, {
      nodePatches: [{id: taskNode.id, capabilityId: 'native-api'}],
    });
    assert.equal(repaired.validation.valid, true);

    const trialed = planner.runTrial(imported.workflow.id);
    assert.ok(trialed.latestTrial?.passed, 'Trial simulation should pass');
    assert.ok(
      trialed.latestTrial.steps.some(t => t.simulatedStatus === 'skipped'),
      'Expected non-selected conditional branch trace marked skipped',
    );

    const version = planner.confirmVersion(imported.workflow.id, {
      label: 'Baseline Verified v1.0',
      frozenBy: 'verify-suite',
    });
    assert.equal(version.versionTag, 'v1.0');
    assert.equal(version.frozenBy, 'verify-suite');
    assert.equal(store.getWorkflow(imported.workflow.id).status, 'locked');
    assert.ok(events.includes('workflow.updated'));

    // 5. Design Spec Modules + Customizable SE Template + DDD Drift + Export + Cognitive Capsule
    store.upsertDomainTerm({
      boundedContext: 'Execution',
      canonicalTerm: 'GraphNode',
      forbiddenAliases: ['task_unit'],
      definition: 'Typed DAG execution unit',
    });
    const customSpec = planner.importRequirements({
      workspaceId: ws.id,
      markdown: [
        '# Modular Billing Pipeline',
        '## Goal',
        'Process settlement invoices using custom task_unit workers.',
        '## Modules',
        '- Core API: backend service (`src/api.ts`) for FR-01',
        '- Compliance Guard: security audit (`src/sec.ts`) for FR-02',
        '## Functional Requirements',
        '- FR-01: Ingest invoice batches',
        '- FR-02: Verify cryptographic signatures',
        '## Acceptance Criteria',
        '- AC-01: Signed receipts persisted',
      ].join('\n'),
      permissionTier: 'supervised',
      customization: {
        templatePreset: 'microservice_hardened',
        includeHumanGate: false,
        includeSecurityPass: true,
        includeQaAudit: true,
        dddStrictCheck: true,
      },
    });
    assert.ok((customSpec.goalSpec.modules?.length ?? 0) >= 2);
    assert.ok(!customSpec.nodes.some(n => n.kind === 'human_gate'));
    assert.ok(customSpec.nodes.some(n => n.code.includes('SEC')));
    assert.ok(
      customSpec.validation.issues.some(i => i.category === 'ddd_drift'),
      'Expected DDD forbidden alias drift warning for task_unit',
    );
    const exported = exportWorkflowPlan({
      workflowTitle: customSpec.workflow.title,
      goalSpec: customSpec.goalSpec,
      nodes: customSpec.nodes,
      edges: customSpec.edges,
      customization: customSpec.workflow.customization,
      pmReport: customSpec.pmReport,
    });
    assert.ok(exported.mermaid.includes('flowchart LR'));
    assert.ok(exported.markdown.includes('## 2. 项目管理智能体任务分解'));

    // Independent input must preserve real HAMA IDs and reject broken JSON explicitly.
    const hamaMarkdown = '# 校园基线\n\n## 功能需求\n\n### FR-abc123 · 报名\n\n提交报名\n\n优先级 must · 状态 baselined\n\n- **AC-def456** 前提：有名额。操作：报名。预期：成功。\n\n## 非功能需求\n\n### NFR-789abc · 移动端\n\n无横向滚动\n\n- **AC-mobile** 窄屏可报名\n\n## 需求追踪\n\n- idea → FR-abc123';
    const prd = parseRequirementsMarkdown({workflowId: 'prd-test', rawMarkdown: hamaMarkdown});
    assert.deepEqual(prd.requirements.map(r => r.code), ['FR-abc123', 'NFR-789abc']);
    assert.equal(prd.acceptanceCriteria[0]!.requirementId, 'FR-abc123');
    assert.equal(prd.acceptanceCriteria[1]!.code, 'AC-mobile');
    const structured = planner.importRequirements({workspaceId: ws.id, markdown: JSON.stringify({schemaVersion: 1, goalSpec: prd})});
    assert.deepEqual(structured.goalSpec.requirements, prd.requirements);
    assert.deepEqual(structured.goalSpec.acceptanceCriteria, prd.acceptanceCriteria);
    assert.ok(structured.pmReport && structured.nodes.length > 0);
    for (const rawMarkdown of ['{"goalSpec":', '{"title":"bad"}', '[]', '```yaml\nx: y\n```']) {
      assert.throws(() => parseRequirementsMarkdown({workflowId: 'bad', rawMarkdown}), /JSON|Markdown/);
    }
    const plain = parseRequirementsMarkdown({workflowId: 'plain', rawMarkdown: '为学校实现移动端报名，容量不足时提示已满。'});
    assert.ok(plain.requirements[0]!.description.includes('移动端报名'));
    const plan = exportWorkflowPlan({workflowTitle: structured.workflow.title, goalSpec: structured.goalSpec,
      nodes: structured.nodes, edges: structured.edges, pmReport: structured.pmReport});
    for (const section of ['输入 | 输出 | 依赖', '验证 | 人工门禁', '执行顺序与条件', '人工门禁与验收']) assert.ok(plan.markdown.includes(section));
    for (const node of structured.nodes.filter(n => n.kind !== 'phase_container')) {
      assert.ok(plan.markdown.includes(node.code));
      assert.ok(plan.mermaid.includes(node.capabilityId));
    }

    const consolidator = new CognitiveConsolidator();
    const capBefore = consolidator.computeWorkflowCapsule(
      store,
      customSpec.workflow.id,
    );
    assert.ok(capBefore.retentionScore > 0 && capBefore.retentionScore <= 1);
    const anchored = store.markWorkflowReviewed(customSpec.workflow.id);
    assert.equal(anchored.spacedReviewCount, 1);

    console.log(
      '[PASS] planner-and-validator: DesignSpec Modules + Customization + DDD Guard + Export + Capsule',
    );
  } finally {
    store.close();
    rmSync(tempRoot, {recursive: true, force: true});
  }
}

run();
