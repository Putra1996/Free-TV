import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApplication } from '../../server.js';
import { extractRedirectUrl, inferCategory, parseM3U } from '../../lib/playlist.mjs';
import { createStaticBridgeHlsLoader, fetchPlaylistViaBridge, probeStreamViaBridge, resetRelayStateForTests, setCustomRelayUrl } from '../../src/lib/https-relay.js';
import { api } from '../../src/lib/library.js';
import { PlaybackClient, staticPlaybackFallback } from '../../src/lib/playback-client.js';
import { PlaybackEngine } from '../../src/lib/playback-engine.js';
import { setStaticHostForTests } from '../../src/lib/runtime.js';

test('parses KODIPROP DASH ClearKey (hex & JWK), EXTHTTP JSON headers, pipe headers, and granular categories', () => {
  const sample = [
    '#EXTM3U',
    '#KODIPROP:inputstream.adaptive.manifest_type=mpd',
    '#KODIPROP:inputstream.adaptive.license_type=org.w3.clearkey',
    '#KODIPROP:inputstream.adaptive.license_key=00112233445566778899aabbccddeeff:ffeeddccbbaa99887766554433221100',
    '#EXTHTTP:{"User-Agent":"OTT Navigator/1.7.1","Referer":"https://vidio.com/"}',
    '#EXTINF:-1 group-title="NASIONAL",Indosiar HD (VIDIO)',
    'https://stream.example/indosiar/manifest.mpd',
    '#EXTINF:-1 group-title="LIVE EVENT",TIMNAS VS JEPANG',
    'http://stream.example:8080/live/match1.m3u8|User-Agent=VLC%2F3.0&Referer=http://rajawebtv.my.id/&Origin=http://rajawebtv.my.id',
    '#EXTINF:-1 group-title="SPORTS",MOJI Proliga Bola Voli',
    '#KODIPROP:inputstream.adaptive.license_key={"keys":[{"kty":"oct","kid":"ABEiM0RVZneImaq7zN3u_w","k":"_-7dzLuqmYh3ZlVEMyIRAA"}]}',
    'https://stream.example/voli/index.mpd',
    '#EXTINF:-1 group-title="SPORTS",BWF Badminton World Tour HD',
    'https://stream.example/bwf/live.m3u8',
    '#EXTINF:-1 group-title="SPORTS",Premier League Football 1080p',
    'https://stream.example/epl/live.m3u8',
  ].join('\n');

  const parsed = parseM3U(sample);
  assert.equal(parsed.channels.length, 5);

  const indosiar = parsed.channels[0];
  assert.equal(indosiar.category, 'TV Indonesia');
  assert.equal(indosiar.streamKind, 'dash');
  assert.deepEqual(indosiar.drm, {
    type: 'clearkey',
    clearKeys: { '00112233445566778899aabbccddeeff': 'ffeeddccbbaa99887766554433221100' },
  });
  assert.equal(indosiar.headers['user-agent'], 'OTT Navigator/1.7.1');
  assert.equal(indosiar.headers.referer, 'https://vidio.com/');

  const liveMatch = parsed.channels[1];
  assert.equal(liveMatch.category, 'Live Event');
  assert.equal(liveMatch.url, 'http://stream.example:8080/live/match1.m3u8');
  assert.equal(liveMatch.headers['user-agent'], 'VLC/3.0');
  assert.equal(liveMatch.headers.referer, 'http://rajawebtv.my.id/');
  assert.equal(liveMatch.headers.origin, 'http://rajawebtv.my.id');

  const voli = parsed.channels[2];
  assert.equal(voli.category, 'Olahraga Voli');
  assert.equal(voli.streamKind, 'dash');
  assert.deepEqual(voli.drm?.clearKeys, {
    '00112233445566778899aabbccddeeff': 'ffeeddccbbaa99887766554433221100',
  });

  assert.equal(parsed.channels[3].category, 'Badminton');
  assert.equal(parsed.channels[4].category, 'Sepak Bola');
  assert.equal(inferCategory('RCTI HD (DETIK)', 'Uncategorized'), 'TV Indonesia');
  assert.equal(inferCategory('SCTV HD (DENSTV)', 'Entertainment'), 'TV Indonesia');
});

