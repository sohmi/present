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

function seedParticipantCookie(mockApi: MockApi, sessionId: string): void {
  mockApi.participant = {
    sessionId,
    participant: {
      id: 'par-1',
      display_name: 'Asha',
      joined_at: '2026-01-01T00:01:00.000Z',
    },
  };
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

async function renderPresent(mockApi: MockApi, sessionId: string): Promise<MockWebSocket> {
  installGlobals(mockApi);
  renderApp([`/sessions/${sessionId}/present`]);
  await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
  const socket = MockWebSocket.latest();
  act(() => socket.open());
  return socket;
}

function advanceCountdown(steps = 3): void {
  for (let step = 0; step < steps; step += 1) {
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

function pollSession(
  id: string,
  joinCode: string,
  options: {
    state?: 'pending' | 'open' | 'closed' | 'revealed';
    tallies?: Record<string, number>;
    revision?: number;
  } = {},
) {
  return {
    id,
    experience_title: 'Poll Reveal',
    status: 'live' as const,
    join_code: joinCode,
    revision: options.revision ?? 1,
    current_block_id: 'poll-1',
    blocks: [
      {
        id: 'poll-1',
        type: 'poll' as const,
        position: 0,
        state: options.state ?? 'open',
        config: { question: 'Pick a winner?', options: ['Alpha', 'Beta'] },
      },
    ],
    poll_tallies: { 'poll-1': options.tallies ?? {} },
    participants: [{ id: 'par-1', display_name: 'Asha' }],
  };
}

describe('dramatic poll reveal', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
    MockWebSocket.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearCsrfTokenCache();
  });

  it('runs a 3-2-1 countdown on Present, then races tied winner bars with confetti', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [pollSession('p-tie', 'TIE234', { tallies: { Alpha: 2, Beta: 2 } })],
    });
    const socket = await renderPresent(mockApi, 'p-tie');
    const session = mockApi.sessions[0];

    act(() => socket.emit(mockApi.publicState('p-tie')));
    expect(screen.getByText('Voting is open')).toBeInTheDocument();
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();

    session.blocks[0].state = 'revealed';
    session.revision = 2;
    const revealed = mockApi.publicState('p-tie');
    vi.useFakeTimers();
    act(() => socket.emit(revealed));

    expect(screen.getByTestId('reveal-countdown-number')).toHaveTextContent('3');
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();
    expect(screen.queryByText(/50%/)).not.toBeInTheDocument();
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
    const rows = within(results).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toHaveAttribute('data-winner', 'true');
      expect(within(row).getByText('Tied winner')).toBeInTheDocument();
    }
    expect(within(results).getByTestId('poll-tie')).toHaveTextContent(
      "It's a tie — the top options share the lead.",
    );
    expect(within(results).getByRole('list', { name: 'Revealed results' })).toBeInTheDocument();
    expect(screen.getByTestId('reveal-confetti')).toBeInTheDocument();
    expect(screen.getByTestId('reveal-confetti').children.length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.poll-bar-fill-race')).toHaveLength(2);
  });

  it('reveals zero-vote results with no winner and no confetti', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [pollSession('p-zero', 'ZERO23')],
    });
    const socket = await renderPresent(mockApi, 'p-zero');
    const session = mockApi.sessions[0];

    act(() => socket.emit(mockApi.publicState('p-zero')));
    session.blocks[0].state = 'revealed';
    session.revision = 2;
    vi.useFakeTimers();
    act(() => socket.emit(mockApi.publicState('p-zero')));
    expect(screen.getByTestId('reveal-countdown-number')).toHaveTextContent('3');
    advanceCountdown();
    vi.useRealTimers();

    const results = screen.getByTestId('poll-results');
    expect(within(results).getByTestId('poll-empty')).toHaveTextContent('No votes were cast.');
    expect(within(results).queryByText('Winner')).not.toBeInTheDocument();
    expect(within(results).queryByText('Tied winner')).not.toBeInTheDocument();
    expect(results.querySelectorAll('[data-winner]')).toHaveLength(0);
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
    const fills = document.querySelectorAll<HTMLElement>('.poll-bar-fill');
    expect(fills).toHaveLength(2);
    expect(fills[0].style.transform).toContain('scaleX(0)');
  });

  it('shows a poll that was already revealed on first load without countdown, confetti or race', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        pollSession('p-refresh', 'REFR24', {
          state: 'revealed',
          tallies: { Alpha: 3, Beta: 1 },
          revision: 4,
        }),
      ],
    });
    const socket = await renderPresent(mockApi, 'p-refresh');
    const initial = mockApi.publicState('p-refresh');
    act(() => socket.emit(initial));

    const results = screen.getByTestId('poll-results');
    expect(within(results).getByText('Results')).toBeInTheDocument();
    expect(pollResultRow(results, 'Alpha')).toHaveAttribute('data-winner', 'true');
    expect(within(results).getByText('Winner')).toBeInTheDocument();
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.poll-bar-fill-race')).toHaveLength(0);
    expect(document.querySelectorAll('.poll-bar-fill-static')).toHaveLength(2);
  });

  it('does not replay the reveal when a reconnect catches up to a revealed poll', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [
        pollSession('p-recon', 'RECN24', {
          tallies: { Alpha: 2, Beta: 1 },
        }),
      ],
    });
    const socket = await renderPresent(mockApi, 'p-recon');
    act(() => socket.emit(mockApi.publicState('p-recon')));
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();

    vi.useFakeTimers();
    act(() => socket.serverClose());
    act(() => vi.advanceTimersByTime(500));
    expect(MockWebSocket.instances).toHaveLength(2);
    const reconnected = MockWebSocket.latest();
    act(() => reconnected.open());

    const session = mockApi.sessions[0];
    session.blocks[0].state = 'revealed';
    session.revision = 2;
    const caughtUp = mockApi.publicState('p-recon');
    act(() => reconnected.emit(caughtUp));
    vi.useRealTimers();

    expect(screen.getByTestId('poll-results')).toBeInTheDocument();
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.poll-bar-fill-static')).toHaveLength(2);
    expect(document.querySelectorAll('.poll-bar-fill-race')).toHaveLength(0);

    // A duplicate live snapshot of the already-revealed poll is still a no-op.
    act(() => reconnected.emit(caughtUp));
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
  });

  it('skips countdown and confetti under prefers-reduced-motion but still highlights the winner', async () => {
    stubReducedMotion(true);
    const mockApi = new MockApi({
      user: makeUser(),
      sessions: [pollSession('p-rm', 'REDU24', { tallies: { Alpha: 2, Beta: 1 } })],
    });
    const socket = await renderPresent(mockApi, 'p-rm');
    const session = mockApi.sessions[0];
    act(() => socket.emit(mockApi.publicState('p-rm')));

    session.blocks[0].state = 'revealed';
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('p-rm')));

    const results = screen.getByTestId('poll-results');
    const alphaRow = pollResultRow(results, 'Alpha');
    expect(alphaRow).toHaveAttribute('data-winner', 'true');
    expect(alphaRow).not.toHaveClass('reveal-winner-pop');
    expect(within(alphaRow).getByText('Winner')).toBeInTheDocument();
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.poll-bar-fill-static')).toHaveLength(2);
    expect(document.querySelectorAll('.poll-bar-fill-race')).toHaveLength(0);
  });

  it('shows an already-revealed participant refresh immediately without replaying the reveal', async () => {
    const mockApi = new MockApi({
      sessions: [
        pollSession('s-refresh', 'PREF24', {
          state: 'revealed',
          tallies: { Alpha: 2, Beta: 1 },
          revision: 4,
        }),
      ],
    });
    seedParticipantCookie(mockApi, 's-refresh');
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Pick a winner?' });
    expect(screen.getByTestId('poll-results')).toBeInTheDocument();
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.poll-bar-fill-static')).toHaveLength(2);
    expect(pollResultRow(screen.getByTestId('poll-results'), 'Alpha')).toHaveAttribute(
      'data-winner',
      'true',
    );

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-refresh')));
    expect(screen.getByTestId('poll-results')).toBeInTheDocument();
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
  });

  it('does not replay a participant reveal after reconnect catch-up', async () => {
    const mockApi = new MockApi({
      sessions: [pollSession('s-recon', 'PREC24', { tallies: { Alpha: 2, Beta: 1 } })],
    });
    seedParticipantCookie(mockApi, 's-recon');
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Pick a winner?' });
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-recon')));
    expect(screen.queryByTestId('poll-results')).not.toBeInTheDocument();

    vi.useFakeTimers();
    act(() => socket.serverClose());
    act(() => vi.advanceTimersByTime(500));
    expect(MockWebSocket.instances).toHaveLength(2);
    const reconnected = MockWebSocket.latest();
    act(() => reconnected.open());
    const session = mockApi.sessions[0];
    session.blocks[0].state = 'revealed';
    session.revision = 2;
    act(() => reconnected.emit(mockApi.publicState('s-recon')));
    vi.useRealTimers();

    expect(screen.getByTestId('poll-results')).toBeInTheDocument();
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.poll-bar-fill-race')).toHaveLength(0);
    expect(document.querySelectorAll('.poll-bar-fill-static')).toHaveLength(2);
  });

  it('skips participant countdown and confetti under prefers-reduced-motion', async () => {
    stubReducedMotion(true);
    const mockApi = new MockApi({
      sessions: [pollSession('s-rm', 'PRED24', { tallies: { Alpha: 2, Beta: 1 } })],
    });
    seedParticipantCookie(mockApi, 's-rm');
    installGlobals(mockApi);
    renderApp(['/participant']);

    await screen.findByRole('heading', { level: 2, name: 'Pick a winner?' });
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const socket = MockWebSocket.latest();
    act(() => socket.open());
    act(() => socket.emit(mockApi.publicState('s-rm')));
    const session = mockApi.sessions[0];
    session.blocks[0].state = 'revealed';
    session.revision = 2;
    act(() => socket.emit(mockApi.publicState('s-rm')));

    const results = screen.getByTestId('poll-results');
    expect(pollResultRow(results, 'Alpha')).toHaveAttribute('data-winner', 'true');
    expect(screen.queryByTestId('reveal-countdown')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reveal-confetti')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.poll-bar-fill-static')).toHaveLength(2);
    expect(document.querySelectorAll('.poll-bar-fill-race')).toHaveLength(0);
  });
});
