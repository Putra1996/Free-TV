import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXAMPLE_SOURCES } from '../../lib/playlist.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('seed preset tetap hanya mirror bundel (regresi SCTV 11 Des 2026)', () => {
  const library = fs.readFileSync(path.join(root, 'src/lib/library.js'), 'utf8');
  // Sumber pihak ketiga tidak boleh ikut ter-seed otomatis: 68 kanal DASH
  // MonyetPro/Unifi pernah masuk daftar seed dan membuat jalur relay/health
  // penuh sehingga SCTV (yang butuh relay) gagal diputar.
  assert.doesNotMatch(library, /API_PRESET_SOURCES/);
  // Satu-satunya jejak yang boleh ada: pembersih sumber lama di perangkat pengguna.
  assert.doesNotMatch(library, /src=unifi/);
  assert.match(library, /includes\('\/api\/monyetpro'\)/, 'harus ada pembersih sumber MonyetPro tersimpan');
  assert.equal((library.match(/monyetpro/g) || []).length, 1, 'hanya pembersih, bukan seed');
  assert.match(library, /const REQUIRED_PRESET_SOURCES = EXAMPLE_SOURCES\.slice\(0, 9\);/);
  assert.equal(EXAMPLE_SOURCES.length, 11);
  for (const source of EXAMPLE_SOURCES) {
    assert.match(source.url, /^https:\/\/putra1996\.github\.io\/Free-TV\/public\/katalog\//);
  }
});

test('sumber MonyetPro tetap tersedia manual di dialog impor', () => {
  const extra = fs.readFileSync(path.join(root, 'src/lib/extra-sources.js'), 'utf8');
  assert.match(extra, /api\/monyetpro\?src=unifi/);
  assert.match(extra, /baru\.pw\/uwek\.php/);
});
