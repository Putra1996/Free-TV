import { bufferConfig, bufferedAhead, conversionHeight, normalizeQuality, normalizeSettings, qualityHeight, qualityPlan } from '../../lib/streaming.mjs';
import { unplayableHlsManifest, unplayableHlsUrl } from '../../lib/hls-validation.mjs';
import { createStaticBridgeHlsLoader, fetchResourceViaBridge, getCustomRelayUrl, getPlaybackEdgeRelayUrl, hasCapableStreamRelay, requiresRelayAutoHeaders, usesPagesFallbackRelay, wrapUrlForHttpsPlayback } from './https-relay.js';
import { PlaybackClient } from './playback-client.js';

// Siaran HLS langsung memakai playlist bergulir (Oxygen/SCTV: segmen 3 detik
// dengan prefix sesi yang berganti). Segmen bisa kedaluwarsa sebelum terunduh
// (404/410) atau penyedia menolak sementara (403). Keduanya sementara: segarkan
// playlist dan lanjut dari live edge, jangan matikan siaran.

let shakaPromise = null;
function loadShakaPlayer({ importShaka = () => import('shaka-player') } = {}) {
  if (globalThis.shaka?.Player) return Promise.resolve(globalThis.shaka);
  if (shakaPromise) return shakaPromise;
  shakaPromise = Promise.resolve()
    .then(() => importShaka())
    .then(mod => {
      const shaka = mod?.default?.Player ? mod.default : (mod?.Player ? mod : globalThis.shaka);
      shaka?.polyfill?.installAll?.();
      if (!shaka?.Player) throw new Error('Pustaka pemutar DASH gagal dimuat.');
      return shaka;
    })
    .catch(error => {
      shakaPromise = null;
      throw error instanceof Error ? error : new Error('Tidak dapat memuat modul pemutar MPEG-DASH.');
    });
  return shakaPromise;
}

export function requestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join('');
}

// The viewer's explicit resolution stays the target, not just a ceiling: pinning
// the level stops hls.js ABR from sitting on the lowest variant (e.g. Kompas TV
// stuck at 360p although 720p exists). Adaptive mode can still step the level
// down temporarily through the engine monitor when the network cannot keep up.
export function isExplicitQuality(preference) {
  const target = normalizeQuality(preference);
  return target !== 'auto' && target !== 'source';
}

export function applyHlsQuality(hls, preferences, initial = false, estimate = 800000) {
  const plan = qualityPlan(hls.levels || [], preferences.quality, preferences.adaptive);
  const explicit = isExplicitQuality(preferences.quality);
  const pinned = Boolean((explicit || !plan.automatic) && plan.index >= 0);
  const manual = pinned ? plan.index : -1;
  const bitrate = hls.levels?.[plan.index]?.bitrate || 0;
  // Pertahankan keputusan prefetch fragmen (dimatikan saat lewat relay bersama).
  Object.assign(hls.config, bufferConfig(preferences.bufferProfile, bitrate, { prefetch: hls.config?.startFragPrefetch !== false }));
  hls.autoLevelCapping = plan.capping;
  // `nextLoadLevel` alone does not pin the variant: while no manual level is
  // set, hls.js keeps ABR in charge and rewrites the choice on the next segment
  // (Kompas TV: 720p instantly falls back to 360p). `loadLevel` sets the manual
  // level, which switches without flushing the buffer, and `-1` restores ABR.
  if ('loadLevel' in hls) {
    hls.loadLevel = manual;
  } else {
    hls.nextLoadLevel = manual;
  }
  if (initial) {
    const quick = (hls.levels || []).map((level, index) => ({ ...level, index })).filter(level => (!level.height || level.height <= Math.min(720, plan.requestedHeight || 720)) && (!level.bitrate || level.bitrate < estimate * 0.8));
    hls.startLevel = pinned ? plan.index : (quick.at(-1)?.index ?? (hls.levels?.length ? 0 : -1));
  }
  return plan;
}

export function effectivePlaybackQuality(preferences, context = {}) {
  if (!preferences.adaptive || !context.performanceCap) return preferences.quality;
  return String(Math.min(context.performanceCap, qualityHeight(preferences.quality) || context.performanceCap));
}
const freshMetrics = () => ({ startupMs: null, bufferSeconds: 0, bandwidth: null, rebufferCount: 0, rebufferMs: 0, recoveries: 0, adaptiveChanges: 0, droppedFrames: 0, totalFrames: 0, fps: 0, reused: false, cachedCodec: false, liveLatency: null });
export const INITIAL_PLAYBACK_STATE = {
  status: 'idle', channelId: null, mode: null, paused: true, error: '', notice: '',
  width: 0, height: 0, sourceHeight: 0, available: [], selectedQuality: 'auto', adaptive: true,
  isLive: true, silentAutoplay: false, online: true, metrics: freshMetrics(), capabilities: null, conversion: null,
};

export class PlaybackEngine {
  constructor(video, { Hls, client = new PlaybackClient(), onState = () => {}, onWatched = () => {}, now = () => performance.now(), debounceMs = 110, importMpegts = () => import('mpegts.js'), importHls = () => import('hls.js') } = {}) {
    this.video = video;
    this.Hls = Hls || null;
    this.importHls = importHls;
    this.hlsPromise = null;
    this.client = client;
    this.onState = onState;
    this.onWatched = onWatched;
    this.now = now;
    this.debounceMs = debounceMs;
    this.importMpegts = importMpegts;
    this.generation = 0;
    this.state = { ...INITIAL_PLAYBACK_STATE, metrics: freshMetrics() };
    this.disposed = false;
    this.current = null;
    this.pending = null;
    this.intent = null;
    this.dashTeardown = null;
    this.didInitializeAudio = false;
    this.audioOnly = false;
    this.monitor = setInterval(() => this.tick(), 1000);
    this.monitor.unref?.();
    this.onlineHandler = () => {
      this.emit({ online: true, notice: '' });
      if (this.intent && ['recovering', 'error'].includes(this.state.status)) this.switch(this.intent.channel, this.intent.preferences, { reason: 'recovery', force: true, mode: this.current?.mode, context: this.intent.context });
    };
    this.offlineHandler = () => { this.emit({ online: false, notice: 'Koneksi terputus. Pemutar menunggu jaringan kembali.' }); };
    this.pageHideHandler = () => this.dispose();
    // Pindah aplikasi/matikan layar bukan berarti siaran tersendat. Saat halaman
    // kembali terlihat, jam pengawas dimulai ulang supaya watchdog tidak langsung
    // "memulihkan" dan menghabiskan jatah pemulihan 3 kali/60 detik — penyebab
    // siaran berubah jadi layar pemulihan padahal gambar baik-baik saja.
    this.visibilityHandler = () => {
      const pipeline = this.current;
      if (!pipeline) return;
      pipeline.lastProgress = this.now();
      pipeline.videoWaitSince = null;
      if (pipeline.stallAt !== null) {
        pipeline.context.metrics.rebufferMs += this.now() - pipeline.stallAt;
        pipeline.stallAt = null;
      }
    };
    globalThis.addEventListener?.('online', this.onlineHandler);
    globalThis.addEventListener?.('offline', this.offlineHandler);
    globalThis.addEventListener?.('pagehide', this.pageHideHandler);
    globalThis.document?.addEventListener?.('visibilitychange', this.visibilityHandler);
  }

