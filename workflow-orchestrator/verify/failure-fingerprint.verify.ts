import assert from 'node:assert/strict';
import {createFailureFingerprint, isNoOpFailureRetry} from '../src/engines/failure-fingerprint.ts';

const first = [
  'src/core/controller.ts(11,45): error TS2305: Module "../shared/contract" has no exported member \'StartResult\'.',
  'src/api/timer.ts(32,8): error TS5097: An import path can only end with a '.ts' extension.',
].join('\\n');
const reorderedAndShifted = [
  'src/api/timer.ts(48,8): error TS5097: An import path can only end with a '.ts' extension.',
  'src/core/controller.ts(19,45): error TS2305: Module "../shared/contract" has no exported member \'StartResult\'.',
].join('\\n');

const firstFingerprint = createFailureFingerprint(first);
assert.equal(firstFingerprint, createFailureFingerprint(reorderedAndShifted),
  'diagnostic identity must ignore source line movement and output order');
assert.notEqual(firstFingerprint, createFailureFingerprint(
  'src/core/controller.ts(19,45): error TS2305: Module "../shared/contract" has no exported member \'StartResult\'.',
), 'removing a diagnostic must change the failure fingerprint');

assert.equal(isNoOpFailureRetry(firstFingerprint, firstFingerprint, 'same patch', 'same patch'), true,
  'same failure plus identical worktree patch must stop automatic retries');
assert.equal(isNoOpFailureRetry(firstFingerprint, firstFingerprint, 'old patch', 'repaired file patch'), false,
  'a changed worktree patch must be allowed another verification attempt');
assert.equal(isNoOpFailureRetry(firstFingerprint, createFailureFingerprint('different failure'), 'same', 'same'), false,
  'a changed failure must not be classified as a no-op retry');

console.log('[PASS] failure-fingerprint: stable diagnostics + no-op retry stop + changed patch allowance');
