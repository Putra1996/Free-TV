// Audit statis seluruh kanal katalog: mencari entri yang *pasti* tidak bisa
// diputar karena bentuk datanya, terpisah dari kanal yang mati di sisi penyedia.
//
// Kenapa statis: lingkungan build/CI tidak boleh memanggil 5.000 URL. Yang bisa
// dipastikan tanpa jaringan adalah kesalahan bentuk URL (skema tidak didukung,
// tautan bukan media, URL terpotong, host privat, alamat direktori). Kanal yang
// gagal karena penyedia (token kedaluwarsa, CDN mati, DRM) diperiksa lewat
// "Pengaturan → Audit kesehatan kanal" di aplikasi.
//
// Pakai: node scripts/audit-playability.mjs [--json] [--strict]
//   --strict  keluar dengan kode 1 bila ada temuan yang memblokir pemutaran
//             (skema, URL rusak, tautan non-media, host privat, direktori).

import fs from 'node:fs';
import path from 'node:path';

const CATALOG_DIR = path.join(process.cwd(), 'public/katalog');

const PRIVATE_HOST = /^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0|\[::1\]|.*\.local)$/i;
const NON_MEDIA_HOSTS = ['bit.ly', 'tinyurl.com', 't.co', 'sfile.co', 'drive.google.com', 'mega.nz', 't.me', 'telegram.me', 'mediafire.com', 'dropbox.com'];
// Titik akhir terenkripsi tanpa kunci: butuh lisensi Widevine yang tidak ada di katalog.
// Hanya penanda enkripsi yang tegas; banyak CDN memakai folder bernama "enc"
// untuk segmen biasa, jadi jangan dipakai sebagai bukti.
const ENCRYPTED_PATH = /(?:^|\/)cenc(?:\.mpd)?(?:[?#]|$)|\/drm\//i;
const KNOWN_KINDS = new Set(['hls', 'dash', 'native', 'mpegts']);

export function classifyChannel(channel = {}) {
  const rawUrl = String(channel.url || '').trim();
  const name = String(channel.name || '');
  if (!rawUrl) return { kind: 'empty-url', name, url: rawUrl };

  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(rawUrl);
  if (!scheme) return { kind: 'malformed-url', name, url: rawUrl, detail: 'tidak memiliki skema' };
  const protocol = scheme[1].toLowerCase();
  if (protocol !== 'http' && protocol !== 'https') {
    return { kind: 'scheme-unsupported', name, url: rawUrl, detail: `${protocol}: tidak dapat diputar browser` };
  }
  // Halaman aplikasi selalu https: aliran http diblokir sebagai mixed content
  // sebelum relay sempat dipakai, jadi kanal seperti ini tidak akan pernah tampil.
  if (protocol === 'http') {
    return { kind: 'insecure-http', name, url: rawUrl, detail: 'mixed content: halaman https tidak boleh memuat http' };
  }

  // URL terpotong: tanda kurung/siku tidak berpasangan, atau spasi mentah.
  const unbalanced = (rawUrl.match(/\(/g) || []).length !== (rawUrl.match(/\)/g) || []).length
    || (rawUrl.match(/\[/g) || []).length !== (rawUrl.match(/\]/g) || []).length;
  if (unbalanced) return { kind: 'malformed-url', name, url: rawUrl, detail: 'kurung/siku tidak berpasangan (URL terpotong)' };
  if (/\s/.test(rawUrl)) return { kind: 'malformed-url', name, url: rawUrl, detail: 'mengandung spasi mentah' };
  if (/#EXTINF/i.test(rawUrl)) return { kind: 'malformed-url', name, url: rawUrl, detail: 'baris playlist berikutnya ikut tergabung' };

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { kind: 'malformed-url', name, url: rawUrl, detail: 'tidak dapat diurai' };
  }
  if (parsed.username || parsed.password) return { kind: 'credential-url', name, url: rawUrl };

  const host = parsed.hostname.toLowerCase();
  if (PRIVATE_HOST.test(host)) return { kind: 'private-host', name, url: rawUrl, detail: host };
  if (NON_MEDIA_HOSTS.some(entry => host === entry || host.endsWith(`.${entry}`))) {
    return { kind: 'non-media-link', name, url: rawUrl, detail: 'tautan berbagi/halaman, bukan aliran media' };
  }
  if (parsed.pathname.endsWith('/')) return { kind: 'directory-url', name, url: rawUrl, detail: 'alamat direktori tanpa nama berkas siaran' };
  // Kanal di jalur /enc/ tetap dapat diputar bila katalog membawa kunci ClearKey.
  // Yang tidak akan pernah tampil adalah aliran terenkripsi tanpa kunci yang sah.
  const clearKeys = channel.drm?.type === 'clearkey' ? Object.keys(channel.drm.clearKeys || {}).length : 0;
  const licensed = channel.drm?.type === 'widevine' && channel.drm?.widevineServer;
  if (!clearKeys && !licensed && (ENCRYPTED_PATH.test(parsed.pathname) || channel.drm?.type === 'widevine' || channel.drm?.type === 'playready')) {
    return { kind: 'drm-encrypted', name, url: rawUrl, detail: 'terenkripsi tanpa kunci ClearKey/lisensi di katalog' };
  }
  if (!KNOWN_KINDS.has(String(channel.streamKind || ''))) {
    return { kind: 'unknown-kind', name, url: rawUrl, detail: parsed.pathname.split('/').pop()?.slice(0, 24) || host };
  }
  return { kind: 'ok', name, url: rawUrl };
}

// Kelas yang pasti gagal diputar apa pun kondisi jaringannya.
export const BLOCKING_KINDS = new Set(['empty-url', 'malformed-url', 'scheme-unsupported', 'insecure-http', 'credential-url', 'private-host', 'non-media-link', 'directory-url']);

const files = fs.readdirSync(CATALOG_DIR).filter(name => name.endsWith('.json')).sort();
const counts = new Map();
const hosts = new Map();
const offenders = [];
let total = 0;

for (const file of files) {
  const payload = JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, file), 'utf8'));
  const channels = Array.isArray(payload?.channels) ? payload.channels : [];
  for (const channel of channels) {
    total += 1;
    const result = classifyChannel(channel);
    counts.set(result.kind, (counts.get(result.kind) || 0) + 1);
    if (result.kind !== 'ok') offenders.push({ ...result, file });
    try {
      const host = new URL(channel.url).hostname;
      const entry = hosts.get(host) || { total: 0, files: new Set() };
      entry.total += 1;
      entry.files.add(file.replace('.json', ''));
      hosts.set(host, entry);
    } catch { /* sudah tercatat sebagai URL rusak */ }
  }
}

