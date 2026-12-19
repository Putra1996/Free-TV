import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseM3U } from '../../lib/playlist.mjs';

// Kunci keadaan 19 Des 2026: SCTV diputar dari 4 host Oxygen yang terbukti 200
// lewat relay Cloudflare. Host lain (cdn3-reg2/cdn5-reg2) menutup koneksi.
const LIVE_SCTV_HOSTS = [
  'cdn1-reg2.mm.oxygen.id',
  'cdn1-reg3.mm.oxygen.id',
  'cdn1-reg4.mm.oxygen.id',
  'cdn2-reg2.mm.oxygen.id',
];
const DEAD_HOST_RE = /cdn[35]-reg2\.mm\.oxygen\.id/i;
const katalogDir = path.join(process.cwd(), 'public/katalog');

test('semua playlist bundel: SCTV hanya memakai empat host Oxygen yang hidup', () => {
  const files = fs.readdirSync(katalogDir).filter(name => name.endsWith('.m3u'));
  assert.ok(files.length >= 9, 'playlist bundel harus lengkap');
  const seenHosts = new Set();
  for (const file of files) {
    const { channels } = parseM3U(fs.readFileSync(path.join(katalogDir, file), 'utf8'));
    for (const channel of channels) {
      assert.doesNotMatch(channel.url, DEAD_HOST_RE, `${file}: ${channel.name} memakai host Oxygen mati`);
      if (!/mm\.oxygen\.id\/hls\/sctv\//i.test(channel.url)) continue;
      const host = new URL(channel.url).hostname;
      assert.ok(LIVE_SCTV_HOSTS.includes(host), `${file}: ${channel.name} memakai host tak terverifikasi ${host}`);
      seenHosts.add(host);
    }
  }
  assert.deepEqual([...seenHosts].sort(), [...LIVE_SCTV_HOSTS].sort(), 'keempat server SCTV harus tetap tersedia');
});

test('perbaikan URL tersimpan tetap ada agar perangkat lama ikut pulih', () => {
  const library = fs.readFileSync('src/lib/library.js', 'utf8');
  assert.match(library, /replaceAll\('cdn3-reg2\.mm', 'cdn2-reg2\.mm'\)/, 'pemetaan host mati tidak boleh hilang');
});
