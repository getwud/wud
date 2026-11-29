import { test, expect } from '@playwright/test';

test.describe('Containers View', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Username').fill('john');
    await page.getByLabel('Password', { exact: true }).fill('doe');
    await page.getByRole('button', { name: 'Login' }).click();
    await page.locator('nav').getByRole('link', { name: 'Containers' }).click();
  });

  test('should list containers', async ({ page }) => {
    // Wait for containers to load in v-data-table
    const rows = page.locator('.v-data-table tbody tr');
    await expect(rows.first()).toBeVisible({ timeout: 10000 });

    const count = await rows.count();
    expect(count).toBeGreaterThan(0);
  });

  test('should filter by update available', async ({ page }) => {
    const rows = page.locator('.v-data-table tbody tr');
    await expect(rows.first()).toBeVisible({ timeout: 10000 });
    const initialCount = await rows.count();

    // Toggle Update Available switch
    const switchEl = page.locator('.switch-compact').filter({ hasText: 'Update available' });
    await switchEl.click();
    await page.waitForTimeout(500);

    const filteredCount = await rows.count();
    expect(filteredCount).toBeGreaterThan(0);
    expect(filteredCount).toBeLessThanOrEqual(initialCount);
  });

  test('should filter by Registry', async ({ page }) => {
    const rows = page.locator('.v-data-table tbody tr');
    await expect(rows.first()).toBeVisible({ timeout: 10000 });

    // Open Registry dropdown
    const select = page.locator('.v-select').filter({ hasText: 'Registry' });
    await select.click();

    // Select the first available registry option
    const option = page.locator('.v-overlay .v-list-item').first();
    await expect(option).toBeVisible();
    await option.click();

    await page.waitForTimeout(500);

    const count = await rows.count();
    expect(count).toBeGreaterThan(0);
  });

  test('should display OCI image and update versions for floating-tag digest containers', async ({ page }) => {
    const fullDigest =
      'sha256:7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f';
    await page.route('**/api/containers', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 'ha-stable-e2e',
            name: 'homeassistant',
            displayName: 'Home Assistant',
            displayIcon: 'mdi:docker',
            status: 'running',
            watcher: 'local',
            image: {
              id: 'sha256:2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c',
              registry: { name: 'ghcr', url: 'https://ghcr.io' },
              name: 'home-assistant/home-assistant',
              tag: { value: 'stable', semver: false },
              version: '2026.11.2',
              digest: {
                watch: true,
                value:
                  'sha256:2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c',
              },
              architecture: 'amd64',
              os: 'linux',
              created: '2026-11-10T12:00:00.000Z',
            },
            result: {
              tag: 'stable',
              version: '2026.11.3',
              digest: fullDigest,
              created: '2026-11-20T12:00:00.000Z',
            },
            updateAvailable: true,
            updateKind: {
              kind: 'digest',
              localValue:
                'sha256:2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c',
              remoteValue: fullDigest,
              semverDiff: 'patch',
            },
          },
        ]),
      });
    });

    await page.reload();
    const row = page.locator('.v-data-table tbody tr').filter({ hasText: 'Home Assistant' });
    await expect(row).toBeVisible({ timeout: 10000 });
    await expect(row).toContainText('stable');
    await expect(row.getByTestId('current-version-subtext')).toHaveText('2026.11.2');
    await expect(row).toContainText('2026.11.3');
    await expect(row.getByTestId('update-version-subtext')).toHaveText('sha256:7e8f9a0b');
  });
});
