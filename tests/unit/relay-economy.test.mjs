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
  assert.match(source, /\{ realtimeFast = false, paused = false \} = \{\}/, 'hook menerima opsi paused');
  assert.match(source, /if \(!bootReady \|\| paused\) return undefined;/, 'probe terjadwal & berkala berhenti saat paused');
  const periodic = source.slice(source.indexOf('const intervalMs'), source.indexOf('clearInterval(intervalId)'));
  assert.doesNotMatch(periodic, /force: true/, 'penyegaran berkala tidak memaksa semua channel diprobe');
  assert.match(periodic, /slice\(0, 16\)/, 'batch berkala dibatasi 16 channel');

  const app = await readFile(new URL('../../src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /paused: Boolean\(playerChannel\)/, 'App menjeda probe saat pemutar terbuka');
});

test('daftar saluran ikut auto-hide di layar penuh sebagai panel geser', async () => {
  const player = await readFile(new URL('../../src/components/Player.jsx', import.meta.url), 'utf8');
  const css = await readFile(new URL('../../src/styles.css', import.meta.url), 'utf8');

  assert.match(player, /viewportFullscreenRef/, 'keadaan layar penuh dilacak di handler');
  assert.match(player, /const channelsIdleEligible = viewportFullscreen \|\|/, 'layar penuh tetap dijadwalkan menyembunyi');
  assert.match(player, /channelsHiderRef\.current\?\.showNow\(\);/, 'daftar tampil lebih dulu saat masuk layar penuh lalu auto-hide');
  assert.match(player, /const wakeChannels = useCallback\(\(\) => \{ channelsHiderRef\.current\?\.wake\(\); \}, \[\]\)/, 'gerakan kursor di layar penuh ikut memunculkan daftar');
  assert.match(player, /overlay=\{viewportFullscreen\}/, 'sidebar tahu ia tampil sebagai overlay');
  assert.match(player, /className=\{`player-channel-sidebar \$\{overlay \? 'is-overlay' : ''\}`\}/, 'kelas overlay dipasang');

  assert.match(css, /\.player-modal-viewport \.player-channel-sidebar\.is-overlay,[\s\S]{0,240}position: absolute/, 'sidebar menjadi panel geser di layar penuh');
  assert.match(css, /\.player-modal-viewport \.player-layout\.channels-hidden \.player-channel-sidebar \{[\s\S]{0,120}translateX\(102%\)/, 'panel geser ikut menyembunyikan diri');
  assert.match(css, /\.player-modal-viewport \.channels-reveal-handle \{ display: flex; \}/, 'tombol Daftar tetap tersedia di layar penuh');
  assert.match(css, /transition: transform \.24s cubic-bezier\(\.22, \.61, \.36, 1\), opacity \.18s linear/, 'animasi panel hanya transform & opacity');
  assert.match(css, /:root\[data-perf="lite"\] \.player-modal-viewport \.player-channel-sidebar,[\s\S]{0,320}transition-property: transform, opacity !important/, 'mode ringan tetap memakai transisi murah');
});
