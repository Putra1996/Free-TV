import { test, expect } from '@playwright/test';
import { COMMUNITY_EVENT_SOURCE, EXAMPLE_SOURCES, communityEventChannelId, parseM3U, stableId } from '../../lib/playlist.mjs';
import { installStreamFixtures } from '../support/browser-fixtures.mjs';
import { mockOnlineProbes, seedLibrary } from '../support/library-fixtures.mjs';

const clock = Date.now();
const kickoff = new Date(clock + 7 * 3600_000 - 30 * 60_000);
const two = value => String(value).padStart(2, '0');
const label = `[${two(kickoff.getUTCDate())}/${two(kickoff.getUTCMonth() + 1)} ${two(kickoff.getUTCHours())}:${two(kickoff.getUTCMinutes())} WIB]`;
const name = `${label} Bali United vs PSM Makassar (Server 1)`;
const url = 'https://fixture.example/reused.m3u8';
const dynamicText = `#EXTM3U
#EXTINF:-1 tvg-id="match_srv1" tvg-logo="https://fixture.example/tracker.png" group-title="UPCOMING | Liga 1 Indonesia",${name}
${url}
#EXTINF:-1 group-title="UPCOMING | Liga 1 Indonesia",${label} Bali United vs PSM Makassar (Server 2)
https://fixture.example/restricted.m3u8?auth_key=synthetic-secret
`;
const newChannels = parseM3U(dynamicText).channels;
const oldText = `#EXTM3U
#EXTINF:-1 group-title="Live Event | UPCOMING",[01/12 19:15 WIB] Johor Darul Takzim vs Daejeon Hana Citizen (Server 1)
${url}
`;
const boneUrl = EXAMPLE_SOURCES.find(source => source.slug === 'bonetv').url;
const sourceId = `pl-${stableId(COMMUNITY_EVENT_SOURCE.url)}`;

function bone(channels = parseM3U(oldText).channels) {
  return { id: `pl-${stableId(boneUrl)}`, name: 'Koleksi Bone TV · Live Event & Sport', url: boneUrl, type: 'url', enabled: true, updatedAt: clock, channels };
}

function eventSource(updatedAt = Date.now()) {
  return { id: sourceId, name: COMMUNITY_EVENT_SOURCE.name, url: COMMUNITY_EVENT_SOURCE.url, type: 'url', enabled: true, updatedAt, channels: newChannels, skipped: 0 };
}

async function mockEventPlaylist(page, { fail = false } = {}) {
  const requests = [];
  await page.route('**/api/playlist', route => {
    const request = route.request().postDataJSON();
    requests.push(request.url);
    if (request.url === COMMUNITY_EVENT_SOURCE.url) {
      return fail ? route.fulfill({ status: 503, json: { error: 'Synthetic outage' } }) : route.fulfill({ json: eventSource() });
    }
    if (request.url === boneUrl) return route.fulfill({ json: bone() });
    return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
  });
  return requests;
}

const goLive = page => page.getByRole('navigation', { name: 'Halaman utama' }).getByRole('button', { name: /^Live Event/ }).click();

