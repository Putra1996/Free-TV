import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bufferConfig } from '../../lib/streaming.mjs';
import { PlaybackEngine } from '../../src/lib/playback-engine.js';

const delay = (ms = 15) => new Promise(resolve => setTimeout(resolve, ms));

class FakeVideo extends EventTarget {
  constructor() {
    super();
    this.paused = true; this.currentTime = 0; this.videoWidth = 1280; this.videoHeight = 720;
    this.readyState = 3; this.volume = 0.6; this.muted = false; this.ended = false;
    this.buffered = { length: 0 }; this.attributes = new Map(); this.playbackRate = 1;
  }
  setAttribute(key, value) { this.attributes.set(key, value); }
  getAttribute(key) { return this.attributes.get(key); }
  removeAttribute(key) { this.attributes.delete(key); }
  load() {}
  play() { this.paused = false; this.dispatchEvent(new Event('play')); return Promise.resolve(); }
  pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
  canPlayType() { return ''; }
  getVideoPlaybackQuality() { return { totalVideoFrames: 20, droppedVideoFrames: 0 }; }
}

class FakeHls {
  static Events = { MANIFEST_PARSED: 'manifest', LEVEL_LOADED: 'level', LEVEL_SWITCHED: 'switched', BUFFER_CODECS: 'codecs', FRAG_BUFFERED: 'frag', ERROR: 'error' };
  static ErrorTypes = { MEDIA_ERROR: 'media', NETWORK_ERROR: 'network' };
  static instances = [];
  static isSupported() { return true; }
  constructor(config) {
    this.config = config; this.events = new Map();
    this.levels = [{ height: 480, bitrate: 500000 }, { height: 720, bitrate: 1500000 }, { height: 1080, bitrate: 3000000 }];
    this.bandwidthEstimate = 2000000; this.liveSyncPosition = null;
    FakeHls.instances.push(this);
  }
  on(name, fn) { this.events.set(name, fn); }
  emit(name, data = {}) { this.events.get(name)?.(name, data); }
  attachMedia(video) { this.video = video; }
  loadSource() { queueMicrotask(() => this.emit('manifest')); }
  stopLoad() {}
  startLoad() {}
  destroy() { this.destroyed = true; }
  recoverMediaError() {}
  set currentLevel(_value) {}
}

function harness({ direct = false, clock } = {}) {
  FakeHls.instances = [];
  const video = new FakeVideo();
  const time = clock || { value: 100000 };
  const client = {
    source: async () => ({ streamUrl: 'https://cdn.example/live.m3u8', direct, kind: 'hls', capabilities: { maxTranscodeHeight: 1080 } }),
    size: () => ({ width: 0, height: 0 }), levels: () => [], rememberLevels: () => {}, rememberSize: () => {},
    codec: () => undefined, rememberCodec: () => {}, forgetCodec: () => {}, forgetSource: () => {},
    bandwidth: () => 2000000, rememberBandwidth: () => {}, conversionSource: async (_c, source) => source,
    acquire: async data => ({ requestId: data.requestId, streamUrl: '/api/compat/index.m3u8', maxHeight: 720, serverLimit: 1080, reused: false }),
    release: async () => {}, ping: async () => ({}), close: async () => {},
  };
  const states = [];
  const engine = new PlaybackEngine(video, {
    Hls: FakeHls, client, debounceMs: 5, now: () => time.value, onState: state => states.push(state),
  });
  return { engine, video, states, time };
}

test('relay sibuk: prefetch fragmen dimatikan, koneksi langsung tetap prefetch', async () => {
  const relayed = harness({ direct: false });
  try {
    relayed.engine.switch({ id: 'ch-a', name: 'A', url: 'https://media.example/a.m3u8', headers: {} }, {});
    await delay(30);
    assert.equal(FakeHls.instances[0].config.startFragPrefetch, false, 'relay bersama tidak boleh menggandakan permintaan fragmen');
  } finally { relayed.engine.dispose(); }

  const directRun = harness({ direct: true });
  try {
    directRun.engine.switch({ id: 'ch-b', name: 'B', url: 'https://media.example/b.m3u8', headers: {} }, {});
    await delay(30);
    assert.equal(FakeHls.instances[0].config.startFragPrefetch, true, 'jalur langsung tetap prefetch agar lancar');
  } finally { directRun.engine.dispose(); }
});

test('config buffer memulihkan segmen dengan cepat tanpa melebihi anggaran memori', () => {
  const cfg = bufferConfig('balanced');
  assert.equal(cfg.maxBufferSize, 16 * 1024 * 1024);
  assert.ok(cfg.fragLoadingMaxRetry >= 3, 'segmen gagal dicoba ulang cepat');
  assert.ok(cfg.fragLoadingRetryDelay <= 500, 'jeda coba ulang pendek');
  assert.equal(cfg.highBufferWatchdogPeriod, 1.5);
  assert.equal(bufferConfig('balanced', 0, { prefetch: false }).startFragPrefetch, false);
  assert.equal(bufferConfig('balanced', 0, { prefetch: true }).startFragPrefetch, true);
});

test('gambar yang tertinggal jauh dari tepi siaran dilompatkan agar tetap realtime', async () => {
  const { engine, video, states, time } = harness({ direct: true });
  try {
    engine.switch({ id: 'ch-live', name: 'Live', url: 'https://media.example/live.m3u8', headers: {} }, {});
    await delay(30);
    const hls = FakeHls.instances[0];
    video.play();
    video.dispatchEvent(new Event('playing'));
    assert.equal(video.paused, false);

    // 20 detik di belakang tepi siaran → harus menyusul.
    video.currentTime = 100;
    hls.liveSyncPosition = 120;
    time.value += 6000;
    engine.tick();
    assert.equal(video.currentTime, 120, 'posisi dilompatkan ke tepi siaran');
    assert.match(engine.state.notice || '', /realtime/i);
    assert.ok(states.length > 0);

    // Selisih kecil (di bawah ambang) tidak boleh mengganggu pemutaran.
    video.currentTime = 110;
    hls.liveSyncPosition = 118;
    time.value += 6000;
    engine.tick();
    assert.equal(video.currentTime, 110, 'selisih wajar tidak dilompatkan');
  } finally { engine.dispose(); }
});

test('diagnostik menyertakan jarak ke siaran langsung', async () => {
  const player = await readFile(new URL('../../src/components/Player.jsx', import.meta.url), 'utf8');
  assert.match(player, /\['Jarak ke siaran langsung'/, 'baris diagnostik jarak siaran langsung tersedia');
  const engine = await readFile(new URL('../../src/lib/playback-engine.js', import.meta.url), 'utf8');
  assert.match(engine, /liveLatency, bufferSeconds/, 'metrik liveLatency dikirim ke UI');
  assert.match(engine, /Menyusul siaran langsung agar tetap realtime/);
  // Kualitas eksplisit (mis. 720p) tidak boleh diturunkan otomatis.
  assert.match(engine, /const automaticQuality = normalizeQuality\(pipeline\.preferences\.quality\) === 'auto';/);
  assert.match(engine, /if \(networkLimited && !automaticQuality && !decoderLimited\) return false;/);
});
