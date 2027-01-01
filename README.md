# Interactive Experience Platform (working title)

A live-session platform: hosts build reusable experiences from **welcome**, **content**, **poll**, and **emoji_battle** blocks, participants join with a short code on their phones, and everyone follows along as results are revealed.

> **Status: M0–M4 complete; post-M4 `emoji_battle` backend and UI complete; M5 hardening/polish implemented with manual two-phone LAN QA outstanding.** The product name is still a placeholder (“Experience Platform” in the UI). This repository contains the M0 foundations, M1 host auth + experiences dashboard, M2 block editing/publishing/preview, M3 session launch, join/rejoin, control room, Present screen, participant screen, and WebSocket snapshots, M4 single-choice poll voting with idempotent response submission, per-participant vote acknowledgement, host live tallies, voter-only live results, host-controlled reveal, and full-screen block-focused Participant/Present stages, and the post-M4 `emoji_battle` block (3 s get-ready + 20 s round + 1 s grace, running totals capped by active time and flushed every 250 ms, side join/lock, auto-finalisation, and Host/Present/participant UI). M5 work includes in-memory join rate limiting, CSP/security headers, the public lobby participant count, Present sound cues, tap vibration, dark join/waiting/ended screens, a scripted demo walkthrough in [`docs/DEMO.md`](./docs/DEMO.md), and operational logs for battle round summaries and rate-limit warnings (see [`PLAN.md`](./PLAN.md), Revision 3.6).

---

## What post-M4 adds (`emoji_battle` + M5 hardening)

- **Schema (`0006_emoji_battle`):** Extends the experience and session block-type checks with `emoji_battle` and the session block-state check with `ready`, `active`, and `finalized`. Creates `emoji_battle_rounds` (one composite-key row per session/block holding phase deadlines, accumulated active time, paused phase/remaining ms, finalization time, winner side, and final totals) and `emoji_battle_participants` (one row per session/block/participant holding locked `side` 0/1, highest accepted `total`, and `updated_at`), with composite foreign keys to `session_blocks` (`ON DELETE CASCADE`), a participant foreign key, and side/total/winner/paused-phase checks. Upgrading from M4 preserves existing responses and adds the battle tables (`test_upgrade_from_m4_preserves_responses_and_adds_battle_tables`).
- **Battle lifecycle:** Blocks go `pending → open → ready → active → finalized`. A pending battle auto-opens on arrival; host `open` on an `open` battle starts a 3-second get-ready phase, then a 20-second active round and a 1-second grace window before automatic finalisation by the scheduler. Host `reveal`, `next`/`previous`, or `end` finalises early. Pausing a live session freezes the current phase deadline and resuming extends it by the paused time; overdue rounds recover on startup and on requests touching the session. The higher final total wins; ties (including 0–0) produce `winner_side: null`.
- **Side choice and running totals:** Participants choose side `0` or `1` while the battle is current and `pending`/`open`; the choice is locked (same side idempotent, other side `409 side_locked`). Phones send a running total; the server keeps the highest accepted total per participant, capped at `20 + 15 × floor(elapsed active seconds)` with paused time excluded, and accepts totals only while live, current, in the active/grace window, and with a chosen side. Accepted totals live in `BattleCoordinator` memory and never write to the DB per tap request; they overlay persisted rows in snapshots, flush dirty totals every 250 ms in one transaction/revision/broadcast per session, and flush inside the finalising transaction. Restart restores persisted sides/totals and cache state; a hard process crash can lose at most the last unflushed 250 ms of taps.
- **Projections and UI:** Host, shared public/Present, and identified-participant snapshots carry battle fields (see the public projection fields below). The editor adds the `emoji_battle` block; the Control Room shows a live battle panel (phase/countdown, totals, side participant counts, per-player rows) and battle-aware actions; phones show side cards, get-ready countdown, a protected tap button with local feedback and 500 ms running-total sends, refresh/reconnect restoration, and winner/tie results; Present shows both sides, a live tug-of-war bar, last-five-second urgency, winner highlight, and confetti. Floating emojis, pulses, transitions, and confetti respect `prefers-reduced-motion`.
- **M5 polish and hardening:** Join rate limiting with trusted-proxy-aware client IPs and `429 rate_limited`; CSP and baseline security headers (HSTS over HTTPS only); aggregate participant count in the public projection and Present lobby; Present sound cues synthesized with the Web Audio API behind a user-initiated `Sound on`/`Mute` toggle; a 10 ms vibration on accepted battle taps where supported; dark join/waiting/ended screens; the [`docs/DEMO.md`](./docs/DEMO.md) walkthrough; and operational logs for committed battle-round summaries and deduplicated join rate-limit warnings (no names, join codes, or cookies).

---

## What M4 adds

- **Schema (`0005_m4_responses`):** Alembic migration creates `responses` with a composite foreign key to `session_blocks (session_id, block_id)` (`ON DELETE CASCADE`), a participant foreign key, `UNIQUE (participant_id, block_id)` (one vote per participant per poll), `UNIQUE (participant_id, idempotency_key)` (keys scoped to a participant), and an index on `(session_id, block_id)`. Upgrading an M3 database preserves existing sessions, blocks, participants, and vote-free tallies (`test_upgrade_from_m3_preserves_session_data`).
- **Idempotent voting (`POST /api/v1/participant/responses`):** Body `{block_id, answer, idempotency_key}`. Inside the session write lock and transaction, the service checks the participant's idempotency key first: a replay of the same canonical `(block_id, answer)` returns `200` with the stored response and `replayed: true`, even after close/reopen/reveal; reusing the key with a different payload returns `409 idempotency_key_reused`. A different key for an already-answered poll returns `409 already_submitted` with `details.existing_answer`. Otherwise it checks session state (`session_not_live`, `session_paused`, `session_ended`), current block state (`block_not_active`, `block_not_open`, `block_closed`, `already_revealed`), and finally that the answer is one of the poll's current options (`422 invalid_answer`). A new vote returns `201` with `{id, block_id, answer, created_at, replayed: false}`. Reopening a poll never allows an existing voter to vote again, while new voters can vote; concurrent submissions are counted exactly once. There is still **no vote-mode field**: polls are single-choice and each participant gets one response per poll.
- **Tallies, reveal, and `own_submission`:** Host `poll_stats[blockId]` reports real `submission_count` and `tally: {counts, total}` in every poll state and updates live over the host WebSocket. Shared public state (and Present) exposes only `submission_count` (no distribution) before reveal; an identified participant's own snapshot additionally carries live `distribution` for the current poll after that participant has submitted their own response, or once revealed. A revealed poll carries `distribution` for everyone only while it remains current and drops it on advance. `own_submission` is `{id, block_id, answer, created_at}` (or `null`) for the current poll and viewer: REST join/`/participant/me` include the caller's own answer, and the realtime hub merges each participant's `own_submission` (plus live distribution when that viewer has voted) into that participant's own public WebSocket frame while the shared broadcast snapshot keeps `own_submission: null` and unrevealed distribution `null`. Each accepted vote bumps the session revision and broadcasts host and public snapshots after commit.
- **Participant voting UI:** Each current block fills the phone screen on a block-coloured stage (welcome coral, content soft blue, poll green) with large typography and a short block-change transition. On an open poll while the session is `live` and the participant has not voted, phones render a radio form with **Submit vote** (48px touch targets). A `nanoid` idempotency key is generated per answer attempt; network/5xx retries keep the same key, while choosing a different answer or a definitive 4xx rejection uses a fresh key. `already_submitted` switches to the stored answer; a confirmed vote or restored `/participant/me` shows an accessible **Vote counted** acknowledgement with the chosen answer and read-only options. Paused sessions replace the form with a paused notice; closed/revealed polls show the matching state without voting controls; reopening keeps the existing voter locked. Participant screens render **Live results** bars (animated on mount and tally updates) only after that participant has voted; non-voters and Present never render distribution bars or tallies before reveal. Under `prefers-reduced-motion`, block transitions, vote-pop and bar animations are disabled.
- **Host and Present verification:** The control room's **Live tally** (and host-only per-poll tally cards) follow vote WebSocket snapshots without REST refetching, Open/Close/Reopen/Reveal controls drive the poll, and **Reveal results** exposes the distribution on all participant and Present screens until the host advances. Present's reveal-only result rules are unchanged; Present and phones stay read-only for results and contain no voting controls.
- **Tests:** Backend `test_responses.py` covers validation, exact error order, idempotent replay/reuse, reopen old/new voters, broadcast isolation of `own_submission` and voter-only live distribution, and 50 simultaneous votes; `test_restart.py` starts a real uvicorn process and proves votes/tallies/`own_submission`/voter live distribution survive a restart; `test_db.py` proves a second writer waits while the session lock is held. Frontend Vitest adds voting retry/duplicate/error/state coverage, participant live-results gating, and host live-tally coverage, and the Playwright journey drives a host plus two phones through voting, a dropped-connection retry, live results for voters while Present stays tally-free, close/reopen, replay and duplicate probes, reveal, and advance.

---

## What M3 adds (retained)

