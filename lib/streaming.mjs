export const QUALITY_OPTIONS = [
  { value: 'auto', label: 'Otomatis', short: 'Auto', height: 0 },
  { value: '480', label: 'SD · 480p', short: 'SD', height: 480 },
  { value: '720', label: 'HD · 720p', short: 'HD', height: 720 },
  { value: '1080', label: 'Full HD · 1080p', short: 'FHD', height: 1080 },
  { value: '1440', label: 'QHD · 1440p', short: 'QHD', height: 1440 },
  { value: '2160', label: '4K · 2160p', short: '4K', height: 2160 },
  { value: 'source', label: 'Tertinggi dari sumber', short: 'Asli', height: 0 },
];

export const BUFFER_PROFILES = [
  { value: 'fast', label: 'Cepat', description: 'Buffer pendek, jeda ke siaran langsung lebih kecil.' },
  { value: 'balanced', label: 'Seimbang', description: 'Rekomendasi untuk pemakaian sehari-hari.' },
  { value: 'stable', label: 'Lebih stabil', description: 'Buffer lebih panjang; siaran lebih tertunda.' },
];

export const DEFAULT_STREAM_SETTINGS = {
  autoplay: true, muted: false, quality: 'auto', showQuality: true,
  compatibility: true, adaptive: true, bufferProfile: 'balanced', rememberCodec: true,
  hideOffline: false,
};

export function normalizeQuality(value) {
  const aliases = { high: 'source', low: '480', hd: '720', fhd: '1080', '4k': '2160' };
  const input = String(value ?? '').toLowerCase();
  const normalized = aliases[input] || input;
  return QUALITY_OPTIONS.some(item => item.value === normalized) ? normalized : 'auto';
}

export function normalizeSettings(input) {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    ...DEFAULT_STREAM_SETTINGS,
    ...Object.fromEntries(['autoplay', 'muted', 'showQuality', 'compatibility', 'adaptive', 'rememberCodec', 'hideOffline'].filter(key => typeof value[key] === 'boolean').map(key => [key, value[key]])),
    quality: normalizeQuality(value.quality),
    bufferProfile: BUFFER_PROFILES.some(item => item.value === value.bufferProfile) ? value.bufferProfile : 'balanced',
  };
}

export function normalizeChannelQualities(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  return Object.fromEntries(Object.entries(input).filter(([id, value]) => /^ch-[a-z0-9-]{1,80}$/i.test(id) && value !== 'inherit' && typeof value === 'string').slice(-5000).map(([id, value]) => [id, normalizeQuality(value)]));
}

export function effectiveQuality(globalQuality, overrides, channelId) {
  return normalizeQuality(Object.hasOwn(overrides || {}, channelId) ? overrides[channelId] : globalQuality);
}

export function qualityLabel(value) {
  return QUALITY_OPTIONS.find(item => item.value === normalizeQuality(value)).label;
}

export function qualityHeight(value) {
  return QUALITY_OPTIONS.find(item => item.value === normalizeQuality(value)).height;
}

// HLS level indices are not a reliable ordering of resolution. Keep the source index.
export function qualityPlan(levels = [], preference = 'auto', adaptive = true) {
  const target = normalizeQuality(preference);
  const requestedHeight = qualityHeight(target);
  const candidates = levels.map((level, index) => ({ index, height: Math.max(0, Number(level.height) || 0), width: Math.max(0, Number(level.width) || 0), bitrate: Math.max(0, Number(level.bitrate) || 0) }));
  const known = candidates.filter(item => item.height > 0);
  const sorted = [...(known.length ? known : candidates)].sort((a, b) => a.height - b.height || a.bitrate - b.bitrate);
  const maxHeight = known.length ? Math.max(...known.map(item => item.height)) : 0;
  const minHeight = known.length ? Math.min(...known.map(item => item.height)) : 0;
  const lower = requestedHeight && known.length ? sorted.filter(item => item.height <= requestedHeight) : sorted;
  const selected = lower.at(-1) || sorted[0];
  const index = selected?.index ?? -1;
  const cap = requestedHeight ? Math.min(requestedHeight, maxHeight || requestedHeight) : Infinity;
  const safePrefix = index >= 0 && candidates.slice(0, index + 1).every(item => !item.height || item.height <= cap);
  return {
    preference: target, requestedHeight, maxHeight, minHeight, index,
    selectedHeight: selected?.height || 0,
    automatic: target === 'auto' || Boolean(adaptive && safePrefix),
    capping: target === 'auto' || target === 'source' ? -1 : index,
    downscale: Boolean(requestedHeight && known.length === candidates.length && minHeight > requestedHeight),
    lowerFallback: Boolean(requestedHeight && maxHeight && maxHeight < requestedHeight),
    available: [...new Set(known.map(item => item.height))].sort((a, b) => a - b),
  };
}

export function bufferConfig(profile = 'balanced', bitrate = 0, options = {}) {
  const seconds = { fast: 12, balanced: 24, stable: 36 }[profile] || 24;
  const maxBytes = 16 * 1024 * 1024;
  const byMemory = bitrate > 0 ? Math.max(8, Math.floor(maxBytes * 8 / bitrate)) : seconds;
  return {
    enableWorker: true, lowLatencyMode: false,
    // Saat siaran diambil langsung dari CDN (bukan relay bersama) prefetch satu
    // fragmen ke depan menguntungkan. Lewat relay yang dipakai banyak penonton,
    // prefetch hanya menggandakan permintaan dan menambah antrean.
    startFragPrefetch: options.prefetch !== false, testBandwidth: false,
    maxFragLookUpTolerance: 0.25,
    maxBufferLength: Math.min(seconds, byMemory), maxMaxBufferLength: Math.min(seconds, byMemory),
    maxBufferSize: maxBytes, backBufferLength: 3, liveBackBufferLength: 3,
    liveSyncDurationCount: { fast: 2, balanced: 3, stable: 4 }[profile] || 3,
    liveMaxLatencyDurationCount: { fast: 5, balanced: 8, stable: 10 }[profile] || 8,
    maxLiveSyncPlaybackRate: 1.05, maxBufferHole: 0.3,
    nudgeOffset: 0.1, nudgeMaxRetry: 3,
    // Relay sibuk: satu segmen yang gagal/timeout harus cepat dicoba ulang agar
    // tidak menumpuk menjadi jeda panjang, tetapi tidak sampai membanjiri server.
    manifestLoadingMaxRetry: 2, manifestLoadingRetryDelay: 350,
    levelLoadingMaxRetry: 4, levelLoadingRetryDelay: 350, levelLoadingMaxRetryTimeout: 6000,
    fragLoadingMaxRetry: 4, fragLoadingRetryDelay: 300, fragLoadingMaxRetryTimeout: 6000,
    highBufferWatchdogPeriod: 1.5,
  };
}

export function conversionHeight(quality, serverLimit = 1080) {
  const limit = Math.min(2160, Math.max(480, Number(serverLimit) || 1080));
  const requested = qualityHeight(quality) || (normalizeQuality(quality) === 'source' ? limit : 720);
  return Math.min(requested, limit);
}

export function bufferedAhead(video) {
  if (!video?.buffered) return 0;
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.currentTime >= video.buffered.start(i) - 0.1 && video.currentTime <= video.buffered.end(i)) return Math.max(0, video.buffered.end(i) - video.currentTime);
  }
  return 0;
}
