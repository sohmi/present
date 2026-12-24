import { useCallback, useEffect, useReducer, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';

import { BlockRenderer } from '../../components/BlockRenderer';
import { Brand } from '../../components/Brand';
import { PollBars } from '../../components/PollBars';
import { SessionStatusBadge } from '../../components/SessionStatusBadge';
import {
  ApiError,
  type HostBlock,
  type HostParticipant,
  type HostSessionState,
  type PollStat,
  type SessionAction,
} from '../../lib/api';
import { useControlSession, useSession } from '../../lib/sessions';
import { BLOCK_STATE_LABEL, controlErrorMessage, formatSessionTime } from '../../lib/sessionUi';
import { useRevisionedSocket, type SocketStatus } from '../../lib/ws';

const primaryButtonClass =
  'inline-flex min-h-12 items-center justify-center rounded-pill bg-primary px-6 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-50';
const secondaryButtonClass =
  'inline-flex min-h-12 items-center justify-center rounded-pill border border-line bg-cream px-5 text-sm font-bold text-ink transition-colors duration-150 hover:border-primary disabled:cursor-not-allowed disabled:opacity-50';
const dangerButtonClass =
  'inline-flex min-h-12 items-center justify-center rounded-pill bg-primary-strong px-6 text-sm font-bold text-white transition-colors duration-150 hover:bg-primary disabled:cursor-not-allowed disabled:opacity-50';

interface Presence {
  connectedCount: number;
  connectedIds: ReadonlySet<string>;
}

interface HostViewState {
  sessionId: string | null;
  snapshot: HostSessionState | null;
  highestRevision: number;
  presence: Presence | null;
}

type HostViewAction =
  | { type: 'rest'; sessionId: string; snapshot: HostSessionState }
  | { type: 'ws'; sessionId: string; snapshot: HostSessionState };

const initialHostView: HostViewState = {
  sessionId: null,
  snapshot: null,
  highestRevision: -1,
  presence: null,
};

function presenceFromSnapshot(snapshot: HostSessionState): Presence {
  return {
    connectedCount: snapshot.connected_count,
    connectedIds: new Set(
      snapshot.participants.filter((participant) => participant.connected).map((p) => p.id),
    ),
  };
}

/**
 * Revision guard shared by REST and WS snapshots. Presence fields are taken
 * only from WS messages (host client requirement, PLAN.md §7); REST responses
 * never replace the presence derived from WS.
 */
function hostViewReducer(state: HostViewState, action: HostViewAction): HostViewState {
  const isNewSession = state.sessionId !== action.sessionId;
  if (!isNewSession && action.snapshot.revision < state.highestRevision) {
    return state;
  }
  let presence: Presence | null;
  if (action.type === 'ws') {
    presence = presenceFromSnapshot(action.snapshot);
  } else {
    presence = isNewSession ? null : state.presence;
  }
  return {
    sessionId: action.sessionId,
    snapshot: action.snapshot,
    highestRevision: action.snapshot.revision,
    presence,
  };
}

function socketStatusLabel(status: SocketStatus): string {
  switch (status) {
    case 'open':
      return 'Live connection active';
    case 'connecting':
      return 'Connecting live updates…';
    case 'reconnecting':
      return 'Reconnecting live updates…';
    default:
      return 'Live updates offline';
  }
}

function socketDotClass(status: SocketStatus): string {
  switch (status) {
    case 'open':
      return 'bg-green';
    case 'connecting':
    case 'reconnecting':
      return 'bg-sunflower';
    default:
      return 'bg-neutral-ink';
  }
}

function LiveTally({ block, stat }: { block: HostBlock; stat: PollStat | undefined }) {
  if (block.type !== 'poll') {
    return null;
  }
  const counts = stat?.tally.counts ?? {};
  const total = stat?.tally.total ?? 0;
  const submissions = stat?.submission_count ?? total;

  return (
    <section
      aria-label="Live tally"
      data-testid="live-tally"
      className="rounded-card border border-line bg-surface p-5 shadow-soft"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-lg font-bold">Live tally</h3>
        <span className="rounded-pill bg-green-soft px-3 py-1 text-xs font-bold text-green-ink">
          Host only
        </span>
      </div>
      <p data-testid="live-tally-count" className="mt-1 text-sm font-semibold text-ink-muted">
        {submissions} {submissions === 1 ? 'vote' : 'votes'} in
      </p>
      <div className="mt-4">
        <PollBars
          options={block.config.options}
          counts={counts}
          total={total}
          ariaLabel="Live poll tally"
        />
      </div>
    </section>
  );
}

function ParticipantRow({
  participant,
  connected,
}: {
  participant: HostParticipant;
  connected: boolean | null;
}) {
  const joined = formatSessionTime(participant.joined_at);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-line bg-cream px-4 py-3">
      <div className="min-w-0">
        <p className="break-words font-semibold">{participant.display_name}</p>
        {joined ? <p className="text-xs text-ink-muted">Joined {joined}</p> : null}
      </div>
      {connected === null ? (
        <span className="rounded-pill bg-neutral-soft px-3 py-1 text-xs font-bold text-neutral-ink">
          Presence pending
        </span>
      ) : connected ? (
        <span className="inline-flex items-center gap-1.5 rounded-pill bg-green-soft px-3 py-1 text-xs font-bold text-green-ink">
          <span aria-hidden="true" className="h-2 w-2 rounded-pill bg-green" />
          Connected
        </span>
      ) : (
        <span className="rounded-pill bg-neutral-soft px-3 py-1 text-xs font-bold text-neutral-ink">
          Offline
        </span>
      )}
    </li>
  );
}

