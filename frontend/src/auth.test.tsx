import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearCsrfTokenCache } from './lib/api';
import { DEFAULT_PASSWORD, MockApi, makeUser } from './test/mockApi';
import { renderApp } from './test/renderApp';

function installApi(mockApi: MockApi): void {
  vi.stubGlobal('fetch', mockApi.fetch);
}

describe('host auth flows', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearCsrfTokenCache();
  });

  it('redirects unauthenticated visitors from the dashboard to login, then returns after login', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      accounts: [
        { email: 'host@example.com', password: DEFAULT_PASSWORD, display_name: 'Dana Host' },
      ],
    });
    installApi(mockApi);
    const { router } = renderApp(['/dashboard']);

    expect(screen.getByRole('status')).toHaveTextContent(/checking your session/i);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Welcome back' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');

    await user.type(screen.getByLabelText('Email'), 'HOST@example.com');
    await user.type(screen.getByLabelText('Password'), DEFAULT_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Log in' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Your experiences' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
    expect(await screen.findByText('Hi, Dana Host')).toBeInTheDocument();
    expect(mockApi.user?.email).toBe('host@example.com');

    const csrfIndex = mockApi.requests.findIndex((request) => request.path === '/api/v1/csrf');
    const loginIndex = mockApi.requests.findIndex(
      (request) => request.path === '/api/v1/auth/login',
    );
    expect(csrfIndex).toBeGreaterThanOrEqual(0);
    expect(loginIndex).toBeGreaterThan(csrfIndex);
    const loginRequest = mockApi.requests[loginIndex];
    expect(loginRequest.method).toBe('POST');
    expect(loginRequest.headers['x-csrf-token']).toBe('csrf-token-1');
    expect(loginRequest.body).toEqual({
      email: 'HOST@example.com',
      password: DEFAULT_PASSWORD,
    });
  });

  it('shows an error for invalid credentials and stays on the login page', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      accounts: [{ email: 'host@example.com', password: DEFAULT_PASSWORD }],
    });
    installApi(mockApi);
    const { router } = renderApp(['/login']);

    await screen.findByRole('heading', { level: 1, name: 'Welcome back' });
    await user.type(screen.getByLabelText('Email'), 'host@example.com');
    await user.type(screen.getByLabelText('Password'), 'wrong-password');
    await user.click(screen.getByRole('button', { name: 'Log in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
    expect(router.state.location.pathname).toBe('/login');
    expect(mockApi.user).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Welcome back' })).toBeInTheDocument();
  });

  it('signs up a new host and lands on an empty dashboard', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi();
    installApi(mockApi);
    const { router } = renderApp(['/signup']);

    await screen.findByRole('heading', { level: 1, name: 'Create your host account' });
    const passwordInput = screen.getByLabelText('Password');
    expect(passwordInput).toHaveAttribute('type', 'password');
    expect(passwordInput).toHaveAttribute('minlength', '8');

    await user.type(screen.getByLabelText('Display name'), '  Ada Lovelace  ');
    await user.type(screen.getByLabelText('Email'), 'ada@example.com');
    await user.type(passwordInput, 's3cret-pass');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Your experiences' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
    expect(await screen.findByText('Hi, Ada Lovelace')).toBeInTheDocument();
    expect(await screen.findByText('No experiences yet')).toBeInTheDocument();
    expect(mockApi.user).toMatchObject({
      email: 'ada@example.com',
      display_name: 'Ada Lovelace',
    });

    const signupRequest = mockApi.requests.find(
      (request) => request.path === '/api/v1/auth/signup',
    );
    expect(signupRequest).toBeDefined();
    expect(signupRequest?.headers['x-csrf-token']).toBe('csrf-token-1');
    expect(signupRequest?.body).toEqual({
      display_name: 'Ada Lovelace',
      email: 'ada@example.com',
      password: 's3cret-pass',
    });
  });

  it('shows a duplicate-email error on signup without logging in', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      accounts: [{ email: 'host@example.com', password: DEFAULT_PASSWORD }],
    });
    installApi(mockApi);
    const { router } = renderApp(['/signup']);

    await screen.findByRole('heading', { level: 1, name: 'Create your host account' });
    await user.type(screen.getByLabelText('Display name'), 'Another Host');
    await user.type(screen.getByLabelText('Email'), 'host@example.com');
    await user.type(screen.getByLabelText('Password'), 'another-pass');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'An account with this email already exists.',
    );
    expect(router.state.location.pathname).toBe('/signup');
    expect(mockApi.user).toBeNull();
  });

  it('redirects logged-in hosts away from guest-only auth pages', async () => {
    const mockApi = new MockApi({
      user: makeUser({ display_name: 'Returning Host' }),
    });
    installApi(mockApi);
    const { router } = renderApp(['/login']);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Your experiences' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).not.toBeInTheDocument();
  });

  it('retries the session check when the auth endpoint is temporarily unavailable', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({ user: makeUser() });
    mockApi.forceError({
      method: 'GET',
      pathIncludes: '/api/v1/auth/me',
      status: 503,
      code: 'busy',
      message: 'Service unavailable.',
    });
    installApi(mockApi);
    const { router } = renderApp(['/dashboard']);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn't check your session/i);
    expect(router.state.location.pathname).toBe('/dashboard');

    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Your experiences' }),
    ).toBeInTheDocument();
    const meCalls = mockApi.requests.filter((request) => request.path === '/api/v1/auth/me');
    expect(meCalls).toHaveLength(2);
  });
});
