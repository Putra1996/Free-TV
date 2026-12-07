import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Anggaran DOM: markup kartu adalah pengali terbesar karena katalog menampilkan
// puluhan kartu sekaligus. Angka ini menjaga supaya ikon/badge tidak diam-diam
// kembali menjadi elemen DOM (mis. hover play, titik status, hati favorit).
test('markup kartu kanal dan shell aplikasi tetap di dalam anggaran DOM', async () => {
  const script = path.join(process.cwd(), 'scripts/dom-budget.mjs');
  const { stdout } = await run(process.execPath, [script, '--json'], { cwd: process.cwd(), timeout: 60_000 });
  const report = JSON.parse(stdout);

  assert.ok(report.cards.basic.elements <= 15, `kartu dasar ${report.cards.basic.elements} elemen (batas 15)`);
  assert.ok(report.cards.event.elements <= 15, `kartu live event ${report.cards.event.elements} elemen (batas 15)`);
  assert.ok(Math.max(...Object.values(report.cards).map(item => item.elements)) <= 23, 'varian terberat (offline/jadwal) melewati batas');
  assert.ok(!report.shell.error, `shell gagal dirender: ${report.shell.error}`);
  assert.ok(report.shell.elements <= 560, `shell ${report.shell.elements} elemen (batas 560)`);
  assert.ok(report.shell.depth <= 16, `kedalaman shell ${report.shell.depth}`);
  assert.equal(report.ok, true);
});

// Kartu tidak boleh lagi memuat ikon SVG untuk hal yang bisa digambar CSS:
// hover play, titik status, dan hati favorit. Ini yang memangkas ±10 elemen/kartu.
test('kartu memakai pseudo-element untuk status, hover play, dan favorit', async () => {
  const fs = await import('node:fs/promises');
  const card = await fs.readFile(path.join(process.cwd(), 'src/components/ChannelCard.jsx'), 'utf8');
  const css = await fs.readFile(path.join(process.cwd(), 'src/styles.css'), 'utf8');

  assert.doesNotMatch(card, /channel-hover-play/, 'hover play harus digambar CSS, bukan span+svg');
  assert.doesNotMatch(card, /<i aria-hidden="true" \/>/, 'titik status memakai ::before pada badge');
  assert.doesNotMatch(card, /lucide-react[^\n]*\bHeart\b|\bHeart size=/, 'hati favorit memakai mask CSS');
  assert.match(card, /data-health=\{healthStatus \|\| 'unknown'\}/, 'kartu membawa status untuk pseudo-element');
  assert.match(css, /\.channel-art::before \{/, 'aturan hover play ada di CSS');
  assert.match(css, /\.channel-card\[data-health="online"\] \.channel-art::after \{[^}]*content: 'Online'/, 'pil status grid ada di CSS');
  assert.match(css, /\.channel-favorite::before \{[\s\S]{0,200}mask:/, 'hati favorit memakai mask');
});
