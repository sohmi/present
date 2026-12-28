import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PublicBlock } from './api';
import { finalizedBattleResult, PresentSoundEngine } from './presentSound';
import { FakeAudioContext } from '../test/fakeAudio';

function battleBlock(overrides: Partial<PublicBlock> = {}): PublicBlock {
  return {
    id: 'battle-1',
    type: 'emoji_battle',
    position: 0,
    state: 'finalized',
    config: { title: 'Frogs vs Octopuses', emojis: ['🐸', '🐙'] },
    phase: 'finalized',
    winner_side: 0,
    totals: [4, 2],
    ...overrides,
  };
}

describe('PresentSoundEngine', () => {
  beforeEach(() => {
    FakeAudioContext.reset();
    vi.stubGlobal('AudioContext', FakeAudioContext);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('unlocks on demand and synthesizes pop, beep and fanfare cues without audio files', () => {
    const engine = new PresentSoundEngine();
    engine.play('join');
    expect(FakeAudioContext.instances).toHaveLength(0);

    expect(engine.unlock()).toBe(true);
    expect(FakeAudioContext.instances).toHaveLength(1);
    const context = FakeAudioContext.latest();
    expect(context.state).toBe('running');
    expect(context.resumeCalls).toBe(1);

    engine.play('join');
    expect(context.oscillators).toHaveLength(1);
    const pop = context.oscillators[0];
    expect(pop.type).toBe('sine');
    expect(pop.frequency.events.map((event) => [event.kind, event.value])).toEqual([
      ['set', 420],
      ['ramp', 720],
    ]);
    expect(pop.startedAt).not.toBeNull();
    expect(pop.stoppedAt).not.toBeNull();
    expect(context.gains[0].connections).toEqual([context.destination]);

    engine.play('countdown');
    expect(context.oscillators).toHaveLength(2);
    const beep = context.oscillators[1];
    expect(beep.type).toBe('triangle');
    expect(beep.frequency.events[0]).toMatchObject({ kind: 'set', value: 880 });

    engine.play('fanfare');
    expect(context.oscillators).toHaveLength(6);
    expect(
      context.oscillators.slice(2).map((oscillator) => oscillator.frequency.events[0].value),
    ).toEqual([523.25, 659.25, 783.99, 1046.5]);
    expect(
      new Set(context.oscillators.slice(2).map((oscillator) => oscillator.startedAt)).size,
    ).toBe(4);

    engine.mute();
    expect(context.suspendCalls).toBe(1);
    expect(context.state).toBe('suspended');
    engine.unlock();
    expect(context.state).toBe('running');
    expect(context.resumeCalls).toBe(2);

    engine.dispose();
    expect(context.closeCalls).toBe(1);
    expect(context.state).toBe('closed');
  });

  it('stays silent and safe when the browser has no Web Audio support', () => {
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);
    const engine = new PresentSoundEngine();
    expect(engine.unlock()).toBe(false);
    expect(() => engine.play('fanfare')).not.toThrow();
    expect(() => engine.mute()).not.toThrow();
    expect(() => engine.dispose()).not.toThrow();
  });
});

describe('finalizedBattleResult', () => {
  it('recognizes winners, ties, non-finalized battles and other block types', () => {
    expect(finalizedBattleResult(battleBlock())).toBe('winner');
    expect(finalizedBattleResult(battleBlock({ winner_side: 1 }))).toBe('winner');
    expect(finalizedBattleResult(battleBlock({ winner_side: null, totals: [2, 2] }))).toBe('tie');
    expect(
      finalizedBattleResult(battleBlock({ winner_side: 1, state: 'active', phase: 'active' })),
    ).toBe('none');
    expect(finalizedBattleResult(battleBlock({ winner_side: undefined, totals: [3, 1] }))).toBe(
      'winner',
    );
    expect(finalizedBattleResult(battleBlock({ winner_side: undefined, totals: [1, 1] }))).toBe(
      'tie',
    );
    expect(finalizedBattleResult(null)).toBe('none');
    expect(
      finalizedBattleResult({
        id: 'poll-1',
        type: 'poll',
        position: 0,
        state: 'revealed',
        config: { question: 'Ready?', options: ['Yes', 'No'] },
      }),
    ).toBe('none');
  });
});
