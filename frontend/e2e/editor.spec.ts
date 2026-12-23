import { expect, test, type Page } from '@playwright/test';

const DRAFT_CARDS = 'ul[aria-label="Draft blocks"] > li';

async function draftOrder(page: Page): Promise<string[]> {
  return page
    .locator(DRAFT_CARDS)
    .evaluateAll((cards) =>
      cards.map((card) => (card.getAttribute('aria-label') ?? '').split(' block:')[0] ?? ''),
    );
}

async function previewBlockTypes(page: Page): Promise<string[]> {
  return page
    .locator('[data-preview-source] [data-block-type]')
    .evaluateAll((blocks) => blocks.map((block) => block.getAttribute('data-block-type') ?? ''));
}

test('pointer drag persists across reload, publishes, and previews draft vs snapshot', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });

  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `playwright-${suffix}@example.com`;
  const experienceTitle = `Playwright session ${suffix}`;

  // Sign up and create an experience through the real UI.
  await page.goto('/signup');
  await page.getByLabel('Display name', { exact: true }).fill('Playwright Host');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Your experiences' })).toBeVisible();

  await page.getByLabel('Experience title').fill(experienceTitle);
  await page.getByRole('button', { name: 'Create experience' }).click();
  const experienceCard = page.locator('article').filter({
    has: page.getByRole('heading', { level: 3, name: experienceTitle }),
  });
  await expect(experienceCard).toBeVisible();
  await experienceCard.getByRole('link', { name: 'Edit' }).click();
  await expect(page).toHaveURL(/\/experiences\/[^/]+\/editor$/);
  await expect(page.getByRole('heading', { level: 1, name: experienceTitle })).toBeVisible();

  // Add all three block types with their default configs.
  for (const label of ['Welcome', 'Content', 'Poll']) {
    await page.getByRole('button', { name: new RegExp(`^Add ${label}`) }).click();
    await expect(page.locator(DRAFT_CARDS)).toHaveCount(
      label === 'Welcome' ? 1 : label === 'Content' ? 2 : 3,
    );
  }
  await expect(page.getByText('Poll block added.')).toBeVisible();
  await expect.poll(() => draftOrder(page)).toEqual(['Welcome', 'Content', 'Poll']);
  await expect(page.getByText('Draft v4')).toBeVisible();

  // Drag Poll by its grip onto the Welcome card using real pointer events.
  const sourceHandle = page.getByRole('button', { name: /^Drag to reorder poll block:/ });
  const sourceCard = page.getByRole('listitem', { name: /^Poll block:/ });
  const targetCard = page.getByRole('listitem', { name: /^Welcome block:/ });
  await expect(sourceHandle).toBeEnabled();
  const handleBox = await sourceHandle.boundingBox();
  const sourceCardBox = await sourceCard.boundingBox();
  const targetCardBox = await targetCard.boundingBox();
  if (!handleBox || !sourceCardBox || !targetCardBox) {
    throw new Error('Could not measure the drag handle or block cards.');
  }

  const startX = handleBox.x + handleBox.width / 2;
  const startY = handleBox.y + handleBox.height / 2;
  const sourceCenterX = sourceCardBox.x + sourceCardBox.width / 2;
  const sourceCenterY = sourceCardBox.y + sourceCardBox.height / 2;
  const targetCenterX = targetCardBox.x + targetCardBox.width / 2;
  const targetCenterY = targetCardBox.y + targetCardBox.height / 2;
  // Move the pointer by the delta that places the dragged card's center on
  // the Welcome card's center, so dnd-kit's closestCenter picks Welcome.
  const endX = startX + (targetCenterX - sourceCenterX);
  const endY = startY + (targetCenterY - sourceCenterY);

  const reorderResponsePromise = page.waitForResponse(
    (response) => response.url().includes('/blocks/order') && response.request().method() === 'PUT',
  );
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, startY - 12, { steps: 4 });
  await page.mouse.move(endX, endY, { steps: 25 });
  await page.waitForTimeout(200);
  await page.mouse.up();

  const reorderResponse = await reorderResponsePromise;
  expect(reorderResponse.status()).toBe(200);
  expect(reorderResponse.request().headers()['if-match']).toBe('4');
  const reordered = (await reorderResponse.json()) as {
    draft_version: number;
    blocks: { type: string; position: number }[];
  };
  expect(reordered.draft_version).toBe(5);
  expect(reordered.blocks.map((block) => block.type)).toEqual(['poll', 'welcome', 'content']);
  expect(reordered.blocks.map((block) => block.position)).toEqual([0, 1, 2]);
  await expect(page.getByText('Block order saved.')).toBeVisible();
  await expect.poll(() => draftOrder(page)).toEqual(['Poll', 'Welcome', 'Content']);
  await expect(page.getByText('Draft v5')).toBeVisible();

  // Reload the editor: the pointer-dragged order must survive from the server.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: experienceTitle })).toBeVisible();
  await expect(page.locator(DRAFT_CARDS)).toHaveCount(3);
  await expect.poll(() => draftOrder(page)).toEqual(['Poll', 'Welcome', 'Content']);
  await expect(page.getByText('Draft v5')).toBeVisible();

  // Publish revision 1 with the persisted order.
  const publishResponsePromise = page.waitForResponse(
    (response) => response.url().endsWith('/publish') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Publish' }).click();
  const publishResponse = await publishResponsePromise;
  expect(publishResponse.status()).toBe(200);
  expect(publishResponse.request().headers()['if-match']).toBe('5');
  const published = (await publishResponse.json()) as {
    draft_version: number;
    published_revision: number;
    published_snapshot: { blocks: { type: string }[] } | null;
  };
  expect(published.draft_version).toBe(6);
  expect(published.published_revision).toBe(1);
  expect(published.published_snapshot?.blocks.map((block) => block.type)).toEqual([
    'poll',
    'welcome',
    'content',
  ]);
  await expect(page.getByText('Published revision 1.', { exact: true })).toBeVisible();
  await expect(page.getByText('Published revision 1', { exact: true })).toBeVisible();
  await expect(page.getByText('Draft v6')).toBeVisible();

  // Edit the draft after publishing; the published snapshot must not change.
  await page.getByRole('listitem', { name: /^Welcome block:/ }).click();
  const welcomeTitle = page.getByLabel('Title', { exact: true });
  await expect(welcomeTitle).toHaveValue('Welcome');
  await welcomeTitle.fill('Updated after publish');
  const updateResponsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/api/v1/blocks/') && response.request().method() === 'PATCH',
  );
  await page.getByRole('button', { name: 'Save changes' }).click();
  const updateResponse = await updateResponsePromise;
  expect(updateResponse.status()).toBe(200);
  await expect(page.getByText('Block changes saved.')).toBeVisible();
  await expect(page.getByText('Draft v7')).toBeVisible();

  // Preview the latest draft, then the frozen published snapshot.
  await page.getByRole('link', { name: 'Preview' }).click();
  await expect(page).toHaveURL(/\/experiences\/[^/]+\/preview$/);
  await expect(page.getByRole('heading', { level: 1, name: experienceTitle })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Draft' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-preview-source]')).toHaveAttribute(
    'data-preview-source',
    'draft',
  );
  await expect.poll(() => previewBlockTypes(page)).toEqual(['poll', 'welcome', 'content']);
  await expect(
    page.getByRole('heading', { level: 2, name: 'Updated after publish' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'New poll' })).toBeVisible();
  await expect(page.getByText('Draft v7')).toBeVisible();

  await expect(page.getByRole('button', { name: 'Published snapshot' })).toBeEnabled();
  await page.getByRole('button', { name: 'Published snapshot' }).click();
  await expect(page.locator('[data-preview-source]')).toHaveAttribute(
    'data-preview-source',
    'published',
  );
  await expect(page.getByText(/Viewing the published snapshot from revision 1/)).toBeVisible();
  await expect.poll(() => previewBlockTypes(page)).toEqual(['poll', 'welcome', 'content']);
  await expect(page.getByRole('heading', { level: 2, name: 'Welcome', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Content', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'New poll' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Updated after publish' })).toHaveCount(
    0,
  );

  expect(pageErrors).toEqual([]);
  // Visiting /signup while signed out probes /api/v1/auth/me and the browser
  // logs that expected 401 network response; no other console errors allowed.
  expect(
    consoleErrors.filter(
      (message) =>
        !message.includes('Failed to load resource: the server responded with a status of 401'),
    ),
  ).toEqual([]);
});
