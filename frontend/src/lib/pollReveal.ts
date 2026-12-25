import type { PublicSessionState } from './api';

export const REVEAL_COUNTDOWN_SECONDS = 3;
export const REVEAL_COUNTDOWN_STEP_MS = 700;

/**
 * True only when the same current poll transitions from a non-revealed state
 * to revealed between consecutive snapshots.
 */
export function isLivePollReveal(
  previous: PublicSessionState | null,
  next: PublicSessionState,
): boolean {
  if (!previous || previous.session_id !== next.session_id) {
    return false;
  }
  if (previous.current_block_id !== next.current_block_id) {
    return false;
  }
  if (next.current_block?.type !== 'poll' || next.current_block.state !== 'revealed') {
    return false;
  }
  return previous.current_block?.state !== 'revealed';
}

export function safePollCount(counts: Record<string, number>, option: string): number {
  const value = counts[option];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Return every option tied for the highest positive count. Zero-vote polls
 * (or counts with no positive value) have no winner.
 */
export function findPollWinners(
  options: string[],
  counts: Record<string, number>,
  total: number,
): string[] {
  if (total <= 0) {
    return [];
  }
  const highest = options.reduce((max, option) => Math.max(max, safePollCount(counts, option)), 0);
  if (highest <= 0) {
    return [];
  }
  return options.filter((option) => safePollCount(counts, option) === highest);
}
