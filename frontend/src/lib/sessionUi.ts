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
