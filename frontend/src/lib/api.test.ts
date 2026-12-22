import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, api, apiRequest, clearCsrfTokenCache } from './api';
import { MockApi, makeUser } from '../test/mockApi';

describe('api client', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearCsrfTokenCache();
  });

  it('fetches the CSRF token once and sends it on unsafe requests', async () => {
    const mockApi = new MockApi({ user: makeUser() });
    vi.stubGlobal('fetch', mockApi.fetch);

    const first = await apiRequest<{ status: string }>('/api/v1/auth/logout', {
      method: 'POST',
    });
    expect(first).toEqual({ status: 'ok' });

    const csrfRequests = mockApi.requests.filter((request) => request.path === '/api/v1/csrf');
    const logoutRequests = mockApi.requests.filter(
      (request) => request.path === '/api/v1/auth/logout',
    );
    expect(csrfRequests).toHaveLength(1);
    expect(logoutRequests).toHaveLength(1);
    expect(logoutRequests[0].headers['x-csrf-token']).toBe('csrf-token-1');
    expect(logoutRequests[0].headers['content-type']).toBeUndefined();
    expect(logoutRequests[0].body).toBeUndefined();
  });

  it('does not send a CSRF header on GET requests', async () => {
    const mockApi = new MockApi({ user: makeUser() });
    vi.stubGlobal('fetch', mockApi.fetch);

    await api.me();

    const paths = mockApi.requests.map((request) => `${request.method} ${request.path}`);
    expect(paths).toEqual(['GET /api/v1/auth/me']);
    expect(mockApi.requests[0].headers['x-csrf-token']).toBeUndefined();
  });

  it('refreshes a rotated CSRF token and retries the mutation once', async () => {
    const mockApi = new MockApi({ csrfToken: 'token-1' });
    vi.stubGlobal('fetch', mockApi.fetch);

    expect(await api.csrf()).toBe('token-1');
    mockApi.rotateCsrf('token-2');

    const result = await apiRequest<{ status: string }>('/api/v1/auth/logout', {
      method: 'POST',
    });
    expect(result).toEqual({ status: 'ok' });

    const paths = mockApi.requests.map((request) => `${request.method} ${request.path}`);
    expect(paths).toEqual([
      'GET /api/v1/csrf',
      'POST /api/v1/auth/logout',
      'GET /api/v1/csrf',
      'POST /api/v1/auth/logout',
    ]);
    const posts = mockApi.requests.filter((request) => request.method === 'POST');
    expect(posts[0].headers['x-csrf-token']).toBe('token-1');
    expect(posts[1].headers['x-csrf-token']).toBe('token-2');
  });

  it('parses the API error envelope into ApiError', async () => {
    const mockApi = new MockApi();
    vi.stubGlobal('fetch', mockApi.fetch);

    const unauthenticated = await api.me().catch((error: unknown) => error);
    expect(unauthenticated).toBeInstanceOf(ApiError);
    expect(unauthenticated).toMatchObject({
      status: 401,
      code: 'unauthenticated',
      message: 'You need to log in.',
      details: {},
    });

    const other = new MockApi({ user: makeUser() });
    vi.stubGlobal('fetch', other.fetch);

    const missing = await apiRequest('/api/v1/experiences/does-not-exist').catch((error) => error);
    expect(missing).toBeInstanceOf(ApiError);
    expect(missing).toMatchObject({
      status: 404,
      code: 'not_found',
      message: 'Experience not found.',
      details: {},
    });

    const missingMutation = await api
      .updateExperience('missing', 1, { title: 'Nope' })
      .catch((error: unknown) => error);
    expect(missingMutation).toBeInstanceOf(ApiError);
    expect(missingMutation).toMatchObject({ status: 404, code: 'not_found' });
  });
});
