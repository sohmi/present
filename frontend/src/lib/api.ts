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

export type SessionStatus = 'lobby' | 'live' | 'paused' | 'ended';

export type BlockState =
  'pending' | 'open' | 'closed' | 'revealed' | 'ready' | 'active' | 'finalized';

export type BattlePhase = 'pending' | 'open' | 'ready' | 'active' | 'grace' | 'finalized';

export type SessionAction =
  'next' | 'previous' | 'open' | 'close' | 'reveal' | 'pause' | 'resume' | 'end';

export interface HostParticipant {
  id: string;
  display_name: string;
  joined_at: string;
  connected: boolean;
}

export interface HostBattleParticipant {
  participant_id: string;
  display_name: string;
  side: number;
  total: number;
}

export type HostBlock = Block & {
  state: BlockState;
  title?: string;
  emojis?: string[];
  phase?: BattlePhase;
  remaining_ms?: number | null;
  totals?: number[];
  participant_counts?: number[];
  winner_side?: number | null;
  participants?: HostBattleParticipant[];
};

export interface PollTally {
  counts: Record<string, number>;
  total: number;
}

export interface PollStat {
  submission_count: number;
  tally: PollTally;
}

export interface HostSessionState {
  session_id: string;
  experience_id: string;
  experience_title: string;
  published_revision: number;
  join_code: string;
  join_url: string;
  status: SessionStatus;
  revision: number;
  current_block_id: string | null;
  blocks: HostBlock[];
  participant_count: number;
  connected_count: number;
  participants: HostParticipant[];
  poll_stats: Record<string, PollStat>;
}

/** Public poll config for a pending poll only carries the question. */
export interface PublicBlockConfig {
  title?: string;
  body?: string;
  image_url?: string | null;
  question?: string;
  options?: string[];
  emojis?: string[];
}

export interface PublicBlock {
  id: string;
  type: BlockType;
  position: number;
  state: BlockState;
  config: PublicBlockConfig;
  title?: string;
  emojis?: string[];
  phase?: BattlePhase;
  remaining_ms?: number | null;
  totals?: number[];
  participant_counts?: number[];
  winner_side?: number | null;
  own_side?: number | null;
  own_total?: number;
}

export interface PollDistribution {
  counts: Record<string, number>;
  total: number;
}

export interface OwnSubmission {
  id: string;
  block_id: string;
  answer: string;
  created_at: string;
}

export interface SubmitResponseInput {
  block_id: string;
  answer: string;
  idempotency_key: string;
}

export interface SubmitResponseResult extends OwnSubmission {
  replayed: boolean;
}

export interface PublicSessionState {
  session_id: string;
  experience_title: string;
  join_code: string;
  join_url: string;
  participant_count: number;
  status: SessionStatus;
  revision: number;
  current_block_id: string | null;
  current_block: PublicBlock | null;
  submission_count: number | null;
  distribution: PollDistribution | null;
  own_submission: OwnSubmission | null;
}

export interface SessionSummary {
  id: string;
  experience_id: string;
  experience_title: string;
  published_revision: number;
  status: SessionStatus;
  join_code: string;
  join_url: string;
  current_block_id: string | null;
  revision: number;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
}

export interface SessionListResponse {
  sessions: SessionSummary[];
}

export interface PresentInfo {
  session_id: string;
  join_code: string;
  join_url: string;
  participant_count: number;
}

export interface ParticipantInfo {
  id: string;
  display_name: string;
  joined_at: string;
}

export interface ParticipantSessionResponse {
  participant: ParticipantInfo;
  state: PublicSessionState;
}

export interface JoinInput {
  code: string;
  displayName: string;
}

export interface BattleSideInput {
  block_id: string;
  side: 0 | 1;
}

export interface BattleTotalInput {
  block_id: string;
  total: number;
}

export interface BattleSideResponse {
  participant: ParticipantInfo;
  state: PublicSessionState;
}

export interface BattleTotalResponse {
  block_id: string;
  accepted_total: number;
  side: number;
  state: 'active';
  phase: BattlePhase;
  remaining_ms: number | null;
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
  createSession: (experienceId: string) =>
    apiRequest<HostSessionState>('/api/v1/sessions', {
      method: 'POST',
      body: { experience_id: experienceId },
    }),
  listSessions: (status?: SessionStatus) =>
    apiRequest<SessionListResponse>(
      status ? `/api/v1/sessions?status=${encodeURIComponent(status)}` : '/api/v1/sessions',
    ),
  getSession: (sessionId: string) =>
    apiRequest<HostSessionState>(`/api/v1/sessions/${encodeURIComponent(sessionId)}`),
  getPresent: (sessionId: string) =>
    apiRequest<PresentInfo>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/present`),
  controlSession: (sessionId: string, action: SessionAction) =>
    apiRequest<HostSessionState>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/control`, {
      method: 'POST',
      body: { action },
    }),
  join: ({ code, displayName }: JoinInput) =>
    apiRequest<ParticipantSessionResponse>('/api/v1/join', {
      method: 'POST',
      body: { code, display_name: displayName },
    }),
  participantMe: () => apiRequest<ParticipantSessionResponse>('/api/v1/participant/me'),
  submitResponse: (input: SubmitResponseInput) =>
    apiRequest<SubmitResponseResult>('/api/v1/participant/responses', {
      method: 'POST',
      body: input,
    }),
  chooseBattleSide: (input: BattleSideInput) =>
    apiRequest<BattleSideResponse>('/api/v1/participant/emoji-battle/side', {
      method: 'POST',
      body: input,
    }),
  submitBattleTotal: (input: BattleTotalInput) =>
    apiRequest<BattleTotalResponse>('/api/v1/participant/emoji-battle/total', {
      method: 'POST',
      body: input,
    }),
};
