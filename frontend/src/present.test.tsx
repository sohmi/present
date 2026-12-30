import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearCsrfTokenCache } from './lib/api';
import { REVEAL_COUNTDOWN_STEP_MS } from './lib/pollReveal';
import { FakeAudioContext } from './test/fakeAudio';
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

function stubAudioContext(): void {
  FakeAudioContext.reset();
  vi.stubGlobal('AudioContext', FakeAudioContext);
}

function enableSound(): FakeAudioContext {
  const toggle = screen.getByRole('button', { name: 'Sound on' });
  fireEvent.click(toggle);
  expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument();
  return FakeAudioContext.latest();
}

function expectOnlyPresentButton(): HTMLElement {
  const toggle = screen.getByTestId('present-sound-toggle');
  expect(screen.getAllByRole('button')).toEqual([toggle]);
  return toggle;
}

describe('Present screen', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
    MockWebSocket.reset();
    FakeAudioContext.reset();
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
    expect(screen.getByTestId('present-screen')).toHaveClass('bg-[#15102B]', 'text-white');
    expect(screen.getByTestId('present-connecting')).toHaveClass('block-enter');
    expect(screen.getByText('Connecting to the live session…')).toHaveClass('text-white');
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
    expect(screen.getByTestId('present-lobby')).toHaveClass('block-enter');
    expect(screen.getByTestId('present-join-card')).toHaveClass(
      'border-[#D7A8FF]/60',
      'bg-white/[0.06]',
    );
    expect(screen.getByTestId('present-join-code')).toHaveTextContent('K7M2QX');
    expect(screen.getByTestId('present-join-code')).toHaveClass('text-[#FFD23F]');
    expect(screen.getByTestId('present-player-count')).toHaveTextContent('0 players in');
    expect(screen.getByTestId('present-player-count')).not.toHaveClass('lobby-count-bounce');
    expect(screen.queryByTestId('present-header-join')).not.toBeInTheDocument();

    // Host starts the session without a current block yet: the waiting screen is dark too.
    const session = mockApi.sessions[0];
    session.status = 'live';
    session.revision = 1;
    act(() => socket.emit(mockApi.publicState('s1')));
    expect(screen.getByText('Nothing on screen yet')).toBeInTheDocument();
    expect(screen.getByTestId('present-nothing-yet')).toHaveClass('block-enter');
    expect(screen.getByText('Nothing on screen yet')).toHaveClass('text-white');
    expect(screen.getByTestId('present-header-join')).toHaveClass('bg-white/[0.06]', 'text-white');
    expect(screen.getByTestId('present-join-code')).toHaveClass('text-[#FFD23F]');

    // Welcome block becomes current and opens.
    session.current_block_id = 'b1';
    session.blocks[0].state = 'open';
    session.revision = 2;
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
    expect(paused.revision).toBe(2);
    act(() => socket.emit(paused));
    expect(screen.getByText('Session paused')).toBeInTheDocument();
    expect(screen.getByTestId('session-status')).toHaveTextContent('Paused');
    expect(screen.getByRole('heading', { level: 2, name: 'Welcome aboard' })).toBeInTheDocument();

    session.status = 'ended';
    session.revision = 3;
    const ended = mockApi.publicState('s1');
    act(() => socket.emit(ended));
    expect(screen.getByTestId('present-ended')).toHaveClass('block-enter');
    expect(screen.getByText('This session has ended.')).toHaveClass('text-white');
    expect(screen.getByTestId('session-status')).toHaveTextContent('Ended');
    expect(screen.queryByText('Session paused')).not.toBeInTheDocument();
    expect(screen.getByTestId('present-screen')).toHaveClass('bg-[#15102B]', 'text-white');
    expect(screen.getByTestId('present-join-code')).toHaveTextContent('K7M2QX');
    expect(screen.getByTestId('present-join-code')).toHaveClass('text-[#FFD23F]');
    expect(screen.getByTestId('present-header-join')).toHaveClass('bg-white/[0.06]', 'text-white');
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
    expectOnlyPresentButton();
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
    expectOnlyPresentButton();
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
    expectOnlyPresentButton();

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

  it('shows the emoji battle sides and tug-of-war bar, counts down get ready, and highlights the last five seconds', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 'b1',
          experience_title: 'Emoji Showdown',
          status: 'live',
          join_code: 'BATTLE',
          revision: 1,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Frogs vs Octopuses', emojis: ['🐸', '🐙'] },
              battle: {
                phase: 'open',
                remaining_ms: null,
                totals: [0, 0],
                participant_counts: [0, 0],
              },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/b1/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('BATTLE'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('b1')));

    const stage = screen.getByTestId('present-battle');
    expect(stage).toHaveClass('block-enter', 'bg-[#15102B]', 'text-white');
    expect(stage).toHaveAttribute('data-block-type', 'emoji_battle');
    expect(stage).toHaveAttribute('data-phase', 'open');
    expect(
      screen.getByRole('heading', { level: 2, name: 'Frogs vs Octopuses' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('present-battle-side-0')).toHaveTextContent('🐸');
    expect(screen.getByTestId('present-battle-side-1')).toHaveTextContent('🐙');
    expect(screen.getByTestId('present-battle-score-0')).toHaveTextContent('0');
    expect(screen.getByTestId('present-battle-score-1')).toHaveTextContent('0');
    expect(screen.getByTestId('present-battle-waiting')).toHaveTextContent('VS');
    expect(screen.getByTestId('present-battle-waiting')).toHaveTextContent('Pick your side!');
    expect(screen.getByTestId('present-battle-split')).toHaveAttribute('data-split', '50.00');
    expect(screen.getByTestId('present-battle-split').style.left).toBe('50%');
    expect(parseFloat(screen.getByTestId('present-battle-hp-fill-0').style.width)).toBeCloseTo(100);
    expect(parseFloat(screen.getByTestId('present-battle-hp-fill-1').style.width)).toBeCloseTo(100);
    expect(screen.getAllByTestId('present-battle-fx')).toHaveLength(60);

    const session = mockApi.sessions[0];
    const battle = session.battles['battle-1'];
    vi.useFakeTimers();
    session.blocks[0].state = 'ready';
    battle.phase = 'ready';
    battle.remaining_ms = 3000;
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('b1')));

    expect(screen.getByTestId('present-battle-ready')).toHaveTextContent('Get ready');
    expect(screen.getByTestId('present-battle-countdown')).toHaveTextContent('3');
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('present-battle-countdown')).toHaveTextContent('2');
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('present-battle-countdown')).toHaveTextContent('1');

    session.blocks[0].state = 'active';
    battle.phase = 'active';
    battle.remaining_ms = 6000;
    battle.totals = [5, 3];
    battle.participant_counts = [2, 1];
    session.revision = 3;
    act(() => socket.emit(mockApi.publicState('b1')));

    expect(screen.getByTestId('present-battle-active')).toBeInTheDocument();
    expect(screen.getByTestId('present-battle-time-left')).toHaveTextContent('6');
    expect(screen.getByTestId('present-battle-time-left')).toHaveAttribute('data-urgent', 'false');
    expect(screen.getByTestId('present-battle-score-0')).toHaveTextContent('5');
    expect(screen.getByTestId('present-battle-score-1')).toHaveTextContent('3');
    expect(screen.getByTestId('present-battle-split')).toHaveAttribute('data-split', '54.00');
    expect(screen.getByTestId('present-battle-split').style.left).toBe('54%');
    expect(parseFloat(screen.getByTestId('present-battle-hp-fill-0').style.width)).toBeCloseTo(
      99.3333,
      2,
    );
    expect(parseFloat(screen.getByTestId('present-battle-hp-fill-1').style.width)).toBeCloseTo(
      98.8889,
      2,
    );
    expect(parseFloat(screen.getByTestId('present-battle-hp-trail-0').style.width)).toBeGreaterThan(
      parseFloat(screen.getByTestId('present-battle-hp-fill-0').style.width),
    );

    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('present-battle-time-left')).toHaveTextContent('5');
    expect(parseFloat(screen.getByTestId('present-battle-hp-trail-0').style.width)).toBeCloseTo(
      99.3333,
      2,
    );
    expect(screen.getByTestId('present-battle-time-left')).toHaveAttribute('data-urgent', 'true');
    expect(screen.getByTestId('present-battle-time-left')).toHaveClass(
      'text-[#FF5C8A]',
      'present-battle-urgent',
    );
    expect(screen.getByText('Final seconds!')).toBeInTheDocument();
    expect(screen.getByText('Tap now!')).toBeInTheDocument();

    battle.totals = [7, 3];
    battle.remaining_ms = 5000;
    session.revision = 4;
    act(() => socket.emit(mockApi.publicState('b1')));
    expect(screen.getByTestId('present-battle-split')).toHaveAttribute('data-split', '58.00');
    expect(screen.getByTestId('present-battle-split').style.left).toBe('58%');
    expect(parseFloat(screen.getByTestId('present-battle-hp-fill-1').style.width)).toBeCloseTo(
      98.4444,
      2,
    );
    expect(screen.getByTestId('present-battle-score-0')).toHaveTextContent('7');

    // Pausing freezes the public countdown and shows the session banner.
    session.status = 'paused';
    session.revision = 5;
    act(() => socket.emit(mockApi.publicState('b1')));
    expect(screen.getByText('Session paused')).toBeInTheDocument();
    expect(stage).toHaveAttribute('data-paused', 'true');
    expect(screen.getByTestId('present-battle-time-left')).toHaveTextContent('5');
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByTestId('present-battle-time-left')).toHaveTextContent('5');

    session.status = 'live';
    session.revision = 6;
    act(() => socket.emit(mockApi.publicState('b1')));
    expect(stage).toHaveAttribute('data-paused', 'false');
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('present-battle-time-left')).toHaveTextContent('4');

    battle.phase = 'grace';
    battle.remaining_ms = 1000;
    session.revision = 7;
    act(() => socket.emit(mockApi.publicState('b1')));
    expect(stage).toHaveAttribute('data-phase', 'grace');
    expect(screen.getByTestId('present-battle-active')).toHaveTextContent('TIME!');
    expect(screen.getByTestId('present-battle-time-left')).toHaveTextContent('1');
    expect(screen.getByTestId('present-battle-time-left')).toHaveAttribute('data-urgent', 'true');
    vi.useRealTimers();
  });

  it('celebrates the winning side with confetti and highlights the tug-of-war winner', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 'b2',
          experience_title: 'Emoji Showdown',
          status: 'live',
          join_code: 'WINNER',
          revision: 1,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Frogs vs Octopuses', emojis: ['🐸', '🐙'] },
              battle: {
                phase: 'open',
                remaining_ms: null,
                totals: [0, 0],
                participant_counts: [0, 0],
              },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/b2/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('WINNER'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('b2')));

    const session = mockApi.sessions[0];
    const battle = session.battles['battle-1'];
    session.blocks[0].state = 'finalized';
    battle.phase = 'finalized';
    battle.remaining_ms = 0;
    battle.totals = [12, 7];
    battle.participant_counts = [3, 2];
    battle.winner_side = 0;
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('b2')));

    expect(screen.getByTestId('present-battle-result')).toBeInTheDocument();
    expect(screen.getByTestId('present-battle-ko')).toHaveTextContent('K.O.!');
    expect(screen.getByTestId('present-battle-winner')).toHaveTextContent('🐸 wins!');
    expect(screen.getByTestId('present-battle-winner')).toHaveClass('reveal-winner-pop');
    expect(screen.getByTestId('present-battle-final-score')).toHaveTextContent('🐸 12 – 7 🐙');
    expect(screen.getByTestId('present-battle-score-0')).toHaveTextContent('12');
    expect(screen.getByTestId('present-battle-score-1')).toHaveTextContent('7');
    expect(screen.getByTestId('present-battle-side-0')).toHaveAttribute('data-winner', 'true');
    expect(screen.getByTestId('present-battle-side-0')).not.toHaveAttribute('data-fallen');
    expect(screen.getByTestId('present-battle-side-1')).not.toHaveAttribute('data-winner');
    expect(screen.getByTestId('present-battle-side-1')).toHaveAttribute('data-fallen', 'true');
    expect(
      within(screen.getByTestId('present-battle-side-0')).getByText('Winner'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('present-battle-crown-0')).toBeInTheDocument();
    expect(screen.queryByTestId('present-battle-crown-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('present-battle-split')).toHaveAttribute('data-split', '60.00');
    expect(screen.getByTestId('present-battle-split').style.left).toBe('60%');
    expect(parseFloat(screen.getByTestId('present-battle-hp-fill-0').style.width)).toBeCloseTo(
      98.963,
      2,
    );
    expect(screen.getByTestId('present-battle-hp-fill-1').style.width).toBe('0%');
    expect(screen.getByTestId('present-battle-emoji-rain')).toHaveTextContent('🐸');
    const confetti = screen.getByTestId('present-battle-confetti');
    expect(confetti).toHaveAttribute('aria-hidden', 'true');
    expect(confetti.querySelectorAll('.confetti-piece').length).toBeGreaterThan(0);
    expect(screen.queryByText("It's a tie!")).not.toBeInTheDocument();
  });

  it('handles ties and zero-tap battles without a winner or confetti', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 'b3',
          experience_title: 'Even Match',
          status: 'live',
          join_code: 'TIEBAT',
          revision: 1,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'finalized',
              config: { title: 'Stars vs Moons', emojis: ['⭐', '🌙'] },
              battle: {
                phase: 'finalized',
                remaining_ms: 0,
                totals: [5, 5],
                participant_counts: [2, 2],
                winner_side: null,
              },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/b3/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('TIEBAT'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('b3')));

    expect(screen.getByTestId('present-battle-big-word')).toHaveTextContent('TIME!');
    expect(screen.getByTestId('present-battle-winner')).toHaveTextContent("It's a tie!");
    expect(screen.getByTestId('present-battle-tie')).toHaveTextContent(
      'Both sides matched each other tap for tap.',
    );
    expect(screen.getByTestId('present-battle-final-score')).toHaveTextContent('⭐ 5 – 5 🌙');
    expect(screen.queryByTestId('present-battle-confetti')).not.toBeInTheDocument();
    expect(document.querySelector('[data-winner="true"]')).toBeNull();
    expect(screen.getByTestId('present-battle-side-0')).not.toHaveAttribute('data-fallen');
    expect(screen.getByTestId('present-battle-side-1')).not.toHaveAttribute('data-fallen');
    expect(screen.queryByTestId('present-battle-crown-0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('present-battle-crown-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('present-battle-split')).toHaveAttribute('data-split', '50.00');
    expect(screen.getByTestId('present-battle-split').style.left).toBe('50%');
    expect(parseFloat(screen.getByTestId('present-battle-hp-fill-0').style.width)).toBeCloseTo(
      98.8889,
      2,
    );
    expect(parseFloat(screen.getByTestId('present-battle-hp-fill-1').style.width)).toBeCloseTo(
      98.8889,
      2,
    );

    const session = mockApi.sessions[0];
    const battle = session.battles['battle-1'];
    battle.totals = [0, 0];
    battle.participant_counts = [0, 0];
    battle.winner_side = null;
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('b3')));

    expect(screen.getByTestId('present-battle-winner')).toHaveTextContent("It's a tie!");
    expect(screen.getByTestId('present-battle-no-taps')).toHaveTextContent(
      'No taps were cast on either side.',
    );
    expect(screen.queryByTestId('present-battle-tie')).not.toBeInTheDocument();
    expect(screen.getByTestId('present-battle-final-score')).toHaveTextContent('⭐ 0 – 0 🌙');
    expect(screen.getByTestId('present-battle-score-0')).toHaveTextContent('0');
    expect(screen.getByTestId('present-battle-score-1')).toHaveTextContent('0');
    expect(screen.getByTestId('present-battle-split')).toHaveAttribute('data-split', '50.00');
    expect(screen.getByTestId('present-battle-split').style.left).toBe('50%');
    expect(parseFloat(screen.getByTestId('present-battle-hp-fill-0').style.width)).toBeCloseTo(100);
    expect(parseFloat(screen.getByTestId('present-battle-hp-fill-1').style.width)).toBeCloseTo(100);
    expect(screen.queryByTestId('present-battle-confetti')).not.toBeInTheDocument();
  });

  it('respects reduced motion for confetti, last-seconds pulses, and tug transitions', async () => {
    stubReducedMotion(true);
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 'b4',
          experience_title: 'Calm Clash',
          status: 'live',
          join_code: 'CALM23',
          revision: 1,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Frogs vs Foxes', emojis: ['🐸', '🦊'] },
              battle: {
                phase: 'open',
                remaining_ms: null,
                totals: [0, 0],
                participant_counts: [0, 0],
              },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/b4/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('CALM23'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('b4')));

    const session = mockApi.sessions[0];
    const battle = session.battles['battle-1'];
    vi.useFakeTimers();
    session.blocks[0].state = 'active';
    battle.phase = 'active';
    battle.remaining_ms = 4000;
    battle.totals = [4, 2];
    battle.participant_counts = [2, 1];
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('b4')));

    const timeLeft = screen.getByTestId('present-battle-time-left');
    expect(timeLeft).toHaveTextContent('4');
    expect(timeLeft).toHaveAttribute('data-urgent', 'true');
    expect(timeLeft).toHaveClass('text-[#FF5C8A]');
    expect(timeLeft).not.toHaveClass('present-battle-urgent');
    expect(screen.getByText('Final seconds!')).toBeInTheDocument();
    expect(screen.getByTestId('present-battle-hp-fill-0')).toHaveClass(
      'motion-reduce:transition-none',
    );
    expect(screen.getByTestId('present-battle-hp-trail-0')).toHaveClass(
      'motion-reduce:transition-none',
    );
    expect(
      screen
        .getAllByTestId('present-battle-fx')
        .every((fx) => fx.getAttribute('data-kind') === 'idle'),
    ).toBe(true);
    expect(document.querySelector('.present-fighter-bob')).toBeNull();
    expect(document.querySelector('.present-arena-spin')).toBeNull();
    const battleCss =
      document.querySelector('[data-testid="present-battle"] style')?.textContent ?? '';
    expect(battleCss).toContain('prefers-reduced-motion: reduce');
    expect(battleCss).toContain('animation: none');
    expect(battleCss).toContain('transition: none');

    session.blocks[0].state = 'finalized';
    battle.phase = 'finalized';
    battle.remaining_ms = 0;
    battle.totals = [4, 9];
    battle.participant_counts = [2, 3];
    battle.winner_side = 1;
    session.revision = 3;
    act(() => socket.emit(mockApi.publicState('b4')));

    expect(screen.getByTestId('present-battle-winner')).toHaveTextContent('🦊 wins!');
    expect(screen.getByTestId('present-battle-winner')).not.toHaveClass('reveal-winner-pop');
    expect(screen.getByTestId('present-battle-final-score')).toHaveTextContent('🐸 4 – 9 🦊');
    expect(screen.getByTestId('present-battle-side-1')).toHaveAttribute('data-winner', 'true');
    expect(screen.getByTestId('present-battle-side-0')).toHaveAttribute('data-fallen', 'true');
    expect(screen.getByTestId('present-battle-crown-1')).toBeInTheDocument();
    expect(screen.getByTestId('present-battle-split')).toHaveAttribute('data-split', '40.00');
    expect(screen.getByTestId('present-battle-split').style.left).toBe('40%');
    expect(screen.getByTestId('present-battle-hp-fill-0').style.width).toBe('0%');
    expect(parseFloat(screen.getByTestId('present-battle-hp-fill-1').style.width)).toBeCloseTo(
      99.4074,
      2,
    );
    expect(screen.queryByTestId('present-battle-emoji-rain')).not.toBeInTheDocument();
    expect(screen.queryByTestId('present-battle-confetti')).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('spreads score increases into capped projectiles from a fixed pool and clamps HP and split', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's-arena-fx',
          experience_title: 'Projectile Arena',
          status: 'live',
          join_code: 'PROJ01',
          revision: 1,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Frogs vs Octopuses', emojis: ['🐸', '🐙'] },
              battle: {
                phase: 'open',
                remaining_ms: null,
                totals: [0, 0],
                participant_counts: [1, 1],
              },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s-arena-fx/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('PROJ01'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-arena-fx')));
    expect(screen.getAllByTestId('present-battle-fx')).toHaveLength(60);

    const session = mockApi.sessions[0];
    const battle = session.battles['battle-1'];
    vi.useFakeTimers();
    session.blocks[0].state = 'active';
    battle.phase = 'active';
    battle.remaining_ms = 20000;
    battle.totals = [500, 450];
    battle.participant_counts = [1, 1];
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('s-arena-fx')));

    expect(screen.getByTestId('present-battle-hp-fill-0').style.width).toBe('8%');
    expect(screen.getByTestId('present-battle-hp-fill-1').style.width).toBe('8%');
    expect(screen.getByTestId('present-battle-split')).toHaveAttribute('data-split', '54.21');
    expect(screen.getByTestId('present-battle-side-0')).toHaveAttribute('data-fx', 'lunge');
    expect(screen.getByTestId('present-battle-side-1')).toHaveAttribute('data-fx', 'lunge');

    act(() => vi.advanceTimersByTime(1));
    expect(document.querySelectorAll('[data-kind="projectile"][data-team="0"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-kind="projectile"][data-team="1"]')).toHaveLength(1);

    act(() => vi.advanceTimersByTime(416));
    expect(document.querySelectorAll('[data-kind="projectile"][data-team="0"]')).toHaveLength(6);
    expect(document.querySelectorAll('[data-kind="projectile"][data-team="1"]')).toHaveLength(6);
    expect(document.querySelectorAll('[data-kind="burst"]')).toHaveLength(0);

    act(() => vi.advanceTimersByTime(20));
    expect(document.querySelectorAll('[data-kind="burst"]')).toHaveLength(2);
    expect(document.querySelectorAll('[data-kind="projectile"][data-team="0"]')).toHaveLength(5);
    expect(document.querySelectorAll('[data-kind="projectile"][data-team="1"]')).toHaveLength(5);

    act(() => vi.advanceTimersByTime(1000));
    expect(
      screen
        .getAllByTestId('present-battle-fx')
        .every((fx) => fx.getAttribute('data-kind') === 'idle'),
    ).toBe(true);
    expect(screen.getAllByTestId('present-battle-fx')).toHaveLength(60);
    vi.useRealTimers();
  });

  it('announces a lead change at most once every three seconds and sequences TIME! into DRAW!', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's-arena-lead',
          experience_title: 'Lead Arena',
          status: 'live',
          join_code: 'LEAD01',
          revision: 1,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Frogs vs Octopuses', emojis: ['🐸', '🐙'] },
              battle: {
                phase: 'open',
                remaining_ms: null,
                totals: [0, 0],
                participant_counts: [1, 1],
              },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s-arena-lead/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('LEAD01'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-arena-lead')));
    const session = mockApi.sessions[0];
    const battle = session.battles['battle-1'];
    vi.useFakeTimers();

    session.blocks[0].state = 'active';
    battle.phase = 'active';
    battle.remaining_ms = 20000;
    battle.totals = [0, 0];
    battle.participant_counts = [1, 1];
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('s-arena-lead')));

    battle.totals = [1, 0];
    session.revision = 3;
    act(() => socket.emit(mockApi.publicState('s-arena-lead')));
    expect(screen.queryByTestId('present-battle-lead')).not.toBeInTheDocument();
    expect(screen.getByTestId('present-battle-side-0')).toHaveAttribute('data-fx', 'lunge');
    expect(screen.getByTestId('present-battle-side-1')).toHaveAttribute('data-fx', 'flinch');
    act(() => vi.advanceTimersByTime(600));

    battle.totals = [1, 2];
    session.revision = 4;
    act(() => socket.emit(mockApi.publicState('s-arena-lead')));
    expect(screen.getByTestId('present-battle-lead')).toHaveTextContent('🐙 TAKES THE LEAD!');
    expect(screen.getByTestId('present-battle-side-1')).toHaveAttribute('data-fx', 'attack');
    expect(screen.getByTestId('present-battle-side-0')).toHaveAttribute('data-fx', 'flinch');
    expect(screen.getByTestId('present-battle-arena')).toHaveClass('present-arena-shake');
    act(() => vi.advanceTimersByTime(1800));
    expect(screen.queryByTestId('present-battle-lead')).not.toBeInTheDocument();
    expect(screen.getByTestId('present-battle-arena')).not.toHaveClass('present-arena-shake');

    battle.totals = [3, 2];
    session.revision = 5;
    act(() => socket.emit(mockApi.publicState('s-arena-lead')));
    expect(screen.queryByTestId('present-battle-lead')).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(1500));
    battle.totals = [3, 4];
    session.revision = 6;
    act(() => socket.emit(mockApi.publicState('s-arena-lead')));
    expect(screen.getByTestId('present-battle-lead')).toHaveTextContent('🐙 TAKES THE LEAD!');

    session.blocks[0].state = 'finalized';
    battle.phase = 'finalized';
    battle.remaining_ms = 0;
    battle.totals = [4, 4];
    battle.winner_side = null;
    session.revision = 7;
    act(() => socket.emit(mockApi.publicState('s-arena-lead')));
    expect(screen.getByTestId('present-battle-big-word')).toHaveTextContent('TIME!');
    expect(screen.getByTestId('present-battle-side-0')).not.toHaveAttribute('data-fallen');
    expect(screen.getByTestId('present-battle-side-1')).not.toHaveAttribute('data-fallen');
    act(() => vi.advanceTimersByTime(900));
    expect(screen.getByTestId('present-battle-big-word')).toHaveTextContent('DRAW!');
    vi.useRealTimers();
  });

  it('shows the live lobby count, bounces when it increases, and never exposes names', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's3',
          experience_title: 'Count Warmup',
          status: 'lobby',
          join_code: 'COUNT2',
          revision: 0,
          blocks: [
            {
              id: 'b1',
              type: 'welcome',
              position: 0,
              config: { title: 'Welcome', body: 'Hello' },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s3/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('COUNT2'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s3')));
    expect(screen.getByTestId('present-player-count')).toHaveTextContent('0 players in');
    expect(screen.getByTestId('present-player-count')).not.toHaveClass('lobby-count-bounce');

    mockApi.addParticipant('s3', { display_name: 'Ada Lovelace' });
    mockApi.addParticipant('s3', { display_name: 'Bo Chen' });
    const session = mockApi.sessions[0];
    session.revision = 1;
    const snapshot = mockApi.publicState('s3');
    expect(snapshot.participant_count).toBe(2);
    expect(snapshot).not.toHaveProperty('participants');
    expect(JSON.stringify(snapshot)).not.toContain('Ada Lovelace');
    expect(JSON.stringify(snapshot)).not.toContain('Bo Chen');

    act(() => socket.emit(snapshot));
    expect(screen.getByTestId('present-player-count')).toHaveTextContent('2 players in');
    expect(screen.getByTestId('present-player-count')).toHaveClass('lobby-count-bounce');
    expect(screen.queryByText('Ada Lovelace')).not.toBeInTheDocument();
    expect(screen.queryByText('Bo Chen')).not.toBeInTheDocument();
  });

  it('updates the lobby count without bouncing when reduced motion is requested', async () => {
    stubReducedMotion(true);
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's4',
          experience_title: 'Calm Lobby',
          status: 'lobby',
          join_code: 'CALM24',
          revision: 0,
          blocks: [
            {
              id: 'b1',
              type: 'welcome',
              position: 0,
              config: { title: 'Welcome', body: 'Hello' },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s4/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('CALM24'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s4')));
    expect(screen.getByTestId('present-player-count')).toHaveTextContent('0 players in');

    mockApi.addParticipant('s4', { display_name: 'Ada' });
    const session = mockApi.sessions[0];
    session.revision = 1;
    act(() => socket.emit(mockApi.publicState('s4')));
    expect(screen.getByTestId('present-player-count')).toHaveTextContent('1 players in');
    expect(screen.getByTestId('present-player-count')).not.toHaveClass('lobby-count-bounce');
  });

  it('unlocks sound from a click, plays a soft pop only for live joins, and mutes and resumes', async () => {
    stubAudioContext();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's-sound',
          experience_title: 'Sound Lobby',
          status: 'lobby',
          join_code: 'SOUND1',
          revision: 0,
          blocks: [
            {
              id: 'b1',
              type: 'welcome',
              position: 0,
              config: { title: 'Welcome', body: 'Hello' },
            },
          ],
        },
      ],
    });
    mockApi.addParticipant('s-sound', { display_name: 'Ada' });
    mockApi.addParticipant('s-sound', { display_name: 'Bo' });
    installGlobals(mockApi);
    renderApp(['/sessions/s-sound/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('SOUND1'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    expect(screen.getByRole('button', { name: 'Sound on' })).toBeInTheDocument();
    const context = enableSound();
    expect(context.state).toBe('running');
    expect(context.oscillators).toHaveLength(0);

    act(() => socket.open());
    // First snapshot after a fresh load carries existing players but is not live: no pop.
    act(() => socket.emit(mockApi.publicState('s-sound')));
    expect(screen.getByTestId('present-player-count')).toHaveTextContent('2 players in');
    expect(context.oscillators).toHaveLength(0);

    const session = mockApi.sessions[0];
    mockApi.addParticipant('s-sound', { display_name: 'Cy' });
    session.revision = 1;
    act(() => socket.emit(mockApi.publicState('s-sound')));
    expect(context.oscillators).toHaveLength(1);
    expect(context.oscillators[0].frequency.events[0]).toMatchObject({ kind: 'set', value: 420 });
    act(() => socket.emit(mockApi.publicState('s-sound')));
    expect(context.oscillators).toHaveLength(1);

    // Mute suspends the context and silences further live cues.
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(screen.getByRole('button', { name: 'Sound on' })).toBeInTheDocument();
    expect(context.state).toBe('suspended');
    mockApi.addParticipant('s-sound', { display_name: 'Di' });
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('s-sound')));
    expect(screen.getByTestId('present-player-count')).toHaveTextContent('4 players in');
    expect(context.oscillators).toHaveLength(1);

    // Turning sound back on resumes the context; later live joins pop again.
    fireEvent.click(screen.getByRole('button', { name: 'Sound on' }));
    expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument();
    expect(context.state).toBe('running');
    mockApi.addParticipant('s-sound', { display_name: 'Ed' });
    session.revision = 3;
    act(() => socket.emit(mockApi.publicState('s-sound')));
    expect(context.oscillators).toHaveLength(2);

    // Reconnect catch-up is not live, so jumped joins do not replay.
    vi.useFakeTimers();
    act(() => socket.serverClose());
    act(() => vi.advanceTimersByTime(500));
    const reconnected = MockWebSocket.latest();
    act(() => reconnected.open());
    mockApi.addParticipant('s-sound', { display_name: 'Fay' });
    mockApi.addParticipant('s-sound', { display_name: 'Gus' });
    session.revision = 4;
    act(() => reconnected.emit(mockApi.publicState('s-sound')));
    vi.useRealTimers();
    expect(screen.getByTestId('present-player-count')).toHaveTextContent('7 players in');
    expect(context.oscillators).toHaveLength(2);

    mockApi.addParticipant('s-sound', { display_name: 'Hal' });
    session.revision = 5;
    act(() => reconnected.emit(mockApi.publicState('s-sound')));
    expect(context.oscillators).toHaveLength(3);
  });

  it('beeps on each get-ready second and the last five seconds without repeating paused seconds', async () => {
    stubAudioContext();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's-beeps',
          experience_title: 'Beep Battle',
          status: 'live',
          join_code: 'BEEP23',
          revision: 1,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Beeps', emojis: ['🐸', '🐙'] },
              battle: {
                phase: 'open',
                remaining_ms: null,
                totals: [0, 0],
                participant_counts: [0, 0],
              },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s-beeps/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('BEEP23'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-beeps')));
    const context = enableSound();
    expect(context.oscillators).toHaveLength(0);

    const session = mockApi.sessions[0];
    const battle = session.battles['battle-1'];
    vi.useFakeTimers();
    session.blocks[0].state = 'ready';
    battle.phase = 'ready';
    battle.remaining_ms = 3000;
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('s-beeps')));
    expect(screen.getByTestId('present-battle-countdown')).toHaveTextContent('3');
    expect(context.oscillators).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('present-battle-countdown')).toHaveTextContent('2');
    expect(context.oscillators).toHaveLength(2);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('present-battle-countdown')).toHaveTextContent('1');
    expect(context.oscillators).toHaveLength(3);

    session.blocks[0].state = 'active';
    battle.phase = 'active';
    battle.remaining_ms = 6000;
    session.revision = 3;
    act(() => socket.emit(mockApi.publicState('s-beeps')));
    expect(screen.getByTestId('present-battle-time-left')).toHaveTextContent('6');
    expect(context.oscillators).toHaveLength(3);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('present-battle-time-left')).toHaveTextContent('5');
    expect(context.oscillators).toHaveLength(4);

    // A fresh snapshot in the same second keeps the beep single.
    battle.totals = [1, 0];
    battle.remaining_ms = 5000;
    session.revision = 4;
    act(() => socket.emit(mockApi.publicState('s-beeps')));
    expect(screen.getByTestId('present-battle-time-left')).toHaveTextContent('5');
    expect(context.oscillators).toHaveLength(4);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('present-battle-time-left')).toHaveTextContent('4');
    expect(context.oscillators).toHaveLength(5);

    // Pausing freezes the clock silently; resuming the same second stays silent.
    session.status = 'paused';
    battle.remaining_ms = 4000;
    session.revision = 5;
    act(() => socket.emit(mockApi.publicState('s-beeps')));
    expect(context.oscillators).toHaveLength(5);
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByTestId('present-battle-time-left')).toHaveTextContent('4');
    expect(context.oscillators).toHaveLength(5);

    session.status = 'live';
    battle.remaining_ms = 4000;
    session.revision = 6;
    act(() => socket.emit(mockApi.publicState('s-beeps')));
    expect(context.oscillators).toHaveLength(5);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('present-battle-time-left')).toHaveTextContent('3');
    expect(context.oscillators).toHaveLength(6);
    vi.useRealTimers();
  });

  it('plays a battle winner fanfare once for the live win and not on duplicates or revisits', async () => {
    stubAudioContext();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's-win',
          experience_title: 'Winner Sounds',
          status: 'live',
          join_code: 'WINSND',
          revision: 1,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Frogs vs Octopuses', emojis: ['🐸', '🐙'] },
              battle: {
                phase: 'open',
                remaining_ms: null,
                totals: [0, 0],
                participant_counts: [0, 0],
              },
            },
            {
              id: 'content-1',
              type: 'content',
              position: 1,
              config: { title: 'Thanks', body: 'See you', image_url: null },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s-win/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('WINSND'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-win')));
    const context = enableSound();
    expect(context.oscillators).toHaveLength(0);

    const session = mockApi.sessions[0];
    const battle = session.battles['battle-1'];
    session.blocks[0].state = 'finalized';
    battle.phase = 'finalized';
    battle.remaining_ms = 0;
    battle.totals = [12, 7];
    battle.participant_counts = [3, 2];
    battle.winner_side = 0;
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('s-win')));
    expect(screen.getByTestId('present-battle-winner')).toHaveTextContent('🐸 wins!');
    expect(context.oscillators).toHaveLength(4);
    expect(context.oscillators.map((oscillator) => oscillator.frequency.events[0].value)).toEqual([
      523.25, 659.25, 783.99, 1046.5,
    ]);

    act(() => socket.emit(mockApi.publicState('s-win')));
    expect(context.oscillators).toHaveLength(4);

    session.current_block_id = 'content-1';
    session.revision = 3;
    act(() => socket.emit(mockApi.publicState('s-win')));
    expect(screen.getByRole('heading', { level: 2, name: 'Thanks' })).toBeInTheDocument();
    session.current_block_id = 'battle-1';
    session.revision = 4;
    act(() => socket.emit(mockApi.publicState('s-win')));
    expect(screen.getByTestId('present-battle-winner')).toHaveTextContent('🐸 wins!');
    expect(context.oscillators).toHaveLength(4);
  });

  it('does not play a battle fanfare for ties, restored winners or reconnect catch-up', async () => {
    stubAudioContext();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's-tie-sound',
          experience_title: 'Quiet Tie',
          status: 'live',
          join_code: 'TIESND',
          revision: 1,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'open',
              config: { title: 'Stars vs Moons', emojis: ['⭐', '🌙'] },
              battle: {
                phase: 'open',
                remaining_ms: null,
                totals: [0, 0],
                participant_counts: [0, 0],
              },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s-tie-sound/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('TIESND'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-tie-sound')));
    const context = enableSound();

    const session = mockApi.sessions[0];
    const battle = session.battles['battle-1'];
    vi.useFakeTimers();
    act(() => socket.serverClose());
    act(() => vi.advanceTimersByTime(500));
    const reconnected = MockWebSocket.latest();
    act(() => reconnected.open());

    // A tie finalized while offline restores as a tie with no fanfare.
    session.blocks[0].state = 'finalized';
    battle.phase = 'finalized';
    battle.remaining_ms = 0;
    battle.totals = [5, 5];
    battle.participant_counts = [2, 2];
    battle.winner_side = null;
    session.revision = 2;
    act(() => reconnected.emit(mockApi.publicState('s-tie-sound')));
    vi.useRealTimers();
    expect(screen.getByTestId('present-battle-winner')).toHaveTextContent("It's a tie!");
    expect(context.oscillators).toHaveLength(0);

    // Even a later live snapshot of the same finalized battle is a no-op.
    act(() => reconnected.emit(mockApi.publicState('s-tie-sound')));
    expect(context.oscillators).toHaveLength(0);
  });

  it('plays poll reveal fanfare after the countdown, once per live reveal', async () => {
    stubAudioContext();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's-poll-sound',
          experience_title: 'Poll Sounds',
          status: 'live',
          join_code: 'POLLS1',
          revision: 1,
          current_block_id: 'poll-1',
          blocks: [
            {
              id: 'poll-1',
              type: 'poll',
              position: 0,
              config: { question: 'Pick a winner?', options: ['Alpha', 'Beta'] },
            },
            {
              id: 'content-1',
              type: 'content',
              position: 1,
              config: { title: 'Done', body: 'Bye', image_url: null },
            },
          ],
          poll_tallies: { 'poll-1': { Alpha: 2, Beta: 1 } },
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s-poll-sound/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('POLLS1'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-poll-sound')));
    const context = enableSound();
    expect(context.oscillators).toHaveLength(0);

    const session = mockApi.sessions[0];
    vi.useFakeTimers();
    session.blocks[0].state = 'revealed';
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('s-poll-sound')));
    expect(screen.getByTestId('reveal-countdown-number')).toHaveTextContent('3');
    expect(context.oscillators).toHaveLength(0);
    act(() => vi.advanceTimersByTime(REVEAL_COUNTDOWN_STEP_MS));
    expect(screen.getByTestId('reveal-countdown-number')).toHaveTextContent('2');
    expect(context.oscillators).toHaveLength(0);
    act(() => vi.advanceTimersByTime(REVEAL_COUNTDOWN_STEP_MS));
    expect(screen.getByTestId('reveal-countdown-number')).toHaveTextContent('1');
    expect(context.oscillators).toHaveLength(0);
    act(() => vi.advanceTimersByTime(REVEAL_COUNTDOWN_STEP_MS));
    expect(screen.getByTestId('poll-results')).toBeInTheDocument();
    expect(context.oscillators).toHaveLength(4);

    // Duplicate live reveal snapshot and returning to the poll later do not replay.
    act(() => socket.emit(mockApi.publicState('s-poll-sound')));
    expect(context.oscillators).toHaveLength(4);
    session.current_block_id = 'content-1';
    session.blocks[1].state = 'open';
    session.revision = 3;
    act(() => socket.emit(mockApi.publicState('s-poll-sound')));
    expect(screen.getByRole('heading', { level: 2, name: 'Done' })).toBeInTheDocument();
    session.current_block_id = 'poll-1';
    session.revision = 4;
    act(() => socket.emit(mockApi.publicState('s-poll-sound')));
    expect(screen.getByTestId('poll-results')).toBeInTheDocument();
    expect(context.oscillators).toHaveLength(4);
    vi.useRealTimers();
  });

  it('does not play poll fanfare for reconnect catch-up or an already-revealed restore', async () => {
    stubAudioContext();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's-poll-restore',
          experience_title: 'Quiet Poll',
          status: 'live',
          join_code: 'POLLR1',
          revision: 1,
          current_block_id: 'poll-1',
          blocks: [
            {
              id: 'poll-1',
              type: 'poll',
              position: 0,
              config: { question: 'Pick a winner?', options: ['Alpha', 'Beta'] },
            },
          ],
          poll_tallies: { 'poll-1': { Alpha: 2, Beta: 1 } },
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s-poll-restore/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('POLLR1'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-poll-restore')));
    const context = enableSound();

    vi.useFakeTimers();
    act(() => socket.serverClose());
    act(() => vi.advanceTimersByTime(500));
    const reconnected = MockWebSocket.latest();
    act(() => reconnected.open());
    const session = mockApi.sessions[0];
    session.blocks[0].state = 'revealed';
    session.revision = 2;
    act(() => reconnected.emit(mockApi.publicState('s-poll-restore')));
    vi.useRealTimers();

    expect(screen.getByTestId('poll-results')).toBeInTheDocument();
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    expect(context.oscillators).toHaveLength(0);

    act(() => reconnected.emit(mockApi.publicState('s-poll-restore')));
    expect(context.oscillators).toHaveLength(0);
  });

  it('plays poll fanfare immediately under reduced motion and never repeats a live duplicate', async () => {
    stubReducedMotion(true);
    stubAudioContext();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's-poll-rm',
          experience_title: 'Calm Poll',
          status: 'live',
          join_code: 'POLLRM',
          revision: 1,
          current_block_id: 'poll-1',
          blocks: [
            {
              id: 'poll-1',
              type: 'poll',
              position: 0,
              config: { question: 'Pick a winner?', options: ['Alpha', 'Beta'] },
            },
          ],
          poll_tallies: { 'poll-1': { Alpha: 2, Beta: 1 } },
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s-poll-rm/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('POLLRM'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-poll-rm')));
    const context = enableSound();

    const session = mockApi.sessions[0];
    session.blocks[0].state = 'revealed';
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('s-poll-rm')));
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    expect(screen.getByTestId('poll-results')).toBeInTheDocument();
    expect(context.oscillators).toHaveLength(4);

    // A later live duplicate does not replay the fanfare.
    act(() => socket.emit(mockApi.publicState('s-poll-rm')));
    expect(context.oscillators).toHaveLength(4);
  });

  it('does not play the battle winner fanfare when a refresh restores a finalized result', async () => {
    stubAudioContext();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's-win-restore',
          experience_title: 'Restored Winner',
          status: 'live',
          join_code: 'WINRST',
          revision: 2,
          current_block_id: 'battle-1',
          blocks: [
            {
              id: 'battle-1',
              type: 'emoji_battle',
              position: 0,
              state: 'finalized',
              config: { title: 'Frogs vs Octopuses', emojis: ['🐸', '🐙'] },
              battle: {
                phase: 'finalized',
                remaining_ms: 0,
                totals: [12, 7],
                participant_counts: [3, 2],
                winner_side: 0,
              },
            },
          ],
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s-win-restore/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('WINRST'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    const context = enableSound();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-win-restore')));
    expect(screen.getByTestId('present-battle-winner')).toHaveTextContent('🐸 wins!');
    expect(context.oscillators).toHaveLength(0);

    act(() => socket.emit(mockApi.publicState('s-win-restore')));
    expect(context.oscillators).toHaveLength(0);
  });

  it('does not play poll fanfare when a refresh restores already-revealed results', async () => {
    stubAudioContext();
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        {
          id: 's-poll-restore-initial',
          experience_title: 'Restored Poll',
          status: 'live',
          join_code: 'POLLRS',
          revision: 4,
          current_block_id: 'poll-1',
          blocks: [
            {
              id: 'poll-1',
              type: 'poll',
              position: 0,
              state: 'revealed',
              config: { question: 'Pick a winner?', options: ['Alpha', 'Beta'] },
            },
          ],
          poll_tallies: { 'poll-1': { Alpha: 3, Beta: 1 } },
        },
      ],
    });
    installGlobals(mockApi);
    renderApp(['/sessions/s-poll-restore-initial/present']);

    await waitFor(() =>
      expect(screen.getByTestId('present-join-code')).toHaveTextContent('POLLRS'),
    );
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    const context = enableSound();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-poll-restore-initial')));
    expect(screen.getByTestId('poll-results')).toBeInTheDocument();
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    expect(context.oscillators).toHaveLength(0);
  });

  it('shows a load error for unknown sessions', async () => {
    const mockApi = new MockApi({ user: makeUser() });
    installGlobals(mockApi);
    renderApp(['/sessions/missing/present']);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Session not found.');
    expect(alert).toHaveClass('border-[#FF5C8A]', 'bg-[#FF5C8A]/15', 'text-white');
    expect(
      within(alert).getByRole('link', { name: 'Back to dashboard' }).getAttribute('href'),
    ).toBe('/dashboard');
  });
});
