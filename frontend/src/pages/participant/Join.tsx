import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';

import { Brand } from '../../components/Brand';
import { useJoinSession, useParticipantMe } from '../../lib/sessions';
import { joinErrorMessage } from '../../lib/sessionUi';

const inputClass =
  'mt-1.5 min-h-12 w-full rounded-card border border-white/20 bg-[#0F0B22] px-4 text-base text-white outline-none transition-colors duration-150 placeholder:text-white/35 focus:border-[#FFD23F] motion-reduce:transition-none';

function JoinShell({ children }: { children: ReactNode }) {
  return (
    <div
      data-testid="join-screen"
      className="relative isolate min-h-screen overflow-hidden bg-[#15102B] text-white"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-[#7C5CBF] opacity-30 blur-3xl sm:h-96 sm:w-96"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-28 -left-24 h-64 w-64 rounded-full bg-[#FFD23F] opacity-10 blur-3xl sm:h-80 sm:w-80"
      />
      <div className="relative z-10">
        <header className="mx-auto flex w-full max-w-shell items-center justify-between gap-4 px-5 py-5 sm:px-8">
          <Brand onDark />
          <Link
            to="/"
            className="rounded-pill px-3 py-2 text-sm font-semibold text-white/70 transition-colors duration-150 hover:bg-white/10 hover:text-white motion-reduce:transition-none"
          >
            Home
          </Link>
        </header>
        <main className="mx-auto w-full max-w-md px-5 pb-16 pt-4 sm:px-8">{children}</main>
      </div>
    </div>
  );
}

export function Join() {
  const { code: routeCode } = useParams<{ code?: string }>();
  const navigate = useNavigate();
  const participantQuery = useParticipantMe();
  const joinMutation = useJoinSession();

  const [code, setCode] = useState((routeCode ?? '').toUpperCase());
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const normalizedRouteCode = routeCode?.trim().toUpperCase() ?? null;

  if (participantQuery.isPending) {
    return (
      <JoinShell>
        <div className="rounded-lg2 border-2 border-[#D7A8FF]/50 bg-white/[0.06] p-8 text-center shadow-card">
          <p role="status" className="text-sm font-semibold text-white/75">
            Checking your session…
          </p>
        </div>
      </JoinShell>
    );
  }

  const existing = participantQuery.data;
  if (
    normalizedRouteCode &&
    existing &&
    existing.state.status !== 'ended' &&
    existing.state.join_code.toUpperCase() === normalizedRouteCode
  ) {
    return <Navigate to="/participant" replace />;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedCode = code.trim().toUpperCase();
    const trimmedName = displayName.trim();
    if (!trimmedCode) {
      setError('Enter the join code shown on the Present screen.');
      return;
    }
    if (!trimmedName) {
      setError('Enter a display name.');
      return;
    }
    if (trimmedName.length > 30) {
      setError('Display name must be at most 30 characters.');
      return;
    }
    setError(null);
    try {
      await joinMutation.mutateAsync({ code: trimmedCode, displayName: trimmedName });
      navigate('/participant');
    } catch (caught) {
      setError(joinErrorMessage(caught));
    }
  };

  return (
    <JoinShell>
      <section
        data-testid="join-card"
        className="block-enter rounded-lg2 border-2 border-[#D7A8FF]/50 border-t-4 border-t-[#FFD23F] bg-white/[0.06] p-6 shadow-card sm:p-8"
      >
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#D7A8FF]">Participant</p>
        <h1 className="mt-1 font-display text-3xl font-extrabold text-white">Join a session</h1>
        <p className="mt-2 text-sm leading-relaxed text-white/70">
          Enter the code shown on the Present screen and choose the name other people will see.
        </p>

        {error ? (
          <div
            role="alert"
            className="mt-5 rounded-card border-2 border-[#FF5C8A] bg-[#FF5C8A]/15 px-4 py-3 text-sm font-semibold text-white"
          >
            {error}
          </div>
        ) : null}

        <form onSubmit={(event) => void handleSubmit(event)} className="mt-5 space-y-4" noValidate>
          <div>
            <label htmlFor="join-code" className="block text-sm font-bold text-white">
              Join code
            </label>
            <input
              id="join-code"
              name="code"
              type="text"
              required
              maxLength={12}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              placeholder="e.g. K7M2QX"
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              className={`${inputClass} font-display text-xl font-bold uppercase tracking-[0.12em]`}
            />
          </div>
          <div>
            <label htmlFor="display-name" className="block text-sm font-bold text-white">
              Display name
            </label>
            <input
              id="display-name"
              name="display_name"
              type="text"
              required
              maxLength={30}
              autoComplete="nickname"
              placeholder="e.g. Priya"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              className={inputClass}
            />
            <p className="mt-1.5 text-xs text-white/60">1–30 characters. Must be unique here.</p>
          </div>
          <button
            type="submit"
            disabled={joinMutation.isPending}
            className="inline-flex min-h-12 w-full items-center justify-center rounded-pill bg-[#FFD23F] px-6 text-base font-bold text-[#15102B] shadow-soft transition-colors duration-150 hover:bg-[#FFE07A] motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-60"
          >
            {joinMutation.isPending ? 'Joining…' : 'Join session'}
          </button>
        </form>
      </section>
    </JoinShell>
  );
}
