// Tivora Cloudflare Worker relay.
//
// Mirrors the behaviour of `api/relay.js` (the Vercel edge relay) so the app can
// route HTTPS playback through Cloudflare Workers instead of burning Vercel
// edge invocations. Self-contained on purpose: it can be pasted straight into
// the Cloudflare dashboard editor without a bundler.
//
// Usage:  https://<worker>/?url=<encoded upstream url>
// Optional: h=<base64url headers>, ua=, referer=, origin=, rewrite=0, probe=1

// CDN tertentu mengirim segmen .ts dengan Content-Type salah (mis. DensTV:
// `text/vnd.trolltech.linguist`). Normalkan dari ekstensi agar pemutar tidak menolak.
function mediaContentType(rawUrl = '', contentType = '') {
  const type = String(contentType || '').toLowerCase();
  const url = String(rawUrl || '');
  if (/\.ts(?:$|[?#])/i.test(url) && !type.startsWith('video/')) return 'video/mp2t';
  if (/\.(?:m4s|mp4)(?:$|[?#])/i.test(url) && !/^(?:video|audio)\//.test(type)) return 'video/mp4';
  if (/\.aac(?:$|[?#])/i.test(url) && !type.startsWith('audio/')) return 'audio/aac';
  return contentType || '';
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Final-Url',
};

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const OXYGEN_UA = 'Oxygen TV/5.9 (Linux;Android 10) ExoPlayerLib/2.12.2';
const OXYGEN_AES_KEY_BYTES = new TextEncoder().encode('oxygenmultimedia');
const OXYGEN_ENCRYPTED_RE = /^([A-Za-z0-9+/=\r\n_-]{24,}):([A-Za-z0-9+/=\r\n_-]{16,32})$/;
const MAX_REDIRECTS = 5;
const UPSTREAM_TIMEOUT_MS = 14000;
const BANNED_REDIRECT_URL_RE = /\/(?:lancartech-status\/banned|status\/banned|blocked|expired)\//i;
// Cloudflare only proxies a fixed port list. Asking for anything else fails with
// Cloudflare's own "Error code: 1003" page, so answer with a clear relay error
// (403, not 422) and let the app fall back to the Vercel relay.
const CLOUDFLARE_PROXIED_PORTS = new Set([
  '', '80', '8080', '8880', '2052', '2082', '2086', '2095',
  '443', '2053', '2083', '2087', '2096', '8443',
]);
const DRM_PLAYLIST = /#EXT-X-(?:SESSION-)?KEY:[^\r\n]*METHOD=SAMPLE-AES(?:-CTR|-CENC)?\b/i;
const OXYGEN_HOST = /(?:^|\.)oxygen\.id\.?$/i;
const LEGACY_OXYGEN_HOST = /^cdn5-reg2\.mm\.oxygen\.id\.?$/i;
const RIGHTS_BUMPER_PATH = /(?:^|\/)bumper_hak_siar(?:\/|$)/i;
const LEGACY_OXYGEN_SEGMENT = /^20\d{12}\.ts$/i;

// Browsers on these origins may use the relay. Empty Origin (native players,
// IPTV apps, dev tooling) is allowed; a foreign website embedding the relay URL
// is rejected so the free Workers quota is not spent serving other people's sites.
const DEFAULT_ALLOWED_ORIGINS = [
  /^https?:\/\/(?:[a-z0-9-]+\.)*putra1996\.github\.io$/i,
  /^https?:\/\/free-tv[a-z0-9-]*\.vercel\.app$/i,
  /^https?:\/\/localhost(?::\d+)?$/i,
  /^https?:\/\/127\.0\.0\.1(?::\d+)?$/i,
];

let cachedOxygenKey = null;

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

function decodeBase64Bytes(raw = '') {
  const clean = String(raw || '').replace(/[\r\n\s]+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!clean) return null;
  try {
    const bin = atob(clean.padEnd(Math.ceil(clean.length / 4) * 4, '='));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function decodeHeadersParam(rawH) {
  if (!rawH) return {};
  try {
    const clean = String(rawH).replace(/-/g, '+').replace(/_/g, '/');
    const parsed = JSON.parse(atob(clean.padEnd(Math.ceil(clean.length / 4) * 4, '=')));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function decryptOxygenManifestIfNeeded(rawText = '') {
  const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed || trimmed.startsWith('#EXTM3U')) return trimmed;
  const match = OXYGEN_ENCRYPTED_RE.exec(trimmed);
  if (!match) return rawText;
  try {
    const cipherBytes = decodeBase64Bytes(match[1]);
    const ivBytes = decodeBase64Bytes(match[2]);
    if (!cipherBytes || !ivBytes || ivBytes.byteLength !== 16) return rawText;
    if (!cachedOxygenKey) {
      cachedOxygenKey = crypto.subtle.importKey('raw', OXYGEN_AES_KEY_BYTES, { name: 'AES-CBC' }, false, [
        'decrypt',
      ]);
    }
    const key = await cachedOxygenKey;
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivBytes }, key, cipherBytes);
    const decoded = new TextDecoder().decode(decrypted).replace(/^\uFEFF/, '').trim();
    return decoded.startsWith('#EXTM3U') ? decoded : rawText;
  } catch {
    return rawText;
  }
}

function isPrivateOrBlockedHost(hostname = '') {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::'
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
    if (host.startsWith('::ffff:')) return isPrivateOrBlockedHost(host.slice(7));
  }
  return false;
}

function playabilityIssue(rawUrl, baseUrl, depth = 0) {
  let url;
  try {
    url = new URL(rawUrl, baseUrl);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  if (OXYGEN_HOST.test(url.hostname)) {
    let pathname = url.pathname;
    try {
      pathname = decodeURIComponent(pathname);
    } catch {}
    if (RIGHTS_BUMPER_PATH.test(pathname)) {
      return { code: 'oxygen-rights-blackout', message: 'Siaran sedang dibatasi hak siar oleh penyedia. Coba server lain.' };
    }
    if (LEGACY_OXYGEN_HOST.test(url.hostname) || LEGACY_OXYGEN_SEGMENT.test(pathname.split('/').pop())) {
      return {
        code: 'oxygen-legacy-encoder',
        message: 'Format siaran server Oxygen ini tidak kompatibel dengan browser. Coba server lain.',
      };
    }
  }
  if (depth < 2) {
    const nested = url.searchParams.get('url') || url.searchParams.get('target');
    if (nested && /^https?:\/\//i.test(nested)) return playabilityIssue(nested, undefined, depth + 1);
  }
  return null;
}

function manifestIssue(text, baseUrl) {
  const baseIssue = playabilityIssue(baseUrl);
  if (baseIssue) return baseIssue;
  const manifest = String(text || '');
  if (DRM_PLAYLIST.test(manifest)) {
    return { code: 'hls-drm', message: 'Siaran ini dikunci DRM Widevine/FairPlay (SAMPLE-AES) oleh penyedia.' };
  }
  for (const line of manifest.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith('#')) {
      const entryIssue = playabilityIssue(trimmed, baseUrl);
      if (entryIssue) return entryIssue;
      continue;
    }
    for (const match of trimmed.matchAll(/\bURI\s*=\s*"([^"]+)"/gi)) {
      const entryIssue = playabilityIssue(match[1], baseUrl);
      if (entryIssue) return entryIssue;
    }
  }
  return null;
}

function inferAutoHeaders(targetUrl) {
  const host = targetUrl.hostname.toLowerCase();
  if (host.endsWith('.mm.oxygen.id') || host.endsWith('.oxygen.id')) return { ua: OXYGEN_UA };
  if (host === 'dens.tv' || host.endsWith('.dens.tv')) {
    return { referer: 'https://www.dens.tv/', origin: 'https://www.dens.tv', ua: 'DENSGO' };
  }
  if (host.endsWith('.rctiplus.id')) {
    return { referer: 'https://www.rctiplus.com/', origin: 'https://www.rctiplus.com' };
  }
  if (host.endsWith('.mncnow.id') || host.endsWith('.visionplus.id')) {
    return { referer: 'https://www.visionplus.id/', origin: 'https://www.visionplus.id' };
  }
  if (host === 'vidsemar.pages.dev' || host.endsWith('.vidiocdn.com') || host.includes('vidio-com')) {
    return { referer: 'https://m.vidio.com/', origin: 'https://m.vidio.com' };
  }
  if (host.endsWith('.cubmu.com') || host.endsWith('.transvision.co.id')) {
    return { referer: 'https://www.cubmu.com/', origin: 'https://www.cubmu.com' };
  }
  if (host.endsWith('.cnnindonesia.com')) {
    return { referer: 'https://www.cnnindonesia.com/', origin: 'https://www.cnnindonesia.com' };
  }
  if (host.endsWith('.cnbcindonesia.com')) {
    return { referer: 'https://www.cnbcindonesia.com/', origin: 'https://www.cnbcindonesia.com' };
  }
  if (host.endsWith('.detik.com')) return { referer: 'https://20.detik.com/', origin: 'https://20.detik.com' };
  return {};
}

function ensureDashBaseUrl(xmlText = '', finalUrl = '') {
  const trimmed = String(xmlText || '');
  if (!trimmed || !finalUrl || !/<MPD[\s>]/i.test(trimmed)) return trimmed;
  try {
    const baseHref = new URL('.', finalUrl).href
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const withoutTopBase = trimmed.replace(/(<MPD\b[^>]*>)\s*<BaseURL>[\s\S]*?<\/BaseURL>/i, '$1');
    return withoutTopBase.replace(/(<MPD\b[^>]*>)/i, `$1<BaseURL>${baseHref}</BaseURL>`);
  } catch {
    return trimmed;
  }
}

function buildSelfRelayUrl(relayOrigin, targetHref, queryCarry, rewrite) {
  const out = new URL('/', relayOrigin);
  out.searchParams.set('url', targetHref);
  if (queryCarry.referer) out.searchParams.set('referer', queryCarry.referer);
  if (queryCarry.origin) out.searchParams.set('origin', queryCarry.origin);
  if (queryCarry.ua) out.searchParams.set('ua', queryCarry.ua);
  if (!rewrite) out.searchParams.set('rewrite', '0');
  return out.href;
}

function rewriteHlsPlaylist(text, finalUrl, relayOrigin, queryCarry, rewrite) {
  const wrapUri = rawRef => {
    const ref = String(rawRef || '').trim();
    if (!ref || /^(?:data|skd):/i.test(ref)) return ref;
    try {
      const resolved = new URL(ref, finalUrl);
      if (!['http:', 'https:'].includes(resolved.protocol)) return ref;
      return buildSelfRelayUrl(relayOrigin, resolved.href, queryCarry, rewrite);
    } catch {
      return ref;
    }
  };

  return text
    .split(/\r?\n/)
    .map(line => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) return line.replace(/URI="([^"]+)"/gi, (_m, uri) => `URI="${wrapUri(uri)}"`);
      return wrapUri(trimmed);
    })
    .join('\n');
}

function isAllowedOrigin(request, env) {
  const origin = request.headers.get('origin') || '';
  if (!origin || origin === 'null') return true;
  const extra = String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
  const patterns = [...DEFAULT_ALLOWED_ORIGINS, ...extra.map(item => new RegExp(`^${item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'))];
  return patterns.some(pattern => pattern.test(origin));
}

function fetchWithTimeout(url, init, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return jsonError('Method not allowed', 405);
    }
    if (!isAllowedOrigin(request, env)) {
      return jsonError('Origin tidak diizinkan memakai relay ini.', 403);
    }

    const reqUrl = new URL(request.url);

    if (reqUrl.searchParams.get('ping') === '1') {
      return new Response(JSON.stringify({ ok: true, relay: 'tivora-workers' }), {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=60' },
      });
    }

    const rawTarget = (reqUrl.searchParams.get('url') || reqUrl.searchParams.get('target') || '').trim();
    if (!rawTarget) return jsonError('Parameter url diperlukan.', 400);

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
    if (!CLOUDFLARE_PROXIED_PORTS.has(currentUrl.port || '')) {
      return jsonError(
        `Cloudflare tidak mem-proxy port ${currentUrl.port}. Gunakan relay Vercel untuk sumber ini.`,
        403,
      );
    }

    const decodedH = decodeHeadersParam(reqUrl.searchParams.get('h') || '');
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

    try {
      let upstreamRes = null;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const urlIssue = playabilityIssue(currentUrl.href);
        if (urlIssue) return jsonError(urlIssue.message, 422);
        upstreamRes = await fetchWithTimeout(
          currentUrl.href,
          { method: request.method === 'HEAD' ? 'HEAD' : 'GET', headers: upstreamHeaders, redirect: 'manual' },
          UPSTREAM_TIMEOUT_MS,
        );
        if ([301, 302, 303, 307, 308].includes(upstreamRes.status)) {
          const location = upstreamRes.headers.get('location');
          if (!location || hop === MAX_REDIRECTS) break;
          const nextUrl = new URL(location, currentUrl.href);
          if (
            !['http:', 'https:'].includes(nextUrl.protocol) ||
            nextUrl.username ||
            nextUrl.password ||
            isPrivateOrBlockedHost(nextUrl.hostname) ||
            nextUrl.hostname === reqUrl.hostname
          ) {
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

      if (!upstreamRes) return jsonError('Gagal menghubungi sumber siaran.', 502);

      const contentType = upstreamRes.headers.get('content-type') || 'application/octet-stream';
      const isHls = /mpegurl/i.test(contentType) || /\.m3u8(?:\?|$)/i.test(currentUrl.pathname + currentUrl.search);
      const isDash = /dash\+xml/i.test(contentType) || /\.mpd(?:\?|$)/i.test(currentUrl.pathname + currentUrl.search);
      const outHeaders = new Headers(CORS_HEADERS);
      outHeaders.set('X-Final-Url', currentUrl.href);

      // Mode probe: balas JSON {status} seperti relay Vercel supaya aplikasi
      // tidak perlu melakukan permintaan kedua untuk memastikan kanal hidup.
      if (probeMode) {
        const probeHeaders = new Headers(CORS_HEADERS);
        probeHeaders.set('Content-Type', 'application/json; charset=utf-8');
        probeHeaders.set('Cache-Control', 'no-store, max-age=0');
        const finishProbe = (verdict, extra = {}) => new Response(JSON.stringify({
          ok: verdict === 'online',
          status: verdict,
          url: currentUrl.href,
          httpStatus: extra.httpStatus || upstreamRes.status,
          contentType,
          ...extra,
        }), { status: 200, headers: probeHeaders });
        if (!upstreamRes.ok) return finishProbe('offline', { reason: `Status sumber ${upstreamRes.status}` });
        if (isHls) {
          const probeText = (await decryptOxygenManifestIfNeeded(await upstreamRes.text())).replace(/^\uFEFF/, '').trimStart();
          if (!probeText.startsWith('#EXTM3U')) return finishProbe('offline', { reason: 'Respons bukan playlist HLS.' });
          const issue = manifestIssue(probeText, currentUrl.href);
          if (issue) return finishProbe('offline', { code: issue.code, reason: issue.message });
          if (/#EXTINF|#EXT-X-TARGETDURATION|#EXT-X-MEDIA-SEQUENCE/i.test(probeText)) return finishProbe('online');
          const variantLine = probeText
            .split(/\r?\n/)
            .map(line => line.trim())
            .find(line => line && !line.startsWith('#'));
          const variantUrl = variantLine ? new URL(variantLine, currentUrl.href).href : '';
          if (!variantUrl) return finishProbe('offline', { reason: 'Master playlist tanpa varian.' });
          try {
            const child = await fetchWithTimeout(variantUrl, { method: 'GET', headers: upstreamHeaders, redirect: 'follow' }, UPSTREAM_TIMEOUT_MS);
            const childText = (await decryptOxygenManifestIfNeeded(await child.text())).replace(/^\uFEFF/, '').trimStart();
            const childOk = child.ok
              && childText.startsWith('#EXTM3U')
              && /#EXTINF|#EXT-X-TARGETDURATION|#EXT-X-MEDIA-SEQUENCE/i.test(childText)
              && !manifestIssue(childText, variantUrl);
            return finishProbe(childOk ? 'online' : 'offline', { variant: variantUrl, httpStatus: child.status });
          } catch {
            return finishProbe('offline', { variant: variantUrl, reason: 'Varian tidak dapat dijangkau.' });
          }
        }
        if (isDash) {
          const dashText = (await upstreamRes.text()).replace(/^\uFEFF/, '').trimStart();
          return finishProbe(/^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(dashText) ? 'online' : 'offline');
        }
        return finishProbe(/text\/html|application\/json/i.test(contentType) ? 'offline' : 'online', { kind: 'media' });
      }

      if (request.method === 'GET' && upstreamRes.ok && isHls) {
        const bodyText = await upstreamRes.text();
        const maybeDecrypted = await decryptOxygenManifestIfNeeded(bodyText);
        const trimmed = maybeDecrypted.replace(/^\uFEFF/, '').trimStart();
        if (trimmed.startsWith('#EXTM3U')) {
          const issue = manifestIssue(trimmed, currentUrl.href);
          if (issue) return jsonError(issue.message, 422);
          const payload = rewriteMode
            ? rewriteHlsPlaylist(trimmed, currentUrl.href, reqUrl.origin, queryCarry, rewriteMode)
            : trimmed;
          outHeaders.set('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
          outHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
          return new Response(payload, { status: upstreamRes.status, headers: outHeaders });
        }
        outHeaders.set('Content-Type', contentType);
        outHeaders.set('Cache-Control', 'no-store, no-cache, max-age=0');
        return new Response(bodyText, { status: upstreamRes.status, headers: outHeaders });
      }

      if (request.method === 'GET' && upstreamRes.ok && isDash) {
        const dashText = await upstreamRes.text();
        const trimmedDash = dashText.replace(/^\uFEFF/, '').trimStart();
        if (/^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(trimmedDash)) {
          outHeaders.set('Content-Type', 'application/dash+xml; charset=utf-8');
          outHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
          return new Response(ensureDashBaseUrl(trimmedDash, currentUrl.href), {
            status: upstreamRes.status,
            headers: outHeaders,
          });
        }
        outHeaders.set('Content-Type', contentType);
        outHeaders.set('Cache-Control', 'no-store, no-cache, max-age=0');
        return new Response(dashText, { status: upstreamRes.status, headers: outHeaders });
      }

      outHeaders.set('Content-Type', mediaContentType(currentUrl?.href, contentType));
      for (const passHeader of ['content-length', 'content-range', 'accept-ranges']) {
        const value = upstreamRes.headers.get(passHeader);
        if (value) outHeaders.set(passHeader, value);
      }
      const isMediaSegment =
        upstreamRes.ok &&
        (/\.(?:ts|m4s|mp4|cmf[va]|aac|mp3|vtt)(?:\?|$)/i.test(currentUrl.pathname + currentUrl.search) ||
          /^(?:video|audio)\//i.test(contentType));
      outHeaders.set('Cache-Control', isMediaSegment ? 'public, max-age=30' : 'no-store, no-cache, max-age=0');

      return new Response(request.method === 'HEAD' ? null : upstreamRes.body, {
        status: upstreamRes.status,
        headers: outHeaders,
      });
    } catch (error) {
      const isTimeout = error?.name === 'AbortError';
      return jsonError(
        isTimeout ? 'Waktu tunggu sumber siaran habis.' : `Sumber siaran tidak dapat dihubungi (${error?.message || 'network'}).`,
        isTimeout ? 504 : 502,
      );
    }
  },
};
