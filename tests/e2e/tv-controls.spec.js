import { test, expect } from '@playwright/test';
import { parseM3U } from '../../lib/playlist.mjs';
import { installStreamFixtures } from '../support/browser-fixtures.mjs';

async function startChannel(page, name = 'Studio Alpha HD') {
  await page.goto('/');
  await page.getByRole('button', { name: `Tonton ${name}`, exact: true }).first().click();
  const video = page.locator('video');
  await expect.poll(() => video.evaluate(element => element.videoWidth), { timeout: 25000 }).toBeGreaterThan(0);
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 20000 }).toBeGreaterThan(0.5);
  return video;
}

async function expectProgress(video, before) {
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 12000 }).toBeGreaterThan(before + 0.5);
  expect(await video.evaluate(element => element.paused)).toBe(false);
}

async function remoteKey(page, key, keyCode = 0) {
  await page.evaluate(({ key, keyCode }) => {
    const target = document.activeElement || document;
    target.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, which: keyCode, bubbles: true, cancelable: true }));
  }, { key, keyCode });
}

test.describe('touch playback', () => {
  test.use({ hasTouch: true });
  test('touching video or the audio overlay keeps playing; only explicit stop stops it', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const traffic = await installStreamFixtures(page);
    const video = await startChannel(page);
    let before = await video.evaluate(element => element.currentTime);
    await video.tap({ position: { x: 30, y: 60 } });
    await expectProgress(video, before);
    before = await video.evaluate(element => element.currentTime);
    await page.locator('.player-modal').tap({ position: { x: 2, y: 2 }, force: true });
    await expect(page.getByRole('dialog')).toBeVisible();
    await expectProgress(video, before);
    await page.locator('.player-tool-pill[title^="Mode Audio Saja"]').click();
    await expect(page.locator('.audio-only-overlay')).toBeVisible();
    before = await video.evaluate(element => element.currentTime);
    await page.locator('.audio-only-overlay').tap({ position: { x: 25, y: 25 } });
    await expectProgress(video, before);
    await page.getByRole('button', { name: 'Hentikan siaran', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Putar siaran', exact: true })).toBeVisible();
    expect(await video.evaluate(element => element.paused)).toBe(true);
    expect(await video.evaluate(element => element.getAttribute('src'))).toBeNull();
    const count = traffic.segments.length;
    await page.getByRole('button', { name: 'Putar siaran', exact: true }).click();
    await expect.poll(() => traffic.segments.length, { timeout: 12000 }).toBeGreaterThan(count);
    await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 20000 }).toBeGreaterThan(0.5);
    expect(await video.evaluate(element => element.paused)).toBe(false);
  });

  test('fullscreen fills the viewport and lets the viewer choose fit or crop-to-fill', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installStreamFixtures(page);
    const video = await startChannel(page);
    await page.getByRole('button', { name: 'Layar penuh', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Keluar layar penuh', exact: true })).toBeVisible();
    const stage = page.locator('.video-stage');
    const bounds = await stage.boundingBox();
    expect(bounds.x).toBeCloseTo(0, 0);
    expect(bounds.y).toBeCloseTo(0, 0);
    expect(bounds.width).toBeCloseTo(390, 0);
    expect(bounds.height).toBeCloseTo(844, 0);
    await expect.poll(() => video.evaluate(element => getComputedStyle(element).objectFit)).toBe('contain');
    await page.getByRole('button', { name: 'Isi layar', exact: true }).click();
    await expect.poll(() => video.evaluate(element => getComputedStyle(element).objectFit)).toBe('cover');
    await expect(page.getByRole('button', { name: 'Sesuaikan layar', exact: true })).toHaveAttribute('aria-pressed', 'true');
    let before = await video.evaluate(element => element.currentTime);
    await video.tap({ position: { x: 25, y: 100 } });
    await expectProgress(video, before);
    await page.getByRole('button', { name: 'Sesuaikan layar', exact: true }).click();
    await expect.poll(() => video.evaluate(element => getComputedStyle(element).objectFit)).toBe('contain');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Layar penuh', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  for (const mode of ['unavailable', 'denied']) test(`when native fullscreen is ${mode}, the fallback fills the browser viewport`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(mode => {
      Object.defineProperty(Element.prototype, 'requestFullscreen', { value: mode === 'denied' ? () => Promise.reject(new Error('Fullscreen denied')) : undefined, configurable: true });
      Object.defineProperty(Element.prototype, 'webkitRequestFullscreen', { value: undefined, configurable: true });
      Object.defineProperty(Element.prototype, 'webkitRequestFullScreen', { value: undefined, configurable: true });
    }, mode);
    await installStreamFixtures(page);
    const video = await startChannel(page);
    await page.getByRole('button', { name: 'Layar penuh', exact: true }).click();
    const stage = page.locator('.video-stage.is-viewport-fullscreen');
    await expect(stage).toBeVisible();
    const box = await stage.boundingBox();
    expect(box.x).toBeCloseTo(0, 0);
    expect(box.y).toBeCloseTo(0, 0);
    expect(box.width).toBeCloseTo(390, 0);
    expect(box.height).toBeCloseTo(844, 0);
    const control = await page.getByRole('button', { name: 'Keluar layar penuh', exact: true }).boundingBox();
    expect(control.x + control.width).toBeLessThanOrEqual(390);
    const before = await video.evaluate(element => element.currentTime);
    await video.tap({ position: { x: 25, y: 100 } });
    await expectProgress(video, before);
    await remoteKey(page, 'BrowserBack');
    await expect(stage).toHaveCount(0);
    await expect(page.getByRole('dialog')).toBeVisible();
  });
});

