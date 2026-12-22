import test from 'node:test';
import assert from 'node:assert/strict';
import { PlaybackEngine, applyHlsQuality, effectivePlaybackQuality } from '../../src/lib/playback-engine.js';

// Anggaran penyegaran playlist siaran bergulir (lihat refreshLivePlaylist).
const LIVE_PLAYLIST_REFRESH_LIMIT = 3;
import { normalizeSettings } from '../../lib/streaming.mjs';

const delay = (ms = 15) => new Promise(resolve => setTimeout(resolve, ms));
const channel = id => ({ id: `ch-${id}`, name: `Channel ${id}`, url: `https://media.example/${id}.m3u8`, headers: {} });
class FakeVideo extends EventTarget {
  constructor() { super(); this.paused = true; this.currentTime = 0; this.videoWidth = 1280; this.videoHeight = 720; this.readyState = 3; this.volume = 0.6; this.muted = false; this.ended = false; this.buffered = { length: 0 }; this.attributes = new Map(); }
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
  constructor(config) { this.config = config; this.events = new Map(); this.levels = [{ height: 480, bitrate: 500000 }, { height: 720, bitrate: 1500000 }, { height: 1080, bitrate: 3000000 }, { height: 2160, bitrate: 10000000 }]; this.bandwidthEstimate = 2000000; this.restarts = 0; this.flushes = 0; FakeHls.instances.push(this); }
  on(name, fn) { this.events.set(name, fn); }
  emit(name, data = {}) { this.events.get(name)?.(name, data); }
  attachMedia(video) { this.video = video; video.setAttribute('src', `blob:fake-${FakeHls.instances.length}`); }
  loadSource(url) { this.url = url; this.loads = (this.loads || 0) + 1; queueMicrotask(() => this.emit('manifest')); }
  stopLoad() { this.stopped = true; }
  startLoad() { this.restarts++; }
  destroy() { this.destroyed = true; }
  recoverMediaError() { this.recovered = true; }
  set currentLevel(_value) { this.flushes++; }
}
function makeClient() {
  const client = {
    calls: [], releases: [], profiles: new Map(), known: new Map(), acquisitions: [],
    source: async function (ch) { this.calls.push(ch.id); return { streamUrl: `/api/stream?test=${ch.id}`, kind: 'hls', capabilities: { maxTranscodeHeight: 1080 } }; },
    size: () => ({ width: 0, height: 0 }),
    levels: ch => client.known.get(ch.id) || [],
    rememberLevels: (ch, levels) => client.known.set(ch.id, levels),
    rememberSize: () => {},
    codec: ch => client.profiles.get(ch.id),
    rememberCodec: (ch, mode) => client.profiles.set(ch.id, mode),
    forgetCodec: ch => client.profiles.delete(ch.id),
    forgetSource: () => {}, bandwidth: () => 2000000, rememberBandwidth: () => {},
    conversionSource: async (_channel, source) => source,
    acquire: async data => { client.acquisitions.push(data); return { requestId: data.requestId, streamUrl: '/api/compat/test/index.m3u8', maxHeight: 720, serverLimit: 1080, reused: false }; },
    release: async (id, warm) => { client.releases.push({ id, warm }); },
    ping: async () => ({}), close: async () => { client.closed = true; },
  };
  return client;
}
function harness(options = {}) {
  FakeHls.instances = [];
  const video = new FakeVideo();
  const client = makeClient();
  const watched = [];
  const updates = [];
  const engine = new PlaybackEngine(video, { Hls: FakeHls, client, debounceMs: 5, onState: state => updates.push(state), onWatched: id => watched.push(id), ...options });
  return { engine, video, client, watched, updates };
}

test('rapid channel selections only open the final requested stream', async () => {
  const { engine, client } = harness();
  try {
    for (let i = 0; i < 50; i++) engine.switch(channel(i), {});
    await delay(40);
    assert.deepEqual(client.calls, ['ch-49']);
    assert.equal(engine.state.channelId, 'ch-49');
    assert.equal(FakeHls.instances.length, 1);
  } finally { engine.dispose(); }
});

test('an explicit stop releases the stream and play reconnects even when autoplay is off', async () => {
  const { engine, video, client } = harness();
  try {
    engine.switch(channel('one'), { autoplay: false }); await delay();
    const first = FakeHls.instances[0];
    assert.equal(video.paused, true);
    engine.stop();
    assert.equal(engine.state.status, 'stopped');
    assert.equal(engine.current, null);
    assert.equal(first.destroyed, true);
    assert.equal(video.getAttribute('src'), undefined);
    first.emit('error', { fatal: true, type: 'network', response: { code: 500 } });
    engine.onlineHandler();
    assert.equal(engine.state.status, 'stopped');
    assert.equal(client.calls.length, 1);
    engine.resume();
    // A concurrent settings update must not undo this explicit Play.
    engine.setPreferences({ autoplay: false, quality: '480' });
    await delay(30);
    assert.equal(client.calls.length, 2);
    assert.equal(video.paused, false);
    assert.equal(engine.intent.preferences.autoplay, false);
    assert.notEqual(engine.state.status, 'stopped');
    engine.switch(channel('one'), engine.intent.preferences, { force: true, reason: 'recovery' });
    await delay(30);
    assert.equal(video.paused, false);
  } finally { engine.dispose(); }
});

