import { extractNestedPlaylistUrls, extractRedirectUrl, findMirroredPlaylistSlug, isCommunityEventSource, isRecognizedPlaylist, parseM3U, sanitizePlaylistUrlInput, unwrapPlaylistPayload } from '../../lib/playlist.mjs';
import { assetUrl, hasEdgeRelay } from './runtime.js';
import { unplayableHlsManifest, unplayableHlsUrl } from '../../lib/hls-validation.mjs';

// Re-export dipakai modul audit (chunk malas) agar validasi HLS tetap satu
// pemilik di graf eager dan tidak terpecah menjadi chunk tambahan.
export { unplayableHlsManifest, unplayableHlsUrl };

const RELAY_STORAGE_KEY = 'tivora.relay-url.v1';
const PAGES_RELAY_ENABLED_KEY = 'tivora.pages-relay-enabled.v1';
const PAGES_PLAYBACK_RELAY = 'https://free-tv-seven.vercel.app/api/relay';
// Cloudflare Workers relay — primary. Set via localStorage key below or edit
// this constant after deploying your Worker at workers.yourdomain.com.
const CLOUDFLARE_RELAY_STORAGE_KEY = 'tivora.cloudflare-relay-url.v1';
// Deployed Worker for this project. Only the owner's published builds opt in
// (via the __TIVORA_CLOUDFLARE_RELAY__ build flag) so forks do not silently
// spend this account's free Workers quota.
const CLOUDFLARE_RELAY_DEFAULT = 'https://lively-meadow-c248.puraputra04.workers.dev';
let cloudflareRelayUrlInMemory = '';
// Host yang WAJIB lewat relay karena menolak permintaan tanpa Referer/Origin.
// live.cnnindonesia.com & live.cnbcindonesia.com (CNN Indonesia, CNBC Indonesia,
// Trans TV, Trans7) sengaja TIDAK dipaksa relay: keduanya menerima permintaan
// langsung, sehingga pemutar mencoba direct dulu dan hanya memakai relay bila
// direct gagal (CORS/403) — menghemat kuota sekaligus menghindari Referer relay
// yang membuat siaran Trans ditolak.
const AUTO_RELAY_HOST_RE = /(?:^|\.)(?:dens\.tv|rctiplus\.id|mncnow\.id|visionplus\.id|mm\.oxygen\.id|oxygen\.id|detik\.com)$/i;
const OXYGEN_HOST_RE = /(?:^|\.)(?:mm\.oxygen\.id|oxygen\.id)$/i;
const OXYGEN_AES_KEY_BYTES = new TextEncoder().encode('oxygenmultimedia');
const OXYGEN_ENCRYPTED_RE = /^([A-Za-z0-9+/=\r\n_-]{24,}):([A-Za-z0-9+/=\r\n_-]{16,32})$/;
const BANNED_REDIRECT_URL_RE = /\/(?:lancartech-status\/banned|status\/banned|blocked|expired)\//i;
let cachedOxygenSubtleKey = null;

function decodeBase64ToBytes(raw = '') {
  const clean = String(raw || '').replace(/[\r\n\s]+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!clean) return null;
  const padded = clean.padEnd(Math.ceil(clean.length / 4) * 4, '=');
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function maybeDecryptClientManifest(rawText = '') {
  const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed || trimmed.startsWith('#EXTM3U')) return trimmed;
  const match = OXYGEN_ENCRYPTED_RE.exec(trimmed);
  if (!match || !globalThis.crypto?.subtle) return rawText;
  try {
    const cipherBytes = decodeBase64ToBytes(match[1]);
    const ivBytes = decodeBase64ToBytes(match[2]);
    if (!cipherBytes || !ivBytes || ivBytes.byteLength !== 16) return rawText;
    if (!cachedOxygenSubtleKey) {
      cachedOxygenSubtleKey = globalThis.crypto.subtle.importKey(
        'raw',
        OXYGEN_AES_KEY_BYTES,
        { name: 'AES-CBC' },
        false,
        ['decrypt'],
      );
    }
    const key = await cachedOxygenSubtleKey;
    const decryptedBuf = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-CBC', iv: ivBytes },
      key,
      cipherBytes,
    );
    const decoded = new TextDecoder().decode(decryptedBuf).replace(/^\uFEFF/, '').trim();
    return decoded.startsWith('#EXTM3U') ? decoded : rawText;
  } catch {
    return rawText;
  }
}

const BUILTIN_GATEWAYS = [
  {
    id: 'allorigins',
    textOnly: false,
    httpsCapable: true,
    buildUrl: (target, { binary = false } = {}) => (binary
      ? `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`
      : `https://api.allorigins.win/raw?disableCache=true&url=${encodeURIComponent(target)}`),
  },
  {
    id: 'codetabs',
    textOnly: false,
    httpsCapable: false,
    buildUrl: target => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(target)}`,
  },
];

const PLAYLIST_EXTRA_GATEWAYS = [
  {
    id: 'allorigins-get',
    jsonWrapper: true,
    buildUrl: target => `https://api.allorigins.win/get?disableCache=true&url=${encodeURIComponent(target)}`,
  },
];

let preferredManifestGatewayId = 'allorigins';
let preferredSegmentGatewayId = 'allorigins';
let pagesRelayEnabledInMemory = true;
const segmentBlockedGateways = new Set();
const corsBlockedOrigins = new Set();
// Origins where a direct (tanpa relay) fetch already succeeded — dipakai untuk
// melewati relay pada host yang sebenarnya bisa diputar langsung.
const directOkOrigins = new Set();
// Origin yang menolak permintaan langsung (4xx/5xx) padahal host-nya memang
// butuh header khusus. Dicatat sekali agar setiap segmen berikutnya tidak
// membayar satu permintaan gagal lagi — penting untuk siaran Oxygen (SCTV,
// Indosiar, JTV) yang segmennya hanya 3 detik.
function noteBlockedOrigin(origin) {
  if (!origin) return;
  if (corsBlockedOrigins.size >= 200) corsBlockedOrigins.clear();
  corsBlockedOrigins.add(origin);
}
// Relay yang sedang gagal (kuota/timeout/5xx) untuk host tertentu. Cloudflare
// adalah relay utama dan Vercel cadangan; entri ini membuat pemilihan otomatis
// memakai cadangan tanpa mencoba relay yang sedang bermasalah.
const relayDownUntil = {};
// Beban dibagi lintas relay (bukan hanya relay pertama) tetapi tetap sticky
// selama sesi: satu halaman = satu urutan, halaman lain mulai dari relay lain.
let relaySeed = Math.floor(Math.random() * 1e9);
const markRelayDown = id => { if (id) relayDownUntil[id] = Date.now() + 300000; };
export const getRelayDownSnapshot = () => relayDownUntil;

const isRelayDown = id => relayDownUntil[id] > Date.now();

// Kegagalan jaringan sesaat (CDN menutup koneksi) tidak boleh mem-blacklist
// relay 5 menit: cukup 3 kali beruntun dalam 2 menit → jeda 60 detik.
const relayHits = {};
function noteRelayNetworkFailure(id) {
  if (!id) return;
  const now = Date.now();
  const hit = relayHits[id] || (relayHits[id] = { n: 0, t: 0 });
  if (now - hit.t > 120000) hit.n = 0;
  hit.n += 1;
  hit.t = now;
  if (hit.n > 2) { relayDownUntil[id] = now + 60000; hit.n = 0; }
}
function noteRelaySuccess(id) { if (id) delete relayHits[id]; }

