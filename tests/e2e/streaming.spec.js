import { test, expect } from '@playwright/test';
import { installStreamFixtures, testPlaylist } from '../support/browser-fixtures.mjs';
import { mockOnlineProbes, seedLibrary } from '../support/library-fixtures.mjs';

test('global and per-channel quality preferences persist and reset explicitly', async ({ page }) => {
  await installStreamFixtures(page);
  await page.goto('/');
  await expect(page.locator('.channel-name')).toHaveCount(2);
  await page.getByRole('button', { name: 'Pengaturan', exact: true }).click();
  const global = page.getByRole('combobox', { name: 'Kualitas default untuk semua channel' });
  await global.selectOption('2160');
  await page.getByRole('combobox', { name: 'Kualitas Studio Alpha HD', exact: true }).selectOption('720');
  await page.getByRole('combobox', { name: 'Profil buffer global' }).selectOption('stable');
  await page.reload();
  await page.getByRole('button', { name: 'Pengaturan', exact: true }).click();
  await expect(global).toHaveValue('2160');
  await expect(page.getByRole('combobox', { name: 'Kualitas Studio Alpha HD', exact: true })).toHaveValue('720');
  await expect(page.getByRole('combobox', { name: 'Profil buffer global' })).toHaveValue('stable');
  await page.getByRole('button', { name: 'Terapkan ke semua', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('1 pengaturan kualitas khusus');
  await page.getByRole('dialog').getByRole('button', { name: 'Batal' }).click();
  await expect(page.getByRole('combobox', { name: 'Kualitas Studio Alpha HD', exact: true })).toHaveValue('720');
  await page.getByRole('button', { name: 'Terapkan ke semua', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Terapkan ke semua', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Kualitas Studio Alpha HD', exact: true })).toHaveValue('inherit');
  await page.screenshot({ path: 'artifacts/quality-settings-tested.png', fullPage: true, animations: 'disabled' });
});

test('plays an actual 3840×2160 fixture when 4K is selected', async ({ page }) => {
  const traffic = await installStreamFixtures(page, { quality: '2160', adaptive: false });
  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton Studio Alpha HD', exact: true }).click();
  await expect.poll(() => page.locator('video').evaluate(video => video.videoHeight), { timeout: 25000 }).toBe(2160);
  await expect.poll(() => page.locator('video').evaluate(video => video.readyState), { timeout: 15000 }).toBeGreaterThanOrEqual(3);
  expect(await page.locator('video').evaluate(video => video.videoWidth)).toBe(3840);
  expect(traffic.conversionRequests).toBe(0);
  expect(traffic.segments).toContain(2160);
  await page.getByRole('button', { name: 'Kualitas streaming', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Pengaturan kualitas streaming' })).toContainText('2160p');
  await page.screenshot({ path: 'artifacts/4k-native-tested.png', animations: 'disabled' });
});

test('changing quality preserves playback and requests no replacement player session', async ({ page }) => {
  const traffic = await installStreamFixtures(page, { quality: '720', adaptive: false });
  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton Studio Alpha HD', exact: true }).click();
  await expect.poll(() => page.locator('video').evaluate(video => video.videoHeight), { timeout: 20000 }).toBe(720);
  await expect.poll(() => page.locator('video').evaluate(video => video.currentTime), { timeout: 15000 }).toBeGreaterThan(0.2);
  const before = await page.locator('video').evaluate(video => ({ src: video.currentSrc, time: video.currentTime }));
  await page.getByRole('button', { name: 'Kualitas streaming', exact: true }).click();
  await page.getByRole('button', { name: 'Full HD · 1080p', exact: true }).click();
  await page.getByRole('button', { name: 'Terapkan ke channel', exact: true }).click();
  await expect(page.locator('.playback-quality-summary')).toContainText('Full HD');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Pengaturan kualitas streaming' })).toHaveCount(0);
  await expect.poll(() => page.locator('video').evaluate(video => video.videoHeight), { timeout: 22000 }).toBe(1080);
  const after = await page.locator('video').evaluate(video => ({ src: video.currentSrc, time: video.currentTime }));
  expect(after.src).toBe(before.src);
  expect(after.time).toBeGreaterThan(before.time);
  expect(traffic.sourceRequests).toBe(1);
  expect(traffic.conversionRequests).toBe(0);
  await page.getByRole('button', { name: 'Statistik streaming', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Statistik streaming' })).toContainText('1920 × 1080');
});

test('a 4K preference on an HD-only source displays actual HD without inventing pixels', async ({ page }) => {
  const traffic = await installStreamFixtures(page, { quality: '2160', adaptive: false, onlyHeight: 720 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton Studio Alpha HD', exact: true }).click();
  await expect.poll(() => page.locator('video').evaluate(video => video.videoHeight), { timeout: 20000 }).toBe(720);
  await expect(page.locator('.playback-quality-summary')).toContainText('Aktual 720p');
  await expect(page.locator('.playback-quality-summary')).toContainText('4K');
  await page.getByRole('button', { name: 'Kualitas streaming', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Pengaturan kualitas streaming' })).toContainText('Tidak ada peningkatan resolusi buatan');
  expect(traffic.conversionRequests).toBe(0);
});

test('rapid switching settles on the last channel and preserves volume', async ({ page }) => {
  const traffic = await installStreamFixtures(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton Studio Alpha HD', exact: true }).click();
  await expect.poll(() => page.locator('video').evaluate(video => video.readyState), { timeout: 20000 }).toBeGreaterThanOrEqual(3);
  await page.locator('video').evaluate(video => { video.volume = 0.25; video.muted = true; });
  const before = traffic.sourceRequests;
  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('.player-channel-item')];
    for (let i = 0; i < 30; i++) buttons[i % 2].click();
    buttons[1].click();
  });
  await expect(page.locator('.player-header-name')).toHaveText('Studio Beta HD');
  await expect.poll(() => page.locator('video').evaluate(video => video.readyState), { timeout: 15000 }).toBeGreaterThanOrEqual(3);
  expect(traffic.sourceRequests - before).toBeLessThanOrEqual(1);
  expect(await page.locator('video').evaluate(video => ({ volume: video.volume, muted: video.muted }))).toEqual({ volume: 0.25, muted: true });
});

test('quality controls fit mobile and exported diagnostics exclude source credentials', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installStreamFixtures(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton Studio Alpha HD', exact: true }).click();
  await expect.poll(() => page.locator('video').evaluate(video => video.videoHeight), { timeout: 20000 }).toBe(720);
  await page.getByRole('button', { name: 'Kualitas streaming', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Pengaturan kualitas streaming' });
  const rect = await panel.boundingBox();
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Semua channel', exact: true }).click();
  await page.getByRole('button', { name: 'HD · 720p', exact: true }).click();
  await page.getByRole('button', { name: 'Terapkan ke semua', exact: true }).click();
  await page.screenshot({ path: 'artifacts/mobile-quality-tested.png', animations: 'disabled' });
  await page.getByRole('button', { name: 'Tutup pengaturan kualitas', exact: true }).click();
  await page.getByRole('button', { name: 'Statistik streaming', exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Unduh diagnostik', exact: true }).click();
  const download = await downloaded;
  const stream = await download.createReadStream();
  let text = '';
  for await (const chunk of stream) text += chunk.toString();
  const diagnostics = JSON.parse(text);
  expect(diagnostics.version).toBe('2.0.0');
  expect(diagnostics.resolution).toBe('1280x720');
  expect(text).not.toContain('https://');
  expect(text).not.toContain('signature');
  expect(text).not.toContain('ownerId');
});

test('corrupted local settings do not crash the library', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('tivora.settings.v1', 'null');
    localStorage.setItem('tivora.favorites.v1', '{}');
    localStorage.setItem('tivora.history.v1', 'null');
    localStorage.setItem('tivora.channel-qualities.v2', '[]');
  });
  await seedLibrary(page, testPlaylist);
  await mockOnlineProbes(page);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('.channel-name')).toHaveCount(2);
  await page.getByRole('button', { name: 'Pengaturan', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Kualitas default untuk semua channel' })).toHaveValue('auto');
  expect(errors).toEqual([]);
});
