import assert from 'node:assert/strict';
import {isNpmLockfileOutOfSync} from '../src/engines/certifier.ts';

const npmCiMissingPackages = [
  'npm error code EUSAGE',
  'npm error Missing: debug@4.4.3 from lock file',
  'npm error Missing: gensync@1.0.0-beta.2 from lock file',
  'npm error Missing: json5@2.2.3 from lock file',
].join('\\n');

assert.equal(isNpmLockfileOutOfSync(npmCiMissingPackages), true,
  'npm ci missing-from-lock-file diagnostics must trigger the lockfile recovery path');
assert.equal(isNpmLockfileOutOfSync(
  'npm ERR! code EUSAGE\\nnpm ERR! The \`npm ci\` command can only install packages when your package.json and package-lock.json are in sync.',
), true, 'the older npm EUSAGE wording must remain supported');
assert.equal(isNpmLockfileOutOfSync(
  'npm error code ECONNRESET\\nnpm error network request failed',
), false, 'network failures must not be misclassified as lockfile drift');
assert.equal(isNpmLockfileOutOfSync(
  'npm error code E401\\nnpm error Missing: debug@4.4.3 from lock file',
), false, 'authentication failures must not trigger lockfile recovery');
assert.equal(isNpmLockfileOutOfSync(
  'npm error code EUSAGE\\nnpm error Invalid tag name',
), false, 'unrelated EUSAGE failures must not trigger lockfile recovery');

console.log('npm lockfile recovery classification checks passed.');