function LoadingShell() {
  return (
    <div className="min-h-screen bg-cream text-ink">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-shell items-center justify-between gap-3 px-5 py-4 sm:px-8">
          <Brand />
          <Link to="/dashboard" className={secondaryButtonClass}>
            Back to dashboard
          </Link>
        </div>
      </header>
      <main className="mx-auto w-full max-w-shell px-5 py-10 sm:px-8">
        <p role="status" className="text-ink-muted">
          Loading control room…
        </p>
      </main>
    </div>
  );
}

export function ControlRoom() {
  const { id } = useParams<{ id: string }>();
  const sessionId = id ?? '';
  const sessionQuery = useSession(id);
  const controlMutation = useControlSession(id);
  const [view, dispatch] = useReducer(hostViewReducer, initialHostView);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmingEnd, setConfirmingEnd] = useState(false);

  useEffect(() => {
    if (sessionQuery.data) {
      dispatch({ type: 'rest', sessionId, snapshot: sessionQuery.data });
    }
  }, [sessionQuery.data, sessionId]);

  const handleSocketSnapshot = useCallback(
    (snapshot: HostSessionState) => {
      dispatch({ type: 'ws', sessionId, snapshot });
    },
    [sessionId],
  );

  const socketStatus = useRevisionedSocket<HostSessionState>({
    path: sessionId ? `/ws/v1/host/${encodeURIComponent(sessionId)}` : null,
    onSnapshot: handleSocketSnapshot,
    enabled: Boolean(sessionId),
  });

  if (!sessionId) {
    return <LoadingShell />;
  }

  const snapshot =
    (view.sessionId === sessionId ? view.snapshot : null) ?? sessionQuery.data ?? null;
  const presence = view.sessionId === sessionId ? view.presence : null;

  if (!snapshot) {
    if (sessionQuery.isError) {
      return (
        <div className="min-h-screen bg-cream text-ink">
          <header className="border-b border-line bg-surface">
            <div className="mx-auto flex w-full max-w-shell items-center justify-between gap-3 px-5 py-4 sm:px-8">
              <Brand />
              <Link to="/dashboard" className={secondaryButtonClass}>
                Back to dashboard
              </Link>
            </div>
          </header>
          <main className="mx-auto w-full max-w-shell px-5 py-10 sm:px-8">
            <div
              role="alert"
              className="rounded-card border border-primary bg-primary-soft px-4 py-3 text-sm font-semibold text-primary-strong"
            >
              <p>
                {sessionQuery.error instanceof ApiError
                  ? sessionQuery.error.message
                  : 'Could not load this session.'}
              </p>
              <button
                type="button"
                onClick={() => void sessionQuery.refetch()}
                className="mt-3 inline-flex min-h-10 items-center justify-center rounded-pill border border-line bg-surface px-4 text-sm font-bold text-ink hover:border-primary"
              >
                Try again
              </button>
            </div>
          </main>
        </div>
      );
    }
    return <LoadingShell />;
  }

  const blocks = [...snapshot.blocks].sort((a, b) => a.position - b.position);
  const currentBlock = snapshot.current_block_id
    ? (blocks.find((block) => block.id === snapshot.current_block_id) ?? null)
    : null;
  const currentIndex = currentBlock
    ? blocks.findIndex((block) => block.id === currentBlock.id)
    : -1;
  const status = snapshot.status;
  const isPending = controlMutation.isPending;

  const canNext =
    status === 'lobby'
      ? blocks.length > 0
      : status === 'live' && currentIndex >= 0 && currentIndex < blocks.length - 1;
  const canPrevious = status === 'live' && currentIndex > 0;
  const canEnd = status !== 'ended';

  const runAction = async (action: SessionAction) => {
    setActionError(null);
    setConfirmingEnd(false);
    try {
      await controlMutation.mutateAsync(action);
    } catch (error) {
      setActionError(controlErrorMessage(error));
      void sessionQuery.refetch();
    }
  };

  const contextualActions: ReactNode[] = [];
  if (status === 'lobby') {
    contextualActions.push(
      <button
        key="start"
        type="button"
        onClick={() => void runAction('next')}
        disabled={isPending || !canNext}
        className={primaryButtonClass}
      >
        Start session
      </button>,
    );
  }
  if (status === 'live' && currentBlock?.type === 'poll') {
    if (currentBlock.state === 'pending') {
      contextualActions.push(
        <button
          key="open"
          type="button"
          onClick={() => void runAction('open')}
          disabled={isPending}
          className={primaryButtonClass}
        >
          Open poll
        </button>,
      );
    }
    if (currentBlock.state === 'open') {
      contextualActions.push(
        <button
          key="close"
          type="button"
          onClick={() => void runAction('close')}
          disabled={isPending}
          className={secondaryButtonClass}
        >
          Close poll
        </button>,
        <button
          key="reveal"
          type="button"
          onClick={() => void runAction('reveal')}
          disabled={isPending}
          className={primaryButtonClass}
        >
          Reveal results
        </button>,
      );
    }
    if (currentBlock.state === 'closed') {
      contextualActions.push(
        <button
          key="reopen"
          type="button"
          onClick={() => void runAction('open')}
          disabled={isPending}
          className={secondaryButtonClass}
        >
          Reopen poll
        </button>,
        <button
          key="reveal"
          type="button"
          onClick={() => void runAction('reveal')}
          disabled={isPending}
          className={primaryButtonClass}
        >
          Reveal results
        </button>,
      );
    }
  }
  if (status === 'paused') {
    contextualActions.push(
      <button
        key="resume"
        type="button"
        onClick={() => void runAction('resume')}
        disabled={isPending}
        className={primaryButtonClass}
      >
        Resume session
      </button>,
    );
  }

  const pollBlocks = blocks.filter((block) => block.type === 'poll');
  const participants = [...snapshot.participants].sort((a, b) =>
    a.joined_at.localeCompare(b.joined_at),
  );

  return (
    <div className="min-h-screen bg-cream text-ink">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-shell flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-8">
          <Brand />
          <nav aria-label="Session navigation" className="flex flex-wrap items-center gap-2">
            <Link to="/dashboard" className={secondaryButtonClass}>
              Back to dashboard
            </Link>
            <Link
              to={`/sessions/${encodeURIComponent(sessionId)}/present`}
              className={primaryButtonClass}
            >
              Open Present screen
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-shell px-5 pb-16 pt-8 sm:px-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-strong">
              Control room
            </p>
            <h1 className="mt-1 font-display text-3xl font-extrabold sm:text-4xl">
              {snapshot.experience_title}
            </h1>
            <p className="mt-2 text-sm font-semibold text-ink-muted">
              Published revision {snapshot.published_revision} · Session revision{' '}
              {snapshot.revision}
            </p>
          </div>
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <SessionStatusBadge status={snapshot.status} />
            <p
              role="status"
              data-testid="socket-status"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-muted"
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-pill ${socketDotClass(socketStatus)}`}
              />
              {socketStatusLabel(socketStatus)}
            </p>
          </div>
        </div>

        {actionError ? (
          <div
            role="alert"
            className="mt-6 rounded-card border border-primary bg-primary-soft px-4 py-3 text-sm font-semibold text-primary-strong"
          >
            {actionError}
          </div>
        ) : null}

        <section
          aria-label="Join details and presence"
          className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          <div className="rounded-card border border-t-4 border-line border-t-sky bg-surface p-5 shadow-soft">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-ink-muted">
              Join code
            </p>
            <p
              data-testid="control-join-code"
              className="mt-2 font-display text-3xl font-extrabold tracking-[0.16em]"
            >
              {snapshot.join_code}
            </p>
            <p className="mt-2 break-all text-xs font-semibold text-ink-muted">
              {snapshot.join_url}
            </p>
          </div>
          <div className="rounded-card border border-t-4 border-line border-t-green bg-surface p-5 shadow-soft">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-ink-muted">
              Participants
            </p>
            <p
              data-testid="participant-count"
              className="mt-2 font-display text-4xl font-extrabold"
            >
              {snapshot.participant_count}
            </p>
            <p className="mt-1 text-xs font-semibold text-ink-muted">Joined this session</p>
          </div>
          <div className="rounded-card border border-t-4 border-line border-t-primary bg-surface p-5 shadow-soft">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-ink-muted">
              Connected now
            </p>
            <p data-testid="connected-count" className="mt-2 font-display text-4xl font-extrabold">
              {presence ? presence.connectedCount : '—'}
            </p>
            <p className="mt-1 text-xs font-semibold text-ink-muted">
              {presence ? 'Live from participant sockets' : 'Waiting for live presence…'}
            </p>
          </div>
          <div className="rounded-card border border-t-4 border-line border-t-sunflower bg-surface p-5 shadow-soft">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-ink-muted">
              Current block
            </p>
            <p className="mt-2 font-display text-xl font-bold">
              {currentBlock
                ? `${currentBlock.position + 1} of ${blocks.length}`
                : status === 'lobby'
                  ? 'Lobby'
                  : 'None'}
            </p>
            <p className="mt-1 text-xs font-semibold text-ink-muted">
              {currentBlock
                ? `${currentBlock.type} · ${BLOCK_STATE_LABEL[currentBlock.state]}`
                : 'Session not started yet'}
            </p>
          </div>
        </section>

        <section
          aria-labelledby="controls-heading"
          className="mt-8 rounded-lg border border-line bg-surface p-5 shadow-soft sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="controls-heading" className="font-display text-xl font-bold">
              Session controls
            </h2>
            {isPending ? (
              <span role="status" className="text-sm font-semibold text-ink-muted">
                Updating…
              </span>
            ) : null}
          </div>

          {status === 'ended' ? (
            <p className="mt-3 text-sm font-semibold text-ink-muted">
              This session has ended. The control room is read-only.
            </p>
          ) : (
            <>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                {contextualActions}
                {status === 'live' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void runAction('previous')}
                      disabled={isPending || !canPrevious}
                      className={secondaryButtonClass}
                    >
                      Previous block
                    </button>
                    <button
                      type="button"
                      onClick={() => void runAction('next')}
                      disabled={isPending || !canNext}
                      className={secondaryButtonClass}
                    >
                      Next block
                    </button>
                    <button
                      type="button"
                      onClick={() => void runAction('pause')}
                      disabled={isPending}
                      className={secondaryButtonClass}
                    >
                      Pause session
                    </button>
                  </>
                ) : null}
              </div>
              {status === 'live' &&
              currentBlock?.type === 'poll' &&
              currentBlock.state === 'revealed' ? (
                <p className="mt-3 text-sm font-semibold text-green-ink">
                  Results are revealed on participant and Present screens while this poll stays
                  current.
                </p>
              ) : null}
              <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-line pt-4">
                {confirmingEnd ? (
                  <>
                    <p className="text-sm font-bold">End this session for everyone?</p>
                    <button
                      type="button"
                      onClick={() => void runAction('end')}
                      disabled={isPending}
                      className={dangerButtonClass}
                    >
                      {isPending ? 'Ending…' : 'Confirm end'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingEnd(false)}
                      disabled={isPending}
                      className={secondaryButtonClass}
                    >
                      Keep running
                    </button>
                  </>
                ) : canEnd ? (
                  <button
                    type="button"
                    onClick={() => setConfirmingEnd(true)}
                    disabled={isPending}
                    className={secondaryButtonClass}
                  >
                    End session
                  </button>
                ) : null}
              </div>
            </>
          )}
        </section>

        <section aria-labelledby="current-block-heading" className="mt-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="current-block-heading" className="font-display text-2xl font-bold">
              Current block
            </h2>
            {currentBlock ? (
              <span className="rounded-pill bg-neutral-soft px-3 py-1 text-xs font-bold text-neutral-ink">
                {currentBlock.type} · {BLOCK_STATE_LABEL[currentBlock.state]}
              </span>
            ) : null}
          </div>

          {!currentBlock ? (
            <div className="mt-4 rounded-card border border-dashed border-line bg-surface p-8 text-center">
              <p className="font-display text-lg font-bold">
                {status === 'lobby' ? 'The session is in the lobby' : 'No current block'}
              </p>
              <p className="mt-1 text-sm text-ink-muted">
                {status === 'lobby'
                  ? 'Share the join code or QR code. Start the session to open the first block.'
                  : 'This session has no current block.'}
              </p>
            </div>
          ) : (
            <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-start">
              <BlockRenderer block={currentBlock} />
              <div className="space-y-5">
                {currentBlock.type === 'poll' ? (
                  <LiveTally block={currentBlock} stat={snapshot.poll_stats[currentBlock.id]} />
                ) : (
                  <div className="rounded-card border border-line bg-surface p-5 shadow-soft">
                    <h3 className="font-display text-lg font-bold">State</h3>
                    <p className="mt-2 text-sm leading-relaxed text-ink-muted">
                      Display blocks open automatically when they become current. Participants and
                      the Present screen follow the block as soon as you advance.
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {pollBlocks.length > 0 ? (
          <section aria-labelledby="tallies-heading" className="mt-10">
            <h2 id="tallies-heading" className="font-display text-2xl font-bold">
              Poll tallies
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Only the host sees tallies before reveal. Past polls keep their counts here.
            </p>
            <ul className="mt-4 grid gap-4 md:grid-cols-2">
              {pollBlocks.map((block) => {
                if (block.type !== 'poll') {
                  return null;
                }
                const stat = snapshot.poll_stats[block.id];
                const total = stat?.tally.total ?? 0;
                return (
                  <li key={block.id}>
                    <article
                      data-testid={`poll-tally-${block.id}`}
                      className="h-full rounded-card border border-line bg-surface p-5 shadow-soft"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <h3 className="min-w-0 break-words font-display text-lg font-bold">
                          {block.config.question}
                        </h3>
                        <span className="rounded-pill bg-neutral-soft px-3 py-1 text-xs font-bold text-neutral-ink">
                          {BLOCK_STATE_LABEL[block.state]}
                        </span>
                      </div>
                      <p className="mt-1 text-sm font-semibold text-ink-muted">
                        {stat?.submission_count ?? 0}{' '}
                        {(stat?.submission_count ?? 0) === 1 ? 'vote' : 'votes'} in
                        {block.id === snapshot.current_block_id ? ' · current' : ''}
                      </p>
                      <div className="mt-4">
                        <PollBars
                          options={block.config.options}
                          counts={stat?.tally.counts ?? {}}
                          total={total}
                          ariaLabel={`Tally for ${block.config.question}`}
                        />
                      </div>
                    </article>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <section aria-labelledby="participants-heading" className="mt-10">
          <h2 id="participants-heading" className="font-display text-2xl font-bold">
            Participants
          </h2>
          {participants.length === 0 ? (
            <div className="mt-4 rounded-card border border-dashed border-line bg-surface p-8 text-center">
              <p className="font-display text-lg font-bold">No one has joined yet</p>
              <p className="mt-1 text-sm text-ink-muted">
                Share the join code {snapshot.join_code} or show the QR code on the Present screen.
              </p>
            </div>
          ) : (
            <ul aria-label="Participant roster" className="mt-4 grid gap-3 sm:grid-cols-2">
              {participants.map((participant) => (
                <ParticipantRow
                  key={participant.id}
                  participant={participant}
                  connected={presence ? presence.connectedIds.has(participant.id) : null}
                />
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
