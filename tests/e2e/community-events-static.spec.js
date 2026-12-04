import { test, expect } from '@playwright/test';
import path from 'node:path';
import { COMMUNITY_EVENT_SOURCE, EXAMPLE_SOURCES, parseM3U, stableId } from '../../lib/playlist.mjs';
import { seedLibrary } from '../support/library-fixtures.mjs';

const kickoff = new Date(Date.now() + 7 * 3600_000 - 20 * 60_000);
const two = n => String(n).padStart(2, '0');
const name = `[${two(kickoff.getUTCDate())}/${two(kickoff.getUTCMonth() + 1)} ${two(kickoff.getUTCHours())}:${two(kickoff.getUTCMinutes())} WIB] Bali United vs PSM Makassar (Server 1)`;
const stream = 'https://fixture.example/reused.m3u8';
const old = parseM3U(`#EXTM3U\n#EXTINF:-1 group-title="Live Event | UPCOMING",[01/12 19:15 WIB] Old A vs Old B\n${stream}\n`).channels;
const feed = `#EXTM3U\n#EXTINF:-1 group-title="UPCOMING | Liga 1 Indonesia",${name}\n${stream}\n`;
const boneUrl = EXAMPLE_SOURCES.find(item => item.slug === 'bonetv').url;

test('static hosting fetches the changing event playlist itself, not the bundled snapshot', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(() => { globalThis.__TIVORA_STATIC_HOST__ = true; });
  await seedLibrary(page, { id: `pl-${stableId(boneUrl)}`, name: 'Koleksi Bone TV', url: boneUrl, enabled: true, type: 'url', updatedAt: Date.now(), channels: old });
  let dynamicRequests = 0;
  let mirrorRequests = 0;
  await page.route(COMMUNITY_EVENT_SOURCE.url, route => {
    dynamicRequests++;
    return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'audio/x-mpegurl', body: feed });
  });
  await page.route('**/katalog/bonetv.m3u', route => {
    mirrorRequests++;
    return route.fulfill({ contentType: 'audio/x-mpegurl', body: '#EXTM3U' });
  });
  await page.route('https://fixture.example/**', route => route.fulfill({ status: 503, body: '' }));
  await page.goto('/');
  await page.getByRole('button', { name: /^Live Event/ }).last().click();
  await page.getByRole('textbox', { name: 'Cari channel', exact: true }).fill('Bali United');
  const card = page.locator('.channel-card').filter({ has: page.getByRole('button', { name: `Tonton ${name}`, exact: true }) });
  await expect(card).toBeVisible();
  await expect(card).toContainText('Jadwal playlist komunitas');
  expect(dynamicRequests).toBeGreaterThan(0);
  expect(mirrorRequests).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('the built GitHub Pages bundle displays the separately attributed changing feed', async ({ page }) => {
  const origin = 'https://putra1996.github.io';
  await seedLibrary(page, { id: `pl-${stableId(boneUrl)}`, name: 'Koleksi Bone TV', url: boneUrl, enabled: true, type: 'url', updatedAt: Date.now(), channels: old });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(`${origin}/Free-TV/**`, async route => {
    const url = new URL(route.request().url());
    const relative = decodeURIComponent(url.pathname.slice('/Free-TV/'.length)) || 'index.html';
    const file = path.resolve(process.cwd(), relative);
    if (!file.startsWith(`${process.cwd()}${path.sep}`)) return route.fulfill({ status: 403 });
    try { return await route.fulfill({ path: file }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  let dynamicRequests = 0;
  await page.route(COMMUNITY_EVENT_SOURCE.url, route => {
    dynamicRequests++;
    return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'audio/x-mpegurl', body: feed });
  });
  await page.route('https://fixture.example/**', route => route.fulfill({ status: 503, body: '' }));
  await page.goto(`${origin}/Free-TV/`);
  await page.getByRole('navigation', { name: 'Halaman utama' }).getByRole('button', { name: /^Live Event/ }).click();
  await page.getByRole('textbox', { name: 'Cari channel', exact: true }).fill('Bali United');
  const card = page.locator('.channel-card').filter({ has: page.getByRole('button', { name: `Tonton ${name}`, exact: true }) });
  await expect(card).toBeVisible();
  await expect(card).toContainText('Acara komunitas · Xoilac');
  await expect(card).toContainText('tayangan dan hak siar belum dipastikan');
  expect(dynamicRequests).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