test('manual Play from ready survives recovery without enabling saved autoplay', async () => {
  const { engine, video } = harness();
  try {
    engine.switch(channel('one'), { autoplay: false }); await delay();
    assert.equal(video.paused, true);
    engine.resume();
    assert.equal(video.paused, false);
    engine.switch(channel('one'), engine.intent.preferences, { force: true, reason: 'recovery' });
    await delay(30);
    assert.equal(video.paused, false);
    assert.equal(engine.intent.preferences.autoplay, false);
  } finally { engine.dispose(); }
});

test('stopping while connecting prevents a late source from starting playback', async () => {
  const { engine, client } = harness();
  let resolveSource;
  client.source = () => new Promise(resolve => { resolveSource = resolve; });
  try {
    engine.switch(channel('one'), {}); await delay();
    engine.stop();
    resolveSource({ streamUrl: '/late.m3u8', kind: 'hls', capabilities: {} });
    await delay(30);
    assert.equal(engine.state.status, 'stopped');
    assert.equal(engine.current, null);
    assert.equal(FakeHls.instances.length, 0);
  } finally { engine.dispose(); }
});

test('late callbacks from the old channel cannot mutate the new player', async () => {
  const { engine, video, watched } = harness();
  try {
    engine.switch(channel('one'), {}); await delay();
    const old = FakeHls.instances[0];
    engine.switch(channel('two'), {}); await delay();
    old.emit('error', { fatal: true, type: 'network', response: { code: 404 } });
    old.emit('manifest');
    assert.equal(engine.state.channelId, 'ch-two');
    assert.notEqual(engine.state.status, 'error');
    video.dispatchEvent(new Event('playing'));
    assert.deepEqual(watched, ['ch-two']);
    assert.equal(old.destroyed, true);
  } finally { engine.dispose(); }
});

test('a late conversion response is released instead of attached after switching', async () => {
  const { engine, client } = harness();
  let resolve;
  client.profiles.set('ch-one', 'full');
  client.acquire = data => { client.acquisitions.push(data); return new Promise(done => { resolve = done; }); };
  try {
    engine.switch(channel('one'), {}); await delay();
    const id = client.acquisitions[0].requestId;
    engine.switch(channel('two'), {}); await delay();
    resolve({ requestId: id, streamUrl: '/old-channel.m3u8', maxHeight: 720 }); await delay();
    assert.equal(engine.state.channelId, 'ch-two');
    assert.ok(client.releases.some(item => item.id === id && item.warm === false));
    assert.equal(FakeHls.instances.at(-1).url.includes('ch-two'), true);
  } finally { engine.dispose(); }
});

test('quality changes preserve the media instance and never flush buffered content', async () => {
  const { engine, client, video } = harness();
  try {
    engine.switch(channel('one'), { adaptive: false, quality: '720' }); await delay();
    video.dispatchEvent(new Event('playing'));
    const hls = FakeHls.instances[0];
    const src = video.getAttribute('src');
    engine.setPreferences({ adaptive: false, quality: '2160' });
    assert.equal(hls.nextLoadLevel, 3);
    assert.equal(hls.flushes, 0);
    assert.equal(hls.destroyed, undefined);
    assert.equal(video.getAttribute('src'), src);
    assert.equal(client.calls.length, 1);
  } finally { engine.dispose(); }
});

test('volume and mute are not reset when changing channels', async () => {
  const { engine, video } = harness();
  try {
    engine.switch(channel('one'), { muted: false }); await delay();
    video.volume = 0.25; video.muted = true;
    engine.switch(channel('two'), { muted: false }); await delay();
    assert.equal(video.volume, 0.25);
    assert.equal(video.muted, true);
  } finally { engine.dispose(); }
});

test('only successful playback creates history and a codec profile', async () => {
  const { engine, client, watched, video } = harness();
  try {
    engine.switch(channel('one'), {}); await delay();
    assert.deepEqual(watched, []);
    assert.equal(client.profiles.size, 0);
    video.dispatchEvent(new Event('playing'));
    video.dispatchEvent(new Event('playing'));
    assert.deepEqual(watched, ['ch-one']);
    assert.equal(client.profiles.get('ch-one'), 'native');
  } finally { engine.dispose(); }
});