- **Schema (`0004_m3_sessions`):** Alembic migration creates `sessions` (status check `lobby`/`live`/`paused`/`ended`, join code unique among non-ended sessions through the partial index `uq_sessions_join_code_active`, host/status and experience/status indexes), `session_blocks` (copied snapshot blocks with `state IN ('pending','open','closed','revealed')` and `UNIQUE (session_id, position)`), and `participants` (hashed 12-hour cookie token, case-insensitive unique display name per session). Session queries never join to or filter by the experiences table.
- **Launch & snapshot isolation:** `POST /api/v1/sessions` requires a published, non-deleted, owned experience. It copies the published snapshot's blocks (preserving block IDs, positions, and configs, all `pending`) into `session_blocks`, stores `experience_title` and `published_revision` on the session, generates a unique 6-character join code from the 32-character unambiguous alphabet, and returns the host projection. Draft edits, block edits, and republishing **never change an existing session**; a later launch picks up the new revision (`test_draft_edits_and_republish_do_not_change_existing_session`).
- **Pure state machine:** `app/modules/sessions/state_machine.py` implements `apply_action` for every session status × block type × block state × action combination. Display blocks open automatically when they become current; a pending poll stays pending until an explicit `open` (including `next` from the lobby); `open` on a closed poll reopens it while a revealed poll can never be reopened; navigation closes an open block when leaving and never reopens a poll; `previous`/`next` bounds return `409 no_previous_block` / `no_next_block`; `pause`/`resume`/`end` preserve block states and the current block; `ended` is terminal.
- **REST projections:** Host projection includes all blocks with states/configs, participants with `connected` flags, participant/connected counts, and `poll_stats` (submission count + tally per poll at any state). The shared public projection (Present and non-voters) includes the current block only: display blocks in full; a pending poll as **question only (no options)**; open/closed polls with options and no distribution; a revealed poll with its distribution only while it remains current. An identified participant's own projection additionally carries live distribution for a current open/closed poll only when that viewer has voted, and `own_submission` (left `null` in M3; populated per viewer from M4). The shared public projection also carries the aggregate `participant_count` (added in M5; a number only, never names or a roster). Every session-mutating transaction bumps `sessions.revision` and builds the broadcast snapshot in the same transaction.
- **Join / rejoin / `/participant/me`:** `POST /api/v1/join` prefers a non-ended session with the code, then the most recently ended one. An ended session returns `409 session_ended` even with a valid cookie. A valid same-session participant cookie for a non-ended session returns the existing participant and ignores the submitted name; otherwise a new participant is created (display name trimmed to 1–30 chars with control characters stripped, case-insensitive uniqueness → `409 name_taken`) and the `iep_participant` HttpOnly cookie is set. `GET /api/v1/participant/me` restores participant + session + public state from the cookie, including for an ended session.
- **Realtime WebSockets:** `/ws/v1/host/{session_id}` (host cookie owning the session) and `/ws/v1/public/{session_id}` (that host or a participant of that session) both require cookie auth and an `Origin` in `ALLOWED_ORIGINS`. Each socket has a dedicated sender task with a one-slot coalescing mailbox that is replaced only by a snapshot with the same or a higher revision; sends have a timeout and slow/failed sockets are closed and removed. Presence (connected count = unique participants with at least one open participant socket; host/Present sockets excluded) comes from the in-process registry and is applied immediately before every send. Participant connect/disconnect broadcasts a fresh host snapshot. Clients apply a snapshot only when its `revision` is at least the highest already applied.
- **Control room (frontend):** host-protected `/sessions/:id/control` loads the session over REST and follows host WebSocket snapshots. A reducer guards REST and WS snapshots by revision and takes presence **only from WebSocket messages** (REST responses never replace presence; the connected count shows `—` and the roster “Presence pending” until the first WS snapshot). Contextual controls show **Start session**, **Open poll**, **Close poll**, **Reopen poll**, **Reveal results**, **Resume session**, bounded Previous/Next, Pause, and a two-step End session. It shows the join code + URL, a Present link, socket status, the roster, a live tally for the current poll, and host-only tallies for every poll. A failed action shows an alert and refetches the session.
- **Present screen:** host-protected `/sessions/:id/present` uses the public WebSocket with the host cookie. The lobby is a full-screen join hero with huge join code, URL, QR code (`qrcode.react`), and (added in M5) a live “N players in” count; once live, the current block fills the screen on a block-coloured stage with large typography and a brief enter transition, while compact persistent join-code/QR chrome remains in the header. A pending poll shows its question and **“Waiting for the poll to open”** with no options; open/closed polls show read-only options and “N votes in” (never a distribution before reveal); a revealed poll shows animated distribution bars only while it is current and drops them on advance. Paused/ended states stay clear, and all motion is disabled under `prefers-reduced-motion`.
- **Participant screen:** public `/join` and `/s/:code` provide the join form (client validation and friendly errors for `name_taken`, `session_ended`, `not_found`, and server validation). `/s/:code` auto-redirects to `/participant` only when `/participant/me` returns an active session with the matching join code. `/participant` is mobile-first with no navigation and no voting controls in M3 (voting controls are added in M4), restores from `/participant/me`, and follows public snapshots through lobby, pending/open/closed/revealed poll, paused, and ended states. Reopening a join link in a browser with the participant cookie rejoins the same identity.
- **Dashboard & landing:** published experience cards get **Start session**; a **Recent sessions** section lists every host session (all statuses, including ended sessions of later-deleted experiences) with status, join code, published revision, timestamps, and links to the control room and Present screen. The landing page links to `/join` and previews the live voting flow (single choice per person, host-revealed results).
- **Single-process server requirement:** the WebSocket registry/presence, per-session asyncio locks, and broadcast fan-out are **in-process only**. Run the backend as a single process with one worker (`--workers 1`, the default; `--reload` also runs a single worker). Do not use `--workers > 1` or multiple backend instances against the same database: sockets would be split across processes, connected counts/roster presence would be wrong, and session mutations would no longer be serialized by the per-session lock. Multi-instance deployment would need Redis pub/sub + an outbox (out of scope; PLAN.md §17).

### M4 boundary

M4 keeps polls **single-choice and single-vote per participant**: there is no vote-mode field and no unlimited voting. `emoji_battle` is a separate post-M4 block type (PLAN.md §15), now implemented end to end (backend lifecycle, projections, and Control Room/Participant/Present UI). M5 polish/hardening adds in-memory join rate limiting, CSP/security headers, the aggregate public lobby count, Present sound cues, tap vibration, dark join/waiting/ended screens, and the demo walkthrough; manual two-phone LAN QA remains outstanding. The join code shown on the landing page is still a static visual preview.

---

## What M2 adds (retained)

- **Experience blocks:** Alembic migration `0003_m2_editor_publish` creates `experience_blocks` with the `UNIQUE (experience_id, position)` constraint always enforced, a `CHECK` constraint for `type IN ('welcome', 'content', 'poll')`, an `ON DELETE CASCADE` foreign key to `experiences`, and an `(experience_id, position)` index. All app DB access still goes through `read_tx()` / `write_tx()`.
- **Block API:** owner-scoped add, edit, delete, reorder, and publish routes. Every block or publish mutation requires `If-Match: <draft_version>` and a CSRF token, bumps the experience's `draft_version` (plus `updated_at`), and returns the full draft including `blocks` and `published_snapshot`. A version mismatch returns `409 stale_draft` with the current full draft in `details.current`; invalid `If-Match` returns `400 invalid_if_match`. `/blocks/{block_id}` joins blocks to active owned experiences, so another host's block, a missing block, and a block of a soft-deleted experience all return the same `404 not_found` (`"Block not found."`).
- **Two-phase positions:** reorder and delete stage every block into a temporary position range (`position = position + offset`) before assigning compact final positions `0..n-1`, so `UNIQUE (experience_id, position)` is never violated mid-operation. Deleting a middle block closes the gap atomically; reorder requires `block_ids` to be a complete, duplicate-free permutation of the draft's blocks (`422` otherwise).
- **Publishing:** `POST /api/v1/experiences/{id}/publish` requires at least one block and re-validates every stored config. It stores a frozen snapshot in `experiences.published_snapshot` (`{title, description, blocks: [{id, type, position, config}]}`), increments `published_revision`, sets `published_at`, and bumps `draft_version` in the same conditional update. Later draft edits, reorders, additions, or deletions never change that snapshot; publishing again replaces it with a new revision.
- **Duplicate copies blocks:** `copy_draft_blocks` is now real. Duplicating an experience copies its blocks with new UUIDs, preserving order and configs, into a new unpublished `draft_version: 1` experience with `published_revision: 0` and `published_snapshot: null`. The source is untouched.
- **Frontend editor + preview:** protected `/experiences/:id/editor` and `/experiences/:id/preview` routes. The three-pane editor has a block library, canvas, and configuration panel with client-side validation mirroring the server, add/edit/delete with inline confirmation, a stale-draft refresh banner, publish with revision indicators, and reorder via `@dnd-kit` drag handles, `Move up` / `Move down` buttons, and `Arrow Up` / `Arrow Down` on a focused block card. Preview switches between the latest draft and the published snapshot (disabled until the first publish). Dashboard cards now link to both editor and preview.

## What M1 includes (retained)

- **Host auth:** `POST /api/v1/auth/signup`, `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, and `GET /api/v1/auth/me`. Passwords are hashed with **Argon2id** (`argon2-cffi` defaults: m=65536 KiB, t=3, p=4). Sessions are opaque 256-bit random tokens in an `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure`-per-`COOKIE_SECURE` cookie named `iep_session` (30-day lifetime). Only the SHA-256 hex digest of the token is stored in `user_sessions.token_hash`. Emails are trimmed and lower-cased; duplicates return `409 email_taken`; bad credentials return the same `401 invalid_credentials` message for unknown email and wrong password.
- **Experiences:** owner-scoped list/create/get/rename/duplicate/soft-delete routes. Rename uses optimistic concurrency with `If-Match: <draft_version>`. Cross-tenant and soft-deleted experiences return `404 not_found`. Draft responses include `blocks` and `published_snapshot`.
- **Error envelope:** `{"error": {"code", "message", "details"}}` for 400, 401, 403, 404, 405, 409, 422, 429, and 503 — including method-not-allowed (`405 method_not_allowed`), Pydantic/JSON validation (`422 validation_error` with `details.errors`), and `BusyError` (`503 busy`, `retryable: true`, `Retry-After: 1`).
- **Frontend auth and dashboard:** React Query provider, `lib/api.ts` (CSRF token fetch/cache, `X-CSRF-Token` on unsafe requests, one automatic retry on `csrf_failed`, envelope parsing into `ApiError`), `/signup`, `/login`, and protected `/dashboard`. Guests visiting `/dashboard` are redirected to `/login` and returned after logging in; logged-in hosts visiting `/login` or `/signup` are redirected to `/dashboard`. The dashboard supports create, inline rename (with stale-draft reload), duplicate, inline-confirm delete, and logout.
- **Tooling:** pytest, Ruff, mypy, ESLint, Prettier, TypeScript, Vitest, Testing Library + user-event, and Playwright for the editor and session E2E tests.

---

## Requirements

- Windows 10/11 with PowerShell (commands below use PowerShell)
- Python 3.11 (verified with 3.11.9)
- Node.js 22.12+ or 24.x and npm (Vitest 5 requires `^22.12.0 || ^24.0.0 || >=26.0.0`; verified with Node 24.19.0 / npm 11.17.0)
- No Docker, Postgres, or Redis needed for this slice
- One backend process/worker (the realtime registry, presence, and session locks are in memory; see [Single-process server requirement](#what-m3-adds-retained))

---

## First-time setup

Run from the `interactive-experience-platform` folder.

### 1. Environment file

```powershell
Copy-Item .env.example .env
```

`.env` is gitignored and is loaded by the backend from the project root regardless of your current directory.

### 2. Backend

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -e ".[dev]"
alembic upgrade head
```

> If PowerShell blocks `Activate.ps1`, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, or call `.\.venv\Scripts\python.exe` directly.

The default `DATABASE_URL` is `sqlite+aiosqlite:///./data/app.db`. Relative SQLite paths resolve against the working directory, so running backend commands from `backend/` creates **`backend/data/app.db`**. Run Alembic and uvicorn from `backend/` unless you use an absolute path in `.env`. An existing pre-M6 database needs `alembic upgrade head` to apply any missing migrations through `0006_emoji_battle`.

### 3. Frontend

