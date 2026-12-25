# Interactive Experience Platform — Vertical Slice Build Plan

**Revision:** 3.4 (full-screen block-focused Participant and Present stages with per-block colour, short transitions, animated result bars and reduced-motion support)
**Status:** Approved direction for implementation — no code written yet
**Source:** `interactive_experience_platform_project_blueprint.pdf` (17 pages)
**Project folder:** `interactive-experience-platform/`
**Plan date:** 2026-12-23

> Revision 3 changes: cookie-aware rejoin, corrected block-state invariant, non-reopening navigation plus explicit `open` host action, history preservation after experience deletion, revealed-result visibility scoped to the current block, concrete M0/M2/M3 build notes, and `emoji_battle` specified as a post-M4 feature outside the initial slice.
>
> Revision 3.1 changes: pending polls stay pending on arrival and require the explicit host `open` action (including from the lobby); block-state invariant wording corrected; ended-session precedence for `/join` and code-reuse lookup order; connected count defined as unique participants with ≥1 open participant socket (host/Present sockets excluded); API base-path statement; block-deletion compaction, socket-mailbox revision rule, and 1-second `emoji_battle` flush made normative wording.
>
> Revision 3.2 changes: join-code fallback selects the most recently ended session (`ended_at DESC`); presence fields are added by each socket's sender immediately before sending and the host client reads presence only from WebSocket messages; "Secretary rule" renamed to "State-change rule".
>
> Revision 3.3 changes: participants see live poll results only after submitting their own vote for the current poll; before that, the server must not send them tallies unless the host has revealed. Present's reveal-only result rules are unchanged.
>
> Revision 3.4 changes: Participant and Present are rebuilt around the current block as a full-screen stage with large typography and the block's colour (welcome coral, content soft blue, poll green); block changes enter with a short transition, result bars grow and update with a short animation, and all motion is disabled under `prefers-reduced-motion`.

---

## 1. What we are building first

A working end-to-end **vertical slice** of the platform, as recommended in the blueprint (§13):

> A host signs up, creates a reusable experience from blocks (welcome, content, poll), publishes it, launches a live session, participants join from their phones with a short code, the host opens the poll, participants vote, the host sees live results and reveals them to the room, then ends the session. Refreshing or briefly losing connection never loses a vote or breaks the screen.

Everything is built so quiz scoring, the leaderboard, uploads, export, and `emoji_battle` drop in later without rework.

### In scope

| Area | Included |
|---|---|
| **Host auth** | Signup, login, logout, current-user endpoint (opaque session cookie) |
| **Dashboard** | List, create, rename, duplicate, delete (soft) experiences; recent sessions (including ended sessions of soft-deleted experiences) |
| **Editor** | Add / configure / reorder / remove blocks; preview; publish; optimistic concurrency on every draft edit |
| **Blocks** | `welcome`, `content` (text + optional image URL), `poll` (single-choice, one vote per participant) |
| **Sessions** | Start from published snapshot; unique 6-character join code + QR; lobby; pause/resume; end (including from lobby) |
| **Participant** | Mobile web join by code or `/s/{code}` link; cookie-aware rejoin; display name; see active block; submit once; acknowledgement; live results after submitting; revealed results |
| **Host** | Control room (host projection: participant count, connected count, active block, live tally, controls), separate Present screen (public projection: join code, QR, current block, results only while a revealed poll is current) |
| **Realtime** | WebSocket snapshots pushed after every committed mutation; fresh snapshot on connect/reconnect; `revision` guard; coalescing per-socket sender queues |
| **Results** | Private live host tally; a participant sees live results for the current poll only after submitting their own vote (or when revealed); Present and non-voters receive no distribution unless the current poll is `revealed` |

### Explicitly deferred (after the slice)

- Quiz scoring, correct answers, explanations, leaderboard
- **`emoji_battle`** — specified in §15, built after M4, outside slice acceptance criteria
- Image uploads (content block takes a URL only)
- Word cloud, Q&A, timer, spinner, rating, ranking, team mode
- Self-paced mode, branching, templates marketplace, AI generation
- Email verification, password reset, invitations, workspace roles beyond owner
- CSV export / session summary screen (data model supports it)
- Version history and rollback, event replay, outbox dispatcher, Redis, multi-instance scaling, 500-participant load tests

---

## 2. Confirmed decisions and environment

| Topic | Decision |
|---|---|
| Folder | `interactive-experience-platform/` in the current directory |
| Working name | Neutral placeholder in UI (product name undecided per blueprint §15) |
| First milestone | Vertical slice above |
| Blueprint target stack | FastAPI · PostgreSQL · Redis · ARQ · React + TS + Tailwind |
| **This machine** | Node 24, npm 11, Python 3.11, git. **No Docker, no Postgres/Redis installed** |

### Slice implementation vs. blueprint target

| Blueprint component | Slice implementation | Later swap |
|---|---|---|
| PostgreSQL | SQLite (`aiosqlite`) via SQLAlchemy 2.0 async + Alembic; WAL, foreign keys on | Change `DATABASE_URL` to Postgres (`asyncpg`); avoid Postgres-only features |
| Redis (cache, presence, fan-out, rate limits) | None. Single process: in-memory WebSocket registry, in-memory fixed-window limiter | Redis + Pub/Sub when multi-instance |
| ARQ workers + outbox | Not in slice. Broadcast happens directly after commit; missed pushes are recovered by snapshot on reconnect/next event | Outbox table + ARQ worker when multi-instance |
| Event log / replay / sequence numbers | Not in slice. Fresh role-filtered snapshot on every connect/reconnect; `sessions.revision` guards ordering | Event log + replay if ever needed (blueprint §9 permits snapshot recovery) |
| Object storage | Not needed (image URLs only) | Media abstraction later |

**Core principle kept from day one:** the database is the source of truth. A vote is acknowledged only after the transaction commits (response row + session revision bump).

---

## 3. Tech stack (slice)

**Backend:** Python 3.11, FastAPI, Pydantic v2, SQLAlchemy 2.0 async, Alembic, `aiosqlite`, `argon2-cffi`, `pytest` + `pytest-asyncio` + `httpx`. Package manager: venv + pip (default).

**Frontend:** Vite + React 18 + TypeScript, Tailwind CSS, React Router, TanStack Query, `qrcode.react`, `nanoid` (client IDs on insecure origins). Framer Motion used sparingly and respecting `prefers-reduced-motion`. Reordering via drag (`@dnd-kit`) plus keyboard-accessible up/down buttons.

