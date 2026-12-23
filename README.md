# Interactive Experience Platform (working title)

A live-session platform: hosts build reusable experiences from **welcome**, **content**, and **poll** blocks, participants join with a short code on their phones, and everyone follows along as results are revealed.

> **Status: M2 complete — block editor + publishing.** The product name is still a placeholder (“Experience Platform” in the UI). This repository contains the M0 foundations, M1 host auth + experiences dashboard, and M2 block editing, reordering, publishing snapshots, and preview. Sessions, realtime, voting, and results start in M3 (see [`PLAN.md`](./PLAN.md), Revision 3.2).

---

## What M2 adds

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
- **Tooling:** pytest, Ruff, mypy, ESLint, Prettier, TypeScript, Vitest, Testing Library + user-event, and Playwright for the editor E2E test.

**Not built yet:** M3 sessions (`sessions`: lobby/live/paused/join codes/QR/control room), WebSockets, voting, and results. `DELETE /api/v1/experiences/{id}` still calls `assert_no_active_sessions`, which remains a no-op until the `sessions` table exists in M3. The join code shown on the landing page is still a static visual preview.

---

## Requirements

- Windows 10/11 with PowerShell (commands below use PowerShell)
- Python 3.11 (verified with 3.11.9)
- Node.js 22.12+ or 24.x and npm (Vitest 5 requires `^22.12.0 || ^24.0.0 || >=26.0.0`; verified with Node 24.19.0 / npm 11.17.0)
- No Docker, Postgres, or Redis needed for this slice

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

The default `DATABASE_URL` is `sqlite+aiosqlite:///./data/app.db`. Relative SQLite paths resolve against the working directory, so running backend commands from `backend/` creates **`backend/data/app.db`**. Run Alembic and uvicorn from `backend/` unless you use an absolute path in `.env`. An existing M1 database needs `alembic upgrade head` to apply `0003_m2_editor_publish`.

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

**Terminal 2 — Vite dev server** (from `frontend/`):

```powershell
npm run dev
```

Open <http://localhost:5173>. Vite proxies `/api` to `http://127.0.0.1:8000` and `/ws` to `ws://127.0.0.1:8000` (with `changeOrigin: false`, so the browser's `Origin` header reaches the backend unchanged for the future WebSocket allowlist).

Quick checks:

```powershell
Invoke-RestMethod http://localhost:8000/health          # -> status ok
Invoke-RestMethod http://localhost:8000/api/v1/csrf     # -> csrf_token + iep_csrf cookie
```

Then open <http://localhost:5173/signup> to create a host account.

### Single-process preview of the built frontend

