import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, api, apiRequest, clearCsrfTokenCache } from './api';
import { blockSummary, validateAndNormalizeBlock, type Block } from './blocks';
import { MockApi, makeUser } from '../test/mockApi';

function battleBlock(title: string, emojis: string[]): Block {
  return {
    id: 'b1',
    type: 'emoji_battle',
    position: 0,
    config: { title, emojis },
  };
}

function battleSession(overrides: { id: string; status?: 'live' | 'ended' }) {
  return {
    id: overrides.id,
    experience_title: 'Battle Session',
    status: overrides.status ?? 'live',
    join_code: 'BAT234',
    revision: 1,
    current_block_id: 'battle-1',
    blocks: [
      {
        id: 'battle-1',
        type: 'emoji_battle' as const,
        position: 0,
        state: 'active' as const,
        config: { title: 'Clash', emojis: ['🔥', '💧'] },
        battle: {
          phase: 'active' as const,
          remaining_ms: 20000,
          participants: [{ participant_id: 'p-1', side: 0 as const, total: 3 }],
        },
      },
      {
        id: 'content-1',
        type: 'content' as const,
        position: 1,
        config: { title: 'After', body: '', image_url: null },
      },
    ],
    participants: [{ id: 'p-1', display_name: 'Asha' }],
  };
}

describe('emoji battle block helpers', () => {
  it('normalizes title and emojis and summarizes the block', () => {
    expect(
      validateAndNormalizeBlock('emoji_battle', {
        title: '  Clash  ',
        emojis: [' 🔥 ', ' 💧 '],
      }),
    ).toEqual({
      config: { title: 'Clash', emojis: ['🔥', '💧'] },
      errors: [],
    });
    expect(
      validateAndNormalizeBlock('emoji_battle', {
        title: '   ',
        emojis: ['🐱', '🐶'],
      }).config,
    ).toEqual({ title: '', emojis: ['🐱', '🐶'] });

    expect(blockSummary(battleBlock('', ['🐱', '🐶']))).toBe('🐱 vs 🐶');
    expect(blockSummary(battleBlock('Clash', ['🐱', '🐶']))).toBe('Clash');
  });

  it('rejects blank, duplicate, oversized and control-character emojis', () => {
    const blankAndLong = validateAndNormalizeBlock('emoji_battle', {
      title: 'Clash',
      emojis: ['', '🔥'.repeat(17)],
    });
    expect(blankAndLong.config).toBeNull();
    expect(blankAndLong.errors).toEqual(
      expect.arrayContaining([
        'Emoji 1 must not be blank.',
        'Emoji 2 must be at most 16 characters.',
      ]),
    );

    const duplicate = validateAndNormalizeBlock('emoji_battle', {
      title: '',
      emojis: ['💧', '💧'],
    });
    expect(duplicate.config).toBeNull();
    expect(duplicate.errors).toContain('Emoji 2 duplicates emoji 1.');

    const control = validateAndNormalizeBlock('emoji_battle', {
      title: '',
      emojis: ['⚡\u0007', '🌊'],
    });
    expect(control.config).toBeNull();
    expect(control.errors).toContain('Emoji 1 must not contain control characters.');

    const wrongCount = validateAndNormalizeBlock('emoji_battle', {
      title: '',
      emojis: ['🔥'],
    });
    expect(wrongCount.config).toBeNull();
    expect(wrongCount.errors).toContain('Provide exactly 2 emojis.');

    const longTitle = validateAndNormalizeBlock('emoji_battle', {
      title: 'x'.repeat(81),
      emojis: ['🔥', '💧'],
    });
    expect(longTitle.config).toBeNull();
    expect(longTitle.errors).toContain('Emoji battle title must be at most 80 characters.');
  });
});

