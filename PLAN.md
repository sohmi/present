# Interactive Experience Platform — Vertical Slice Build Plan

**Revision:** 3.6 (post-M4 `emoji_battle`: 3 s get-ready + 20 s round + 1 s grace, authoritative running totals capped by active time, in-memory totals flushed every 250 ms, side join/lock, auto-finalisation and overdue recovery; aggregate lobby participant count in public projections)
**Status:** Approved direction for implementation — M0–M4 built; `emoji_battle` backend steps 1–6 under implementation (UI follows later)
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
>
> Revision 3.5 changes: `emoji_battle` is redesigned around a 3-second get-ready phase, a 20-second active round and a 1-second grace window; phones report a running total every 500 ms instead of batches; the server keeps the highest accepted total per participant capped at `20 + 15 × active seconds`; each phone chooses and locks a side; totals live in memory and are persisted (with one revision bump and broadcast) at most every 250 ms and again before finalisation; no batch table, token bucket or 429 tap path exists. This revision also adds automatic finalisation, pause/resume deadline freezing, overdue recovery, public live battle scores, tie handling (including 0–0) and the 50-player/20-second load requirement. The old batch-ID/token-bucket/1 Hz design in §15 is superseded.
>
> Revision 3.6 changes: the shared public projection and `GET /sessions/{id}/present` include an aggregate `participant_count` (a number only — no names or roster), updated on join broadcasts. Present's lobby shows "N players in" and bounces the number when it rises, with motion disabled under `prefers-reduced-motion`.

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
- **`emoji_battle`** — specified in §15, built as a post-M4 feature outside slice acceptance criteria (backend built first; UI later)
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
│   │   │   ├── emoji_battle/    # battle lifecycle, side/total API, in-memory totals, 250 ms flusher, timer scheduler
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
| `experience_blocks` | id, experience_id, position, type (`welcome`/`content`/`poll`/`emoji_battle`), config (JSON), created_at, updated_at | **unique (experience_id, position) always enforced**; index (experience_id, position) |
| `sessions` | id, experience_id, host_id, experience_title, published_revision, status (`lobby`/`live`/`paused`/`ended`), join_code, current_block_id (nullable), revision (int, default 0), created_at, started_at, ended_at | unique join_code where status != 'ended' (partial index), so an ended session keeps its code and a later session may reuse it; join-code lookup resolves a non-ended (`lobby`/`live`/`paused`) session first; if there is none, it uses the most recently ended session with that code (`ended_at DESC`); index (host_id, status) |
| `session_blocks` | **session_id, block_id** (composite PK), position, type, config (JSON), state (`pending`/`open`/`closed`/`revealed`/`ready`/`active`/`finalized`) | block_id is the UUID from the published snapshot; same block may appear in many sessions |
| `participants` | id, session_id, display_name, display_name_normalized, token_hash (SHA-256), joined_at, last_seen_at | unique (session_id, display_name_normalized); index session_id |
| `responses` | id, session_id, block_id, participant_id, answer (JSON), idempotency_key, request_hash, created_at | **unique (participant_id, block_id)**; **unique (participant_id, idempotency_key)**; composite FK (session_id, block_id) → session_blocks |
| `emoji_battle_rounds` | **session_id, block_id** (composite PK, FK → session_blocks), ready_ends_at, active_started_at, active_ends_at, grace_ends_at, active_elapsed_ms, paused_phase, paused_remaining_ms, finalized_at, winner_side (nullable 0/1), final_total_0, final_total_1 | one round row per battle block; timestamps UTC ISO; nullable when not applicable |
| `emoji_battle_participants` | **session_id, block_id, participant_id** (composite PK; FK → session_blocks, participants), side (0/1), total (int ≥ 0), updated_at | one row per participant per battle; unique (session_id, block_id, participant_id); side locked once chosen |

Not in the slice: `experience_versions`, `session_events`, `outbox_events`, `scores`, `rate_limits`, `ws_tickets`. `sessions.revision` replaces sequence numbers; `sessions.current_block_id` is the single pointer, with state stored only on `session_blocks.state`. The two `emoji_battle_*` tables are added by the post-M4 `emoji_battle` migration (backend steps 1–6; UI later) and are described in §15; there is no batch table.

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
**Block:** `pending → open → closed → revealed` (display/poll) and `pending → open → ready → active → finalized` (`emoji_battle`)

