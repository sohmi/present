import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearCsrfTokenCache } from './lib/api';
import { REVEAL_COUNTDOWN_STEP_MS } from './lib/pollReveal';
import { MockApi, makeUser } from './test/mockApi';
import { renderApp } from './test/renderApp';
import { MockWebSocket } from './test/mockWebSocket';

function installGlobals(mockApi: MockApi): void {
  vi.stubGlobal('fetch', mockApi.fetch);
  vi.stubGlobal('WebSocket', MockWebSocket);
}

function advanceCountdown(): void {
  for (let step = 0; step < 3; step += 1) {
    act(() => vi.advanceTimersByTime(REVEAL_COUNTDOWN_STEP_MS));
  }
}

function pollResultRow(container: HTMLElement, option: string): HTMLElement {
  const row = within(container).getByText(option).closest('li');
  if (!row) {
    throw new Error(`No poll result row for ${option}`);
  }
  return row;
}

function seedParticipantCookie(
  mockApi: MockApi,
  sessionId: string,
  participant: { id: string; display_name: string; joined_at?: string },
): void {
  mockApi.participant = {
    sessionId,
    participant: {
      id: participant.id,
      display_name: participant.display_name,
      joined_at: participant.joined_at ?? '2026-01-01T00:01:00.000Z',
    },
  };
}

function joinPosts(mockApi: MockApi): unknown[] {
  return mockApi.requests
    .filter((request) => request.method === 'POST' && request.path === '/api/v1/join')
    .map((request) => request.body);
}

interface VoteRequest {
  block_id: string;
  answer: string;
  idempotency_key: string;
}

function voteRequests(mockApi: MockApi): VoteRequest[] {
  return mockApi.requests
    .filter(
      (request) => request.method === 'POST' && request.path === '/api/v1/participant/responses',
    )
    .map((request) => request.body as VoteRequest);
}

