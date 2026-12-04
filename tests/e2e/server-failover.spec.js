import { test, expect } from '@playwright/test';
import { execFile, spawnSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseM3U } from '../../lib/playlist.mjs';
import { resolveFfmpegBinary } from '../../lib/transcoder.mjs';

const fixtureDir = path.join(process.cwd(), 'artifacts/failover-media');
const audioDir = path.join(process.cwd(), 'artifacts/failover-audio');
const primary = 'https://cdn1-reg2.mm.oxygen.id/hls/jtv/index.m3u8';
const backup = 'https://cdn1-reg3.mm.oxygen.id/hls/jtv/index.m3u8';
const text = `#EXTM3U\n#EXTINF:-1 group-title="TV Indonesia",JTV Surabaya HD (Oxygen)\n${primary}\n#EXTINF:-1 group-title="TV Indonesia",JTV Surabaya HD (Oxygen Reg3)\n${backup}\n`;
const fixture = { id: 'pl-failover-test', name: 'Failover Test', url: 'https://fixture.example/playlist.m3u', type: 'url', enabled: true, updatedAt: Date.now(), channels: parseM3U(text).channels, skipped: 0 };
const primaryMaster = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=640x360\nprimary-level.m3u8\n';
const blackout = '#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\n../bumper_hak_siar/loop.ts\n';

test.beforeAll(async () => {
  await mkdir(fixtureDir, { recursive: true });
  await promisify(execFile)(resolveFfmpegBinary(), [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=blue:size=640x360:rate=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '20',
    '-c:a', 'aac', '-b:a', '64k', '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0',
    '-hls_playlist_type', 'vod', '-hls_segment_filename', path.join(fixtureDir, 'segment_%03d.ts'),
    '-y', path.join(fixtureDir, 'index.m3u8'),
  ]);
  await mkdir(audioDir, { recursive: true });
  await promisify(execFile)(resolveFfmpegBinary(), [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '16', '-vn', '-c:a', 'aac', '-b:a', '64k', '-f', 'hls', '-hls_time', '2',
    '-hls_list_size', '0', '-hls_playlist_type', 'vod',
    '-hls_segment_filename', path.join(audioDir, 'segment_%03d.ts'), '-y', path.join(audioDir, 'index.m3u8'),
  ]);
});

async function assertBackupPlaying(page) {
  await expect(page.locator('.playing-title h2')).toHaveText('JTV Surabaya HD (Oxygen Reg3)', { timeout: 12000 });
  await expect(page.locator('.alternate-source-pill.active')).toContainText('Oxygen Reg3');
  await expect.poll(() => page.locator('video').evaluate(video => video.videoWidth), { timeout: 15000 }).toBeGreaterThan(0);
  await expect.poll(() => page.locator('video').evaluate(video => video.currentTime), { timeout: 15000 }).toBeGreaterThan(0.3);
  expect(await page.locator('video').evaluate(video => video.getVideoPlaybackQuality().totalVideoFrames)).toBeGreaterThan(0);
}

