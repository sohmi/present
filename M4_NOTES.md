# M4 Notes (step 1: backend vote submission only)

## Scope
- Step 1 only: `POST /api/v1/participant/responses` per PLAN §8, one vote per
  participant, idempotent retries, plus backend tests. No frontend, no M5.

## Files that matter
- `backend/app/schema.py` — `responses` table (done in commit `1a077b0`).
- `backend/alembic/versions/0005_m4_responses.py` — migration (done).
- `backend/app/modules/interactions/{schemas,service,routes}.py` — request
  schema, exact-order submission logic, route.
- `backend/app/modules/sessions/snapshots.py` — shared snapshot loading
  (tallies, own submission) used inside the mutation transaction.
- `backend/app/modules/sessions/{service,routes}.py` — pass tallies and
  per-participant `own_submissions` on control/broadcast.
- `backend/app/modules/participants/{service,routes}.py` — join/get_me expose
  own submission; public cookie resolver made public.
- `backend/app/modules/realtime/routes.py` — participant WS initial snapshot
  carries own submission.
- `backend/app/main.py` — include interactions router.
- `backend/tests/test_responses.py` — new API/realtime tests for step 1.
- `backend/tests/test_db.py` — lock-blocking proof (done, commit `aa60908`).

## Decisions
- Error order inside serialized `write_tx(..., session_id=...)`: key lookup
  (same hash → 200 replay; diff hash → 409 `idempotency_key_reused`), then
  existing `(participant_id, block_id)` → 409 `already_submitted` with
  `existing_answer`, then session live / block current+poll / block state /
  answer validation (`422 invalid_answer`).
- `request_hash = SHA-256` of canonical JSON `{block_id, answer}`
  (`sort_keys`, compact separators).
- Response body: `{id, block_id, answer, created_at, replayed}` (no hashes or
  idempotency keys exposed). 201 new, 200 replay.
- Shared public state always carries `own_submission: null`; hub merges each
  identified participant's own submission via `own_submissions` mapping so
  votes never leak across participants.
- `IntegrityError` on unique constraints reruns steps 2–3 in a fresh read tx.
- Poll remains single-choice, one vote per participant; no vote mode.

## Checklist
- [x] responses schema + migration `0005_m4_responses`
- [x] write_tx session-lock blocking proof
- [x] submission service/route + tally/own-submission wiring
- [x] step-1 backend tests in `backend/tests/test_responses.py`: cookie/shape
      401/422, exact order + state codes, replay across close/reopen/reveal/
      end, key reuse, `already_submitted` + `existing_answer`, reopen blocks
      existing voters / accepts new voters, REST + WS tallies and own-submission
      isolation, 50 simultaneous votes counted once with replay retries
- [x] checks: ruff format --check (62 files), ruff check, mypy app (39 files),
      pytest 113 passed, 1 warning (61.37s)

## Status
- Step 1 complete; committed separately. Stopped before frontend/UI, README,
  server-restart test, and M5. Next M4 step not started.
