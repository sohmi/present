import type {
  BattlePhase,
  BlockState,
  ExperienceDraft,
  ExperienceSummary,
  HostBattleParticipant,
  HostBlock,
  HostParticipant,
  HostSessionState,
  OwnSubmission,
  ParticipantInfo,
  PollDistribution,
  PollStat,
  PublicBlock,
  PublicSessionState,
  SessionAction,
  SessionStatus,
  SessionSummary,
  User,
} from '../lib/api';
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

export interface SeedBattleParticipant {
  participant_id: string;
  display_name?: string;
  side: 0 | 1;
  total?: number;
}

export interface SeedBattle {
  phase?: BattlePhase;
  remaining_ms?: number | null;
  totals?: number[];
  participant_counts?: number[];
  winner_side?: number | null;
  participants?: SeedBattleParticipant[];
}

export type SeedBlock = Block & { state?: BlockState; battle?: SeedBattle };

export interface SeedParticipant {
  id?: string;
  display_name: string;
  joined_at?: string;
  connected?: boolean;
}

export interface SeedResponse {
  id?: string;
  participant_id: string;
  block_id: string;
  answer: string;
  idempotency_key?: string;
  created_at?: string;
}

export interface SeedSessionOptions {
  id?: string;
  experience_id?: string;
  experience_title: string;
  blocks?: SeedBlock[];
  status?: SessionStatus;
  current_block_id?: string | null;
  join_code?: string;
  published_revision?: number;
  revision?: number;
  participants?: SeedParticipant[];
  poll_tallies?: Record<string, Record<string, number>>;
  responses?: SeedResponse[];
  created_at?: string;
  started_at?: string | null;
  ended_at?: string | null;
}

export interface MockPresence {
  connectedCount: number;
  connectedIds: string[];
}

export interface MockResponse {
  id: string;
  session_id: string;
  participant_id: string;
  block_id: string;
  answer: string;
  idempotency_key: string;
  request_hash: string;
  created_at: string;
}

export interface MockBattle {
  phase: BattlePhase;
  remaining_ms: number | null;
  deadline: number | null;
  totals: [number, number];
  participant_counts: [number, number];
  winner_side: number | null;
  participants: HostBattleParticipant[];
}

interface BattleSnapshotFields {
  title: string;
  emojis: string[];
  state: BlockState;
  phase: BattlePhase;
  remaining_ms: number | null;
  totals: number[];
  participant_counts: number[];
  winner_side?: number | null;
  own_side?: number | null;
  own_total?: number;
  participants?: HostBattleParticipant[];
}

export interface MockSession {
  id: string;
  experience_id: string;
  experience_title: string;
  published_revision: number;
  status: SessionStatus;
  join_code: string;
  current_block_id: string | null;
  revision: number;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  blocks: HostBlock[];
  participants: HostParticipant[];
  tallies: Record<string, Record<string, number>>;
  responses: MockResponse[];
  battles: Record<string, MockBattle>;
}

const SESSION_ACTIONS: readonly SessionAction[] = [
  'next',
  'previous',
  'open',
  'close',
  'reveal',
  'pause',
  'resume',
  'end',
];

const SESSION_STATUSES: readonly SessionStatus[] = ['lobby', 'live', 'paused', 'ended'];

const JOIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

type MockActionResult = { ok: true } | { ok: false; status: number; code: string; message: string };

