import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from 'react';

import {
  ApiError,
  api,
  type BattlePhase,
  type BattleSideResponse,
  type PublicBlock,
  type SessionStatus,
} from '../lib/api';
import { vibrateOnTap } from '../lib/haptics';
import { usePrefersReducedMotion } from '../lib/usePrefersReducedMotion';

const FLUSH_INTERVAL_MS = 500;
const FLOAT_LIFETIME_MS = 950;
const MAX_FLOATING_EMOJIS = 12;

const SIDE_COLORS = ['#FFD23F', '#FF5C8A'] as const;

const BATTLE_CSS = `
.battle-tap-button {
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  -webkit-tap-highlight-color: transparent;
}

.battle-float-emoji {
  position: absolute;
  bottom: 10%;
  pointer-events: none;
  will-change: transform, opacity;
}

@media (prefers-reduced-motion: no-preference) {
  @keyframes battle-float-up {
    0% {
      opacity: 0;
      transform: translate3d(0, 0, 0) scale(0.75) rotate(0deg);
    }
    15% {
      opacity: 1;
    }
    100% {
      opacity: 0;
      transform: translate3d(var(--battle-drift, 0px), -75vh, 0) scale(1.35)
        rotate(var(--battle-rotate, 0deg));
    }
  }

  .battle-float-emoji {
    animation: battle-float-up 900ms var(--ease-out-soft) both;
  }
}
`;

interface ParticipantBattleProps {
  block: PublicBlock;
  sessionStatus: SessionStatus;
  onSideChosen: (result: BattleSideResponse) => void;
  onStateError: () => void;
}

interface FloatingEmoji {
  id: number;
  emoji: string;
  left: number;
  drift: number;
  rotate: number;
}

interface FlushOptions {
  final?: boolean;
}

const FATAL_TOTAL_ERROR_CODES = new Set([
  'battle_finalized',
  'battle_not_active',
  'block_not_active',
  'session_ended',
  'side_not_chosen',
  'unauthenticated',
]);

const REFETCH_TOTAL_ERROR_CODES = new Set([
  ...FATAL_TOTAL_ERROR_CODES,
  'session_not_live',
  'session_paused',
]);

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

function sideErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'side_locked') {
      return 'You have already chosen the other side.';
    }
    if (error.code === 'side_selection_closed') {
      return 'Side selection is closed for this battle.';
    }
    if (error.code === 'session_paused') {
      return 'This session is paused.';
    }
    if (error.code === 'session_ended') {
      return 'This session has ended.';
    }
    if (error.code === 'block_not_active') {
      return 'This battle is not the current block.';
    }
    return error.message || 'Could not choose your side. Please try again.';
  }
  return 'Could not choose your side. Check your connection and try again.';
}

function BattleClock({
  remainingMs,
  running,
  testId,
  className,
}: {
  remainingMs: number;
  running: boolean;
  testId: string;
  className?: string;
}) {
  const [remaining, setRemaining] = useState(remainingMs);

  useEffect(() => {
    if (!running) {
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setRemaining(Math.max(0, remainingMs - (Date.now() - startedAt)));
    }, 100);
    return () => window.clearInterval(timer);
  }, [remainingMs, running]);

  const seconds = Math.max(0, Math.ceil(remaining / 1000));
  return (
    <span data-testid={testId} className={className}>
      {seconds}
    </span>
  );
}

