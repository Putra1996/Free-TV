import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const css = fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8');
const player = fs.readFileSync(path.join(root, 'src/components/Player.jsx'), 'utf8');

test('mode penuh (kartu lebar & layar penuh) tidak menyisakan ruang hitam di bawah video', () => {
  // Batas tinggi lama hanya boleh berlaku pada kartu biasa; pada mode penuh
  // header sudah dihitung flex kolom panel sehingga batas itu menyisakan ±65px.
  assert.match(css, /\.player-modal:not\(\.player-modal-expanded\):not\(\.player-modal-viewport\) \.video-stage \{ max-height: calc\(100dvh - 16px - 65px\); \}/,
    'batas tinggi video hanya untuk kartu biasa');
  const wideScreen = /@media \(min-width: 801px\) \{([\s\S]*?)\n\}/.exec(css);
  assert.ok(wideScreen, 'blok layar lebar ada');
  assert.match(wideScreen[1], /\.player-modal-expanded \.video-stage,\s*\n\s*\.player-modal-viewport \.video-stage,\s*\n\s*\.player-modal-viewport \.modal-panel \{ max-height: none; \}/,
    'mode penuh membatalkan batas tinggi video');
  assert.match(css, /\.player-modal-expanded \.video-stage,\s*\.player-modal-viewport \.video-stage \{ max-height: none; \}/,
    'aturan penutup memastikan tidak ada batas tinggi tersisa');
  assert.match(css, /\.player-modal-viewport \.video-stage \{ height: 100vh; height: 100dvh; \}/,
    'tinggi panggung layar penuh dipatok ke viewport (tidak bergantung persentase induk)');
});

test('elemen video mengisi panggung secara pasti tanpa memotong gambar', () => {
  assert.match(css, /\.player-modal-expanded \.video-stage > video,\s*\.player-modal-viewport \.video-stage > video \{\s*position: absolute;\s*inset: 0;\s*width: 100%;\s*height: 100%;\s*margin: auto;\s*\}/,
    'video diposisikan absolut dengan inset 0 supaya tinggi 100% selalu pasti');
  assert.match(css, /\.player-modal-expanded \.video-stage\.aspect-16-9 > video,\s*\.player-modal-expanded \.video-stage\.aspect-fit > video \{ object-fit: contain; \}/,
    'mode penuh memakai contain — gambar tidak pernah dipotong/ditarik');
  // Video tetap satu-satunya elemen yang tumbuh; info di bawahnya tidak ikut melar.
  assert.match(css, /\.player-modal-expanded \.playing-info,\s*\.player-modal-expanded \.playback-quality-summary,\s*\.player-modal-expanded \.program-note,\s*\.player-modal-expanded \.player-bottom \{ flex: 0 0 auto; \}/,
    'blok info tetap pada tinggi alaminya');
  assert.match(css, /\.player-modal-expanded \.video-stage \{ flex: 1 1 auto; min-height: 240px; aspect-ratio: auto; \}/,
    'panggung video mengambil sisa tinggi panel');
});

test('Player merender panggung video tanpa elemen pengisi tambahan di bawahnya', () => {
  assert.match(player, /<div className=\{`video-stage aspect-\$\{aspectMode\.id\}/, 'kelas panggung video tetap memakai mode rasio');
  assert.match(player, /<video ref=\{videoRef\} playsInline referrerPolicy="no-referrer" \/>/, 'video ada di dalam panggung');
  assert.equal(/<div className="video-spacer"/.test(player), false, 'tidak ada elemen pengisi ruang');
});

test('layar penuh selalu seukuran layar — batas tinggi kartu tidak boleh ikut', () => {
  const capIndex = css.indexOf('.player-modal:not(.player-modal-expanded):not(.player-modal-viewport) .video-stage { max-height: calc(100dvh - 16px - 65px); }');
  assert.ok(capIndex > 0, 'batas tinggi kartu biasa ada');

  // Aturan pembatal harus datang SESUDAH batas tinggi, dengan spesifisitas setara:
  // dulu panggung layar penuh menjadi 100dvh - 81px dan menyisakan pita hitam.
  const unset = /\.player-modal \.video-stage:fullscreen,\s*\n\.player-modal \.video-stage:-webkit-full-screen,\s*\n\.player-modal \.player-layout:fullscreen \.video-stage,\s*\n\.player-modal \.player-layout:-webkit-full-screen \.video-stage \{\s*max-height: none;/;
  const unsetIndex = css.search(unset);
  assert.ok(unsetIndex > capIndex, 'pembatal batas tinggi berada sesudahnya');

  assert.match(css, /\.player-modal \.player-layout:fullscreen,\s*\n\.player-modal \.player-layout:-webkit-full-screen,\s*\n\.player-modal \.video-stage:fullscreen,\s*\n\.player-modal \.video-stage:-webkit-full-screen \{\s*position: fixed;\s*inset: 0;\s*width: 100%;\s*height: 100%;\s*max-width: none;\s*max-height: none;/,
    'akar layar penuh memakai inset 0, bukan vh/dvh');
  assert.match(css, /\.player-modal \.player-layout:fullscreen \.video-stage > video,[\s\S]{0,220}position: absolute;\s*inset: 0;\s*width: 100%;\s*height: 100%;\s*margin: auto;/,
    'video mengisi panggung layar penuh dan letterbox terbagi rata');
});
