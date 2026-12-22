import type { ExperienceDraft, ExperienceSummary, User } from '../lib/api';

export const DEFAULT_PASSWORD = 'password123';

export interface SeedAccount {
  email: string;
  password?: string;
  display_name?: string;
}

export interface MockApiOptions {
  user?: User;
  accounts?: SeedAccount[];
  experiences?: Array<Partial<ExperienceDraft> & { title: string }>;
  csrfToken?: string;
  password?: string;
}

export interface RecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

interface ForcedError {
  method: string;
  pathIncludes: string;
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
  times: number;
}

interface MockResult {
  status: number;
  body: unknown;
}

interface Account {
  user: User;
  password: string;
}

export function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    email: 'host@example.com',
    display_name: 'Host Person',
    created_at: '2026-01-01T00:00:00.000000Z',
    ...overrides,
  };
}

function ok(body: unknown, status = 200): MockResult {
  return { status, body };
}

function fail(
  status: number,
  code: string,
  message: string,
  details: Record<string, unknown> = {},
): MockResult {
  return { status, body: { error: { code, message, details } } };
}

function normalizeHeaders(raw: HeadersInit | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!raw) {
    return headers;
  }
  if (raw instanceof Headers) {
    raw.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    return headers;
  }
  if (Array.isArray(raw)) {
    for (const [key, value] of raw) {
      headers[key.toLowerCase()] = value;
    }
    return headers;
  }
  for (const [key, value] of Object.entries(raw)) {
    headers[key.toLowerCase()] = String(value);
  }
  return headers;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/**
 * In-memory fake of the M1 backend used by frontend tests. It enforces the same
 * CSRF header and error-envelope contract as the FastAPI app.
 */
export class MockApi {
  user: User | null = null;
  accounts: Account[] = [];
  experiences: ExperienceDraft[] = [];
  requests: RecordedRequest[] = [];
  csrfToken: string;

  private forcedErrors: ForcedError[] = [];
  private idCounter = 0;
  private clock = 0;

  constructor(options: MockApiOptions = {}) {
    this.csrfToken = options.csrfToken ?? 'csrf-token-1';
    for (const account of options.accounts ?? []) {
      this.addAccount(account.email, account.password, account.display_name);
    }
    if (options.user) {
      this.user = options.user;
      if (!this.accounts.some((account) => account.user.email === options.user?.email)) {
        this.accounts.push({ user: options.user, password: options.password ?? DEFAULT_PASSWORD });
      }
    }
    for (const seed of options.experiences ?? []) {
      const id = seed.id ?? this.nextId('exp');
      const timestamp = seed.created_at ?? this.nextTimestamp();
      const draft: ExperienceDraft = {
        id,
        title: seed.title,
        description: seed.description ?? '',
        draft_version: seed.draft_version ?? 1,
        published_revision: seed.published_revision ?? 0,
        published_at: seed.published_at ?? null,
        created_at: timestamp,
        updated_at: seed.updated_at ?? timestamp,
        blocks: seed.blocks ?? [],
      };
      this.experiences.push(draft);
    }
  }

  addAccount(email: string, password = DEFAULT_PASSWORD, displayName = 'Host Person'): User {
    const user: User = {
      id: this.nextId('user'),
      email: email.trim().toLowerCase(),
      display_name: displayName,
      created_at: this.nextTimestamp(),
    };
    this.accounts.push({ user, password });
    return user;
  }

  rotateCsrf(newToken: string): void {
    this.csrfToken = newToken;
  }

  forceError(error: Omit<ForcedError, 'times'> & { times?: number }): void {
    this.forcedErrors.push({ ...error, times: error.times ?? 1 });
  }

