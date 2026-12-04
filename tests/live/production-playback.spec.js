import { test, expect } from '@playwright/test';

const primaryName = 'Trans TV HD';
const primaryUrl = 'https://live.cnnindonesia.com/transtv/smil:transtv/playlist.m3u8';

async function openChannel(page, search, name) {
  // Exercise the real deployed application and catalog, with no mocked media.
  await page.addInitScript(() => {
    localStorage.setItem('tivora.settings.v1', JSON.stringify({ autoplay: true, muted: true, quality: 'auto' }));
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('textbox', { name: 'Cari channel', exact: true }).fill(search);
  const channel = page.getByRole('button', { name: `Tonton ${name}`, exact: true }).first();
  await expect(channel).toBeVisible({ timeout: 45000 });
  await channel.click();
}

function observeRelayedMedia(page) {
  const segments = [];
  page.on('response', response => {
    try {
      const url = new URL(response.url());
      if (url.pathname !== '/api/relay' || url.searchParams.get('probe') === '1' || !response.ok()) return;
      const target = url.searchParams.get('url') || '';
      if (/\.(?:ts|m4s)(?:\?|$)/i.test(target)) segments.push(new URL(target).hostname);
    } catch { /* Ignore unrelated or malformed responses. */ }
  });
  return segments;
}

async function expectPlaying(page, segments) {
  const video = page.locator('video');
  await expect(video).toBeVisible({ timeout: 45000 });
  await expect.poll(() => video.evaluate(element => element.videoWidth), { timeout: 45000 }).toBeGreaterThan(0);
  const before = await video.evaluate(element => element.currentTime);
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 30000 }).toBeGreaterThan(before + 1);
  const details = await video.evaluate(element => ({
    width: element.videoWidth,
    height: element.videoHeight,
    paused: element.paused,
    frames: element.getVideoPlaybackQuality().totalVideoFrames,
  }));
  expect(details.paused).toBe(false);
  expect(details.frames).toBeGreaterThan(0);
  expect(segments.length).toBeGreaterThan(0);
  const source = await page.locator('.playing-title h2').innerText();
  console.log(`Live playback: ${source}, ${details.width}x${details.height}, ${details.frames} decoded frames, ${segments.length} relayed segments.`);
}

test('a real Trans TV feed decodes and advances through the deployed relay', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const segments = observeRelayedMedia(page);
  await openChannel(page, 'Trans TV', primaryName);
  await expectPlaying(page, segments);
  expect(errors).toEqual([]);
});

test('a forced primary failure switches to a real live Trans TV backup', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const segments = observeRelayedMedia(page);
  let rejected = 0;
  await page.route('**/api/relay?**', route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('url') === primaryUrl && url.searchParams.get('probe') !== '1') {
      rejected++;
      return route.fulfill({ status: 422, json: { error: 'Synthetic primary failure for live failover verification.' } });
    }
    return route.continue();
  });
  await openChannel(page, 'Trans TV', primaryName);
  const activeTitle = page.locator('.playing-title h2');
  await expect(activeTitle).toBeVisible({ timeout: 45000 });
  await expect(activeTitle).not.toHaveText(primaryName, { timeout: 45000 });
  await expect(activeTitle).toContainText('Trans TV');
  await expectPlaying(page, segments);
  expect(rejected).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('a real SCTV feed decodes when HEVC is supported by the browser', async ({ page }) => {
  const supportsHevc = await page.evaluate(() => {
    const type = 'video/mp4; codecs="hvc1.1.6.L93.B0"';
    return MediaSource.isTypeSupported(type) || Boolean(document.createElement('video').canPlayType(type));
  });
  test.skip(!supportsHevc, 'This browser does not advertise HEVC support; the SCTV Oxygen feed currently uses HEVC.');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const segments = observeRelayedMedia(page);
  await openChannel(page, 'SCTV', 'SCTV HD (Oxygen Reg2)');
  await expectPlaying(page, segments);
  expect(errors).toEqual([]);
});