for (const { name, width, height } of [
  { name: 'small phone', width: 320, height: 568 },
  { name: 'landscape phone', width: 844, height: 390 },
  { name: 'TV-sized viewport', width: 1920, height: 1080 },
]) test(`fullscreen video and visible controls fit a ${name}`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await installStreamFixtures(page);
  await startChannel(page);
  await page.getByRole('button', { name: 'Layar penuh', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Keluar layar penuh', exact: true })).toBeVisible();
  const stage = await page.locator('.video-stage').boundingBox();
  expect(stage.x).toBeCloseTo(0, 0);
  expect(stage.y).toBeCloseTo(0, 0);
  expect(stage.width).toBeCloseTo(width, 0);
  expect(stage.height).toBeCloseTo(height, 0);
  for (const button of await page.locator('.video-controls button:visible').all()) {
    const bounds = await button.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
  }
});

test('stop during connection cancels the pending feed and Play reconnects', async ({ page }) => {
  const traffic = await installStreamFixtures(page);
  let release;
  let started;
  const requested = new Promise(resolve => { started = resolve; });
  let first = true;
  await page.route('**/api/play', async route => {
    if (!first) return route.fallback();
    first = false;
    started();
    await new Promise(resolve => { release = resolve; });
    try { await route.fulfill({ json: { streamUrl: '/__stream_fixture/master.m3u8', kind: 'hls', capabilities: {} } }); } catch { /* The deliberate stop aborted this request. */ }
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton Studio Alpha HD', exact: true }).first().click();
  await requested;
  await page.getByRole('button', { name: 'Hentikan siaran', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Putar siaran', exact: true })).toBeVisible();
  release();
  await page.waitForTimeout(300);
  const video = page.locator('video');
  expect(await video.evaluate(element => element.paused)).toBe(true);
  expect(traffic.segments).toHaveLength(0);
  await page.getByRole('button', { name: 'Putar siaran', exact: true }).click();
  await expect.poll(() => video.evaluate(element => element.videoWidth), { timeout: 20000 }).toBeGreaterThan(0);
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 20000 }).toBeGreaterThan(0.5);
});

test('TV remote arrows navigate controls, OK selects, CH keys switch and Back closes', async ({ page }) => {
  await page.addInitScript(() => {
    window.__registeredTvKeys = [];
    window.tizen = { tvinputdevice: { registerKey: name => window.__registeredTvKeys.push(name), unregisterKey: () => {} } };
  });
  await installStreamFixtures(page);
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => window.__registeredTvKeys)).toContain('ChannelUp');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator(':focus')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-tv-navigation', 'true');
  const search = page.getByRole('textbox', { name: 'Cari channel', exact: true });
  await search.fill('AlphaX');
  await search.press('ArrowLeft');
  await expect(search).toBeFocused();
  await search.press('Backspace');
  await expect(search).toHaveValue('AlphX');
  await search.fill('');
  const cards = page.locator('[data-channelplay]');
  await expect(cards).toHaveCount(2);
  await cards.first().focus();
  await remoteKey(page, 'Unidentified', 39);
  await expect(cards.nth(1)).toBeFocused();
  await remoteKey(page, 'Unidentified', 37);
  await remoteKey(page, 'Unidentified', 13);
  const video = page.locator('video');
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 20000 }).toBeGreaterThan(0.5);
  const title = page.locator('.playing-title h2');
  await expect(title).toHaveText('Studio Alpha HD');
  await page.getByRole('button', { name: 'Hentikan siaran', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('button', { name: 'Channel sebelumnya', exact: true })).toBeFocused();
  await expect(title).toHaveText('Studio Alpha HD');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('button', { name: 'Channel berikutnya', exact: true })).toBeFocused();
  await remoteKey(page, 'Select');
  await expect(title).toHaveText('Studio Beta HD');
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 20000 }).toBeGreaterThan(0.5);
  await remoteKey(page, 'ChannelDown');
  await expect(title).toHaveText('Studio Alpha HD');
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 20000 }).toBeGreaterThan(0.5);
  const slider = page.getByRole('slider', { name: 'Volume' });
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue('0.05');
  await page.keyboard.press('ArrowUp');
  await expect(slider).not.toBeFocused();
  await remoteKey(page, 'Unidentified', 50);
  await expect(page.locator('.video-zap-osd')).toBeVisible();
  await remoteKey(page, 'Unidentified', 13);
  await expect(title).toHaveText('Studio Beta HD');
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 20000 }).toBeGreaterThan(0.5);
  await remoteKey(page, 'MediaStop', 413);
  await expect(page.getByRole('button', { name: 'Putar siaran', exact: true })).toBeVisible();
  await remoteKey(page, 'MediaPlay', 415);
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 20000 }).toBeGreaterThan(0.5);
  await page.getByRole('button', { name: 'Kualitas streaming', exact: true }).click();
  await expect(page.locator('.quality-panel')).toBeVisible();
  await remoteKey(page, 'BrowserBack');
  await expect(page.locator('.quality-panel')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toBeVisible();
  const beforeBack = await video.evaluate(element => element.currentTime);
  await expectProgress(video, beforeBack);
  await remoteKey(page, 'Unidentified', 10009);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('national TVRI failover never selects a mislabeled regional feed', async ({ page }) => {
  const national = 'https://ott-balancer.tvri.go.id/live/eds/Nasional/hls/Nasional.m3u8';
  const regional = 'https://ott-balancer.tvri.go.id/live/eds/Jateng/hls/Jateng.m3u8';
  const backup = 'https://media.example/tvri-national-backup.m3u8';
  const playlist = { id: 'pl-tvri-identity', name: 'TVRI test', url: 'https://media.example/tvri.m3u', type: 'url', enabled: true, channels: parseM3U(`#EXTM3U\n#EXTINF:-1,TVRI Nasional\n${national}\n#EXTINF:-1,TVRI Nasional 2\n${regional}\n#EXTINF:-1,TVRI Nasional (Server 2)\n${backup}\n`).channels };
  // Reproduce an existing user's cached entry from before identity correction.
  const regionalId = playlist.channels[1].id;
  playlist.channels[1].name = 'TVRI Nasional 2';
  await installStreamFixtures(page, { playlist });
  await page.route('**/api/play', route => {
    if (route.request().postDataJSON().url === national) return route.fulfill({ status: 422, json: { error: 'Primary unavailable.' } });
    return route.fallback();
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Tonton TVRI Jawa Tengah', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(id => JSON.parse(localStorage.getItem('tivora.playlists.v1'))[0].channels.find(channel => channel.id === id)?.name, regionalId)).toBe('TVRI Jawa Tengah');
  await page.getByRole('button', { name: 'Tonton TVRI Nasional', exact: true }).first().click();
  await expect(page.locator('.playing-title h2')).toHaveText('TVRI Nasional (Server 2)', { timeout: 20000 });
  await expect.poll(() => page.locator('video').evaluate(video => video.videoWidth), { timeout: 20000 }).toBeGreaterThan(0);
  await expect(page.locator('.alternate-sources-row')).not.toContainText('Jawa Tengah');
});
