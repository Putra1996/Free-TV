// Modul malas: dipanggil saat kartu channel disentuh (hover/fokus) atau saat
// pemutar mulai dibuka. Tujuannya memangkas waktu ke frame pertama tanpa
// menambah bundel eager — semua kerja di sini berjalan di jaringan, bukan di
// jalur kritis render.
//
// Terukur lewat /api/diag (Vercel → Worker → CDN): permintaan manifest pertama
// ke CDN dingin makan ~2,2 s, permintaan kedua ~0,34 s. Jadi handshake relay dan
// cold-start edge adalah biaya terbesar sebelum segmen pertama diunduh.
import { getCloudflareRelayUrl, getCustomRelayUrl, getSameOriginEdgeRelayUrl } from './https-relay.js';

const warmed = new Set();
// Batas permintaan hangat per sesi: menyapu daftar channel tidak boleh menjadi
// unduhan tanpa henti di jaringan seluler.
const MAX_WARM_REQUESTS = 12;
let warmRequests = 0;
let hlsWarmed = false;

function relayBases() {
  return [getCloudflareRelayUrl(), getSameOriginEdgeRelayUrl(), getCustomRelayUrl()]
    .map(value => String(value || '').trim())
    .filter(Boolean);
}

// preconnect + dns-prefetch: hemat satu round-trip TLS (DNS + TCP + TLS) pada
// permintaan pertama ke relay/CDN saat tombol putar benar-benar ditekan.
function preconnect(href) {
  if (!href || warmed.has(href)) return;
  warmed.add(href);
  for (const rel of ['preconnect', 'dns-prefetch']) {
    try {
      const link = document.createElement('link');
      link.rel = rel;
      link.href = href;
      link.crossOrigin = 'anonymous';
      document.head.appendChild(link);
    } catch {}
  }
}

function supportsNativeHls() {
  try {
    return Boolean(document.createElement('video').canPlayType('application/vnd.apple.mpegurl'));
  } catch {
    return false;
  }
}

// Mesin hls.js (~180 KB gzip) ikut diunduh selagi pengguna masih mengarahkan
// kursor, sehingga `new Hls()` saat klik tidak menunggu unduhan modul.
function warmHlsEngine() {
  if (hlsWarmed || supportsNativeHls()) return;
  hlsWarmed = true;
  import('hls.js').catch(() => { hlsWarmed = false; });
}

export function warmPlayback(channel) {
  if (typeof document === 'undefined' || !document.head) return null;
  let target = '';
  try {
    target = new URL(String(channel?.url || '')).href;
  } catch {
    return null;
  }
  const bases = relayBases();
  for (const base of bases) {
    try {
      preconnect(new URL(base).origin);
    } catch {}
  }
  try {
    preconnect(new URL(target).origin);
  } catch {}
  const base = bases[0];
  if (!base) return null;
  const key = `${base}|${target}`;
  if (warmed.has(key) || warmRequests >= MAX_WARM_REQUESTS) return null;
  warmed.add(key);
  warmRequests += 1;
  // Permintaan manifest kecil (beberapa KB) yang menghangatkan Worker + CDN.
  // Hasilnya dibuang; yang dipakai hanya efek sampingnya pada cache koneksi.
  const url = `${base}${base.includes('?') ? '&' : '?'}url=${encodeURIComponent(target)}`;
  return fetch(url, { mode: 'cors', credentials: 'omit', headers: { accept: '*/*' } })
    .then(response => (response.ok ? warmHlsEngine() : null))
    .catch(() => null);
}