test('a dated community entry wins over a hidden old label, and its player plays a synthetic HLS stream', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const playback = await installStreamFixtures(page, { playlist: bone(), quality: '720' });
  const requests = await mockEventPlaylist(page);
  await page.goto('/');
  await goLive(page);
  await page.getByRole('textbox', { name: 'Cari channel', exact: true }).fill('Bali United');
  const play = page.getByRole('button', { name: `Tonton ${name}`, exact: true });
  await expect(play).toBeVisible();
  const card = page.locator('.channel-card').filter({ has: play });
  await expect(card).toContainText('Acara komunitas · Xoilac');
  await expect(card).toContainText('Jadwal playlist komunitas · tayangan dan hak siar belum dipastikan');
  await expect(page.getByText(/Johor Darul Takzim/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Bali United.*Server 2/ })).toHaveCount(0);
  expect(requests).toContain(COMMUNITY_EVENT_SOURCE.url);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('tivora.playlists.v1') || '')).toContain(name);
  const persisted = await page.evaluate(() => localStorage.getItem('tivora.playlists.v1'));
  expect(persisted).not.toContain('synthetic-secret');
  expect(persisted).not.toContain('tracker.png');
  expect(JSON.parse(persisted)).toHaveLength(2); // Do not recreate the user's removed presets.
  await play.click();
  await expect.poll(() => page.locator('video').evaluate(video => video.videoWidth), { timeout: 25000 }).toBeGreaterThan(0);
  await expect.poll(() => page.locator('video').evaluate(video => video.currentTime), { timeout: 15000 }).toBeGreaterThan(0.2);
  expect(playback.segments.length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('expired cached entries disappear after a failed refresh instead of claiming a live match', async ({ page }) => {
  const oldEvent = eventSource(clock - 16 * 60_000);
  await page.addInitScript(sources => {
    localStorage.setItem('tivora.playlists.v1', JSON.stringify(sources));
    localStorage.setItem('tivora.preset-pack.v21', JSON.stringify('applied'));
    localStorage.setItem('tivora.community-events.v1', JSON.stringify('applied'));
  }, [bone(), oldEvent]);
  await mockOnlineProbes(page);
  await page.route('**/api/guide', route => route.fulfill({ status: 503, json: {} }));
  await page.route('https://raw.githubusercontent.com/AqFad2811/epg/main/indonesia.xml', route => route.fulfill({ status: 503, body: '' }));
  await mockEventPlaylist(page, { fail: true });
  await page.goto('/');
  await goLive(page);
  await expect(page.getByText(/Acara komunitas Xoilac: pembaruan gagal/)).toBeVisible();
  await page.getByRole('textbox', { name: 'Cari channel', exact: true }).fill('Bali United');
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toHaveCount(0);
});

test('a conflicting current event is still quarantined, and removing the community source persists across reload', async ({ page }) => {
  const start = Math.floor((clock - 60 * 60_000) / 1000);
  const end = Math.floor((clock + 60 * 60_000) / 1000);
  const conflict = parseM3U(`#EXTM3U\n#EXTINF:-1 tvg-start="${start}" tvg-end="${end}" group-title="Live Event",Another Team vs Different Team\n${url}\n`).channels;
  await seedLibrary(page, bone(conflict));
  await mockOnlineProbes(page);
  await mockEventPlaylist(page);
  await page.goto('/');
  await goLive(page);
  await expect(page.getByText(/Acara komunitas Xoilac: playlist diambil/)).toBeVisible();
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Tonton Another Team vs Different Team', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /^Kelola Repositori/ }).click();
  await page.getByRole('button', { name: `Hapus playlist ${COMMUNITY_EVENT_SOURCE.name}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Hapus playlist', exact: true }).click();
  await expect(page.getByText(COMMUNITY_EVENT_SOURCE.name, { exact: true })).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: /^Kelola Repositori/ }).click();
  await expect(page.getByText(COMMUNITY_EVENT_SOURCE.name, { exact: true })).toHaveCount(0);
});

test('reused event URLs do not inherit old favorites or history, and an open player loses a stale match label', async ({ page }) => {
  const legacyId = newChannels[0].id;
  const eventId = communityEventChannelId(newChannels[0]);
  expect(eventId).not.toBe(legacyId);
  await installStreamFixtures(page, { playlist: bone(), quality: '720' });
  await page.addInitScript(({ legacyId, at }) => {
    localStorage.setItem('tivora.favorites.v1', JSON.stringify([legacyId]));
    localStorage.setItem('tivora.history.v1', JSON.stringify([{ id: legacyId, at }]));
  }, { legacyId, at: clock });
  await mockEventPlaylist(page);
  await page.goto('/');
  await goLive(page);
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Tambahkan ${name} ke favorit`, exact: true })).toHaveAttribute('aria-pressed', 'false');
  const nav = page.getByRole('navigation', { name: 'Halaman utama' });
  await nav.getByRole('button', { name: /^Favorit/ }).click();
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toHaveCount(0);
  await nav.getByRole('button', { name: /^Riwayat/ }).click();
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toHaveCount(0);

  await goLive(page);
  await page.getByRole('button', { name: `Tambahkan ${name} ke favorit`, exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tivora.favorites.v1')))).toContain(eventId);
  await page.getByRole('button', { name: `Tonton ${name}`, exact: true }).click();
  await expect.poll(() => page.locator('video').evaluate(video => video.videoWidth), { timeout: 25000 }).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tivora.history.v1')))).toEqual(expect.arrayContaining([expect.objectContaining({ id: eventId })]));
  await expect(page.getByText('Jadwal dari playlist komunitas; isi tayangan, siaran langsung, dan hak siar belum dipastikan.')).toBeVisible();
  await expect(page.locator('.video-live-label')).toContainText('LIVE EDGE');

  await page.clock.setFixedTime(new Date(Date.now() + 16 * 60_000));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.locator('.player-header-name')).toHaveText('Acara komunitas · jadwal tidak tersedia');
  await expect(page.getByText('Daftar acara kedaluwarsa atau berubah; nama pertandingan disembunyikan.')).toBeVisible();
  await expect(page.locator('video')).toHaveCount(1); // the viewer's ongoing stream is not interrupted
  await page.getByRole('button', { name: 'Tutup pemutar', exact: true }).click();
  await nav.getByRole('button', { name: /^Favorit/ }).click();
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toHaveCount(0);
  await nav.getByRole('button', { name: /^Riwayat/ }).click();
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toHaveCount(0);
});

test('disabling the community source persists after reload without restoring it automatically', async ({ page }) => {
  await seedLibrary(page, bone());
  await mockOnlineProbes(page);
  const requests = await mockEventPlaylist(page);
  await page.goto('/');
  await goLive(page);
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Kelola Repositori/ }).click();
  await page.getByRole('switch', { name: `Nonaktifkan ${COMMUNITY_EVENT_SOURCE.name}`, exact: true }).click();
  await expect(page.getByRole('switch', { name: `Aktifkan ${COMMUNITY_EVENT_SOURCE.name}`, exact: true })).toHaveAttribute('aria-checked', 'false');
  await goLive(page);
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toHaveCount(0);
  const beforeReload = requests.filter(value => value === COMMUNITY_EVENT_SOURCE.url).length;
  await page.reload();
  await page.getByRole('button', { name: /^Kelola Repositori/ }).click();
  await expect(page.getByRole('switch', { name: `Aktifkan ${COMMUNITY_EVENT_SOURCE.name}`, exact: true })).toHaveAttribute('aria-checked', 'false');
  await goLive(page);
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toHaveCount(0);
  expect(requests.filter(value => value === COMMUNITY_EVENT_SOURCE.url)).toHaveLength(beforeReload);
});

