import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORY_ORDER, inferCategory, isLiveEventChannel, parseM3U } from '../../lib/playlist.mjs';
import { bufferConfig } from '../../lib/streaming.mjs';
import { clearChannelHealthCache, evaluateChannelPlayability, probeChannelBatch } from '../../src/lib/channel-health.js';
import { setCustomRelayUrl } from '../../src/lib/https-relay.js';
import { PlaybackEngine } from '../../src/lib/playback-engine.js';
import { setStaticHostForTests } from '../../src/lib/runtime.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('all 8 bundled catalog M3U files classify 100% into canonical categories with zero stray raw groups or leading commas', () => {
  const dir = path.join(root, 'public/katalog');
  const files = fs.readdirSync(dir).filter(name => name.endsWith('.m3u'));
  assert.equal(files.length, 8);

  const canonical = new Set(CATEGORY_ORDER);
  const unique = new Map();
  for (const file of files) {
    const parsed = parseM3U(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const ch of parsed.channels) {
      assert.equal(ch.name.startsWith(','), false, `Leading comma should be stripped from ${ch.name}`);
      assert.equal(canonical.has(ch.category), true, `Non-canonical category "${ch.category}" for ${ch.name} (group: ${ch.group})`);
      if (!unique.has(ch.url)) unique.set(ch.url, ch);
    }
  }
  assert.ok(unique.size >= 600);

  // Spot-check audited channel classifications
  assert.equal(inferCategory('Banjar TV', 'Hiburan'), 'TV Indonesia');
  assert.equal(inferCategory('Sriwijaya TV (720p)', 'Hiburan', 'https://sriwijayatv.siar.us/live/index.m3u8'), 'TV Indonesia');
  assert.equal(inferCategory('RRI Net (1080p)', 'Hiburan', 'https://private-streaming.rri.go.id/live.m3u8'), 'TV Indonesia');
  assert.equal(inferCategory('BRI SUPER LEAGUE', 'SPORT'), 'Sepak Bola');
  assert.equal(inferCategory('BEIN SPORTS 3 BUNDES LIGA', 'SPORT'), 'Sepak Bola');
  assert.equal(inferCategory('BARCA TV HD', 'SPORT'), 'Sepak Bola');
  assert.equal(inferCategory('beIN SPORTS XTRA', 'WorldCup 2026'), 'Sepak Bola');
  assert.equal(inferCategory('NASA TV', '🌍 Sports & Lifestyle'), 'Dokumenter');
  assert.equal(inferCategory('Naruto', 'TCL'), 'Anak-anak');
  assert.equal(inferCategory('FilmRise Action', 'TCL'), 'Film');
  assert.equal(inferCategory('Vevo Pop', 'Hiburan'), 'Musik');
  assert.equal(inferCategory('[NBA] Miami Heat at Cleveland Cavaliers (SPRTSPASS)', 'Live Events'), 'Live Event');
  assert.equal(isLiveEventChannel({ name: '[NFL] Ravens at Texans', category: 'Live Event' }), true);
  assert.equal(isLiveEventChannel({ name: 'BRI SUPER LEAGUE', category: 'Sepak Bola' }), true);
});

test('static-host real-time playability preflight and batch probe accurately separate playable Online vs unplayable Offline channels', async () => {
  setStaticHostForTests(true);
  setCustomRelayUrl('');
  clearChannelHealthCache();

  try {
    const widevineCh = { id: 'ch-wv', name: 'Locked WV', url: 'https://cdn.example.com/live.mpd', drm: { type: 'widevine' }, headers: {} };
    const refererCh = { id: 'ch-ref', name: 'Locked Referer', url: 'https://cdn.example.com/ref.m3u8', headers: { referer: 'https://portal.example/' } };
    const httpIpCh = { id: 'ch-ip', name: 'Raw HTTP IP', url: 'http://202.150.172.59/live/index.m3u8', headers: {} };
    const liveOkCh = { id: 'ch-ok', name: 'Metro TV HD', url: 'https://edge.medcom.id/live-edge/smil:annies.smil/playlist.m3u8', headers: {} };
    const dead404Ch = { id: 'ch-dead', name: 'Dead Stream', url: 'https://edge.medcom.id/live-edge/dead.m3u8', headers: {} };

    assert.equal(evaluateChannelPlayability(widevineCh), 'offline');
    assert.equal(evaluateChannelPlayability(refererCh), 'offline');
    assert.equal(evaluateChannelPlayability(httpIpCh), 'offline');
    assert.equal(evaluateChannelPlayability(liveOkCh), null);

    const mockFetch = async targetUrl => {
      const href = String(targetUrl);
      if (href.includes('annies.smil/playlist.m3u8')) {
        return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nchunk-1.ts\n', {
          status: 200,
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
        });
      }
      return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain' } });
    };

    const batchResults = await probeChannelBatch([widevineCh, refererCh, httpIpCh, liveOkCh, dead404Ch], {
      fetchImpl: mockFetch,
      concurrency: 2,
      allowGateways: false,
    });

    assert.deepEqual(batchResults, {
      'ch-wv': 'offline',
      'ch-ref': 'offline',
      'ch-ip': 'offline',
      'ch-ok': 'online',
      'ch-dead': 'offline',
    });
  } finally {
    setStaticHostForTests(null);
    clearChannelHealthCache();
  }
});