// Afinitas relay per host. Relay yang terbukti melayani sebuah host dipakai lagi
// untuk host itu; relay yang menolak (403 / halaman non-media) tidak dicoba lagi
// untuk host tersebut selama sesi. Tanpa ini rotasi bisa melempar SCTV ke relay
// yang tidak menyuntikkan header Oxygen, padahal relay itu baik untuk host lain.
const relayHostWin = new Map();
const relayHostBad = new Map();
// Penolakan relay (403/5xx/halaman non-media) diberi masa berlaku, bukan
// disimpan sepanjang sesi: satu gangguan sesaat tidak boleh membuat sebuah
// channel terus memakai relay peringkat kedua sampai halaman dimuat ulang.
export const RELAY_HOST_BAD_TTL_MS = 5 * 60 * 1000;
function hostKeyOf(rawUrl = '') {
  try { return new URL(rawUrl).host.toLowerCase(); } catch { return ''; }
}
// Pemeliharaan sesi: tanda buruk kedaluwarsa sendiri setelah lima menit.
export function isHostRelayMarkedBad(rawHost, id, now = Date.now()) {
  if (!rawHost || !id) return false;
  const marks = relayHostBad.get(rawHost);
  const at = marks?.get(id);
  if (at === undefined) return false;
  if (now - at < RELAY_HOST_BAD_TTL_MS) return true;
  marks.delete(id);
  if (!marks.size) relayHostBad.delete(rawHost);
  return false;
}
export function markHostRelayFailure(rawHost, id) { noteHostRelay(rawHost, id, false); }
function noteHostRelay(rawHost, id, ok) {
  if (!rawHost || !id) return;
  if (relayHostWin.size > 300) relayHostWin.clear();
  if (relayHostBad.size > 300) relayHostBad.clear();
  if (ok) {
    relayHostWin.set(rawHost, id);
    const marks = relayHostBad.get(rawHost);
    if (marks) {
      marks.delete(id);
      if (!marks.size) relayHostBad.delete(rawHost);
    }
    return;
  }
  if (relayHostWin.get(rawHost) === id) relayHostWin.delete(rawHost);
  const marks = relayHostBad.get(rawHost) || new Map();
  relayHostBad.set(rawHost, marks);
  marks.set(id, Date.now());
}

const RELAY_GATEWAY_ID_RE = /^(?:custom|edge-relay(?:-backup)?|extra-relay-\d+)$/;

function safeOrigin(value = '') {
  try { return new URL(value).origin; } catch { return ''; }
}

