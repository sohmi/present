# 5-Minute Live Demo Walkthrough

Walks through features that work today (M0–M4): host auth, editor, publishing, live session control, Present screen, participant join/rejoin, single-choice poll voting, live tallies, and reveal. **`emoji_battle` is excluded** (backend work in progress, no UI yet).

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

1. Add three blocks from the library (click **Save changes** after editing each):
   - **Add Welcome** — fill title and body.
   - **Add Content** — fill title, body, and optional image URL.
   - **Add Poll** — fill **Question** and 2–8 unique **Options** (**Add option** / **Remove**).
2. Reorder once to show atomicity: use the drag handle (`⋮⋮`), **Move up** / **Move down**, or `Arrow Up` / `Arrow Down` on a focused block card, then put them back in `Welcome → Content → Poll` order.
3. Click **Preview** (`/experiences/:id/preview`). **Published snapshot** is disabled until the first publish. Click **Back to editor**.
4. Click **Publish**. Status updates to **Published revision 1**.
5. Click **Back to dashboard**. The card now shows **Published v1** and a **Start session** button.

---

## 3. Launch Control Room, Present screen, and two participants (~1:00)

1. Click **Start session** on the published card. You land on `/sessions/:id/control` (socket status shows **Live connection active**).
2. Click **Open Present screen** in a new tab/window (`/sessions/:id/present`) and place it where the audience can see it. In the lobby, Present displays a full-screen join hero with the title, large join code, join URL (`/s/<code>`), and QR code.
3. In your two isolated participant browser contexts, open `/join` (or the `/s/<code>` link / QR URL). Enter the **Join code** and two unique **Display names** (1–30 chars), then click **Join session**.
   - Both phones land on `/participant` showing **You're in!** / **Waiting for the host to start**.
   - Control Room **Participants** and **Connected now** update live to `2`, and both roster rows show **Connected**.

---

## 4. Run the live session and poll reveal (~1:45)

Drive everything from the Control Room while watching Present and both phones:

1. **Start session:** The **Welcome** block opens automatically on Present and phones.
2. **Next block:** The **Content** block opens automatically.
3. **Next block:** The **Poll** arrives **pending** — Present and both phones show **Waiting for the poll to open** with **no options**.
4. **Open poll:** Phones show the radio form (**Choose one answer** / **Submit vote**). Present shows read-only options and `0 votes in` (no bars or tallies).
5. **Vote (Phone 1):** Pick an option and click **Submit vote**.
   - Phone 1 shows **Vote counted** (`You voted for …`, `Your answer can't be changed.`) and **Live results** bars immediately.
   - Control Room **Live tally** (Host only) updates live to `1 vote in`.
   - Present still shows `1 vote in` with no distribution; Phone 2 still shows the voting form with no distribution.
6. **Close poll:** Phone 2's voting form switches to read-only options with **Voting is closed**. Phone 1 keeps **Vote counted** and **Live results**.
7. **Reopen poll:** Phone 1 stays locked (existing voters cannot vote again). Phone 2 picks the other option and clicks **Submit vote** to create a 50/50 tie. Refresh Phone 1 to confirm cookie rejoin restores **Vote counted** and **Live results**.
8. **Reveal results:** Present and phones display a **Results in** 3 → 2 → 1 overlay (~2.1 s, results hidden), then reveal **Results** with animated race bars, winner badges (`Winner` / `Tied winner`, tie note, or `No votes were cast.`), and confetti. Refreshing a revealed phone renders static final results without replaying the countdown. Under `prefers-reduced-motion: reduce`, countdown and confetti are skipped and static results appear immediately.
9. **Previous block:** Moving back to Content hides the revealed poll's distribution on Present and phones while Control Room **Poll tallies** keeps the counts.
10. **Pause session** → **Resume session:** Present and phones show **Session paused** while paused (an unvoted open poll shows `Voting is paused. You can vote when the host resumes.`).
11. **End session** → **Confirm end:** Control Room becomes read-only; Present and phones show **This session has ended.**

---

## 5. Wrap up (~0:15)

Click **Back to dashboard**. Under **Recent sessions**, the ended session remains listed with its status, join code, published revision, and **View session** / **Present** links.
