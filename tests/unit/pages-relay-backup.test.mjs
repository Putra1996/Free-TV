import test from 'node:test';
import assert from 'node:assert/strict';
import { getBackupEdgeRelayUrl, resetRelayStateForTests } from '../../src/lib/https-relay.js';

// Simulasikan build GitHub Pages milik pemilik repo.
globalThis.__TIVORA_CLOUDFLARE_RELAY__ = true;
globalThis.__TIVORA_PAGES_RELAY__ = true;
globalThis.location = {
  protocol: 'https:',
  origin: 'https://putra1996.github.io',
  hostname: 'putra1996.github.io',
  pathname: '/Free-TV/',
};

test('Pages mendapat relay Vercel sebagai cadangan pemutaran', () => {
  assert.equal(getBackupEdgeRelayUrl('https://op-flashcon-digdayahd-1.dens.tv/h/h06/index.m3u8'),
    'https://free-tv-seven.vercel.app/api/relay');
});

test('host Oxygen tetap tanpa cadangan Vercel (jalurnya selalu putus)', () => {
  assert.equal(getBackupEdgeRelayUrl('https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8'), '');
});

test('setelah state relay direset, cadangan masih tersedia', () => {
  resetRelayStateForTests();
  assert.equal(getBackupEdgeRelayUrl('https://example.com/live.m3u8'), 'https://free-tv-seven.vercel.app/api/relay');
});
