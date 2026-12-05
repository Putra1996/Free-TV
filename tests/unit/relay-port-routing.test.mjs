import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchResourceViaBridge,
  getBackupEdgeRelayUrl,
  getPlaybackEdgeRelayUrl,
  isCloudflareRelayableUrl,
  orderedGateways,
  resetRelayStateForTests,
  resolveEdgeRelayUrl,
  setCloudflareRelayUrl,
  setCustomRelayUrl,
  setPagesRelayEnabled,
  wrapUrlForHttpsPlayback,
} from '../../src/lib/https-relay.js';
import { setEdgeRelayForTests, setStaticHostForTests } from '../../src/lib/runtime.js';

const WORKER = 'https://lively-meadow-c248.puraputra04.workers.dev';
const PAGES_RELAY = 'https://free-tv-seven.vercel.app/api/relay';
const IPTV_SOURCE = 'http://103.165.207.108:8000/play/a004/index.m3u8';
const STANDARD_SOURCE = 'https://cdn.example/live/index.m3u8';
const live = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nsegment.ts\n';

test('only ports Cloudflare proxies are relayed through the Worker', () => {
  assert.equal(isCloudflareRelayableUrl('https://cdn.example/live.m3u8'), true);
  assert.equal(isCloudflareRelayableUrl('http://cdn.example/live.m3u8'), true);
  assert.equal(isCloudflareRelayableUrl('https://cdn.example:443/live.m3u8'), true);
  assert.equal(isCloudflareRelayableUrl('http://cdn.example:8080/live.m3u8'), true);
  assert.equal(isCloudflareRelayableUrl('http://103.165.207.108:8000/play/a004/index.m3u8'), false);
  assert.equal(isCloudflareRelayableUrl('http://cdn.example:9000/live.m3u8'), false);
  assert.equal(isCloudflareRelayableUrl('ftp://cdn.example/live.m3u8'), false);
  assert.equal(isCloudflareRelayableUrl('not a url'), false);
});

async function withOwnerPages(run) {
  const previous = {
    location: globalThis.location,
    localStorage: globalThis.localStorage,
    flag: globalThis.__TIVORA_CLOUDFLARE_RELAY__,
    pagesFlag: globalThis.__TIVORA_PAGES_RELAY__,
  };
  const store = new Map();
  globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
  };
  globalThis.location = {
    protocol: 'https:',
    hostname: 'putra1996.github.io',
    pathname: '/Free-TV/',
    origin: 'https://putra1996.github.io',
  };
  globalThis.__TIVORA_CLOUDFLARE_RELAY__ = true;
  globalThis.__TIVORA_PAGES_RELAY__ = true;
  setStaticHostForTests(true);
  setEdgeRelayForTests(false);
  setCustomRelayUrl('');
  setCloudflareRelayUrl('');
  setPagesRelayEnabled(true);
  try {
    await run(store);
  } finally {
    setCustomRelayUrl('');
    setCloudflareRelayUrl('');
    setPagesRelayEnabled(true);
    resetRelayStateForTests();
    setEdgeRelayForTests(null);
    setStaticHostForTests(false);
    globalThis.location = previous.location;
    globalThis.localStorage = previous.localStorage;
    if (previous.flag === undefined) delete globalThis.__TIVORA_CLOUDFLARE_RELAY__;
    else globalThis.__TIVORA_CLOUDFLARE_RELAY__ = previous.flag;
    if (previous.pagesFlag === undefined) delete globalThis.__TIVORA_PAGES_RELAY__;
    else globalThis.__TIVORA_PAGES_RELAY__ = previous.pagesFlag;
  }
}

test('edge relay follows the target port: Worker for 443, Vercel for :8000', async () => {
  await withOwnerPages(async () => {
    assert.equal(resolveEdgeRelayUrl(STANDARD_SOURCE), WORKER);
    assert.equal(resolveEdgeRelayUrl(IPTV_SOURCE), PAGES_RELAY);
    assert.equal(getPlaybackEdgeRelayUrl(STANDARD_SOURCE), WORKER);
    assert.equal(getPlaybackEdgeRelayUrl(IPTV_SOURCE), PAGES_RELAY);
    // Without a target the Worker stays the preferred relay.
    assert.equal(getPlaybackEdgeRelayUrl(), WORKER);

    const forIptv = orderedGateways({ targetUrl: IPTV_SOURCE, includePublicGateways: false });
    assert.equal(forIptv.length, 1);
    assert.equal(forIptv[0].id, 'edge-relay');
    assert.match(forIptv[0].buildUrl(IPTV_SOURCE, {}), /^https:\/\/free-tv-seven\.vercel\.app\/api\/relay\?url=/);

    const forStd = orderedGateways({ targetUrl: STANDARD_SOURCE, includePublicGateways: false });
    assert.match(forStd[0].buildUrl(STANDARD_SOURCE, {}), /workers\.dev\/?\?url=/);
  });
});