**Tooling:** Ruff + mypy (or pyright) backend; ESLint + Prettier frontend; root README with one-command dev scripts.

---

## 4. Repository structure

```
interactive-experience-platform/
├── PLAN.md
├── README.md
├── .gitignore
├── backend/
│   ├── pyproject.toml
│   ├── alembic.ini
│   ├── alembic/versions/
│   ├── app/
│   │   ├── main.py              # app factory, CSRF middleware, routers, static SPA serving
│   │   ├── config.py            # pydantic-settings (PUBLIC_APP_URL, ALLOWED_ORIGINS, COOKIE_SECURE)
│   │   ├── db.py                # engine, PRAGMAs, write_tx helper (single BEGIN IMMEDIATE), retry logic
│   │   ├── core/                # security (argon2, opaque sessions, CSRF), errors, rate limit
│   │   ├── modules/
│   │   │   ├── auth/            # signup, login, logout, me
│   │   │   ├── experiences/     # CRUD, blocks, draft_version concurrency, publish snapshot
│   │   │   ├── sessions/        # lifecycle, state machine, join codes, projections, control
│   │   │   ├── participants/    # join/rejoin, cookies, state
│   │   │   ├── interactions/    # response validation, idempotency, tally
│   │   │   └── realtime/        # connection manager, host/public WS endpoints, sender tasks
│   │   └── ...
│   └── tests/
└── frontend/
    ├── package.json
    ├── vite.config.ts           # server.host: true, proxy /api and /ws
    ├── tailwind.config.ts
    └── src/
        ├── main.tsx, App.tsx, router.tsx
        ├── lib/                 # api client (CSRF header), ws client (revision guard), auth hooks
        ├── components/          # ui primitives, block renderers (shared by preview, host, present, phone)
        └── pages/
            ├── Landing.tsx
            ├── auth/            # Login, Signup
            ├── dashboard/       # Dashboard
            ├── editor/          # Editor, Preview
            ├── host/            # ControlRoom, Present
            └── play/            # Join, Participant
```

Block definitions and renderers are shared across editor preview, control room, Present screen, and participant phone.

---

## 5. Data model

SQLite-friendly types; UUIDs as 36-char strings; timestamps UTC ISO.

| Table | Columns (essentials) | Constraints / indexes |
|---|---|---|
| `users` | id, email, password_hash (argon2id), display_name, created_at | unique email (normalized lowercase) |
| `user_sessions` | id, user_id, token_hash (SHA-256), expires_at, created_at, last_seen_at | index user_id; opaque host cookie backing |
| `experiences` | id, owner_id, title, description, draft_version (int, default 1), published_snapshot (JSON, nullable), published_revision (int, default 0), published_at (nullable), deleted_at (nullable), created_at, updated_at | index (owner_id, updated_at) where deleted_at is null |
| `experience_blocks` | id, experience_id, position, type (`welcome`/`content`/`poll`), config (JSON), created_at, updated_at | **unique (experience_id, position) always enforced**; index (experience_id, position) |
| `sessions` | id, experience_id, host_id, experience_title, published_revision, status (`lobby`/`live`/`paused`/`ended`), join_code, current_block_id (nullable), revision (int, default 0), created_at, started_at, ended_at | unique join_code where status != 'ended' (partial index), so an ended session keeps its code and a later session may reuse it; join-code lookup resolves a non-ended (`lobby`/`live`/`paused`) session first; if there is none, it uses the most recently ended session with that code (`ended_at DESC`); index (host_id, status) |
| `session_blocks` | **session_id, block_id** (composite PK), position, type, config (JSON), state (`pending`/`open`/`closed`/`revealed`) | block_id is the UUID from the published snapshot; same block may appear in many sessions |
| `participants` | id, session_id, display_name, display_name_normalized, token_hash (SHA-256), joined_at, last_seen_at | unique (session_id, display_name_normalized); index session_id |
| `responses` | id, session_id, block_id, participant_id, answer (JSON), idempotency_key, request_hash, created_at | **unique (participant_id, block_id)**; **unique (participant_id, idempotency_key)**; composite FK (session_id, block_id) → session_blocks |

Not in the slice: `experience_versions`, `session_events`, `outbox_events`, `scores`, `rate_limits`, `ws_tickets`. `sessions.revision` replaces sequence numbers; `sessions.current_block_id` is the single pointer, with state stored only on `session_blocks.state`. `emoji_battle` tables are described with that feature in §15 and are not created in the slice.

### Snapshot copying rules

- **Publish** snapshots the current draft into `experiences.published_snapshot` (full ordered block list with ids, types, configs), increments `published_revision`, sets `published_at`. Requires at least one block and valid configs. Later draft edits never touch the snapshot.
- **Launch** (`POST /sessions`) requires a published snapshot and a non-deleted experience. It copies snapshot blocks into `session_blocks` (all `pending`, preserving block ids) and denormalizes `experience_title` and `published_revision` onto the session. Sessions never read live experience/block tables again.
- **Republishing** replaces the snapshot at revision N+1 for *future* sessions only; existing sessions keep their own copies.

### Reordering and deletion with a unique position constraint

`UNIQUE (experience_id, position)` is kept and always enforced (nothing deferred). `PUT /experiences/{id}/blocks/order` runs in one transaction in two phases:

1. Move all of the experience's blocks into a temporary position range that cannot collide with any existing position — e.g. `position = position + OFFSET`, where `OFFSET` is chosen above the largest position currently stored for the experience plus the block count (or equivalently a dedicated high constant, e.g. `1_000_000`, with a check that no stored position reaches it).
2. Assign the final positions `0..n-1` according to the submitted order.

Because every intermediate value stays in the temporary range until phase 2, the unique constraint holds at every statement.

**Block deletion (M2):** deleting a block shifts later positions and would trip the unique constraint halfway through a naive `position = position - 1` update. Block deletion uses the same two-step temporary-range method inside the delete transaction: phase 1 moves the experience's blocks into the temporary range; phase 2 deletes the target block and assigns final positions `0..n-1` to the remaining blocks. `UNIQUE (experience_id, position)` is therefore never violated. Covered by an API test deleting a middle block.

---

## 6. State machine

**Session:** `lobby → live ⇄ paused → ended`
**Block:** `pending → open → closed → revealed`

