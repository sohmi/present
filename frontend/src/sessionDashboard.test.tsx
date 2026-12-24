import { screen, waitFor, within } from '@testing-library/react';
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

function cardFor(title: string): HTMLElement {
  const heading = screen.getByRole('heading', { level: 3, name: title });
  const card = heading.closest('article');
  if (!card) {
    throw new Error(`No article card found for "${title}"`);
  }
  return card;
}

describe('dashboard sessions', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
    MockWebSocket.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearCsrfTokenCache();
  });

  it('launches a session from a published experience and lists recent sessions including ended ones from deleted experiences', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      experiences: [
        {
          id: 'exp-pub',
          title: 'Team Warmup',
          draft_version: 3,
          published_revision: 1,
          published_at: '2026-01-01T00:02:00.000Z',
          updated_at: '2026-01-01T00:12:00.000Z',
          blocks: [
            {
              id: 'blk-welcome',
              type: 'welcome',
              position: 0,
              config: { title: 'Welcome aboard', body: 'Hello there' },
            },
            {
              id: 'blk-poll',
              type: 'poll',
              position: 1,
              config: { question: 'Ready?', options: ['Yes', 'No'] },
            },
          ],
          published_snapshot: {
            title: 'Team Warmup',
            description: '',
            blocks: [
              {
                id: 'blk-welcome',
                type: 'welcome',
                position: 0,
                config: { title: 'Welcome aboard', body: 'Hello there' },
              },
              {
                id: 'blk-poll',
                type: 'poll',
                position: 1,
                config: { question: 'Ready?', options: ['Yes', 'No'] },
              },
            ],
          },
        },
        {
          id: 'exp-draft',
          title: 'Draft Idea',
          updated_at: '2026-01-01T00:01:00.000Z',
        },
      ],
      sessions: [
        {
          id: 'ses-old',
          experience_id: 'exp-gone',
          experience_title: 'Retro Night',
          status: 'ended',
          join_code: 'OLD234',
          published_revision: 2,
          revision: 4,
          created_at: '2025-12-31T23:50:00.000Z',
          ended_at: '2025-12-31T23:59:00.000Z',
        },
        {
          id: 'ses-mid',
          experience_id: 'exp-other',
          experience_title: 'Launch Day',
          status: 'paused',
          join_code: 'MID234',
          published_revision: 1,
          revision: 2,
          created_at: '2025-12-31T23:55:00.000Z',
        },
      ],
    });
    installGlobals(mockApi);
    const view = renderApp(['/dashboard']);

    await screen.findByRole('heading', { level: 1, name: 'Your experiences' });
    const sessionsList = await screen.findByRole('list', { name: 'Recent sessions' });
    await within(sessionsList).findByText('Launch Day');
    const items = within(sessionsList).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(
      mockApi.requests.some(
        (request) => request.method === 'GET' && request.path === '/api/v1/sessions',
      ),
    ).toBe(true);

    // Newest first: paused session, then the ended session whose experience is gone.
    expect(
      within(items[0]).getByRole('heading', { level: 3, name: 'Launch Day' }),
    ).toBeInTheDocument();
    expect(within(items[0]).getByTestId('session-status')).toHaveTextContent('Paused');
    expect(within(items[0]).getByText('MID234')).toBeInTheDocument();
    expect(within(items[0]).getByText(/Published rev 1/)).toBeInTheDocument();
    expect(
      within(items[0]).getByRole('link', { name: 'Open control room' }).getAttribute('href'),
    ).toBe('/sessions/ses-mid/control');
    expect(within(items[0]).getByRole('link', { name: 'Present' }).getAttribute('href')).toBe(
      '/sessions/ses-mid/present',
    );

    expect(
      within(items[1]).getByRole('heading', { level: 3, name: 'Retro Night' }),
    ).toBeInTheDocument();
    expect(within(items[1]).getByTestId('session-status')).toHaveTextContent('Ended');
    expect(within(items[1]).getByText('OLD234')).toBeInTheDocument();
    expect(within(items[1]).getByText(/Published rev 2/)).toBeInTheDocument();
    expect(within(items[1]).getByText(/· Ended/)).toBeInTheDocument();
    expect(within(items[1]).getByRole('link', { name: 'View session' }).getAttribute('href')).toBe(
      '/sessions/ses-old/control',
    );
    expect(within(items[1]).getByRole('link', { name: 'Present' }).getAttribute('href')).toBe(
      '/sessions/ses-old/present',
    );

    // Only published experiences can launch a session.
    const publishedCard = cardFor('Team Warmup');
    const startButton = within(publishedCard).getByRole('button', { name: 'Start session' });
    expect(startButton).toBeEnabled();
    const draftCard = cardFor('Draft Idea');
    expect(
      within(draftCard).queryByRole('button', { name: 'Start session' }),
    ).not.toBeInTheDocument();

    await user.click(startButton);
    await screen.findByRole('heading', { level: 1, name: 'Team Warmup' });
    expect(view.router.state.location.pathname).toMatch(/^\/sessions\/[^/]+\/control$/);
    const launchRequest = mockApi.requests.find(
      (request) => request.method === 'POST' && request.path === '/api/v1/sessions',
    );
    expect(launchRequest?.body).toEqual({ experience_id: 'exp-pub' });
    expect(launchRequest?.headers['x-csrf-token']).toBe('csrf-token-1');

    const created = mockApi.sessions.find(
      (session) => `/sessions/${session.id}/control` === view.router.state.location.pathname,
    );
    expect(created).toBeDefined();
    expect(created?.status).toBe('lobby');
    expect(created?.experience_title).toBe('Team Warmup');
    expect(created?.published_revision).toBe(1);
    expect(created?.blocks.map((block) => [block.id, block.state])).toEqual([
      ['blk-welcome', 'pending'],
      ['blk-poll', 'pending'],
    ]);
    expect(screen.getByTestId('control-join-code')).toHaveTextContent(created?.join_code ?? '');
    expect(screen.getByTestId('session-status')).toHaveTextContent('Lobby');
    expect(screen.getByRole('button', { name: 'Start session' })).toBeInTheDocument();

    // Returning to the dashboard refetches the invalidated list and shows the new session.
    await user.click(screen.getByRole('link', { name: 'Back to dashboard' }));
    await screen.findByRole('heading', { level: 1, name: 'Your experiences' });
    const refreshedList = await screen.findByRole('list', { name: 'Recent sessions' });
    await within(refreshedList).findByText('Team Warmup');
    const refreshedItems = within(refreshedList).getAllByRole('listitem');
    expect(refreshedItems).toHaveLength(3);
    expect(
      within(refreshedItems[0]).getByRole('heading', { level: 3, name: 'Team Warmup' }),
    ).toBeInTheDocument();
    expect(within(refreshedItems[0]).getByTestId('session-status')).toHaveTextContent('Lobby');
    expect(within(refreshedItems[0]).getByText(created?.join_code ?? '')).toBeInTheDocument();
    expect(
      within(refreshedItems[0]).getByRole('link', { name: 'Open control room' }),
    ).toBeInTheDocument();
  });

  it('shows recent-session load errors with retry, then the empty state', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({ user: makeUser() });
    mockApi.forceError({
      method: 'GET',
      pathIncludes: '/api/v1/sessions',
      status: 500,
      code: 'internal_error',
      message: 'Sessions are temporarily unavailable.',
    });
    installGlobals(mockApi);
    renderApp(['/dashboard']);

    await screen.findByRole('heading', { level: 1, name: 'Your experiences' });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Sessions are temporarily unavailable.');
    // The experiences section still works independently.
    expect(screen.getByText('No experiences yet')).toBeInTheDocument();

    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await screen.findByText('No sessions yet');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const sessionListGets = mockApi.requests.filter(
      (request) => request.method === 'GET' && request.path === '/api/v1/sessions',
    );
    expect(sessionListGets.length).toBeGreaterThanOrEqual(2);
  });

  it('reports a launch failure without leaving the dashboard', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      experiences: [
        {
          id: 'exp-pub',
          title: 'Almost Ready',
          published_revision: 1,
          published_snapshot: {
            title: 'Almost Ready',
            description: '',
            blocks: [
              {
                id: 'blk-1',
                type: 'welcome',
                position: 0,
                config: { title: 'Hi', body: 'There' },
              },
            ],
          },
        },
      ],
    });
    mockApi.forceError({
      method: 'POST',
      pathIncludes: '/api/v1/sessions',
      status: 409,
      code: 'not_published',
      message: 'Publish this experience before launching a session.',
    });
    installGlobals(mockApi);
    const view = renderApp(['/dashboard']);

    await screen.findByRole('heading', { level: 1, name: 'Your experiences' });
    const card = await waitFor(() => cardFor('Almost Ready'));
    await user.click(within(card).getByRole('button', { name: 'Start session' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Publish this experience before launching a session.');
    expect(view.router.state.location.pathname).toBe('/dashboard');
    expect(mockApi.sessions).toHaveLength(0);
  });
});
