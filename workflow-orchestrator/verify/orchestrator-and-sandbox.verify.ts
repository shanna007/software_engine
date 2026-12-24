import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CapabilityHub} from '../src/adapters/index.ts';
import {ExecutionCertifier} from '../src/engines/certifier.ts';
import {WorkflowOrchestratorEngine} from '../src/engines/orchestrator.ts';
import {WorkflowPlannerEngine} from '../src/engines/planner.ts';
import {
  GitWorktreeManager,
  SandboxProcessRunner,
} from '../src/sandbox/index.ts';
import {HostSecretVault} from '../src/server/secret-vault.ts';
import type {RunDetailSnapshot} from '../src/shared/api.ts';
import type {ISandboxProcessRunner} from '../src/sandbox/contracts.ts';
import type {WorkflowRunRecord} from '../src/shared/types.ts';
import {OrchestratorStore} from '../src/store/database.ts';

async function waitForRunCondition(
  getDetail: () => RunDetailSnapshot,
  predicate: (d: RunDetailSnapshot) => boolean,
  // This integration gate creates and rewinds real Git worktrees; Windows Defender,
  // filesystem indexing and slower CI runners can make checkpoint commits exceed 15s.
  timeoutMs = 60_000,
): Promise<RunDetailSnapshot> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const detail = getDetail();
    if (predicate(detail)) {
      return detail;
    }
    await new Promise(resolve => setTimeout(resolve, 60));
  }
  const last = getDetail();
  const unfinished = last.nodes
    .filter(node => ['pending', 'running', 'waiting_human', 'failed'].includes(node.status))
    .map(node => `${node.code}[${node.status}; attempt=${node.attemptCount}]${node.outputSummary ? `: ${node.outputSummary.slice(0, 180)}` : ''}`);
  const recentAudit = last.recentAudit.slice(0, 8)
    .map(item => `${item.title}: ${item.detail.slice(0, 160)}`);
  throw new Error([
    `Timed out waiting for run state (status=${last.run.status}, completed=${last.run.completedNodes}/${last.run.totalNodes}, failed=${last.run.failedNodes})`,
    `Unfinished nodes: ${unfinished.join(' | ') || '(none)'}`,
    `Recent audit: ${recentAudit.join(' | ') || '(none)'}`,
  ].join('\\n'));
}

