import { qualityPlan } from '../../lib/streaming.mjs';
import { isMissingApiResponse, isStaticHost, markStaticHost } from './runtime.js';

const tokens = new Map();
const pendingTokens = new Map();
const variants = new Map();
const dimensions = new Map();
const performanceHints = new Map();
let bandwidth = { value: 800000, at: 0 };
const codecKey = 'tivora.codec-profiles.v2';
const MAX_CODEC_AGE = 24 * 60 * 60 * 1000;

function storage() { try { return globalThis.localStorage; } catch { return null; } }
function readProfiles() {
  try {
    const value = JSON.parse(storage()?.getItem(codecKey) || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([id, item]) => /^ch-[a-z0-9-]{1,80}$/i.test(id) && item && ['native', 'audio', 'full'].includes(item.mode) && Number.isFinite(item.at) && Date.now() - item.at < MAX_CODEC_AGE).slice(-300));
  } catch { return {}; }
}
let codecProfiles = readProfiles();
export function clearCodecProfiles() { codecProfiles = {}; performanceHints.clear(); try { storage()?.removeItem(codecKey); } catch {} }
export function codecProfileCount() { return Object.keys(codecProfiles).length; }

export function rememberCodec(channelId, mode) {
  if (!/^ch-[a-z0-9-]{1,80}$/i.test(channelId) || !['native', 'audio', 'full'].includes(mode)) return;
  codecProfiles[channelId] = { mode, at: Date.now() };
  codecProfiles = Object.fromEntries(Object.entries(codecProfiles).sort((a, b) => a[1].at - b[1].at).slice(-300));
  try { storage()?.setItem(codecKey, JSON.stringify(codecProfiles)); } catch { /* An in-memory cache remains available in private browsing. */ }
}
export function rememberedCodec(channelId) {
  const value = codecProfiles[channelId];
  return value && Date.now() - value.at < MAX_CODEC_AGE ? value.mode : null;
}
export function forgetCodec(channelId) { delete codecProfiles[channelId]; try { storage()?.setItem(codecKey, JSON.stringify(codecProfiles)); } catch {} }

export function staticPlaybackFallback(path, data = {}) {
  if (path === '/api/play') {
    let parsed;
    try { parsed = new URL(String(data.url || '').trim()); } catch { throw new Error('Alamat channel tidak tersedia.'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error('Protokol sumber siaran tidak didukung.');
    }
    if (typeof globalThis.location !== 'undefined' && globalThis.location.protocol === 'https:' && parsed.protocol === 'http:') {
      throw new Error('Channel ini masih menggunakan HTTP sehingga diblokir keamanan HTTPS browser. Pilih channel HTTPS atau jalankan Tivora pada mode server.');
    }
    const kind = /\.(mp4|webm|ogg|ogv)$/i.test(parsed.pathname) ? 'native' : /\.(ts|mpegts|flv)$/i.test(parsed.pathname) ? 'mpegts' : 'hls';
    return {
      streamUrl: parsed.href,
      kind,
      direct: true,
      expiresIn: 12 * 60 * 60,
      capabilities: { transcoding: false, maxTranscodeHeight: 0, maxSessions: 0, cpuBudget: 0, warmSeconds: 0 },
    };
  }
  if (path === '/api/play/prewarm' || path === '/api/compat/release' || path === '/api/compat/close') {
    return { ok: true, warmed: 0 };
  }
  throw new Error('Konversi server tidak tersedia pada mode halaman statis.');
}

export async function playbackRequest(path, data, { signal, timeout = 15000, fetchImpl = globalThis.fetch, keepalive = false } = {}) {
  if (isStaticHost()) return staticPlaybackFallback(path, data);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetchImpl(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal: controller.signal, keepalive });
    if (isMissingApiResponse(response)) {
      markStaticHost();
      return staticPlaybackFallback(path, data);
    }
    let body;
    try { body = await response.json(); } catch { throw new Error('Server mengirim respons yang tidak dapat dibaca.'); }
    if (!response.ok) throw Object.assign(new Error(body.error || 'Permintaan pemutar gagal.'), { status: response.status, code: body.code, retryAfter: Number(response.headers?.get?.('Retry-After')) || 0 });
    return body;
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error('Permintaan dibatalkan.'), { name: 'AbortError' });
    if (timedOut) throw Object.assign(new Error('Sumber terlalu lama merespons. Coba lagi nanti.'), { name: 'TimeoutError' });
    if (error instanceof TypeError) throw new Error('Koneksi ke server aplikasi terputus.');
    throw error;
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}

