import { test, expect } from '@playwright/test';
import { GUIDE_URL } from '../../lib/programme-guide.mjs';
import { parseM3U } from '../../lib/playlist.mjs';
import { mockOnlineProbes, seedLibrary } from '../support/library-fixtures.mjs';

const now = Date.now();
const xmlTime = timestamp => `${new Date(timestamp + 7 * 3600000).toISOString().replace(/[-:T]/g, '').slice(0, 14)} +0700`;
const programme = (channel, title, start, end, category = '') => `<programme channel="${channel}" start="${xmlTime(start)}" stop="${xmlTime(end)}"><title>${title}</title><category>${category}</category></programme>`;
const channelsXml = '<channel id="TransTV.id"><display-name>Trans TV</display-name></channel><channel id="SCTV.id"><display-name>SCTV</display-name></channel>';
const guide = `<?xml version="1.0"?><tv>${channelsXml}
  ${programme('TransTV.id', 'Berita Pagi', now - 1800000, now + 1800000, 'Berita')}
  ${programme('TransTV.id', 'Film Drama Fantasi', now + 1800000, now + 7200000, 'Film')}
  ${programme('SCTV.id', 'IDN vs JPN', now + 3600000, now + 10800000, 'Sepak Bola')}
</tv>`;
const staleGuide = `<tv>${channelsXml}${programme('TransTV.id', 'Berita Lama', now - 3 * 86400000, now - 2 * 86400000, 'Berita')}</tv>`;
const text = `#EXTM3U
#EXTINF:-1 tvg-id="TransTV.id" group-title="TV Indonesia",Trans TV HD
https://live.cnnindonesia.com/transtv/smil:transtv/playlist.m3u8
#EXTINF:-1 tvg-id="SCTV.id" group-title="TV Indonesia",SCTV HD (Oxygen)
https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8
#EXTINF:-1 tvg-id="ANTV.id" group-title="TV Indonesia",ANTV HD
https://op-flashcon-digdayahd-1.dens.tv/s/s07/01.m3u8
#EXTINF:-1 group-title="Live Events",[NFL] Saints at Bengals
https://fixture.example/old-event.m3u8
`;
const fixture = { id: 'pl-guide', name: 'Guide Fixture', url: 'https://fixture.example/playlist.m3u', type: 'url', enabled: true, updatedAt: now, channels: parseM3U(text).channels };

async function installFixture(page, guideText = guide) {
  await seedLibrary(page, fixture);
  await mockOnlineProbes(page);
  await page.route('**/api/play/prewarm', route => route.fulfill({ json: { ok: true, warmed: 0 } }));
  await page.route('**/api/guide', route => route.fulfill({ contentType: 'application/xml', body: guideText }));
}

const guidePanel = page => page.getByRole('region', { name: 'Panduan acara' });
const card = (page, name) => page.locator('.channel-card').filter({ has: page.getByRole('button', { name: `Tonton ${name}`, exact: true }) });

test('search finds news, film and sports with current/upcoming filters and full attributed schedules', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await installFixture(page);
  await page.goto('/');
  await expect(guidePanel(page).getByText(/Panduan diperbarui/)).toBeVisible();
  const trans = card(page, 'Trans TV HD');
  await expect(trans.getByText('Berita Pagi', { exact: true })).toBeVisible();
  await expect(trans.getByText(/WIB/).first()).toBeVisible();
  await expect(trans.getByText('AqFad Indonesia XMLTV').first()).toBeVisible();
  await trans.getByRole('button', { name: 'Lihat 2 jadwal' }).click();
  await expect(trans.getByText('Film Drama Fantasi', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Tonton ANTV/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Saints at Bengals/ })).toHaveCount(0);

  await guidePanel(page).getByRole('combobox', { name: 'Cari berdasarkan' }).selectOption('programme');
  await page.getByRole('textbox', { name: 'Cari channel', exact: true }).fill('Drama Fantasi');
  await expect(page.locator('.channel-name')).toHaveCount(1);
  await expect(page.locator('.channel-name')).toHaveText('Trans TV HD');
  await expect(card(page, 'Trans TV HD').getByText('Film Drama Fantasi')).toBeVisible();
  await guidePanel(page).getByRole('button', { name: 'Sedang tayang', exact: true }).click();
  await expect(page.getByText('Belum ketemu “Drama Fantasi”')).toBeVisible();
  await guidePanel(page).getByRole('button', { name: 'Mendatang', exact: true }).click();
  await expect(card(page, 'Trans TV HD')).toBeVisible();

  await page.getByRole('textbox', { name: 'Cari channel', exact: true }).fill('Indonesia vs Jepang');
  await expect(page.locator('.channel-name')).toHaveText('SCTV HD (Oxygen)');
  await expect(card(page, 'SCTV HD (Oxygen)').getByText('IDN vs JPN')).toBeVisible();
  await page.getByRole('textbox', { name: 'Cari channel', exact: true }).fill('ANTV');
  await expect(page.getByText('ANTV belum tersedia sebagai stream bawaan yang terverifikasi.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Buka halaman resmi ANTV di Vidio' })).toHaveAttribute('href', 'https://www.vidio.com/live/782-antv');

  await page.getByRole('navigation', { name: 'Halaman utama' }).getByRole('button', { name: /^Live Event/ }).click();
  await page.getByRole('textbox', { name: 'Cari channel', exact: true }).fill('Drama Fantasi');
  await expect(card(page, 'Trans TV HD')).toBeVisible(); // non-sport content is available in this hub
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(guidePanel(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  expect(errors).toEqual([]);
});

