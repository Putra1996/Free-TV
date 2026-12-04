import { test, expect } from '@playwright/test';
import { parseM3U } from '../../lib/playlist.mjs';
import { mockOnlineProbes, seedLibrary } from '../support/library-fixtures.mjs';

const playlistUrl = 'https://media.example.com/playlist.m3u';
const missingPlaylistUrl = 'https://media.example.com/missing.m3u';
const fixtureText = '#EXTM3U\n' + ['Nat Geo HD', 'HBO HD', 'ESPN HD', 'CNN International', 'Discovery Channel HD', 'Cartoon Network HD'].map((name, index) => `#EXTINF:-1 group-title="-",${name}\nhttps://media.example.com/${index}.m3u8`).join('\n');
const fixture = { id: 'pl-test', name: 'Playlist Pengujian', url: playlistUrl, type: 'url', enabled: true, updatedAt: Date.now(), channels: parseM3U(fixtureText).channels, skipped: 0 };

async function openApp(page) {
  await seedLibrary(page, fixture);
  await page.route('**/api/playlist', route => {
    const data = route.request().postDataJSON();
    if (data.url === missingPlaylistUrl) return route.fulfill({ status: 404, json: { error: 'Sumber tidak ditemukan (404).' } });
    return route.fulfill({ status: 500, json: { error: 'Unexpected playlist request in test.' } });
  });
  await mockOnlineProbes(page);
  await page.route('**/api/play/prewarm', route => route.fulfill({ json: { ok: true, warmed: 0 } }));
  await page.goto('/');
  await expect(page.locator('.channel-name')).toHaveCount(6);
}

