import { Link } from 'react-router-dom';

export function Brand({ to = '/' }: { to?: string }) {
  return (
    <Link to={to} className="flex items-center gap-3 rounded-pill text-ink no-underline">
      <span
        aria-hidden="true"
        className="grid h-10 w-10 place-items-center rounded-card bg-primary shadow-soft"
      >
        <span className="h-3.5 w-3.5 rounded-pill bg-cream" />
      </span>
      <span className="font-display text-lg font-extrabold tracking-tight">
        Experience Platform
      </span>
    </Link>
  );
}
