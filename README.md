# Interactive Experience Platform (working title)

A live-session platform: hosts build reusable experiences from **welcome**, **content**, and **poll** blocks, participants join with a short code on their phones, and everyone follows along as results are revealed.

> **Status: M1 complete — host auth + experiences dashboard.** The product name is still a placeholder (“Experience Platform” in the UI). This repository contains the M0 foundations plus M1: host signup/login/logout, cookie-backed sessions, and owner-scoped experience list/create/rename/duplicate/soft-delete. The block editor, publishing, sessions, realtime, and voting start in M2+ (see [`PLAN.md`](./PLAN.md), Revision 3.2).

---

## What M1 includes

- **Host auth:** `POST /api/v1/auth/signup`, `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, and `GET /api/v1/auth/me`. Passwords are hashed with **Argon2id** (`argon2-cffi` defaults: m=65536 KiB, t=3, p=4). Sessions are opaque 256-bit random tokens in an `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure`-per-`COOKIE_SECURE` cookie named `iep_session` (30-day lifetime). Only the SHA-256 hex digest of the token is stored in `user_sessions.token_hash`. Emails are trimmed and lower-cased; duplicates return `409 email_taken`; bad credentials return the same `401 invalid_credentials` message for unknown email and wrong password.
- **Experiences:** owner-scoped `GET /api/v1/experiences`, `POST /api/v1/experiences`, `GET /api/v1/experiences/{id}`, `PATCH /api/v1/experiences/{id}` (optimistic concurrency with `If-Match: <draft_version>`), `DELETE /api/v1/experiences/{id}` (soft delete), and `POST /api/v1/experiences/{id}/duplicate` (copies the draft into a new unpublished row, `draft_version: 1`, title `Copy of <title>` truncated to 120 chars). Cross-tenant and soft-deleted experiences return `404 not_found`. Draft responses include `blocks: []` in M1.
- **Database:** Alembic migration `0002_m1_auth_experiences` creates only the three M1 tables — `users`, `user_sessions`, `experiences` — with unique indexes on `users.email` and `user_sessions.token_hash`, an index on `user_sessions.user_id`, and a partial index `ix_experiences_owner_active (owner_id, updated_at) WHERE deleted_at IS NULL`. All app DB access goes through `read_tx()` / `write_tx()`.
- **Error envelope:** `{"error": {"code", "message", "details"}}` for 400, 401, 403, 404, 405, 409, 422, 429, and 503 — including method-not-allowed (`405 method_not_allowed`), Pydantic/JSON validation (`422 validation_error` with `details.errors`), and `BusyError` (`503 busy`, `retryable: true`, `Retry-After: 1`).
- **Frontend:** React Query provider, `lib/api.ts` (CSRF token fetch/cache, `X-CSRF-Token` on unsafe requests, one automatic retry on `csrf_failed`, envelope parsing into `ApiError`), `/signup`, `/login`, and protected `/dashboard` pages. Guests visiting `/dashboard` are redirected to `/login` and returned after logging in; logged-in hosts visiting `/login` or `/signup` are redirected to `/dashboard`. The dashboard supports create, inline rename (with stale-draft reload), duplicate, inline-confirm delete, and logout.
- **Tooling:** pytest, Ruff, mypy, ESLint, Prettier, TypeScript, Vitest, Testing Library + user-event.

**Not built yet:** M2 block editing (`experience_blocks`) and publishing, M3 sessions (`sessions`: lobby/live/paused/join codes/QR/control room), WebSockets, voting, and results. Two M1 endpoints are wired to milestone hooks that are intentionally no-ops until their tables exist (see [Milestone hooks](#milestone-hooks)):

- `POST /api/v1/experiences/{id}/duplicate` copies the experience row only — there are no blocks to copy until M2.
- `DELETE /api/v1/experiences/{id}` does not yet reject `409 active_session_exists` — there is no `sessions` table until M3.

The join code shown on the landing page is still a static visual preview.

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

The default `DATABASE_URL` is `sqlite+aiosqlite:///./data/app.db`. Relative SQLite paths resolve against the working directory, so running backend commands from `backend/` creates **`backend/data/app.db`**. Run Alembic and uvicorn from `backend/` unless you use an absolute path in `.env`.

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

