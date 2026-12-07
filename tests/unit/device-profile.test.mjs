import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  PERF_MODE_OPTIONS,
  PERF_STORAGE_KEY,
  applyPerfMode,
  currentPerfMode,
  detectDeviceClass,
  readPerfPreference,
  resolvePerfMode,
  writePerfPreference,
} from '../../src/lib/device-profile.js';

function nav(userAgent, extra = {}) {
  return { userAgent, maxTouchPoints: 0, deviceMemory: 8, ...extra };
}

function win(innerWidth = 1440, hoverNone = false) {
  return { innerWidth, matchMedia: query => ({ matches: query.includes('hover: none') ? hoverNone : false }) };
}

test('browser TV dikenali dari user agent', () => {
  const tvAgents = [
    'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) AppleWebKit/537.36',
    'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36',
    'Mozilla/5.0 (Linux; Android 9; BRAVIA 4K VH2) AppleWebKit/537.36',
    'Mozilla/5.0 (Linux; Android 11; AFTMM Build/PS7326) AppleWebKit/537.36',
    'Mozilla/5.0 (X11; Linux armv7l) AppleWebKit/537.36 CrKey/1.56.5',
  ];
  for (const agent of tvAgents) {
    assert.equal(detectDeviceClass(nav(agent), win()), 'tv', agent);
  }
});

test('layar sentuh lebar (TV box) dan perangkat RAM kecil dianggap lambat', () => {
  assert.equal(detectDeviceClass(nav('Mozilla/5.0 Generic', { maxTouchPoints: 5 }), win(1280, true)), 'tv');
  assert.equal(detectDeviceClass(nav('Mozilla/5.0 Generic', { deviceMemory: 2 }), win()), 'low');
});

test('desktop biasa tetap mode penuh', () => {
  assert.equal(detectDeviceClass(nav('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120'), win(1920)), 'standard');
  assert.equal(resolvePerfMode('auto', 'standard'), 'full');
});

test('preferensi pengguna mengalahkan deteksi', () => {
  assert.equal(resolvePerfMode('lite', 'standard'), 'lite');
  assert.equal(resolvePerfMode('full', 'tv'), 'full');
  assert.equal(resolvePerfMode('auto', 'tv'), 'lite');
  assert.equal(resolvePerfMode('auto', 'low'), 'lite');
});

test('pilihan tersimpan dan dibaca dari localStorage', () => {
  const store = new Map();
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  assert.equal(readPerfPreference(storage), 'auto', 'bawaan otomatis');
  assert.equal(writePerfPreference('lite', storage), 'lite');
  assert.equal(store.get(PERF_STORAGE_KEY), 'lite');
  assert.equal(readPerfPreference(storage), 'lite');
  assert.equal(writePerfPreference('ngawur', storage), 'auto', 'nilai tidak dikenal kembali ke otomatis');
});

test('mode dipasang sebagai data-perf pada elemen html', () => {
  const doc = { documentElement: { dataset: {} } };
  applyPerfMode('lite', doc);
  assert.equal(doc.documentElement.dataset.perf, 'lite');
  applyPerfMode('full', doc);
  assert.equal(doc.documentElement.dataset.perf, 'full');
});

test('mode terdeteksi otomatis tanpa argumen di perangkat TV', () => {
  const mode = currentPerfMode({
    preference: 'auto',
    nav: nav('Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0)'),
    win: win(1920),
  });
  assert.equal(mode, 'lite');
});

test('CSS benar-benar mematikan efek mahal pada mode ringan', async () => {
  const css = await readFile(new URL('../../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /:root\[data-perf="lite"\] \.topbar[\s\S]{0,240}backdrop-filter: none !important/, 'blur topbar dimatikan');
  assert.match(css, /:root\[data-perf="lite"\] \*[\s\S]{0,160}animation-duration: \.001ms !important/, 'animasi dimatikan');
  assert.match(css, /:root\[data-perf="lite"\] \.spin[\s\S]{0,120}animation-iteration-count: infinite/, 'spinner tetap berputar');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/, 'menghormati preferensi sistem');
  assert.equal(PERF_MODE_OPTIONS.length, 3);
});

test('aplikasi memakai mode ringan: batch kartu lebih kecil dan pengaturan tersedia', async () => {
  const app = await readFile(new URL('../../src/App.jsx', import.meta.url), 'utf8');
  const main = await readFile(new URL('../../src/main.jsx', import.meta.url), 'utf8');
  // Halaman Pengaturan dimuat malas (chunk terpisah) agar bundel eager tetap ringan.
  const settings = await readFile(new URL('../../src/components/SettingsPanel.jsx', import.meta.url), 'utf8');
  assert.match(main, /applyPerfMode\(currentPerfMode\(\)\)/, 'mode dipasang sebelum render pertama');
  assert.match(app, /const cardBatch = liteMode \? 18 : PAGE_SIZE/, 'batch kartu lebih kecil di mode ringan');
  assert.match(settings, /PERF_MODE_OPTIONS\.map/, 'pilihan mode ada di Pengaturan');
  assert.match(app, /applyPerfMode\(perfMode\)/, 'perubahan mode langsung diterapkan');
});
