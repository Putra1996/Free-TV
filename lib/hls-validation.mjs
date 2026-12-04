import { isKnownMisleadingStreamUrl } from './known-misleading-streams.mjs';

// Shared by the edge relay, the server and the browser bridge. These checks are
// deliberately limited to known, unusable HLS responses; a successful HTTP
// response alone does not mean it contains a usable live broadcast.
const DRM_PLAYLIST = /#EXT-X-(?:SESSION-)?KEY:[^\r\n]*METHOD=SAMPLE-AES(?:-CTR|-CENC)?\b/i;
const OXYGEN_HOST = /(?:^|\.)oxygen\.id\.?$/i;
const LEGACY_OXYGEN_HOST = /^cdn5-reg2\.mm\.oxygen\.id\.?$/i;
const RIGHTS_BUMPER_PATH = /(?:^|\/)bumper_hak_siar(?:\/|$)/i;
const LEGACY_OXYGEN_SEGMENT = /^20\d{12}\.ts$/i;

const ISSUES = {
  drm: { code: 'hls-drm', message: 'Siaran ini dikunci DRM Widevine/FairPlay (SAMPLE-AES) oleh penyedia.' },
  blackout: { code: 'oxygen-rights-blackout', message: 'Siaran sedang dibatasi hak siar oleh penyedia. Coba server lain.' },
  legacy: { code: 'oxygen-legacy-encoder', message: 'Format siaran server Oxygen ini tidak kompatibel dengan browser. Coba server lain.' },
  identity: { code: 'catalog-identity-conflict', message: 'Sumber siaran dikarantina karena identitas kanal tidak sesuai. Coba server lain.' },
};

export function unplayableHlsUrl(rawUrl, baseUrl, depth = 0) {
  let url;
  try { url = new URL(rawUrl, baseUrl); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  if (isKnownMisleadingStreamUrl(url.href)) return ISSUES.identity;
  if (OXYGEN_HOST.test(url.hostname)) {
    let pathname = url.pathname;
    try { pathname = decodeURIComponent(pathname); } catch {}
    if (RIGHTS_BUMPER_PATH.test(pathname)) return ISSUES.blackout;
    // This CDN and its 14-digit timestamped TS encoder were observed to serve
    // HTTP 200 while failing browser playback. Other providers are unaffected.
    if (LEGACY_OXYGEN_HOST.test(url.hostname) || LEGACY_OXYGEN_SEGMENT.test(pathname.split('/').pop())) return ISSUES.legacy;
  }
  // Some custom relays rewrite playlist entries into ?url=<upstream> links.
  // Inspect, but never fetch, at most two nested targets.
  if (depth < 2) {
    const nested = url.searchParams.get('url') || url.searchParams.get('target') || url.searchParams.get('quest');
    if (nested && /^https?:\/\//i.test(nested)) return unplayableHlsUrl(nested, undefined, depth + 1);
  }
  return null;
}

export function unplayableHlsManifest(text, baseUrl) {
  const issue = unplayableHlsUrl(baseUrl);
  if (issue) return issue;
  const manifest = String(text || '');
  if (DRM_PLAYLIST.test(manifest)) return ISSUES.drm;
  for (const line of manifest.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith('#')) {
      const entryIssue = unplayableHlsUrl(trimmed, baseUrl);
      if (entryIssue) return entryIssue;
      continue;
    }
    // URI attributes cover keys, maps, low-latency parts and alternate media.
    for (const match of trimmed.matchAll(/\bURI\s*=\s*"([^"]+)"/gi)) {
      const entryIssue = unplayableHlsUrl(match[1], baseUrl);
      if (entryIssue) return entryIssue;
    }
  }
  return null;
}
