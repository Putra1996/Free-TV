import { test, expect } from '@playwright/test';
import { installStreamFixtures } from '../support/browser-fixtures.mjs';

test('buffered playback survives a brief offline period and clears its offline notice', async ({ page }) => {
  await installStreamFixtures(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Mulai menonton', exact: true }).click();
  await expect.poll(() => page.locator('video').evaluate(video => video.readyState), { timeout: 20000 }).toBeGreaterThanOrEqual(3);
  const before = await page.locator('video').evaluate(video => video.currentTime);
  await page.context().setOffline(true);
  await expect(page.locator('.program-note')).toContainText('Koneksi terputus');
  await page.context().setOffline(false);
  await expect(page.locator('.program-note')).not.toContainText('Koneksi terputus');
  await expect.poll(() => page.locator('video').evaluate(video => video.currentTime)).toBeGreaterThan(before + 0.5);
  await expect(page.locator('.error-state')).toHaveCount(0);
});

test('temporary segment failures recover without spawning a conversion job', async ({ page }) => {
  test.setTimeout(60000);
  const traffic = await installStreamFixtures(page, { live: true });
  await page.goto('/');
  await page.getByRole('button', { name: 'Mulai menonton', exact: true }).click();
  await expect.poll(() => page.locator('video').evaluate(video => video.currentTime), { timeout: 20000 }).toBeGreaterThan(0.5);
  traffic.failSegments = true;
  await expect(page.locator('.video-state')).toBeVisible({ timeout: 20000 });
  const time = await page.locator('video').evaluate(video => video.currentTime);
  traffic.failSegments = false;
  await expect.poll(() => page.locator('video').evaluate(video => video.currentTime), { timeout: 25000 }).toBeGreaterThan(time + 1);
  await expect(page.locator('.error-state')).toHaveCount(0);
  expect(traffic.conversionRequests).toBe(0);
  await page.getByRole('button', { name: 'Statistik streaming', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Statistik streaming' })).toBeVisible();
});