async function run(): Promise<void> {
  const tempRoot = mkdtempSync(join(tmpdir(), 'orch-verify-exec-'));
  const store = new OrchestratorStore(join(tempRoot, 'exec.sqlite'));

  try {
    const vault = new HostSecretVault(join(tempRoot, 'secrets.json'));
    const runner = new SandboxProcessRunner();
    const worktrees = new GitWorktreeManager(runner);
    const hub = new CapabilityHub(store, runner, worktrees, id =>
      vault.resolveProvider(store, id),
    );
    const certifier = new ExecutionCertifier(store, runner, worktrees, hub);
    const planner = new WorkflowPlannerEngine(store, () => {});
    const orchestrator = new WorkflowOrchestratorEngine({
      store,
      worktrees,
      hub,
      certifier,
      worktreesRoot: join(tempRoot, 'worktrees'),
      broadcast: () => {},
    });

    const repoDir = join(tempRoot, 'workspace-repo');
    await worktrees.ensureGitRepoInitialized(repoDir, 'main');

    // 1. Sandbox path confinement guarantee
    assert.throws(
      () => worktrees.resolveInside(repoDir, '../../etc/passwd'),
      /SANDBOX_ESCAPE/,
    );

    const ws = store.createWorkspace({
      name: 'Exec Sandbox Repo',
      rootPath: repoDir,
      defaultBranch: 'main',
      verifyCommand: 'node -e "process.exit(0)"',
    });

    // 2. Strict workflow: Human Gate + Runtime GhostNode + Parallel & Skip + Checkpoint + FTS5
    const strictWf = planner.importRequirements({
      workspaceId: ws.id,
      title: 'Strict Orchestration Flow',
      markdown:
        '# Strict Flow\n## Functional Requirements\n- FR-01: Generate module\n- FR-02: Verify compliance',
      permissionTier: 'strict',
      verifyCommand: 'node -e "process.exit(0)"',
      maxReworkIterations: 2,
    });
    const strictVer = planner.confirmVersion(strictWf.workflow.id);

    const run1 = await orchestrator.startRun({
      workflowId: strictWf.workflow.id,
      versionId: strictVer.id,
      title: 'Strict + Ghost Run',
      permissionTier: 'strict',
    });

    const pausedAtGate = await waitForRunCondition(
      () => orchestrator.getRunDetail(run1.run.id),
      d => d.run.status === 'waiting_human',
    );
    const openInt = pausedAtGate.interventions.find(i => i.status === 'open');
    assert.ok(openInt, 'Strict workflow must pause at open Human Gate');

    // Test Pause -> Resume on active run state and runtime GhostNode splicing
    const doneNode = pausedAtGate.nodes.find(n => n.kind === 'done');
    assert.ok(doneNode);
    const withGhost = orchestrator.proposeGhostNode(run1.run.id, {
      title: 'Runtime Extra Sanity Note',
      description: 'Emit an extra runtime verification artifact.',
      executorKind: 'agent',
      capabilityId: 'native-api',
      insertBeforeNodeId: doneNode.id,
    });
    assert.ok(
      withGhost.nodes.some(n => n.kind === 'ghost'),
      'Run graph must include spliced GhostNode',
    );
    assert.equal(
      store.getVersion(strictVer.id).nodes.some(n => n.kind === 'ghost'),
      false,
      'Locked version snapshot must remain immutable when GhostNode is spliced',
    );

    orchestrator.resolveIntervention(openInt.id, {
      resolution: 'Approved by verification gate',
      action: 'approve',
    });

    const finished1 = await waitForRunCondition(
      () => orchestrator.getRunDetail(run1.run.id),
      d => d.run.status === 'succeeded' || d.run.status === 'failed',
    );
    assert.equal(finished1.run.status, 'succeeded');
    assert.ok(
      finished1.nodes.some(n => n.status === 'skipped'),
      'Unselected conditional branch must transition cleanly to skipped',
    );
    assert.equal(
      finished1.nodes.find(n => n.kind === 'ghost')?.status,
      'succeeded',
    );
    assert.ok(
      finished1.checkpoints.length >= 2,
      'Expected base + certified verification Git checkpoints',
    );

    const ftsHits = store.searchEvidence('GHOST.1');
    assert.ok(
      ftsHits.length > 0,
      'FTS5 searchEvidence must index session/audit records for runtime nodes',
    );

    // 3. Supervised workflow: Gate failure -> Automatic Restore Rework + Rescue Ref -> Pass
    const markerFile = join(tempRoot, 'gate-attempt-marker.txt');
    const flakyGateScript = join(tempRoot, 'flaky-gate.cjs');
    writeFileSync(
      flakyGateScript,
      [
        'const fs = require("node:fs");',
        `const p = ${JSON.stringify(markerFile)};`,
        'if (!fs.existsSync(p)) { fs.writeFileSync(p, "1"); console.error("First attempt fail"); process.exit(1); }',
        'console.log("Second attempt pass"); process.exit(0);',
      ].join('\n'),
      'utf8',
    );

    const reworkWf = planner.importRequirements({
      workspaceId: ws.id,
      title: 'Bounded Rework Flow',
      markdown:
        '# Rework Flow\n## Functional Requirements\n- FR-01: Recover cleanly from transient gate failure',
      permissionTier: 'supervised',
      verifyCommand: `node "${flakyGateScript}"`,
      maxReworkIterations: 2,
    });
    const reworkVer = planner.confirmVersion(reworkWf.workflow.id);

    const run2 = await orchestrator.startRun({
      workflowId: reworkWf.workflow.id,
      versionId: reworkVer.id,
      title: 'Rework Recovery Run',
    });

    const finished2 = await waitForRunCondition(
      () => orchestrator.getRunDetail(run2.run.id),
      d => d.run.status === 'succeeded' || d.run.status === 'failed',
    );
    assert.equal(finished2.run.status, 'succeeded');
    assert.equal(finished2.run.reworkCount, 1);
    assert.ok(existsSync(markerFile));
    assert.ok(
      finished2.recentAudit.some(a =>
        a.title.includes(
          '有界返工 #1 已通过以下引用回退：refs/orchestrator-backup',
        ),
      ),
      'Expected audit trail of non-destructive Git rescue ref rewind',
    );
    assert.ok(
      finished2.rehydrationCapsule?.workflowId === reworkWf.workflow.id,
    );

    // 4. Reaching the automatic rework cap must offer a real, bounded manual gate retry.
    const manualMarker = join(tempRoot, 'manual-gate-attempt-count.txt');
    const manualGateScript = join(tempRoot, 'manual-gate.cjs');
    writeFileSync(
      manualGateScript,
      [
        'const fs = require("node:fs");',
        `const p = ${JSON.stringify(manualMarker)};`,
        'const n = fs.existsSync(p) ? Number(fs.readFileSync(p, "utf8")) : 0;',
        'fs.writeFileSync(p, String(n + 1));',
        'if (n < 2) { console.error("Intentional retry test failure " + (n + 1)); process.exit(1); }',
        'console.log("Manual retry passed"); process.exit(0);',
      ].join('\n'),
      'utf8',
    );
    const manualRetryWf = planner.importRequirements({
      workspaceId: ws.id,
      title: 'Manual Gate Retry Flow',
      markdown: '# Manual Retry\n## Functional Requirements\n- FR-01: Retry a failed gate after human authorization',
      permissionTier: 'supervised',
      verifyCommand: `node "${manualGateScript}"`,
      maxReworkIterations: 1,
    });
    const manualRetryVersion = planner.confirmVersion(manualRetryWf.workflow.id);
    const manualRetryRun = await orchestrator.startRun({
      workflowId: manualRetryWf.workflow.id,
      versionId: manualRetryVersion.id,
      title: 'Manual Gate Retry',
    });
    const cappedRun = await waitForRunCondition(
      () => orchestrator.getRunDetail(manualRetryRun.run.id),
      d => d.run.status === 'waiting_human' &&
        d.interventions.some(i => i.status === 'open' && i.question.startsWith('已达到返工上限')),
    );
    assert.equal(cappedRun.run.reworkCount, 1);
    assert.equal(cappedRun.run.maxReworkIterations, 1);
    const reworkIntervention = cappedRun.interventions.find(
      i => i.status === 'open' && i.question.startsWith('已达到返工上限'),
    );
    assert.ok(reworkIntervention);
    const failedGate = cappedRun.nodes.find(n => n.kind === 'gate_shell');
    assert.equal(failedGate?.status, 'failed');
    assert.ok(cappedRun.checkpoints.some(checkpoint =>
      checkpoint.rescueRef?.startsWith('refs/orchestrator-backup/')),
    'exhausting the retry budget must still preserve a non-destructive Git rescue ref');
    const exhaustedRestore = cappedRun.nodes.find(node => node.kind === 'restore');
    assert.ok(exhaustedRestore?.outputSummary.includes('已创建恢复引用'),
      'the restore node must report the preserved ref before waiting for manual authorization');
    assert.equal(
      reworkIntervention.contextSnippet,
      '恢复点已保存。批准后增加 1 次返工额度并继续；取消则终止本次运行。',
      'the manual escalation should keep the user-facing recovery prompt concise',
    );
    assert.equal(reworkIntervention.contextSnippet.includes('refs/orchestrator-backup'), false);
    assert.equal(reworkIntervention.contextSnippet.includes('run-'), false,
      'internal refs and node IDs remain in checkpoint/audit details, not the user prompt');
    orchestrator.resolveIntervention(reworkIntervention.id, {
      resolution: 'Authorize one additional gate retry',
      action: 'approve',
    });
    const requeued = orchestrator.getRunDetail(manualRetryRun.run.id);
    assert.equal(requeued.run.maxReworkIterations, 2);
    const finishedManualRetry = await waitForRunCondition(
      () => orchestrator.getRunDetail(manualRetryRun.run.id),
      d => d.run.status === 'succeeded' || d.run.status === 'failed',
    );
    assert.equal(finishedManualRetry.run.status, 'succeeded');
    assert.equal(finishedManualRetry.run.reworkCount, 1);
    assert.equal(finishedManualRetry.run.maxReworkIterations, 2);

    // 5. Clean Git worktrees must install locked npm dependencies before build/test.
    const npmProject = join(tempRoot, 'npm-gate-project');
    mkdirSync(join(npmProject, 'src'), {recursive: true});
    writeFileSync(join(npmProject, 'package.json'), JSON.stringify({
      name: 'npm-gate-project',
      version: '1.0.0',
      scripts: {build: 'tsc --noEmit && vite build'},
    }));
    writeFileSync(join(npmProject, 'package-lock.json'), JSON.stringify({name: 'npm-gate-project', version: '1.0.0', lockfileVersion: 3, packages: {}}));
    const npmCommands: string[] = [];
    let bootstrapCiAttempts = 0;
    const bootstrapRunner = {
      resolveExecutable: () => 'npm',
      run: async () => {throw new Error('unused');},
      runCommandString: async (commandLine: string) => {
        npmCommands.push(commandLine);
        if (commandLine === 'npm ci --include=dev --no-audit --no-fund' && ++bootstrapCiAttempts === 1) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: 'npm error code EUSAGE\nnpm ci can only install packages when your package.json and package-lock.json are in sync.',
            timedOut: false,
            durationMs: 5,
          };
        }
        return {exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 5};
      },
    } as unknown as ISandboxProcessRunner;
    const bootstrapCertifier = new ExecutionCertifier(store, bootstrapRunner, worktrees, hub);
    const npmGateRun = {
      id: 'npm-gate-run',
      worktreePath: npmProject,
      verifyCommand: 'npm run build && npm test',
    } as WorkflowRunRecord;
    const npmGateResult = await bootstrapCertifier.runShellGate(npmGateRun, {gateCommand: null});
    assert.equal(npmGateResult.passed, true);
    assert.ok(existsSync(join(npmProject, 'tsconfig.json')),
      'A generated TypeScript project with tsc in its build script must receive a missing tsconfig.json');
    const generatedTsconfig = JSON.parse(readFileSync(join(npmProject, 'tsconfig.json'), 'utf8')) as {
      include?: string[];
      compilerOptions?: {noEmit?: boolean; jsx?: string};
    };
    assert.deepEqual(generatedTsconfig.include, ['src']);
    assert.equal(generatedTsconfig.compilerOptions?.noEmit, true);
    assert.equal(generatedTsconfig.compilerOptions?.jsx, 'react-jsx');
    assert.deepEqual(npmCommands, [
      'npm ci --include=dev --no-audit --no-fund',
      'npm install --include=dev --no-audit --no-fund',
      'npm ci --include=dev --no-audit --no-fund',
      'npm run build && npm test',
    ], 'An npm EUSAGE lockfile-sync failure must update the lockfile, prove clean npm ci, then run the gate');
    assert.ok(npmGateResult.output?.includes('检测到 package.json 与 package-lock.json 不同步'),
      'The gate output must explain why npm install fallback was used');

    // A partially populated node_modules directory takes the TS2688 repair path,
    // which must also recover from an out-of-sync lockfile.
    const repairProject = join(tempRoot, 'npm-repair-project');
    mkdirSync(join(repairProject, 'src'), {recursive: true});
    mkdirSync(join(repairProject, 'node_modules'), {recursive: true});
    writeFileSync(join(repairProject, 'package.json'), JSON.stringify({
      name: 'npm-repair-project',
      version: '1.0.0',
      scripts: {build: 'tsc --noEmit && vite build'},
    }));
    writeFileSync(join(repairProject, 'package-lock.json'), JSON.stringify({
      name: 'npm-repair-project', version: '1.0.0', lockfileVersion: 3, packages: {},
    }));
    const repairCommands: string[] = [];
    let repairCiAttempts = 0;
    const repairRunner = {
      resolveExecutable: () => 'npm',
      run: async () => {throw new Error('unused');},
      runCommandString: async (commandLine: string) => {
        repairCommands.push(commandLine);
        if (commandLine === 'npm run build && npm test' && repairCommands.length === 1) {
          return {
            exitCode: 2,
            stdout: 'error TS2688: Cannot find type definition file for node.',
            stderr: '',
            timedOut: false,
            durationMs: 5,
          };
        }
        if (commandLine === 'npm ci --include=dev --no-audit --no-fund' && ++repairCiAttempts === 1) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: 'npm error code EUSAGE\nnpm ci can only install packages when your package.json and package-lock.json are in sync.',
            timedOut: false,
            durationMs: 5,
          };
        }
        return {exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 5};
      },
    } as unknown as ISandboxProcessRunner;
    const repairCertifier = new ExecutionCertifier(store, repairRunner, worktrees, hub);
    const repairResult = await repairCertifier.runShellGate({
      id: 'npm-repair-run',
      worktreePath: repairProject,
      verifyCommand: 'npm run build && npm test',
    } as WorkflowRunRecord, {gateCommand: null});
    assert.equal(repairResult.passed, true);
    assert.deepEqual(repairCommands, [
      'npm run build && npm test',
      'npm ci --include=dev --no-audit --no-fund',
      'npm install --include=dev --no-audit --no-fund',
      'npm ci --include=dev --no-audit --no-fund',
      'npm run build && npm test',
    ], 'The TS2688 repair path must restore the lockfile, prove clean npm ci, then rerun the gate');
    assert.ok(repairResult.output?.includes('缺失依赖修复已降级执行 npm install'));

    // Integrity failures are environmental/package-source failures. Never bypass
    // lockfile integrity by clearing caches, changing registries, or disabling the lockfile.
    const integrityProject = join(tempRoot, 'npm-integrity-project');
    mkdirSync(join(integrityProject, 'src'), {recursive: true});
    mkdirSync(join(integrityProject, 'node_modules'), {recursive: true});
    writeFileSync(join(integrityProject, 'package.json'), JSON.stringify({
      name: 'npm-integrity-project',
      version: '1.0.0',
      scripts: {build: 'tsc --noEmit && vite build'},
    }));
    writeFileSync(join(integrityProject, 'package-lock.json'), JSON.stringify({
      name: 'npm-integrity-project', version: '1.0.0', lockfileVersion: 3, packages: {},
    }));
    const integrityCommands: string[] = [];
    const integrityRunner = {
      resolveExecutable: () => 'npm',
      run: async () => {throw new Error('unused');},
      runCommandString: async (commandLine: string) => {
        integrityCommands.push(commandLine);
        if (commandLine === 'npm run build && npm test' && integrityCommands.length === 1) {
          return {
            exitCode: 2,
            stdout: 'error TS2688: Cannot find type definition file for node.',
            stderr: '',
            timedOut: false,
            durationMs: 5,
          };
        }
        if (commandLine === 'npm ci --include=dev --no-audit --no-fund') {
          return {
            exitCode: 1,
            stdout: '',
            stderr: 'npm error code EUSAGE\nnpm ci can only install packages when your package.json and package-lock.json are in sync.',
            timedOut: false,
            durationMs: 5,
          };
        }
        if (commandLine === 'npm install --include=dev --no-audit --no-fund') {
          return {
            exitCode: 1,
            stdout: '',
            stderr: 'npm error code EINTEGRITY\nintegrity checksum failed',
            timedOut: false,
            durationMs: 5,
          };
        }
        return {exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 5};
      },
    } as unknown as ISandboxProcessRunner;
    const integrityCertifier = new ExecutionCertifier(store, integrityRunner, worktrees, hub);
    const integrityResult = await integrityCertifier.runShellGate({
      id: 'npm-integrity-run',
      worktreePath: integrityProject,
      verifyCommand: 'npm run build && npm test',
    } as WorkflowRunRecord, {gateCommand: null});
    assert.equal(integrityResult.passed, false,
      'An EINTEGRITY failure must remain failed rather than bypass package integrity checks');
    assert.deepEqual(integrityCommands, [
      'npm run build && npm test',
      'npm ci --include=dev --no-audit --no-fund',
      'npm install --include=dev --no-audit --no-fund',
    ], 'An npm EINTEGRITY failure must stop without cache clearing, registry switching, or lockfile bypass');
    assert.ok(integrityResult.output?.includes('EINTEGRITY') ||
      integrityResult.output?.includes('integrity checksum failed'),
      'The original integrity failure must remain visible for manual diagnosis');

    // TypeScript export and malformed tsconfig failures must surface actionable diagnostics.
    const tsDiagnosticProject = join(tempRoot, 'npm-ts-diagnostic-project');
    mkdirSync(join(tsDiagnosticProject, 'node_modules'), {recursive: true});
    writeFileSync(join(tsDiagnosticProject, 'package.json'), JSON.stringify({
      name: 'npm-ts-diagnostic-project',
      version: '1.0.0',
      scripts: {build: 'tsc --noEmit && vite build'},
    }));
    writeFileSync(join(tsDiagnosticProject, 'tsconfig.json'), '{ invalid config }');
    const tsDiagnosticRunner = {
      resolveExecutable: () => 'npm',
      run: async () => {throw new Error('unused');},
      runCommandString: async () => ({
        exitCode: 2,
        stdout: [
          `src/core/engine.ts(4,36): error TS2459: Module '"./format"' declares 'TimerView' locally, but it is not exported.`,
          'tsconfig.json(1,1): error TS5092: The root value of a tsconfig.json file must be an object.',
          `tsconfig.json(22,2): error TS1127: Invalid character.`,
        ].join('\\n'),
        stderr: '',
        timedOut: false,
        durationMs: 5,
      }),
    } as unknown as ISandboxProcessRunner;
    const tsDiagnosticCertifier = new ExecutionCertifier(store, tsDiagnosticRunner, worktrees, hub);
    const tsDiagnosticResult = await tsDiagnosticCertifier.runShellGate({
      id: 'npm-ts-diagnostic-run',
      worktreePath: tsDiagnosticProject,
      verifyCommand: 'npm run build && npm test',
    } as WorkflowRunRecord, {gateCommand: null});
    assert.equal(tsDiagnosticResult.passed, false);
    assert.ok(tsDiagnosticResult.output?.includes('TypeScript 导出错误诊断'));
    assert.ok(tsDiagnosticResult.output?.includes('TimerView'));
    assert.ok(tsDiagnosticResult.output?.includes('TypeScript 配置诊断'));
    assert.ok(tsDiagnosticResult.output?.includes('全角标点'));
    assert.ok(readFileSync(join(tsDiagnosticProject, 'tsconfig.json'), 'utf8') === '{ invalid config }',
      'An existing malformed tsconfig must be diagnosed, not silently overwritten');

    // 6. Windows shell builtin gate + Constitution blocked-command enforcement + orphan worktree cleanup
    const echoGate = await runner.runCommandString(
      'echo Verification gate passed',
      repoDir,
    );
    assert.equal(echoGate.exitCode, 0);
    assert.ok(echoGate.stdout.includes('Verification gate passed'));
    runner.setBlockedCommandPatterns(['danger_custom_block']);
    await assert.rejects(
      () => runner.runCommandString('echo danger_custom_block', repoDir),
      /POLICY_BLOCKED/,
    );
    await worktrees.cleanupOrphanWorktrees(repoDir);

    console.log(
      '[PASS] orchestrator-and-sandbox: Worktree + HumanGate + GhostNode + Rework + Constitution + Cleanup',
    );
  } finally {
    store.close();
    rmSync(tempRoot, {recursive: true, force: true});
  }
}

void run().catch(err => {
  console.error(err);
  process.exit(1);
});
