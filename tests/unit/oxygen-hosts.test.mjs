import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fastestOxygenUrl,
  isOxygenMirrorCandidate,
  oxygenMirrorUrls,
  resetOxygenMirrorCacheForTests,
} from '../../src/lib/oxygen-hosts.js';

// Oxygen menyajikan kanal yang sama dari beberapa edge. Terukur lewat /api/diag:
// manifest SCTV yang sama 2,15 detik dari cdn1-reg3 dan 3,5 detik dari
// cdn1-reg4. Balapan memilih yang tercepat; URL asli selalu ikut berlomba.

const RELAY = 'https://relay.test';
const SCTV = 'https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function fakeFetch({ delays = {}, bodies = {} } = {}) {
  const calls = [];
  const fetchImpl = (url, options = {}) => {
    calls.push({ url, signal: options.signal });
    const target = new URL(new URL(url).searchParams.get('url')).hostname;
    const delay = delays[target] ?? 20;
    const body = bodies[target] ?? '#EXTM3U\n#EXT-X-VERSION:3\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve({ ok: true, status: 200, text: async () => body }), delay);
      options.signal?.addEventListener?.('abort', () => {
        clearTimeout(timer);
        reject(Object.assign(new Error('dibatalkan'), { name: 'AbortError' }));
      }, { once: true });
    });
  };
  return { fetchImpl, calls };
}

test('edge Oxygen yang dikenal dipakai, cdn2-reg2 yang menolak tidak pernah dipakai', () => {
  assert.deepEqual(oxygenMirrorUrls(SCTV), [
    'https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8',
    'https://cdn1-reg3.mm.oxygen.id/hls/sctv/index.m3u8',
    'https://cdn1-reg4.mm.oxygen.id/hls/sctv/index.m3u8',
  ]);
  assert.equal(isOxygenMirrorCandidate(SCTV), true);
  assert.deepEqual(oxygenMirrorUrls('https://cdn2-reg2.mm.oxygen.id/hls/sctv/index.m3u8'), [], 'cdn2-reg2 menjawab 403');
  assert.deepEqual(oxygenMirrorUrls('https://cdn1-reg2.mm.oxygen.id:8443/hls/sctv/index.m3u8'), [], 'port non-443 dilewati');
  assert.deepEqual(oxygenMirrorUrls('https://allcutv.rctiplus.id/gtv2023.m3u8'), [], 'host lain tidak disentuh');
});

test('manifest diambil dari edge tercepat dan sisanya dibatalkan', async () => {
  resetOxygenMirrorCacheForTests();
  const { fetchImpl, calls } = fakeFetch({ delays: { 'cdn1-reg2.mm.oxygen.id': 80, 'cdn1-reg3.mm.oxygen.id': 10, 'cdn1-reg4.mm.oxygen.id': 300 } });
  const winner = await fastestOxygenUrl(SCTV, { fetchImpl, relayUrl: RELAY, timeout: 500 });
  assert.equal(winner, 'https://cdn1-reg3.mm.oxygen.id/hls/sctv/index.m3u8');
  assert.equal(calls.length, 3, 'ketiga edge diuji sekali');
  assert.ok(calls.every(call => call.url.startsWith(`${RELAY}?url=`)), 'semua permintaan lewat relay');
  assert.ok(calls.every(call => call.signal?.aborted), 'edge yang kalah dibatalkan, bukan dibiarkan menggantung');
});

test('hasil balapan diingat sehingga putar ulang tidak memeriksa ulang', async () => {
  resetOxygenMirrorCacheForTests();
  const first = fakeFetch({ delays: { 'cdn1-reg3.mm.oxygen.id': 5 } });
  await fastestOxygenUrl(SCTV, { fetchImpl: first.fetchImpl, relayUrl: RELAY, timeout: 400 });
  const second = fakeFetch();
  const winner = await fastestOxygenUrl('https://cdn1-reg4.mm.oxygen.id/hls/sctv/index.m3u8', { fetchImpl: second.fetchImpl, relayUrl: RELAY, timeout: 400 });
  assert.equal(winner, 'https://cdn1-reg3.mm.oxygen.id/hls/sctv/index.m3u8', 'edge tercepat dipakai lagi untuk path yang sama');
  assert.equal(second.calls.length, 0, 'tidak ada permintaan baru saat masih dalam masa berlaku');
});

test('gagal semua, waktu habis, atau dibatalkan tetap mengembalikan string kosong', async () => {
  resetOxygenMirrorCacheForTests();
  const html = fakeFetch({ bodies: { 'cdn1-reg2.mm.oxygen.id': '<html>403</html>', 'cdn1-reg3.mm.oxygen.id': '<html>403</html>', 'cdn1-reg4.mm.oxygen.id': '<html>403</html>' } });
  assert.equal(await fastestOxygenUrl(SCTV, { fetchImpl: html.fetchImpl, relayUrl: RELAY, timeout: 300 }), '', 'isi non-playlist tidak diterima');

  resetOxygenMirrorCacheForTests();
  const slow = fakeFetch({ delays: { 'cdn1-reg2.mm.oxygen.id': 5000, 'cdn1-reg3.mm.oxygen.id': 5000, 'cdn1-reg4.mm.oxygen.id': 5000 } });
  assert.equal(await fastestOxygenUrl(SCTV, { fetchImpl: slow.fetchImpl, relayUrl: RELAY, timeout: 60 }), '', 'waktu habis → pakai URL asli');

  resetOxygenMirrorCacheForTests();
  const controller = new AbortController();
  controller.abort();
  const aborted = fakeFetch();
  assert.equal(await fastestOxygenUrl(SCTV, { fetchImpl: aborted.fetchImpl, relayUrl: RELAY, signal: controller.signal }), '', 'permintaan yang sudah dibatalkan tidak berjalan');
  assert.equal(aborted.calls.length, 0);

  resetOxygenMirrorCacheForTests();
  const noRelay = fakeFetch();
  assert.equal(await fastestOxygenUrl(SCTV, { fetchImpl: noRelay.fetchImpl, relayUrl: '', timeout: 100 }), '', 'tanpa relay tidak ada balapan');
});

test('browser tanpa Promise.any melewati balapan dan tetap memakai URL asli', async () => {
  resetOxygenMirrorCacheForTests();
  const original = Promise.any;
  const probe = fakeFetch();
  try {
    Promise.any = undefined;
    assert.equal(await fastestOxygenUrl(SCTV, { fetchImpl: probe.fetchImpl, relayUrl: RELAY, timeout: 100 }), '');
    assert.equal(probe.calls.length, 0, 'tidak ada permintaan yang menggantung');
  } finally {
    Promise.any = original;
    resetOxygenMirrorCacheForTests();
  }
});

test('pemutar memakai pemilih edge hanya untuk sumber Oxygen langsung', () => {
  const engine = fs.readFileSync(path.join(root, 'src/lib/playback-engine.js'), 'utf8');
  assert.match(engine, /source\?\.direct && !pending\.mode && String\(source\.streamUrl \|\| ''\)\.includes\('oxygen\.id'\)/, 'balapan hanya untuk sumber langsung Oxygen');
  assert.match(engine, /const mirror = await this\.oxygenMirror\(source\.streamUrl, controller\.signal\);/, 'hasil balapan dipakai sebagai sumber');
  assert.match(engine, /import\('\.\/oxygen-hosts\.js'\)/, 'modul pemilih edge dimuat malas');
  assert.match(engine, /if \(!live\(\)\) return;/, 'generasi lama tetap dibatalkan setelah balapan');
});
