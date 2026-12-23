import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {repairNpmPeerDependencyConflict} from '../src/engines/npm-peer-dependency-repair.ts';
import {ExecutionCertifier} from '../src/engines/certifier.ts';
import type {ICapabilityHub} from '../src/adapters/contracts.ts';
import type {IGitWorktreeManager, ISandboxProcessRunner} from '../src/sandbox/contracts.ts';
import type {WorkflowRunRecord} from '../src/shared/types.ts';
import type {OrchestratorStore} from '../src/store/database.ts';

const conflictOutput = [
  'npm error code ERESOLVE',
  'npm error ERESOLVE unable to resolve dependency tree',
  'npm error While resolving: pomodoro-single-page@0.1.0',
  'npm error Found: @testing-library/dom@9.3.4',
  'npm error Could not resolve dependency:',
  'npm error peer @testing-library/dom@">=9.4 <10" from @testing-library/jest-dom@6.10.0',
].join('\n');

function writeManifest(root: string, value: unknown): void {
  writeFileSync(join(root, 'package.json'), JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function readManifest(root: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
}

async function run(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'npm-peer-repair-'));
  try {
    writeManifest(root, {
      name: 'pomodoro-single-page',
      version: '0.1.0',
      devDependencies: {
        '@testing-library/dom': '^9.3.4',
        '@testing-library/jest-dom': '^6.4.8',
        vitest: '^1.6.1',
      },
    });

    const repaired = repairNpmPeerDependencyConflict(root, conflictOutput);
    assert.equal(repaired.detected, true);
    assert.equal(repaired.repaired, true);
    assert.equal(repaired.packageName, '@testing-library/dom');
    assert.equal(repaired.previousRange, '^9.3.4');
    assert.equal(repaired.requiredRange, '>=9.4 <10');
    const manifest = readManifest(root);
    const manifestDependencies = manifest.devDependencies as Record<string, unknown>;
    assert.equal(manifestDependencies['@testing-library/dom'], '>=9.4 <10');
    assert.equal(manifestDependencies['@testing-library/jest-dom'], '^6.4.8');
    assert.equal(manifestDependencies.vitest, '^1.6.1');

    const repeated = repairNpmPeerDependencyConflict(root, conflictOutput);
    assert.equal(repeated.repaired, false, 'the same conflict must not be rewritten repeatedly');
    assert.match(repeated.reason, /相同 peer 范围/);

    writeManifest(root, {
      name: 'transitive-conflict',
      dependencies: {app: '^1.0.0'},
    });
    const transitive = repairNpmPeerDependencyConflict(root, conflictOutput);
    assert.equal(transitive.detected, true);
    assert.equal(transitive.repaired, false);
    assert.match(transitive.reason, /不是项目直接依赖/);

    writeManifest(root, {
      name: 'ambiguous-conflict',
      devDependencies: {'@testing-library/dom': '^9.3.4'},
    });
    const ambiguous = repairNpmPeerDependencyConflict(root, [
      conflictOutput,
      'npm error peer @testing-library/dom@"^8" from another-plugin@1.0.0',
    ].join('\n'));
    assert.equal(ambiguous.detected, true);
    assert.equal(ambiguous.repaired, false);
    assert.match(ambiguous.reason, /无法唯一识别/);

    writeManifest(root, {
      name: 'unsafe-range',
      devDependencies: {'@testing-library/dom': '^9.3.4'},
    });
    const unsafe = repairNpmPeerDependencyConflict(root,
      conflictOutput.replace('">=9.4 <10"', '"^9 || ^10"'));
    assert.equal(unsafe.detected, true);
    assert.equal(unsafe.repaired, false);
    assert.match(unsafe.reason, /不是受支持的简单 semver 范围/);

    writeManifest(root, {name:'vitest-two',devDependencies:{vitest:'^2.1.9','@testing-library/jest-dom':'^8.0.0'}});
    const majorConflict = repairNpmPeerDependencyConflict(root, [
      'npm error code ERESOLVE', 'npm error peer vitest@">=5 <6" from @testing-library/jest-dom@8.0.0',
    ].join('\n'));
    assert.equal(majorConflict.repaired, false, 'must not auto-upgrade Vitest 2 to 5');
    assert.match(majorConflict.reason, /禁止跨主版本升级/);
    assert.equal((readManifest(root).devDependencies as Record<string, unknown>).vitest, '^2.1.9');
    mkdirSync(join(root, 'node_modules'), {recursive: true});
    writeManifest(root, {name:'missing-types',devDependencies:{vitest:'^2.1.9'}});
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({compilerOptions:{types:['vitest/globals','@testing-library/jest-dom']}}));
    writeFileSync(join(root, 'index.html'), '<html><body></body></html>');
    const repairCommands: string[] = [];
    const missingTypeRunner = {
      runCommandString: async (commandLine: string) => {
        repairCommands.push(commandLine);
        return {exitCode: 2, stdout: '', stderr: "error TS2688: Cannot find type definition file for '@testing-library/jest-dom'.", timedOut:false, durationMs:1};
      },
    } as unknown as ISandboxProcessRunner;
    const missingTypeCertifier = new ExecutionCertifier({getConstitutionRule: () => ({blockedCommands: []})} as unknown as OrchestratorStore, missingTypeRunner,
      {} as unknown as IGitWorktreeManager, {} as unknown as ICapabilityHub);
    const missingTypeResult = await missingTypeCertifier.runShellGate(
      {worktreePath:root,verifyCommand:'npm run build'} as unknown as WorkflowRunRecord,
      {gateCommand:'npm run build'});
    assert.equal(missingTypeResult.passed, false);
    assert.deepEqual(repairCommands, ['npm run build'],
      'an undeclared tsconfig type must be reported, not retried with npm ci/install');
    assert.match(missingTypeResult.output ?? '', /未在 package.json 声明/);

    writeManifest(root, {
      name: 'vitest-two-optional-peer',
      devDependencies: {
        vitest: '^2.1.9',
        '@testing-library/jest-dom': '^6.4.8',
      },
    });
    const optionalPeer = repairNpmPeerDependencyConflict(root, [
      'npm error code ERESOLVE',
      'npm error peerOptional vitest@">=0.32.0 <2" from @testing-library/jest-dom@6.4.8',
    ].join('\\n'));
    assert.equal(optionalPeer.detected, true);
    assert.equal(optionalPeer.repaired, false);
    assert.equal(optionalPeer.packageName, 'vitest');
    assert.equal(optionalPeer.peerOwner, '@testing-library/jest-dom');
    assert.equal(optionalPeer.requiredRange, '>=0.32.0 <2');
    assert.match(optionalPeer.reason, /不能反向降级项目的 vitest/);
    assert.ok(optionalPeer.reason.includes('应升级 @testing-library/jest-dom'));
    const optionalManifest = readManifest(root).devDependencies as Record<string, unknown>;
    assert.equal(optionalManifest.vitest, '^2.1.9');
    assert.equal(optionalManifest['@testing-library/jest-dom'], '^6.4.8');

    const nonEresolve = repairNpmPeerDependencyConflict(root, 'npm error code ECONNRESET');
    assert.equal(nonEresolve.detected, false);
    assert.equal(nonEresolve.repaired, false);

    // Exercise the actual deterministic gate recovery path without network access.
    rmSync(join(root, 'node_modules'), {recursive: true, force: true});
    writeManifest(root, {
      name: 'pomodoro-single-page',
      devDependencies: {
        '@testing-library/dom': '^9.3.4',
        '@testing-library/jest-dom': '^6.4.8',
      },
    });
    const commands: string[] = [];
    const fakeRunner = {
      runCommandString: async (commandLine: string) => {
        commands.push(commandLine);
        const failedInstall = commands.length === 1;
        return {
          exitCode: failedInstall ? 1 : 0,
          stdout: failedInstall ? '' : 'deterministic command passed',
          stderr: failedInstall ? conflictOutput : '',
          timedOut: false,
          durationMs: 10,
        };
      },
    } as unknown as ISandboxProcessRunner;
    const fakeStore = {
      getConstitutionRule: () => ({blockedCommands: []}),
    } as unknown as OrchestratorStore;
    const certifier = new ExecutionCertifier(
      fakeStore,
      fakeRunner,
      {} as unknown as IGitWorktreeManager,
      {} as unknown as ICapabilityHub,
    );
    const gateResult = await certifier.runShellGate(
      {
        worktreePath: root,
        verifyCommand: 'npm run build && npm test',
      } as unknown as WorkflowRunRecord,
      {gateCommand: 'npm run build && npm test'},
    );
    assert.equal(gateResult.passed, true);
    assert.deepEqual(commands, [
      'npm install --include=dev --no-audit --no-fund',
      'npm install --include=dev --no-audit --no-fund',
      'npm run build && npm test',
    ]);
    assert.match(gateResult.output ?? '', /npm-peer-repair/);
    assert.equal((readManifest(root).devDependencies as Record<string, unknown>)['@testing-library/dom'], '>=9.4 <10');

    console.log('Bounded npm peer dependency repair checks passed.');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

void run();
