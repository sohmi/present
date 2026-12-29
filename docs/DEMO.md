# 5-Minute Live Demo Walkthrough

Walks through the features that work today: host auth, editor, publishing, live session control, Present screen, participant join/rejoin, single-choice poll voting, live tallies, poll reveal, the live join count, Present sound cues, emoji battle, pause/end states, and recent sessions.

---

## 0. Before you start (setup)

Make sure `.env` exists (copied from `.env.example`) and migrations are applied from `backend/` (`alembic upgrade head`).

Start two terminals:

1. **Backend** (from `backend/`, venv active — keep a single worker):
   ```powershell
   uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
   ```
2. **Frontend** (from `frontend/`):
   ```powershell
   npm run dev
   ```

Open **http://localhost:5173**. Keep two extra isolated browser contexts ready (e.g. a second browser profile + an incognito window) so each participant gets its own `iep_participant` cookie — one identity per browser context at a time.

> **LAN phones:** set `PUBLIC_APP_URL` to your laptop's LAN URL and include every origin you actually use (localhost and LAN IP) in `ALLOWED_ORIGINS` (comma-separated, no wildcards) so WebSocket origin checks pass.

---

## 1. Sign up and create an experience (~0:45)

1. Go to `/signup`.
2. Fill **Display name**, **Email**, and **Password** (at least 8 characters), then click **Create account**. You land on `/dashboard`.
3. Under **New experience**, enter an **Experience title** (e.g. `Friday team warm-up`) and click **Create experience**.
4. Click **Edit** on the new card to open `/experiences/:id/editor`.

---

## 2. Build, reorder, preview, and publish (~1:15)

1. Add four blocks from the library (click **Save changes** after editing each):
   - **Add Welcome** — fill **Title** and optional **Body**.
   - **Add Content** — fill optional **Title** and **Body**, and optional **Image URL**.
   - **Add Poll** — fill **Question** and 2–8 unique **Options** (**Add option** / **Remove**).
   - **Add Emoji battle** — fill optional **Title** and two distinct emojis for **Emoji 1** (Side A) and **Emoji 2** (Side B), e.g. 🐸 and 🐙.
2. Reorder once to show atomicity: use the drag handle (`⋮⋮`), **Move up** / **Move down**, or `Arrow Up` / `Arrow Down` on a focused block card, then put them back in `Welcome → Content → Poll → Emoji battle` order.
3. Click **Preview** (`/experiences/:id/preview`). **Published snapshot** is disabled until the first publish. Click **Back to editor**.
4. Click **Publish**. Status updates to **Published revision 1**.
5. Click **Back to dashboard**. The card now shows **Published v1** and a **Start session** button.

---

## 3. Launch Control Room, Present screen, and two participants (~1:00)

1. Click **Start session** on the published card. You land on `/sessions/:id/control` (socket status shows **Live connection active**).
2. Open the Present screen at `/sessions/:id/present` in a new tab/window (Ctrl-click or right-click **Open Present screen**), and place it where the audience can see it. In the lobby, Present displays a full-screen join hero with the title, large join code, join URL, QR code, and live join count (`0 players in`).
   - In the Present header, click **Sound on** (it changes to **Mute**) to enable browser-synthesized audio for this tab. Sound stays off until that click because of browser autoplay rules; you will hear a chime when a participant joins, countdown beeps during a battle, and a fanfare when poll results appear or a battle winner is finalized.
3. In your two isolated participant browser contexts, open `/join` (enter the **Join code**) or the `/s/<code>` link / QR URL (code prefilled). Enter two unique **Display names** (1–30 characters), then click **Join session**.
   - Both phones land on `/participant` showing **You're in!** / **Waiting for the host to start**.
   - Present's lobby join count updates live to `2 players in` (it bounces on each join unless `prefers-reduced-motion` is set).
   - Control Room **Participants** and **Connected now** update live to `2`, and both roster rows show **Connected**.

---

## 4. Run the live session and poll reveal (~1:45)

Drive everything from the Control Room while watching Present and both phones:

