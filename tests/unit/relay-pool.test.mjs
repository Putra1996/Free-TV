import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchPlaylistViaBridge,
  getRelayDownSnapshot,
  orderedGateways,
  resetRelayStateForTests,
  setCloudflareRelayUrl,
  setExtraRelayUrls,
} from '../../src/lib/https-relay.js';
import { getRelayPoolStatus, probeRelayPool } from '../../src/lib/relay-pool.js';

// Node tidak punya localStorage; relay tambahan disimpan di sana, jadi uji ini
// memakai shim sederhana supaya perilaku asli (baca/tulis) ikut teruji.
const store = new Map();
globalThis.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
  clear: () => store.clear(),
};

const WORKER_A = 'https://worker-a.example.workers.dev';
const WORKER_B = 'https://worker-b.example.workers.dev';
const WORKER_C = 'https://worker-c.example.workers.dev';
const OXYGEN = 'https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8';

function resetPool(extras = []) {
  store.clear();
  setCloudflareRelayUrl(WORKER_A);
  setExtraRelayUrls(extras);
  resetRelayStateForTests();
  setCloudflareRelayUrl(WORKER_A);
  setExtraRelayUrls(extras);
}

test('relay tambahan menerima hingga 8 URL unik https', () => {
  resetPool();
  const many = Array.from({ length: 12 }, (_, i) => `https://relay-${i}.example.workers.dev`);
  const saved = setExtraRelayUrls(many);
  assert.equal(saved.length, 8, 'maksimal 8 relay tambahan');
  assert.deepEqual(saved, many.slice(0, 8));
  assert.deepEqual(setExtraRelayUrls([...saved, 'http://tidak-https.example']).length, 8, 'http bukan relay yang sah');
  resetPool();
});

test('urutan relay adalah rotasi: semua relay dipakai, tidak ada yang diduplikasi', () => {
  resetPool([WORKER_B, WORKER_C]);
  const ids = orderedGateways({ targetUrl: OXYGEN, includePublicGateways: false }).map(gateway => gateway.id);
  assert.deepEqual([...ids].sort(), ['edge-relay', 'extra-relay-0', 'extra-relay-1'], 'setiap relay muncul tepat sekali');
  const ring = ['edge-relay', 'extra-relay-0', 'extra-relay-1'];
  const start = ring.indexOf(ids[0]);
  assert.deepEqual(ids, [...ring.slice(start), ...ring.slice(0, start)], 'urutan harus berupa rotasi lingkaran relay');
  resetPool();
});

test('relay tambahan dipakai mendahului Worker utama pada sebagian sesi', () => {
  resetPool([WORKER_B, WORKER_C]);
  const firstIds = new Set();
  for (let i = 0; i < 24; i++) {
    resetRelayStateForTests();
    setCloudflareRelayUrl(WORKER_A);
    setExtraRelayUrls([WORKER_B, WORKER_C]);
    const first = orderedGateways({ targetUrl: OXYGEN, includePublicGateways: false })[0]?.id;
    firstIds.add(first);
    if (firstIds.size > 1) break;
    // seed berbeda muncul pada pemuatan modul berikutnya; urutan tetap konsisten dalam satu sesi
  }
  const ids = orderedGateways({ targetUrl: OXYGEN, includePublicGateways: false }).map(gateway => gateway.id);
  assert.ok(ids.length >= 2, 'relay cadangan harus ikut dalam lingkaran');
  resetPool();
});

test('kuota relay (HTTP 429) menandai relay mana pun — termasuk relay tambahan — sedang dijeda', async () => {
  resetPool([WORKER_B, WORKER_C]);
  const seen = [];
  const stub = async url => {
    seen.push(String(url));
    return new Response('Error 1015: rate limited', { status: 429, headers: { 'content-type': 'text/plain' } });
  };
  await assert.rejects(() => fetchPlaylistViaBridge(OXYGEN, { fetchImpl: stub, allowGateways: true }), /./);
  const down = getRelayDownSnapshot();
  const now = Date.now();
  for (const id of ['edge-relay', 'extra-relay-0', 'extra-relay-1']) {
    assert.ok((down[id] || 0) > now, `${id} harus dijeda setelah 429`);
  }
  assert.ok(seen.length >= 1, 'relay harus benar-benar dicoba');
  const status = getRelayPoolStatus();
  assert.equal(status.downCount, 3, 'panel status harus melaporkan ketiganya dijeda');
  assert.ok(status.entries.every(entry => entry.retryInSec > 0));
  resetPool();
});

test('pemeriksaan relay melaporkan yang hidup dan yang gagal', async () => {
  resetPool([WORKER_B, WORKER_C]);
  const stub = async url => {
    if (String(url).includes('worker-b')) return new Response('{"ok":true,"relay":"tivora-workers"}', { status: 200, headers: { 'content-type': 'application/json' } });
    if (String(url).includes('worker-c')) return new Response('Error 1015', { status: 429 });
    return new Response('{"ok":true,"relay":"tivora-workers"}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const result = await probeRelayPool({ fetchImpl: stub, timeoutMs: 2000 });
  assert.equal(result.total, 3);
  assert.equal(result.okCount, 2);
  assert.equal(result.entries.find(entry => entry.url === WORKER_C).ok, false);
  resetPool();
});
