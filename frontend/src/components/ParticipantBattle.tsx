import '@fontsource/bungee';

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
const PLUS_POOL_SIZE = 12;
const SUPER_PER_TAP = 3.4;
const SUPER_BONUS = 10;
const SUPER_FLASH_MS = 700;

const SIDE_COLORS = ['#FFD23F', '#FF5C8A'] as const;

const BATTLE_CSS = `
.battle-display {
  font-family: 'Bungee', 'Arial Black', system-ui, sans-serif;
  letter-spacing: 0.02em;
}

.battle-tap-pad {
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  -webkit-tap-highlight-color: transparent;
}

.battle-super-button,
.battle-plus,
.battle-super-flash {
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
}

.battle-plus-layer {
  pointer-events: none;
}

.battle-plus {
  position: absolute;
  opacity: 0;
  pointer-events: none;
  color: #FFFFFF;
  text-shadow: 0 3px 0 #15102B;
  will-change: transform, opacity;
}

@media (prefers-reduced-motion: no-preference) {
  .battle-tap-pad {
    transition: transform 75ms ease-out;
  }

  .battle-tap-pad:active {
    transform: scale(0.96);
  }

  @keyframes battle-plus-a {
    0% {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(0.85);
    }
    100% {
      opacity: 0;
      transform: translate3d(0, -80px, 0) scale(1.4);
    }
  }

  @keyframes battle-plus-b {
    0% {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(0.85);
    }
    100% {
      opacity: 0;
      transform: translate3d(0, -80px, 0) scale(1.4);
    }
  }

  .battle-plus-a {
    animation: battle-plus-a 550ms ease-out both;
  }

  .battle-plus-b {
    animation: battle-plus-b 550ms ease-out both;
  }

  @keyframes battle-super-pulse {
    50% {
      transform: scale(1.05);
    }
  }

  .battle-super-ready {
    animation: battle-super-pulse 400ms ease-in-out infinite;
  }

  @keyframes battle-super-flash-a {
    0% {
      opacity: 0;
      transform: scale(0.6);
    }
    25% {
      opacity: 1;
      transform: scale(1.08);
    }
    100% {
      opacity: 0;
      transform: scale(1.25);
    }
  }

  @keyframes battle-super-flash-b {
    0% {
      opacity: 0;
      transform: scale(0.6);
    }
    25% {
      opacity: 1;
      transform: scale(1.08);
    }
    100% {
      opacity: 0;
      transform: scale(1.25);
    }
  }

  .battle-super-flash-a {
    animation: battle-super-flash-a 650ms ease-out both;
  }

  .battle-super-flash-b {
    animation: battle-super-flash-b 650ms ease-out both;
  }
}

@media (max-height: 700px) {
  .battle-shell {
    padding-top: 0.75rem;
    padding-bottom: 0.75rem;
  }

  .battle-tap-pad {
    min-height: 0;
    padding-top: 0.75rem;
    padding-bottom: 0.75rem;
  }

  .battle-tap-emoji {
    font-size: 5.75rem;
  }

  .battle-tap-label {
    margin-top: 0.25rem;
    font-size: 2.25rem;
  }
}
`;

interface ParticipantBattleProps {
  block: PublicBlock;
  sessionStatus: SessionStatus;
  onSideChosen: (result: BattleSideResponse) => void;
  onStateError: () => void;
}

interface PlusSlot {
  anim: 'a' | 'b' | null;
  left: number;
  top: number;
}

