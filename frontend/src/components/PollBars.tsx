import type { CSSProperties } from 'react';

import { safePollCount } from '../lib/pollReveal';

type PollBarsMotion = 'grow' | 'race' | 'static';

const BAR_COLORS = ['#FFD23F', '#35D0FF', '#FF5C8A', '#8CF26B'] as const;

const BAR_ANIMATION_CSS = `
@media (prefers-reduced-motion: no-preference) {
  @keyframes poll-bar-grow-bouncy {
    from {
      transform: scaleX(0);
    }
  }

  @keyframes poll-bar-race-bouncy {
    from {
      transform: scaleX(0);
    }
  }

  .poll-bar-fill.poll-bar-fill-bouncy {
    animation: poll-bar-grow-bouncy 680ms cubic-bezier(0.34, 1.56, 0.64, 1) backwards;
  }

  .poll-bar-fill.poll-bar-fill-race.poll-bar-fill-bouncy {
    animation: poll-bar-race-bouncy 900ms cubic-bezier(0.22, 1.4, 0.36, 1) backwards;
  }
}
`;

interface PollBarsProps {
  options: string[];
  counts: Record<string, number>;
  total?: number;
  size?: 'compact' | 'large';
  ariaLabel?: string;
  /** Options to mark as winners (ties may include several options). */
  winners?: readonly string[];
  motion?: PollBarsMotion;
}

/** Accessible horizontal bars used for host tallies and public results. */
export function PollBars({
  options,
  counts,
  total,
  size = 'compact',
  ariaLabel = 'Poll results',
  winners = [],
  motion = 'grow',
}: PollBarsProps) {
  const computedTotal =
    total ?? options.reduce((sum, option) => sum + safePollCount(counts, option), 0);
  const safeTotal = Math.max(0, computedTotal);
  const tied = winners.length > 1;
  const labelClass = size === 'large' ? 'text-xl sm:text-2xl' : 'text-sm';
  const countClass = size === 'large' ? 'text-xl sm:text-2xl' : 'text-sm';
  const percentClass =
    size === 'large'
      ? 'px-3 py-1 text-2xl sm:text-3xl'
      : 'px-2 py-0.5 text-base sm:text-lg';

  return (
    <>
      <style>{BAR_ANIMATION_CSS}</style>
      <ul
        aria-label={ariaLabel}
        data-testid="poll-bars"
        className={size === 'large' ? 'space-y-5 sm:space-y-6' : 'space-y-4'}
      >
        {options.map((option, index) => {
          const count = safePollCount(counts, option);
          const percent = safeTotal > 0 ? Math.round((count / safeTotal) * 100) : 0;
          const isWinner = winners.includes(option);
          const race = motion === 'race';
          const barColor = BAR_COLORS[index % BAR_COLORS.length] ?? BAR_COLORS[0];
          const fillClass = [
            'poll-bar-fill h-full w-full rounded-pill',
            motion === 'static' ? '' : 'poll-bar-fill-bouncy',
            race ? 'poll-bar-fill-race' : '',
            motion === 'static' ? 'poll-bar-fill-static' : '',
          ]
            .filter(Boolean)
            .join(' ');
          const fillStyle: CSSProperties = {
            transform: `scaleX(${percent / 100})`,
            backgroundColor: barColor,
            ...(race ? { animationDelay: `${index * 90}ms` } : {}),
          };
          return (
            <li
              key={option}
              data-winner={isWinner ? 'true' : undefined}
              className={
                isWinner
                  ? `rounded-card border-2 border-sunflower bg-sunflower-soft p-3 shadow-soft ${
                      race ? 'reveal-winner-pop' : ''
                    }`
                  : ''
              }
              style={race && isWinner ? { animationDelay: `${550 + index * 90}ms` } : undefined}
            >
              <div className="flex items-center justify-between gap-3">
                <span className={`min-w-0 break-words font-semibold ${labelClass}`}>
                  {option}
                  {isWinner ? (
                    <span className="ml-2 inline-flex items-center rounded-pill bg-sunflower px-2 py-0.5 align-middle font-body text-[10px] font-extrabold uppercase tracking-[0.12em] text-sunflower-ink sm:text-xs">
                      {tied ? 'Tied winner' : 'Winner'}
                    </span>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-2 font-display font-bold tabular-nums">
                  <span className={countClass}>{count}</span>{' '}
                  <span
                    className={`inline-flex items-center justify-center rounded-pill bg-[#15102B] font-extrabold leading-none text-white shadow-soft ${percentClass}`}
                  >
                    ({percent}%)
                  </span>
                </span>
              </div>
              <div
                aria-hidden="true"
                className={`overflow-hidden rounded-pill bg-neutral-soft ${
                  size === 'large' ? 'mt-3 h-9 sm:h-12' : 'mt-2 h-4 sm:h-5'
                }`}
              >
                <div className={fillClass} style={fillStyle} />
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
