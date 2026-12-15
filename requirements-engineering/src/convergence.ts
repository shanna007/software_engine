import {hash} from './repository.ts';

export type ConvergenceDecision = 'continue' | 'converged' | 'needs_human';
export type ConvergenceReason =
  | 'core_goal_satisfied'
  | 'explicit_blocker'
  | 'discussion_budget_exhausted'
  | 'no_substantive_progress';

export interface ConvergenceState {
  candidateFingerprint: string;
  blockerKeys: string[];
  stagnantRounds: number;
  decision: ConvergenceDecision;
  reason: ConvergenceReason;
}

export function normalizeDiscussionText(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\\p{P}\\p{S}\\p{Z}\\s]/gu, '');
}

export function deduplicateBlockers(blockers: readonly string[]): string[] {
  const seen = new Set<string>();
  return blockers.filter(blocker => {
    const key = normalizeDiscussionText(blocker);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(blocker => blocker.trim());
}

export function assessConvergence(input: {
  previous?: {candidate: string; blockers: readonly string[]};
  candidate: string;
  blockers: readonly string[];
  round: number;
  maxRounds: number;
  state: 'resolved' | 'discussing' | 'blocked';
}): ConvergenceState {
  const candidateFingerprint = hash(normalizeDiscussionText(input.candidate));
  const blockerKeys = [...new Set(input.blockers.map(normalizeDiscussionText).filter(Boolean))].sort();
  const previousBlockerKeys = input.previous
    ? [...new Set(input.previous.blockers.map(normalizeDiscussionText).filter(Boolean))].sort()
    : [];
  const progressed = !input.previous ||
    hash(normalizeDiscussionText(input.previous.candidate)) !== candidateFingerprint ||
    JSON.stringify(previousBlockerKeys) !== JSON.stringify(blockerKeys);
  const stagnantRounds = progressed ? 0 : 1;

  // A repeated unchanged round increments the prior persisted stagnation counter at the call site.
  if (input.state === 'resolved' && input.blockers.length === 0) {
    return {candidateFingerprint, blockerKeys, stagnantRounds: 0, decision: 'converged', reason: 'core_goal_satisfied'};
  }
  if (input.state === 'blocked') {
    return {candidateFingerprint, blockerKeys, stagnantRounds, decision: 'needs_human', reason: 'explicit_blocker'};
  }
  if (input.round >= input.maxRounds) {
    return {candidateFingerprint, blockerKeys, stagnantRounds, decision: 'needs_human', reason: 'discussion_budget_exhausted'};
  }
  return {candidateFingerprint, blockerKeys, stagnantRounds, decision: 'continue', reason: 'discussion_budget_exhausted'};
}
