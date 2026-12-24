import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearCsrfTokenCache } from './lib/api';
import { MockApi, makeUser } from './test/mockApi';
import { renderApp } from './test/renderApp';
import { MockWebSocket } from './test/mockWebSocket';

function installGlobals(mockApi: MockApi): void {
  vi.stubGlobal('fetch', mockApi.fetch);
  vi.stubGlobal('WebSocket', MockWebSocket);
}

function controlRequests(mockApi: MockApi): unknown[] {
  return mockApi.requests
    .filter((request) => request.method === 'POST' && request.path.includes('/control'))
    .map((request) => (request.body as { action?: string }).action);
}

describe('host control room', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
    MockWebSocket.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearCsrfTokenCache();
  });

  it('takes presence only from WebSocket snapshots and guards snapshots by revision', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's1',
          experience_title: 'Morning Warmup',
          status: 'live',
          join_code: 'K7M2QX',
          revision: 2,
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
    // Deliberately misleading REST presence: the host UI must ignore it.
    mockApi.restPresence.s1 = { connectedCount: 3, connectedIds: ['par-1'] };
    installGlobals(mockApi);
    renderApp(['/sessions/s1/control']);

    await screen.findByRole('heading', { level: 1, name: 'Morning Warmup' });
    expect(screen.getByTestId('connected-count')).toHaveTextContent('—');
    expect(screen.getByText('Waiting for live presence…')).toBeInTheDocument();
    const roster = screen.getByRole('list', { name: 'Participant roster' });
    expect(within(roster).getByText('Asha')).toBeInTheDocument();
    expect(within(roster).getByText('Presence pending')).toBeInTheDocument();

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    expect(socket.url).toBe('ws://localhost:3000/ws/v1/host/s1');
    expect(screen.getByTestId('socket-status')).toHaveTextContent('Connecting live updates…');

    act(() => socket.open());
    expect(screen.getByTestId('socket-status')).toHaveTextContent('Live connection active');

    // An equal-revision WS snapshot must still update presence.
    const wsConnected = mockApi.hostState('s1', {
      connectedCount: 1,
      connectedIds: ['par-1'],
    });
    expect(wsConnected.revision).toBe(2);
    act(() => socket.emit(wsConnected));
    expect(screen.getByTestId('connected-count')).toHaveTextContent('1');
    expect(within(roster).getByText('Connected')).toBeInTheDocument();
    expect(within(roster).queryByText('Presence pending')).not.toBeInTheDocument();

    // Another equal-revision WS snapshot replaces presence again.
    const wsOffline = mockApi.hostState('s1', { connectedCount: 0, connectedIds: [] });
    act(() => socket.emit(wsOffline));
    expect(screen.getByTestId('connected-count')).toHaveTextContent('0');
    expect(within(roster).getByText('Offline')).toBeInTheDocument();

    // A stale WS snapshot is ignored entirely, including its presence fields.
    const staleSocketSnapshot = {
      ...mockApi.hostState('s1', { connectedCount: 3, connectedIds: ['par-1'] }),
      revision: 1,
    };
    act(() => socket.emit(staleSocketSnapshot));
    expect(screen.getByTestId('connected-count')).toHaveTextContent('0');
    expect(within(roster).getByText('Offline')).toBeInTheDocument();

    // A REST mutation response (with misleading presence) updates the session
    // state but must not overwrite presence derived from WebSocket messages.
    await user.click(screen.getByRole('button', { name: 'Pause session' }));
    await waitFor(() => expect(screen.getByTestId('session-status')).toHaveTextContent('Paused'));
    expect(screen.getByTestId('connected-count')).toHaveTextContent('0');
    expect(within(roster).getByText('Offline')).toBeInTheDocument();
    expect(screen.getByText('Live from participant sockets')).toBeInTheDocument();
    expect(controlRequests(mockApi)).toEqual(['pause']);
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it('drives the session through every contextual control action', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's2',
          experience_title: 'Team Check-in',
          status: 'lobby',
          join_code: 'ABC234',
          revision: 0,
          blocks: [
            {
              id: 'b-welcome',
              type: 'welcome',
              position: 0,
              config: { title: 'Welcome!', body: 'Glad you are here.' },
            },
            {
              id: 'b-poll',
              type: 'poll',
              position: 1,
              config: { question: 'Best snack?', options: ['Chips', 'Fruit'] },
            },
            {
              id: 'b-content',
              type: 'content',
              position: 2,
              config: { title: 'Wrap-up', body: 'Thanks!', image_url: null },
            },
          ],
          poll_tallies: { 'b-poll': { Chips: 2, Fruit: 1 } },
        },
      ],
    });
    installGlobals(mockApi);
    const view = renderApp(['/sessions/s2/control']);

    await screen.findByRole('heading', { level: 1, name: 'Team Check-in' });
    expect(screen.getByTestId('session-status')).toHaveTextContent('Lobby');
    expect(screen.getByTestId('control-join-code')).toHaveTextContent('ABC234');
    expect(screen.getByText('http://localhost:3000/s/ABC234')).toBeInTheDocument();
    expect(screen.getByTestId('participant-count')).toHaveTextContent('0');
    expect(screen.getByText('No one has joined yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Present screen' }).getAttribute('href')).toBe(
      '/sessions/s2/present',
    );
    expect(screen.getByRole('link', { name: 'Back to dashboard' }).getAttribute('href')).toBe(
      '/dashboard',
    );

    // Lobby: only Start session and End session are available.
    expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'End session' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next block' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Previous block' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause session' })).not.toBeInTheDocument();

    // Lobby -> live: the welcome block auto-opens on arrival.
    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(screen.getByTestId('session-status')).toHaveTextContent('Live'));
    expect(screen.queryByRole('button', { name: 'Start session' })).not.toBeInTheDocument();
    expect(screen.getByText('Welcome!')).toBeInTheDocument();
    expect(screen.getByText('1 of 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous block' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next block' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeInTheDocument();

    // Next: pending poll is current and stays pending until explicit Open poll.
    await user.click(screen.getByRole('button', { name: 'Next block' }));
    const openPoll = await screen.findByRole('button', { name: 'Open poll' });
    expect(openPoll).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Close poll' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reveal results' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reopen poll' })).not.toBeInTheDocument();
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
    expect(screen.getAllByText('Best snack?').length).toBeGreaterThan(0);
    // The host sees live tallies for polls at any state.
    expect(screen.getByTestId('live-tally-count')).toHaveTextContent('3 votes in');
    const liveTally = screen.getByTestId('live-tally');
    expect(within(liveTally).getByText('Chips')).toBeInTheDocument();
    expect(within(liveTally).getByText(/67%/)).toBeInTheDocument();
    expect(within(liveTally).getByText('Fruit')).toBeInTheDocument();
    expect(within(liveTally).getByText(/33%/)).toBeInTheDocument();

    // Open poll -> Close poll / Reveal results.
    await user.click(openPoll);
    const closePoll = await screen.findByRole('button', { name: 'Close poll' });
    expect(screen.getByRole('button', { name: 'Reveal results' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open poll' })).not.toBeInTheDocument();

    // Close -> Reopen poll / Reveal results.
    await user.click(closePoll);
    const reopenPoll = await screen.findByRole('button', { name: 'Reopen poll' });
    expect(screen.getByRole('button', { name: 'Reveal results' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close poll' })).not.toBeInTheDocument();

    // Reopen -> back to open.
    await user.click(reopenPoll);
    await screen.findByRole('button', { name: 'Close poll' });
    expect(screen.queryByRole('button', { name: 'Reopen poll' })).not.toBeInTheDocument();

    // Reveal -> no poll actions remain; results note appears.
    await user.click(screen.getByRole('button', { name: 'Reveal results' }));
    await screen.findByText(/Results are revealed on participant and Present screens/);
    expect(screen.queryByRole('button', { name: 'Open poll' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close poll' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reopen poll' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reveal results' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next block' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Previous block' })).toBeEnabled();

    // Previous -> welcome is current again; the past poll's tally stays in the
    // host-only tallies list even though its results note is gone.
    await user.click(screen.getByRole('button', { name: 'Previous block' }));
    await waitFor(() => expect(screen.getByText('1 of 3')).toBeInTheDocument());
    expect(
      screen.queryByText(/Results are revealed on participant and Present screens/),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous block' })).toBeDisabled();
    const tallyCard = screen.getByTestId('poll-tally-b-poll');
    expect(within(tallyCard).getByText('Best snack?')).toBeInTheDocument();
    expect(within(tallyCard).getByText(/3 votes in/)).toBeInTheDocument();
    expect(within(tallyCard).getByText(/67%/)).toBeInTheDocument();

    // Moving back to the revealed poll does not reopen or re-enable poll actions.
    await user.click(screen.getByRole('button', { name: 'Next block' }));
    await screen.findByText(/Results are revealed on participant and Present screens/);
    expect(screen.queryByRole('button', { name: 'Open poll' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reopen poll' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reveal results' })).not.toBeInTheDocument();
    expect(screen.getByText('2 of 3')).toBeInTheDocument();

    // Next -> last block: Next block is disabled at the upper bound.
    await user.click(screen.getByRole('button', { name: 'Next block' }));
    await waitFor(() => expect(screen.getByText('3 of 3')).toBeInTheDocument());
    expect(screen.getByText('Wrap-up')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next block' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Previous block' })).toBeEnabled();

    // Pause: only Resume session and End session remain; current block stays shown.
    await user.click(screen.getByRole('button', { name: 'Pause session' }));
    await waitFor(() => expect(screen.getByTestId('session-status')).toHaveTextContent('Paused'));
    expect(screen.getByRole('button', { name: 'Resume session' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next block' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Previous block' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause session' })).not.toBeInTheDocument();
    expect(screen.getByText('Wrap-up')).toBeInTheDocument();

    // Resume returns to live.
    await user.click(screen.getByRole('button', { name: 'Resume session' }));
    await waitFor(() => expect(screen.getByTestId('session-status')).toHaveTextContent('Live'));
    expect(screen.getByRole('button', { name: 'Next block' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeInTheDocument();

    // End requires confirmation; Keep running cancels.
    await user.click(screen.getByRole('button', { name: 'End session' }));
    expect(screen.getByRole('button', { name: 'Confirm end' })).toBeInTheDocument();
    expect(screen.getByText('End this session for everyone?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End session' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep running' }));
    expect(screen.queryByRole('button', { name: 'Confirm end' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End session' })).toBeInTheDocument();
    expect(screen.getByTestId('session-status')).toHaveTextContent('Live');

    // Confirm end -> read-only control room.
    await user.click(screen.getByRole('button', { name: 'End session' }));
    await user.click(screen.getByRole('button', { name: 'Confirm end' }));
    await waitFor(() => expect(screen.getByTestId('session-status')).toHaveTextContent('Ended'));
    expect(screen.getByText(/The control room is read-only/)).toBeInTheDocument();
    for (const name of [
      'Start session',
      'Open poll',
      'Close poll',
      'Reopen poll',
      'Reveal results',
      'Next block',
      'Previous block',
      'Pause session',
      'Resume session',
      'End session',
      'Confirm end',
    ]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.getByRole('link', { name: 'Open Present screen' })).toBeInTheDocument();

    expect(controlRequests(mockApi)).toEqual([
      'next',
      'next',
      'open',
      'close',
      'open',
      'reveal',
      'previous',
      'next',
      'next',
      'pause',
      'resume',
      'end',
    ]);
    const session = mockApi.sessions.find((item) => item.id === 's2');
    expect(session?.status).toBe('ended');
    expect(session?.revision).toBe(12);
    expect(session?.started_at).not.toBeNull();
    expect(session?.ended_at).not.toBeNull();
    expect(view.router.state.location.pathname).toBe('/sessions/s2/control');
  });

  it('updates the live host tally from vote WebSocket snapshots and keeps tallies through reveal', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's4',
          experience_title: 'Live Poll',
          status: 'live',
          join_code: 'VOTE23',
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
          participants: [
            { id: 'par-1', display_name: 'Asha' },
            { id: 'par-2', display_name: 'Ben' },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s4/control']);

    await screen.findByRole('heading', { level: 1, name: 'Live Poll' });
    expect(screen.getByTestId('live-tally-count')).toHaveTextContent('0 votes in');
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    expect(socket.url).toBe('ws://localhost:3000/ws/v1/host/s4');
    act(() => socket.open());
    act(() =>
      socket.emit(mockApi.hostState('s4', { connectedCount: 2, connectedIds: ['par-1', 'par-2'] })),
    );

    // First vote arrives over the host WebSocket (no REST refetch needed).
    const session = mockApi.sessions[0];
    session.tallies['poll-1'] = { Spring: 1, Summer: 0 };
    session.revision = 6;
    act(() =>
      socket.emit(mockApi.hostState('s4', { connectedCount: 2, connectedIds: ['par-1', 'par-2'] })),
    );
    expect(screen.getByTestId('live-tally-count')).toHaveTextContent('1 vote in');
    const liveTally = screen.getByTestId('live-tally');
    expect(within(liveTally).getByText(/100%/)).toBeInTheDocument();
    expect(screen.getByTestId('poll-tally-poll-1')).toHaveTextContent('1 vote in');

    // Second vote updates the live tally again.
    session.tallies['poll-1'] = { Spring: 1, Summer: 1 };
    session.revision = 7;
    act(() =>
      socket.emit(mockApi.hostState('s4', { connectedCount: 2, connectedIds: ['par-1', 'par-2'] })),
    );
    expect(screen.getByTestId('live-tally-count')).toHaveTextContent('2 votes in');
    expect(within(liveTally).getAllByText(/50%/)).toHaveLength(2);
    expect(
      mockApi.requests.filter(
        (request) => request.method === 'GET' && request.path === '/api/v1/sessions/s4',
      ),
    ).toHaveLength(1);

    // Reveal keeps the host-only tally visible and switches the controls/message.
    await user.click(screen.getByRole('button', { name: 'Reveal results' }));
    await screen.findByText(/Results are revealed on participant and Present screens/);
    expect(session.blocks[0].state).toBe('revealed');
    expect(screen.getByTestId('live-tally-count')).toHaveTextContent('2 votes in');
    expect(screen.getByTestId('live-tally')).toHaveTextContent('Spring');
    expect(screen.getByTestId('live-tally')).toHaveTextContent('Summer');
    expect(screen.queryByRole('button', { name: 'Reveal results' })).not.toBeInTheDocument();
  });

  it('shows an action error, refetches the host state, and recovers on retry', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's3',
          experience_title: 'Retry Demo',
          status: 'lobby',
          join_code: 'TRY234',
          revision: 0,
          blocks: [
            {
              id: 'b1',
              type: 'welcome',
              position: 0,
              config: { title: 'Hello', body: 'World' },
            },
          ],
        },
      ],
    });
    mockApi.forceError({
      method: 'POST',
      pathIncludes: '/api/v1/sessions/s3/control',
      status: 409,
      code: 'invalid_action',
      message: 'The session cannot do that right now.',
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s3/control']);

    await screen.findByRole('heading', { level: 1, name: 'Retry Demo' });
    await user.click(screen.getByRole('button', { name: 'Start session' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The session cannot do that right now.');
    const detailGets = () =>
      mockApi.requests.filter(
        (request) => request.method === 'GET' && request.path === '/api/v1/sessions/s3',
      );
    await waitFor(() => expect(detailGets().length).toBeGreaterThanOrEqual(2));
    // The failed action did not change the session.
    expect(screen.getByTestId('session-status')).toHaveTextContent('Lobby');

    // Retrying succeeds and clears the error.
    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(screen.getByTestId('session-status')).toHaveTextContent('Live'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(controlRequests(mockApi)).toEqual(['next', 'next']);
  });

  it('shows a load error for unknown or inaccessible sessions', async () => {
    const mockApi = new MockApi({ user: makeUser() });
    installGlobals(mockApi);
    renderApp(['/sessions/missing/control']);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Session not found.');
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to dashboard' }).getAttribute('href')).toBe(
      '/dashboard',
    );
  });
});