test('low-RAM streaming architecture splits heavy media engines out of Player chunk and caps MSE buffer at 16 MB', async () => {
  const cfg = bufferConfig('stable');
  assert.equal(cfg.maxBufferSize, 16 * 1024 * 1024);
  assert.equal(cfg.backBufferLength, 3);
  assert.equal(cfg.liveBackBufferLength, 3);

  const assetsDir = path.join(root, 'dist/assets');
  const playerChunk = fs.readdirSync(assetsDir).find(name => /^Player-.*\.js$/.test(name));
  assert.ok(playerChunk, 'Expected dedicated lazy Player chunk');
  const playerSizeBytes = fs.statSync(path.join(assetsDir, playerChunk)).size;
  assert.ok(playerSizeBytes < 80 * 1024, `Expected lightweight Player chunk (<80KB), got ${playerSizeBytes} bytes`);

  // Verify PlaybackEngine dynamically loads HLS on demand when Hls is not passed eagerly
  let dynamicHlsLoaded = 0;
  class FakeHls {
    static Events = { MANIFEST_PARSED: 'mp', LEVEL_LOADED: 'll', FRAG_BUFFERED: 'fb', ERROR: 'err' };
    static ErrorTypes = { NETWORK_ERROR: 'net', MEDIA_ERROR: 'med' };
    static isSupported() { return true; }
    constructor() { this.levels = [{ height: 720, bitrate: 1500000 }]; this.config = {}; }
    on() {}
    loadSource() {}
    attachMedia() {}
    stopLoad() {}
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
    removeAttribute() { this.removed = true; },
    load() { this.loadedReset = true; },
  };
  const fakeClient = {
    size: () => ({ width: 0, height: 0 }),
    levels: () => [],
    codec: () => null,
    performanceHint: () => null,
    source: async () => ({ kind: 'hls', streamUrl: 'https://cdn.example.com/live.m3u8', direct: true, capabilities: { transcoding: false } }),
    rememberBandwidth() {},
    release() {},
    close() {},
  };

  const engine = new PlaybackEngine(fakeVideo, {
    client: fakeClient,
    debounceMs: 0,
    importHls: async () => {
      dynamicHlsLoaded++;
      return { default: FakeHls };
    },
  });

  engine.switch({ id: 'ch-test', name: 'Test HD', url: 'https://cdn.example.com/live.m3u8' }, {});
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(dynamicHlsLoaded, 1);
  engine.dispose();
  assert.equal(fakeVideo.removed, true);
  assert.equal(fakeVideo.loadedReset, true);
});

test('Dark and Light themes, Live Event realtime banner, mobile bottom nav, and offline lock styles are compiled into pages-bundle', () => {
  const css = fs.readFileSync(path.join(root, 'pages-bundle/app.css'), 'utf8');
  assert.match(css, /:root\[data-theme="?light"?\]/);
  assert.match(css, /\.live-realtime-banner/);
  assert.match(css, /\.mobile-bottom-nav/);
  assert.match(css, /\.channel-recheck-chip/);
  assert.match(css, /:root\[data-theme="?light"?\]\s*\.logo-idtv\s+b/);
  assert.match(css, /content-visibility:\s*auto/);
});