describe('emoji battle API and mock', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearCsrfTokenCache();
  });

  it('validates emoji battle configs through the mock block endpoints', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      experiences: [{ id: 'exp-1', title: 'Battle Draft', draft_version: 1 }],
    });
    vi.stubGlobal('fetch', mockApi.fetch);

    const created = await api.addBlock('exp-1', 1, {
      type: 'emoji_battle',
      config: { title: '  Clash ', emojis: [' 🔥 ', ' 💧 '] },
    });
    expect(created.blocks[0].config).toEqual({ title: 'Clash', emojis: ['🔥', '💧'] });

    const invalid = await api
      .addBlock('exp-1', created.draft_version, {
        type: 'emoji_battle',
        config: { title: 'Bad', emojis: ['💧', '💧'] },
      })
      .catch((error: unknown) => error);
    expect(invalid).toBeInstanceOf(ApiError);
    expect(invalid).toMatchObject({ status: 422, code: 'validation_error' });
    expect((invalid as ApiError).details.errors).toEqual([
      expect.objectContaining({ msg: 'Emoji 2 duplicates emoji 1.' }),
    ]);
  });

  it('projects battle state privately and publicly without leaking host rows', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's1',
          experience_title: 'Battle Live',
          status: 'live',
          join_code: 'BTL234',
          revision: 2,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Cats vs Dogs', emojis: ['🐱', '🐶'] },
              battle: {
                phase: 'open',
                participants: [{ participant_id: 'p-ben', side: 1 }],
              },
            },
            {
              id: 'battle-2',
              type: 'emoji_battle',
              position: 1,
              config: { title: 'Later', emojis: ['🌞', '🌙'] },
            },
          ],
          participants: [
            { id: 'p-ben', display_name: 'Ben' },
            { id: 'p-cara', display_name: 'Cara' },
          ],
        },
      ],
    });
    vi.stubGlobal('fetch', mockApi.fetch);

    const host = await api.getSession('s1');
    expect(host.blocks[0]).toMatchObject({
      id: 'battle-1',
      type: 'emoji_battle',
      state: 'open',
      title: 'Cats vs Dogs',
      emojis: ['🐱', '🐶'],
      phase: 'open',
      remaining_ms: null,
      totals: [0, 0],
      participant_counts: [0, 1],
      participants: [{ participant_id: 'p-ben', display_name: 'Ben', side: 1, total: 0 }],
    });
    expect(host.blocks[0]).not.toHaveProperty('winner_side');
    expect(host.blocks[1]).not.toHaveProperty('phase');
    expect(host.blocks[1]).not.toHaveProperty('totals');
    expect(host.blocks[1]).not.toHaveProperty('participants');

    await expect(api.chooseBattleSide({ block_id: 'battle-1', side: 0 })).rejects.toMatchObject({
      status: 401,
      code: 'unauthenticated',
      message: 'Join a session first.',
    });

    const joined = await api.join({ code: 'BTL234', displayName: 'Asha' });
    const participantId = joined.participant.id;
    expect(joined.state.current_block).toMatchObject({
      id: 'battle-1',
      type: 'emoji_battle',
      state: 'open',
      config: { title: 'Cats vs Dogs', emojis: ['🐱', '🐶'] },
      title: 'Cats vs Dogs',
      emojis: ['🐱', '🐶'],
      phase: 'open',
      remaining_ms: null,
      totals: [0, 0],
      participant_counts: [0, 1],
      own_side: null,
      own_total: 0,
    });
    expect(joined.state.current_block).not.toHaveProperty('participants');
    expect(joined.state.current_block).not.toHaveProperty('winner_side');

    const anonymousBlock = mockApi.publicState('s1', null).current_block;
    expect(anonymousBlock).not.toHaveProperty('own_side');
    expect(anonymousBlock).not.toHaveProperty('own_total');
    expect(anonymousBlock).not.toHaveProperty('participants');

    await expect(api.chooseBattleSide({ block_id: 'battle-2', side: 0 })).rejects.toMatchObject({
      status: 409,
      code: 'block_not_active',
      message: 'This battle is not the current block.',
    });

    const sideChoice = await api.chooseBattleSide({ block_id: 'battle-1', side: 0 });
    expect(sideChoice.participant).toMatchObject({ id: participantId, display_name: 'Asha' });
    expect(sideChoice.state.current_block).toMatchObject({
      totals: [0, 0],
      participant_counts: [1, 1],
      own_side: 0,
      own_total: 0,
    });
    expect(sideChoice.state.current_block).not.toHaveProperty('participants');

    const repeatedSide = await api.chooseBattleSide({ block_id: 'battle-1', side: 0 });
    expect(repeatedSide.state.revision).toBe(sideChoice.state.revision);
    expect(repeatedSide.state.current_block).toMatchObject({ own_side: 0, own_total: 0 });

    await expect(api.chooseBattleSide({ block_id: 'battle-1', side: 1 })).rejects.toMatchObject({
      status: 409,
      code: 'side_locked',
      message: 'You have already chosen the other side.',
    });

    const invalidSide = await apiRequest('/api/v1/participant/emoji-battle/side', {
      method: 'POST',
      body: { block_id: '', side: 2, extra: true },
    }).catch((error: unknown) => error);
    expect(invalidSide).toBeInstanceOf(ApiError);
    expect(invalidSide).toMatchObject({ status: 422, code: 'validation_error' });
    expect((invalidSide as ApiError).details.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          loc: ['body', 'block_id'],
          msg: 'String should have between 1 and 36 characters',
        }),
        expect.objectContaining({
          loc: ['body', 'side'],
          msg: 'Input should be greater than or equal to 0 and less than or equal to 1',
        }),
        expect.objectContaining({ loc: ['body', 'extra'], type: 'extra_forbidden' }),
      ]),
    );

    const invalidTotal = await apiRequest('/api/v1/participant/emoji-battle/total', {
      method: 'POST',
      body: { block_id: 'battle-1', total: -1, extra: true },
    }).catch((error: unknown) => error);
    expect(invalidTotal).toBeInstanceOf(ApiError);
    expect(invalidTotal).toMatchObject({ status: 422, code: 'validation_error' });
    expect((invalidTotal as ApiError).details.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          loc: ['body', 'total'],
          msg: 'Input should be greater than or equal to 0',
        }),
        expect.objectContaining({ loc: ['body', 'extra'], type: 'extra_forbidden' }),
      ]),
    );

    const floatTotal = await apiRequest('/api/v1/participant/emoji-battle/total', {
      method: 'POST',
      body: { block_id: 'battle-1', total: 1.5 },
    }).catch((error: unknown) => error);
    expect(floatTotal).toBeInstanceOf(ApiError);
    expect((floatTotal as ApiError).details.errors).toEqual([
      expect.objectContaining({ loc: ['body', 'total'], type: 'int_type' }),
    ]);

    await expect(api.submitBattleTotal({ block_id: 'battle-1', total: 1 })).rejects.toMatchObject({
      status: 409,
      code: 'battle_not_active',
      message: 'This battle is not accepting totals.',
    });
  });

  it('starts, scores, and finalizes a battle with side and total endpoints', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's2',
          experience_title: 'Score Demo',
          status: 'live',
          join_code: 'SCR234',
          revision: 1,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Fast round', emojis: ['⚡', '🌊'] },
            },
            {
              id: 'battle-2',
              type: 'emoji_battle',
              position: 1,
              config: { title: 'Later', emojis: ['🌞', '🌙'] },
            },
          ],
          participants: [{ id: 'p-cara', display_name: 'Cara' }],
        },
      ],
    });
    vi.stubGlobal('fetch', mockApi.fetch);

    const joined = await api.join({ code: 'SCR234', displayName: 'Asha' });
    const ashaId = joined.participant.id;
    await api.chooseBattleSide({ block_id: 'battle-1', side: 0 });

    const ready = await api.controlSession('s2', 'open');
    const readyBlock = ready.blocks.find((block) => block.id === 'battle-1');
    expect(readyBlock).toMatchObject({ state: 'ready', phase: 'ready' });
    expect(readyBlock?.remaining_ms).toBeGreaterThan(0);
    expect(readyBlock?.remaining_ms).toBeLessThanOrEqual(3000);
    expect(readyBlock).not.toHaveProperty('winner_side');

    await expect(api.chooseBattleSide({ block_id: 'battle-1', side: 0 })).rejects.toMatchObject({
      status: 409,
      code: 'side_selection_closed',
      message: 'Side selection is closed for this battle.',
    });
    await expect(api.controlSession('s2', 'open')).rejects.toMatchObject({
      status: 409,
      code: 'already_started',
      message: 'This battle has already started.',
    });

    const session = mockApi.sessions.find((item) => item.id === 's2');
    if (!session) {
      throw new Error('Seeded session missing');
    }
    const battle = session.battles['battle-1'];
    session.blocks[0].state = 'active';
    battle.phase = 'active';
    battle.deadline = null;
    battle.remaining_ms = 20000;

    const ashaCookie = mockApi.participant;
    mockApi.participant = {
      sessionId: 's2',
      participant: {
        id: 'p-cara',
        display_name: 'Cara',
        joined_at: '2026-01-01T00:00:00.000000Z',
      },
    };
    await expect(api.submitBattleTotal({ block_id: 'battle-1', total: 1 })).rejects.toMatchObject({
      status: 409,
      code: 'side_not_chosen',
      message: 'Choose a side before tapping.',
    });
    mockApi.participant = ashaCookie;

    expect(await api.submitBattleTotal({ block_id: 'battle-1', total: 5 })).toEqual({
      block_id: 'battle-1',
      accepted_total: 5,
      side: 0,
      state: 'active',
      phase: 'active',
      remaining_ms: 20000,
    });
    expect(await api.submitBattleTotal({ block_id: 'battle-1', total: 3 })).toMatchObject({
      accepted_total: 5,
      side: 0,
    });
    expect(await api.submitBattleTotal({ block_id: 'battle-1', total: 8 })).toMatchObject({
      accepted_total: 8,
      side: 0,
    });

    const livePublic = await api.participantMe();
    expect(livePublic.state.current_block).toMatchObject({
      state: 'active',
      phase: 'active',
      totals: [8, 0],
      participant_counts: [1, 0],
      own_side: 0,
      own_total: 8,
    });
    expect(livePublic.state.current_block).not.toHaveProperty('participants');

    const liveHost = await api.getSession('s2');
    expect(liveHost.blocks[0]).toMatchObject({
      state: 'active',
      phase: 'active',
      totals: [8, 0],
      participant_counts: [1, 0],
    });
    expect(liveHost.blocks[0].participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          participant_id: ashaId,
          display_name: 'Asha',
          side: 0,
          total: 8,
        }),
      ]),
    );
    expect(liveHost.blocks[1]).not.toHaveProperty('phase');
    expect(liveHost.blocks[1]).not.toHaveProperty('participants');

    const finalized = await api.controlSession('s2', 'reveal');
    const finalBlock = finalized.blocks.find((block) => block.id === 'battle-1');
    expect(finalBlock).toMatchObject({
      state: 'finalized',
      phase: 'finalized',
      remaining_ms: 0,
      totals: [8, 0],
      participant_counts: [1, 0],
      winner_side: 0,
    });
    expect(finalBlock?.participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          participant_id: ashaId,
          display_name: 'Asha',
          side: 0,
          total: 8,
        }),
      ]),
    );

    const finalPublic = await api.participantMe();
    expect(finalPublic.state.current_block).toMatchObject({
      state: 'finalized',
      phase: 'finalized',
      remaining_ms: 0,
      totals: [8, 0],
      winner_side: 0,
      own_side: 0,
      own_total: 8,
      config: { title: 'Fast round', emojis: ['⚡', '🌊'] },
    });
    expect(finalPublic.state.current_block).not.toHaveProperty('participants');

    await expect(api.submitBattleTotal({ block_id: 'battle-1', total: 9 })).rejects.toMatchObject({
      status: 409,
      code: 'battle_finalized',
      message: 'This battle has already finished.',
    });
    await expect(api.controlSession('s2', 'reveal')).rejects.toMatchObject({
      status: 409,
      code: 'already_revealed',
      message: 'This battle has already finished.',
    });
  });

  it('finalizes a battle when moving on or ending the session', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        battleSession({ id: 's-next' }),
        {
          ...battleSession({ id: 's-end' }),
          join_code: 'END234',
        },
      ],
    });
    vi.stubGlobal('fetch', mockApi.fetch);

    const moved = await api.controlSession('s-next', 'next');
    expect(moved.current_block_id).toBe('content-1');
    expect(moved.blocks[0]).toMatchObject({ state: 'finalized' });
    expect(moved.blocks[0]).not.toHaveProperty('phase');
    expect(moved.blocks[0]).not.toHaveProperty('totals');
    expect(moved.blocks[1]).toMatchObject({ state: 'open' });
    const movedSession = mockApi.sessions.find((item) => item.id === 's-next');
    expect(movedSession?.battles['battle-1']).toMatchObject({
      phase: 'finalized',
      remaining_ms: 0,
      totals: [3, 0],
      winner_side: 0,
    });

    const ended = await api.controlSession('s-end', 'end');
    expect(ended.status).toBe('ended');
    expect(ended.blocks[0]).toMatchObject({
      state: 'finalized',
      phase: 'finalized',
      remaining_ms: 0,
      totals: [3, 0],
      winner_side: 0,
    });
  });
});
