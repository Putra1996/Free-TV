import { normalizeMediaContentType } from '../lib/media-content-type.mjs';
import { unplayableHlsManifest, unplayableHlsUrl } from '../lib/hls-validation.mjs';

export const config = {
  runtime: 'edge',
  regions: ['sin1'],
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Final-Url, X-Relay-Region',
};

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const OXYGEN_UA = 'Oxygen TV/5.9 (Linux;Android 10) ExoPlayerLib/2.12.2';
const OXYGEN_AES_KEY_BYTES = new TextEncoder().encode('oxygenmultimedia');
const OXYGEN_ENCRYPTED_RE = /^([A-Za-z0-9+/=\r\n_-]{24,}):([A-Za-z0-9+/=\r\n_-]{16,32})$/;
const MAX_REDIRECTS = 5;
const UPSTREAM_TIMEOUT_MS = 14000;

// Relay utama deployment ini adalah Worker Cloudflare. Agar kuota fungsi Vercel
// hemat, permintaan yang bisa dilayani Worker cukup dialihkan (307) ke Worker;
// pengeproxian lokal hanya dipakai bila port target tidak didukung Cloudflare
// atau ketika klien memaksa lewat cadangan (?proxy=1).
const CLOUDFLARE_RELAY_URL = String(
  (typeof process !== 'undefined' && process.env?.TIVORA_CLOUDFLARE_RELAY)
  || (typeof process !== 'undefined' && process.env?.VITE_TIVORA_CLOUDFLARE_RELAY)
  || 'https://lively-meadow-c248.puraputra04.workers.dev',
).trim();
const CLOUDFLARE_PROXY_PORT_RE = /^(?:80|8080|8880|2052|2082|2086|2095|443|2053|2083|2087|2096|8443)?$/;
const OWNER_VERCEL_HOST_RE = /^free-tv[a-z0-9-]*\.vercel\.app$/;

function cloudflareRedirectResponse(reqUrl, currentUrl) {
  if (!CLOUDFLARE_RELAY_URL) return null;
  // ?proxy=1 = klien memilih cadangan Vercel karena Worker sedang gagal.
  if (reqUrl.searchParams.get('proxy') === '1') return null;
  if (!CLOUDFLARE_PROXY_PORT_RE.test(currentUrl.port || '')) return null;
  // Hanya untuk deployment pemilik yang memang punya Worker sebagai relay utama.
  const envConfigured = Boolean(typeof process !== 'undefined' && (process.env?.TIVORA_CLOUDFLARE_RELAY || process.env?.VITE_TIVORA_CLOUDFLARE_RELAY));
  if (!envConfigured && !OWNER_VERCEL_HOST_RE.test(reqUrl.hostname)) return null;
  const worker = new URL(CLOUDFLARE_RELAY_URL);
  if (worker.hostname === reqUrl.hostname) return null;
  worker.search = reqUrl.search;
  return new Response(null, {
    status: 307,
    headers: {
      ...CORS_HEADERS,
      Location: worker.href,
      'Cache-Control': 'no-store',
      'X-Relay': 'cloudflare',
    },
  });
}
let cachedOxygenCryptoKey = null;