function createPlusPool(): PlusSlot[] {
  return Array.from({ length: PLUS_POOL_SIZE }, () => ({ anim: null, left: 0, top: 0 }));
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

  const [plusSlots, setPlusSlots] = useState<PlusSlot[]>(createPlusPool);
  const tapSeqRef = useRef(0);
  const [superMeter, setSuperMeter] = useState(0);
  const [superFlash, setSuperFlash] = useState<'a' | 'b' | null>(null);
  const superFlashTimerRef = useRef<number | null>(null);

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
      if (superFlashTimerRef.current !== null) {
        window.clearTimeout(superFlashTimerRef.current);
        superFlashTimerRef.current = null;
      }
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

  const spawnPlus = () => {
    if (reducedMotion) {
      return;
    }
    const seq = tapSeqRef.current;
    tapSeqRef.current += 1;
    const slotIndex = seq % PLUS_POOL_SIZE;
    const left = 16 + ((seq * 79) % 68);
    const top = 55 + ((seq * 113) % 35);
    setPlusSlots((previous) =>
      previous.map((slot, index) =>
        index === slotIndex ? { anim: slot.anim === 'a' ? 'b' : 'a', left, top } : slot,
      ),
    );
  };

  const handleTap = () => {
    if (!canTap || selectedSide === null) {
      return;
    }
    vibrateOnTap();
    const next = Math.max(localTotalRef.current, serverTotalRef.current) + 1;
    localTotalRef.current = next;
    setOwnTotal(next);
    setSuperMeter((previous) => Math.min(100, previous + SUPER_PER_TAP));
    spawnPlus();
  };

  const superReady = superMeter >= 100 - 1e-9;
  const superPercent = Math.min(100, Math.round(superMeter));
  const canUseSuper = canTap && superReady;

  const handleSuper = () => {
    if (!canUseSuper) {
      return;
    }
    vibrateOnTap();
    const next = Math.max(localTotalRef.current, serverTotalRef.current) + SUPER_BONUS;
    localTotalRef.current = next;
    setOwnTotal(next);
    setSuperMeter(0);
    setSuperFlash((previous) => (previous === 'a' ? 'b' : 'a'));
    if (superFlashTimerRef.current !== null) {
      window.clearTimeout(superFlashTimerRef.current);
    }
    superFlashTimerRef.current = window.setTimeout(() => {
      superFlashTimerRef.current = null;
      if (mountedRef.current) {
        setSuperFlash(null);
      }
    }, SUPER_FLASH_MS);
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
    </section>
  );

  const renderReady = () => (
    <section
      data-testid="battle-ready"
      className="relative z-10 flex flex-1 flex-col items-center justify-center gap-3 py-3 text-center"
    >
      <p
        data-testid="battle-phase"
        className="text-sm font-extrabold uppercase tracking-[0.24em] text-[#D7A8FF]"
      >
        Get ready
      </p>
      <div className="flex w-full flex-1 flex-col items-center justify-center rounded-[2rem] border-4 border-white/25 bg-white/[0.06] px-6 py-6">
        {selectedSide !== null ? (
          <span aria-hidden="true" className="text-8xl leading-none sm:text-9xl">
            {sideEmoji}
          </span>
        ) : null}
        <p className="battle-display mt-3 text-5xl font-black leading-none text-white sm:text-6xl">
          READY...
        </p>
        <BattleClock
          key={timingKey}
          remainingMs={serverRemaining ?? 0}
          running={sessionStatus === 'live'}
          testId="battle-countdown-number"
          className="mt-2 block font-display text-[6.5rem] font-black leading-none text-[#FFD23F] sm:text-[8rem]"
        />
        <p className="-mt-1 text-sm font-extrabold uppercase tracking-[0.2em] text-white/75">
          seconds
        </p>
      </div>
      {selectedSide !== null ? (
        <p
          data-testid="battle-locked-side"
          className="rounded-pill px-4 py-1.5 text-sm font-extrabold"
          style={{ backgroundColor: sideColor, color: '#15102B' }}
        >
          {sideEmoji} Side {selectedSide === 0 ? 'A' : 'B'} locked in
        </p>
      ) : (
        <p className="rounded-pill bg-white/10 px-4 py-1.5 text-sm font-semibold text-white/80">
          No side picked — you&apos;ll watch this round
        </p>
      )}
    </section>
  );

  const renderActive = () => {
    const timeIsUp = isTimeUp || phase === 'grace';
    const paused = sessionStatus === 'paused';
    const padLabel = paused ? 'Paused' : timeIsUp ? 'TIME!' : 'TAP!';
    return (
      <section
        data-testid="battle-active"
        className="relative z-10 flex flex-1 flex-col gap-3 py-1 text-center"
      >
        <div className="flex items-center justify-between gap-2">
          <p
            data-testid="battle-phase"
            className="text-left text-sm font-extrabold uppercase tracking-[0.2em] text-[#D7A8FF]"
          >
            {paused ? 'Paused' : timeIsUp ? "Time's up" : 'Battle live'}
          </p>
          <div className="flex items-center gap-2">
            {selectedSide !== null ? (
              <span
                className="rounded-pill px-2.5 py-1 text-xs font-extrabold"
                style={{ backgroundColor: sideColor, color: '#15102B' }}
              >
                {sideEmoji} Side {selectedSide === 0 ? 'A' : 'B'}
              </span>
            ) : null}
            <span className="rounded-pill border-2 border-white/25 bg-[#15102B]/80 px-3 py-1 font-display text-lg font-black text-white">
              <BattleClock
                key={timingKey}
                remainingMs={serverRemaining ?? 0}
                running={sessionStatus === 'live'}
                testId="battle-time-left"
              />
              <span className="ml-1 text-xs font-extrabold uppercase tracking-[0.14em] text-white/75">
                s left
              </span>
            </span>
          </div>
        </div>

        {selectedSide === null ? (
          <div
            data-testid="battle-no-side"
            className="flex flex-1 flex-col items-center justify-center rounded-[1.75rem] border-2 border-white/15 bg-white/5 px-5 py-8 text-center"
          >
            <p className="font-display text-2xl font-extrabold">You&apos;re watching this one</p>
            <p className="mt-2 text-sm leading-relaxed text-white/70">
              You didn&apos;t pick a side before the battle started.
            </p>
          </div>
        ) : (
          <>
            <p className="battle-display text-2xl leading-none text-white sm:text-3xl">
              YOU ARE {sideEmoji}
            </p>
            <button
              type="button"
              data-testid="battle-tap"
              disabled={!canTap}
              onClick={handleTap}
              onContextMenu={(event) => event.preventDefault()}
              className={`battle-tap-pad relative flex min-h-[40vh] w-full flex-1 select-none touch-none flex-col items-center justify-center overflow-hidden rounded-[2rem] border-[6px] px-5 py-5 shadow-card motion-safe:transition-transform motion-safe:duration-75 motion-safe:active:scale-[0.96] motion-reduce:transition-none ${
                canTap ? 'border-white' : 'border-white/25'
              }`}
              style={
                {
                  backgroundColor: sideColor,
                  color: '#15102B',
                  opacity: canTap ? 1 : 0.72,
                  touchAction: 'none',
                  userSelect: 'none',
                  WebkitUserSelect: 'none',
                  WebkitTouchCallout: 'none',
                } as CSSProperties
              }
            >
              <span
                aria-hidden="true"
                className="battle-tap-emoji text-[7.5rem] leading-none sm:text-[9rem]"
              >
                {sideEmoji}
              </span>
              <span className="battle-tap-label battle-display mt-2 block text-5xl font-black leading-none sm:text-6xl">
                {padLabel}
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
              {!reducedMotion ? (
                <span
                  aria-hidden="true"
                  data-testid="battle-plus-layer"
                  className="battle-plus-layer pointer-events-none absolute inset-0"
                >
                  {plusSlots.map((slot, index) => (
                    <span
                      key={index}
                      data-testid="battle-plus"
                      data-active={slot.anim !== null ? 'true' : 'false'}
                      className={`battle-display battle-plus text-3xl ${
                        slot.anim === 'a'
                          ? 'battle-plus-a'
                          : slot.anim === 'b'
                            ? 'battle-plus-b'
                            : ''
                      }`}
                      style={{
                        left: `${slot.left}%`,
                        top: `${slot.top}%`,
                        color: selectedSide === 0 ? '#15102B' : '#FFFFFF',
                      }}
                    >
                      +1
                    </span>
                  ))}
                </span>
              ) : null}
            </button>
            {canTap ? (
              <button
                type="button"
                data-testid="battle-super"
                data-ready={superReady ? 'true' : 'false'}
                disabled={!canUseSuper}
                onClick={handleSuper}
                onContextMenu={(event) => event.preventDefault()}
                className={`battle-super-button battle-display flex h-20 w-full shrink-0 items-center justify-center rounded-[1.4rem] border-[5px] px-4 text-xl leading-none disabled:cursor-default ${
                  superReady && !reducedMotion ? 'battle-super-ready' : ''
                }`}
                style={{
                  background: superReady
                    ? '#FFD23F'
                    : `linear-gradient(90deg, #8A6D00 0%, #8A6D00 ${superPercent}%, #2A2250 ${superPercent}%, #2A2250 100%)`,
                  borderColor: superReady ? '#FFFFFF' : '#3B3166',
                  color: superReady ? '#15102B' : '#FFFFFF',
                }}
              >
                {superReady ? 'SUPER! +10' : `SUPER ${superPercent}%`}
              </button>
            ) : null}
            <p className="text-lg font-extrabold text-white">
              Your hits: <span data-testid="battle-own-total">{displayedOwnTotal}</span>
            </p>
          </>
        )}
        {superFlash ? (
          <span
            role="status"
            aria-live="polite"
            data-testid="battle-super-flash"
            className={`battle-display pointer-events-none absolute inset-x-0 top-[38%] z-20 text-5xl font-black text-white sm:text-6xl ${
              reducedMotion ? 'battle-super-flash' : `battle-super-flash-${superFlash}`
            }`}
            style={{ textShadow: '0 5px 0 #15102B' }}
          >
            SUPER!
          </span>
        ) : null}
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
          className="battle-display text-4xl font-black leading-tight sm:text-5xl"
          style={{ color: resultColor }}
        >
          {resultTitle}
        </p>
        <p
          data-testid="battle-final-score"
          className="battle-display mt-3 text-2xl font-black leading-tight text-white sm:text-3xl"
        >
          {`${emojis[0]} ${totals[0]} – ${totals[1]} ${emojis[1]}`}
        </p>
        {selectedSide !== null ? (
          <p data-testid="battle-final-own" className="mt-4 text-sm font-semibold text-white/75">
            You backed {sideEmoji} · <span data-testid="battle-own-total">{displayedOwnTotal}</span>{' '}
            {displayedOwnTotal === 1 ? 'tap' : 'taps'}
          </p>
        ) : null}
      </div>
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

      <div className="battle-shell relative z-10 mx-auto flex w-full max-w-xl flex-1 flex-col px-5 py-5 sm:px-8 sm:py-7">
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
    </article>
  );
}
