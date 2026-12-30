import { test, expect } from '@playwright/test';

test.describe('Containers View', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Username').fill('john');
    await page.getByLabel('Password', { exact: true }).fill('doe');
    await page.getByRole('button', { name: 'Login' }).click();
    await page.locator('nav').getByRole('link', { name: 'Containers' }).click();
    await expect(page).toHaveURL(/\/containers/);
  });

  test('keeps mobile summaries unboxed and details accessible', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const summary = page.locator('.compact-summary').first();
    await expect(summary).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(summary).toHaveCSS('border-top-width', '0px');
    expect(await summary.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    const details = page.locator('.compact-details').first();
    await details.locator('summary').click();
    await expect(details.locator('dl')).toBeVisible();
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

  test('should display OCI image and update versions for floating-tag, rebuild, dedup, snoozed, and dialog views', async ({ page }) => {
    const haDigest =
      'sha256:7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f';
    const nginxDigest =
      'sha256:1234abcd5678ef901234abcd5678ef901234abcd5678ef901234abcd5678ef90';
    const vwDigest =
      'sha256:9f8e7d6c5b4a392817263544536271809f8e7d6c5b4a39281726354453627180';

    await page.route('**/api/events', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: ': keepalive\n\n',
      });
    });

    await page.route('**/api/containers/*/triggers', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    });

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
              digest: haDigest,
              created: '2026-11-20T12:00:00.000Z',
            },
            updateAvailable: true,
            updateKind: {
              kind: 'digest',
              localValue:
                'sha256:2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c',
              remoteValue: haDigest,
              semverDiff: 'patch',
            },
          },
          {
            id: 'nginx-rebuild-e2e',
            name: 'nginx',
            displayName: 'Nginx',
            displayIcon: 'mdi:docker',
            status: 'running',
            watcher: 'local',
            image: {
              id: 'sha256:aaaa111122223333444455556666777788889999aaaabbbbccccddddeeeeffff',
              registry: { name: 'hub', url: 'https://index.docker.io/v1/' },
              name: 'nginx',
              tag: { value: 'latest', semver: false },
              version: '1.27.3',
              digest: {
                watch: true,
                value:
                  'sha256:aaaa111122223333444455556666777788889999aaaabbbbccccddddeeeeffff',
              },
              architecture: 'amd64',
              os: 'linux',
              created: '2026-11-01T12:00:00.000Z',
            },
            result: {
              tag: 'latest',
              version: '1.27.3',
              digest: nginxDigest,
              created: '2026-11-19T12:00:00.000Z',
            },
            updateAvailable: true,
            updateKind: {
              kind: 'digest',
              localValue:
                'sha256:aaaa111122223333444455556666777788889999aaaabbbbccccddddeeeeffff',
              remoteValue: nginxDigest,
              semverDiff: 'rebuild',
            },
          },
          {
            id: 'traefik-dedup-e2e',
            name: 'traefik',
            displayName: 'Traefik',
            displayIcon: 'mdi:docker',
            status: 'running',
            watcher: 'local',
            image: {
              id: 'sha256:bbbb111122223333444455556666777788889999aaaabbbbccccddddeeeeffff',
              registry: { name: 'hub', url: 'https://index.docker.io/v1/' },
              name: 'traefik',
              tag: { value: 'v3.2.0-alpine', semver: true },
              version: '3.2.0',
              digest: { watch: false },
              architecture: 'amd64',
              os: 'linux',
              created: '2026-11-05T12:00:00.000Z',
            },
            result: {
              tag: 'v3.3.1-alpine',
              version: '3.3.1',
              created: '2026-11-18T12:00:00.000Z',
            },
            updateAvailable: true,
            updateKind: {
              kind: 'tag',
              localValue: 'v3.2.0-alpine',
              remoteValue: 'v3.3.1-alpine',
              semverDiff: 'minor',
            },
          },
          {
            id: 'vaultwarden-snoozed-e2e',
            name: 'vaultwarden',
            displayName: 'Vaultwarden',
            displayIcon: 'mdi:docker',
            status: 'running',
            watcher: 'local',
            image: {
              id: 'sha256:cccc111122223333444455556666777788889999aaaabbbbccccddddeeeeffff',
              registry: { name: 'hub', url: 'https://index.docker.io/v1/' },
              name: 'vaultwarden/server',
              tag: { value: 'latest', semver: false },
              version: '1.32.7',
              digest: {
                watch: true,
                value:
                  'sha256:cccc111122223333444455556666777788889999aaaabbbbccccddddeeeeffff',
              },
              architecture: 'amd64',
              os: 'linux',
              created: '2026-11-02T12:00:00.000Z',
            },
            result: {
              tag: 'latest',
              version: '1.33.0',
              digest: vwDigest,
              created: '2026-11-17T12:00:00.000Z',
            },
            updateAvailable: false,
            isSnoozed: true,
            snoozedVersion: vwDigest,
            updateKind: {
              kind: 'digest',
              localValue:
                'sha256:cccc111122223333444455556666777788889999aaaabbbbccccddddeeeeffff',
              remoteValue: vwDigest,
              semverDiff: 'minor',
            },
          },
        ]),
      });
    });

    await page.reload();
    await expect(page).toHaveURL(/\/containers/);

    const tableRows = page.locator('.v-data-table tbody tr');
    await expect(tableRows).toHaveCount(4, { timeout: 10000 });

    // 1. Floating-tag digest release bump + tooltip with full digest
    const haRow = tableRows.filter({ hasText: 'Home Assistant' });
    await expect(haRow).toBeVisible();
    await expect(haRow.locator('.v-chip', { hasText: 'stable' })).toBeVisible();
    await expect(haRow.getByTestId('current-version-subtext')).toHaveText('2026.11.2');
    const haUpdateChip = haRow.locator('.v-chip', { hasText: '2026.11.3' });
    await expect(haUpdateChip).toBeVisible();
    await expect(haRow.getByTestId('update-version-subtext')).toHaveText('sha256:7e8f9a0b');
    await haUpdateChip.hover();
    await expect(
      page.locator('.v-overlay__content', { hasText: `2026.11.3 (${haDigest}) — click to copy` }),
    ).toBeVisible();

    // 2. Same-version digest rebuild + tooltip
    const nginxRow = tableRows.filter({ hasText: 'Nginx' });
    await expect(nginxRow).toBeVisible();
    await expect(nginxRow.locator('.v-chip', { hasText: 'latest' })).toBeVisible();
    await expect(nginxRow.getByTestId('current-version-subtext')).toHaveText('1.27.3');
    const nginxUpdateChip = nginxRow.locator('.v-chip', { hasText: '1.27.3' });
    await expect(nginxUpdateChip).toBeVisible();
    await expect(nginxRow.getByTestId('update-version-subtext')).toHaveText(
      'rebuild · sha256:1234abcd',
    );
    await nginxUpdateChip.hover();
    await expect(
      page.locator('.v-overlay__content', {
        hasText: `Same version rebuilt (${nginxDigest}) — click to copy`,
      }),
    ).toBeVisible();

    // 3. Deduplicated flavor tag (no redundant subtext)
    const traefikRow = tableRows.filter({ hasText: 'Traefik' });
    await expect(traefikRow).toBeVisible();
    await expect(traefikRow.locator('.v-chip', { hasText: 'v3.2.0-alpine' })).toBeVisible();
    await expect(traefikRow.locator('.v-chip', { hasText: 'v3.3.1-alpine' })).toBeVisible();
    await expect(traefikRow.getByTestId('current-version-subtext')).toHaveCount(0);
    await expect(traefikRow.getByTestId('update-version-subtext')).toHaveCount(0);

    // 4. Snoozed digest update shows human-readable OCI version instead of raw digest
    const vwRow = tableRows.filter({ hasText: 'Vaultwarden' });
    await expect(vwRow).toBeVisible();
    await expect(vwRow.getByTestId('current-version-subtext')).toHaveText('1.32.7');
    await expect(vwRow.locator('.v-chip', { hasText: 'Snoozed (1.33.0)' })).toBeVisible();

    // 5. Single-container update dialog displays inline OCI versions (release bump & rebuild)
    await haRow.getByRole('button', { name: 'Actions' }).click();
    await page.locator('.v-overlay .v-list-item').filter({ hasText: 'Update container' }).click();
    const updateDialog = page.locator('.v-dialog');
    await expect(updateDialog).toBeVisible();
    await expect(updateDialog).toContainText('stable (2026.11.2)');
    await expect(updateDialog).toContainText('2026.11.3');
    await updateDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(updateDialog).not.toBeVisible();

    await nginxRow.getByRole('button', { name: 'Actions' }).click();
    await page.locator('.v-overlay .v-list-item').filter({ hasText: 'Update container' }).click();
    await expect(updateDialog).toBeVisible();
    await expect(updateDialog).toContainText('latest (1.27.3)');
    await expect(updateDialog).toContainText('1.27.3 (rebuild)');
    await updateDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(updateDialog).not.toBeVisible();

    // 6. Search filters by OCI version
    const searchInput = page.getByPlaceholder('Filter containers...');
    await searchInput.fill('2026.11.3');
    await expect(tableRows).toHaveCount(1);
    await expect(tableRows.first()).toContainText('Home Assistant');
  });

  test('should provide 1-click upstream source link in table actions and quick-links strip in detail drawer', async ({ page }) => {
    await page.route('**/api/events', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: ': keepalive\n\n',
      });
    });

    await page.route('**/api/containers/*/triggers', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    });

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
            id: 'wud-links-e2e',
            name: 'wud',
            displayName: 'WUD',
            displayIcon: 'mdi:docker',
            status: 'running',
            watcher: 'local',
            upstreamUrl: 'https://github.com/getwud/wud',
            documentationUrl: 'https://getwud.github.io/wud/',
            changelogUrl: 'https://github.com/getwud/wud/releases',
            image: {
              id: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
              registry: { name: 'ghcr', url: 'https://ghcr.io' },
              name: 'getwud/wud',
              tag: { value: '9.10.0', semver: true },
              digest: { watch: false },
              architecture: 'amd64',
              os: 'linux',
              created: '2026-11-10T12:00:00.000Z',
            },
            result: {
              tag: '9.10.0',
            },
            updateAvailable: false,
            updateKind: { kind: 'unknown' },
          },
          {
            id: 'bare-container-e2e',
            name: 'bare',
            displayName: 'Bare Service',
            displayIcon: 'mdi:docker',
            status: 'running',
            watcher: 'local',
            image: {
              id: 'sha256:2222222222222222222222222222222222222222222222222222222222222222',
              registry: { name: 'hub', url: 'https://registry-1.docker.io/v2' },
              name: 'custom/bare',
              tag: { value: '1.0.0', semver: true },
              digest: { watch: false },
              architecture: 'amd64',
              os: 'linux',
              created: '2026-11-01T12:00:00.000Z',
            },
            updateAvailable: false,
            updateKind: { kind: 'unknown' },
          },
        ]),
      });
    });

    await page.reload();
    await expect(page).toHaveURL(/\/containers/);

    const tableRows = page.locator('.v-data-table tbody tr');
    await expect(tableRows).toHaveCount(2, { timeout: 10000 });

    const wudRow = tableRows.filter({ hasText: 'WUD' });
    const bareRow = tableRows.filter({ hasText: 'Bare Service' });

    // 1. Inline 1-click source link visible even when updateAvailable is false
    const sourceBtn = wudRow.getByTestId('source-link-btn');
    await expect(sourceBtn).toBeVisible();
    await expect(sourceBtn).toHaveAttribute('href', 'https://github.com/getwud/wud');
    await expect(sourceBtn).toHaveAttribute('target', '_blank');
    await expect(sourceBtn).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(sourceBtn).toHaveAttribute('aria-label', 'View source code for WUD');

    // Tooltip shows host/path
    await sourceBtn.hover();
    await expect(
      page.locator('.v-overlay__content', { hasText: 'Source code · github.com/getwud/wud' }),
    ).toBeVisible();

    // Absent when upstreamUrl is unset
    await expect(bareRow.getByTestId('source-link-btn')).toHaveCount(0);

    // Clicking source link does not open the detail drawer (@click.stop)
    await sourceBtn.evaluate((el) => {
      el.addEventListener('click', (e) => e.preventDefault(), { once: true });
    });
    await sourceBtn.click();
    await expect(page.getByTestId('drawer-quick-links')).toHaveCount(0);

    // 2. Clicking row opens drawer with quick-links strip immediately visible
    await wudRow.locator('td').nth(1).click();
    const quickLinks = page.getByTestId('drawer-quick-links');
    await expect(quickLinks).toBeVisible();
    await expect(quickLinks.getByTestId('drawer-source-link')).toHaveAttribute(
      'href',
      'https://github.com/getwud/wud',
    );
    await expect(quickLinks.getByTestId('drawer-changelog-link')).toHaveAttribute(
      'href',
      'https://github.com/getwud/wud/releases',
    );
    await expect(quickLinks.getByTestId('drawer-docs-link')).toHaveAttribute(
      'href',
      'https://getwud.github.io/wud/',
    );
  });
});
