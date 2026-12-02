export const config = {
  runtime: 'edge',
  regions: ['cgk1', 'sin1'],
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Final-Url, X-Relay-Region',
};

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MAX_REDIRECTS = 5;
const UPSTREAM_TIMEOUT_MS = 14000;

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
  if (host.endsWith('.dens.tv') || host === 'dens.tv') {
    return {
      referer: 'https://www.dens.tv/',
      origin: 'https://www.dens.tv',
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
  return `${out.pathname}${out.search}`;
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

  const rawH = reqUrl.searchParams.get('h') || '';
  const decodedH = decodeHeadersParam(rawH);
  const queryCarry = {
    referer: reqUrl.searchParams.get('referer') || decodedH.referer || decodedH.Referer || '',
    origin: reqUrl.searchParams.get('origin') || decodedH.origin || decodedH.Origin || '',
    ua: reqUrl.searchParams.get('ua') || decodedH['user-agent'] || decodedH['User-Agent'] || '',
  };
  const rewriteMode = reqUrl.searchParams.get('rewrite') !== '0';
  const autoHeaders = inferAutoHeaders(currentUrl);

  const upstreamHeaders = new Headers();
  upstreamHeaders.set('User-Agent', queryCarry.ua || DEFAULT_UA);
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
      upstreamRes = await fetch(currentUrl.href, {
        method: request.method,
        headers: upstreamHeaders,
        redirect: 'manual',
        signal: abortController.signal,
      });
      if ([301, 302, 303, 307, 308].includes(upstreamRes.status)) {
        const location = upstreamRes.headers.get('location');
        if (!location || hop === MAX_REDIRECTS) break;
        const nextUrl = new URL(location, currentUrl.href);
        if (!['http:', 'https:'].includes(nextUrl.protocol) || isPrivateOrBlockedHost(nextUrl.hostname) || nextUrl.hostname === reqUrl.hostname) {
          return jsonError('Redirect ke host terlarang ditolak.', 403);
        }
        currentUrl = nextUrl;
        continue;
      }
      break;
    }

    if (!upstreamRes) {
      return jsonError('Gagal menghubungi sumber siaran.', 502);
    }

    const contentType = upstreamRes.headers.get('content-type') || 'application/octet-stream';
    const isHlsManifest = rewriteMode
      && request.method === 'GET'
      && upstreamRes.ok
      && (/mpegurl/i.test(contentType) || /\.m3u8(?:\?|$)/i.test(currentUrl.pathname + currentUrl.search));

    const outHeaders = new Headers(CORS_HEADERS);
    outHeaders.set('X-Final-Url', currentUrl.href);

    if (isHlsManifest) {
      const bodyText = await upstreamRes.text();
      const trimmed = bodyText.replace(/^\uFEFF/, '').trimStart();
      if (trimmed.startsWith('#EXTM3U')) {
        const rewritten = rewriteHlsPlaylist(trimmed, currentUrl.href, reqUrl.origin, rawH, queryCarry);
        outHeaders.set('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        outHeaders.set('Cache-Control', 'no-store, max-age=0');
        return new Response(rewritten, { status: upstreamRes.status, headers: outHeaders });
      }
      outHeaders.set('Content-Type', contentType);
      outHeaders.set('Cache-Control', 'no-store');
      return new Response(bodyText, { status: upstreamRes.status, headers: outHeaders });
    }

    outHeaders.set('Content-Type', contentType);
    for (const passHeader of ['content-length', 'content-range', 'accept-ranges']) {
      const val = upstreamRes.headers.get(passHeader);
      if (val) outHeaders.set(passHeader, val);
    }
    const isManifestLike = /dash\+xml|\.mpd(?:\?|$)/i.test(`${contentType} ${currentUrl.pathname}`);
    outHeaders.set('Cache-Control', isManifestLike ? 'no-store, max-age=0' : 'public, max-age=15');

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
