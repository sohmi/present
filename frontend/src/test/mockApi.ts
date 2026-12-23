import type { ExperienceDraft, ExperienceSummary, User } from '../lib/api';
import {
  BLOCK_TYPES,
  validateAndNormalizeBlock,
  type Block,
  type BlockConfig,
  type BlockFormDraft,
  type BlockType,
  type PublishedSnapshot,
} from '../lib/blocks';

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

interface ValidationIssue {
  loc: Array<string | number>;
  msg: string;
  type: string;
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

function validationFail(errors: ValidationIssue[]): MockResult {
  return fail(422, 'validation_error', 'Request validation failed.', { errors });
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

function isBlockType(value: string): value is BlockType {
  return (BLOCK_TYPES as readonly string[]).includes(value);
}

function validateMockBlock(type: string, config: unknown): BlockConfig | ValidationIssue[] {
  if (!isBlockType(type)) {
    return [{ loc: ['body', 'type'], msg: 'Unknown block type.', type: 'literal_error' }];
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return [{ loc: ['body', 'config'], msg: 'Config must be an object.', type: 'dict_type' }];
  }
  const record = config as Record<string, unknown>;
  const allowed: Record<BlockType, string[]> = {
    welcome: ['title', 'body'],
    content: ['title', 'body', 'image_url'],
    poll: ['question', 'options'],
  };
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(record)) {
    if (!allowed[type].includes(key)) {
      issues.push({
        loc: ['body', 'config', key],
        msg: 'Unexpected field.',
        type: 'extra_forbidden',
      });
    }
  }
  for (const key of ['title', 'body', 'image_url', 'question'] as const) {
    if (record[key] !== undefined && record[key] !== null && typeof record[key] !== 'string') {
      issues.push({
        loc: ['body', 'config', key],
        msg: `${key} must be a string.`,
        type: 'string_type',
      });
    }
  }
  if (
    record.options !== undefined &&
    record.options !== null &&
    (!Array.isArray(record.options) || record.options.some((option) => typeof option !== 'string'))
  ) {
    issues.push({
      loc: ['body', 'config', 'options'],
      msg: 'Options must be a list of strings.',
      type: 'list_type',
    });
  }
  if (issues.length > 0) {
    return issues;
  }
  const result = validateAndNormalizeBlock(type, record as BlockFormDraft);
  if (!result.config) {
    return result.errors.map((message) => ({
      loc: ['body', 'config'],
      msg: message,
      type: 'value_error',
    }));
  }
  return result.config;
}

/**
 * In-memory fake of the M1/M2 backend used by frontend tests. It enforces the
 * same CSRF header, If-Match concurrency, ownership and error-envelope contract
 * as the FastAPI app.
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
        blocks: seed.blocks ? this.clone(seed.blocks) : [],
        published_snapshot: seed.published_snapshot ?? null,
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
    const { blocks: _blocks, published_snapshot: _snapshot, ...summary } = experience;
    void _blocks;
    void _snapshot;
    return this.clone(summary);
  }

  private draft(experience: ExperienceDraft): ExperienceDraft {
    return this.clone(experience);
  }

  private createDraft(input: {
    title: string;
    description: string;
    blocks?: Block[];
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
      blocks: input.blocks ? this.clone(input.blocks) : [],
      published_snapshot: null,
    };
    this.experiences.push(draft);
    return draft;
  }

  private parseIfMatch(headers: Record<string, string>): number | null {
    const raw = headers['if-match'];
    if (!raw) {
      return null;
    }
    const match = /^\s*"?(\d+)"?\s*$/.exec(raw);
    return match ? Number(match[1]) : null;
  }

  private invalidIfMatch(): MockResult {
    return fail(
      400,
      'invalid_if_match',
      'If-Match header with the current draft version is required.',
    );
  }

  private staleDraft(experience: ExperienceDraft): MockResult {
    return fail(409, 'stale_draft', 'This experience was changed by another request.', {
      current: this.draft(experience),
    });
  }

  private findBlock(
    blockId: string,
  ): { experience: ExperienceDraft; block: Block; index: number } | null {
    for (const experience of this.experiences) {
      const index = experience.blocks.findIndex((block) => block.id === blockId);
      if (index >= 0) {
        return { experience, block: experience.blocks[index], index };
      }
    }
    return null;
  }

  private bumpDraft(experience: ExperienceDraft): void {
    experience.draft_version += 1;
    experience.updated_at = this.nextTimestamp();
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
      const copiedBlocks: Block[] = source.blocks.map((block, index) => ({
        ...this.clone(block),
        id: this.nextId('blk'),
        position: index,
      }));
      const copy = this.createDraft({
        title: `Copy of ${source.title}`.slice(0, 120),
        description: source.description,
        blocks: copiedBlocks,
      });
      return ok(this.draft(copy), 201);
    }

    const orderMatch = /^\/api\/v1\/experiences\/([^/]+)\/blocks\/order$/.exec(path);
    if (orderMatch && method === 'PUT') {
      if (!this.user) {
        return fail(401, 'unauthenticated', 'You need to log in.');
      }
      const ifMatch = this.parseIfMatch(headers);
      if (ifMatch === null) {
        return this.invalidIfMatch();
      }
      const experience = this.experiences.find((item) => item.id === orderMatch[1]);
      if (!experience) {
        return fail(404, 'not_found', 'Experience not found.');
      }
      if (experience.draft_version !== ifMatch) {
        return this.staleDraft(experience);
      }
      const payload = asRecord(body);
      const rawIds = payload.block_ids;
      const validShape = Array.isArray(rawIds) && rawIds.every((item) => typeof item === 'string');
      const requestedIds = validShape ? (rawIds as string[]) : [];
      const currentIds = experience.blocks.map((block) => block.id);
      const isPermutation =
        validShape &&
        requestedIds.length === currentIds.length &&
        new Set(requestedIds).size === requestedIds.length &&
        requestedIds.every((id) => currentIds.includes(id));
      if (!isPermutation) {
        return validationFail([
          {
            loc: ['body', 'block_ids'],
            msg: 'block_ids must contain each block of the experience exactly once.',
            type: 'value_error',
          },
        ]);
      }
      const byId = new Map(experience.blocks.map((block) => [block.id, block]));
      experience.blocks = requestedIds.map((id, index) => ({
        ...(byId.get(id) as Block),
        position: index,
      }));
      this.bumpDraft(experience);
      return ok(this.draft(experience));
    }

    const addBlockMatch = /^\/api\/v1\/experiences\/([^/]+)\/blocks$/.exec(path);
    if (addBlockMatch && method === 'POST') {
      if (!this.user) {
        return fail(401, 'unauthenticated', 'You need to log in.');
      }
      const ifMatch = this.parseIfMatch(headers);
      if (ifMatch === null) {
        return this.invalidIfMatch();
      }
      const experience = this.experiences.find((item) => item.id === addBlockMatch[1]);
      if (!experience) {
        return fail(404, 'not_found', 'Experience not found.');
      }
      if (experience.draft_version !== ifMatch) {
        return this.staleDraft(experience);
      }
      const payload = asRecord(body);
      if (Object.keys(payload).some((key) => key !== 'type' && key !== 'config')) {
        return validationFail([
          { loc: ['body'], msg: 'Unexpected field.', type: 'extra_forbidden' },
        ]);
      }
      const type = typeof payload.type === 'string' ? payload.type : '';
      const validation = validateMockBlock(type, payload.config);
      if (Array.isArray(validation)) {
        return fail(422, 'validation_error', 'Block configuration is invalid.', {
          errors: validation,
        });
      }
      const block = {
        id: this.nextId('blk'),
        type: type as BlockType,
        position: experience.blocks.length,
        config: validation,
      } as Block;
      experience.blocks.push(block);
      this.bumpDraft(experience);
      return ok(this.draft(experience), 201);
    }

    const publishMatch = /^\/api\/v1\/experiences\/([^/]+)\/publish$/.exec(path);
    if (publishMatch && method === 'POST') {
      if (!this.user) {
        return fail(401, 'unauthenticated', 'You need to log in.');
      }
      const ifMatch = this.parseIfMatch(headers);
      if (ifMatch === null) {
        return this.invalidIfMatch();
      }
      const experience = this.experiences.find((item) => item.id === publishMatch[1]);
      if (!experience) {
        return fail(404, 'not_found', 'Experience not found.');
      }
      if (experience.draft_version !== ifMatch) {
        return this.staleDraft(experience);
      }
      if (experience.blocks.length === 0) {
        return validationFail([
          {
            loc: ['body', 'blocks'],
            msg: 'Add at least one block before publishing.',
            type: 'value_error',
          },
        ]);
      }
      const errors: ValidationIssue[] = [];
      experience.blocks.forEach((block, index) => {
        const validation = validateMockBlock(block.type, block.config);
        if (Array.isArray(validation)) {
          for (const issue of validation) {
            errors.push({
              ...issue,
              loc: ['body', 'blocks', index, 'config', ...issue.loc.slice(2)],
            });
          }
        }
      });
      if (errors.length > 0) {
        return fail(422, 'validation_error', 'Block configuration is invalid.', { errors });
      }
      const snapshot: PublishedSnapshot = {
        title: experience.title,
        description: experience.description,
        blocks: experience.blocks.map((block, index) => ({
          ...this.clone(block),
          position: index,
        })),
      };
      const now = this.nextTimestamp();
      experience.published_snapshot = snapshot;
      experience.published_revision += 1;
      experience.published_at = now;
      experience.draft_version += 1;
      experience.updated_at = now;
      return ok(this.draft(experience));
    }

    const blockMatch = /^\/api\/v1\/blocks\/([^/]+)$/.exec(path);
    if (blockMatch) {
      if (!this.user) {
        return fail(401, 'unauthenticated', 'You need to log in.');
      }
      if (method === 'PATCH') {
        const ifMatch = this.parseIfMatch(headers);
        if (ifMatch === null) {
          return this.invalidIfMatch();
        }
        const found = this.findBlock(blockMatch[1]);
        if (!found || !this.user) {
          return fail(404, 'not_found', 'Block not found.');
        }
        const { experience, block } = found;
        if (experience.draft_version !== ifMatch) {
          return this.staleDraft(experience);
        }
        const payload = asRecord(body);
        if (
          Object.keys(payload).some((key) => key !== 'config') ||
          !Object.prototype.hasOwnProperty.call(payload, 'config')
        ) {
          return validationFail([
            { loc: ['body'], msg: 'Provide only config.', type: 'value_error' },
          ]);
        }
        const validation = validateMockBlock(block.type, payload.config);
        if (Array.isArray(validation)) {
          return fail(422, 'validation_error', 'Block configuration is invalid.', {
            errors: validation,
          });
        }
        block.config = validation;
        this.bumpDraft(experience);
        return ok(this.draft(experience));
      }
      if (method === 'DELETE') {
        const ifMatch = this.parseIfMatch(headers);
        if (ifMatch === null) {
          return this.invalidIfMatch();
        }
        const found = this.findBlock(blockMatch[1]);
        if (!found) {
          return fail(404, 'not_found', 'Block not found.');
        }
        const { experience } = found;
        if (experience.draft_version !== ifMatch) {
          return this.staleDraft(experience);
        }
        experience.blocks = experience.blocks
          .filter((block) => block.id !== blockMatch[1])
          .map((block, index) => ({ ...block, position: index }));
        this.bumpDraft(experience);
        return ok(this.draft(experience));
      }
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
        const ifMatch = this.parseIfMatch(headers);
        if (ifMatch === null) {
          return this.invalidIfMatch();
        }
        if (!experience) {
          return fail(404, 'not_found', 'Experience not found.');
        }
        if (experience.draft_version !== ifMatch) {
          return this.staleDraft(experience);
        }
        if (hasTitle) {
          experience.title = title;
        }
        if (hasDescription) {
          experience.description = description;
        }
        this.bumpDraft(experience);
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