// Playlist yang ditulis ulang relay (mis. `?rewrite=1`) menempelkan URL segmen
// ke relay yang menulisnya. Kalau relay itu kemudian gagal — kuota Worker habis,
// domain workers.dev diblokir ISP, atau 5xx Cloudflare — semua segmen ikut mati
// walau relay lain sehat. Unwrap membuat permintaan bisa dirutekan ulang.
export function unwrapRelayUrl(rawUrl = '') {
  if (!rawUrl) return '';
  let url;
  try { url = new URL(rawUrl); } catch { return ''; }
  const inner = url.searchParams.get('url') || url.searchParams.get('target') || '';
  if (!/^https?:\/\//i.test(inner) || inner === rawUrl) return '';
  const relayOrigins = new Set([safeOrigin(CLOUDFLARE_RELAY_DEFAULT), safeOrigin(getCustomRelayUrl())].filter(Boolean));
  for (const extra of getExtraRelayUrls()) {
    const origin = safeOrigin(extra);
    if (origin) relayOrigins.add(origin);
  }
  const ownRelayPath = /\/api\/relay\/?$/i.test(url.pathname);
  if (!relayOrigins.has(url.origin) && !ownRelayPath) return '';
  return inner;
}

// Kegagalan yang berasal dari relay kita sendiri (bukan dari host sumber):
// kuota 429, 5xx gateway, CORS/jaringan ke Worker. Dipakai agar kanal tidak
// ditandai Offline padahal yang bermasalah adalah infrastruktur bantuan.
export function isRelaySideFailure(error) {
  const status = Number(error?.status || 0);
  // Relay kita sendiri menolak permintaan (origin/host/port) dengan JSON
  // `{ok:false}`. Itu bukan kanal yang mati, jadi jangan tandai Offline.
  if (error?.relayRefused) return true;
  const relaySide = RELAY_GATEWAY_ID_RE.test(String(error?.via || ''));
  if (status === 429 || status >= 500) return relaySide;
  if (!status) return relaySide && ['TypeError', 'AbortError'].includes(String(error?.name || ''));
  return false;
}

function tagCandidateError(error, via) {
  const err = error && typeof error === 'object' ? error : new Error(String(error || 'Sumber tidak dapat dijangkau.'));
  if (err.via) return err;
  try {
    err.via = via;
    return err;
  } catch {
    return Object.assign(new Error(err.message || 'Sumber tidak dapat dijangkau.'), { name: err.name, status: err.status, code: err.code, via });
  }
}

function noteDirectOrigin(origin = '') {
  if (!origin) return;
  if (directOkOrigins.size >= 200) directOkOrigins.clear();
  directOkOrigins.add(origin);
}

function resetRelayState() {
  preferredManifestGatewayId = 'allorigins';
  preferredSegmentGatewayId = 'allorigins';
  segmentBlockedGateways.clear();
  corsBlockedOrigins.clear();
  directOkOrigins.clear();
  for (const id of Object.keys(relayDownUntil)) delete relayDownUntil[id];
  for (const id of Object.keys(relayHits)) delete relayHits[id];
  relayHostWin.clear();
  relayHostBad.clear();
}

export function resetRelayStateForTests() {
  resetRelayState();
}

function bindFetch(fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') throw new Error('Fetch API tidak tersedia.');
  return fetchImpl === globalThis.fetch ? globalThis.fetch.bind(globalThis) : fetchImpl;
}

export function getCustomRelayUrl() {
  try {
    return String(globalThis.localStorage?.getItem(RELAY_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

const EXTRA_RELAY_KEY = 'tivora.relay-extra.v1';
const MAX_EXTRA_RELAYS = 8;

function normalizeRelayUrl(value = '') {
  const raw = String(value || '').trim();
  if (!/^https:\/\//i.test(raw)) return '';
  if (raw.includes('{url}')) return raw;
  return raw.replace(/[?#].*$/, '').replace(/\/+$/, '');
}

// Relay cadangan tambahan (mis. Worker Cloudflare kedua, VPS Oracle Always Free,
// atau Netlify Function). Semuanya harus https dan absolut karena dipakai
// langsung oleh halaman tanpa server sendiri.
export function getExtraRelayUrls() {
  try {
    const raw = globalThis.localStorage?.getItem(EXTRA_RELAY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map(normalizeRelayUrl).filter(Boolean))].slice(0, MAX_EXTRA_RELAYS);
  } catch {
    return [];
  }
}

export function setExtraRelayUrls(list = []) {
  const items = Array.isArray(list) ? list : String(list || '').split(/[\n,]+/);
  const cleaned = [...new Set(items.map(normalizeRelayUrl).filter(Boolean))].slice(0, MAX_EXTRA_RELAYS);
  try {
    if (cleaned.length) globalThis.localStorage?.setItem(EXTRA_RELAY_KEY, JSON.stringify(cleaned));
    else globalThis.localStorage?.removeItem(EXTRA_RELAY_KEY);
  } catch {}
  resetRelayState();
  return cleaned;
}

function buildExtraRelayUrl(relay, target) {
  if (relay.includes('{url}')) return relay.replace('{url}', encodeURIComponent(target));
  return `${relay}${relay.includes('?') ? '&' : '?'}url=${encodeURIComponent(target)}`;
}

export function getSameOriginEdgeRelayUrl() {
  if (!hasEdgeRelay()) return '';
  if (typeof globalThis.location !== 'undefined' && globalThis.location.origin && /^https?:\/\//i.test(globalThis.location.origin)) {
    return `${globalThis.location.origin}/api/relay`;
  }
  return '/api/relay';
}

// GitHub Pages cannot run the edge function. Only the owner's published
// Pages build opts into the existing production relay; forks and arbitrary
// deployments do not silently send their viewers' stream URLs to it.
export function hasPagesRelayOption() {
  if (globalThis.__TIVORA_PAGES_RELAY__ !== true || typeof globalThis.location === 'undefined') return false;
  const { protocol, hostname, pathname } = globalThis.location;
  return protocol === 'https:' && String(hostname || '').toLowerCase() === 'putra1996.github.io'
    && /^\/Free-TV(?:\/|$)/.test(String(pathname || ''));
}

export function isPagesRelayEnabled() {
  try {
    const stored = globalThis.localStorage?.getItem(PAGES_RELAY_ENABLED_KEY);
    if (stored === '1' || stored === '0') return stored === '1';
  } catch {}
  return pagesRelayEnabledInMemory;
}

export function setPagesRelayEnabled(enabled) {
  pagesRelayEnabledInMemory = Boolean(enabled);
  try { globalThis.localStorage?.setItem(PAGES_RELAY_ENABLED_KEY, pagesRelayEnabledInMemory ? '1' : '0'); } catch {}
  resetRelayState();
  return pagesRelayEnabledInMemory;
}

export function getPagesPlaybackRelayUrl() {
  return hasPagesRelayOption() && isPagesRelayEnabled() ? PAGES_PLAYBACK_RELAY : '';
}

export function hasDefaultCloudflareRelay() {
  if (globalThis.__TIVORA_CLOUDFLARE_RELAY__ !== true || typeof globalThis.location === 'undefined') return false;
  const { protocol, hostname, pathname } = globalThis.location;
  if (protocol !== 'https:') return false;
  const host = String(hostname || '').toLowerCase();
  if (host === 'putra1996.github.io' && /^\/Free-TV(?:\/|$)/.test(String(pathname || ''))) return true;
  return /^free-tv[a-z0-9-]*\.vercel\.app$/.test(host);
}

export function getCloudflareRelayUrl() {
  try {
    const stored = globalThis.localStorage?.getItem(CLOUDFLARE_RELAY_STORAGE_KEY);
    if (stored) return stored.trim();
  } catch {}
  if (cloudflareRelayUrlInMemory) return cloudflareRelayUrlInMemory;
  return hasDefaultCloudflareRelay() ? CLOUDFLARE_RELAY_DEFAULT : '';
}

export function setCloudflareRelayUrl(url) {
  cloudflareRelayUrlInMemory = String(url || '').trim();
  try {
    if (cloudflareRelayUrlInMemory) {
      globalThis.localStorage?.setItem(CLOUDFLARE_RELAY_STORAGE_KEY, cloudflareRelayUrlInMemory);
    } else {
      globalThis.localStorage?.removeItem(CLOUDFLARE_RELAY_STORAGE_KEY);
    }
  } catch {}
  resetRelayState();
  return cloudflareRelayUrlInMemory;
}

// Cloudflare only proxies a fixed list of ports. Upstreams on any other port
// (e.g. IPTV servers listening on :8000) make a Worker subrequest fail with
// Cloudflare's "Error code: 1003", so those targets must keep using the Vercel
// relay instead of the Worker.
const CLOUDFLARE_PORT_RE = /^(?:80|8080|8880|2052|2082|2086|2095|443|2053|2083|2087|2096|8443)?$/;

export function isCloudflareRelayableUrl(rawUrl = '') {
  try {
    const parsed = new URL(String(rawUrl || ''));
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    return CLOUDFLARE_PORT_RE.test(parsed.port || '');
  } catch {
    return false;
  }
}

// Picks the edge relay that can actually reach `targetUrl`: the Worker when the
// target port is supported, otherwise the Vercel relay (same-origin on Vercel,
// the published Pages relay on GitHub Pages).
export function resolveEdgeRelayUrl(targetUrl = '') {
  const cloudflare = getCloudflareRelayUrl();
  // Oxygen (SCTV dkk) menutup koneksi dari IP Vercel — terukur: "Network
  // connection lost" setiap kali. Jadi untuk host ini Worker selalu dipakai,
  // termasuk saat sedang ditandai bermasalah: jalur Vercel pasti gagal.
  const oxygen = isEncryptedOxygenStream(targetUrl);
  if (cloudflare && (oxygen || !isRelayDown('edge-relay')) && (oxygen || !targetUrl || isCloudflareRelayableUrl(targetUrl))) return cloudflare;
  const sameOrigin = getSameOriginEdgeRelayUrl();
  if (sameOrigin) return sameOrigin;
  // A viewer's explicit custom relay takes precedence over the Pages fallback.
  if (getCustomRelayUrl()) return '';
  return getPagesPlaybackRelayUrl();
}

// Relay cadangan: Worker Cloudflare adalah utama, Vercel (atau relay Pages yang
// juga Vercel) menjadi cadangan. Dikembalikan hanya bila berbeda dari yang utama
// dan memang bisa menjangkau target (port yang tidak diproksi Cloudflare tidak
// akan dicoba lewat Worker).
export function getBackupEdgeRelayUrl(targetUrl = '') {
  if (isRelayDown('edge-relay-backup')) return '';
  if (isEncryptedOxygenStream(targetUrl)) return '';
  const cloudflare = getCloudflareRelayUrl();
  // Build Pages milik pemilik repo tidak punya /api/relay sendiri; tanpa ini
  // seluruh pemutaran bergantung pada satu domain (workers.dev). Kalau ISP
  // memblokir atau Worker kena kuota, semua kanal ikut mati. Relay Vercel
  // dipakai sebagai cadangan pemutaran saja (pemindaian status tetap di Worker).
  const vercel = getSameOriginEdgeRelayUrl() || getPagesPlaybackRelayUrl()
    || (hasPagesRelayOption() ? PAGES_PLAYBACK_RELAY : '');
  if (!cloudflare || !vercel || cloudflare === vercel) return '';
  const primary = resolveEdgeRelayUrl(targetUrl);
  return primary === cloudflare ? vercel
    : primary === vercel && isCloudflareRelayableUrl(targetUrl) ? cloudflare : '';
}

export function getPlaybackEdgeRelayUrl(targetUrl = '') {
  // Cloudflare Workers comes first so the free Workers quota absorbs playback
  // traffic and the Vercel deployment stays available as a last resort.
  return resolveEdgeRelayUrl(targetUrl);
}

// Relay yang bisa dipakai perangkat Cast (Chromecast): harus absolut dan https
// karena TV mengambil URL sendiri, tanpa header dan tanpa origin aplikasi.
export function getCastRelayCandidates() {
  const list = [];
  const custom = getCustomRelayUrl();
  if (/^https:\/\//i.test(custom)) list.push(custom);
  const worker = getCloudflareRelayUrl();
  if (/^https:\/\//i.test(worker)) list.push(worker);
  const sameOrigin = getSameOriginEdgeRelayUrl();
  if (/^https:\/\//i.test(sameOrigin)) list.push(sameOrigin);
  for (const extra of getExtraRelayUrls()) list.push(extra);
  const pagesRelay = getPagesPlaybackRelayUrl();
  if (/^https:\/\//i.test(pagesRelay)) list.push(pagesRelay);
  // Worker sebagai cadangan bila relay utama sedang dianggap mati.
  const backup = getBackupEdgeRelayUrl();
  if (/^https:\/\//i.test(backup)) list.push(backup);
  return [...new Set(list)];
}

export function hasCapableStreamRelay() {
  return Boolean(getCustomRelayUrl() || getExtraRelayUrls().length || getPlaybackEdgeRelayUrl());
}

// Cloudflare Workers is cheap enough for periodic status checks; the Vercel
// fallbacks stay reserved for actual playback.
export function hasBackgroundProbeRelay() {
  // Probe latar belakang (pemindaian status) sengaja tidak memakai relay Vercel:
  // Cloudflare cukup untuk itu, dan kuota fungsi Vercel dihemat untuk playback.
  return Boolean(getCustomRelayUrl() || getCloudflareRelayUrl());
}

export function usesPagesFallbackRelay() {
  return Boolean(getPagesPlaybackRelayUrl() && !getCloudflareRelayUrl() && !getCustomRelayUrl() && !getSameOriginEdgeRelayUrl());
}

export function requiresRelayAutoHeaders(rawUrl = '') {
  try {
    const parsed = new URL(String(rawUrl || ''));
    return AUTO_RELAY_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

export function isEncryptedOxygenStream(rawUrl = '') {
  try {
    const parsed = new URL(String(rawUrl || ''));
    return OXYGEN_HOST_RE.test(parsed.hostname) && (!parsed.port || parsed.port === '443');
  } catch {
    return false;
  }
}

export function setCustomRelayUrl(value) {
  const cleaned = String(value || '').trim();
  try {
    if (cleaned) globalThis.localStorage?.setItem(RELAY_STORAGE_KEY, cleaned);
    else globalThis.localStorage?.removeItem(RELAY_STORAGE_KEY);
  } catch {}
  resetRelayState();
  return cleaned;
}

function isHttpsPage() {
  return typeof globalThis.location !== 'undefined' && globalThis.location.protocol === 'https:';
}

function isIpLiteral(hostname = '') {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':');
}

export function opportunisticHttpsUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:') return null;
    if (parsed.port && parsed.port !== '80') return null;
    if (isIpLiteral(parsed.hostname)) return null;
    parsed.protocol = 'https:';
    parsed.port = '';
    return parsed.href;
  } catch {
    return null;
  }
}

function appendCustomRelayHeaders(baseBuiltUrl, upstreamHeaders, { rewrite = false } = {}) {
  const extras = [];
  if (upstreamHeaders && typeof upstreamHeaders === 'object') {
    const ua = upstreamHeaders['user-agent'];
    const referer = upstreamHeaders.referer;
    const origin = upstreamHeaders.origin;
    if (ua) extras.push(`ua=${encodeURIComponent(ua)}`);
    if (referer) extras.push(`referer=${encodeURIComponent(referer)}`);
    if (origin) extras.push(`origin=${encodeURIComponent(origin)}`);
  }
  if (!rewrite) extras.push('rewrite=0');
  if (!extras.length) return baseBuiltUrl;
  return `${baseBuiltUrl}${baseBuiltUrl.includes('?') ? '&' : '?'}${extras.join('&')}`;
}

export function orderedGateways({ binary = false, upstreamHeaders = null, targetProtocol = '', targetUrl = '', rewrite = false, includePublicGateways = true } = {}) {
  const custom = getCustomRelayUrl();
  const edgeRelay = resolveEdgeRelayUrl(targetUrl);
  const capableEntries = [];
  if (custom && /^https?:\/\//i.test(custom)) {
    capableEntries.push({
      id: 'custom',
      textOnly: false,
      httpsCapable: true,
      buildUrl: target => {
        const base = custom.includes('{url}')
          ? custom.replace('{url}', encodeURIComponent(target))
          : `${custom}${custom.includes('?') ? (custom.endsWith('=') || custom.endsWith('?') || custom.endsWith('&') ? '' : '&url=') : '?url='}${encodeURIComponent(target)}`;
        return appendCustomRelayHeaders(base, upstreamHeaders, { rewrite: true });
      },
    });
  }
  // Relay utama + relay tambahan disusun dalam satu lingkaran lalu diputar
  // menurut seed sesi. Tanpa ini setiap penonton menumpuk di Worker pertama
  // sampai kuotanya habis, sedangkan akun lain menganggur.
  const ring = [];
  if (edgeRelay && !segmentBlockedGateways.has('edge-relay')) {
    // Di deployment Vercel, relay same-origin hanyalah cadangan: beri proxy=1 agar
    // fungsi edge tidak mengalihkan permintaan balik ke Worker yang sedang gagal.
    const standby = edgeRelay === getSameOriginEdgeRelayUrl() ? '&proxy=1' : '';
    ring.push({
      id: 'edge-relay',
      textOnly: false,
      httpsCapable: true,
      buildUrl: target => appendCustomRelayHeaders(`${edgeRelay}?url=${encodeURIComponent(target)}${standby}`, upstreamHeaders, { rewrite }),
    });
  }
  for (const [index, relay] of getExtraRelayUrls().entries()) {
    const id = `extra-relay-${index}`;
    if (isRelayDown(id)) continue;
    ring.push({
      id,
      textOnly: false,
      httpsCapable: true,
      buildUrl: target => appendCustomRelayHeaders(buildExtraRelayUrl(relay, target), upstreamHeaders, { rewrite }),
    });
  }
  if (ring.length > 1) {
    const offset = relaySeed % ring.length;
    ring.push(...ring.splice(0, offset));
    const host = hostKeyOf(targetUrl);
    if (host) {
      const win = relayHostWin.get(host);
      // Tanda buruk yang sudah kedaluwarsa tidak lagi menurunkan peringkat.
      const rank = id => (win === id ? 0 : isHostRelayMarkedBad(host, id) ? 2 : 1);
      ring.sort((a, b) => rank(a.id) - rank(b.id));
      // Host ber-header khusus (Oxygen/SCTV) tidak boleh dicoba ke relay yang belum
      // terbukti: Worker utama tetap di depan sampai ada relay lain yang berhasil.
      if (!win && (isEncryptedOxygenStream(targetUrl) || requiresRelayAutoHeaders(targetUrl))) {
        ring.sort((a, b) => (a.id === 'edge-relay' ? 0 : 1) - (b.id === 'edge-relay' ? 0 : 1));
      }
    }
  }
  capableEntries.push(...ring);
  if (!includePublicGateways) return capableEntries;
  const preferredId = binary ? preferredSegmentGatewayId : preferredManifestGatewayId;
  const available = BUILTIN_GATEWAYS.filter(gw => {
    if (binary && gw.textOnly) return false;
    if (targetProtocol === 'https:' && gw.httpsCapable === false) return false;
    if (binary && segmentBlockedGateways.has(gw.id)) return false;
    return true;
  });
  const sorted = [...available].sort((a, b) => (a.id === preferredId ? -1 : b.id === preferredId ? 1 : 0));
  return [...capableEntries, ...sorted];
}

export function wrapUrlForHttpsPlayback(rawUrl, { binary = false, forceRelay = false, upstreamHeaders = null, rewrite = false, preferPagesDirect = false } = {}) {
  if (!rawUrl) return rawUrl;
  const unwrapped = unwrapRelayUrl(rawUrl);
  if (unwrapped) rawUrl = unwrapped;
  let parsed;
  try { parsed = new URL(rawUrl); } catch { return rawUrl; }
  const hasLockedHeaders = Boolean(upstreamHeaders && (upstreamHeaders.referer || upstreamHeaders.origin || upstreamHeaders['user-agent']));
  const tryPagesDirect = preferPagesDirect && usesPagesFallbackRelay() && !hasLockedHeaders && parsed.protocol === 'https:';
  const directKnownGood = directOkOrigins.has(parsed.origin);
  const originNeedsRelay = corsBlockedOrigins.has(parsed.origin);
  // Host yang biasanya butuh relay tetap dicoba langsung bila sebelumnya sudah
  // terbukti bisa diputar tanpa relay pada sesi ini.
  const keepDirect = directKnownGood && !hasLockedHeaders;
  const needsCapableRelay = hasCapableStreamRelay() && !keepDirect && (hasLockedHeaders
    || originNeedsRelay
    || (!tryPagesDirect && requiresRelayAutoHeaders(parsed.href)));
  if (!forceRelay && !needsCapableRelay && (!isHttpsPage() || parsed.protocol === 'https:')) return parsed.href;
  const gateways = orderedGateways({ binary, upstreamHeaders, targetProtocol: parsed.protocol, targetUrl: parsed.href, rewrite });
  return gateways[0] ? gateways[0].buildUrl(parsed.href, { binary }) : (opportunisticHttpsUrl(parsed.href) || parsed.href);
}

function createTimedSignal(parentSignal, timeoutMs) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (parentSignal?.aborted) controller.abort();
  parentSignal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onAbort);
    },
  };
}

function extractFirstVariantFromManifest(manifestText, baseUrl) {
  const lines = manifestText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith('#EXT-X-STREAM-INF:')) {
      for (let j = i + 1; j < lines.length; j++) {
        const candidate = lines[j].trim();
        if (!candidate) continue;
        if (candidate.startsWith('#')) break;
        try { return new URL(candidate, baseUrl).href; } catch { return null; }
      }
    }
  }
  return null;
}

export async function fetchResourceViaBridge(rawUrl, {
  signal,
  timeoutMs = 7000,
  fetchImpl = globalThis.fetch,
  headers = {},
  upstreamHeaders = null,
  binary = false,
  expectManifest = false,
  allowGateways = true,
  onDirectCorsBlocked = null,
  _redirectDepth = 0,
} = {}) {
  const doFetch = bindFetch(fetchImpl);
  // URL yang sudah bertanda relay dibuka satu lapis dulu: playlist hasil
  // `?rewrite=1` sering menempel ke Worker, sehingga saat Worker bermasalah
  // (kuota/CORS) segmennya tidak bisa diputar sama sekali tanpa langkah ini.
  const unwrappedTarget = unwrapRelayUrl(rawUrl);
  if (unwrappedTarget) rawUrl = unwrappedTarget;
  const parsed = new URL(rawUrl);
  const urlIssue = unplayableHlsUrl(parsed.href);
  if (urlIssue) throw Object.assign(new Error(urlIssue.message), { status: 422, code: urlIssue.code });
  const httpsPage = isHttpsPage();
  const candidates = [];
  const hasLockedHeaders = Boolean(upstreamHeaders && (upstreamHeaders.referer || upstreamHeaders.origin || upstreamHeaders['user-agent']));
  const directKnownGood = directOkOrigins.has(parsed.origin);
  const strictRelayStream = allowGateways && hasCapableStreamRelay()
    && (hasLockedHeaders || (requiresRelayAutoHeaders(parsed.href) && !directKnownGood) || isEncryptedOxygenStream(parsed.href));
  // On Pages, try an ordinary CORS-accessible source directly before using
  // the cross-origin relay. Explicit playlist headers still require the relay.
  const preferRelayFirst = strictRelayStream && !(usesPagesFallbackRelay() && !hasLockedHeaders);

  if (!preferRelayFirst && (!httpsPage || parsed.protocol === 'https:')) {
    if (!corsBlockedOrigins.has(parsed.origin) || typeof onDirectCorsBlocked === 'function' || !allowGateways) {
      const directCap = binary ? Math.min(Math.max(timeoutMs, 6000), 14000) : Math.min(timeoutMs, 5000);
      candidates.push({ id: 'direct', requestUrl: parsed.href, upstreamUrl: parsed.href, timeout: directCap });
    }
  } else if (!preferRelayFirst && allowGateways) {
    const upgraded = opportunisticHttpsUrl(parsed.href);
    if (upgraded && !corsBlockedOrigins.has(new URL(upgraded).origin)) {
      candidates.push({ id: 'https-upgrade', requestUrl: upgraded, upstreamUrl: upgraded, timeout: 3200 });
    }
  }

  if (allowGateways) {
    const gateways = orderedGateways({
      binary,
      upstreamHeaders,
      targetProtocol: parsed.protocol,
      targetUrl: parsed.href,
      rewrite: false,
      includePublicGateways: !strictRelayStream,
    });
    const backupRelayUrl = getBackupEdgeRelayUrl(parsed.href);
    for (const gateway of gateways) {
      // Relay yang sedang bermasalah untuk host ini dilewati; cadangan dipakai.
      if (gateway.id === 'edge-relay' && isRelayDown('edge-relay')) continue;
      const isCapableRelay = gateway.id === 'edge-relay' || gateway.id === 'custom';
      const gatewayTimeout = isCapableRelay
        ? Math.min(Math.max(timeoutMs, binary ? 14000 : 9000), 20000)
        : Math.min(timeoutMs, binary ? 9000 : 6500);
      candidates.push({
        id: gateway.id,
        requestUrl: gateway.buildUrl(parsed.href, { binary }),
        upstreamUrl: parsed.href,
        timeout: gatewayTimeout,
      });
      if (gateway.id === 'edge-relay' && backupRelayUrl && !isRelayDown('edge-relay-backup')) {
        candidates.push({
          id: 'edge-relay-backup',
          // proxy=1: jangan dialihkan lagi ke Worker (Worker sedang bermasalah).
          requestUrl: appendCustomRelayHeaders(`${backupRelayUrl}?url=${encodeURIComponent(parsed.href)}&proxy=1`, upstreamHeaders, { rewrite: false }),
          upstreamUrl: parsed.href,
          timeout: Math.min(Math.max(timeoutMs, binary ? 14000 : 9000), 20000),
        });
      }
    }
  }

  if (preferRelayFirst && !strictRelayStream && (!httpsPage || parsed.protocol === 'https:')) {
    candidates.push({ id: 'direct', requestUrl: parsed.href, upstreamUrl: parsed.href, timeout: Math.min(timeoutMs, 4200) });
  }

  let lastError = null;
  let directFailedNetworkOrCors = false;

  for (const candidate of candidates) {
    if (signal?.aborted) throw Object.assign(new Error('Permintaan dibatalkan.'), { name: 'AbortError' });
    const timed = createTimedSignal(signal, candidate.timeout);
    try {
      const reqHeaders = {};
      if (headers.range) reqHeaders.Range = headers.range;
      const response = await doFetch(candidate.requestUrl, {
        method: 'GET',
        mode: 'cors',
        cache: expectManifest ? 'no-store' : 'default',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: Object.keys(reqHeaders).length ? reqHeaders : undefined,
        signal: timed.signal,
      });

      if (!response.ok) {
        // Penolakan dari relay kita sendiri (JSON `{ok:false}`) = jalur bantuan
        // bermasalah, bukan kanal mati.
        if (response.status >= 400 && response.status < 452 && /json/i.test(response.headers.get('content-type') || '')) {
          const refused = await response.clone().json().then(body => body?.ok === false).catch(() => false);
          if (refused) {
            noteRelayNetworkFailure(candidate.id);
            lastError = Object.assign(new Error('Relay menolak permintaan.'), { status: response.status, via: candidate.id, relayRefused: true });
            continue;
          }
        }
        if (response.status === 422) {
          let message = 'Sumber siaran tidak dapat diputar. Coba server lain.';
          try { message = (await response.json())?.error || message; } catch {}
          throw Object.assign(new Error(message), { status: 422 });
        }
        if (candidate.id !== 'direct' && candidate.id !== 'https-upgrade' && [401, 402, 403, 404, 429].includes(response.status)) {
          noteHostRelay(hostKeyOf(parsed.href), candidate.id, false);
        }
        if (binary && candidate.id !== 'direct' && candidate.id !== 'https-upgrade' && [401, 402, 403, 429].includes(response.status)) {
          const otherBinaryAvailable = orderedGateways({ binary: true, upstreamHeaders, targetProtocol: parsed.protocol, targetUrl: parsed.href }).some(gw => gw.id !== candidate.id);
          if (otherBinaryAvailable) segmentBlockedGateways.add(candidate.id);
        }
        lastError = Object.assign(new Error(`Status sumber ${response.status}`), { status: response.status, via: candidate.id });
        if ((candidate.id === 'direct' || candidate.id === 'https-upgrade')
          && (requiresRelayAutoHeaders(parsed.href) || hasLockedHeaders)) {
          // Host relay-only menolak setiap segmen dengan cara yang sama; catat
          // sekali agar pemutaran tidak mengulang kegagalan itu per segmen.
          noteBlockedOrigin(safeOrigin(candidate.upstreamUrl || candidate.requestUrl));
        }
        if (RELAY_GATEWAY_ID_RE.test(candidate.id) && (response.status === 429 || response.status >= 500)) {
          markRelayDown(candidate.id);
        }
        continue;
      }

      const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
      const hintedFinal = response.headers?.get?.('x-final-url') || response.headers?.get?.('x-request-url');
      const resolvedUpstreamUrl = hintedFinal && /^https?:\/\//i.test(hintedFinal)
        ? hintedFinal
        : (candidate.id === 'direct' || candidate.id === 'https-upgrade') && response.url && /^https?:\/\//i.test(response.url)
          ? response.url
          : candidate.upstreamUrl;
      const redirectedIssue = unplayableHlsUrl(resolvedUpstreamUrl);
      if (redirectedIssue) throw Object.assign(new Error(redirectedIssue.message), { status: 422, code: redirectedIssue.code });

      if (expectManifest) {
        const rawText = await response.text();
        const maybeDecrypted = await maybeDecryptClientManifest(rawText);
        const trimmed = unwrapPlaylistPayload(maybeDecrypted);
        if (!trimmed.startsWith('#EXTM3U') && !/^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(trimmed)) {
          const redirected = _redirectDepth < 2 ? extractRedirectUrl(trimmed, resolvedUpstreamUrl) : null;
          if (redirected && redirected !== parsed.href) {
            return fetchResourceViaBridge(redirected, {
              signal,
              timeoutMs,
              fetchImpl,
              headers,
              binary,
              expectManifest,
              allowGateways,
              onDirectCorsBlocked,
              _redirectDepth: _redirectDepth + 1,
            });
          }
          lastError = Object.assign(new Error('Respons bukan manifest siaran yang valid.'), { code: 'manifest-invalid', via: candidate.id });
          continue;
        }
        if (directFailedNetworkOrCors && candidate.id !== 'direct') {
          if (corsBlockedOrigins.size >= 200) corsBlockedOrigins.clear();
          corsBlockedOrigins.add(parsed.origin);
        }
        if (candidate.id === 'direct' || candidate.id === 'https-upgrade') {
          // Terbukti bisa langsung: jangan buang kuota relay untuk host ini.
          noteDirectOrigin(parsed.origin);
        }
        noteRelaySuccess(candidate.id);
        if (candidate.id !== 'direct' && candidate.id !== 'https-upgrade') {
          noteHostRelay(hostKeyOf(parsed.href), candidate.id, true);
          if (candidate.id !== 'edge-relay-backup') preferredManifestGatewayId = candidate.id;
        }
        return { response, preloadedText: trimmed, upstreamUrl: resolvedUpstreamUrl, via: candidate.id };
      }

      if (binary && candidate.id !== 'direct' && candidate.id !== 'https-upgrade') {
        if (/text\/html|application\/json/.test(contentType)) {
          const otherBinaryAvailable = orderedGateways({ binary: true, upstreamHeaders, targetProtocol: parsed.protocol, targetUrl: parsed.href }).some(gw => gw.id !== candidate.id);
          if (otherBinaryAvailable) segmentBlockedGateways.add(candidate.id);
          noteHostRelay(hostKeyOf(parsed.href), candidate.id, false);
          lastError = new Error('Relay mengembalikan halaman non-media.');
          continue;
        }
        if (candidate.id !== 'edge-relay-backup') preferredSegmentGatewayId = candidate.id;
        noteRelaySuccess(candidate.id);
        noteHostRelay(hostKeyOf(parsed.href), candidate.id, true);
      }

      if (directFailedNetworkOrCors && candidate.id !== 'direct') {
        if (corsBlockedOrigins.size >= 200) corsBlockedOrigins.clear();
        corsBlockedOrigins.add(parsed.origin);
      }
      if (candidate.id === 'direct' || candidate.id === 'https-upgrade') {
        noteDirectOrigin(parsed.origin);
      }

      return { response, upstreamUrl: resolvedUpstreamUrl, via: candidate.id };
    } catch (error) {
      if (error?.status === 422) throw error;
      lastError = tagCandidateError(error, candidate.id);
      if ((candidate.id === 'edge-relay' || candidate.id === 'edge-relay-backup') && !signal?.aborted
        && ['TypeError', 'AbortError'].includes(String(error?.name || ''))) {
        // Jaringan/kuota/CORS relay gagal: cadangkan dulu, jangan langsung blacklist.
        noteRelayNetworkFailure(candidate.id);
      }
      if (candidate.id === 'direct' && !signal?.aborted) {
        directFailedNetworkOrCors = true;
        if (typeof onDirectCorsBlocked === 'function' && parsed.protocol === 'https:') {
          const handled = onDirectCorsBlocked(error);
          if (handled) {
            throw Object.assign(new Error('Beralih ke pemutar HLS bawaan browser.'), { name: 'AbortError', switchedToNative: true });
          }
        }
      }
    } finally {
      timed.cleanup();
    }
  }
  throw lastError || new Error('Sumber tidak dapat dijangkau.');
}

async function tryFetchMirroredPlaylist(slug, { signal, doFetch }) {
  if (!slug || typeof globalThis.location === 'undefined') return null;
  const timed = createTimedSignal(signal, 7000);
  try {
    const mirrorUrl = new URL(assetUrl(`katalog/${slug}.m3u`), globalThis.location.origin || 'https://putra1996.github.io').href;
    const mirrorRes = await doFetch(mirrorUrl, {
      method: 'GET',
      cache: 'reload',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: timed.signal,
    });
    if (mirrorRes.ok) {
      const mirrorText = unwrapPlaylistPayload(await mirrorRes.text());
      if (isRecognizedPlaylist(mirrorText)) {
        return { content: mirrorText, finalUrl: mirrorUrl, mirrored: true };
      }
    }
  } catch {
    // Ignore mirror miss and continue if needed
  } finally {
    timed.cleanup();
  }
  return null;
}

export async function fetchPlaylistViaBridge(initialUrl, { signal, fetchImpl = globalThis.fetch, _nestedDepth = 0 } = {}) {
  const doFetch = bindFetch(fetchImpl);
  let targetUrl = sanitizePlaylistUrlInput(initialUrl);
  const communityFeed = isCommunityEventSource(targetUrl);
  let lastError = null;
  let sawHtmlBlock = false;

  // Always prefer clean same-origin Tivora mirror first to avoid unsafe external/proxy requests
  const initialMirrorSlug = findMirroredPlaylistSlug(targetUrl);
  if (initialMirrorSlug) {
    const mirrored = await tryFetchMirroredPlaylist(initialMirrorSlug, { signal, doFetch });
    if (mirrored) return mirrored;
  }

  for (let hop = 0; hop < 3; hop++) {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      throw new Error('URL playlist tidak valid (butuh http/https).');
    }

    const httpsPage = isHttpsPage();
    const candidates = [];
    if (!httpsPage || parsed.protocol === 'https:') {
      candidates.push({ id: 'direct', requestUrl: parsed.href, upstreamUrl: parsed.href, timeout: 4200 });
    } else {
      const upgraded = opportunisticHttpsUrl(parsed.href);
      if (upgraded) {
        candidates.push({ id: 'https-upgrade', requestUrl: upgraded, upstreamUrl: upgraded, timeout: 3200 });
      }
    }

    // The automatically added changing feed is fetched only from its stated
    // source: do not replace it with a proxy's potentially stale copy or try
    // other gateways when the source denies access.
    if (!communityFeed) {
      const baseGateways = orderedGateways({ binary: false, targetProtocol: parsed.protocol, targetUrl: parsed.href });
      for (const gw of baseGateways) {
        candidates.push({
          id: gw.id,
          requestUrl: gw.buildUrl(parsed.href, { binary: false }),
          upstreamUrl: parsed.href,
          jsonWrapper: Boolean(gw.jsonWrapper),
          timeout: 4800,
        });
      }
      for (const extra of PLAYLIST_EXTRA_GATEWAYS) {
        candidates.push({
          id: extra.id,
          requestUrl: extra.buildUrl(parsed.href),
          upstreamUrl: parsed.href,
          jsonWrapper: true,
          timeout: 4800,
        });
      }
    }

    let hopRedirectedTo = null;

    for (const candidate of candidates) {
      if (signal?.aborted) throw Object.assign(new Error('Permintaan dibatalkan.'), { name: 'AbortError' });
      const timed = createTimedSignal(signal, candidate.timeout);
      try {
        const response = await doFetch(candidate.requestUrl, {
          method: 'GET',
          mode: 'cors',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          ...(communityFeed ? { cache: 'no-store', redirect: 'error' } : {}),
          signal: timed.signal,
        });

        if (!response.ok) {
          // Kuota Worker habis (429 / Error 1015) atau relay 5xx: jeda sebentar
          // supaya relay lain di lingkaran mengambil alih, bukan mengulang relay mati.
          if (RELAY_GATEWAY_ID_RE.test(candidate.id) && (response.status === 429 || response.status >= 500)) {
            markRelayDown(candidate.id);
          }
          if (RELAY_GATEWAY_ID_RE.test(candidate.id) && [401, 402, 403, 404].includes(response.status)) {
            noteHostRelay(hostKeyOf(candidate.upstreamUrl), candidate.id, false);
            // Penanda halaman blokir Cloudflare (bukan penolakan penyedia): relay
            // dijeda supaya permintaan pindah ke relay lain. CDN juga bisa membalas
            // HTML, jadi pencocokan memakai teks khas Cloudflare, bukan tipe saja.
            const blockedBody = await response.clone().text().catch(() => '');
            if (/cloudflare|error code:?\s*10\d\d|attention required/i.test(blockedBody)) markRelayDown(candidate.id);
          }
          lastError = Object.assign(new Error(`Status sumber ${response.status}`), { status: response.status, via: candidate.id });
          continue;
        }

        let rawText = '';
        let resolvedUrl = candidate.upstreamUrl;

        if (candidate.jsonWrapper) {
          const payload = await response.json();
          const httpCode = Number(payload?.status?.http_code || 200);
          if (httpCode >= 400 || typeof payload?.contents !== 'string' || !payload.contents.trim()) {
            lastError = Object.assign(new Error(`Status sumber ${httpCode || 502}`), { status: httpCode || 502 });
            continue;
          }
          rawText = payload.contents;
          if (payload?.status?.url && /^https?:\/\//i.test(payload.status.url)) {
            resolvedUrl = payload.status.url;
          }
        } else {
          rawText = await response.text();
          const hintedFinal = response.headers?.get?.('x-final-url') || response.headers?.get?.('x-request-url');
          if (hintedFinal && /^https?:\/\//i.test(hintedFinal)) {
            resolvedUrl = hintedFinal;
          } else if ((candidate.id === 'direct' || candidate.id === 'https-upgrade') && response.url && /^https?:\/\//i.test(response.url)) {
            resolvedUrl = response.url;
          }
        }

        if (communityFeed && !isCommunityEventSource(resolvedUrl)) {
          throw new Error('Sumber acara komunitas mengarah ke alamat asing.');
        }
        const unwrapped = unwrapPlaylistPayload(rawText);
        if (isRecognizedPlaylist(unwrapped)) {
          if (candidate.id !== 'direct' && candidate.id !== 'https-upgrade' && !candidate.jsonWrapper && candidate.id !== 'custom') {
            preferredManifestGatewayId = candidate.id;
          }
          noteHostRelay(hostKeyOf(resolvedUrl || candidate.upstreamUrl), candidate.id, true);
          if (!communityFeed && _nestedDepth === 0) {
            const nestedUrls = extractNestedPlaylistUrls(unwrapped, resolvedUrl);
            if (nestedUrls.length > 0) {
              let directChannels = 0;
              try { directChannels = parseM3U(unwrapped, { baseUrl: resolvedUrl }).channels.length; } catch {}
              if (directChannels === 0) {
                const mergedParts = ['#EXTM3U'];
                for (const subUrl of nestedUrls.slice(0, 4)) {
                  try {
                    const sub = await fetchPlaylistViaBridge(subUrl, { signal, fetchImpl, _nestedDepth: 1 });
                    if (sub?.content) mergedParts.push(sub.content.replace(/^#EXTM3U[^\r\n]*/i, '').trim());
                  } catch {}
                }
                if (mergedParts.length > 1) {
                  return { content: mergedParts.join('\n'), finalUrl: resolvedUrl };
                }
              }
            }
          }
          return { content: unwrapped, finalUrl: resolvedUrl };
        }

        const redirected = extractRedirectUrl(unwrapped, resolvedUrl);
        if (redirected && redirected !== targetUrl && !communityFeed) {
          hopRedirectedTo = redirected;
          break;
        }

        sawHtmlBlock = sawHtmlBlock || /<html|<!doctype|cloudflare|just a moment|access denied|forbidden|403/i.test(rawText);
        lastError = new Error('Respons bukan playlist M3U/M3U8.');
      } catch (error) {
        lastError = error;
      } finally {
        timed.cleanup();
      }
    }

    if (hopRedirectedTo) {
      targetUrl = hopRedirectedTo;
      const redirectedSlug = findMirroredPlaylistSlug(targetUrl);
      if (redirectedSlug) {
        const mirrored = await tryFetchMirroredPlaylist(redirectedSlug, { signal, doFetch });
        if (mirrored) return mirrored;
      }
      continue;
    }
    break;
  }

  if (signal?.aborted) throw Object.assign(new Error('Permintaan dibatalkan.'), { name: 'AbortError' });

  if (communityFeed) {
    throw new Error('Playlist acara komunitas tidak bisa diambil.');
  }
  if (sawHtmlBlock || lastError?.status === 403 || lastError?.status === 401) {
    throw Object.assign(
      new Error('Server playlist membatasi CORS (butuh header khusus). Unggah file playlist atau pakai Relay HTTPS di Pengaturan.'),
      { code: 'PLAYLIST_PROTECTED', downloadableUrl: targetUrl },
    );
  }
  throw lastError || new Error('Sumber playlist tidak aktif atau dibatasi.');
}

export async function probeStreamViaBridge(url, { signal, fetchImpl = globalThis.fetch, allowGateways, upstreamHeaders = null } = {}) {
  if (unplayableHlsUrl(url)) return 'offline';
  const passiveBrowserProbe = allowGateways === undefined
    ? (fetchImpl === globalThis.fetch && isHttpsPage() && !hasBackgroundProbeRelay())
    : !allowGateways;

  if (passiveBrowserProbe && !/^https:\/\//i.test(String(url || ''))) {
    return 'unknown';
  }

  // An explicit scan can also use the Pages playback relay; background
  // probes stay direct-only on Pages to avoid repeated Vercel invocations.
  const edgeRelay = !passiveBrowserProbe && !getCustomRelayUrl() ? getPlaybackEdgeRelayUrl(url) : '';
  if (edgeRelay) {
    const timed = createTimedSignal(signal, 8500);
    try {
      const doFetch = bindFetch(fetchImpl);
      const probeReqUrl = appendCustomRelayHeaders(`${edgeRelay}?url=${encodeURIComponent(url)}&probe=1`, upstreamHeaders, { rewrite: true });
      const res = await doFetch(probeReqUrl, {
        method: 'GET',
        mode: 'cors',
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: timed.signal,
      });
      if (res.ok) {
        const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
        if (ct.includes('application/json')) {
          const payload = await res.json();
          if (payload?.status === 'online' || payload?.status === 'offline') {
            return payload.status;
          }
        } else if (!/text\/html/.test(ct)) {
          // Worker versi lama mengabaikan `probe=1` dan mengirim manifest mentah.
          // Nilai di klien supaya pemeriksaan tidak diulang dengan permintaan kedua.
          const probeText = (await maybeDecryptClientManifest(await res.text())).replace(/^\uFEFF/, '').trimStart();
          if (probeText.startsWith('#EXTM3U')) {
            if (unplayableHlsManifest(probeText, url)) return 'offline';
            if (/#EXTINF|#EXT-X-TARGETDURATION|#EXT-X-MEDIA-SEQUENCE/i.test(probeText)) return 'online';
          }
        }
      }
    } catch {
      // Fall through to standard bridge probe on mock/test or transient relay error
    } finally {
      timed.cleanup();
    }
  }

  try {
    const { response, upstreamUrl } = await fetchResourceViaBridge(url, {
      signal,
      timeoutMs: 6500,
      fetchImpl,
      upstreamHeaders,
      allowGateways: !passiveBrowserProbe,
    });
    if (BANNED_REDIRECT_URL_RE.test(upstreamUrl || url)) return 'offline';
    const looksHlsUrl = /\.m3u8(?:\?|$)/i.test(upstreamUrl || url) || /\.m3u8(?:\?|$)/i.test(url);
    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
    let sample = '';
    let firstByte = -1;
    let byteCount = 0;

    if (looksHlsUrl || /mpegurl/.test(contentType)) {
      const rawText = await response.text();
      const maybeDecrypted = await maybeDecryptClientManifest(rawText);
      const trimmed = maybeDecrypted.replace(/^﻿/, '').trimStart();
      if (!trimmed.startsWith('#EXTM3U') || unplayableHlsManifest(trimmed, upstreamUrl || url)) return 'offline';
      if (/#EXTINF|#EXT-X-TARGETDURATION|#EXT-X-MEDIA-SEQUENCE/i.test(trimmed)) return 'online';
      const variantUrl = extractFirstVariantFromManifest(trimmed, upstreamUrl || url);
      if (!variantUrl || BANNED_REDIRECT_URL_RE.test(variantUrl) || unplayableHlsUrl(variantUrl)) return 'offline';
      const child = await fetchResourceViaBridge(variantUrl, {
        signal,
        timeoutMs: 5500,
        fetchImpl,
        upstreamHeaders,
        expectManifest: true,
        allowGateways: !passiveBrowserProbe,
      });
      if (BANNED_REDIRECT_URL_RE.test(child.upstreamUrl || variantUrl)) return 'offline';
      const childText = await maybeDecryptClientManifest(child.preloadedText ?? await child.response.text());
      if (!childText.trimStart().startsWith('#EXTM3U') || unplayableHlsManifest(childText, child.upstreamUrl || variantUrl)) return 'offline';
      return /#EXTINF|#EXT-X-TARGETDURATION|#EXT-X-STREAM-INF/i.test(childText) ? 'online' : 'offline';
    }

    if (response.body?.getReader) {
      const reader = response.body.getReader();
      try {
        const { value } = await reader.read();
        if (value && value.byteLength > 0) {
          byteCount = value.byteLength;
          firstByte = value[0];
          sample = new TextDecoder().decode(value.subarray(0, 4096)).replace(/^﻿/, '').trimStart();
        }
      } finally {
        reader.cancel().catch(() => {});
      }
    } else {
      const buf = await response.arrayBuffer();
      byteCount = buf.byteLength;
      const bytes = new Uint8Array(buf, 0, Math.min(4096, buf.byteLength));
      if (bytes.length > 0) firstByte = bytes[0];
      sample = new TextDecoder().decode(bytes).replace(/^﻿/, '').trimStart();
    }

    if (sample.startsWith('#EXTM3U')) {
      return !unplayableHlsManifest(sample, upstreamUrl || url) && /#EXTINF|#EXT-X-STREAM-INF|#EXT-X-TARGETDURATION/i.test(sample) ? 'online' : 'offline';
    }
    if (/dash\+xml/.test(contentType) || /^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(sample)) {
      return 'online';
    }
    const isErrorText = /^\s*[<[{]/.test(sample) || /text\/(html|plain)|application\/json/.test(contentType);
    const isBinaryMedia = /^(video\/|audio\/|application\/(octet-stream|mp4))/.test(contentType) || firstByte === 0x47;
    return byteCount > 0 && !isErrorText && isBinaryMedia ? 'online' : 'offline';
  } catch (error) {
    // Relay yang gagal (kuota 429, 5xx gateway, CORS Worker) tidak membuktikan
    // kanal mati; jangan tandai Offline hanya karena infrastruktur bantuan down.
    if (isRelaySideFailure(error)) return 'unknown';
    // A direct-only Pages check cannot prove that a source is offline: it may
    // work through the playback relay with the provider's required headers.
    if (passiveBrowserProbe && (!error?.status || usesPagesFallbackRelay())) return 'unknown';
    return 'offline';
  }
}

function freshLoadStats() {
  return {
    aborted: false,
    loaded: 0,
    retry: 0,
    total: 0,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: 0, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
  };
}

function resetLoadStats(stats) {
  stats.aborted = false;
  stats.loaded = 0;
  stats.total = 0;
  stats.chunkCount = 0;
  stats.bwEstimate = 0;
  stats.loading.start = performance.now();
  stats.loading.first = 0;
  stats.loading.end = 0;
  stats.parsing.start = 0;
  stats.parsing.end = 0;
  stats.buffering.start = 0;
  stats.buffering.first = 0;
  stats.buffering.end = 0;
}

export function createStaticBridgeHlsLoader(fetchImpl = globalThis.fetch, { onDirectCorsBlocked = null, onDashDetected = null, upstreamHeaders = null } = {}) {
  return class StaticBridgeHlsLoader {
    constructor() {
      this.stats = freshLoadStats();
      this.context = null;
      this.callbacks = null;
      this.controller = null;
    }

    destroy() {
      this.abort();
      this.callbacks = null;
      this.context = null;
    }

    abort() {
      if (this.stats) this.stats.aborted = true;
      if (this.controller) {
        this.controller.abort();
        this.controller = null;
      }
    }

    load(context, config, callbacks) {
      this.context = context;
      this.callbacks = callbacks;
      resetLoadStats(this.stats);
      this.controller = new AbortController();
      const stats = this.stats;

      const headers = {};
      if (Number.isFinite(context.rangeEnd) && context.rangeEnd > 0) {
        headers.range = `bytes=${context.rangeStart || 0}-${context.rangeEnd - 1}`;
      }
      const timeoutMs = config?.loadPolicy?.maxLoadTimeMs || config?.timeout || 10000;
      const isTextPlaylist = context.responseType === 'text' || ['manifest', 'level', 'audioTrack', 'subtitleTrack'].includes(context.type);

      fetchResourceViaBridge(context.url, {
        signal: this.controller.signal,
        timeoutMs,
        fetchImpl,
        headers,
        upstreamHeaders,
        binary: !isTextPlaylist,
        expectManifest: isTextPlaylist,
        onDirectCorsBlocked: context.type === 'manifest' ? onDirectCorsBlocked : null,
      }).then(async ({ response, preloadedText, upstreamUrl }) => {
        if (stats.aborted) return null;
        stats.loading.first = Math.max(performance.now(), stats.loading.start + 1);
        const data = isTextPlaylist ? (preloadedText ?? await response.text()) : await response.arrayBuffer();
        if (stats.aborted) return null;
        const issue = isTextPlaylist && typeof data === 'string' ? unplayableHlsManifest(data, upstreamUrl) : null;
        if (issue) throw Object.assign(new Error(issue.message), { status: 422, code: issue.code });
        if (
          context.type === 'manifest'
          && typeof data === 'string'
          && /^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(data.trimStart())
          && typeof onDashDetected === 'function'
        ) {
          if (onDashDetected(upstreamUrl)) return null;
        }
        const size = typeof data === 'string' ? data.length : data.byteLength;
        stats.loading.end = Math.max(performance.now(), stats.loading.first + 1);
        stats.loaded = size;
        stats.total = size;
        stats.chunkCount = 1;
        stats.bwEstimate = (size * 8000) / Math.max(1, stats.loading.end - stats.loading.start);
        return { data, response, upstreamUrl };
      }).then(result => {
        if (!result || stats.aborted) return;
        callbacks.onProgress?.(stats, context, result.data, result.response);
        callbacks.onSuccess({ url: result.upstreamUrl, data: result.data, code: result.response.status || 200 }, stats, context, result.response);
      }, error => {
        // This handler must also catch errors thrown while validating/decrypting
        // the response above, not just failures of the initial fetch.
        if (stats.aborted || error?.switchedToNative) return;
        if (error?.name === 'AbortError') {
          callbacks.onTimeout?.(stats, context, null);
          return;
        }
        callbacks.onError?.({ code: error?.status || 0, text: error?.message || 'Network error' }, context, null, stats);
      });
    }
  };
}
