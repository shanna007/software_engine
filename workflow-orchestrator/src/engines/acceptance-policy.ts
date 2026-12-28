import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {AcceptanceCriterion} from '../shared/types.ts';

/**
 * Resolve only an AC-owned command, or derive a test-name filter from a
 * project's declared npm test script. Never borrow a generic node gate.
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
    const manifestPath = join(projectRoot, 'package.json');
    if (!existsSync(manifestPath)) return null;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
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
    return `node --test --test-name-pattern="${code}"`;
  }
  if (/\bvitest\b/i.test(testScript) || /\bjest\b|\breact-scripts\s+test\b/i.test(testScript)) {
    return `npm test -- -t "${code}"`;
  }
  if (/\bplaywright\b/i.test(testScript) || /\bmocha\b/i.test(testScript)) {
    return `npm test -- --grep "${code}"`;
  }
  return null;
}

/** A zero exit code with no discovered tests is not acceptance evidence. */
export function hasNoTestExecutionEvidence(output: string): boolean {
  return /#\s*tests\s+0\b|#\s*pass\s+0\b|no\s+test\s+files?\s+found|no\s+tests?\s+(?:found|matched|executed)|0\s+tests?\s+(?:passed|executed|matched)|tests?\s*:\s*0\s+(?:passed|total)|0\s+passing\b/i.test(output);
}
