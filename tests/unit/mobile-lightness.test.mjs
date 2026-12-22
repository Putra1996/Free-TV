import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

import { fetchCatalogIndex, staticPlaylistApi } from '../../src/lib/library.js';
import { buildCatalogIndex } from '../../scripts/build-catalog-json.mjs';
import { parseM3U } from '../../lib/playlist.mjs';

const catalogDir = path.join(process.cwd(), 'public', 'katalog');
const mirroredBoneTv = 'https://putra1996.github.io/Free-TV/public/katalog/bonetv.m3u';

test('katalog JSON hasil build tetap sinkron dengan file M3U', () => {
  const files = fs.readdirSync(catalogDir).filter(name => name.endsWith('.m3u'));
  assert.ok(files.length >= 10, 'katalog M3U harus tersedia');

  for (const file of files) {
    const manual = fs.readFileSync(path.join(catalogDir, file), 'utf8');
    const expected = buildCatalogIndex(file, manual);
    const jsonPath = path.join(catalogDir, file.replace(/\.m3u$/i, '.json'));
    assert.ok(fs.existsSync(jsonPath), `JSON katalog hilang untuk ${file}; jalankan npm run catalog:json`);

    const stored = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.equal(stored.v, 1, `${file}: versi format harus 1`);
    assert.equal(stored.channels.length, expected.channels.length, `${file}: jumlah channel JSON harus sama dengan M3U`);
    assert.deepEqual(stored.channels, expected.channels, `${file}: JSON katalog kedaluwarsa — jalankan npm run catalog:json`);

    // Bentuk ringkas: field berat yang tidak dipakai tidak boleh ikut tersimpan.
    const parsed = parseM3U(manual, { title: file });
    assert.equal(stored.channels.length, parsed.channels.length);
    assert.equal(typeof stored.channels[0].id, 'string');
    assert.equal(typeof stored.channels[0].url, 'string');
    assert.equal(stored.channels[0].number, undefined, `${file}: nomor dihitung saat hidrasi, tidak perlu disimpan`);
  }
});

test('hosting statis membaca JSON katalog lebih dulu tanpa mengunduh M3U', async () => {
  const payload = {
    v: 1,
    skipped: 3,
    channels: [
      { id: 'ch-json-1', name: 'Bone TV Uji', url: 'https://cdn.example/a.m3u8', category: 'Hiburan' },
      { id: 'ch-json-2', name: 'Bone TV Uji 2', url: 'https://cdn.example/b.m3u8', category: 'Hiburan', quality: '720p' },
    ],
  };
  const requested = [];
  const mockFetch = async url => {
    requested.push(String(url));
    if (String(url).includes('goblogtv.json')) {
      return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`M3U tidak boleh diunduh saat JSON tersedia: ${url}`);
  };

  const result = await staticPlaylistApi('/api/playlist', {
    name: 'Goblog TV', url: 'https://putra1996.github.io/Free-TV/public/katalog/goblogtv.m3u',
  }, undefined, mockFetch);

  assert.equal(requested.length, 1, 'hanya satu permintaan: JSON katalog');
  assert.match(requested[0], /\/katalog\/goblogtv\.json$/, 'URL JSON memakai asset base yang sama');
  assert.equal(result.channels.length, 2);
  assert.equal(result.channels[0].name, 'Bone TV Uji');
  assert.equal(result.channels[0].number, 1, 'nomor channel dihitung dari urutan');
  assert.equal(result.channels[1].number, 2);
  assert.equal(result.channels[0].logoUrl, '', 'tanpa logo berarti string kosong, bukan undefined');
  assert.equal(result.skipped, 3);
  assert.equal(result.type, 'url');

  // Cache per slug: permintaan kedua tidak menyentuh jaringan.
  const again = await staticPlaylistApi('/api/playlist', {
    name: 'Goblog TV', url: 'https://putra1996.github.io/Free-TV/public/katalog/goblogtv.m3u',
  }, undefined, mockFetch);
  assert.equal(requested.length, 1, 'JSON katalog di-cache di memori');
  assert.equal(again.channels.length, 2);
});

