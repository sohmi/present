import { describe, expect, it } from 'vitest';

import type { PublicSessionState } from './api';
import { findPollWinners, isLivePollReveal, safePollCount } from './pollReveal';

function snapshot(
  blockState: 'pending' | 'open' | 'closed' | 'revealed',
  overrides: Partial<PublicSessionState> = {},
): PublicSessionState {
  return {
    session_id: 's1',
    experience_title: 'Quiz',
    join_code: 'ABC234',
    join_url: 'http://localhost:3000/s/ABC234',
    participant_count: 0,
    status: 'live',
    revision: 1,
    current_block_id: 'poll-1',
    current_block: {
      id: 'poll-1',
      type: 'poll',
      position: 0,
      state: blockState,
      config: { question: 'Pick one', options: ['A', 'B'] },
    },
    submission_count: 0,
    distribution: null,
    own_submission: null,
    ...overrides,
  };
}

describe('poll reveal helpers', () => {
  it('finds a single highest option and every option tied for the lead', () => {
    expect(findPollWinners(['A', 'B'], { A: 2, B: 1 }, 3)).toEqual(['A']);
    expect(findPollWinners(['A', 'B', 'C'], { A: 2, B: 2, C: 1 }, 5)).toEqual(['A', 'B']);
    expect(findPollWinners(['A', 'B', 'C'], { A: 1, B: 1, C: 1 }, 3)).toEqual(['A', 'B', 'C']);
  });

  it('treats zero-vote or invalid counts as having no winner', () => {
    expect(findPollWinners(['A', 'B'], { A: 0, B: 0 }, 0)).toEqual([]);
    expect(findPollWinners(['A', 'B'], {}, 0)).toEqual([]);
    expect(findPollWinners(['A', 'B'], { A: 0, B: 0 }, 2)).toEqual([]);
    expect(findPollWinners(['A', 'B'], { A: Number.NaN, B: -4 }, 2)).toEqual([]);
    expect(safePollCount({ A: Number.POSITIVE_INFINITY }, 'A')).toBe(0);
  });

  it('detects only a live transition from another state to revealed on the same poll', () => {
    expect(isLivePollReveal(snapshot('open'), snapshot('revealed'))).toBe(true);
    expect(isLivePollReveal(snapshot('closed'), snapshot('revealed'))).toBe(true);
    expect(isLivePollReveal(null, snapshot('revealed'))).toBe(false);
    expect(isLivePollReveal(snapshot('revealed'), snapshot('revealed'))).toBe(false);
    expect(isLivePollReveal(snapshot('open'), snapshot('open'))).toBe(false);
    expect(
      isLivePollReveal(
        snapshot('open'),
        snapshot('open', {
          current_block_id: 'poll-2',
          current_block: { ...snapshot('revealed').current_block!, id: 'poll-2' },
        }),
      ),
    ).toBe(false);
    expect(
      isLivePollReveal(snapshot('open'), snapshot('revealed', { session_id: 'other-session' })),
    ).toBe(false);
  });
});