async function openImport(page, method = /Dari URL/) {
  await page.getByRole('button', { name: 'Menu tambah playlist' }).click();
  await page.getByRole('menuitem', { name: method }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

const primaryNav = page => page.getByRole('navigation', { name: 'Halaman utama' });
const sidebar = page => page.getByRole('complementary', { name: 'Navigasi utama' });
const categoryTabs = page => page.getByRole('group', { name: 'Filter kategori' });

test('home shows a real library, distinct recommendations, and no layout overflow', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await openApp(page);
  await expect(page.getByRole('heading', { name: 'Semua menu & saluran langsung di depan mata.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tonton Cartoon Network HD', exact: true })).toBeVisible();
  const names = await page.locator('.channel-name').allTextContents();
  expect(new Set(names).size).toBe(6);
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(1440);
  expect(errors).toEqual([]);
});

test('search, categories, grid navigation and list view work together', async ({ page }) => {
  await openApp(page);
  await page.keyboard.press('/');
  await expect(page.getByRole('textbox', { name: 'Cari channel', exact: true })).toBeFocused();
  await page.getByRole('textbox', { name: 'Cari channel', exact: true }).fill('ESPN');
  await expect(page.locator('.channel-name')).toHaveCount(1);
  await expect(page.locator('.channel-name')).toHaveText('ESPN HD');
  await categoryTabs(page).getByRole('button', { name: /^Film(?:\s+\d+)?$/ }).click();
  await expect(page.getByText('Belum ketemu “ESPN”')).toBeVisible();
  await page.getByRole('button', { name: 'Reset semua filter', exact: true }).click();
  await expect(page.locator('.channel-name')).toHaveCount(6);
  const cards = page.locator('[data-channelplay]');
  await cards.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(cards.nth(1)).toBeFocused();
  await page.getByRole('button', { name: 'Tampilan daftar', exact: true }).click();
  await expect(page.locator('.channel-grid')).toHaveClass(/list-view/);
  await page.getByRole('combobox', { name: 'Urutkan channel' }).selectOption('az');
  await expect(page.locator('.channel-name').first()).toHaveText('Cartoon Network HD');
});

test('favorites persist across reloads and can be removed', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Tambahkan Nat Geo HD ke favorit', exact: true }).click();
  await primaryNav(page).getByRole('button', { name: /^Favorit/ }).click();
  await expect(page.locator('.channel-name')).toHaveCount(1);
  await page.reload();
  await primaryNav(page).getByRole('button', { name: /^Favorit/ }).click();
  await expect(page.getByRole('button', { name: 'Tonton Nat Geo HD', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Hapus Nat Geo HD dari favorit', exact: true }).click();
  await expect(page.getByText('Yang favorit, lebih dekat.')).toBeVisible();
});

test('import validates URLs, reports upstream errors, and closes with Escape', async ({ page }) => {
  await openApp(page);
  await openImport(page);
  await page.getByLabel('URL playlist', { exact: true }).fill('not-a-url');
  await page.getByRole('button', { name: 'Tambahkan playlist', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('diawali http:// atau https://');
  await page.getByLabel('URL playlist', { exact: true }).fill(missingPlaylistUrl);
  await page.getByRole('button', { name: 'Tambahkan playlist', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('404');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('uploads an actual M3U file, toggles its source, and confirms deletion', async ({ page }) => {
  const warnings = [];
  page.on('console', message => { if (message.type() === 'error' && /controlled input|uncontrolled input/.test(message.text())) warnings.push(message.text()); });
  await openApp(page);
  await openImport(page, /Unggah file lokal/);
  await page.getByLabel('Pilih file playlist', { exact: true }).setInputFiles({ name: 'koleksi-lokal.m3u', mimeType: 'audio/x-mpegurl', buffer: Buffer.from('#EXTM3U\n#EXTINF:-1 group-title="Berita",Siaran Uji\nhttps://media.example.com/uploaded.m3u8\n') });
  await page.getByRole('button', { name: 'Tambahkan playlist', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.channel-name')).toHaveCount(1);
  await expect(page.locator('.channel-name')).toHaveText('Siaran Uji');
  await sidebar(page).getByRole('button', { name: /^Kelola Repositori/ }).click();
  await expect(page.locator('.source-card')).toHaveCount(2);
  await page.getByRole('switch', { name: 'Nonaktifkan koleksi-lokal', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Aktifkan koleksi-lokal', exact: true })).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('switch', { name: 'Aktifkan koleksi-lokal', exact: true }).click();
  await page.getByRole('button', { name: 'Hapus playlist koleksi-lokal', exact: true }).click();
  await page.getByRole('button', { name: 'Batal', exact: true }).click();
  await expect(page.locator('.source-card')).toHaveCount(2);
  await page.getByRole('button', { name: 'Hapus playlist koleksi-lokal', exact: true }).click();
  await page.getByRole('button', { name: 'Hapus playlist', exact: true }).click();
  await expect(page.locator('.source-card')).toHaveCount(1);
  expect(warnings).toEqual([]);
});

test('settings are saved locally and help dialog traps focus', async ({ page }) => {
  await openApp(page);
  await sidebar(page).getByRole('button', { name: 'Pengaturan', exact: true }).click();
  await page.getByRole('switch', { name: 'Putar otomatis', exact: true }).click();
  await page.getByRole('combobox', { name: 'Kualitas default untuk semua channel', exact: true }).selectOption('480');
  await page.reload();
  await sidebar(page).getByRole('button', { name: 'Pengaturan', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Putar otomatis', exact: true })).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByRole('combobox', { name: 'Kualitas default untuk semua channel', exact: true })).toHaveValue('480');
  await sidebar(page).getByRole('button', { name: /Panduan & Pintasan/i }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Siap menonton', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Tutup dialog', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('unavailable playback shows a useful error and does not fabricate history', async ({ page }) => {
  await openApp(page);
  await page.route('**/api/play', route => route.fulfill({ status: 422, json: { error: 'Sumber pengujian tidak tersedia.' } }));
  await page.getByRole('button', { name: 'Tonton Nat Geo HD', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Channel belum dapat diputar', exact: true })).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Sumber pengujian tidak tersedia.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await primaryNav(page).getByRole('button', { name: 'Riwayat', exact: true }).click();
  await expect(page.getByText('Cerita Anda dimulai di sini.')).toBeVisible();
});

test('mobile navigation, categories, and import fit the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(390);
  await page.getByRole('button', { name: 'Buka navigasi', exact: true }).click();
  await primaryNav(page).getByRole('button', { name: /^Semua Channel/i }).click();
  await expect(page.locator('.sidebar')).not.toHaveClass(/open/);
  await categoryTabs(page).getByRole('button', { name: /^Dokumenter(?:\s+\d+)?$/ }).click();
  await expect(page.locator('.channel-name')).toHaveCount(2);
  await page.getByRole('button', { name: 'Tambah repo / M3U', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const bounds = await page.getByRole('dialog').boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'artifacts/import-mobile-final.png', animations: 'disabled' });
});