- **Display blocks** (`welcome`, `content`): use `pending`, `open`, `closed`. They **open automatically on arrival** (when they become the current block, including via `next` from the lobby). `revealed` is unreachable; `reveal`/`open` on a display block are rejected (409).
- **Response blocks** (`poll`): use all four states. A **pending poll stays `pending` on arrival** as the current block; the host must use the explicit `open` action before anyone can vote. Responses are accepted only when session is `live`, poll is the current block, and its state is `open`.
- **Battle blocks** (`emoji_battle`): use `pending`, `open`, `ready`, `active`, `finalized`. A pending battle **auto-opens on arrival** (`open`: side selection allowed, waiting for the host to start). Host `open` on a current `open` battle starts the 3-second get-ready phase (`ready`); `ready → active` after 3 s; the 20-second round is followed by a 1-second grace window (block state stays `active`, projection phase is `grace`); then `finalized` automatically. Side choice is allowed while the current battle is `pending`/`open` and locks once chosen; totals are accepted only while the session is `live`, the battle is current, and its state is `active` (including grace). Pause freezes the current phase's remaining time; resume extends the deadline. Early `reveal`, leaving via `next`/`previous`, or `end` finalizes the battle. `close` is rejected for battles.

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

| Action | Battle current `pending`/`open` | Battle `ready` | Battle `active` | Battle `finalized` |
|---|---|---|---|---|
| `open` | `open` → `ready` (**Start battle**); `pending` → `open` | 409 | 409 | 409 |
| `close` | 409 | 409 | 409 | 409 |
| `reveal` | → `finalized` (early) | → `finalized` (early) | → `finalized` (early) | 409 `already_revealed` |
| `next` / `previous` | finalize + leave rule + enter rule | finalize + leave rule + enter rule | finalize + leave rule + enter rule | leave rule + enter rule |
| `pause` | session → `paused` | session → `paused` (freeze) | session → `paused` (freeze) | session → `paused` |

