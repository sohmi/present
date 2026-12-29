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

interface BattleSideRequest {
  block_id: string;
  side: number;
}

function battleSideRequests(mockApi: MockApi): BattleSideRequest[] {
  return mockApi.requests
    .filter(
      (request) =>
        request.method === 'POST' && request.path === '/api/v1/participant/emoji-battle/side',
    )
    .map((request) => request.body as BattleSideRequest);
}

interface BattleTotalRequest {
  block_id: string;
  total: number;
}

function battleTotalRequests(mockApi: MockApi): BattleTotalRequest[] {
  return mockApi.requests
    .filter(
      (request) =>
        request.method === 'POST' && request.path === '/api/v1/participant/emoji-battle/total',
    )
    .map((request) => request.body as BattleTotalRequest);
}

function stubReducedMotion(matches: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)' && matches,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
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
    expect(screen.getByTestId('join-screen')).toHaveClass('bg-[#15102B]', 'text-white');
    expect(screen.getByRole('link', { name: 'Experience Platform' })).toHaveClass('text-white');
    expect(screen.getByTestId('join-card')).toHaveClass(
      'block-enter',
      'border-[#D7A8FF]/50',
      'bg-white/[0.06]',
    );
    const codeInput = screen.getByLabelText('Join code');
    const nameInput = screen.getByLabelText('Display name');
    expect(codeInput).toHaveValue('');
    expect(codeInput).toHaveClass('bg-[#0F0B22]', 'text-white');
    const joinButton = screen.getByRole('button', { name: 'Join session' });
    expect(joinButton).toHaveClass(
      'bg-[#FFD23F]',
      'text-[#15102B]',
      'motion-reduce:transition-none',
    );

    // Empty code (client-side validation; no request is sent).
    await user.click(joinButton);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Enter the join code shown on the Present screen.',
    );
    expect(screen.getByRole('alert')).toHaveClass(
      'border-[#FF5C8A]',
      'bg-[#FF5C8A]/15',
      'text-white',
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
    expect(screen.getByTestId('participant-screen')).toHaveClass('bg-[#15102B]', 'text-white');
    expect(screen.getByTestId('participant-lobby')).toHaveTextContent("You're in!");
    expect(screen.getByTestId('participant-lobby')).toHaveClass('block-enter');
    expect(screen.getByText("You're in!")).toHaveClass('text-[#FFD23F]');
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
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This session has ended.');
    expect(alert).toHaveClass('border-[#FF5C8A]', 'bg-[#FF5C8A]/15', 'text-white');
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
    expect(screen.getByTestId('participant-screen')).toHaveClass('bg-[#15102B]', 'text-white');
    expect(screen.getByTestId('participant-ended')).toHaveClass('block-enter');
    expect(screen.getByText('This session has ended.')).toHaveClass('text-white');
    expect(screen.getByText('Thanks for taking part, Asha.')).toHaveClass('text-white/75');
    expect(screen.getByTestId('session-status')).toHaveTextContent('Ended');
    expect(screen.getByText('Asha')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Join a session' }),
    ).not.toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('shows the live waiting screen in the dark stage style', async () => {
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-wait',
          experience_title: 'Waiting Room',
          status: 'live',
          join_code: 'WAIT23',
          revision: 1,
          current_block_id: null,
          participants: [{ id: 'par-1', display_name: 'Asha' }],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-wait', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByText('Nothing to show yet');
    expect(screen.getByTestId('participant-screen')).toHaveClass('bg-[#15102B]', 'text-white');
    expect(screen.getByTestId('participant-waiting')).toHaveClass('block-enter');
    expect(screen.getByText('Nothing to show yet')).toHaveClass('text-white');
    expect(
      screen.getByText('This screen will follow along when the host shares the next block.'),
    ).toHaveClass('text-white/75');
  });

  it('prompts to join when there is no participant cookie', async () => {
    const mockApi = new MockApi();
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { name: "You haven't joined a session yet" });
    const link = screen.getByRole('link', { name: 'Join a session' });
    expect(link.getAttribute('href')).toBe('/join');
    expect(link).toHaveClass('bg-[#FFD23F]', 'text-[#15102B]', 'motion-reduce:transition-none');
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

describe('participant emoji battle', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
    MockWebSocket.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'vibrate');
    clearCsrfTokenCache();
  });

  it('recovers from side errors, locks the chosen side, and counts down the get-ready phase', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-battle',
          experience_title: 'Emoji Showdown',
          status: 'live',
          join_code: 'BAT234',
          revision: 2,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Frogs vs Octopuses', emojis: ['🐸', '🐙'] },
              battle: { phase: 'open', remaining_ms: null },
            },
          ],
          participants: [{ id: 'par-1', display_name: 'Asha' }],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-battle', { id: 'par-1', display_name: 'Asha' });
    mockApi.forceError({
      method: 'POST',
      pathIncludes: '/api/v1/participant/emoji-battle/side',
      status: 409,
      code: 'side_selection_closed',
      message: 'Side selection is closed for this battle.',
    });
    mockApi.forceError({
      method: 'POST',
      pathIncludes: '/api/v1/participant/emoji-battle/side',
      status: 409,
      code: 'side_locked',
      message: 'Choose the other side.',
    });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Frogs vs Octopuses' });
    expect(screen.getByTestId('battle-phase')).toHaveTextContent('Pick your side');
    expect(screen.getByTestId('battle-side-0')).toHaveTextContent('🐸');
    expect(screen.getByTestId('battle-side-1')).toHaveTextContent('🐙');
    expect(screen.getByTestId('battle-side-0')).toBeEnabled();
    expect(screen.getByTestId('battle-side-1')).toBeEnabled();
    expect(screen.getByTestId('battle-side-0')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByLabelText('Battle scores')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-score-value-0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-score-value-1')).not.toBeInTheDocument();
    const stage = document.querySelector('[data-block-type="emoji_battle"]');
    expect(stage).toHaveClass('block-enter', 'bg-[#15102B]', 'text-white');
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());

    await user.click(screen.getByTestId('battle-side-0'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Side selection is closed for this battle.',
    );
    expect(screen.getByTestId('battle-side-0')).toBeEnabled();

    await user.click(screen.getByTestId('battle-side-1'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You have already chosen the other side.',
    );
    expect(screen.getByTestId('battle-side-1')).toBeEnabled();

    await user.click(screen.getByTestId('battle-side-1'));
    await waitFor(() =>
      expect(screen.getByTestId('battle-side-1')).toHaveAttribute('aria-pressed', 'true'),
    );
    expect(screen.getByTestId('battle-side-1')).toHaveTextContent('Locked in');
    expect(screen.getByTestId('battle-side-0')).toBeDisabled();
    expect(screen.getByTestId('battle-side-1')).toBeDisabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(battleSideRequests(mockApi)).toEqual([
      { block_id: 'battle-1', side: 0 },
      { block_id: 'battle-1', side: 1 },
      { block_id: 'battle-1', side: 1 },
    ]);
    const session = mockApi.sessions[0];
    expect(session.revision).toBe(3);
    expect(session.battles['battle-1'].participants).toEqual([
      { participant_id: 'par-1', display_name: 'Asha', side: 1, total: 0 },
    ]);

    // Host starts the battle: the 3-second get-ready countdown comes from the
    // server's remaining_ms and keeps showing the locked side.
    vi.useFakeTimers();
    session.blocks[0].state = 'ready';
    session.battles['battle-1'].phase = 'ready';
    session.battles['battle-1'].remaining_ms = 3000;
    session.revision = 4;
    act(() => socket.emit(mockApi.publicState('s-battle')));

    expect(screen.getByTestId('battle-ready')).toBeInTheDocument();
    expect(screen.getByTestId('battle-ready')).toHaveTextContent('READY...');
    expect(screen.getByTestId('battle-ready')).toHaveTextContent('🐙');
    expect(screen.getByTestId('battle-phase')).toHaveTextContent('Get ready');
    expect(screen.getByTestId('battle-countdown-number')).toHaveTextContent('3');
    expect(screen.getByTestId('battle-locked-side')).toHaveTextContent('🐙 Side B locked in');
    expect(screen.getByText('seconds')).toBeInTheDocument();
    expect(screen.queryByLabelText('Battle scores')).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('battle-countdown-number')).toHaveTextContent('2');
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('battle-countdown-number')).toHaveTextContent('1');
    vi.useRealTimers();
  });

  it('restores side and accepted total, hides opponent scores, pauses/resumes, reconnects, and shows the winner', async () => {
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-restore',
          experience_title: 'Clash of Elements',
          status: 'live',
          join_code: 'ELEM23',
          revision: 6,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'active',
              config: { title: 'Fire vs Ice', emojis: ['🔥', '❄️'] },
              battle: {
                phase: 'active',
                remaining_ms: 20000,
                participants: [
                  { participant_id: 'par-1', side: 0, total: 12 },
                  { participant_id: 'par-2', side: 1, total: 9 },
                ],
              },
            },
          ],
          participants: [
            { id: 'par-1', display_name: 'Asha' },
            { id: 'par-2', display_name: 'Bob' },
          ],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-restore', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Fire vs Ice' });
    expect(screen.getByTestId('battle-active')).toBeInTheDocument();
    expect(screen.getByTestId('battle-phase')).toHaveTextContent('Battle live');
    expect(screen.getByText('YOU ARE 🔥')).toBeInTheDocument();
    expect(screen.getByText('🔥 Side A')).toBeInTheDocument();
    expect(screen.getByTestId('battle-tap')).toHaveTextContent('TAP!');
    expect(screen.getByTestId('battle-tap')).toHaveTextContent('🔥');
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('12');
    expect(screen.queryByLabelText('Battle scores')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-score-value-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-tap-score-1')).not.toBeInTheDocument();
    expect(screen.queryByText('9')).not.toBeInTheDocument();
    expect(screen.getByTestId('battle-time-left')).toHaveTextContent('20');
    expect(screen.getByTestId('battle-tap')).toBeEnabled();
    expect(screen.getByTestId('battle-super')).toHaveTextContent('SUPER 0%');
    expect(screen.queryByTestId('battle-side-0')).not.toBeInTheDocument();

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-restore')));

    // A reconnect snapshot restores a newer accepted total and live server totals.
    const session = mockApi.sessions[0];
    const battle = session.battles['battle-1'];
    battle.participants[0].total = 15;
    battle.totals = [15, 9];
    session.revision = 7;
    vi.useFakeTimers();
    act(() => socket.serverClose());
    expect(screen.getByText('Reconnecting live updates…')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    const reconnected = MockWebSocket.latest();
    act(() => reconnected.open());
    act(() => reconnected.emit(mockApi.publicState('s-restore')));
    vi.useRealTimers();
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('15');
    expect(screen.queryByTestId('battle-score-value-0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-score-value-1')).not.toBeInTheDocument();
    expect(screen.queryByText('9')).not.toBeInTheDocument();

    // Paused: taps are disabled and the paused banner stays visible.
    session.status = 'paused';
    battle.remaining_ms = 18000;
    session.revision = 8;
    act(() => reconnected.emit(mockApi.publicState('s-restore')));
    expect(screen.getByText('Session paused')).toBeInTheDocument();
    expect(screen.getByTestId('battle-phase')).toHaveTextContent('Paused');
    expect(screen.getByTestId('battle-tap')).toBeDisabled();
    expect(screen.getByTestId('battle-tap')).toHaveTextContent('Paused');
    expect(screen.queryByTestId('battle-super')).not.toBeInTheDocument();
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('15');

    // Resume restores the active tap button from the server snapshot.
    session.status = 'live';
    battle.remaining_ms = 18000;
    session.revision = 9;
    act(() => reconnected.emit(mockApi.publicState('s-restore')));
    expect(screen.queryByText('Session paused')).not.toBeInTheDocument();
    expect(screen.getByTestId('battle-phase')).toHaveTextContent('Battle live');
    expect(screen.getByTestId('battle-tap')).toBeEnabled();
    expect(screen.getByTestId('battle-time-left')).toHaveTextContent('18');

    // Finalized: winning side, final score and the participant's own taps.
    session.blocks[0].state = 'finalized';
    session.revision = 10;
    act(() => reconnected.emit(mockApi.publicState('s-restore')));
    expect(screen.getByTestId('battle-result')).toBeInTheDocument();
    expect(screen.getByTestId('battle-phase')).toHaveTextContent('Final result');
    expect(screen.getByTestId('battle-winner')).toHaveTextContent('🔥 wins!');
    expect(screen.getByTestId('battle-final-own')).toHaveTextContent('You backed 🔥 · 15 taps');
    expect(screen.queryByTestId('battle-final-score')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-score-value-0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-score-value-1')).not.toBeInTheDocument();
    expect(screen.queryByText('9')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-tap')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-super')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /rematch/i })).not.toBeInTheDocument();
  });

  it('batches taps into one running total every 500 ms and sends a final total when time ends', async () => {
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-tap',
          experience_title: 'Tap Battle',
          status: 'live',
          join_code: 'TAP234',
          revision: 3,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Tap Frenzy', emojis: ['🐸', '🦊'] },
              battle: {
                phase: 'open',
                remaining_ms: null,
                participants: [
                  { participant_id: 'par-1', side: 0, total: 0 },
                  { participant_id: 'par-2', side: 1, total: 2 },
                ],
              },
            },
          ],
          participants: [
            { id: 'par-1', display_name: 'Asha' },
            { id: 'par-2', display_name: 'Bob' },
          ],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-tap', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Tap Frenzy' });
    expect(screen.getByTestId('battle-side-0')).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());

    const session = mockApi.sessions[0];
    const battle = session.battles['battle-1'];
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });
    vi.useFakeTimers();
    session.blocks[0].state = 'active';
    battle.phase = 'active';
    battle.remaining_ms = 20000;
    session.revision = 4;
    act(() => socket.emit(mockApi.publicState('s-tap')));

    const tap = screen.getByTestId('battle-tap');
    expect(tap).toBeEnabled();
    expect(tap).toHaveTextContent('TAP!');
    expect(screen.getByTestId('battle-time-left')).toHaveTextContent('20');
    expect(screen.queryByTestId('battle-score-value-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-tap-score-1')).not.toBeInTheDocument();
    expect(screen.queryByText('2')).not.toBeInTheDocument();

    fireEvent.click(tap);
    fireEvent.click(tap);
    fireEvent.click(tap);
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('3');
    const plusPool = screen.getAllByTestId('battle-plus');
    expect(plusPool).toHaveLength(12);
    expect(plusPool.every((plus) => plus.textContent === '+1')).toBe(true);
    expect(plusPool.filter((plus) => plus.getAttribute('data-active') === 'true')).toHaveLength(3);
    expect(screen.getByTestId('battle-super')).toHaveTextContent('SUPER 10%');
    expect(screen.getByTestId('battle-super')).toBeDisabled();
    expect(vibrate.mock.calls).toEqual([[10], [10], [10]]);
    expect(battleTotalRequests(mockApi)).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(499);
    });
    expect(battleTotalRequests(mockApi)).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(battleTotalRequests(mockApi)).toEqual([{ block_id: 'battle-1', total: 3 }]);
    expect(battle.participants[0].total).toBe(3);

    fireEvent.click(tap);
    fireEvent.click(tap);
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('5');
    expect(vibrate).toHaveBeenCalledTimes(5);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(battleTotalRequests(mockApi)).toEqual([
      { block_id: 'battle-1', total: 3 },
      { block_id: 'battle-1', total: 5 },
    ]);
    expect(battle.participants[0].total).toBe(5);

    // A fresh server snapshot shortens the remaining round. Taps after the
    // last 500 ms tick are flushed immediately when time reaches zero.
    battle.remaining_ms = 900;
    session.revision = 5;
    act(() => socket.emit(mockApi.publicState('s-tap')));
    expect(screen.getByTestId('battle-time-left')).toHaveTextContent('1');
    fireEvent.click(tap);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(battleTotalRequests(mockApi)).toHaveLength(3);
    expect(battleTotalRequests(mockApi)[2]).toEqual({ block_id: 'battle-1', total: 6 });
    fireEvent.click(tap);
    fireEvent.click(tap);
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('8');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(399);
    });
    expect(battleTotalRequests(mockApi)).toHaveLength(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(battleTotalRequests(mockApi)).toHaveLength(4);
    expect(battleTotalRequests(mockApi)[3]).toEqual({ block_id: 'battle-1', total: 8 });
    expect(battle.participants[0].total).toBe(8);
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('8');
    expect(screen.getByTestId('battle-phase')).toHaveTextContent("Time's up");
    expect(screen.getByTestId('battle-tap')).toBeDisabled();
    expect(screen.getByTestId('battle-tap')).toHaveTextContent('TIME!');
    expect(screen.queryByTestId('battle-super')).not.toBeInTheDocument();
    expect(vibrate).toHaveBeenCalledTimes(8);
    fireEvent.click(screen.getByTestId('battle-tap'));
    expect(vibrate).toHaveBeenCalledTimes(8);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(battleTotalRequests(mockApi)).toHaveLength(4);
    vi.useRealTimers();
  });

  it('fills the SUPER bar on real taps, adds +10 once, and only allows it during the round', async () => {
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-super',
          experience_title: 'Super Battle',
          status: 'live',
          join_code: 'SUP234',
          revision: 3,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Super Tap', emojis: ['🐝', '🐞'] },
              battle: {
                phase: 'open',
                remaining_ms: null,
                participants: [
                  { participant_id: 'par-1', side: 0, total: 0 },
                  { participant_id: 'par-2', side: 1, total: 4 },
                ],
              },
            },
          ],
          participants: [
            { id: 'par-1', display_name: 'Asha' },
            { id: 'par-2', display_name: 'Bob' },
          ],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-super', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Super Tap' });
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());

    const session = mockApi.sessions[0];
    const battle = session.battles['battle-1'];
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });
    vi.useFakeTimers();
    session.blocks[0].state = 'active';
    battle.phase = 'active';
    battle.remaining_ms = 20000;
    session.revision = 4;
    act(() => socket.emit(mockApi.publicState('s-super')));

    const tap = screen.getByTestId('battle-tap');
    const superButton = () => screen.getByTestId('battle-super');
    expect(tap).toHaveTextContent('TAP!');
    expect(tap).toHaveTextContent('🐝');
    expect(screen.queryByText('4')).not.toBeInTheDocument();
    expect(superButton()).toBeDisabled();
    expect(superButton()).toHaveTextContent('SUPER 0%');
    expect(superButton()).toHaveAttribute('data-ready', 'false');

    for (let index = 0; index < 29; index += 1) {
      fireEvent.click(tap);
    }
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('29');
    expect(superButton()).toBeDisabled();
    expect(superButton()).toHaveTextContent('SUPER 99%');

    fireEvent.click(tap);
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('30');
    expect(superButton()).toBeEnabled();
    expect(superButton()).toHaveTextContent('SUPER! +10');
    expect(superButton()).toHaveAttribute('data-ready', 'true');
    expect(superButton()).toHaveClass('battle-super-ready');
    const plusPool = screen.getAllByTestId('battle-plus');
    expect(plusPool).toHaveLength(12);
    expect(plusPool.filter((plus) => plus.getAttribute('data-active') === 'true')).toHaveLength(12);

    fireEvent.click(superButton());
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('40');
    expect(superButton()).toBeDisabled();
    expect(superButton()).toHaveTextContent('SUPER 0%');
    expect(superButton()).toHaveAttribute('data-ready', 'false');
    expect(screen.getByTestId('battle-super-flash')).toHaveTextContent('SUPER!');
    expect(screen.getAllByTestId('battle-plus')).toHaveLength(12);
    expect(vibrate).toHaveBeenCalledTimes(31);

    fireEvent.click(superButton());
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('40');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(battleTotalRequests(mockApi)).toEqual([{ block_id: 'battle-1', total: 40 }]);
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('40');
    expect(screen.getByTestId('battle-super-flash')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(screen.queryByTestId('battle-super-flash')).not.toBeInTheDocument();

    session.blocks[0].state = 'finalized';
    session.revision = 5;
    act(() => socket.emit(mockApi.publicState('s-super')));
    expect(screen.getByTestId('battle-result')).toBeInTheDocument();
    expect(screen.queryByTestId('battle-super')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-tap')).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('shows a tie, respects reduced motion, and blocks zoom, text selection, and long-press menus', async () => {
    stubReducedMotion(true);
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-tie',
          experience_title: 'Tie Battle',
          status: 'live',
          join_code: 'TIE234',
          revision: 4,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'active',
              config: { title: 'Even Match', emojis: ['⭐', '🌙'] },
              battle: {
                phase: 'active',
                remaining_ms: 15000,
                participants: [
                  { participant_id: 'par-1', side: 0, total: 1 },
                  { participant_id: 'par-2', side: 1, total: 1 },
                ],
              },
            },
          ],
          participants: [
            { id: 'par-1', display_name: 'Asha' },
            { id: 'par-2', display_name: 'Bob' },
          ],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-tie', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Even Match' });
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    const tap = screen.getByTestId('battle-tap');
    expect(tap).toHaveClass('select-none', 'touch-none', 'motion-reduce:transition-none');
    const style = tap.getAttribute('style') ?? '';
    expect(style).toContain('touch-action: none');
    expect(style).toContain('user-select: none');
    const battleCss =
      document.querySelector('[data-testid="participant-battle"] style')?.textContent ?? '';
    expect(battleCss).toContain('touch-action: none');
    expect(battleCss).toContain('user-select: none');
    expect(battleCss).toContain('-webkit-user-select: none');
    expect(battleCss).toContain('-webkit-touch-callout: none');

    const contextMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    const dispatchResult = tap.dispatchEvent(contextMenu);
    expect(contextMenu.defaultPrevented).toBe(true);
    expect(dispatchResult).toBe(false);

    fireEvent.click(tap);
    expect(screen.getByTestId('battle-own-total')).toHaveTextContent('2');
    expect(screen.getByTestId('battle-super')).not.toHaveClass('battle-super-ready');
    expect(screen.queryByTestId('battle-plus-layer')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId('battle-plus')).toHaveLength(0);

    const session = mockApi.sessions[0];
    session.blocks[0].state = 'finalized';
    session.battles['battle-1'].participants[0].total = 1;
    session.battles['battle-1'].totals = [1, 1];
    session.revision = 5;
    act(() => socket.emit(mockApi.publicState('s-tie')));
    expect(screen.getByTestId('battle-result')).toBeInTheDocument();
    expect(screen.getByTestId('battle-winner')).toHaveTextContent("It's a tie!");
    expect(screen.queryByTestId('battle-final-score')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-score-value-0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-score-value-1')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /rematch/i })).not.toBeInTheDocument();
  });

  it('lets a participant without a side watch the round and final result', async () => {
    const mockApi = new MockApi({
      sessions: [
        {
          id: 's-watch',
          experience_title: 'Watch Party',
          status: 'live',
          join_code: 'WATCH2',
          revision: 3,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'active',
              config: { title: 'Rivals', emojis: ['🐯', '🦁'] },
              battle: {
                phase: 'active',
                remaining_ms: 10000,
                participants: [{ participant_id: 'par-2', side: 1, total: 4 }],
              },
            },
          ],
          participants: [
            { id: 'par-1', display_name: 'Asha' },
            { id: 'par-2', display_name: 'Bob' },
          ],
        },
      ],
    });
    seedParticipantCookie(mockApi, 's-watch', { id: 'par-1', display_name: 'Asha' });
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByTestId('battle-no-side');
    expect(screen.getByTestId('battle-no-side')).toHaveTextContent("You're watching this one");
    expect(screen.queryByTestId('battle-tap')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-super')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Battle scores')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-score-value-0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-score-value-1')).not.toBeInTheDocument();
    expect(screen.queryByText('4')).not.toBeInTheDocument();

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    const session = mockApi.sessions[0];
    session.blocks[0].state = 'finalized';
    session.revision = 4;
    act(() => socket.emit(mockApi.publicState('s-watch')));
    expect(screen.getByTestId('battle-result')).toBeInTheDocument();
    expect(screen.getByTestId('battle-winner')).toHaveTextContent('🦁 wins!');
    expect(screen.queryByTestId('battle-final-own')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-final-score')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-score-value-0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-score-value-1')).not.toBeInTheDocument();
    expect(screen.queryByText('4')).not.toBeInTheDocument();
  });
});