test('an already installed query variant refreshes in place instead of recreating presets or adding a duplicate', async ({ page }) => {
  const variant = `${COMMUNITY_EVENT_SOURCE.url}?v=1`;
  const existing = { ...eventSource(clock - 20 * 60_000), id: 'pl-original-id', name: 'Daftar acara pribadi', url: variant };
  await page.addInitScript(sources => {
    localStorage.setItem('tivora.playlists.v1', JSON.stringify(sources));
    localStorage.setItem('tivora.preset-pack.v21', JSON.stringify('applied'));
  }, [bone(), existing]);
  await mockOnlineProbes(page);
  await page.route('**/api/guide', route => route.fulfill({ status: 503, json: {} }));
  await page.route('https://raw.githubusercontent.com/AqFad2811/epg/main/indonesia.xml', route => route.fulfill({ status: 503, body: '' }));
  let variantRequests = 0;
  await page.route('**/api/playlist', route => {
    const data = route.request().postDataJSON();
    if (data.url === variant) {
      variantRequests++;
      return route.fulfill({ json: { ...eventSource(), id: `pl-${stableId(variant)}`, name: data.name, url: variant } });
    }
    return route.fulfill({ status: 503, json: { error: 'Synthetic outage' } });
  });
  await page.goto('/');
  await goLive(page);
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tivora.playlists.v1')))).toHaveLength(2);
  const sources = await page.evaluate(() => JSON.parse(localStorage.getItem('tivora.playlists.v1')));
  expect(sources.find(item => item.id === 'pl-original-id')).toMatchObject({ url: variant, name: 'Daftar acara pribadi', enabled: true });
  expect(variantRequests).toBeGreaterThan(0);
});

