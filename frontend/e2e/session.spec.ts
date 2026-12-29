import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const DRAFT_CARDS = 'ul[aria-label="Draft blocks"] > li';

interface VotePayload {
  block_id: string;
  answer: string;
  idempotency_key: string;
}

interface VoteApiResult {
  status: number;
  body: Record<string, unknown>;
}

/** Calls the vote endpoint with a phone's shared cookies and a fresh CSRF header. */
async function submitVoteViaApi(
  context: APIRequestContext,
  payload: VotePayload,
): Promise<VoteApiResult> {
  const csrfResponse = await context.get('/api/v1/csrf');
  const csrf = (await csrfResponse.json()) as { csrf_token: string };
  const response = await context.post('/api/v1/participant/responses', {
    headers: { 'X-CSRF-Token': csrf.csrf_token },
    data: payload,
  });
  return { status: response.status(), body: (await response.json()) as Record<string, unknown> };
}

test('launches a session, joins two phones over WebSocket, and drives Present through every state', async ({
  page,
  browser,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const watch = async (target: Page) => {
    await target.addInitScript(() => {
      const state = window as typeof window & { __cspViolations?: string[] };
      state.__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (event) => {
        state.__cspViolations?.push(
          `${event.effectiveDirective} blocked ${event.blockedURI || 'inline'}`,
        );
      });
    });
    target.on('pageerror', (error) => pageErrors.push(error.message));
    target.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text());
      }
    });
  };
  const cspViolations = (target: Page) =>
    target.evaluate(
      () => (window as typeof window & { __cspViolations?: string[] }).__cspViolations ?? [],
    );
  await watch(page);

  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `playwright-session-${suffix}@example.com`;
  const experienceTitle = `Live session ${suffix}`;
  const joinCodePattern = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

  // Host signs up and builds an experience: Welcome, Poll, Content.
  const signupResponse = await page.goto('/signup');
  expect(signupResponse).not.toBeNull();
  const signupHeaders = signupResponse?.headers() ?? {};
  expect(signupHeaders['content-security-policy']).toContain("default-src 'self'");
  expect(signupHeaders['content-security-policy']).toContain("connect-src 'self' ws: wss:");
  expect(signupHeaders['content-security-policy']).not.toContain("'unsafe-eval'");
  expect(signupHeaders['x-content-type-options']).toBe('nosniff');
  expect(signupHeaders['x-frame-options']).toBe('DENY');
  // Playwright serves the built SPA over plain HTTP, so HSTS must stay off.
  expect(signupHeaders['strict-transport-security']).toBeUndefined();
  await page.getByLabel('Display name', { exact: true }).fill('Playwright Host');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Your experiences' })).toBeVisible();

  // Bundled display and body fonts load under the CSP.
  const loadedFonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts]
      .filter((face) => face.status === 'loaded')
      .map((face) => face.family.replace(/["']/g, ''));
  });
  expect(loadedFonts).toEqual(
    expect.arrayContaining(['Inter Variable', 'Plus Jakarta Sans Variable']),
  );

  await page.getByLabel('Experience title').fill(experienceTitle);
  await page.getByRole('button', { name: 'Create experience' }).click();
  const experienceCard = page.locator('article').filter({
    has: page.getByRole('heading', { level: 3, name: experienceTitle }),
  });
  await expect(experienceCard).toBeVisible();
  await experienceCard.getByRole('link', { name: 'Edit' }).click();
  await expect(page).toHaveURL(/\/experiences\/[^/]+\/editor$/);
  await expect(page.getByRole('heading', { level: 1, name: experienceTitle })).toBeVisible();

  for (const [index, label] of ['Welcome', 'Poll', 'Content'].entries()) {
    await page.getByRole('button', { name: new RegExp(`^Add ${label}`) }).click();
    await expect(page.locator(DRAFT_CARDS)).toHaveCount(index + 1);
  }
  await expect(page.getByText('Draft v4')).toBeVisible();

  const publishResponsePromise = page.waitForResponse(
    (response) => response.url().endsWith('/publish') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Publish' }).click();
  const publishResponse = await publishResponsePromise;
  expect(publishResponse.status()).toBe(200);
  const published = (await publishResponse.json()) as {
    published_revision: number;
    published_snapshot: { blocks: { type: string }[] } | null;
  };
  expect(published.published_revision).toBe(1);
  expect(published.published_snapshot?.blocks.map((block) => block.type)).toEqual([
    'welcome',
    'poll',
    'content',
  ]);
  await expect(page.getByText('Published revision 1.', { exact: true })).toBeVisible();

  // Launch a session from the published card on the dashboard.
  await page.getByRole('link', { name: 'Back to dashboard' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  const publishedCard = page.locator('article').filter({
    has: page.getByRole('heading', { level: 3, name: experienceTitle }),
  });
  await expect(publishedCard).toBeVisible();
  await publishedCard.getByRole('button', { name: 'Start session' }).click();
  await expect(page).toHaveURL(/\/sessions\/[^/]+\/control$/);
  const sessionId = decodeURIComponent(
    page.url().match(/\/sessions\/([^/]+)\/control$/)?.[1] ?? '',
  );
  expect(sessionId).not.toBe('');

  const baseUrl = new URL(page.url()).origin;
  await expect(page.getByRole('heading', { level: 1, name: experienceTitle })).toBeVisible();
  await expect(page.getByTestId('socket-status')).toHaveText('Live connection active');
  const joinCode = ((await page.getByTestId('control-join-code').textContent()) ?? '').trim();
  expect(joinCode).toMatch(joinCodePattern);
  const joinUrl = `${baseUrl}/s/${joinCode}`;
  await expect(page.getByText(joinUrl, { exact: true })).toBeVisible();
  await expect(page.getByTestId('session-status')).toHaveText('Lobby');
  await expect(page.getByTestId('connected-count')).toHaveText('0');
  await expect(page.getByText('No one has joined yet')).toBeVisible();

  // Open the Present screen in a second host tab; it follows live updates.
  const presentPage = await page.context().newPage();
  await watch(presentPage);
  await presentPage.goto(`/sessions/${sessionId}/present`);
  await expect(presentPage.getByTestId('present-join-code')).toHaveText(joinCode);
  await expect(presentPage.getByRole('img', { name: `QR code for ${joinUrl}` })).toBeVisible();
  await expect(presentPage.getByText(joinUrl, { exact: true })).toBeVisible();
  await expect(presentPage.getByRole('heading', { level: 1, name: experienceTitle })).toBeVisible();
  await expect(presentPage.getByText(/Waiting for the host to begin/)).toBeVisible();
  await expect(presentPage.getByTestId('session-status')).toHaveText('Lobby');
  await expect(presentPage.getByTestId('present-screen')).toHaveClass(/bg-\[#15102B\]/);
  await expect(presentPage.getByTestId('present-lobby')).toHaveClass(/block-enter/);
  await expect(presentPage.getByTestId('present-join-card')).toHaveClass(/bg-white\/\[0\.06\]/);
  await expect(presentPage.getByTestId('present-join-code')).toHaveClass(/text-\[#FFD23F\]/);
  await expect(presentPage.getByTestId('present-player-count')).toHaveText('0 players in');
  await expect(presentPage.getByTestId('present-player-count')).not.toHaveClass(
    /lobby-count-bounce/,
  );
  // Reduced motion disables the lobby entrance animation and keeps the count still.
  await presentPage.emulateMedia({ reducedMotion: 'reduce' });
  await expect
    .poll(() =>
      presentPage
        .getByTestId('present-lobby')
        .evaluate((element) => getComputedStyle(element).animationName),
    )
    .toBe('none');

  // Sound starts off until the host clicks the toggle, which unlocks Web Audio.
  // An oscillator spy counts synthesized cues without needing audio output.
  const soundToggle = presentPage.getByTestId('present-sound-toggle');
  await expect(soundToggle).toHaveText('Sound on');
  await expect(presentPage.getByRole('button')).toHaveCount(1);
  await presentPage.evaluate(() => {
    const target = window as typeof window & { __presentOscillatorStarts?: number };
    target.__presentOscillatorStarts = 0;
    const originalCreateOscillator = target.AudioContext.prototype.createOscillator;
    target.AudioContext.prototype.createOscillator = function createOscillator() {
      const oscillator = originalCreateOscillator.call(this);
      const originalStart = oscillator.start.bind(oscillator);
      oscillator.start = (when?: number) => {
        target.__presentOscillatorStarts = (target.__presentOscillatorStarts ?? 0) + 1;
        originalStart(when);
      };
      return oscillator;
    };
  });
  const oscillatorStarts = () =>
    presentPage.evaluate(
      () =>
        (window as typeof window & { __presentOscillatorStarts?: number })
          .__presentOscillatorStarts ?? 0,
    );
  await soundToggle.click();
  await expect(soundToggle).toHaveText('Mute');
  expect(await oscillatorStarts()).toBe(0);

  // Two independent phone browser contexts join: one via the link, one via /join.
  const phoneAContext = await browser.newContext({
    baseURL: baseUrl,
    viewport: { width: 390, height: 844 },
  });
  const phoneBContext = await browser.newContext({
    baseURL: baseUrl,
    viewport: { width: 390, height: 844 },
  });
  const phoneA = await phoneAContext.newPage();
  const phoneB = await phoneBContext.newPage();
  await watch(phoneA);
  await watch(phoneB);

  await phoneA.goto(`/s/${joinCode}`);
  await expect(phoneA.getByRole('heading', { level: 1, name: 'Join a session' })).toBeVisible();
  await expect(phoneA.getByTestId('join-screen')).toHaveClass(/bg-\[#15102B\]/);
  await expect(phoneA.getByTestId('join-card')).toHaveClass(/block-enter/);
  await expect(phoneA.getByRole('button', { name: 'Join session' })).toHaveClass(/bg-\[#FFD23F\]/);
  await phoneA.emulateMedia({ reducedMotion: 'reduce' });
  await expect
    .poll(() =>
      phoneA
        .getByTestId('join-card')
        .evaluate((element) => getComputedStyle(element).animationName),
    )
    .toBe('none');
  await phoneA.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(phoneA.getByLabel('Join code', { exact: true })).toHaveValue(joinCode);
  await phoneA.getByLabel('Display name', { exact: true }).fill('Asha');
  await phoneA.getByRole('button', { name: 'Join session' }).click();
  await expect(phoneA).toHaveURL(/\/participant$/);
  await expect(phoneA.getByTestId('participant-lobby')).toBeVisible();
  await expect(phoneA.getByTestId('participant-screen')).toHaveClass(/bg-\[#15102B\]/);
  await expect(phoneA.getByTestId('participant-lobby')).toHaveClass(/block-enter/);
  await expect(phoneA.getByText('Waiting for the host to start')).toBeVisible();
  // The count rises while reduced motion is active: no bounce is applied.
  await expect(presentPage.getByTestId('present-player-count')).toHaveText('1 players in');
  await expect(presentPage.getByTestId('present-player-count')).not.toHaveClass(
    /lobby-count-bounce/,
  );
  await expect
    .poll(() =>
      presentPage
        .getByTestId('present-player-count')
        .evaluate((element) => getComputedStyle(element).animationName),
    )
    .toBe('none');
  await expect(presentPage.getByText('Asha', { exact: true })).toHaveCount(0);
  // The live join played one synthesized pop; muting silences the next join.
  expect(await oscillatorStarts()).toBe(1);
  await soundToggle.click();
  await expect(soundToggle).toHaveText('Sound on');

  await presentPage.emulateMedia({ reducedMotion: 'no-preference' });
  await phoneB.goto('/join');
  await expect(phoneB.getByRole('heading', { level: 1, name: 'Join a session' })).toBeVisible();
  const codeInput = phoneB.getByLabel('Join code', { exact: true });
  await codeInput.fill(joinCode.toLowerCase());
  await expect(codeInput).toHaveValue(joinCode);
  await phoneB.getByLabel('Display name', { exact: true }).fill('Ben');
  await phoneB.getByRole('button', { name: 'Join session' }).click();
  await expect(phoneB).toHaveURL(/\/participant$/);
  await expect(phoneB.getByTestId('participant-lobby')).toBeVisible();
  await expect(phoneB.getByText('Waiting for the host to start')).toBeVisible();
  // With motion allowed, the second join bounces the count and names stay private.
  await expect(presentPage.getByTestId('present-player-count')).toHaveText('2 players in');
  await expect(presentPage.getByTestId('present-player-count')).toHaveClass(/lobby-count-bounce/);
  await expect
    .poll(() =>
      presentPage
        .getByTestId('present-player-count')
        .evaluate((element) => getComputedStyle(element).animationName),
    )
    .toContain('lobby-count-bounce');
  await expect(presentPage.getByText('Ben', { exact: true })).toHaveCount(0);
  expect(await oscillatorStarts()).toBe(1);
  // Turning sound back on resumes cues for later live events.
  await soundToggle.click();
  await expect(soundToggle).toHaveText('Mute');

  // Phones have no navigation, voting controls or text inputs in the lobby.
  for (const phone of [phoneA, phoneB]) {
    await expect(phone.getByRole('button')).toHaveCount(0);
    await expect(phone.getByRole('link')).toHaveCount(0);
    await expect(phone.getByRole('radio')).toHaveCount(0);
    await expect(phone.getByRole('textbox')).toHaveCount(0);
  }

  // Host sees both joined and connected participants without reloading.
  await expect(page.getByTestId('participant-count')).toHaveText('2');
  await expect(page.getByTestId('connected-count')).toHaveText('2');
  const roster = page.getByRole('list', { name: 'Participant roster' });
  for (const name of ['Asha', 'Ben']) {
    const row = roster.getByRole('listitem').filter({ hasText: name });
    await expect(row).toBeVisible();
    await expect(row.getByText('Connected')).toBeVisible();
  }

  // Re-opening the join link on a joined phone restores the participant session.
  await phoneA.goto(`/s/${joinCode}`);
  await expect(phoneA).toHaveURL(/\/participant$/);
  await expect(phoneA.getByTestId('participant-lobby')).toBeVisible();
  await expect(phoneA.getByText('Waiting for the host to start')).toBeVisible();
  await expect(page.getByTestId('connected-count')).toHaveText('2');
  await expect(roster.getByText('Presence pending')).toHaveCount(0);

  // Start session -> welcome block opens on Present and both phones.
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByTestId('session-status')).toHaveText('Live');
  await expect(page.getByText('1 of 3')).toBeVisible();
  for (const view of [presentPage, phoneA, phoneB]) {
    await expect(view.getByTestId('session-status')).toHaveText('Live');
    await expect(view.getByRole('heading', { level: 2, name: 'Welcome' })).toBeVisible();
    await expect(view.getByText('Waiting for the host to start')).toHaveCount(0);
    await expect(view.locator('[data-block-type="welcome"]')).toHaveClass(/bg-\[#15102B\]/);
    await expect(view.locator('[data-block-type="welcome"]')).toHaveClass(/block-enter/);
  }
  expect(
    await presentPage
      .locator('[data-block-type="welcome"]')
      .evaluate((element) => getComputedStyle(element).animationName),
  ).toContain('block-enter');
  // Present respects reduced motion while phones keep the short default transition.
  await presentPage.emulateMedia({ reducedMotion: 'reduce' });

  // Advance to the poll: pending question only, no options, waiting message.
  await page.getByRole('button', { name: 'Next block' }).click();
  await expect(page.getByText('2 of 3')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open poll' })).toBeVisible();
  await expect(page.getByTestId('live-tally-count')).toHaveText('0 votes in');
  for (const view of [presentPage, phoneA, phoneB]) {
    await expect(view.getByRole('heading', { level: 2, name: 'New poll' })).toBeVisible();
    await expect(view.locator('[data-block-state="pending"]')).toBeVisible();
    await expect(view.locator('[data-block-type="poll"]')).toHaveClass(/bg-\[#15102B\]/);
    await expect(view.getByTestId('poll-waiting')).toContainText('Waiting for the poll to open');
    await expect(view.getByRole('list', { name: 'Poll options' })).toHaveCount(0);
    await expect(view.getByText('Option 1')).toHaveCount(0);
    await expect(view.getByText('Option 2')).toHaveCount(0);
    await expect(view.getByTestId('submission-count')).toHaveCount(0);
    await expect(view.getByTestId('poll-results')).toHaveCount(0);
    await expect(view.locator('button:not([data-testid="present-sound-toggle"])')).toHaveCount(0);
    await expect(view.getByRole('radio')).toHaveCount(0);
  }
  expect(
    await presentPage
      .locator('[data-block-type="poll"]')
      .evaluate((element) => getComputedStyle(element).animationName),
  ).toBe('none');

  // Open the poll: phones get voting controls; Present stays read-only.
  await page.getByRole('button', { name: 'Open poll' }).click();
  await expect(page.getByRole('button', { name: 'Close poll' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reveal results' })).toBeVisible();
  await expect(presentPage.getByText('Voting is open')).toBeVisible();
  const presentOptions = presentPage.getByRole('list', { name: 'Poll options' });
  await expect(presentOptions.getByText('Option 1')).toBeVisible();
  await expect(presentOptions.getByText('Option 2')).toBeVisible();
  await expect(presentPage.getByTestId('submission-count')).toHaveText('0 votes in');
  await expect(presentPage.getByTestId('poll-waiting')).toHaveCount(0);
  await expect(presentPage.getByTestId('poll-results')).toHaveCount(0);
  await expect(presentPage.locator('button:not([data-testid="present-sound-toggle"])')).toHaveCount(
    0,
  );
  await expect(presentPage.getByTestId('present-sound-toggle')).toBeVisible();
  await expect(presentPage.getByRole('radio')).toHaveCount(0);
  await expect(presentPage.getByText(/\(\d+%\)/)).toHaveCount(0);
  for (const phone of [phoneA, phoneB]) {
    await expect(phone.getByText('Voting is open')).toBeVisible();
    await expect(phone.getByRole('radio', { name: 'Option 1' })).toBeVisible();
    await expect(phone.getByRole('radio', { name: 'Option 2' })).toBeVisible();
    await expect(phone.getByRole('button', { name: 'Submit vote' })).toBeDisabled();
    await expect(phone.getByTestId('submission-count')).toHaveText('0 votes in');
    await expect(phone.getByTestId('poll-waiting')).toHaveCount(0);
    await expect(phone.getByTestId('poll-results')).toHaveCount(0);
    await expect(phone.getByTestId('poll-bars')).toHaveCount(0);
    await expect(phone.getByText(/\(\d+%\)/)).toHaveCount(0);
  }

  // Asha's first submit loses the response (simulated dropped connection): the form
  // keeps her selection and retries with the same idempotency key; exactly one vote lands.
  const phoneAVoteBodies: VotePayload[] = [];
  let dropFirstVote = true;
  await phoneA.route('**/api/v1/participant/responses', async (route) => {
    phoneAVoteBodies.push(route.request().postDataJSON() as VotePayload);
    if (dropFirstVote) {
      dropFirstVote = false;
      await route.abort('failed');
      return;
    }
    await route.continue();
  });
  await phoneA.getByRole('radio', { name: 'Option 1' }).check();
  await expect(phoneA.getByRole('button', { name: 'Submit vote' })).toBeEnabled();
  await phoneA.getByRole('button', { name: 'Submit vote' }).click();
  await expect(phoneA.getByRole('alert')).toContainText(
    'Could not send your vote. Check your connection and try again.',
  );
  await expect(phoneA.getByRole('radio', { name: 'Option 1' })).toBeChecked();
  await expect(phoneA.getByTestId('vote-counted')).toHaveCount(0);
  await expect(phoneA.getByRole('button', { name: 'Try again' })).toBeVisible();
  await phoneA.getByRole('button', { name: 'Try again' }).click();
  await expect(phoneA.getByTestId('vote-counted')).toContainText('You voted for Option 1.');
  await expect(phoneA.getByRole('button')).toHaveCount(0);
  await expect(phoneA.getByRole('radio')).toHaveCount(0);
  await expect(phoneA.getByRole('list', { name: 'Poll options' })).toBeVisible();
  await phoneA.unroute('**/api/v1/participant/responses');
  expect(phoneAVoteBodies).toHaveLength(2);
  const voteA = phoneAVoteBodies[0];
  expect(voteA.answer).toBe('Option 1');
  expect(voteA.block_id).not.toBe('');
  expect(phoneAVoteBodies[1]).toEqual(voteA);

  // Host live tally updates over WebSocket; Asha sees live results after voting,
  // while Present and non-voter Ben still receive no distribution before reveal.
  await expect(page.getByTestId('live-tally-count')).toHaveText('1 vote in');
  const liveTally = page.getByTestId('live-tally');
  await expect(liveTally.getByRole('listitem').filter({ hasText: 'Option 1' })).toContainText(
    '1 (100%)',
  );
  await expect(liveTally.getByRole('listitem').filter({ hasText: 'Option 2' })).toContainText(
    '0 (0%)',
  );
  await expect(page.getByTestId(`poll-tally-${voteA.block_id}`)).toContainText('1 vote in');
  for (const view of [presentPage, phoneB]) {
    await expect(view.getByTestId('submission-count')).toHaveText('1 vote in');
    await expect(view.getByTestId('poll-results')).toHaveCount(0);
    await expect(view.getByTestId('poll-bars')).toHaveCount(0);
    await expect(view.getByText(/\(\d+%\)/)).toHaveCount(0);
  }
  await expect(phoneA.getByTestId('vote-counted')).toContainText('You voted for Option 1.');
  await expect(phoneA.getByTestId('submission-count')).toHaveText('1 vote in');
  const ashaLiveResults = phoneA.getByTestId('poll-results');
  await expect(ashaLiveResults).toContainText('Live results');
  await expect(
    ashaLiveResults.getByRole('list', { name: 'Live results' }).getByRole('listitem').filter({
      hasText: 'Option 1',
    }),
  ).toContainText('1 (100%)');
  await expect(
    ashaLiveResults.getByRole('list', { name: 'Live results' }).getByRole('listitem').filter({
      hasText: 'Option 2',
    }),
  ).toContainText('0 (0%)');
  await expect(phoneA.locator('.poll-bar-fill')).toHaveCount(2);
  expect(
    await phoneA
      .locator('.poll-bar-fill')
      .first()
      .evaluate((element) => getComputedStyle(element).animationName),
  ).toContain('poll-bar-grow');
  await expect(phoneB.getByRole('radio', { name: 'Option 2' })).toBeVisible();

  // Close the poll before Ben votes: voting disappears and the server rejects a closed-vote attempt.
  await page.getByRole('button', { name: 'Close poll' }).click();
  await expect(page.getByRole('button', { name: 'Reopen poll' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reveal results' })).toBeVisible();
  await expect(phoneB.getByText('Voting is closed')).toBeVisible();
  await expect(phoneB.getByRole('radio')).toHaveCount(0);
  await expect(phoneB.getByRole('button')).toHaveCount(0);
  await expect(phoneB.getByTestId('poll-results')).toHaveCount(0);
  await expect(phoneA.getByText('Voting is closed')).toBeVisible();
  await expect(phoneA.getByTestId('vote-counted')).toContainText('You voted for Option 1.');
  await expect(phoneA.getByTestId('poll-results')).toContainText('Live results');
  await expect(presentPage.getByText('Voting is closed')).toBeVisible();
  await expect(presentPage.getByTestId('poll-results')).toHaveCount(0);
  const closedAttempt = await submitVoteViaApi(phoneBContext.request, {
    block_id: voteA.block_id,
    answer: 'Option 2',
    idempotency_key: 'closed-attempt-key-0001',
  });
  expect(closedAttempt.status).toBe(409);
  expect((closedAttempt.body.error as { code: string }).code).toBe('block_closed');

  // Reopen: Asha stays locked to her counted vote; Ben can now vote from his phone.
  await page.getByRole('button', { name: 'Reopen poll' }).click();
  await expect(page.getByRole('button', { name: 'Close poll' })).toBeVisible();
  await expect(phoneA.getByText('Voting is open')).toBeVisible();
  await expect(phoneA.getByTestId('vote-counted')).toContainText('You voted for Option 1.');
  await expect(phoneA.getByRole('radio')).toHaveCount(0);
  await expect(phoneA.getByRole('button')).toHaveCount(0);
  await expect(phoneB.getByText('Voting is open')).toBeVisible();
  await expect(phoneB.getByRole('radio', { name: 'Option 2' })).toBeVisible();
  await expect(phoneB.getByRole('button', { name: 'Submit vote' })).toBeDisabled();

  const phoneBVoteBodies: VotePayload[] = [];
  phoneB.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/v1/participant/responses')) {
      phoneBVoteBodies.push(request.postDataJSON() as VotePayload);
    }
  });
  await phoneB.getByRole('radio', { name: 'Option 2' }).check();
  await phoneB.getByRole('button', { name: 'Submit vote' }).click();
  await expect(phoneB.getByTestId('vote-counted')).toContainText('You voted for Option 2.');
  await expect(phoneB.getByRole('radio')).toHaveCount(0);
  await expect(phoneB.getByRole('button')).toHaveCount(0);
  expect(phoneBVoteBodies).toHaveLength(1);
  const voteB = phoneBVoteBodies[0];
  expect(voteB.answer).toBe('Option 2');

  // Host live tally shows two votes split 50/50; both voters see live results,
  // while Present still stays tally-free before reveal.
  await expect(page.getByTestId('live-tally-count')).toHaveText('2 votes in');
  await expect(liveTally.getByRole('listitem').filter({ hasText: 'Option 1' })).toContainText(
    '1 (50%)',
  );
  await expect(liveTally.getByRole('listitem').filter({ hasText: 'Option 2' })).toContainText(
    '1 (50%)',
  );
  await expect(page.getByTestId(`poll-tally-${voteA.block_id}`)).toContainText('2 votes in');
  for (const view of [phoneA, phoneB]) {
    await expect(view.getByTestId('submission-count')).toHaveText('2 votes in');
    const results = view.getByTestId('poll-results');
    await expect(results).toContainText('Live results');
    await expect(
      results.getByRole('list', { name: 'Live results' }).getByRole('listitem').filter({
        hasText: 'Option 1',
      }),
    ).toContainText('1 (50%)');
    await expect(
      results.getByRole('list', { name: 'Live results' }).getByRole('listitem').filter({
        hasText: 'Option 2',
      }),
    ).toContainText('1 (50%)');
    await expect(view.getByText('Results are in')).toHaveCount(0);
  }
  await expect(presentPage.getByTestId('submission-count')).toHaveText('2 votes in');
  await expect(presentPage.getByTestId('poll-results')).toHaveCount(0);
  await expect(presentPage.getByTestId('poll-bars')).toHaveCount(0);
  await expect(presentPage.getByText('Results are in')).toHaveCount(0);
  await expect(presentPage.getByText(/\(\d+%\)/)).toHaveCount(0);

  // Idempotent replay returns the stored vote (200), key reuse and a duplicate answer are rejected (409).
  const replay = await submitVoteViaApi(phoneBContext.request, voteB);
  expect(replay.status).toBe(200);
  expect(replay.body).toMatchObject({
    block_id: voteB.block_id,
    answer: 'Option 2',
    replayed: true,
  });
  const keyReuse = await submitVoteViaApi(phoneBContext.request, {
    ...voteB,
    answer: 'Option 1',
  });
  expect(keyReuse.status).toBe(409);
  expect((keyReuse.body.error as { code: string }).code).toBe('idempotency_key_reused');
  const duplicate = await submitVoteViaApi(phoneBContext.request, {
    block_id: voteB.block_id,
    answer: 'Option 2',
    idempotency_key: 'duplicate-attempt-key-0001',
  });
  expect(duplicate.status).toBe(409);
  expect(duplicate.body.error).toMatchObject({
    code: 'already_submitted',
    details: { existing_answer: 'Option 2' },
  });
  await expect(page.getByTestId('live-tally-count')).toHaveText('2 votes in');
  await expect(presentPage.getByTestId('submission-count')).toHaveText('2 votes in');

  // Reveal: Present has reduced motion, so it jumps straight to static final
  // results (including the 50/50 tie highlight) with no countdown or confetti.
  await page.getByRole('button', { name: 'Reveal results' }).click();
  await expect(page.getByRole('button', { name: 'Reopen poll' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reveal results' })).toHaveCount(0);
  await expect(
    page.getByText(/Results are revealed on participant and Present screens/),
  ).toBeVisible();
  await expect(presentPage.getByText('Results are in')).toBeVisible();
  const presentResults = presentPage.getByTestId('poll-results');
  await expect(presentResults.getByRole('list', { name: 'Revealed results' })).toBeVisible();
  for (const option of ['Option 1', 'Option 2']) {
    const row = presentResults.getByRole('listitem').filter({ hasText: option });
    await expect(row).toContainText('1 (50%)');
    await expect(row).toHaveAttribute('data-winner', 'true');
    await expect(row.getByText('Tied winner')).toBeVisible();
  }
  await expect(presentResults.getByTestId('poll-tie')).toBeVisible();
  await expect(presentPage.getByTestId('submission-count')).toHaveText('2 votes in');
  // Reduced motion skips the reveal countdown, so the live fanfare plays at once.
  expect(await oscillatorStarts()).toBe(5);
  await expect(presentPage.locator('button:not([data-testid="present-sound-toggle"])')).toHaveCount(
    0,
  );
  await expect(presentPage.getByRole('radio')).toHaveCount(0);
  await expect(presentPage.getByTestId('reveal-countdown')).toHaveCount(0);
  await expect(presentPage.getByTestId('reveal-confetti')).toHaveCount(0);
  await expect(presentPage.locator('.poll-bar-fill-static')).toHaveCount(2);
  await expect(presentPage.locator('.poll-bar-fill-race')).toHaveCount(0);
  const reducedBarStyles = await presentPage
    .locator('.poll-bar-fill')
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);
      return { animationName: style.animationName, transitionProperty: style.transitionProperty };
    });
  expect(reducedBarStyles).toEqual({ animationName: 'none', transitionProperty: 'none' });

  // Phones keep normal motion: 3-2-1 countdown first, with results hidden.
  for (const phone of [phoneA, phoneB]) {
    await expect(phone.getByTestId('reveal-countdown')).toBeVisible();
    await expect(phone.getByTestId('reveal-countdown-number')).toHaveText(/^[321]$/);
    await expect(phone.getByTestId('poll-results')).toHaveCount(0);
    await expect(phone.getByTestId('poll-bars')).toHaveCount(0);
    await expect(phone.getByText(/\(\d+%\)/)).toHaveCount(0);
    await expect(phone.getByTestId('reveal-confetti')).toHaveCount(0);
  }

  // After the countdown the tied winner bars race up and confetti falls.
  for (const phone of [phoneA, phoneB]) {
    await expect(phone.getByTestId('reveal-countdown')).toHaveCount(0);
    await expect(phone.getByText('Results are in')).toBeVisible();
    const results = phone.getByTestId('poll-results');
    await expect(results.getByRole('list', { name: 'Revealed results' })).toBeVisible();
    for (const option of ['Option 1', 'Option 2']) {
      const row = results.getByRole('listitem').filter({ hasText: option });
      await expect(row).toContainText('1 (50%)');
      await expect(row).toHaveAttribute('data-winner', 'true');
      await expect(row.getByText('Tied winner')).toBeVisible();
    }
    await expect(results.getByTestId('poll-tie')).toBeVisible();
    await expect(phone.getByTestId('submission-count')).toHaveText('2 votes in');
    await expect(phone.getByRole('button')).toHaveCount(0);
    await expect(phone.getByRole('radio')).toHaveCount(0);
    await expect(phone.getByTestId('reveal-confetti')).toBeVisible();
    await expect(phone.locator('.poll-bar-fill-race')).toHaveCount(2);
    expect(
      await phone
        .locator('.poll-bar-fill')
        .first()
        .evaluate((element) => getComputedStyle(element).animationName),
    ).toContain('poll-bar-race');
  }
  await expect(phoneA.getByTestId('vote-counted')).toContainText('You voted for Option 1.');
  await expect(phoneB.getByTestId('vote-counted')).toContainText('You voted for Option 2.');
  await expect(page.getByTestId('live-tally-count')).toHaveText('2 votes in');

  // Refreshing a phone on the revealed poll shows final results immediately
  // without replaying the countdown, race animation or confetti.
  await phoneA.reload();
  await expect(phoneA.getByTestId('poll-results')).toBeVisible();
  await expect(phoneA.getByRole('list', { name: 'Revealed results' })).toBeVisible();
  await expect(phoneA.getByTestId('vote-counted')).toContainText('You voted for Option 1.');
  await expect(phoneA.getByTestId('reveal-countdown')).toHaveCount(0);
  await expect(phoneA.getByTestId('reveal-confetti')).toHaveCount(0);
  await expect(phoneA.locator('.poll-bar-fill-static')).toHaveCount(2);
  await expect(phoneA.locator('.poll-bar-fill-race')).toHaveCount(0);

  // Advance to the content block: revealed results disappear everywhere with the poll.
  await page.getByRole('button', { name: 'Next block' }).click();
  await expect(page.getByText('3 of 3')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next block' })).toBeDisabled();
  for (const view of [presentPage, phoneA, phoneB]) {
    await expect(view.getByRole('heading', { level: 2, name: 'Content' })).toBeVisible();
    await expect(view.locator('[data-block-type="content"]')).toHaveClass(/bg-\[#15102B\]/);
    await expect(view.getByTestId('poll-results')).toHaveCount(0);
    await expect(view.getByTestId('poll-bars')).toHaveCount(0);
    await expect(view.getByText('Results are in')).toHaveCount(0);
    await expect(view.getByText('New poll')).toHaveCount(0);
    await expect(view.getByRole('list', { name: 'Poll options' })).toHaveCount(0);
    await expect(view.getByTestId('vote-counted')).toHaveCount(0);
  }

  // Pause and resume propagate to Present and phones.
  await page.getByRole('button', { name: 'Pause session' }).click();
  await expect(page.getByTestId('session-status')).toHaveText('Paused');
  await expect(page.getByRole('button', { name: 'Resume session' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next block' })).toHaveCount(0);
  for (const view of [presentPage, phoneA, phoneB]) {
    await expect(view.getByTestId('session-status')).toHaveText('Paused');
    await expect(view.getByText('Session paused')).toBeVisible();
    await expect(view.getByRole('heading', { level: 2, name: 'Content' })).toBeVisible();
  }

  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByTestId('session-status')).toHaveText('Live');
  for (const view of [presentPage, phoneA, phoneB]) {
    await expect(view.getByTestId('session-status')).toHaveText('Live');
    await expect(view.getByText('Session paused')).toHaveCount(0);
    await expect(view.getByRole('heading', { level: 2, name: 'Content' })).toBeVisible();
  }

  // End requires confirmation; Keep running cancels and Confirm end ends it.
  await page.getByRole('button', { name: 'End session' }).click();
  await expect(page.getByText('End this session for everyone?')).toBeVisible();
  await page.getByRole('button', { name: 'Keep running' }).click();
  await expect(page.getByRole('button', { name: 'Confirm end' })).toHaveCount(0);
  await expect(page.getByTestId('session-status')).toHaveText('Live');

  await page.getByRole('button', { name: 'End session' }).click();
  await page.getByRole('button', { name: 'Confirm end' }).click();
  await expect(page.getByTestId('session-status')).toHaveText('Ended');
  await expect(page.getByText(/The control room is read-only/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'End session' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Next block' })).toHaveCount(0);
  for (const view of [presentPage, phoneA, phoneB]) {
    await expect(view.getByTestId('session-status')).toHaveText('Ended');
    await expect(view.getByText('This session has ended.')).toBeVisible();
    await expect(view.getByText('Session paused')).toHaveCount(0);
  }
  await expect(presentPage.getByTestId('present-screen')).toHaveClass(/bg-\[#15102B\]/);
  await expect(presentPage.getByTestId('present-ended')).toHaveClass(/block-enter/);
  await expect(presentPage.getByTestId('present-header-join')).toHaveClass(/bg-white\/\[0\.06\]/);
  for (const phone of [phoneA, phoneB]) {
    await expect(phone.getByTestId('participant-screen')).toHaveClass(/bg-\[#15102B\]/);
    await expect(phone.getByTestId('participant-ended')).toHaveClass(/block-enter/);
  }
  await expect(phoneA.getByText('Thanks for taking part, Asha.')).toBeVisible();
  await expect(phoneB.getByText('Thanks for taking part, Ben.')).toBeVisible();

  // The ended session is listed on the dashboard for later viewing.
  await page.getByRole('link', { name: 'Back to dashboard' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  const recentSessions = page.getByRole('list', { name: 'Recent sessions' });
  const endedRow = recentSessions.getByRole('listitem').filter({ hasText: experienceTitle });
  await expect(endedRow).toBeVisible();
  await expect(endedRow.getByTestId('session-status')).toHaveText('Ended');
  await expect(endedRow.getByText(joinCode, { exact: true })).toBeVisible();
  await expect(endedRow.getByRole('link', { name: 'View session' })).toBeVisible();
  await expect(endedRow.getByRole('link', { name: 'Present' })).toBeVisible();

  // WebSockets, bundled fonts, the QR SVG and Web Audio sound all ran under this
  // CSP above; no page may have reported a CSP violation.
  expect([
    ...(await cspViolations(page)),
    ...(await cspViolations(presentPage)),
    ...(await cspViolations(phoneA)),
    ...(await cspViolations(phoneB)),
  ]).toEqual([]);

  await phoneAContext.close();
  await phoneBContext.close();
  await presentPage.close();

  expect(pageErrors).toEqual([]);
  // Signed-out probes to /auth/me and /participant/me return 401, and the deliberate
  // dropped vote request logs net::ERR_FAILED; no other console errors are allowed.
  expect(
    consoleErrors.filter(
      (message) =>
        !message.includes('Failed to load resource: the server responded with a status of 401') &&
        !message.includes('Failed to load resource: net::ERR_FAILED'),
    ),
  ).toEqual([]);
});

test('host can find an older active session in Recent sessions and end it', async ({ page }) => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `playwright-old-session-${suffix}@example.com`;
  const experienceTitle = `Old session ${suffix}`;

  // Sign up, build a minimal published experience (one Welcome block).
  await page.goto('/signup');
  await page.getByLabel('Display name', { exact: true }).fill('Playwright Host');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.getByLabel('Experience title').fill(experienceTitle);
  await page.getByRole('button', { name: 'Create experience' }).click();
  const experienceCard = page.locator('article').filter({
    has: page.getByRole('heading', { level: 3, name: experienceTitle }),
  });
  await expect(experienceCard).toBeVisible();
  await experienceCard.getByRole('link', { name: 'Edit' }).click();
  await expect(page).toHaveURL(/\/experiences\/[^/]+\/editor$/);
  await page.getByRole('button', { name: /^Add Welcome/ }).click();
  await expect(page.locator(DRAFT_CARDS)).toHaveCount(1);
  const publishResponsePromise = page.waitForResponse(
    (response) => response.url().endsWith('/publish') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Publish' }).click();
  expect((await publishResponsePromise).status()).toBe(200);
  await page.getByRole('link', { name: 'Back to dashboard' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  const publishedCard = page.locator('article').filter({
    has: page.getByRole('heading', { level: 3, name: experienceTitle }),
  });

  // First session stays active in the lobby while two newer sessions are launched and ended.
  await publishedCard.getByRole('button', { name: 'Start session' }).click();
  await expect(page).toHaveURL(/\/sessions\/[^/]+\/control$/);
  const oldSessionId = decodeURIComponent(
    page.url().match(/\/sessions\/([^/]+)\/control$/)?.[1] ?? '',
  );
  expect(oldSessionId).not.toBe('');
  await expect(page.getByTestId('session-status')).toHaveText('Lobby');
  const oldJoinCode = ((await page.getByTestId('control-join-code').textContent()) ?? '').trim();
  expect(oldJoinCode).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);

  for (let index = 0; index < 2; index += 1) {
    await page.getByRole('link', { name: 'Back to dashboard' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await publishedCard.getByRole('button', { name: 'Start session' }).click();
    await expect(page).toHaveURL(/\/sessions\/[^/]+\/control$/);
    await expect(page.getByTestId('session-status')).toHaveText('Lobby');
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByTestId('session-status')).toHaveText('Live');
    await page.getByRole('button', { name: 'End session' }).click();
    await page.getByRole('button', { name: 'Confirm end' }).click();
    await expect(page.getByTestId('session-status')).toHaveText('Ended');
  }
  await page.getByRole('link', { name: 'Back to dashboard' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  // Recent sessions lists all three newest first: old active session is still findable at the end.
  const recentSessions = page.getByRole('list', { name: 'Recent sessions' });
  const sessionRows = recentSessions.getByRole('listitem');
  await expect(sessionRows).toHaveCount(3);
  await expect(sessionRows.nth(0).getByTestId('session-status')).toHaveText('Ended');
  await expect(sessionRows.nth(1).getByTestId('session-status')).toHaveText('Ended');
  const oldRow = sessionRows.filter({ hasText: oldJoinCode });
  await expect(oldRow).toBeVisible();
  await expect(oldRow.getByTestId('session-status')).toHaveText('Lobby');
  await expect(oldRow.getByRole('link', { name: 'Open control room' })).toHaveAttribute(
    'href',
    `/sessions/${encodeURIComponent(oldSessionId)}/control`,
  );
  await expect(oldRow.getByRole('link', { name: 'Present' })).toBeVisible();

  // Open the old session from the dashboard and end it after confirmation.
  await oldRow.getByRole('link', { name: 'Open control room' }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${oldSessionId}/control$`));
  await expect(page.getByRole('heading', { level: 1, name: experienceTitle })).toBeVisible();
  await expect(page.getByTestId('session-status')).toHaveText('Lobby');
  await page.getByRole('button', { name: 'End session' }).click();
  await page.getByRole('button', { name: 'Confirm end' }).click();
  await expect(page.getByTestId('session-status')).toHaveText('Ended');
  await expect(page.getByText(/The control room is read-only/)).toBeVisible();

  // Back on the dashboard the old session is now ended and still listed.
  await page.getByRole('link', { name: 'Back to dashboard' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  const endedOldRow = page
    .getByRole('list', { name: 'Recent sessions' })
    .getByRole('listitem')
    .filter({ hasText: oldJoinCode });
  await expect(endedOldRow.getByTestId('session-status')).toHaveText('Ended');
  await expect(endedOldRow.getByRole('link', { name: 'View session' })).toBeVisible();
});
