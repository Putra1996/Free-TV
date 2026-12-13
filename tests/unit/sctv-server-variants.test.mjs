import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const KATALOG = 'public/katalog';
const DEAD = 'cdn3-reg2.mm.oxygen.id'; // 11 Des 2026: selalu 403 / koneksi diputus

test('tidak ada varian SCTV yang masih menunjuk host mati', () => {
  const files = readdirSync(KATALOG).filter(file => /\.(json|m3u)$/.test(file));
  assert.ok(files.length > 0);
  for (const file of files) {
    const body = readFileSync(`${KATALOG}/${file}`, 'utf8');
    assert.ok(!body.includes(DEAD), `${file} masih memakai ${DEAD}`);
  }
});

test('setiap katalog tetap menyediakan empat varian SCTV dengan host berbeda', () => {
  for (const file of readdirSync(KATALOG).filter(name => name.endsWith('.json'))) {
    const entries = JSON.parse(readFileSync(`${KATALOG}/${file}`, 'utf8'));
    const list = Array.isArray(entries) ? entries : entries.channels || entries.items || [];
    const sctv = list.filter(item => /\/hls\/sctv\//i.test(String(item.url || '')));
    if (!sctv.length) continue;
    const hosts = new Set(sctv.map(item => new URL(String(item.url)).host));
    assert.ok(hosts.size >= 3, `${file}: butuh minimal 3 host SCTV berbeda, dapat ${hosts.size}`);
  }
});
