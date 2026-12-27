import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import { ParticipantBattle } from '../../components/ParticipantBattle';
import { PollVoteForm } from '../../components/PollVoteForm';
import { PublicBlockCard } from '../../components/PublicBlockCard';
import { SessionStatusBadge } from '../../components/SessionStatusBadge';
import {
  ApiError,
  type BattleSideResponse,
  type OwnSubmission,
  type ParticipantSessionResponse,
  type PublicSessionState,
  type SubmitResponseInput,
  type SubmitResponseResult,
} from '../../lib/api';
import { blockStageClass } from '../../lib/blockUi';
import { participantMeKey, useParticipantMe, useSubmitResponse } from '../../lib/sessions';
import { usePollRevealSignal } from '../../lib/usePollRevealSignal';
import { useRevisionedSocket, type SnapshotDelivery } from '../../lib/ws';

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
      className="vote-counted-pop mt-5 flex items-start gap-3 rounded-card border-2 border-green bg-surface px-4 py-4 text-left shadow-soft sm:px-5"
    >
      <span
        aria-hidden="true"
        className="grid h-10 w-10 shrink-0 place-items-center rounded-pill bg-green text-lg font-bold text-white"
      >
        ✓
      </span>
      <div className="min-w-0">
        <p className="font-display text-xl font-extrabold text-green-ink">Vote counted</p>
        <p className="mt-0.5 break-words text-base text-green-ink">
          {answer ? (
            <>
              You voted for <span className="font-bold">{answer}</span>.
            </>
          ) : (
            'Your vote is recorded.'
          )}
        </p>
        <p className="mt-0.5 text-sm text-green-ink">Your answer can&apos;t be changed.</p>
      </div>
    </div>
  );
}

