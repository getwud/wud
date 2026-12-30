import { test, expect } from '@playwright/test';

test.describe('Home Dashboard', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Username').fill('john');
    await page.getByLabel('Password', { exact: true }).fill('doe');
    await page.getByRole('button', { name: 'Login' }).click();
  });

  test('keeps dashboard status visible on a narrow phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    const cards = page.locator('.home-card');
    await expect(cards.nth(1).locator('.status-slot')).toBeInViewport({ ratio: 1 });
    for (const section of [page.locator('.hero-banner h1'), cards.first()]) {
      await expect(section).toBeInViewport({ ratio: 1 });
      expect(await section.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
  });

  test('should display dashboard tiles with counts', async ({ page }) => {
    const homeCard = page.locator('.home-card');
    await expect(homeCard.filter({ hasText: 'containers' })).toBeVisible();
    await expect(homeCard.filter({ hasText: 'triggers' })).toBeVisible();
    await expect(homeCard.filter({ hasText: 'watchers' })).toBeVisible();
    await expect(homeCard.filter({ hasText: 'registries' })).toBeVisible();

    // We expect some containers to be loaded by setup-test-containers.sh
    // The exact number might vary, but should be > 0.
    const containersText = await homeCard.filter({ hasText: 'containers' }).textContent();
    expect(containersText).toMatch(/\d+ containers/);

    // Check if the count is not 0
    const count = parseInt(containersText?.match(/(\d+)/)?.[1] || '0');
    expect(count).toBeGreaterThan(0);
  });
});