test('extractRedirectUrl unwraps meta-refresh and JS shortlink redirects', () => {
  const metaHtml = '<!doctype html><html><head><meta http-equiv="refresh" content="0; url=http://hometv.biz.id:80/playlist/free/m3u_plus"></head></html>';
  assert.equal(extractRedirectUrl(metaHtml, 'http://rajawebtv.my.id/go/free'), 'http://hometv.biz.id/playlist/free/m3u_plus');

  const jsHtml = '<script>window.location.replace("https://m3uextractor.kiki10kkii.workers.dev/free.m3u");</script>';
  assert.equal(extractRedirectUrl(jsHtml, 'http://rajawebtv.my.id/go/free'), 'https://m3uextractor.kiki10kkii.workers.dev/free.m3u');
});

test('HTTPS static page bridges HTTP playlists, shortlinks, HTTP streams, and HLS segments without Mixed-Content errors', async () => {
  const prevLocation = globalThis.location;
  globalThis.location = {
    protocol: 'https:',
    hostname: 'putra1996.github.io',
    pathname: '/Free-TV/',
    origin: 'https://putra1996.github.io',
  };
  setStaticHostForTests(true);
  setCustomRelayUrl('https://relay.example/?url=');

  try {
    // 1. staticPlaybackFallback NEVER throws HTTP-on-HTTPS mixed-content block anymore
    const playInfo = staticPlaybackFallback('/api/play', { url: 'http://hometv.biz.id:80/live/rcti.m3u8' });
    assert.equal(playInfo.kind, 'hls');
    assert.equal(playInfo.direct, true);
    assert.equal(playInfo.streamUrl, 'http://hometv.biz.id/live/rcti.m3u8');

    const dashInfo = staticPlaybackFallback('/api/play', { url: 'http://cdn.example/live/sctv.mpd' });
    assert.equal(dashInfo.kind, 'dash');

    // 2. HTTP shortlink -> HTTP playlist succeeds over HTTPS bridge
    const mockFetch = async url => {
      const targetStr = String(url);
      assert.equal(targetStr.startsWith('https://'), true, `All browser fetches on HTTPS page must use HTTPS, got: ${targetStr}`);
      if (targetStr.startsWith('https://rajawebtv.my.id/')) {
        throw new TypeError('Opportunistic HTTPS not supported on port 80 host');
      }
      const relayed = new URL(targetStr).searchParams.get('url');
      if (relayed === 'http://rajawebtv.my.id/go/free') {
        return new Response('<meta http-equiv="refresh" content="0;url=http://hometv.biz.id:80/playlist/user/m3u_plus">', { status: 200 });
      }
      if (relayed === 'http://hometv.biz.id/playlist/user/m3u_plus') {
        return new Response('#EXTM3U\n#EXTINF:-1 group-title="Indonesia",RCTI HD (DETIK)\nhttp://hometv.biz.id:8080/live/rcti/index.m3u8\n', { status: 200 });
      }
      if (relayed === 'http://hometv.biz.id:8080/live/rcti/index.m3u8') {
        return new Response('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4.0,\nseg-001.ts\n', { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
      }
      throw new Error(`Unexpected fetch URL: ${targetStr}`);
    };

    const bridgedPlaylist = await api('/api/playlist', { name: 'RajaWebTV', url: 'http://rajawebtv.my.id/go/free' }, undefined, mockFetch);
    assert.equal(bridgedPlaylist.channels.length, 1);
    assert.equal(bridgedPlaylist.channels[0].name, 'RCTI HD (DETIK)');
    assert.equal(bridgedPlaylist.channels[0].category, 'TV Indonesia');

    // 3. StaticBridgeHlsLoader bridges HTTP manifest over HTTPS while preserving upstreamUrl & stats reference
    const LoaderClass = createStaticBridgeHlsLoader(mockFetch);
    const loader = new LoaderClass();
    const initialStatsRef = loader.stats;
    const loaded = await new Promise((resolve, reject) => {
      loader.load(
        { url: 'http://hometv.biz.id:8080/live/rcti/index.m3u8', type: 'manifest', responseType: 'text' },
        {},
        {
          onSuccess: (response, stats) => resolve({ response, stats }),
          onError: err => reject(new Error(err.text)),
          onTimeout: () => reject(new Error('timeout')),
        },
      );
    });
    assert.equal(loader.stats, initialStatsRef, 'loader.stats reference must not be replaced after frag.stats assignment');
    assert.equal(loaded.stats, initialStatsRef);
    assert.ok(loaded.stats.loaded > 0);
    assert.equal(loaded.response.url, 'http://hometv.biz.id:8080/live/rcti/index.m3u8');
    assert.match(loaded.response.data, /seg-001\.ts/);
    assert.equal(new URL('seg-001.ts', loaded.response.url).href, 'http://hometv.biz.id:8080/live/rcti/seg-001.ts');

    // 4. Online / Offline stream probe over HTTPS bridge
    const onlineStatus = await probeStreamViaBridge('http://hometv.biz.id:8080/live/rcti/index.m3u8', { fetchImpl: mockFetch });
    assert.equal(onlineStatus, 'online');
    const offlineStatus = await probeStreamViaBridge('http://dead.example:8080/missing.m3u8', { fetchImpl: mockFetch });
    assert.equal(offlineStatus, 'offline');
  } finally {
    setCustomRelayUrl('');
    setStaticHostForTests(false);
    globalThis.location = prevLocation;
  }
});

test('POST /api/probe classifies live streams as online and dead/HTML responses as offline', async () => {
  const upstream = http.createServer((req, res) => {
    if (req.url === '/ok.m3u8') {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-TARGETDURATION:4\n');
      return;
    }
    if (req.url === '/ok.mpd') {
      res.writeHead(200, { 'content-type': 'application/dash+xml' });
      res.end('<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>');
      return;
    }
    if (req.url === '/html-error') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html><body>Stream Offline</body></html>');
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const upPort = upstream.address().port;

  const localRequest = rawUrl => new Promise((resolve, reject) => {
    http.get(rawUrl, response => {
      if (response.statusCode >= 400) {
        response.destroy();
        reject(Object.assign(new Error(`HTTP ${response.statusCode}`), { upstreamStatus: response.statusCode }));
        return;
      }
      resolve({ response, finalUrl: rawUrl });
    }).on('error', reject);
  });

  const service = createApplication({
    signingKey: 'probe-test-key',
    upstream: {
      requestPublic: localRequest,
      resolvePublicUrl: async rawUrl => ({ url: new URL(rawUrl) }),
    },
  });
  const server = http.createServer(service.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const apiBase = `http://127.0.0.1:${server.address().port}`;

  try {
    const res = await fetch(`${apiBase}/api/probe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        channels: [
          { id: 'ch-hls-ok', url: `http://127.0.0.1:${upPort}/ok.m3u8` },
          { id: 'ch-dash-ok', url: `http://127.0.0.1:${upPort}/ok.mpd` },
          { id: 'ch-html-bad', url: `http://127.0.0.1:${upPort}/html-error` },
          { id: 'ch-404-bad', url: `http://127.0.0.1:${upPort}/dead.m3u8` },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.results, {
      'ch-hls-ok': 'online',
      'ch-dash-ok': 'online',
      'ch-html-bad': 'offline',
      'ch-404-bad': 'offline',
    });
  } finally {
    await service.close();
    server.closeAllConnections();
    upstream.closeAllConnections();
    await Promise.all([
      new Promise(resolve => server.close(resolve)),
      new Promise(resolve => upstream.close(resolve)),
    ]);
  }
});

test('Android Chrome / Safari static playback switches immediately to native <video> HLS when direct CDN blocks CORS (Trans TV HD scenario)', async () => {
  const prevLocation = globalThis.location;
  globalThis.location = {
    protocol: 'https:',
    hostname: 'putra1996.github.io',
    pathname: '/Free-TV/',
    origin: 'https://putra1996.github.io',
  };
  setStaticHostForTests(true);
  resetRelayStateForTests();

  const transTvUrl = 'https://live.cnbcindonesia.com/transtv/smil:transtv.smil/playlist.m3u8';
  const relayCalls = [];
  const mockFetch = async url => {
    const str = String(url);
    if (str === transTvUrl) {
      throw new TypeError('Failed to fetch (CORS blocked by CDN)');
    }
    relayCalls.push(str);
    return new Response('#EXTM3U\n#EXTINF:4.0,\nseg1.ts\n', { status: 200 });
  };

  class MobileVideo extends EventTarget {
    constructor() {
      super();
      this.paused = true;
      this.currentTime = 0;
      this.videoWidth = 1280;
      this.videoHeight = 720;
      this.readyState = 3;
      this.volume = 0.8;
      this.muted = false;
      this.ended = false;
      this.buffered = { length: 0 };
      this.attributes = new Map();
      this.src = '';
    }
    setAttribute(k, v) { this.attributes.set(k, v); if (k === 'src') this.src = v; }
    getAttribute(k) { return this.attributes.get(k) ?? (k === 'src' ? this.src : undefined); }
    removeAttribute(k) { this.attributes.delete(k); if (k === 'src') this.src = ''; }
    canPlayType(mime) { return mime === 'application/vnd.apple.mpegurl' ? 'maybe' : ''; }
    load() {
      if (this.src === transTvUrl) {
        queueMicrotask(() => {
          this.dispatchEvent(new Event('loadedmetadata'));
          this.dispatchEvent(new Event('playing'));
        });
      }
    }
    play() { this.paused = false; this.dispatchEvent(new Event('play')); return Promise.resolve(); }
    pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
  }

  class RealLoaderDrivenHls {
    static Events = { MANIFEST_PARSED: 'manifest', LEVEL_LOADED: 'level', LEVEL_SWITCHED: 'switched', FRAG_BUFFERED: 'frag', ERROR: 'error' };
    static ErrorTypes = { MEDIA_ERROR: 'media', NETWORK_ERROR: 'network' };
    static isSupported() { return true; }
    constructor(config) { this.config = config; this.events = new Map(); this.levels = []; this.destroyed = false; }
    on(name, fn) { this.events.set(name, fn); }
    attachMedia() {}
    loadSource(url) {
      const Loader = this.config.loader;
      this.loader = new Loader(this.config);
      this.loader.load(
        { url, type: 'manifest', responseType: 'text' },
        this.config,
        {
          onSuccess: () => {},
          onError: err => this.events.get('error')?.('error', { fatal: true, type: 'network', response: err }),
          onTimeout: () => this.events.get('error')?.('error', { fatal: true, type: 'network' }),
        },
      );
    }
    stopLoad() { this.loader?.abort(); }
    destroy() { this.destroyed = true; this.loader?.destroy(); }
  }

  const video = new MobileVideo();
  const client = new PlaybackClient({ fetchImpl: mockFetch });
  const states = [];
  const engine = new PlaybackEngine(video, { Hls: RealLoaderDrivenHls, client, debounceMs: 0, onState: st => states.push(st) });

  try {
    engine.switch({ id: 'ch-transtv', name: 'Trans TV HD (720p)', url: transTvUrl, headers: {} }, { autoplay: true });
    await new Promise(resolve => setTimeout(resolve, 40));

    assert.equal(video.src, transTvUrl, 'Must hand over directly to native <video> HLS on CORS block');
    assert.equal(relayCalls.length, 0, 'Must NOT route live video through public CORS proxies when native HLS can play directly');
    assert.equal(engine.state.status, 'playing');
  } finally {
    engine.dispose();
    resetRelayStateForTests();
    setStaticHostForTests(false);
    globalThis.location = prevLocation;
  }
});

test('probeStreamViaBridge rejects plain-text proxy errors, JSON errors, and master manifests with dead child chunklists', async () => {
  resetRelayStateForTests();
  const mockFetch = async url => {
    const str = String(url);
    if (str === 'https://cdn.example/rate-limited.m3u8') {
      return new Response('Rate limit exceeded', { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    if (str === 'https://cdn.example/master-dead-child.m3u8') {
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\nchunklist_dead.m3u8\n', { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    }
    if (str === 'https://cdn.example/master-live-child.m3u8') {
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\nchunklist_live.m3u8\n', { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    }
    if (str === 'https://cdn.example/chunklist_live.m3u8') {
      return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg01.ts\n', { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    }
    return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain' } });
  };

  assert.equal(await probeStreamViaBridge('https://cdn.example/rate-limited.m3u8', { fetchImpl: mockFetch }), 'offline');
  assert.equal(await probeStreamViaBridge('https://cdn.example/master-dead-child.m3u8', { fetchImpl: mockFetch }), 'offline');
  assert.equal(await probeStreamViaBridge('https://cdn.example/master-live-child.m3u8', { fetchImpl: mockFetch }), 'online');
});

