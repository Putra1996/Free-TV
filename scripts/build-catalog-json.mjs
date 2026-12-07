// Menghasilkan versi pra-parse dari playlist katalog (public/katalog/*.m3u).
//
// Kenapa: di hosting statis (GitHub Pages) browser harus mengunduh M3U lalu
// memanggil parseM3U() di thread utama. Untuk 11 playlist (±5.200 channel) itu
// memakan ±360 ms di desktop dan bisa 1,5–2 detik di ponsel kelas menengah —
// semuanya sebelum kartu channel pertama muncul. Dengan membaca JSON hasil
// build, browser hanya perlu JSON.parse (±6 ms desktop) sehingga daftar channel
// tampil jauh lebih cepat dan tidak nge-freeze saat digulir.
//
// File M3U tetap disimpan sebagai sumber kebenaran dan sebagai fallback runtime.
// Jalankan: npm run catalog:json  (otomatis dipanggil oleh `npm run build`).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseM3U } from '../lib/playlist.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalogDir = path.join(root, 'public', 'katalog');
const FORMAT = 1;

// Bentuk ringkas yang sama dengan yang dipakai penyimpanan lokal
// (`compactSourceForStorage`) supaya hidrasi runtime memakai jalur yang sama.
export function compactCatalogChannel(channel) {
  const compact = { id: channel.id, name: channel.name, url: channel.url, category: channel.category };
  if (channel.group && channel.group !== channel.category) compact.group = channel.group;
  if (channel.logo) compact.logo = channel.logo;
  if (channel.logoUrl && channel.logoUrl !== channel.logo) compact.logoUrl = channel.logoUrl;
  if (channel.tvgId) compact.tvgId = channel.tvgId;
  if (channel.quality) compact.quality = channel.quality;
  if (channel.headers && Object.keys(channel.headers).length > 0) compact.headers = channel.headers;
  if (channel.eventStart) compact.eventStart = channel.eventStart;
  if (channel.eventEnd) compact.eventEnd = channel.eventEnd;
  if (channel.identityConflict) compact.identityConflict = true;
  if (channel.providerTag) compact.providerTag = channel.providerTag;
  if (channel.streamKind) compact.streamKind = channel.streamKind;
  if (channel.drm) compact.drm = channel.drm;
  return compact;
}

export function buildCatalogIndex(fileName, content) {
  const parsed = parseM3U(content, { title: fileName });
  return {
    v: FORMAT,
    source: fileName,
    skipped: Number(parsed.skipped) || 0,
    channels: parsed.channels.map(compactCatalogChannel),
  };
}

function main() {
  if (!fs.existsSync(catalogDir)) {
    console.error('Folder public/katalog tidak ditemukan.');
    process.exit(1);
  }
  const files = fs.readdirSync(catalogDir).filter(name => name.endsWith('.m3u')).sort();
  let totalChannels = 0;
  let totalBytes = 0;
  for (const file of files) {
    const content = fs.readFileSync(path.join(catalogDir, file), 'utf8');
    const index = buildCatalogIndex(file, content);
    const json = JSON.stringify(index);
    const target = path.join(catalogDir, `${file.replace(/\.m3u$/i, '')}.json`);
    fs.writeFileSync(target, json, 'utf8');
    totalChannels += index.channels.length;
    totalBytes += Buffer.byteLength(json);
  }
  console.log(`Katalog JSON: ${files.length} berkas, ${totalChannels} channel, ${(totalBytes / 1024).toFixed(0)} KB.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