test('playback wrapping of a :8000 source skips the Worker', async () => {
  await withOwnerPages(async () => {
    const wrapped = wrapUrlForHttpsPlayback(IPTV_SOURCE);
    assert.ok(wrapped.startsWith(`${PAGES_RELAY}?url=`), wrapped);
    assert.ok(!wrapped.includes('workers.dev'), wrapped);

    const standard = wrapUrlForHttpsPlayback('https://cdn.example/live/index.m3u8', { forceRelay: true });
    assert.match(standard, /^https:\/\/lively-meadow-c248\.puraputra04\.workers\.dev\/?\?url=/, standard);
  });
});

test('bridge fetches a :8000 manifest through the Vercel relay, not the Worker', async () => {
  await withOwnerPages(async () => {
    const requests = [];
    const fetchImpl = async url => {
      requests.push(String(url));
      return new Response(live, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    };

    await fetchResourceViaBridge(IPTV_SOURCE, { fetchImpl, expectManifest: true });
    assert.ok(requests.length > 0, 'a relay request was attempted');
    assert.ok(requests.every(url => !url.includes('workers.dev')), requests.join('\n'));
    assert.ok(requests.some(url => url.startsWith(PAGES_RELAY)), requests.join('\n'));

    // A reachable HTTPS source is still tried directly first; only when that
    // fails does the Worker relay take over.
    requests.length = 0;
    const directBlocked = async url => {
      requests.push(String(url));
      if (String(url) === STANDARD_SOURCE) throw new TypeError('Failed to fetch');
      return new Response(live, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    };
    const relayed = await fetchResourceViaBridge(STANDARD_SOURCE, { fetchImpl: directBlocked, expectManifest: true });
    assert.equal(relayed.via, 'edge-relay');
    assert.ok(requests.some(url => url.startsWith(WORKER)), requests.join('\n'));
  });
});

test('custom relay still wins for every port', async () => {
  await withOwnerPages(async () => {
    setCustomRelayUrl('https://relay.example/api?url=');
    assert.equal(resolveEdgeRelayUrl(IPTV_SOURCE), '');
    const gateways = orderedGateways({ targetUrl: IPTV_SOURCE, includePublicGateways: false });
    assert.deepEqual(gateways.map(gw => gw.id), ['custom']);
  });
});

test('worker answers unsupported ports itself instead of Cloudflare’s 1003 page', async () => {
  const { default: worker } = await import('../../worker/index.js');
  const request = new Request(`${WORKER}/?url=${encodeURIComponent(IPTV_SOURCE)}`);
  const res = await worker.fetch(request, {});
  assert.equal(res.status, 403);
  const raw = await res.text();
  assert.doesNotMatch(raw, /1003/, 'Cloudflare error page is never surfaced');
  const payload = JSON.parse(raw);
  assert.equal(payload.ok, false);
  assert.match(payload.error, /Port 8000|port 8000/);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');

  const allowed = new Request(`${WORKER}/?url=${encodeURIComponent('http://cdn.example:8080/live.m3u8')}`);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(live, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  try {
    const proxied = await worker.fetch(allowed, {});
    assert.equal(proxied.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Worker Cloudflare relay is primary and the Vercel relay is the standby', async () => {
  await withOwnerPages(async () => {
    // Port 443: Worker utama, Vercel cadangan.
    assert.equal(resolveEdgeRelayUrl(STANDARD_SOURCE), WORKER);
    assert.equal(getBackupEdgeRelayUrl(STANDARD_SOURCE), PAGES_RELAY);
    // Port :8000 hanya bisa lewat Vercel, jadi tidak ada cadangan Worker.
    assert.equal(resolveEdgeRelayUrl(IPTV_SOURCE), PAGES_RELAY);
    assert.equal(getBackupEdgeRelayUrl(IPTV_SOURCE), '');
  });
});

test('a failing Worker hands the request to the Vercel relay automatically', async () => {
  await withOwnerPages(async () => {
    const requests = [];
    const fetchImpl = async url => {
      const target = String(url);
      requests.push(target);
      if (target === STANDARD_SOURCE) throw new TypeError('Failed to fetch');
      if (target.startsWith(WORKER)) return new Response('Worker error', { status: 500 });
      return new Response(live, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    };

    const result = await fetchResourceViaBridge(STANDARD_SOURCE, { fetchImpl, expectManifest: true });
    assert.equal(result.via, 'edge-relay-backup');
    assert.ok(requests.some(url => url.startsWith(WORKER)), requests.join('\n'));
    assert.ok(requests.some(url => url.startsWith(PAGES_RELAY)), requests.join('\n'));

    // Setelah Worker ditandai bermasalah, relay utama dialihkan ke Vercel.
    assert.equal(resolveEdgeRelayUrl(STANDARD_SOURCE), PAGES_RELAY);
  });
});

test('a source that works directly is not sent through any relay', async () => {
  await withOwnerPages(async () => {
    const requests = [];
    const directSource = 'https://origin.example/live/index.m3u8';
    const fetchImpl = async url => {
      requests.push(String(url));
      return new Response(live, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    };

    const result = await fetchResourceViaBridge(directSource, { fetchImpl, expectManifest: true });
    assert.equal(result.via, 'direct');
    assert.deepEqual(requests, [directSource]);
    assert.match(wrapUrlForHttpsPlayback(directSource, { preferPagesDirect: true }), /^https:\/\/origin\.example\/live\/index\.m3u8$/);
  });
});