- **Leave rule** (block being left via `next`/`previous`): `open → closed`; `pending`, `closed`, and `revealed` stay unchanged. A skipped pending poll therefore stays `pending`. A battle in `open`/`ready`/`active` is finalized before leaving; `pending` and `finalized` stay unchanged.
- **Enter rule** (target block): a `pending` display block becomes `open` automatically on arrival; a `pending` poll **stays `pending`**; a `pending` battle **becomes `open`** automatically on arrival; `closed` stays `closed`; `revealed` stays `revealed`; `finalized` stays `finalized`. This applies to `next` from the lobby as well. Moving back to a closed poll does **not** reopen voting, and moving back to a skipped poll leaves it `pending` until the host uses `open`.
- **Open semantics:** `open` on a current `pending` poll opens submissions deliberately (**Open poll**). `open` on a current `closed` poll reopens submissions deliberately (**Reopen poll**). Existing votes stay recorded and counted; participants who already submitted still cannot change their answer or submit a second vote (unique `(participant_id, block_id)` still applies); participants who have not voted may vote while it is open. A `revealed` poll can never be reopened.
- **UI labelling:** the control-room action shows **Open poll** when the current poll is `pending`, **Reopen poll** when it is `closed`, and is unavailable when `open` or `revealed`.
- **Bounds:** `next` on the last block → 409 `no_next_block`; `previous` on the first block → 409 `no_previous_block`; `previous` in lobby → 409. Ending is always explicit.
- **State-change rule:** only host control actions and the battle timer/coordinator mutate block states; joins, side choices and totals never do. (The battle timer's automatic `ready → active → grace → finalized` transitions and early finalisation are applied by the battle lifecycle service in the same transaction as the revision bump.)

Implemented as one pure function `apply_action(session_state, blocks, action) -> new_state | error`, shared by all callers and unit-tested across every status × block type × state × action. Battle timer transitions and overdue recovery are implemented as pure lifecycle functions with an injectable clock (§15).

### Submission acceptance

A poll response is accepted only if: session `live`, target block is the current block, block type `poll`, block state `open`, answer valid. A vote on a `pending` poll returns 409 `block_not_open` (see §8 for the exact order and other codes). Otherwise the appropriate 409/422 applies — *after* the idempotency/existing-response checks in §8.

An `emoji_battle` side choice is accepted only while the session is `live`, the battle is the current block, its state is `pending` or `open`, and the participant has not locked a different side. A running total is accepted only while the session is `live`, the battle is the current block, its state is `active` (including the 1-second grace window), and the participant has chosen a side; the server stores `max(previous, reported)` capped at `20 + 15 × active_seconds_elapsed`.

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
- for the current `emoji_battle`: `title`, `emojis`, `state`, `phase` (`pending`/`open`/`ready`/`active`/`grace`/`finalized`), server-computed `remaining_ms`, per-side totals and participant counts, `winner_side` when finalized, and per-participant `(side, total)` rows (host projection only)

**Public projection:**
- join code + join URL, aggregate `participant_count` (the number of participants who have joined; never names or a roster), status (`lobby`/`live`/`paused`/`ended`), revision, current block id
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
- for the current `emoji_battle`: `title`, `emojis`, `state`, `phase`, server-computed `remaining_ms`, live per-side totals and participant counts, `winner_side` when finalized, and for an identified participant `own_side` and `own_total` (restored from in-memory totals overlaid on the persisted row). Live battle scores are public (Present and phones) while the battle is current; non-current battle blocks are never sent.

**Participant live results and Present reveal results:** a participant who has voted sees the current poll's live distribution on their own screen and in their own snapshots (open, closed, reopened, paused, and before reveal), while non-voters and Present receive only the submission count until the host reveals. Present's rules are unchanged: results are visible only while the revealed poll is the current block. When the host advances to another block, participants and Present follow the new current block and no longer show that poll's results. Only the host projection retains tallies of past polls.

`paused` and `ended` public states carry the current block/state info required to render the paused/ended screens; `ended` shows no live tally changes and rejects submissions.

### Delivery, ordering, and slow clients

- Every session-mutating transaction (join/rejoin, control action, response) updates `sessions.revision` in that transaction. **The snapshot payload sent to clients is built from the revision and session data read within the same transaction**, so the payload is always a consistent pair (`revision`, state).
- After commit, the handler broadcasts to both endpoints: host projection to host sockets; one shared public projection to public sockets, merging each identified participant's own submission per connection.
- **`emoji_battle` grouped updates:** accepted totals are kept in memory and do not write or broadcast per request. Every 250 ms, if any total changed, the battle coordinator persists the dirty totals in one transaction, bumps `sessions.revision` once, builds snapshots and broadcasts once per session (host + public, with each participant's own side/total merged per connection). Timer transitions (`ready → active`, `active → grace`, `finalized`) and early finalisation flush and broadcast immediately. `remaining_ms` is computed from the server clock at snapshot build time; clients count down locally from it and re-sync on every snapshot.
- On connect or reconnect the server sends the current snapshot immediately. No replay. For a current battle, the snapshot overlays in-memory accepted totals on persisted rows, so refresh/reconnect restores the participant's side and total even before the next 250 ms flush.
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
- `emoji_battle`: optional `title` (≤80), `emojis` exactly two distinct non-empty strings (each trimmed, 1–16 chars, no control characters); side `0`/`1` maps to `emojis[0]`/`emojis[1]`

### Sessions (host cookie)

| Method | Route | Notes |
|---|---|---|
| POST | `/sessions` | `{experience_id}` → copies published snapshot into `session_blocks`; status `lobby`; unique 6-char code (alphabet 32 unambiguous chars, regenerate on collision); returns host state |
| GET | `/sessions?status=` | host's sessions (including those of soft-deleted experiences), recent first; each includes stored `experience_title` |
| GET | `/sessions/{id}` | host projection |
| GET | `/sessions/{id}/present` | host-authenticated; returns join URL/code (also embedded in public projection) and aggregate `participant_count` (number only; no names) |
| POST | `/sessions/{id}/control` | `{action}` where action ∈ `next`, `previous`, `open`, `close`, `reveal`, `pause`, `resume`, `end`; returns updated host state. For a current `emoji_battle`, `open` on `open` starts the round (`ready`), `reveal` finalizes early, `next`/`previous`/`end` finalize, `close` is rejected. |

### Participant (participant cookie; no account)

| Method | Route | Notes |
|---|---|---|
| POST | `/join` | `{code, display_name}` → see rejoin rules below. `iep_participant` cookie: HttpOnly, SameSite=Lax, Secure in prod, Path=/, 12 h. |
| GET | `/participant/me` | resolves cookie → participant + session + public state (for refresh/recovery; also works for an ended session). 401 if no valid cookie. |
| POST | `/participant/responses` | `{block_id, answer, idempotency_key}`; see order below |
| POST | `/participant/emoji-battle/side` | `{block_id, side}` (side 0/1); choose/lock side while current battle is `pending`/`open`; returns updated participant state. 409 `side_locked` for a different side, `side_selection_closed` outside `pending`/`open`, `block_not_active`, session-state codes; 422 invalid side. |
| POST | `/participant/emoji-battle/total` | `{block_id, total}` (non-negative integer running total); accepted only while session `live`, battle current, state `active` (including 1 s grace), side chosen. Returns `{accepted_total, side, phase, remaining_ms, ...}`. 409 `side_not_chosen`, `battle_not_active`, `battle_finalized`, `block_not_active`, session-state codes; 422 invalid total. No 429 path. |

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
11. `emoji_battle`: `next` to the battle auto-opens it (`open`); phones show the two emoji sides and can choose/lock a side. Host presses **Start battle** (`open` on the current `open` battle) → 3 s get-ready (`ready`) → 20 s active round + 1 s grace (`active`/`grace`) → auto-finalized with the winning side or a tie (including 0–0). Host may `reveal` early, `pause`/`resume` (freezes/extends the timer), or `next`/`previous`/`end` (finalizes the battle).

### Participant
1. Open `/s/{code}` or `/join` → code + display name → join.
2. Reopen the same link/page in a browser that already holds this session's participant cookie → same participant and state returned; no duplicate participant, name unchanged.
3. Screen follows the host automatically; **no Next/self-navigation controls exist** — the only actions are Join and Submit.
4. Current poll `pending` → question is shown with **"Waiting for the poll to open"** and no options (and no way to vote). Poll `open` → choose option → Submit → clear "Vote counted" state (motion disabled under reduced motion). Cannot submit twice, including after a reopen.
5. After submitting, the live results chart appears for that participant and updates as votes arrive, even before reveal (closed/reopened too); non-voters see only "N votes in" and no distribution. Current poll `revealed` → results chart appears for everyone; when the host moves to another block, the screen follows the new block and results disappear.
6. Refresh → `GET /participant/me` restores everything from the cookie, including for an ended session (even though `/join` returns 409 `session_ended`) and live results if this participant already voted.
7. Network drop → WebSocket reconnects → fresh snapshot shows the vote as already recorded, live results for that voter, and the current block.
8. `emoji_battle`: while the battle is current and `open`, the participant picks one of the two emoji sides (locked once chosen). When the host starts the battle, the phone counts down the 3 s get-ready and 20 s round from the server's `remaining_ms`; while `active`/`grace` it sends its running total every 500 ms. The server accepts the highest total capped by active time and returns the accepted total; the phone renders server totals and state. Refresh/reconnect restores side and accepted total. After finalisation the phone shows the winning side or a tie.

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

**`emoji_battle` totals:** running-total requests do **not** open a DB write transaction. The battle coordinator serializes per-participant updates in memory (one asyncio lock per battle), applies `max(previous, reported)` capped by active elapsed time, and returns the accepted total. Every 250 ms a flusher takes the dirty totals, persists them in one `write_tx` transaction (bumping `sessions.revision` once), builds snapshots and broadcasts once per session. Before finalisation (timer or early reveal/advance/end) the coordinator flushes all dirty totals in the same transaction that writes the final result and block state, so saved totals always match accepted totals. Side selection and battle lifecycle transitions use the normal `write_tx` path. Overdue rounds are recovered on startup and lazily on requests; the scheduler uses an injectable clock for tests.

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
  - *Present* — public projection at projector scale: a full-screen current-block stage tinted by block type (welcome coral, content soft blue, poll green) with large typography, a brief block-change transition, and compact persistent join code/QR chrome; ladder-free lobby hero with huge join code, large QR and "N players in" (number bounces when it rises, disabled under reduced motion); results chart only while a revealed poll is current with animated bars; a current pending poll shows its question and "Waiting for the poll to open" (no options).
  - *Participant* — mobile-first full-screen block stage tinted by block type with large text, ≥48 px tap targets, clear submitted state, works from 320 px width; brief block-change transition; no navigation controls; a pending poll shows "Waiting for the poll to open" with the question and no options; animated live/revealed result bars.
  - *`emoji_battle` (UI later)* — battle block colour distinct from poll; phones show the two emoji sides, side choice/lock, server-driven get-ready and round countdown, large tap button(s) with immediate local feedback while server totals remain authoritative, and final winner/tie result. **The tap button must prevent zoom, text selection and long-press context menus** (touch-action, user-select, contextmenu handling). Present shows the two emoji sides, live per-side totals and the final result. Reduced-motion disables battle transitions/pulses.
- Accessibility: focus rings, contrast ≥ 4.5:1, reduced-motion respected (no block transition, lobby count bounce, vote-pop, battle pulse or bar animation under `prefers-reduced-motion`), keyboard-accessible reorder.

---

## 13. Phone / LAN testing setup

- Config `PUBLIC_APP_URL` (backend/frontend env) drives join links and QR codes. Default `http://localhost:5173`; for phone testing set `http://<LAN-IP>:5173` (e.g. `http://192.168.1.20:5173`).
- Config `ALLOWED_ORIGINS` (comma-separated env list) must include the browser origins used for WebSockets, e.g. `http://localhost:5173,http://192.168.1.20:5173`. README documents how to set it; no wildcard.
- Vite dev server binds `host: true` (0.0.0.0); uvicorn binds `--host 0.0.0.0`; Vite proxies `/api` and `/ws` so pages, API, cookies and WebSockets are all same-origin (the browser's Origin is the Vite origin).
- `COOKIE_SECURE=false` in dev (HTTP on LAN), `true` in production.
- `crypto.randomUUID` is unavailable in insecure contexts, so client-side IDs (poll response idempotency keys) use `nanoid` (or UUID v4 built on `crypto.getRandomValues`). `emoji_battle` running totals carry no client-generated IDs.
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

*After M4 (specified in §15):* `emoji_battle` backend in six small steps — (1) PLAN/docs, (2) migration/models for battle round timing/final result and per-participant `(side, total)`, (3) block type/config/snapshot validation, (4) pure lifecycle/timer/scheduler with injectable clock and overdue recovery, (5) side + running-total service/API with in-memory totals and 250 ms dirty flush, (6) host/public/participant projections, grouped realtime broadcasts and the 50-player/20-second load test. UI follows later. *Later:* quiz block + scoring + leaderboard → session summary + CSV export → image uploads → Q&A / word cloud / timer → outbox + Redis + Postgres + multi-instance + load tests → version history if needed.

---

## 15. Post-M4 feature: `emoji_battle`

**Not part of the initial vertical slice, M0–M5 acceptance criteria, or single-choice poll criteria.** Built after M4 as a separate block type with its own tap/total flow. Backend steps 1–6 are implemented first; the Participant/Present UI follows later.

### Block type and config

- **Block type:** `emoji_battle` (separate from `poll`; `poll` remains exactly one vote per participant, single-choice only, with no vote-mode field).
- **Config (authoring time, frozen into the published snapshot):**
  - `title` — optional string, trimmed, ≤80 chars.
  - `emojis` — exactly two distinct non-empty emoji strings (each trimmed, 1–16 characters, no control characters). Side `0` uses `emojis[0]`, side `1` uses `emojis[1]`.
- **Unlimited tapping is exclusive to `emoji_battle`.** No other block type accepts repeat totals.

### Lifecycle and timer

- **Block states:** `pending → open → ready → active → finalized`.
  - `pending`: not current (unvisited).
  - `open`: current, side selection open, waiting for the host to start the round. A pending battle **auto-opens on arrival** (like display blocks).
  - `ready`: 3-second get-ready phase.
  - `active`: 20-second tapping round followed by a 1-second grace window for accepting in-flight totals. The block state stays `active` through both; the projection exposes `phase = "active"` during the round and `phase = "grace"` during the grace window.
  - `finalized`: result frozen (terminal for the battle).
- **Start:** host action `open` on a current `open` battle starts the round (`open → ready`). (For polls, `open` on an open poll remains 409 `already_open`.)
- **Automatic transitions:** `ready → active` after 3 s; `active → grace` after 20 s; `grace → finalized` after 1 s. The server is authoritative; a scheduler wakes at deadlines and overdue rounds are recovered on startup and on any request touching the session.
- **Pause/resume:** pausing a live session freezes the current phase's remaining time (deadlines are cleared and remaining ms stored); resuming extends the deadline by the paused duration. Paused time does not count toward the active-time cap.
- **Early finalisation:** `reveal` on a current battle in `open`/`ready`/`active` finalizes it immediately; `next`/`previous` leaving a battle finalizes it; `end` finalizes it before ending the session. `close` is not valid for a battle.
- **Ties:** the side with the higher final total wins; equal totals (including 0–0) produce no single winner (`winner_side = null`).
- **Side choice:** a participant may choose side `0` or `1` while the session is `live`, the battle is current, and its state is `pending` or `open`. Once chosen, the side is locked (choosing the same side again is idempotent; choosing the other side is 409 `side_locked`). Side choice is stored in `emoji_battle_participants`.
- **Totals:** each phone sends its **running total for the round every 500 ms** (not batches, no batch IDs). The server keeps only the highest accepted total per participant, capped at `20 + 15 × active_seconds_elapsed` (floor of elapsed active seconds, excluding paused time). A lower reported total never decreases the accepted total; a higher reported total is capped. Totals are accepted only while the session is `live`, the battle is current, its state is `active` (including the 1-second grace window), and the participant has chosen a side. There is **no batch table, token bucket, or 429 tap path**.
- **In-memory totals and persistence:** accepted totals live in memory per `(session_id, block_id, participant_id)` and are returned immediately in the HTTP response. Every **250 ms**, if any total changed, the coordinator persists the dirty totals in one transaction, bumps `sessions.revision` once, builds snapshots and broadcasts once per session. Totals are also flushed before finalisation. There is **no DB write per tap request**. Snapshots overlay in-memory totals on persisted rows so refresh/reconnect restores the latest accepted side and total.
- **Refresh/reconnect:** `GET /participant/me`, join/rejoin, and WebSocket snapshots restore the participant's side and accepted total for the current battle (from memory overlaid on the persisted row).
- **Public live scores:** the shared public projection (Present and phones) includes live per-side totals and participant counts during `open`/`ready`/`active`/`grace` and the final result (including tie) when `finalized`. The host projection additionally includes per-participant side/total rows for the current battle. A participant's own snapshot includes `own_side` and `own_total`.
- **Identity caveat:** clearing cookies or using another browser creates a new anonymous identity, so per-participant limits are a casual anti-spam measure, not strong abuse prevention. Document as an accepted limitation.

### Data model additions

- `session_blocks.type` CHECK adds `emoji_battle`; `session_blocks.state` CHECK adds `ready`, `active`, `finalized`.
- `emoji_battle_rounds`: `session_id`, `block_id` (composite PK, FK → `session_blocks`), `ready_ends_at`, `active_started_at`, `active_ends_at`, `grace_ends_at`, `active_elapsed_ms` (accumulated active ms before the current active segment), `paused_phase`, `paused_remaining_ms`, `finalized_at`, `winner_side` (nullable 0/1), `final_total_0`, `final_total_1`. All timestamps UTC ISO; null when not applicable.
- `emoji_battle_participants`: `session_id`, `block_id`, `participant_id` (composite PK; FK → `session_blocks` and `participants`), `side` (0/1), `total` (int ≥ 0), `updated_at`. One row per participant per battle; unique `(session_id, block_id, participant_id)`.

### API additions

- `POST /api/v1/participant/emoji-battle/side` — `{block_id, side}`; participant cookie; returns the participant's updated snapshot. Errors: 409 `block_not_active`, `session_paused`/`session_ended`/`session_not_live`, `side_selection_closed`, `side_locked`; 422 invalid side.
- `POST /api/v1/participant/emoji-battle/total` — `{block_id, total}`; participant cookie; `total` non-negative integer; returns `{accepted_total, side, phase, remaining_ms, ...}`. Errors: 409 `block_not_active`, `session_paused`/`session_ended`/`session_not_live`, `side_not_chosen`, `battle_not_active`, `battle_finalized`; 422 invalid total.
- Host control: `open` on a current `open` battle starts the round; `reveal` finalizes early; `next`/`previous`/`end` finalize as above. `close` on a battle → 409 `invalid_action`.
- Projections: battle block public fields include `title`, `emojis`, `state`, `phase`, `remaining_ms`, `totals` (`[total0, total1]`), `participant_counts` (`[count0, count1]`), `winner_side` (when finalized), and for an identified participant `own_side`/`own_total`. `remaining_ms` is server-computed from the current phase deadline (0 when finalized; null when `open`/`pending`).

### Tests required for `emoji_battle`

- config validation: exactly two distinct non-empty emojis, optional title, snapshot freeze.
- state machine: `pending → open` on arrival; `open → ready` on `open`; automatic `ready → active → grace → finalized`; pause/resume freezes/extends deadlines; early `reveal`, `next`/`previous`, `end` finalize; ties including 0–0; `close` rejected.
- running totals: max accepted total per participant, cap `20 + 15 × active seconds`, lower totals ignored, cap grows with active time and excludes paused time, grace window accepts totals for 1 s after active time ends, totals rejected outside active/grace or when paused/ended/not current/no side.
- side selection: allowed while current `pending`/`open`, locked once chosen, same side idempotent, other side 409, refresh/reconnect restores side and total.
- persistence/broadcast: no DB write per total request; dirty totals flushed every 250 ms with one revision bump and one grouped broadcast per session; flush before finalization; saved totals match accepted totals.
- concurrency: concurrent totals from the same and different participants serialize without lost updates; **50 players tapping for 20 seconds with WebSockets open, saved totals match accepted totals**.
- realtime: host/public/participant projections include battle fields; public live scores; participant `own_side`/`own_total`; reconnect snapshot restores state; timer transitions broadcast.

### Later UI notes (not implemented in backend steps 1–6)

- The tap button must prevent zoom, text selection and long-press context menus (e.g. `touch-action: manipulation`, `user-select: none`, context-menu suppression).
- Phones count down from the server's `remaining_ms`; local taps animate immediately while server totals remain authoritative.
- Reduced-motion disables battle transitions/pulses.

---

## 16. Testing plan (focused for the slice)

| Layer | Coverage |
|---|---|
| Unit | `apply_action` state machine — every status × block type × state × action, including the §6 invariant (unvisited pending; visited keep state), display blocks auto-opening on arrival, **pending poll staying pending on arrival (including `next` from lobby) and after being skipped**, leave rule (`pending`/`closed`/`revealed` unchanged), enter rule (pending display → open; pending poll stays pending; closed stays closed; revealed stays revealed), `open` on pending (**Open poll**) and closed (**Reopen poll**), `open` on open/revealed → 409, `close`/`reveal` on pending → 409, ending from lobby; block config validation; answer validation; projection builders (current pending poll includes type + question only and no options; non-current pending blocks never sent; shared public/Present hides unrevealed tallies, roster, and other participants' submissions; a participant's own snapshot includes live distribution only after their own vote (or reveal) and hides it once the poll is no longer current); current-block stage rendering uses per-block colours/transitions and result bars expose final fractional transforms (with reduced-motion CSS disabling motion) |
| API / integration | Auth (signup/login/logout, cookie flags, CSRF rejection), ownership isolation (other host gets 404), draft concurrency (stale If-Match → 409), publish snapshot immutability, launch copies blocks and supports a second launch of the same snapshot, atomic reorder and middle-block deletion under the unique position constraint, delete blocked during lobby/live/paused and allowed after end, **ended sessions of soft-deleted experiences still listed with stored title/blocks**, join rules (code, name uniqueness), **ended check precedence: `/join` → 409 `session_ended` even with a valid participant cookie for that ended session, while `/participant/me` still recovers; join-code lookup finds ended sessions and a reused code resolves to the active session first**, **rejoin with a valid same-session cookie returns the same participant and ignores the submitted name; cookie from another session creates a new identity**, response order (replay 200 after close/reopen/reveal, key reuse 409, already submitted 409, **vote on pending poll → 409 `block_not_open`**, late invalid 409, invalid answer 422), reopen semantics (old voters blocked, new voters accepted) |
| Realtime | WS auth (cookie + explicit origin allowlist), host vs public projection content, **public projection for a current pending poll carries type + question only (no options); non-current pending blocks absent**, snapshot on connect, broadcast on join/action/vote/reveal, voter-only participant snapshots include live counts after their vote while non-voter and Present snapshots omit them until reveal, public reveal payload includes counts and drops them after advancing, revision monotonicity, snapshot built from same-transaction data, host snapshot on WS participant connect/disconnect, **connected count = unique participant IDs with ≥1 open participant socket (multiple tabs count once; host and Present sockets excluded)**, presence (connected count + roster `connected` flags) is read from the registry by the sender immediately before sending rather than at enqueue time, **out-of-order connect/disconnect test** (snapshots queued before/around the events carry the latest registry presence when sent), host client takes presence fields only from WS messages and ignores REST presence fields, coalescing mailbox replaces queued snapshot only with same/higher revision (an older snapshot never replaces a newer queued one), slow-socket timeout and failed-send removal |
| End-to-end | One scripted journey: signup → create → publish → launch → join ×2 → activate (checks block-colour stages and default block/bar animations) → advance to poll (arrives **pending**, public state shows question with no options / "Waiting for the poll to open") → verify vote on pending returns 409 `block_not_open` → host **Open poll** → vote → duplicate submit → close → reopen → verify no second vote → reveal (checks Present honours `prefers-reduced-motion` by disabling motion) → advance → end, over HTTP + WS |
| Manual | Two phones (or phone + laptop) on LAN: join via QR, advance to the pending poll and see "Waiting for the poll to open", host Opens poll, vote (voter sees live results; non-voter/Present do not), refresh mid-poll, close, Reopen poll, reveal, advance away, network toggle |

Out of scope for the slice: 500-participant load tests, instance-failure tests, extensive security matrices. `emoji_battle` tests are listed in §15 and run with that feature (including the required 50-player/20-second load test with WebSockets open).

---

## 17. Accepted slice limitations (documented, not bugs)

- **Participant identity is a browser cookie.** Clearing cookies/storage or switching browsers lets someone rejoin under a new display name and vote again. The slice protects against accidental duplicates; it is not identity-grade for high-stakes votes (later: signed device identity, roster, or host approval).
- **One participant identity per browser at a time** — joining another session replaces the cookie; a valid cookie for the same session rejoins that same participant instead.
- **Single process only.** In-memory WS registry, derived connected count, in-memory rate limits (reset on restart), and per-session asyncio locks don't extend to multiple instances; moving out requires Redis pub/sub + outbox (blueprint path).
- **No event replay/version history.** Reconnect recovery is snapshot-based; republishing overwrites the single published snapshot for future sessions.
- **Dev LAN runs over plain HTTP**, so cookies are non-Secure in dev only.
- **`emoji_battle` per-participant limits are casual anti-spam**, not abuse-proof (cookie identity). Accepted totals are held in memory and flushed every 250 ms (and before finalisation); a hard process crash can lose at most the last unflushed 250 ms of totals, while the final saved result is always flushed before finalisation.
- **`emoji_battle` UI is not built yet** — backend steps 1–6 only; the tap button touch/zoom/selection/long-press protections and reduced-motion battle UI are documented for the later UI step.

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
