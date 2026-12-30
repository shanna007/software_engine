/**
 * 需求归属 + 返工回退目标 的架构修复门禁。
 *
 * 对应真实跑通中暴露的两个架构缺陷：
 *  1. 需求归属含混：共享契约/安全扫描节点引用全部需求，被当成了需求实现者，
 *     导致缺陷被派给 P1.T1，真正实施切片从不返工。修复：GraphNode 显式标注
 *     requirementOwnership，覆盖判定、缺陷派单统一只认 implements。
 *  2. 返工回到验证自身：P3.RST 的回退起点是 P3.GATE，门禁失败时只重置验证节点，
 *     实现任务从不重跑（4 轮返工 1.5 秒空转）。修复：恢复节点显式声明回退到
 *     P1.CKPT，循环边也指向实现阶段起点。
 */

import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {normalizeDefects} from '../src/core/defect-ledger.ts';
import {
  computeRewindSet,
  isRequirementOwner,
  requirementOwnershipOf,
} from '../src/core/twin-graph.ts';
import {validateWorkflowSpec} from '../src/core/validator.ts';
import {createOrchestratorRuntime} from '../src/server/runtime.ts';
import type {BootstrapSnapshot} from '../src/shared/api.ts';

const SPEC = `# 需求归属与返工目标测试

## 目标
验证需求归属与返工目标的架构修复。

## 模块
- **身份与会话模块** (\`src/auth/**\`): FR-01 注册登录与会话校验。
- **下单与库存模块** (\`src/order/**\`): FR-02 原子预占库存与超卖拒绝。

## 需求
- **FR-01**: 学号与口令登录，未带令牌返回 401。
- **FR-02**: 下单时原子预占库存，库存不足返回错误码。

## 验收标准
- **AC-01**: FR-01 登录鉴权通过 \`node --test test/auth.test.mjs\`
- **AC-02**: FR-02 库存预占通过 \`node --test test/order.test.mjs\`

## 约束
- 金额与库存写入必须在同一事务内。
`;