- **Display blocks** (`welcome`, `content`): use `pending`, `open`, `closed`. They **open automatically on arrival** (when they become the current block, including via `next` from the lobby). `revealed` is unreachable; `reveal`/`open` on a display block are rejected (409).
- **Response blocks** (`poll`): use all four states. A **pending poll stays `pending` on arrival** as the current block; the host must use the explicit `open` action before anyone can vote. Responses are accepted only when session is `live`, poll is the current block, and its state is `open`.

### Invariant (authoritative wording)

> At most one block is `open`, and an open block is always the current block. Unvisited blocks are `pending`; visited blocks keep their state, wherever they sit relative to the current one. A visited poll that was never opened stays `pending`. The current block may also be pending, closed, or revealed. In the lobby, all blocks are `pending` and there is no current block. Ending from the lobby is allowed.

Ended sessions preserve the states and `current_block_id` they had at the moment of ending.

### Session status rules

| Status | Allowed host actions |
|---|---|
| `lobby` | `next` (moves to block at position 0; session → `live`; a display block opens automatically, a pending poll stays `pending` until `open`), `end` (→ `ended`) |
| `live` | `next`, `previous`, `open`, `close`, `reveal`, `pause`, `end` (validity depends on the current block below) |
| `paused` | `resume` (→ `live`, block states unchanged), `end` (→ `ended`) |
| `ended` | none (terminal) |

### Current-block action table

| Action | Display block current | Poll current `pending` | Poll `open` | Poll `closed` | Poll `revealed` |
|---|---|---|---|---|---|
| `open` | 409 | → `open` (**Open poll**) | 409 `already_open` | → `open` (**Reopen poll**) | 409 `cannot_reopen_revealed` |
| `close` | 409 | 409 | → `closed` | 409 | 409 |
| `reveal` | 409 | 409 | → `revealed` (no `close` required) | → `revealed` | 409 |
| `next` / `previous` | leave rule + enter rule | leave rule + enter rule | leave rule + enter rule | leave rule + enter rule | leave rule + enter rule |
| `pause` | session → `paused` | allowed | allowed | allowed | allowed |

- **Leave rule** (block being left via `next`/`previous`): `open → closed`; `pending`, `closed`, and `revealed` stay unchanged. A skipped pending poll therefore stays `pending`.
- **Enter rule** (target block): a `pending` display block becomes `open` automatically on arrival; a `pending` poll **stays `pending`**; `closed` stays `closed`; `revealed` stays `revealed`. This applies to `next` from the lobby as well. Moving back to a closed poll does **not** reopen voting, and moving back to a skipped poll leaves it `pending` until the host uses `open`.
- **Open semantics:** `open` on a current `pending` poll opens submissions deliberately (**Open poll**). `open` on a current `closed` poll reopens submissions deliberately (**Reopen poll**). Existing votes stay recorded and counted; participants who already submitted still cannot change their answer or submit a second vote (unique `(participant_id, block_id)` still applies); participants who have not voted may vote while it is open. A `revealed` poll can never be reopened.
- **UI labelling:** the control-room action shows **Open poll** when the current poll is `pending`, **Reopen poll** when it is `closed`, and is unavailable when `open` or `revealed`.
- **Bounds:** `next` on the last block → 409 `no_next_block`; `previous` on the first block → 409 `no_previous_block`; `previous` in lobby → 409. Ending is always explicit.
- **State-change rule:** only host control actions mutate block states; joins and votes never do.

Implemented as one pure function `apply_action(session_state, blocks, action) -> new_state | error`, shared by all callers and unit-tested across every status × block type × state × action.

### Submission acceptance

A response is accepted only if: session `live`, target block is the current block, block type `poll`, block state `open`, answer valid. A vote on a `pending` poll returns 409 `block_not_open` (see §8 for the exact order and other codes). Otherwise the appropriate 409/422 applies — *after* the idempotency/existing-response checks in §8.

---

## 7. Realtime model

**No event log, no sequence numbers, no replay.** Every message from the server is a complete, authoritative snapshot built inside a single database transaction.

### Endpoints (same-origin, cookie-authenticated, explicit origin allowlist)

| Endpoint | Who | Projection |
|---|---|---|
| `/ws/v1/host/{session_id}` | Host cookie owning the session | **Host projection** (private) |
| `/ws/v1/public/{session_id}` | Session's host **or** a participant of that session (participant cookie) | **Public projection** |

The Present/projector screen is host-authenticated and connects to the **public** endpoint. Allowed `Origin` values come from an explicit `ALLOWED_ORIGINS` config list (local dev origin + the LAN origin used for phone testing); any other origin is rejected at the handshake.

### Projections

`build_state(session, role)` returns everything the client needs in one payload.

**Host projection:**
- session id, join code + join URL, status, revision, current block id
- all blocks with states/configs (for the control strip)
- participant count (from DB) and **connected count**: the number of unique participant IDs with at least one open participant WebSocket for this session. Several tabs for the same participant count once; host and Present sockets do not count. Process-local, derived from the live WebSocket registry — never persisted.
- participant roster (name, joined_at, `connected` flag). Presence fields (connected count + roster `connected` flags) are filled in by the socket's sender immediately before sending, not when the snapshot is queued (see Delivery below).
- per-poll submission counts
- **live tally for polls at any state** (host projection only; sent only to host sockets)

**Public projection:**
- join code + join URL, status (`lobby`/`live`/`paused`/`ended`), revision, current block id
- the current block's public fields and state:
  - display block: type, title, body, image URL, state
  - **current pending poll: type and question only — options are NOT sent.** Phones and the Present screen show **"Waiting for the poll to open"**.
  - current poll `open`/`closed`: type, question, options, state (no distribution in the shared public projection)
  - current poll `revealed`: type, question, options, state, and the distribution
- non-current pending blocks are never sent (only the current pending poll is represented, as type + question)
- submission count for the current poll when it is not pending (`12 votes in`)
- **option distribution** (counts + total; no names, no who-voted-for-what):
  - in the shared public projection and on Present only when the current block is a poll in state `revealed`
  - on an identified participant's own snapshot (REST `/participant/me`, join/rejoin, and that participant's WebSocket frames) only after that participant has submitted their own response for the current poll, or when the poll is `revealed`; before they vote, the server must not send them tallies unless the host has revealed
- for an identified participant connection: that participant's own submission for the current block (or null)