```powershell
cd ..\frontend
npm install
```

---

## Running the dev environment

Use two terminals (both servers bind to all interfaces so phones on the same LAN can connect).

**Terminal 1 — backend API** (from `backend/`, venv activated or using `.\.venv\Scripts\python.exe`):

```powershell
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

> **Run exactly one backend process with a single worker** (`--workers 1`, the default; `--reload` stays single-worker). WebSocket connections, live presence, and per-session locks are held in memory in that process. Do not add `--workers > 1` or start a second uvicorn instance against the same database.

**Terminal 2 — Vite dev server** (from `frontend/`):

```powershell
npm run dev
```

Open <http://localhost:5173>. Vite proxies `/api` to `http://127.0.0.1:8000` and `/ws` to `ws://127.0.0.1:8000` (with `changeOrigin: false`, so the browser's `Origin` header reaches the backend unchanged for the explicit `ALLOWED_ORIGINS` WebSocket check).

Quick checks:

```powershell
Invoke-RestMethod http://localhost:8000/health          # -> status ok
Invoke-RestMethod http://localhost:8000/api/v1/csrf     # -> csrf_token + iep_csrf cookie
```

Then open <http://localhost:5173/signup> to create a host account. For a scripted feature tour, see [`docs/DEMO.md`](./docs/DEMO.md).

### Single-process preview of the built frontend

```powershell
cd frontend
npm run build
cd ..\backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1
```

Keep `--workers 1` (the default): realtime sockets, presence, and session locks live in this single process.

With `frontend/dist/index.html` present, the backend serves the SPA at `/` and client-side routes such as `/signup`, `/login`, `/dashboard`, `/experiences/:id/editor`, `/experiences/:id/preview`, `/join`, `/s/:code`, `/participant`, `/sessions/:id/control`, and `/sessions/:id/present` (with client-side route fallback) plus `/assets/*`; unknown `/api/*` and `/ws/*` paths return the JSON error envelope instead.

---

## Configuration

Set in root `.env` (see `.env.example`):

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `sqlite+aiosqlite:///./data/app.db` | Async SQLAlchemy URL. Alembic converts `sqlite+aiosqlite` to synchronous `sqlite` for migrations. |
| `PUBLIC_APP_URL` | `http://localhost:5173` | Public origin used to build join links (`/s/{code}`) and QR codes. Trailing slash is stripped. |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated explicit allowlist for WebSocket `Origin` checks. No wildcards; each entry must start with `http://` or `https://`. Include every origin hosts and phones actually use (localhost and LAN IP). |
| `COOKIE_SECURE` | `false` | Keep `false` for plain-HTTP LAN dev; set `true` only behind HTTPS. Applies to the `iep_csrf`, `iep_session`, and `iep_participant` cookies. |
| `TRUSTED_PROXIES` | empty | Comma-separated IPs/CIDRs of reverse proxies whose `X-Forwarded-For` is trusted for client-IP rate limiting. Leave empty for direct/LAN dev; forwarded headers are ignored unless the direct peer matches this list. |
| `ALLOW_SIGNUP` | `true` | Set `false` to close host registration (`403 signups_closed`). |
| `LOGIN_MAX_FAILURES` | `20` | Failed login attempts allowed per IP per 15 minutes before `429 rate_limited` with `Retry-After`. Successful logins do not count. |
| `SIGNUP_MAX_PER_HOUR` | `20` | Signup requests allowed per IP per hour before `429 rate_limited` with `Retry-After`. |

`PUBLIC_APP_URL` and `ALLOWED_ORIGINS` serve different jobs: join links and QR codes are built from `PUBLIC_APP_URL`, while WebSocket handshakes are checked against the browser's real `Origin` using `ALLOWED_ORIGINS`. The backend is a single-process server (see [What M3 adds (retained)](#what-m3-adds-retained)).

Join `POST /api/v1/join` is rate-limited in memory per process (fixed windows, reset on restart): 200 failed attempts per IP per minute (blocks further attempts, including with a correct code), 1,000 successful joins per IP per 10 minutes, and 1,000 successful joins per join code per 10 minutes. A failed attempt reserves a slot before the join code is resolved; tentative success slots are released when the join fails, so only successful joins count toward those ceilings. Exceeding a limit returns `429 rate_limited` with `Retry-After`. Hosting behind a reverse proxy must configure it to set/append `X-Forwarded-For` and list the proxy's IP/CIDR in `TRUSTED_PROXIES`; otherwise all clients share the proxy's IP bucket. The limiter is in-process, so multiple backend instances would need Redis (or another shared store) or separate per-instance limits.

Auth hardening (`app/core/hardening.py`) adds per-IP sliding-window limits: failed `POST /api/v1/auth/login` attempts (400/401/422) are capped at `LOGIN_MAX_FAILURES` per 15 minutes, and `POST /api/v1/auth/signup` requests are capped at `SIGNUP_MAX_PER_HOUR` per hour. Successful logins release their slot; when `ALLOW_SIGNUP=false`, signup returns `403 signups_closed`. Unsafe HTTP bodies over 256 KiB are rejected with `413 payload_too_large`; 413 and 429 responses still carry the baseline security headers. If `PUBLIC_APP_URL` starts with `https://`, startup refuses settings with `COOKIE_SECURE` not true or any `http://` origin in `ALLOWED_ORIGINS`. These counters are in-process and require `--workers 1`.

