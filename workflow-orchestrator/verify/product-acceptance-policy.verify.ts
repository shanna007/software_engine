import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hasNoTestExecutionEvidence, resolveAcceptanceVerificationCommand} from '../src/engines/acceptance-policy.ts';
import {ProductManager} from '../src/engines/product-manager.ts';
import type {GoalSpec, GraphNode, NodeAttemptRecord} from '../src/shared/types.ts';

async function run(): Promise<void> {
  assert.equal(resolveAcceptanceVerificationCommand({verifyCommand: ' npm test -- -t AC-01 '}), 'npm test -- -t AC-01');
  assert.equal(resolveAcceptanceVerificationCommand({verifyCommand: '   '}), null);
  assert.equal(resolveAcceptanceVerificationCommand({}), null,
    'a generic module gate must not be substituted for an AC-owned command');
  assert.equal(hasNoTestExecutionEvidence('# tests 0\n# pass 0'), true);
  assert.equal(hasNoTestExecutionEvidence('No test files found'), true);
  assert.equal(hasNoTestExecutionEvidence('No tests matched the pattern'), true);
  assert.equal(hasNoTestExecutionEvidence('# tests 14\n# pass 14'), false);
  assert.equal(hasNoTestExecutionEvidence('14 passing'), false);

  const root = mkdtempSync(join(tmpdir(), 'ac-honesty-'));
  try {
    const worktree = join(root, 'workspace');
    const dataDir = join(root, 'data');
    mkdirSync(worktree, {recursive: true});
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({
      name: 'fixture-app', version: '1.0.0',
      scripts: {test: 'vitest run', dev: 'vite'},
    }));
    writeFileSync(join(worktree, 'index.html'), '<!doctype html><html><body><main>fixture</main></body></html>');
    assert.equal(resolveAcceptanceVerificationCommand({id: 'AC-01', code: 'AC-01'}, worktree),
      'npm test -- -t "AC-01"');
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({
      name: 'fixture-app', version: '1.0.0', scripts: {test: 'node --test tests/*.test.mjs'},
    }));
    assert.equal(resolveAcceptanceVerificationCommand({id: 'AC-02', code: 'AC-02'}, worktree),
      'node --test --test-name-pattern="AC-02"');
    assert.equal(resolveAcceptanceVerificationCommand({id: 'unsafe code', code: 'unsafe code'}, worktree), null);

    const manager = new ProductManager(dataDir);
    const goalSpec = {
      title: 'Fixture web app',
      goal: 'A runnable browser app',
      rawMarkdown: '# Fixture',
      constraints: [],
      requirements: [],
      acceptanceCriteria: [{id: 'AC-01', code: 'AC-01', label: '页面可打开', verifyCommand: ''}],
    } as unknown as GoalSpec;
    const manifest = await manager.snapshotRunProduct({
      workflowId: 'wf-fixture',
      workflowTitle: 'Fixture web app',
      runId: 'run-fixture',
      versionNumber: 1,
      worktreePath: worktree,
      nodes: [{id: 'node-1', code: 'P2.UI', requirementRefs: ['AC-01'], gateCommand: 'npm run build', status: 'succeeded'} as unknown as GraphNode],
      attempts: [{runId: 'run-fixture', nodeId: 'node-1', attemptNumber: 1, startedAt: new Date().toISOString(), status: 'succeeded', gatePassed: true, gateOutput: 'build passed'} as unknown as NodeAttemptRecord],
      goalSpec,
    });
    assert.equal(manifest.acResults[0]?.status, 'unverified',
      'an AC without an explicit or safely derived test command must remain unverified');
    assert.equal(manifest.acResults[0]?.gateCommand, undefined);
    await assert.rejects(() => manager.updateAcceptanceResults('run-fixture', [
      {id: 'AC-01', criterion: '页面可打开', status: 'passed'},
    ]), /独立验收命令和非空执行证据/);
    await assert.rejects(() => manager.updateAcceptanceResults('run-fixture', []), /一一对应/);
    const failed = await manager.updateAcceptanceResults('run-fixture', [
      {id: 'AC-01', criterion: '页面可打开', status: 'failed', evidence: 'no test executed'},
    ]);
    assert.equal(failed.acResults[0]?.status, 'failed');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
  console.log('AC acceptance honesty verification passed.');
}

void run();