function ScoreBoard({
  emojis,
  totals,
  counts,
  selectedSide,
}: {
  emojis: [string, string];
  totals: [number, number];
  counts: [number, number];
  selectedSide: 0 | 1 | null;
}) {
  return (
    <div aria-label="Battle scores" className="mt-4 grid grid-cols-2 gap-3">
      {[0, 1].map((rawSide) => {
        const side = rawSide as 0 | 1;
        const color = SIDE_COLORS[side];
        const mine = selectedSide === side;
        const count = counts[side];
        return (
          <div
            key={side}
            data-testid={`battle-score-${side}`}
            className={`rounded-card border-2 px-3 py-3 text-center ${
              mine ? 'ring-2 ring-white/80' : ''
            }`}
            style={{
              borderColor: color,
              backgroundColor: mine ? color : 'rgba(255, 255, 255, 0.06)',
              color: mine ? '#15102B' : '#FFFFFF',
            }}
          >
            <span aria-hidden="true" className="block text-3xl leading-none sm:text-4xl">
              {emojis[side]}
            </span>
            <span
              className="mt-1 block text-[10px] font-extrabold uppercase tracking-[0.18em]"
              style={{ color: mine ? '#15102B' : color }}
            >
              Side {side === 0 ? 'A' : 'B'}
            </span>
            <span
              data-testid={`battle-score-value-${side}`}
              className="mt-0.5 block font-display text-4xl font-black leading-none"
            >
              {totals[side]}
            </span>
            <span
              className="block text-xs font-semibold"
              style={{ color: mine ? '#15102B' : 'rgba(255, 255, 255, 0.72)' }}
            >
              {count} {count === 1 ? 'player' : 'players'}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Mobile emoji battle stage. Side choice locks immediately; once active, taps
 * update the local count instantly while running totals are batched into one
 * request every 500 ms, plus a final request when active time reaches zero.
 */
export function ParticipantBattle({
  block,
  sessionStatus,
  onSideChosen,
  onStateError,
}: ParticipantBattleProps) {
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
  const timingKey = `${block.id}:${phase}:${serverRemaining ?? 'none'}`;

  const [localSide, setLocalSide] = useState<0 | 1 | null>(null);
  const selectedSide: 0 | 1 | null =
    localSide ?? (block.own_side === 0 || block.own_side === 1 ? block.own_side : null);
  const [sidePending, setSidePending] = useState<0 | 1 | null>(null);
  const sideInFlightRef = useRef(false);
  const [sideError, setSideError] = useState<string | null>(null);

  const [ownTotal, setOwnTotal] = useState(block.own_total ?? 0);
  const displayedOwnTotal = Math.max(ownTotal, block.own_total ?? 0);
  const localTotalRef = useRef(block.own_total ?? 0);
  const serverTotalRef = useRef(block.own_total ?? 0);
  const ackedTotalRef = useRef(block.own_total ?? 0);
  const inFlightRef = useRef(false);
  const finalRequestedRef = useRef(false);
  const terminalRef = useRef(false);
  const mountedRef = useRef(true);
  const stateErrorRef = useRef(onStateError);
  const [endedTimingKey, setEndedTimingKey] = useState<string | null>(null);
  const isTimeUp = endedTimingKey === timingKey;

  const [floating, setFloating] = useState<FloatingEmoji[]>([]);
  const floatingIdRef = useRef(0);
  const floatingTimersRef = useRef<number[]>([]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    stateErrorRef.current = onStateError;
  }, [onStateError]);

  useEffect(() => {
    const serverTotal = block.own_total ?? 0;
    serverTotalRef.current = serverTotal;
    if (serverTotal > ackedTotalRef.current) {
      ackedTotalRef.current = serverTotal;
    }
  }, [block.own_total]);

  useEffect(
    () => () => {
      for (const timer of floatingTimersRef.current) {
        window.clearTimeout(timer);
      }
      floatingTimersRef.current = [];
    },
    [],
  );

  const flushRef = useRef<(options?: FlushOptions) => Promise<void>>(async () => {});

  const flush = useCallback(
    async (options: FlushOptions = {}) => {
      if (inFlightRef.current) {
        if (options.final) {
          finalRequestedRef.current = true;
        }
        return;
      }
      if (terminalRef.current) {
        return;
      }
      const total = Math.max(localTotalRef.current, serverTotalRef.current);
      if (total <= ackedTotalRef.current) {
        if (options.final) {
          finalRequestedRef.current = false;
        }
        return;
      }

      inFlightRef.current = true;
      const sentTotal = total;
      let followUp = false;
      try {
        const result = await api.submitBattleTotal({ block_id: block.id, total: sentTotal });
        const accepted = result.accepted_total;
        if (accepted > ackedTotalRef.current) {
          ackedTotalRef.current = accepted;
        }
        const localAfter = Math.max(0, localTotalRef.current - sentTotal);
        const next = Math.max(accepted, serverTotalRef.current) + localAfter;
        localTotalRef.current = next;
        if (mountedRef.current) {
          setOwnTotal(next);
        }
        if (finalRequestedRef.current) {
          finalRequestedRef.current = false;
          followUp = true;
        }
      } catch (caught) {
        if (finalRequestedRef.current) {
          finalRequestedRef.current = false;
        }
        if (caught instanceof ApiError) {
          if (REFETCH_TOTAL_ERROR_CODES.has(caught.code)) {
            stateErrorRef.current();
          }
          if (FATAL_TOTAL_ERROR_CODES.has(caught.code)) {
            terminalRef.current = true;
          }
        }
      } finally {
        inFlightRef.current = false;
      }

      if (followUp && !terminalRef.current && mountedRef.current) {
        await flushRef.current({ final: true });
      }
    },
    [block.id],
  );

  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  useEffect(() => {
    if ((phase !== 'active' && phase !== 'grace') || sessionStatus !== 'live') {
      return;
    }
    const timer = window.setInterval(() => {
      void flushRef.current();
    }, FLUSH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [block.id, phase, sessionStatus]);

  const previousPhaseRef = useRef(phase);

  useEffect(() => {
    const previous = previousPhaseRef.current;
    previousPhaseRef.current = phase;
    if (previous === 'active' && phase === 'grace') {
      void flushRef.current({ final: true });
    }
  }, [phase]);

  useEffect(() => {
    if (phase !== 'active' || sessionStatus !== 'live' || serverRemaining === null) {
      return;
    }
    const endedKey = timingKey;
    const timer = window.setTimeout(() => {
      setEndedTimingKey(endedKey);
      void flushRef.current({ final: true });
    }, serverRemaining);
    return () => window.clearTimeout(timer);
  }, [block.id, phase, serverRemaining, sessionStatus, timingKey]);

  const canPickSide =
    sessionStatus === 'live' &&
    (phase === 'pending' || phase === 'open') &&
    selectedSide === null &&
    sidePending === null;

  const handlePickSide = async (side: 0 | 1) => {
    if (!canPickSide || sideInFlightRef.current) {
      return;
    }
    sideInFlightRef.current = true;
    setSidePending(side);
    setSideError(null);
    try {
      const result = await api.chooseBattleSide({ block_id: block.id, side });
      const serverSide = result.state.current_block?.own_side;
      setLocalSide(serverSide === 0 || serverSide === 1 ? serverSide : side);
      onSideChosen(result);
    } catch (caught) {
      if (caught instanceof ApiError) {
        if (
          caught.code === 'side_locked' ||
          caught.code === 'side_selection_closed' ||
          caught.code === 'block_not_active' ||
          caught.code === 'session_paused' ||
          caught.code === 'session_ended'
        ) {
          stateErrorRef.current();
        }
      }
      if (mountedRef.current) {
        setSideError(sideErrorMessage(caught));
      }
    } finally {
      sideInFlightRef.current = false;
      if (mountedRef.current) {
        setSidePending(null);
      }
    }
  };

  const handleSideClick = (event: MouseEvent<HTMLButtonElement>) => {
    const side: 0 | 1 = event.currentTarget.dataset.side === '1' ? 1 : 0;
    void handlePickSide(side);
  };

  const canTap =
    phase === 'active' && sessionStatus === 'live' && selectedSide !== null && !isTimeUp;

  const spawnFloatingEmoji = (emoji: string) => {
    if (reducedMotion) {
      return;
    }
    const id = floatingIdRef.current;
    floatingIdRef.current += 1;
    const burst: FloatingEmoji = {
      id,
      emoji,
      left: 14 + Math.random() * 72,
      drift: Math.round(Math.random() * 80 - 40),
      rotate: Math.round(Math.random() * 80 - 40),
    };
    setFloating((previous) => [...previous.slice(-(MAX_FLOATING_EMOJIS - 1)), burst]);
    const timer = window.setTimeout(() => {
      setFloating((previous) => previous.filter((item) => item.id !== id));
      floatingTimersRef.current = floatingTimersRef.current.filter((item) => item !== timer);
    }, FLOAT_LIFETIME_MS);
    floatingTimersRef.current.push(timer);
  };

  const handleTap = () => {
    if (!canTap || selectedSide === null) {
      return;
    }
    vibrateOnTap();
    const next = Math.max(localTotalRef.current, serverTotalRef.current) + 1;
    localTotalRef.current = next;
    setOwnTotal(next);
    spawnFloatingEmoji(emojis[selectedSide]);
  };

  const sideColor = selectedSide === null ? SIDE_COLORS[0] : SIDE_COLORS[selectedSide];
  const sideEmoji = selectedSide === null ? '' : emojis[selectedSide];
  const winnerSide =
    block.winner_side !== undefined
      ? block.winner_side
      : totals[0] === totals[1]
        ? null
        : totals[0] > totals[1]
          ? 0
          : 1;
  const resultTitle =
    winnerSide === 0
      ? `${emojis[0]} wins!`
      : winnerSide === 1
        ? `${emojis[1]} wins!`
        : "It's a tie!";
  const resultColor = winnerSide === null ? '#D7A8FF' : SIDE_COLORS[winnerSide];

  const renderSidePicker = () => (
    <section
      data-testid="battle-side-picker"
      aria-label="Choose your side"
      className="relative z-10 flex flex-1 flex-col justify-center py-4"
    >
      <p
        data-testid="battle-phase"
        className="text-sm font-extrabold uppercase tracking-[0.2em] text-[#D7A8FF]"
      >
        {phase === 'pending' ? 'Get ready to pick' : 'Pick your side'}
      </p>
      <p className="mt-2 text-base leading-relaxed text-white/80">
        Pick one emoji. Your side locks in for the whole battle.
      </p>

      <div className="mt-5 grid gap-3">
        {[0, 1].map((rawSide) => {
          const side = rawSide as 0 | 1;
          const emoji = emojis[side];
          const color = SIDE_COLORS[side];
          const selected = selectedSide === side;
          const dimmed = selectedSide !== null && !selected;
          const disabled = !canPickSide;
          const pending = sidePending === side;
          return (
            <button
              key={side}
              type="button"
              data-testid={`battle-side-${side}`}
              data-side={side}
              aria-pressed={selected}
              disabled={disabled}
              onClick={handleSideClick}
              className={`flex min-h-36 w-full items-center justify-between gap-4 rounded-[1.75rem] border-4 px-5 py-5 text-left shadow-card transition duration-150 motion-safe:active:scale-[0.98] motion-reduce:transition-none disabled:cursor-not-allowed ${
                selected ? 'border-white' : ''
              }`}
              style={{
                backgroundColor:
                  selectedSide === null || selected ? color : 'rgba(255, 255, 255, 0.08)',
                borderColor: selected ? '#FFFFFF' : color,
                color: selectedSide === null || selected ? '#15102B' : color,
                opacity: dimmed ? 0.4 : sessionStatus !== 'live' ? 0.65 : 1,
              }}
            >
              <span aria-hidden="true" className="text-6xl leading-none sm:text-7xl">
                {emoji}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-extrabold uppercase tracking-[0.18em] opacity-80">
                  Side {side === 0 ? 'A' : 'B'}
                </span>
                <span className="mt-1 block font-display text-2xl font-extrabold">
                  {selected ? 'Locked in' : pending ? 'Locking in…' : `Pick ${emoji}`}
                </span>
              </span>
              {selected ? (
                <span
                  aria-hidden="true"
                  className="grid h-10 w-10 shrink-0 place-items-center rounded-pill border-2 border-[#15102B] text-xl font-black"
                >
                  ✓
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {selectedSide !== null ? (
        <p role="status" className="mt-4 rounded-card bg-white/10 px-4 py-3 text-sm font-semibold">
          Side locked. Get ready when the host starts the battle.
        </p>
      ) : null}
      {sideError && selectedSide === null ? (
        <p
          role="alert"
          className="mt-4 rounded-card border-2 border-[#FF5C8A] bg-[#FF5C8A]/15 px-4 py-3 text-sm font-semibold text-white"
        >
          {sideError}
        </p>
      ) : null}
      <ScoreBoard emojis={emojis} totals={totals} counts={counts} selectedSide={selectedSide} />
    </section>
  );

  const renderReady = () => (
    <section
      data-testid="battle-ready"
      className="relative z-10 flex flex-1 flex-col items-center justify-center py-4 text-center"
    >
      <p
        data-testid="battle-phase"
        className="text-sm font-extrabold uppercase tracking-[0.24em] text-[#D7A8FF]"
      >
        Get ready
      </p>
      <BattleClock
        key={timingKey}
        remainingMs={serverRemaining ?? 0}
        running={sessionStatus === 'live'}
        testId="battle-countdown-number"
        className="mt-2 block font-display text-[9rem] font-black leading-none text-[#FFD23F] sm:text-[11rem]"
      />
      <p className="-mt-1 text-sm font-extrabold uppercase tracking-[0.2em] text-white/75">
        seconds
      </p>
      {selectedSide !== null ? (
        <p
          data-testid="battle-locked-side"
          className="mt-3 rounded-pill px-4 py-1.5 text-sm font-extrabold"
          style={{ backgroundColor: sideColor, color: '#15102B' }}
        >
          {sideEmoji} Side {selectedSide === 0 ? 'A' : 'B'} locked in
        </p>
      ) : (
        <p className="mt-3 rounded-pill bg-white/10 px-4 py-1.5 text-sm font-semibold text-white/80">
          No side picked — you&apos;ll watch this round
        </p>
      )}
      <div className="w-full">
        <ScoreBoard emojis={emojis} totals={totals} counts={counts} selectedSide={selectedSide} />
      </div>
    </section>
  );

  const renderActive = () => {
    const timeIsUp = isTimeUp || phase === 'grace';
    const paused = sessionStatus === 'paused';
    return (
      <section data-testid="battle-active" className="relative z-10 flex flex-1 flex-col py-2">
        <div className="flex items-center justify-between gap-3">
          <p
            data-testid="battle-phase"
            className="text-sm font-extrabold uppercase tracking-[0.2em] text-[#D7A8FF]"
          >
            {paused ? 'Paused' : timeIsUp ? "Time's up" : 'Battle live'}
          </p>
          {selectedSide !== null ? (
            <span
              className="rounded-pill px-3 py-1 text-xs font-extrabold"
              style={{ backgroundColor: sideColor, color: '#15102B' }}
            >
              {sideEmoji} Side {selectedSide === 0 ? 'A' : 'B'}
            </span>
          ) : null}
        </div>

        <ScoreBoard emojis={emojis} totals={totals} counts={counts} selectedSide={selectedSide} />

        {selectedSide === null ? (
          <div
            data-testid="battle-no-side"
            className="mt-4 flex flex-1 flex-col items-center justify-center rounded-[1.75rem] border-2 border-white/15 bg-white/5 px-5 py-8 text-center"
          >
            <p className="font-display text-2xl font-extrabold">You&apos;re watching this one</p>
            <p className="mt-2 text-sm leading-relaxed text-white/70">
              You didn&apos;t pick a side before the battle started.
            </p>
          </div>
        ) : canTap ? (
          <button
            type="button"
            data-testid="battle-tap"
            onClick={handleTap}
            onContextMenu={(event) => event.preventDefault()}
            className="battle-tap-button relative mt-4 flex min-h-[44vh] w-full flex-1 select-none touch-none flex-col items-center justify-center overflow-hidden rounded-[2rem] border-4 border-white/30 px-6 py-6 text-[#15102B] shadow-card motion-safe:transition-transform motion-safe:duration-75 motion-safe:active:scale-[0.98] motion-reduce:transition-none"
            style={
              {
                backgroundColor: sideColor,
                color: '#15102B',
                touchAction: 'none',
                userSelect: 'none',
                WebkitUserSelect: 'none',
                WebkitTouchCallout: 'none',
              } as CSSProperties
            }
          >
            <span className="text-xl font-extrabold uppercase tracking-[0.22em]">Tap!</span>
            <span aria-hidden="true" className="mt-1 text-6xl leading-none">
              {sideEmoji}
            </span>
            <span className="mt-2 font-display text-7xl font-black leading-none">
              <BattleClock
                key={timingKey}
                remainingMs={serverRemaining ?? 0}
                running={sessionStatus === 'live'}
                testId="battle-time-left"
              />
            </span>
            <span className="mt-1 text-xs font-extrabold uppercase tracking-[0.18em]">
              seconds left
            </span>
            <span className="mt-2 flex items-center gap-2 text-base font-extrabold">
              <span data-testid="battle-tap-score-0">
                {emojis[0]} {totals[0]}
              </span>
              <span aria-hidden="true" className="opacity-60">
                ·
              </span>
              <span data-testid="battle-tap-score-1">
                {totals[1]} {emojis[1]}
              </span>
            </span>
            <span className="mt-3 rounded-pill bg-[#15102B] px-4 py-1.5 text-sm font-extrabold text-white">
              Your taps: <span data-testid="battle-own-total">{displayedOwnTotal}</span>
            </span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="battle-tap"
            disabled
            onContextMenu={(event) => event.preventDefault()}
            className="battle-tap-button mt-4 flex min-h-[44vh] w-full flex-1 select-none touch-none flex-col items-center justify-center rounded-[2rem] border-4 border-white/20 bg-white/10 px-6 py-6 text-white/75"
            style={
              {
                touchAction: 'none',
                userSelect: 'none',
                WebkitUserSelect: 'none',
                WebkitTouchCallout: 'none',
              } as CSSProperties
            }
          >
            <span className="text-2xl font-extrabold uppercase tracking-[0.2em]">
              {paused ? 'Paused' : "Time's up!"}
            </span>
            <span aria-hidden="true" className="mt-2 text-5xl leading-none">
              {sideEmoji}
            </span>
            {phase === 'grace' && serverRemaining !== null && !paused ? (
              <span className="mt-2 text-sm font-bold">
                Final second:{' '}
                <BattleClock
                  key={timingKey}
                  remainingMs={serverRemaining}
                  running={sessionStatus === 'live'}
                  testId="battle-grace-time-left"
                />
              </span>
            ) : null}
            <span className="mt-3 text-sm font-extrabold">
              Your taps: <span data-testid="battle-own-total">{displayedOwnTotal}</span>
            </span>
          </button>
        )}
      </section>
    );
  };

  const renderFinalized = () => (
    <section
      role="status"
      data-testid="battle-result"
      className="relative z-10 flex flex-1 flex-col justify-center py-4 text-center"
    >
      <p
        data-testid="battle-phase"
        className="text-sm font-extrabold uppercase tracking-[0.24em] text-[#D7A8FF]"
      >
        Final result
      </p>
      <div
        className="mt-3 rounded-[1.75rem] border-4 bg-white/5 px-5 py-6"
        style={{ borderColor: resultColor }}
      >
        <p
          data-testid="battle-winner"
          className="font-display text-4xl font-black leading-tight sm:text-5xl"
          style={{ color: resultColor }}
        >
          {resultTitle}
        </p>
        <p
          data-testid="battle-final-score"
          className="mt-3 font-display text-2xl font-extrabold text-white"
        >
          {emojis[0]} {totals[0]} – {totals[1]} {emojis[1]}
        </p>
        {selectedSide !== null ? (
          <p data-testid="battle-final-own" className="mt-3 text-sm font-semibold text-white/75">
            You backed {sideEmoji} · <span data-testid="battle-own-total">{displayedOwnTotal}</span>{' '}
            {displayedOwnTotal === 1 ? 'tap' : 'taps'}
          </p>
        ) : null}
      </div>
      <ScoreBoard emojis={emojis} totals={totals} counts={counts} selectedSide={selectedSide} />
    </section>
  );

  return (
    <article
      data-block-type="emoji_battle"
      data-block-state={block.state}
      data-testid="participant-battle"
      className="block-enter relative isolate flex w-full flex-1 flex-col overflow-hidden bg-[#15102B] text-white"
    >
      <style>{BATTLE_CSS}</style>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-[#7C5CBF] opacity-30 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-28 -left-24 h-64 w-64 rounded-full bg-[#FFD23F] opacity-10 blur-3xl"
      />

      <div className="relative z-10 mx-auto flex w-full max-w-xl flex-1 flex-col px-5 py-5 sm:px-8 sm:py-7">
        <header className="mb-3">
          <p className="text-xs font-extrabold uppercase tracking-[0.22em] text-[#D7A8FF]">
            Emoji battle
          </p>
          <h2 className="mt-1 break-words font-display text-3xl font-extrabold leading-tight sm:text-4xl">
            {title}
          </h2>
        </header>

        {phase === 'pending' || phase === 'open'
          ? renderSidePicker()
          : phase === 'ready'
            ? renderReady()
            : phase === 'active' || phase === 'grace'
              ? renderActive()
              : renderFinalized()}
      </div>

      {floating.length > 0 ? (
        <div
          aria-hidden="true"
          data-testid="battle-floating-layer"
          className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
        >
          {floating.map((burst) => (
            <span
              key={burst.id}
              data-testid="battle-floating-emoji"
              className="battle-float-emoji text-4xl sm:text-5xl"
              style={
                {
                  left: `${burst.left}%`,
                  '--battle-drift': `${burst.drift}px`,
                  '--battle-rotate': `${burst.rotate}deg`,
                } as CSSProperties
              }
            >
              {burst.emoji}
            </span>
          ))}
        </div>
      ) : null}
    </article>
  );
}
