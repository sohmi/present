# M4 Notes

## Scope
- Backend vote submission + migration/restart durability tests only. No
  frontend, no M5.

## Files that matter
- `backend/app/schema.py`, `alembic/versions/0005_m4_responses.py` — `responses`
  table and migration (commits `1a077b0`, `f5ea939`).
- `backend/app/modules/interactions/{schemas,service,routes}.py` — submission
  schema, exact-order service, `POST /api/v1/participant/responses` route.
- `backend/app/modules/sessions/snapshots.py` — shared snapshot loading
  (tallies, own submission) inside the mutation transaction.
- `backend/app/modules/sessions/{service,routes}.py` — tallies and
  per-participant `own_submissions` on control/broadcast.
- `backend/app/modules/participants/{service,routes}.py` — join/get_me expose
  own submission; public cookie resolver.
- `backend/app/modules/realtime/routes.py` — participant WS initial snapshot
  carries own submission.
- `backend/app/main.py` — includes interactions router.
- `backend/tests/test_responses.py` — submission order, replay, reopen, tallies,
  WS isolation, 50 simultaneous votes.
- `backend/tests/test_migrations.py` — M3→M4 upgrade keeps seeded session data;
  new response FK works; downgrade drops only responses.
- `backend/tests/test_restart.py` — real subprocess uvicorn restart on the same
  SQLite file; votes/tally/own_submission/replay/duplicate/WS reconnect survive.
- `backend/tests/test_db.py` — session-lock blocking proof (`aa60908`).

## Decisions
- Order in `write_tx(..., session_id=...)`: key lookup (same hash → 200 replay;
  diff hash → 409 `idempotency_key_reused`), existing `(participant_id,
  block_id)` → 409 `already_submitted` + `existing_answer`, then session live /
  block current+poll / state / answer (`422 invalid_answer`).
- `request_hash` = SHA-256 canonical JSON `{block_id, answer}`.
- Body `{id, block_id, answer, created_at, replayed}`; 201 new, 200 replay.
- Shared public state has `own_submission: null`; hub merges `own_submissions`
  per connection so votes never leak across participants.
- `IntegrityError` on unique constraints reruns steps 2-3 in a fresh read tx.
- Single-choice poll, one vote per participant, no vote mode.

## Checklist
- [x] responses schema/migration; session-lock blocking proof
- [x] submission service/route + tally/own-submission wiring
- [x] backend API/realtime/scale tests (`test_responses.py`)
- [x] M3→M4 upgrade data-intact test (`test_migrations.py`)
- [x] real server restart durability test (`test_restart.py`)
- [x] checks: ruff format --check (63 files), ruff check, mypy app (39 files),
      pytest 115 passed, 1 warning (71.81s)

## Status
- Backend M4 submission + durability tests complete, committed separately.
  Stopped before frontend/UI, README, and M5.