**Participant live results and Present reveal results:** a participant who has voted sees the current poll's live distribution on their own screen and in their own snapshots (open, closed, reopened, paused, and before reveal), while non-voters and Present receive only the submission count until the host reveals. Present's rules are unchanged: results are visible only while the revealed poll is the current block. When the host advances to another block, participants and Present follow the new current block and no longer show that poll's results. Only the host projection retains tallies of past polls.

`paused` and `ended` public states carry the current block/state info required to render the paused/ended screens; `ended` shows no live tally changes and rejects submissions.

### Delivery, ordering, and slow clients

- Every session-mutating transaction (join/rejoin, control action, response) updates `sessions.revision` in that transaction. **The snapshot payload sent to clients is built from the revision and session data read within the same transaction**, so the payload is always a consistent pair (`revision`, state).
- After commit, the handler broadcasts to both endpoints: host projection to host sockets; one shared public projection to public sockets, merging each identified participant's own submission per connection.
- On connect or reconnect the server sends the current snapshot immediately. No replay.
- **Revision guard:** every snapshot includes `revision`. Clients apply a snapshot only if `revision ≥` the highest applied so far. A late REST response can never overwrite a newer WS push.
- **Participant connect/disconnect:** when a participant WebSocket connects or disconnects, the server broadcasts a fresh host snapshot so the connected count stays current. Connected count is the number of unique participant IDs with at least one open participant socket (multiple tabs count once; host and Present sockets do not count). It lives only in the in-process registry and is derived from it.
- **Per-socket sender task + one-item coalescing queue:** each socket has a dedicated sender task and a one-slot "latest snapshot" mailbox. A queued snapshot is replaced **only by a snapshot with the same or a higher `revision`**; a late, older snapshot never overwrites a newer unsent one (the client-side revision guard also ignores stale revisions, but the server keeps the mailbox correct). Older snapshots can never accumulate or delay newer state. Each send has a timeout; a socket that remains slow is disconnected.
- **Presence is added at send time:** each socket's sender adds the connected count and the roster `connected` flags from the in-memory registry **immediately before sending**, not when the snapshot is queued. A snapshot queued before a connect or disconnect therefore still carries the registry's latest presence when it is finally sent (including out-of-order connect/disconnect events).
- **Host client presence source:** the host client takes presence fields (connected count and roster `connected` flags) **only from WebSocket messages**, never from REST responses; REST host state may include them, but the client ignores those fields for presence.
- **Failed send:** any send failure removes and closes that socket; the client reconnects and receives a fresh snapshot.
- **Vote confirmation comes only from the committed HTTP response**, never from a broadcast. The client treats the POST response (201 or replay 200) as the source of truth for "accepted"; broadcasts only bring snapshots.
- REST responses for mutations return the same updated state (host or participant view) as the broadcast; a full refresh recovers from the snapshot endpoint.

---

## 8. API surface

**All REST paths listed in this section are relative to `/api/v1`** — for example, join is `POST /api/v1/join` and participant state is `GET /api/v1/participant/me`. The WebSocket paths in §7 (`/ws/v1/...`) are **not** under `/api/v1`. JSON throughout. Error envelope:

```json
{ "error": { "code": "block_closed", "message": "This poll is no longer accepting responses.", "details": {} } }
```

Status codes: 400 bad request, 401 unauthenticated, 403 forbidden / CSRF failure / origin rejected, 404 not found (also cross-tenant), 409 conflict/state error, 422 validation, 429 rate limited, 503 busy. No 410s.

All non-GET `/api` requests require `X-CSRF-Token` matching the `iep_csrf` cookie (double-submit). `GET /api/v1/csrf` sets the cookie for first-time visitors.

### Auth (host)

| Method | Route | Notes |
|---|---|---|
| POST | `/auth/signup` | email, password (min 8), display_name → creates user + session, sets `iep_session` (HttpOnly, SameSite=Lax, Secure in prod, Path=/, 30 days) |
| POST | `/auth/login` | → sets `iep_session` |
| POST | `/auth/logout` | deletes `user_sessions` row, clears cookie |
| GET | `/auth/me` | current host profile or 401 |

### Experiences & blocks (host cookie, owner-scoped)

All draft mutations require `If-Match: <draft_version>` and perform a conditional update (`WHERE id = ? AND owner_id = ? AND draft_version = ? AND deleted_at IS NULL`); on success `draft_version` increments and the full draft is returned; mismatch → 409 `stale_draft` with current draft.

| Method | Route | Draft version? | Notes |
|---|---|---|---|
| GET | `/experiences` | — | non-deleted, owned, ordered by updated_at |
| POST | `/experiences` | — | create (title) |
| GET | `/experiences/{id}` | — | draft + blocks + published info |
| PATCH | `/experiences/{id}` | ✔ | title / description |
| DELETE | `/experiences/{id}` | — | soft delete; 409 `active_session_exists` if any referencing session is `lobby`, `live`, or `paused` |
| POST | `/experiences/{id}/duplicate` | — | copies draft blocks with new IDs (copy is unpublished) |
| POST | `/experiences/{id}/blocks` | ✔ | `{type, config}` appended; validated per type |
| PATCH | `/blocks/{block_id}` | ✔ | config update; validated |
| DELETE | `/blocks/{block_id}` | ✔ | remove; remaining positions compacted via the same two-step temporary-range method as reorder |
| PUT | `/experiences/{id}/blocks/order` | ✔ | `{block_ids: [...]}` complete permutation, atomic, temp-position-range reorder per §5 |
| POST | `/experiences/{id}/publish` | ✔ | validates ≥1 block + configs; snapshot → `published_revision + 1` |

**Delete and history:** soft delete hides the experience from the dashboard and blocks edits, publishing, and new launches. Ended sessions of a soft-deleted experience **continue to appear in the host's recent session list**, rendered from the session's stored `experience_title` and copied `session_blocks` / responses. Session list and session detail queries never join to or filter by the experience's `deleted_at`.

Server-side block config validation:
- `welcome`: title (1–80), body optional (≤300)
- `content`: title optional (≤80), body optional (≤1000), image_url optional (http(s) URL, ≤500)
- `poll`: question (1–200), 2–8 options (each 1–100 chars, non-empty, unique), single-choice only

### Sessions (host cookie)

