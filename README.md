# Interactive Experience Platform (working title)

A live-session platform: hosts build reusable experiences from **welcome**, **content**, and **poll** blocks, participants join with a short code on their phones, and everyone follows along as results are revealed.

> **Status: M0 scaffold only.** The product name is still a placeholder (“Experience Platform” in the UI). This repository currently contains the project scaffold and backend foundations; auth, dashboard, editor, sessions, realtime, and voting start in M1+ (see [`PLAN.md`](./PLAN.md), Revision 3.2).

---

## What M0 includes

- **Backend:** FastAPI app factory (`backend/app/main.py`), settings from environment/root `.env` (`backend/app/config.py`), SQLite engine with per-connection PRAGMAs (`backend/app/db.py`), `GET /health`, CSRF middleware and `GET /api/v1/csrf`, and static serving of the built SPA when `frontend/dist` exists.
- **Database:** SQLAlchemy 2.1 async + `aiosqlite`, WAL mode, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=FULL`. The driver runs with `isolation_level = None`, and a public SQLAlchemy `begin` event emits exactly one explicit `BEGIN <mode>` per transaction. `read_tx()` uses `engine.begin()` (`BEGIN DEFERRED`, snapshot reads); `write_tx()` uses `engine.execution_options(sqlite_begin="IMMEDIATE").begin()` (`BEGIN IMMEDIATE`), retries busy errors 3 times total with 25–100 ms jittered backoff, and raises `BusyError` (`code="busy"`, `retryable=True`, `retry_after=1`).
- **Migrations:** Alembic configured to read the same `DATABASE_URL` as the app; baseline revision `0001_baseline` is intentionally empty (domain tables arrive with M1–M4).
- **Frontend:** Vite + React 18 + TypeScript + Tailwind shell with design tokens (cream/coral palette, Plus Jakarta Sans + Inter, block/status colours), React Router landing + 404 pages, dev proxy for `/api` and `/ws`, and Vitest tests.
- **Tooling:** pytest, Ruff, mypy, ESLint, Prettier, TypeScript, Vitest.

**Not built yet:** signup/login, dashboard, editor, publish, session launch, join codes/QR, WebSockets, voting, or real persistence beyond the migration baseline. The join code shown on the landing page is a static visual preview.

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

### Single-process preview of the built frontend

```powershell
cd frontend
npm run build
cd ..\backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

With `frontend/dist/index.html` present, the backend serves the SPA at `/` (with client-side route fallback) and `/assets/*`; unknown `/api/*` and `/ws/*` paths return the JSON error envelope instead.

---

## Configuration

Set in root `.env` (see `.env.example`):

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `sqlite+aiosqlite:///./data/app.db` | Async SQLAlchemy URL. Alembic converts `sqlite+aiosqlite` to synchronous `sqlite` for migrations. |
| `PUBLIC_APP_URL` | `http://localhost:5173` | Public origin used for join links and QR codes (later milestones). Trailing slash is stripped. |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated explicit allowlist for WebSocket `Origin` checks. No wildcards; each entry must start with `http://` or `https://`. |
| `COOKIE_SECURE` | `false` | Keep `false` for plain-HTTP LAN dev; set `true` only behind HTTPS. |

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

`crypto.randomUUID` is unavailable on insecure (plain-HTTP LAN) origins; later milestones use `nanoid` or a `crypto.getRandomValues`-based UUID for client IDs.

---

## CSRF contract (for future frontend API calls)

- All unsafe methods (`POST`, `PUT`, `PATCH`, `DELETE`) under `/api` and `/api/*` require `X-CSRF-Token` to match the readable `iep_csrf` cookie (same-origin requests only). Safe methods (`GET`, `HEAD`, `OPTIONS`) and non-`/api` paths such as `/health` are not checked.
- Fetch a token with `GET /api/v1/csrf` (returns `{"csrf_token": "..."}` and sets the `iep_csrf` cookie; an existing plausible cookie token is reused). Send the cookie and header on unsafe requests:

  ```ts
  const { csrf_token } = await fetch('/api/v1/csrf', { credentials: 'same-origin' }).then((r) =>
    r.json(),
  );
  await fetch('/api/v1/example', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token },
    body: JSON.stringify({}),
  });
  ```

- Failures return HTTP 403 with `{"error": {"code": "csrf_failed", "message": "Missing or invalid CSRF token.", "details": {}}}`.
- Cookie attributes: `HttpOnly=false`, `SameSite=Lax`, `Path=/`, `Secure` follows `COOKIE_SECURE`.

---

## Tests, lint, and formatting

### Backend (from `backend/`, venv active)

```powershell
pytest                                   # 23 M0 tests
ruff check .
ruff format --check .
mypy
alembic current                          # should show 0001_baseline (head)
```

