import { extractRedirectUrl } from '../../lib/playlist.mjs';

const RELAY_STORAGE_KEY = 'tivora.relay-url.v1';

const BUILTIN_GATEWAYS = [
  {
    id: 'codetabs',
    textOnly: false,
    buildUrl: target => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(target)}`,
  },
  {
    id: 'corsproxy',
    textOnly: false,
    buildUrl: target => `https://corsproxy.io/?url=${encodeURIComponent(target)}`,
  },
  {
    id: 'allorigins',
    textOnly: true,
    buildUrl: target => `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`,
  },
];

let preferredManifestGatewayId = 'codetabs';
let preferredSegmentGatewayId = 'codetabs';
const segmentBlockedGateways = new Set();
const corsBlockedOrigins = new Set();

export function resetRelayStateForTests() {
  preferredManifestGatewayId = 'codetabs';
  preferredSegmentGatewayId = 'codetabs';
  segmentBlockedGateways.clear();
  corsBlockedOrigins.clear();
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

export function setCustomRelayUrl(value) {
  const cleaned = String(value || '').trim();
  try {
    if (cleaned) globalThis.localStorage?.setItem(RELAY_STORAGE_KEY, cleaned);
    else globalThis.localStorage?.removeItem(RELAY_STORAGE_KEY);
  } catch {}
  segmentBlockedGateways.clear();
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

export function orderedGateways({ binary = false } = {}) {
  const custom = getCustomRelayUrl();
  const customEntry = custom && /^https?:\/\//i.test(custom)
    ? [{
        id: 'custom',
        textOnly: false,
        buildUrl: target => custom.includes('{url}')
          ? custom.replace('{url}', encodeURIComponent(target))
          : `${custom}${custom.includes('?') ? (custom.endsWith('=') || custom.endsWith('?') || custom.endsWith('&') ? '' : '&url=') : '?url='}${encodeURIComponent(target)}`,
      }]
    : [];
  const preferredId = binary ? preferredSegmentGatewayId : preferredManifestGatewayId;
  const available = BUILTIN_GATEWAYS.filter(gw => {
    if (binary && gw.textOnly) return false;
    if (binary && segmentBlockedGateways.has(gw.id)) return false;
    return true;
  });
  const sorted = [...available].sort((a, b) => (a.id === preferredId ? -1 : b.id === preferredId ? 1 : 0));
  return [...customEntry, ...sorted];
}

export function wrapUrlForHttpsPlayback(rawUrl, { binary = false } = {}) {
  if (!rawUrl) return rawUrl;
  let parsed;
  try { parsed = new URL(rawUrl); } catch { return rawUrl; }
  if (!isHttpsPage() || parsed.protocol === 'https:') return parsed.href;
  const gateways = orderedGateways({ binary });
  return gateways[0] ? gateways[0].buildUrl(parsed.href) : (opportunisticHttpsUrl(parsed.href) || parsed.href);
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
  binary = false,
  expectManifest = false,
  onDirectCorsBlocked = null,
} = {}) {
  const doFetch = bindFetch(fetchImpl);
  const parsed = new URL(rawUrl);
  const httpsPage = isHttpsPage();
  const candidates = [];

  if (!httpsPage || parsed.protocol === 'https:') {
    if (!corsBlockedOrigins.has(parsed.origin) || typeof onDirectCorsBlocked === 'function') {
      candidates.push({ id: 'direct', requestUrl: parsed.href, upstreamUrl: parsed.href, timeout: Math.min(timeoutMs, 4200) });
    }
  } else {
    const upgraded = opportunisticHttpsUrl(parsed.href);
    if (upgraded && !corsBlockedOrigins.has(new URL(upgraded).origin)) {
      candidates.push({ id: 'https-upgrade', requestUrl: upgraded, upstreamUrl: upgraded, timeout: 3200 });
    }
  }

  for (const gateway of orderedGateways({ binary })) {
    candidates.push({
      id: gateway.id,
      requestUrl: gateway.buildUrl(parsed.href),
      upstreamUrl: parsed.href,
      timeout: Math.min(timeoutMs, 6500),
    });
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
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: Object.keys(reqHeaders).length ? reqHeaders : undefined,
        signal: timed.signal,
      });

      if (!response.ok) {
        if (binary && candidate.id !== 'direct' && candidate.id !== 'https-upgrade' && [401, 402, 403, 429].includes(response.status)) {
          segmentBlockedGateways.add(candidate.id);
        }
        lastError = Object.assign(new Error(`Status sumber ${response.status}`), { status: response.status });
        continue;
      }

      const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
      const hintedFinal = response.headers?.get?.('x-final-url') || response.headers?.get?.('x-request-url');
      const resolvedUpstreamUrl = hintedFinal && /^https?:\/\//i.test(hintedFinal)
        ? hintedFinal
        : (candidate.id === 'direct' || candidate.id === 'https-upgrade') && response.url && /^https?:\/\//i.test(response.url)
          ? response.url
          : candidate.upstreamUrl;

      if (expectManifest) {
        const text = await response.text();
        const trimmed = text.replace(/^﻿/, '').trimStart();
        if (!trimmed.startsWith('#EXTM3U') && !/^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(trimmed)) {
          lastError = new Error('Respons bukan manifest siaran yang valid.');
          continue;
        }
        if (directFailedNetworkOrCors && candidate.id !== 'direct') {
          if (corsBlockedOrigins.size >= 200) corsBlockedOrigins.clear();
          corsBlockedOrigins.add(parsed.origin);
        }
        if (candidate.id !== 'direct' && candidate.id !== 'https-upgrade') {
          preferredManifestGatewayId = candidate.id;
        }
        return { response, preloadedText: text, upstreamUrl: resolvedUpstreamUrl, via: candidate.id };
      }

      if (binary && candidate.id !== 'direct' && candidate.id !== 'https-upgrade') {
        if (/text\/html|application\/json/.test(contentType)) {
          segmentBlockedGateways.add(candidate.id);
          lastError = new Error('Relay mengembalikan halaman non-media.');
          continue;
        }
        preferredSegmentGatewayId = candidate.id;
      }

      if (directFailedNetworkOrCors && candidate.id !== 'direct') {
        if (corsBlockedOrigins.size >= 200) corsBlockedOrigins.clear();
        corsBlockedOrigins.add(parsed.origin);
      }

      return { response, upstreamUrl: resolvedUpstreamUrl, via: candidate.id };
    } catch (error) {
      lastError = error;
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

export async function fetchPlaylistViaBridge(initialUrl, { signal, fetchImpl = globalThis.fetch } = {}) {
  let targetUrl = initialUrl;
  let lastError = null;
  for (let hop = 0; hop < 3; hop++) {
    try {
      const { response, upstreamUrl } = await fetchResourceViaBridge(targetUrl, { signal, timeoutMs: 12000, fetchImpl });
      const text = await response.text();
      const redirected = extractRedirectUrl(text, upstreamUrl);
      if (redirected && redirected !== targetUrl) {
        targetUrl = redirected;
        continue;
      }
      return { content: text, finalUrl: upstreamUrl };
    } catch (error) {
      lastError = error;
      break;
    }
  }
  if (signal?.aborted) throw Object.assign(new Error('Permintaan dibatalkan.'), { name: 'AbortError' });
  throw lastError || new Error('Sumber playlist sedang tidak aktif atau membatasi akses.');
}

export async function probeStreamViaBridge(url, { signal, fetchImpl = globalThis.fetch } = {}) {
  try {
    const looksHlsUrl = /\.m3u8(?:\?|$)/i.test(url);
    const { response, upstreamUrl } = await fetchResourceViaBridge(url, { signal, timeoutMs: 5500, fetchImpl });
    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
    let sample = '';
    let firstByte = -1;
    let byteCount = 0;

    if (looksHlsUrl || /mpegurl/.test(contentType)) {
      const text = await response.text();
      const trimmed = text.replace(/^﻿/, '').trimStart();
      if (!trimmed.startsWith('#EXTM3U')) return 'offline';
      if (/#EXTINF|#EXT-X-TARGETDURATION|#EXT-X-MEDIA-SEQUENCE/i.test(trimmed)) return 'online';
      const variantUrl = extractFirstVariantFromManifest(trimmed, upstreamUrl || url);
      if (!variantUrl) return 'offline';
      const child = await fetchResourceViaBridge(variantUrl, { signal, timeoutMs: 4500, fetchImpl, expectManifest: true });
      const childText = child.preloadedText ?? await child.response.text();
      return /#EXTINF|#EXT-X-TARGETDURATION|#EXT-X-STREAM-INF/i.test(childText) ? 'online' : 'offline';
    }

    if (response.body?.getReader) {
      const reader = response.body.getReader();
      try {
        const { value } = await reader.read();
        if (value && value.byteLength > 0) {
          byteCount = value.byteLength;
          firstByte = value[0];
          sample = new TextDecoder().decode(value.subarray(0, 300)).replace(/^﻿/, '').trimStart();
        }
      } finally {
        reader.cancel().catch(() => {});
      }
    } else {
      const buf = await response.arrayBuffer();
      byteCount = buf.byteLength;
      const bytes = new Uint8Array(buf, 0, Math.min(300, buf.byteLength));
      if (bytes.length > 0) firstByte = bytes[0];
      sample = new TextDecoder().decode(bytes).replace(/^﻿/, '').trimStart();
    }

    if (sample.startsWith('#EXTM3U')) {
      return /#EXTINF|#EXT-X-STREAM-INF|#EXT-X-TARGETDURATION/i.test(sample) ? 'online' : 'offline';
    }
    if (/dash\+xml/.test(contentType) || /^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(sample)) {
      return 'online';
    }
    const isErrorText = /^\s*[<[{]/.test(sample) || /text\/(html|plain)|application\/json/.test(contentType);
    const isBinaryMedia = /^(video\/|audio\/|application\/(octet-stream|mp4))/.test(contentType) || firstByte === 0x47;
    return byteCount > 0 && !isErrorText && isBinaryMedia ? 'online' : 'offline';
  } catch {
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

export function createStaticBridgeHlsLoader(fetchImpl = globalThis.fetch, { onDirectCorsBlocked = null } = {}) {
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
        binary: !isTextPlaylist,
        expectManifest: isTextPlaylist,
        onDirectCorsBlocked: context.type === 'manifest' ? onDirectCorsBlocked : null,
      }).then(
        async ({ response, preloadedText, upstreamUrl }) => {
          if (stats.aborted) return null;
          stats.loading.first = Math.max(performance.now(), stats.loading.start + 1);
          const data = isTextPlaylist ? (preloadedText ?? await response.text()) : await response.arrayBuffer();
          if (stats.aborted) return null;
          const size = typeof data === 'string' ? data.length : data.byteLength;
          stats.loading.end = Math.max(performance.now(), stats.loading.first + 1);
          stats.loaded = size;
          stats.total = size;
          stats.chunkCount = 1;
          stats.bwEstimate = (size * 8000) / Math.max(1, stats.loading.end - stats.loading.start);
          return { data, response, upstreamUrl };
        },
        error => {
          if (stats.aborted || error?.switchedToNative) return null;
          if (error?.name === 'AbortError') {
            callbacks.onTimeout?.(stats, context, null);
            return null;
          }
          callbacks.onError?.({ code: error?.status || 0, text: error?.message || 'Network error' }, context, null, stats);
          return null;
        },
      ).then(result => {
        if (!result || stats.aborted) return;
        callbacks.onProgress?.(stats, context, result.data, result.response);
        callbacks.onSuccess({ url: result.upstreamUrl, data: result.data, code: result.response.status || 200 }, stats, context, result.response);
      });
    }
  };
}