| Method | Route | Notes |
|---|---|---|
| POST | `/sessions` | `{experience_id}` → copies published snapshot into `session_blocks`; status `lobby`; unique 6-char code (alphabet 32 unambiguous chars, regenerate on collision); returns host state |
| GET | `/sessions?status=` | host's sessions (including those of soft-deleted experiences), recent first; each includes stored `experience_title` |
| GET | `/sessions/{id}` | host projection |
| GET | `/sessions/{id}/present` | host-authenticated; returns join URL/code (also embedded in public projection) |
| POST | `/sessions/{id}/control` | `{action}` where action ∈ `next`, `previous`, `open`, `close`, `reveal`, `pause`, `resume`, `end`; returns updated host state |

### Participant (participant cookie; no account)

| Method | Route | Notes |
|---|---|---|
| POST | `/join` | `{code, display_name}` → see rejoin rules below. `iep_participant` cookie: HttpOnly, SameSite=Lax, Secure in prod, Path=/, 12 h. |
| GET | `/participant/me` | resolves cookie → participant + session + public state (for refresh/recovery; also works for an ended session). 401 if no valid cookie. |
| POST | `/participant/responses` | `{block_id, answer, idempotency_key}`; see order below |

**Join / rejoin rules:**
1. **Resolve the code:** join-code lookup must still find an ended session. Because a code may be reused after a session ends (unique only among non-ended sessions), lookup resolves a non-ended (`lobby`/`live`/`paused`) session with that code **first**. If there is none, it uses the **most recently ended session with that code (`ended_at DESC`)**.
2. **Ended check takes precedence:** if the resolved session is `ended`, `/join` returns **409 `session_ended`** — even when the request carries a valid `iep_participant` cookie for that session. No participant is created or modified. An existing participant can still recover their ended-session view through `GET /api/v1/participant/me` (cookie-based).
3. **Rejoin with valid cookie (non-ended session):** if the request carries a valid `iep_participant` cookie whose participant belongs to the resolved non-ended session, return **that existing participant** and the current public state (200). Do **not** create a participant, do **not** change the display name; the submitted `display_name` is ignored for this request.
4. **New identity:** if the cookie is missing, invalid/expired, or belongs to a different session, follow the one-identity-per-browser rule — create a new participant for this session (subject to name validation/uniqueness) and overwrite the cookie. The previous session's identity is no longer reachable from this browser.
5. **When join is allowed:** lobby, live, or paused only (see rules 1–2 for ended sessions).
6. Display name: 1–30 chars, trimmed, control chars stripped; unique per session case-insensitive → 409 `name_taken`.

Participant routes take no `session_id` from the client: the server derives the session from the cookie's participant row, so a token is structurally scoped to one session. Invalid/expired/unknown cookie → 401. All state checks are server-side.

### Response submission — exact order

`idempotency_key` is a client-generated `nanoid`; keys are scoped to the participant. `request_hash = SHA-256(canonical JSON {block_id, answer})`. Steps 1–5 run inside the serialized write transaction (§10).

1. Validate request shape; compute `request_hash`.
2. Look up `(participant_id, idempotency_key)`:
   - exists **and** same `request_hash` → **200** with the stored response (`replayed: true`) — regardless of current session/block state.
   - exists **and** different `request_hash` → **409 `idempotency_key_reused`**.
3. Not found, but a response exists for `(participant_id, block_id)` → **409 `already_submitted`**, including `existing_answer` — regardless of state.
4. Validate state and answer:
   - session not live → 409 `session_paused` / `session_ended` / `session_not_live`
   - block is not the current block → 409 `block_not_active`
   - block state `pending` (current poll not opened yet) → 409 `block_not_open`
   - block state `closed` → 409 `block_closed`; block state `revealed` → 409 `already_revealed`
   - answer invalid (unknown option, wrong shape) → 422 `invalid_answer`
5. Insert response; bump `sessions.revision`; read back revision + state; commit; broadcast; **201** with the stored response.

`IntegrityError` on either unique constraint (backstop) → rollback and re-run step 2–3 lookups to return the matching outcome.

---

## 9. Core flows

### Host
1. `/signup` → dashboard.
2. New experience → editor: add `welcome`, `content`, `poll`; configure; reorder; preview.
3. Publish → snapshot revision 1.
4. Launch → session in `lobby`; join code + QR appear on control room and Present screen.
5. `next` → welcome opens automatically → participants see it. `next` → content opens automatically (welcome closes). `next` → the poll becomes current but stays **pending**: phones and Present show the question and "Waiting for the poll to open" (no options).
6. Host uses **Open poll** (`open`) → the poll opens and options appear on phones. (If the host uses `next` to skip it first, the poll stays `pending`.)
7. Participants vote; each voter sees live results on their phone; control room tally updates live; Present shows only "N votes in" and non-voters see no distribution.
8. `close` stops voting without revealing; `next` also closes an open poll while moving on. Moving back to a closed poll shows it closed; **Reopen poll** deliberately reopens it (existing votes kept, no second votes). `reveal` (from open or closed) shows the distribution on all phones and Present while it remains the current block.
9. `next` to another block → public screens follow the new block and no longer show the revealed poll's results.
10. `end` → participants see ended state; session remains in dashboard recent sessions even if the experience is later deleted.

### Participant
1. Open `/s/{code}` or `/join` → code + display name → join.
2. Reopen the same link/page in a browser that already holds this session's participant cookie → same participant and state returned; no duplicate participant, name unchanged.
3. Screen follows the host automatically; **no Next/self-navigation controls exist** — the only actions are Join and Submit.
4. Current poll `pending` → question is shown with **"Waiting for the poll to open"** and no options (and no way to vote). Poll `open` → choose option → Submit → clear "Vote counted" state (motion disabled under reduced motion). Cannot submit twice, including after a reopen.
5. After submitting, the live results chart appears for that participant and updates as votes arrive, even before reveal (closed/reopened too); non-voters see only "N votes in" and no distribution. Current poll `revealed` → results chart appears for everyone; when the host moves to another block, the screen follows the new block and results disappear.
6. Refresh → `GET /participant/me` restores everything from the cookie, including for an ended session (even though `/join` returns 409 `session_ended`) and live results if this participant already voted.
7. Network drop → WebSocket reconnects → fresh snapshot shows the vote as already recorded, live results for that voter, and the current block.

