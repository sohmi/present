import { expect, test, type Page } from '@playwright/test';

const DRAFT_CARDS = 'ul[aria-label="Draft blocks"] > li';
const GOOD_IMAGE = 'https://img.example.test/photo.svg';
const BROKEN_IMAGE = 'https://img.example.test/broken.png';
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600" viewBox="0 0 1200 1600"><rect width="1200" height="1600" fill="#ff8800"/><circle cx="600" cy="800" r="300" fill="#0055aa"/></svg>`;

async function routeImages(page: Page): Promise<void> {
  await page.route('https://img.example.test/**', async (route) => {
    if (route.request().url().endsWith('/photo.svg')) {
      await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG });
    } else {
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'missing' });
    }
  });
}

async function expectFittedImage(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const image = document.querySelector(
      'img[data-testid="content-image"]',
    ) as HTMLImageElement | null;
    const rect = image?.getBoundingClientRect();
    return {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      documentHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
      image:
        image && rect
          ? {
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
              left: rect.left,
              width: rect.width,
              height: rect.height,
              naturalWidth: image.naturalWidth,
              naturalHeight: image.naturalHeight,
            }
          : null,
    };
  });
  expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.viewportWidth);
  expect(metrics.documentHeight).toBeLessThanOrEqual(metrics.viewportHeight);
  expect(metrics.image).not.toBeNull();
  expect(metrics.image?.naturalWidth).toBeGreaterThan(0);
  expect(metrics.image?.naturalHeight).toBeGreaterThan(0);
  expect(metrics.image?.width).toBeGreaterThan(0);
  expect(metrics.image?.height).toBeGreaterThan(0);
  expect(metrics.image?.top).toBeGreaterThanOrEqual(0);
  expect(metrics.image?.left).toBeGreaterThanOrEqual(0);
  expect(metrics.image?.right).toBeLessThanOrEqual(metrics.viewportWidth);
  expect(metrics.image?.bottom).toBeLessThanOrEqual(metrics.viewportHeight);
}

test('content block images render fitted on editor, phone, and present and hide when broken', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await routeImages(page);
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `playwright-image-${suffix}@example.com`;
  const experienceTitle = `Content image ${suffix}`;

  await page.goto('/signup');
  await page.getByLabel('Display name', { exact: true }).fill('Image Host');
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

  // First content block with a working http(s) image.
  await page.getByRole('button', { name: /^Add Content/ }).click();
  await expect(page.locator(DRAFT_CARDS)).toHaveCount(1);
  await page.getByLabel(/^Title/).fill('Photo slide');
  await page.getByLabel(/^Body/).fill('A tall image should fit inside the stage.');
  await page.getByLabel('Image URL').fill(GOOD_IMAGE);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Block changes saved.')).toBeVisible();
  const editorImage = page.getByRole('img', { name: 'Photo slide' });
  await expect(editorImage).toHaveAttribute('src', GOOD_IMAGE);
  await expect(editorImage).toHaveClass(/object-contain/);

  // Second content block points at a broken link and reports the failure in the editor.
  await page.getByRole('button', { name: /^Add Content/ }).click();
  await expect(page.locator(DRAFT_CARDS)).toHaveCount(2);
  await page.getByLabel(/^Title/).fill('Broken slide');
  await page.getByLabel(/^Body/).fill('The image should disappear here.');
  await page.getByLabel('Image URL').fill(BROKEN_IMAGE);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText("Couldn't load an image from this link")).toBeVisible();

  // Full preview shows the working image and the failure message for the broken link.
  await page.getByRole('link', { name: 'Preview' }).click();
  await expect(page).toHaveURL(/\/preview$/);
  await expect(page.getByRole('img', { name: 'Photo slide' })).toHaveClass(/object-contain/);
  await expect(page.getByText("Couldn't load an image from this link")).toBeVisible();

  await page.getByRole('link', { name: 'Back to editor' }).click();
  await expect(page).toHaveURL(/\/editor$/);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published revision 1.', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Back to dashboard' }).click();
  const publishedCard = page.locator('article').filter({
    has: page.getByRole('heading', { level: 3, name: experienceTitle }),
  });
  await publishedCard.getByRole('button', { name: 'Start session' }).click();
  await expect(page).toHaveURL(/\/sessions\/[^/]+\/control$/);
  const sessionId = decodeURIComponent(
    page.url().match(/\/sessions\/([^/]+)\/control$/)?.[1] ?? '',
  );
  const joinCode = ((await page.getByTestId('control-join-code').textContent()) ?? '').trim();
  const baseUrl = new URL(page.url()).origin;

  const presentPage = await page.context().newPage();
  await routeImages(presentPage);
  await presentPage.goto(`/sessions/${sessionId}/present`);
  await expect(presentPage.getByTestId('present-join-code')).toHaveText(joinCode);

  const phoneContext = await browser.newContext({
    baseURL: baseUrl,
    viewport: { width: 360, height: 640 },
  });
  const phone = await phoneContext.newPage();
  await routeImages(phone);
  await phone.goto(`/s/${joinCode}`);
  await phone.getByLabel('Display name', { exact: true }).fill('Asha');
  await phone.getByRole('button', { name: /join/i }).click();
  await expect(phone).toHaveURL(/\/participant$/);

  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(presentPage.getByRole('heading', { level: 2, name: 'Photo slide' })).toBeVisible();
  await expect(phone.getByRole('heading', { level: 2, name: 'Photo slide' })).toBeVisible();

  // Phone and present show the image fitted to the viewport without scrolling.
  await expect(phone.getByTestId('content-image')).toHaveClass(/object-contain/);
  await expect(presentPage.getByTestId('content-image')).toHaveClass(/object-contain/);
  await expectFittedImage(phone);
  await presentPage.setViewportSize({ width: 1280, height: 720 });
  await expectFittedImage(presentPage);
  await presentPage.setViewportSize({ width: 1920, height: 1080 });
  await expectFittedImage(presentPage);

  // Advancing to the broken content block hides the image on phones and present.
  await page.getByRole('button', { name: 'Next block' }).click();
  await expect(phone.getByRole('heading', { level: 2, name: 'Broken slide' })).toBeVisible();
  await expect(presentPage.getByRole('heading', { level: 2, name: 'Broken slide' })).toBeVisible();
  await expect(phone.getByTestId('content-image')).toHaveCount(0);
  await expect(presentPage.getByTestId('content-image')).toHaveCount(0);
  await expect(phone.getByText("Couldn't load an image from this link")).toHaveCount(0);
  await expect(presentPage.getByText("Couldn't load an image from this link")).toHaveCount(0);
  await expect(phone.getByText('The image should disappear here.')).toBeVisible();
  await expect(presentPage.getByText('The image should disappear here.')).toBeVisible();

  await phoneContext.close();
});