  /** Simulates another tab/request updating the draft directly in the database. */
  bumpExperience(id: string, changes: { title?: string; description?: string }): void {
    const experience = this.experiences.find((item) => item.id === id);
    if (!experience) {
      throw new Error(`Unknown experience ${id}`);
    }
    if (changes.title !== undefined) {
      experience.title = changes.title;
    }
    if (changes.description !== undefined) {
      experience.description = changes.description;
    }
    experience.draft_version += 1;
    experience.updated_at = this.nextTimestamp();
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = normalizeHeaders(init?.headers);
    let body: unknown;
    if (typeof init?.body === 'string' && init.body.length > 0) {
      try {
        body = JSON.parse(init.body) as unknown;
      } catch {
        body = init.body;
      }
    }
    this.requests.push({ method, path, headers, body });
    const result = this.handle(method, path, headers, body);
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  private nextId(prefix: string): string {
    this.idCounter += 1;
    return `${prefix}-${this.idCounter}`;
  }

  private nextTimestamp(): string {
    this.clock += 1;
    return new Date(Date.UTC(2026, 0, 1, 0, 0, this.clock)).toISOString();
  }

  private clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
  }

  private summary(experience: ExperienceDraft): ExperienceSummary {
    const { blocks: _blocks, ...summary } = experience;
    void _blocks;
    return this.clone(summary);
  }

  private draft(experience: ExperienceDraft): ExperienceDraft {
    return this.clone(experience);
  }

  private createDraft(input: {
    title: string;
    description: string;
    published_revision?: number;
    published_at?: string | null;
  }): ExperienceDraft {
    const timestamp = this.nextTimestamp();
    const draft: ExperienceDraft = {
      id: this.nextId('exp'),
      title: input.title,
      description: input.description,
      draft_version: 1,
      published_revision: input.published_revision ?? 0,
      published_at: input.published_at ?? null,
      created_at: timestamp,
      updated_at: timestamp,
      blocks: [],
    };
    this.experiences.push(draft);
    return draft;
  }

