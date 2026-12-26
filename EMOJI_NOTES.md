# Emoji Battle Notes

## Scope
- Backend step 5 only: participant side/total endpoints, in-memory running totals, 250 ms dirty flush, flush before finalisation, coordinator wired into the app lifespan.
- Step 6 projections, realtime battle fields and the 50-player load test are untouched. Frontend and the `cream restyle` stash are untouched.

## Recovery notes / decisions
- `coordinator.py` was reviewed and fixed rather than trusted: it now receives finalisation hooks (`mark_finalizing` / `finish_finalizing` / `flush_dirty_in_tx`), retries recovery for overdue rounds before evaluating a total, and acks dirty entries only after a committed flush.
- `build_payloads` gained an optional, ignored `battle_overlay` keyword. Passing `battle_overlay` from the coordinator keeps its snapshot-build call working without implementing step 6 battle projection/overlay fields; step 6 can consume the parameter later.
- Finalisation paths (`control_session` early reveal/next/previous/end and timer/recovery finalisation) flush dirty in-memory totals inside the same write transaction before freezing `final_total_*`, and clear memory only after commit. Dirty totals stay in memory on rollback.
- Side choice uses the normal `write_tx` path (one revision bump and broadcast on a new side; same side is an idempotent no-op without a bump). Running totals do no DB write or broadcast per request; the flusher groups dirty battles per session into one transaction, one revision bump and one broadcast every 250 ms.
- Startup/lifespan wiring passes the coordinator through scheduler, session routes, realtime hub/routes and recovery helpers so scheduled/lazy transitions use the same flush hooks.

## Tests and checks
- Added `backend/tests/test_emoji_battle_totals.py` covering side lock/idempotency/validation, tap cap (20 + 15 × active seconds), lower/resent totals not double-counting, no DB write/broadcast per total request, grace acceptance and rejection after 1 s, flush before early reveal, grouped 250 ms flush (one revision/broadcast) and concurrent totals.
- Added a real-process restart test in `backend/tests/test_restart.py` proving persisted side and dirty-flushed total survive a hard server restart and restore as the accepted-total floor.
- Verified from `backend/`: `pytest` (141 passed), `ruff check .`, `ruff format --check .`, `mypy`, `alembic current` (`0006_emoji_battle` head).
