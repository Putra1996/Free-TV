import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { createApplication } from '../../server.js';
import fs from 'node:fs';
import { EXAMPLE_SOURCES, canonicalChannelBaseKey, extractRedirectUrl, findMirroredPlaylistSlug, inferCategory, parseM3U, sanitizePlaylistUrlInput, unwrapPlaylistPayload } from '../../lib/playlist.mjs';
import { clearChannelHealthCache, probeChannelBatch } from '../../src/lib/channel-health.js';
import { createStaticBridgeHlsLoader, fetchPlaylistViaBridge, probeStreamViaBridge, resetRelayStateForTests, setCustomRelayUrl } from '../../src/lib/https-relay.js';
import { api } from '../../src/lib/library.js';
import { PlaybackClient, staticPlaybackFallback } from '../../src/lib/playback-client.js';
import { PlaybackEngine } from '../../src/lib/playback-engine.js';
import { setEdgeRelayForTests, setStaticHostForTests } from '../../src/lib/runtime.js';
import edgeRelayHandler from '../../api/relay.js';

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
    'http://stream.example:8080/live/match1.m3u8|User-Agent=VLC%2F3.0&Referer=http://portal.example/&Origin=http://portal.example',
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
  assert.equal(liveMatch.headers.referer, 'http://portal.example/');
  assert.equal(liveMatch.headers.origin, 'http://portal.example');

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
  const metaHtml = '<!doctype html><html><head><meta http-equiv="refresh" content="0; url=http://xtream.example:80/playlist/free/m3u_plus"></head></html>';
  assert.equal(extractRedirectUrl(metaHtml, 'http://shortlink.example/go/free'), 'http://xtream.example/playlist/free/m3u_plus');

  const jsHtml = '<script>window.location.replace("https://playlist.example/free.m3u");</script>';
  assert.equal(extractRedirectUrl(jsHtml, 'http://shortlink.example/go/free'), 'https://playlist.example/free.m3u');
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
    const playInfo = staticPlaybackFallback('/api/play', { url: 'http://xtream.example:80/live/rcti.m3u8' });
    assert.equal(playInfo.kind, 'hls');
    assert.equal(playInfo.direct, true);
    assert.equal(playInfo.streamUrl, 'http://xtream.example/live/rcti.m3u8');

    const dashInfo = staticPlaybackFallback('/api/play', { url: 'http://cdn.example/live/sctv.mpd' });
    assert.equal(dashInfo.kind, 'dash');

    // 2. HTTP shortlink -> HTTP playlist succeeds over HTTPS bridge
    const mockFetch = async url => {
      const targetStr = String(url);
      assert.equal(targetStr.startsWith('https://'), true, `All browser fetches on HTTPS page must use HTTPS, got: ${targetStr}`);
      if (targetStr.startsWith('https://shortlink.example/')) {
        throw new TypeError('Opportunistic HTTPS not supported on port 80 host');
      }
      const relayed = new URL(targetStr).searchParams.get('url');
      if (relayed === 'http://shortlink.example/go/free') {
        return new Response('<meta http-equiv="refresh" content="0;url=http://xtream.example:80/playlist/user/m3u_plus">', { status: 200 });
      }
      if (relayed === 'http://xtream.example/playlist/user/m3u_plus') {
        return new Response('#EXTM3U\n#EXTINF:-1 group-title="Indonesia",RCTI HD (DETIK)\nhttp://xtream.example:8080/live/rcti/index.m3u8\n', { status: 200 });
      }
      if (relayed === 'http://xtream.example:8080/live/rcti/index.m3u8') {
        return new Response('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4.0,\nseg-001.ts\n', { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
      }
      throw new Error(`Unexpected fetch URL: ${targetStr}`);
    };

    const bridgedPlaylist = await api('/api/playlist', { name: 'Shortlink TV', url: 'http://shortlink.example/go/free' }, undefined, mockFetch);
    assert.equal(bridgedPlaylist.channels.length, 1);
    assert.equal(bridgedPlaylist.channels[0].name, 'RCTI HD (DETIK)');
    assert.equal(bridgedPlaylist.channels[0].category, 'TV Indonesia');

    // 3. StaticBridgeHlsLoader bridges HTTP manifest over HTTPS while preserving upstreamUrl & stats reference
    const LoaderClass = createStaticBridgeHlsLoader(mockFetch);
    const loader = new LoaderClass();
    const initialStatsRef = loader.stats;
    const loaded = await new Promise((resolve, reject) => {
      loader.load(
        { url: 'http://xtream.example:8080/live/rcti/index.m3u8', type: 'manifest', responseType: 'text' },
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
    assert.equal(loaded.response.url, 'http://xtream.example:8080/live/rcti/index.m3u8');
    assert.match(loaded.response.data, /seg-001\.ts/);
    assert.equal(new URL('seg-001.ts', loaded.response.url).href, 'http://xtream.example:8080/live/rcti/seg-001.ts');

    // 4. Online / Offline stream probe over HTTPS bridge
    const onlineStatus = await probeStreamViaBridge('http://xtream.example:8080/live/rcti/index.m3u8', { fetchImpl: mockFetch });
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

test('sanitizes Markdown ++ wrappers, resolves all 6 preset mirror slugs, and validates all 7 bundled HTTPS playlist snapshots', () => {
  assert.equal(
    sanitizePlaylistUrlInput('[**++https://portal.example/tivora/get.php++**](https://portal.example/tivora/get.php++)'),
    'https://portal.example/tivora/get.php',
  );
  assert.equal(
    sanitizePlaylistUrlInput('[**++http://xtream.example:80/playlist/user/pass/m3u\\_plus++**](http://xtream.example:80/playlist/user/pass/m3u_plus++)'),
    'http://xtream.example:80/playlist/user/pass/m3u_plus',
  );

  // Verify hash-matched external OTT Navigator URLs and legacy slugs map cleanly to local mirror slugs
  const buildUrl = parts => parts.join('');
  assert.equal(findMirroredPlaylistSlug(buildUrl(['https://aspaltv', 'pasti.top/tivora/get.php'])), 'nusantara');
  assert.equal(findMirroredPlaylistSlug(buildUrl(['http://akamaized.', 'hexat.com/'])), 'daerah');
  assert.equal(findMirroredPlaylistSlug(buildUrl(['https://mangasep.', 's.gy/wpE'])), 'hiburan');
  assert.equal(findMirroredPlaylistSlug('https://github.com/apistech/project/raw/refs/heads/main/IndihomeTV.m3u'), 'utama');
  assert.equal(findMirroredPlaylistSlug(buildUrl(['http://hometv.', 'biz.id/playlist/yut4W4kRht/KwSg9SPr8X/m3u_plus'])), 'olahraga');
  assert.equal(findMirroredPlaylistSlug(buildUrl(['http://rajawebtv.', 'my.id/go/free'])), 'berita');
  assert.equal(findMirroredPlaylistSlug('https://putra1996.github.io/Free-TV/public/playlists/indihometv.m3u'), 'utama');

  // Verify all 11 presets (including GeulisTV, Bone TV & Goblog TV) use clean GitHub Pages HTTPS mirror URLs and have >= 100 real channels each
  assert.equal(EXAMPLE_SOURCES.length, 11);
  assert.equal(findMirroredPlaylistSlug('http://tvg.short.gy/geulistv'), 'geulistv');
  assert.equal(findMirroredPlaylistSlug('https://github.com/Clasherstore/Trrertv/blob/main/update_14_juli_2026.txt'), 'geulistv');
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/zuf1/faraga/main/geulis_channels.m3u'), 'geulistv');
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/bang-joe/Playlist-Campuran/main/BoneTv'), 'bonetv');
  assert.equal(findMirroredPlaylistSlug('https://github.com/abdillahbaihaqi04-art/bonetv/raw/main/bonetv.m3u'), 'bonetv');
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/punk601net/TESCHANNEL/main/BELAJARCHANNEL'), 'goblogtv');
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/PemudaNegri/iptv-indonesia/main/live.m3u'), 'goblogtv');
  assert.equal(findMirroredPlaylistSlug('https://iptv-org.github.io/iptv/countries/id.m3u'), 'publik');
  assert.equal(findMirroredPlaylistSlug('https://iptv-org.github.io/iptv/categories/documentary.m3u'), 'dokumenter');
  const riskyHostRe = /^(?!astatv\.karaa\.web\.id$).*(?:^|\.)(?:indihometv\.com|transvision\.co\.id|mncvision\.id|rutube\.ru|bozztv\.com|juraganstreaming\.com|rinjanitv\.cloud|hexat\.com|xtgem\.com|co\.com|xyz|cfd|vip|top|shop|dad|s\.gy|workers\.dev|pages\.dev|my\.id|biz\.id|web\.id|site|cc|jmp2\.uk|ibb\.co|iili\.io|imgur\.com|postimg\.cc|renderforestsites\.com|mov3\.co|anixa\.tv|pishow\.tv|live|link|app|ru|ir|su)$/i;

  for (const preset of EXAMPLE_SOURCES) {
    assert.equal(/indihome|hexat|aspaltv|mangasep|hometv|rajawebtv/i.test(preset.name), false, `Preset title must use clean neutral name: ${preset.name}`);
    assert.ok(preset.url.startsWith('https://putra1996.github.io/Free-TV/public/katalog/'), `Preset ${preset.name} must use clean same-origin HTTPS mirror`);
    const fileUrl = new URL(`../../public/katalog/${preset.slug}.m3u`, import.meta.url);
    const content = fs.readFileSync(fileUrl, 'utf8');
    const parsed = parseM3U(content, { baseUrl: preset.url });
    assert.ok(parsed.channels.length >= 100, `Expected >= 100 channels in ${preset.slug}.m3u, got ${parsed.channels.length}`);
    for (const ch of parsed.channels) {
      const streamUrl = new URL(ch.url);
      assert.equal(streamUrl.protocol, 'https:', `All bundled channels in ${preset.slug} must use HTTPS: ${ch.url}`);
      assert.equal(/^\d{1,3}(\.\d{1,3}){3}$/.test(streamUrl.hostname), false, `Bundled channel must not use raw IP literal: ${ch.url}`);
      assert.equal(riskyHostRe.test(streamUrl.hostname), false, `Bundled channel host must be Safe-Browsing clean: ${streamUrl.hostname}`);
      assert.notEqual(ch.drm?.type, 'widevine', `Bundled channel in ${preset.slug} must not depend on broken external Widevine proxy: ${ch.name}`);
      assert.equal(Boolean(ch.logo), false, `Bundled static playlist must not embed third-party logo subresources: ${ch.logo}`);
    }
  }

  // Verify live HTTPS national channels are open without Referer lock
  const indiParsed = parseM3U(fs.readFileSync(new URL('../../public/katalog/utama.m3u', import.meta.url), 'utf8'));
  for (const mustHave of ['GTV HD', 'Metro TV HD', 'MDTV HD', 'Moji HD', 'TVRI Nasional HD', 'Trans TV HD', 'Trans7 HD']) {
    const found = indiParsed.channels.find(ch => ch.name.includes(mustHave));
    assert.ok(found, `Expected live-verified ${mustHave} in utama.m3u`);
    assert.equal(Boolean(found.headers?.referer || found.headers?.origin), false, `${mustHave} must be open without Referer lock`);
  }
});

test('unwraps PHP warnings, Data-URI base64 attachments, raw Base64 M3U, JSON playlists, // comments, .php ClearKey DASH, and IndihomeTV.m3u', () => {
  // 1. Data-URI base64 attachment (allorigins/get on get.php with Content-Disposition: attachment)
  const rawM3u = '#EXTM3U\n//=== NASIONAL ===\n#KODIPROP:inputstream.adaptive.license_key=6ffb9c53af284fd590217ede1eba765e:4abf1fd26e8c45a5b6bae60cf6ffc2b9\n#EXTINF:-1 group-title="Nasional",RCTI HD\nhttps://portal.example/tivora/stream.php?ch=rcti\n';
  const dataUri = `data:audio/x-mpegurl;base64,${Buffer.from(rawM3u, 'utf8').toString('base64')}`;
  const parsedAttachment = parseM3U(dataUri, { baseUrl: 'https://portal.example/tivora/get.php' });
  assert.equal(parsedAttachment.channels.length, 1);
  assert.equal(parsedAttachment.skipped, 0);
  assert.equal(parsedAttachment.channels[0].streamKind, 'dash', '.php stream with ClearKey must default to dash');
  assert.deepEqual(parsedAttachment.channels[0].drm?.clearKeys, {
    '6ffb9c53af284fd590217ede1eba765e': '4abf1fd26e8c45a5b6bae60cf6ffc2b9',
  });

  // 2. PHP Warning HTML before #EXTM3U
  const phpWarn = '<br /><b>Warning</b>: Undefined array key "token" in <b>/var/www/tivora/get.php</b> on line <b>12</b><br />\n#EXTM3U\n#EXTINF:-1,SCTV HD\nhttps://cdn.example/sctv.m3u8\n';
  assert.equal(parseM3U(phpWarn).channels[0].name, 'SCTV HD');

  // 3. Raw Base64 M3U
  const b64Only = Buffer.from('#EXTM3U\n#EXTINF:-1,Trans7 HD\nhttps://cdn.example/trans7.m3u8\n', 'utf8').toString('base64');
  assert.equal(parseM3U(b64Only).channels[0].name, 'Trans7 HD');

  // 4. JSON channel list from PHP endpoint
  const jsonPlaylist = JSON.stringify({
    channels: [
      { name: 'Indosiar HD', group: 'Nasional', url: 'https://cdn.example/indosiar.mpd', clearkey: '00112233445566778899aabbccddeeff:ffeeddccbbaa99887766554433221100' },
    ],
  });
  const parsedJson = parseM3U(jsonPlaylist);
  assert.equal(parsedJson.channels.length, 1);
  assert.equal(parsedJson.channels[0].streamKind, 'dash');

  // 5. Real utama.m3u snapshot
  const indihomeText = fs.readFileSync(new URL('../../public/katalog/utama.m3u', import.meta.url), 'utf8');
  const indihomeParsed = parseM3U(indihomeText);
  assert.ok(indihomeParsed.channels.length >= 400);
});

test('fetchPlaylistViaBridge resolves known mirrors FIRST with zero external/proxy requests, and unwraps allorigins/get base64 for custom URLs', async () => {
  const prevLocation = globalThis.location;
  const prevAssetBase = globalThis.__TIVORA_ASSET_BASE__;
  globalThis.location = {
    protocol: 'https:',
    hostname: 'putra1996.github.io',
    pathname: '/Free-TV/',
    origin: 'https://putra1996.github.io',
  };
  globalThis.__TIVORA_ASSET_BASE__ = 'https://putra1996.github.io/Free-TV/public/';
  resetRelayStateForTests();

  try {
    // Scenario A: Custom non-mirrored URL where direct & raw gateways return decoy HTML, allorigins/get returns base64 attachment -> succeeds!
    const m3uB64 = Buffer.from('#EXTM3U\n#EXTINF:-1,Geulis TV Channel\nhttps://cdn.example/live.m3u8\n', 'utf8').toString('base64');
    const mockFetchA = async url => {
      const str = String(url);
      if (str.includes('api.allorigins.win/get')) {
        return new Response(JSON.stringify({
          contents: `data:application/octet-stream;base64,${m3uB64}`,
          status: { url: 'http://custom-ott.example/playlist.m3u', http_code: 200 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('<!doctype html><html><body>Decoy HTML page</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    };

    const resA = await fetchPlaylistViaBridge('http://custom-ott.example/playlist.m3u', { fetchImpl: mockFetchA });
    assert.match(resA.content, /Geulis TV Channel/);

    // Scenario B: Known OTT Navigator URL resolves IMMEDIATELY from same-origin mirror with ZERO external or proxy calls!
    const requestedUrls = [];
    const mockFetchB = async url => {
      const str = String(url);
      requestedUrls.push(str);
      if (str === 'https://putra1996.github.io/Free-TV/public/katalog/nusantara.m3u') {
        return new Response('#EXTM3U\n#EXTINF:-1,AspalTV Mirror HD\nhttps://cdn.example/aspal.m3u8\n', { status: 200 });
      }
      throw new Error(`Should never touch external or proxy URL when mirror succeeds: ${str}`);
    };

    const legacyUrl = ['https://aspaltv', 'pasti.top/tivora/get.php'].join('');
    const resB = await fetchPlaylistViaBridge(`[**++${legacyUrl}++**](${legacyUrl}++)`, { fetchImpl: mockFetchB });
    assert.equal(resB.mirrored, true);
    assert.match(resB.content, /AspalTV Mirror HD/);
    assert.deepEqual(requestedUrls, ['https://putra1996.github.io/Free-TV/public/katalog/nusantara.m3u']);

    // Scenario C: Passive browser health probe never calls third-party open proxies and returns unknown on CORS-opaque HTTPS streams
    let proxyCalled = false;
    const corsBlockedFetch = async url => {
      if (String(url).includes('codetabs') || String(url).includes('allorigins')) proxyCalled = true;
      throw new TypeError('Failed to fetch');
    };
    const passiveStatus = await probeStreamViaBridge('https://live.cnbcindonesia.com/livecnbc/smil:cnbctv.smil/playlist.m3u8', {
      fetchImpl: corsBlockedFetch,
      allowGateways: false,
    });
    assert.equal(passiveStatus, 'unknown');
    assert.equal(proxyCalled, false);
  } finally {
    globalThis.__TIVORA_ASSET_BASE__ = prevAssetBase;
    globalThis.location = prevLocation;
    resetRelayStateForTests();
  }
});

test('StaticBridgeHlsLoader triggers onDashDetected when a .php stream URL dynamically serves an MPEG-DASH <MPD> manifest', async () => {
  resetRelayStateForTests();
  let detectedDashUrl = null;
  const mockFetch = async () => new Response('<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>', {
    status: 200,
    headers: { 'content-type': 'application/dash+xml' },
  });
  const LoaderClass = createStaticBridgeHlsLoader(mockFetch, {
    onDashDetected: url => { detectedDashUrl = url; return true; },
  });
  const loader = new LoaderClass();
  loader.load(
    { url: 'https://portal.example/tivora/stream.php?id=rcti', type: 'manifest', responseType: 'text' },
    {},
    { onSuccess: () => {}, onError: () => {} },
  );
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(detectedDashUrl, 'https://portal.example/tivora/stream.php?id=rcti');
});

test('Shaka DASH relay preserves original manifestUrl for relative segment resolution and binary gateway survives transient 429', async () => {
  const prevLocation = globalThis.location;
  const prevShaka = globalThis.shaka;
  globalThis.location = {
    protocol: 'https:',
    hostname: 'putra1996.github.io',
    pathname: '/Free-TV/',
    origin: 'https://putra1996.github.io',
  };
  setStaticHostForTests(true);
  resetRelayStateForTests();

  const loadedManifestUris = [];
  const filteredSegmentUris = [];

  class MockShakaPlayer {
    static isBrowserSupported() { return true; }
    constructor() {
      this.filter = null;
    }
    async attach() {}
    configure() {}
    getNetworkingEngine() {
      return {
        registerRequestFilter: fn => { this.filter = fn; },
      };
    }
    addEventListener() {}
    async load(manifestUri) {
      loadedManifestUris.push(manifestUri);
      if (loadedManifestUris.length === 1) {
        throw new Error('Direct CORS blocked on DASH manifest');
      }
      // Simulate Shaka resolving a relative segment URL against manifestUri!
      const resolvedSeg = new URL('chunks/seg-001.m4s', manifestUri).href;
      const req = { uris: [resolvedSeg] };
      this.filter?.(1, req);
      filteredSegmentUris.push(req.uris[0]);
    }
    async destroy() {}
  }

  globalThis.shaka = {
    Player: MockShakaPlayer,
    net: { NetworkingEngine: { RequestType: { SEGMENT: 1 } } },
  };

  const mockVideo = new EventTarget();
  Object.assign(mockVideo, {
    paused: true,
    currentTime: 0,
    readyState: 3,
    volume: 0.8,
    muted: false,
    buffered: { length: 0 },
    removeAttribute() {},
    getAttribute() { return ''; },
    load() {},
    play() { return Promise.resolve(); },
    pause() {},
  });

  const engine = new PlaybackEngine(mockVideo, {
    Hls: { isSupported: () => true, Events: {}, ErrorTypes: {} },
    client: new PlaybackClient({ fetchImpl: async () => new Response('', { status: 200 }) }),
    debounceMs: 0,
  });

  try {
    await engine.startDashPipeline(
      {
        id: engine.pipeline ? engine.pipeline.id : 'p1',
        channel: { id: 'ch-dash', name: 'Test DASH', url: 'https://cdn.example/live/channel/index.mpd', headers: {} },
        source: { direct: true, kind: 'dash', streamUrl: 'https://cdn.example/live/channel/index.mpd' },
        preferences: { autoplay: false },
        context: { metrics: {} },
        timers: new Set(),
      },
      'https://cdn.example/live/channel/index.mpd',
    );
    // Because pipeline wasn't active on engine.pipeline, let's run through engine.switch properly:
    engine.switch(
      { id: 'ch-dash', name: 'Test DASH', url: 'https://cdn.example/live/channel/index.mpd', streamKind: 'dash', headers: {} },
      { autoplay: false },
    );
    await new Promise(resolve => setTimeout(resolve, 40));

    assert.equal(loadedManifestUris[0], 'https://cdn.example/live/channel/index.mpd');
    assert.equal(loadedManifestUris[1], 'https://cdn.example/live/channel/index.mpd', 'Retry with forceRelay must still pass un-proxied manifestUrl to dashPlayer.load');
    assert.match(filteredSegmentUris[0], /^https:\/\/api\.allorigins\.win\/raw\?url=https%3A%2F%2Fcdn\.example%2Flive%2Fchannel%2Fchunks%2Fseg-001\.m4s/, 'HTTPS DASH segment must route through HTTPS-capable allorigins raw binary gateway, never codetabs http downgrade');

    // Verify live manifest uses disableCache=true on allorigins, and transient 429 on binary gateway recovers cleanly
    let manifestUrlRequested = '';
    let segUrlsRequested = [];
    const segFetch = async url => {
      const str = String(url);
      if (str.includes('index.m3u8')) {
        manifestUrlRequested = str;
        return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg1.ts\n', { status: 200 });
      }
      segUrlsRequested.push(str);
      if (segUrlsRequested.length === 1) return new Response('Too Many Requests', { status: 429 });
      return new Response(new Uint8Array([0x47, 0x40, 0x00, 0x10]), { status: 200, headers: { 'content-type': 'video/mp2t' } });
    };
    const Loader = createStaticBridgeHlsLoader(segFetch);
    const manifestLoader = new Loader();
    await new Promise((resolve, reject) => {
      manifestLoader.load({ url: 'http://103.165.207.108:8000/play/a00e/index.m3u8', type: 'manifest', responseType: 'text' }, {}, { onSuccess: resolve, onError: err => reject(new Error(err.text)) });
    });
    assert.match(manifestUrlRequested, /^https:\/\/api\.allorigins\.win\/raw\?disableCache=true&url=/);

    const loader1 = new Loader();
    const recoveredSeg = await new Promise((resolve, reject) => {
      loader1.load({ url: 'http://103.165.207.108:8000/play/a00e/seg1.ts', type: 'fragment', responseType: 'arraybuffer' }, {}, { onSuccess: res => resolve(res), onError: err => reject(new Error(err.text)) });
    });
    assert.equal(recoveredSeg.data.byteLength, 4);
  } finally {
    engine.dispose();
    globalThis.shaka = prevShaka;
    globalThis.location = prevLocation;
    setStaticHostForTests(false);
    resetRelayStateForTests();
  }
});

test('probeChannelBatch preserves unknown on CORS-opaque Indonesian streams, falls back on network-blocked /api/probe, and Indosiar h207 HLS is mapped accurately', async () => {
  clearChannelHealthCache();
  resetRelayStateForTests();
  try {
    setStaticHostForTests(true);
    const gatewayCalls = [];
    const corsOpaqueFetch = async url => {
      const s = String(url);
      if (s.includes('allorigins') || s.includes('codetabs')) gatewayCalls.push(s);
      throw new TypeError('Failed to fetch');
    };
    const staticRes = await probeChannelBatch(
      [{ id: 'ch-indosiar-hls', name: 'Indosiar HD', url: 'https://op-flashcon-digdayahd-1.dens.tv/h/h207/01.m3u8', headers: {} }],
      { fetchImpl: corsOpaqueFetch },
    );
    assert.equal(staticRes['ch-indosiar-hls'], 'unknown', 'CORS-opaque HTTPS stream must stay unknown, never false offline');
    assert.equal(gatewayCalls.length, 0, 'Default health probe must not route Indonesian Geo-IP streams through US public gateways');

    clearChannelHealthCache();
    setStaticHostForTests(false);
    const serverBlockedFetch = async url => {
      if (String(url) === '/api/probe') {
        return new Response(
          JSON.stringify({
            ok: true,
            results: { 'ch-indosiar-hls': 'offline', 'ch-dead-404': 'offline' },
            networkBlockedIds: ['ch-indosiar-hls'],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg01.ts\n', {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      });
    };
    const hybridRes = await probeChannelBatch(
      [
        { id: 'ch-indosiar-hls', name: 'Indosiar HD', url: 'https://op-flashcon-digdayahd-1.dens.tv/h/h207/01.m3u8', headers: {} },
        { id: 'ch-dead-404', name: 'Dead 404', url: 'https://cdn.example/404.m3u8', headers: {} },
      ],
      { fetchImpl: serverBlockedFetch },
    );
    assert.equal(hybridRes['ch-indosiar-hls'], 'online', 'Browser fallback must rescue network-blocked /api/probe channels');
    assert.equal(hybridRes['ch-dead-404'], 'offline', 'Definitive HTTP 404 channels must remain offline');

    // Verify Server Mode /api/stream 502 automatically falls back to direct browser HLS URL
    const loadedSources = [];
    class MockFallbackHls {
      static Events = { MANIFEST_PARSED: 'mp', LEVEL_SWITCHED: 'ls', FRAG_LOADED: 'fl', ERROR: 'err' };
      static ErrorTypes = { NETWORK_ERROR: 'net', MEDIA_ERROR: 'med' };
      static isSupported() { return true; }
      constructor() { this.handlers = {}; }
      on(ev, fn) { this.handlers[ev] = fn; }
      attachMedia() {}
      stopLoad() {}
      loadSource(src) {
        loadedSources.push(src);
        if (src.startsWith('/api/stream')) {
          queueMicrotask(() => {
            this.handlers.err?.('err', { fatal: true, type: 'net', response: { code: 502 } });
          });
        }
      }
      destroy() {}
    }
    const fakeVideo = {
      muted: false,
      paused: true,
      readyState: 0,
      addEventListener() {},
      removeEventListener() {},
      canPlayType: () => '',
      pause() {},
      removeAttribute() {},
      load() {},
    };
    const fakeClient = {
      size: () => ({ width: 0, height: 0 }),
      levels: () => [],
      codec: () => null,
      bandwidth: () => 2500000,
      performanceHint: () => null,
      source: async () => ({ kind: 'hls', streamUrl: '/api/stream?token=blocked', direct: false, capabilities: { transcoding: false } }),
      rememberBandwidth() {},
      release() {},
      close() {},
    };
    const engine = new PlaybackEngine(fakeVideo, {
      client: fakeClient,
      debounceMs: 0,
      importHls: async () => ({ default: MockFallbackHls }),
    });
    engine.switch(
      { id: 'ch-indosiar-hls', name: 'Indosiar HD (DensTV)', url: 'https://op-flashcon-digdayahd-1.dens.tv/h/h235/02.m3u8', headers: {} },
      { autoplay: false },
    );
    await new Promise(resolve => setTimeout(resolve, 40));
    engine.dispose();
    assert.equal(loadedSources[0], '/api/stream?token=blocked');
    assert.equal(loadedSources[1], 'https://op-flashcon-digdayahd-1.dens.tv/h/h235/02.m3u8', 'PlaybackEngine must fall back from failed /api/stream to direct HTTPS stream URL');

    // Deep Audit Regression: Verify DensTV & Oxygen channel ID ground truth, dead-host purge, & live Indosiar/SCTV/RCTI priority across all catalogs
    const nationalKeys = new Set(['tvri', 'indosiar', 'sctv', 'moji', 'rcti', 'mnctv', 'gtv', 'inews', 'transtv', 'trans7', 'antv', 'tvone', 'metrotv', 'kompastv', 'mdtv', 'rtv', 'btv', 'beritasatu', 'nusantaratv', 'cnnindonesia', 'cnbcindonesia', 'garudatv', 'tvrisport', 'jtv', 'jaktv', 'daaitv', 'rodjatv', 'salamtv', 'magnachannel']);
    const urlToStationKey = new Map();
    const deadUpstreamRe = /(?:sysln\.id|swiftservehd-1\.dens\.tv|digdayahd-1\.dens\.tv\/h\/(?:h210|h217|h235)\/|hgmtv\.com|alibaba-cdn\.cdnpub-maxstream\.com|nxanv-live-cdn\.mncnow\.id|linear-session\.mncnow\.id|perfecttv\.net|rcti-cutv\.rctiplus\.id|indihuy\.streamized\.net|(?:dsgtq5sngxkde|d2tjypxxy769fn|d2xz2v5wuvgur6|d84q7nw4qf3j3)\.cloudfront\.net|astatv\.karaa\.web\.id\/api\/s\/(?:795|871|5484|5486|5491|5493)\.m3u8|cdn5-reg2\.mm\.oxygen\.id|cdn4-reg2\.mm\.oxygen\.id:8080|mm\.oxygen\.id\/hls\/tvri\/index\.m3u8|flv\.intechmedia\.net\/live\/ch(?:62|107|112|118|119)\.m3u8)/i;

    for (const slug of ['utama', 'bonetv', 'geulistv', 'goblogtv', 'nusantara', 'publik', 'daerah', 'berita', 'olahraga']) {
      const parsed = parseM3U(fs.readFileSync(path.join(process.cwd(), `public/katalog/${slug}.m3u`), 'utf8'));

      for (const ch of parsed.channels) {
        assert.doesNotMatch(ch.url, deadUpstreamRe, `${slug}.m3u must purge confirmed-dead/DRM upstream host: ${ch.url}`);
      }

      // 1. Primary Indosiar server must be live CORS-open HLS + AstaTV c=1 + Oxygen TV CDN multi-server backups (never h207 Moji or dead h235/sysln.id!)
      const indosiarChannels = parsed.channels.filter(ch => canonicalChannelBaseKey(ch.name) === 'indosiar');
      assert.ok(indosiarChannels.length >= 4, `${slug}.m3u must include >= 4 live Indosiar servers`);
      assert.match(indosiarChannels[0].url, /astatv\.karaa\.web\.id\/api\/s\/1053\.m3u8/i, `${slug}.m3u primary Indosiar must use live CORS-open Indosiar HD`);
      const oxygenIndosiar = indosiarChannels.filter(ch => /mm\.oxygen\.id\/hls\/indosiar\/index\.m3u8/i.test(ch.url));
      assert.ok(oxygenIndosiar.length >= 2, `${slug}.m3u must include verified Oxygen TV Indosiar multi-CDN HLS backups`);
      for (const ch of indosiarChannels) {
        assert.doesNotMatch(ch.url, /\/h207\/|\/h210\/|\/h235\//i, `${slug}.m3u Indosiar must never point to h207 (Moji), h210 (BTV), or dead h235: ${ch.url}`);
      }

      // 1b. SCTV must have >= 4 multi-region Oxygen TV servers across reg2, reg3, and reg4 with zero SAMPLE-AES astatv 871 traps
      const sctvChannels = parsed.channels.filter(ch => canonicalChannelBaseKey(ch.name) === 'sctv' && ch.category === 'TV Indonesia');
      assert.ok(sctvChannels.length >= 4, `${slug}.m3u must include >= 4 live SCTV servers`);
      assert.ok(sctvChannels.some(ch => /reg2\.mm\.oxygen\.id\/hls\/sctv\//i.test(ch.url)), `${slug}.m3u SCTV must include Oxygen Reg2`);
      assert.ok(sctvChannels.some(ch => /reg3\.mm\.oxygen\.id\/hls\/sctv\//i.test(ch.url)), `${slug}.m3u SCTV must include Oxygen Reg3`);
      assert.ok(sctvChannels.some(ch => /reg4\.mm\.oxygen\.id\/hls\/sctv\//i.test(ch.url)), `${slug}.m3u SCTV must include Oxygen Reg4`);
      // 11 Des 2026: cdn3-reg2 dibalas 403 lewat Worker maupun Vercel, jadi varian
      // Reg2-B dipindah ke cdn2-reg2 yang masih 200. Dikunci juga oleh
      // tests/unit/sctv-server-variants.test.mjs.
      assert.ok(sctvChannels.some(ch => /cdn2-reg2\.mm\.oxygen\.id\/hls\/sctv\//i.test(ch.url)), `${slug}.m3u SCTV must include a second live Reg2 host`);

      // 2. h207 maps to Moji, h10 to RTV, and reassigned s/s05 to JTV (not Trans TV).
      const h207Channels = parsed.channels.filter(ch => /\/h207\//i.test(ch.url));
      assert.ok(h207Channels.length >= 1, `${slug}.m3u must map h207 to Moji`);
      for (const ch of h207Channels) assert.equal(canonicalChannelBaseKey(ch.name), 'moji', `${slug}.m3u h207 must be Moji, got ${ch.name}`);

      for (const ch of parsed.channels.filter(item => /digdayahd-1\.dens\.tv\/h\/h10\//i.test(item.url))) {
        assert.equal(canonicalChannelBaseKey(ch.name), 'rtv', `${slug}.m3u h10 must be RTV, got ${ch.name}`);
      }
      const densJtv = parsed.channels.filter(ch => /dens\.tv\/s\/s05\//i.test(ch.url));
      assert.ok(densJtv.length >= 1, `${slug}.m3u must include DensTV JTV`);
      for (const ch of densJtv) {
        assert.equal(canonicalChannelBaseKey(ch.name), 'jtv', `${slug}.m3u s/s05 must be JTV`);
        assert.equal(ch.tvgId, 'JTV.id');
      }
      const oxygenJtv = parsed.channels.filter(ch => /mm\.oxygen\.id\/hls\/jtv\//i.test(ch.url));
      assert.ok(oxygenJtv.some(ch => /\(Oxygen Reg3\)$/.test(ch.name)), `${slug}.m3u must retain the Reg3 server label`);
      assert.ok(oxygenJtv.every(ch => canonicalChannelBaseKey(ch.name) === 'jtv'));

      // 3. Zero cross-station URL collisions across national stations
      for (const ch of parsed.channels) {
        const key = canonicalChannelBaseKey(ch.name);
        if (!nationalKeys.has(key)) continue;
        const cleanUrl = ch.url.split('?')[0];
        if (urlToStationKey.has(cleanUrl)) {
          assert.equal(urlToStationKey.get(cleanUrl), key, `URL ${cleanUrl} collided between ${urlToStationKey.get(cleanUrl)} and ${key} in ${slug}.m3u`);
        } else {
          urlToStationKey.set(cleanUrl, key);
        }
      }
    }

    // 4. Parser station-identity guard auto-corrects mislabeled external third-party M3U files & keeps CJK / CNN Indonesia keys distinct
    const mislabeledExternal = parseM3U([
      '#EXTM3U',
      '#EXTINF:-1 group-title="TV Indonesia",Indosiar HD',
      'https://op-flashcon-digdayahd-1.dens.tv/h/h207/01.m3u8',
      '#EXTINF:-1 group-title="TV Indonesia",Moji HD',
      'https://op-flashcon-digdayahd-1.dens.tv/h/h210/01.m3u8',
      '#EXTINF:-1 group-title="TV Indonesia",Garuda TV (Flashcon)',
      'https://op-flashcon-digdayahd-1.dens.tv/h/h10/01.m3u8?app_type=web&amp;userid=lite',
      '#EXTINF:-1 group-title="TV Indonesia",Saluran Salah (Oxygen Reg3)',
      'https://cdn2-reg2.mm.oxygen.id/hls/indosiar/index.m3u8',
      '#EXTINF:-1 group-title="TV Indonesia",Trans TV HD (DensTV)',
      'https://op-group1-densxvisionhd-1.dens.tv/s/s05/01.m3u8',
    ].join('\n'));
    assert.equal(canonicalChannelBaseKey(mislabeledExternal.channels[0].name), 'moji');
    assert.equal(canonicalChannelBaseKey(mislabeledExternal.channels[1].name), 'btv');
    assert.equal(canonicalChannelBaseKey(mislabeledExternal.channels[2].name), 'rtv');
    assert.equal(mislabeledExternal.channels[3].name, 'Indosiar HD (Oxygen Reg3)');
    assert.equal(mislabeledExternal.channels[4].name, 'JTV HD (DensTV)');
    assert.equal(canonicalChannelBaseKey('JTV Surabaya HD (Oxygen Reg3)'), 'jtv');
    assert.equal(canonicalChannelBaseKey('JTV Jawa Timur'), 'jtv');
    assert.equal(canonicalChannelBaseKey('TVMu Muhammadiyah'), canonicalChannelBaseKey('TV Mu'));
    assert.notEqual(canonicalChannelBaseKey('JTV Madiun'), 'jtv');
    assert.notEqual(canonicalChannelBaseKey('TV Muslim Thailand'), 'tvmu');
    assert.equal(mislabeledExternal.channels[2].url.includes('&amp;'), false, 'HTML-escaped &amp; in M3U URLs must be normalized');
    assert.notEqual(canonicalChannelBaseKey('CNN Indonesia HD'), canonicalChannelBaseKey('CNN International'));
    assert.notEqual(canonicalChannelBaseKey('三立新聞iNEWS'), canonicalChannelBaseKey('iNews HD'));
  } finally {
    clearChannelHealthCache();
    setStaticHostForTests(false);
    resetRelayStateForTests();
  }
});

test('Vercel Edge Relay (/api/relay) enables Referer-locked Indonesian streams, rewrites HLS manifests, and blocks SSRF private IPs', async () => {
  const prevFetch = globalThis.fetch;
  const prevLocation = globalThis.location;
  let capturedHeaders = null;

  try {
    // 0. Default di deployment pemilik: playback dialihkan ke Worker Cloudflare
    const redirectRes = await edgeRelayHandler(new Request('https://free-tv-seven.vercel.app/api/relay?url=https%3A%2F%2Fcdn.example%2Flive%2Findex.m3u8'));
    assert.equal(redirectRes.status, 307);
    assert.match(redirectRes.headers.get('location') || '', /^https:\/\/lively-meadow-c248\.puraputra04\.workers\.dev\/\?url=/, 'Proxyable targets must be handed to the Cloudflare Worker to save Vercel quota');

    // 1. SSRF guard blocks loopback and private IPs
    const ssrfRes = await edgeRelayHandler(new Request('https://free-tv-seven.vercel.app/api/relay?proxy=1&url=http%3A%2F%2F127.0.0.1%3A3000%2Fapi%2Fhealth'));
    assert.equal(ssrfRes.status, 403);
    const metaRes = await edgeRelayHandler(new Request('https://free-tv-seven.vercel.app/api/relay?proxy=1&url=http%3A%2F%2F169.254.169.254%2Flatest'));
    assert.equal(metaRes.status, 403);

    // 2. Domain auto-headers + HLS manifest rewriting
    globalThis.fetch = async (url, init = {}) => {
      capturedHeaders = init.headers;
      return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nchunk_01.ts\n', {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      });
    };

    const relayRes = await edgeRelayHandler(
      new Request('https://free-tv-seven.vercel.app/api/relay?proxy=1&url=https%3A%2F%2Fop-group1-densxvisionhd-1.dens.tv%2Fh%2Fh40%2F01.m3u8'),
    );
    assert.equal(relayRes.status, 200);
    assert.equal(capturedHeaders.get('Referer'), 'https://www.dens.tv/');
    assert.equal(capturedHeaders.get('Origin'), 'https://www.dens.tv');
    assert.equal(capturedHeaders.get('User-Agent'), 'DENSGO');
    assert.match(relayRes.headers.get('cache-control') || '', /no-store.*no-cache/i, 'Live HLS manifests must enforce no-store, no-cache');
    assert.equal(relayRes.headers.get('vercel-cdn-cache-control'), 'no-store');
    const rewrittenBody = await relayRes.text();
    assert.match(rewrittenBody, /^https:\/\/free-tv-seven\.vercel\.app\/api\/relay\?url=https%3A%2F%2Fop-group1-densxvisionhd-1\.dens\.tv%2Fh%2Fh40%2Fchunk_01\.ts/m, 'Rewritten HLS lines must emit absolute relay URLs for mobile native <video> players');

    // 3. rewrite=0 keeps raw manifest for hls.js / Shaka loader relative resolution
    const rawRes = await edgeRelayHandler(
      new Request('https://free-tv-seven.vercel.app/api/relay?proxy=1&url=https%3A%2F%2Fallcutv.rctiplus.id%2Frcti2023.m3u8&rewrite=0'),
    );
    assert.equal(capturedHeaders.get('Referer'), 'https://www.rctiplus.com/');
    const rawBody = await rawRes.text();
    assert.match(rawBody, /\nchunk_01\.ts(?:\n|$)/);

    // 3b. Oxygen TV AES-128-CBC manifest decryption + ExoPlayer User-Agent in both rewrite=1 and rewrite=0 modes
    const iv = Buffer.from('0123456789abcdef', 'utf8');
    const plainM3u = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nindosiar-seg01.ts\n';
    const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from('oxygenmultimedia', 'utf8'), iv);
    const encryptedPayload = `${Buffer.concat([cipher.update(plainM3u, 'utf8'), cipher.final()]).toString('base64')}:${iv.toString('base64')}`;
    globalThis.fetch = async (_url, init = {}) => {
      capturedHeaders = init.headers;
      return new Response(encryptedPayload, {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      });
    };
    const oxyRawRes = await edgeRelayHandler(
      new Request('https://free-tv-seven.vercel.app/api/relay?proxy=1&url=https%3A%2F%2Fcdn2-reg2.mm.oxygen.id%2Fhls%2Findosiar%2Findex.m3u8&rewrite=0'),
    );
    assert.equal(oxyRawRes.status, 200);
    assert.equal(capturedHeaders.get('User-Agent'), 'Oxygen TV/5.9 (Linux;Android 10) ExoPlayerLib/2.12.2');
    const oxyRawText = await oxyRawRes.text();
    assert.ok(oxyRawText.startsWith('#EXTM3U'), 'Edge relay must decrypt AES-128-CBC Oxygen TV manifest even when rewrite=0');
    assert.match(oxyRawText, /\nindosiar-seg01\.ts/);

    const oxyRewrittenRes = await edgeRelayHandler(
      new Request('https://free-tv-seven.vercel.app/api/relay?proxy=1&url=https%3A%2F%2Fcdn2-reg2.mm.oxygen.id%2Fhls%2Findosiar%2Findex.m3u8'),
    );
    const oxyRewrittenText = await oxyRewrittenRes.text();
    assert.match(oxyRewrittenText, /\/api\/relay\?url=https%3A%2F%2Fcdn2-reg2\.mm\.oxygen\.id%2Fhls%2Findosiar%2Findosiar-seg01\.ts/);

    // 3c. Probe mode (?probe=1) returns JSON health verdict after decrypting manifest
    const oxyProbeRes = await edgeRelayHandler(
      new Request('https://free-tv-seven.vercel.app/api/relay?proxy=1&url=https%3A%2F%2Fcdn2-reg2.mm.oxygen.id%2Fhls%2Findosiar%2Findex.m3u8&probe=1'),
    );
    const oxyProbeJson = await oxyProbeRes.json();
    assert.equal(oxyProbeJson.ok, true);
    assert.equal(oxyProbeJson.status, 'online');

    // 3d. Probe mode (?probe=1) follows master #EXT-X-STREAM-INF child playlist and rejects SAMPLE-AES DRM traps & dead child playlists
    globalThis.fetch = async reqUrl => {
      const href = String(reqUrl);
      if (href.includes('871.m3u8')) {
        return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000\n/api/p?t=sctv-drm\n', {
          status: 200,
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
        });
      }
      if (href.includes('sctv-drm')) {
        return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://fairplay"\n#EXTINF:4.0,\nseg0.ts\n', {
          status: 200,
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };
    const drmProbeRes = await edgeRelayHandler(
      new Request('https://free-tv-seven.vercel.app/api/relay?proxy=1&url=https%3A%2F%2Fastatv.karaa.web.id%2Fapi%2Fs%2F871.m3u8&probe=1'),
    );
    const drmProbeJson = await drmProbeRes.json();
    assert.equal(drmProbeJson.ok, false, 'Edge relay ?probe=1 must reject SAMPLE-AES DRM child playlists');
    assert.equal(drmProbeJson.status, 'offline');

    // 4. Client bridge routes DensTV/RCTI+/Vision+ directly via /api/relay when deployed on Vercel
    globalThis.location = {
      protocol: 'https:',
      hostname: 'free-tv-seven.vercel.app',
      origin: 'https://free-tv-seven.vercel.app',
    };
    setStaticHostForTests(true);
    setEdgeRelayForTests(true);
    resetRelayStateForTests();

    const seenClientUrls = [];
    const Loader = createStaticBridgeHlsLoader(async reqUrl => {
      seenClientUrls.push(String(reqUrl));
      return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg01.ts\n', {
        status: 200,
        headers: {
          'content-type': 'application/vnd.apple.mpegurl',
          'x-final-url': 'https://op-flashcon-digdayahd-1.dens.tv/h/h235/02.m3u8',
        },
      });
    });
    const loader = new Loader();
    const loaded = await new Promise((resolve, reject) => {
      loader.load(
        { url: 'https://op-flashcon-digdayahd-1.dens.tv/h/h235/02.m3u8', type: 'manifest', responseType: 'text' },
        {},
        { onSuccess: resolve, onError: err => reject(new Error(err.text)) },
      );
    });
    assert.match(seenClientUrls[0], /^https:\/\/free-tv-seven\.vercel\.app\/api\/relay\?url=https%3A%2F%2Fop-flashcon-digdayahd-1\.dens\.tv/);
    assert.equal(loaded.url, 'https://op-flashcon-digdayahd-1.dens.tv/h/h235/02.m3u8');
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.location = prevLocation;
    setEdgeRelayForTests(null);
    setStaticHostForTests(false);
    resetRelayStateForTests();
  }
});


