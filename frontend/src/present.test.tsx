import { act, screen, waitFor, within } from '@testing-library/react';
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

function pollResultRow(container: HTMLElement, option: string): HTMLElement {
  const row = within(container).getByText(option).closest('li');
  if (!row) {
    throw new Error(`No poll result row for ${option}`);
  }
  return row;
}

describe('Present screen', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
    MockWebSocket.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearCsrfTokenCache();
  });

  it('shows the join code and QR first, then follows public snapshots through lobby, live, paused and ended', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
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
            {
              id: 'b2',
              type: 'poll',
              position: 1,
              config: { question: 'Ready?', options: ['Yes', 'No'] },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s1/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('K7M2QX'),
    );
    expect(screen.getByText('http://localhost:3000/s/K7M2QX')).toBeInTheDocument();
    const qr = screen.getByRole('img', { name: 'QR code for http://localhost:3000/s/K7M2QX' });
    expect(qr.querySelector('svg')).not.toBeNull();
    expect(screen.getByText('Connecting to the live session…')).toBeInTheDocument();
    expect(
      mockApi.requests.some(
        (request) => request.method === 'GET' && request.path === '/api/v1/sessions/s1/present',
      ),
    ).toBe(true);

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    expect(socket.url).toBe('ws://localhost:3000/ws/v1/public/s1');

    act(() => socket.open());
    const lobby = mockApi.publicState('s1');
    expect(lobby.revision).toBe(0);
    expect(lobby.status).toBe('lobby');
    act(() => socket.emit(lobby));

    expect(screen.getByRole('heading', { level: 1, name: 'Morning Warmup' })).toBeInTheDocument();
    expect(screen.getByText(/Waiting for the host to begin/)).toBeInTheDocument();
    expect(screen.getByTestId('session-status')).toHaveTextContent('Lobby');
    expect(screen.getByTestId('present-join-code')).toHaveTextContent('K7M2QX');

    // Host starts the session: welcome block becomes current and opens.
    const session = mockApi.sessions[0];
    session.status = 'live';
    session.current_block_id = 'b1';
    session.blocks[0].state = 'open';
    session.revision = 1;
    const live = mockApi.publicState('s1');
    act(() => socket.emit(live));

    expect(screen.getByRole('heading', { level: 2, name: 'Welcome aboard' })).toBeInTheDocument();
    expect(screen.getByText('Hello there')).toBeInTheDocument();
    expect(screen.getByTestId('session-status')).toHaveTextContent('Live');
    expect(document.querySelector('[data-block-type="welcome"]')).toHaveClass(
      'block-enter',
      'bg-[#15102B]',
      'text-white',
    );
    expect(screen.queryByText(/Waiting for the host to begin/)).not.toBeInTheDocument();

    // Stale revision is ignored.
    act(() => socket.emit(lobby));
    expect(screen.getByRole('heading', { level: 2, name: 'Welcome aboard' })).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for the host to begin/)).not.toBeInTheDocument();

    // Equal revision is accepted (presence/an updates at the same revision).
    session.status = 'paused';
    const paused = mockApi.publicState('s1');
    expect(paused.revision).toBe(1);
    act(() => socket.emit(paused));
    expect(screen.getByText('Session paused')).toBeInTheDocument();
    expect(screen.getByTestId('session-status')).toHaveTextContent('Paused');
    expect(screen.getByRole('heading', { level: 2, name: 'Welcome aboard' })).toBeInTheDocument();

    session.status = 'ended';
    session.revision = 2;
    const ended = mockApi.publicState('s1');
    act(() => socket.emit(ended));
    expect(screen.getByText('This session has ended.')).toBeInTheDocument();
    expect(screen.getByTestId('session-status')).toHaveTextContent('Ended');
    expect(screen.queryByText('Session paused')).not.toBeInTheDocument();
    expect(screen.getByTestId('present-join-code')).toHaveTextContent('K7M2QX');
    expect(screen.getByRole('img', { name: /QR code for/ })).toBeInTheDocument();

    // The public projection never leaks other blocks or tallies.
    expect(ended.current_block?.id).toBe('b1');
    expect(ended.distribution).toBeNull();
    expect(ended.own_submission).toBeNull();
  });

  it('shows a pending poll question without options, reveals results only while that poll is current, and drops them on advance', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 'p2',
          experience_title: 'Season Showdown',
          status: 'live',
          join_code: 'POLL23',
          revision: 1,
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
          poll_tallies: { 'poll-1': { Spring: 2, Summer: 1 } },
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/p2/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('POLL23'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    expect(socket.url).toBe('ws://localhost:3000/ws/v1/public/p2');
    act(() => socket.open());

    // Pending poll: question only, waiting message, no options, no counts.
    const pending = mockApi.publicState('p2');
    expect(pending.current_block).toEqual({
      id: 'poll-1',
      type: 'poll',
      position: 0,
      state: 'pending',
      config: { question: 'Favourite season?' },
    });
    expect(pending.submission_count).toBeNull();
    expect(pending.distribution).toBeNull();
    act(() => socket.emit(pending));

    expect(screen.getByText('Favourite season?')).toBeInTheDocument();
    expect(screen.getByTestId('poll-waiting')).toHaveTextContent('Waiting for the poll to open');
    expect(document.querySelector('[data-block-state="pending"]')).not.toBeNull();
    expect(screen.queryByText('Spring')).not.toBeInTheDocument();
    expect(screen.queryByText('Summer')).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Poll options' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('submission-count')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);

    // Open poll: options and "N votes in" appear, still no distribution.
    const session = mockApi.sessions[0];
    session.blocks[0].state = 'open';
    session.revision = 2;
    const open = mockApi.publicState('p2');
    expect(open.current_block?.state).toBe('open');
    expect(open.current_block?.config).toEqual({
      question: 'Favourite season?',
      options: ['Spring', 'Summer'],
    });
    expect(open.submission_count).toBe(3);
    expect(open.distribution).toBeNull();
    act(() => socket.emit(open));

    expect(screen.getByText('Voting is open')).toBeInTheDocument();
    expect(document.querySelector('[data-block-type="poll"]')).toHaveClass(
      'block-enter',
      'bg-[#15102B]',
      'text-white',
    );
    const optionList = screen.getByRole('list', { name: 'Poll options' });
    expect(within(optionList).getByText('Spring')).toBeInTheDocument();
    expect(within(optionList).getByText('Summer')).toBeInTheDocument();
    expect(screen.getByTestId('submission-count')).toHaveTextContent('3 votes in');
    expect(screen.queryByTestId('poll-waiting')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-bars')).not.toBeInTheDocument();
    expect(screen.queryByText(/67%/)).not.toBeInTheDocument();
    expect(screen.queryByText(/33%/)).not.toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);

    // A stale pending snapshot does not roll the view back.
    act(() => socket.emit(pending));
    expect(screen.getByText('Voting is open')).toBeInTheDocument();
    expect(within(optionList).getByText('Spring')).toBeInTheDocument();
    expect(screen.queryByTestId('poll-waiting')).not.toBeInTheDocument();

    // Closed poll: still shows options and count, no distribution.
    session.blocks[0].state = 'closed';
    session.revision = 3;
    const closed = mockApi.publicState('p2');
    expect(closed.current_block?.state).toBe('closed');
    expect(closed.distribution).toBeNull();
    act(() => socket.emit(closed));
    expect(screen.getByText('Voting is closed')).toBeInTheDocument();
    expect(screen.getByTestId('submission-count')).toHaveTextContent('3 votes in');
    expect(
      within(screen.getByRole('list', { name: 'Poll options' })).getByText('Spring'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();

    // Revealed poll: distribution bars appear while this poll is current.
    session.blocks[0].state = 'revealed';
    session.revision = 4;
    const revealed = mockApi.publicState('p2');
    expect(revealed.current_block?.state).toBe('revealed');
    expect(revealed.distribution).toEqual({
      counts: { Spring: 2, Summer: 1 },
      total: 3,
    });
    expect(revealed.submission_count).toBe(3);

    // Reveal countdown: no results, bars or confetti until 3-2-1 finishes.
    vi.useFakeTimers();
    act(() => socket.emit(revealed));
    expect(screen.getByText('Results are in')).toBeInTheDocument();
    expect(screen.getByTestId('reveal-countdown')).toHaveTextContent('Results in');
    expect(screen.getByTestId('reveal-countdown-number')).toHaveTextContent('3');
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-bars')).not.toBeInTheDocument();
    expect(screen.queryByText(/67%/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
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
    expect(within(results).getByText('Spring')).toBeInTheDocument();
    expect(within(results).getByText(/67%/)).toBeInTheDocument();
    expect(within(results).getByText('Summer')).toBeInTheDocument();
    expect(within(results).getByText(/33%/)).toBeInTheDocument();
    expect(within(results).getByRole('list', { name: 'Revealed results' })).toBeInTheDocument();
    const springRow = pollResultRow(results, 'Spring');
    expect(springRow).toHaveAttribute('data-winner', 'true');
    expect(within(springRow).getByText('Winner')).toBeInTheDocument();
    const summerRow = pollResultRow(results, 'Summer');
    expect(summerRow).not.toHaveAttribute('data-winner');
    expect(screen.getByTestId('reveal-confetti')).toBeInTheDocument();
    const fills = document.querySelectorAll<HTMLElement>('.poll-bar-fill');
    expect(fills).toHaveLength(2);
    expect(fills[0]).toHaveClass('poll-bar-fill-race');
    expect(fills[1]).toHaveClass('poll-bar-fill-race');
    expect(fills[0].style.transform).toContain('scaleX(0.67)');
    expect(fills[1].style.transform).toContain('scaleX(0.33)');
    expect(screen.getByTestId('submission-count')).toHaveTextContent('3 votes in');
    expect(screen.queryAllByRole('button')).toHaveLength(0);

    // Host advances to the content block: results disappear with the poll.
    session.current_block_id = 'content-1';
    session.blocks[1].state = 'open';
    session.revision = 5;
    const advanced = mockApi.publicState('p2');
    expect(advanced.current_block_id).toBe('content-1');
    expect(advanced.current_block?.type).toBe('content');
    expect(advanced.distribution).toBeNull();
    expect(advanced.submission_count).toBeNull();
    act(() => socket.emit(advanced));

    expect(
      screen.getByRole('heading', { level: 2, name: 'Thanks for playing' }),
    ).toBeInTheDocument();
    expect(screen.getByText('See you next time.')).toBeInTheDocument();
    expect(document.querySelector('[data-block-type="content"]')).toHaveClass(
      'block-enter',
      'bg-[#15102B]',
      'text-white',
    );
    expect(screen.queryByText('Favourite season?')).not.toBeInTheDocument();
    expect(screen.queryByText('Spring')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(screen.queryByTestId('poll-bars')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
    expect(screen.queryByTestId('submission-count')).not.toBeInTheDocument();

    // Even a late revealed snapshot is ignored after advancing.
    act(() => socket.emit(revealed));
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Thanks for playing' }),
    ).toBeInTheDocument();

    // Moving back to the revealed poll shows its results again while current,
    // without replaying the live reveal countdown or confetti.
    session.current_block_id = 'poll-1';
    session.blocks[1].state = 'closed';
    session.revision = 6;
    act(() => socket.emit(mockApi.publicState('p2')));
    expect(screen.getByTestId('poll-results')).toBeInTheDocument();
    expect(screen.getByText('Results are in')).toBeInTheDocument();
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.poll-bar-fill-race')).toHaveLength(0);
    expect(screen.getByTestId('submission-count')).toHaveTextContent('3 votes in');
  });

  it('shows a load error for unknown sessions', async () => {
    const mockApi = new MockApi({ user: makeUser() });
    installGlobals(mockApi);
    renderApp(['/sessions/missing/present']);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Session not found.');
    expect(
      within(alert).getByRole('link', { name: 'Back to dashboard' }).getAttribute('href'),
    ).toBe('/dashboard');
  });
});
