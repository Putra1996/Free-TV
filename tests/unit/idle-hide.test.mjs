import test from 'node:test';
import assert from 'node:assert/strict';
import { createIdleHider } from '../../src/lib/idle-hide.js';

// Timer tiruan: memungkinkan menguji perilaku auto-hide tanpa menunggu detik nyata.
function fakeTimers() {
  let time = 0;
  let seq = 0;
  const pending = new Map();
  return {
    now: () => time,
    setTimer(callback, ms) {
      seq += 1;
      pending.set(seq, { at: time + ms, callback });
      return seq;
    },
    clearTimer(id) { pending.delete(id); },
    advance(ms) {
      const target = time + ms;
      let guard = 0;
      while (guard < 1000) {
        guard += 1;
        const due = [...pending.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        time = due[1].at;
        due[1].callback();
      }
      time = target;
    },
    get size() { return pending.size; },
  };
}

function harness(options = {}) {
  const timers = fakeTimers();
  const changes = [];
  const hider = createIdleHider({
    hideAfterMs: 6000,
    throttleMs: 400,
    now: timers.now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    onChange: visible => changes.push(visible),
    ...options,
  });
  return { hider, timers, changes };
}

test('daftar saluran tersembunyi setelah 6 detik menonton tanpa interaksi', () => {
  const { hider, timers, changes } = harness();
  hider.setEligible(true);
  assert.equal(hider.visible, true, 'awalnya tetap tampil');
  timers.advance(5999);
  assert.equal(hider.visible, true);
  timers.advance(1);
  assert.equal(hider.visible, false, 'sembunyi tepat pada 6 detik');
  assert.deepEqual(changes, [false]);
});

test('interaksi memunculkan lagi daftar dan mengulang hitungan', () => {
  const { hider, timers, changes } = harness();
  hider.setEligible(true);
  timers.advance(6000);
  assert.equal(hider.visible, false);
  hider.wake();
  assert.equal(hider.visible, true, 'muncul lagi saat disentuh');
  timers.advance(3000);
  hider.wake(); // throttle: tetap mengulang hitungan
  timers.advance(5999);
  assert.equal(hider.visible, true, 'hitungan diulang dari interaksi terakhir');
  timers.advance(1);
  assert.equal(hider.visible, false);
  assert.deepEqual(changes, [false, true, false]);
});

test('tidak menyembunyi saat siaran belum berjalan atau saat pause/error', () => {
  const { hider, timers } = harness();
  hider.setEligible(false);
  timers.advance(20000);
  assert.equal(hider.visible, true);
  assert.equal(hider.armed, false, 'timer tidak dipasang saat tidak memutar');
});

test('fokus atau pengetikan di dalam daftar menahan penyembunyian', () => {
  const { hider, timers } = harness();
  hider.setEligible(true);
  hider.hold(true);
  timers.advance(30000);
  assert.equal(hider.visible, true, 'daftar tetap ada selama pengguna mengetik');

  hider.hold(false);
  timers.advance(6000);
  assert.equal(hider.visible, false, 'setelah fokus lepas, hitungan berjalan lagi');
});

test('wake saat ditahan tetap membuat daftar tampil, dan dispose menghentikan timer', () => {
  const { hider, timers } = harness();
  hider.setEligible(true);
  hider.hideNow();
  hider.hold(true);
  hider.wake();
  assert.equal(hider.visible, true);
  hider.dispose();
  assert.equal(hider.armed, false);
  assert.equal(timers.size, 0);
  hider.wake();
  assert.equal(hider.visible, true, 'setelah dispose tidak ada perubahan lagi');
});

test('pemutar benar-benar memakai pengatur ini untuk daftar saluran', async () => {
  const { readFile } = await import('node:fs/promises');
  const player = await readFile(new URL('../../src/components/Player.jsx', import.meta.url), 'utf8');
  const css = await readFile(new URL('../../src/styles.css', import.meta.url), 'utf8');

  assert.match(player, /createIdleHider\(\{/, 'Player mengimpor & memakai createIdleHider');
  assert.match(player, /hideAfterMs: CHANNELS_AUTO_HIDE_MS/, 'memakai durasi 6 detik');
  assert.match(player, /channels-hidden/, 'kelas lipat dipasang pada layout');
  assert.match(player, /onPointerMove=\{wakeChannels\}/, 'kursor menggerakkan memunculkan daftar');
  assert.match(player, /onHoldChange=\{holdChannels\}/, 'fokus di daftar menahan penyembunyian');
  assert.match(player, /channels-reveal-handle/, 'ada tombol untuk memunculkan daftar lagi');

  assert.match(css, /\.player-layout\.channels-hidden\s*\{[\s\S]*?grid-template-columns: minmax\(0, 1fr\)/, 'kolom daftar melipat');
  assert.match(css, /\.player-layout\.channels-hidden \.player-channel-sidebar\s*\{\s*display: none/, 'sidebar benar-benar disembunyikan');
  assert.match(css, /\.channels-reveal-handle\s*\{/, 'gaya tombol pemuncul ada');
});
