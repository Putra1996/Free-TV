import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UNSAFE_STATIC_HOST_RE } from '../../lib/playlist.mjs';

// Perawatan berkala: katalog harus tetap bersih (semua HTTPS, tidak ada host
// yang diblokir build statis) dan pemulihan sesi (bfcache, latar belakang, mode
// ringan) tetap terpasang.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

test('katalog tetap bersih: HTTPS, URL utuh, tanpa host yang diblokir', () => {
  const dir = path.join(root, 'public/katalog');
  const files = fs.readdirSync(dir).filter(name => /\.m3u$/i.test(name));
  assert.ok(files.length >= 10, 'katalog m3u harus tersedia');
  let total = 0;
  for (const file of files) {
    const lines = fs.readFileSync(path.join(dir, file), 'utf8').split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      if (!lines[index].trim().startsWith('#EXTINF')) continue;
      const url = (lines.slice(index + 1).find(line => line.trim() && !line.trim().startsWith('#')) || '').trim();
      assert.ok(url, `${file}: entri tanpa URL`);
      assert.match(url, /^https:\/\//i, `${file}: ${url} bukan HTTPS`);
      total++;
      if (/^gist\.githubusercontent\.com$/i.test(new URL(url).hostname)) continue;
      const host = new URL(url).hostname;
      assert.equal(UNSAFE_STATIC_HOST_RE.test(host), false, `${file}: host diblokir build statis (${host})`);
    }
  }
  assert.ok(total > 4000, `katalog terlalu kecil: ${total} entri`);
});

test('sesi pulih setelah bfcache, latar belakang, dan mode ringan', () => {
  const player = read('src/components/Player.jsx');
  assert.match(player, /addEventListener\?\.\('pageshow'/, 'halaman yang dipulihkan dari bfcache harus membuat mesin baru');
  assert.match(player, /if \(event\.persisted\) setEngineEpoch/, 'hanya pemulihan bfcache yang memicu epoch baru');
  assert.match(player, /}, \[engineEpoch\]\);/, 'mesin pemutar dibuat ulang per epoch');
  assert.match(player, /\{ force: engineEpoch > 0 \}/, 'kanal dipilih ulang setelah mesin baru dibuat');

  const app = read('src/App.jsx');
  assert.match(app, /probeLimit: liteMode \? 10 : isMobile \? 14 : 28/, 'mode ringan memeriksa lebih sedikit sumber');
  assert.match(app, /bootDelay: liteMode \? 1800 : isMobile \? 1200 : 850/, 'mode ringan menunda probe pertama');

  const engine = read('src/lib/playback-engine.js');
  assert.match(engine, /'visibilitychange', this\.visibilityHandler/, 'kembali dari latar belakang mengatur ulang jam pengawas');
  assert.match(engine, /removeEventListener\?\.\('visibilitychange'/, 'listener dilepas saat pemutar dibuang');

  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts.maintenance, /audit-catalog.*audit-playability.*dom-budget/, 'perintah npm run maintenance tersedia');
});
