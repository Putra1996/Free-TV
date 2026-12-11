import test from 'node:test';
import assert from 'node:assert/strict';
import { PlaybackClient } from '../../src/lib/playback-client.js';
import { PlaybackEngine } from '../../src/lib/playback-engine.js';
import { evaluateChannelPlayability, probeChannelBatch } from '../../src/lib/channel-health.js';
import {
  createStaticBridgeHlsLoader,
  fetchResourceViaBridge,
  getPagesPlaybackRelayUrl,
  getPlaybackEdgeRelayUrl,
  hasBackgroundProbeRelay,
  hasCapableStreamRelay,
  hasPagesRelayOption,
  isPagesRelayEnabled,
  orderedGateways,
  probeStreamViaBridge,
  resetRelayStateForTests,
  setCustomRelayUrl,
  setPagesRelayEnabled,
} from '../../src/lib/https-relay.js';
import { setEdgeRelayForTests, setStaticHostForTests } from '../../src/lib/runtime.js';

const relay = 'https://free-tv-seven.vercel.app/api/relay';
const source = 'https://op-flashcon-digdayahd-1.dens.tv/h/h17/01.m3u8';
const live = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nsegment.ts\n';

class NativeVideo extends EventTarget {
  constructor() {
    super();
    Object.assign(this, { paused: true, currentTime: 0, videoWidth: 0, videoHeight: 0, readyState: 0, volume: 0.8, muted: false, ended: false, buffered: { length: 0 }, src: '', error: null });
    this.attributes = new Map();
  }
  setAttribute(key, value) { this.attributes.set(key, value); if (key === 'src') this.src = value; }
  getAttribute(key) { return this.attributes.get(key); }
  removeAttribute(key) { this.attributes.delete(key); if (key === 'src') this.src = ''; }
  canPlayType(type) { return type === 'application/vnd.apple.mpegurl' ? 'maybe' : ''; }
  load() {}
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
}
class NoMseHls { static isSupported() { return false; } }

async function withPages(run) {
  const previous = {
    location: globalThis.location,
    localStorage: globalThis.localStorage,
    flag: globalThis.__TIVORA_PAGES_RELAY__,
  };
  const store = new Map();
  globalThis.localStorage = {
    getItem: key => store.has(key) ? store.get(key) : null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
  };
  globalThis.location = { protocol: 'https:', hostname: 'putra1996.github.io', pathname: '/Free-TV/', origin: 'https://putra1996.github.io' };
  globalThis.__TIVORA_PAGES_RELAY__ = true;
  setStaticHostForTests(true);
  setEdgeRelayForTests(false);
  setCustomRelayUrl('');
  setPagesRelayEnabled(true);
  try {
    await run(store);
  } finally {
    setCustomRelayUrl('');
    setPagesRelayEnabled(true);
    resetRelayStateForTests();
    setEdgeRelayForTests(null);
    setStaticHostForTests(false);
    globalThis.location = previous.location;
    globalThis.localStorage = previous.localStorage;
    if (previous.flag === undefined) delete globalThis.__TIVORA_PAGES_RELAY__;
    else globalThis.__TIVORA_PAGES_RELAY__ = previous.flag;
  }
}