const byKind = Object.fromEntries([...counts.entries()].sort((a, b) => b[1] - a[1]));
const blocking = offenders.filter(item => BLOCKING_KINDS.has(item.kind));
// Host dengan banyak kanal = titik gagal tunggal: kalau host mati, semuanya mati.
const concentrated = [...hosts.entries()]
  .map(([host, entry]) => ({ host, channels: entry.total, files: [...entry.files].sort() }))
  .sort((a, b) => b.channels - a.channels)
  .slice(0, 12);

const report = {
  generatedAt: new Date().toISOString(),
  total,
  files: files.length,
  byKind,
  blocking: blocking.length,
  concentrated,
  offenders,
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Audit playability: ${total} kanal dari ${files.length} playlist`);
  for (const [kind, count] of Object.entries(byKind)) console.log(`  ${kind.padEnd(20)} ${count}`);
  console.log(`\nTemuan yang memblokir pemutaran: ${blocking.length}`);
  for (const item of blocking.slice(0, 25)) console.log(`  [${item.kind}] ${item.name} — ${item.detail || ''} (${item.file})`);
  if (blocking.length > 25) console.log(`  … dan ${blocking.length - 25} lainnya`);
  console.log('\nHost dengan kanal terbanyak (titik gagal tunggal):');
  for (const item of concentrated) console.log(`  ${item.host.padEnd(46)} ${String(item.channels).padStart(4)} kanal`);
}

if (process.argv.includes('--strict') && blocking.length) process.exitCode = 1;
