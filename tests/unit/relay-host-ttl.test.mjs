import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isHostRelayMarkedBad,
  markHostRelayFailure,
  orderedGateways,
  RELAY_HOST_BAD_TTL_MS,
  resetRelayStateForTests,
  setCloudflareRelayUrl,
  setExtraRelayUrls,
} from '../../src/lib/https-relay.js';

// Perawatan sesi: penolakan relay per host dulu disimpan sepanjang sesi. Satu
// gangguan sesaat (403/5xx) membuat channel terus memakai relay peringkat kedua
// sampai halaman dimuat ulang. Sekarang tanda itu kedaluwarsa sendiri.

const store = new Map();
globalThis.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
  clear: () => store.clear(),
};

const WORKER_A = 'https://worker-a.example.workers.dev';
const WORKER_B = 'https://worker-b.example.workers.dev';
const OXYGEN = 'https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8';

function resetPool(extras = [WORKER_B]) {
  store.clear();
  setCloudflareRelayUrl(WORKER_A);
  setExtraRelayUrls(extras);
  resetRelayStateForTests();
  setCloudflareRelayUrl(WORKER_A);
  setExtraRelayUrls(extras);
}

test('relay yang menolak sebuah host turun peringkat lalu pulih setelah masa berlaku', () => {
  resetPool();
  const host = 'cdn1-reg2.mm.oxygen.id';
  assert.equal(isHostRelayMarkedBad(host, 'extra-relay-0'), false, 'awalnya tidak ada tanda');

  markHostRelayFailure(host, 'extra-relay-0');
  assert.equal(isHostRelayMarkedBad(host, 'extra-relay-0'), true);
  assert.equal(isHostRelayMarkedBad(host, 'edge-relay'), false, 'relay lain tidak ikut ditandai');
  assert.equal(isHostRelayMarkedBad('cdn1-reg3.mm.oxygen.id', 'extra-relay-0'), false, 'host lain tidak ikut ditandai');

  // Relay yang ditandai buruk untuk host ini diletakkan paling akhir.
  const demoted = orderedGateways({ targetUrl: OXYGEN, includePublicGateways: false });
  assert.equal(demoted[0].id, 'edge-relay', 'relay utama tetap di depan');
  assert.equal(demoted.at(-1).id, 'extra-relay-0', 'relay bermasalah dipindah ke belakang');

  // Lewat lima menit, tanda buruk kedaluwarsa tanpa perlu memuat ulang halaman.
  const later = Date.now() + RELAY_HOST_BAD_TTL_MS + 1;
  assert.equal(isHostRelayMarkedBad(host, 'extra-relay-0', later), false, 'tanda buruk harus kedaluwarsa');
  assert.equal(isHostRelayMarkedBad(host, 'extra-relay-0', later), false, 'entri kedaluwarsa ikut dibersihkan');
  resetPool();
});

test('tanda buruk berlaku per host dan per relay, serta dibersihkan saat relay diatur ulang', () => {
  resetPool();
  const host = 'cdn1-reg3.mm.oxygen.id';
  markHostRelayFailure(host, 'edge-relay');
  markHostRelayFailure(host, 'extra-relay-0');
  assert.equal(isHostRelayMarkedBad(host, 'edge-relay'), true);
  assert.equal(isHostRelayMarkedBad(host, 'extra-relay-0'), true);
  assert.equal(isHostRelayMarkedBad(host, 'worker-lain'), false);

  // Penanda lain untuk host yang sama tidak menghapus penanda sebelumnya.
  markHostRelayFailure('cdn1-reg4.mm.oxygen.id', 'edge-relay');
  assert.equal(isHostRelayMarkedBad(host, 'edge-relay'), true);

  resetPool();
  assert.equal(isHostRelayMarkedBad(host, 'edge-relay'), false, 'ganti susunan relay membersihkan penanda');
});
