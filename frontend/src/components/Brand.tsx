import { Link } from 'react-router-dom';

interface BrandProps {
  to?: string;
  onDark?: boolean;
}

export function Brand({ to = '/', onDark = false }: BrandProps) {
  return (
    <Link
      to={to}
      className={`flex items-center gap-3 rounded-pill no-underline ${
        onDark ? 'text-white' : 'text-ink'
      }`}
    >
      <span
        aria-hidden="true"
        className={`grid h-10 w-10 place-items-center rounded-card shadow-soft ${
          onDark ? 'bg-[#FFD23F]' : 'bg-primary'
        }`}
      >
        <span className={`h-3.5 w-3.5 rounded-pill ${onDark ? 'bg-[#15102B]' : 'bg-cream'}`} />
      </span>
      <span className="font-display text-lg font-extrabold tracking-tight">
        Experience Platform
      </span>
    </Link>
  );
}
