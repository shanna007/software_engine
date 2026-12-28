import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {discoverProjectVerificationCommand, isNpmLockfileOutOfSync} from '../src/engines/certifier.ts';

const npmCiMissingPackages = [
  'npm error code EUSAGE',
  'npm error Missing: debug@4.4.3 from lock file',
  'npm error Missing: gensync@1.0.0-beta.2 from lock file',
  'npm error Missing: json5@2.2.3 from lock file',
].join(String.fromCharCode(10));

assert.equal(isNpmLockfileOutOfSync(npmCiMissingPackages), true,
  'npm ci missing-from-lock-file diagnostics must trigger the lockfile recovery path');
assert.equal(isNpmLockfileOutOfSync(
  'npm error Missing: debug@4.4.3 from lock file',
), true, 'the explicit missing-from-lock-file signature is sufficient even when npm omits the EUSAGE header');
assert.equal(isNpmLockfileOutOfSync(
  'npm ERR! code EUSAGE\\nnpm ERR! The \`npm ci\` command can only install packages when your package.json and package-lock.json are in sync.',
), true, 'the older npm EUSAGE wording must remain supported');
assert.equal(isNpmLockfileOutOfSync(
  'npm error code ECONNRESET\\nnpm error network request failed',
), false, 'network failures must not be misclassified as lockfile drift');
assert.equal(isNpmLockfileOutOfSync(
  'npm error code E401\\nnpm error request unauthorized',
), false, 'authentication failures must not trigger lockfile recovery');
assert.equal(isNpmLockfileOutOfSync(
  'npm error code EUSAGE\\nnpm error Invalid tag name',
), false, 'unrelated EUSAGE failures must not trigger lockfile recovery');

const root = mkdtempSync(join(tmpdir(), 'auto-verify-command-'));
try {
  const manifest = (scripts: Record<string, string>) =>
    writeFileSync(join(root, 'package.json'), JSON.stringify({scripts}), 'utf8');

  manifest({build: 'vite build', test: 'vitest run'});
  assert.equal(discoverProjectVerificationCommand(root).command, 'npm run build && npm test');

  manifest({build: 'vite build'});
  const buildOnly = discoverProjectVerificationCommand(root);
  assert.equal(buildOnly.command, 'npm run build');
  assert.match(buildOnly.note, /测试状态仍为未验证/);

  manifest({test: 'vitest run'});
  assert.equal(discoverProjectVerificationCommand(root).command, 'npm test');

  manifest({dev: 'vite'});
  assert.equal(discoverProjectVerificationCommand(root).command, null,
    'a dev-only package must not invent npm test or npm run build');

  rmSync(join(root, 'package.json'));
  writeFileSync(join(root, 'pyproject.toml'), '[tool.pytest.ini_options]');
  assert.equal(discoverProjectVerificationCommand(root).command, 'python -m pytest');
} finally {
  rmSync(root, {recursive: true, force: true});
}

console.log('npm lockfile recovery and project-aware verification checks passed.');