export interface MockApiOptions {
  user?: User;
  accounts?: SeedAccount[];
  experiences?: Array<Partial<ExperienceDraft> & { title: string }>;
  sessions?: SeedSessionOptions[];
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
    emoji_battle: ['title', 'emojis'],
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
  if (
    record.emojis !== undefined &&
    record.emojis !== null &&
    (!Array.isArray(record.emojis) || record.emojis.some((emoji) => typeof emoji !== 'string'))
  ) {
    issues.push({
      loc: ['body', 'config', 'emojis'],
      msg: 'Emojis must be a list of strings.',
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
  sessions: MockSession[] = [];
  participant: { participant: ParticipantInfo; sessionId: string } | null = null;
  /** Overrides presence returned by REST host-state calls (for host presence tests). */
  restPresence: Record<string, MockPresence> = {};
  requests: RecordedRequest[] = [];
  csrfToken: string;

  private forcedErrors: ForcedError[] = [];
  private idCounter = 0;
  private clock = 0;
  private joinCodeCounter = 0;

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
    for (const seed of options.sessions ?? []) {
      this.addSession(seed);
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

  addSession(seed: SeedSessionOptions): MockSession {
    const id = seed.id ?? this.nextId('ses');
    const status = seed.status ?? 'lobby';
    const rawBlocks = seed.blocks ?? [];
    const provisionalCurrent =
      seed.current_block_id !== undefined
        ? seed.current_block_id
        : status === 'lobby'
          ? null
          : (rawBlocks[0]?.id ?? null);
    const blocks: HostBlock[] = rawBlocks
      .map((block, index) => ({
        id: block.id,
        position: index,
        type: block.type,
        config: this.clone(block.config),
        state:
          block.state ??
          (block.id === provisionalCurrent && block.type !== 'poll' ? 'open' : 'pending'),
      }))
      .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)) as HostBlock[];

    let joinCode = seed.join_code ?? '';
    if (!joinCode) {
      do {
        joinCode = this.nextJoinCode();
      } while (
        this.sessions.some(
          (session) => session.join_code === joinCode && session.status !== 'ended',
        )
      );
    }

    const session: MockSession = {
      id,
      experience_id: seed.experience_id ?? this.nextId('exp'),
      experience_title: seed.experience_title,
      published_revision: seed.published_revision ?? 1,
      status,
      join_code: joinCode,
      current_block_id: provisionalCurrent,
      revision: seed.revision ?? 0,
      created_at: seed.created_at ?? this.nextTimestamp(),
      started_at: seed.started_at ?? null,
      ended_at: seed.ended_at ?? null,
      blocks,
      participants: [],
      tallies: seed.poll_tallies ? this.clone(seed.poll_tallies) : {},
      responses: [],
      battles: {},
    };
    this.sessions.push(session);
    for (const participant of seed.participants ?? []) {
      this.addParticipant(id, participant);
    }
    for (const response of seed.responses ?? []) {
      session.responses.push({
        id: response.id ?? this.nextId('resp'),
        session_id: id,
        participant_id: response.participant_id,
        block_id: response.block_id,
        answer: response.answer,
        idempotency_key: response.idempotency_key ?? this.nextId('key'),
        request_hash: this.responseFingerprint(response.block_id, response.answer),
        created_at: response.created_at ?? this.nextTimestamp(),
      });
      const counts = { ...(session.tallies[response.block_id] ?? {}) };
      counts[response.answer] = (counts[response.answer] ?? 0) + 1;
      session.tallies[response.block_id] = counts;
    }
    for (const raw of rawBlocks) {
      if (raw.type !== 'emoji_battle') {
        continue;
      }
      const stored = blocks.find((block) => block.id === raw.id);
      if (stored) {
        session.battles[stored.id] = this.initialBattle(stored, raw.battle, session);
      }
    }
    return session;
  }

  private initialBattle(
    block: HostBlock,
    seed: SeedBattle | undefined,
    session: MockSession,
  ): MockBattle {
    const participants: HostBattleParticipant[] = (seed?.participants ?? []).map((row) => {
      const roster = session.participants.find((item) => item.id === row.participant_id);
      return {
        participant_id: row.participant_id,
        display_name: row.display_name ?? roster?.display_name ?? '',
        side: row.side,
        total: row.total ?? 0,
      };
    });
    const derivedTotals: [number, number] = [0, 0];
    const derivedCounts: [number, number] = [0, 0];
    for (const row of participants) {
      if (row.side === 0 || row.side === 1) {
        derivedCounts[row.side] += 1;
        derivedTotals[row.side] += row.total;
      }
    }
    const totals: [number, number] =
      participants.length > 0
        ? derivedTotals
        : seed?.totals
          ? [seed.totals[0] ?? 0, seed.totals[1] ?? 0]
          : [0, 0];
    const participantCounts: [number, number] =
      participants.length > 0
        ? derivedCounts
        : seed?.participant_counts
          ? [seed.participant_counts[0] ?? 0, seed.participant_counts[1] ?? 0]
          : [0, 0];
    const derivedPhase: BattlePhase =
      block.state === 'pending' ||
      block.state === 'ready' ||
      block.state === 'active' ||
      block.state === 'finalized'
        ? block.state
        : 'open';
    const phase: BattlePhase =
      block.state === 'finalized' ? 'finalized' : (seed?.phase ?? derivedPhase);
    const remaining =
      seed && Object.prototype.hasOwnProperty.call(seed, 'remaining_ms')
        ? (seed.remaining_ms ?? null)
        : phase === 'ready'
          ? 3000
          : phase === 'active' || phase === 'grace'
            ? 20000
            : phase === 'finalized'
              ? 0
              : null;
    let winnerSide: number | null = null;
    if (phase === 'finalized') {
      if (seed && Object.prototype.hasOwnProperty.call(seed, 'winner_side')) {
        winnerSide = seed.winner_side ?? null;
      } else if (totals[0] !== totals[1]) {
        winnerSide = totals[0] > totals[1] ? 0 : 1;
      }
    }
    return {
      phase,
      remaining_ms: remaining,
      deadline: null,
      totals,
      participant_counts: participantCounts,
      winner_side: winnerSide,
      participants,
    };
  }

  private ensureBattle(session: MockSession, block: HostBlock): MockBattle {
    let battle = session.battles[block.id];
    if (!battle) {
      battle = this.initialBattle(block, undefined, session);
      session.battles[block.id] = battle;
    }
    if (block.state === 'finalized' && battle.phase !== 'finalized') {
      this.finalizeBattle(battle);
    }
    return battle;
  }

  private openBattle(session: MockSession, block: HostBlock): MockBattle {
    const battle = this.ensureBattle(session, block);
    battle.phase = 'open';
    battle.remaining_ms = null;
    battle.deadline = null;
    return battle;
  }

  private recomputeBattleTotals(battle: MockBattle): void {
    const totals: [number, number] = [0, 0];
    const counts: [number, number] = [0, 0];
    for (const row of battle.participants) {
      if (row.side === 0 || row.side === 1) {
        counts[row.side] += 1;
        totals[row.side] += row.total;
      }
    }
    battle.totals = totals;
    battle.participant_counts = counts;
  }

  private finalizeBattle(battle: MockBattle): void {
    if (battle.participants.length > 0) {
      this.recomputeBattleTotals(battle);
    }
    battle.phase = 'finalized';
    battle.remaining_ms = 0;
    battle.deadline = null;
    battle.winner_side =
      battle.totals[0] === battle.totals[1] ? null : battle.totals[0] > battle.totals[1] ? 0 : 1;
  }

  private battleRemaining(battle: MockBattle): number | null {
    if (battle.phase === 'pending' || battle.phase === 'open') {
      return null;
    }
    if (battle.phase === 'finalized') {
      return 0;
    }
    if (battle.deadline !== null) {
      return Math.max(0, Math.round(battle.deadline - Date.now()));
    }
    return battle.remaining_ms;
  }

  private battleSnapshot(
    session: MockSession,
    block: HostBlock & { type: 'emoji_battle' },
    battle: MockBattle,
    options: { includeParticipants?: boolean; viewerParticipantId?: string } = {},
  ): BattleSnapshotFields {
    const participants = battle.participants.map((row) => {
      const roster = session.participants.find((item) => item.id === row.participant_id);
      return {
        participant_id: row.participant_id,
        display_name: row.display_name || roster?.display_name || '',
        side: row.side,
        total: row.total,
      };
    });
    const snapshot: BattleSnapshotFields = {
      title: block.config.title ?? '',
      emojis: [...block.config.emojis],
      state: block.state,
      phase: battle.phase,
      remaining_ms: this.battleRemaining(battle),
      totals: [...battle.totals],
      participant_counts: [...battle.participant_counts],
    };
    if (block.state === 'finalized' || battle.phase === 'finalized') {
      snapshot.winner_side = battle.winner_side;
    }
    if (options.viewerParticipantId !== undefined) {
      const own = participants.find((row) => row.participant_id === options.viewerParticipantId);
      snapshot.own_side = own ? own.side : null;
      snapshot.own_total = own ? own.total : 0;
    }
    if (options.includeParticipants) {
      snapshot.participants = participants;
    }
    return snapshot;
  }

  private responseFingerprint(blockId: string, answer: unknown): string {
    return JSON.stringify({ answer, block_id: blockId });
  }

  addParticipant(sessionId: string, seed: SeedParticipant): HostParticipant {
    const session = this.findSession(sessionId);
    if (!session) {
      throw new Error(`Unknown session ${sessionId}`);
    }
    const participant: HostParticipant = {
      id: seed.id ?? this.nextId('par'),
      display_name: seed.display_name,
      joined_at: seed.joined_at ?? this.nextTimestamp(),
      connected: seed.connected ?? false,
    };
    session.participants.push(participant);
    if (participant.connected) {
      const presence = this.restPresence[sessionId] ?? { connectedCount: 0, connectedIds: [] };
      if (!presence.connectedIds.includes(participant.id)) {
        this.restPresence[sessionId] = {
          connectedCount: presence.connectedCount + 1,
          connectedIds: [...presence.connectedIds, participant.id],
        };
      }
    }
    return this.clone(participant);
  }

  hostState(sessionId: string, presenceOverride?: MockPresence | null): HostSessionState {
    const session = this.findSession(sessionId);
    if (!session) {
      throw new Error(`Unknown session ${sessionId}`);
    }
    const presence =
      presenceOverride !== undefined
        ? presenceOverride
        : (this.restPresence[sessionId] ?? { connectedCount: 0, connectedIds: [] });
    const connectedIds = new Set(presence?.connectedIds ?? []);
    const pollStats: Record<string, PollStat> = {};
    for (const block of session.blocks) {
      if (block.type !== 'poll') {
        continue;
      }
      const rawCounts = session.tallies[block.id] ?? {};
      const counts: Record<string, number> = {};
      for (const option of block.config.options) {
        const value = rawCounts[option];
        counts[option] = typeof value === 'number' ? value : 0;
      }
      const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
      pollStats[block.id] = { submission_count: total, tally: { counts, total } };
    }
    const blocks = session.blocks.map((block) => {
      const entry = this.clone(block);
      if (block.type === 'emoji_battle' && block.id === session.current_block_id) {
        const battle = this.ensureBattle(session, block);
        Object.assign(
          entry,
          this.battleSnapshot(session, block, battle, { includeParticipants: true }),
        );
      }
      return entry;
    });
    return {
      session_id: session.id,
      experience_id: session.experience_id,
      experience_title: session.experience_title,
      published_revision: session.published_revision,
      join_code: session.join_code,
      join_url: this.joinUrl(session.join_code),
      status: session.status,
      revision: session.revision,
      current_block_id: session.current_block_id,
      blocks,
      participant_count: session.participants.length,
      connected_count: presence ? presence.connectedCount : 0,
      participants: session.participants.map((participant) => ({
        ...participant,
        connected: connectedIds.has(participant.id),
      })),
      poll_stats: pollStats,
    };
  }

  publicState(sessionId: string, participantId?: string | null): PublicSessionState {
    const session = this.findSession(sessionId);
    if (!session) {
      throw new Error(`Unknown session ${sessionId}`);
    }
    const viewerId =
      participantId === undefined
        ? this.participant?.sessionId === sessionId
          ? this.participant.participant.id
          : null
        : participantId;
    let ownSubmission: OwnSubmission | null = null;
    if (viewerId && session.current_block_id) {
      const own = session.responses.find(
        (response) =>
          response.participant_id === viewerId && response.block_id === session.current_block_id,
      );
      if (own) {
        ownSubmission = {
          id: own.id,
          block_id: own.block_id,
          answer: own.answer,
          created_at: own.created_at,
        };
      }
    }
    const current =
      session.current_block_id === null
        ? null
        : (session.blocks.find((block) => block.id === session.current_block_id) ?? null);
    let currentBlock: PublicBlock | null = null;
    let submissionCount: number | null = null;
    let distribution: PollDistribution | null = null;
    if (current) {
      if (current.type !== 'poll') {
        const base: PublicBlock = {
          id: current.id,
          type: current.type,
          position: current.position,
          state: current.state,
          config: this.clone(current.config),
        };
        if (current.type === 'emoji_battle') {
          const battle = this.ensureBattle(session, current);
          Object.assign(
            base,
            this.battleSnapshot(session, current, battle, {
              viewerParticipantId: viewerId ?? undefined,
            }),
          );
        }
        currentBlock = base;
      } else if (current.state === 'pending') {
        currentBlock = {
          id: current.id,
          type: 'poll',
          position: current.position,
          state: 'pending',
          config: { question: current.config.question },
        };
      } else {
        const rawCounts = session.tallies[current.id] ?? {};
        const counts: Record<string, number> = {};
        for (const option of current.config.options) {
          const value = rawCounts[option];
          counts[option] = typeof value === 'number' ? value : 0;
        }
        const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
        currentBlock = {
          id: current.id,
          type: 'poll',
          position: current.position,
          state: current.state,
          config: this.clone(current.config),
        };
        submissionCount = total;
        // Voters see live results; non-voters and Present only see results when revealed.
        if (current.state === 'revealed' || ownSubmission !== null) {
          distribution = { counts, total };
        }
      }
    }
    return {
      session_id: session.id,
      experience_title: session.experience_title,
      join_code: session.join_code,
      join_url: this.joinUrl(session.join_code),
      participant_count: session.participants.length,
      status: session.status,
      revision: session.revision,
      current_block_id: session.current_block_id,
      current_block: currentBlock,
      submission_count: submissionCount,
      distribution,
      own_submission: ownSubmission,
    };
  }

  private nextJoinCode(): string {
    let value = this.joinCodeCounter;
    this.joinCodeCounter += 1;
    const chars = Array.from({ length: 6 }, () => JOIN_CODE_ALPHABET[0]);
    for (let index = chars.length - 1; index >= 0; index -= 1) {
      chars[index] = JOIN_CODE_ALPHABET[value % JOIN_CODE_ALPHABET.length];
      value = Math.floor(value / JOIN_CODE_ALPHABET.length);
    }
    return chars.join('');
  }

  private joinUrl(joinCode: string): string {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://localhost:3000';
    return `${origin.replace(/\/$/, '')}/s/${joinCode}`;
  }

  private findSession(sessionId: string): MockSession | undefined {
    return this.sessions.find((session) => session.id === sessionId);
  }

  private findSessionByCode(code: string): MockSession | undefined {
    const matches = this.sessions.filter((session) => session.join_code === code);
    if (matches.length === 0) {
      return undefined;
    }
    const active = matches.filter((session) => session.status !== 'ended');
    if (active.length > 0) {
      return active[0];
    }
    return [...matches].sort(
      (a, b) =>
        (b.ended_at ?? '').localeCompare(a.ended_at ?? '') ||
        b.created_at.localeCompare(a.created_at) ||
        b.id.localeCompare(a.id),
    )[0];
  }

  private sessionSummary(session: MockSession): SessionSummary {
    return {
      id: session.id,
      experience_id: session.experience_id,
      experience_title: session.experience_title,
      published_revision: session.published_revision,
      status: session.status,
      join_code: session.join_code,
      join_url: this.joinUrl(session.join_code),
      current_block_id: session.current_block_id,
      revision: session.revision,
      created_at: session.created_at,
      started_at: session.started_at,
      ended_at: session.ended_at,
    };
  }

  private sanitizeDisplayName(
    raw: string,
  ): { ok: true; value: string } | { ok: false; message: string } {
    const stripped = raw.replace(/\p{Cc}/gu, '').trim();
    if (!stripped) {
      return { ok: false, message: 'Display name must not be empty.' };
    }
    if (stripped.length > 30) {
      return { ok: false, message: 'Display name must be at most 30 characters.' };
    }
    return { ok: true, value: stripped };
  }

  private applyMockAction(session: MockSession, action: SessionAction): MockActionResult {
    const failAction = (code: string, message: string): MockActionResult => ({
      ok: false,
      status: 409,
      code,
      message,
    });
    const invalid = (message: string): MockActionResult => failAction('invalid_action', message);

    const ordered = [...session.blocks].sort(
      (a, b) => a.position - b.position || a.id.localeCompare(b.id),
    );
    if (session.status === 'ended') {
      return failAction('session_ended', 'This session has ended.');
    }
    if (action === 'end') {
      const current = ordered.find((block) => block.id === session.current_block_id);
      if (
        current?.type === 'emoji_battle' &&
        (current.state === 'open' || current.state === 'ready' || current.state === 'active')
      ) {
        current.state = 'finalized';
        this.finalizeBattle(this.ensureBattle(session, current));
      }
      session.status = 'ended';
      session.ended_at = session.ended_at ?? this.nextTimestamp();
      session.revision += 1;
      return { ok: true };
    }
    if (action === 'pause') {
      if (session.status !== 'live') {
        return invalid('Only a live session can be paused.');
      }
      session.status = 'paused';
      session.revision += 1;
      return { ok: true };
    }
    if (action === 'resume') {
      if (session.status !== 'paused') {
        return invalid('Only a paused session can be resumed.');
      }
      session.status = 'live';
      session.revision += 1;
      return { ok: true };
    }
    if (action === 'next' || action === 'previous') {
      if (session.status === 'paused') {
        return invalid('Resume the session before moving between blocks.');
      }
      if (session.status === 'lobby') {
        if (action === 'previous') {
          return invalid('There is no current block in the lobby.');
        }
        if (ordered.length === 0) {
          return failAction('no_next_block', 'This session has no blocks.');
        }
        const target = ordered[0];
        if (target.state === 'pending' && target.type !== 'poll') {
          target.state = 'open';
          if (target.type === 'emoji_battle') {
            this.openBattle(session, target);
          }
        }
        session.status = 'live';
        session.current_block_id = target.id;
        session.started_at = session.started_at ?? this.nextTimestamp();
        session.revision += 1;
        return { ok: true };
      }
      const current = ordered.find((block) => block.id === session.current_block_id);
      if (!current) {
        return invalid('This session has no current block.');
      }
      const currentIndex = ordered.indexOf(current);
      let targetIndex: number;
      if (action === 'next') {
        if (currentIndex >= ordered.length - 1) {
          return failAction('no_next_block', 'There is no next block.');
        }
        targetIndex = currentIndex + 1;
      } else {
        if (currentIndex <= 0) {
          return failAction('no_previous_block', 'There is no previous block.');
        }
        targetIndex = currentIndex - 1;
      }
      const target = ordered[targetIndex];
      if (current.type === 'emoji_battle') {
        if (current.state === 'open' || current.state === 'ready' || current.state === 'active') {
          current.state = 'finalized';
          this.finalizeBattle(this.ensureBattle(session, current));
        }
      } else if (current.state === 'open') {
        current.state = 'closed';
      }
      if (target.state === 'pending' && target.type !== 'poll') {
        target.state = 'open';
        if (target.type === 'emoji_battle') {
          this.openBattle(session, target);
        }
      }
      session.current_block_id = target.id;
      session.revision += 1;
      return { ok: true };
    }

    if (session.status === 'lobby') {
      return invalid(`Action '${action}' is not allowed in the lobby.`);
    }
    if (session.status === 'paused') {
      return invalid('Resume the session before using block controls.');
    }
    const current = ordered.find((block) => block.id === session.current_block_id);
    if (!current) {
      return invalid('This session has no current block.');
    }
    const isPoll = current.type === 'poll';
    const isBattle = current.type === 'emoji_battle';
    if (action === 'open') {
      if (isBattle) {
        if (current.state === 'pending') {
          current.state = 'open';
          this.openBattle(session, current);
        } else if (current.state === 'open') {
          current.state = 'ready';
          const battle = this.ensureBattle(session, current);
          battle.phase = 'ready';
          battle.remaining_ms = 3000;
          battle.deadline = Date.now() + 3000;
        } else if (current.state === 'ready' || current.state === 'active') {
          return failAction('already_started', 'This battle has already started.');
        } else {
          return failAction('battle_finalized', 'This battle has already finished.');
        }
        session.revision += 1;
        return { ok: true };
      }
      if (!isPoll) {
        return invalid('Only a poll can be opened.');
      }
      if (current.state === 'open') {
        return failAction('already_open', 'This poll is already open.');
      }
      if (current.state === 'revealed') {
        return failAction('cannot_reopen_revealed', 'A revealed poll cannot be reopened.');
      }
      current.state = 'open';
      session.revision += 1;
      return { ok: true };
    }
    if (action === 'close') {
      if (!isPoll) {
        return invalid('Only a poll can be closed.');
      }
      if (current.state === 'pending') {
        return failAction('block_not_open', 'This poll is not open.');
      }
      if (current.state !== 'open') {
        return invalid('Only an open poll can be closed.');
      }
      current.state = 'closed';
      session.revision += 1;
      return { ok: true };
    }
    if (action === 'reveal') {
      if (isBattle) {
        if (current.state === 'pending') {
          return failAction('block_not_active', 'This battle is not open.');
        }
        if (current.state === 'finalized') {
          return failAction('already_revealed', 'This battle has already finished.');
        }
        current.state = 'finalized';
        this.finalizeBattle(this.ensureBattle(session, current));
        session.revision += 1;
        return { ok: true };
      }
      if (!isPoll) {
        return invalid('Only a poll can be revealed.');
      }
      if (current.state === 'pending') {
        return failAction('block_not_open', 'This poll is not open.');
      }
      if (current.state === 'revealed') {
        return failAction('already_revealed', 'This poll is already revealed.');
      }
      current.state = 'revealed';
      session.revision += 1;
      return { ok: true };
    }
    return invalid('Unknown session action.');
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

    if (path === '/api/v1/sessions' || path.startsWith('/api/v1/sessions?')) {
      if (!this.user) {
        return fail(401, 'unauthenticated', 'You need to log in.');
      }
      if (method === 'GET') {
        const query = new URLSearchParams(path.split('?')[1] ?? '');
        const status = query.get('status');
        if (status !== null && !SESSION_STATUSES.includes(status as SessionStatus)) {
          return validationFail([
            {
              loc: ['query', 'status'],
              msg: 'Invalid session status filter.',
              type: 'literal_error',
            },
          ]);
        }
        let items = [...this.sessions];
        if (status !== null) {
          items = items.filter((session) => session.status === status);
        }
        items.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
        return ok({ sessions: items.map((session) => this.sessionSummary(session)) });
      }
      if (method === 'POST') {
        const payload = asRecord(body);
        const experienceId = typeof payload.experience_id === 'string' ? payload.experience_id : '';
        if (!experienceId) {
          return validationFail([
            { loc: ['body', 'experience_id'], msg: 'Field required', type: 'missing' },
          ]);
        }
        const experience = this.experiences.find((item) => item.id === experienceId);
        if (!experience) {
          return fail(404, 'not_found', 'Experience not found.');
        }
        const snapshot = experience.published_snapshot;
        if (
          !snapshot ||
          !Array.isArray(snapshot.blocks) ||
          snapshot.blocks.length === 0 ||
          experience.published_revision < 1
        ) {
          return fail(409, 'not_published', 'Publish this experience before launching a session.');
        }
        let joinCode = '';
        do {
          joinCode = this.nextJoinCode();
        } while (
          this.sessions.some(
            (session) => session.join_code === joinCode && session.status !== 'ended',
          )
        );
        const snapshotTitle = typeof snapshot.title === 'string' ? snapshot.title.trim() : '';
        const experienceTitle = (snapshotTitle || experience.title).slice(0, 120);
        const ordered = [...snapshot.blocks].sort(
          (a, b) => a.position - b.position || a.id.localeCompare(b.id),
        );
        const session = this.addSession({
          experience_id: experience.id,
          experience_title: experienceTitle,
          published_revision: experience.published_revision,
          join_code: joinCode,
          status: 'lobby',
          current_block_id: null,
          blocks: ordered.map((block, position) => ({
            ...this.clone(block),
            position,
            state: 'pending',
          })),
        });
        return ok(this.hostState(session.id), 201);
      }
    }

    const presentMatch = /^\/api\/v1\/sessions\/([^/]+)\/present$/.exec(path);
    if (presentMatch && method === 'GET') {
      if (!this.user) {
        return fail(401, 'unauthenticated', 'You need to log in.');
      }
      const session = this.findSession(presentMatch[1]);
      if (!session) {
        return fail(404, 'not_found', 'Session not found.');
      }
      return ok({
        session_id: session.id,
        join_code: session.join_code,
        join_url: this.joinUrl(session.join_code),
        participant_count: session.participants.length,
      });
    }

    const controlMatch = /^\/api\/v1\/sessions\/([^/]+)\/control$/.exec(path);
    if (controlMatch && method === 'POST') {
      if (!this.user) {
        return fail(401, 'unauthenticated', 'You need to log in.');
      }
      const session = this.findSession(controlMatch[1]);
      if (!session) {
        return fail(404, 'not_found', 'Session not found.');
      }
      const payload = asRecord(body);
      const action = typeof payload.action === 'string' ? payload.action : '';
      if (!SESSION_ACTIONS.includes(action as SessionAction)) {
        return validationFail([
          {
            loc: ['body', 'action'],
            msg: 'Input should be a valid session action.',
            type: 'literal_error',
          },
        ]);
      }
      const outcome = this.applyMockAction(session, action as SessionAction);
      if (!outcome.ok) {
        return fail(outcome.status, outcome.code, outcome.message);
      }
      return ok(this.hostState(session.id));
    }

    const sessionMatch = /^\/api\/v1\/sessions\/([^/]+)$/.exec(path);
    if (sessionMatch && method === 'GET') {
      if (!this.user) {
        return fail(401, 'unauthenticated', 'You need to log in.');
      }
      const session = this.findSession(sessionMatch[1]);
      if (!session) {
        return fail(404, 'not_found', 'Session not found.');
      }
      return ok(this.hostState(session.id));
    }

    if (method === 'POST' && path === '/api/v1/join') {
      const payload = asRecord(body);
      const rawCode = typeof payload.code === 'string' ? payload.code.trim() : '';
      const rawName = payload.display_name;
      const errors: ValidationIssue[] = [];
      if (typeof payload.code !== 'string') {
        errors.push({
          loc: ['body', 'code'],
          msg: 'Input should be a valid string',
          type: 'string_type',
        });
      } else if (rawCode.length === 0) {
        errors.push({
          loc: ['body', 'code'],
          msg: 'String should have at least 1 character',
          type: 'string_too_short',
        });
      } else if (rawCode.length > 12) {
        errors.push({
          loc: ['body', 'code'],
          msg: 'String should have at most 12 characters',
          type: 'string_too_long',
        });
      }
      if (typeof rawName !== 'string') {
        errors.push({
          loc: ['body', 'display_name'],
          msg: 'Input should be a valid string',
          type: 'string_type',
        });
      }
      if (errors.length > 0) {
        return validationFail(errors);
      }
      const session = this.findSessionByCode(rawCode.toUpperCase());
      if (!session) {
        return fail(404, 'not_found', 'No session found for that join code.');
      }
      if (session.status === 'ended') {
        return fail(409, 'session_ended', 'This session has ended.');
      }
      let participantInfo: ParticipantInfo | null = null;
      if (this.participant && this.participant.sessionId === session.id) {
        const existing = session.participants.find(
          (item) => item.id === this.participant?.participant.id,
        );
        if (existing) {
          participantInfo = {
            id: existing.id,
            display_name: existing.display_name,
            joined_at: existing.joined_at,
          };
        }
      }
      if (!participantInfo) {
        const sanitized = this.sanitizeDisplayName(typeof rawName === 'string' ? rawName : '');
        if (!sanitized.ok) {
          return validationFail([
            {
              loc: ['body', 'display_name'],
              msg: sanitized.message,
              type: 'value_error',
            },
          ]);
        }
        const normalized = sanitized.value.toLowerCase();
        if (session.participants.some((item) => item.display_name.toLowerCase() === normalized)) {
          return fail(409, 'name_taken', 'That display name is already taken in this session.');
        }
        const created = this.addParticipant(session.id, { display_name: sanitized.value });
        participantInfo = {
          id: created.id,
          display_name: created.display_name,
          joined_at: created.joined_at,
        };
      }
      session.revision += 1;
      this.participant = { participant: participantInfo, sessionId: session.id };
      return ok({
        participant: this.clone(participantInfo),
        state: this.publicState(session.id, participantInfo.id),
      });
    }

    if (method === 'GET' && path === '/api/v1/participant/me') {
      if (!this.participant) {
        return fail(401, 'unauthenticated', 'Join a session first.');
      }
      const session = this.findSession(this.participant.sessionId);
      if (!session) {
        return fail(401, 'unauthenticated', 'Join a session first.');
      }
      return ok({
        participant: this.clone(this.participant.participant),
        state: this.publicState(session.id, this.participant.participant.id),
      });
    }

    if (method === 'POST' && path === '/api/v1/participant/emoji-battle/side') {
      if (!this.participant) {
        return fail(401, 'unauthenticated', 'Join a session first.');
      }
      const session = this.findSession(this.participant.sessionId);
      if (!session) {
        return fail(401, 'unauthenticated', 'Join a session first.');
      }
      const payload = asRecord(body);
      const issues: ValidationIssue[] = [];
      for (const key of Object.keys(payload)) {
        if (!['block_id', 'side'].includes(key)) {
          issues.push({
            loc: ['body', key],
            msg: 'Extra inputs are not permitted',
            type: 'extra_forbidden',
          });
        }
      }
      if (typeof payload.block_id !== 'string') {
        issues.push({
          loc: ['body', 'block_id'],
          msg: 'Input should be a valid string',
          type: 'string_type',
        });
      } else if (payload.block_id.length < 1 || payload.block_id.length > 36) {
        issues.push({
          loc: ['body', 'block_id'],
          msg: 'String should have between 1 and 36 characters',
          type: 'string_too_long',
        });
      }
      if (typeof payload.side !== 'number' || !Number.isInteger(payload.side)) {
        issues.push({
          loc: ['body', 'side'],
          msg: 'Input should be a valid integer',
          type: 'int_type',
        });
      } else if (payload.side < 0 || payload.side > 1) {
        issues.push({
          loc: ['body', 'side'],
          msg: 'Input should be greater than or equal to 0 and less than or equal to 1',
          type: 'greater_than_equal',
        });
      }
      if (issues.length > 0) {
        return validationFail(issues);
      }
      if (session.status === 'paused') {
        return fail(409, 'session_paused', 'This session is paused.');
      }
      if (session.status === 'ended') {
        return fail(409, 'session_ended', 'This session has ended.');
      }
      if (session.status !== 'live') {
        return fail(409, 'session_not_live', 'This session is not live.');
      }
      const blockId = payload.block_id as string;
      const side = payload.side as 0 | 1;
      const current = session.blocks.find((block) => block.id === session.current_block_id) ?? null;
      if (!current || current.id !== blockId || current.type !== 'emoji_battle') {
        return fail(409, 'block_not_active', 'This battle is not the current block.');
      }
      if (current.state !== 'pending' && current.state !== 'open') {
        return fail(409, 'side_selection_closed', 'Side selection is closed for this battle.');
      }
      const battle = this.ensureBattle(session, current);
      const participantId = this.participant.participant.id;
      const existing = battle.participants.find((row) => row.participant_id === participantId);
      if (existing) {
        if (existing.side !== side) {
          return fail(409, 'side_locked', 'You have already chosen the other side.');
        }
        return ok({
          participant: this.clone(this.participant.participant),
          state: this.publicState(session.id, participantId),
        });
      }
      battle.participants.push({
        participant_id: participantId,
        display_name: this.participant.participant.display_name,
        side,
        total: 0,
      });
      if (battle.participants.length > 1) {
        this.recomputeBattleTotals(battle);
      } else {
        battle.participant_counts[side] += 1;
      }
      session.revision += 1;
      return ok({
        participant: this.clone(this.participant.participant),
        state: this.publicState(session.id, participantId),
      });
    }

    if (method === 'POST' && path === '/api/v1/participant/emoji-battle/total') {
      if (!this.participant) {
        return fail(401, 'unauthenticated', 'Join a session first.');
      }
      const session = this.findSession(this.participant.sessionId);
      if (!session) {
        return fail(401, 'unauthenticated', 'Join a session first.');
      }
      const payload = asRecord(body);
      const issues: ValidationIssue[] = [];
      for (const key of Object.keys(payload)) {
        if (!['block_id', 'total'].includes(key)) {
          issues.push({
            loc: ['body', key],
            msg: 'Extra inputs are not permitted',
            type: 'extra_forbidden',
          });
        }
      }
      if (typeof payload.block_id !== 'string') {
        issues.push({
          loc: ['body', 'block_id'],
          msg: 'Input should be a valid string',
          type: 'string_type',
        });
      } else if (payload.block_id.length < 1 || payload.block_id.length > 36) {
        issues.push({
          loc: ['body', 'block_id'],
          msg: 'String should have between 1 and 36 characters',
          type: 'string_too_long',
        });
      }
      if (typeof payload.total !== 'number' || !Number.isInteger(payload.total)) {
        issues.push({
          loc: ['body', 'total'],
          msg: 'Input should be a valid integer',
          type: 'int_type',
        });
      } else if (payload.total < 0) {
        issues.push({
          loc: ['body', 'total'],
          msg: 'Input should be greater than or equal to 0',
          type: 'greater_than_equal',
        });
      }
      if (issues.length > 0) {
        return validationFail(issues);
      }
      if (session.status === 'paused') {
        return fail(409, 'session_paused', 'This session is paused.');
      }
      if (session.status === 'ended') {
        return fail(409, 'session_ended', 'This session has ended.');
      }
      if (session.status !== 'live') {
        return fail(409, 'session_not_live', 'This session is not live.');
      }
      const blockId = payload.block_id as string;
      const total = payload.total as number;
      const current = session.blocks.find((block) => block.id === session.current_block_id) ?? null;
      if (!current || current.id !== blockId || current.type !== 'emoji_battle') {
        return fail(409, 'block_not_active', 'This battle is not the current block.');
      }
      const battle = this.ensureBattle(session, current);
      if (current.state === 'finalized') {
        return fail(409, 'battle_finalized', 'This battle has already finished.');
      }
      if (current.state !== 'active' || (battle.phase !== 'active' && battle.phase !== 'grace')) {
        return fail(409, 'battle_not_active', 'This battle is not accepting totals.');
      }
      const participantId = this.participant.participant.id;
      const row = battle.participants.find((item) => item.participant_id === participantId);
      if (!row) {
        return fail(409, 'side_not_chosen', 'Choose a side before tapping.');
      }
      const accepted = Math.max(row.total, total);
      row.total = accepted;
      if (battle.participants.length > 0) {
        this.recomputeBattleTotals(battle);
      }
      return ok({
        block_id: blockId,
        accepted_total: accepted,
        side: row.side,
        state: 'active',
        phase: battle.phase,
        remaining_ms: this.battleRemaining(battle),
      });
    }

    if (method === 'POST' && path === '/api/v1/participant/responses') {
      if (!this.participant) {
        return fail(401, 'unauthenticated', 'Join a session first.');
      }
      const session = this.findSession(this.participant.sessionId);
      if (!session) {
        return fail(401, 'unauthenticated', 'Join a session first.');
      }
      const payload = asRecord(body);
      const issues: ValidationIssue[] = [];
      if (typeof payload.block_id !== 'string') {
        issues.push({
          loc: ['body', 'block_id'],
          msg: 'Input should be a valid string',
          type: 'string_type',
        });
      } else if (payload.block_id.length < 1 || payload.block_id.length > 36) {
        issues.push({
          loc: ['body', 'block_id'],
          msg: 'String should have between 1 and 36 characters',
          type: 'string_too_long',
        });
      }
      if (!('answer' in payload)) {
        issues.push({
          loc: ['body', 'answer'],
          msg: 'Field required',
          type: 'missing',
        });
      }
      if (typeof payload.idempotency_key !== 'string') {
        issues.push({
          loc: ['body', 'idempotency_key'],
          msg: 'Input should be a valid string',
          type: 'string_type',
        });
      } else if (payload.idempotency_key.length < 1 || payload.idempotency_key.length > 128) {
        issues.push({
          loc: ['body', 'idempotency_key'],
          msg: 'String should have between 1 and 128 characters',
          type: 'string_too_long',
        });
      }
      for (const key of Object.keys(payload)) {
        if (!['block_id', 'answer', 'idempotency_key'].includes(key)) {
          issues.push({
            loc: ['body', key],
            msg: 'Extra inputs are not permitted',
            type: 'extra_forbidden',
          });
        }
      }
      if (issues.length > 0) {
        return validationFail(issues);
      }
      const blockId = payload.block_id as string;
      const idempotencyKey = payload.idempotency_key as string;
      const answer = payload.answer;
      const participantId = this.participant.participant.id;
      const fingerprint = this.responseFingerprint(blockId, answer);
      const byKey = session.responses.find(
        (response) =>
          response.participant_id === participantId && response.idempotency_key === idempotencyKey,
      );
      if (byKey) {
        if (byKey.request_hash === fingerprint) {
          return ok({
            id: byKey.id,
            block_id: byKey.block_id,
            answer: byKey.answer,
            created_at: byKey.created_at,
            replayed: true,
          });
        }
        return fail(
          409,
          'idempotency_key_reused',
          'This idempotency key was already used for a different request.',
        );
      }
      const existing = session.responses.find(
        (response) => response.participant_id === participantId && response.block_id === blockId,
      );
      if (existing) {
        return fail(409, 'already_submitted', 'You have already voted in this poll.', {
          existing_answer: existing.answer,
        });
      }
      if (session.status === 'ended') {
        return fail(409, 'session_ended', 'This session has ended.');
      }
      if (session.status === 'paused') {
        return fail(409, 'session_paused', 'The session is paused.');
      }
      if (session.status !== 'live') {
        return fail(409, 'session_not_live', 'The session is not live.');
      }
      const currentBlock =
        session.blocks.find((block) => block.id === session.current_block_id) ?? null;
      if (!currentBlock || currentBlock.id !== blockId || currentBlock.type !== 'poll') {
        return fail(409, 'block_not_active', 'This block is not the current block.');
      }
      if (currentBlock.state === 'pending') {
        return fail(409, 'block_not_open', 'This poll is not open yet.');
      }
      if (currentBlock.state === 'closed') {
        return fail(409, 'block_closed', 'Voting is closed for this poll.');
      }
      if (currentBlock.state === 'revealed') {
        return fail(409, 'already_revealed', 'These results have already been revealed.');
      }
      if (typeof answer !== 'string' || !currentBlock.config.options.includes(answer)) {
        return fail(422, 'invalid_answer', 'Choose one of the poll options.');
      }
      const created: MockResponse = {
        id: this.nextId('resp'),
        session_id: session.id,
        participant_id: participantId,
        block_id: blockId,
        answer,
        idempotency_key: idempotencyKey,
        request_hash: fingerprint,
        created_at: this.nextTimestamp(),
      };
      session.responses.push(created);
      const counts = { ...(session.tallies[blockId] ?? {}) };
      counts[answer] = (typeof counts[answer] === 'number' ? counts[answer] : 0) + 1;
      session.tallies[blockId] = counts;
      session.revision += 1;
      return ok(
        {
          id: created.id,
          block_id: created.block_id,
          answer: created.answer,
          created_at: created.created_at,
          replayed: false,
        },
        201,
      );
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
