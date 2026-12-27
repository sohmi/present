import { ApiError, type BlockState, type SessionStatus } from './api';

export const SESSION_STATUS_LABEL: Record<SessionStatus, string> = {
  lobby: 'Lobby',
  live: 'Live',
  paused: 'Paused',
  ended: 'Ended',
};

export const BLOCK_STATE_LABEL: Record<BlockState, string> = {
  pending: 'Pending',
  open: 'Open',
  closed: 'Closed',
  revealed: 'Revealed',
  ready: 'Ready',
  active: 'Active',
  finalized: 'Finalized',
};

export function formatSessionTime(iso: string | null): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function joinErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return 'Could not join the session. Please try again.';
  }
  if (error.code === 'name_taken') {
    return 'That display name is already taken in this session. Try another one.';
  }
  if (error.code === 'session_ended') {
    return 'This session has ended.';
  }
  if (error.code === 'not_found') {
    return 'No session found for that join code. Check the code and try again.';
  }
  if (error.code === 'validation_error') {
    const errors = error.details.errors;
    if (Array.isArray(errors)) {
      for (const issue of errors) {
        if (issue && typeof issue === 'object' && typeof issue.msg === 'string') {
          return issue.msg;
        }
      }
    }
    return 'Check the join code and display name, then try again.';
  }
  return error.message || 'Could not join the session. Please try again.';
}

export function controlErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return 'Could not update the session. Please try again.';
  }
  return error.message || 'Could not update the session. Please try again.';
}

const VOTE_ERROR_MESSAGES: Record<string, string> = {
  idempotency_key_reused: "We couldn't confirm your vote. Please submit again.",
  session_not_live: 'The session has not started yet.',
  session_paused: 'The session is paused. You can vote when the host resumes.',
  session_ended: 'This session has ended.',
  block_not_active: 'The host has moved to another block.',
  block_not_open: "This poll isn't open yet. Wait for the host to open it.",
  block_closed: 'Voting is closed for this poll.',
  already_revealed: 'These results have already been revealed.',
  invalid_answer: 'That option is not available anymore. Pick another option.',
  validation_error: 'Could not submit your vote. Please try again.',
  unauthenticated: 'Join the session again to vote.',
};

/** Whether a failed vote may be retried with the same idempotency key. */
export function isVoteRetryable(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status >= 500;
  }
  return true;
}

export function voteErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return 'Could not send your vote. Check your connection and try again.';
  }
  const mapped = VOTE_ERROR_MESSAGES[error.code];
  if (mapped) {
    return mapped;
  }
  if (error.status >= 500) {
    return 'The server is busy. Please try again.';
  }
  return error.message || 'Could not submit your vote. Please try again.';
}
