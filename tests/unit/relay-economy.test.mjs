import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  clearChannelHealthCache,
  getCachedChannelHealth,
  healthCacheTtl,
  setCachedChannelHealth,
} from '../../src/lib/channel-health.js';

test('status Online di-cache 4 menit agar relay tidak diprobe tiap menit', () => {
  assert.equal(healthCacheTtl('online'), 4 * 60 * 1000);
  assert.equal(healthCacheTtl('offline'), 150 * 1000);
  assert.equal(healthCacheTtl('unknown'), 150 * 1000);
});

test('cache mengembalikan status sampai kedaluwarsa lalu dibuang', () => {
  clearChannelHealthCache();
  const start = 1_000_000;
  setCachedChannelHealth('ch-1', 'online', start);
  assert.equal(getCachedChannelHealth('ch-1', start + 1000), 'online');
  assert.equal(getCachedChannelHealth('ch-1', start + 3 * 60 * 1000), 'online', 'masih segar di menit ke-3');
  assert.equal(getCachedChannelHealth('ch-1', start + 4 * 60 * 1000 + 1), null, 'kedaluwarsa setelah 4 menit');
  assert.equal(getCachedChannelHealth('ch-1', start), null, 'entri yang dibuang tidak kembali');

  setCachedChannelHealth('ch-2', 'offline', start);
  assert.equal(getCachedChannelHealth('ch-2', start + 149_000), 'offline');
  assert.equal(getCachedChannelHealth('ch-2', start + 151_000), null);
});

test('status bisa diperbarui setelah pemeriksaan ulang', () => {
  clearChannelHealthCache();
  setCachedChannelHealth('ch-3', 'offline', 5000);
  setCachedChannelHealth('ch-3', 'online', 6000);
  assert.equal(getCachedChannelHealth('ch-3', 7000), 'online');
});