test('an unsupported video codec cannot be mistaken for successful native audio playback', async () => {
  let now = 1000;
  const { engine, video, client, watched } = harness({ now: () => now });
  client.source = async () => ({ streamUrl: 'https://media.example/one.m3u8', kind: 'hls', direct: true, capabilities: { transcoding: false } });
  video.videoWidth = 0; video.videoHeight = 0;
  video.canPlayType = type => type.includes('mpegurl') || type.includes('mpegURL') ? 'maybe' : '';
  try {
    engine.switch(channel('one'), {}); await delay();
    const hls = FakeHls.instances[0];
    const unsupported = { fatal: true, type: 'media', details: 'bufferAddCodecError', sourceBufferName: 'video', mimeType: 'video/mp4;codecs=hvc1.1.6.L93.B0', error: new Error('unsupported codec') };
    hls.emit('error', unsupported);
    assert.equal(hls.recovered, true);
    hls.emit('error', unsupported);
    assert.equal(engine.current.native, true);
    video.dispatchEvent(new Event('playing'));
    assert.equal(engine.state.status, 'buffering');
    assert.equal(engine.current.hasPlayed, false);
    assert.deepEqual(watched, []);
    assert.equal(client.profiles.size, 0);
    now += 10001; video.currentTime = 10; engine.tick();
    assert.equal(engine.state.status, 'error');
    assert.match(engine.state.error, /HEVC\/H\.265/);
    assert.match(engine.state.error, /Audio Saja/);
    assert.deepEqual(watched, []);
    assert.equal(client.profiles.size, 0);
  } finally { engine.dispose(); }
});

test('a native HLS decoder may still display a video rejected by MSE', async () => {
  let now = 1000;
  const { engine, video, client, watched } = harness({ now: () => now });
  client.source = async () => ({ streamUrl: 'https://media.example/one.m3u8', kind: 'hls', direct: true, capabilities: { transcoding: false } });
  video.videoWidth = 0; video.videoHeight = 0;
  video.canPlayType = type => type.includes('mpegurl') || type.includes('mpegURL') ? 'maybe' : '';
  try {
    engine.switch(channel('one'), {}); await delay();
    const hls = FakeHls.instances[0];
    const unsupported = { fatal: true, type: 'media', sourceBufferName: 'video', mimeType: 'video/mp4;codecs=hvc1.1.6.L93.B0' };
    hls.emit('error', unsupported);
    hls.emit('error', unsupported);
    video.dispatchEvent(new Event('playing'));
    assert.equal(engine.state.status, 'buffering');
    now += 3000; video.videoWidth = 1280; video.videoHeight = 720;
    video.dispatchEvent(new Event('resize'));
    assert.equal(engine.state.status, 'playing');
    assert.deepEqual(watched, ['ch-one']);
    assert.equal(client.profiles.get('ch-one'), 'native');
    now += 15000; video.currentTime = 18; engine.tick();
    assert.equal(engine.state.status, 'playing');
  } finally { engine.dispose(); }
});

test('a late video track revokes a premature audio-only codec profile', async () => {
  const { engine, video, client } = harness();
  video.videoWidth = 0; video.videoHeight = 0;
  try {
    engine.switch(channel('one'), {}); await delay();
    const hls = FakeHls.instances[0];
    hls.emit('codecs', { audio: { codec: 'mp4a.40.2' } });
    await video.play(); video.dispatchEvent(new Event('playing'));
    assert.equal(client.profiles.get('ch-one'), 'native');
    hls.emit('codecs', { video: { codec: 'hvc1.1.6.L93.B0' } });
    assert.equal(engine.state.status, 'buffering');
    assert.equal(engine.current.hasPlayed, false);
    assert.equal(client.profiles.has('ch-one'), false);
  } finally { engine.dispose(); }
});

test('a late video frame confirms playback and records the codec only once', async () => {
  let now = 1000;
  const { engine, video, client, watched } = harness({ now: () => now });
  video.videoWidth = 0; video.videoHeight = 0;
  try {
    engine.switch(channel('one'), {}); await delay();
    FakeHls.instances[0].emit('codecs', { video: { codec: 'avc1.4d401f' }, audio: { codec: 'mp4a.40.2' } });
    await video.play(); video.dispatchEvent(new Event('playing'));
    assert.equal(engine.state.status, 'buffering');
    assert.deepEqual(watched, []);
    now += 5000; video.currentTime = 5; engine.tick();
    video.videoWidth = 1280; video.videoHeight = 720;
    video.dispatchEvent(new Event('resize'));
    assert.equal(engine.state.status, 'playing');
    assert.deepEqual(watched, ['ch-one']);
    assert.equal(client.profiles.get('ch-one'), 'native');
    now += 15000; video.currentTime = 20; engine.tick();
    assert.equal(engine.state.status, 'playing');
    assert.deepEqual(watched, ['ch-one']);
  } finally { engine.dispose(); }
});

