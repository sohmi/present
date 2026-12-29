import { expect, test, type Page } from '@playwright/test';

test('host publishes an emoji battle, phones tap with a mid-round refresh, and every screen agrees on the winner', async ({
  page,
  browser,
}) => {
  test.setTimeout(75_000);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const watch = (target: Page) => {
    target.on('pageerror', (error) => pageErrors.push(error.message));
    target.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text());
      }
    });
  };
  watch(page);

  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `playwright-battle-${suffix}@example.com`;
  const experienceTitle = `Battle journey ${suffix}`;
  const battleTitle = 'Friday Clash';

  // Host signs up, builds an experience with one emoji battle, and publishes it.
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
  await experienceCard.getByRole('link', { name: 'Edit' }).click();
  await expect(page).toHaveURL(/\/experiences\/[^/]+\/editor$/);

  await page.getByRole('button', { name: /^Add Emoji battle/ }).click();
  await expect(page.getByText('Emoji battle block added.')).toBeVisible();
  await page.getByLabel(/^Title/).fill(battleTitle);
  await page.getByLabel('Emoji 1').fill('🐸');
  await page.getByLabel('Emoji 2').fill('🐙');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Block changes saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published revision 1.', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Back to dashboard' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  const publishedCard = page.locator('article').filter({
    has: page.getByRole('heading', { level: 3, name: experienceTitle }),
  });
  await publishedCard.getByRole('button', { name: 'Start session' }).click();
  await expect(page).toHaveURL(/\/sessions\/[^/]+\/control$/);

  const baseUrl = new URL(page.url()).origin;
  const joinCode = ((await page.getByTestId('control-join-code').textContent()) ?? '').trim();
  expect(joinCode).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);

  const sessionId = decodeURIComponent(
    page.url().match(/\/sessions\/([^/]+)\/control$/)?.[1] ?? '',
  );
  expect(sessionId).not.toBe('');
  const presentPage = await page.context().newPage();
  watch(presentPage);
  await presentPage.goto(`/sessions/${sessionId}/present`);
  await expect(presentPage.getByTestId('present-join-code')).toHaveText(joinCode);

  // Two phone-sized players join and pick opposite sides.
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
  watch(phoneA);
  watch(phoneB);
  for (const [phone, name] of [
    [phoneA, 'Asha'],
    [phoneB, 'Ben'],
  ] as const) {
    await phone.goto(`/s/${joinCode}`);
    await phone.getByLabel('Display name', { exact: true }).fill(name);
    await phone.getByRole('button', { name: 'Join session' }).click();
    await expect(phone).toHaveURL(/\/participant$/);
    await expect(phone.getByTestId('participant-lobby')).toBeVisible();
  }
  await expect(presentPage.getByTestId('present-player-count')).toHaveText('2 players in');

  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByTestId('session-status')).toHaveText('Live');
  await expect(page.getByRole('button', { name: 'Start battle' })).toBeVisible();
  await expect(presentPage.getByTestId('present-battle-waiting')).toContainText('Pick your side!');

  await expect(phoneA.getByTestId('battle-side-0')).toBeEnabled();
  await phoneA.getByTestId('battle-side-0').click();
  await expect(phoneA.getByTestId('battle-side-0')).toHaveAttribute('aria-pressed', 'true');
  await expect(
    phoneA.getByText('Side locked. Get ready when the host starts the battle.'),
  ).toBeVisible();
  await expect(phoneB.getByTestId('battle-side-1')).toBeEnabled();
  await phoneB.getByTestId('battle-side-1').click();
  await expect(phoneB.getByTestId('battle-side-1')).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Start battle' }).click();
  await expect(page.getByTestId('battle-phase')).toHaveText('Get ready');
  await expect(presentPage.getByTestId('present-battle-ready')).toBeVisible();

  // Wait for both phones to enter the active tapping phase.
  await expect(phoneA.getByTestId('battle-tap')).toBeEnabled({ timeout: 10_000 });
  await expect(phoneB.getByTestId('battle-tap')).toBeEnabled({ timeout: 10_000 });
  await expect(phoneA.getByTestId('battle-tap')).toContainText('🐸');
  await expect(phoneB.getByTestId('battle-tap')).toContainText('🐙');

  for (let tap = 0; tap < 6; tap += 1) {
    await phoneA.getByTestId('battle-tap').click();
  }
  for (let tap = 0; tap < 3; tap += 1) {
    await phoneB.getByTestId('battle-tap').click();
  }
  await expect(phoneA.getByTestId('battle-own-total')).toHaveText('6');
  await expect(phoneB.getByTestId('battle-own-total')).toHaveText('3');
  await expect(presentPage.getByTestId('present-battle-score-0')).toHaveText('6');
  await expect(presentPage.getByTestId('present-battle-score-1')).toHaveText('3');
  await expect(page.getByTestId('battle-total-0')).toHaveText('6');
  await expect(page.getByTestId('battle-total-1')).toHaveText('3');

  // Asha refreshes mid-round and keeps her side and accepted taps.
  await phoneA.reload();
  await expect(phoneA).toHaveURL(/\/participant$/);
  await expect(phoneA.getByTestId('battle-active')).toBeVisible();
  await expect(phoneA.getByTestId('battle-side-picker')).toHaveCount(0);
  await expect(phoneA.getByText('🐸 Side A')).toBeVisible();
  await expect(phoneA.getByTestId('battle-own-total')).toHaveText('6');
  await expect(phoneA.getByTestId('battle-score-value-1')).toHaveCount(0);
  await expect(phoneA.getByTestId('battle-tap')).toBeEnabled();
  await expect(phoneA.getByTestId('battle-tap')).toContainText('🐸');

  // Both phones keep tapping: final expected score is 8-4.
  await phoneA.getByTestId('battle-tap').click();
  await phoneA.getByTestId('battle-tap').click();
  await phoneB.getByTestId('battle-tap').click();
  await expect(phoneA.getByTestId('battle-own-total')).toHaveText('8');
  await expect(phoneB.getByTestId('battle-own-total')).toHaveText('4');
  await expect(presentPage.getByTestId('present-battle-score-0')).toHaveText('8');
  await expect(presentPage.getByTestId('present-battle-score-1')).toHaveText('4');
  await expect(page.getByTestId('battle-total-0')).toHaveText('8');
  await expect(page.getByTestId('battle-total-1')).toHaveText('4');

  // The round ends naturally; host, Present and both phones agree on scores and winner.
  await expect(page.getByTestId('battle-phase')).toHaveText('Finalized', { timeout: 30_000 });
  await expect(page.getByTestId('battle-result')).toContainText('🐸 wins!');
  await expect(page.getByTestId('battle-final-score')).toHaveText('🐸 8 – 4 🐙');
  const hostPlayers = page.getByTestId('battle-participants');
  await expect(hostPlayers.locator('li').filter({ hasText: 'Asha' })).toContainText('8 taps');
  await expect(hostPlayers.locator('li').filter({ hasText: 'Ben' })).toContainText('4 taps');

  await expect(presentPage.getByTestId('present-battle-result')).toBeVisible({ timeout: 10_000 });
  await expect(presentPage.getByTestId('present-battle-score-0')).toHaveText('8');
  await expect(presentPage.getByTestId('present-battle-score-1')).toHaveText('4');
  await expect(presentPage.getByTestId('present-battle-winner')).toHaveText('🐸 wins!');
  await expect(presentPage.getByTestId('present-battle-final-score')).toHaveText('🐸 8 – 4 🐙');
  await expect(presentPage.getByTestId('present-battle-side-0')).toHaveAttribute(
    'data-winner',
    'true',
  );
  await expect(presentPage.getByTestId('present-battle-side-1')).not.toHaveAttribute(
    'data-winner',
    'true',
  );

  for (const [phone, ownTotal, finalOwn] of [
    [phoneA, '8', 'You backed 🐸 · 8 taps'],
    [phoneB, '4', 'You backed 🐙 · 4 taps'],
  ] as const) {
    await expect(phone.getByTestId('battle-result')).toBeVisible({ timeout: 10_000 });
    await expect(phone.getByTestId('battle-winner')).toHaveText('🐸 wins!');
    await expect(phone.getByTestId('battle-final-score')).toHaveCount(0);
    await expect(phone.getByTestId('battle-result')).not.toContainText('8 – 4');
    await expect(phone.getByTestId('battle-own-total')).toHaveText(ownTotal);
    await expect(phone.getByTestId('battle-final-own')).toContainText(finalOwn);
  }

  await phoneAContext.close();
  await phoneBContext.close();
  await presentPage.close();

  expect(pageErrors).toEqual([]);
  // Signed-out probes to /auth/me and /participant/me return 401; no other console errors are allowed.
  expect(
    consoleErrors.filter(
      (message) =>
        !message.includes('Failed to load resource: the server responded with a status of 401'),
    ),
  ).toEqual([]);
});
