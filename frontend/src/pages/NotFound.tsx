import { Link } from 'react-router-dom';

export function NotFound() {
  return (
    <main className="grid min-h-screen place-items-center bg-cream px-6 py-12 text-ink">
      <div className="w-full max-w-md rounded-card border border-line bg-surface p-8 text-center shadow-card">
        <p className="text-sm font-semibold uppercase tracking-[0.18em] text-primary-strong">404</p>
        <h1 className="mt-3 text-3xl font-extrabold">This page isn&apos;t on the bill.</h1>
        <p className="mt-3 text-ink-muted">
          We couldn&apos;t find that page. Head back home or open your host dashboard to manage
          experiences.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link
            to="/"
            className="inline-flex min-h-12 items-center justify-center rounded-pill bg-primary px-6 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft"
          >
            Back to home
          </Link>
          <Link
            to="/dashboard"
            className="inline-flex min-h-12 items-center justify-center rounded-pill border border-line bg-surface px-6 text-sm font-bold text-ink transition-colors duration-150 hover:border-primary"
          >
            Go to dashboard
          </Link>
        </div>
      </div>
    </main>
  );
}
