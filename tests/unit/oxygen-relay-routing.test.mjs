import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveEdgeRelayUrl, getBackupEdgeRelayUrl } from '../../src/lib/https-relay.js';

// Simulasikan deployment production Vercel (yang punya /api/relay same-origin).
globalThis.__TIVORA_CLOUDFLARE_RELAY__ = true;
globalThis.location = {
  protocol: 'https:',
  origin: 'https://free-tv-seven.vercel.app',
  hostname: 'free-tv-seven.vercel.app',
  pathname: '/',
};

const SCTV = 'https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8';

test('host Oxygen selalu dirutekan ke Worker Cloudflare, bukan relay Vercel', () => {
  const relay = resolveEdgeRelayUrl(SCTV);
  assert.match(relay, /workers\.dev/, 'relay Oxygen harus Worker, bukan /api/relay Vercel');
});

test('tidak ada cadangan Vercel untuk host Oxygen (jalurnya selalu putus)', () => {
  assert.equal(getBackupEdgeRelayUrl(SCTV), '');
});

test('host biasa tetap memakai jalur normal', () => {
  assert.ok(resolveEdgeRelayUrl('https://example.com/live/index.m3u8'));
});
