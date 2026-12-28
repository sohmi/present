import type { BattlePhase, PublicBlock } from './api';

export type SoundCue = 'join' | 'countdown' | 'fanfare';

export type FinalizedBattleResult = 'none' | 'winner' | 'tie';

type AudioContextConstructor = new () => AudioContext;

interface ToneSpec {
  type: OscillatorType;
  frequency: number;
  endFrequency?: number;
  startOffset: number;
  duration: number;
  volume: number;
}

const FANFARE_NOTES = [
  { frequency: 523.25, startOffset: 0, duration: 0.16 },
  { frequency: 659.25, startOffset: 0.12, duration: 0.16 },
  { frequency: 783.99, startOffset: 0.24, duration: 0.18 },
  { frequency: 1046.5, startOffset: 0.38, duration: 0.42 },
] as const;

function audioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const scoped = window as Window & { webkitAudioContext?: AudioContextConstructor };
  const constructor: AudioContextConstructor | undefined =
    window.AudioContext ?? scoped.webkitAudioContext;
  return typeof constructor === 'function' ? constructor : null;
}

function battlePhase(block: PublicBlock): BattlePhase {
  if (block.phase) {
    return block.phase;
  }
  if (
    block.state === 'pending' ||
    block.state === 'ready' ||
    block.state === 'active' ||
    block.state === 'finalized'
  ) {
    return block.state;
  }
  return 'open';
}

/**
 * Classifies a finalized battle for the Present winner fanfare. Ties and
 * zero-tap rounds have no winner; non-finalized or non-battle blocks are ignored.
 */
export function finalizedBattleResult(block: PublicBlock | null): FinalizedBattleResult {
  if (!block || block.type !== 'emoji_battle' || battlePhase(block) !== 'finalized') {
    return 'none';
  }
  if (block.winner_side === 0 || block.winner_side === 1) {
    return 'winner';
  }
  if (block.winner_side === null) {
    return 'tie';
  }
  const totals = [block.totals?.[0] ?? 0, block.totals?.[1] ?? 0];
  return totals[0] === totals[1] ? 'tie' : 'winner';
}

/**
 * Synthesizes short Present cues with the Web Audio API only: no files or
 * dependencies. The context is created on a user gesture and guarded for
 * browsers without AudioContext support.
 */
export class PresentSoundEngine {
  private context: AudioContext | null = null;

  unlock(): boolean {
    if (!this.context) {
      const constructor = audioContextConstructor();
      if (!constructor) {
        return false;
      }
      try {
        this.context = new constructor();
      } catch {
        this.context = null;
        return false;
      }
    }
    this.resume();
    return true;
  }

  mute(): void {
    const context = this.context;
    if (!context || context.state === 'closed' || context.state === 'suspended') {
      return;
    }
    try {
      void context.suspend().catch(() => undefined);
    } catch {
      // Suspending is best-effort; the hook also stops scheduling new cues.
    }
  }

  play(cue: SoundCue): void {
    const context = this.context;
    if (!context || context.state === 'closed') {
      return;
    }
    this.resume();
    const now = context.currentTime + 0.01;
    if (cue === 'join') {
      this.scheduleTone(context, now, {
        type: 'sine',
        frequency: 420,
        endFrequency: 720,
        startOffset: 0,
        duration: 0.13,
        volume: 0.09,
      });
      return;
    }
    if (cue === 'countdown') {
      this.scheduleTone(context, now, {
        type: 'triangle',
        frequency: 880,
        startOffset: 0,
        duration: 0.09,
        volume: 0.08,
      });
      return;
    }
    for (const note of FANFARE_NOTES) {
      this.scheduleTone(context, now, {
        type: 'triangle',
        frequency: note.frequency,
        startOffset: note.startOffset,
        duration: note.duration,
        volume: 0.08,
      });
    }
  }

  dispose(): void {
    const context = this.context;
    this.context = null;
    if (!context || context.state === 'closed') {
      return;
    }
    try {
      void context.close().catch(() => undefined);
    } catch {
      // Closing is best-effort during unmount.
    }
  }

  private resume(): void {
    const context = this.context;
    if (!context || context.state !== 'suspended') {
      return;
    }
    try {
      void context.resume().catch(() => undefined);
    } catch {
      // Playback stays silent if the browser refuses to resume the context.
    }
  }

  private scheduleTone(context: AudioContext, now: number, tone: ToneSpec): void {
    const start = now + tone.startOffset;
    const end = start + tone.duration;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = tone.type;
    oscillator.frequency.setValueAtTime(tone.frequency, start);
    if (tone.endFrequency !== undefined) {
      oscillator.frequency.exponentialRampToValueAtTime(tone.endFrequency, end);
    }
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(tone.volume, start + Math.min(0.015, tone.duration / 3));
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(start);
    oscillator.stop(end + 0.02);
  }
}
