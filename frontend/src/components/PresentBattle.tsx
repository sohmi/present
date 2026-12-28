import { useEffect, useRef, useState } from 'react';

import type { BattlePhase, PublicBlock } from '../lib/api';
import { usePrefersReducedMotion } from '../lib/usePrefersReducedMotion';
import { Confetti } from './Confetti';

const SIDE_COLORS = ['#FFD23F', '#FF5C8A'] as const;

const PRESENT_BATTLE_CSS = `
.present-tug-fill,
.present-tug-marker {
  will-change: width, left;
}

@media (prefers-reduced-motion: no-preference) {
  .present-tug-fill {
    transition: width 650ms cubic-bezier(0.16, 1, 0.3, 1);
  }

  .present-tug-marker {
    transition: left 650ms cubic-bezier(0.16, 1, 0.3, 1);
  }

  @keyframes present-battle-pulse {
    0%,
    100% {
      transform: scale(1);
    }
    50% {
      transform: scale(1.09);
    }
  }

  .present-battle-urgent {
    animation: present-battle-pulse 900ms ease-in-out infinite;
  }
}

@media (prefers-reduced-motion: reduce) {
  .present-tug-fill,
  .present-tug-marker,
  .present-battle-urgent {
    animation: none !important;
    transition: none !important;
  }
}
`;

function resolvePhase(block: PublicBlock): BattlePhase {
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

function useBattleSeconds(remainingMs: number | null, running: boolean, resetKey: string): number {
  const [clock, setClock] = useState(() => ({
    key: resetKey,
    remaining: remainingMs ?? 0,
  }));

  useEffect(() => {
    if (!running || remainingMs === null) {
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setClock({
        key: resetKey,
        remaining: Math.max(0, remainingMs - (Date.now() - startedAt)),
      });
    }, 100);
    return () => window.clearInterval(timer);
  }, [remainingMs, running, resetKey]);

  const remaining = clock.key === resetKey ? clock.remaining : (remainingMs ?? 0);
  return Math.ceil(Math.max(0, remaining) / 1000);
}

interface SidePanelProps {
  side: 0 | 1;
  emoji: string;
  total: number;
  count: number;
  finalized: boolean;
  won: boolean;
}

function SidePanel({ side, emoji, total, count, finalized, won }: SidePanelProps) {
  const color = SIDE_COLORS[side];
  return (
    <div
      data-testid={`present-battle-side-${side}`}
      data-winner={won ? 'true' : undefined}
      className={`flex min-w-0 flex-col items-center justify-center rounded-lg2 border-4 px-3 py-4 text-center motion-reduce:transition-none sm:px-5 sm:py-6 ${
        finalized && !won ? 'opacity-60' : ''
      }`}
      style={{
        borderColor: finalized && !won ? 'rgba(255, 255, 255, 0.18)' : color,
        backgroundColor: won ? color : 'rgba(255, 255, 255, 0.05)',
        color: won ? '#15102B' : '#FFFFFF',
      }}
    >
      <span
        aria-hidden="true"
        className="select-none text-[4.75rem] leading-none sm:text-[7rem] lg:text-[9.5rem] xl:text-[11rem]"
      >
        {emoji}
      </span>
      <span
        className="mt-2 text-xs font-extrabold uppercase tracking-[0.24em] sm:text-sm"
        style={{ color: won ? '#15102B' : color }}
      >
        Side {side === 0 ? 'A' : 'B'}
      </span>
      <span
        data-testid={`present-battle-score-${side}`}
        className="mt-1 font-display text-5xl font-black leading-none sm:text-6xl lg:text-7xl"
        style={{ color: won ? '#15102B' : color }}
      >
        {total}
      </span>
      <span
        className="mt-1 text-xs font-semibold sm:text-sm"
        style={{ color: won ? 'rgba(21, 16, 43, 0.75)' : 'rgba(255, 255, 255, 0.72)' }}
      >
        {count} {count === 1 ? 'player' : 'players'}
      </span>
      {won ? (
        <span className="mt-2 rounded-pill bg-[#15102B] px-3 py-1 text-xs font-extrabold uppercase tracking-[0.18em] text-[#FFD23F]">
          Winner
        </span>
      ) : null}
    </div>
  );
}

interface PresentBattleProps {
  block: PublicBlock;
  paused?: boolean;
  /** Called once per positive second in the get-ready and final-five-second countdowns. */
  onCountdownBeep?: () => void;
}

/**
 * Projector-scale emoji battle stage. Scores, phase and remaining time come
 * from the public snapshot; the countdown ticks locally from the latest
 * server-provided `remaining_ms` and resets whenever a snapshot arrives.
 */