1. **Start session:** The **Welcome** block opens automatically on Present and phones.
2. **Next block:** The **Content** block opens automatically.
3. **Next block:** The **Poll** arrives **pending** — Present and both phones show **Waiting for the poll to open** with **no options**.
4. **Open poll:** Phones show the radio form (**Choose one answer** / **Submit vote**). Present shows read-only options and `0 votes in` (no bars or tallies).
5. **Pause session** → **Resume session:** Present and phones show **Session paused**; an unvoted open poll on the phones shows `Voting is paused. You can vote when the host resumes.` After resuming, the voting form returns.
6. **Vote (Phone 1):** Pick an option and click **Submit vote**.
   - Phone 1 shows **Vote counted** (`You voted for …`, `Your answer can't be changed.`) and **Live results** bars immediately.
   - Control Room **Live tally** (Host only) updates live to `1 vote in`.
   - Present still shows `1 vote in` with no distribution; Phone 2 still shows the voting form with no distribution.
7. **Close poll:** Phone 2's voting form switches to read-only options with **Voting is closed**. Phone 1 keeps **Vote counted** and **Live results**.
8. **Reopen poll:** Phone 1 stays locked (existing voters cannot vote again). Phone 2 picks the other option and clicks **Submit vote** to create a 50/50 tie. Refresh Phone 1 to confirm cookie rejoin restores **Vote counted** and **Live results**.
9. **Reveal results:** Present and phones display a **Results in** 3 → 2 → 1 overlay (~2.1 s, results hidden), then reveal **Results** with animated race bars, winner badges (`Winner` / `Tied winner`, tie note, or `No votes were cast.`), and confetti. Refreshing a revealed phone renders static final results without replaying the countdown. Under `prefers-reduced-motion: reduce`, countdown and confetti are skipped and static results appear immediately.

---

## 5. Run the emoji battle (~0:50)

1. Still on the revealed poll, click **Next block**. Leaving the poll hides its distribution on Present and phones while Control Room **Poll tallies** keeps the counts. The **Emoji battle** opens for side selection automatically on arrival: Present shows **Pick your side!**, both phones show **Pick your side** with the two emoji buttons, and Control Room offers **Start battle** and **End battle early**.
2. On Phone 1 pick **🐸** (Side A) and on Phone 2 pick **🐙** (Side B). Each phone confirms **Side locked. Get ready when the host starts the battle.**
3. Click **Start battle**. Present and phones show **Get ready** for a 3-second countdown (3 → 2 → 1; Present beeps each second if Sound is on), then the 20-second live round begins (with a 1-second server grace window for late taps).
   - Phones show a large **Tap!** button with their chosen emoji; tap repeatedly to increase your side's total and your own tap count.
   - Present shows live side totals, time left, and a tug-of-war bar; the last 5 seconds turn urgent and beep.
   - Control Room **Live battle** shows side totals, side participant counts, and each player's taps. Use **End battle early** to finalize before the 20 seconds run out.
4. **Mid-round refresh:** Refresh Phone 1. Cookie rejoin returns it to the active battle with the same side and accepted taps (no side picker), and it can keep tapping.
5. **Final results:** When the round ends naturally (20 s + 1 s grace) or the host clicks **End battle early**, all screens show the finalized result:
   - Control Room shows **Finalized**, the winner and final score (e.g. `🐸 wins!` / `🐸 8 – 4 🐙`), each player's tap total, and the note that final results stay on participant and Present screens while this block stays current.
   - Present shows **Final result**, the winner (or **It's a tie!** with the tie or no-taps note), final score, winner-side highlight, and confetti (skipped on a tie/no-taps result or under reduced motion). If Sound is on, a winning battle plays a fanfare.
   - Phones show the winner, final score, and `You backed 🐸 · 8 taps` for each player who chose a side. Phones that never picked a side see **You're watching this one** during the round.

---

## 6. End the session and wrap up (~0:15)

1. **End session** → **Confirm end:** Control Room becomes read-only; Present and phones show **This session has ended.**
2. Click **Back to dashboard**. Under **Recent sessions**, the ended session remains listed with its status, join code, published revision (`Published rev 1`), and **View session** / **Present** links.
