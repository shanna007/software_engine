/**
 * 缺陷简报「文件范围共担」回归（2026-12-27）：
 * AC 测试文件里的缺陷按需求归属派给实现节点（主责不变，见 defect-ledger.verify.ts），
 * 但实现节点的 fileScope 不含 test/**，只有验收/测试切片能改该文件。
 * 因此 renderOwnerBrief 在传入 fileScope 时，也要把目标文件落在本节点范围内的缺陷
 * 一并告知该节点（并标明主责），让测试切片在同一轮返工里看到并修复测试自身的问题。
 */
import assert from 'node:assert/strict';
import {MAX_BRIEF_CHARS, renderOwnerBrief} from '../src/core/defect-ledger.ts';
import type {ReviewDefect} from '../src/shared/types.ts';

function defect(overrides: Partial<ReviewDefect>): ReviewDefect {
  return {
    bugId: 'BUG-R2-01', id: 'dfx-1', runId: 'run-x', workflowId: 'wf-x',
    sourceNodeCode: 'P3.GATE', round: 2, seq: 1, category: 'code_defect',
    severity: 'major', status: 'dispatched', target: 'test/concurrency.test.mjs',
    title: '测试失败：[AC-14] Error: database is locked',
    detail: '', evidence: [], ownerNodeCode: 'P2.T4',
    regressionTests: ['node --test test/concurrency.test.mjs'],
    attempts: 1, waivedBy: '', waiverReason: '',
    firstSeenAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z',
    ...overrides,
  };
}

function run(): void {
  const defects: ReviewDefect[] = [
    defect({}),
    defect({
      bugId: 'BUG-R2-02', id: 'dfx-2', seq: 2, target: 'test/health-restart.test.mjs',
      title: '测试失败：[AC-12] Error: UNIQUE constraint failed', ownerNodeCode: 'P2.T14',
      regressionTests: ['node --test test/health-restart.test.mjs'],
    }),
    defect({
      bugId: 'BUG-R2-03', id: 'dfx-3', seq: 3, target: 'src/web/server.mjs',
      title: '测试失败：[AC-11] 首页 500', ownerNodeCode: 'P2.T12',
      regressionTests: ['node --test test/ui-smoke.test.mjs'],
    }),
    defect({
      bugId: 'BUG-R2-04', id: 'dfx-4', seq: 4, target: 'test/auth.test.mjs',
      title: '已核销的测试缺陷', ownerNodeCode: 'P2.T1', status: 'verified',
    }),
  ];

  // 1) 验收切片（fileScope 含 test/**）应收到目标在 test/** 的缺陷，且不收到 src/** 的缺陷；
  //    已核销的缺陷不得再出现在简报里。
  const testerBrief = renderOwnerBrief(defects, 'P2.T15', undefined, ['test/**', 'package.json', 'README.md']);
  assert.match(testerBrief, /BUG-R2-01/, '测试切片必须收到 test/concurrency.test.mjs 的共担缺陷');
  assert.match(testerBrief, /BUG-R2-02/, '测试切片必须收到 test/health-restart.test.mjs 的共担缺陷');
  assert.doesNotMatch(testerBrief, /BUG-R2-03/, '目标在 src/web/** 的缺陷不应告知测试切片');
  assert.doesNotMatch(testerBrief, /BUG-R2-04/, '已核销缺陷不得再次下发');
  assert.match(testerBrief, /主责 P2\.T4/, '共担简报必须标明原主责节点');
  assert.match(testerBrief, /主责 P2\.T14/);
  assert.ok(testerBrief.length <= MAX_BRIEF_CHARS + 200, '共担简报长度同样受限');

  // 2) 主责实现节点（fileScope src/cart/**）仍按 ownerNodeCode 收到自己的缺陷，且不带共担标注。
  const cartBrief = renderOwnerBrief(defects, 'P2.T4', undefined, ['src/cart/**']);
  assert.match(cartBrief, /BUG-R2-01/, '主责节点必须收到自己的缺陷');
  assert.doesNotMatch(cartBrief, /BUG-R2-02/, '不得把其他节点的缺陷塞给主责节点');
  assert.doesNotMatch(cartBrief, /主责 P2\.T4/, '自己的缺陷不标注共担');

  // 3) 其他无关节点收到空简报。
  const adminBrief = renderOwnerBrief(defects, 'P2.T9', undefined, ['src/admin/**']);
  assert.equal(adminBrief, '', '与缺陷无关的节点不得收到简报');

  // 4) 不传 fileScope 时保持旧行为（只按 ownerNodeCode），既有调用方与门禁断言不变。
  const legacy = renderOwnerBrief(defects, 'P2.T15');
  assert.equal(legacy, '', '未传 fileScope 时测试切片不应收到非本人缺陷（向后兼容）');
  const legacyOwner = renderOwnerBrief(defects, 'P2.T4');
  assert.match(legacyOwner, /BUG-R2-01/);

  // 5) 通配符范围同样生效：缺陷目标在 src/data/orders.mjs，src/data/** 的节点收到共担简报。
  const dataDefect = defect({
    bugId: 'BUG-R2-05', id: 'dfx-5', seq: 5, target: 'src/data/orders.mjs',
    ownerNodeCode: 'P2.T4', title: '下单事务缺少回滚',
  });
  const dataBrief = renderOwnerBrief([dataDefect], 'P2.T10', undefined, ['src/data/**']);
  assert.match(dataBrief, /BUG-R2-05/, '目标落在 fileScope 内的节点应收到共担缺陷');

  console.log('[PASS] defect-brief-shared: 测试切片共担简报、主责保留、范围外不串扰、已核销不下发、向后兼容');
}

run();