Every HTTP response includes baseline security headers: `Content-Security-Policy` (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: http:; font-src 'self' data:; connect-src 'self' ws: wss:; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()`. `Strict-Transport-Security: max-age=31536000; includeSubDomains` is added only for HTTPS requests, so plain-HTTP LAN testing keeps working. The CSP allows the built SPA's bundled scripts and fonts, same-origin HTTP/WebSocket connections, React inline style attributes, external http(s) images used by content blocks, and same-origin `blob:` media.

Operational logging: after a battle's finalisation transaction commits, the backend emits one `INFO` line (`emoji_battle round summary`) per finalized round with `session_id`, `block_id`, `players`, `accepted_taps`, `rejected_taps`, and `slowest_save_ms` (covering the 250 ms flushes and the finalising transaction). A join rate-limit rejection logs at most one `WARNING` per client IP per fixed window end (`(client_ip, window_ends_at)` shared across join buckets) with `client_ip`, `bucket`, `limit`, `window_seconds`, and `retry_after`. Names, join codes, and cookies are never logged. `create_app()` installs a stderr `INFO` handler when the root logger has none, so these lines appear under plain `uvicorn`.

---

## API reference (M1–M4, post-M4 `emoji_battle`, M5 hardening)

All errors use the envelope `{"error": {"code": "...", "message": "...", "details": {...}}}`. All unsafe requests (`POST`, `PUT`, `PATCH`, `DELETE`) require the CSRF cookie/header pair described under [CSRF contract](#csrf-contract).

### Auth

| Method & path | Success | Notes |
|---|---|---|
| `POST /api/v1/auth/signup` | `201` `{id, email, display_name, created_at}` | Body `{email, password, display_name}`. Password 8–128 chars; display name trimmed, 1–80 chars. Creates user + session and sets `iep_session`. Duplicate email (case-insensitive) → `409 email_taken`. |
| `POST /api/v1/auth/login` | `200` same user object | Body `{email, password}`. Creates a new session row and sets a fresh `iep_session`. Wrong email or password → `401 invalid_credentials`. |
| `POST /api/v1/auth/logout` | `200 {"status": "ok"}` | Deletes only the current session row (other devices stay logged in) and clears the cookie. Idempotent. |
| `GET /api/v1/auth/me` | `200` same user object | Missing, unknown, or expired session → `401 unauthenticated`. |

### Experiences

Every route requires a valid host session (`401 unauthenticated` otherwise) and is scoped to the signed-in owner. Another host's experience and a soft-deleted experience both return `404 not_found`.

| Method & path | Success | Notes |
|---|---|---|
| `GET /api/v1/experiences` | `200 {"experiences": [summary, ...]}` | Non-deleted owned experiences, newest `updated_at` first. Summary omits `blocks` and `published_snapshot`. |
| `POST /api/v1/experiences` | `201` draft | Body `{title, description?}`. Title trimmed, 1–120 chars; description trimmed, 0–2000 chars (default `""`). `draft_version: 1`, `published_revision: 0`, `published_at: null`, `blocks: []`, `published_snapshot: null`. |
| `GET /api/v1/experiences/{id}` | `200` draft | Includes `blocks` ordered by position and `published_snapshot`. |
| `PATCH /api/v1/experiences/{id}` | `200` full draft | Body `{title?, description?}` (at least one, non-null). Requires `If-Match: <draft_version>` (plain integer, optionally quoted). Missing/malformed → `400 invalid_if_match`. Version mismatch → `409 stale_draft` with `details.current` set to the current full draft. Success bumps `draft_version` and `updated_at`. |
| `DELETE /api/v1/experiences/{id}` | `200 {"id": "...", "deleted": true}` | Soft delete (`deleted_at` set); hidden from list/get/patch/delete/duplicate and all block routes afterwards. While any `lobby`, `live`, or `paused` session references the experience, deletion is rejected with `409 active_session_exists` and nothing is deleted. After the session ends, deletion succeeds; ended sessions stay readable with their stored title and copied blocks. |
| `POST /api/v1/experiences/{id}/duplicate` | `201` draft | Copies title as `Copy of <title>` (truncated to 120 chars), description, and all draft blocks into a new unpublished row with `draft_version: 1`, fresh block IDs, preserved block order/configs, `published_revision: 0`, `published_snapshot: null`; source is untouched. |

### Blocks and publishing

All routes require a host session. Block routes and publish are owner-scoped through the parent experience; a block belonging to another host's experience, a missing block, and a block of a soft-deleted experience all return `404 not_found` (`"Block not found."`). Every mutation below requires `If-Match: <draft_version>` and returns the full draft shape.

| Method & path | Success | Notes |
|---|---|---|
| `POST /api/v1/experiences/{id}/blocks` | `201` full draft | Body `{type, config}`. `type` is `welcome`, `content`, `poll`, or `emoji_battle`. Config is validated and normalized, then appended as the last block. |
| `PUT /api/v1/experiences/{id}/blocks/order` | `200` full draft | Body `{block_ids: [...]}` containing every draft block id exactly once (same length, no duplicates, same set). Any other permutation → `422 validation_error`. Positions are reassigned with the two-phase temp-range method. |
| `POST /api/v1/experiences/{id}/publish` | `200` full draft | Requires at least one block (`422` with `loc: ["body", "blocks"]` when empty) and re-validates every stored config. Stores a frozen snapshot, increments `published_revision`, sets `published_at`, and bumps `draft_version`/`updated_at` in one conditional update. |
| `PATCH /api/v1/blocks/{block_id}` | `200` full draft | Body `{config}`. Block type is immutable; config is validated against the stored type. Success bumps the parent experience's `draft_version`/`updated_at`. |
| `DELETE /api/v1/blocks/{block_id}` | `200` full draft | Two-phase delete: stage all positions, delete the target, compact remaining blocks to `0..n-2`. Success bumps the parent experience's `draft_version`/`updated_at`. |

All validation failures return `422 validation_error` with `details.errors` entries shaped as `{loc, msg, type}`. Unknown extra config keys are rejected (`extra_forbidden`), strings are trimmed, and absent optional fields are filled with normalized defaults.

#### Block config rules

| Type | Config fields |
|---|---|
| `welcome` | `title`: required string, 1–80 chars after trimming. `body`: optional string, ≤300 chars (default `""`). |
| `content` | `title`: optional string, ≤80 chars. `body`: optional string, ≤1000 chars. `image_url`: optional `http://` or `https://` URL with a host, ≤500 chars; blank/absent normalizes to `null`. |
| `poll` | `question`: required string, 1–200 chars after trimming. `options`: list of 2–8 unique, non-empty strings, each ≤100 chars after trimming. Single-choice only. |
| `emoji_battle` | `title`: optional string, ≤80 chars after trimming (default `""`). `emojis`: exactly two distinct non-empty strings, each 1–16 chars after trimming and containing no control characters; side `0`/`1` maps to `emojis[0]`/`emojis[1]`. Unlimited tapping is exclusive to this block type. |

#### Draft and snapshot shapes

```json
{
  "id": "uuid",
  "title": "Team Warmup",
  "description": "",
  "draft_version": 4,
  "published_revision": 1,
  "published_at": "2026-01-01T00:00:00.000000Z",
  "created_at": "2026-01-01T00:00:00.000000Z",
  "updated_at": "2026-01-01T00:00:00.000000Z",
  "blocks": [
    {
      "id": "block-uuid",
      "type": "welcome",
      "position": 0,
      "config": { "title": "Welcome", "body": "" }
    }
  ],
  "published_snapshot": {
    "title": "Team Warmup",
    "description": "",
    "blocks": [
      {
        "id": "block-uuid",
        "type": "welcome",
        "position": 0,
        "config": { "title": "Welcome", "body": "" }
      }
    ]
  }
}
```

`published_snapshot` is `null` until the first publish. The snapshot stores the title, description, and blocks as they were at publish time; `published_revision` and `published_at` live on the top-level experience. Publishing again replaces the snapshot and increments `published_revision`.

### Sessions (host cookie)

Every route requires a host session (`401 unauthenticated` otherwise) and is scoped to the owning host; another host's or unknown session returns `404 not_found`. Launch copies the published snapshot; draft edits and republishing never alter an existing session. `DELETE /api/v1/experiences/{id}` returns `409 active_session_exists` while any `lobby`, `live`, or `paused` session references the experience.

| Method & path | Success | Notes |
|---|---|---|
| `POST /api/v1/sessions` | `201` host projection | Body `{experience_id}`. Requires an owned, non-deleted, published experience (`404 not_found` otherwise; unpublished → `409 not_published`). Copies snapshot blocks preserving IDs/positions/configs with all states `pending`, stores `experience_title` and `published_revision`, generates a join code unique among non-ended sessions, and starts in `lobby` at `revision: 0`. |
| `GET /api/v1/sessions?status=` | `200 {"sessions": [summary, ...]}` | Host's sessions newest first; optional `status` filter is `lobby`, `live`, `paused`, or `ended` (anything else → `422 validation_error`). Includes ended sessions whose experience was later soft-deleted. |
| `GET /api/v1/sessions/{id}` | `200` host projection | Full host state (see below), with presence decorated from the live registry. |
| `GET /api/v1/sessions/{id}/present` | `200 {session_id, join_code, join_url, participant_count}` | Host-authenticated bootstrap data for the Present screen before the first WebSocket snapshot. `participant_count` is the aggregate lobby count only (no names or roster). |
| `POST /api/v1/sessions/{id}/control` | `200` host projection | Body `{action}` with one of `next`, `previous`, `open`, `close`, `reveal`, `pause`, `resume`, `end`. Valid transitions bump `revision`, persist block/session state, and broadcast after commit. Invalid transitions return `409` with a specific code (see [Error codes](#error-codes)); unknown actions return `422 validation_error`. For `emoji_battle`, arriving auto-opens the block, `open` on an `open` battle starts the get-ready phase, `reveal`/`next`/`previous`/`end` finalise early, `close` is rejected as `invalid_action`, and `pause`/`resume` freeze/extend battle deadlines. |

**Host projection** (`POST /sessions`, `GET /sessions/{id}`, `POST /sessions/{id}/control`, `/ws/v1/host/{session_id}`):

`session_id, experience_id, experience_title, published_revision, join_code, join_url, status, revision, current_block_id, blocks: [{id, type, position, state, config}], participant_count, connected_count, participants: [{id, display_name, joined_at, connected}], poll_stats: {block_id: {submission_count, tally: {counts, total}}}`.

The current `emoji_battle` block additionally carries `title`, `emojis`, `state`, `phase`, `remaining_ms`, `totals: [side0, side1]`, `participant_counts: [side0, side1]`, `winner_side` (only once finalized; `null` on a tie), and host-only `participants: [{participant_id, display_name, side, total}]`. Non-current blocks keep only the base fields. `poll_stats` covers every poll in every state (host-only live tallies). Presence fields (`connected_count`, each participant's `connected`) are derived from the in-process registry; the host frontend uses them only from WebSocket messages.

**Session summary** (`GET /sessions`): `id, experience_id, experience_title, published_revision, status, join_code, join_url, current_block_id, revision, created_at, started_at, ended_at` (no blocks). Queries never join to the experiences table, so ended sessions of soft-deleted experiences remain listed and readable.

**Public projection** (`state` in join/participant responses and `/ws/v1/public/{session_id}`):

`session_id, experience_title, join_code, join_url, participant_count, status, revision, current_block_id, current_block: {id, type, position, state, config} | null, submission_count, distribution: {counts, total} | null, own_submission`.

Only the current block is included. `participant_count` is the aggregate number of participants in the session (no names or roster), updated on join broadcasts and included in `GET /sessions/{id}/present`. A current pending poll has `config: {question}` only (no options); `open`/`closed` polls include `config: {question, options}` with `distribution: null`; a `revealed` poll includes the option distribution only while it remains the current block. `submission_count` is `null` for display blocks, pending polls, and battles and otherwise counts stored responses. `own_submission` is `{id, block_id, answer, created_at}` when the viewer participant has voted in the current poll, otherwise `null`: join and `/participant/me` include the caller's submission, and the realtime hub merges it into that participant's own public WebSocket snapshot while the shared broadcast state keeps it `null`.

A current `emoji_battle` block additionally carries `title`, `emojis`, `state`, `phase`, `remaining_ms`, `totals: [side0, side1]`, and `participant_counts: [side0, side1]`; once finalized it adds `winner_side` (`0`, `1`, or `null` for a tie). `phase` is one of `pending`, `open`, `ready`, `active`, `grace`, or `finalized`; `remaining_ms` is `null` while pending/open, `0` when finalized, and the server-computed time left in the current phase otherwise. Finalized totals and winner come from the round row; live totals overlay in-memory accepted totals while the battle is running. An identified participant's own snapshot (join/rejoin, `/participant/me`, the side endpoint, and their WebSocket frames) also carries `own_side` (`0`/`1` or `null`) and `own_total`. Host-only per-participant battle rows and display names never appear in shared public, Present, or other participants' payloads.

### Participant (participant cookie; no account)

| Method & path | Success | Notes |
|---|---|---|
| `POST /api/v1/join` | `201` new / `200` rejoin `{participant, state}` | Body `{code, display_name}`. Code is trimmed/uppercased; resolution prefers an active (`lobby`/`live`/`paused`) session with the code, then the most recently ended one. Unknown code → `404 not_found`. Ended session → `409 session_ended` even with a valid cookie. Valid same-session cookie for a non-ended session → returns that participant and current public state, ignoring the submitted name. Otherwise creates a new participant (display name trimmed to 1–30 chars with control characters stripped; case-insensitive unique per session → `409 name_taken`) and sets `iep_participant` (`HttpOnly`, `SameSite=Lax`, `Path=/`, 12-hour lifetime, `Secure` per `COOKIE_SECURE`). |
| `GET /api/v1/participant/me` | `200 {participant, state}` | Resolves `iep_participant` to `{id, display_name, joined_at}` + the public projection. Works for ended sessions so phones can restore their ended view. Missing, invalid, or expired cookie → `401 unauthenticated`. |
| `POST /api/v1/participant/responses` | `201` new / `200` replay `{id, block_id, answer, created_at, replayed}` | Body `{block_id, answer, idempotency_key}` (`block_id` 1–36 chars, `idempotency_key` 1–128 chars, unknown fields rejected). Requires the `iep_participant` cookie (`401 unauthenticated` otherwise). Idempotency is checked first: same key + same canonical `(block_id, answer)` → `200` replay with the stored response and `replayed: true`, in any poll state; same key + different payload → `409 idempotency_key_reused`. Then an existing vote for the poll → `409 already_submitted` with `details.existing_answer` (a different key is still rejected). Then session state (`409 session_not_live` / `session_paused` / `session_ended`), current block (`409 block_not_active` / `block_not_open` / `block_closed` / `already_revealed`), and option validation (`422 invalid_answer`). A stored vote returns `201` with `replayed: false`; only one response per participant per poll can ever be stored. |
| `POST /api/v1/participant/emoji-battle/side` | `200 {participant, state}` | Body `{block_id, side}` where `side` is strict `0` or `1` mapping to the block's two emojis; unknown fields rejected. Requires the `iep_participant` cookie (`401 unauthenticated` otherwise). Allowed only when the session is `live` and the battle is the current block in `pending` or `open` state: a lobby/not-started session → `409 session_not_live`, and paused/ended sessions → `409 session_paused` / `session_ended`; another or non-battle block → `409 block_not_active`; a ready/active/finalized battle → `409 side_selection_closed`. Repeating the same side is idempotent with no revision bump or broadcast; the other side → `409 side_locked`. A new choice persists the locked side, bumps `revision`, and broadcasts fresh host/public snapshots after commit. `state` is the caller's own public projection (including `own_side`/`own_total`). |
| `POST /api/v1/participant/emoji-battle/total` | `200 {block_id, accepted_total, side, state: "active", phase, remaining_ms}` | Body `{block_id, total}` where `total` is a strict non-negative integer; unknown fields rejected. Requires the `iep_participant` cookie (`401 unauthenticated` otherwise). Accepted from the in-memory battle cache without a DB write per request; `accepted_total` is the highest accepted value (`max(previous, min(total, 20 + 15 × floor(elapsed active seconds)))`), so a lower report never reduces it. Totals are accepted only while the session is `live`, the battle is the current block in its active round or 1-second grace window, and the participant has chosen a side; rejections return `409` with `session_not_live`, `session_paused`, `session_ended`, `block_not_active`, `battle_not_active`, `battle_finalized`, or `side_not_chosen`. Dirty totals are persisted and broadcast every 250 ms in one transaction/revision per session and flushed inside the finalising transaction. |

All unsafe `/api` requests (join, response submission, and battle side/total included) require the CSRF cookie/header pair. Join, accepted votes, and battle side choices bump the session revision and broadcast fresh host/public snapshots after commit; accepted-vote public frames merge each connected participant's `own_submission`, and battle frames merge each participant's own side/total. Running-total requests are acknowledged from memory and do not bump the revision or broadcast individually; the coordinator flushes dirty totals every 250 ms and on finalisation. Validation failures return `422 validation_error` with `details.errors`.

### Realtime WebSockets (`/ws/v1/...`)

The WebSocket paths are not under `/api/v1`. Handshakes are same-origin, cookie-authenticated, and require an `Origin` present in `ALLOWED_ORIGINS`; a disallowed origin or missing/unauthorized cookie is closed (code `1008`) before accept. Every server message is a complete snapshot as raw JSON (no event envelope, no replay). Clients apply a snapshot only if its `revision` is at least the highest already applied.

| Endpoint | Who | Projection |
|---|---|---|
| `/ws/v1/host/{session_id}` | `iep_session` cookie of the host owning the session | Host projection. Presence is refreshed from the in-process registry immediately before each send. |
| `/ws/v1/public/{session_id}` | That session's host (`iep_session`) **or** a participant of that session (`iep_participant`) | Public projection. The Present screen connects here with the host cookie; host/Present sockets do not count toward presence. Participant sockets count once per unique participant (multiple tabs count once). |

A participant WebSocket connect or disconnect triggers a fresh host snapshot so the connected count and roster flags stay current. Each socket has its own sender task and a one-slot coalescing mailbox (replaced only by a snapshot with the same or higher revision), a per-send timeout, and is removed/closed on failure. On connect/reconnect the current snapshot is sent immediately.

### Error codes

| HTTP | `code` | When |
|---|---|---|
| 400 | `invalid_if_match` | `PATCH /experiences/{id}` or any M2 block/publish mutation without a numeric `If-Match` header. |
| 401 | `unauthenticated`, `invalid_credentials` | Missing/expired host session; missing/invalid/expired participant cookie on `GET /participant/me`, `POST /participant/responses`, or either emoji-battle endpoint; or failed login. |
| 403 | `csrf_failed` | Unsafe `/api` request with missing or mismatched CSRF cookie/header. |
| 404 | `not_found` | Unknown route/id, another owner's experience/block/session, soft-deleted experience, missing block, or unknown join code. |
| 405 | `method_not_allowed` | Known path, unsupported method (preserves `Allow`). |
| 409 | `email_taken`, `stale_draft`, `active_session_exists`, `not_published`, `invalid_action`, `session_ended`, `conflict`, `name_taken`, `already_open`, `already_started`, `battle_finalized`, `battle_not_active`, `side_not_chosen`, `side_locked`, `side_selection_closed`, `block_not_open`, `already_revealed`, `cannot_reopen_revealed`, `no_next_block`, `no_previous_block`, `idempotency_key_reused`, `already_submitted`, `session_not_live`, `session_paused`, `block_not_active`, `block_closed` | Domain/state conflicts. `stale_draft` includes `details.current`; control actions return the specific state-machine code (`already_started`/`battle_finalized` when opening a battle, `block_not_active`/`already_revealed` on battle reveal); join returns `session_ended` for ended sessions, `name_taken` for duplicate display names, and `conflict` if the join code's resolved session keeps changing before the lock is acquired; launching an unpublished experience returns `not_published`. Voting returns `idempotency_key_reused` for a key reused with a different payload and `already_submitted` (with `details.existing_answer`) for a second vote in the same poll; response state errors follow the order listed under `POST /participant/responses`. Battle side/total requests return `side_locked`, `side_selection_closed`, `battle_finalized`, `battle_not_active`, or `side_not_chosen` as described above. |
| 422 | `validation_error`, `invalid_answer` | Body/query/path validation, malformed JSON, invalid block config, empty publish, invalid reorder permutation, unknown control action, invalid `status` filter, or invalid battle `side`/`total`; `details.errors` is a list of `{loc, msg, type}`. `invalid_answer` is returned by `POST /participant/responses` when the submitted answer is not one of the current poll's options. |
| 429 | `rate_limited` | Join rate limit exceeded (failed attempts per IP, successful joins per IP, or successful joins per join code); response includes `Retry-After` seconds. |
| 503 | `busy`, `unhealthy` | SQLite write contention after 3 attempts (`Retry-After: 1`, `details.retryable: true`); failed health DB check. |

---

## Milestone hooks

`backend/app/modules/experiences/hooks.py` holds operations that run inside the caller's `write_tx` transaction and receive its connection:

- `copy_draft_blocks(conn, source_experience_id, target_experience_id)` — **implemented in M2**. Called by duplicate after inserting the copy row; copies every source draft block with a fresh UUID, positions `0..n-1`, and the same type/config.
- `assert_no_active_sessions(conn, experience_id)` — **implemented in M3**. Called by delete after ownership is checked and before setting `deleted_at`; raises `AppError(409, "active_session_exists", ...)` while a `lobby`, `live`, or `paused` session references the experience, rolling the delete back. After a session ends, deletion succeeds; ended sessions keep their stored title, copied `session_blocks`, and states, and remain listed in recent sessions / session detail / Present / participant recovery.

The hooks receive the active transaction connection, so the delete implementation needed no route changes. Backend tests prove the delete guard runs inside the write transaction, that a raised guard rolls the delete back, that ownership is checked before the guard, that active sessions block deletion in lobby/live/paused, that an ended session survives deletion with its stored blocks/states/title, and that duplication copies blocks into the same transaction.

---

## Phone / LAN testing setup

PLAN.md §13 rules: pages, API, cookies, and WebSockets stay same-origin through the Vite proxy. The dev servers already bind `0.0.0.0`; you only need to configure your origins and firewall.

1. Find your PC's LAN IPv4 address with `ipconfig` (e.g. `192.168.1.20`).
2. Update root `.env` (replace the example IP with yours):

   ```dotenv
   PUBLIC_APP_URL=http://192.168.1.20:5173
   ALLOWED_ORIGINS=http://localhost:5173,http://192.168.1.20:5173
   COOKIE_SECURE=false
   ```

3. Start both servers as shown above. Windows Firewall will prompt to allow **Node.js** and **Python**; allow them on **Private networks** only. If you dismissed the prompt, add rules from an elevated PowerShell (adjust the program paths if needed):

   ```powershell
   New-NetFirewallRule -DisplayName "IEP Vite dev (5173)" -Direction Inbound -Protocol TCP -LocalPort 5173 -Profile Private -Action Allow
   New-NetFirewallRule -DisplayName "IEP API (8000)" -Direction Inbound -Protocol TCP -LocalPort 8000 -Profile Private -Action Allow
   ```

4. On the phone (same Wi-Fi), open `http://192.168.1.20:5173/join` (or scan the QR code on the Present screen) and enter the join code and a display name. Keep the PC on `http://localhost:5173` and the phone on `http://192.168.1.20:5173`; both origins must stay in `ALLOWED_ORIGINS` because each browser sends its own `Origin` on the WebSocket handshake and the Present screen uses `PUBLIC_APP_URL` for the QR link.

Keep the backend running as a single worker. The Vite proxy forwards `/ws` with `changeOrigin: false` so `ALLOWED_ORIGINS` receives the browser's real origin.

`start-lan.bat` discovers the Wi-Fi IPv4 address, rewrites the root `.env` LAN URLs, waits briefly for the server, and opens the app. Before launching uvicorn it runs `backend/scripts/backup_db.py`, which uses SQLite's online backup API to copy `backend/data/app.db` to `%LOCALAPPDATA%\iep-backups` (outside OneDrive), verifies `PRAGMA integrity_check`, and keeps the 20 newest `app-*.db` files.

`crypto.randomUUID` is unavailable on insecure (plain-HTTP LAN) origins; M3 uses server-generated IDs, and M4's voting form uses `nanoid` to generate client-side response idempotency keys that work on plain-HTTP LAN origins.

---

## CSRF contract

- All unsafe methods (`POST`, `PUT`, `PATCH`, `DELETE`) under `/api` and `/api/*` require `X-CSRF-Token` to match the readable `iep_csrf` cookie (same-origin requests only). Safe methods (`GET`, `HEAD`, `OPTIONS`) and non-`/api` paths such as `/health` are not checked.
- Fetch a token with `GET /api/v1/csrf` (returns `{"csrf_token": "..."}` and sets the `iep_csrf` cookie; an existing plausible cookie token is reused).
- The frontend client (`frontend/src/lib/api.ts`) does this automatically: it caches the token from `GET /api/v1/csrf`, attaches `X-CSRF-Token` and `Content-Type: application/json` to mutating requests, and refreshes the token and retries once on `403 csrf_failed` (for example after cookie rotation).
- Manual example:

  ```ts
  const { csrf_token } = await fetch('/api/v1/csrf', { credentials: 'same-origin' }).then((r) =>
    r.json(),
  );
  await fetch('/api/v1/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token },
    body: JSON.stringify({ email, password }),
  });
  ```

- Failures return HTTP 403 with `{"error": {"code": "csrf_failed", "message": "Missing or invalid CSRF token.", "details": {}}}`.
- Cookie attributes: `iep_csrf` is `HttpOnly=false` (readable by JS), `SameSite=Lax`, `Path=/`, `Secure` follows `COOKIE_SECURE`. `iep_session` is `HttpOnly=true` with the same `SameSite`, `Path`, and `Secure` rules, and `Max-Age=2592000` (30 days). `iep_participant` (M3) is `HttpOnly=true`, `SameSite=Lax`, `Path=/`, `Secure` per `COOKIE_SECURE`, with a 12-hour lifetime; it is an opaque participant identity cookie, not a CSRF token, and is sent on same-origin `/ws` handshakes too.

---

## Tests, lint, and formatting

GitHub Actions runs the same checks on every push and pull request (`.github/workflows/ci.yml`): Ruff, formatting, mypy, pytest, and Alembic for the backend; Vitest, ESLint, Prettier, TypeScript, build, and Playwright Chromium E2E for the frontend (with backend dependencies installed for the E2E server). Playwright diagnostics upload on failure.

The frontend keeps the landing, auth, dashboard, and preview routes eager while lazy-loading Join, Participant, Editor, Control Room, and Present. That keeps `@dnd-kit`, the QR renderer, and the battle/session screens out of the initial bundle; a shared Suspense fallback covers chunk loading.

### Backend (from `backend/`, venv active)

```powershell
pytest                                   # 179 tests (M0-M5 + emoji_battle + auth hardening)
ruff check .
ruff format --check .
mypy
alembic current                          # should show 0006_emoji_battle (head)
```

Highlights of the test suite:

- `tests/test_app.py` — `/health`, settings parsing/validation, CSRF cookie/header behaviour and rejection, SPA fallback with/without a build, 405 + validation error envelopes, security headers (CSP and baseline headers on HTTP responses, HSTS only over HTTPS), and a static guard that only `db.py` creates engines/connections (every other module uses `read_tx`/`write_tx`).
- `tests/test_db.py` — PRAGMAs on every connection; `write_tx` executes one `BEGIN IMMEDIATE` per transaction and no implicit `BEGIN` (checked against actual executed statements); `read_tx` executes one `BEGIN DEFERRED`; rollback on error; concurrent writes with and without the per-session lock; a second writer is forced to wait while the first holds the session lock; a held-open write waits up to `busy_timeout`, retries with 25–100 ms jittered backoff, and fails as `BusyError` after 3 attempts; non-busy `OperationalError` and `IntegrityError` are not retried; inside one `read_tx`, two reads stay equal while another connection commits a write between them, and a later `read_tx` sees that write.
- `tests/test_migrations.py` — Alembic `upgrade head` creates `users`, `user_sessions`, `experiences`, `experience_blocks`, `sessions`, `session_blocks`, `participants`, `responses`, `emoji_battle_rounds`, and `emoji_battle_participants` with the M1–M4 indexes and constraints (including `UNIQUE (experience_id, position)`, the partial unique join-code index on non-ended sessions, block/session status checks, `UNIQUE (participant_id, block_id)`, `UNIQUE (participant_id, idempotency_key)`, and the composite response→session-block foreign key) plus the extended `emoji_battle` block-type/state checks, composite battle→session-block foreign keys, participant foreign key, and side/total/winner/paused-phase checks; `downgrade base` removes them; upgrading a database seeded at M1 (`0002_m1_auth_experiences`) with existing user, session, active experience, and soft-deleted experience rows through M2, M3, and M4 preserves every M1 row intact and accepts new blocks referencing the existing experience; upgrading a database seeded at M3 (`0004_m3_sessions`) with existing sessions, blocks, and participants through M4 preserves every row and accepts responses; upgrading a database seeded at M4 (`0005_m4_responses`) with existing responses adds the battle tables and keeps the response rows intact (`test_upgrade_from_m4_preserves_responses_and_adds_battle_tables`).
- `tests/test_auth.py` — Argon2id hash prefix and no plaintext, SHA-256 token hash stored instead of the raw cookie, cookie flags (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age`, `Secure` per setting), 30-day expiry, case-insensitive duplicate email, validation envelopes, login wrong/unknown credentials, expired/bogus session rejection, logout deleting only the current session, and CSRF on auth mutations.
- `tests/test_experiences.py` — auth requirement on all routes, owner scoping and `updated_at` ordering, `If-Match` parsing and version bumps, `409 stale_draft` with `details.current`, cross-tenant/deleted → 404, soft delete hiding, duplicate copying the draft row and blocks (new IDs, order/configs, source untouched, copy edits isolated, unpublished copy) into a version 1 row while calling the block-copy hook, delete calling the active-session hook (including rollback when it rejects), and 405/422/503 envelopes.
- `tests/test_blocks.py` — auth on all block/publish routes; server-side validation, normalization, and boundaries for every block type; update validating against stored type; middle-block deletion compacting positions and DB unique-constraint backstop; reorder atomicity and complete-permutation rules; stale edits returning the current draft for every block mutation; owner scoping on `/blocks/{block_id}` including deleted experiences and another host's block; two concurrent block edits with the same `If-Match` from separate sessions forced to genuinely contend: the first request pauses inside its `write_tx` after passing the version check while holding SQLite's IMMEDIATE lock, the second request reaches `write_tx` and stays blocked until the first commits, then gets `409 stale_draft` with the winner's draft in `details.current` (winner `200`, stored state, and single winner verified); publish rejecting empty drafts and corrupt stored configs; snapshot immutability after later edits; republishing as revision 2; and CSRF on every M2 mutation.
- `tests/test_state_machine.py` — exhaustive unit tests for `apply_action` across every status × block type × block state × action combination, including lobby `next` keeping a pending poll pending, display blocks rejecting open/close/reveal, leave/enter rules on navigation, closed polls reopening while revealed polls never reopen, bounds (`no_next_block`/`no_previous_block`), battle transitions (`open` moving pending→open→ready, `already_started`/`battle_finalized`, `close` rejected as `invalid_action`, early finalisation on `reveal`/navigation/`end`), and pause/resume/end preserving block states and the current block.
- `tests/test_sessions.py` — launch copying the published snapshot with all blocks pending and returning the host projection; launch requiring an owned, published, non-deleted experience; launching twice, list filtering, Present bootstrap, and ownership scoping; the full control flow lobby → live → pending poll → open → close → reveal → pause/resume → end; navigation never reopening a closed poll and skipped pending polls staying pending; ending from the lobby; **draft edits and republishing not changing an existing session** (`test_draft_edits_and_republishing_do_not_change_existing_session`: edits the draft title and blocks, adds a block, republishes as revision 2, checks the first session's title/blocks/states and a control action are unchanged while its `published_revision` stays 1, then launches a second session that reflects revision 2); soft delete blocked with `409 active_session_exists` during lobby/live/paused while an ended session survives experience deletion with its stored title/blocks/states; and CSRF on control.
- `tests/test_projections.py` — pure projection builders: public lobby has no current block; display blocks expose type/title/body/image_url/state; a pending poll exposes the question only (no options); open/closed shared/Present snapshots expose options but no distribution; an identified voter's snapshot overlays live distribution for an open/closed current poll while a non-voter's does not; a revealed poll carries its distribution only while current and drops it on advance; `own_submission` and live-distribution overlay behavior; host projection shows all blocks, roster, presence, and tallies at any state; presence decoration counts unique roster entries and returns a copy.
- `tests/test_participants.py` — join identity/cookie/state and display-name sanitization; name validation and case-insensitive uniqueness; cookie rejoin returning the same participant and ignoring the submitted name; cookies from another session creating a new identity; invalid/expired cookie recovery through join while `/participant/me` returns 401; ended-session join precedence and `/participant/me` recovery; join-code resolution preferring an active session then the most recently ended one; public projection following the host and hiding pending poll options; and join error envelopes (CSRF, body validation, unknown code).
- `tests/test_realtime.py` — WebSocket handshake requiring an allowed `Origin` and role cookie; host, Present, and participant snapshots following control actions; connected count counting unique participants and excluding host/Present sockets; reconnect receiving a fresh snapshot and REST recovery; bursts of control actions producing monotonic revisions and the final state; the coalescing mailbox only replacing with same/higher revisions; sender coalescing and applying presence at send time; presence read from the registry immediately before sending; slow/failed sockets removed with host presence refreshed; and app shutdown closing open sockets.
- `tests/test_responses.py` — vote submission cookie/shape validation; exact error ordering and codes across lobby/live/paused/ended and pending/open/closed/revealed states; idempotent replay returning the stored response (200) across close/reopen/reveal and `idempotency_key_reused` for a different payload; one-response-per-poll DB constraint; reopen blocking existing voters while accepting new voters; host tally, public/Present `distribution: null` before reveal, voter-only live distribution, and `own_submission` isolation in broadcast snapshots; and 50 simultaneous votes counted exactly once.
- `tests/test_join_rate_limit.py` - trusted-proxy settings parsing/validation and rightmost-untrusted-hop IP resolution (forwarded headers ignored without a trusted proxy); fixed-window acquire/release/reset; 50 phones behind one IP with mistyped codes all joining; a correct code not bypassing an exhausted failed-attempt block; per-IP and per-code successful-join ceilings; and one deduplicated rate-limit warning per IP/window with no join codes, display names, or cookies in logs.
- `tests/test_hardening.py` - sliding-window failed-login throttling and expiry (successful logins not counted), signup limits and closed registration, 256 KiB body cap with whole-body replay, HTTPS settings guard (including missing/false `COOKIE_SECURE` and `http://` origins), app-factory wiring with security headers on 429/403, and per-app limiter isolation.
- `tests/test_backup_db.py` - online SQLite backup contains committed rows, passes its integrity check, prunes old backups beyond the retention count, and rejects a missing source.
- `tests/test_emoji_battle_lifecycle.py` — pure lifecycle rules (3 s ready → 20 s active → 1 s grace → finalized timeline, catch-up, pause/resume freezing and extending ready/active/grace, cap growth and acceptance window, ties/winner and side-choice rules, round-row roundtrip), plus host control lifecycle and early finalisation, pause/resume deadline extension, overdue recovery on request/startup, and scheduler transitions/callback with an injectable clock.
- `tests/test_emoji_battle_totals.py` — side locking and state validation; cap/lower-total handling with no DB write per accepted request; rejection codes for side/block/session state; active+grace acceptance window; early reveal flushing dirty totals; dirty flush grouped with one revision/broadcast per session; the background flusher; one redacted round-summary log; and concurrent totals serialising without lost updates.
- `tests/test_emoji_battle_cache.py` — cached pause/end/grace handling and auth rejections without DB reads, plus a fresh coordinator restoring the round phase, locked side, and saved totals from the database and serving lower/higher taps without DB reloads.
- `tests/test_emoji_battle_projections.py` — battle projection overlay/floor/own fields and final ties; private/public snapshot shapes and grouped broadcasts; immediate final-score broadcasts; reconnect restoring side and unflushed total from the overlay; and scheduler phase-transition broadcasts.
- `tests/test_emoji_battle_load.py` — 50 players sending running totals every 500 ms over HTTP + WebSocket for a 20-second round.
- `tests/test_scale.py` — 50 concurrent participants joining and connecting over WebSockets.
- `tests/test_restart.py` — launches a real uvicorn server against a temporary SQLite database and proves data survives a process stop/restart on the same database file: votes, tallies, voter-only live distribution, public reveal distribution, `own_submission`, idempotent replay, and `already_submitted`, plus a battle's saved side and total.

Each API test runs against a fresh temporary SQLite database migrated to head and the real FastAPI app via `httpx.AsyncClient(ASGITransport)`; direct DB assertions use `read_tx`/`write_tx`.

### Frontend (from `frontend/`)

```powershell
npm test              # 118 Vitest tests across 19 files (jsdom)
npm run lint          # ESLint
npm run format:check  # Prettier
npm run typecheck     # tsc --noEmit
npm run build         # typecheck + production build to dist/
npm run format        # apply Prettier
npm run test:e2e      # build, recreate the E2E DB, migrate, start backend, run Playwright
```

Playwright E2E requires the Chromium browser once per machine:

```powershell
npx playwright install chromium
```

`npm run test:e2e` runs `playwright.config.ts`, whose `webServer` starts `backend/tests/e2e_server.py` from `backend/` using `backend/.venv/Scripts/python.exe` (override with `E2E_PYTHON`). That launcher deletes and recreates `backend/data/playwright_e2e.db`, runs `alembic upgrade head`, and serves the FastAPI API + built SPA on `http://127.0.0.1:8011` (override with `E2E_HOST` / `E2E_PORT`) as a single process, which the in-memory realtime registry requires. There are four Chromium tests across three spec files:

- `e2e/editor.spec.ts` signs up, creates an experience, adds Welcome, Content, and Poll blocks, **pointer-drags** the Poll grip onto Welcome with real mouse events, verifies the `PUT /blocks/order` request and persisted order after `page.reload()`, publishes revision 1, edits Welcome after publish, then checks Preview shows the updated draft in one order while the Published snapshot still shows the original blocks/title in the dragged order.
- `e2e/session.spec.ts` signs up, creates and publishes an experience with Welcome, Poll, and Content blocks, starts a session from the dashboard, reads the join code/URL and QR from the Present lobby, joins from two separate phone browser contexts (`/s/{code}` and `/join` with a lowercase code), checks the host sees two connected participants and the roster, reopens `/s/{code}` on a phone to verify automatic cookie restore to `/participant`, starts the session, and walks through welcome and the pending poll (**question only, “Waiting for the poll to open”**, no options or voting controls on any public screen). After the host opens the poll, Present stays read-only while both phones get radio options and **Submit vote**. Asha's first submit is aborted in flight to verify the error alert, retained selection, **Try again** with the identical idempotency key, and exactly one stored vote; the host live tally updates over WebSocket (1 vote, 100%/0%), Asha's phone shows **Live results** 100%/0%, and Present plus non-voter Ben stay distribution-free. The host closes the poll before Ben votes (Ben sees no voting controls, and a direct closed-poll API attempt gets `409 block_closed`), then reopens it: Asha stays locked to her **Vote counted** answer with live results while Ben can vote from his phone. The host tally reaches 2 votes split 50/50; both phones show **Live results**, while Present still shows no distribution or percentages. API probes with Ben's cookies verify same-key replay (`200 replayed: true`), key reuse (`409 idempotency_key_reused`), and a fresh-key duplicate (`409 already_submitted` with `existing_answer`). Reveal shows the read-only 1 (50%) / 1 (50%) distribution bars on Present, Asha, and Ben (voting controls stay absent); advancing to Content hides the results everywhere; the test finishes with pause/resume, confirming End session twice, and verifying the dashboard lists the ended session in Recent sessions with View session / Present links. It also checks the lobby count updates from `0` to `1` to `2 players in` (bouncing on increases), the Present `Sound on`/`Mute` toggle unlocks audio only after a click and plays/mutes cues at the right moments, the full-screen block stages use per-block colours and the block/bar animations by default, and that Present disables them under `prefers-reduced-motion`.
- `e2e/session.spec.ts` (second test) hosts three sessions for one experience—two ended and one older lobby session—and verifies Recent sessions lists all three newest first, the older lobby session remains findable and openable, ending it from its control room works, and the dashboard still lists it as ended with View session.
- `e2e/battle.spec.ts` signs up, builds and publishes an experience with an `emoji_battle`, starts a session and opens Present, joins two phone contexts and confirms the Present lobby count reads `2 players in`, has each phone lock a different side, starts the battle, taps on both phones while checking live scores on host/Present/phones, reloads one phone mid-round to verify its side and accepted total restore and tapping continues, lets the round auto-finalise, and verifies host, Present, and both phones agree on final scores and winner, with no page errors or unexpected console errors.

Frontend test highlights: landing + 404 (`App.test.tsx`); CSRF caching/header/rotation retry and error-envelope parsing (`lib/api.test.ts`); protected-route redirect and return, login failure, signup, duplicate email, guest-only redirect, session-check retry (`auth.test.tsx`); dashboard create/rename with `If-Match`, `stale_draft` refresh, duplicate/delete with inline confirm, `active_session_exists` error, list retry, and logout cache clearing (`dashboard.test.tsx`); editor add/edit/delete/reorder via keyboard and Move buttons, client-side poll validation, emoji battle config validation/publish/preview, stale-draft refresh and retry, publish revision indicators, draft vs frozen published snapshot preview, and dashboard Edit navigation (`editor.test.tsx`); the revision-guarded WebSocket hook (`lib/ws.test.ts`); session labels/error mapping including vote error mapping and retry classification (`lib/sessionUi.test.ts`); control room presence/revision guard, full lobby → live → paused → ended state machine, live tally updates from vote WebSocket snapshots through reveal, emoji battle start/live scores/early end with winner, local battle countdown between snapshots and tie finalisation, failed-action refetch/retry, and load error (`sessionControl.test.tsx`); Present lobby/QR, live lobby count and bounce, Present sound toggle with synthesized join/countdown/fanfare cues (including no duplicate or reconnect/replay playback), pending/open/closed/revealed poll presentation (including no public distribution before reveal, hiding after advance, read-only presentation, full-screen block colours and animated bar transforms), emoji battle stages (sides, tug-of-war bar, get-ready countdown, last-five-second urgency, winner confetti, ties/zero-tap battles and reduced motion), and ended state (`present.test.tsx`); join validation and error mapping, automatic rejoin redirect, ended links, restore/follow snapshots, reconnect backoff/stale guard, ended restore, and missing-cookie handling (`participant.test.tsx`); participant M4 coverage for pending polls, radio/submit controls, same-key retry after network drop and 503, `already_submitted` recovery, `invalid_answer`/`idempotency_key_reused`/`block_closed` mapping with fresh keys, restored votes from `/participant/me`, paused/resumed voting, close/reopen/reveal/advance states, live results appearing only after voting, and non-voters receiving no distribution before reveal, plus the dark waiting screen, emoji battle side selection/errors/locking, get-ready countdown, 500 ms batched tap sending and final total, restored side/total after refresh and reconnect, paused/resumed and no-side watching, tie/reduced-motion behaviour, and blocked zoom/text-selection/long-press menus (`participant.test.tsx`); dashboard launch and recent sessions including a deleted experience, load error/retry, and launch failure (`sessionDashboard.test.tsx`); `lib/emojiBattle.test.ts` covers emoji battle config normalization/validation through the mock block endpoints, public/private projection privacy, side/total start-score-finalize flow, and early finalisation when moving on or ending; `lib/haptics.test.ts` covers the 10 ms tap vibration and safe no-op fallback; `lib/presentSound.test.ts` covers on-demand audio unlock, synthesized pop/beep/fanfare cues without audio files, silent no-Web-Audio fallback, and winner/tie recognition; `lib/pollReveal.test.ts`, `components/PollBars.test.tsx`, and `pollReveal.test.tsx` cover poll winner/tie/zero-vote logic, 3-2-1 countdown, race/confetti, reduced motion, no reveal replay on refresh/reconnect, and bar colours/percentages/winner markers. They are backed by an in-memory fake API (`test/mockApi.ts`) that mirrors the M1–M5 + `emoji_battle` endpoints, CSRF, `If-Match`, ownership/error envelopes, duplicate block copying, sessions/join/control state machine, presence override, response submission/idempotency/state checks, tally increments, per-participant `own_submission`, voter-only live distribution, emoji battle config validation, side locking, running totals, finalisation, and public/private battle projections, plus a fake WebSocket (`test/mockWebSocket.ts`); `e2e/editor.spec.ts`, `e2e/session.spec.ts`, and `e2e/battle.spec.ts` cover the real-browser flows.

#### Dependency audit status

`npm audit` and `npm audit --omit=dev` report **0 vulnerabilities**. The previous `react-router@6.30.6` advisories were resolved by upgrading the direct production dependency `react-router-dom` to `7.18.8` (which brings `react-router@7.18.8`), removing the obsolete v6 `future` flags from `createBrowserRouter`, `createMemoryRouter`, and `RouterProvider` (v7 enables those behaviours by default). M3 adds `qrcode.react` (Present screen QR code) and `nanoid` (used by M4's voting form for client-generated response idempotency keys, which work on plain-HTTP LAN origins). `@playwright/test` is a devDependency and does not ship in the production bundle.

---

## Implementation notes

- **Transactions (`write_tx` / `read_tx`):** `create_db_engine()` puts the sqlite3/aiosqlite driver in manual-transaction mode (`isolation_level = None`) and applies PRAGMAs in the `connect` event. A public SQLAlchemy `begin` event runs `BEGIN <mode>` with `mode = conn.get_execution_options().get("sqlite_begin", "DEFERRED")`. `read_tx(engine, work)` wraps `engine.begin()` and therefore runs `BEGIN DEFERRED`, giving a consistent SQLite snapshot for the lifetime of the block; use it for all snapshot reads. `write_tx(engine, work, session_id=...)` wraps `engine.execution_options(sqlite_begin="IMMEDIATE").begin()` and therefore runs exactly one `BEGIN IMMEDIATE` per attempt. No private SQLAlchemy APIs are used. `work(conn)` must use only `conn` and must not issue transaction control. SQLAlchemy's echo log still prints its own `BEGIN (implicit)` lifecycle label for explicit `begin()` blocks; the actual statements sent to SQLite are the single `BEGIN DEFERRED` / `BEGIN IMMEDIATE` captured in `tests/test_db.py`. Dependencies are pinned to `sqlalchemy[asyncio]>=2.1,<2.2` (verified with 2.1.10).
- **Request transactions:** every auth and experience/block service call resolves the session and executes its reads/writes inside one `read_tx` or `write_tx`. Password hashing and verification run outside the write transaction so the SQLite write lock is held only for short statements. Every draft mutation uses `BEGIN IMMEDIATE`, checks `If-Match`, and performs a conditional `UPDATE ... WHERE id = ? AND owner_id = ? AND draft_version = ? AND deleted_at IS NULL` before re-reading the full draft.
- **Two-phase positions:** `_stage_positions` shifts all blocks of an experience by `max_position + block_count + 1` in one `UPDATE`, then `_assign_positions` writes final positions `0..n-1` one by one. This keeps the `UNIQUE (experience_id, position)` constraint valid at every statement boundary for both reorder and middle-block deletion.
- **Busy policy:** `BUSY_TIMEOUT_MS = 5000`, `MAX_WRITE_ATTEMPTS = 3`, backoff uniform in `[0.025, 0.100]` seconds. `BusyError` is handled globally as HTTP 503 `{"error": {"code": "busy", "message": ..., "details": {"retryable": true}, "retryable": true}}` with `Retry-After: 1`.
- **Timestamps & IDs:** IDs are UUID4 strings generated server-side. Timestamps are fixed-width UTC ISO-8601 strings (`YYYY-MM-DDTHH:MM:SS.ffffffZ`) so SQLite compares and sorts them lexicographically; expiry checks compare `expires_at > now` as strings.
- **Session tokens:** raw tokens never touch the database — only `sha256(token)` hex is stored. Logout looks up the hash of the presented cookie and deletes that row; cookies are re-issued on signup/login. Passwords are rehashed on login if Argon2 parameters are later raised.
- **Snapshots:** `experiences.published_snapshot` stores JSON copied from the validated draft at publish time, not a pointer to live block rows. Editing or deleting blocks later therefore leaves the published snapshot untouched by construction.
- **Session snapshot isolation:** launching a session copies the published snapshot's blocks into `session_blocks` (preserving block IDs, positions, and configs, all `pending`) and stores `experience_title` and `published_revision` on the session row. Session reads never join to `experiences`, so later draft edits or republishing cannot affect an existing session and ended sessions remain readable after the experience is soft-deleted. `DELETE /api/v1/experiences/{id}` calls `assert_no_active_sessions` inside the delete transaction, which rejects with `409 active_session_exists` while a `lobby`, `live`, or `paused` session references the experience (ended sessions do not block deletion).
- **Session state machine:** `app/modules/sessions/state_machine.py` is a pure `apply_action(session_state, blocks, action)` function independent of the database. Service code applies it inside `write_tx` with the per-session lock, persists only the resulting status/current block/block states, bumps `revision` on success, and builds the host/public snapshots in the same transaction; failed actions roll back and never bump the revision.
- **Revisions and realtime delivery:** every host and public WebSocket message is a complete snapshot carrying the session `revision`; the in-process `RealtimeHub` broadcasts after commit, each socket has a dedicated sender task with a one-slot coalescing mailbox replaced only by the same or higher revision, and sends time out so slow clients are dropped. Presence (`connected_count` and per-participant `connected`) comes from the in-memory socket registry and is applied immediately before each send, not when a snapshot is queued; participant connect/disconnect broadcasts a fresh host snapshot. On the frontend, `lib/ws.ts` ignores stale revisions and reconnects with backoff, the control room takes presence only from WebSocket snapshots (never replacing it with REST responses, while equal-revision WS updates still refresh presence), and Present/participant screens combine REST bootstrap with newer WS snapshots by revision.
- **Responses and idempotency:** `app/modules/interactions` owns `POST /api/v1/participant/responses`. Validation runs under the per-session write lock in `write_tx`: the participant's key lookup happens before the single-vote check, so retries of a committed vote replay the stored row (`200`, `replayed: true`) in any poll state, while reusing the key for a different `(block_id, answer)` is `409 idempotency_key_reused`; an existing response for the block is `409 already_submitted` with `details.existing_answer`. Only after those checks are session/block state and option validity evaluated. A stored vote inserts one `responses` row (backed by unique constraints), bumps `sessions.revision`, and builds host/public snapshots in the same transaction; `poll_stats` is computed from stored responses. The realtime hub sends the shared public snapshot (with `own_submission: null` and unrevealed `distribution: null`) to host/Present sockets and, for each identified participant socket, merges that viewer's own current-poll response plus live distribution only when they have voted, so one voter's answer or unrevealed tally never leaks to another participant, non-voter, or Present. On phones, `PollVoteForm` keeps one `nanoid` key for retries of the same selection and rotates it after a selection change or definitive 4xx rejection; participant screens render **Live results** only after voting (or reveal), while Present stays reveal-only.
- **Single process only:** the socket registry, presence, per-session asyncio locks, and fan-out live in backend process memory. Run uvicorn with `--workers 1` (the default) and never start multiple backend processes against the same database; multi-instance support would need Redis pub/sub and an outbox, which are out of scope for this slice.
- **SQLite location / git hygiene:** `.gitignore` excludes `.venv/`, `__pycache__/`, `data/`, `*.db`, `node_modules/`, `frontend/dist/`, `.env`, and caches.
- **Alembic:** `alembic.ini` leaves `sqlalchemy.url` blank; `backend/alembic/env.py` reads `Settings` so CLI commands and tests share configuration, and uses `app/schema.py` metadata as `target_metadata`. Generate future migrations from `backend/` with `alembic revision --autogenerate -m "message"`.
- **Product name:** placeholder only; PLAN.md §18 lists it as open for confirmation.

---

## Repository layout

```
interactive-experience-platform/
├── PLAN.md                  # Revision 3.6 source of truth
├── README.md
├── EMOJI_NOTES.md           # emoji_battle implementation and verification notes
├── M4_NOTES.md              # historical M4/QA notes
├── docs/DEMO.md             # 5-minute live demo walkthrough
├── .env.example             # Copy to .env; never commit .env
├── .gitattributes           # LF line endings
├── .gitignore
├── backend/
│   ├── pyproject.toml       # deps (incl. argon2-cffi, email-validator), dev deps (incl. sniffio), pytest/ruff/mypy config
│   ├── alembic.ini
│   ├── alembic/             # env.py, script.py.mako, versions/0001_baseline.py, 0002_m1_auth_experiences.py,
│   │                        #   0003_m2_editor_publish.py, 0004_m3_sessions.py, 0005_m4_responses.py, 0006_emoji_battle.py
│   ├── app/
│   │   ├── main.py          # app factory, logging setup, error handlers, /health, /api/v1/csrf, security headers, routers,
│   │   │                    #   realtime lifespan, SPA fallback
│   │   ├── config.py        # pydantic-settings
│   │   ├── db.py            # engine, PRAGMAs, begin event, read_tx, write_tx, BusyError, per-session write locks
│   │   ├── schema.py        # SQLAlchemy Core tables: users, user_sessions, experiences, experience_blocks,
│   │   │                    #   sessions, session_blocks, participants, responses, emoji_battle_rounds,
│   │   │                    #   emoji_battle_participants
│   │   ├── core/            # csrf.py, errors.py, rate_limit.py, security.py (Argon2id + tokens), security_headers.py, time.py
│   │   └── modules/
│   │       ├── auth/        # routes.py, schemas.py, service.py
│   │       ├── experiences/ # routes.py, schemas.py, service.py, blocks.py, hooks.py
│   │       ├── sessions/    # routes.py, schemas.py, service.py, state_machine.py, projections.py, snapshots.py
│   │       ├── participants/# routes.py, schemas.py, service.py
│   │       ├── interactions/# routes.py, schemas.py, service.py (idempotent vote submission)
│   │       ├── emoji_battle/# coordinator.py, lifecycle.py, scheduler.py, schemas.py, service.py
│   │       └── realtime/    # routes.py (WS endpoints), hub.py (registry, presence, sender mailboxes, own_submission merge)
│   └── tests/               # conftest.py, helpers.py, e2e_server.py, test_app.py, test_auth.py, test_experiences.py,
│                            #   test_blocks.py, test_db.py, test_migrations.py, test_state_machine.py, test_sessions.py,
│                            #   test_projections.py, test_participants.py, test_realtime.py, test_responses.py,
│                            #   test_emoji_battle_cache.py, test_emoji_battle_lifecycle.py, test_emoji_battle_load.py,
│                            #   test_emoji_battle_projections.py, test_emoji_battle_totals.py, test_join_rate_limit.py,
│                            #   test_restart.py, test_scale.py
└── frontend/
    ├── package.json         # React, React Query, React Router, @dnd-kit, qrcode.react, nanoid, Tailwind, Vitest, Playwright, etc.
    ├── vite.config.ts       # host: true, /api + /ws proxy (changeOrigin: false), Vitest config
    ├── playwright.config.ts # Chromium project + isolated single-process backend webServer
    ├── e2e/editor.spec.ts   # pointer drag, reload, publish, draft vs snapshot preview
    ├── e2e/session.spec.ts  # launch, QR/Present, join/rejoin, lobby count, sound, voting/retry/replay, reveal, recent sessions, end
    ├── e2e/battle.spec.ts   # emoji battle publish, side lock, mid-round refresh, taps, auto-finalisation, winner agreement
    ├── tailwind.config.ts
    ├── src/
    │   ├── main.tsx, App.tsx, router.tsx
    │   ├── components/      # Brand.tsx, AuthLayout.tsx, RequireAuth.tsx, BlockRenderer.tsx, Confetti.tsx,
    │   │                    #   ParticipantBattle.tsx, PresentBattle.tsx, PollBars.tsx, PollVoteForm.tsx,
    │   │                    #   PublicBlockCard.tsx, SessionStatusBadge.tsx
    │   ├── lib/             # api.ts, auth.ts, blocks.ts, blockUi.ts, experiences.ts, haptics.ts, pollReveal.ts,
    │   │                    #   presentSound.ts, queryClient.ts, sessions.ts, sessionUi.ts, usePollRevealSignal.ts,
    │   │                    #   usePrefersReducedMotion.ts, usePresentSound.ts, ws.ts
    │   ├── pages/           # Landing.tsx, NotFound.tsx, auth/Login.tsx, auth/Signup.tsx, dashboard/Dashboard.tsx,
    │   │                    #   editor/Editor.tsx, editor/BlockConfigForm.tsx, editor/Preview.tsx,
    │   │                    #   participant/Join.tsx, participant/Participant.tsx,
    │   │                    #   session/ControlRoom.tsx, session/Present.tsx
    │   ├── styles/tokens.css
    │   ├── index.css
    │   ├── test/            # setup.ts, mockApi.ts, mockWebSocket.ts, renderApp.tsx
    │   ├── App.test.tsx, auth.test.tsx, dashboard.test.tsx, editor.test.tsx, participant.test.tsx,
    │   │                    #   pollReveal.test.tsx, present.test.tsx, sessionControl.test.tsx, sessionDashboard.test.tsx
    │   └── lib/api.test.ts, lib/emojiBattle.test.ts, lib/haptics.test.ts, lib/pollReveal.test.ts,
    │                        #   lib/presentSound.test.ts, lib/sessionUi.test.ts, lib/ws.test.ts,
    │                        #   components/PollBars.test.tsx
    └── dist/                # build output (gitignored)
```

Current state: M0–M4, the post-M4 `emoji_battle` block, and M5 hardening/polish are implemented; the remaining M5 exit item is manual two-phone LAN QA (PLAN.md §14). See [`PLAN.md`](./PLAN.md) (Revision 3.6) and [`docs/DEMO.md`](./docs/DEMO.md).
