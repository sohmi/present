# M4 Notes

## Scope
- **M4 complete** (backend + frontend). Stopped before M5 — no rate limiter,
  CSP, or other M5 hardening/polish/QA work.
- Single-choice poll voting only; no vote-mode field, no unlimited voting, no
  `emoji_battle` (post-M4, PLAN.md §15).

## Commits
- `1a077b0` feat: add responses table and M4 migration
- `aa60908` test: prove second writer waits while session lock is held
- `f5ea939` feat: add participant poll response submission and tallies
- `0fe973d` test: cover M3 upgrade integrity and vote durability across restart
- `0b3984a` feat: add participant voting form and response submission
- `b877440` test: cover participant voting and host live tally
- `23a1cdd` test: drive voting, retry, replay and reveal in browser journey
- `62704c4` docs: document M4 voting and results
- follow-up (this commit): show live poll results to participants after voting

## Implementation
- **Backend:** `0005_m4_responses` adds `responses` with unique
  `(participant_id, block_id)`, unique `(participant_id, idempotency_key)`, and
  composite FK to `session_blocks`. `POST /api/v1/participant/responses` runs
  under the session write lock: key replay/reuse first, then
  `already_submitted` (`details.existing_answer`), then session/block state,
  then `422 invalid_answer`; new vote is `201` `replayed: false`, replay `200`
  `replayed: true`. Host `poll_stats` comes from stored responses; shared
  public/Present state carries `distribution` only while revealed+current and
  `own_submission` only on each participant's own REST/WS view. A participant's
  own snapshot (join, `/participant/me`, and their WS frames) additionally
  carries live `distribution` for the current poll once they have submitted
  their own vote (open/closed/reopened/paused, before reveal); non-voters and
  Present keep `distribution: null` until reveal. `with_participant_submission`
  centralizes the overlay, applied only to identified voter sockets/snapshots.
- **Frontend API/state:** `api.ts` adds `OwnSubmission`, `SubmitResponseInput`,
  `SubmitResponseResult`, `api.submitResponse`; `sessions.ts` adds
  `useSubmitResponse` caching the acknowledged answer in participant state and
  invalidating/refetching `participantMeKey` so the accepted vote unlocks live
  results; `sessionUi.ts` maps vote errors and classifies retryable failures.
- **Voting UI:** `PollVoteForm` renders radios + 48px submit for an open/live
  poll when the participant has no vote for the current block. `nanoid` key is
  retained for network/5xx retries of the same selection and rotated after a
  selection change or definitive 4xx rejection; `already_submitted` switches to
  the stored answer. `Participant.tsx` shows **Vote counted** (answer, no
  change), read-only options after voting, “Voting is paused…” while paused,
  and no voting controls when closed/revealed/pending. After submitting,
  participants see accessible **Live results** bars (updated live, including
  closed/reopened before reveal); on reveal the heading/label switches to
  **Results** / **Revealed results**. Non-voters and Present never see
  distribution before reveal. `PublicBlockCard` accepts optional `voteStatus` /
  `voteForm` slots so Present stays read-only. Landing copy now reflects live
  voting instead of “arrives next”.
- **Host/Present:** verified existing `ControlRoom` live tally/controls and
  Present reveal/hide; Vitest/E2E cover live tally from WS snapshots through
  reveal, voter-only participant live results, and Present never receiving
  unrevealed distribution.
- **Mock API:** supports `POST /api/v1/participant/responses`, response storage
  (seeded or mutated), tally increments, idempotency replay/reuse,
  `already_submitted`, state errors, per-viewer `own_submission`, and live
  distribution only when revealed or `own_submission` is present.
- **E2E:** Playwright session journey (host + two phone contexts) covers pending
  poll, Open poll, Asha's dropped-response retry with the same key (alert →
  Try again → one stored vote), host live tally, Close with Ben blocked (plus
  direct `block_closed` probe), Reopen (Asha locked with live results, Ben
  votes), 2-vote 50/50 tally with both phones showing live results while
  Present stays distribution-free, API probes for replay 200 / key reuse 409 /
  duplicate 409, Reveal bars on all public views, Advance hiding results,
  pause/resume, end, and dashboard.

## Verification
- Backend (change 1): `ruff format --check .` 63 files formatted; `ruff check .`
  clean; `mypy app` 39 files clean; `pytest --disable-warnings -ra`
  **115 passed, 1 warning in 205.89s** (includes stricter voter/non-voter and
  presenter distribution assertions plus restart coverage).
- Frontend (change 1): `npm run format:check` pass, `npm run lint` pass,
  `npm run typecheck` pass, `npm test` **56 passed (11 files)**.
- `npm run test:e2e` (change 1): build passed, **3 passed (37.9s)** (2 session +
  1 editor), against a fresh Alembic DB through `0005_m4_responses`.

## Unverified / not done
- Manual two-phone LAN QA (real devices) — not performed; E2E uses headless
  Chromium phone-sized contexts over HTTP/WS on localhost.
- M5 items (rate limiting, CSP, remaining hardening/polish/QA/demo script) are
  explicitly out of scope and untouched.
- `npm audit` was not rerun in this session; no dependencies changed in M4.
- E2E dropped-response retry aborts the first request before it reaches the
  server (Vitest also covers network failure/503; backend tests cover real
  same-key replay after commit; E2E replay/duplicate checks hit the real API
  directly after the UI vote).
