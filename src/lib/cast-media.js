// Persiapan media untuk Google Cast (Chromecast).
//
// Perangkat Cast mengambil URL sendiri, tanpa header apa pun dari aplikasi.
// Karena itu kanal yang butuh Referer/Origin, URL http://, atau kanal ber-DRM
// tidak bisa dikirim apa adanya — akibatnya TV hanya menampilkan logo di layar
// hitam. Di sini URL tersebut dibungkus relay https publik yang menyuntikkan
// header sumber, dan kanal yang memang tidak mungkin diputar diberi alasan
// yang jelas sebelum sesi dibuka.

import { isEncryptedOxygenStream, requiresRelayAutoHeaders } from './https-relay.js';

const HLS_RE = /\.m3u8?(?:$|[?#])|\/playlist\.m3u8/i;
const DASH_RE = /\.mpd(?:$|[?#])/i;
const MP4_RE = /\.(?:mp4|m4v|mov)(?:$|[?#])/i;
const WEBM_RE = /\.webm(?:$|[?#])/i;
const MPEGTS_RE = /\.ts(?:$|[?#])|[?&](?:output|format)=ts(?:&|$)/i;
const MP3_RE = /\.mp3(?:$|[?#])/i;
const AAC_RE = /\.(?:aac|m4a)(?:$|[?#])/i;

// Receiver Google Cast memilih dekoder dari `contentType`, bukan dari isi
// berkas. Salah label = TV berhenti di layar "Default Media Receiver" tanpa
// pesan apa pun, jadi alamat MPEG-TS/MP4/DASH tidak boleh dilaporkan sebagai
// HLS seperti dulu.
export function castContentType(rawUrl = '') {
  const url = String(rawUrl || '');
  if (!url) return 'application/x-mpegurl';
  if (DASH_RE.test(url)) return 'application/dash+xml';
  if (MP4_RE.test(url)) return 'video/mp4';
  if (WEBM_RE.test(url)) return 'video/webm';
  if (MPEGTS_RE.test(url)) return 'video/mp2t';
  if (HLS_RE.test(url)) return 'application/x-mpegurl';
  if (MP3_RE.test(url)) return 'audio/mpeg';
  if (AAC_RE.test(url)) return 'audio/aac';
  return 'application/x-mpegurl';
}

// --- Penerima (receiver) Cast ------------------------------------------------
// `CC1AD845` adalah Default Media Receiver bawaan Google. Pemutarnya (MPL)
// warisan lama dan sering gagal pada HLS IPTV: segmen terenkripsi AES-128,
// redirect dengan URL relatif, dan manifest tak lazim. Untuk itu aplikasi ini
// menyediakan receiver sendiri (public/cast-receiver.html) yang diaktifkan
// begitu App ID hasil pendaftaran diisi.
export const DEFAULT_CAST_RECEIVER = 'CC1AD845';
export const CAST_APP_ID_STORAGE_KEY = 'freetv.castAppId';

export function normalizeCastAppId(value) {
  const raw = String(value || '').trim().replace(/^["']|["']$/g, '');
  return /^[0-9a-f]{8}$/i.test(raw) ? raw.toUpperCase() : '';
}

export function readStoredCastAppId(storage) {
  try {
    return normalizeCastAppId(storage?.getItem?.(CAST_APP_ID_STORAGE_KEY));
  } catch {
    return '';
  }
}

// Urutan: parameter URL (sekali pakai) → simpanan pengguna → env build → bawaan.
export function resolveCastAppId({ param = '', stored = '', env = '' } = {}) {
  return normalizeCastAppId(param) || normalizeCastAppId(stored) || normalizeCastAppId(env) || DEFAULT_CAST_RECEIVER;
}

export function isCustomCastReceiver(appId = '') {
  const id = normalizeCastAppId(appId);
  return Boolean(id) && id !== DEFAULT_CAST_RECEIVER;
}

export function castReceiverLabel(appId = '') {
  const id = normalizeCastAppId(appId);
  if (!isCustomCastReceiver(id)) return 'Default Media Receiver (bawaan Google)';
  return `Receiver khusus · ${id}`;
}

// TV lambat (Chromecast lama, jaringan 3G) perlu waktu lebih dari 12 detik
// hanya untuk mengambil playlist lewat relay. Menyerah terlalu cepat membuat
// receiver dibanjiri LOAD baru yang saling membatalkan sehingga layar TV
// berhenti di splash.
export function castStartTimeoutMs(attemptIndex = 0) {
  const index = Math.max(0, Number(attemptIndex) || 0);
  return Math.max(20000, 35000 - index * 5000);
}

export function castFailureHint(appId = '') {
  return isCustomCastReceiver(appId)
    ? 'Receiver khusus dipakai — pastikan siaran tidak ber-DRM dan App ID sudah dipasang di konsol Google Cast.'
    : 'Default Media Receiver bawaan Google sering gagal pada HLS IPTV. Daftarkan receiver khusus di konsol Google Cast, lalu isi App ID-nya di panel diagnostik pemutar.';
}

export function hasLockedUpstreamHeaders(headers = null) {
  if (!headers) return false;
  return Boolean(headers.referer || headers.origin || headers['user-agent'] || headers['User-Agent']);
}

// Alasan kanal tidak mungkin diputar di Chromecast, atau '' bila bisa diputar.
export function castUnsupportedReason(channel) {
  if (!channel || !channel.url) return 'Kanal ini tidak punya alamat siaran.';
  if (channel.drm?.type) {
    return 'Kanal ini dilindungi DRM (Widevine). Chromecast hanya bisa memutar kanal tanpa DRM.';
  }
  if (isEncryptedOxygenStream(channel.url)) {
    return 'Kanal Oxygen dienkripsi dan hanya bisa didekripsi di aplikasi, jadi tidak bisa dikirim ke Chromecast.';
  }
  if (!/^https?:/i.test(String(channel.url))) {
    return 'Alamat siaran kanal ini tidak bisa dipakai Chromecast.';
  }
  return '';
}

function relayExtraHeaders(headers = null) {
  const extras = [];
  if (!headers || typeof headers !== 'object') return extras;
  const ua = headers['user-agent'] || headers['User-Agent'];
  if (ua) extras.push(`ua=${encodeURIComponent(ua)}`);
  if (headers.referer) extras.push(`referer=${encodeURIComponent(headers.referer)}`);
  if (headers.origin) extras.push(`origin=${encodeURIComponent(headers.origin)}`);
  return extras;
}

function relayBuildUrl(relay, target, headers = null) {
  const base = relay.includes('{url}')
    ? relay.replace('{url}', encodeURIComponent(target))
    : `${relay}${relay.includes('?') ? '&' : '?'}url=${encodeURIComponent(target)}&rewrite=1`;
  const extras = relayExtraHeaders(headers);
  return extras.length ? `${base}&${extras.join('&')}` : base;
}

export function castNeedsRelay(rawUrl = '', headers = null) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false;
  return parsed.protocol === 'http:' || hasLockedUpstreamHeaders(headers) || requiresRelayAutoHeaders(parsed.href);
}

// URL yang bisa diambil sendiri oleh perangkat Cast (selalu absolut & https).
export function buildCastStreamUrl(rawUrl, { headers = null, relays = [], sameOriginRelay = '', forceDirect = false } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    return '';
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return '';
  if (forceDirect && parsed.protocol === 'https:') return parsed.href;
  if (!castNeedsRelay(parsed.href, headers)) return parsed.href;
  const relay = (relays || []).find(item => /^https:\/\//i.test(String(item || '')));
  if (!relay) return '';
  const url = relayBuildUrl(relay, parsed.href, headers);
  const standby = sameOriginRelay && relay === sameOriginRelay ? '&proxy=1' : '';
  return `${url}${standby}`;
}

export function buildCastMedia(channel, options = {}) {
  const reason = castUnsupportedReason(channel);
  if (reason) return { ok: false, reason };
  const url = buildCastStreamUrl(channel.url, { ...options, headers: options.headers ?? channel.headers ?? null });
  if (!url) {
    return {
      ok: false,
      reason: 'Chromecast memerlukan alamat https lewat relay, sedangkan kanal ini hanya tersedia lewat http dan relay sedang tidak aktif.',
    };
  }
  return {
    ok: true,
    url,
    viaRelay: url !== channel.url,
    contentType: castContentType(channel.url),
    streamType: 'LIVE',
    title: channel.name || 'Siaran TV',
    subtitle: channel.category || 'TV Indonesia',
    image: channel.logoUrl || null,
  };
}

// Rencana percobaan untuk TV: setiap kanal yang butuh relay dicoba pada tiap
// relay (Worker lalu cadangan), lalu kanal berikutnya dari daftar server.
export function planCastAttempts(candidates = [], relays = [], sameOriginRelay = '', { includeDirectLast = true } = {}) {
  const usableRelays = (relays || []).filter(relay => /^https:\/\//i.test(String(relay || '')));
  const attempts = [];
  for (const channel of candidates || []) {
    if (castUnsupportedReason(channel)) continue;
    if (!castNeedsRelay(channel.url, channel.headers)) {
      attempts.push({ channel, relays: [], sameOriginRelay, direct: false });
      continue;
    }
    for (const relay of usableRelays) attempts.push({ channel, relays: [relay], sameOriginRelay, direct: false });
    // Usaha terakhir: sumber https apa adanya, kalau-kalau CDN-nya ternyata
    // tidak benar-benar memeriksa header (hemat relay, sekaligus jalan keluar
    // bila relay justru diblokir jaringan TV).
    if (includeDirectLast && /^https:/i.test(String(channel.url))) {
      attempts.push({ channel, relays: [], sameOriginRelay, direct: true });
    }
  }
  return attempts;
}

// Kanal tanpa DRM dan yang alamatnya https (atau bisa lewat relay) dicoba lebih dulu.
export function rankCastCandidates(channels = []) {
  const score = channel => {
    let rank = 0;
    if (!channel?.url) rank += 1000;
    if (channel?.drm?.type) rank += 500;
    if (isEncryptedOxygenStream(channel?.url)) rank += 400;
    if (/^http:\/\//i.test(String(channel?.url || ''))) rank += 20;
    if (hasLockedUpstreamHeaders(channel?.headers)) rank += 5;
    return rank;
  };
  return [...(channels || [])]
    .filter(channel => channel && channel.url)
    .sort((a, b) => score(a) - score(b));
}