describe('participant join flow', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
    MockWebSocket.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearCsrfTokenCache();
  });

  it('validates the form, joins by code, and lands on the mobile participant screen without navigation controls', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's1',
          experience_title: 'Morning Warmup',
          status: 'lobby',
          join_code: 'K7M2QX',
          revision: 0,
          blocks: [
            {
              id: 'b1',
              type: 'welcome',
              position: 0,
              config: { title: 'Welcome aboard', body: 'Hello there' },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    const view = renderApp(['/join']);

    await screen.findByRole('heading', { level: 1, name: 'Join a session' });
    const codeInput = screen.getByLabelText('Join code');
    const nameInput = screen.getByLabelText('Display name');
    expect(codeInput).toHaveValue('');

    // Empty code (client-side validation; no request is sent).
    await user.click(screen.getByRole('button', { name: 'Join session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Enter the join code shown on the Present screen.',
    );
    expect(joinPosts(mockApi)).toHaveLength(0);

    // Whitespace-only name.
    await user.type(codeInput, 'k7m2qx');
    expect(codeInput).toHaveValue('K7M2QX');
    await user.type(nameInput, '   ');
    await user.click(screen.getByRole('button', { name: 'Join session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a display name.');
    expect(joinPosts(mockApi)).toHaveLength(0);

    // More than 30 characters is rejected client-side as well.
    fireEvent.change(nameInput, { target: { value: 'x'.repeat(31) } });
    await user.click(screen.getByRole('button', { name: 'Join session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Display name must be at most 30 characters.',
    );
    expect(joinPosts(mockApi)).toHaveLength(0);

    // A valid join trims the name and the code.
    fireEvent.change(codeInput, { target: { value: ' k7m2qx ' } });
    fireEvent.change(nameInput, { target: { value: '  Asha  ' } });
    await user.click(screen.getByRole('button', { name: 'Join session' }));

    await screen.findByText('Waiting for the host to start');
    expect(view.router.state.location.pathname).toBe('/participant');
    expect(joinPosts(mockApi)).toEqual([{ code: 'K7M2QX', display_name: 'Asha' }]);
    // Name appears in the header and in the lobby greeting.
    expect(screen.getAllByText('Asha').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Morning Warmup')).toBeInTheDocument();
    expect(screen.getByTestId('participant-lobby')).toHaveTextContent("You're in!");
    expect(screen.getByTestId('participant-lobby')).toHaveClass('block-enter');
    expect(screen.getByTestId('session-status')).toHaveTextContent('Lobby');

    // Mobile participant screen has no navigation or form controls.
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    expect(MockWebSocket.latest().url).toBe('ws://localhost:3000/ws/v1/public/s1');
  });

  it('maps join errors to friendly messages and recovers after fixing the input', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's1',
          experience_title: 'Active Session',
          status: 'lobby',
          join_code: 'ABC234',
          participants: [{ id: 'par-1', display_name: 'Asha' }],
        },
        {
          id: 's2',
          experience_title: 'Finished Session',
          status: 'ended',
          join_code: 'END234',
          ended_at: '2026-01-01T00:30:00.000Z',
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/join']);
    await screen.findByRole('heading', { level: 1, name: 'Join a session' });
    const codeInput = screen.getByLabelText('Join code');
    const nameInput = screen.getByLabelText('Display name');

    // Unknown code -> 404 not_found.
    fireEvent.change(codeInput, { target: { value: 'ZZZZZZ' } });
    fireEvent.change(nameInput, { target: { value: 'Bob' } });
    await user.click(screen.getByRole('button', { name: 'Join session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No session found for that join code. Check the code and try again.',
    );

    // Duplicate display name (case-insensitive) -> 409 name_taken.
    fireEvent.change(codeInput, { target: { value: 'ABC234' } });
    fireEvent.change(nameInput, { target: { value: 'asha' } });
    await user.click(screen.getByRole('button', { name: 'Join session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That display name is already taken in this session. Try another one.',
    );

    // Ended session -> 409 session_ended.
    fireEvent.change(codeInput, { target: { value: 'END234' } });
    fireEvent.change(nameInput, { target: { value: 'Bob' } });
    await user.click(screen.getByRole('button', { name: 'Join session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This session has ended.');

    // Server-side validation message from details.errors[0].msg.
    mockApi.forceError({
      method: 'POST',
      pathIncludes: '/api/v1/join',
      status: 422,
      code: 'validation_error',
      message: 'Display name is invalid.',
      details: {
        errors: [
          {
            loc: ['body', 'display_name'],
            msg: 'Display name must be at most 30 characters.',
            type: 'value_error',
          },
        ],
      },
    });
    fireEvent.change(codeInput, { target: { value: 'ABC234' } });
    await user.click(screen.getByRole('button', { name: 'Join session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Display name must be at most 30 characters.',
    );

    // Fixing the input succeeds and leaves the error behind.
    await user.click(screen.getByRole('button', { name: 'Join session' }));
    await screen.findByText('Waiting for the host to start');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getAllByText('Bob').length).toBeGreaterThanOrEqual(2);
  });

  it('auto-redirects /s/:code only for an active matching participant cookie', async () => {
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's1',
          experience_title: 'Active Session',
          status: 'lobby',
          join_code: 'ABC234',
          participants: [{ id: 'par-1', display_name: 'Asha' }],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's1', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    const view = renderApp(['/s/ABC234']);

    await screen.findByText('Waiting for the host to start');
    expect(view.router.state.location.pathname).toBe('/participant');
    expect(screen.getAllByText('Asha').length).toBeGreaterThanOrEqual(2);
    expect(joinPosts(mockApi)).toHaveLength(0);
    expect(
      mockApi.requests.some(
        (request) => request.method === 'GET' && request.path === '/api/v1/participant/me',
      ),
    ).toBe(true);
  });

  it('does not redirect an ended session link and lets the join show the ended error', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-ended',
          experience_title: 'Finished Session',
          status: 'ended',
          join_code: 'END234',
          ended_at: '2026-01-01T00:30:00.000Z',
          participants: [{ id: 'par-1', display_name: 'Asha' }],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-ended', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    const view = renderApp(['/s/END234']);

    await screen.findByRole('heading', { level: 1, name: 'Join a session' });
    expect(view.router.state.location.pathname).toBe('/s/END234');
    expect(screen.getByLabelText('Join code')).toHaveValue('END234');
    expect(screen.queryByText('Waiting for the host to start')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Display name'), 'Asha');
    await user.click(screen.getByRole('button', { name: 'Join session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This session has ended.');
    expect(view.router.state.location.pathname).toBe('/s/END234');
  });
});

describe('participant session screen', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
    MockWebSocket.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearCsrfTokenCache();
  });

  it('restores from /participant/me and follows pending, open, revealed, advanced, paused and ended snapshots', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's1',
          experience_title: 'Morning Warmup',
          status: 'live',
          join_code: 'K7M2QX',
          revision: 3,
          current_block_id: 'poll-1',
          blocks: [
            {
              id: 'poll-1',
              type: 'poll',
              position: 0,
              config: { question: 'Favourite season?', options: ['Spring', 'Summer'] },
            },
            {
              id: 'content-1',
              type: 'content',
              position: 1,
              config: { title: 'Thanks for playing', body: 'See you next time.', image_url: null },
            },
          ],
          participants: [{ id: 'par-1', display_name: 'Asha' }],
          poll_tallies: { 'poll-1': { Spring: 2, Summer: 1 } },
        },
      ],
    });
    seedParticipantCookie(mockApi, 's1', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    renderApp(['/participant']);

    // Pending poll from /participant/me (even before any WS message).
    await screen.findByText('Favourite season?');
    expect(screen.getByText('Asha')).toBeInTheDocument();
    expect(screen.getByText('Morning Warmup')).toBeInTheDocument();
    expect(screen.getByTestId('session-status')).toHaveTextContent('Live');
    expect(screen.getByTestId('poll-waiting')).toHaveTextContent('Waiting for the poll to open');
    expect(document.querySelector('[data-block-state="pending"]')).not.toBeNull();
    expect(screen.queryByText('Spring')).not.toBeInTheDocument();
    expect(screen.queryByText('Summer')).not.toBeInTheDocument();
    expect(screen.queryByTestId('submission-count')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();

    // A pending poll shows no navigation or voting controls.
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(
      mockApi.requests.some(
        (request) => request.method === 'GET' && request.path === '/api/v1/participant/me',
      ),
    ).toBe(true);

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    expect(socket.url).toBe('ws://localhost:3000/ws/v1/public/s1');
    act(() => socket.open());

    const pendingSnapshot = mockApi.publicState('s1');
    expect(pendingSnapshot.revision).toBe(3);
    act(() => socket.emit(pendingSnapshot));
    expect(screen.getByTestId('poll-waiting')).toBeInTheDocument();

    // Host opens the poll (revision 5): interactive voting controls appear.
    const session = mockApi.sessions[0];
    session.blocks[0].state = 'open';
    session.revision = 5;
    const openSnapshot = mockApi.publicState('s1');
    expect(openSnapshot.submission_count).toBe(3);
    expect(openSnapshot.distribution).toBeNull();
    act(() => socket.emit(openSnapshot));
    expect(screen.getByText('Voting is open')).toBeInTheDocument();
    expect(document.querySelector('[data-block-type="poll"]')).toHaveClass(
      'block-enter',
      'bg-[#15102B]',
      'text-white',
    );
    expect(screen.getByRole('group', { name: 'Choose one answer' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Spring' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Summer' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit vote' })).toBeDisabled();
    expect(screen.getByTestId('submission-count')).toHaveTextContent('3 votes in');
    expect(screen.queryByTestId('poll-waiting')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-bars')).not.toBeInTheDocument();

    // Stale WS revision (4 < 5) is ignored.
    act(() => socket.emit({ ...pendingSnapshot, revision: 4 }));
    expect(screen.getByText('Voting is open')).toBeInTheDocument();
    expect(screen.queryByTestId('poll-waiting')).not.toBeInTheDocument();

    // Revealed (revision 6): the 3-2-1 countdown runs before distribution appears.
    session.blocks[0].state = 'revealed';
    session.revision = 6;
    vi.useFakeTimers();
    act(() => socket.emit(mockApi.publicState('s1')));
    expect(screen.getByText('Results are in')).toBeInTheDocument();
    expect(screen.getByTestId('reveal-countdown-number')).toHaveTextContent('3');
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(screen.queryByText(/67%/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
    advanceCountdown();
    vi.useRealTimers();
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    const results = screen.getByTestId('poll-results');
    expect(within(results).getByText('Spring')).toBeInTheDocument();
    expect(within(results).getByText(/67%/)).toBeInTheDocument();
    expect(within(results).getByText('Summer')).toBeInTheDocument();
    expect(within(results).getByText(/33%/)).toBeInTheDocument();
    expect(pollResultRow(results, 'Spring')).toHaveAttribute('data-winner', 'true');
    expect(within(results).getByText('Winner')).toBeInTheDocument();
    expect(screen.getByTestId('reveal-confetti')).toBeInTheDocument();
    expect(screen.getByTestId('submission-count')).toHaveTextContent('3 votes in');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);

    // Host advances (revision 7): the phone follows the new current block.
    session.current_block_id = 'content-1';
    session.blocks[1].state = 'open';
    session.revision = 7;
    act(() => socket.emit(mockApi.publicState('s1')));
    expect(
      screen.getByRole('heading', { level: 2, name: 'Thanks for playing' }),
    ).toBeInTheDocument();
    expect(screen.getByText('See you next time.')).toBeInTheDocument();
    expect(screen.queryByText('Favourite season?')).not.toBeInTheDocument();
    expect(screen.queryByText('Spring')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
    expect(screen.queryByTestId('submission-count')).not.toBeInTheDocument();

    // Paused (revision 8): banner appears, current block stays visible.
    session.status = 'paused';
    session.revision = 8;
    act(() => socket.emit(mockApi.publicState('s1')));
    expect(screen.getByText('Session paused')).toBeInTheDocument();
    expect(screen.getByText(/Hang tight/)).toBeInTheDocument();
    expect(screen.getByTestId('session-status')).toHaveTextContent('Paused');
    expect(
      screen.getByRole('heading', { level: 2, name: 'Thanks for playing' }),
    ).toBeInTheDocument();

    // Ended (revision 9): ended screen replaces the paused banner.
    session.status = 'ended';
    session.revision = 9;
    session.ended_at = '2026-01-01T00:30:00.000Z';
    act(() => socket.emit(mockApi.publicState('s1')));
    expect(screen.getByTestId('session-status')).toHaveTextContent('Ended');
    expect(screen.getByText('This session has ended.')).toBeInTheDocument();
    expect(screen.getByText('Thanks for taking part, Asha.')).toBeInTheDocument();
    expect(screen.queryByText('Session paused')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('reconnects with backoff and ignores stale snapshots after reconnecting', async () => {
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's1',
          experience_title: 'Reconnect Demo',
          status: 'live',
          join_code: 'ABC234',
          revision: 2,
          blocks: [
            {
              id: 'b1',
              type: 'welcome',
              position: 0,
              config: { title: 'Welcome aboard', body: 'Hello there' },
            },
            {
              id: 'b2',
              type: 'content',
              position: 1,
              config: { title: 'Fresh start', body: 'New block', image_url: null },
            },
          ],
          participants: [{ id: 'par-1', display_name: 'Asha' }],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's1', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Welcome aboard' });
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const first = MockWebSocket.latest();
    act(() => first.open());
    act(() => first.emit(mockApi.publicState('s1')));
    expect(screen.getByRole('heading', { level: 2, name: 'Welcome aboard' })).toBeInTheDocument();
    expect(document.querySelector('[data-block-type="welcome"]')).toHaveClass(
      'block-enter',
      'bg-[#15102B]',
      'text-white',
    );

    vi.useFakeTimers();
    act(() => first.serverClose());
    expect(screen.getByText('Reconnecting live updates…')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(MockWebSocket.instances).toHaveLength(2);
    const second = MockWebSocket.latest();
    expect(second.url).toBe('ws://localhost:3000/ws/v1/public/s1');

    act(() => second.open());
    expect(screen.queryByText('Reconnecting live updates…')).not.toBeInTheDocument();

    // Stale revision after reconnect is ignored, even though it is the first
    // message on the new socket (the high-water mark survives reconnect).
    const stale = {
      ...mockApi.publicState('s1'),
      revision: 1,
      status: 'paused' as const,
    };
    act(() => second.emit(stale));
    expect(screen.queryByText('Session paused')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Welcome aboard' })).toBeInTheDocument();

    // Fresh snapshot after reconnect is applied.
    const session = mockApi.sessions[0];
    session.current_block_id = 'b2';
    session.blocks[1].state = 'open';
    session.revision = 5;
    act(() => second.emit(mockApi.publicState('s1')));
    expect(screen.getByRole('heading', { level: 2, name: 'Fresh start' })).toBeInTheDocument();
    expect(screen.queryByText('Welcome aboard')).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('restores an ended session from the participant cookie', async () => {
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-ended',
          experience_title: 'Finished Session',
          status: 'ended',
          join_code: 'END234',
          revision: 4,
          ended_at: '2026-01-01T00:30:00.000Z',
          blocks: [
            {
              id: 'b1',
              type: 'welcome',
              position: 0,
              config: { title: 'Welcome aboard', body: 'Hello there' },
              state: 'open',
            },
          ],
          participants: [{ id: 'par-1', display_name: 'Asha' }],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-ended', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByText('This session has ended.');
    expect(screen.getByText('Thanks for taking part, Asha.')).toBeInTheDocument();
    expect(screen.getByTestId('session-status')).toHaveTextContent('Ended');
    expect(screen.getByText('Asha')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Join a session' }),
    ).not.toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('prompts to join when there is no participant cookie', async () => {
    const mockApi = new MockApi();
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { name: "You haven't joined a session yet" });
    const link = screen.getByRole('link', { name: 'Join a session' });
    expect(link.getAttribute('href')).toBe('/join');
    expect(
      mockApi.requests.some(
        (request) => request.method === 'GET' && request.path === '/api/v1/participant/me',
      ),
    ).toBe(true);
    // No participant socket is opened without a joined session.
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it('submits one vote, retries with the same key, and shows live results only after voting', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-poll',
          experience_title: 'Season Showdown',
          status: 'live',
          join_code: 'POLL23',
          revision: 5,
          current_block_id: 'poll-1',
          blocks: [
            {
              id: 'poll-1',
              type: 'poll',
              position: 0,
              state: 'open',
              config: { question: 'Favourite season?', options: ['Spring', 'Summer'] },
            },
            {
              id: 'content-1',
              type: 'content',
              position: 1,
              config: { title: 'Thanks', body: 'See you next time.', image_url: null },
            },
          ],
          participants: [{ id: 'par-1', display_name: 'Asha' }],
          poll_tallies: { 'poll-1': { Spring: 1, Summer: 1 } },
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-poll', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    const realFetch = mockApi.fetch;
    const droppedAttempts: VoteRequest[] = [];
    let dropNextVote = true;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (dropNextVote && url.endsWith('/api/v1/participant/responses')) {
        dropNextVote = false;
        droppedAttempts.push(JSON.parse(String(init?.body ?? '{}')) as VoteRequest);
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      return realFetch(input, init);
    });
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Favourite season?' });
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-poll')));

    // Only the count is public before reveal — never the tally/distribution.
    expect(screen.getByTestId('submission-count')).toHaveTextContent('2 votes in');
    expect(screen.queryByTestId('poll-bars')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(screen.queryByText(/67%/)).not.toBeInTheDocument();
    expect(screen.queryByText(/33%/)).not.toBeInTheDocument();

    const submit = screen.getByRole('button', { name: 'Submit vote' });
    expect(submit).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'Spring' }));
    expect(submit).toBeEnabled();
    await user.click(submit);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not send your vote. Check your connection and try again.',
    );
    expect(screen.getByRole('radio', { name: 'Spring' })).toBeChecked();
    expect(screen.queryByTestId('vote-counted')).not.toBeInTheDocument();
    expect(droppedAttempts).toHaveLength(1);
    const firstAttempt = droppedAttempts[0];
    expect(firstAttempt.block_id).toBe('poll-1');
    expect(firstAttempt.answer).toBe('Spring');
    expect(firstAttempt.idempotency_key.length).toBeGreaterThan(8);
    expect(voteRequests(mockApi)).toHaveLength(0);

    // Retry reuses the same idempotency key and stores exactly one vote.
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByTestId('vote-counted');
    expect(screen.getByTestId('vote-counted')).toHaveTextContent('Vote counted');
    expect(screen.getByTestId('vote-counted')).toHaveTextContent('You voted for Spring.');
    const accepted = voteRequests(mockApi);
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toEqual(firstAttempt);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Poll options' })).toBeInTheDocument();
    const liveResults = await screen.findByTestId('poll-results');
    expect(within(liveResults).getByText('Live results')).toBeInTheDocument();
    expect(within(liveResults).getByRole('list', { name: 'Live results' })).toBeInTheDocument();
    expect(within(liveResults).getByText(/67%/)).toBeInTheDocument();
    expect(within(liveResults).getByText(/33%/)).toBeInTheDocument();
    const liveFills = document.querySelectorAll<HTMLElement>('.poll-bar-fill');
    expect(liveFills).toHaveLength(2);
    expect(liveFills[0].style.transform).toContain('scaleX(0.67)');
    expect(liveFills[1].style.transform).toContain('scaleX(0.33)');

    const session = mockApi.sessions[0];
    expect(session.responses).toHaveLength(1);
    // The accepted vote unlocks live results for the voter before reveal.
    act(() => socket.emit(mockApi.publicState('s-poll')));
    expect(screen.getByTestId('vote-counted')).toHaveTextContent('You voted for Spring.');
    expect(screen.getByTestId('submission-count')).toHaveTextContent('3 votes in');
    expect(within(screen.getByTestId('poll-results')).getByText(/67%/)).toBeInTheDocument();

    session.blocks[0].state = 'closed';
    session.revision = 7;
    act(() => socket.emit(mockApi.publicState('s-poll')));
    expect(screen.getByText('Voting is closed')).toBeInTheDocument();
    expect(screen.getByTestId('vote-counted')).toHaveTextContent('You voted for Spring.');
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByTestId('poll-results')).toHaveTextContent('Live results');

    // Reopening keeps the existing vote, still blocks a second one and keeps live results.
    session.blocks[0].state = 'open';
    session.revision = 8;
    act(() => socket.emit(mockApi.publicState('s-poll')));
    expect(screen.getByText('Voting is open')).toBeInTheDocument();
    expect(screen.getByTestId('vote-counted')).toHaveTextContent('You voted for Spring.');
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByTestId('poll-results')).toHaveTextContent('Live results');
    expect(voteRequests(mockApi)).toHaveLength(1);
    expect(session.responses).toHaveLength(1);

    session.blocks[0].state = 'revealed';
    session.revision = 9;
    vi.useFakeTimers();
    act(() => socket.emit(mockApi.publicState('s-poll')));
    expect(screen.getByText('Results are in')).toBeInTheDocument();
    // Even a previous voter's live results are hidden during the countdown.
    expect(screen.getByTestId('reveal-countdown-number')).toHaveTextContent('3');
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(screen.queryByText(/67%/)).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(REVEAL_COUNTDOWN_STEP_MS));
    expect(screen.getByTestId('reveal-countdown-number')).toHaveTextContent('2');
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(REVEAL_COUNTDOWN_STEP_MS));
    expect(screen.getByTestId('reveal-countdown-number')).toHaveTextContent('1');
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(REVEAL_COUNTDOWN_STEP_MS));
    vi.useRealTimers();
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    const results = screen.getByTestId('poll-results');
    expect(within(results).getByText('Results')).toBeInTheDocument();
    expect(within(results).getByRole('list', { name: 'Revealed results' })).toBeInTheDocument();
    expect(within(results).getByText(/67%/)).toBeInTheDocument();
    expect(within(results).getByText(/33%/)).toBeInTheDocument();
    expect(pollResultRow(results, 'Spring')).toHaveAttribute('data-winner', 'true');
    expect(screen.getByTestId('reveal-confetti')).toBeInTheDocument();
    expect(screen.getByTestId('vote-counted')).toHaveTextContent('You voted for Spring.');
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    // Advancing hides the revealed results and the acknowledgement with the poll.
    session.current_block_id = 'content-1';
    session.blocks[1].state = 'open';
    session.revision = 10;
    act(() => socket.emit(mockApi.publicState('s-poll')));
    expect(screen.getByRole('heading', { level: 2, name: 'Thanks' })).toBeInTheDocument();
    expect(document.querySelector('[data-block-type="content"]')).toHaveClass(
      'block-enter',
      'bg-[#15102B]',
      'text-white',
    );
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-bars')).not.toBeInTheDocument();
    expect(screen.queryByTestId('vote-counted')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('restores an already-counted vote and live results from /participant/me', async () => {
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-voted',
          experience_title: 'Season Showdown',
          status: 'live',
          join_code: 'POLL23',
          revision: 5,
          current_block_id: 'poll-1',
          blocks: [
            {
              id: 'poll-1',
              type: 'poll',
              position: 0,
              state: 'open',
              config: { question: 'Favourite season?', options: ['Spring', 'Summer'] },
            },
          ],
          participants: [{ id: 'par-1', display_name: 'Asha' }],
          responses: [
            {
              id: 'resp-1',
              participant_id: 'par-1',
              block_id: 'poll-1',
              answer: 'Summer',
              idempotency_key: 'stored-key',
            },
          ],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-voted', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByTestId('vote-counted');
    expect(screen.getByTestId('vote-counted')).toHaveTextContent('Vote counted');
    expect(screen.getByTestId('vote-counted')).toHaveTextContent('You voted for Summer.');
    expect(screen.getByTestId('submission-count')).toHaveTextContent('1 vote in');
    expect(screen.getByRole('list', { name: 'Poll options' })).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    const results = await screen.findByTestId('poll-results');
    expect(within(results).getByText('Live results')).toBeInTheDocument();
    expect(within(results).getByText('Summer')).toBeInTheDocument();
    expect(within(results).getByText(/100%/)).toBeInTheDocument();
    expect(voteRequests(mockApi)).toHaveLength(0);

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-voted')));
    expect(screen.getByTestId('vote-counted')).toHaveTextContent('You voted for Summer.');
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.getByTestId('poll-results')).toHaveTextContent('Live results');

    const session = mockApi.sessions[0];
    session.blocks[0].state = 'revealed';
    session.revision = 6;
    vi.useFakeTimers();
    act(() => socket.emit(mockApi.publicState('s-voted')));
    expect(screen.getByTestId('reveal-countdown-number')).toHaveTextContent('3');
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    advanceCountdown();
    vi.useRealTimers();
    expect(screen.getByTestId('poll-results')).toHaveTextContent('Summer');
    expect(screen.getByRole('list', { name: 'Revealed results' })).toBeInTheDocument();
    expect(screen.getByTestId('reveal-confetti')).toBeInTheDocument();
    expect(screen.getByTestId('vote-counted')).toHaveTextContent('You voted for Summer.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('retries a 503 busy response with the same idempotency key', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-busy',
          experience_title: 'Busy Poll',
          status: 'live',
          join_code: 'BUSY23',
          revision: 2,
          current_block_id: 'poll-1',
          blocks: [
            {
              id: 'poll-1',
              type: 'poll',
              position: 0,
              state: 'open',
              config: { question: 'Pick one', options: ['Alpha', 'Beta'] },
            },
          ],
          participants: [{ id: 'par-1', display_name: 'Asha' }],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-busy', { id: 'par-1', display_name: 'Asha' });
    mockApi.forceError({
      method: 'POST',
      pathIncludes: '/api/v1/participant/responses',
      status: 503,
      code: 'busy',
      message: 'The server is busy. Please try again.',
    });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Pick one' });
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-busy')));

    await user.click(screen.getByRole('radio', { name: 'Beta' }));
    await user.click(screen.getByRole('button', { name: 'Submit vote' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The server is busy. Please try again.',
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByTestId('vote-counted')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByTestId('vote-counted');
    expect(screen.getByTestId('vote-counted')).toHaveTextContent('You voted for Beta.');
    const attempts = voteRequests(mockApi);
    expect(attempts).toHaveLength(2);
    expect(attempts[0].answer).toBe('Beta');
    expect(attempts[1]).toEqual(attempts[0]);
    expect(mockApi.sessions[0].responses).toHaveLength(1);
  });

  it('treats already_submitted from another tab as counted with the stored answer', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-race',
          experience_title: 'Race Poll',
          status: 'live',
          join_code: 'RACE23',
          revision: 2,
          current_block_id: 'poll-1',
          blocks: [
            {
              id: 'poll-1',
              type: 'poll',
              position: 0,
              state: 'open',
              config: { question: 'Pick one', options: ['Alpha', 'Beta'] },
            },
          ],
          participants: [{ id: 'par-1', display_name: 'Asha' }],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-race', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Pick one' });
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-race')));

    // Another tab for this participant stores a vote before this form submits.
    const session = mockApi.sessions[0];
    session.responses.push({
      id: 'resp-other-tab',
      session_id: 's-race',
      participant_id: 'par-1',
      block_id: 'poll-1',
      answer: 'Beta',
      idempotency_key: 'other-tab-key',
      request_hash: 'other',
      created_at: '2026-01-01T00:10:00.000Z',
    });
    session.tallies['poll-1'] = { Alpha: 0, Beta: 1 };
    session.revision = 3;

    await user.click(screen.getByRole('radio', { name: 'Alpha' }));
    await user.click(screen.getByRole('button', { name: 'Submit vote' }));
    await screen.findByTestId('vote-counted');
    expect(screen.getByTestId('vote-counted')).toHaveTextContent('You voted for Beta.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(session.responses).toHaveLength(1);
    expect(voteRequests(mockApi)).toHaveLength(1);
  });

  it('maps invalid_answer and idempotency_key_reused, uses a fresh key after rejection, and handles closing before submit', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-errors',
          experience_title: 'Error Poll',
          status: 'live',
          join_code: 'ERR234',
          revision: 2,
          current_block_id: 'poll-1',
          blocks: [
            {
              id: 'poll-1',
              type: 'poll',
              position: 0,
              state: 'open',
              config: { question: 'Pick one', options: ['Alpha', 'Beta'] },
            },
          ],
          participants: [{ id: 'par-1', display_name: 'Asha' }],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-errors', { id: 'par-1', display_name: 'Asha' });
    mockApi.forceError({
      method: 'POST',
      pathIncludes: '/api/v1/participant/responses',
      status: 422,
      code: 'invalid_answer',
      message: 'Invalid answer.',
    });
    mockApi.forceError({
      method: 'POST',
      pathIncludes: '/api/v1/participant/responses',
      status: 409,
      code: 'idempotency_key_reused',
      message: 'Key reused.',
    });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Pick one' });
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-errors')));

    await user.click(screen.getByRole('radio', { name: 'Alpha' }));
    await user.click(screen.getByRole('button', { name: 'Submit vote' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That option is not available anymore. Pick another option.',
    );
    expect(screen.getByRole('button', { name: 'Submit vote' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Submit vote' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        "We couldn't confirm your vote. Please submit again.",
      ),
    );
    expect(screen.queryByTestId('vote-counted')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit vote' })).toBeInTheDocument();

    // Closing the poll before the fresh submit reaches the server is a clean state error.
    const session = mockApi.sessions[0];
    session.blocks[0].state = 'closed';
    session.revision = 3;
    await user.click(screen.getByRole('button', { name: 'Submit vote' }));
    await waitFor(() => expect(screen.getByText('Voting is closed')).toBeInTheDocument());
    expect(screen.queryByTestId('vote-counted')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    const attempts = voteRequests(mockApi);
    expect(attempts).toHaveLength(3);
    const keys = new Set(attempts.map((attempt) => attempt.idempotency_key));
    expect(keys.size).toBe(3);
  });

  it('hides voting with a paused notice while paused and restores it on resume', async () => {
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-paused',
          experience_title: 'Pause Poll',
          status: 'live',
          join_code: 'PAUS23',
          revision: 2,
          current_block_id: 'poll-1',
          blocks: [
            {
              id: 'poll-1',
              type: 'poll',
              position: 0,
              state: 'open',
              config: { question: 'Pick one', options: ['Alpha', 'Beta'] },
            },
          ],
          participants: [{ id: 'par-1', display_name: 'Asha' }],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-paused', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Pick one' });
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-paused')));
    expect(screen.getByRole('radio', { name: 'Alpha' })).toBeInTheDocument();

    const session = mockApi.sessions[0];
    session.status = 'paused';
    session.revision = 3;
    act(() => socket.emit(mockApi.publicState('s-paused')));
    expect(screen.getByText('Session paused')).toBeInTheDocument();
    expect(screen.getByTestId('vote-paused')).toHaveTextContent(
      'Voting is paused. You can vote when the host resumes.',
    );
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-bars')).not.toBeInTheDocument();

    session.status = 'live';
    session.revision = 4;
    act(() => socket.emit(mockApi.publicState('s-paused')));
    expect(screen.queryByText('Session paused')).not.toBeInTheDocument();
    expect(screen.queryByTestId('vote-paused')).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Alpha' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit vote' })).toBeDisabled();
  });
});
