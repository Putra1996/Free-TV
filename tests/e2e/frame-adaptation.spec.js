import { test, expect } from '@playwright/test';
import { installStreamFixtures } from '../support/browser-fixtures.mjs';

test('injected frame pressure lowers a native rendition without changing the saved 4K preference', async ({ page }) => {
  test.setTimeout(60000);
  const traffic = await installStreamFixtures(page, { quality: '2160', adaptive: false });
  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton Studio Alpha HD', exact: true }).click();
  await expect.poll(() => page.locator('video').evaluate(video => video.videoHeight), { timeout: 20000 }).toBe(2160);
  await page.getByRole('button', { name: 'Kualitas streaming', exact: true }).click();
  await page.getByRole('switch', { name: 'Adaptif di pemutar', exact: true }).click();
  await page.getByRole('button', { name: 'Tutup pengaturan kualitas', exact: true }).click();
  await page.locator('.video-stage').evaluate(element => element.scrollIntoView({ block: 'center' }));
  // Deliberate, isolated failure injection. The stream pixels themselves remain real HLS.
  await page.locator('video').evaluate(video => {
    const started = performance.now();
    video.getVideoPlaybackQuality = () => {
      const frames = Math.floor((performance.now() - started) / 1000 * 30);
      return { totalVideoFrames: frames, droppedVideoFrames: Math.floor(frames * 0.6), corruptedVideoFrames: 0, creationTime: performance.now() };
    };
  });
  await expect(page.getByRole('dialog').getByText(/Mode adaptif menyesuaikan/).first()).toBeVisible({ timeout: 16000 });
  await expect.poll(() => page.locator('video').evaluate(video => video.videoHeight), { timeout: 23000 }).toBe(1080);
  const changedAt = await page.locator('video').evaluate(video => video.currentTime);
  await expect.poll(() => page.locator('video').evaluate(video => video.currentTime), { timeout: 12000 }).toBeGreaterThan(changedAt + 0.3);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tivora.settings.v1')).quality)).toBe('2160');
  await expect(page.locator('.playback-quality-summary')).toContainText('4K');
  expect(traffic.sourceRequests).toBe(1);
  expect(traffic.conversionRequests).toBe(0);
});
