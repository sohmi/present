import '@fontsource/bungee';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';

import type { BattlePhase, PublicBlock } from '../lib/api';
import { usePrefersReducedMotion } from '../lib/usePrefersReducedMotion';
import { Confetti } from './Confetti';

const SIDE_COLORS = ['#FF3B4E', '#2F8BFF'] as const;

const PROJECTILE_POOL_SIZE = 60;
const PROJECTILE_SPREAD_MS = 500;
const PROJECTILE_TRAVEL_MS = 420;
const BURST_MS = 300;
const FIGHTER_FX_MS = 520;
const ATTACK_MS = 560;
const SHAKE_MS = 520;
const LEAD_COOLDOWN_MS = 3000;
const LEAD_ANNOUNCE_MS = 1800;
const FIGHT_WORD_MS = 1100;
const DRAW_TIME_MS = 900;

type Side = 0 | 1;
type FighterFxKind = 'idle' | 'lunge' | 'flinch' | 'attack';
type AnimToggle = 'a' | 'b';

interface FighterFx {
  kind: FighterFxKind;
  seq: number;
}

interface PoolSlot {
  id: number;
  kind: 'projectile' | 'burst';
  team: Side;
  anim: AnimToggle;
  left: number;
  top: number;
  targetLeft: number;
  targetTop: number;
  dx: string;
  dy: string;
  mx: string;
  my: string;
}