async function fulfillMedia(route, name, directory = fixtureDir, rewriteBase = '') {
  if (!/^(index\.m3u8|segment_\d{3}\.ts)$/.test(name)) return route.fulfill({ status: 404 });
  let body = await readFile(path.join(directory, name));
  if (rewriteBase && name.endsWith('.m3u8')) {
    // Native HLS cannot use hls.js's loader; the edge relay rewrites these paths.
    body = Buffer.from(body.toString().replace(/^(segment_\d{3}\.ts)$/gm, segment => `/api/relay?url=${encodeURIComponent(new URL(segment, rewriteBase).href)}`));
  }
  return route.fulfill({ contentType: name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t', body });
}

test('a rejected server-side level switches to an actual playable backup', async ({ page }) => {
  const requests = [];
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('**/api/playlist', route => route.fulfill({ json: fixture }));
  await page.route('**/api/probe', route => {
    const channels = route.request().postDataJSON()?.channels || [];
    return route.fulfill({ json: { ok: true, results: Object.fromEntries(channels.map(ch => [ch.id, 'online'])), networkBlockedIds: [] } });
  });
  await page.route('**/api/play/prewarm', route => route.fulfill({ json: { ok: true, warmed: 0 } }));
  await page.route('**/api/play', route => {
    const { url } = route.request().postDataJSON();
    requests.push(url);
    const streamUrl = url === primary ? '/__failover/primary.m3u8' : '/__failover/backup/index.m3u8';
    return route.fulfill({ json: { streamUrl, kind: 'hls', capabilities: { transcoding: false } } });
  });
  let blockedLevelLoads = 0;
  await page.route('**/__failover/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/__failover/primary.m3u8') return route.fulfill({ contentType: 'application/vnd.apple.mpegurl', body: primaryMaster });
    if (pathname === '/__failover/primary-level.m3u8') {
      blockedLevelLoads++;
      return route.fulfill({ status: 422, json: { error: 'Siaran sedang dibatasi hak siar oleh penyedia.' } });
    }
    return fulfillMedia(route, path.basename(pathname));
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton JTV Surabaya HD (Oxygen)', exact: true }).first().click();
  await assertBackupPlaying(page);
  expect(requests).toContain(primary);
  expect(requests).toContain(backup);
  expect(blockedLevelLoads).toBe(1);
  expect(pageErrors).toEqual([]);
});

test('the static bridge rejects a blackout level and plays the alternate without an unhandled rejection', async ({ page }) => {
  const pageErrors = [];
  let blockedLevelLoads = 0;
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    globalThis.__TIVORA_STATIC_HOST__ = true;
    globalThis.__TIVORA_EDGE_RELAY__ = true;
  });
  await page.route('**/katalog/*.m3u*', route => route.fulfill({ contentType: 'audio/x-mpegurl', body: text }));
  await page.route('**/api/relay?**', async route => {
    const relayUrl = new URL(route.request().url());
    const target = relayUrl.searchParams.get('url');
    if (relayUrl.searchParams.get('probe') === '1') return route.fulfill({ json: { ok: true, status: 'online' } });
    if (target === primary) return route.fulfill({ contentType: 'application/vnd.apple.mpegurl', body: primaryMaster });
    if (target === new URL('primary-level.m3u8', primary).href) {
      blockedLevelLoads++;
      return route.fulfill({ contentType: 'application/vnd.apple.mpegurl', body: blackout });
    }
    if (target?.startsWith('https://cdn1-reg3.mm.oxygen.id/hls/jtv/')) return fulfillMedia(route, path.basename(new URL(target).pathname));
    return route.fulfill({ status: 404 });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton JTV Surabaya HD (Oxygen)', exact: true }).first().click();
  await assertBackupPlaying(page);
  expect(blockedLevelLoads).toBe(1);
  expect(pageErrors).toEqual([]);
});

async function installHevcFixtures(page) {
  const encoders = spawnSync(resolveFfmpegBinary(), ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  test.skip(!/\blibx265\b/.test(`${encoders.stdout || ''}${encoders.stderr || ''}`), 'FFmpeg does not provide the optional HEVC test encoder.');
  const supportsHevc = await page.evaluate(() => {
    const codec = 'video/mp4; codecs="hvc1.1.6.L60.B0"';
    return MediaSource.isTypeSupported(codec) || Boolean(document.createElement('video').canPlayType(codec));
  });
  test.skip(supportsHevc, 'This scenario needs a browser without an HEVC decoder.');
  const hevcDir = path.join(process.cwd(), 'artifacts/failover-hevc');
  await mkdir(hevcDir, { recursive: true });
  await promisify(execFile)(resolveFfmpegBinary(), [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=purple:size=320x180:rate=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '18', '-c:v', 'libx265', '-preset', 'ultrafast',
    '-x265-params', 'pools=none:frame-threads=1:keyint=20:min-keyint=20:scenecut=0:log-level=error',
    '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k',
    '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', '-hls_playlist_type', 'vod',
    '-hls_segment_filename', path.join(hevcDir, 'segment_%03d.ts'), '-y', path.join(hevcDir, 'index.m3u8'),
  ]);
  const pageErrors = [];
  const primarySegments = [];
  const backupSegments = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    globalThis.__TIVORA_STATIC_HOST__ = true;
    globalThis.__TIVORA_EDGE_RELAY__ = true;
  });
  await page.route('**/katalog/*.m3u*', route => route.fulfill({ contentType: 'audio/x-mpegurl', body: text }));
  await page.route('**/api/relay?**', async route => {
    const relayUrl = new URL(route.request().url());
    const target = relayUrl.searchParams.get('url');
    if (relayUrl.searchParams.get('probe') === '1') return route.fulfill({ json: { ok: true, status: 'online' } });
    if (!target) return route.fulfill({ status: 404 });
    const upstream = new URL(target);
    const isPrimary = upstream.hostname === 'cdn1-reg2.mm.oxygen.id';
    const isBackup = upstream.hostname === 'cdn1-reg3.mm.oxygen.id';
    if (!isPrimary && !isBackup) return route.fulfill({ status: 404 });
    const name = path.basename(upstream.pathname);
    if (name.endsWith('.ts')) (isPrimary ? primarySegments : backupSegments).push(name);
    const rewriteBase = relayUrl.searchParams.get('rewrite') === '0' ? '' : target;
    return fulfillMedia(route, name, isPrimary ? hevcDir : fixtureDir, rewriteBase);
  });
  return { pageErrors, primarySegments, backupSegments };
}

test('unsupported HEVC video with advancing audio fails over to a decodable H.264 source', async ({ page }) => {
  const { pageErrors, primarySegments, backupSegments } = await installHevcFixtures(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton JTV Surabaya HD (Oxygen)', exact: true }).first().click();
  // The native fallback plays AAC and advances the clock despite having no video.
  await expect.poll(() => page.locator('video').evaluate(video => video.currentTime), { timeout: 15000 }).toBeGreaterThan(1);
  expect(await page.locator('video').evaluate(video => video.videoWidth)).toBe(0);
  await expect(page.locator('.video-live-label')).toHaveCount(0);
  await assertBackupPlaying(page);
  expect(primarySegments.length).toBeGreaterThan(0);
  expect(backupSegments.length).toBeGreaterThan(0);
  const before = await page.locator('video').evaluate(video => video.currentTime);
  await expect.poll(() => page.locator('video').evaluate(video => video.currentTime), { timeout: 5000 }).toBeGreaterThan(before + 0.3);
  expect(pageErrors).toEqual([]);
});


test('a later network failure retains the earlier codec explanation', async ({ page }) => {
  const { pageErrors, primarySegments } = await installHevcFixtures(page);
  await page.route('**/api/relay?**', route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('url') === backup && url.searchParams.get('probe') !== '1') {
      return route.fulfill({ status: 422, json: { error: 'Server cadangan tidak tersedia.' } });
    }
    return route.fallback();
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton JTV Surabaya HD (Oxygen)', exact: true }).first().click();
  await expect(page.locator('.playing-title h2')).toHaveText('JTV Surabaya HD (Oxygen Reg3)', { timeout: 25000 });
  await expect(page.locator('.error-state')).toContainText('Server sebelumnya: Video HEVC/H.265 tidak menghasilkan gambar', { timeout: 15000 });
  await expect(page.locator('.error-state')).toContainText('Server cadangan tidak tersedia.');
  expect(primarySegments.length).toBeGreaterThan(0);
  expect(pageErrors).toEqual([]);
});

test('Audio Saja keeps the audio-only fallback until video mode is requested again', async ({ page }) => {
  const { pageErrors, primarySegments, backupSegments } = await installHevcFixtures(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton JTV Surabaya HD (Oxygen)', exact: true }).first().click();
  const audioButton = page.getByRole('button', { name: 'Audio', exact: true });
  await audioButton.click();
  await expect(audioButton).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Mode Audio Hemat Daya')).toBeVisible();
  const video = page.locator('video');
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 15000 }).toBeGreaterThan(1);
  const initial = await video.evaluate(element => element.currentTime);
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 16000 }).toBeGreaterThan(initial + 11);
  expect(await video.evaluate(element => element.videoWidth)).toBe(0);
  await expect(page.locator('.playing-title h2')).toHaveText('JTV Surabaya HD (Oxygen)');
  expect(primarySegments.length).toBeGreaterThan(0);
  expect(backupSegments.length).toBe(0);
  await page.getByRole('button', { name: 'Tampilkan Video', exact: true }).click();
  await assertBackupPlaying(page);
  expect(backupSegments.length).toBeGreaterThan(0);
  expect(pageErrors).toEqual([]);
});

