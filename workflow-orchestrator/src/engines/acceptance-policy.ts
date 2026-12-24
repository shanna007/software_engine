import type {AcceptanceCriterion} from '../shared/types.ts';

/**
 * Resolve only an AC-owned verification command.
 * Module-level gate commands are deliberately excluded: one broad module gate
 * must not be reused as proof for multiple independent acceptance criteria.
 */
export function resolveAcceptanceVerificationCommand(
  criterion: Pick<AcceptanceCriterion, 'verifyCommand'>,
): string | null {
  const command = criterion.verifyCommand?.trim();
  return command ? command : null;
}


/**
 * Detect a successful-looking command that did not execute any test cases.
 * Exit code zero alone is not sufficient evidence for an AC-specific test.
 */
export function hasNoTestExecutionEvidence(output: string): boolean {
  return /#\s*tests\s+0\b|no\s+test\s+files?\s+found|no\s+tests?\s+(?:found|matched|executed)|0\s+tests?\s+(?:passed|executed|matched)|tests?\s*:\s*0\s+(?:passed|total)/i.test(output);
}
