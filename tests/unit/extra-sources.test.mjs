import test from 'node:test';
import assert from 'node:assert/strict';
import { EXTRA_SOURCES } from '../../src/lib/extra-sources.js';

test('sumber MonyetPro: jumlah, URL https unik, dan tidak ada kredensial', () => {
  assert.equal(EXTRA_SOURCES.length, 11);
  const urls = EXTRA_SOURCES.map(source => source.url);
  assert.equal(new Set(urls).size, urls.length, 'URL harus unik');
  const names = EXTRA_SOURCES.map(source => source.name);
  assert.equal(new Set(names).size, names.length, 'nama harus unik');
  const hosts = new Set(EXTRA_SOURCES.map(source => new URL(source.url).hostname));
  assert.deepEqual([...hosts].sort(), ['baru.pw', 'free-tv-seven.vercel.app']);
  assert.ok(EXTRA_SOURCES.some(source => source.url.includes('/api/monyetpro?src=unifi')), 'Unifi harus lewat endpoint sendiri');
  assert.ok(EXTRA_SOURCES.some(source => source.url.endsWith('/api/windozalmi')), 'Playlist WINDO lewat endpoint penyaring');
  for (const source of EXTRA_SOURCES) {
    const parsed = new URL(source.url);
    assert.equal(parsed.protocol, 'https:');
    assert.equal(parsed.username, '');
    assert.equal(parsed.password, '');
    assert.ok(source.name.length <= 24);
    assert.ok(source.repoTag.length <= 8);
  }
});
