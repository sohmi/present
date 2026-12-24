import { useCallback, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Link, useParams } from 'react-router-dom';

import { PublicBlockCard } from '../../components/PublicBlockCard';
import { SessionStatusBadge } from '../../components/SessionStatusBadge';
import { ApiError, type PublicSessionState } from '../../lib/api';
import { usePresent } from '../../lib/sessions';
import { useRevisionedSocket } from '../../lib/ws';

interface LivePublicState {
  sessionId: string;
  snapshot: PublicSessionState;
}

export function Present() {
  const { id } = useParams<{ id: string }>();
  const sessionId = id ?? '';
  const presentQuery = usePresent(id);
  const [live, setLive] = useState<LivePublicState | null>(null);

  const handleSnapshot = useCallback(
    (snapshot: PublicSessionState) => {
      setLive((previous) => {
        const previousSnapshot =
          previous && previous.sessionId === sessionId ? previous.snapshot : null;
        if (previousSnapshot && snapshot.revision < previousSnapshot.revision) {
          return previous;
        }
        return { sessionId, snapshot };
      });
    },
    [sessionId],
  );

  useRevisionedSocket<PublicSessionState>({
    path: sessionId ? `/ws/v1/public/${encodeURIComponent(sessionId)}` : null,
    onSnapshot: handleSnapshot,
    enabled: Boolean(sessionId),
  });

  const state = live && live.sessionId === sessionId ? live.snapshot : null;
  const joinCode = state?.join_code ?? presentQuery.data?.join_code ?? null;
  const joinUrl = state?.join_url ?? presentQuery.data?.join_url ?? null;
  const status = state?.status ?? null;
  const currentBlock = state?.current_block ?? null;

  if (!joinCode) {
    if (presentQuery.isError) {
      return (
        <div className="min-h-screen bg-cream text-ink">
          <main className="grid min-h-screen place-items-center px-6 py-12">
            <div
              role="alert"
              className="w-full max-w-md rounded-card border border-primary bg-primary-soft p-6 text-center text-sm font-semibold text-primary-strong"
            >
              <p>
                {presentQuery.error instanceof ApiError
                  ? presentQuery.error.message
                  : 'Could not load this Present screen.'}
              </p>
              <Link
                to="/dashboard"
                className="mt-4 inline-flex min-h-10 items-center justify-center rounded-pill border border-line bg-surface px-4 text-sm font-bold text-ink hover:border-primary"
              >
                Back to dashboard
              </Link>
            </div>
          </main>
        </div>
      );
    }
    return (
      <div className="grid min-h-screen place-items-center bg-cream px-6 text-ink">
        <p role="status" className="text-sm font-semibold text-ink-muted">
          Loading Present screen…
        </p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-cream text-ink">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-4 sm:px-10">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-primary-strong">
            Present screen
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {status ? <SessionStatusBadge status={status} /> : null}
            <Link
              to={`/sessions/${encodeURIComponent(sessionId)}/control`}
              className="rounded-pill px-3 py-2 text-sm font-semibold text-ink-muted transition-colors duration-150 hover:text-ink"
            >
              Back to control room
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-6 pb-14 pt-8 sm:px-10">
        <div className="grid gap-8 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:items-start">
          <section
            aria-label="Join this session"
            className="rounded-lg border border-t-4 border-line border-t-sky bg-surface p-6 text-center shadow-card sm:p-8"
          >
            <p className="text-sm font-bold uppercase tracking-[0.18em] text-sky-ink">
              Join the session
            </p>
            <p
              data-testid="present-join-code"
              className="mt-3 break-all font-display text-5xl font-extrabold tracking-[0.16em] text-ink sm:text-6xl"
            >
              {joinCode}
            </p>
            {joinUrl ? (
              <div
                role="img"
                aria-label={`QR code for ${joinUrl}`}
                data-testid="present-qr"
                className="mt-6 inline-flex rounded-card border border-line bg-white p-4 shadow-soft"
              >
                <QRCodeSVG
                  value={joinUrl}
                  size={220}
                  level="M"
                  bgColor="#ffffff"
                  fgColor="#2b1e16"
                />
              </div>
            ) : null}
            {joinUrl ? (
              <p className="mt-4 break-all text-sm font-semibold text-ink-muted">{joinUrl}</p>
            ) : null}
            <p className="mt-3 text-base text-ink-muted">
              Scan the QR code with a phone camera, or open the join link and enter the code.
            </p>
          </section>

          <section aria-label="Current session content" className="space-y-5">
            {state && status === 'lobby' ? (
              <div className="rounded-lg border border-t-4 border-line border-t-sky bg-surface p-8 text-center shadow-card sm:p-12">
                <p className="text-sm font-bold uppercase tracking-[0.2em] text-sky-ink">Lobby</p>
                <h1 className="mt-3 font-display text-4xl font-extrabold sm:text-5xl">
                  {state.experience_title}
                </h1>
                <p className="mt-4 text-xl text-ink-muted sm:text-2xl">
                  Waiting for the host to begin. Join now with the code or QR on the left.
                </p>
              </div>
            ) : null}

            {state && status === 'paused' ? (
              <div
                role="status"
                className="rounded-card border border-sunflower bg-sunflower-soft px-5 py-4 text-center font-display text-2xl font-bold text-sunflower-ink"
              >
                Session paused
              </div>
            ) : null}

            {state && status === 'ended' ? (
              <div
                role="status"
                className="rounded-card border border-line bg-neutral-soft px-5 py-4 text-center font-display text-2xl font-bold text-neutral-ink"
              >
                This session has ended.
              </div>
            ) : null}

            {state && currentBlock ? (
              <PublicBlockCard block={currentBlock} state={state} variant="present" />
            ) : null}

            {!state ? (
              <div className="rounded-lg border border-dashed border-line bg-surface p-8 text-center shadow-soft">
                <p role="status" className="font-display text-2xl font-bold">
                  Connecting to the live session…
                </p>
                <p className="mt-2 text-lg text-ink-muted">
                  The join code is ready. Session content will appear as soon as the live connection
                  opens.
                </p>
              </div>
            ) : null}

            {state && status === 'live' && !currentBlock ? (
              <div className="rounded-lg border border-dashed border-line bg-surface p-8 text-center shadow-soft">
                <p className="font-display text-2xl font-bold">Nothing on screen yet</p>
                <p className="mt-2 text-lg text-ink-muted">
                  The host will show the next block shortly.
                </p>
              </div>
            ) : null}
          </section>
        </div>
      </main>
    </div>
  );
}