Highlights of the test suite:

- `tests/test_app.py` — `/health`, settings parsing/validation, CSRF cookie/header behaviour and rejection, SPA fallback with/without a build.
- `tests/test_db.py` — PRAGMAs on every connection; `write_tx` executes one `BEGIN IMMEDIATE` per transaction and no implicit `BEGIN` (checked against actual executed statements); `read_tx` executes one `BEGIN DEFERRED`; rollback on error; concurrent writes with and without the per-session lock; a held-open write waits up to `busy_timeout`, retries with 25–100 ms jittered backoff, and fails as `BusyError` after 3 attempts; non-busy `OperationalError` and `IntegrityError` are not retried; inside one `read_tx`, two reads stay equal while another connection commits a write between them, and a later `read_tx` sees that write.
- `tests/test_migrations.py` — Alembic `upgrade head` → `downgrade base` against a temporary SQLite file.

### Frontend (from `frontend/`)

```powershell
npm test              # Vitest (jsdom)
npm run lint          # ESLint
npm run format:check  # Prettier
npm run typecheck     # tsc --noEmit
npm run build         # typecheck + production build to dist/
npm run format        # apply Prettier
```

---

## Implementation notes

- **Transactions (`write_tx` / `read_tx`):** `create_db_engine()` puts the sqlite3/aiosqlite driver in manual-transaction mode (`isolation_level = None`) and applies PRAGMAs in the `connect` event. A public SQLAlchemy `begin` event runs `BEGIN <mode>` with `mode = conn.get_execution_options().get("sqlite_begin", "DEFERRED")`. `read_tx(engine, work)` wraps `engine.begin()` and therefore runs `BEGIN DEFERRED`, giving a consistent SQLite snapshot for the lifetime of the block; use it for all snapshot reads. `write_tx(engine, work, session_id=...)` wraps `engine.execution_options(sqlite_begin="IMMEDIATE").begin()` and therefore runs exactly one `BEGIN IMMEDIATE` per attempt. No private SQLAlchemy APIs are used. `work(conn)` must use only `conn` and must not issue transaction control. SQLAlchemy's echo log still prints its own `BEGIN (implicit)` lifecycle label for explicit `begin()` blocks; the actual statements sent to SQLite are the single `BEGIN DEFERRED` / `BEGIN IMMEDIATE` captured in `tests/test_db.py`. Dependencies are pinned to `sqlalchemy[asyncio]>=2.1,<2.2` (verified with 2.1.10).
- **Busy policy:** `BUSY_TIMEOUT_MS = 5000`, `MAX_WRITE_ATTEMPTS = 3`, backoff uniform in `[0.025, 0.100]` seconds. `BusyError` carries the fields needed to render HTTP 503 `{"code": "busy", "retryable": true}` with `Retry-After: 1`; wiring that exception to HTTP responses happens with the API routes that need it.
- **Per-session locks:** `write_tx(session_id=...)` serializes transactions in-process via per-session `asyncio.Lock`s. This is a single-process slice; multi-instance support (Redis/Postgres/outbox) is explicitly out of scope (PLAN.md §17).
- **SQLite location / git hygiene:** `.gitignore` excludes `.venv/`, `__pycache__/`, `data/`, `*.db`, `node_modules/`, `frontend/dist/`, `.env`, and caches.
- **Alembic:** `alembic.ini` leaves `sqlalchemy.url` blank; `backend/alembic/env.py` reads `Settings` so CLI commands and tests share configuration. Generate future migrations from `backend/` with `alembic revision --autogenerate -m "message"` after attaching models to `target_metadata`.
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
│   ├── pyproject.toml       # deps, pytest/ruff/mypy config
│   ├── alembic.ini
│   ├── alembic/             # env.py, script.py.mako, versions/0001_baseline.py
│   ├── app/
│   │   ├── main.py          # app factory, /health, /api/v1/csrf, SPA fallback
│   │   ├── config.py        # pydantic-settings
│   │   ├── db.py            # engine, PRAGMAs, begin event, read_tx, write_tx, BusyError
│   │   └── core/            # csrf.py, errors.py
│   └── tests/               # test_app.py, test_db.py, test_migrations.py
└── frontend/
    ├── package.json
    ├── vite.config.ts       # host: true, /api + /ws proxy, Vitest config
    ├── tailwind.config.ts
    ├── src/
    │   ├── main.tsx, App.tsx, router.tsx
    │   ├── pages/           # Landing.tsx, NotFound.tsx
    │   ├── styles/tokens.css
    │   ├── index.css
    │   ├── test/setup.ts
    │   └── App.test.tsx
    └── dist/                # build output (gitignored)
```

Next milestone: **M1 — Host auth + dashboard** (not started in M0).
