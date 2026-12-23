// Oxygen (SCTV, Indosiar, dll) menyajikan kanal yang sama dari beberapa edge:
// cdn1-reg2 / cdn1-reg3 / cdn1-reg4. Waktu tanggapnya tidak seragam — manifest
// yang sama terukur 2,15 detik dari reg3 dan 3,5 detik dari reg4 — jadi manifest
// diambil dari edge tercepat dan seluruh segmen mengikuti edge itu.
//
// Balapan ini tidak pernah lebih lambat daripada memakai URL asli: URL asli ikut
// berlomba, sehingga pemenangnya paling lambat sama dengan permintaan biasa.
// cdn2-reg2 sengaja tidak dipakai karena host itu menjawab 403 untuk sebagian
// besar permintaan.
import { getPlaybackEdgeRelayUrl } from './https-relay.js';

const MIRRORS = ['cdn1-reg2', 'cdn1-reg3', 'cdn1-reg4'];
const BLOCKED_HOSTS = new Set(['cdn2-reg2.mm.oxygen.id']);
const OXYGEN_HOST_RE = /^(cdn\d+-reg\d+)\.mm\.oxygen\.id$/i;
const RACE_TIMEOUT_MS = 2500;
const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 32;

const winners = new Map();

function oxygenParts(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.port && parsed.port !== '443') return null;
  const match = OXYGEN_HOST_RE.exec(parsed.hostname);
  if (!match) return null;
  if (BLOCKED_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  return { parsed, region: match[1].toLowerCase() };
}

// URL asli didahulukan, lalu edge lain dengan path dan query yang sama.
export function oxygenMirrorUrls(rawUrl = '') {
  const parts = oxygenParts(rawUrl);
  if (!parts) return [];
  const { parsed, region } = parts;
  const urls = [parsed.href];
  for (const mirror of MIRRORS) {
    if (mirror === region) continue;
    const candidate = new URL(parsed.href);
    candidate.hostname = `${mirror}.mm.oxygen.id`;
    const href = candidate.href;
    if (!urls.includes(href)) urls.push(href);
  }
  return urls;
}

export function isOxygenMirrorCandidate(rawUrl = '') {
  return oxygenMirrorUrls(rawUrl).length > 1;
}

function cacheKeyFor(rawUrl) {
  const parts = oxygenParts(rawUrl);
  return parts ? `${parts.parsed.pathname}${parts.parsed.search}` : '';
}

function pruneCache() {
  if (winners.size <= MAX_CACHE_ENTRIES) return;
  for (const key of [...winners.keys()].slice(0, winners.size - MAX_CACHE_ENTRIES)) winners.delete(key);
}

export function resetOxygenMirrorCacheForTests() {
  winners.clear();
}

// Mengembalikan URL edge tercepat, atau '' bila balapan gagal/kedaluwarsa
// (pemanggil tetap memakai URL asli).
export async function fastestOxygenUrl(rawUrl, {
  fetchImpl = null,
  timeout = RACE_TIMEOUT_MS,
  signal = null,
  now = Date.now,
  relayUrl = null,
} = {}) {
  const candidates = oxygenMirrorUrls(rawUrl);
  if (candidates.length < 2) return '';
  const key = cacheKeyFor(rawUrl);
  const cached = winners.get(key);
  if (cached && now() - cached.at < CACHE_TTL_MS && candidates.includes(cached.url)) return cached.url;

  // Browser lama (Chromium/Safari lawas di Smart TV) belum punya Promise.any;
  // tanpa itu balapan dilewati dan URL asli tetap dipakai.
  if (typeof Promise.any !== 'function') return '';
  const doFetch = fetchImpl || globalThis.fetch;
  // Oxygen hanya bisa dijangkau lewat relay (Worker Cloudflare).
  const relay = relayUrl || getPlaybackEdgeRelayUrl(rawUrl);
  if (!doFetch || !relay) return '';

  const controller = new AbortController();
  const abortOuter = () => controller.abort();
  if (signal) {
    if (signal.aborted) return '';
    signal.addEventListener?.('abort', abortOuter, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), Math.max(400, Number(timeout) || RACE_TIMEOUT_MS));
  const attempts = candidates.map(url => doFetch(`${relay}${relay.includes('?') ? '&' : '?'}url=${encodeURIComponent(url)}`, {
    signal: controller.signal,
    cache: 'no-store',
    credentials: 'omit',
    headers: { accept: '*/*' },
  }).then(async response => {
    if (!response?.ok) throw new Error(`status ${response?.status}`);
    const text = await response.text();
    if (!text.startsWith('#EXTM3U')) throw new Error('bukan playlist');
    return url;
  }));
  try {
    const winner = await Promise.any(attempts);
    controller.abort();
    winners.set(key, { url: winner, at: now() });
    pruneCache();
    return winner;
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', abortOuter);
  }
}
