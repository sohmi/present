interface PollBarsProps {
  options: string[];
  counts: Record<string, number>;
  total?: number;
  size?: 'compact' | 'large';
  ariaLabel?: string;
}

function safeCount(counts: Record<string, number>, option: string): number {
  const value = counts[option];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Accessible horizontal bars used for host tallies and public results. */
export function PollBars({
  options,
  counts,
  total,
  size = 'compact',
  ariaLabel = 'Poll results',
}: PollBarsProps) {
  const computedTotal =
    total ?? options.reduce((sum, option) => sum + safeCount(counts, option), 0);
  const safeTotal = Math.max(0, computedTotal);
  const labelClass = size === 'large' ? 'text-xl sm:text-2xl' : 'text-sm';
  const countClass = size === 'large' ? 'text-xl sm:text-2xl' : 'text-sm';
  const percentClass = size === 'large' ? 'text-sm sm:text-base' : 'text-xs';

  return (
    <ul
      aria-label={ariaLabel}
      data-testid="poll-bars"
      className={size === 'large' ? 'space-y-4 sm:space-y-5' : 'space-y-3'}
    >
      {options.map((option) => {
        const count = safeCount(counts, option);
        const percent = safeTotal > 0 ? Math.round((count / safeTotal) * 100) : 0;
        return (
          <li key={option}>
            <div className="flex items-baseline justify-between gap-3">
              <span className={`min-w-0 break-words font-semibold ${labelClass}`}>{option}</span>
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
              <div
                className="poll-bar-fill h-full w-full rounded-pill bg-green"
                style={{ transform: `scaleX(${percent / 100})` }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
