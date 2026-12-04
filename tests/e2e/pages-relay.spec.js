import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseM3U } from '../../lib/playlist.mjs';
import { resolveFfmpegBinary } from '../../lib/transcoder.mjs';
import { mediaDirectory } from '../support/generate-media.mjs';
import { seedLibrary } from '../support/library-fixtures.mjs';

const pagesOrigin = 'https://putra1996.github.io';
const pagesUrl = `${pagesOrigin}/Free-TV/`;
const relay = 'https://free-tv-seven.vercel.app/api/relay';
const source = 'https://op-fixture.dens.tv/h/live/index.m3u8';
const channelName = 'Fixture Nasional HD';
const playlistText = `#EXTM3U\n#EXTINF:-1 group-title="TV Indonesia",${channelName}\n${source}\n`;
const fixture = { id: 'pl-pages-relay', name: 'Pages Relay Fixture', url: 'https://fixture.example/playlist.m3u', type: 'url', enabled: true, updatedAt: Date.now(), channels: parseM3U(playlistText).channels };
const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-final-url, content-length' };

// Serve the actual Pages entry point and built bundle under its real
// origin, so runtime scoping, CORS and localStorage behave as they do on Pages.
async function installPages(page, { blockDirect = false, playlist = fixture } = {}) {
  await seedLibrary(page, playlist);
  await page.addInitScript(() => {
    localStorage.setItem('tivora.settings.v1', JSON.stringify({ quality: 'auto', adaptive: false, muted: true, autoplay: true }));
  });
  await page.route(`${pagesOrigin}/Free-TV/**`, async route => {
    const url = new URL(route.request().url());
    const relative = decodeURIComponent(url.pathname.slice('/Free-TV/'.length)) || 'index.html';
    const file = path.resolve(process.cwd(), relative);
    if (!file.startsWith(`${process.cwd()}${path.sep}`)) return route.fulfill({ status: 403 });
    try { return await route.fulfill({ path: file }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  const requests = { direct: [], relayed: [], publicGateways: [], errors: [] };
  page.on('pageerror', error => requests.errors.push(error.message));
  const serveMedia = async (route, target, viaRelay = false) => {
    const name = path.posix.basename(new URL(target).pathname);
    if (!/^(?:index\.m3u8|segment_\d{3}\.ts)$/.test(name)) return route.fulfill({ status: 404, headers: cors });
    const body = await readFile(path.join(mediaDirectory, '480', name));
    return route.fulfill({
      contentType: name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
      headers: { ...cors, ...(viaRelay ? { 'x-final-url': target } : {}) },
      body,
    });
  };
  await page.route('https://op-fixture.dens.tv/**', route => {
    requests.direct.push(route.request().url());
    if (blockDirect) return route.abort('failed');
    return serveMedia(route, route.request().url());
  });
  await page.route(`${relay}?**`, route => {
    const url = new URL(route.request().url());
    requests.relayed.push(url);
    const target = url.searchParams.get('url');
    if (!target || !target.startsWith('https://op-fixture.dens.tv/')) return route.fulfill({ status: 404, headers: cors });
    if (url.searchParams.get('probe') === '1') return route.fulfill({ json: { ok: true, status: 'online' }, headers: cors });
    return serveMedia(route, target, true);
  });
  await page.route('https://api.allorigins.win/**', route => {
    requests.publicGateways.push(route.request().url());
    return route.fulfill({ status: 503, headers: cors, body: '' });
  });
  return requests;
}

async function playFixture(page, name = channelName) {
  await page.getByRole('button', { name: `Tonton ${name}`, exact: true }).click();
  await expect.poll(() => page.locator('video').evaluate(video => video.videoWidth), { timeout: 20000 }).toBeGreaterThan(0);
  await expect.poll(() => page.locator('video').evaluate(video => video.currentTime), { timeout: 15000 }).toBeGreaterThan(0.4);
  expect(await page.locator('video').evaluate(video => video.getVideoPlaybackQuality().totalVideoFrames)).toBeGreaterThan(0);
}

test('Pages plays a CORS-accessible source directly without using Vercel', async ({ page }) => {
  const requests = await installPages(page);
  await page.goto(pagesUrl);
  await playFixture(page);
  expect(requests.direct.some(url => url.includes('segment_'))).toBe(true);
  expect(requests.relayed).toHaveLength(0);
  expect(requests.errors).toEqual([]);
});

test('Pages avoids automatic relay probes, then plays blocked media through Vercel', async ({ page }) => {
  const requests = await installPages(page, { blockDirect: true });
  await page.goto(pagesUrl);
  await expect.poll(() => requests.direct.length, { timeout: 6000 }).toBeGreaterThan(0);
  expect(requests.relayed).toHaveLength(0);
  await playFixture(page);
  expect(requests.relayed.some(url => url.searchParams.get('url') === source)).toBe(true);
  expect(requests.relayed.some(url => /segment_\d+\.ts/.test(url.searchParams.get('url') || ''))).toBe(true);
  expect(requests.relayed.every(url => url.searchParams.get('probe') !== '1')).toBe(true);
  expect(requests.errors).toEqual([]);
});

test('Pages relay preference explains transfer and persists after being switched off', async ({ page }) => {
  const requests = await installPages(page, { blockDirect: true });
  await page.goto(pagesUrl);
  await page.getByRole('button', { name: 'Pengaturan', exact: true }).click();
  const relaySwitch = page.getByRole('switch', { name: 'Gunakan relay Vercel di GitHub Pages' });
  await expect(relaySwitch).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText(/Video yang lewat relay memakai kuota transfer Vercel/)).toBeVisible();
  await expect(page.getByText(/URL sumber dan header ke relay Vercel aplikasi/)).toBeVisible();
  await relaySwitch.click();
  await expect(relaySwitch).toHaveAttribute('aria-checked', 'false');
  expect(await page.evaluate(() => localStorage.getItem('tivora.pages-relay-enabled.v1'))).toBe('0');
  await page.reload();
  await page.getByRole('button', { name: 'Pengaturan', exact: true }).click();
  await expect(relaySwitch).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('button', { name: 'Beranda', exact: true }).first().click();
  await page.getByRole('button', { name: `Tonton ${channelName}`, exact: true }).click();
  await expect.poll(() => requests.publicGateways.length, { timeout: 15000 }).toBeGreaterThan(0);
  expect(requests.relayed).toHaveLength(0);
  expect(requests.errors).toEqual([]);
});

async function installDashPages(page, { allowDirectManifest = false, allowDirectMedia = false } = {}) {
  const dashDir = path.join(process.cwd(), 'artifacts/pages-dash-fixture');
  await mkdir(dashDir, { recursive: true });
  await promisify(execFile)(resolveFfmpegBinary(), [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=blue:size=640x360:rate=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '12', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '20', '-threads', '1',
    '-c:a', 'aac', '-b:a', '64k', '-f', 'dash', '-seg_duration', '2', '-use_template', '1', '-use_timeline', '1',
    '-y', path.join(dashDir, 'index.mpd'),
  ]);
  const dashSource = 'https://op-fixture.dens.tv/dash/index.mpd';
  const name = 'Fixture DASH Nasional';
  const dashPlaylist = { ...fixture, id: 'pl-pages-dash', channels: parseM3U(`#EXTM3U\n#EXTINF:-1 group-title="TV Indonesia",${name}\n${dashSource}\n`).channels };
  const requests = await installPages(page, { playlist: dashPlaylist });
  await page.route('https://op-fixture.dens.tv/dash/**', async route => {
    const target = route.request().url();
    requests.direct.push(target);
    if ((allowDirectManifest || allowDirectMedia) && target === dashSource) {
      return route.fulfill({ contentType: 'application/dash+xml', headers: cors, body: await readFile(path.join(dashDir, 'index.mpd')) });
    }
    if (allowDirectMedia) {
      const basename = path.posix.basename(new URL(target).pathname);
      if (/^(?:init|chunk)-[A-Za-z0-9._-]+\.(?:m4s|mp4)$/.test(basename)) {
        return route.fulfill({ contentType: 'video/mp4', headers: cors, body: await readFile(path.join(dashDir, basename)) });
      }
    }
    return route.abort('failed');
  });
  await page.route(`${relay}?**`, async route => {
    const url = new URL(route.request().url());
    const target = url.searchParams.get('url') || '';
    if (!target.startsWith('https://op-fixture.dens.tv/dash/')) return route.fallback();
    requests.relayed.push(url);
    const basename = path.posix.basename(new URL(target).pathname);
    if (!/^(?:index\.mpd|(?:init|chunk)-[A-Za-z0-9._-]+\.(?:m4s|mp4))$/.test(basename)) return route.fulfill({ status: 404, headers: cors });
    try {
      const body = await readFile(path.join(dashDir, basename));
      return await route.fulfill({ contentType: basename.endsWith('.mpd') ? 'application/dash+xml' : 'video/mp4', headers: { ...cors, 'x-final-url': target }, body });
    } catch { return route.fulfill({ status: 404, headers: cors }); }
  });
  return { requests, dashSource, name };
}

test('Pages DASH retries a blocked direct manifest through Vercel and plays relayed segments', async ({ page }) => {
  const { requests, dashSource, name } = await installDashPages(page);
  await page.goto(pagesUrl);
  await playFixture(page, name);
  expect(requests.direct.some(url => url === dashSource)).toBe(true);
  expect(requests.relayed.some(url => url.searchParams.get('url') === dashSource)).toBe(true);
  expect(requests.relayed.some(url => /(?:init|chunk)-.*\.(?:m4s|mp4)/.test(url.searchParams.get('url') || ''))).toBe(true);
  expect(requests.errors).toEqual([]);
});

test('Pages DASH recovers when a direct manifest succeeds but its media is CORS-blocked', async ({ page }) => {
  const { requests, dashSource, name } = await installDashPages(page, { allowDirectManifest: true });
  await page.goto(pagesUrl);
  await playFixture(page, name);
  expect(requests.direct.some(url => url === dashSource)).toBe(true);
  expect(requests.direct.some(url => /(?:init|chunk)-.*\.(?:m4s|mp4)/.test(url))).toBe(true);
  expect(requests.relayed.some(url => url.searchParams.get('url') === dashSource)).toBe(true);
  expect(requests.relayed.some(url => /(?:init|chunk)-.*\.(?:m4s|mp4)/.test(url.searchParams.get('url') || ''))).toBe(true);
  expect(requests.errors).toEqual([]);
});

test('Pages plays CORS-accessible DASH directly without Vercel segment traffic', async ({ page }) => {
  const { requests, dashSource, name } = await installDashPages(page, { allowDirectMedia: true });
  await page.goto(pagesUrl);
  await playFixture(page, name);
  expect(requests.direct.some(url => url === dashSource)).toBe(true);
  expect(requests.direct.some(url => /(?:init|chunk)-.*\.(?:m4s|mp4)/.test(url))).toBe(true);
  expect(requests.relayed).toHaveLength(0);
  expect(requests.errors).toEqual([]);
});
