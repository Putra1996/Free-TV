import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Stub localStorage sebelum modul relay dimuat, karena nilainya dibaca saat
// fungsi dipanggil (bukan saat import).
const store = new Map();
globalThis.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)); },
  removeItem: key => { store.delete(key); },
};

const relay = await import('../../src/lib/https-relay.js');

test('relay cadangan disimpan, divalidasi https, dan dibatasi 8', () => {
  store.clear();
  assert.deepEqual(relay.getExtraRelayUrls(), [], 'bawaan kosong');

  const saved = relay.setExtraRelayUrls(`
    https://relay-kedua.contoh.workers.dev
    http://tidak-aman.contoh.com
    https://relay-vps.contoh.net/?url=
    https://relay-kedua.contoh.workers.dev
    https://relay-tiga.contoh.com/path/
    https://relay-empat.contoh.com
  `);
  assert.deepEqual(saved, [
    'https://relay-kedua.contoh.workers.dev',
    'https://relay-vps.contoh.net',
    'https://relay-tiga.contoh.com/path',
    'https://relay-empat.contoh.com',
  ], 'hanya https, tanpa duplikat, query dibuang');


  assert.deepEqual(relay.getExtraRelayUrls(), saved, 'tersimpan dan terbaca ulang');

  const overflow = relay.setExtraRelayUrls(Array.from({ length: 12 }, (_, i) => `https://relay-${i}.example.workers.dev`));
  assert.equal(overflow.length, 8, 'batas atas 8 relay');

  const emptied = relay.setExtraRelayUrls('');
  assert.deepEqual(emptied, []);
  assert.equal(store.has('tivora.relay-extra.v1'), false, 'kunci dihapus saat dikosongkan');
});

test('placeholder {url} dipertahankan apa adanya', () => {
  const saved = relay.setExtraRelayUrls(['https://relay.contoh.com/play/{url}']);
  assert.deepEqual(saved, ['https://relay.contoh.com/play/{url}']);
});

test('relay cadangan dipakai sebagai gateway setelah relay utama', () => {
  store.clear();
  relay.setExtraRelayUrls(['https://relay-kedua.contoh.workers.dev']);
  const gateways = relay.orderedGateways({
    targetUrl: 'https://live.dens.tv/hls/abc/index.m3u8',
    targetProtocol: 'https:',
    upstreamHeaders: { referer: 'https://www.dens.tv/' },
    rewrite: true,
  });
  const ids = gateways.map(gateway => gateway.id);
  const extraIndex = ids.indexOf('extra-relay-0');
  assert.ok(extraIndex >= 0, `gateway cadangan harus ada: ${ids.join(',')}`);
  assert.ok(ids.slice(extraIndex + 1).length > 0, 'gateway publik tetap jadi cadangan terakhir');

  const built = gateways[extraIndex].buildUrl('https://live.dens.tv/hls/abc/index.m3u8');
  assert.ok(built.startsWith('https://relay-kedua.contoh.workers.dev?url='), built);
  assert.match(built, /referer=/, 'header sumber tetap ikut dikirim');
});

test('relay cadangan dihitung sebagai relay yang mampu dan dipakai untuk Cast', () => {
  store.clear();
  relay.resetRelayStateForTests();
  assert.equal(relay.hasCapableStreamRelay(), Boolean(relay.getPlaybackEdgeRelayUrl()));
  relay.setExtraRelayUrls(['https://relay-kedua.contoh.workers.dev']);
  assert.equal(relay.hasCapableStreamRelay(), true, 'cukup dengan relay cadangan');
  assert.ok(relay.getCastRelayCandidates().includes('https://relay-kedua.contoh.workers.dev'));
  store.clear();
  relay.resetRelayStateForTests();
});

test('adaptor relay mandiri untuk VPS tersedia dan memakai origin publik', async () => {
  const server = await readFile(new URL('../../deploy/relay-server.mjs', import.meta.url), 'utf8');
  assert.match(server, /import handler from '\.\.\/api\/relay\.js'/);
  assert.match(server, /x-forwarded-proto/, 'mengikuti protokol reverse proxy');
  assert.match(server, /PUBLIC_ORIGIN/, 'origin publik bisa dipaksa lewat env');
  assert.match(server, /listen\(port, '0\.0\.0\.0'/, 'mendengar di semua antarmuka');

  const docs = await readFile(new URL('../../docs/relay-cadangan.md', import.meta.url), 'utf8');
  assert.match(docs, /Oracle Cloud Always Free/);
  assert.match(docs, /Deno Deploy[\s\S]{0,120}April 2027/, 'memperingatkan Deno Deploy ditutup');
  assert.match(docs, /Val Town[\s\S]{0,160}Jan 2027/, 'memperingatkan Val Town wind-down');
  assert.match(docs, /Cloudflare Pages Functions[\s\S]{0,160}kuota/, 'menjelaskan Pages Functions berbagi kuota');
});
