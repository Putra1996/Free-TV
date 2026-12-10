import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  canonicalChannelBaseKey,
  inferCategory,
  isQuarantinedStreamUrl,
  knownCatalogIdentity,
  resolveIndonesianStationIdentity,
  stableId,
} from '../../lib/playlist.mjs';

const root = process.cwd();
const library = fs.readFileSync(path.join(root, 'src/lib/library.js'), 'utf8');
const playlist = fs.readFileSync(path.join(root, 'lib/playlist.mjs'), 'utf8');

test('BOOT: pekerjaan berat tidak lagi berjalan di initializer useState', () => {
  // Regresi yang pernah terjadi: membaca 1,6 MB localStorage + hidrasi 5.000 kanal
  // di dalam useState(() => …) menunda paint pertama (LCP 2,6 s).
  assert.match(library, /function computeBootState\(\)/, 'pekerjaan boot diekstrak ke fungsi sendiri');
  assert.match(library, /const \[sources, setSources\] = useState\(\(\) => EMPTY_BOOT_STATE\.sources\);/, 'daftar sumber dimulai kosong');
  assert.match(library, /const \[initialized, setInitialized\] = useState\(false\);/, 'status inisialisasi dimulai dari false');
  const bootEffect = /useEffect\(\(\) => \{[\s\S]{0,700}computeBootState\(\)[\s\S]{0,400}startTransition\(\(\) => \{[\s\S]{0,400}setSources\(boot\.sources\)/.exec(library);
  assert.ok(bootEffect, 'computeBootState dijalankan setelah paint, di dalam useEffect + startTransition');
  assert.equal(/useState\(\(\) => \{\s*try \{\s*localStorage\.removeItem\('tivora\.preset-pack\.v2'\)/.test(library), false,
    'blok migrasi preset tidak boleh kembali ke initializer useState');
});

test('BOOT: initializer tetap menangani localStorage rusak tanpa membuat halaman putih', () => {
  assert.match(library, /catch \{[\s\S]{0,160}EMPTY_BOOT_STATE, needsPresetSync: true, forceFreshPresets: true[\s\S]{0,40}\}/, 'kegagalan baca disiapkan sebagai fallback');
  assert.match(library, /setInitialized\(true\);/, 'status inisialisasi tetap diselesaikan setelah boot');
});

test('CACHE: fungsi murni katalog memakai memo terbatas', () => {
  for (const name of ['inferCategory', 'knownCatalogIdentity', 'resolveIndonesianStationIdentity', 'canonicalChannelBaseKey', 'isQuarantinedStreamUrl']) {
    assert.match(playlist, new RegExp(`function ${name}Uncached\\(`), `${name} punya versi tanpa cache`);
  }
  assert.match(playlist, /const stableIdCache = new Map\(\);/, 'stableId memakai cache sendiri');
  assert.match(playlist, /const MEMO_LIMIT = 8000;/, 'cache dibatasi agar sesi panjang tidak menahan memori');
  assert.match(playlist, /function memoValue\(cache, key, compute\)/, 'helper memo tunggal');
});

test('CACHE: panggilan berulang menghasilkan nilai identik dan tidak tertukar', () => {
  const name = 'TVRI Jawa Tengah (720p)';
  const url = 'https://ott-balancer.tvri.go.id/live/eds/Jateng/hls/Jateng.m3u8';
  assert.equal(resolveIndonesianStationIdentity(name, { url }), resolveIndonesianStationIdentity(name, { url }));
  assert.equal(inferCategory(name, 'TV Indonesia', url), inferCategory(name, 'TV Indonesia', url));
  assert.equal(canonicalChannelBaseKey(name), canonicalChannelBaseKey(name));
  assert.equal(stableId(url), stableId(url));
  assert.notEqual(stableId(url), stableId(`${url}?x=1`), 'cache tidak boleh menyatukan kunci berbeda');
  assert.deepEqual(knownCatalogIdentity(url), knownCatalogIdentity(url));
  assert.equal(isQuarantinedStreamUrl(url), isQuarantinedStreamUrl(url));
  // Argumen berbeda tetap menghasilkan kategori berbeda (tidak ada tabrakan kunci).
  assert.notEqual(inferCategory('Kanal A', 'Berita', 'https://a.example/x.m3u8'), inferCategory('Kanal A', 'Anak-anak', 'https://a.example/x.m3u8'));
});

test('CACHE: lintasan kedua atas seluruh katalog jauh lebih murah', () => {
  const files = ['utama', 'bonetv', 'geulistv', 'goblogtv', 'nusantara', 'daerah', 'hiburan', 'olahraga', 'berita'];
  const channels = files.flatMap(file => JSON.parse(fs.readFileSync(path.join(root, 'public/katalog', `${file}.json`), 'utf8')).channels);
  const pass = () => {
    const started = performance.now();
    for (const channel of channels) {
      const resolved = resolveIndonesianStationIdentity(channel.name, { tvgId: channel.tvgId || '', url: channel.url });
      inferCategory(resolved, channel.group || channel.category || '', channel.url);
      canonicalChannelBaseKey(resolved);
      stableId(channel.url);
      isQuarantinedStreamUrl(channel.url);
    }
    return performance.now() - started;
  };
  const cold = pass();
  const warm = pass();
  assert.ok(channels.length > 4000, 'katalog harus besar agar pengukuran bermakna');
  assert.ok(warm * 3 < cold, `lintasan kedua harus minimal 3× lebih cepat (dingin ${cold.toFixed(1)} ms, hangat ${warm.toFixed(1)} ms)`);
});

test('GAMBAR: logo kanal menyertakan dimensi eksplisit agar tidak menggeser tata letak', () => {
  const logo = fs.readFileSync(path.join(root, 'src/components/ChannelLogo.jsx'), 'utf8');
  assert.match(logo, /width=\{small \? 48 : 110\}/);
  assert.match(logo, /height=\{small \? 35 : 58\}/);
  assert.match(logo, /loading="lazy"/);
  assert.match(logo, /decoding="async"/);
  assert.match(logo, /alt=""/, 'logo dekoratif tetap tanpa teks alternatif');
});