test('expired guide data is disclosed and not shown as current or upcoming', async ({ page }) => {
  await installFixture(page, staleGuide);
  await page.goto('/');
  await expect(guidePanel(page).getByText(/Panduan kedaluwarsa/)).toBeVisible();
  await expect(page.getByText('Berita Lama')).toHaveCount(0);
  await guidePanel(page).getByRole('button', { name: 'Mendatang', exact: true }).click();
  await expect(page.getByText(/Panduan acara belum tersedia atau sudah kedaluwarsa/)).toBeVisible();
  await expect(page.locator('.channel-name')).toHaveCount(0);
});

test('a failed refresh clears the previous guide rather than presenting cached shows as current', async ({ page }) => {
  await installFixture(page);
  let available = true;
  await page.route('**/api/guide', route => available
    ? route.fulfill({ contentType: 'application/xml', body: guide })
    : route.fulfill({ status: 503, body: '' }));
  await page.goto('/');
  await expect(page.getByText('Berita Pagi', { exact: true })).toBeVisible();
  available = false;
  await guidePanel(page).getByRole('button', { name: 'Perbarui jadwal' }).click();
  await expect(guidePanel(page).getByText(/Panduan tidak tersedia/)).toBeVisible();
  await expect(page.getByText('Berita Pagi', { exact: true })).toHaveCount(0);
});

test('static hosting falls back from direct XML to its same-origin edge relay', async ({ page }) => {
  await page.addInitScript(() => { globalThis.__TIVORA_STATIC_HOST__ = true; globalThis.__TIVORA_EDGE_RELAY__ = true; });
  await installFixture(page);
  await page.route(GUIDE_URL, route => route.fulfill({ status: 403, body: '' }));
  let guideRelayRequests = 0;
  await page.route('**/api/relay?**', route => {
    const target = new URL(route.request().url()).searchParams.get('url');
    if (target === GUIDE_URL) {
      guideRelayRequests++;
      return route.fulfill({ contentType: 'application/xml', body: guide });
    }
    return route.fulfill({ status: 503, body: '' });
  });
  await page.goto('/');
  await expect(guidePanel(page).getByText(/Panduan diperbarui/)).toBeVisible();
  await expect(card(page, 'Trans TV HD').getByText('Berita Pagi', { exact: true })).toBeVisible();
  expect(guideRelayRequests).toBeGreaterThan(0);
});

test('same-URL identity conflicts remain hidden even when another playlist names the URL', async ({ page }) => {
  const url = 'https://fixture.example/conflicting.m3u8';
  const uncertain = parseM3U(`#EXTM3U\n#EXTINF:-1,Disney Channel\n${url}\n#EXTINF:-1,Disney Jr\n${url}\n`).channels;
  const alternative = parseM3U(`#EXTM3U\n#EXTINF:-1,Disney Channel\n${url}\n#EXTINF:-1,Safe Channel\nhttps://fixture.example/safe.m3u8\n`).channels;
  const sources = [
    { id: 'one', name: 'One', url: 'https://fixture.example/one.m3u', type: 'url', enabled: true, updatedAt: now, channels: uncertain },
    { id: 'two', name: 'Two', url: 'https://fixture.example/two.m3u', type: 'url', enabled: true, updatedAt: now, channels: alternative },
  ];
  await page.addInitScript(initialSources => {
    localStorage.setItem('tivora.playlists.v1', JSON.stringify(initialSources));
    localStorage.setItem('tivora.preset-pack.v22', JSON.stringify('applied'));
  }, sources);
  await mockOnlineProbes(page);
  await page.route('**/api/guide', route => route.fulfill({ status: 503, body: '' }));
  await page.route(GUIDE_URL, route => route.fulfill({ status: 503, body: '' }));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Tonton Safe Channel', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Tonton Disney/ })).toHaveCount(0);
});

test('GitHub ANTV wrappers stay hidden while unrelated streams on the same host remain available', async ({ page }) => {
  const text = `#EXTM3U
#EXTINF:-1 group-title="TV Indonesia",ANTV
http://khano.nng.cloudns.us/live/m3u8/id/b630a001384603f.m3u8
#EXTINF:-1 group-title="TV Indonesia",ANTV HD
http://cdn.nng.cloudns.us/live/m3u8/id/b630a001384603f.m3u8
#EXTINF:-1 group-title="TV Indonesia",Other Channel
https://cdn.nng.cloudns.us/live/m3u8/id/other.m3u8
`;
  const playlist = { id: 'pl-antv-wrappers', name: 'GitHub Fixture', url: 'https://fixture.example/wrappers.m3u', type: 'url', enabled: true, updatedAt: now, channels: parseM3U(text).channels };
  await seedLibrary(page, playlist);
  await mockOnlineProbes(page);
  await page.route('**/api/guide', route => route.fulfill({ status: 503, body: '' }));
  await page.route(GUIDE_URL, route => route.fulfill({ status: 503, body: '' }));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Tonton Other Channel', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Tonton ANTV/ })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Cari channel', exact: true }).fill('ANTV');
  await expect(page.getByText('ANTV belum tersedia sebagai stream bawaan yang terverifikasi.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Tonton ANTV/ })).toHaveCount(0);
});