test('probe latar belakang dijeda selama pemutar terbuka dan tidak dipaksa ulang', async () => {
  const source = await readFile(new URL('../../src/lib/channel-health.js', import.meta.url), 'utf8');
  assert.match(source, /\{ realtimeFast = false, paused = false[^}]*\} = \{\}/, 'hook menerima opsi paused');
  assert.match(source, /if \(!bootReady \|\| paused\) return undefined;/, 'probe terjadwal & berkala berhenti saat paused');
  const periodic = source.slice(source.indexOf('const intervalMs'), source.indexOf('clearInterval(intervalId)'));
  assert.doesNotMatch(periodic, /force: true/, 'penyegaran berkala tidak memaksa semua channel diprobe');
  assert.match(periodic, /slice\(0, (?:16|Math\.min\(16, probeLimit\))\)/, 'batch berkala dibatasi 16 channel');

  const app = await readFile(new URL('../../src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /paused: Boolean\(playerChannel\)/, 'App menjeda probe saat pemutar terbuka');
});

test('daftar saluran ikut auto-hide di layar penuh (native & viewport) sebagai panel geser', async () => {
  const player = await readFile(new URL('../../src/components/Player.jsx', import.meta.url), 'utf8');
  const css = await readFile(new URL('../../src/styles.css', import.meta.url), 'utf8');

  // Layar penuh diminta pada layout, bukan hanya video, agar panel ikut berada
  // di dalam elemen layar penuh — inilah sebab daftar tidak pernah muncul.
  assert.match(player, /const target = layoutRef\.current \|\| stageRef\.current;/);
  assert.match(player, /if \(request\) \{ await request\.call\(target\); return; \}/);
  assert.match(player, /element === layoutRef\.current \|\| element === stageRef\.current/, 'listener mengenali layout sebagai layar penuh');
  assert.match(player, /const channelsIdleEligible = fullscreen \|\|/, 'layar penuh tetap dijadwalkan menyembunyi');
  assert.match(player, /channelsHiderRef\.current\?\.showNow\(\);/, 'daftar tampil lebih dulu lalu auto-hide');
  assert.match(player, /overlay=\{fullscreen\}/, 'sidebar tahu ia tampil sebagai overlay');
  assert.match(player, /if \(fullscreenRef\.current\) channelsHiderRef\.current\?\.hideNow\(\);/, 'memilih channel menutup panel');

  assert.match(css, /\.player-layout:fullscreen \.player-channel-sidebar,[\s\S]{0,260}position: absolute/, 'sidebar menjadi panel geser saat layar penuh perangkat');
  assert.match(css, /\.player-layout:fullscreen\.channels-hidden \.player-channel-sidebar,[\s\S]{0,160}translateX\(102%\)/, 'panel geser ikut menyembunyikan diri');
  assert.match(css, /\.player-layout:fullscreen \.channels-reveal-handle,[\s\S]{0,80}display: flex/, 'tombol Daftar tersedia di layar penuh');
  assert.match(css, /\.player-modal-viewport \.player-layout\.channels-hidden \.player-channel-sidebar \{[\s\S]{0,120}translateX\(102%\)/, 'viewport fullscreen tetap bekerja');

  // Bilah kontrol (kualitas, statistik, PiP, rasio, layar penuh) tidak boleh
  // terdorong keluar layar saat layar penuh: stage & kontrol diposisikan absolut.
  assert.match(css, /\.player-layout:fullscreen \.player-main > \.video-stage,[\s\S]{0,260}position: absolute/, 'video mengisi layar secara absolut');
  assert.match(css, /\.player-layout:fullscreen \.video-controls,[\s\S]{0,200}bottom: 0/, 'bilah kontrol dipatok ke bawah layar');
  assert.match(player, /onMouseMove=\{wakeControls\} onTouchStart=\{wakeControls\} onWheel=\{wakeControls\}/, 'bilah kontrol bangun dari sentuhan/kursor/roda');
  assert.match(player, /className="controls-restore"/, 'ada tombol pemuncul bilah kontrol');
  assert.match(player, /setControlsVisible\(true\);\s*\n\s*armControlsTimer\(\);/, 'bilah kontrol tampil saat masuk layar penuh');

  // Panel daftar tidak boleh menutupi tombol kualitas/statistik/PiP/rasio.
  assert.match(css, /\.player-layout:fullscreen \.video-controls,[\s\S]{0,180}z-index: 52/, 'bilah kontrol di atas panel daftar');
  assert.match(css, /\.player-layout:fullscreen \.player-channel-sidebar,[\s\S]{0,220}bottom: 66px/, 'panel daftar berhenti di atas bilah kontrol');
  assert.match(css, /\.quality-panel\.floating,[\s\S]{0,220}z-index: 60/, 'panel kualitas di atas panel daftar');
  assert.match(player, /if \(fullscreenRef\.current\) channelsHiderRef\.current\?\.hideNow\(\);\s*\n\s*setQualityOpen/, 'membuka panel kualitas menutup panel daftar');
});

test('halaman dibuka ringan: batch kartu lebih kecil, EPG ditunda, kartu hemat render', async () => {
  const app = await readFile(new URL('../../src/App.jsx', import.meta.url), 'utf8');
  const guide = await readFile(new URL('../../src/lib/use-programme-guide.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../../src/styles.css', import.meta.url), 'utf8');

  assert.match(app, /const PAGE_SIZE = 24;/, 'batch awal 24 kartu, bukan 36');
  assert.match(guide, /requestIdleCallback\(\(\) => refresh\(\), \{ timeout: 2500 \}\)/, 'EPG dimuat saat idle');
  assert.match(guide, /setTimeout\(\(\) => refresh\(\), 1200\)/, 'fallback tanpa requestIdleCallback');
  assert.match(css, /\.channel-card \{\s*content-visibility: auto;\s*contain-intrinsic-size: auto var\(--card-h\);/, 'kartu di luar layar tidak dirender');
});