With `frontend/dist/index.html` present, the backend serves the SPA at `/` and `/signup`, `/login`, `/dashboard` (with client-side route fallback) and `/assets/*`; unknown `/api/*` and `/ws/*` paths return the JSON error envelope instead.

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

## API reference (M1)

All errors use the envelope `{"error": {"code": "...", "message": "...", "details": {...}}}`. All unsafe requests (`POST`, `PATCH`, `DELETE`) require the CSRF cookie/header pair described under [CSRF contract](#csrf-contract).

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
| `GET /api/v1/experiences` | `200 {"experiences": [summary, ...]}` | Non-deleted owned experiences, newest `updated_at` first. Summary omits `blocks`. |
| `POST /api/v1/experiences` | `201` draft | Body `{title, description?}`. Title trimmed, 1–120 chars; description trimmed, 0–2000 chars (default `""`). `draft_version: 1`, `published_revision: 0`, `published_at: null`, `blocks: []`. |
| `GET /api/v1/experiences/{id}` | `200` draft | Includes `blocks` (`[]` in M1). |
| `PATCH /api/v1/experiences/{id}` | `200` full draft | Body `{title?, description?}` (at least one, non-null). Requires `If-Match: <draft_version>` (plain integer, optionally quoted). Missing/malformed → `400 invalid_if_match`. Version mismatch → `409 stale_draft` with `details.current` set to the current full draft. Success bumps `draft_version` and `updated_at`. |
| `DELETE /api/v1/experiences/{id}` | `200 {"id": "...", "deleted": true}` | Soft delete (`deleted_at` set); hidden from list/get/patch/delete/duplicate afterwards. `409 active_session_exists` will be raised from M3 onward. |
| `POST /api/v1/experiences/{id}/duplicate` | `201` draft | Copies title as `Copy of <title>` (truncated to 120 chars) and description into a new unpublished row with `draft_version: 1`; source is untouched. Draft blocks are not copied yet (M2 hook). |

Draft shape:

```json
{
  "id": "uuid",
  "title": "Team Warmup",
  "description": "",
  "draft_version": 1,
  "published_revision": 0,
  "published_at": null,
  "created_at": "2026-01-01T00:00:00.000000Z",
  "updated_at": "2026-01-01T00:00:00.000000Z",
  "blocks": []
}
```

### Error codes

| HTTP | `code` | When |
|---|---|---|
| 400 | `invalid_if_match` | `PATCH /experiences/{id}` without a numeric `If-Match` header. |
| 401 | `unauthenticated`, `invalid_credentials` | Missing/expired session; failed login. |
| 403 | `csrf_failed` | Unsafe `/api` request with missing or mismatched CSRF cookie/header. |
| 404 | `not_found` | Unknown route, unknown id, another owner's experience, or soft-deleted experience. |
| 405 | `method_not_allowed` | Known path, unsupported method (preserves `Allow`). |
| 409 | `email_taken`, `stale_draft`, `active_session_exists` (reserved for M3) | Domain conflicts; `stale_draft` includes `details.current`. |
| 422 | `validation_error` | Body/query/path validation and malformed JSON; `details.errors` is a list of `{loc, msg, type}`. |
| 503 | `busy`, `unhealthy` | SQLite write contention after 3 attempts (`Retry-After: 1`, `details.retryable: true`); failed health DB check. |

---

## Milestone hooks

M1 owns only `users`, `user_sessions`, and `experiences`. Two M1 operations depend on tables that arrive later, so they call hooks in `backend/app/modules/experiences/hooks.py` inside the caller's `write_tx` transaction:

- `copy_draft_blocks(conn, source_experience_id, target_experience_id)` — called by duplicate after inserting the copy row. **No-op in M1**; M2 replaces the body with the block-copy query for `experience_blocks`.
- `assert_no_active_sessions(conn, experience_id)` — called by delete after ownership is checked and before setting `deleted_at`. **No-op in M1**; M3 replaces the body with the `sessions` query and raises `AppError(409, "active_session_exists", ...)` while a `lobby`, `live`, or `paused` session references the experience.

No premature `experience_blocks` or `sessions` tables are created in migration `0002`; the hooks receive the active transaction connection, so later milestones need no route changes. M1 tests monkeypatch both hooks to prove they run inside the write transaction, that a raised delete guard rolls the delete back, and that ownership is checked before the guard.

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

`crypto.randomUUID` is unavailable on insecure (plain-HTTP LAN) origins; later milestones use `nanoid` or a `crypto.getRandomValues`-based UUID for client IDs. (M1 only generates IDs on the backend.)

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
pytest                                   # 43 M1 tests
ruff check .
ruff format --check .
mypy
alembic current                          # should show 0002_m1_auth_experiences (head)
```

Highlights of the test suite:

- `tests/test_app.py` — `/health`, settings parsing/validation, CSRF cookie/header behaviour and rejection, SPA fallback with/without a build, 405 + validation error envelopes, and a static guard that only `db.py` creates engines/connections (every other module uses `read_tx`/`write_tx`).
- `tests/test_db.py` — PRAGMAs on every connection; `write_tx` executes one `BEGIN IMMEDIATE` per transaction and no implicit `BEGIN` (checked against actual executed statements); `read_tx` executes one `BEGIN DEFERRED`; rollback on error; concurrent writes with and without the per-session lock; a held-open write waits up to `busy_timeout`, retries with 25–100 ms jittered backoff, and fails as `BusyError` after 3 attempts; non-busy `OperationalError` and `IntegrityError` are not retried; inside one `read_tx`, two reads stay equal while another connection commits a write between them, and a later `read_tx` sees that write.
- `tests/test_migrations.py` — Alembic `upgrade head` creates `users`, `user_sessions`, `experiences` and the M1 indexes (including the partial `WHERE deleted_at IS NULL` index); `downgrade base` removes them.
- `tests/test_auth.py` — Argon2id hash prefix and no plaintext, SHA-256 token hash stored instead of the raw cookie, cookie flags (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age`, `Secure` per setting), 30-day expiry, case-insensitive duplicate email, validation envelopes, login wrong/unknown credentials, expired/bogus session rejection, logout deleting only the current session, and CSRF on auth mutations.
- `tests/test_experiences.py` — auth requirement on all routes, owner scoping and `updated_at` ordering, `If-Match` parsing and version bumps, `409 stale_draft` with `details.current`, cross-tenant/deleted → 404, soft delete hiding, duplicate copying only the draft row into an unpublished version 1 while calling the block-copy hook, delete calling the active-session hook (including rollback when it rejects), and 405/422/503 envelopes.

