import { useCallback, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Link, useParams } from 'react-router-dom';

import { PresentBattle } from '../../components/PresentBattle';
import { PublicBlockCard } from '../../components/PublicBlockCard';
import { SessionStatusBadge } from '../../components/SessionStatusBadge';
import { ApiError, type PublicSessionState } from '../../lib/api';
import { blockStageClass } from '../../lib/blockUi';
import { usePresent } from '../../lib/sessions';
import { usePollRevealSignal } from '../../lib/usePollRevealSignal';
import { useRevisionedSocket, type SnapshotDelivery } from '../../lib/ws';

interface LivePublicState {
  sessionId: string;
  snapshot: PublicSessionState;
}

export function Present() {
  const { id } = useParams<{ id: string }>();
  const sessionId = id ?? '';
  const presentQuery = usePresent(id);
  const [live, setLive] = useState<LivePublicState | null>(null);
  const currentState = live && live.sessionId === sessionId ? live.snapshot : null;
  const { signal: revealSignal, observeSnapshot } = usePollRevealSignal(sessionId, currentState);

  const handleSnapshot = useCallback(
    (snapshot: PublicSessionState, delivery: SnapshotDelivery) => {
      observeSnapshot(snapshot, delivery);
      setLive((previous) => {
        const previousSnapshot =
          previous && previous.sessionId === sessionId ? previous.snapshot : null;
        if (previousSnapshot && snapshot.revision < previousSnapshot.revision) {
          return previous;
        }
        return { sessionId, snapshot };
      });
    },
    [observeSnapshot, sessionId],
  );

  useRevisionedSocket<PublicSessionState>({
    path: sessionId ? `/ws/v1/public/${encodeURIComponent(sessionId)}` : null,
    onSnapshot: handleSnapshot,
    enabled: Boolean(sessionId),
  });

  const state = currentState;
  const joinCode = state?.join_code ?? presentQuery.data?.join_code ?? null;
  const joinUrl = state?.join_url ?? presentQuery.data?.join_url ?? null;
  const status = state?.status ?? null;
  const currentBlock = state?.current_block ?? null;
  const blockRevealSignal =
    revealSignal &&
    currentBlock &&
    currentBlock.state === 'revealed' &&
    revealSignal.sessionId === sessionId &&
    revealSignal.blockId === currentBlock.id
      ? revealSignal.token
      : null;

  if (!joinCode) {
    if (presentQuery.isError) {
      return (
        <div className="min-h-dvh bg-cream text-ink">
          <main className="grid min-h-dvh place-items-center px-6 py-12">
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
      <div className="grid min-h-dvh place-items-center bg-cream px-6 text-ink">
        <p role="status" className="text-sm font-semibold text-ink-muted">
          Loading Present screen…
        </p>
      </div>
    );
  }

  const lobby = status === 'lobby';
  const showHeaderJoin = !lobby;
  const onDarkStage = status !== 'ended' && !lobby && Boolean(currentBlock);
  const backgroundClass =
    state?.status === 'ended'
      ? 'bg-neutral-soft text-ink'
      : lobby
        ? 'bg-sky-soft text-ink'
        : currentBlock
          ? blockStageClass[currentBlock.type]
          : 'bg-cream text-ink';

  return (
    <div className={`flex min-h-dvh flex-col ${backgroundClass}`}>
      <header className="relative z-20 flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 py-3 sm:px-8">
        <div className="flex flex-wrap items-center gap-3">
          <p
            className={`text-xs font-bold uppercase tracking-[0.18em] ${
              onDarkStage ? 'text-white/70' : 'text-ink-muted'
            }`}
          >
            Present screen
          </p>
          {status ? <SessionStatusBadge status={status} /> : null}
          <Link
            to={`/sessions/${encodeURIComponent(sessionId)}/control`}
            className={`rounded-pill px-3 py-2 text-sm font-semibold transition-colors duration-150 ${
              onDarkStage
                ? 'text-white/70 hover:bg-white/10 hover:text-white'
                : 'text-ink-muted hover:bg-surface hover:text-ink'
            }`}
          >
            Back to control room
          </Link>
        </div>

        {showHeaderJoin ? (
          <aside
            aria-label="Join this session"
            className="flex items-center gap-3 rounded-card border border-line bg-surface px-4 py-2 text-ink shadow-soft"
          >
            <div className="text-right">
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-sky-ink">
                Join in
              </p>
              <p
                data-testid="present-join-code"
                className="font-display text-2xl font-extrabold tracking-[0.14em] sm:text-3xl"
              >
                {joinCode}
              </p>
              {joinUrl ? (
                <p className="max-w-[16rem] truncate text-xs font-semibold text-ink-muted sm:max-w-xs">
                  {joinUrl}
                </p>
              ) : null}
            </div>
            {joinUrl ? (
              <div
                role="img"
                aria-label={`QR code for ${joinUrl}`}
                data-testid="present-qr"
                className="shrink-0 rounded-lg border border-line bg-white p-1.5"
              >
                <QRCodeSVG
                  value={joinUrl}
                  size={64}
                  level="M"
                  bgColor="#ffffff"
                  fgColor="#2b1e16"
                />
              </div>
            ) : null}
          </aside>
        ) : null}
      </header>

      {state && lobby ? (
        <main className="flex flex-1 items-center justify-center px-5 py-8 sm:px-10">
          <section
            aria-label="Join this session"
            className="block-enter mx-auto flex w-full max-w-6xl flex-col items-center gap-8"
          >
            <div className="max-w-4xl text-center">
              <p className="text-base font-extrabold uppercase tracking-[0.2em] text-sky-ink">
                Lobby
              </p>
              <h1 className="mt-3 text-balance font-display text-4xl font-extrabold sm:text-6xl">
                {state.experience_title}
              </h1>
              <p className="mt-4 text-xl text-ink-muted sm:text-2xl">
                Waiting for the host to begin. Join now with the code or QR below.
              </p>
            </div>

            <div className="grid w-full max-w-4xl items-center gap-8 rounded-lg2 border-2 border-sky bg-surface p-6 shadow-card sm:p-8 lg:grid-cols-[1.15fr_0.85fr]">
              <div className="text-center lg:text-left">
                <p className="text-sm font-extrabold uppercase tracking-[0.2em] text-sky-ink">
                  Join the session
                </p>
                <p
                  data-testid="present-join-code"
                  className="mt-2 break-all font-display text-6xl font-extrabold tracking-[0.12em] text-ink sm:text-7xl lg:text-8xl"
                >
                  {joinCode}
                </p>
                {joinUrl ? (
                  <p className="mt-4 break-all text-base font-semibold text-ink-muted sm:text-lg">
                    {joinUrl}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-col items-center gap-3">
                {joinUrl ? (
                  <div
                    role="img"
                    aria-label={`QR code for ${joinUrl}`}
                    data-testid="present-qr"
                    className="inline-flex rounded-card border border-line bg-white p-4 shadow-soft"
                  >
                    <QRCodeSVG
                      value={joinUrl}
                      size={230}
                      level="M"
                      bgColor="#ffffff"
                      fgColor="#2b1e16"
                    />
                  </div>
                ) : null}
                <p className="text-center text-base text-ink-muted">
                  Scan with a phone camera, or open the join link.
                </p>
              </div>
            </div>
          </section>
        </main>
      ) : (
        <main aria-label="Current session content" className="relative flex flex-1 flex-col">
          {!state ? (
            <section className="block-enter flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
              <p role="status" className="font-display text-3xl font-extrabold sm:text-5xl">
                Connecting to the live session…
              </p>
              <p className="mt-3 max-w-xl text-lg text-ink-muted sm:text-xl">
                The join code is ready. Session content will appear as soon as the live connection
                opens.
              </p>
            </section>
          ) : null}

          {state && status === 'ended' ? (
            <section
              role="status"
              className="block-enter flex flex-1 flex-col items-center justify-center px-6 py-12 text-center"
            >
              <p className="text-base font-extrabold uppercase tracking-[0.2em] text-neutral-ink">
                Session ended
              </p>
              <p className="mt-3 text-balance font-display text-4xl font-extrabold text-neutral-ink sm:text-6xl">
                This session has ended.
              </p>
            </section>
          ) : null}

          {state && status === 'paused' ? (
            <div
              role="status"
              className="relative z-20 mx-auto mt-3 rounded-pill border border-sunflower bg-sunflower-soft px-5 py-2 font-display text-lg font-bold text-sunflower-ink shadow-soft sm:text-xl"
            >
              Session paused
            </div>
          ) : null}

          {state && status !== 'ended' && currentBlock ? (
            currentBlock.type === 'emoji_battle' ? (
              <PresentBattle
                key={currentBlock.id}
                block={currentBlock}
                paused={status === 'paused'}
              />
            ) : (
              <PublicBlockCard
                key={currentBlock.id}
                block={currentBlock}
                state={state}
                variant="present"
                revealSignal={blockRevealSignal}
              />
            )
          ) : null}

          {state && status === 'live' && !currentBlock ? (
            <section className="block-enter flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
              <p className="font-display text-3xl font-extrabold sm:text-5xl">
                Nothing on screen yet
              </p>
              <p className="mt-3 text-lg text-ink-muted sm:text-xl">
                The host will show the next block shortly.
              </p>
            </section>
          ) : null}
        </main>
      )}
    </div>
  );
}