test('JSON katalog yang tidak tersedia/rusak jatuh kembali ke M3U', async () => {
  const manual = '#EXTM3U\n#EXTINF:-1 group-title="Berita",TVRI Uji\nhttps://cdn.example/tvri.m3u8\n';
  const mockFetch = async url => {
    const text = String(url);
    if (text.endsWith('.json')) return new Response('not found', { status: 404 });
    if (text.endsWith('.m3u')) return new Response(manual, { status: 200, headers: { 'content-type': 'audio/x-mpegurl' } });
    throw new Error(`URL tak terduga: ${url}`);
  };

  const result = await staticPlaylistApi('/api/playlist', { url: mirroredBoneTv, name: 'Bone TV' }, undefined, mockFetch);
  assert.equal(result.channels.length, 1);
  assert.equal(result.channels[0].name, 'TVRI Uji');

  // Permintaan `fresh` (sinkron manual) wajib melewati cache JSON.
  const freshFetch = async url => {
    const text = String(url);
    assert.doesNotMatch(text, /\.json$/, 'permintaan fresh tidak boleh memakai JSON katalog');
    if (text.endsWith('.m3u')) return new Response(manual, { status: 200 });
    throw new Error(`URL tak terduga: ${url}`);
  };
  const fresh = await staticPlaylistApi('/api/playlist', { url: mirroredBoneTv, name: 'Bone TV', fresh: true }, undefined, freshFetch);
  assert.equal(fresh.channels.length, 1);
});

test('fetchCatalogIndex menolak payload yang tidak valid', async () => {
  const bad = await fetchCatalogIndex('tidak-ada', {
    fetchImpl: async () => new Response(JSON.stringify({ v: 2, channels: [] }), { status: 200 }),
  });
  assert.equal(bad, null);

  const offline = await fetchCatalogIndex('offline', { fetchImpl: async () => { throw new Error('jaringan mati'); } });
  assert.equal(offline, null);
});

test('beban ponsel dibatasi: probe digabung, jam dikasar, simpan lokal ditunda', async () => {
  const health = await readFile(new URL('../../src/lib/channel-health.js', import.meta.url), 'utf8');
  assert.match(health, /probeLimit = 28, bootDelay = 850, networkDisabled = false/, 'opsi hemat daya tersedia di hook');
  assert.match(health, /setTimeout\(flush, 300\)/, 'hasil probe digabung per ±300 ms, bukan per channel');
  assert.match(health, /onProgress: queueProgress/, 'progres probe memakai antrean, bukan setState per channel');
  assert.match(health, /if \(networkDisabled\) \{[\s\S]{0,80}setProbing\(false\)/, 'koneksi hemat data melewati probe jaringan');

  const app = await readFile(new URL('../../src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /probeLimit: liteMode \? 10 : isMobile \? 14 : 28/, 'ponsel dan perangkat ringan memeriksa lebih sedikit sumber');
  assert.match(app, /bootDelay: liteMode \? 1800 : isMobile \? 1200 : 850/, 'probe pertama ditunda agar tampilan awal mulus');
  assert.match(app, /networkDisabled: networkHint\.slow/, 'jaringan 2G/hemat data mematikan probe jaringan');
  assert.match(app, /isMobile \? 60000 : 30000/, 'jam halaman tidak lagi memicu render tiap 30 detik di ponsel');
  assert.match(app, /const coarseNow = coarseClock \* 180000;/, 'katalog memakai jam kasar 3 menit');

  const library = await readFile(new URL('../../src/lib/library.js', import.meta.url), 'utf8');
  assert.match(library, /\}, 900\);\s*\n\s*return \(\) => clearTimeout\(handle\);/, 'penyimpanan playlist ditunda sampai keadaan tenang');
});
