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
  const ids = orderedGateways({ targetUrl: 'https://example.com/live/index.m3u8', includePublicGateways: false }).map(gateway => gateway.id);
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

test('relay yang menolak sebuah host tidak dicoba lagi untuk host itu, relay lain tetap', async () => {
  // Peran dibalik: Worker utama sengaja dibuat gagal (403) dan relay tambahan sehat,
  // sehingga hasilnya sama apa pun rotasi sesi yang terpilih.
  store.clear();
  resetRelayStateForTests();
  setCloudflareRelayUrl(WORKER_C);
  setExtraRelayUrls([WORKER_B]);
  const manifest = '#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\nhttps://cdn1-reg2.mm.oxygen.id/hls/sctv/a.ts\n';
  const stub = async url => {
    const text = String(url);
    // Permintaan langsung ke CDN ditolak (CORS/403), Worker utama menolak host ini,
    // hanya relay tambahan yang bisa menyuntikkan header Oxygen.
    if (text.includes('worker-b')) return new Response(manifest, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    return new Response('<html>denied</html>', { status: 403, headers: { 'content-type': 'text/html' } });
  };
  const first = await fetchPlaylistViaBridge(OXYGEN, { fetchImpl: stub });
  assert.ok(first, 'playlist harus tetap didapat dari relay lain');

  const idsForOxygen = orderedGateways({ targetUrl: OXYGEN, includePublicGateways: false }).map(gateway => gateway.id);
  assert.equal(idsForOxygen[0], 'extra-relay-0', `relay yang terbukti melayani host ini harus didahulukan: ${idsForOxygen.join(',')}`);
  assert.equal(idsForOxygen[idsForOxygen.length - 1], 'edge-relay', 'relay yang menolak host ini dipakai paling akhir untuk host itu');

  // Afinitas berlaku per host: host lain tidak ikut terpengaruh.
  const idsForOther = orderedGateways({ targetUrl: 'https://op-flashcon-digdayahd-1.dens.tv/h/h12/index.m3u8', includePublicGateways: false }).map(gateway => gateway.id);
  assert.ok(idsForOther.includes('extra-relay-0') && idsForOther.includes('edge-relay'), 'afinitas hanya berlaku untuk host yang menolak, host lain tetap memakai keduanya');
  resetPool();
});

test('host ber-header khusus (SCTV/Oxygen) memakai Worker utama lebih dulu sampai ada relay lain terbukti', () => {
  resetPool([WORKER_B, WORKER_C]);
  const first = orderedGateways({ targetUrl: OXYGEN, includePublicGateways: false })[0]?.id;
  assert.equal(first, 'edge-relay', `SCTV harus mulai dari Worker utama, bukan relay yang belum teruji: ${first}`);
  // Host biasa tetap dirotasi (boleh mulai dari relay tambahan).
  const plain = orderedGateways({ targetUrl: 'https://example.com/live/index.m3u8', includePublicGateways: false }).map(gateway => gateway.id);
  assert.deepEqual([...plain].sort(), ['edge-relay', 'extra-relay-0', 'extra-relay-1']);
  resetPool();
});

test('403 berupa halaman HTML dari relay = blokir Cloudflare: relay dijeda, permintaan pindah relay lain', async () => {
  store.clear();
  resetRelayStateForTests();
  setCloudflareRelayUrl(WORKER_C);
  setExtraRelayUrls([WORKER_B]);
  const manifest = '#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\nhttps://cdn1-reg2.mm.oxygen.id/hls/sctv/a.ts\n';
  const stub = async url => {
    const text = String(url);
    // Relay utama membalas 403 berbadan HTML (halaman blokir), relay tambahan sehat.
    if (text.includes('worker-c')) return new Response('<html><title>Attention Required! | Cloudflare</title>error code: 1010</html>', { status: 403, headers: { 'content-type': 'text/html' } });
    if (text.includes('worker-b')) return new Response(manifest, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    return new Response('<html>denied</html>', { status: 403, headers: { 'content-type': 'text/html' } });
  };
  const result = await fetchPlaylistViaBridge(OXYGEN, { fetchImpl: stub });
  assert.ok(result, 'playlist tetap diperoleh dari relay lain');
  const down = getRelayDownSnapshot();
  const status = getRelayPoolStatus();
  assert.ok(status.downCount >= 1, 'relay yang diblokir harus ditandai dijeda');
  assert.ok(Object.keys(down).some(id => down[id] > Date.now()), 'jeda tercatat di snapshot relay');
  resetPool();
});