export function parseVariantManifest(content, baseUrl, origin = globalThis.location?.origin || 'http://localhost') {
  const lines = content.split(/\r?\n/);
  const result = [];
  let info;
  for (const line of lines) {
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const size = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
      info = { width: Number(size?.[1]) || 0, height: Number(size?.[2]) || 0, bitrate: Number(/(?:^|,)BANDWIDTH=(\d+)/i.exec(line.replace('#EXT-X-STREAM-INF:', ','))?.[1]) || 0, alternateAudio: /(?:^|,)AUDIO=/.test(line) };
    } else if (info && line.trim() && !line.startsWith('#')) {
      const url = new URL(line.trim(), new URL(baseUrl, origin));
      result.push({ ...info, url: `${url.pathname}${url.search}`, safe: url.origin === origin && url.pathname === '/api/stream' });
      info = null;
    }
  }
  return result;
}

const sourceKey = channel => JSON.stringify([channel.id, channel.url, channel.headers || {}]);

export function createPlaybackId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join('');
}

export class PlaybackClient {
  constructor({ fetchImpl = globalThis.fetch, ownerId = createPlaybackId(), request = playbackRequest } = {}) {
    this.ownerId = ownerId;
    this.fetchImpl = fetchImpl;
    this.request = request;
    this.released = new Set();
    this.closed = false;
  }
  async source(channel, signal, force = false) {
    const key = sourceKey(channel);
    const cached = tokens.get(key);
    if (!force && cached?.expires > Date.now()) return cached.value;
    if (!force && pendingTokens.has(key)) return pendingTokens.get(key);
    const inflight = this.request('/api/play', { url: channel.url, headers: channel.headers }, { signal, fetchImpl: this.fetchImpl }).then(value => {
      if (tokens.size >= 256) tokens.delete(tokens.keys().next().value);
      tokens.set(key, { value, expires: Date.now() + 15 * 60 * 1000 });
      return value;
    }).finally(() => {
      if (pendingTokens.get(key) === inflight) pendingTokens.delete(key);
    });
    pendingTokens.set(key, inflight);
    const value = await inflight;
    if (signal?.aborted) throw Object.assign(new Error('Dibatalkan.'), { name: 'AbortError' });
    return value;
  }
  prefetch(channel) {
    if (!channel?.url) return Promise.resolve(null);
    return this.source(channel).catch(() => null);
  }
  prewarm(channels = []) {
    const urls = [...new Set(channels.filter(Boolean).map(item => item.url).filter(Boolean))].slice(0, 10);
    if (!urls.length) return Promise.resolve();
    return this.request('/api/play/prewarm', { urls }, { timeout: 6000, fetchImpl: this.fetchImpl }).catch(() => {});
  }
  forgetSource(channel) { tokens.delete(sourceKey(channel)); variants.delete(channel.id); }
  rememberLevels(channel, levels) {
    const data = levels.map(level => {
      const raw = Array.isArray(level.url) ? level.url[0] : level.url;
      let url;
      try { url = new URL(raw, globalThis.location?.origin || 'http://localhost'); } catch { return { height: level.height || 0, width: level.width || 0, bitrate: level.bitrate || 0 }; }
      return { height: level.height || 0, width: level.width || 0, bitrate: level.bitrate || 0, url: `${url.pathname}${url.search}`, safe: url.pathname === '/api/stream' && url.origin === (globalThis.location?.origin || 'http://localhost'), alternateAudio: Boolean(level.audioGroupIds?.some(Boolean)) };
    });
    if (variants.size >= 128) variants.delete(variants.keys().next().value);
    variants.set(channel.id, { data, at: Date.now() });
    return data;
  }
  levels(channel) {
    const value = variants.get(channel.id);
    return value && Date.now() - value.at < 5 * 60 * 1000 ? value.data : [];
  }
  async conversionSource(channel, source, quality, signal) {
    let levels = this.levels(channel);
    if (!levels.length && source.kind === 'hls') {
      try {
        const response = await this.fetchImpl(source.streamUrl, { signal });
        if (response.ok) {
          const text = await response.text();
          if (text.length < 4 * 1024 * 1024) levels = parseVariantManifest(text, source.streamUrl);
          if (levels.length) variants.set(channel.id, { data: levels, at: Date.now() });
        }
      } catch (error) { if (signal?.aborted) throw error; }
    }
    const plan = qualityPlan(levels, quality, false);
    const selected = levels[plan.index];
    return selected?.safe && !selected.alternateAudio ? { ...source, streamUrl: selected.url } : source;
  }
  rememberSize(channel, width, height) { if (width && height) { if (dimensions.size >= 200) dimensions.delete(dimensions.keys().next().value); dimensions.set(channel.id, { width, height, at: Date.now() }); } }
  size(channel) { const value = dimensions.get(channel.id); return value && Date.now() - value.at < 5 * 60 * 1000 ? value : { width: 0, height: 0 }; }
  performanceHint(channel, quality) { const hint = performanceHints.get(`${channel.id}:${quality}`); return hint && Date.now() - hint.at < 120000 ? hint.height : null; }
  rememberPerformanceHint(channel, quality, height) {
    if (![480, 720, 1080, 1440].includes(height)) return;
    if (performanceHints.size >= 200) performanceHints.delete(performanceHints.keys().next().value);
    performanceHints.set(`${channel.id}:${quality}`, { height, at: Date.now() });
  }
  forgetPerformanceHint(channel) { for (const key of performanceHints.keys()) if (key.startsWith(`${channel.id}:`)) performanceHints.delete(key); }
  codec(channel) { return rememberedCodec(channel.id); }
  rememberCodec(channel, mode) { rememberCodec(channel.id, mode); }
  forgetCodec(channel) { forgetCodec(channel.id); }
  bandwidth() { return Date.now() - bandwidth.at < 120000 ? bandwidth.value : 800000; }
  rememberBandwidth(value) { if (Number.isFinite(value) && value > 0) bandwidth = { value: Math.max(350000, Math.min(8000000, value)), at: Date.now() }; }
  acquire(data, signal) { return this.request('/api/compat/acquire', { ...data, ownerId: this.ownerId }, { signal, timeout: 30000, fetchImpl: this.fetchImpl }); }
  release(requestId, warm = true) {
    if (!requestId || this.released.has(requestId)) return Promise.resolve();
    this.released.add(requestId);
    if (this.released.size > 1000) this.released.delete(this.released.values().next().value);
    return this.request('/api/compat/release', { ownerId: this.ownerId, requestId, warm }, { timeout: 5000, fetchImpl: this.fetchImpl, keepalive: true }).catch(() => {});
  }
  ping(requestId, signal) { return this.request('/api/compat/ping', { ownerId: this.ownerId, requestId }, { signal, timeout: 5000, fetchImpl: this.fetchImpl }); }
  close() {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    return this.request('/api/compat/close', { ownerId: this.ownerId }, { timeout: 5000, fetchImpl: this.fetchImpl, keepalive: true }).catch(() => {});
  }
}