async function main(): Promise<void> {
  const tempRoot = mkdtempSync(join(tmpdir(), 'orch-verify-requirement-ownership-'));
  const runtime = await createOrchestratorRuntime({
    dataDir: tempRoot,
    port: 0,
    staticDir: null,
    seedSample: true,
  });
  try {
    const bootstrap = await (await fetch(`${runtime.baseUrl}/api/bootstrap`, {
      headers: {Authorization: `Bearer ${runtime.sessionToken}`},
    })).json() as BootstrapSnapshot;
    const workspaceId = bootstrap.workspaces[0]!.id;

    const detail = runtime.planner.importRequirements({
      workspaceId,
      title: '需求归属与返工目标测试',
      markdown: SPEC,
      verifyCommand: 'node --test',
      permissionTier: 'supervised',
      maxReworkIterations: 3,
    });
    const nodes = detail.nodes;
    const edges = detail.edges;
    const sliceNodes = nodes.filter(n => /^P2\.T\d+$/u.test(n.code));
    const p1Contract = nodes.find(n => n.code === 'P1.T1')!;
    const p3Gate = nodes.find(n => n.kind === 'gate_shell')!;
    const p3Restore = nodes.find(n => n.code === 'P3.RST')!;
    const p1Checkpoint = nodes.find(n => n.code === 'P1.CKPT')!;

    assert.ok(sliceNodes.length >= 2, '需要至少两个实施切片');

    // ---- 1. 每个非容器节点都有显式的需求归属 ----------------
    for (const node of nodes.filter(n => n.kind !== 'phase_container')) {
      assert.ok(
        node.requirementOwnership,
        `节点 ${node.code} 缺少显式 requirementOwnership`,
      );
      assert.ok(
        ['implements', 'verifies', 'supports'].includes(node.requirementOwnership),
        `节点 ${node.code} 的归属角色非法`,
      );
    }

    // 实施切片 = implements；契约/汇聚 = supports；门禁 = verifies
    for (const slice of sliceNodes) {
      assert.equal(
        requirementOwnershipOf(slice),
        'implements',
        `实施切片 ${slice.code} 必须是 implements`,
      );
    }
    assert.equal(
      requirementOwnershipOf(p1Contract),
      'supports',
      '共享契约节点必须标为 supports，不能当作需求实现者',
    );
    assert.equal(
      requirementOwnershipOf(p3Gate),
      'verifies',
      '门禁节点必须标为 verifies',
    );
    for (const node of nodes) {
      if (node.kind === 'phase_container') {
        continue;
      }
      if (node.code === 'P1.T1') {
        assert.equal(isRequirementOwner(node), false, 'P1.T1 不得成为需求实现者');
      }
    }

    // ---- 2. 覆盖判定只认实现者：support 引用全部需求也不够 ----------------
    const stripped = nodes.map(node =>
      isRequirementOwner(node)
        ? {...node, requirementRefs: []}
        : node.code === 'P1.T1'
          ? {
              ...node,
              // 故意的反例：只有支撑节点引用全部需求，实现切片一条都不引用
              requirementRefs: detail.goalSpec.requirements.map(r => r.code),
            }
          : node,
    );
    const coverageReport = validateWorkflowSpec({
      workflowId: detail.workflow.id,
      goalSpec: detail.goalSpec,
      nodes: stripped,
      edges,
      capabilities: runtime.store.listCapabilities(),
      healthProfiles: runtime.store.listCapabilityHealth(),
      permissionTier: 'supervised',
      maxReworkIterations: 3,
    });
    const uncovered = coverageReport.issues.filter(
      i => i.category === 'spec_coverage' && i.requirementCode !== null,
    );
    assert.ok(
      uncovered.length >= detail.goalSpec.requirements.length,
      `support 节点引用全部需求时，必须报出所有未覆盖需求（实际 ${uncovered.length}）`,
    );
    assert.ok(
      uncovered.every(i => i.level === 'error'),
      'must 需求未覆盖必须是阻断错误',
    );

    // 正常方案应通过覆盖校验
    assert.equal(
      detail.validation.errorCount,
      0,
      `正常方案不应有阻断错误：${detail.validation.issues
        .filter(i => i.level === 'error')
        .map(i => i.message)
        .join(' | ')}`,
    );

    // ---- 3. 缺陷派单：即使 P1.T1 排在前且引用全部需求，也指派给实施切片 ----
    const authSlice = sliceNodes.find(n =>
      n.fileScope.some(scope => scope.startsWith('src/auth')),
    )!;
    const orderSlice = sliceNodes.find(n =>
      n.fileScope.some(scope => scope.startsWith('src/order')),
    )!;
    const defects = normalizeDefects({
      runId: 'run-ownership',
      workflowId: detail.workflow.id,
      sourceNodeCode: 'P3.GATE',
      round: 1,
      findings: [
        'src/auth/login.ts 的会话校验存在越权风险',
        'FR-02 下单时库存预占失败',
      ],
      nodes,
      goalSpec: detail.goalSpec,
    });
    const byPath = defects.find(d => d.target.includes('src/auth/login.ts'))!;
    assert.equal(
      byPath.ownerNodeCode,
      authSlice.code,
      `文件路径缺陷必须派给 ${authSlice.code}，而不是共享契约节点`,
    );
    assert.notEqual(byPath.ownerNodeCode, p1Contract.code, '不得派给 P1.T1');
    const byRequirement = defects.find(d => d.target.toUpperCase().includes('FR-02'))!;
    assert.equal(
      byRequirement.ownerNodeCode,
      orderSlice.code,
      '按需求编号派单必须命中该需求的实施切片',
    );

    // ---- 4. 返工回退目标：必须回到实现阶段起点 ----------------
    assert.equal(
      p3Restore.restoreTargetCheckpointId,
      p1Checkpoint.id,
      '恢复节点必须显式声明回退到 P1.CKPT（实现阶段起点）',
    );
    const reworkLoop = edges.find(
      e => e.sourceNodeId === p3Restore.id && e.kind === 'loop',
    );
    assert.ok(reworkLoop, '必须存在有界返工循环边');
    assert.equal(
      reworkLoop.targetNodeId,
      p1Checkpoint.id,
      '返工循环边必须指向 P1.CKPT，而不是门禁自身',
    );
    const resetSet = computeRewindSet(nodes, edges, p3Restore.restoreTargetCheckpointId!);
    for (const slice of sliceNodes) {
      assert.ok(
        resetSet.has(slice.id),
        `返工回退集合必须包含实施任务 ${slice.code}`,
      );
    }
    assert.ok(
      !resetSet.has(p3Restore.id),
      '回退集合不应包含恢复节点自身',
    );

    console.log(
      `[PASS] 需求归属：${sliceNodes.length} 个实施切片为 implements，P1.T1 为 supports，门禁为 verifies`,
    );
    console.log(
      '[PASS] 覆盖判定：仅支撑节点引用全部需求时，缺失实施者的需求全部报错',
    );
    console.log(
      `[PASS] 缺陷派单：路径缺陷 → ${authSlice.code}，需求缺陷 → ${orderSlice.code}（均非 P1.T1）`,
    );
    console.log(
      `[PASS] 返工目标：P3.RST 回退到 P1.CKPT，重置集合含全部 ${sliceNodes.length} 个实施任务`,
    );
  } finally {
    await runtime.stop();
    rmSync(tempRoot, {recursive: true, force: true});
  }
}

await main();
console.log('[PASS] requirement-ownership：需求归属与返工回退目标修复全部断言通过');