Each API test runs against a fresh temporary SQLite database migrated to head and the real FastAPI app via `httpx.AsyncClient(ASGITransport)`; direct DB assertions use `read_tx`/`write_tx`.

### Frontend (from `frontend/`)

```powershell
npm test              # 18 Vitest tests (jsdom)
npm run lint          # ESLint
npm run format:check  # Prettier
npm run typecheck     # tsc --noEmit
npm run build         # typecheck + production build to dist/
npm run format        # apply Prettier
```

Frontend test highlights: landing + 404 (`App.test.tsx`); CSRF caching/header/rotation retry and error-envelope parsing (`lib/api.test.ts`); protected-route redirect and return, login failure, signup, duplicate email, guest-only redirect, session-check retry (`auth.test.tsx`); dashboard create/rename with `If-Match`, `stale_draft` refresh, duplicate/delete with inline confirm, `active_session_exists` error, list retry, and logout cache clearing (`dashboard.test.tsx`), backed by an in-memory fake API (`test/mockApi.ts`).

---

## Implementation notes

- **Transactions (`write_tx` / `read_tx`):** `create_db_engine()` puts the sqlite3/aiosqlite driver in manual-transaction mode (`isolation_level = None`) and applies PRAGMAs in the `connect` event. A public SQLAlchemy `begin` event runs `BEGIN <mode>` with `mode = conn.get_execution_options().get("sqlite_begin", "DEFERRED")`. `read_tx(engine, work)` wraps `engine.begin()` and therefore runs `BEGIN DEFERRED`, giving a consistent SQLite snapshot for the lifetime of the block; use it for all snapshot reads. `write_tx(engine, work, session_id=...)` wraps `engine.execution_options(sqlite_begin="IMMEDIATE").begin()` and therefore runs exactly one `BEGIN IMMEDIATE` per attempt. No private SQLAlchemy APIs are used. `work(conn)` must use only `conn` and must not issue transaction control. SQLAlchemy's echo log still prints its own `BEGIN (implicit)` lifecycle label for explicit `begin()` blocks; the actual statements sent to SQLite are the single `BEGIN DEFERRED` / `BEGIN IMMEDIATE` captured in `tests/test_db.py`. Dependencies are pinned to `sqlalchemy[asyncio]>=2.1,<2.2` (verified with 2.1.10).
- **Request transactions:** every auth and experience service call resolves the session and executes its reads/writes inside one `read_tx` or `write_tx`. Password hashing and verification run outside the write transaction so the SQLite write lock is held only for short statements. Renames use `BEGIN IMMEDIATE` and a conditional `UPDATE ... WHERE id = ? AND owner_id = ? AND draft_version = ? AND deleted_at IS NULL` before re-reading the full draft.
- **Busy policy:** `BUSY_TIMEOUT_MS = 5000`, `MAX_WRITE_ATTEMPTS = 3`, backoff uniform in `[0.025, 0.100]` seconds. `BusyError` is handled globally as HTTP 503 `{"error": {"code": "busy", "message": ..., "details": {"retryable": true}, "retryable": true}}` with `Retry-After: 1`.
- **Timestamps & IDs:** IDs are UUID4 strings generated server-side. Timestamps are fixed-width UTC ISO-8601 strings (`YYYY-MM-DDTHH:MM:SS.ffffffZ`) so SQLite compares and sorts them lexicographically; expiry checks compare `expires_at > now` as strings.
- **Session tokens:** raw tokens never touch the database — only `sha256(token)` hex is stored. Logout looks up the hash of the presented cookie and deletes that row; cookies are re-issued on signup/login. Passwords are rehashed on login if Argon2 parameters are later raised.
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
│   ├── alembic/             # env.py, script.py.mako, versions/0001_baseline.py, 0002_m1_auth_experiences.py
│   ├── app/
│   │   ├── main.py          # app factory, error handlers, /health, /api/v1/csrf, routers, SPA fallback
│   │   ├── config.py        # pydantic-settings
│   │   ├── db.py            # engine, PRAGMAs, begin event, read_tx, write_tx, BusyError
│   │   ├── schema.py        # SQLAlchemy Core tables: users, user_sessions, experiences
│   │   ├── core/            # csrf.py, errors.py, security.py (Argon2id + tokens), time.py
│   │   └── modules/
│   │       ├── auth/        # routes.py, schemas.py, service.py
│   │       └── experiences/ # routes.py, schemas.py, service.py, hooks.py
│   └── tests/               # conftest.py, helpers.py, test_app.py, test_auth.py, test_experiences.py, test_db.py, test_migrations.py
└── frontend/
    ├── package.json
    ├── vite.config.ts       # host: true, /api + /ws proxy, Vitest config
    ├── tailwind.config.ts
    ├── src/
    │   ├── main.tsx, App.tsx, router.tsx
    │   ├── components/      # Brand.tsx, AuthLayout.tsx, RequireAuth.tsx (RequireAuth + GuestOnly)
    │   ├── lib/             # api.ts, auth.ts, experiences.ts, queryClient.ts
    │   ├── pages/           # Landing.tsx, NotFound.tsx, auth/Login.tsx, auth/Signup.tsx, dashboard/Dashboard.tsx
    │   ├── styles/tokens.css
    │   ├── index.css
    │   ├── test/            # setup.ts, mockApi.ts, renderApp.tsx
    │   ├── App.test.tsx, auth.test.tsx, dashboard.test.tsx
    │   └── lib/api.test.ts
    └── dist/                # build output (gitignored)
```

Next milestone: **M2 — block editor + publishing** (`experience_blocks`, filling the `copy_draft_blocks` hook). Not started in M1.