test('a genuine audio-only HLS station plays without a video frame', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    globalThis.__TIVORA_STATIC_HOST__ = true;
    globalThis.__TIVORA_EDGE_RELAY__ = true;
  });
  const audioSource = 'https://audio.example/live/index.m3u8';
  const playlist = `#EXTM3U\n#EXTINF:-1 group-title="Radio",Radio Uji\n${audioSource}\n`;
  await page.route('**/katalog/*.m3u*', route => route.fulfill({ contentType: 'audio/x-mpegurl', body: playlist }));
  await page.route('**/api/relay?**', async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('probe') === '1') return route.fulfill({ json: { ok: true, status: 'online' } });
    const target = url.searchParams.get('url');
    if (!target || new URL(target).hostname !== 'audio.example') return route.fulfill({ status: 404 });
    return fulfillMedia(route, path.basename(new URL(target).pathname), audioDir, url.searchParams.get('rewrite') === '0' ? '' : target);
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Tonton Radio Uji', exact: true }).first().click();
  const video = page.locator('video');
  await expect(page.locator('.video-live-label')).toBeVisible({ timeout: 15000 });
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 15000 }).toBeGreaterThan(11);
  expect(await video.evaluate(element => element.videoWidth)).toBe(0);
  await expect(page.locator('.error-state')).toHaveCount(0);
  await expect(page.locator('.playing-title h2')).toHaveText('Radio Uji');
  expect(pageErrors).toEqual([]);
});
