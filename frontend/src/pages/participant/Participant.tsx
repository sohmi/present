import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';

import { PollVoteForm } from '../../components/PollVoteForm';
import { PublicBlockCard } from '../../components/PublicBlockCard';
import { SessionStatusBadge } from '../../components/SessionStatusBadge';
import {
  ApiError,
  type OwnSubmission,
  type PublicSessionState,
  type SubmitResponseInput,
  type SubmitResponseResult,
} from '../../lib/api';
import { useParticipantMe, useSubmitResponse } from '../../lib/sessions';
import { useRevisionedSocket } from '../../lib/ws';

interface LivePublicState {
  sessionId: string;
  snapshot: PublicSessionState;
}

interface LocalVote {
  sessionId: string;
  blockId: string;
  answer: string | null;
}

function VoteCounted({ answer }: { answer: string | null }) {
  return (
    <div
      role="status"
      data-testid="vote-counted"
      className="vote-counted-pop mt-4 flex items-start gap-3 rounded-card border border-green bg-green-soft px-4 py-4"
    >
      <span
        aria-hidden="true"
        className="grid h-8 w-8 shrink-0 place-items-center rounded-pill bg-green text-base font-bold text-white"
      >
        ✓
      </span>
      <div className="min-w-0">
        <p className="font-display text-lg font-bold text-green-ink">Vote counted</p>
        <p className="mt-0.5 break-words text-sm text-green-ink">
          {answer ? (
            <>
              You voted for <span className="font-bold">{answer}</span>.
            </>
          ) : (
            'Your vote is recorded.'
          )}
        </p>
        <p className="mt-0.5 text-xs text-green-ink">Your answer can&apos;t be changed.</p>
      </div>
    </div>
  );
}

