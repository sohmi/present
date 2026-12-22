import { Navigate, Outlet, useLocation } from 'react-router-dom';

import { useMe } from '../lib/auth';

function SessionStatus() {
  return (
    <div className="grid min-h-screen place-items-center bg-cream px-6 text-ink">
      <p role="status" className="text-sm font-semibold text-ink-muted">
        Checking your session…
      </p>
    </div>
  );
}

export function RequireAuth() {
  const { data: user, isPending, isError, refetch } = useMe();
  const location = useLocation();

  if (isPending) {
    return <SessionStatus />;
  }
  if (isError) {
    return (
      <div className="grid min-h-screen place-items-center bg-cream px-6 text-ink">
        <div
          role="alert"
          className="w-full max-w-md rounded-card border border-line bg-surface p-6 text-center shadow-card"
        >
          <p className="font-display text-lg font-bold">We couldn&apos;t check your session.</p>
          <p className="mt-1 text-sm text-ink-muted">
            Check that the backend is running, then try again.
          </p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="mt-4 inline-flex min-h-12 items-center justify-center rounded-pill bg-primary px-6 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (!user) {
    const from = `${location.pathname}${location.search}`;
    return <Navigate to="/login" replace state={{ from }} />;
  }
  return <Outlet />;
}

export function GuestOnly() {
  const { data: user, isPending } = useMe();

  if (isPending) {
    return <SessionStatus />;
  }
  if (user) {
    return <Navigate to="/dashboard" replace />;
  }
  return <Outlet />;
}
