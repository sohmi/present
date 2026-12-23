import type { Block, BlockConfig, BlockType, PublishedSnapshot } from './blocks';

export interface User {
  id: string;
  email: string;
  display_name: string;
  created_at: string;
}

export interface ExperienceSummary {
  id: string;
  title: string;
  description: string;
  draft_version: number;
  published_revision: number;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExperienceDraft extends ExperienceSummary {
  blocks: Block[];
  published_snapshot: PublishedSnapshot | null;
}

export interface ExperienceListResponse {
  experiences: ExperienceSummary[];
}

export interface SignupInput {
  email: string;
  password: string;
  display_name: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface ExperienceUpdateInput {
  title?: string;
  description?: string;
}

export class ApiError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function parseJson(text: string): unknown {
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function errorFromPayload(payload: unknown, status: number): ApiError {
  if (payload && typeof payload === 'object' && 'error' in payload) {
    const candidate = (payload as { error?: unknown }).error;
    if (candidate && typeof candidate === 'object') {
      const envelope = candidate as Record<string, unknown>;
      const code = typeof envelope.code === 'string' ? envelope.code : 'http_error';
      const message =
        typeof envelope.message === 'string' && envelope.message
          ? envelope.message
          : `Request failed (${status}).`;
      const details =
        envelope.details && typeof envelope.details === 'object' && !Array.isArray(envelope.details)
          ? (envelope.details as Record<string, unknown>)
          : {};
      return new ApiError(status, code, message, details);
    }
  }
  return new ApiError(status, 'http_error', `Request failed (${status}).`);
}

let csrfToken: string | null = null;

async function getCsrfToken(force: boolean): Promise<string> {
  if (!force && csrfToken) {
    return csrfToken;
  }
  const response = await fetch('/api/v1/csrf', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  const payload = parseJson(await response.text());
  if (!response.ok) {
    throw errorFromPayload(payload, response.status);
  }
  const token =
    payload && typeof payload === 'object' && 'csrf_token' in payload
      ? (payload as { csrf_token?: unknown }).csrf_token
      : undefined;
  if (typeof token !== 'string' || token.length === 0) {
    throw new ApiError(500, 'csrf_unavailable', 'Could not initialize a security token.');
  }
  csrfToken = token;
  return token;
}

export function clearCsrfTokenCache(): void {
  csrfToken = null;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
}

interface SendResult {
  response: Response;
  payload: unknown;
}

function isUnsafeMethod(method: string): boolean {
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}

async function send(
  path: string,
  options: RequestOptions,
  forceCsrfRefresh: boolean,
): Promise<SendResult> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.headers ?? {}),
  };
  const init: RequestInit = { method, headers, credentials: 'same-origin' };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  if (isUnsafeMethod(method)) {
    headers['X-CSRF-Token'] = await getCsrfToken(forceCsrfRefresh);
  }
  const response = await fetch(path, init);
  const text = await response.text();
  return { response, payload: parseJson(text) };
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  let result = await send(path, options, false);

  if (result.response.status === 403 && isUnsafeMethod(method)) {
    const error = errorFromPayload(result.payload, result.response.status);
    if (error.code === 'csrf_failed') {
      // The cookie may have rotated (for example after another tab refreshed it);
      // fetch a fresh token and retry once.
      result = await send(path, options, true);
    }
  }

  if (!result.response.ok) {
    throw errorFromPayload(result.payload, result.response.status);
  }
  return result.payload as T;
}

export function toExperienceSummary(experience: ExperienceDraft): ExperienceSummary {
  return {
    id: experience.id,
    title: experience.title,
    description: experience.description,
    draft_version: experience.draft_version,
    published_revision: experience.published_revision,
    published_at: experience.published_at,
    created_at: experience.created_at,
    updated_at: experience.updated_at,
  };
}

export const api = {
  csrf: () => getCsrfToken(false),
  signup: (input: SignupInput) =>
    apiRequest<User>('/api/v1/auth/signup', { method: 'POST', body: input }),
  login: (input: LoginInput) =>
    apiRequest<User>('/api/v1/auth/login', { method: 'POST', body: input }),
  logout: () => apiRequest<{ status: string }>('/api/v1/auth/logout', { method: 'POST' }),
  me: () => apiRequest<User>('/api/v1/auth/me'),
  listExperiences: () => apiRequest<ExperienceListResponse>('/api/v1/experiences'),
  createExperience: (input: { title: string; description?: string }) =>
    apiRequest<ExperienceDraft>('/api/v1/experiences', { method: 'POST', body: input }),
  updateExperience: (id: string, draftVersion: number, changes: ExperienceUpdateInput) =>
    apiRequest<ExperienceDraft>(`/api/v1/experiences/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'If-Match': String(draftVersion) },
      body: changes,
    }),
  deleteExperience: (id: string) =>
    apiRequest<{ id: string; deleted: boolean }>(`/api/v1/experiences/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  duplicateExperience: (id: string) =>
    apiRequest<ExperienceDraft>(`/api/v1/experiences/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
    }),
  getExperience: (id: string) =>
    apiRequest<ExperienceDraft>(`/api/v1/experiences/${encodeURIComponent(id)}`),
  addBlock: (
    experienceId: string,
    draftVersion: number,
    input: { type: BlockType; config: BlockConfig },
  ) =>
    apiRequest<ExperienceDraft>(`/api/v1/experiences/${encodeURIComponent(experienceId)}/blocks`, {
      method: 'POST',
      headers: { 'If-Match': String(draftVersion) },
      body: input,
    }),
  updateBlock: (blockId: string, draftVersion: number, config: BlockConfig) =>
    apiRequest<ExperienceDraft>(`/api/v1/blocks/${encodeURIComponent(blockId)}`, {
      method: 'PATCH',
      headers: { 'If-Match': String(draftVersion) },
      body: { config },
    }),
  deleteBlock: (blockId: string, draftVersion: number) =>
    apiRequest<ExperienceDraft>(`/api/v1/blocks/${encodeURIComponent(blockId)}`, {
      method: 'DELETE',
      headers: { 'If-Match': String(draftVersion) },
    }),
  reorderBlocks: (experienceId: string, draftVersion: number, blockIds: string[]) =>
    apiRequest<ExperienceDraft>(
      `/api/v1/experiences/${encodeURIComponent(experienceId)}/blocks/order`,
      {
        method: 'PUT',
        headers: { 'If-Match': String(draftVersion) },
        body: { block_ids: blockIds },
      },
    ),
  publishExperience: (experienceId: string, draftVersion: number) =>
    apiRequest<ExperienceDraft>(`/api/v1/experiences/${encodeURIComponent(experienceId)}/publish`, {
      method: 'POST',
      headers: { 'If-Match': String(draftVersion) },
    }),
};
