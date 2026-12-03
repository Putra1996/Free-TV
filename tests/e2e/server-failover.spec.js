import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseM3U } from '../../lib/playlist.mjs';
import { resolveFfmpegBinary } from '../../lib/transcoder.mjs';

const fixtureDir = path.join(process.cwd(), 'artifacts/failover-media');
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
});

async function assertBackupPlaying(page) {
  await expect(page.locator('.playing-title h2')).toHaveText('JTV Surabaya HD (Oxygen Reg3)', { timeout: 12000 });
  await expect(page.locator('.alternate-source-pill.active')).toContainText('Oxygen Reg3');
  await expect.poll(() => page.locator('video').evaluate(video => video.currentTime), { timeout: 15000 }).toBeGreaterThan(0.3);
}

async function fulfillMedia(route, name) {
  if (!/^(index\.m3u8|segment_\d{3}\.ts)$/.test(name)) return route.fulfill({ status: 404 });
  return route.fulfill({ contentType: name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t', body: await readFile(path.join(fixtureDir, name)) });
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
