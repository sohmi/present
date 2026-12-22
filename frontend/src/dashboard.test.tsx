import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearCsrfTokenCache } from './lib/api';
import { MockApi, makeUser } from './test/mockApi';
import { renderApp } from './test/renderApp';

function installApi(mockApi: MockApi): void {
  vi.stubGlobal('fetch', mockApi.fetch);
}

function getCard(title: string): HTMLElement {
  const heading = screen.getByRole('heading', { level: 3, name: title });
  const card = heading.closest('article');
  if (!card) {
    throw new Error(`No article card found for "${title}"`);
  }
  return card;
}

async function waitForCard(title: string): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { level: 3, name: title });
  const card = heading.closest('article');
  if (!card) {
    throw new Error(`No article card found for "${title}"`);
  }
  return card;
}

describe('host dashboard', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearCsrfTokenCache();
  });

  it('creates an experience and renames it with If-Match concurrency', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({ user: makeUser({ display_name: 'Dana Host' }) });
    installApi(mockApi);
    renderApp(['/dashboard']);

    await screen.findByRole('heading', { level: 1, name: 'Your experiences' });
    expect(await screen.findByText('No experiences yet')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Experience title'), 'Team Warmup');
    await user.click(screen.getByRole('button', { name: 'Create experience' }));

    const createdCard = await waitForCard('Team Warmup');
    expect(within(createdCard).getByText('Draft')).toBeInTheDocument();
    expect(within(createdCard).getByText(/Draft v1/)).toBeInTheDocument();
    expect(screen.queryByText('No experiences yet')).not.toBeInTheDocument();

    await user.click(within(createdCard).getByRole('button', { name: 'Rename' }));
    const renameInput = screen.getByLabelText('New title');
    expect(renameInput).toHaveValue('Team Warmup');
    await user.clear(renameInput);
    await user.type(renameInput, 'Team Warmup v2');
    await user.click(screen.getByRole('button', { name: 'Save name' }));

    await waitFor(() => {
      const renamedCard = getCard('Team Warmup v2');
      expect(within(renamedCard).getByText(/Draft v2/)).toBeInTheDocument();
    });
    expect(
      screen.queryByRole('heading', { level: 3, name: 'Team Warmup' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('New title')).not.toBeInTheDocument();

    const createRequest = mockApi.requests.find(
      (request) => request.method === 'POST' && request.path === '/api/v1/experiences',
    );
    expect(createRequest).toBeDefined();
    expect(createRequest?.headers['x-csrf-token']).toBe('csrf-token-1');
    expect(createRequest?.body).toEqual({ title: 'Team Warmup' });

    const patchRequests = mockApi.requests.filter((request) => request.method === 'PATCH');
    expect(patchRequests).toHaveLength(1);
    expect(patchRequests[0].path).toBe('/api/v1/experiences/exp-1');
    expect(patchRequests[0].headers['if-match']).toBe('1');
    expect(patchRequests[0].headers['x-csrf-token']).toBe('csrf-token-1');
    expect(patchRequests[0].body).toEqual({ title: 'Team Warmup v2' });
  });

  it('handles a stale draft conflict by reloading the latest version', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      experiences: [
        { id: 'exp-original', title: 'Original', updated_at: '2026-01-01T00:00:01.000Z' },
      ],
    });
    installApi(mockApi);
    renderApp(['/dashboard']);

    const initialCard = await waitForCard('Original');
    expect(within(initialCard).getByText(/Draft v1/)).toBeInTheDocument();

    // Another tab or request renames the experience while this editor is open.
    mockApi.bumpExperience('exp-original', { title: 'Changed elsewhere' });

    await user.click(within(initialCard).getByRole('button', { name: 'Rename' }));
    const renameInput = screen.getByLabelText('New title');
    await user.clear(renameInput);
    await user.type(renameInput, 'My edit');
    await user.click(screen.getByRole('button', { name: 'Save name' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /this experience changed in another tab or request/i,
    );

    await waitFor(() => {
      const refreshedCard = getCard('Changed elsewhere');
      expect(within(refreshedCard).getByText(/Draft v2/)).toBeInTheDocument();
    });
    expect(screen.queryByRole('heading', { level: 3, name: 'Original' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('New title')).not.toBeInTheDocument();

    const patchRequest = mockApi.requests.find((request) => request.method === 'PATCH');
    expect(patchRequest?.headers['if-match']).toBe('1');
    expect(patchRequest?.body).toEqual({ title: 'My edit' });
    const listRequests = mockApi.requests.filter(
      (request) => request.method === 'GET' && request.path === '/api/v1/experiences',
    );
    expect(listRequests.length).toBeGreaterThanOrEqual(2);
  });

  it('duplicates an experience and deletes a copy after inline confirmation', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      experiences: [{ id: 'exp-a', title: 'Session A', updated_at: '2026-01-01T00:00:01.000Z' }],
    });
    installApi(mockApi);
    renderApp(['/dashboard']);

    const sourceCard = await waitForCard('Session A');
    await user.click(within(sourceCard).getByRole('button', { name: 'Duplicate' }));

    const copyCard = await waitForCard('Copy of Session A');
    expect(within(copyCard).getByText(/Draft v1/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Session A' })).toBeInTheDocument();

    const duplicateRequest = mockApi.requests.find(
      (request) => request.path === '/api/v1/experiences/exp-a/duplicate',
    );
    expect(duplicateRequest?.method).toBe('POST');
    expect(duplicateRequest?.headers['x-csrf-token']).toBe('csrf-token-1');

    await user.click(within(copyCard).getByRole('button', { name: 'Delete' }));
    expect(within(copyCard).getByRole('button', { name: 'Confirm delete' })).toBeInTheDocument();
    await user.click(within(copyCard).getByRole('button', { name: 'Keep it' }));
    expect(
      within(copyCard).queryByRole('button', { name: 'Confirm delete' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 3, name: 'Copy of Session A' }),
    ).toBeInTheDocument();

    const copy = mockApi.experiences.find((item) => item.title === 'Copy of Session A');
    expect(copy).toBeDefined();

    await user.click(within(copyCard).getByRole('button', { name: 'Delete' }));
    await user.click(within(copyCard).getByRole('button', { name: 'Confirm delete' }));

    await waitFor(() => {
      expect(
        screen.queryByRole('heading', { level: 3, name: 'Copy of Session A' }),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByRole('heading', { level: 3, name: 'Session A' })).toBeInTheDocument();
    expect(mockApi.experiences.map((item) => item.title)).toEqual(['Session A']);

    const deleteRequest = mockApi.requests.find((request) => request.method === 'DELETE');
    expect(deleteRequest?.path).toBe(`/api/v1/experiences/${copy?.id}`);
    expect(deleteRequest?.headers['x-csrf-token']).toBe('csrf-token-1');
  });

  it('surfaces the active-session guard when the server rejects a delete', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      experiences: [{ id: 'exp-a', title: 'Live experience' }],
    });
    mockApi.forceError({
      method: 'DELETE',
      pathIncludes: '/api/v1/experiences/exp-a',
      status: 409,
      code: 'active_session_exists',
      message: 'End active sessions before deleting this experience.',
    });
    installApi(mockApi);
    renderApp(['/dashboard']);

    const card = await waitForCard('Live experience');
    await user.click(within(card).getByRole('button', { name: 'Delete' }));
    await user.click(within(card).getByRole('button', { name: 'Confirm delete' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'End active sessions before deleting this experience.',
    );
    expect(screen.getByRole('heading', { level: 3, name: 'Live experience' })).toBeInTheDocument();
    expect(mockApi.experiences).toHaveLength(1);

    await user.click(within(card).getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('button', { name: 'Confirm delete' })).not.toBeInTheDocument();
  });

  it('shows a load error with a working retry button', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({ user: makeUser() });
    mockApi.forceError({
      method: 'GET',
      pathIncludes: '/api/v1/experiences',
      status: 503,
      code: 'busy',
      message: 'The service is busy. Try again shortly.',
    });
    installApi(mockApi);
    renderApp(['/dashboard']);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The service is busy. Try again shortly.');

    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No experiences yet')).toBeInTheDocument();
  });

  it('logs out, clears the session cache and leaves protected routes guarded', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({ user: makeUser({ display_name: 'Dana Host' }) });
    installApi(mockApi);
    const { router } = renderApp(['/dashboard']);

    await screen.findByRole('heading', { level: 1, name: 'Your experiences' });
    await screen.findByText('No experiences yet');

    await user.click(screen.getByRole('button', { name: 'Log out' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Welcome back' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(mockApi.user).toBeNull();

    const logoutRequest = mockApi.requests.find(
      (request) => request.path === '/api/v1/auth/logout',
    );
    expect(logoutRequest?.method).toBe('POST');
    expect(logoutRequest?.headers['x-csrf-token']).toBe('csrf-token-1');

    await act(async () => {
      await router.navigate('/dashboard');
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Welcome back' }),
    ).toBeInTheDocument();
    const meCalls = mockApi.requests.filter((request) => request.path === '/api/v1/auth/me');
    expect(meCalls).toHaveLength(1);
  });
});