test('Pages fallback is scoped to this project, optional, and defers to a custom relay', async () => withPages(async store => {
  assert.equal(hasPagesRelayOption(), true);
  assert.equal(getPagesPlaybackRelayUrl(), relay);
  assert.equal(getPlaybackEdgeRelayUrl(), relay);
  assert.equal(hasCapableStreamRelay(), true);
  assert.equal(hasBackgroundProbeRelay(), false);
  assert.deepEqual(orderedGateways({ includePublicGateways: false }).map(item => item.id), ['edge-relay']);

  setPagesRelayEnabled(false);
  assert.equal(isPagesRelayEnabled(), false);
  assert.equal(getPagesPlaybackRelayUrl(), '');
  assert.equal(hasCapableStreamRelay(), false);
  assert.equal(store.get('tivora.pages-relay-enabled.v1'), '0');
  setPagesRelayEnabled(true);
  assert.equal(store.get('tivora.pages-relay-enabled.v1'), '1');

  setCustomRelayUrl('https://relay.example/api?url=');
  assert.equal(getPlaybackEdgeRelayUrl(), '');
  assert.equal(hasBackgroundProbeRelay(), true);
  assert.deepEqual(orderedGateways({ includePublicGateways: false }).map(item => item.id), ['custom']);
  setCustomRelayUrl('');

  globalThis.location.pathname = '/some-other-project/';
  assert.equal(hasPagesRelayOption(), false);
  assert.equal(getPagesPlaybackRelayUrl(), '');
  globalThis.location.pathname = '/Free-TV/';
  globalThis.location.hostname = 'putra1996.github.io.attacker.example';
  assert.equal(hasPagesRelayOption(), false);
  globalThis.location.hostname = 'putra1996.github.io';
  globalThis.location.protocol = 'http:';
  assert.equal(hasPagesRelayOption(), false);
  globalThis.location.protocol = 'https:';
  globalThis.__TIVORA_PAGES_RELAY__ = false;
  assert.equal(hasPagesRelayOption(), false);
}));

