import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {AcceptanceCriterion} from '../shared/types.ts';

/**
 * Resolve an AC-owned command, or derive a safe test-name filter from the
 * project's declared test script. The test title must contain the AC code;
 * zero matching tests are still rejected by the execution-evidence check.
 */
export function resolveAcceptanceVerificationCommand(
  criterion: Pick<AcceptanceCriterion, 'verifyCommand'> &
    Partial<Pick<AcceptanceCriterion, 'id' | 'code'>>,
  projectRoot?: string,
): string | null {
  const explicit = criterion.verifyCommand?.trim();
  if (explicit) return explicit;
  if (!projectRoot) return null;

  const code = criterion.code?.trim() || criterion.id?.trim() || '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(code)) return null;

  let testScript = '';
  try {
    const manifest = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')) as {
      scripts?: Record<string, unknown>;
    };
    testScript = typeof manifest.scripts?.test === 'string'
      ? manifest.scripts.test.trim()
      : '';
  } catch {
    return null;
  }
  if (!testScript) return null;

  if (/\bnode(?:\.exe)?\s+--test\b/i.test(testScript)) {
    return `npm test -- --test-name-pattern="${code}"`;
  }
  if (/\bvitest\b/i.test(testScript)) {
    return `npm test -- -t "${code}"`;
  }
  if (/\bjest\b|\breact-scripts\s+test\b/i.test(testScript)) {
    return `npm test -- -t "${code}"`;
  }
  if (/\bplaywright\b/i.test(testScript)) {
    return `npm test -- --grep "${code}"`;
  }
  if (/\bmocha\b/i.test(testScript)) {
    return `npm test -- --grep "${code}"`;
  }
  return null;
}

/**
 * Detect a successful-looking command that did not execute any test cases.
 * A zero exit code alone is not sufficient evidence for an AC.
 */
export function hasNoTestExecutionEvidence(output: string): boolean {
  const text = output.toLowerCase();
  return /no test files found|no tests found|no tests matching|no tests to run|0 tests?\b|# tests\s+0|tests?\s+0\s+passed|test files?\s+0|collected\s+0\s+items|no matching tests/i.test(text);
}