### Reliability guarantees
- Commit-before-ack: the 201/replay response and broadcasts happen only after the transaction commits; vote confirmation is the HTTP response.
- One response per participant per poll enforced by DB unique constraint, independent of open/reopen cycles.
- Retry of an accepted submission always resolves to the stored response (200) even if the poll has closed, reopened, or revealed.
- Any missed push is repaired by the next snapshot (reconnect, any later mutation, page refresh, or the mutation's own HTTP response).
- All authorization and validation server-side.

---

## 10. Concurrency and durability (SQLite)

Connection PRAGMAs: `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=FULL`.

Every write goes through one helper `write_tx`:

1. **Session-scoped mutations** (control actions, joins/rejoins into a session, response submissions): acquire a process-local per-session `asyncio.Lock` (dict keyed by `session_id`) for clean ordering within the single-process slice. Other writes (signup, experience edits) skip this lock.
2. **Explicitly start the transaction with exactly one `BEGIN IMMEDIATE`.** SQLAlchemy/aiosqlite must be configured so no implicit plain `BEGIN` is emitted before it or wrapped around it (e.g. autobegin disabled / manual transaction control); this is verified against the installed Python 3.11 / `aiosqlite` / SQLAlchemy versions in M0, including inspecting the SQL actually emitted.
3. Perform all reads/validation/writes and bump `sessions.revision` (single `UPDATE sessions SET revision = revision + 1 WHERE id = ?`). Read the snapshot inputs (session, blocks, tallies) in this same transaction.
4. Commit. (Broadcast happens after commit.)

Busy handling: on `OperationalError` containing `busy`/`locked`, rollback, back off 25–100 ms jittered, retry the whole transaction up to 3 attempts, then return 503 `{code: "busy", retryable: true}` with `Retry-After: 1`. The idempotency key makes client retry safe.

M0 proves the mechanism with tests: two concurrent write transactions queue/retry without error or interleaving, only one `BEGIN IMMEDIATE` per transaction, and a write held open makes the second writer wait up to `busy_timeout` and then retry per policy.

Simultaneous votes from different participants: serialized by the session lock, each commits in its own transaction. Double-submit from one participant: serialized; second request resolves via the idempotency/existing checks. Correctness rests on DB unique constraints (not the lock), so it survives a future multi-process move.

---

## 11. Security baseline

- Argon2id password hashing.
- Host auth: opaque 256-bit random session token, SHA-256 hash stored in `user_sessions`, 30-day expiry, HttpOnly/SameSite=Lax/Secure-in-prod cookie `iep_session`. No JWTs in JS, no refresh tokens or rotation.
- Participant auth: opaque 256-bit token in HttpOnly cookie `iep_participant`, hash stored on `participants`; 12 h expiry; resolved to session on every request; 401 otherwise.
- CSRF: double-submit cookie `iep_csrf` + required `X-CSRF-Token` header on all non-GET `/api` requests; SameSite=Lax as second layer. Same-origin only: Vite proxy in dev, FastAPI serves built SPA in prod, no CORS enabled.
- WebSockets: authenticated from cookies on handshake; `Origin` header must match the explicit `ALLOWED_ORIGINS` list (e.g. `http://localhost:5173`, `http://<LAN-IP>:5173`) — arbitrary origins are rejected. Host endpoint verifies ownership; public endpoint accepts only the session's host or a participant of that session.
- Server-side ownership scoping in every query; cross-tenant access returns 404.
- Rate limits (in-memory fixed-window; reset on restart): login strict per IP + email (e.g. 10 / 5 min); failed join attempts per IP (e.g. 60 / min); successful joins generous per-IP ceiling (e.g. 1,000 / 10 min — a 500-person room behind one NAT fits) plus per-code ceiling; responses per participant (e.g. 30 / min), not per IP.
- Answer validation and block config validation on the server; request body size limits; display-name sanitisation (trim, 1–30 chars, strip control chars, reject duplicates per session).
- Secrets in `.env` (gitignored), `.env.example` committed. Basic CSP header on the SPA response.

---

## 12. UX and visual direction (from blueprint §6)

- **Mood:** warm, colourful, friendly, energetic, polished. No dark navy gradients, no neon, no mascot.
- **Palette:** warm cream base (`#FFF8F0`), coral/orange primary (`#F4623A`), supporting green, sunflower yellow, soft blue; purple rare. Consistent block colours: welcome = coral, content = soft blue, poll = green. Status: lobby blue, live green, paused yellow, ended neutral.
- **Type:** clean, bold, slightly playful sans (Bricolage Grotesque or Plus Jakarta Sans for display, Inter for body — final pick in M0).
- **Shape:** rounded cards (16–24 px radius), subtle borders, restrained shadows, generous spacing.
- **Screens:**
  - *Landing* — Create / Host / Participate, clear CTA.
  - *Dashboard* — experience cards with colour accents, create action, recent sessions (including ended sessions from deleted experiences).
  - *Editor* — three panes: block library (left), canvas (centre), configuration (right); publish with revision indicator; up/down + drag reorder.
  - *Control room* — host projection: large participant count + connected count, active block, contextual primary action (pending poll: **Open poll**; open poll: Close / Reveal; closed poll: **Reopen poll** / Reveal), next/previous, pause, end, live tally, link to Present.
  - *Present* — public projection at projector scale: a full-screen current-block stage tinted by block type (welcome coral, content soft blue, poll green) with large typography, a brief block-change transition, and compact persistent join code/QR chrome; ladder-free lobby hero with huge join code and large QR; results chart only while a revealed poll is current with animated bars; a current pending poll shows its question and "Waiting for the poll to open" (no options).
  - *Participant* — mobile-first full-screen block stage tinted by block type with large text, ≥48 px tap targets, clear submitted state, works from 320 px width; brief block-change transition; no navigation controls; a pending poll shows "Waiting for the poll to open" with the question and no options; animated live/revealed result bars.
- Accessibility: focus rings, contrast ≥ 4.5:1, reduced-motion respected (no block transition, vote-pop or bar animation under `prefers-reduced-motion`), keyboard-accessible reorder.

---

## 13. Phone / LAN testing setup

- Config `PUBLIC_APP_URL` (backend/frontend env) drives join links and QR codes. Default `http://localhost:5173`; for phone testing set `http://<LAN-IP>:5173` (e.g. `http://192.168.1.20:5173`).
- Config `ALLOWED_ORIGINS` (comma-separated env list) must include the browser origins used for WebSockets, e.g. `http://localhost:5173,http://192.168.1.20:5173`. README documents how to set it; no wildcard.
- Vite dev server binds `host: true` (0.0.0.0); uvicorn binds `--host 0.0.0.0`; Vite proxies `/api` and `/ws` so pages, API, cookies and WebSockets are all same-origin (the browser's Origin is the Vite origin).
- `COOKIE_SECURE=false` in dev (HTTP on LAN), `true` in production.
- `crypto.randomUUID` is unavailable in insecure contexts, so client-side IDs (idempotency keys, `emoji_battle` batch IDs) use `nanoid` (or UUID v4 built on `crypto.getRandomValues`).
- README documents the Windows Firewall prompt to allow Node/Python on private networks.

---

## 14. Milestones

| # | Milestone | Contents | Exit criteria |
|---|---|---|---|
| **M0** | Scaffold | Repo layout, backend factory/config/DB/PRAGMAs/health, **`write_tx` with exactly one explicit `BEGIN IMMEDIATE` verified on Python 3.11 + aiosqlite + SQLAlchemy, plus a concurrent-writes test**, Alembic, CSRF middleware + `/api/v1/csrf`, frontend Vite/TS/Tailwind shell + proxy + design tokens, lint/format/test wiring, README, `.env.example` | Backend boots, `/health` ok, migrations run, frontend shows shell, sample backend + frontend tests pass, SQLite concurrency test passes (queued/retried writes, no interleaving) |
| **M1** | Host auth + dashboard | Signup/login/logout/me with opaque session cookie, Argon2id, protected routes, experience list/create/rename/duplicate/soft-delete, optimistic concurrency on every draft mutation | Host can sign up, log in, manage experiences; auth + ownership + stale-draft tests pass |
| **M2** | Editor + publish | Block schemas + validation, add/edit/remove/reorder (**atomic two-phase temp-position-range reorder and delete-reindex with unique constraint always enforced**), preview, publish snapshot, revision indicator, editor UI | Host builds welcome + content + poll, reorders, publishes; later draft edits do not change the snapshot; stale edits rejected with 409; reorder leaves positions 0..n-1 with no uniqueness conflicts |
| **M3** | Sessions + realtime state machine | `POST /sessions`, join code, QR/Present screen, cookie join/rejoin, WS host + public endpoints, explicit `ALLOWED_ORIGINS`, projections built inside the same transaction as revision, broadcast + revision guard, per-socket sender task with one-item latest-snapshot queue (replace only with same/higher revision) + send timeout/slow-socket disconnect, host snapshot on WS participant connect/disconnect, failed-send socket removal, full control set (**display blocks auto-open on arrival; pending poll stays pending on arrival, including `next` from lobby; explicit `open` = Open poll on pending / Reopen poll on closed; close/reveal on pending → 409; skipped pending poll stays pending**), pause/end | Host launches; two devices join and appear in lobby; state-machine actions per §6 (API tests, incl. navigation never reopening a closed poll, pending poll staying pending until `open`, and `open` semantics); host sees joins/connected count live incl. WS connect/disconnect (connected count = unique participants with ≥1 open participant socket; multiple tabs count once; host/Present sockets excluded); participant and Present follow host changes incl. current pending poll showing type + question without options; reconnect restores state; slow/failed sockets are dropped and recover |
| **M4** | Poll voting + reveal | `/participant/me`, `/participant/responses` with exact idempotency order + constraints (**vote on pending poll → 409 `block_not_open`**), live host tally, reveal, Present results only while revealed poll is current, participant live results only after their own vote (or reveal), participant mobile UI incl. **"Waiting for the poll to open"** state and host **Open poll** step | Two participants join, the poll arrives pending with phones showing "Waiting for the poll to open" and no options; host presses **Open poll** (`open`); two participants vote; host tally updates live; each voter sees live results after voting while non-voters and Present never receive distribution before reveal; Present stops showing results after the host advances; retry after close/reopen/reveal returns stored vote (200); different key returns 409 `already_submitted`; after reopen existing voters still rejected, new voters can vote |
| **M5** | Polish + hardening + QA | Ended states, dashboard recent sessions (incl. soft-deleted experiences' ended sessions), paused/ended UI, loading/empty/error states, in-memory limiter, reduced motion, CSP, focused test suite, manual two-phone LAN QA, demo script | Scripted full journey passes as automated e2e test; manual two-device run via LAN URL succeeds; DoD checklist (blueprint §12) met for slice scope |

*After M4 (specified in §15):* `emoji_battle`. *Later:* quiz block + scoring + leaderboard → session summary + CSV export → image uploads → Q&A / word cloud / timer → outbox + Redis + Postgres + multi-instance + load tests → version history if needed.

---

## 15. Post-M4 feature: `emoji_battle`

**Not part of the initial vertical slice, M0–M5 acceptance criteria, or single-choice poll criteria.** Built after M4 with its own tap and tally flow.

- **Block type:** `emoji_battle` (separate from `poll`; `poll` remains exactly one vote per participant).
- **Unlimited voting is exclusive to `emoji_battle` after M4.** Do not add a vote-mode field to `poll` or implement unlimited voting for polls; polls have no mode toggle and stay single-vote. Unlimited voting (repeat taps/submissions over time) belongs only to this post-M4 `emoji_battle` feature.
- **Participation:** participants can tap repeatedly over time (e.g. repeatedly tapping emoji/option buttons).
- **Client batching:** taps are flushed **every 1 second (1000 ms) or at 20 taps**, whichever comes first. Each batch carries a client-generated batch **ID** (`nanoid`). (Flushing every 250 ms would mean up to 4 writes per second per person, ~400 writes/sec with 100 people tapping; a 1 s flush interval keeps write load around 1 per second per active participant while the 20-tap maximum still bounds batch size.)
- **Retries:** retrying a batch with the same ID returns its prior result and does not count the taps again. The client retains a batch it could not deliver and retries it; batches are processed in order per participant.
- **Durability:** accepted batch IDs and aggregate counts are stored durably in the database (e.g. `emoji_battle_batches` unique on `(participant_id, block_id, batch_id)` plus `emoji_battle_tallies` per `(session_id, block_id, option_id)`), written in one transaction with the revision bump.
- **Rate limit (start values):** per-participant token bucket of **20 taps burst, refilling at 10 taps per second**. If a batch exceeds the available allowance, return a retryable 429 (`code: "tap_rate_limited"`, `details.retry_after_ms`); the client keeps that batch and retries it after the delay.
- **Broadcast throttling:** public tally broadcasts at most once per second per battle; the client may animate taps immediately while the server tally remains authoritative. Host projection may update at the same throttled cadence.
- **Identity caveat:** clearing cookies or using another browser creates a new anonymous identity, so the per-participant limit is a casual anti-spam measure, not strong abuse prevention. Document as an accepted limitation of this feature.

**Tests required for `emoji_battle`:**
- duplicate batch retries return the prior result and do not double-count
- rate limits: burst of 20 allowed, refill at 10/s, excess returns retryable 429, retry after delay succeeds
- client retains and retries a rate-limited batch without losing or duplicating taps
- concurrent batches (same participant and different participants) serialize without lost counts or duplicate acceptance
- public tally broadcasts throttled to at most once per second

---

## 16. Testing plan (focused for the slice)

| Layer | Coverage |
|---|---|
| Unit | `apply_action` state machine — every status × block type × state × action, including the §6 invariant (unvisited pending; visited keep state), display blocks auto-opening on arrival, **pending poll staying pending on arrival (including `next` from lobby) and after being skipped**, leave rule (`pending`/`closed`/`revealed` unchanged), enter rule (pending display → open; pending poll stays pending; closed stays closed; revealed stays revealed), `open` on pending (**Open poll**) and closed (**Reopen poll**), `open` on open/revealed → 409, `close`/`reveal` on pending → 409, ending from lobby; block config validation; answer validation; projection builders (current pending poll includes type + question only and no options; non-current pending blocks never sent; shared public/Present hides unrevealed tallies, roster, and other participants' submissions; a participant's own snapshot includes live distribution only after their own vote (or reveal) and hides it once the poll is no longer current); current-block stage rendering uses per-block colours/transitions and result bars expose final fractional transforms (with reduced-motion CSS disabling motion) |
| API / integration | Auth (signup/login/logout, cookie flags, CSRF rejection), ownership isolation (other host gets 404), draft concurrency (stale If-Match → 409), publish snapshot immutability, launch copies blocks and supports a second launch of the same snapshot, atomic reorder and middle-block deletion under the unique position constraint, delete blocked during lobby/live/paused and allowed after end, **ended sessions of soft-deleted experiences still listed with stored title/blocks**, join rules (code, name uniqueness), **ended check precedence: `/join` → 409 `session_ended` even with a valid participant cookie for that ended session, while `/participant/me` still recovers; join-code lookup finds ended sessions and a reused code resolves to the active session first**, **rejoin with a valid same-session cookie returns the same participant and ignores the submitted name; cookie from another session creates a new identity**, response order (replay 200 after close/reopen/reveal, key reuse 409, already submitted 409, **vote on pending poll → 409 `block_not_open`**, late invalid 409, invalid answer 422), reopen semantics (old voters blocked, new voters accepted) |
| Realtime | WS auth (cookie + explicit origin allowlist), host vs public projection content, **public projection for a current pending poll carries type + question only (no options); non-current pending blocks absent**, snapshot on connect, broadcast on join/action/vote/reveal, voter-only participant snapshots include live counts after their vote while non-voter and Present snapshots omit them until reveal, public reveal payload includes counts and drops them after advancing, revision monotonicity, snapshot built from same-transaction data, host snapshot on WS participant connect/disconnect, **connected count = unique participant IDs with ≥1 open participant socket (multiple tabs count once; host and Present sockets excluded)**, presence (connected count + roster `connected` flags) is read from the registry by the sender immediately before sending rather than at enqueue time, **out-of-order connect/disconnect test** (snapshots queued before/around the events carry the latest registry presence when sent), host client takes presence fields only from WS messages and ignores REST presence fields, coalescing mailbox replaces queued snapshot only with same/higher revision (an older snapshot never replaces a newer queued one), slow-socket timeout and failed-send removal |
| End-to-end | One scripted journey: signup → create → publish → launch → join ×2 → activate (checks block-colour stages and default block/bar animations) → advance to poll (arrives **pending**, public state shows question with no options / "Waiting for the poll to open") → verify vote on pending returns 409 `block_not_open` → host **Open poll** → vote → duplicate submit → close → reopen → verify no second vote → reveal (checks Present honours `prefers-reduced-motion` by disabling motion) → advance → end, over HTTP + WS |
| Manual | Two phones (or phone + laptop) on LAN: join via QR, advance to the pending poll and see "Waiting for the poll to open", host Opens poll, vote (voter sees live results; non-voter/Present do not), refresh mid-poll, close, Reopen poll, reveal, advance away, network toggle |

Out of scope for the slice: 500-participant load tests, instance-failure tests, extensive security matrices. `emoji_battle` tests are listed in §15 and run with that feature.

---

## 17. Accepted slice limitations (documented, not bugs)

- **Participant identity is a browser cookie.** Clearing cookies/storage or switching browsers lets someone rejoin under a new display name and vote again. The slice protects against accidental duplicates; it is not identity-grade for high-stakes votes (later: signed device identity, roster, or host approval).
- **One participant identity per browser at a time** — joining another session replaces the cookie; a valid cookie for the same session rejoins that same participant instead.
- **Single process only.** In-memory WS registry, derived connected count, in-memory rate limits (reset on restart), and per-session asyncio locks don't extend to multiple instances; moving out requires Redis pub/sub + outbox (blueprint path).
- **No event replay/version history.** Reconnect recovery is snapshot-based; republishing overwrites the single published snapshot for future sessions.
- **Dev LAN runs over plain HTTP**, so cookies are non-Secure in dev only.
- **`emoji_battle` per-participant limits are casual anti-spam**, not abuse-proof (cookie identity).

---

## 18. Defaults still open for confirmation

1. **Product name shown in the UI** — placeholder until you choose one.
2. **Poll mode** — single-choice only for the slice (multi-select deferred).
3. **Backend tooling** — venv + pip unless you prefer `uv`.
4. **UI copy** — plain English, generic package names (`app`, `web`).

---

## 19. Effort estimate (rough)

M0 ≈ half a session · M1 ≈ 1 session · M2 ≈ 1–1.5 sessions · M3 ≈ 1.5 sessions · M4 ≈ 1–1.5 sessions · M5 ≈ 1 session.

Total for a tested slice: roughly **6–7 working sessions**. First REST-only demo after M3; full live poll experience after M4. `emoji_battle` is estimated separately once scheduled after M4.