test('Pages plays CORS-accessible HLS directly and falls back to Vercel for blocked media', async () => withPages(async () => {
  const requests = [];
  const directFetch = async url => {
    requests.push(String(url));
    return new Response(live, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  };
  const direct = await fetchResourceViaBridge(source, { fetchImpl: directFetch, expectManifest: true });
  assert.equal(direct.via, 'direct');
  assert.deepEqual(requests, [source], 'a usable direct manifest does not consume the Vercel relay');

  resetRelayStateForTests();
  requests.length = 0;
  const blockedFetch = async url => {
    const href = String(url);
    requests.push(href);
    if (!href.startsWith(relay)) throw new TypeError('CORS blocked');
    const target = new URL(href).searchParams.get('url');
    if (target === source) return new Response(live, { headers: { 'content-type': 'application/vnd.apple.mpegurl', 'x-final-url': source } });
    if (target === new URL('segment.ts', source).href) return new Response(new Uint8Array([0x47, 1, 2]), { headers: { 'content-type': 'video/mp2t' } });
    throw new Error('Unexpected upstream');
  };
  const bridged = await fetchResourceViaBridge(source, { fetchImpl: blockedFetch, expectManifest: true });
  assert.equal(bridged.via, 'edge-relay');
  assert.equal(bridged.upstreamUrl, source);
  assert.equal(requests[0], source);
  assert.equal(new URL(requests[1]).origin, 'https://free-tv-seven.vercel.app');
  assert.equal(new URL(requests[1]).searchParams.get('rewrite'), '0');
  const segment = await fetchResourceViaBridge(new URL('segment.ts', source).href, { fetchImpl: blockedFetch, binary: true });
  assert.equal(segment.via, 'edge-relay');
  assert.equal(requests.length, 3, 'remember a blocked origin for subsequent segments');
  assert.equal(new URL(requests[2]).searchParams.get('url'), new URL('segment.ts', source).href);
}));

test('explicit provider headers use the Pages relay while background checks do not', async () => withPages(async () => {
  const calls = [];
  const fetchImpl = async url => {
    const href = String(url);
    calls.push(href);
    if (href === source) return new Response('Forbidden', { status: 403 });
    if (href.startsWith(relay)) {
      if (new URL(href).searchParams.get('probe') === '1') return Response.json({ ok: true, status: 'online' });
      return new Response(live, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    }
    throw new Error('Unexpected URL');
  };
  const locked = await fetchResourceViaBridge(source, { fetchImpl, expectManifest: true, upstreamHeaders: { referer: 'https://provider.example/' } });
  assert.equal(locked.via, 'edge-relay');
  assert.equal(calls.length, 1, 'required provider headers cannot be supplied by a browser direct fetch');
  assert.equal(new URL(calls[0]).searchParams.get('referer'), 'https://provider.example/');

  calls.length = 0;
  resetRelayStateForTests();
  const channel = { id: 'ch-test', name: 'TVRI Nasional', url: source, headers: {} };
  assert.equal(evaluateChannelPlayability(channel), null);
  assert.deepEqual(await probeChannelBatch([channel], { fetchImpl }), { 'ch-test': 'unknown' });
  assert.deepEqual(calls, [source], 'periodic Pages health checks do not call Vercel');
  calls.length = 0;
  assert.equal(await probeStreamViaBridge(source, { fetchImpl, allowGateways: true }), 'online');
  assert.equal(new URL(calls[0]).searchParams.get('probe'), '1');
  assert.ok(calls[0].startsWith(relay), 'an explicit scan may use the playback relay');
}));

test('Pages relay still rejects an HLS master containing a known misleading ANTV variant', async () => withPages(async () => {
  const wrapper = 'https://example.org/master.m3u8';
  const child = 'https://op-group1-swiftservehd-1.dens.tv/s/s07/01.m3u8';
  const requests = [];
  const fetchImpl = async url => {
    const href = String(url);
    requests.push(href);
    if (href === wrapper) throw new TypeError('CORS blocked');
    if (href.startsWith(relay)) return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\n${child}\n`, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    throw new Error('Unexpected URL');
  };
  const Loader = createStaticBridgeHlsLoader(fetchImpl);
  const result = await new Promise(resolve => new Loader().load({ url: wrapper, type: 'manifest', responseType: 'text' }, {}, {
    onSuccess: response => resolve({ response }),
    onError: error => resolve({ error }),
    onTimeout: () => resolve({ timeout: true }),
  }));
  assert.equal(result.error?.code, 422);
  assert.match(result.error?.text, /identitas kanal/i);
  assert.equal(requests.includes(child), false);
}));

test('native HLS on Pages tries direct first and switches once to the rewriting relay on error', async () => withPages(async () => {
  const video = new NativeVideo();
  const client = new PlaybackClient({ fetchImpl: async url => {
    assert.equal(String(url), source);
    return new Response(live, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  } });
  const engine = new PlaybackEngine(video, { Hls: NoMseHls, client, debounceMs: 0 });
  try {
    engine.switch({ id: 'ch-pages-native', name: 'TVRI Nasional', url: source, headers: {} }, { autoplay: true });
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(video.src, source);
    video.error = { message: 'Native HLS source failed' };
    video.dispatchEvent(new Event('error'));
    assert.ok(video.src.startsWith(`${relay}?`));
    assert.equal(new URL(video.src).searchParams.get('url'), source);
    assert.equal(new URL(video.src).searchParams.has('rewrite'), false, 'native HLS needs rewritten child URLs');
    video.dispatchEvent(new Event('error'));
    assert.equal(engine.state.status, 'error', 'a failed relay must not restart or recursively wrap itself');
    assert.equal(video.src, '');
  } finally {
    engine.dispose();
  }
}));

test('native HLS validates known bad URLs and readable master manifests before playback', async () => withPages(async () => {
  const badChild = 'https://op-group1-swiftservehd-1.dens.tv/s/s07/01.m3u8';
  const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\n${badChild}\n`;
  const generic = 'https://video.example/unknown-wrapper.m3u8';
  const calls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    return new Response(master, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  };
  const video = new NativeVideo();
  const engine = new PlaybackEngine(video, { Hls: NoMseHls, client: new PlaybackClient({ fetchImpl }), debounceMs: 0 });
  try {
    engine.switch({ id: 'ch-native-known-bad', name: 'ANTV', url: badChild, headers: {} }, { autoplay: true });
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(engine.state.status, 'error');
    assert.match(engine.state.error, /identitas kanal/i);
    assert.equal(video.src, '');
    assert.deepEqual(calls, [], 'a quarantined root URL is never assigned or fetched');

    engine.switch({ id: 'ch-native-master-bad', name: 'Unknown stream', url: generic, headers: {} }, { autoplay: true });
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(engine.state.status, 'error');
    assert.match(engine.state.error, /identitas kanal/i);
    assert.equal(video.src, '');
    assert.deepEqual(calls, [generic], 'a readable master is validated before native HLS can open it');
  } finally { engine.dispose(); }
}));

test('native HLS uses the rewriting relay when its direct manifest is blocked by CORS', async () => withPages(async () => {
  const calls = [];
  const fetchImpl = async url => {
    const href = String(url);
    calls.push(href);
    if (href === source) throw new TypeError('CORS blocked');
    assert.ok(href.startsWith(`${relay}?`));
    return new Response(live, { headers: { 'content-type': 'application/vnd.apple.mpegurl', 'x-final-url': source } });
  };
  const video = new NativeVideo();
  const engine = new PlaybackEngine(video, { Hls: NoMseHls, client: new PlaybackClient({ fetchImpl }), debounceMs: 0 });
  try {
    engine.switch({ id: 'ch-native-relayed', name: 'TVRI Nasional', url: source, headers: {} }, { autoplay: true });
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(calls[0], source);
    assert.ok(calls[1].startsWith(`${relay}?`));
    assert.ok(video.src.startsWith(`${relay}?`));
    assert.equal(new URL(video.src).searchParams.get('url'), source);
    assert.equal(new URL(video.src).searchParams.has('rewrite'), false);
  } finally { engine.dispose(); }
}));

function makeDashMock({ waitForFirstDetach = false } = {}) {
  let releaseDetach = () => {};
  const firstDetach = new Promise(resolve => { releaseDetach = resolve; });
  const players = [];
  const manifestRequests = [];
  class Player {
    static isBrowserSupported() { return true; }
    constructor() { this.events = new Map(); players.push(this); }
    async attach() {}
    configure() {}
    getNetworkingEngine() {
      return {
        registerRequestFilter: fn => { this.requestFilter = fn; },
        registerResponseFilter: () => {},
      };
    }
    addEventListener(type, fn) { this.events.set(type, fn); }
    async load(uri) {
      const request = { uris: [uri] };
      this.requestFilter(0, request);
      manifestRequests.push(request.uris[0]);
    }
    getVariantTracks() { return []; }
    async detach() { if (waitForFirstDetach && this === players[0]) await firstDetach; }
    async destroy() { this.destroyed = true; }
    emitNetworkError() { this.events.get('error')?.({ detail: { severity: 2, category: 1 } }); }
  }
  return {
    shaka: { Player, util: { Error: { Category: { NETWORK: 1 } } }, net: { NetworkingEngine: { RequestType: { MANIFEST: 0, SEGMENT: 1 } } } },
    players,
    manifestRequests,
    releaseDetach,
  };
}

test('a late DASH network failure retries only once through the Pages relay', async () => withPages(async () => {
  const previousShaka = globalThis.shaka;
  const mock = makeDashMock();
  globalThis.shaka = mock.shaka;
  const url = 'https://op-fixture.dens.tv/dash/index.mpd';
  const engine = new PlaybackEngine(new NativeVideo(), { Hls: NoMseHls, client: new PlaybackClient({ fetchImpl: async () => new Response('') }), debounceMs: 0 });
  try {
    engine.switch({ id: 'ch-pages-dash-retry', name: 'Test DASH', url, headers: {}, streamKind: 'dash' }, { autoplay: false });
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.deepEqual(mock.manifestRequests, [url], 'try the manifest directly despite provider auto-headers');
    mock.players[0].emitNetworkError();
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(mock.players.length, 2);
    assert.equal(new URL(mock.manifestRequests[1]).searchParams.get('url'), url);
    assert.ok(mock.manifestRequests[1].startsWith(`${relay}?`));
    mock.players[1].emitNetworkError();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(mock.players.length, 2, 'a relayed failure must not trigger another relay retry');
    assert.equal(engine.state.status, 'error');
  } finally {
    engine.dispose();
    globalThis.shaka = previousShaka;
  }
}));

test('stopping during a DASH retry prevents a late relay player from being attached', async () => withPages(async () => {
  const previousShaka = globalThis.shaka;
  const mock = makeDashMock({ waitForFirstDetach: true });
  globalThis.shaka = mock.shaka;
  const url = 'https://op-fixture.dens.tv/dash/stop.mpd';
  const engine = new PlaybackEngine(new NativeVideo(), { Hls: NoMseHls, client: new PlaybackClient({ fetchImpl: async () => new Response('') }), debounceMs: 0 });
  try {
    engine.switch({ id: 'ch-pages-dash-stop', name: 'Test DASH', url, headers: {}, streamKind: 'dash' }, { autoplay: false });
    await new Promise(resolve => setTimeout(resolve, 40));
    mock.players[0].emitNetworkError();
    engine.stop();
    mock.releaseDetach();
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(engine.state.status, 'stopped');
    assert.equal(engine.current, null);
    assert.equal(mock.players.length, 1);
  } finally {
    mock.releaseDetach();
    engine.dispose();
    globalThis.shaka = previousShaka;
  }
}));

test('host relay-only yang menolak permintaan langsung tidak dicoba ulang untuk setiap segmen', async () => withPages(async () => {
  const sctv = 'https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8';
  const media = '#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXT-X-MEDIA-SEQUENCE:7\n#EXTINF:3,\nseg1.ts\n#EXTINF:3,\nseg2.ts\n';
  const requests = [];
  const fetchImpl = async url => {
    const href = String(url);
    requests.push(href);
    if (href.startsWith(relay)) {
      const target = new URL(href).searchParams.get('url');
      if (target.endsWith('index.m3u8')) {
        return new Response(media, { headers: { 'content-type': 'application/vnd.apple.mpegurl', 'x-final-url': target } });
      }
      return new Response(new Uint8Array([0x47, 1]), { headers: { 'content-type': 'video/mp2t' } });
    }
    // CDN Oxygen menolak permintaan tanpa User-Agent ExoPlayer: 500 langsung.
    if (href === sctv) return new Response('upstream error', { status: 500 });
    throw new TypeError('Failed to fetch');
  };

  const manifest = await fetchResourceViaBridge(sctv, { fetchImpl, expectManifest: true });
  assert.equal(manifest.via, 'edge-relay');
  assert.equal(requests[0], sctv, 'permintaan pertama tetap mencoba jalur langsung');

  requests.length = 0;
  const segment = await fetchResourceViaBridge(new URL('seg1.ts', sctv).href, { fetchImpl, binary: true });
  assert.equal(segment.via, 'edge-relay');
  assert.equal(requests.length, 1, 'origin yang menolak langsung diingat, bukan diulang tiap segmen');
  assert.match(requests[0], /^https:\/\/free-tv-seven\.vercel\.app\/api\/relay\?/, 'segmen langsung ke relay cadangan');
}));

test('relay yang ditolak penyedia untuk satu host dilewati sementara untuk host itu saja', async () => withPages(async () => {
  const oxygen = 'https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8';
  const other = 'https://cdn1-reg3.mm.oxygen.id/hls/sctv/index.m3u8';
  const requests = [];
  const fakeFetch = async url => {
    const href = String(url);
    requests.push(href);
    if (href.startsWith(relay)) {
      const target = new URL(href).searchParams.get('url');
      if (target === oxygen) return new Response('diblokir penyedia', { status: 403 });
      return new Response(live, { headers: { 'content-type': 'application/vnd.apple.mpegurl', 'x-final-url': target } });
    }
    throw new TypeError('CORS blocked');
  };

  await assert.rejects(
    () => fetchResourceViaBridge(oxygen, { fetchImpl: fakeFetch, expectManifest: true }),
    /diblokir|Status sumber 403|tidak dapat/i,
  );
  assert.ok(requests.some(url => url.startsWith(relay)), 'relay dicoba pada percobaan pertama');

  // Percobaan kedua untuk host yang sama tidak boleh mengulang relay yang sama:
  // penyedia memblokir rentang IP-nya, mengulang hanya membuang waktu.
  requests.length = 0;
  await assert.rejects(() => fetchResourceViaBridge(oxygen, { fetchImpl: fakeFetch, expectManifest: true }));
  const repeatedRelay = requests.filter(url => url.startsWith(relay) && new URL(url).searchParams.get('url') === oxygen);
  assert.deepEqual(repeatedRelay, [], 'relay yang diblokir untuk host ini tidak diulang');

  // Host lain tetap memakai relay tersebut: blokir bersifat per host.
  requests.length = 0;
  const bridged = await fetchResourceViaBridge(other, { fetchImpl: fakeFetch, expectManifest: true });
  assert.equal(bridged.via, 'edge-relay');
}));