test('missing video triggers full conversion when a capable server is available', async () => {
  let now = 1000;
  const { engine, video, client, watched } = harness({ now: () => now });
  video.videoWidth = 0; video.videoHeight = 0;
  try {
    engine.switch(channel('one'), {}); await delay();
    FakeHls.instances[0].emit('codecs', { video: { codec: 'hvc1.1.6.L93.B0' } });
    await video.play(); video.dispatchEvent(new Event('playing'));
    now += 10001; video.currentTime = 10; engine.tick(); await delay(30);
    assert.equal(client.acquisitions.at(-1)?.mode, 'full');
    assert.equal(engine.current.mode, 'full');
    assert.deepEqual(watched, []);
    video.videoWidth = 1280; video.videoHeight = 720;
    video.dispatchEvent(new Event('playing'));
    assert.equal(engine.state.status, 'playing');
    assert.deepEqual(watched, ['ch-one']);
    assert.equal(client.profiles.get('ch-one'), 'full');
  } finally { engine.dispose(); }
});

test('a genuine audio-only HLS stream remains playable without video dimensions', async () => {
  let now = 1000;
  const { engine, video, client, watched } = harness({ now: () => now });
  video.videoWidth = 0; video.videoHeight = 0;
  try {
    engine.switch(channel('radio'), {}); await delay();
    FakeHls.instances[0].emit('codecs', { audio: { codec: 'mp4a.40.2' } });
    await video.play(); video.dispatchEvent(new Event('playing'));
    now += 12000; video.currentTime = 12; engine.tick();
    assert.equal(engine.state.status, 'playing');
    assert.equal(engine.current.expectedVideo, false);
    assert.deepEqual(watched, ['ch-radio']);
    assert.equal(client.profiles.get('ch-radio'), 'native');
  } finally { engine.dispose(); }
});

test('audio-only mode accepts audio without caching a failed video codec, and video mode rechecks it', async () => {
  let now = 1000;
  const { engine, video, client, watched } = harness({ now: () => now });
  video.videoWidth = 0; video.videoHeight = 0;
  try {
    engine.switch(channel('one'), {}); await delay();
    FakeHls.instances[0].emit('codecs', { video: { codec: 'hvc1.1.6.L93.B0' } });
    await video.play(); video.dispatchEvent(new Event('playing'));
    assert.equal(engine.state.status, 'buffering');
    engine.setAudioOnly(true);
    assert.equal(engine.state.status, 'playing');
    assert.deepEqual(watched, ['ch-one']);
    assert.equal(client.profiles.size, 0);
    now += 15000; video.currentTime = 15; engine.tick();
    assert.equal(engine.state.status, 'playing');
    engine.setAudioOnly(false);
    assert.equal(engine.state.status, 'buffering');
    video.videoWidth = 1280; video.videoHeight = 720;
    video.dispatchEvent(new Event('resize'));
    assert.equal(engine.state.status, 'playing');
    assert.deepEqual(watched, ['ch-one']);
    assert.equal(client.profiles.get('ch-one'), 'native');
  } finally { engine.dispose(); }
});

test('the missing-video watchdog waits while paused and starts again on resume', async () => {
  let now = 1000;
  const { engine, video, client } = harness({ now: () => now });
  client.source = async () => ({ streamUrl: '/api/stream?test=one', kind: 'hls', capabilities: { transcoding: false } });
  video.videoWidth = 0; video.videoHeight = 0;
  try {
    engine.switch(channel('one'), {}); await delay();
    const hls = FakeHls.instances[0];
    hls.emit('codecs', { video: { codec: 'avc1.4d401f' } });
    await video.play(); video.dispatchEvent(new Event('playing'));
    now += 8000; video.currentTime = 8; engine.tick();
    video.pause(); now += 30000; engine.tick();
    assert.equal(engine.state.status, 'buffering');
    assert.equal(hls.recovered, undefined);
    await video.play(); video.dispatchEvent(new Event('playing'));
    now += 10001; video.currentTime = 18; engine.tick();
    assert.equal(hls.recovered, true);
    assert.equal(engine.state.status, 'recovering');
  } finally { engine.dispose(); }
});

test('authorization and missing-source failures do not trigger conversion or retry loops', async () => {
  const { engine, client } = harness();
  try {
    engine.switch(channel('one'), {}); await delay();
    FakeHls.instances[0].emit('error', { fatal: true, type: 'network', response: { code: 403 } });
    assert.equal(engine.state.status, 'error');
    assert.equal(client.acquisitions.length, 0);
    assert.equal(FakeHls.instances[0].restarts, 0);
  } finally { engine.dispose(); }
});

test('a rejected HLS level is surfaced immediately for server failover, even when nonfatal', async () => {
  const { engine, client } = harness();
  try {
    engine.switch(channel('one'), {}); await delay();
    const hls = FakeHls.instances[0];
    hls.emit('error', { fatal: false, type: 'network', response: { code: 422, text: 'Siaran dibatasi hak siar.' } });
    assert.equal(engine.state.status, 'error');
    assert.match(engine.state.error, /hak siar/i);
    assert.equal(hls.restarts, 0);
    assert.equal(hls.destroyed, true);
    assert.equal(client.acquisitions.length, 0);
  } finally { engine.dispose(); }
});