```powershell
cd frontend
npm run build
cd ..\backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

With `frontend/dist/index.html` present, the backend serves the SPA at `/` and client-side routes such as `/signup`, `/login`, `/dashboard`, `/experiences/:id/editor`, and `/experiences/:id/preview` (with client-side route fallback) plus `/assets/*`; unknown `/api/*` and `/ws/*` paths return the JSON error envelope instead.

---

## Configuration

Set in root `.env` (see `.env.example`):

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `sqlite+aiosqlite:///./data/app.db` | Async SQLAlchemy URL. Alembic converts `sqlite+aiosqlite` to synchronous `sqlite` for migrations. |
| `PUBLIC_APP_URL` | `http://localhost:5173` | Public origin used for join links and QR codes (later milestones). Trailing slash is stripped. |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated explicit allowlist for WebSocket `Origin` checks. No wildcards; each entry must start with `http://` or `https://`. |
| `COOKIE_SECURE` | `false` | Keep `false` for plain-HTTP LAN dev; set `true` only behind HTTPS. Applies to the `iep_csrf` and `iep_session` cookies. |

---

## API reference (M1 + M2)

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
| `DELETE /api/v1/experiences/{id}` | `200 {"id": "...", "deleted": true}` | Soft delete (`deleted_at` set); hidden from list/get/patch/delete/duplicate and all block routes afterwards. `409 active_session_exists` will be raised from M3 onward. |
| `POST /api/v1/experiences/{id}/duplicate` | `201` draft | Copies title as `Copy of <title>` (truncated to 120 chars), description, and all draft blocks into a new unpublished row with `draft_version: 1`, fresh block IDs, preserved block order/configs, `published_revision: 0`, `published_snapshot: null`; source is untouched. |

### Blocks and publishing

All routes require a host session. Block routes and publish are owner-scoped through the parent experience; a block belonging to another host's experience, a missing block, and a block of a soft-deleted experience all return `404 not_found` (`"Block not found."`). Every mutation below requires `If-Match: <draft_version>` and returns the full draft shape.

| Method & path | Success | Notes |
|---|---|---|
| `POST /api/v1/experiences/{id}/blocks` | `201` full draft | Body `{type, config}`. `type` is `welcome`, `content`, or `poll`. Config is validated and normalized, then appended as the last block. |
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

### Error codes

| HTTP | `code` | When |
|---|---|---|
| 400 | `invalid_if_match` | `PATCH /experiences/{id}` or any M2 block/publish mutation without a numeric `If-Match` header. |
| 401 | `unauthenticated`, `invalid_credentials` | Missing/expired session; failed login. |
| 403 | `csrf_failed` | Unsafe `/api` request with missing or mismatched CSRF cookie/header. |
| 404 | `not_found` | Unknown route, unknown id, another owner's experience/block, missing block, or soft-deleted experience. |
| 405 | `method_not_allowed` | Known path, unsupported method (preserves `Allow`). |
| 409 | `email_taken`, `stale_draft`, `active_session_exists` (reserved for M3) | Domain conflicts; `stale_draft` includes `details.current`. |
| 422 | `validation_error` | Body/query/path validation, malformed JSON, invalid block config, empty publish, or invalid reorder permutation; `details.errors` is a list of `{loc, msg, type}`. |
| 503 | `busy`, `unhealthy` | SQLite write contention after 3 attempts (`Retry-After: 1`, `details.retryable: true`); failed health DB check. |

---

## Milestone hooks

`backend/app/modules/experiences/hooks.py` holds operations whose dependencies arrive in later milestones. Both run inside the caller's `write_tx` transaction and receive its connection:

- `copy_draft_blocks(conn, source_experience_id, target_experience_id)` — **implemented in M2**. Called by duplicate after inserting the copy row; copies every source draft block with a fresh UUID, positions `0..n-1`, and the same type/config.
- `assert_no_active_sessions(conn, experience_id)` — called by delete after ownership is checked and before setting `deleted_at`. **Still a no-op in M2**; M3 replaces the body with the `sessions` query and raises `AppError(409, "active_session_exists", ...)` while a `lobby`, `live`, or `paused` session references the experience.

The hooks receive the active transaction connection, so the delete implementation needs no route changes in M3. Backend tests prove the delete guard runs inside the write transaction, that a raised guard rolls the delete back, that ownership is checked before the guard, and that duplication copies blocks into the same transaction.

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

4. On the phone (same Wi-Fi), open `http://192.168.1.20:5173`.

`crypto.randomUUID` is unavailable on insecure (plain-HTTP LAN) origins; later milestones use `nanoid` or a `crypto.getRandomValues`-based UUID for client IDs. (IDs are still generated on the backend through M2.)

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
- Cookie attributes: `iep_csrf` is `HttpOnly=false` (readable by JS), `SameSite=Lax`, `Path=/`, `Secure` follows `COOKIE_SECURE`. `iep_session` is `HttpOnly=true` with the same `SameSite`, `Path`, and `Secure` rules, and `Max-Age=2592000` (30 days).

---

## Tests, lint, and formatting

### Backend (from `backend/`, venv active)

```powershell
pytest                                   # 55 M1+M2 tests
ruff check .
ruff format --check .
mypy
alembic current                          # should show 0003_m2_editor_publish (head)
```

Highlights of the test suite:

- `tests/test_app.py` — `/health`, settings parsing/validation, CSRF cookie/header behaviour and rejection, SPA fallback with/without a build, 405 + validation error envelopes, and a static guard that only `db.py` creates engines/connections (every other module uses `read_tx`/`write_tx`).
- `tests/test_db.py` — PRAGMAs on every connection; `write_tx` executes one `BEGIN IMMEDIATE` per transaction and no implicit `BEGIN` (checked against actual executed statements); `read_tx` executes one `BEGIN DEFERRED`; rollback on error; concurrent writes with and without the per-session lock; a held-open write waits up to `busy_timeout`, retries with 25–100 ms jittered backoff, and fails as `BusyError` after 3 attempts; non-busy `OperationalError` and `IntegrityError` are not retried; inside one `read_tx`, two reads stay equal while another connection commits a write between them, and a later `read_tx` sees that write.
- `tests/test_migrations.py` — Alembic `upgrade head` creates `users`, `user_sessions`, `experiences`, and `experience_blocks` with the M1/M2 indexes and constraints (including `UNIQUE (experience_id, position)` and the partial M1 index); `downgrade base` removes them; upgrading a database seeded at M1 (`0002_m1_auth_experiences`) with existing user, session, active experience, and soft-deleted experience rows to `0003` preserves every M1 row intact and accepts new blocks referencing the existing experience.
- `tests/test_auth.py` — Argon2id hash prefix and no plaintext, SHA-256 token hash stored instead of the raw cookie, cookie flags (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age`, `Secure` per setting), 30-day expiry, case-insensitive duplicate email, validation envelopes, login wrong/unknown credentials, expired/bogus session rejection, logout deleting only the current session, and CSRF on auth mutations.
- `tests/test_experiences.py` — auth requirement on all routes, owner scoping and `updated_at` ordering, `If-Match` parsing and version bumps, `409 stale_draft` with `details.current`, cross-tenant/deleted → 404, soft delete hiding, duplicate copying the draft row and blocks (new IDs, order/configs, source untouched, copy edits isolated, unpublished copy) into a version 1 row while calling the block-copy hook, delete calling the active-session hook (including rollback when it rejects), and 405/422/503 envelopes.
- `tests/test_blocks.py` — auth on all block/publish routes; server-side validation, normalization, and boundaries for every block type; update validating against stored type; middle-block deletion compacting positions and DB unique-constraint backstop; reorder atomicity and complete-permutation rules; stale edits returning the current draft for every block mutation; owner scoping on `/blocks/{block_id}` including deleted experiences and another host's block; two concurrent block edits with the same `If-Match` from separate sessions serializing through `write_tx` so exactly one gets `200` and the other gets `409 stale_draft` with the winner's draft in `details.current`; publish rejecting empty drafts and corrupt stored configs; snapshot immutability after later edits; republishing as revision 2; and CSRF on every M2 mutation.

Each API test runs against a fresh temporary SQLite database migrated to head and the real FastAPI app via `httpx.AsyncClient(ASGITransport)`; direct DB assertions use `read_tx`/`write_tx`.

### Frontend (from `frontend/`)

```powershell
npm test              # 23 Vitest tests (jsdom)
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

`npm run test:e2e` runs `playwright.config.ts`, whose `webServer` starts `backend/tests/e2e_server.py` from `backend/` using `backend/.venv/Scripts/python.exe` (override with `E2E_PYTHON`). That launcher deletes and recreates `backend/data/playwright_e2e.db`, runs `alembic upgrade head`, and serves the FastAPI API + built SPA on `http://127.0.0.1:8011` (override with `E2E_HOST` / `E2E_PORT`). The single Chromium test signs up, creates an experience, adds all three block types, **pointer-drags** the Poll grip onto Welcome with real mouse events, verifies the `PUT /blocks/order` request and persisted order after `page.reload()`, publishes revision 1, edits Welcome after publish, then checks Preview shows the updated draft in one order while the Published snapshot still shows the original blocks/title in the dragged order.

Frontend test highlights: landing + 404 (`App.test.tsx`); CSRF caching/header/rotation retry and error-envelope parsing (`lib/api.test.ts`); protected-route redirect and return, login failure, signup, duplicate email, guest-only redirect, session-check retry (`auth.test.tsx`); dashboard create/rename with `If-Match`, `stale_draft` refresh, duplicate/delete with inline confirm, `active_session_exists` error, list retry, and logout cache clearing (`dashboard.test.tsx`); editor add/edit/delete/reorder via keyboard and Move buttons, client-side poll validation, stale-draft refresh and retry, publish revision indicators, draft vs frozen published snapshot preview, and dashboard Edit navigation (`editor.test.tsx`), backed by an in-memory fake API (`test/mockApi.ts`) that mirrors the M1/M2 endpoints, CSRF, `If-Match`, ownership/error envelope, and duplicate block copying; and the real-browser pointer-drag/reload/publish/preview flow (`e2e/editor.spec.ts`).

#### Known dependency audit findings

`npm audit` reports 2 vulnerable package records (1 moderate, 1 high) coming from 4 advisories against `react-router@6.30.6`, reached through the direct production dependency `react-router-dom@6.30.6` (which is in the shipped SPA bundle via `dist/assets/index-*.js`). `react-router-dom` is reported separately only because it depends on the vulnerable `react-router`. The advisories are open redirects via backslash in `<Link>` / `useNavigate` and via tab characters in `redirect()`, arbitrary constructor injection via `deserializeErrors()` in SSR hydration, and a high-severity ReDoS in `matchPath` / `matchRoutes` trailing-slash handling. The only offered fix is `npm audit fix --force` upgrading to `react-router-dom@7.18.8` (semver-major); it was intentionally not force-upgraded during M2 hardening. `@playwright/test` is a devDependency and does not ship in the production bundle.

---

## Implementation notes

- **Transactions (`write_tx` / `read_tx`):** `create_db_engine()` puts the sqlite3/aiosqlite driver in manual-transaction mode (`isolation_level = None`) and applies PRAGMAs in the `connect` event. A public SQLAlchemy `begin` event runs `BEGIN <mode>` with `mode = conn.get_execution_options().get("sqlite_begin", "DEFERRED")`. `read_tx(engine, work)` wraps `engine.begin()` and therefore runs `BEGIN DEFERRED`, giving a consistent SQLite snapshot for the lifetime of the block; use it for all snapshot reads. `write_tx(engine, work, session_id=...)` wraps `engine.execution_options(sqlite_begin="IMMEDIATE").begin()` and therefore runs exactly one `BEGIN IMMEDIATE` per attempt. No private SQLAlchemy APIs are used. `work(conn)` must use only `conn` and must not issue transaction control. SQLAlchemy's echo log still prints its own `BEGIN (implicit)` lifecycle label for explicit `begin()` blocks; the actual statements sent to SQLite are the single `BEGIN DEFERRED` / `BEGIN IMMEDIATE` captured in `tests/test_db.py`. Dependencies are pinned to `sqlalchemy[asyncio]>=2.1,<2.2` (verified with 2.1.10).
- **Request transactions:** every auth and experience/block service call resolves the session and executes its reads/writes inside one `read_tx` or `write_tx`. Password hashing and verification run outside the write transaction so the SQLite write lock is held only for short statements. Every draft mutation uses `BEGIN IMMEDIATE`, checks `If-Match`, and performs a conditional `UPDATE ... WHERE id = ? AND owner_id = ? AND draft_version = ? AND deleted_at IS NULL` before re-reading the full draft.
- **Two-phase positions:** `_stage_positions` shifts all blocks of an experience by `max_position + block_count + 1` in one `UPDATE`, then `_assign_positions` writes final positions `0..n-1` one by one. This keeps the `UNIQUE (experience_id, position)` constraint valid at every statement boundary for both reorder and middle-block deletion.
- **Busy policy:** `BUSY_TIMEOUT_MS = 5000`, `MAX_WRITE_ATTEMPTS = 3`, backoff uniform in `[0.025, 0.100]` seconds. `BusyError` is handled globally as HTTP 503 `{"error": {"code": "busy", "message": ..., "details": {"retryable": true}, "retryable": true}}` with `Retry-After: 1`.
- **Timestamps & IDs:** IDs are UUID4 strings generated server-side. Timestamps are fixed-width UTC ISO-8601 strings (`YYYY-MM-DDTHH:MM:SS.ffffffZ`) so SQLite compares and sorts them lexicographically; expiry checks compare `expires_at > now` as strings.
- **Session tokens:** raw tokens never touch the database — only `sha256(token)` hex is stored. Logout looks up the hash of the presented cookie and deletes that row; cookies are re-issued on signup/login. Passwords are rehashed on login if Argon2 parameters are later raised.
- **Snapshots:** `experiences.published_snapshot` stores JSON copied from the validated draft at publish time, not a pointer to live block rows. Editing or deleting blocks later therefore leaves the published snapshot untouched by construction.
- **SQLite location / git hygiene:** `.gitignore` excludes `.venv/`, `__pycache__/`, `data/`, `*.db`, `node_modules/`, `frontend/dist/`, `.env`, and caches.
- **Alembic:** `alembic.ini` leaves `sqlalchemy.url` blank; `backend/alembic/env.py` reads `Settings` so CLI commands and tests share configuration, and uses `app/schema.py` metadata as `target_metadata`. Generate future migrations from `backend/` with `alembic revision --autogenerate -m "message"`.
- **Product name:** placeholder only; PLAN.md §18 lists it as open for confirmation.

---

## Repository layout

```
interactive-experience-platform/
├── PLAN.md                  # Revision 3.2 source of truth
├── README.md
├── .env.example             # Copy to .env; never commit .env
├── .gitignore
├── backend/
│   ├── pyproject.toml       # deps (incl. argon2-cffi, email-validator), pytest/ruff/mypy config
│   ├── alembic.ini
│   ├── alembic/             # env.py, script.py.mako, versions/0001_baseline.py, 0002_m1_auth_experiences.py, 0003_m2_editor_publish.py
│   ├── app/
│   │   ├── main.py          # app factory, error handlers, /health, /api/v1/csrf, routers, SPA fallback
│   │   ├── config.py        # pydantic-settings
│   │   ├── db.py            # engine, PRAGMAs, begin event, read_tx, write_tx, BusyError
│   │   ├── schema.py        # SQLAlchemy Core tables: users, user_sessions, experiences, experience_blocks
│   │   ├── core/            # csrf.py, errors.py, security.py (Argon2id + tokens), time.py
│   │   └── modules/
│   │       ├── auth/        # routes.py, schemas.py, service.py
│   │       └── experiences/ # routes.py, schemas.py, service.py, blocks.py, hooks.py
│   └── tests/               # conftest.py, helpers.py, test_app.py, test_auth.py, test_experiences.py, test_blocks.py, test_db.py, test_migrations.py, e2e_server.py
└── frontend/
    ├── package.json         # React, React Query, React Router, @dnd-kit, Tailwind, Vitest, Playwright, etc.
    ├── vite.config.ts       # host: true, /api + /ws proxy, Vitest config
    ├── playwright.config.ts # Chromium project + isolated backend webServer
    ├── e2e/editor.spec.ts   # pointer drag, reload, publish, draft vs snapshot preview
    ├── tailwind.config.ts
    ├── src/
    │   ├── main.tsx, App.tsx, router.tsx
    │   ├── components/      # Brand.tsx, AuthLayout.tsx, RequireAuth.tsx, BlockRenderer.tsx
    │   ├── lib/             # api.ts, auth.ts, experiences.ts, blocks.ts, queryClient.ts
    │   ├── pages/           # Landing.tsx, NotFound.tsx, auth/Login.tsx, auth/Signup.tsx, dashboard/Dashboard.tsx,
    │   │                    #   editor/Editor.tsx, editor/BlockConfigForm.tsx, editor/Preview.tsx
    │   ├── styles/tokens.css
    │   ├── index.css
    │   ├── test/            # setup.ts, mockApi.ts, renderApp.tsx
    │   ├── App.test.tsx, auth.test.tsx, dashboard.test.tsx, editor.test.tsx
    │   └── lib/api.test.ts
    └── dist/                # build output (gitignored)
```

Next milestone: **M3 — live sessions + realtime** (`sessions`: lobby/live/paused, join codes/QR, control room, WebSockets, voting, results). Not started in M2.
