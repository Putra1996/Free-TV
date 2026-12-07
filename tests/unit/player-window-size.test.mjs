import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const css = await readFile(new URL('../../src/styles.css', import.meta.url), 'utf8');

test('kartu pemutar mode jendela mengisi layar tanpa memotong video', () => {
  // Kartu tidak lagi dibatasi 1280px: nyaris selebar jendela, dengan sisa 8px.
  assert.match(css, /\.player-modal \.modal-panel \{[^}]*width: min\(calc\(100vw - 16px\), 1720px\)/, 'kartu pemutar selebar jendela');
  assert.match(css, /\.player-modal \.modal-panel \{[^}]*max-height: calc\(100dvh - 16px\)/, 'kartu memakai tinggi jendela');

  const desktop = css.slice(css.indexOf('@media (min-width: 801px) {\n  .player-modal { padding: 8px; }'));
  assert.ok(desktop.length > 0, 'aturan ukuran kartu dibatasi untuk layar lebar');
  assert.match(desktop, /\.player-modal \{ padding: 8px; \}/, 'margin luar kartu 8px');
  // Video 16:9 yang lebih tinggi dari jendela harus dipangkas tingginya,
  // bukan dibiarkan terpotong oleh tepi kartu (bilah kontrol hilang).
  assert.match(desktop, /\.player-modal:not\(\.player-modal-expanded\):not\(\.player-modal-viewport\) \.video-stage \{ max-height: calc\(100dvh - 16px - 65px\); \}/, 'tinggi video dibatasi ruang tersedia pada kartu biasa');
  assert.match(desktop, /\.player-modal-viewport \.video-stage,[\s\S]{0,80}max-height: none/, 'mode layar penuh tidak ikut dipangkas');

  // Gambar tidak boleh dipotong: rasio 16:9 + contain tetap dipertahankan.
  assert.match(css, /\.video-stage \{ aspect-ratio: 16 \/ 9;/, 'panggung video tetap 16:9');
  assert.match(css, /\.video-stage video \{[^}]*object-fit: contain/, 'video memakai contain (tidak dipotong)');
});