test('actual media progress clears a stale recovery overlay without a new playing event', async () => {
  const { engine, video } = harness();
  try {
    engine.switch(channel('one'), {}); await delay();
    video.dispatchEvent(new Event('playing'));
    FakeHls.instances[0].emit('error', { fatal: true, type: 'network', response: { code: 503 } });
    assert.equal(engine.state.status, 'recovering');
    video.currentTime = 1;
    engine.tick();
    assert.equal(engine.state.status, 'playing');
  } finally { engine.dispose(); }
});

test('a continuous stall has a bounded recovery budget', async () => {
  let time = 1000;
  const { engine, video } = harness({ now: () => time });
  try {
    engine.switch(channel('one'), {}); await delay();
    video.dispatchEvent(new Event('playing'));
    engine.tick();
    for (let i = 0; i < 4; i++) { time += 10000; engine.tick(); }
    assert.equal(engine.state.status, 'error');
    assert.match(engine.state.error, /tersendat/);
    assert.equal(engine.intent.context.metrics.recoveries, 3);
  } finally { engine.dispose(); }
});

test('destroy stops requests, media instances, timers and owner sessions', async () => {
  const { engine, client } = harness();
  engine.switch(channel('one'), {}); await delay();
  const hls = FakeHls.instances[0];
  engine.dispose();
  assert.equal(hls.destroyed, true);
  assert.equal(client.closed, true);
  const before = engine.state;
  hls.emit('manifest');
  engine.tick();
  assert.equal(engine.state, before);
});

test('diagnostic exports never contain stream URLs, signatures or session IDs', async () => {
  const { engine } = harness();
  try {
    engine.switch(channel('one'), {}); await delay();
    const json = JSON.stringify(engine.diagnostics());
    assert.equal(json.includes('https://'), false);
    assert.equal(json.includes('/api/stream'), false);
    assert.equal(json.includes('signature'), false);
  } finally { engine.dispose(); }
});

test('an explicit quality pins the HLS level without a destructive setter', () => {
  const hls = new FakeHls({});
  const plan = applyHlsQuality(hls, normalizeSettings({ quality: '1080', adaptive: true }));
  assert.equal(plan.index, 2);
  assert.equal(hls.autoLevelCapping, 2);
  assert.equal(hls.nextLoadLevel, 2, 'chosen resolution is loaded, not left to ABR');
  assert.equal(hls.flushes, 0);

  const auto = new FakeHls({});
  applyHlsQuality(auto, normalizeSettings({ quality: 'auto', adaptive: true }));
  assert.equal(auto.nextLoadLevel, -1, 'auto still hands control back to ABR');
});

test('720p is honoured on a 360p/720p source like Kompas TV instead of sticking at 360p', () => {
  const hls = new FakeHls({});
  hls.levels = [
    { height: 360, width: 640, bitrate: 705720 },
    { height: 720, width: 1280, bitrate: 2749198 },
  ];
  const plan = applyHlsQuality(hls, normalizeSettings({ quality: '720', adaptive: true }), true, 800000);
  assert.equal(plan.index, 1);
  assert.equal(plan.selectedHeight, 720);
  assert.equal(hls.autoLevelCapping, 1);
  assert.equal(hls.nextLoadLevel, 1);
  assert.equal(hls.startLevel, 1, 'the first fragment already uses 720p');

  const auto = new FakeHls({});
  auto.levels = hls.levels;
  applyHlsQuality(auto, normalizeSettings({ quality: 'auto', adaptive: true }), true, 800000);
  assert.equal(auto.nextLoadLevel, -1);
  assert.equal(auto.autoLevelCapping, -1, 'auto keeps every variant available');

  const fixed = new FakeHls({});
  fixed.levels = hls.levels;
  applyHlsQuality(fixed, normalizeSettings({ quality: '480', adaptive: false }), true, 800000);
  assert.equal(fixed.nextLoadLevel, 0);
  assert.equal(fixed.startLevel, 0);
});

test('an HLS manifest with no levels does not select a nonexistent start level', () => {
  const hls = new FakeHls({});
  hls.levels = [];
  applyHlsQuality(hls, normalizeSettings({ quality: 'auto' }), true);
  assert.equal(hls.startLevel, -1);
  assert.equal(hls.nextLoadLevel, -1);
});

test('temporary performance limits never rewrite the requested quality', () => {
  const preferences = normalizeSettings({ quality: '1080', adaptive: true });
  assert.equal(effectivePlaybackQuality(preferences, { performanceCap: 720 }), '720');
  assert.equal(preferences.quality, '1080');
  assert.equal(effectivePlaybackQuality({ ...preferences, adaptive: false }, { performanceCap: 720 }), '1080');
});