const PRESENT_BATTLE_CSS = `
.battle-display {
  font-family: 'Bungee', 'Plus Jakarta Sans', system-ui, sans-serif;
  letter-spacing: 0.02em;
}

.present-hp-fill,
.present-hp-trail {
  transition: width 450ms cubic-bezier(0.16, 1, 0.3, 1);
  will-change: width;
}

.present-arena-half {
  transition: clip-path 480ms cubic-bezier(0.16, 1, 0.3, 1);
}

.present-arena-split {
  transition: left 480ms cubic-bezier(0.16, 1, 0.3, 1);
}

.present-fx {
  position: absolute;
  z-index: 30;
  opacity: 0;
  line-height: 1;
  pointer-events: none;
  transform: translate(-50%, -50%);
  will-change: transform, opacity;
}

.present-fighter-bob,
.present-lunge,
.present-flinch,
.present-attack,
.present-fall,
.present-arena-shake,
.present-arena-spin,
.present-lead-pop {
  will-change: transform, opacity;
}

.present-fighter-fall-left {
  opacity: 0.55;
  transform: rotate(82deg) translateY(18%);
}

.present-fighter-fall-right {
  opacity: 0.55;
  transform: rotate(-82deg) translateY(18%);
}

@keyframes present-arena-spin-kf {
  to {
    transform: translate(-50%, -50%) rotate(360deg);
  }
}

@keyframes present-bob-kf {
  0%,
  100% {
    transform: translateY(-4%);
  }
  50% {
    transform: translateY(4%);
  }
}

@keyframes present-lunge-left-kf {
  0%,
  100% {
    transform: translateX(0) scale(1);
  }
  45% {
    transform: translateX(62%) scale(1.08) rotate(-4deg);
  }
}

@keyframes present-lunge-right-kf {
  0%,
  100% {
    transform: translateX(0) scale(1);
  }
  45% {
    transform: translateX(-62%) scale(1.08) rotate(4deg);
  }
}

@keyframes present-flinch-left-kf {
  0%,
  100% {
    transform: translateX(0) rotate(0deg);
  }
  35% {
    transform: translateX(-9%) rotate(-9deg) scale(0.96);
  }
}

@keyframes present-flinch-right-kf {
  0%,
  100% {
    transform: translateX(0) rotate(0deg);
  }
  35% {
    transform: translateX(9%) rotate(9deg) scale(0.96);
  }
}

@keyframes present-attack-left-kf {
  0%,
  100% {
    transform: translateX(0) scale(1);
  }
  42% {
    transform: translateX(125%) scale(1.16) rotate(8deg);
  }
}

@keyframes present-attack-right-kf {
  0%,
  100% {
    transform: translateX(0) scale(1);
  }
  42% {
    transform: translateX(-125%) scale(1.16) rotate(-8deg);
  }
}

@keyframes present-fall-left-kf {
  from {
    opacity: 1;
    transform: rotate(0deg) translateY(0);
  }
  to {
    opacity: 0.55;
    transform: rotate(82deg) translateY(18%);
  }
}

@keyframes present-fall-right-kf {
  from {
    opacity: 1;
    transform: rotate(0deg) translateY(0);
  }
  to {
    opacity: 0.55;
    transform: rotate(-82deg) translateY(18%);
  }
}

@keyframes present-shake-kf {
  0%,
  100% {
    transform: translate3d(0, 0, 0);
  }
  20% {
    transform: translate3d(-0.7%, 0.35%, 0) rotate(-0.3deg);
  }
  40% {
    transform: translate3d(0.65%, -0.3%, 0) rotate(0.3deg);
  }
  60% {
    transform: translate3d(-0.45%, 0.2%, 0);
  }
  80% {
    transform: translate3d(0.4%, -0.15%, 0);
  }
}

@keyframes present-projectile-a-kf {
  0% {
    opacity: 0;
    transform: translate(-50%, -50%) translate3d(0, 0, 0) scale(0.65) rotate(0deg);
  }
  12% {
    opacity: 1;
  }
  60% {
    transform: translate(-50%, -50%) translate3d(var(--mx), var(--my), 0) scale(1.25) rotate(180deg);
  }
  100% {
    opacity: 0.25;
    transform: translate(-50%, -50%) translate3d(var(--dx), var(--dy), 0) scale(0.75) rotate(360deg);
  }
}

@keyframes present-projectile-b-kf {
  0% {
    opacity: 0;
    transform: translate(-50%, -50%) translate3d(0, 0, 0) scale(0.65) rotate(0deg);
  }
  12% {
    opacity: 1;
  }
  60% {
    transform: translate(-50%, -50%) translate3d(var(--mx), var(--my), 0) scale(1.25) rotate(-180deg);
  }
  100% {
    opacity: 0.25;
    transform: translate(-50%, -50%) translate3d(var(--dx), var(--dy), 0) scale(0.75) rotate(-360deg);
  }
}

@keyframes present-burst-a-kf {
  0% {
    opacity: 1;
    transform: translate(-50%, -50%) scale(0.35) rotate(0deg);
  }
  100% {
    opacity: 0;
    transform: translate(-50%, -50%) scale(2.4) rotate(90deg);
  }
}

@keyframes present-burst-b-kf {
  0% {
    opacity: 1;
    transform: translate(-50%, -50%) scale(0.35) rotate(0deg);
  }
  100% {
    opacity: 0;
    transform: translate(-50%, -50%) scale(2.4) rotate(-90deg);
  }
}

@keyframes present-lead-kf {
  0% {
    opacity: 0;
    transform: translate(-50%, 20%) scale(0.5);
  }
  16% {
    opacity: 1;
    transform: translate(-50%, 0) scale(1.08);
  }
  28% {
    transform: translate(-50%, 0) scale(1);
  }
  82% {
    opacity: 1;
  }
  100% {
    opacity: 0;
    transform: translate(-50%, -12%) scale(0.96);
  }
}

@keyframes present-rain-kf {
  0% {
    opacity: 0;
    transform: translate3d(0, -12vh, 0) rotate(0deg);
  }
  10% {
    opacity: 0.95;
  }
  100% {
    opacity: 0;
    transform: translate3d(var(--drift), 108vh, 0) rotate(260deg);
  }
}

@media (prefers-reduced-motion: no-preference) {
  .present-arena-spin {
    animation: present-arena-spin-kf 42s linear infinite;
  }

  .present-fighter-bob {
    animation: present-bob-kf 1700ms ease-in-out infinite;
  }

  .present-lunge.present-side-left {
    animation: present-lunge-left-kf ${FIGHTER_FX_MS}ms cubic-bezier(0.2, 0.9, 0.25, 1);
  }

  .present-lunge.present-side-right {
    animation: present-lunge-right-kf ${FIGHTER_FX_MS}ms cubic-bezier(0.2, 0.9, 0.25, 1);
  }

  .present-flinch.present-side-left {
    animation: present-flinch-left-kf ${FIGHTER_FX_MS}ms ease-out;
  }

  .present-flinch.present-side-right {
    animation: present-flinch-right-kf ${FIGHTER_FX_MS}ms ease-out;
  }

  .present-attack.present-side-left {
    animation: present-attack-left-kf ${ATTACK_MS}ms cubic-bezier(0.2, 0.9, 0.25, 1);
  }

  .present-attack.present-side-right {
    animation: present-attack-right-kf ${ATTACK_MS}ms cubic-bezier(0.2, 0.9, 0.25, 1);
  }

  .present-fall.present-side-left {
    animation: present-fall-left-kf 620ms cubic-bezier(0.3, 0.8, 0.3, 1) forwards;
  }

  .present-fall.present-side-right {
    animation: present-fall-right-kf 620ms cubic-bezier(0.3, 0.8, 0.3, 1) forwards;
  }

  .present-arena-shake {
    animation: present-shake-kf ${SHAKE_MS}ms ease-in-out;
  }

  .present-lead-pop {
    animation: present-lead-kf ${LEAD_ANNOUNCE_MS}ms ease-out both;
  }

  .present-projectile-a {
    animation: present-projectile-a-kf ${PROJECTILE_TRAVEL_MS}ms linear forwards;
  }

  .present-projectile-b {
    animation: present-projectile-b-kf ${PROJECTILE_TRAVEL_MS}ms linear forwards;
  }

  .present-burst-a {
    animation: present-burst-a-kf ${BURST_MS}ms ease-out forwards;
  }

  .present-burst-b {
    animation: present-burst-b-kf ${BURST_MS}ms ease-out forwards;
  }

  .present-rain-drop {
    animation: present-rain-kf 2200ms linear infinite;
  }
}

@media (prefers-reduced-motion: reduce) {
  .present-arena-spin,
  .present-fighter-bob,
  .present-lunge,
  .present-flinch,
  .present-attack,
  .present-fall,
  .present-arena-shake,
  .present-lead-pop,
  .present-projectile-a,
  .present-projectile-b,
  .present-burst-a,
  .present-burst-b,
  .present-rain-drop {
    animation: none !important;
    transition: none !important;
  }

  .present-hp-fill,
  .present-hp-trail,
  .present-arena-half,
  .present-arena-split {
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

interface HpBarProps {
  side: Side;
  emoji: string;
  total: number;
  count: number;
  hp: number;
  trailHp: number;
}

function HpBar({ side, emoji, total, count, hp, trailHp }: HpBarProps) {
  const color = SIDE_COLORS[side];
  const mirrored = side === 1;
  return (
    <div
      data-testid={`present-battle-hp-${side}`}
      className={`flex min-w-0 flex-col ${mirrored ? 'items-end' : 'items-start'}`}
    >
      <div className={`flex w-full items-center gap-2 ${mirrored ? 'flex-row-reverse' : ''}`}>
        <span aria-hidden="true" className="select-none text-2xl leading-none sm:text-4xl">
          {emoji}
        </span>
        <span className="truncate text-[10px] font-black uppercase tracking-[0.2em] text-white/85 sm:text-xs">
          Side {side === 0 ? 'A' : 'B'}
        </span>
        <span
          data-testid={`present-battle-score-${side}`}
          className="battle-display ml-auto text-2xl leading-none sm:text-4xl"
          style={{ color }}
        >
          {total}
        </span>
      </div>
      <div
        className="relative mt-1 h-5 w-full overflow-hidden border-[3px] border-white/85 bg-[#160F2E] sm:h-7"
        style={{ transform: mirrored ? 'skewX(12deg)' : 'skewX(-12deg)' }}
      >
        <div
          data-testid={`present-battle-hp-trail-${side}`}
          className="present-hp-trail absolute inset-y-0 left-0 bg-white motion-reduce:transition-none"
          style={{ width: `${trailHp}%` }}
        />
        <div
          data-testid={`present-battle-hp-fill-${side}`}
          className="present-hp-fill absolute inset-y-0 left-0 motion-reduce:transition-none"
          style={{ width: `${hp}%`, backgroundColor: color }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(255,255,255,0.35) 0%, rgba(255,255,255,0) 45%, rgba(0,0,0,0.22) 100%)',
          }}
        />
      </div>
      <span className="mt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-white/65 sm:text-xs">
        {count} {count === 1 ? 'player' : 'players'}
      </span>
    </div>
  );
}

function FightBanner() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), FIGHT_WORD_MS);
    return () => window.clearTimeout(timer);
  }, []);
  if (!visible) {
    return null;
  }
  return (
    <p
      className="battle-display text-6xl leading-none text-[#FFD23F] sm:text-8xl"
      style={{ textShadow: '0 6px 0 #15102B' }}
    >
      FIGHT!
    </p>
  );
}

function DrawBanner() {
  const [word, setWord] = useState<'TIME!' | 'DRAW!'>('TIME!');
  useEffect(() => {
    const timer = window.setTimeout(() => setWord('DRAW!'), DRAW_TIME_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <p
      data-testid="present-battle-big-word"
      className="battle-display text-5xl leading-none text-[#FFD23F] sm:text-7xl"
      style={{ textShadow: '0 6px 0 #15102B' }}
    >
      {word}
    </p>
  );
}

interface PresentBattleProps {
  block: PublicBlock;
  paused?: boolean;
  /** Called once per positive second in the get-ready and final-five-second countdowns. */
  onCountdownBeep?: () => void;
}

/**
 * Projector-scale emoji battle arena. Scores, phase and remaining time come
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

  const leftTotal = totals[0];
  const rightTotal = totals[1];
  const totalTaps = leftTotal + rightTotal;
  const finalized = phase === 'finalized';
  const computedWinner: Side | null =
    leftTotal === rightTotal ? null : leftTotal > rightTotal ? 0 : 1;
  const winnerSide: Side | null = finalized
    ? block.winner_side === 0 || block.winner_side === 1
      ? block.winner_side
      : block.winner_side === null
        ? null
        : computedWinner
    : null;
  const loserSide: Side | null =
    finalized && winnerSide !== null ? (winnerSide === 0 ? 1 : 0) : null;

  const participants = counts[0] + counts[1];
  const expected = 180 * Math.max(1, Math.ceil(participants / 2));
  const rawHp: [number, number] = [
    Math.max(8, 100 - (80 * rightTotal) / expected),
    Math.max(8, 100 - (80 * leftTotal) / expected),
  ];
  const hpLeft = loserSide === 0 ? 0 : rawHp[0];
  const hpRight = loserSide === 1 ? 0 : rawHp[1];
  const hp: [number, number] = [hpLeft, hpRight];
  const splitPercent = Math.min(
    72,
    Math.max(28, 50 + (80 * (leftTotal - rightTotal)) / Math.max(40, totalTaps)),
  );
  const urgent = !paused && (phase === 'active' || phase === 'grace') && seconds <= 5;
  const showConfetti = finalized && winnerSide !== null && totalTaps > 0 && !reducedMotion;
  const showRain = finalized && winnerSide !== null && totalTaps > 0 && !reducedMotion;

  const timersRef = useRef<Set<number>>(new Set());
  const scheduleTimeout = useCallback((callback: () => void, delay: number) => {
    const id = window.setTimeout(() => {
      timersRef.current.delete(id);
      callback();
    }, delay);
    timersRef.current.add(id);
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      timers.clear();
    };
  }, []);

  const [trailHp, setTrailHp] = useState<[number, number]>(() => [hpLeft, hpRight]);
  const targetHpRef = useRef<[number, number]>([hpLeft, hpRight]);
  useEffect(() => {
    const timers: number[] = [];
    const setSideTrail = (index: Side, target: number) => {
      setTrailHp((prev) => {
        if (prev[index] === target) {
          return prev;
        }
        const next: [number, number] = [prev[0], prev[1]];
        next[index] = target;
        return next;
      });
    };
    ([0, 1] as const).forEach((side) => {
      const previousTarget = targetHpRef.current[side];
      const nextTarget = side === 0 ? hpLeft : hpRight;
      if (nextTarget >= previousTarget) {
        setSideTrail(side, nextTarget);
      } else {
        const id = window.setTimeout(() => setSideTrail(side, nextTarget), reducedMotion ? 0 : 450);
        timers.push(id);
      }
    });
    targetHpRef.current = [hpLeft, hpRight];
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [hpLeft, hpRight, reducedMotion]);

  const [fighterFx, setFighterFx] = useState<{ left: FighterFx; right: FighterFx }>({
    left: { kind: 'idle', seq: 0 },
    right: { kind: 'idle', seq: 0 },
  });
  const fxSeqRef = useRef(0);
  const triggerFighterFx = useCallback(
    (side: Side, kind: FighterFxKind, duration: number) => {
      const seq = ++fxSeqRef.current;
      const key = side === 0 ? 'left' : 'right';
      setFighterFx((prev) => ({ ...prev, [key]: { kind, seq } }));
      scheduleTimeout(() => {
        setFighterFx((prev) =>
          prev[key].seq === seq ? { ...prev, [key]: { kind: 'idle', seq } } : prev,
        );
      }, duration);
    },
    [scheduleTimeout],
  );

  const [slots, setSlots] = useState<Array<PoolSlot | null>>(() =>
    Array.from({ length: PROJECTILE_POOL_SIZE }, () => null),
  );
  const slotsRef = useRef(slots);
  const nextSlotIdRef = useRef(0);
  const nextAnimRef = useRef<AnimToggle>('a');
  const spawnProjectile = useCallback(
    (team: Side) => {
      const index = slotsRef.current.findIndex((slot) => slot === null);
      if (index < 0) {
        return;
      }
      const anim = nextAnimRef.current;
      nextAnimRef.current = anim === 'a' ? 'b' : 'a';
      const id = ++nextSlotIdRef.current;
      const lane = (id % 5) - 2;
      const next = [...slotsRef.current];
      next[index] = {
        id,
        kind: 'projectile',
        team,
        anim,
        left: (team === 0 ? 23 : 77) + lane * 2,
        top: 56 + ((id % 3) - 1) * 3,
        targetLeft: team === 0 ? 74 : 26,
        targetTop: 43,
        dx: team === 0 ? '51vw' : '-51vw',
        dy: '-12vh',
        mx: team === 0 ? '31vw' : '-31vw',
        my: '-27vh',
      };
      slotsRef.current = next;
      setSlots(next);
      scheduleTimeout(() => {
        const current = slotsRef.current[index];
        if (!current || current.id !== id) {
          return;
        }
        const burst: PoolSlot = {
          ...current,
          kind: 'burst',
          anim: current.anim === 'a' ? 'b' : 'a',
          left: current.targetLeft,
          top: current.targetTop,
        };
        const afterHit = [...slotsRef.current];
        afterHit[index] = burst;
        slotsRef.current = afterHit;
        setSlots(afterHit);
        scheduleTimeout(() => {
          if (slotsRef.current[index]?.id !== id) {
            return;
          }
          const cleared = [...slotsRef.current];
          cleared[index] = null;
          slotsRef.current = cleared;
          setSlots(cleared);
        }, BURST_MS);
      }, PROJECTILE_TRAVEL_MS);
    },
    [scheduleTimeout],
  );

  const prevTotalsRef = useRef<[number, number]>([leftTotal, rightTotal]);
  useEffect(() => {
    const previous = prevTotalsRef.current;
    const next: [number, number] = [leftTotal, rightTotal];
    prevTotalsRef.current = next;
    if (paused || (phase !== 'active' && phase !== 'grace') || reducedMotion) {
      return;
    }
    const leftDelta = next[0] - previous[0];
    const rightDelta = next[1] - previous[1];
    ([0, 1] as const).forEach((side) => {
      const delta = side === 0 ? leftDelta : rightDelta;
      if (delta <= 0) {
        return;
      }
      const other: Side = side === 0 ? 1 : 0;
      const otherRose = side === 0 ? rightDelta > 0 : leftDelta > 0;
      const projectileCount = Math.min(6, delta);
      for (let index = 0; index < projectileCount; index += 1) {
        const delay = Math.round((index * PROJECTILE_SPREAD_MS) / projectileCount);
        scheduleTimeout(() => spawnProjectile(side), delay);
      }
      triggerFighterFx(side, 'lunge', FIGHTER_FX_MS);
      if (!otherRose) {
        triggerFighterFx(other, 'flinch', FIGHTER_FX_MS);
      }
    });
  }, [
    phase,
    paused,
    reducedMotion,
    leftTotal,
    rightTotal,
    scheduleTimeout,
    spawnProjectile,
    triggerFighterFx,
  ]);

  const [leadAnnounce, setLeadAnnounce] = useState<{ side: Side; seq: number } | null>(null);
  const [shaking, setShaking] = useState(false);
  const leadSeqRef = useRef(0);
  const lastLeadAtRef = useRef(0);
  const previousLeaderRef = useRef<Side | null>(null);
  useEffect(() => {
    if (phase !== 'active' && phase !== 'grace') {
      previousLeaderRef.current = null;
      return;
    }
    const nextLeader: Side | null =
      leftTotal === rightTotal ? null : leftTotal > rightTotal ? 0 : 1;
    const previousLeader = previousLeaderRef.current;
    if (nextLeader !== null) {
      previousLeaderRef.current = nextLeader;
    }
    if (
      paused ||
      nextLeader === null ||
      previousLeader === null ||
      nextLeader === previousLeader ||
      totalTaps <= 0
    ) {
      return;
    }
    const now = Date.now();
    if (now - lastLeadAtRef.current < LEAD_COOLDOWN_MS) {
      return;
    }
    lastLeadAtRef.current = now;
    const seq = ++leadSeqRef.current;
    setLeadAnnounce({ side: nextLeader, seq });
    scheduleTimeout(() => {
      setLeadAnnounce((current) => (current?.seq === seq ? null : current));
    }, LEAD_ANNOUNCE_MS);
    if (reducedMotion) {
      return;
    }
    const other: Side = nextLeader === 0 ? 1 : 0;
    triggerFighterFx(nextLeader, 'attack', ATTACK_MS);
    triggerFighterFx(other, 'flinch', ATTACK_MS);
    setShaking(true);
    scheduleTimeout(() => setShaking(false), SHAKE_MS);
  }, [
    phase,
    paused,
    reducedMotion,
    leftTotal,
    rightTotal,
    totalTaps,
    scheduleTimeout,
    triggerFighterFx,
  ]);

  const renderFighter = (side: Side) => {
    const won = finalized && winnerSide === side;
    const fallen = loserSide === side;
    const fx = side === 0 ? fighterFx.left : fighterFx.right;
    const fxClass =
      fx.kind === 'lunge'
        ? 'present-lunge'
        : fx.kind === 'flinch'
          ? 'present-flinch'
          : fx.kind === 'attack'
            ? 'present-attack'
            : '';
    const fallClass = fallen
      ? side === 0
        ? 'present-fall present-fighter-fall-left'
        : 'present-fall present-fighter-fall-right'
      : '';
    return (
      <div
        data-testid={`present-battle-side-${side}`}
        data-winner={won ? 'true' : undefined}
        data-fallen={fallen ? 'true' : undefined}
        data-fx={fx.kind}
        className="absolute bottom-[10%] z-10 flex -translate-x-1/2 flex-col items-center"
        style={{ left: side === 0 ? '23%' : '77%' }}
      >
        <div
          className={reducedMotion ? '' : 'present-fighter-bob'}
          style={{ animationDelay: side === 0 ? '0ms' : '-850ms' }}
        >
          <div
            key={`${fx.kind}-${fx.seq}`}
            className={`present-side-${side === 0 ? 'left' : 'right'} relative origin-bottom ${fxClass} ${fallClass}`}
          >
            {won ? (
              <span
                data-testid={`present-battle-crown-${side}`}
                aria-hidden="true"
                className="absolute -top-[32%] left-1/2 z-10 -translate-x-1/2 select-none text-4xl sm:text-5xl"
              >
                👑
              </span>
            ) : null}
            <span
              aria-hidden="true"
              className="block select-none leading-none drop-shadow-[0_12px_16px_rgba(0,0,0,0.45)]"
              style={{
                fontSize: 'clamp(5.5rem, 17vh, 11rem)',
                filter: fallen ? 'grayscale(1) brightness(0.7)' : undefined,
                opacity: fallen ? 0.78 : 1,
              }}
            >
              {emojis[side]}
            </span>
          </div>
        </div>
        {won ? (
          <span className="battle-display mt-1 rounded-pill bg-[#FFD23F] px-3 py-1 text-xs uppercase tracking-[0.14em] text-[#15102B] sm:text-sm">
            Winner
          </span>
        ) : (
          <span
            className="mt-1 text-[10px] font-black uppercase tracking-[0.2em] text-white/70 sm:text-xs"
            style={{ color: SIDE_COLORS[side] }}
          >
            Side {side === 0 ? 'A' : 'B'}
          </span>
        )}
      </div>
    );
  };

  let phaseContent;
  if (phase === 'pending' || phase === 'open') {
    phaseContent = (
      <div data-testid="present-battle-waiting" className="max-w-xl text-center">
        <p
          className="battle-display text-7xl leading-none text-white sm:text-8xl"
          style={{ textShadow: '0 6px 0 #15102B, 0 0 30px rgba(255,255,255,0.35)' }}
        >
          VS
        </p>
        <p className="battle-display mt-3 text-2xl leading-tight text-[#FFD23F] sm:text-3xl">
          {phase === 'open' ? 'Pick your side!' : 'Starting soon'}
        </p>
        <p className="mt-1 text-sm font-semibold text-white/80 sm:text-lg">
          {phase === 'open'
            ? 'Scan the code above and choose an emoji on your phone.'
            : 'Get your phones ready.'}
        </p>
      </div>
    );
  } else if (phase === 'ready') {
    phaseContent = (
      <div data-testid="present-battle-ready" role="status" className="text-center">
        <p className="battle-display text-lg uppercase tracking-[0.22em] text-[#FFD23F] sm:text-2xl">
          Get ready
        </p>
        <p
          data-testid="present-battle-countdown"
          className="battle-display mt-1 text-[7rem] leading-none text-white sm:text-[9rem]"
          style={{ textShadow: '0 8px 0 #15102B' }}
        >
          {seconds}
        </p>
        <p className="text-sm font-extrabold uppercase tracking-[0.24em] text-white/80 sm:text-lg">
          seconds
        </p>
      </div>
    );
  } else if (phase === 'active' || phase === 'grace') {
    phaseContent = (
      <div data-testid="present-battle-active" className="text-center">
        {paused ? (
          <p className="battle-display text-5xl text-white/80 sm:text-7xl">PAUSED</p>
        ) : phase === 'grace' ? (
          <p className="battle-display text-6xl text-[#FFD23F] sm:text-8xl">TIME!</p>
        ) : urgent ? (
          <p
            className="battle-display text-6xl leading-none text-[#FF5C8A] sm:text-8xl"
            style={{ textShadow: '0 6px 0 #15102B' }}
          >
            FINAL 5!
          </p>
        ) : (
          <FightBanner key={block.id} />
        )}
        {urgent ? (
          <p className="mt-1 text-sm font-extrabold uppercase tracking-[0.22em] text-[#FF5C8A] sm:text-lg">
            Final seconds!
          </p>
        ) : null}
        {urgent ? (
          <p className="mt-0.5 text-xs font-extrabold uppercase tracking-[0.22em] text-white/80 sm:text-base">
            Tap now!
          </p>
        ) : null}
      </div>
    );
  } else {
    phaseContent = (
      <div
        data-testid="present-battle-result"
        role="status"
        className="max-w-2xl rounded-3xl bg-[#15102B]/80 px-5 py-4 text-center sm:px-8"
      >
        {winnerSide === null ? (
          <>
            <DrawBanner />
            <p
              data-testid="present-battle-winner"
              className="battle-display mt-2 text-3xl leading-tight text-[#D7A8FF] sm:text-5xl"
            >
              It&apos;s a tie!
            </p>
            <p
              data-testid={totalTaps === 0 ? 'present-battle-no-taps' : 'present-battle-tie'}
              className="mt-2 text-sm font-semibold text-white/80 sm:text-lg"
            >
              {totalTaps === 0
                ? 'No taps were cast on either side.'
                : 'Both sides matched each other tap for tap.'}
            </p>
          </>
        ) : (
          <>
            <p
              data-testid="present-battle-ko"
              className="battle-display text-5xl leading-none text-[#FFD23F] sm:text-7xl"
              style={{ textShadow: '0 6px 0 #15102B' }}
            >
              K.O.!
            </p>
            <p
              data-testid="present-battle-winner"
              className={`battle-display mt-1 text-4xl uppercase leading-tight sm:text-6xl ${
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
          className="battle-display mt-2 text-2xl leading-none text-white sm:text-3xl"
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
      className="block-enter relative isolate flex min-h-0 w-full flex-1 flex-col overflow-hidden bg-[#15102B] text-white"
    >
      <style>{PRESENT_BATTLE_CSS}</style>
      <div
        data-testid="present-battle-arena"
        className={`relative flex min-h-0 flex-1 flex-col overflow-hidden ${
          shaking && !reducedMotion ? 'present-arena-shake' : ''
        }`}
      >
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{ background: 'linear-gradient(180deg, #2D8CFF 0%, #1554C8 100%)' }}
        />
        <div
          aria-hidden="true"
          data-testid="present-battle-half-left"
          className="present-arena-half absolute inset-0"
          style={{
            background: 'linear-gradient(180deg, #FF4053 0%, #B4142C 100%)',
            clipPath: `polygon(0 0, calc(${splitPercent}% + 2.5%) 0, calc(${splitPercent}% - 2.5%) 100%, 0 100%)`,
          }}
        />
        <div
          aria-hidden="true"
          className={`absolute left-1/2 top-[45%] h-[150vmax] w-[150vmax] -translate-x-1/2 -translate-y-1/2 ${
            reducedMotion ? '' : 'present-arena-spin'
          }`}
          style={{
            background:
              'repeating-conic-gradient(from 0deg, rgba(255,255,255,0.14) 0deg 7deg, transparent 7deg 14deg)',
            opacity: 0.55,
          }}
        />
        <div
          aria-hidden="true"
          data-testid="present-battle-split"
          data-split={splitPercent.toFixed(2)}
          className="present-arena-split absolute inset-y-0 z-10 w-2 -translate-x-1/2 -skew-x-[7deg] bg-white/80 shadow-[0_0_24px_rgba(255,255,255,0.65)] sm:w-3"
          style={{ left: `${splitPercent}%` }}
        />
        <div
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-[32%] border-t-2 border-white/15"
          style={{
            background:
              'linear-gradient(180deg, rgba(12,8,28,0.15) 0%, rgba(10,7,22,0.94) 78%), repeating-linear-gradient(90deg, rgba(255,255,255,0.07) 0 1px, transparent 1px 84px)',
          }}
        />

        <div className="relative z-20 flex min-h-0 flex-1 flex-col px-3 py-2 sm:px-6 sm:py-3">
          <header className="flex shrink-0 items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="battle-display text-[10px] leading-none tracking-[0.22em] text-white/75 sm:text-xs">
                EMOJI BATTLE
              </p>
              <h2
                data-testid="present-battle-title"
                className="battle-display mt-0.5 truncate text-lg leading-tight sm:text-2xl lg:text-3xl"
              >
                {title}
              </h2>
            </div>
            <span className="battle-display shrink-0 rounded-pill border-2 border-white/25 bg-[#15102B]/70 px-3 py-1 text-[10px] uppercase tracking-[0.16em] text-white sm:text-xs">
              {paused
                ? 'Paused'
                : phase === 'pending' || phase === 'open'
                  ? 'Lobby'
                  : phase === 'ready'
                    ? 'Get ready'
                    : phase === 'active' || phase === 'grace'
                      ? urgent
                        ? 'Final seconds'
                        : 'Battle live'
                      : 'Result'}
            </span>
          </header>

          <div className="mt-2 grid shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2 sm:mt-3 sm:gap-4">
            <HpBar
              side={0}
              emoji={emojis[0]}
              total={totals[0]}
              count={counts[0]}
              hp={hp[0]}
              trailHp={trailHp[0]}
            />
            <div className="flex flex-col items-center">
              <div
                className={`flex h-14 w-14 items-center justify-center rounded-full border-4 bg-[#15102B] sm:h-20 sm:w-20 ${
                  urgent ? 'border-[#FF5C8A]' : 'border-white/70'
                }`}
              >
                <span
                  data-testid="present-battle-time-left"
                  data-urgent={urgent ? 'true' : 'false'}
                  className={`battle-display text-2xl leading-none sm:text-4xl ${
                    urgent
                      ? `text-[#FF5C8A] ${reducedMotion ? '' : 'present-battle-urgent'}`
                      : paused
                        ? 'text-white/60'
                        : 'text-white'
                  }`}
                >
                  {seconds}
                </span>
              </div>
              <span className="mt-1 text-[9px] font-extrabold uppercase tracking-[0.16em] text-white/70 sm:text-[11px]">
                {paused
                  ? 'Paused'
                  : urgent
                    ? 'Final seconds'
                    : phase === 'grace'
                      ? "Time's up"
                      : 'Seconds'}
              </span>
            </div>
            <HpBar
              side={1}
              emoji={emojis[1]}
              total={totals[1]}
              count={counts[1]}
              hp={hp[1]}
              trailHp={trailHp[1]}
            />
          </div>

          <div className="relative mt-1 min-h-0 flex-1 overflow-hidden sm:mt-2">
            <div
              data-testid="present-battle-fx-pool"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
            >
              {slots.map((slot, index) => {
                const style = slot
                  ? ({
                      left: `${slot.left}%`,
                      top: `${slot.top}%`,
                      '--dx': slot.dx,
                      '--dy': slot.dy,
                      '--mx': slot.mx,
                      '--my': slot.my,
                    } as CSSProperties)
                  : undefined;
                const fxClass = slot
                  ? slot.kind === 'projectile'
                    ? `present-projectile-${slot.anim}`
                    : `present-burst-${slot.anim}`
                  : '';
                return (
                  <span
                    key={index}
                    data-testid="present-battle-fx"
                    data-index={index}
                    data-kind={slot?.kind ?? 'idle'}
                    data-team={slot?.team}
                    className={`present-fx ${reducedMotion ? '' : fxClass}`}
                    style={style}
                  >
                    {slot?.kind === 'projectile'
                      ? emojis[slot.team]
                      : slot?.kind === 'burst'
                        ? '✦'
                        : null}
                  </span>
                );
              })}
            </div>

            {renderFighter(0)}
            {renderFighter(1)}

            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center px-2">
              {phaseContent}
            </div>

            {leadAnnounce ? (
              <div
                data-testid="present-battle-lead"
                className={`battle-display pointer-events-none absolute left-1/2 top-[9%] z-40 -translate-x-1/2 whitespace-nowrap rounded-pill bg-[#15102B]/85 px-4 py-1.5 text-center text-lg text-white sm:text-2xl ${
                  reducedMotion ? '' : 'present-lead-pop'
                }`}
                style={{ textShadow: '0 3px 0 #15102B' }}
              >
                {emojis[leadAnnounce.side]} TAKES THE LEAD!
              </div>
            ) : null}

            {showRain && winnerSide !== null ? (
              <div
                aria-hidden="true"
                data-testid="present-battle-emoji-rain"
                className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
              >
                {Array.from({ length: 26 }, (_, index) => (
                  <span
                    key={index}
                    className="present-rain-drop absolute top-0 select-none text-2xl sm:text-4xl"
                    style={
                      {
                        left: `${(index * 37 + 11) % 100}%`,
                        animationDelay: `${(index * 173) % 1400}ms`,
                        animationDuration: `${1900 + ((index * 211) % 900)}ms`,
                        '--drift': `${((index % 5) - 2) * 2}vw`,
                      } as CSSProperties
                    }
                  >
                    {emojis[winnerSide]}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
      {showConfetti ? <Confetti variant="present" testId="present-battle-confetti" /> : null}
    </article>
  );
}
