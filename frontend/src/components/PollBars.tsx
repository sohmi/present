import { safePollCount } from '../lib/pollReveal';

type PollBarsMotion = 'grow' | 'race' | 'static';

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
  const percentClass = size === 'large' ? 'text-sm sm:text-base' : 'text-xs';

  return (
    <ul
      aria-label={ariaLabel}
      data-testid="poll-bars"
      className={size === 'large' ? 'space-y-4 sm:space-y-5' : 'space-y-3'}
    >
      {options.map((option, index) => {
        const count = safePollCount(counts, option);
        const percent = safeTotal > 0 ? Math.round((count / safeTotal) * 100) : 0;
        const isWinner = winners.includes(option);
        const race = motion === 'race';
        const fillClass = [
          'poll-bar-fill h-full w-full rounded-pill bg-green',
          race ? 'poll-bar-fill-race' : '',
          motion === 'static' ? 'poll-bar-fill-static' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const fillStyle = {
          transform: `scaleX(${percent / 100})`,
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
            <div className="flex items-baseline justify-between gap-3">
              <span className={`min-w-0 break-words font-semibold ${labelClass}`}>
                {option}
                {isWinner ? (
                  <span className="ml-2 inline-flex items-center rounded-pill bg-sunflower px-2 py-0.5 align-middle font-body text-[10px] font-extrabold uppercase tracking-[0.12em] text-sunflower-ink sm:text-xs">
                    {tied ? 'Tied winner' : 'Winner'}
                  </span>
                ) : null}
              </span>
              <span className={`shrink-0 font-display font-bold tabular-nums ${countClass}`}>
                {count}{' '}
                <span className={`font-semibold text-ink-muted ${percentClass}`}>({percent}%)</span>
              </span>
            </div>
            <div
              aria-hidden="true"
              className={`mt-2 overflow-hidden rounded-pill bg-neutral-soft ${
                size === 'large' ? 'h-4 sm:h-5' : 'h-2.5'
              }`}
            >
              <div className={fillClass} style={fillStyle} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