test('native frame-pressure adaptation selects a lower rendition without a new player', async () => {
  let now = 1000;
  let frames = 0;
  let dropped = 0;
  const { engine, video, client } = harness({ now: () => now });
  video.videoWidth = 3840; video.videoHeight = 2160;
  video.getVideoPlaybackQuality = () => ({ totalVideoFrames: frames, droppedVideoFrames: dropped });
  try {
    engine.switch(channel('one'), { quality: '2160', adaptive: true }); await delay();
    video.dispatchEvent(new Event('playing')); engine.tick();
    now += 7000; frames = 180; dropped = 100; video.currentTime = 7; engine.tick();
    assert.equal(engine.intent.preferences.quality, '2160');
    assert.equal(engine.intent.context.performanceCap, 1080);
    assert.equal(engine.intent.context.metrics.adaptiveChanges, 1);
    assert.equal(FakeHls.instances[0].autoLevelCapping, 2);
    assert.equal(FakeHls.instances[0].flushes, 0);
    assert.equal(client.acquisitions.length, 0);
  } finally { engine.dispose(); }
});

test('healthy real-time conversion is not lowered solely by compositor frame drops', async () => {
  let now = 1000;
  let frames = 0;
  let dropped = 0;
  const { engine, video, client } = harness({ now: () => now });
  client.profiles.set('ch-one', 'full');
  video.videoHeight = 1080;
  video.getVideoPlaybackQuality = () => ({ totalVideoFrames: frames, droppedVideoFrames: dropped });
  try {
    engine.switch(channel('one'), { quality: '1080', adaptive: true }); await delay();
    video.dispatchEvent(new Event('playing')); engine.tick();
    now += 7000; frames = 180; dropped = 90; video.currentTime = 7; engine.tick();
    assert.equal(client.acquisitions.length, 1);
    assert.equal(engine.intent.context.metrics.adaptiveChanges, 0);
  } finally { engine.dispose(); }
});

test('fixed quality never downgrades automatically under frame pressure', async () => {
  let now = 1000;
  let frames = 0;
  let dropped = 0;
  const { engine, video, client } = harness({ now: () => now });
  client.profiles.set('ch-one', 'full');
  video.videoHeight = 1080;
  video.getVideoPlaybackQuality = () => ({ totalVideoFrames: frames, droppedVideoFrames: dropped });
  try {
    engine.switch(channel('one'), { quality: '1080', adaptive: false }); await delay();
    video.dispatchEvent(new Event('playing')); engine.tick();
    now += 7000; frames = 180; dropped = 100; video.currentTime = 7; engine.tick();
    assert.equal(client.acquisitions.length, 1);
    assert.equal(engine.intent.preferences.quality, '1080');
    assert.equal(engine.intent.context.metrics.adaptiveChanges, 0);
  } finally { engine.dispose(); }
});

test('adaptive conversion can reduce its output and fixed mode restores the target', async () => {
  let now = 1000;
  let frames = 0;
  let dropped = 0;
  const { engine, video, client } = harness({ now: () => now });
  client.profiles.set('ch-one', 'full');
  video.videoHeight = 1080;
  video.getVideoPlaybackQuality = () => ({ totalVideoFrames: frames, droppedVideoFrames: dropped });
  try {
    engine.switch(channel('one'), { quality: '1080', adaptive: true }); await delay();
    video.dispatchEvent(new Event('playing')); engine.tick();
    now += 7000; frames = 180; dropped = 100; video.currentTime = 3; engine.tick();
    await delay(30);
    assert.equal(client.acquisitions.at(-1).quality, '720');
    assert.equal(engine.intent.preferences.quality, '1080');
    engine.setPreferences({ quality: '1080', adaptive: false }); await delay(30);
    assert.equal(client.acquisitions.at(-1).quality, '1080');
    assert.equal(engine.intent.preferences.quality, '1080');
  } finally { engine.dispose(); }
});

test('an explicit quality sets the manual HLS level so ABR cannot revert it', () => {
  // hls.js keeps ABR in charge while no manual level is set; assigning
  // `nextLoadLevel` alone lets it switch 720p back to 360p on the next segment.
  const real = levels => ({ levels, config: {}, autoLevelCapping: -1, nextLoadLevel: -1, loadLevel: -1, flushes: 0 });
  const kompas = [
    { height: 360, width: 640, bitrate: 705720 },
    { height: 720, width: 1280, bitrate: 2749198 },
  ];

  const hls = real(kompas);
  applyHlsQuality(hls, normalizeSettings({ quality: '720', adaptive: true }));
  assert.equal(hls.loadLevel, 1, '720p is pinned as the manual level');
  assert.equal(hls.autoLevelCapping, 1);
  assert.equal(hls.flushes, 0);

  const auto = real(kompas);
  applyHlsQuality(auto, normalizeSettings({ quality: 'auto', adaptive: true }));
  assert.equal(auto.loadLevel, -1, 'auto returns control to ABR');
  assert.equal(auto.autoLevelCapping, -1);
});

