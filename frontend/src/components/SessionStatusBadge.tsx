import type { SessionStatus } from '../lib/api';
import { SESSION_STATUS_LABEL } from '../lib/sessionUi';

const badgeClass: Record<SessionStatus, string> = {
  lobby: 'bg-sky-soft text-sky-ink',
  live: 'bg-green-soft text-green-ink',
  paused: 'bg-sunflower-soft text-sunflower-ink',
  ended: 'bg-neutral-soft text-neutral-ink',
};

const dotClass: Record<SessionStatus, string> = {
  lobby: 'bg-sky',
  live: 'bg-green',
  paused: 'bg-sunflower',
  ended: 'bg-neutral-ink',
};

export function SessionStatusBadge({ status }: { status: SessionStatus }) {
  return (
    <span
      data-testid="session-status"
      className={`inline-flex items-center gap-1.5 rounded-pill px-3 py-1 text-xs font-bold ${badgeClass[status]}`}
    >
      <span aria-hidden="true" className={`h-2 w-2 rounded-pill ${dotClass[status]}`} />
      {SESSION_STATUS_LABEL[status]}
    </span>
  );
}
