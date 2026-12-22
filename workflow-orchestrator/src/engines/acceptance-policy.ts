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