  private handle(
    method: string,
    path: string,
    headers: Record<string, string>,
    body: unknown,
  ): MockResult {
    const forcedIndex = this.forcedErrors.findIndex(
      (item) => item.method === method && path.includes(item.pathIncludes) && item.times > 0,
    );
    if (forcedIndex >= 0) {
      const forced = this.forcedErrors[forcedIndex];
      forced.times -= 1;
      if (forced.times <= 0) {
        this.forcedErrors.splice(forcedIndex, 1);
      }
      return fail(forced.status, forced.code, forced.message, forced.details);
    }

    const unsafe = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
    if (unsafe && headers['x-csrf-token'] !== this.csrfToken) {
      return fail(403, 'csrf_failed', 'Missing or invalid CSRF token.');
    }

    if (method === 'GET' && path === '/api/v1/csrf') {
      return ok({ csrf_token: this.csrfToken });
    }

    if (method === 'POST' && path === '/api/v1/auth/signup') {
      const payload = asRecord(body);
      const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
      const password = typeof payload.password === 'string' ? payload.password : '';
      const displayName =
        typeof payload.display_name === 'string' ? payload.display_name.trim() : '';
      if (!email.includes('@') || password.length < 8 || displayName.length === 0) {
        return fail(422, 'validation_error', 'Request validation failed.', {
          errors: [{ loc: ['body'], msg: 'Invalid signup payload.', type: 'value_error' }],
        });
      }
      if (this.accounts.some((account) => account.user.email === email)) {
        return fail(409, 'email_taken', 'An account with this email already exists.');
      }
      const user = this.addAccount(email, password, displayName);
      this.user = user;
      return ok(this.clone(user), 201);
    }

    if (method === 'POST' && path === '/api/v1/auth/login') {
      const payload = asRecord(body);
      const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
      const password = typeof payload.password === 'string' ? payload.password : '';
      const account = this.accounts.find(
        (item) => item.user.email === email && item.password === password,
      );
      if (!account) {
        return fail(401, 'invalid_credentials', 'Email or password is incorrect.');
      }
      this.user = account.user;
      return ok(this.clone(account.user));
    }

    if (method === 'POST' && path === '/api/v1/auth/logout') {
      this.user = null;
      return ok({ status: 'ok' });
    }

    if (method === 'GET' && path === '/api/v1/auth/me') {
      return this.user
        ? ok(this.clone(this.user))
        : fail(401, 'unauthenticated', 'You need to log in.');
    }

    if (path === '/api/v1/experiences') {
      if (!this.user) {
        return fail(401, 'unauthenticated', 'You need to log in.');
      }
      if (method === 'GET') {
        const sorted = [...this.experiences].sort(
          (a, b) =>
            b.updated_at.localeCompare(a.updated_at) ||
            b.created_at.localeCompare(a.created_at) ||
            b.id.localeCompare(a.id),
        );
        return ok({ experiences: sorted.map((item) => this.summary(item)) });
      }
      if (method === 'POST') {
        const payload = asRecord(body);
        const title = typeof payload.title === 'string' ? payload.title.trim() : '';
        const description =
          typeof payload.description === 'string' ? payload.description.trim() : '';
        if (title.length === 0 || title.length > 120 || description.length > 2000) {
          return fail(422, 'validation_error', 'Request validation failed.');
        }
        const created = this.createDraft({ title, description });
        return ok(this.draft(created), 201);
      }
    }

    const duplicateMatch = /^\/api\/v1\/experiences\/([^/]+)\/duplicate$/.exec(path);
    if (duplicateMatch && method === 'POST') {
      if (!this.user) {
        return fail(401, 'unauthenticated', 'You need to log in.');
      }
      const source = this.experiences.find((item) => item.id === duplicateMatch[1]);
      if (!source) {
        return fail(404, 'not_found', 'Experience not found.');
      }
      const copy = this.createDraft({
        title: `Copy of ${source.title}`.slice(0, 120),
        description: source.description,
      });
      return ok(this.draft(copy), 201);
    }

    const itemMatch = /^\/api\/v1\/experiences\/([^/]+)$/.exec(path);
    if (itemMatch) {
      if (!this.user) {
        return fail(401, 'unauthenticated', 'You need to log in.');
      }
      const experience = this.experiences.find((item) => item.id === itemMatch[1]);

      if (method === 'GET') {
        return experience
          ? ok(this.draft(experience))
          : fail(404, 'not_found', 'Experience not found.');
      }

      if (method === 'PATCH') {
        const payload = asRecord(body);
        const hasTitle = Object.prototype.hasOwnProperty.call(payload, 'title');
        const hasDescription = Object.prototype.hasOwnProperty.call(payload, 'description');
        const title = hasTitle && typeof payload.title === 'string' ? payload.title.trim() : '';
        const description =
          hasDescription && typeof payload.description === 'string'
            ? payload.description.trim()
            : '';
        if (
          (!hasTitle && !hasDescription) ||
          (hasTitle && (title.length === 0 || title.length > 120)) ||
          (hasDescription && description.length > 2000)
        ) {
          return fail(422, 'validation_error', 'Request validation failed.');
        }
        const ifMatch = headers['if-match'];
        const match = ifMatch ? /^\s*"?(\d+)"?\s*$/.exec(ifMatch) : null;
        if (!match) {
          return fail(
            400,
            'invalid_if_match',
            'If-Match header with the current draft version is required.',
          );
        }
        if (!experience) {
          return fail(404, 'not_found', 'Experience not found.');
        }
        if (experience.draft_version !== Number(match[1])) {
          return fail(409, 'stale_draft', 'This experience was changed by another request.', {
            current: this.draft(experience),
          });
        }
        if (hasTitle) {
          experience.title = title;
        }
        if (hasDescription) {
          experience.description = description;
        }
        experience.draft_version += 1;
        experience.updated_at = this.nextTimestamp();
        return ok(this.draft(experience));
      }

      if (method === 'DELETE') {
        if (!experience) {
          return fail(404, 'not_found', 'Experience not found.');
        }
        this.experiences = this.experiences.filter((item) => item.id !== experience.id);
        return ok({ id: experience.id, deleted: true });
      }
    }

    return fail(404, 'not_found', 'Not found.');
  }
}
