import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const library = readFileSync('src/lib/library.js', 'utf8');

test('URL SCTV lama di perangkat diperbaiki ke host yang hidup', () => {
  assert.match(library, /cdn3-reg2\.mm/);
  assert.match(library, /cdn2-reg2\.mm/);
  assert.match(library, /repairStoredUrl\(ch\.url\)/, 'sanitizer tersimpan harus memakai perbaikan URL');
});

test('katalog bundel sudah tidak memuat host mati', () => {
  for (const file of ['utama', 'berita', 'olahraga']) {
    const body = readFileSync(`public/katalog/${file}.json`, 'utf8');
    assert.ok(!body.includes('cdn3-reg2.mm.oxygen.id'), `${file} masih memuat cdn3`);
  }
});