export function Participant() {
  const queryClient = useQueryClient();
  const participantQuery = useParticipantMe();
  const submitResponse = useSubmitResponse();
  const sessionId = participantQuery.data?.state.session_id ?? '';
  const [live, setLive] = useState<LivePublicState | null>(null);
  const [localVote, setLocalVote] = useState<LocalVote | null>(null);
  const queryState = participantQuery.data?.state ?? null;
  const liveSnapshot = live && live.sessionId === sessionId ? live.snapshot : null;
  const currentState =
    queryState === null
      ? null
      : liveSnapshot && liveSnapshot.revision >= queryState.revision
        ? liveSnapshot
        : queryState;
  const { signal: revealSignal, observeSnapshot } = usePollRevealSignal(sessionId, currentState);

  const handleSnapshot = useCallback(
    (snapshot: PublicSessionState, delivery: SnapshotDelivery) => {
      setLive((previous) => {
        const previousSnapshot =
          previous && previous.sessionId === sessionId ? previous.snapshot : null;
        if (previousSnapshot && snapshot.revision < previousSnapshot.revision) {
          return previous;
        }
        return { sessionId, snapshot };
      });
      observeSnapshot(snapshot, delivery);
    },
    [observeSnapshot, sessionId],
  );

  const socketStatus = useRevisionedSocket<PublicSessionState>({
    path: sessionId ? `/ws/v1/public/${encodeURIComponent(sessionId)}` : null,
    onSnapshot: handleSnapshot,
    enabled: Boolean(sessionId),
  });

  const handleBattleSideChosen = useCallback(
    (result: BattleSideResponse) => {
      queryClient.setQueryData<ParticipantSessionResponse>(participantMeKey, (previous) => {
        if (!previous) {
          return result;
        }
        if (result.state.revision < previous.state.revision) {
          return previous;
        }
        return result;
      });
      setLive((previous) => {
        if (
          previous &&
          previous.sessionId === sessionId &&
          previous.snapshot.revision > result.state.revision
        ) {
          return previous;
        }
        return { sessionId, snapshot: result.state };
      });
    },
    [queryClient, sessionId],
  );

  if (participantQuery.isPending) {
    return (
      <div className="grid min-h-dvh place-items-center bg-cream px-5 text-ink">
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
      <div className="min-h-dvh bg-cream text-ink">
        <main className="mx-auto grid min-h-dvh w-full max-w-md place-items-center px-5 py-12">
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
  const state = currentState ?? restState;
  const currentBlock = state.current_block;
  const blockRevealSignal =
    revealSignal &&
    currentBlock &&
    currentBlock.state === 'revealed' &&
    revealSignal.sessionId === state.session_id &&
    revealSignal.blockId === currentBlock.id
      ? revealSignal.token
      : null;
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
        className="mt-5 rounded-card border-2 border-sunflower bg-sunflower-soft px-4 py-4 text-base font-semibold text-sunflower-ink"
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

  const onDarkStage = state.status !== 'ended' && state.status !== 'lobby' && currentBlock !== null;
  const backgroundClass =
    state.status === 'ended'
      ? 'bg-neutral-soft text-ink'
      : state.status === 'lobby'
        ? 'bg-sky-soft text-ink'
        : currentBlock
          ? blockStageClass[currentBlock.type]
          : state.status === 'paused'
            ? 'bg-sunflower-soft text-ink'
            : 'bg-cream text-ink';

  return (
    <div className={`flex min-h-dvh flex-col ${backgroundClass}`}>
      <header className="relative z-20 flex shrink-0 items-center justify-between gap-3 px-4 py-3 sm:px-8">
        <div className="min-w-0">
          <p
            className={`text-[11px] font-bold uppercase tracking-[0.16em] ${
              onDarkStage ? 'text-white/70' : 'text-ink-muted'
            }`}
          >
            Participant
          </p>
          <p className="truncate font-display text-base font-bold sm:text-lg">
            {participant.display_name}
          </p>
          <p
            className={`truncate text-xs font-semibold ${
              onDarkStage ? 'text-white/70' : 'text-ink-muted'
            }`}
          >
            {state.experience_title}
          </p>
        </div>
        <SessionStatusBadge status={state.status} />
      </header>

      <main className="relative flex flex-1 flex-col">
        {socketStatus === 'reconnecting' ? (
          <div
            role="status"
            className="relative z-20 mx-auto mt-3 rounded-pill border border-sunflower bg-sunflower-soft px-4 py-2 text-sm font-semibold text-sunflower-ink shadow-soft"
          >
            Reconnecting live updates…
          </div>
        ) : null}

        {state.status === 'ended' ? (
          <section
            role="status"
            className="block-enter flex flex-1 flex-col items-center justify-center px-6 py-12 text-center"
          >
            <p className="text-balance font-display text-4xl font-extrabold text-neutral-ink sm:text-5xl">
              This session has ended.
            </p>
            <p className="mt-3 text-lg text-neutral-ink">
              Thanks for taking part, {participant.display_name}.
            </p>
          </section>
        ) : (
          <>
            {state.status === 'paused' ? (
              <div
                role="status"
                className="relative z-20 mx-auto mt-3 w-[calc(100%-2rem)] max-w-lg rounded-card border border-sunflower bg-sunflower-soft px-4 py-3 text-center shadow-soft"
              >
                <p className="font-display text-lg font-bold text-sunflower-ink">Session paused</p>
                <p className="mt-1 text-sm text-sunflower-ink">
                  Hang tight — this screen will update when the host resumes.
                </p>
              </div>
            ) : null}

            {state.status === 'lobby' ? (
              <section
                data-testid="participant-lobby"
                className="block-enter flex flex-1 flex-col items-center justify-center px-6 py-10 text-center"
              >
                <p className="text-base font-extrabold uppercase tracking-[0.2em] text-sky-ink">
                  You&apos;re in!
                </p>
                <h1 className="mt-4 max-w-2xl text-balance font-display text-4xl font-extrabold leading-tight sm:text-6xl">
                  Waiting for the host to start
                </h1>
                <p className="mt-5 max-w-lg text-lg leading-relaxed text-ink-muted sm:text-xl">
                  Joined as <span className="font-bold text-ink">{participant.display_name}</span>.
                  Keep this page open — it follows the host automatically.
                </p>
              </section>
            ) : null}

            {currentBlock ? (
              currentBlock.type === 'emoji_battle' ? (
                <ParticipantBattle
                  key={currentBlock.id}
                  block={currentBlock}
                  sessionStatus={state.status}
                  onSideChosen={handleBattleSideChosen}
                  onStateError={() => void participantQuery.refetch()}
                />
              ) : (
                <PublicBlockCard
                  key={currentBlock.id}
                  block={currentBlock}
                  state={state}
                  variant="phone"
                  revealSignal={blockRevealSignal}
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
              )
            ) : state.status === 'live' ? (
              <section className="block-enter flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
                <p className="font-display text-3xl font-extrabold sm:text-4xl">
                  Nothing to show yet
                </p>
                <p className="mt-3 max-w-md text-lg text-ink-muted">
                  This screen will follow along when the host shares the next block.
                </p>
              </section>
            ) : null}
          </>
        )}
      </main>
    </div>
  );
}