export function Participant() {
  const participantQuery = useParticipantMe();
  const submitResponse = useSubmitResponse();
  const sessionId = participantQuery.data?.state.session_id ?? '';
  const [live, setLive] = useState<LivePublicState | null>(null);
  const [localVote, setLocalVote] = useState<LocalVote | null>(null);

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

  const socketStatus = useRevisionedSocket<PublicSessionState>({
    path: sessionId ? `/ws/v1/public/${encodeURIComponent(sessionId)}` : null,
    onSnapshot: handleSnapshot,
    enabled: Boolean(sessionId),
  });

  if (participantQuery.isPending) {
    return (
      <div className="grid min-h-screen place-items-center bg-cream px-5 text-ink">
        <p role="status" className="text-sm font-semibold text-ink-muted">
          Loading your session…
        </p>
      </div>
    );
  }

  if (participantQuery.isError) {
    const unauthorized =
      participantQuery.error instanceof ApiError && participantQuery.error.status === 401;
    return (
      <div className="min-h-screen bg-cream text-ink">
        <main className="mx-auto grid min-h-screen w-full max-w-md place-items-center px-5 py-12">
          <div className="w-full rounded-lg border border-line bg-surface p-6 text-center shadow-card sm:p-8">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-strong">
              Participant
            </p>
            <h1 className="mt-2 font-display text-2xl font-extrabold">
              {unauthorized ? "You haven't joined a session yet" : 'We could not load your session'}
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-ink-muted">
              {unauthorized
                ? 'Open the join link from the Present screen or enter the session code to join.'
                : 'Check your connection and try again.'}
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              {unauthorized ? (
                <Link
                  to="/join"
                  className="inline-flex min-h-12 items-center justify-center rounded-pill bg-primary px-6 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft"
                >
                  Join a session
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => void participantQuery.refetch()}
                  className="inline-flex min-h-12 items-center justify-center rounded-pill bg-primary px-6 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft"
                >
                  Try again
                </button>
              )}
            </div>
          </div>
        </main>
      </div>
    );
  }

  const participant = participantQuery.data.participant;
  const restState = participantQuery.data.state;
  const liveSnapshot = live && live.sessionId === restState.session_id ? live.snapshot : null;
  const state =
    liveSnapshot && liveSnapshot.revision >= restState.revision ? liveSnapshot : restState;
  const currentBlock = state.current_block;
  const ownSubmission: OwnSubmission | null =
    currentBlock && state.own_submission?.block_id === currentBlock.id
      ? state.own_submission
      : null;
  const localForBlock =
    currentBlock &&
    localVote &&
    localVote.sessionId === state.session_id &&
    localVote.blockId === currentBlock.id
      ? localVote
      : null;
  const hasVoted = Boolean(ownSubmission || localForBlock);
  const countedAnswer = ownSubmission ? ownSubmission.answer : (localForBlock?.answer ?? null);
  const pollOptions =
    currentBlock?.type === 'poll' && Array.isArray(currentBlock.config.options)
      ? currentBlock.config.options
      : [];
  const canVote = Boolean(
    currentBlock &&
    currentBlock.type === 'poll' &&
    currentBlock.state === 'open' &&
    state.status === 'live' &&
    !hasVoted,
  );
  const voteStatus =
    currentBlock?.type === 'poll' && currentBlock.state !== 'pending' && hasVoted ? (
      <VoteCounted answer={countedAnswer} />
    ) : currentBlock?.type === 'poll' &&
      currentBlock.state === 'open' &&
      state.status === 'paused' ? (
      <div
        role="status"
        data-testid="vote-paused"
        className="mt-4 rounded-card border border-sunflower bg-sunflower-soft px-4 py-3 text-sm font-semibold text-sunflower-ink"
      >
        Voting is paused. You can vote when the host resumes.
      </div>
    ) : null;

  const submitVote = (input: SubmitResponseInput) => submitResponse.mutateAsync(input);
  const handleVoteAccepted = (result: SubmitResponseResult) => {
    setLocalVote({ sessionId, blockId: result.block_id, answer: result.answer });
  };
  const handleAlreadySubmitted = (existingAnswer: string | null) => {
    if (currentBlock) {
      setLocalVote({ sessionId, blockId: currentBlock.id, answer: existingAnswer });
    }
    void participantQuery.refetch();
  };

  return (
    <div className="min-h-screen bg-cream text-ink">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-strong">
              Participant
            </p>
            <p className="truncate font-display text-lg font-bold">{participant.display_name}</p>
          </div>
          <SessionStatusBadge status={state.status} />
        </div>
      </header>

      <main className="mx-auto w-full max-w-xl px-4 pb-16 pt-5 sm:px-6">
        <p className="text-sm font-semibold text-ink-muted">{state.experience_title}</p>

        {socketStatus === 'reconnecting' ? (
          <div
            role="status"
            className="mt-4 rounded-card border border-sunflower bg-sunflower-soft px-4 py-3 text-sm font-semibold text-sunflower-ink"
          >
            Reconnecting live updates…
          </div>
        ) : null}

        <div className="mt-4 space-y-4">
          {state.status === 'ended' ? (
            <div
              role="status"
              className="rounded-card border border-line bg-neutral-soft px-4 py-5 text-center"
            >
              <p className="font-display text-2xl font-extrabold text-neutral-ink">
                This session has ended.
              </p>
              <p className="mt-1.5 text-sm text-neutral-ink">
                Thanks for taking part, {participant.display_name}.
              </p>
            </div>
          ) : null}

          {state.status === 'paused' ? (
            <div
              role="status"
              className="rounded-card border border-sunflower bg-sunflower-soft px-4 py-4 text-center"
            >
              <p className="font-display text-xl font-bold text-sunflower-ink">Session paused</p>
              <p className="mt-1 text-sm text-sunflower-ink">
                Hang tight — this screen will update when the host resumes.
              </p>
            </div>
          ) : null}

          {state.status === 'lobby' ? (
            <section
              data-testid="participant-lobby"
              className="rounded-card border border-t-4 border-line border-t-sky bg-surface p-6 text-center shadow-soft"
            >
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-sky-ink">
                You&apos;re in!
              </p>
              <h1 className="mt-2 font-display text-3xl font-extrabold">
                Waiting for the host to start
              </h1>
              <p className="mt-3 text-base leading-relaxed text-ink-muted">
                Joined as <span className="font-bold text-ink">{participant.display_name}</span>.
                Keep this page open — it follows the host automatically.
              </p>
            </section>
          ) : null}

          {currentBlock ? (
            <PublicBlockCard
              block={currentBlock}
              state={state}
              variant="phone"
              voteStatus={voteStatus}
              voteForm={
                canVote ? (
                  <PollVoteForm
                    key={currentBlock.id}
                    blockId={currentBlock.id}
                    options={pollOptions}
                    submit={submitVote}
                    onAccepted={handleVoteAccepted}
                    onAlreadySubmitted={handleAlreadySubmitted}
                    onStateError={() => void participantQuery.refetch()}
                  />
                ) : undefined
              }
            />
          ) : state.status === 'live' ? (
            <div className="rounded-card border border-dashed border-line bg-surface p-6 text-center shadow-soft">
              <p className="font-display text-xl font-bold">Nothing to show yet</p>
              <p className="mt-1.5 text-sm text-ink-muted">
                This screen will follow along when the host shares the next block.
              </p>
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