test('a LIVE update carries a recent matching date without fabricating a score or end time', async ({ page }) => {
  await seedLibrary(page, bone());
  await mockOnlineProbes(page);
  let live = false;
  await page.route('**/api/playlist', route => {
    const data = route.request().postDataJSON();
    if (data.url === COMMUNITY_EVENT_SOURCE.url) {
      const channels = live ? parseM3U(`#EXTM3U\n#EXTINF:-1 tvg-id="match_srv1" group-title="LIVE | Liga 1 Indonesia",Bali United vs PSM Makassar (LIVE [1-0]) (Server 1)\n${url}\n`).channels : newChannels;
      return route.fulfill({ json: { ...eventSource(), channels } });
    }
    return route.fulfill({ json: bone() });
  });
  await page.goto('/');
  await goLive(page);
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toBeVisible();
  await page.getByRole('button', { name: `Tambahkan ${name} ke favorit`, exact: true }).click();
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('tivora.favorites.v1')));
  live = true;
  await page.getByRole('button', { name: 'Perbarui sumber', exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tivora.playlists.v1')).find(source => source.url.includes('xoilac.m3u'))?.channels[0]?.group)).toMatch(/^LIVE/);
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Hapus ${name} dari favorit`, exact: true })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tivora.favorites.v1')))).toEqual(before);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('tivora.playlists.v1')).find(source => source.url.includes('xoilac.m3u')).channels[0]);
  expect(stored.name).toBe(name);
  expect(stored.eventEnd).toBeUndefined();
});

test('an initially empty community feed is retried after its first fetch fails', async ({ page }) => {
  await seedLibrary(page, bone());
  await mockOnlineProbes(page);
  let attempts = 0;
  await page.route('**/api/playlist', route => {
    const data = route.request().postDataJSON();
    if (data.url === COMMUNITY_EVENT_SOURCE.url) {
      attempts++;
      return attempts === 1
        ? route.fulfill({ status: 503, json: { error: 'Synthetic outage' } })
        : route.fulfill({ json: eventSource() });
    }
    return route.fulfill({ json: bone() });
  });
  await page.goto('/');
  await goLive(page);
  await expect(page.getByText(/Acara komunitas Xoilac: pembaruan gagal/)).toBeVisible();
  await page.getByRole('button', { name: 'Perbarui sumber', exact: true }).click();
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toBeVisible();
  expect(attempts).toBeGreaterThanOrEqual(2);
});

test('disabling a source while its refresh is in flight ignores the late response', async ({ page }) => {
  const initial = eventSource(Date.now());
  await page.addInitScript(sources => {
    localStorage.setItem('tivora.playlists.v1', JSON.stringify(sources));
    localStorage.setItem('tivora.preset-pack.v21', JSON.stringify('applied'));
    localStorage.setItem('tivora.community-events.v1', JSON.stringify('applied'));
  }, [bone(), initial]);
  await mockOnlineProbes(page);
  await page.route('**/api/guide', route => route.fulfill({ status: 503, json: {} }));
  await page.route('https://raw.githubusercontent.com/AqFad2811/epg/main/indonesia.xml', route => route.fulfill({ status: 503, body: '' }));
  let started = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/playlist', async route => {
    const data = route.request().postDataJSON();
    if (data.url === COMMUNITY_EVENT_SOURCE.url) {
      started++;
      await gate;
      return route.fulfill({ json: { ...eventSource(), updatedAt: initial.updatedAt + 30_000 } });
    }
    return route.fulfill({ json: bone() });
  });
  await page.goto('/');
  await goLive(page);
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Perbarui sumber', exact: true }).click();
  await expect.poll(() => started).toBe(1);
  await page.getByRole('button', { name: /^Kelola Repositori/ }).click();
  await page.getByRole('switch', { name: `Nonaktifkan ${COMMUNITY_EVENT_SOURCE.name}`, exact: true }).click();
  await expect(page.getByRole('switch', { name: `Aktifkan ${COMMUNITY_EVENT_SOURCE.name}`, exact: true })).toHaveAttribute('aria-checked', 'false');
  const response = page.waitForResponse(res => res.url().endsWith('/api/playlist') && res.request().postDataJSON()?.url === COMMUNITY_EVENT_SOURCE.url);
  release();
  await response;
  await page.waitForTimeout(250);
  const stored = await page.evaluate(id => JSON.parse(localStorage.getItem('tivora.playlists.v1')).find(item => item.id === id), sourceId);
  expect(stored.enabled).toBe(false);
  expect(stored.updatedAt).toBe(initial.updatedAt);
  await goLive(page);
  await expect(page.getByRole('button', { name: `Tonton ${name}`, exact: true })).toHaveCount(0);
});