export function PresentBattle({ block, paused = false, onCountdownBeep }: PresentBattleProps) {
  const reducedMotion = usePrefersReducedMotion();
  const phase = resolvePhase(block);
  const emojis: [string, string] = [
    block.emojis?.[0] ?? block.config.emojis?.[0] ?? '',
    block.emojis?.[1] ?? block.config.emojis?.[1] ?? '',
  ];
  const title = (block.title ?? block.config.title ?? '').trim() || 'Emoji battle';
  const totals: [number, number] = [block.totals?.[0] ?? 0, block.totals?.[1] ?? 0];
  const counts: [number, number] = [
    block.participant_counts?.[0] ?? 0,
    block.participant_counts?.[1] ?? 0,
  ];
  const serverRemaining = block.remaining_ms ?? null;
  const ticking = !paused && (phase === 'ready' || phase === 'active' || phase === 'grace');
  const seconds = useBattleSeconds(
    serverRemaining,
    ticking,
    `${block.id}:${phase}:${serverRemaining ?? 'none'}`,
  );
  const lastCountdownBeepRef = useRef<string | null>(null);

  useEffect(() => {
    if (paused || seconds <= 0 || !onCountdownBeep) {
      return;
    }
    const ready = phase === 'ready';
    const finalSeconds = (phase === 'active' || phase === 'grace') && seconds <= 5;
    if (!ready && !finalSeconds) {
      return;
    }
    const beepKey = `${block.id}:${ready ? 'ready' : 'final'}:${seconds}`;
    if (lastCountdownBeepRef.current === beepKey) {
      return;
    }
    lastCountdownBeepRef.current = beepKey;
    onCountdownBeep();
  }, [block.id, onCountdownBeep, paused, phase, seconds]);

  const totalTaps = totals[0] + totals[1];
  const finalized = phase === 'finalized';
  const computedWinner: 0 | 1 | null =
    totals[0] === totals[1] ? null : totals[0] > totals[1] ? 0 : 1;
  const winnerSide: 0 | 1 | null = finalized
    ? block.winner_side === 0 || block.winner_side === 1
      ? block.winner_side
      : block.winner_side === null
        ? null
        : computedWinner
    : null;
  const leftPercent = totalTaps > 0 ? Number(((totals[0] / totalTaps) * 100).toFixed(1)) : 50;
  const rightPercent = Number((100 - leftPercent).toFixed(1));
  const urgent = !paused && (phase === 'active' || phase === 'grace') && seconds <= 5;
  const showConfetti = finalized && winnerSide !== null && totalTaps > 0 && !reducedMotion;

  let phaseContent;
  if (phase === 'pending' || phase === 'open') {
    phaseContent = (
      <div data-testid="present-battle-waiting" className="text-center">
        <p className="font-display text-4xl font-extrabold leading-tight sm:text-5xl lg:text-6xl">
          {phase === 'open' ? 'Pick your side!' : 'Starting soon'}
        </p>
        <p className="mt-3 text-lg font-semibold text-white/75 sm:text-2xl">
          {phase === 'open'
            ? 'Scan the code above and choose an emoji on your phone.'
            : 'Get your phones ready.'}
        </p>
      </div>
    );
  } else if (phase === 'ready') {
    phaseContent = (
      <div data-testid="present-battle-ready" role="status" className="text-center">
        <p className="text-2xl font-extrabold uppercase tracking-[0.28em] text-[#D7A8FF] sm:text-4xl">
          Get ready
        </p>
        <p
          data-testid="present-battle-countdown"
          className="mt-2 font-display text-[8rem] font-black leading-none text-[#FFD23F] sm:text-[10rem] lg:text-[12rem]"
        >
          {seconds}
        </p>
        <p className="text-base font-extrabold uppercase tracking-[0.24em] text-white/75 sm:text-xl">
          seconds
        </p>
      </div>
    );
  } else if (phase === 'active' || phase === 'grace') {
    phaseContent = (
      <div data-testid="present-battle-active" className="text-center">
        <p
          className={`text-lg font-extrabold uppercase tracking-[0.26em] sm:text-2xl ${
            urgent ? 'text-[#FF5C8A]' : 'text-[#D7A8FF]'
          }`}
        >
          {paused
            ? 'Paused'
            : urgent
              ? 'Final seconds!'
              : phase === 'grace'
                ? "Time's up"
                : 'Battle live'}
        </p>
        <p
          data-testid="present-battle-time-left"
          data-urgent={urgent ? 'true' : 'false'}
          className={`mt-1 font-display text-[7rem] font-black leading-none sm:text-[10rem] lg:text-[12rem] ${
            urgent
              ? `text-[#FF5C8A] ${reducedMotion ? '' : 'present-battle-urgent'}`
              : paused
                ? 'text-white/60'
                : 'text-white'
          }`}
        >
          {seconds}
        </p>
        <p
          className={`text-base font-extrabold uppercase tracking-[0.24em] sm:text-xl ${
            urgent ? 'text-[#FF5C8A]' : 'text-white/75'
          }`}
        >
          {paused ? 'Countdown paused' : urgent ? 'Tap now!' : 'seconds left'}
        </p>
      </div>
    );
  } else {
    phaseContent = (
      <div data-testid="present-battle-result" role="status" className="text-center">
        <p className="text-base font-extrabold uppercase tracking-[0.28em] text-[#D7A8FF] sm:text-2xl">
          Final result
        </p>
        {winnerSide === null ? (
          <>
            <p
              data-testid="present-battle-winner"
              className="mt-2 font-display text-5xl font-black leading-tight text-[#D7A8FF] sm:text-6xl lg:text-7xl"
            >
              It&apos;s a tie!
            </p>
            <p
              data-testid={totalTaps === 0 ? 'present-battle-no-taps' : 'present-battle-tie'}
              className="mt-2 text-lg font-semibold text-white/80 sm:text-2xl"
            >
              {totalTaps === 0
                ? 'No taps were cast on either side.'
                : 'Both sides matched each other tap for tap.'}
            </p>
          </>
        ) : (
          <>
            <p className="text-base font-extrabold uppercase tracking-[0.28em] text-[#8CF26B] sm:text-2xl">
              Winner
            </p>
            <p
              data-testid="present-battle-winner"
              className={`mt-2 font-display text-5xl font-black leading-tight sm:text-6xl lg:text-7xl ${
                reducedMotion ? '' : 'reveal-winner-pop'
              }`}
              style={{ color: SIDE_COLORS[winnerSide] }}
            >
              {emojis[winnerSide]} wins!
            </p>
          </>
        )}
        <p
          data-testid="present-battle-final-score"
          className="mt-3 font-display text-3xl font-extrabold text-white sm:text-4xl"
        >
          {emojis[0]} {totals[0]} – {totals[1]} {emojis[1]}
        </p>
      </div>
    );
  }

  return (
    <article
      data-block-type="emoji_battle"
      data-block-state={block.state}
      data-phase={phase}
      data-paused={paused ? 'true' : 'false'}
      data-testid="present-battle"
      className="block-enter relative isolate flex w-full flex-1 flex-col overflow-hidden bg-[#15102B] text-white"
    >
      <style>{PRESENT_BATTLE_CSS}</style>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-28 -top-28 h-80 w-80 rounded-full bg-[#7C5CBF] opacity-30 blur-3xl sm:h-[28rem] sm:w-[28rem]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-32 -left-24 h-72 w-72 rounded-full bg-[#FFD23F] opacity-10 blur-3xl sm:h-96 sm:w-96"
      />

      <div className="relative z-10 mx-auto flex w-full max-w-7xl flex-1 flex-col px-5 py-6 sm:px-10 sm:py-8 lg:px-14">
        <header className="text-center">
          <p className="text-sm font-extrabold uppercase tracking-[0.28em] text-[#D7A8FF] sm:text-base">
            Emoji battle
          </p>
          <h2
            data-testid="present-battle-title"
            className="mt-2 break-words text-balance font-display text-4xl font-extrabold leading-tight sm:text-5xl lg:text-6xl"
          >
            {title}
          </h2>
        </header>

        <div className="mt-6 grid flex-1 items-center gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)_minmax(0,1fr)] sm:gap-6">
          <SidePanel
            side={0}
            emoji={emojis[0]}
            total={totals[0]}
            count={counts[0]}
            finalized={finalized}
            won={finalized && winnerSide === 0}
          />
          <div
            data-testid="present-battle-center"
            className="order-first flex flex-col items-center justify-center py-2 sm:order-none"
          >
            {phaseContent}
          </div>
          <SidePanel
            side={1}
            emoji={emojis[1]}
            total={totals[1]}
            count={counts[1]}
            finalized={finalized}
            won={finalized && winnerSide === 1}
          />
        </div>

        <section aria-label="Tug of war" className="mx-auto mt-6 w-full max-w-6xl">
          <div className="mb-2 flex items-center justify-between gap-3 text-sm font-extrabold uppercase tracking-[0.2em] sm:text-base">
            <span style={{ color: SIDE_COLORS[0] }}>
              {emojis[0]} {totals[0]}
            </span>
            <span className="text-white/60">Tug of war</span>
            <span style={{ color: SIDE_COLORS[1] }}>
              {totals[1]} {emojis[1]}
            </span>
          </div>
          <div
            role="img"
            aria-label={`Tug of war: ${emojis[0]} ${totals[0]}, ${emojis[1]} ${totals[1]}`}
            data-testid="present-battle-tug"
            className="relative h-10 w-full overflow-hidden rounded-pill border-4 border-white/25 bg-white/10 sm:h-14"
          >
            <div
              data-testid="present-battle-tug-fill-0"
              className="present-tug-fill absolute inset-y-0 left-0 motion-reduce:transition-none"
              style={{ width: `${leftPercent}%`, backgroundColor: SIDE_COLORS[0] }}
            />
            <div
              data-testid="present-battle-tug-fill-1"
              className="present-tug-fill absolute inset-y-0 right-0 motion-reduce:transition-none"
              style={{ width: `${rightPercent}%`, backgroundColor: SIDE_COLORS[1] }}
            />
            <div
              data-testid="present-battle-tug-marker"
              className="present-tug-marker absolute inset-y-0 z-10 w-2 -translate-x-1/2 rounded-pill bg-white shadow-[0_0_18px_rgba(255,255,255,0.85)] motion-reduce:transition-none"
              style={{ left: `${leftPercent}%` }}
            />
          </div>
        </section>
      </div>

      {showConfetti ? <Confetti variant="present" testId="present-battle-confetti" /> : null}
    </article>
  );
}