test('a temporary adaptive cap is lifted once the buffer recovers', () => {
  const { engine } = harness();
  try {
    const hls = new FakeHls({});
    hls.levels = [
      { height: 360, width: 640, bitrate: 705720 },
      { height: 720, width: 1280, bitrate: 2749198 },
    ];
    const pipeline = {
      hls,
      channel: channel('one'),
      preferences: normalizeSettings({ quality: '720', adaptive: true }),
      context: { performanceCap: 360, lastAdaptiveAt: 1000, metrics: { adaptiveChanges: 1 } },
      performanceProbe: { at: 1 },
    };

    assert.equal(engine.restoreAdaptedQuality({ ...pipeline, context: { ...pipeline.context, lastAdaptiveAt: 29500 } }, 30000, { bufferSeconds: 1 }), false, 'a starved buffer keeps the cap');
    assert.equal(engine.restoreAdaptedQuality(pipeline, 5000, { bufferSeconds: 8 }), false, 'the crisis must be at least 20 seconds old');

    assert.equal(engine.restoreAdaptedQuality(pipeline, 30000, { bufferSeconds: 8 }), true);
    assert.equal(pipeline.context.performanceCap, null);
    assert.equal(hls.nextLoadLevel, 1, 'the viewer’s 720p preference is applied again');
    assert.equal(pipeline.context.restores, 1);

    assert.equal(engine.restoreAdaptedQuality({ ...pipeline, context: { ...pipeline.context, performanceCap: 360 } }, 90000, { bufferSeconds: 8 }), true);
    assert.equal(engine.restoreAdaptedQuality({ ...pipeline, context: { ...pipeline.context, performanceCap: 360, restores: 2 } }, 120000, { bufferSeconds: 8 }), false, 'restores are capped so it cannot flap forever');
  } finally { engine.dispose(); }
});

test('segmen siaran langsung yang kedaluwarsa (404) menyegarkan playlist, bukan mematikan siaran', async () => {
  const { engine } = harness();
  try {
    engine.switch(channel('sctv'), {});
    await delay(30);
    const hls = FakeHls.instances[0];
    assert.ok(hls, 'hls.js dipakai untuk sumber HLS');

    // Segmen rolling play-list sudah lewat jendela: 404 pada fragLoadError.
    hls.emit('error', { fatal: true, type: 'network', details: 'fragLoadError', response: { code: 404 } });
    assert.notEqual(engine.state.status, 'error', 'siaran tidak boleh langsung dimatikan');
    assert.equal(engine.state.status, 'recovering');
    assert.match(engine.state.notice, /muat ulang playlist/i);

    await delay(600);
    assert.ok(hls.restarts > 0, 'playlist diminta ulang dan disetel ke live edge');
    assert.equal(FakeHls.instances.length, 1, 'percobaan pertama cukup tanpa membangun ulang pipeline');
  } finally { engine.dispose(); }
});

test('pembatasan sementara penyedia (403) juga disegarkan dan pesannya jujur', async () => {
  const { engine } = harness();
  try {
    engine.switch(channel('sctv'), {});
    await delay(30);
    const hls = FakeHls.instances[0];
    hls.emit('error', { fatal: true, type: 'network', details: 'fragLoadError', response: { code: 403 } });
    assert.equal(engine.state.status, 'recovering');
    assert.match(engine.state.notice, /membatasi \(403\)/);
    assert.notEqual(engine.state.status, 'error');
  } finally { engine.dispose(); }
});

test('penyegaran playlist dibatasi, lalu berakhir pada error jujur untuk server yang benar-benar mati', async () => {
  const { engine } = harness();
  try {
    engine.switch(channel('sctv'), {});
    await delay(30);
    for (let i = 0; i < LIVE_PLAYLIST_REFRESH_LIMIT; i++) {
      const hls = FakeHls.instances.at(-1);
      hls.emit('error', { fatal: true, type: 'network', details: 'fragLoadError', response: { code: 404 } });
      assert.notEqual(engine.state.status, 'error', `percobaan ${i + 1} masih dipulihkan`);
      await delay(60);
    }
    const stalling = FakeHls.instances.at(-1);
    stalling.emit('error', { fatal: true, type: 'network', details: 'fragLoadError', response: { code: 404 } });
    assert.equal(engine.state.status, 'error', 'setelah anggaran habis barulah siaran dinyatakan gagal');
  } finally { engine.dispose(); }
});

test('penyegaran playlist hanya untuk kegagalan segmen setelah manifest terbaca', () => {
  const { engine } = harness();
  try {
    const pipeline = { source: { kind: 'hls' }, hls: new FakeHls({}), manifestParsed: false, hasPlayed: false, timers: new Set() };
    // Belum ada manifest/putar: bukan playlist bergulir.
    assert.equal(engine.refreshLivePlaylist(pipeline, { details: 'fragLoadError', response: { code: 404 } }, 404), false);
    // Kegagalan playlist (bukan segmen) tetap menjadi urusan failover server.
    pipeline.manifestParsed = true;
    assert.equal(engine.refreshLivePlaylist(pipeline, { details: 'levelLoadError', response: { code: 403 } }, 403), false);
    // DASH tidak pernah memakai jalur ini.
    assert.equal(engine.refreshLivePlaylist({ ...pipeline, source: { kind: 'dash' } }, { details: 'fragLoadError', response: { code: 404 } }, 404), false);
    // Segmen basi pada siaran yang sudah jalan: dipulihkan.
    assert.equal(engine.refreshLivePlaylist(pipeline, { details: 'fragLoadError', response: { code: 404 } }, 404), true);
  } finally { engine.dispose(); }
});