function decodeBase64Bytes(raw = '') {
  const clean = String(raw || '').replace(/[\r\n\s]+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!clean) return null;
  const padded = clean.padEnd(Math.ceil(clean.length / 4) * 4, '=');
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getOxygenCryptoKey() {
  if (!cachedOxygenCryptoKey) {
    cachedOxygenCryptoKey = crypto.subtle.importKey(
      'raw',
      OXYGEN_AES_KEY_BYTES,
      { name: 'AES-CBC' },
      false,
      ['decrypt'],
    );
  }
  return cachedOxygenCryptoKey;
}

export async function decryptOxygenManifestIfNeeded(rawText = '') {
  const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed || trimmed.startsWith('#EXTM3U')) return trimmed;
  const match = OXYGEN_ENCRYPTED_RE.exec(trimmed);
  if (!match) return rawText;
  try {
    const cipherBytes = decodeBase64Bytes(match[1]);
    const ivBytes = decodeBase64Bytes(match[2]);
    if (!cipherBytes || !ivBytes || ivBytes.byteLength !== 16) return rawText;
    const key = await getOxygenCryptoKey();
    const decryptedBuf = await crypto.subtle.decrypt(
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

export function ensureDashBaseUrl(xmlText = '', finalUrl = '') {
  const trimmed = String(xmlText || '');
  if (!trimmed || !finalUrl || !/<MPD[\s>]/i.test(trimmed)) return trimmed;
  try {
    const baseHref = new URL('.', finalUrl).href;
    const escapedBase = baseHref
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const withoutTopBase = trimmed.replace(/(<MPD\b[^>]*>)\s*<BaseURL>[\s\S]*?<\/BaseURL>/i, '$1');
    return withoutTopBase.replace(/(<MPD\b[^>]*>)/i, `$1<BaseURL>${escapedBase}</BaseURL>`);
  } catch {
    return trimmed;
  }
}

function isPrivateOrBlockedHost(hostname = '') {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || host === '0.0.0.0'
    || host === '::1'
    || host === '::'
  ) {
    return true;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [, a, b, c, d] = v4.map(Number);
    if (a > 255 || b > 255 || c > 255 || d > 255) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (host.includes(':')) {
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return true;
    if (host.startsWith('::ffff:')) {
      return isPrivateOrBlockedHost(host.slice(7));
    }
  }
  return false;
}

function decodeHeadersParam(rawH) {
  if (!rawH) return {};
  try {
    const clean = String(rawH).replace(/-/g, '+').replace(/_/g, '/');
    const padded = clean.padEnd(Math.ceil(clean.length / 4) * 4, '=');
    const json = atob(padded);
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function inferAutoHeaders(targetUrl) {
  const host = targetUrl.hostname.toLowerCase();
  if (host.endsWith('.mm.oxygen.id') || host.endsWith('.oxygen.id')) {
    return {
      ua: OXYGEN_UA,
    };
  }
  if (host.endsWith('.dens.tv') || host === 'dens.tv') {
    return {
      referer: 'https://www.dens.tv/',
      origin: 'https://www.dens.tv',
      ua: 'DENSGO',
    };
  }
  if (host.endsWith('.rctiplus.id')) {
    return {
      referer: 'https://www.rctiplus.com/',
      origin: 'https://www.rctiplus.com',
    };
  }
  if (host.endsWith('.mncnow.id') || host.endsWith('.visionplus.id')) {
    return {
      referer: 'https://www.visionplus.id/',
      origin: 'https://www.visionplus.id',
    };
  }
  if (host === 'vidsemar.pages.dev' || host.endsWith('.vidiocdn.com') || host.includes('vidio-com')) {
    return {
      referer: 'https://m.vidio.com/',
      origin: 'https://m.vidio.com',
    };
  }
  if (host.endsWith('.cubmu.com') || host.endsWith('.transvision.co.id')) {
    return {
      referer: 'https://www.cubmu.com/',
      origin: 'https://www.cubmu.com',
    };
  }
  if (host.endsWith('.cnnindonesia.com')) {
    return {
      referer: 'https://www.cnnindonesia.com/',
      origin: 'https://www.cnnindonesia.com',
    };
  }
  if (host.endsWith('.cnbcindonesia.com')) {
    return {
      referer: 'https://www.cnbcindonesia.com/',
      origin: 'https://www.cnbcindonesia.com',
    };
  }
  if (host.endsWith('.detik.com')) {
    return {
      referer: 'https://20.detik.com/',
      origin: 'https://20.detik.com',
    };
  }
  return {};
}

function buildSelfRelayUrl(relayOrigin, targetHref, rawHeadersParam, queryCarry = {}) {
  const out = new URL('/api/relay', relayOrigin);
  out.searchParams.set('url', targetHref);
  if (rawHeadersParam) out.searchParams.set('h', rawHeadersParam);
  else {
    if (queryCarry.referer) out.searchParams.set('referer', queryCarry.referer);
    if (queryCarry.origin) out.searchParams.set('origin', queryCarry.origin);
    if (queryCarry.ua) out.searchParams.set('ua', queryCarry.ua);
  }
  return out.href;
}

function rewriteHlsPlaylist(text, finalUrl, relayOrigin, rawHeadersParam, queryCarry) {
  const base = finalUrl;
  const wrapUri = rawRef => {
    const ref = String(rawRef || '').trim();
    if (!ref || /^(?:data|skd):/i.test(ref)) return ref;
    try {
      const resolved = new URL(ref, base);
      if (!['http:', 'https:'].includes(resolved.protocol)) return ref;
      return buildSelfRelayUrl(relayOrigin, resolved.href, rawHeadersParam, queryCarry);
    } catch {
      return ref;
    }
  };

  return text
    .split(/\r?\n/)
    .map(line => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/gi, (_m, uriVal) => `URI="${wrapUri(uriVal)}"`);
      }
      return wrapUri(trimmed);
    })
    .join('\n');
}

function jsonError(message, status = 400) {
  return new Response(JSON.stringify({ ok: false, error: message }), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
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

const BANNED_REDIRECT_URL_RE = /\/(?:lancartech-status\/banned|status\/banned|blocked|expired)\//i;

function isPlayableHlsMediaPlaylist(manifestText, baseUrl) {
  if (!manifestText || unplayableHlsManifest(manifestText, baseUrl)) return false;
  return /#EXTINF|#EXT-X-TARGETDURATION|#EXT-X-MEDIA-SEQUENCE/i.test(manifestText);
}

function offlineProbe(finalUrl, upstreamStatus = null, issue = null) {
  return new Response(JSON.stringify({
    ok: false, status: 'offline', upstreamStatus, finalUrl,
    ...(issue ? { reason: issue.code } : {}),
  }), {
    status: 200,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function fetchProbeVariant(rawUrl, parentHeaders, relayHost, queryCarry, signal) {
  let url = new URL(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || isPrivateOrBlockedHost(url.hostname) || url.hostname === relayHost
      || BANNED_REDIRECT_URL_RE.test(url.pathname) || unplayableHlsUrl(url.href)) return null;
    const auto = inferAutoHeaders(url);
    const headers = new Headers(parentHeaders);
    if (!queryCarry.ua && auto.ua) headers.set('User-Agent', auto.ua);
    if (!queryCarry.referer && auto.referer) headers.set('Referer', auto.referer);
    if (!queryCarry.origin && auto.origin) headers.set('Origin', auto.origin);
    const response = await fetch(url.href, { method: 'GET', headers, redirect: 'manual', signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) return { response, url: url.href };
    const location = response.headers.get('location');
    await response.body?.cancel().catch(() => {});
    if (!location || hop === MAX_REDIRECTS) return null;
    url = new URL(location, url);
  }
  return null;
}

export default async function handler(request) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return jsonError('Method not allowed', 405);
  }

  const reqUrl = new URL(request.url);
  if (reqUrl.searchParams.get('ping') === '1') {
    return new Response(JSON.stringify({ ok: true, relay: 'tivora-edge' }), {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=60',
      },
    });
  }

  const rawTarget = (reqUrl.searchParams.get('url') || reqUrl.searchParams.get('target') || '').trim();
  if (!rawTarget) {
    return jsonError('Parameter url diperlukan.', 400);
  }

  let currentUrl;
  try {
    currentUrl = new URL(rawTarget);
  } catch {
    return jsonError('Format URL target tidak valid.', 400);
  }
  if (!['http:', 'https:'].includes(currentUrl.protocol) || currentUrl.username || currentUrl.password) {
    return jsonError('Protokol URL target tidak diizinkan.', 400);
  }
  if (isPrivateOrBlockedHost(currentUrl.hostname) || currentUrl.hostname === reqUrl.hostname) {
    return jsonError('Host target tidak diizinkan.', 403);
  }

  const cloudflareRedirect = cloudflareRedirectResponse(reqUrl, currentUrl);
  if (cloudflareRedirect) return cloudflareRedirect;

  const rawH = reqUrl.searchParams.get('h') || '';
  const decodedH = decodeHeadersParam(rawH);
  const queryCarry = {
    referer: reqUrl.searchParams.get('referer') || decodedH.referer || decodedH.Referer || '',
    origin: reqUrl.searchParams.get('origin') || decodedH.origin || decodedH.Origin || '',
    ua: reqUrl.searchParams.get('ua') || decodedH['user-agent'] || decodedH['User-Agent'] || '',
  };
  const rewriteMode = reqUrl.searchParams.get('rewrite') !== '0';
  const probeMode = reqUrl.searchParams.get('probe') === '1';
  const autoHeaders = inferAutoHeaders(currentUrl);

  const upstreamHeaders = new Headers();
  upstreamHeaders.set('User-Agent', queryCarry.ua || autoHeaders.ua || DEFAULT_UA);
  upstreamHeaders.set('Accept', request.headers.get('accept') || '*/*');
  if (queryCarry.referer || autoHeaders.referer) {
    upstreamHeaders.set('Referer', queryCarry.referer || autoHeaders.referer);
  }
  if (queryCarry.origin || autoHeaders.origin) {
    upstreamHeaders.set('Origin', queryCarry.origin || autoHeaders.origin);
  }
  const rangeHeader = request.headers.get('range');
  if (rangeHeader) upstreamHeaders.set('Range', rangeHeader);

  const abortController = new AbortController();
  const timeoutId = setTimeout(() => abortController.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    let upstreamRes = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const urlIssue = unplayableHlsUrl(currentUrl.href);
      if (urlIssue) return probeMode ? offlineProbe(currentUrl.href, null, urlIssue) : jsonError(urlIssue.message, 422);
      upstreamRes = await fetch(currentUrl.href, {
        method: probeMode ? 'GET' : request.method,
        headers: upstreamHeaders,
        redirect: 'manual',
        signal: abortController.signal,
      });
      if ([301, 302, 303, 307, 308].includes(upstreamRes.status)) {
        const location = upstreamRes.headers.get('location');
        if (!location || hop === MAX_REDIRECTS) break;
        const nextUrl = new URL(location, currentUrl.href);
        if (!['http:', 'https:'].includes(nextUrl.protocol) || nextUrl.username || nextUrl.password || isPrivateOrBlockedHost(nextUrl.hostname) || nextUrl.hostname === reqUrl.hostname) {
          return jsonError('Redirect ke host terlarang ditolak.', 403);
        }
        await upstreamRes.body?.cancel().catch(() => {});
        currentUrl = nextUrl;
        const hopAuto = inferAutoHeaders(currentUrl);
        if (!queryCarry.ua && hopAuto.ua) upstreamHeaders.set('User-Agent', hopAuto.ua);
        if (!queryCarry.referer && hopAuto.referer) upstreamHeaders.set('Referer', hopAuto.referer);
        if (!queryCarry.origin && hopAuto.origin) upstreamHeaders.set('Origin', hopAuto.origin);
        continue;
      }
      break;
    }

    if (!upstreamRes) {
      return jsonError('Gagal menghubungi sumber siaran.', 502);
    }

    const contentType = upstreamRes.headers.get('content-type') || 'application/octet-stream';
    const isHlsUrlOrType = /mpegurl/i.test(contentType) || /\.m3u8(?:\?|$)/i.test(currentUrl.pathname + currentUrl.search);
    const isDashUrlOrType = /dash\+xml/i.test(contentType) || /\.mpd(?:\?|$)/i.test(currentUrl.pathname + currentUrl.search);
    const outHeaders = new Headers(CORS_HEADERS);
    outHeaders.set('X-Final-Url', currentUrl.href);

    if (probeMode) {
      if (!upstreamRes.ok || BANNED_REDIRECT_URL_RE.test(currentUrl.pathname)) {
        return offlineProbe(currentUrl.href, upstreamRes.status);
      }
      const probeText = isHlsUrlOrType || isDashUrlOrType
        ? await decryptOxygenManifestIfNeeded(await upstreamRes.text())
        : '';
      const trimmedProbe = probeText.replace(/^\uFEFF/, '').trimStart();
      let isOnline = false;
      if (trimmedProbe.startsWith('#EXTM3U')) {
        const issue = unplayableHlsManifest(trimmedProbe, currentUrl.href);
        if (issue) {
          return offlineProbe(currentUrl.href, upstreamRes.status, issue);
        }
        if (isPlayableHlsMediaPlaylist(trimmedProbe, currentUrl.href)) {
          isOnline = true;
        } else {
          const variantUrl = extractFirstVariantFromManifest(trimmedProbe, currentUrl.href);
          if (variantUrl) {
            try {
              const child = await fetchProbeVariant(variantUrl, upstreamHeaders, reqUrl.hostname, queryCarry, abortController.signal);
              if (child?.response.ok) {
                const childDecrypted = await decryptOxygenManifestIfNeeded(await child.response.text());
                const childTrimmed = childDecrypted.replace(/^\uFEFF/, '').trimStart();
                isOnline = childTrimmed.startsWith('#EXTM3U') && isPlayableHlsMediaPlaylist(childTrimmed, child.url);
              }
            } catch {
              isOnline = false;
            }
          }
        }
      } else if (/^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(trimmedProbe)) {
        isOnline = true;
      } else {
        isOnline = !isHlsUrlOrType && !isDashUrlOrType && !/text\/html/i.test(contentType);
      }
      return new Response(JSON.stringify({
        ok: isOnline,
        status: isOnline ? 'online' : 'offline',
        upstreamStatus: upstreamRes.status,
        finalUrl: currentUrl.href,
      }), {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }

    if (request.method === 'GET' && upstreamRes.ok && isHlsUrlOrType) {
      const bodyText = await upstreamRes.text();
      const maybeDecrypted = await decryptOxygenManifestIfNeeded(bodyText);
      const trimmed = maybeDecrypted.replace(/^\uFEFF/, '').trimStart();
      if (trimmed.startsWith('#EXTM3U')) {
        const issue = unplayableHlsManifest(trimmed, currentUrl.href);
        if (issue) return jsonError(issue.message, 422);
        const payload = rewriteMode
          ? rewriteHlsPlaylist(trimmed, currentUrl.href, reqUrl.origin, rawH, queryCarry)
          : trimmed;
        outHeaders.set('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        outHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        outHeaders.set('CDN-Cache-Control', 'no-store');
        outHeaders.set('Vercel-CDN-Cache-Control', 'no-store');
        return new Response(payload, { status: upstreamRes.status, headers: outHeaders });
      }
      outHeaders.set('Content-Type', contentType);
      outHeaders.set('Cache-Control', 'no-store, no-cache, max-age=0');
      return new Response(bodyText, { status: upstreamRes.status, headers: outHeaders });
    }

    if (request.method === 'GET' && upstreamRes.ok && isDashUrlOrType) {
      const dashText = await upstreamRes.text();
      const trimmedDash = dashText.replace(/^\uFEFF/, '').trimStart();
      if (/^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(trimmedDash)) {
        const normalizedDash = ensureDashBaseUrl(trimmedDash, currentUrl.href);
        outHeaders.set('Content-Type', 'application/dash+xml; charset=utf-8');
        outHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        outHeaders.set('CDN-Cache-Control', 'no-store');
        outHeaders.set('Vercel-CDN-Cache-Control', 'no-store');
        return new Response(normalizedDash, { status: upstreamRes.status, headers: outHeaders });
      }
      outHeaders.set('Content-Type', contentType);
      outHeaders.set('Cache-Control', 'no-store, no-cache, max-age=0');
      return new Response(dashText, { status: upstreamRes.status, headers: outHeaders });
    }

    outHeaders.set('Content-Type', normalizeMediaContentType(currentUrl?.href, contentType));
    for (const passHeader of ['content-length', 'content-range', 'accept-ranges']) {
      const val = upstreamRes.headers.get(passHeader);
      if (val) outHeaders.set(passHeader, val);
    }
    const isMediaSegment = upstreamRes.ok && (
      /\.(?:ts|m4s|mp4|cmf[va]|aac|mp3|vtt)(?:\?|$)/i.test(currentUrl.pathname + currentUrl.search)
      || /^(?:video|audio)\//i.test(contentType)
    );
    outHeaders.set('Cache-Control', isMediaSegment ? 'public, max-age=30' : 'no-store, no-cache, max-age=0');

    return new Response(request.method === 'HEAD' ? null : upstreamRes.body, {
      status: upstreamRes.status,
      headers: outHeaders,
    });
  } catch (error) {
    const isTimeout = error?.name === 'AbortError';
    return jsonError(isTimeout ? 'Waktu tunggu sumber siaran habis.' : 'Sumber siaran tidak dapat dihubungi.', isTimeout ? 504 : 502);
  } finally {
    clearTimeout(timeoutId);
  }
}
