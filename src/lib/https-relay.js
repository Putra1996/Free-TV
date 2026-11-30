import { extractRedirectUrl } from '../../lib/playlist.mjs';

const RELAY_STORAGE_KEY = 'tivora.relay-url.v1';

const BUILTIN_GATEWAYS = [
  {
    id: 'corsproxy',
    buildUrl: target => `https://corsproxy.io/?url=${encodeURIComponent(target)}`,
  },
  {
    id: 'codetabs',
    buildUrl: target => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(target)}`,
  },
  {
    id: 'allorigins',
    buildUrl: target => `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`,
  },
];

let preferredGatewayId = 'corsproxy';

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

export function orderedGateways() {
  const custom = getCustomRelayUrl();
  const customEntry = custom && /^https?:\/\//i.test(custom)
    ? [{
        id: 'custom',
        buildUrl: target => custom.includes('{url}')
          ? custom.replace('{url}', encodeURIComponent(target))
          : `${custom}${custom.includes('?') ? (custom.endsWith('=') || custom.endsWith('?') || custom.endsWith('&') ? '' : '&url=') : '?url='}${encodeURIComponent(target)}`,
      }]
    : [];
  const sorted = [...BUILTIN_GATEWAYS].sort((a, b) => (a.id === preferredGatewayId ? -1 : b.id === preferredGatewayId ? 1 : 0));
  return [...customEntry, ...sorted];
}

export function wrapUrlForHttpsPlayback(rawUrl) {
  if (!rawUrl) return rawUrl;
  let parsed;
  try { parsed = new URL(rawUrl); } catch { return rawUrl; }
  if (!isHttpsPage() || parsed.protocol === 'https:') return parsed.href;
  const gateways = orderedGateways();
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

export async function fetchResourceViaBridge(rawUrl, { signal, timeoutMs = 10000, fetchImpl = globalThis.fetch, headers = {} } = {}) {
  const parsed = new URL(rawUrl);
  const httpsPage = isHttpsPage();
  const candidates = [];

  if (!httpsPage || parsed.protocol === 'https:') {
    candidates.push({ id: 'direct', requestUrl: parsed.href, upstreamUrl: parsed.href, timeout: Math.min(timeoutMs, 7000) });
  } else {
    const upgraded = opportunisticHttpsUrl(parsed.href);
    if (upgraded) {
      candidates.push({ id: 'https-upgrade', requestUrl: upgraded, upstreamUrl: upgraded, timeout: 3500 });
    }
  }

  for (const gateway of orderedGateways()) {
    candidates.push({
      id: gateway.id,
      requestUrl: gateway.buildUrl(parsed.href),
      upstreamUrl: parsed.href,
      timeout: timeoutMs,
    });
  }

  let lastError = null;
  for (const candidate of candidates) {
    if (signal?.aborted) throw Object.assign(new Error('Permintaan dibatalkan.'), { name: 'AbortError' });
    const timed = createTimedSignal(signal, candidate.timeout);
    try {
      const reqHeaders = {};
      if (headers.range) reqHeaders.Range = headers.range;
      const response = await fetchImpl(candidate.requestUrl, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        headers: Object.keys(reqHeaders).length ? reqHeaders : undefined,
        signal: timed.signal,
      });
      if (response.ok) {
        if (candidate.id !== 'direct' && candidate.id !== 'https-upgrade') {
          preferredGatewayId = candidate.id;
        }
        const hintedFinal = response.headers?.get?.('x-final-url') || response.headers?.get?.('x-request-url');
        const resolvedUpstreamUrl = hintedFinal && /^https?:\/\//i.test(hintedFinal)
          ? hintedFinal
          : candidate.id === 'direct' && response.url && /^https?:\/\//i.test(response.url)
            ? response.url
            : candidate.upstreamUrl;
        return { response, upstreamUrl: resolvedUpstreamUrl, via: candidate.id };
      }
      lastError = Object.assign(new Error(`Status sumber ${response.status}`), { status: response.status });
    } catch (error) {
      lastError = error;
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
      const { response, upstreamUrl } = await fetchResourceViaBridge(targetUrl, { signal, timeoutMs: 14000, fetchImpl });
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
    const { response } = await fetchResourceViaBridge(url, { signal, timeoutMs: 6500, fetchImpl });
    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
    let sample = '';
    let byteCount = 0;
    if (response.body?.getReader) {
      const reader = response.body.getReader();
      try {
        const { value } = await reader.read();
        if (value) {
          byteCount = value.byteLength;
          sample = new TextDecoder().decode(value.subarray(0, 240)).replace(/^﻿/, '').trimStart();
        }
      } finally {
        reader.cancel().catch(() => {});
      }
    } else {
      const buf = await response.arrayBuffer();
      byteCount = buf.byteLength;
      sample = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(240, buf.byteLength))).replace(/^﻿/, '').trimStart();
    }
    const isManifest = sample.startsWith('#EXTM3U') || /mpegurl|dash\+xml/.test(contentType) || /^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(sample);
    const isHtml = /^\s*<(!doctype|html|head|body)/i.test(sample) || /text\/html/.test(contentType);
    return isManifest || (byteCount > 0 && !isHtml) ? 'online' : 'offline';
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

export function createStaticBridgeHlsLoader(fetchImpl = globalThis.fetch) {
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
      this.stats = freshLoadStats();
      this.stats.loading.start = performance.now();
      this.controller = new AbortController();

      const headers = {};
      if (Number.isFinite(context.rangeEnd) && context.rangeEnd > 0) {
        headers.range = `bytes=${context.rangeStart || 0}-${context.rangeEnd - 1}`;
      }
      const timeoutMs = config?.loadPolicy?.maxLoadTimeMs || config?.timeout || 12000;

      fetchResourceViaBridge(context.url, {
        signal: this.controller.signal,
        timeoutMs,
        fetchImpl,
        headers,
      }).then(async ({ response, upstreamUrl }) => {
        if (this.stats.aborted) return;
        this.stats.loading.first = Math.max(performance.now(), this.stats.loading.start + 1);
        const wantText = context.responseType === 'text' || ['manifest', 'level', 'audioTrack', 'subtitleTrack'].includes(context.type);
        const data = wantText ? await response.text() : await response.arrayBuffer();
        if (this.stats.aborted) return;
        const size = typeof data === 'string' ? data.length : data.byteLength;
        this.stats.loading.end = Math.max(performance.now(), this.stats.loading.first + 1);
        this.stats.loaded = size;
        this.stats.total = size;
        this.stats.chunkCount = 1;
        this.stats.bwEstimate = (size * 8000) / Math.max(1, this.stats.loading.end - this.stats.loading.start);
        callbacks.onProgress?.(this.stats, context, data, response);
        callbacks.onSuccess({ url: upstreamUrl, data, code: response.status || 200 }, this.stats, context, response);
      }).catch(error => {
        if (this.stats?.aborted) return;
        if (error?.name === 'AbortError') {
          callbacks.onTimeout?.(this.stats, context, null);
          return;
        }
        callbacks.onError?.({ code: error?.status || 0, text: error?.message || 'Network error' }, context, null, this.stats);
      });
    }
  };
}