  emit(patch) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    this.onState(this.state);
  }
  active(pipeline) { return !this.disposed && pipeline && pipeline.generation === this.generation && !pipeline.retired; }
  canTranscode() { return this.state.capabilities?.transcoding !== false; }
  canPlayNativeHls() {
    return Boolean(this.video?.canPlayType?.('application/vnd.apple.mpegurl') || this.video?.canPlayType?.('application/x-mpegURL'));
  }
  async resolveHls() {
    if (this.Hls) return this.Hls;
    if (!this.hlsPromise) {
      this.hlsPromise = Promise.resolve()
        .then(() => this.importHls())
        .then(mod => {
          const resolved = mod?.default || mod;
          this.Hls = resolved;
          return resolved;
        })
        .catch(error => {
          this.hlsPromise = null;
          throw error instanceof Error ? error : new Error('Gagal memuat mesin HLS.');
        });
    }
    return this.hlsPromise;
  }
  samePreferences(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  switch(channel, settings, options = {}) {
    if (this.disposed) return;
    const preferences = normalizeSettings(settings);
    if (!options.force && this.intent?.channel.id === channel.id && !['error', 'idle', 'stopped'].includes(this.state.status)) { this.setPreferences(preferences); return; }
    const first = !this.intent;
    const newChannel = this.intent?.channel.id !== channel.id;
    if (newChannel) this.emit({ isLive: true });
    const generation = ++this.generation;
    this.cancelPending();
    if (this.current) this.retire(this.current, ['channel', 'quality'].includes(options.reason || 'channel'));
    const context = options.context || { started: this.now(), metrics: freshMetrics(), recoveryTimes: [], nudges: 0, mediaRecoveries: 0, nativeRetried: false };
    if (!options.context && (options.reason || 'channel') === 'channel' && preferences.adaptive && preferences.rememberCodec) context.performanceCap = this.client.performanceHint?.(channel, preferences.quality) || null;
    const remembered = preferences.rememberCodec ? this.client.codec(channel) : null;
    const mode = Object.hasOwn(options, 'mode') && options.mode !== undefined ? options.mode : (preferences.compatibility && remembered && remembered !== 'native' ? remembered : null);
    context.metrics.cachedCodec = Boolean(mode && remembered === mode);
    const reason = options.reason || 'channel';
    // A user-initiated Play stays in effect through preference changes and
    // internal recovery, without changing the saved autoplay preference.
    const manualPlay = Boolean(options.manualPlay || (!newChannel && ['codec', 'recovery', 'quality'].includes(reason) && this.intent?.manualPlay));
    const intent = { channel, preferences, context, mode, reason, manualPlay, codecReason: options.codecReason ?? (mode ? remembered === mode : false), generation, sourceOverride: options.sourceOverride, forceToken: options.forceToken || false };
    this.intent = intent;
    const pending = { ...intent, controller: new AbortController(), requestId: null, timer: null, deadline: null };
    this.pending = pending;
    const original = this.client.size(channel);
    const known = this.client.levels(channel);
    this.emit({ status: 'loading', channelId: channel.id, mode, error: '', notice: mode ? 'Profil kompatibilitas diterapkan.' : '', paused: true, width: 0, height: 0, sourceHeight: original.height || 0, available: qualityPlan(known).available, selectedQuality: preferences.quality, adaptive: preferences.adaptive, silentAutoplay: false, metrics: { ...context.metrics }, conversion: null });
    pending.deadline = setTimeout(() => {
      if (this.pending === pending && generation === this.generation) { this.cancelPending(); this.fail(null, 'Sumber terlalu lama menyiapkan siaran. Coba lagi atau pilih channel lain.'); }
    }, 35000);
    pending.timer = setTimeout(() => this.connect(pending), first || ['codec', 'recovery'].includes(intent.reason) ? 0 : this.debounceMs);
  }

  // Modul pemilih edge dimuat malas supaya bundel pemutar tetap ringan dan kanal
  // non-Oxygen tidak pernah menyentuhnya.
  oxygenMirror(url, signal) {
    this.oxygenRacer ||= import('./oxygen-hosts.js').then(module => module.fastestOxygenUrl).catch(() => null);
    return this.oxygenRacer
      .then(race => (race ? race(url, { fetchImpl: this.client.fetchImpl, signal }) : ''))
      .catch(() => '');
  }

  cancelPending() {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    clearTimeout(pending.deadline);
    pending.controller.abort();
    if (pending.requestId) this.client.release(pending.requestId, false);
  }

  async connect(pending) {
    const live = () => !this.disposed && this.pending === pending && pending.generation === this.generation && !pending.controller.signal.aborted;
    const { channel, controller, context } = pending;
    try {
      let source = await this.client.source(channel, controller.signal, pending.forceToken);
      if (!live()) return;
      // Oxygen (SCTV dkk) menyajikan kanal yang sama dari beberapa edge. Balapan
      // singkat memilih edge tercepat; URL asli ikut berlomba sehingga jalur ini
      // tidak pernah lebih lambat daripada permintaan biasa.
      if (source?.direct && !pending.mode && String(source.streamUrl || '').includes('oxygen.id')) {
        const mirror = await this.oxygenMirror(source.streamUrl, controller.signal);
        if (!live()) return;
        if (mirror && mirror !== source.streamUrl) source = { ...source, streamUrl: mirror };
      }
      this.emit({ capabilities: source.capabilities || null });
      let conversion = null;
      const originalSource = source;
      if (pending.mode) {
        const serverLimit = source.capabilities?.maxTranscodeHeight || 1080;
        const requestedOutput = effectivePlaybackQuality(pending.preferences, context);
        const sourceQuality = pending.mode === 'full' ? String(conversionHeight(requestedOutput, serverLimit)) : requestedOutput;
        source = pending.sourceOverride || await this.client.conversionSource(channel, source, sourceQuality, controller.signal);
        if (!live()) return;
        pending.requestId = requestId();
        conversion = await this.client.acquire({ requestId: pending.requestId, generation: pending.generation, streamUrl: source.streamUrl, kind: source.kind, mode: pending.mode, quality: requestedOutput, isLive: this.state.isLive }, controller.signal);
        if (!live()) { this.client.release(pending.requestId, false); return; }
        context.metrics.reused = conversion.reused;
        source = { ...source, kind: 'hls', streamUrl: conversion.streamUrl };
      }
      if (!live()) return;
      clearTimeout(pending.deadline);
      this.pending = null;
      this.destroyPipeline(this.current);
      if (this.dashTeardown) {
        await this.dashTeardown;
        if (this.disposed || pending.generation !== this.generation || pending.controller.signal.aborted) return;
      }
      const pipeline = { ...pending, source, originalSource, conversion, events: [], timers: new Set(), retired: false, hasPlayed: false, hasMetadata: false, manifestParsed: false, nativeFallbackTried: false, relayFallbackTried: false, expectedVideo: false, videoCodecHint: '', playbackSignaled: false, videoWaitSince: null, missingVideo: false, lastProgress: this.now(), lastTime: -1, lastFrames: 0, lastFrameAt: this.now(), stallAt: null, mediaRecovered: false, lastHeartbeat: 0 };
      this.current = pipeline;
      if (!this.didInitializeAudio) { this.video.muted = pending.preferences.muted; this.didInitializeAudio = true; }
      this.bindMedia(pipeline);
      pipeline.startupTimer = setTimeout(() => { if (this.active(pipeline) && !pipeline.hasPlayed && !(this.state.status === 'ready' && this.video.paused)) this.fail(pipeline, 'Video belum menghasilkan gambar. Coba channel lain atau sumber alternatif.'); }, 20000);
      this.emit({ mode: pipeline.mode, conversion: conversion ? { maxHeight: conversion.maxHeight, serverLimit: conversion.serverLimit, reused: conversion.reused, adaptiveLimited: Boolean(context.performanceCap && conversion.maxHeight < conversionHeight(pending.preferences.quality, conversion.serverLimit)) } : null, metrics: { ...context.metrics }, available: qualityPlan(this.client.levels(channel)).available });
      if (source.kind === 'dash') {
        await this.startDashPipeline(pipeline, source.streamUrl);
      } else if (source.kind === 'mpegts') {
        const { default: mpegts } = await this.importMpegts();
        if (!this.active(pipeline)) return;
        if (!mpegts.isSupported()) { this.mediaFailure(pipeline, 'Format video MPEG-TS tidak didukung.'); return; }
        const playUrl = source.direct ? wrapUrlForHttpsPlayback(source.streamUrl, { binary: true, upstreamHeaders: channel.headers, rewrite: false }) : source.streamUrl;
        const player = mpegts.createPlayer({ type: /\.flv(?:\?|$)/i.test(channel.url) ? 'flv' : 'mpegts', isLive: true, url: playUrl }, { enableWorker: true, liveBufferLatencyChasing: true, lazyLoad: false });
        pipeline.transport = player;
        player.on(mpegts.Events.ERROR, type => {
          if (!this.active(pipeline)) return;
          if (type === mpegts.ErrorTypes.MEDIA_ERROR) this.mediaFailure(pipeline, 'Codec video tidak didukung.');
          else this.fail(pipeline, 'Sumber MPEG-TS tidak dapat dihubungi.');
        });
        player.attachMediaElement(this.video);
        player.load();
        this.beginPlayback(pipeline);
      } else if (source.kind === 'hls') {
        // Native <video> HLS bypasses the hls.js loader, so reject known bad
        // source URLs before assigning them to the media element as well.
        const sourceIssue = source.direct && unplayableHlsUrl(source.streamUrl);
        if (sourceIssue) { this.fail(pipeline, sourceIssue.message); return; }
        const HlsLib = await this.resolveHls();
        if (!this.active(pipeline)) return;
        const requiresHeaderRelay = hasCapableStreamRelay() && (Boolean(channel.headers?.referer || channel.headers?.origin || channel.headers?.['user-agent']) || requiresRelayAutoHeaders(source.streamUrl));
        if (HlsLib?.isSupported?.()) {
          this.startHlsPipeline(pipeline, { allowNativeBypass: Boolean(source.direct && !requiresHeaderRelay && !usesPagesFallbackRelay() && /^https:\/\//i.test(source.streamUrl) && this.canPlayNativeHls()) });
        } else if (this.canPlayNativeHls()) {
          pipeline.native = true;
          let nativeUrl = source.direct ? wrapUrlForHttpsPlayback(source.streamUrl, { upstreamHeaders: channel.headers, rewrite: true, preferPagesDirect: true }) : source.streamUrl;
          if (source.direct && hasCapableStreamRelay()) {
            try {
              // Inspect the first manifest when possible. If CORS requires the
              // relay, use its rewriting mode so child manifests are checked too.
              const initial = await fetchResourceViaBridge(source.streamUrl, { signal: pipeline.controller.signal, fetchImpl: this.client.fetchImpl, upstreamHeaders: channel.headers, expectManifest: true });
              if (!this.active(pipeline)) return;
              const issue = unplayableHlsManifest(initial.preloadedText, initial.upstreamUrl);
              if (issue) { this.fail(pipeline, issue.message); return; }
              if (initial.via === 'edge-relay' || initial.via === 'custom') {
                nativeUrl = wrapUrlForHttpsPlayback(source.streamUrl, { forceRelay: true, upstreamHeaders: channel.headers, rewrite: true });
              }
            } catch (error) {
              if (!this.active(pipeline)) return;
              if (error?.status === 422) { this.fail(pipeline, error.message); return; }
              // Native playback can still work without CORS when no relay is
              // reachable, but its later manifests cannot be inspected here.
            }
          }
          this.video.setAttribute?.('src', nativeUrl);
          this.video.src = nativeUrl;
          this.video.load();
        } else {
          this.fail(pipeline, 'Browser ini belum mendukung pemutar HLS. Gunakan browser terbaru.');
        }
      } else if (source.kind === 'native' || this.canPlayNativeHls()) {
        pipeline.native = true;
        const nativeUrl = source.direct ? wrapUrlForHttpsPlayback(source.streamUrl, { upstreamHeaders: channel.headers, rewrite: true }) : source.streamUrl;
        this.video.setAttribute?.('src', nativeUrl);
        this.video.src = nativeUrl;
        this.video.load();
      } else this.fail(pipeline, 'Browser ini belum mendukung pemutar HLS. Gunakan browser terbaru.');
    } catch (error) {
      if (this.active(this.current) && this.current.generation === pending.generation) {
        if (error.name !== 'AbortError') this.fail(this.current, error.message);
      } else if (live()) {
        this.cancelPending();
        if (error.name !== 'AbortError') this.fail(null, error.message);
      }
    }
  }

  bindMedia(pipeline) {
    const listen = (event, callback) => {
      const guarded = (...args) => { if (this.active(pipeline)) callback(...args); };
      this.video.addEventListener(event, guarded);
      pipeline.events.push([event, guarded]);
    };
    listen('loadedmetadata', () => {
      if (this.video.readyState < 1) return;
      this.updateResolution(pipeline);
      if (pipeline.mode === 'audio') {
        this.client.rememberSize(pipeline.channel, this.video.videoWidth, this.video.videoHeight);
        this.emit({ sourceHeight: this.video.videoHeight });
        const target = qualityHeight(pipeline.preferences.quality);
        if (target && this.video.videoHeight > target && pipeline.preferences.compatibility && this.canTranscode()) {
          this.switch(pipeline.channel, pipeline.preferences, { reason: 'quality', force: true, mode: 'full', codecReason: false, context: pipeline.context });
          return;
        }
      }
      if (!pipeline.mode) {
        this.client.rememberSize(pipeline.channel, this.video.videoWidth, this.video.videoHeight);
        this.emit({ sourceHeight: this.video.videoHeight });
        const target = qualityHeight(pipeline.preferences.quality);
        const plan = qualityPlan(pipeline.hls?.levels || [], pipeline.preferences.quality, pipeline.preferences.adaptive);
        if (target && this.video.videoHeight > target && !plan.available.some(height => height <= target) && pipeline.preferences.compatibility && this.canTranscode()) {
          this.switch(pipeline.channel, pipeline.preferences, { reason: 'quality', force: true, mode: 'full', codecReason: false, context: pipeline.context });
          return;
        }
      }
      pipeline.hasMetadata = true;
      if (this.video.videoTracks?.length) this.noteVideoTrack(pipeline);
      if (pipeline.native) this.beginPlayback(pipeline);
    });
    listen('resize', () => {
      this.updateResolution(pipeline);
      if (pipeline.playbackSignaled && !this.video.paused && !pipeline.hasPlayed && this.hasVideoDimensions()) this.confirmPlaying(pipeline);
    });
    listen('playing', () => {
      clearTimeout(pipeline.startupTimer);
      pipeline.playbackSignaled = true;
      pipeline.lastProgress = this.now();
      this.confirmPlaying(pipeline);
    });
    listen('pause', () => { pipeline.videoWaitSince = null; this.emit({ paused: true }); if (pipeline.stallAt !== null) { pipeline.context.metrics.rebufferMs += this.now() - pipeline.stallAt; pipeline.stallAt = null; } });
    listen('play', () => { pipeline.lastProgress = this.now(); this.emit({ paused: false }); });
    listen('waiting', () => {
      if (this.video.paused || this.state.status === 'error') return;
      if (pipeline.hasPlayed && pipeline.stallAt === null) { pipeline.stallAt = this.now(); pipeline.context.metrics.rebufferCount++; }
      this.emit({ status: 'buffering' });
    });
    listen('canplay', () => { if (!pipeline.hasPlayed && this.video.paused && !pipeline.preferences.autoplay) this.emit({ status: 'ready' }); });
    listen('ended', () => {
      if (pipeline.expectedVideo && pipeline.playbackSignaled && !this.audioOnly && !this.hasVideoDimensions()) {
        pipeline.missingVideo = true;
        this.mediaFailure(pipeline, 'Video tidak menghasilkan gambar.');
        return;
      }
      this.emit({ paused: true, status: 'ready', notice: 'Siaran atau video telah berakhir.' });
    });
    listen('error', () => {
      if (!this.video.error || !this.video.getAttribute('src')) return;
      if (pipeline.native && !pipeline.source?.direct && !pipeline.directBrowserFallbackTried && /^https:\/\//i.test(pipeline.channel?.url || '') && !(pipeline.channel?.headers?.referer || pipeline.channel?.headers?.origin || pipeline.channel?.headers?.['user-agent'])) {
        pipeline.directBrowserFallbackTried = true;
        pipeline.source = { ...pipeline.source, streamUrl: pipeline.channel.url, direct: true };
        const directUrl = wrapUrlForHttpsPlayback(pipeline.channel.url);
        this.emit({ status: 'recovering', notice: 'Mengalihkan ke koneksi langsung browser…' });
        this.video.setAttribute?.('src', directUrl);
        this.video.src = directUrl;
        this.video.load();
        return;
      }
      if (pipeline.native && pipeline.source?.direct && pipeline.source?.kind === 'hls' && !pipeline.relayFallbackTried && hasCapableStreamRelay()) {
        const currentUrl = String(this.video.getAttribute('src') || this.video.src || '');
        const relay = getPlaybackEdgeRelayUrl(pipeline.source?.streamUrl || '');
        const customRelay = getCustomRelayUrl();
        const alreadyRelayed = (relay && currentUrl.startsWith(relay)) || (customRelay && currentUrl.startsWith(customRelay));
        if (!alreadyRelayed) {
          const relayUrl = wrapUrlForHttpsPlayback(pipeline.source.streamUrl, { forceRelay: true, upstreamHeaders: pipeline.channel?.headers, rewrite: true });
          if (relayUrl && relayUrl !== currentUrl) {
            pipeline.relayFallbackTried = true;
            this.emit({ status: 'recovering', notice: 'Mencoba jalur relay HTTPS untuk siaran ini…' });
            this.video.setAttribute?.('src', relayUrl);
            this.video.src = relayUrl;
            this.video.load();
            return;
          }
        }
      }
      if (pipeline.native && pipeline.nativeFallbackTried && !pipeline.relayFallbackTried && pipeline.source?.kind === 'hls' && this.Hls?.isSupported?.()) {
        pipeline.relayFallbackTried = true;
        pipeline.native = false;
        this.video.removeAttribute('src');
        this.video.load();
        this.emit({ status: 'recovering', notice: 'Mencoba jalur relay HTTPS untuk siaran ini…' });
        this.startHlsPipeline(pipeline, { allowNativeBypass: false });
        return;
      }
      this.mediaFailure(pipeline, this.video.error.message || 'Format media tidak didukung.');
    });
  }

  hasVideoDimensions() { return this.video.videoWidth > 0 && this.video.videoHeight > 0; }

  noteVideoTrack(pipeline, codec = '') {
    if (!this.active(pipeline)) return;
    pipeline.expectedVideo = true;
    if (/\b(?:hvc1|hev1|hevc|h\.?265)\b/i.test(codec)) pipeline.videoCodecHint = 'HEVC/H.265';
    // A late track announcement can reveal that an apparently audio-only start
    // was actually a video whose decoder failed. Do not cache that as success.
    if (!this.hasVideoDimensions() && pipeline.profileRecorded) {
      this.client.forgetCodec(pipeline.channel);
      pipeline.profileRecorded = false;
    }
    if (!this.audioOnly && !this.hasVideoDimensions() && pipeline.hasPlayed) pipeline.hasPlayed = false;
    if (!this.audioOnly && !this.hasVideoDimensions() && pipeline.playbackSignaled && !this.video.paused) this.confirmPlaying(pipeline);
  }

  confirmPlaying(pipeline) {
    if (!this.active(pipeline)) return;
    const missingVideo = pipeline.expectedVideo && !this.hasVideoDimensions();
    if (missingVideo && !this.audioOnly) {
      if (pipeline.videoWaitSince === null) pipeline.videoWaitSince = this.now();
      this.emit({ status: 'buffering', paused: false, notice: 'Menunggu gambar video…' });
      return;
    }
    pipeline.videoWaitSince = null;
    pipeline.missingVideo = false;
    pipeline.hardRebuild = false;
    clearTimeout(pipeline.startupTimer);
    if (pipeline.stallAt !== null) { pipeline.context.metrics.rebufferMs += this.now() - pipeline.stallAt; pipeline.stallAt = null; }
    if (!pipeline.hasPlayed) {
      pipeline.hasPlayed = true;
      pipeline.playingSince = this.now();
      if (pipeline.context.metrics.startupMs === null) pipeline.context.metrics.startupMs = Math.round(this.now() - pipeline.context.started);
      if (!pipeline.context.recorded) { this.onWatched(pipeline.channel.id); pipeline.context.recorded = true; }
      // Audio-only mode can accept an undecodable video track, but that must not
      // teach the next video-mode session that this codec was playable.
      if (pipeline.preferences.rememberCodec && (!pipeline.mode || pipeline.codecReason) && !missingVideo) {
        this.client.rememberCodec(pipeline.channel, pipeline.mode || 'native');
        pipeline.profileRecorded = true;
      }
    }
    this.updateResolution(pipeline);
    const nextNotice = missingVideo
      ? 'Mode Audio Saja aktif; gambar belum tersedia di browser ini.'
      : /^(?:Mengalihkan ke|Mencoba jalur|Menyambungkan kembali|Menyesuaikan buffer|Memulihkan siaran|Menunggu gambar|Mode Audio Saja aktif; gambar)/i.test(this.state.notice || '') ? '' : this.state.notice;
    this.emit({ status: 'playing', error: '', notice: nextNotice, paused: false, metrics: { ...pipeline.context.metrics } });
  }

  setAudioOnly(enabled) {
    const previous = this.audioOnly;
    this.audioOnly = Boolean(enabled);
    const pipeline = this.current;
    if (previous === this.audioOnly || !this.active(pipeline)) return;
    if (!this.audioOnly && pipeline.expectedVideo && !this.hasVideoDimensions()) pipeline.hasPlayed = false;
    if (pipeline.playbackSignaled && !this.video.paused && (!pipeline.hasPlayed || this.audioOnly)) this.confirmPlaying(pipeline);
    else if (!this.audioOnly && /^Mode Audio Saja aktif; gambar/i.test(this.state.notice || '')) this.emit({ notice: '' });
  }

  async startDashPipeline(pipeline, manifestUrl, { forceRelay = false, bypassServerProxy = false } = {}) {
    const { channel } = pipeline;
    if (channel.drm && globalThis.isSecureContext === false) {
      this.fail(pipeline, 'Siaran terenkripsi ClearKey/DRM memerlukan konteks aman (HTTPS atau localhost). Buka aplikasi melalui HTTPS atau localhost.');
      return;
    }
    const shaka = await loadShakaPlayer();
    if (!this.active(pipeline)) return;
    if (!shaka.Player.isBrowserSupported()) {
      this.fail(pipeline, 'Browser ini belum mendukung pemutar MPEG-DASH.');
      return;
    }
    const dashPlayer = new shaka.Player();
    await dashPlayer.attach(this.video);
    if (!this.active(pipeline)) {
      await dashPlayer.detach?.().catch?.(() => {});
      await dashPlayer.destroy().catch(() => {});
      return;
    }
    pipeline.dashPlayer = dashPlayer;
    const drmConfig = {};
    const servers = {};
    if (channel.drm?.clearKeys) drmConfig.clearKeys = channel.drm.clearKeys;
    if (channel.drm?.licenseServer) servers['org.w3.clearkey'] = channel.drm.licenseServer;
    if (channel.drm?.widevineServer) servers['com.widevine.alpha'] = channel.drm.widevineServer;
    if ((channel.drm?.clearKeys || channel.drm?.licenseServer) && !channel.drm?.widevineServer) {
      drmConfig.preferredKeySystems = ['org.w3.clearkey'];
    }
    if (Object.keys(servers).length) drmConfig.servers = servers;
    drmConfig.retryParameters = { maxAttempts: 2, baseDelay: 600, timeout: 7500 };
    const playerConfig = {
      manifest: {
        retryParameters: { maxAttempts: 2, baseDelay: 600, timeout: 7500 },
        dash: { ignoreMinBufferTime: true },
      },
      streaming: {
        bufferingGoal: 24,
        rebufferingGoal: 2,
        bufferBehind: 15,
        ignoreTextStreamFailures: true,
      },
      abr: {
        enabled: Boolean(pipeline.preferences?.adaptive ?? true),
        defaultBandwidthEstimate: this.client.bandwidth(),
        restrictToElementSize: true,
      },
    };
    if (Object.keys(drmConfig).length) playerConfig.drm = drmConfig;
    dashPlayer.configure?.(playerConfig);

    const serverDashProxy = bypassServerProxy ? '' : String(pipeline.source?.dashProxy || '');
    const lockedHeaders = Boolean(channel.headers?.referer || channel.headers?.origin || channel.headers?.['user-agent']);
    const needsUpstreamHeaders = lockedHeaders || (!usesPagesFallbackRelay() && requiresRelayAutoHeaders(manifestUrl));
    const useServerDashProxy = Boolean(serverDashProxy && (forceRelay || needsUpstreamHeaders || /^http:\/\//i.test(manifestUrl)));
    const effectiveForceRelay = forceRelay || (!useServerDashProxy && hasCapableStreamRelay() && needsUpstreamHeaders);
    const manifestOriginMap = new Map();
    const edgeRelayBase = getPlaybackEdgeRelayUrl(manifestUrl);

    const isAlreadyRelayed = uri => /^\/api\/(?:dash|relay)\?|api\.codetabs\.com\/v1\/proxy|api\.allorigins\.win\//i.test(String(uri || ''))
      || (getCustomRelayUrl() && String(uri || '').startsWith(getCustomRelayUrl()))
      || (edgeRelayBase && String(uri || '').startsWith(edgeRelayBase));
    const networkingEngine = dashPlayer.getNetworkingEngine?.();
    networkingEngine?.registerRequestFilter?.((type, request) => {
      const isBinary = type === shaka.net?.NetworkingEngine?.RequestType?.SEGMENT;
      const isManifest = type === shaka.net?.NetworkingEngine?.RequestType?.MANIFEST;
      request.uris = (request.uris || []).map(uri => {
        if (!uri || /^(?:data|blob):/i.test(uri) || isAlreadyRelayed(uri)) return uri;
        const rewritten = useServerDashProxy && /^https?:\/\//i.test(uri)
          ? `${serverDashProxy}${serverDashProxy.includes('?') ? '&' : '?'}target=${encodeURIComponent(uri)}`
          : wrapUrlForHttpsPlayback(uri, {
              binary: Boolean(isBinary),
              forceRelay: effectiveForceRelay,
              upstreamHeaders: channel.headers,
              rewrite: false,
              preferPagesDirect: true,
            });
        if (isManifest && rewritten !== uri) {
          manifestOriginMap.set(rewritten, uri);
          try { manifestOriginMap.set(new URL(rewritten, globalThis.location?.origin || 'http://localhost').href, uri); } catch {}
        }
        return rewritten;
      });
    });
    networkingEngine?.registerResponseFilter?.((type, response) => {
      if (type !== shaka.net?.NetworkingEngine?.RequestType?.MANIFEST || !response) return;
      const finalHeader = response.headers?.['x-final-url'] || response.headers?.['X-Final-Url'] || '';
      const mappedOrigin = finalHeader || manifestOriginMap.get(response.uri) || manifestOriginMap.get(response.originalUri) || '';
      if (mappedOrigin) response.uri = mappedOrigin;
    });
    dashPlayer.addEventListener('error', event => {
      if (!this.active(pipeline) || pipeline.dashPlayer !== dashPlayer || !pipeline.manifestParsed) return;
      const detail = event?.detail;
      if (detail?.severity === 2) {
        const networkCategory = shaka.util?.Error?.Category?.NETWORK ?? 1;
        if (usesPagesFallbackRelay() && pipeline.source?.direct && !effectiveForceRelay
            && !pipeline.dashRelayRetryStarted && detail.category === networkCategory) {
          // A DASH manifest may be CORS-accessible while its media segments are
          // not. Once load() has returned, Shaka reports that as an async error.
          pipeline.dashRelayRetryStarted = true;
          pipeline.manifestParsed = false;
          pipeline.dashPlayer = null;
          this.emit({ status: 'recovering', notice: 'Mencoba jalur relay untuk siaran MPEG-DASH…' });
          const teardown = Promise.resolve().then(() => dashPlayer.detach?.())
            .catch(() => {})
            .then(() => dashPlayer.destroy?.())
            .catch(() => {});
          this.dashTeardown = teardown;
          teardown.then(() => {
            if (this.dashTeardown === teardown) this.dashTeardown = null;
            if (this.active(pipeline)) return this.startDashPipeline(pipeline, manifestUrl, { forceRelay: true, bypassServerProxy });
          }).catch(error => {
            if (this.active(pipeline)) this.fail(pipeline, error?.message || 'Siaran MPEG-DASH tidak dapat diputar.');
          });
          return;
        }
        const hasLockedHeaders = lockedHeaders && !serverDashProxy && !hasCapableStreamRelay();
        const isWidevine = channel.drm?.type === 'widevine';
        const reason = isWidevine
          ? 'Siaran ini memerlukan lisensi Widevine DRM penyedia resmi yang tidak diizinkan pada domain web statis.'
          : hasLockedHeaders
            ? 'Siaran DASH ini memerlukan header Referer/Origin/User-Agent dari server penyedia. Atur Relay HTTPS pribadi di Pengaturan atau gunakan mode server lokal.'
            : 'Siaran MPEG-DASH tidak dapat diputar atau kunci DRM tidak sesuai.';
        this.fail(pipeline, reason);
      }
    });
    try {
      // Keep original manifestUrl so Shaka resolves relative <SegmentTemplate>/<BaseURL> paths against the real CDN origin
      await dashPlayer.load(manifestUrl);
    } catch (loadError) {
      if (!this.active(pipeline)) return;
      if (!forceRelay && !effectiveForceRelay && (/^https:\/\//i.test(manifestUrl) || serverDashProxy)) {
        await dashPlayer.detach?.().catch?.(() => {});
        await dashPlayer.destroy().catch(() => {});
        if (!this.active(pipeline)) return;
        pipeline.dashPlayer = null;
        this.emit({ status: 'recovering', notice: 'Mencoba jalur relay untuk siaran MPEG-DASH…' });
        return this.startDashPipeline(pipeline, manifestUrl, { forceRelay: true, bypassServerProxy });
      }
      if (useServerDashProxy && !bypassServerProxy && /^https:\/\//i.test(manifestUrl)) {
        await dashPlayer.detach?.().catch?.(() => {});
        await dashPlayer.destroy().catch(() => {});
        if (!this.active(pipeline)) return;
        pipeline.dashPlayer = null;
        this.emit({ status: 'recovering', notice: 'Mengalihkan ke koneksi langsung browser…' });
        return this.startDashPipeline(pipeline, manifestUrl, { forceRelay: false, bypassServerProxy: true });
      }
      const hasLockedHeaders = lockedHeaders && !serverDashProxy && !hasCapableStreamRelay();
      if (hasLockedHeaders) {
        throw new Error('Siaran DASH ini memerlukan header Referer/Origin/User-Agent dari server penyedia. Atur Relay HTTPS pribadi di Pengaturan atau pilih sumber lain.');
      }
      throw loadError;
    }
    if (!this.active(pipeline)) return;
    pipeline.manifestParsed = true;
    const tracks = dashPlayer.getVariantTracks?.() || [];
    const videoTrack = tracks.find(track => track.videoCodec || (track.width && track.height));
    if (videoTrack) this.noteVideoTrack(pipeline, videoTrack.videoCodec || '');
    if (tracks.length && !pipeline.mode) {
      this.client.rememberLevels(channel, tracks.map(t => ({ height: Number(t.height) || 0, width: Number(t.width) || 0, bitrate: Number(t.bandwidth) || 0 })));
      this.emit({ available: qualityPlan(this.client.levels(channel)).available });
    }
    if (typeof dashPlayer.isLive === 'function') this.emit({ isLive: Boolean(dashPlayer.isLive()) });
    this.beginPlayback(pipeline);
  }

  switchToDash(pipeline, manifestUrl) {
    if (!this.active(pipeline) || pipeline.dashSwitched) return false;
    pipeline.dashSwitched = true;
    if (pipeline.hls) {
      pipeline.hls.stopLoad?.();
      pipeline.hls.destroy();
      pipeline.hls = null;
    }
    this.startDashPipeline(pipeline, manifestUrl).catch(error => {
      if (this.active(pipeline) && error?.name !== 'AbortError') {
        this.fail(pipeline, error?.message || 'Gagal memuat manifest MPEG-DASH.');
      }
    });
    return true;
  }

  switchToNativeHls(pipeline) {
    if (!this.active(pipeline) || pipeline.nativeFallbackTried || !this.canPlayNativeHls()) return false;
    const rawUrl = String(pipeline.source?.streamUrl || '');
    if (pipeline.source?.direct && unplayableHlsUrl(rawUrl)) return false;
    if (pipeline.source?.direct && typeof globalThis.location !== 'undefined' && globalThis.location.protocol === 'https:' && !/^https:\/\//i.test(rawUrl)) {
      return false;
    }
    pipeline.nativeFallbackTried = true;
    pipeline.manifestParsed = false;
    pipeline.playbackSignaled = false;
    pipeline.videoWaitSince = null;
    if (pipeline.expectedVideo && !this.audioOnly) pipeline.hasPlayed = false;
    if (pipeline.hls) {
      pipeline.hls.stopLoad?.();
      pipeline.hls.destroy();
      pipeline.hls = null;
    }
    pipeline.native = true;
    const playUrl = pipeline.source.direct
      ? wrapUrlForHttpsPlayback(pipeline.source.streamUrl, { upstreamHeaders: pipeline.channel?.headers, rewrite: true, preferPagesDirect: true })
      : pipeline.source.streamUrl;
    this.video.setAttribute?.('src', playUrl);
    this.video.src = playUrl;
    this.video.load();
    if (pipeline.preferences.autoplay) this.video.play().catch(() => {});
    return true;
  }

  startHlsPipeline(pipeline, { allowNativeBypass = false } = {}) {
    if (!this.active(pipeline)) return;
    const { channel, source, context } = pipeline;
    // `startLevel` only counts when it is passed to the constructor. Prefer the
    // cached levels so an explicit resolution starts directly on its variant
    // instead of loading the lowest one first.
    const earlyQuality = pipeline.mode ? 'auto' : effectivePlaybackQuality(pipeline.preferences, context);
    const earlyPlan = qualityPlan(this.client.levels(channel), earlyQuality, pipeline.preferences.adaptive);
    const earlyStartLevel = isExplicitQuality(earlyQuality) && earlyPlan.index >= 0 ? earlyPlan.index : -1;
    const hlsOptions = {
      ...bufferConfig(pipeline.preferences.bufferProfile, 0, { prefetch: Boolean(source.direct) }),
      startLevel: earlyStartLevel,
      // Estimasi awal dibatasi: satu fragmen 720p bisa 600-950 KB dan
      // mengunduhnya lebih dulu menunda frame pertama beberapa detik. ABR naik
      // sendiri setelah fragmen pertama benar-benar terukur.
      abrEwmaDefaultEstimate: Math.min(this.client.bandwidth() || 800000, 1200000),
      manifestLoadPolicy: { default: { maxTimeToFirstByteMs: 7000, maxLoadTimeMs: 10000, timeoutRetry: { maxNumRetry: 1, retryDelayMs: 400, maxRetryDelayMs: 800 }, errorRetry: { maxNumRetry: 0, retryDelayMs: 400, maxRetryDelayMs: 800 } } },
    };
    if (source.direct) {
      hlsOptions.loader = createStaticBridgeHlsLoader(this.client.fetchImpl, {
        onDirectCorsBlocked: allowNativeBypass ? () => this.switchToNativeHls(pipeline) : null,
        onDashDetected: resolvedUrl => this.switchToDash(pipeline, resolvedUrl),
        upstreamHeaders: channel.headers,
      });
    }
    const hls = new this.Hls(hlsOptions);
    pipeline.hls = hls;
    pipeline.manifestParsed = false;
    hls.on(this.Hls.Events.MANIFEST_PARSED, (_event, data) => {
      if (!this.active(pipeline) || pipeline.hls !== hls) return;
      pipeline.manifestParsed = true;
      const videoLevel = hls.levels?.find(level => level.videoCodec);
      if (data?.video || videoLevel) this.noteVideoTrack(pipeline, videoLevel?.videoCodec || '');
      if (!pipeline.mode) this.client.rememberLevels(channel, hls.levels);
      const plan = applyHlsQuality(hls, { ...pipeline.preferences, quality: pipeline.mode ? 'auto' : effectivePlaybackQuality(pipeline.preferences, context) }, true, this.client.bandwidth());
      if (!pipeline.mode && plan.downscale && pipeline.preferences.compatibility && this.canTranscode()) {
        this.switch(channel, pipeline.preferences, { reason: 'quality', force: true, mode: 'full', codecReason: false, context });
        return;
      }
      this.emit({ available: qualityPlan(this.client.levels(channel)).available, notice: context.performanceCap ? `Mode adaptif sementara hingga ${context.performanceCap}p untuk menjaga kelancaran. Preferensi Anda tetap disimpan.` : plan.lowerFallback ? `Sumber tersedia hingga ${plan.maxHeight}p; resolusi tidak dinaikkan secara buatan.` : '' });
      this.beginPlayback(pipeline);
    });
    hls.on(this.Hls.Events.LEVEL_LOADED, (_event, data) => { if (this.active(pipeline) && pipeline.hls === hls) this.emit({ isLive: data.details.live }); });
    hls.on(this.Hls.Events.LEVEL_SWITCHED, () => { if (this.active(pipeline) && pipeline.hls === hls) this.updateResolution(pipeline); });
    if (this.Hls.Events.BUFFER_CODECS) hls.on(this.Hls.Events.BUFFER_CODECS, (_event, data) => {
      if (!this.active(pipeline) || pipeline.hls !== hls) return;
      const track = data?.video || data?.audiovideo;
      if (track) this.noteVideoTrack(pipeline, `${track.codec || ''} ${track.levelCodec || ''}`);
    });
    hls.on(this.Hls.Events.FRAG_BUFFERED, (_event, data) => {
      if (!this.active(pipeline) || pipeline.hls !== hls) return;
      this.client.rememberBandwidth(hls.bandwidthEstimate);
      const measured = (data?.frag?.stats?.loaded || 0) * 8 / (data?.frag?.duration || 1);
      if (Number.isFinite(measured) && measured > 0) {
        pipeline.observedBitrate = Math.max(measured, (pipeline.observedBitrate || 0) * 0.85);
        Object.assign(hls.config, bufferConfig(pipeline.preferences.bufferProfile, pipeline.observedBitrate, { prefetch: hls.config?.startFragPrefetch !== false }));
      }
    });
    hls.on(this.Hls.Events.ERROR, (_event, data) => {
      if (!this.active(pipeline) || pipeline.hls !== hls) return;
      const status = data.response?.code || data.networkDetails?.status || 0;
      // A blocked playlist is permanent for this server, even if hls.js labels
      // a level-load error nonfatal. Surface it immediately for auto-failover.
      if (status === 422) { this.networkFailure(pipeline, data); return; }
      if (!data.fatal) return;
      if (data.type === this.Hls.ErrorTypes.MEDIA_ERROR) {
        const reason = [this.video.error?.message, data.error?.message, data.reason, data.mimeType].filter(Boolean).join(' ');
        if (data.sourceBufferName !== 'audio' && (data.sourceBufferName === 'video' || data.sourceBufferName === 'audiovideo' || /^video\//i.test(data.mimeType || '') || /\b(?:hvc1|hev1|hevc|h\.?265)\b/i.test(reason))) this.noteVideoTrack(pipeline, reason);
        this.mediaFailure(pipeline, reason);
      } else this.networkFailure(pipeline, data);
    });
    hls.attachMedia(this.video);
    hls.loadSource(source.streamUrl);
  }

  async beginPlayback(pipeline) {
    if (!this.active(pipeline)) return;
    this.emit({ status: 'ready' });
    if (!pipeline.preferences.autoplay && !pipeline.manualPlay) { clearTimeout(pipeline.startupTimer); return; }
    try { await this.video.play(); }
    catch (error) {
      if (!this.active(pipeline)) return;
      if (error?.name !== 'NotAllowedError') return;
      this.video.muted = true;
      try { await this.video.play(); if (this.active(pipeline)) this.emit({ silentAutoplay: true }); }
      catch { if (this.active(pipeline)) { clearTimeout(pipeline.startupTimer); this.emit({ status: 'ready', paused: true, notice: 'Ketuk tombol putar untuk memulai.' }); } }
    }
  }

  updateResolution(pipeline) {
    if (!this.active(pipeline)) return;
    const { videoWidth: width, videoHeight: height } = this.video;
    if (width && height) {
      this.emit({ width, height });
      if (pipeline.hasPlayed && pipeline.preferences.rememberCodec && pipeline.context.performanceCap && height <= pipeline.context.performanceCap) this.client.rememberPerformanceHint?.(pipeline.channel, pipeline.preferences.quality, pipeline.context.performanceCap);
    }
  }

  mediaFailure(pipeline, message) {
    if (!this.active(pipeline)) return;
    const { preferences, context } = pipeline;
    if (preferences.compatibility && pipeline.mode !== 'full' && this.canTranscode()) {
      const mode = pipeline.mode === 'audio' || /video|h264|avc|hevc|decoder config/i.test(message) ? 'full' : 'audio';
      this.switch(pipeline.channel, preferences, { reason: 'codec', force: true, mode, codecReason: true, context });
      return;
    }
    if (pipeline.hls && !pipeline.mediaRecovered) {
      pipeline.mediaRecovered = true;
      context.metrics.recoveries++;
      this.emit({ status: 'recovering', notice: 'Memulihkan decoder video…' });
      pipeline.hls.recoverMediaError();
      return;
    }
    if (!pipeline.native && pipeline.source?.direct && pipeline.source?.kind === 'hls' && this.switchToNativeHls(pipeline)) {
      this.emit({ status: 'recovering', notice: 'Menggunakan decoder HLS bawaan perangkat…' });
      return;
    }
    if (context.metrics.cachedCodec && !context.nativeRetried) {
      context.nativeRetried = true;
      this.client.forgetCodec(pipeline.channel);
      this.switch(pipeline.channel, preferences, { reason: 'codec', force: true, mode: null, context });
      return;
    }
    if (pipeline.missingVideo) {
      const codec = pipeline.videoCodecHint ? ` ${pipeline.videoCodecHint}` : '';
      this.fail(pipeline, `Video${codec} tidak menghasilkan gambar di browser ini. Coba server lain, browser/perangkat yang mendukung codec tersebut, atau pilih Audio Saja lalu coba lagi.`);
      return;
    }
    this.fail(pipeline, preferences.compatibility ? 'Codec siaran tidak dapat diputar. Coba channel lain.' : 'Codec siaran tidak didukung browser. Aktifkan mode kompatibel di Pengaturan.');
  }

  recoveryAllowed(context) {
    const now = this.now();
    context.recoveryTimes = context.recoveryTimes.filter(value => now - value < 60000);
    if (context.recoveryTimes.length >= 3) return false;
    context.recoveryTimes.push(now);
    context.metrics.recoveries++;
    return true;
  }

  // Playlist siaran langsung bergulir cepat: daftar segmen bisa basi sebelum
  // sempat diunduh. Menyegarkan playlist (lompat ke live edge, lalu bangun ulang
  // instance hls.js bila perlu) memulihkan siaran tanpa menandai kanal Offline
  // dan tanpa memaksa pengguna memilih server lain. Anggarannya dibatasi supaya
  // penyedia yang benar-benar mati tetap berakhir di pesan error yang jujur.
  refreshLivePlaylist(pipeline, data, status = 0) {
    if (!pipeline?.hls || pipeline.source?.kind !== 'hls' || pipeline.conversion) return false;
    if (!pipeline.manifestParsed && !pipeline.hasPlayed) return false;
    if (!/fragLoad/i.test(data?.details || '')) return false;
    const throttled = status === 403 || status === 429;
    if (!throttled && status !== 404) return false;
    const now = this.now();
    const times = pipeline.refreshTimes = (pipeline.refreshTimes || []).filter(at => now - at < 60000);
    if (times.length > 2) return false;
    // Jangan pernah membongkar instance hls.js di sini: gambar yang sudah jalan
    // tetap utuh, playlist cukup disegarkan pada pemutar yang sama.
    const keep = pipeline.hasPlayed && !this.video.paused && this.state.status === 'playing';
    this.emit({ status: keep ? this.state.status : 'recovering', notice: throttled ? `Penyedia membatasi (${status}) — muat ulang playlist…` : 'Segmen basi — muat ulang playlist…' });
    const timer = setTimeout(() => {
      pipeline.timers.delete(timer);
      const hls = pipeline.hls;
      if (!hls || !this.active(pipeline)) return;
      try { times.length > 1 ? hls.loadSource(pipeline.source.streamUrl) : hls.startLoad(-1); } catch {}
    }, times.push(now) * 400);
    pipeline.timers.add(timer);
    return true;
  }

  networkFailure(pipeline, data = {}) {
    if (!this.active(pipeline)) return;
    const status = data.response?.code || data.networkDetails?.status || 0;
    if (status === 422) {
      let message = data.response?.text || 'Sumber siaran tidak dapat diputar. Coba server lain.';
      try { const body = JSON.parse(data.networkDetails?.responseText || data.response?.data || '{}'); if (body.error) message = body.error; } catch {}
      this.fail(pipeline, message);
      return;
    }
    if (
      !pipeline.source?.direct
      && !pipeline.conversion
      && !pipeline.hasPlayed
      && !pipeline.directBrowserFallbackTried
      && pipeline.source?.kind === 'hls'
      && String(pipeline.source?.streamUrl || '').startsWith('/api/stream')
      && [502, 504].includes(status)
      && /^https:\/\//i.test(pipeline.channel?.url || '')
      && !(pipeline.channel?.headers?.referer || pipeline.channel?.headers?.origin || pipeline.channel?.headers?.['user-agent'])
    ) {
      pipeline.directBrowserFallbackTried = true;
      pipeline.source = { ...pipeline.source, streamUrl: pipeline.channel.url, direct: true };
      try { pipeline.hls?.destroy?.(); } catch {}
      pipeline.hls = null;
      this.emit({ status: 'recovering', notice: 'Mengalihkan ke koneksi langsung browser…' });
      this.startHlsPipeline(pipeline, { allowNativeBypass: Boolean(this.canPlayNativeHls()) });
      return;
    }
    const streamNeedsHeaderRelay = hasCapableStreamRelay() && (Boolean(pipeline.channel?.headers?.referer || pipeline.channel?.headers?.origin || pipeline.channel?.headers?.['user-agent']) || requiresRelayAutoHeaders(pipeline.source?.streamUrl));
    if (
      pipeline.source?.direct
      && pipeline.source?.kind === 'hls'
      && !pipeline.manifestParsed
      && !streamNeedsHeaderRelay
      && ![401, 403, 404, 410].includes(status)
      && /^https:\/\//i.test(pipeline.source.streamUrl)
      && this.switchToNativeHls(pipeline)
    ) {
      this.emit({ status: 'recovering', notice: 'Mengalihkan ke pemutar HLS langsung perangkat…' });
      return;
    }
    const hasLockedHeaders = Boolean(pipeline.channel?.headers?.referer || pipeline.channel?.headers?.origin || pipeline.channel?.headers?.['user-agent']) && !this.canTranscode() && !hasCapableStreamRelay();
    const isHttpHeadendOnHttps = Boolean(pipeline.source?.direct)
      && typeof globalThis.location !== 'undefined'
      && globalThis.location.protocol === 'https:'
      && /^http:\/\//i.test(String(pipeline.source?.streamUrl || ''));
    // Siaran ber-DRM pihak ketiga (mis. playlist "JADWAL V+": Widevine dengan
    // server lisensi di luar penyedia resmi) tidak akan pernah terbuka di
    // browser tanpa kunci resmi. Beri pesan yang jelas, bukan "coba lagi".
    const isDrmLocked = ['widevine', 'playready'].includes(String(pipeline.channel?.drm?.type || ''));
    let message = isDrmLocked
      ? 'Siaran ini dilindungi DRM (Widevine). Butuh lisensi resmi penyedia.'
      : hasLockedHeaders
      ? 'Siaran ini butuh header Referer/Origin/User-Agent dari penyedia; atur Relay HTTPS pribadi di Pengaturan.'
      : isHttpHeadendOnHttps
        ? 'Server siaran HTTP sibuk atau dibatasi jaringan ISP. Coba lagi atau pilih sumber lain.'
        : 'Sumber siaran belum dapat dihubungi. Coba lagi nanti.';
    if (typeof data.response?.text === 'string' && /SAMPLE-AES|DRM/i.test(data.response.text)) {
      message = data.response.text;
    }
    try { const body = JSON.parse(data.networkDetails?.responseText || data.response?.data || '{}'); if (body.error) message = body.error; } catch {}
    // Playlist HLS bergulir: 404/410 pada segmen lama atau 403 saat penyedia
    // membatasi bukan alasan mematikan siaran. Segarkan playlist dulu.
    if (this.refreshLivePlaylist(pipeline, data, status)) return;
    if ([401, 403, 404, 410, 429].includes(status) && !pipeline.conversion) {
      this.fail(pipeline, status === 403 || status === 429
        ? `Penyedia menolak (${status}). Tunggu atau pilih server lain.`
        : message);
      return;
    }
    if (globalThis.navigator?.onLine === false) { this.emit({ status: 'recovering', online: false, notice: 'Menunggu koneksi internet…' }); return; }
    if (!this.recoveryAllowed(pipeline.context)) {
      // Anggaran habis: bangun ulang pipeline sekali lewat modul ringan, lalu
      // berakhir di pesan jujur — bukan diam di hitungan "upaya 3/3".
      import('./recovery-restart.js')
        .then(module => module.restart(this, pipeline, message))
        .catch(() => this.fail(pipeline, message));
      return;
    }
    const delay = Math.min(3000, 750 * 2 ** (pipeline.context.recoveryTimes.length - 1));
    this.emit({ status: 'recovering', notice: `Menyambungkan kembali · upaya ${pipeline.context.recoveryTimes.length}/3`, metrics: { ...pipeline.context.metrics } });
    const timer = setTimeout(() => {
      pipeline.timers.delete(timer);
      if (!this.active(pipeline)) return;
      if (pipeline.conversion && status === 404) this.switch(pipeline.channel, pipeline.preferences, { reason: 'recovery', force: true, mode: pipeline.mode, context: pipeline.context });
      else if (/sesi pemutar/i.test(message)) { this.client.forgetSource(pipeline.channel); this.switch(pipeline.channel, pipeline.preferences, { reason: 'recovery', force: true, mode: pipeline.mode, forceToken: true, context: pipeline.context }); }
      else if (pipeline.hls && !pipeline.manifestParsed) pipeline.hls.loadSource(pipeline.source.streamUrl);
      else pipeline.hls?.startLoad(-1);
    }, delay);
    pipeline.timers.add(timer);
  }

  setPreferences(settings) {
    if (!this.intent || this.disposed) return;
    const preferences = normalizeSettings(settings);
    if (this.samePreferences(this.intent.preferences, preferences)) return;
    const previous = this.intent.preferences;
    if (previous.quality !== preferences.quality || previous.adaptive !== preferences.adaptive) {
      this.intent.context.performanceCap = null;
      this.client.forgetPerformanceHint?.(this.intent.channel);
    }
    this.intent.preferences = preferences;
    this.emit({ selectedQuality: preferences.quality, adaptive: preferences.adaptive });
    if (this.pending) {
      if (!this.pending.requestId) { this.pending.preferences = preferences; return; }
      if (previous.quality !== preferences.quality) this.switch(this.intent.channel, preferences, { reason: 'quality', force: true, mode: this.pending.mode, codecReason: this.pending.codecReason });
      return;
    }
    const pipeline = this.current;
    if (!this.active(pipeline)) return;
    pipeline.preferences = preferences;
    const target = qualityHeight(preferences.quality);
    if (pipeline.mode) {
      const canGoDirect = !pipeline.codecReason && (!target || (this.state.sourceHeight && target >= this.state.sourceHeight));
      const nextHeight = conversionHeight(effectivePlaybackQuality(preferences, pipeline.context), pipeline.conversion?.serverLimit || 1080);
      if (canGoDirect || (pipeline.mode === 'full' && nextHeight !== pipeline.conversion?.maxHeight) || (pipeline.mode === 'audio' && target && this.state.height > target)) {
        const remembered = preferences.rememberCodec ? this.client.codec(pipeline.channel) : null;
        const originalMode = remembered && remembered !== 'native' && preferences.compatibility ? remembered : null;
        this.switch(pipeline.channel, preferences, { reason: 'quality', force: true, mode: canGoDirect ? originalMode : 'full', codecReason: canGoDirect ? Boolean(originalMode) : pipeline.mode === 'audio' ? false : pipeline.codecReason });
        return;
      }
    } else if (pipeline.hls) {
      const plan = applyHlsQuality(pipeline.hls, { ...preferences, quality: effectivePlaybackQuality(preferences, pipeline.context) });
      if (plan.downscale && preferences.compatibility && this.canTranscode()) { this.switch(pipeline.channel, preferences, { reason: 'quality', force: true, mode: 'full', codecReason: false }); return; }
      this.emit({ notice: plan.lowerFallback ? `Sumber tersedia hingga ${plan.maxHeight}p. Tidak ada peningkatan resolusi buatan.` : 'Kualitas diterapkan pada segmen berikutnya, tanpa mengosongkan buffer.' });
    } else if (pipeline.dashPlayer) {
      const targetHeight = qualityHeight(effectivePlaybackQuality(preferences, pipeline.context));
      if (!targetHeight) {
        pipeline.dashPlayer.configure?.({ abr: { enabled: Boolean(preferences.adaptive) } });
      } else {
        const tracks = (pipeline.dashPlayer.getVariantTracks?.() || []).filter(t => Number(t.height) > 0);
        if (tracks.length) {
          const sorted = [...tracks].sort((a, b) => (a.height - b.height) || ((b.bandwidth || 0) - (a.bandwidth || 0)));
          const chosen = sorted.filter(t => t.height <= targetHeight).at(-1) || sorted[0];
          pipeline.dashPlayer.configure?.({ abr: { enabled: false } });
          pipeline.dashPlayer.selectVariantTrack?.(chosen, false);
          this.emit({ notice: 'Kualitas DASH diterapkan pada segmen berikutnya.' });
        }
      }
    } else if (target && this.state.height > target && preferences.compatibility && this.canTranscode()) this.switch(pipeline.channel, preferences, { reason: 'quality', force: true, mode: 'full', codecReason: false });
  }

  // A temporary adaptive downgrade must not become permanent. Once the buffer is
  // healthy again and the crisis is old enough, re-apply the viewer's choice.
  restoreAdaptedQuality(pipeline, now, metrics = {}) {
    const context = pipeline.context;
    const preferences = pipeline.preferences;
    if (!preferences.adaptive || !context?.performanceCap || !pipeline.hls) return false;
    const target = qualityHeight(preferences.quality);
    if (!target || context.performanceCap >= target) return false;
    if ((context.restores || 0) >= 2) return false;
    if (now - (context.lastAdaptiveAt ?? -Infinity) < 20000) return false;
    if (!((metrics.bufferSeconds || 0) >= 4)) return false;
    if (metrics.rebufferCount && context.restoreRebuffers !== undefined && metrics.rebufferCount > context.restoreRebuffers) return false;
    context.performanceCap = null;
    context.restores = (context.restores || 0) + 1;
    context.lastAdaptiveAt = now;
    context.restoreRebuffers = metrics.rebufferCount || 0;
    pipeline.performanceProbe = null;
    applyHlsQuality(pipeline.hls, preferences);
    this.emit({ notice: 'Jaringan kembali lancar. Kualitas pilihan diterapkan lagi.' });
    return true;
  }

  adaptPerformance(pipeline, now, stats, metrics) {
    const video = this.video;
    const context = pipeline.context;
    const rect = video.getBoundingClientRect?.();
    const viewport = globalThis.innerHeight || rect?.bottom || 1;
    const visible = !rect || (rect.height > 0 && Math.max(0, Math.min(rect.bottom, viewport) - Math.max(0, rect.top)) >= rect.height * 0.5);
    if (!pipeline.preferences.adaptive || !pipeline.hasPlayed || video.paused || video.ended || globalThis.document?.hidden || !visible || globalThis.navigator?.onLine === false) { pipeline.performanceProbe = null; return false; }
    const probe = pipeline.performanceProbe;
    const current = { at: now, mediaTime: video.currentTime, frames: stats?.totalVideoFrames || 0, dropped: stats?.droppedVideoFrames || 0 };
    if (!probe) { pipeline.performanceProbe = current; return false; }
    if (now - probe.at < 6000) return false;
    pipeline.performanceProbe = current;
    if (now - (pipeline.playingSince || now) < 6000 || now - (context.lastAdaptiveAt ?? -Infinity) < 10000 || context.metrics.adaptiveChanges >= 3) return false;
    const frames = current.frames - probe.frames;
    const dropped = current.dropped - probe.dropped;
    const expectedTime = (now - probe.at) / 1000 * (video.playbackRate || 1);
    const clockLagging = video.currentTime - probe.mediaTime < expectedTime * 0.9;
    const displayFps = (frames - dropped) / ((now - probe.at) / 1000);
    // Do not repeatedly lower a healthy real-time stream solely because a compositor
    // intentionally presents fewer frames (background/power-saving/headless rendering).
    const decoderLimited = frames >= 60 && dropped / frames > 0.25 && displayFps < 20 && (pipeline.mode !== 'full' || clockLagging);
    const networkLimited = pipeline.observedBitrate > 0 && metrics.bandwidth > 0 && metrics.bandwidth < pipeline.observedBitrate * 0.8 && metrics.bufferSeconds < 1.5;
    if (!decoderLimited && !networkLimited) return false;
    const height = Math.min(this.state.height || Infinity, context.performanceCap || Infinity);
    let next;
    if (pipeline.mode === 'full') next = height > 1080 ? 1080 : height > 720 ? 720 : height > 480 ? 480 : null;
    else if (!pipeline.mode && pipeline.hls && (decoderLimited || networkLimited)) next = (pipeline.hls.levels || []).map(level => level.height).filter(value => value > 0 && value < height).sort((a, b) => a - b).at(-1);
    if (!next) return false;
    // Turun satu tingkat hanya untuk kualitas "Otomatis". Pilihan eksplisit
    // (mis. 720p) tetap dipertahankan; pengguna yang menentukan sendiri.
    const automaticQuality = normalizeQuality(pipeline.preferences.quality) === 'auto';
    if (networkLimited && !automaticQuality && !decoderLimited) return false;
    context.performanceCap = next;
    context.lastAdaptiveAt = now;
    context.metrics.adaptiveChanges++;
    if (pipeline.mode === 'full') {
      this.switch(pipeline.channel, pipeline.preferences, { reason: 'performance', force: true, mode: 'full', codecReason: pipeline.codecReason, context });
      return true;
    }
    applyHlsQuality(pipeline.hls, { ...pipeline.preferences, quality: String(next) });
    const reason = networkLimited && !decoderLimited
      ? `Relay padat; kualitas otomatis turun ke ${next}p agar tidak tersendat.`
      : `Mode adaptif menyesuaikan hingga ${next}p agar pemutaran lebih ringan.`;
    this.emit({ notice: `${reason} Preferensi Anda tidak diubah.`, metrics: { ...metrics, adaptiveChanges: context.metrics.adaptiveChanges } });
    return false;
  }

  tick() {
    const pipeline = this.current;
    if (!this.active(pipeline)) return;
    const now = this.now();
    const video = this.video;
    if (pipeline.expectedVideo && pipeline.playbackSignaled && !pipeline.hasPlayed && !this.audioOnly) {
      if (!video.paused && this.hasVideoDimensions()) this.confirmPlaying(pipeline);
      else if (video.paused || video.ended || globalThis.document?.hidden || globalThis.navigator?.onLine === false) pipeline.videoWaitSince = null;
      else {
        if (pipeline.videoWaitSince === null) pipeline.videoWaitSince = now;
        if (now - pipeline.videoWaitSince >= 10000) {
          pipeline.videoWaitSince = null;
          pipeline.missingVideo = true;
          this.mediaFailure(pipeline, 'Video tidak menghasilkan gambar.');
          return;
        }
      }
    }
    if (Math.abs(video.currentTime - pipeline.lastTime) > 0.05) {
      pipeline.lastTime = video.currentTime;
      pipeline.lastProgress = now;
      if (pipeline.hasPlayed && !video.paused && video.readyState >= 3 && ['recovering', 'buffering'].includes(this.state.status)) {
        if (pipeline.stallAt !== null) { pipeline.context.metrics.rebufferMs += now - pipeline.stallAt; pipeline.stallAt = null; }
        const nextNotice = /^(?:Mengalihkan ke|Mencoba jalur|Menyambungkan kembali|Menyesuaikan buffer|Memulihkan siaran)/i.test(this.state.notice || '') ? '' : this.state.notice;
        this.emit({ status: 'playing', notice: nextNotice, paused: false });
      }
    }
    const stats = video.getVideoPlaybackQuality?.();
    const elapsed = (now - pipeline.lastFrameAt) / 1000;
    const totalFrames = stats?.totalVideoFrames || 0;
    const liveEdge = pipeline.hls?.liveSyncPosition;
    const liveLatency = Number.isFinite(liveEdge) ? Math.max(0, liveEdge - video.currentTime) : null;
    const metrics = { ...pipeline.context.metrics, liveLatency, bufferSeconds: bufferedAhead(video), bandwidth: Number.isFinite(pipeline.hls?.bandwidthEstimate) ? pipeline.hls.bandwidthEstimate : null, totalFrames, droppedFrames: stats?.droppedVideoFrames || 0, fps: elapsed > 0 ? Math.max(0, (totalFrames - pipeline.lastFrames - ((stats?.droppedVideoFrames || 0) - (pipeline.lastDroppedFrames || 0))) / elapsed) : 0, rebufferMs: pipeline.context.metrics.rebufferMs + (pipeline.stallAt !== null ? now - pipeline.stallAt : 0) };
    pipeline.lastFrames = totalFrames;
    pipeline.lastDroppedFrames = stats?.droppedVideoFrames || 0;
    pipeline.lastFrameAt = now;
    this.emit({ metrics });
    if (this.adaptPerformance(pipeline, now, stats, metrics)) return;
    if (this.restoreAdaptedQuality(pipeline, now, metrics)) return;
    if (pipeline.requestId && now - pipeline.lastHeartbeat > 15000) {
      pipeline.lastHeartbeat = now;
      this.client.ping(pipeline.requestId, pipeline.controller.signal).then(value => {
        if (this.active(pipeline)) this.emit({ conversion: { ...this.state.conversion, speed: value.speed, sessions: value.sessions } });
      }).catch(error => { if (this.active(pipeline) && error.status === 404) this.networkFailure(pipeline, { response: { code: 404 } }); });
    }
    if (!pipeline.hasPlayed || video.paused || video.ended || globalThis.document?.hidden || globalThis.navigator?.onLine === false) return;
    if (now - pipeline.lastProgress > 5000 && now - (pipeline.lastRecovery || 0) > 5000) {
      pipeline.lastRecovery = now;
      if (!this.recoveryAllowed(pipeline.context)) { this.fail(pipeline, 'Siaran terus tersendat. Coba kualitas lebih rendah atau sumber lain.'); return; }
      const live = pipeline.hls?.liveSyncPosition;
      if (Number.isFinite(live) && live > video.currentTime + 0.5) {
        video.currentTime = live;
        video.play().catch(() => {});
      } else {
        let jumped = false;
        for (let i = 0; i < video.buffered.length; i++) if (video.buffered.start(i) > video.currentTime && video.buffered.start(i) - video.currentTime < 3) { video.currentTime = video.buffered.start(i) + 0.05; jumped = true; break; }
        if (!jumped) pipeline.hls?.startLoad(-1);
      }
      pipeline.lastProgress = now;
      this.emit({ status: 'recovering', notice: 'Menyesuaikan buffer dan posisi siaran langsung…' });
      return;
    }
    // Tetap realtime: bila gambar tertinggal jauh dari tepi siaran (HP tertidur,
    // tab lama, atau jaringan sempat padat), lompat ke tepi siaran sekali saja,
    // jangan menunggu sampai buffer benar-benar habis.
    if (Number.isFinite(liveEdge) && liveEdge - video.currentTime > 15 && now - (pipeline.lastEdgeJump || 0) > 12000) {
      pipeline.lastEdgeJump = now;
      pipeline.lastProgress = now;
      video.currentTime = liveEdge;
      video.play().catch(() => {});
      this.emit({ notice: 'Menyusul siaran langsung agar tetap realtime.' });
    }
  }

  retire(pipeline, warm = true) {
    if (!pipeline || pipeline.retired) return;
    pipeline.retired = true;
    if (pipeline.stallAt !== null) { pipeline.context.metrics.rebufferMs += this.now() - pipeline.stallAt; pipeline.stallAt = null; }
    clearTimeout(pipeline.startupTimer);
    for (const timer of pipeline.timers) clearTimeout(timer);
    pipeline.controller.abort();
    this.client.rememberBandwidth(pipeline.hls?.bandwidthEstimate);
    pipeline.hls?.stopLoad();
    pipeline.transport?.pause();
    pipeline.transport?.unload();
    for (const [name, listener] of pipeline.events) this.video.removeEventListener(name, listener);
    pipeline.events = [];
    this.video.pause();
    pipeline.releaseWarm = warm;
    // Keep the previous lease until handover. Releasing it earlier can evict the very
    // warm channel the user is returning to during the debounce/network gap.
    if (pipeline.requestId && !warm) this.client.release(pipeline.requestId, false);
  }
  destroyPipeline(pipeline) {
    if (!pipeline) return;
    this.retire(pipeline, false);
    if (pipeline.requestId) this.client.release(pipeline.requestId, pipeline.releaseWarm);
    const activeDash = pipeline.dashPlayer;
    pipeline.hls?.destroy();
    pipeline.transport?.destroy();
    pipeline.hls = null;
    pipeline.transport = null;
    pipeline.dashPlayer = null;
    if (activeDash) {
      const teardown = Promise.resolve(activeDash.detach?.())
        .catch(() => {})
        .finally(() => {
          activeDash.destroy().catch(() => {});
          if (this.dashTeardown === teardown) this.dashTeardown = null;
          if (!this.current && !this.pending) {
            try { this.video.removeAttribute('src'); this.video.load(); } catch {}
          }
        });
      this.dashTeardown = teardown;
    } else {
      this.video.removeAttribute('src');
      this.video.load();
    }
    if (this.current === pipeline) this.current = null;
  }
  fail(pipeline, message) {
    if (this.disposed || (pipeline && !this.active(pipeline))) return;
    if (pipeline) this.destroyPipeline(pipeline);
    else if (this.current?.retired) this.destroyPipeline(this.current);
    this.emit({ status: 'error', error: message, paused: true, notice: '' });
  }
  stop() {
    if (this.disposed || !this.intent || this.state.status === 'stopped') return;
    // Invalidate asynchronous connection/recovery work before releasing the
    // pipeline; a late response must never restart a deliberately stopped feed.
    this.generation++;
    this.cancelPending();
    this.destroyPipeline(this.current);
    try { this.video.pause(); this.video.removeAttribute('src'); this.video.load(); } catch {}
    this.emit({ status: 'stopped', paused: true, error: '', notice: 'Siaran dihentikan.', width: 0, height: 0, conversion: null, silentAutoplay: false });
  }
  resume() {
    if (this.disposed || !this.intent) return;
    if (this.state.status === 'stopped') {
      // A deliberate play action must work even if the saved autoplay setting is off.
      this.switch(this.intent.channel, this.intent.preferences, { force: true, reason: 'play', manualPlay: true, mode: this.state.mode });
      return;
    }
    this.intent.manualPlay = true;
    if (this.current) this.current.manualPlay = true;
    if (this.pending) this.pending.manualPlay = true;
    this.video.play().catch(() => this.emit({ notice: 'Tekan putar untuk memulai video.' }));
  }
  retry() {
    if (!this.intent) return;
    this.client.forgetSource(this.intent.channel);
    this.switch(this.intent.channel, this.intent.preferences, { force: true, forceToken: true, reason: 'retry', manualPlay: true, mode: this.state.mode });
  }
  goLive() {
    const ranges = this.video.seekable;
    const nativePosition = ranges?.length ? Math.max(0, ranges.end(ranges.length - 1) - 1) : NaN;
    const position = this.current?.hls?.liveSyncPosition ?? nativePosition;
    if (Number.isFinite(position)) { this.video.currentTime = position; this.video.play().catch(() => {}); return true; }
    this.emit({ notice: 'Posisi siaran langsung belum tersedia.' });
    return false;
  }
  clearSoundNotice() { this.emit({ silentAutoplay: false }); }
  diagnostics() {
    return { version: '2.0.0', recordedAt: new Date().toISOString(), status: this.state.status, quality: this.state.selectedQuality, adaptive: this.state.adaptive, resolution: this.state.width && this.state.height ? `${this.state.width}x${this.state.height}` : null, sourceHeight: this.state.sourceHeight || null, available: this.state.available, mode: this.state.mode || 'native', bufferProfile: this.intent?.preferences.bufferProfile, temporaryQualityCap: this.intent?.context.performanceCap || null, metrics: this.state.metrics, conversion: this.state.conversion, capabilities: this.state.capabilities };
  }
  dispose() {
    if (this.disposed) return;
    this.cancelPending();
    this.destroyPipeline(this.current);
    try {
      this.video?.pause?.();
      this.video?.removeAttribute?.('src');
      this.video?.load?.();
    } catch {}
    this.disposed = true;
    clearInterval(this.monitor);
    globalThis.removeEventListener?.('online', this.onlineHandler);
    globalThis.removeEventListener?.('offline', this.offlineHandler);
    globalThis.removeEventListener?.('pagehide', this.pageHideHandler);
    globalThis.document?.removeEventListener?.('visibilitychange', this.visibilityHandler);
    this.client.close();
  }
}