test('anggaran pemulihan habis: pipeline dibangun ulang sekali, lalu gagal jujur (tidak diam di 3/3)', async () => {
  const { engine } = harness();
  try {
    engine.switch(channel('sctv'), {});
    await delay(30);
    const pipeline = engine.current;
    pipeline.manifestParsed = true;
    const now = engine.now();
    pipeline.context.recoveryTimes = [now, now, now];
    engine.networkFailure(pipeline, { details: 'fragLoadError', response: { code: 0 } });
    await delay(80);
    assert.notEqual(engine.state.status, 'error', 'tidak langsung dimatikan');
    assert.equal(FakeHls.instances.length, 2, 'satu pembangunan ulang penuh dengan sesi baru');
    engine.networkFailure(engine.current, { details: 'fragLoadError', response: { code: 0 } });
    await delay(80);
    assert.equal(engine.state.status, 'error', 'berakhir pada pesan yang punya tombol coba lagi');
    assert.match(engine.state.error, /Coba lagi|server lain/i);
  } finally { engine.dispose(); }
});

test('segmen basi berulang tidak membongkar pemutar yang sedang berjalan (tanpa reload)', async () => {
  const { engine } = harness();
  try {
    engine.switch(channel('dens'), {});
    await delay(30);
    const hls = FakeHls.instances[0];
    assert.ok(hls, 'hls.js dipakai untuk sumber HLS');
    // Siaran sudah tampil: jangan sampai segmen kedaluwarsa me-reset pemutar.
    engine.current.hasPlayed = true;
    engine.emit({ status: 'playing' });

    hls.emit('error', { fatal: true, type: 'network', details: 'fragLoadError', response: { code: 404 } });
    assert.equal(engine.state.status, 'playing', 'status tidak turun ke recovering saat gambar masih jalan');
    await delay(600);
    assert.equal(FakeHls.instances.length, 1, 'percobaan pertama hanya menyetel ulang ke live edge');
    assert.ok(hls.restarts > 0, 'startLoad(-1) dipakai untuk lompat ke live edge');

    hls.emit('error', { fatal: true, type: 'network', details: 'fragLoadError', response: { code: 404 } });
    await delay(900);
    assert.equal(FakeHls.instances.length, 1, 'percobaan berikutnya membaca ulang manifest pada pemutar yang sama');
    assert.ok(hls.loads >= 1, 'loadSource dipakai tanpa membangun ulang pipeline');
    assert.notEqual(engine.state.status, 'error');
  } finally { engine.dispose(); }
});

test('estimasi bitrate awal dibatasi agar fragmen pertama tidak raksasa', async () => {
  const { engine, client } = harness();
  try {
    client.bandwidth = () => 8000000;
    engine.switch(channel('warm'), {});
    await delay(40);
    const hls = FakeHls.instances.at(-1);
    assert.equal(hls.config.abrEwmaDefaultEstimate, 1200000, 'estimasi awal dibatasi 1,2 Mbps walau pernah terukur 8 Mbps');
  } finally { engine.dispose(); }

  const low = harness();
  try {
    low.client.bandwidth = () => 400000;
    low.engine.switch(channel('low'), {});
    await delay(40);
    assert.equal(FakeHls.instances.at(-1).config.abrEwmaDefaultEstimate, 400000, 'estimasi rendah tidak dinaikkan');
  } finally { low.engine.dispose(); }
});

test('kembali dari latar belakang tidak memicu pemulihan palsu', async () => {
  const listeners = new Map();
  globalThis.document = {
    hidden: false,
    visibilityState: 'visible',
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: type => listeners.delete(type),
  };
  let now = 1000;
  const { engine, video, updates } = harness({ now: () => now });
  try {
    engine.switch(channel('bg'), {});
    await delay(25);
    await video.play();
    video.dispatchEvent(new Event('playing'));
    assert.equal(engine.state.status, 'playing');
    assert.equal(video.paused, false);
    engine.tick(); // tick pertama menyamakan penanda waktu media

    // Tiga puluh detik di latar belakang, lalu aplikasi dibuka kembali.
    globalThis.document.hidden = true;
    now += 30000;
    engine.tick();
    assert.equal(engine.state.status, 'playing', 'tidak ada pemulihan saat aplikasi tersembunyi');

    globalThis.document.hidden = false;
    listeners.get('visibilitychange')?.();
    now += 600;
    engine.tick();
    assert.equal(engine.state.status, 'playing');
    assert.equal(updates.some(state => state.status === 'recovering'), false, 'kembali dari latar belakang tidak boleh terlihat seperti tersendat');
  } finally { engine.dispose(); delete globalThis.document; }
});
