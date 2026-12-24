import { describe, expect, it } from 'vitest';

import { ApiError } from './api';
import {
  BLOCK_STATE_LABEL,
  SESSION_STATUS_LABEL,
  controlErrorMessage,
  formatSessionTime,
  joinErrorMessage,
} from './sessionUi';

describe('session UI helpers', () => {
  it('maps join API errors to friendly messages', () => {
    expect(joinErrorMessage(new ApiError(404, 'not_found', 'No session found.'))).toBe(
      'No session found for that join code. Check the code and try again.',
    );
    expect(joinErrorMessage(new ApiError(409, 'name_taken', 'Taken.'))).toBe(
      'That display name is already taken in this session. Try another one.',
    );
    expect(joinErrorMessage(new ApiError(409, 'session_ended', 'Ended.'))).toBe(
      'This session has ended.',
    );
    expect(
      joinErrorMessage(
        new ApiError(422, 'validation_error', 'Display name is invalid.', {
          errors: [{ loc: ['body', 'display_name'], msg: 'Display name must not be empty.' }],
        }),
      ),
    ).toBe('Display name must not be empty.');
    expect(
      joinErrorMessage(new ApiError(422, 'validation_error', 'Request validation failed.')),
    ).toBe('Check the join code and display name, then try again.');
    expect(joinErrorMessage(new ApiError(409, 'conflict', 'Please try again.'))).toBe(
      'Please try again.',
    );
    expect(joinErrorMessage(new Error('boom'))).toBe(
      'Could not join the session. Please try again.',
    );
  });

  it('maps control API errors to friendly messages', () => {
    expect(controlErrorMessage(new ApiError(409, 'invalid_action', 'Resume first.'))).toBe(
      'Resume first.',
    );
    expect(controlErrorMessage(new Error('boom'))).toBe(
      'Could not update the session. Please try again.',
    );
  });

  it('formats status/state labels and timestamps', () => {
    expect(SESSION_STATUS_LABEL).toEqual({
      lobby: 'Lobby',
      live: 'Live',
      paused: 'Paused',
      ended: 'Ended',
    });
    expect(BLOCK_STATE_LABEL).toEqual({
      pending: 'Pending',
      open: 'Open',
      closed: 'Closed',
      revealed: 'Revealed',
    });
    expect(formatSessionTime(null)).toBeNull();
    expect(formatSessionTime('not-a-date')).toBe('not-a-date');
    expect(formatSessionTime('2026-01-01T00:05:00.000Z')).not.toBeNull();
  });
});
