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

// Master playlist butuh satu hop lagi ke varian (GTV/TVRI: master lalu varian).
// Hop kedua itu juga dingin, jadi varian yang kira-kira akan dipilih hls.js
// (BANDWIDTH <= 1,2 Mbps, sama dengan batas estimasi awal) ikut dihangatkan.
function pickVariant(text, target, base) {
  if (!/#EXT-X-STREAM-INF/i.test(text)) return '';
  const lines = text.split(/\r?\n/).map(line => line.trim());
  let best = '';
  let bestBitrate = -1;
  let fallback = '';
  let fallbackBitrate = Infinity;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
    const bitrate = Number((line.match(/BANDWIDTH=(\d+)/i) || [])[1] || 0);
    const uri = lines.slice(index + 1).find(next => next && !next.startsWith('#')) || '';
    if (!uri) continue;
    const resolved = /^https?:/i.test(uri) ? uri : `${base}${base.includes('?') ? '&' : '?'}url=${encodeURIComponent(new URL(uri, target).href)}`;
    if (bitrate && bitrate <= 1200000 && bitrate > bestBitrate) {
      best = resolved;
      bestBitrate = bitrate;
    }
    if (bitrate < fallbackBitrate) {
      fallback = resolved;
      fallbackBitrate = bitrate;
    }
  }
  return best || fallback;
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
  // Oxygen punya beberapa edge. Balapan dimulai saat kartu disentuh dan hasilnya
  // diingat modul pemilih edge, jadi saat tombol putar ditekan pemutar tinggal
  // memakai pemenangnya tanpa menunggu.
  if (target.includes('oxygen.id')) {
    import('./oxygen-hosts.js').then(module => module.fastestOxygenUrl(target)).catch(() => null);
  }
  const options = { mode: 'cors', credentials: 'omit', headers: { accept: '*/*' } };
  return fetch(url, options)
    .then(response => {
      if (!response.ok) return null;
      warmHlsEngine();
      return response.text().then(text => {
        const variant = pickVariant(text, target, base);
        if (!variant || variant === url || warmed.has(variant)) return null;
        warmed.add(variant);
        return fetch(variant, options).catch(() => null);
      });
    })
    .catch(() => null);
}
