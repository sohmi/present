import { useCallback, useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Link, useParams } from 'react-router-dom';

import { PresentBattle } from '../../components/PresentBattle';
import { PublicBlockCard } from '../../components/PublicBlockCard';
import { SessionStatusBadge } from '../../components/SessionStatusBadge';
import { ApiError, type PublicSessionState } from '../../lib/api';
import { REVEAL_COUNTDOWN_SECONDS, REVEAL_COUNTDOWN_STEP_MS } from '../../lib/pollReveal';
import { finalizedBattleResult } from '../../lib/presentSound';
import { usePresent } from '../../lib/sessions';
import { usePollRevealSignal } from '../../lib/usePollRevealSignal';
import { usePrefersReducedMotion } from '../../lib/usePrefersReducedMotion';
import { usePresentSound } from '../../lib/usePresentSound';
import { useRevisionedSocket, type SnapshotDelivery } from '../../lib/ws';

interface LivePublicState {
  sessionId: string;
  snapshot: PublicSessionState;
}

export function Present() {
  const { id } = useParams<{ id: string }>();
  const sessionId = id ?? '';
  const presentQuery = usePresent(id);
  const reducedMotion = usePrefersReducedMotion();
  const { soundOn, toggleSound, playSound } = usePresentSound();
  const [live, setLive] = useState<LivePublicState | null>(null);
  const currentState = live && live.sessionId === sessionId ? live.snapshot : null;
  const { signal: revealSignal, observeSnapshot } = usePollRevealSignal(sessionId, currentState);
  const participantCount =
    currentState?.participant_count ?? presentQuery.data?.participant_count ?? 0;
  const [bounceToken, setBounceToken] = useState(0);
  const previousParticipantCount = useRef<number | null>(null);
  const previousSnapshotRef = useRef<{
    sessionId: string;
    snapshot: PublicSessionState;
  } | null>(null);
  const playedRevealRef = useRef<number | null>(null);

  useEffect(() => {
    const previous = previousParticipantCount.current;
    previousParticipantCount.current = participantCount;
    if (previous !== null && participantCount > previous && !reducedMotion) {
      setBounceToken((token) => token + 1);
    }
  }, [participantCount, reducedMotion]);

  const handleSnapshot = useCallback(
    (snapshot: PublicSessionState, delivery: SnapshotDelivery) => {
      observeSnapshot(snapshot, delivery);
      const previous = previousSnapshotRef.current;
      const previousSnapshot =
        previous && previous.sessionId === sessionId ? previous.snapshot : null;
      if (!previousSnapshot || snapshot.revision >= previousSnapshot.revision) {
        previousSnapshotRef.current = { sessionId, snapshot };
        if (
          delivery.live &&
          previousSnapshot &&
          snapshot.session_id === previousSnapshot.session_id &&
          snapshot.participant_count > previousSnapshot.participant_count
        ) {
          playSound('join');
        }
        if (
          delivery.live &&
          previousSnapshot &&
          snapshot.session_id === previousSnapshot.session_id &&
          snapshot.current_block &&
          previousSnapshot.current_block_id === snapshot.current_block_id &&
          previousSnapshot.current_block?.id === snapshot.current_block.id &&
          finalizedBattleResult(previousSnapshot.current_block) === 'none' &&
          finalizedBattleResult(snapshot.current_block) === 'winner'
        ) {
          playSound('fanfare');
        }
      }
      setLive((previousLive) => {
        const previousSnapshot =
          previousLive && previousLive.sessionId === sessionId ? previousLive.snapshot : null;
        if (previousSnapshot && snapshot.revision < previousSnapshot.revision) {
          return previousLive;
        }
        return { sessionId, snapshot };
      });
    },
    [observeSnapshot, playSound, sessionId],
  );

  const playCountdownBeep = useCallback(() => {
    playSound('countdown');
  }, [playSound]);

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

  useEffect(() => {
    if (blockRevealSignal === null || playedRevealRef.current === blockRevealSignal) {
      return;
    }
    if (reducedMotion) {
      playedRevealRef.current = blockRevealSignal;
      playSound('fanfare');
      return;
    }
    const timer = window.setTimeout(() => {
      if (playedRevealRef.current === blockRevealSignal) {
        return;
      }
      playedRevealRef.current = blockRevealSignal;
      playSound('fanfare');
    }, REVEAL_COUNTDOWN_SECONDS * REVEAL_COUNTDOWN_STEP_MS);
    return () => window.clearTimeout(timer);
  }, [blockRevealSignal, playSound, reducedMotion]);

  if (!joinCode) {
    if (presentQuery.isError) {
      return (
        <div className="relative isolate grid min-h-dvh place-items-center overflow-hidden bg-[#15102B] px-6 py-12 text-white">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-[#7C5CBF] opacity-30 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-28 -left-24 h-64 w-64 rounded-full bg-[#FFD23F] opacity-10 blur-3xl"
          />
          <div
            role="alert"
            className="relative z-10 w-full max-w-md rounded-lg2 border-2 border-[#FF5C8A] bg-[#FF5C8A]/15 p-6 text-center text-sm font-semibold text-white shadow-card"
          >
            <p>
              {presentQuery.error instanceof ApiError
                ? presentQuery.error.message
                : 'Could not load this Present screen.'}
            </p>
            <Link
              to="/dashboard"
              className="mt-4 inline-flex min-h-10 items-center justify-center rounded-pill bg-[#FFD23F] px-4 text-sm font-bold text-[#15102B] transition-colors duration-150 hover:bg-[#FFE07A] motion-reduce:transition-none"
            >
              Back to dashboard
            </Link>
          </div>
        </div>
      );
    }
    return (
      <div className="grid min-h-dvh place-items-center bg-[#15102B] px-6 text-white">
        <p role="status" className="text-sm font-semibold text-white/75">
          Loading Present screen…
        </p>
      </div>
    );
  }

  const lobby = status === 'lobby';
  const showHeaderJoin = !lobby;

  return (
    <div
      data-testid="present-screen"
      className={`flex min-h-dvh flex-col bg-[#15102B] text-white ${
        currentBlock?.type === 'content' ? 'h-dvh overflow-hidden' : ''
      }`}
    >
      <header className="relative z-20 flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 py-3 sm:px-8">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-white/70">
            Present screen
          </p>
          {status ? <SessionStatusBadge status={status} /> : null}
          <Link
            to={`/sessions/${encodeURIComponent(sessionId)}/control`}
            className="rounded-pill px-3 py-2 text-sm font-semibold text-white/70 transition-colors duration-150 hover:bg-white/10 hover:text-white motion-reduce:transition-none"
          >
            Back to control room
          </Link>
          <button
            type="button"
            data-testid="present-sound-toggle"
            onClick={toggleSound}
            className="rounded-pill border border-white/20 bg-white/[0.06] px-3 py-2 text-sm font-semibold text-white transition-colors duration-150 hover:bg-white/10 motion-reduce:transition-none"
          >
            {soundOn ? 'Mute' : 'Sound on'}
          </button>
        </div>

        {showHeaderJoin ? (
          <aside
            aria-label="Join this session"
            data-testid="present-header-join"
            className="flex items-center gap-3 rounded-card border border-[#D7A8FF]/40 bg-white/[0.06] px-4 py-2 text-white shadow-card"
          >
            <div className="text-right">
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#D7A8FF]">
                Join in
              </p>
              <p
                data-testid="present-join-code"
                className="font-display text-2xl font-extrabold tracking-[0.14em] text-[#FFD23F] sm:text-3xl"
              >
                {joinCode}
              </p>
              {joinUrl ? (
                <p className="max-w-[16rem] truncate text-xs font-semibold text-white/65 sm:max-w-xs">
                  {joinUrl}
                </p>
              ) : null}
            </div>
            {joinUrl ? (
              <div
                role="img"
                aria-label={`QR code for ${joinUrl}`}
                data-testid="present-qr"
                className="shrink-0 rounded-lg border border-white/20 bg-white p-1.5"
              >
                <QRCodeSVG
                  value={joinUrl}
                  size={64}
                  level="M"
                  bgColor="#ffffff"
                  fgColor="#15102B"
                />
              </div>
            ) : null}
          </aside>
        ) : null}
      </header>

      {state && lobby ? (
        <main className="relative isolate flex flex-1 items-center justify-center overflow-hidden px-5 py-8 sm:px-10">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-28 -top-28 h-80 w-80 rounded-full bg-[#7C5CBF] opacity-30 blur-3xl sm:h-[28rem] sm:w-[28rem]"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-32 -left-24 h-72 w-72 rounded-full bg-[#FFD23F] opacity-10 blur-3xl sm:h-96 sm:w-96"
          />
          <section
            aria-label="Join this session"
            data-testid="present-lobby"
            className="block-enter relative z-10 mx-auto flex w-full max-w-6xl flex-col items-center gap-8"
          >
            <div className="max-w-4xl text-center">
              <p className="text-base font-extrabold uppercase tracking-[0.2em] text-[#D7A8FF]">
                Lobby
              </p>
              <h1 className="mt-3 text-balance font-display text-4xl font-extrabold text-white sm:text-6xl">
                {state.experience_title}
              </h1>
              <p className="mt-4 text-xl text-white/75 sm:text-2xl">
                Waiting for the host to begin. Join now with the code or QR below.
              </p>
              <p
                aria-live="polite"
                className="mt-4 font-display text-2xl font-extrabold text-[#8CF26B] sm:text-3xl"
              >
                <span
                  key={bounceToken}
                  data-testid="present-player-count"
                  className={
                    bounceToken > 0 && !reducedMotion
                      ? 'lobby-count-bounce inline-block'
                      : 'inline-block'
                  }
                >
                  {participantCount} players in
                </span>
              </p>
            </div>

            <div
              data-testid="present-join-card"
              className="grid w-full max-w-4xl items-center gap-8 rounded-lg2 border-2 border-[#D7A8FF]/60 bg-white/[0.06] p-6 shadow-[0_24px_80px_rgba(0,0,0,0.45)] sm:p-8 lg:grid-cols-[1.15fr_0.85fr]"
            >
              <div className="text-center lg:text-left">
                <p className="text-sm font-extrabold uppercase tracking-[0.2em] text-[#D7A8FF]">
                  Join the session
                </p>
                <p
                  data-testid="present-join-code"
                  className="mt-2 break-all font-display text-6xl font-extrabold tracking-[0.12em] text-[#FFD23F] sm:text-7xl lg:text-8xl"
                >
                  {joinCode}
                </p>
                {joinUrl ? (
                  <p className="mt-4 break-all text-base font-semibold text-white/70 sm:text-lg">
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
                    className="inline-flex rounded-card border-2 border-[#D7A8FF]/50 bg-white p-4 shadow-soft"
                  >
                    <QRCodeSVG
                      value={joinUrl}
                      size={230}
                      level="M"
                      bgColor="#ffffff"
                      fgColor="#15102B"
                    />
                  </div>
                ) : null}
                <p className="text-center text-base text-white/70">
                  Scan with a phone camera, or open the join link.
                </p>
              </div>
            </div>
          </section>
        </main>
      ) : (
        <main
          aria-label="Current session content"
          className={`relative flex flex-1 flex-col ${
            currentBlock?.type === 'content' ? 'min-h-0' : ''
          }`}
        >
          {!state ? (
            <section
              data-testid="present-connecting"
              className="block-enter relative isolate flex flex-1 flex-col items-center justify-center overflow-hidden px-6 py-12 text-center"
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -right-28 -top-28 h-80 w-80 rounded-full bg-[#7C5CBF] opacity-30 blur-3xl sm:h-96 sm:w-96"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -bottom-32 -left-24 h-72 w-72 rounded-full bg-[#FFD23F] opacity-10 blur-3xl sm:h-80 sm:w-80"
              />
              <div className="relative z-10 flex flex-col items-center">
                <p
                  role="status"
                  className="font-display text-3xl font-extrabold text-white sm:text-5xl"
                >
                  Connecting to the live session…
                </p>
                <p className="mt-3 max-w-xl text-lg text-white/75 sm:text-xl">
                  The join code is ready. Session content will appear as soon as the live connection
                  opens.
                </p>
              </div>
            </section>
          ) : null}

          {state && status === 'ended' ? (
            <section
              role="status"
              data-testid="present-ended"
              className="block-enter relative isolate flex flex-1 flex-col items-center justify-center overflow-hidden px-6 py-12 text-center"
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -right-28 -top-28 h-80 w-80 rounded-full bg-[#7C5CBF] opacity-30 blur-3xl sm:h-[28rem] sm:w-[28rem]"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -bottom-32 -left-24 h-72 w-72 rounded-full bg-[#FFD23F] opacity-10 blur-3xl sm:h-96 sm:w-96"
              />
              <div className="relative z-10 flex flex-col items-center">
                <p className="text-base font-extrabold uppercase tracking-[0.2em] text-[#D7A8FF]">
                  Session ended
                </p>
                <p className="mt-3 text-balance font-display text-4xl font-extrabold text-white sm:text-6xl">
                  This session has ended.
                </p>
              </div>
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
                onCountdownBeep={playCountdownBeep}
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
            <section
              data-testid="present-nothing-yet"
              className="block-enter relative isolate flex flex-1 flex-col items-center justify-center overflow-hidden px-6 py-12 text-center"
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -right-28 -top-28 h-80 w-80 rounded-full bg-[#7C5CBF] opacity-30 blur-3xl sm:h-96 sm:w-96"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -bottom-32 -left-24 h-72 w-72 rounded-full bg-[#FFD23F] opacity-10 blur-3xl sm:h-80 sm:w-80"
              />
              <div className="relative z-10 flex flex-col items-center">
                <p className="font-display text-3xl font-extrabold text-white sm:text-5xl">
                  Nothing on screen yet
                </p>
                <p className="mt-3 max-w-xl text-lg text-white/75 sm:text-xl">
                  The host will show the next block shortly.
                </p>
              </div>
            </section>
          ) : null}
        </main>
      )}
    </div>
  );
}
