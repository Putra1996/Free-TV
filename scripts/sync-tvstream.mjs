// Mengambil jadwal live event dari tvstreamindonesia.my.id lalu menulis
// public/live/tvstream.m3u. Dijalankan oleh GitHub Actions (berkala) atau
// manual: node scripts/sync-tvstream.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TVSTREAM_MATCHES_URL, buildTvstreamPlaylist } from '../lib/tvstream.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(root, 'public', 'live', 'tvstream.m3u');

const response = await fetch(TVSTREAM_MATCHES_URL, {
  headers: {
    accept: 'application/json',
    referer: 'https://tvstreamindonesia.my.id/',
    'user-agent': 'Mozilla/5.0 (Linux; Android 13) Tivora/2.0',
  },
  signal: AbortSignal.timeout(20000),
});
if (!response.ok) throw new Error(`Sumber menolak permintaan: HTTP ${response.status}`);

const payload = await response.json();
const body = buildTvstreamPlaylist(payload);
const entries = body.split('\n').filter(line => line.startsWith('#EXTINF')).length;
if (!entries) {
  // Jangan menimpa playlist lama dengan daftar kosong: kemungkinan besar hanya
  // sedang tidak ada pertandingan pada jendela waktu, atau API berubah bentuk.
  console.log('Tidak ada pertandingan dalam jendela waktu; playlist lama dipertahankan.');
  process.exit(0);
}

fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, body);
console.log(`Ditulis ${entries} entri ke ${path.relative(root, target)}`);
