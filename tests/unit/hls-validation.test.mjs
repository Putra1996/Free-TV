import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import { unplayableHlsManifest, unplayableHlsUrl } from '../../lib/hls-validation.mjs';
import { createApplication } from '../../server.js';
import edgeRelayHandler from '../../api/relay.js';
import { createStaticBridgeHlsLoader, probeStreamViaBridge, resetRelayStateForTests, setCustomRelayUrl } from '../../src/lib/https-relay.js';
import { setEdgeRelayForTests, setStaticHostForTests } from '../../src/lib/runtime.js';

const oxygen = 'https://cdn1-reg2.mm.oxygen.id/hls/tvri/index.m3u8';
const legacyHost = 'https://cdn5-reg2.mm.oxygen.id/hls/sctv/index.m3u8';
const live = '#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\njy76tr0001.ts\n';
const blackout = '#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\n../bumper_hak_siar/jy76tr0001.ts\n';
const legacy = '#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\n20261203233345.ts\n';
const drm = '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://example"\n#EXTINF:3,\nsegment.ts\n';

function encryptManifest(plaintext) {
  const iv = Buffer.from('0123456789abcdef');
  const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from('oxygenmultimedia'), iv);
  return `${Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]).toString('base64')}:${iv.toString('base64')}`;
}

function edgeRequest(target, query = '') {
  return new Request(`https://relay.example/api/relay?url=${encodeURIComponent(target)}${query}`);
}

function loadWithBridge(Loader, url, type = 'manifest') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('HLS loader did not finish')), 2000);
    const loader = new Loader();
    loader.load({ url, type, responseType: 'text' }, {}, {
      onSuccess: response => { clearTimeout(timer); resolve({ response }); },
      onError: error => { clearTimeout(timer); resolve({ error }); },
      onTimeout: () => { clearTimeout(timer); reject(new Error('HLS loader timed out')); },
    });
  });
}

test('HLS validation detects Oxygen blackout and legacy encoders without blocking unrelated streams', () => {
  assert.equal(unplayableHlsManifest(live, oxygen), null);
  assert.equal(unplayableHlsManifest(blackout, oxygen)?.code, 'oxygen-rights-blackout');
  assert.equal(unplayableHlsManifest(legacy, oxygen)?.code, 'oxygen-legacy-encoder');
  assert.equal(unplayableHlsUrl(legacyHost)?.code, 'oxygen-legacy-encoder');
  assert.equal(unplayableHlsUrl('https://cdn1-reg2.mm.oxygen.id/hls/bumper_hak_siar/segment.ts')?.code, 'oxygen-rights-blackout');
  assert.equal(unplayableHlsManifest(drm, 'https://other.example/index.m3u8')?.code, 'hls-drm');
  assert.equal(unplayableHlsManifest(legacy, 'https://other.example/index.m3u8'), null, 'timestamps are not banned on other providers');
  assert.equal(unplayableHlsManifest(blackout, 'https://other.example/index.m3u8'), null, 'other providers are not classified as Oxygen');
  assert.equal(unplayableHlsManifest('#EXTM3U\n# note about bumper_hak_siar\n#EXTINF:3,\nvideo.ts\n', oxygen), null);
  assert.equal(unplayableHlsManifest('#EXTM3U\n#EXT-X-PART:DURATION=1,URI="../bumper_hak_siar/a.ts"\n', oxygen)?.code, 'oxygen-rights-blackout');
  const proxied = `https://relay.example/api/relay?url=${encodeURIComponent('https://cdn1-reg2.mm.oxygen.id/hls/bumper_hak_siar/a.ts')}`;
  assert.equal(unplayableHlsManifest(`#EXTM3U\n#EXTINF:3,\n${proxied}\n`, oxygen)?.code, 'oxygen-rights-blackout');
});

test('edge relay rejects encrypted, redirected and child-playlist traps in probe and playback modes', async () => {
  const previousFetch = globalThis.fetch;
  const calls = [];
  const master = 'https://cdn1-reg2.mm.oxygen.id/hls/example/master.m3u8';
  const child = 'https://cdn1-reg2.mm.oxygen.id/hls/example/child.m3u8';
  const redirect = 'https://media.example/redirect.m3u8';
  const safe = 'https://cdn3-reg2.mm.oxygen.id/hls/sctv/index.m3u8';
  const timestamped = 'https://cdn2-reg3.mm.oxygen.id/hls/sctv/index.m3u8';
  const protectedStream = 'https://media.example/drm.m3u8';
  const privateMaster = 'https://media.example/private-master.m3u8';
  const privateChild = 'https://media.example/child.m3u8';
  globalThis.fetch = async url => {
    const href = String(url);
    calls.push(href);
    if (href === oxygen || href === child) return new Response(encryptManifest(blackout), { headers: { 'content-type': 'text/plain' } });
    if (href === master) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nchild.m3u8\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    if (href === redirect) return new Response(null, { status: 302, headers: { location: legacyHost } });
    if (href === safe) return new Response(encryptManifest(live), { headers: { 'content-type': 'text/plain' } });
    if (href === timestamped) return new Response(encryptManifest(legacy), { headers: { 'content-type': 'text/plain' } });
    if (href === protectedStream) return new Response(drm, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    if (href === privateMaster) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nchild.m3u8\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    if (href === privateChild) return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private.m3u8' } });
    throw new Error(`Unexpected fetch: ${href}`);
  };
  try {
    for (const extra of ['', '&rewrite=0']) {
      const res = await edgeRelayHandler(edgeRequest(oxygen, extra));
      assert.equal(res.status, 422);
      assert.match((await res.json()).error, /hak siar/i);
    }
    const probe = await edgeRelayHandler(edgeRequest(oxygen, '&probe=1'));
    assert.deepEqual({ ...(await probe.json()), finalUrl: undefined }, {
      ok: false, status: 'offline', upstreamStatus: 200, finalUrl: undefined, reason: 'oxygen-rights-blackout',
    });
    const childProbe = await edgeRelayHandler(edgeRequest(master, '&probe=1'));
    assert.equal((await childProbe.json()).status, 'offline');
    const blockedCdn = await edgeRelayHandler(edgeRequest(legacyHost, '&probe=1'));
    assert.equal((await blockedCdn.json()).status, 'offline');
    assert.equal((await edgeRelayHandler(edgeRequest(legacyHost))).status, 422);
    assert.equal((await edgeRelayHandler(edgeRequest(redirect))).status, 422);
    assert.ok(!calls.includes(legacyHost), 'known bad CDN should not be fetched even after a redirect');
    const safeProbe = await edgeRelayHandler(edgeRequest(safe, '&probe=1'));
    assert.equal((await safeProbe.json()).status, 'online');
    assert.equal((await edgeRelayHandler(edgeRequest(safe, '&rewrite=0'))).status, 200);
    for (const invalid of [timestamped, protectedStream]) {
      const verdict = await edgeRelayHandler(edgeRequest(invalid, '&probe=1'));
      assert.equal(verdict.status, 200);
      assert.equal((await verdict.json()).status, 'offline');
      assert.equal((await edgeRelayHandler(edgeRequest(invalid, '&rewrite=0'))).status, 422);
    }
    const ssrf = await edgeRelayHandler(edgeRequest(privateMaster, '&probe=1'));
    assert.equal((await ssrf.json()).status, 'offline');
    assert.ok(!calls.some(url => url.startsWith('http://127.0.0.1')), 'child redirects must not access a private host');
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('server probe and signed stream reject complete encrypted or late blackout manifests', async () => {
  const calls = [];
  const late = 'https://cdn1-reg2.mm.oxygen.id/hls/late/index.m3u8';
  const legacyUrl = 'https://cdn2-reg3.mm.oxygen.id/hls/sctv/index.m3u8';
  const master = 'https://cdn1-reg2.mm.oxygen.id/hls/example/master.m3u8';
  const child = 'https://cdn1-reg2.mm.oxygen.id/hls/example/child.m3u8';
  const healthy = 'https://cdn3-reg2.mm.oxygen.id/hls/sctv/index.m3u8';
  const redirect = 'https://other.example/redirect.m3u8';
  const lateBlackout = `#EXTM3U\n#EXT-X-TARGETDURATION:3\n#${'x'.repeat(1500)}\n#EXTINF:3,\n../bumper_hak_siar/segment.ts\n`;
  const payloads = new Map([
    [oxygen, encryptManifest(blackout)],
    [late, lateBlackout],
    [legacyUrl, legacy],
    [master, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nchild.m3u8\n'],
    [child, encryptManifest(blackout)],
    [healthy, encryptManifest(live)],
    [redirect, live],
  ]);
  const upstream = async url => {
    calls.push(url);
    if (!payloads.has(url)) throw new Error(`Unexpected fetch ${url}`);
    const response = Readable.from([Buffer.from(payloads.get(url))]);
    response.headers = { 'content-type': 'application/vnd.apple.mpegurl' };
    response.statusCode = 200;
    return { response, finalUrl: url === redirect ? legacyHost : url };
  };
  const service = createApplication({ signingKey: 'hls-validation-test', upstream: { requestPublic: upstream } });
  const server = http.createServer(service.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const channels = { oxygen, late, legacy: legacyUrl, master, healthy, blocked: legacyHost, redirect };
    const res = await fetch(`${base}/api/probe`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channels: Object.entries(channels).map(([id, url]) => ({ id, url })) }),
    });
    assert.equal(res.status, 200);
    const result = await res.json();
    assert.deepEqual(result.results, { oxygen: 'offline', late: 'offline', legacy: 'offline', master: 'offline', healthy: 'online', blocked: 'offline', redirect: 'offline' });
    assert.deepEqual(result.networkBlockedIds, []);
    for (const url of [oxygen, late, legacyUrl, legacyHost, redirect]) {
      const streamRes = await fetch(`${base}${service.signer.sign(url, {})}`);
      assert.equal(streamRes.status, 422, `${url} must fail playback`);
      assert.match((await streamRes.json()).error, /hak siar|tidak kompatibel/i);
    }
    const safeRes = await fetch(`${base}${service.signer.sign(healthy, {})}`);
    assert.equal(safeRes.status, 200);
    assert.match(await safeRes.text(), /\/api\/stream\?/);
    assert.ok(!calls.includes(legacyHost), 'known bad CDN should not be requested');
  } finally {
    await service.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('browser probe and HLS loader report 422 for unusable manifests instead of hanging', async () => {
  const previousLocation = globalThis.location;
  globalThis.location = { protocol: 'https:', hostname: 'putra1996.github.io', origin: 'https://putra1996.github.io' };
  setStaticHostForTests(true);
  setEdgeRelayForTests(false);
  setCustomRelayUrl('');
  resetRelayStateForTests();
  let body = encryptManifest(blackout);
  const mockFetch = async () => new Response(body, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  try {
    assert.equal(await probeStreamViaBridge(oxygen, { fetchImpl: mockFetch, allowGateways: false }), 'offline');
    assert.equal(await probeStreamViaBridge(legacyHost, { fetchImpl: mockFetch, allowGateways: false }), 'offline');
    const Loader = createStaticBridgeHlsLoader(mockFetch);
    const initial = await loadWithBridge(Loader, oxygen);
    assert.equal(initial.error?.code, 422);
    assert.match(initial.error.text, /hak siar/i);
    const level = await loadWithBridge(Loader, oxygen, 'level');
    assert.equal(level.error?.code, 422);
    body = legacy;
    assert.equal((await loadWithBridge(Loader, oxygen)).error?.code, 422);
    body = drm;
    assert.equal((await loadWithBridge(Loader, oxygen)).error?.code, 422, 'DRM validation errors must reach onError');
    body = live;
    assert.equal(await probeStreamViaBridge(oxygen, { fetchImpl: mockFetch, allowGateways: false }), 'online');
    assert.match((await loadWithBridge(Loader, oxygen)).response.data, /jy76tr0001\.ts/);
    const relayErrorLoader = createStaticBridgeHlsLoader(async () => new Response(JSON.stringify({ error: 'Siaran dibatasi hak siar.' }), { status: 422, headers: { 'content-type': 'application/json' } }));
    const relayed = await loadWithBridge(relayErrorLoader, oxygen);
    assert.equal(relayed.error?.code, 422);
    assert.match(relayed.error.text, /hak siar/i);
  } finally {
    setCustomRelayUrl('');
    setEdgeRelayForTests(null);
    setStaticHostForTests(false);
    resetRelayStateForTests();
    globalThis.location = previousLocation;
  }
});

test('HLS validation rejects known identity conflicts inside ordinary and nested master playlists', () => {
  const child = 'https://op-group1-swiftservehd-1.dens.tv/s/s07/01.m3u8';
  const source = 'https://other.example/indonesia/master.m3u8';
  const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1500000\n${child}\n`;
  const nested = `https://relay.example/api/relay?url=${encodeURIComponent(child)}`;
  const double = `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(nested)}`;
  const code = 'catalog-identity-conflict';
  assert.equal(unplayableHlsUrl(child)?.code, code);
  assert.equal(unplayableHlsUrl('https://DENS.TV./s/%53%30%37/01.m3u8')?.code, code);
  assert.equal(unplayableHlsManifest(master, source)?.code, code);
  assert.equal(unplayableHlsManifest(`#EXTM3U\n#EXT-X-MEDIA:TYPE=VIDEO,URI="${double}"\n`, source)?.code, code);
  assert.equal(unplayableHlsUrl('http://khano.nng.cloudns.us/live/m3u8/id/b630a001384603f.m3u8')?.code, code);
  assert.equal(unplayableHlsUrl('https://cdn-uw2-prod.tsv2.amagi.tv/linear/amg02873-kravemedia-mtrspt1-distrotv/playlist.m3u8')?.code, code);
  assert.equal(unplayableHlsUrl('https://dens.tv.attacker.example/s/s07/01.m3u8'), null);
  assert.equal(unplayableHlsUrl('https://op-group1-swiftservehd-1.dens.tv/s/s08/01.m3u8'), null);
  assert.equal(unplayableHlsUrl('https://cdn.nng.cloudns.us/live/m3u8/id/other.m3u8'), null);
  assert.equal(unplayableHlsManifest('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nchild.m3u8\n', source), null);
});

test('edge relay rejects a misleading HLS variant before probing or serving it', async () => {
  const previousFetch = globalThis.fetch;
  const masterUrl = 'https://provider.example/antv/master.m3u8';
  const redirectUrl = 'https://provider.example/antv/redirect.m3u8';
  const child = 'https://op-group1-swiftservehd-1.dens.tv/s/s07/01.m3u8';
  const knownWrapper = 'http://cdn.nng.cloudns.us/live/m3u8/id/b630a001384603f.m3u8';
  const goodUrl = 'https://provider.example/other.m3u8';
  const calls = [];
  globalThis.fetch = async url => {
    const href = String(url);
    calls.push(href);
    if (href === masterUrl) return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1500000\n${child}\n`, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    if (href === redirectUrl) return new Response(null, { status: 302, headers: { location: child } });
    if (href === goodUrl) return new Response(live, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    throw new Error(`Unexpected request ${href}`);
  };
  try {
    for (const source of [masterUrl, redirectUrl, knownWrapper, child]) {
      const probe = await edgeRelayHandler(edgeRequest(source, '&probe=1'));
      const result = await probe.json();
      assert.equal(result.ok, false);
      assert.equal(result.reason, 'catalog-identity-conflict');
      for (const suffix of ['', '&rewrite=0']) {
        const response = await edgeRelayHandler(edgeRequest(source, suffix));
        assert.equal(response.status, 422);
        assert.match((await response.json()).error, /identitas kanal/i);
      }
    }
    assert.equal((await (await edgeRelayHandler(edgeRequest(goodUrl, '&probe=1'))).json()).ok, true);
    assert.equal((await edgeRelayHandler(edgeRequest(goodUrl))).status, 200);
    assert.equal(calls.includes(child), false, 'the quarantined variant must not be requested');
    assert.equal(calls.includes(knownWrapper), false, 'a known wrapper must be rejected before fetching');
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('local server rejects misleading HLS variants in both probe and signed playback', async () => {
  const masterUrl = 'https://provider.example/antv/master.m3u8';
  const redirectUrl = 'https://provider.example/antv/redirect.m3u8';
  const child = 'https://op-group1-swiftservehd-1.dens.tv/s/s07/01.m3u8';
  const knownWrapper = 'http://khano.nng.cloudns.us/live/m3u8/id/b630a001384603f.m3u8';
  const goodUrl = 'https://provider.example/other.m3u8';
  const calls = [];
  const upstream = async url => {
    calls.push(url);
    let body;
    if (url === masterUrl) body = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1500000\n${child}\n`;
    else if (url === goodUrl || url === redirectUrl) body = live;
    else throw new Error(`Unexpected request ${url}`);
    const response = Readable.from([Buffer.from(body)]);
    response.headers = { 'content-type': 'application/vnd.apple.mpegurl' };
    response.statusCode = 200;
    return { response, finalUrl: url === redirectUrl ? child : url };
  };
  const service = createApplication({ signingKey: 'identity-guard-test', upstream: { requestPublic: upstream } });
  const server = http.createServer(service.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const channels = { master: masterUrl, redirect: redirectUrl, wrapper: knownWrapper, child, good: goodUrl };
    const response = await fetch(`${base}/api/probe`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channels: Object.entries(channels).map(([id, url]) => ({ id, url })) }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).results, { master: 'offline', redirect: 'offline', wrapper: 'offline', child: 'offline', good: 'online' });
    for (const source of [masterUrl, redirectUrl, knownWrapper, child]) {
      const result = await fetch(`${base}${service.signer.sign(source, {})}`);
      assert.equal(result.status, 422);
      assert.equal((await result.json()).code, 'catalog-identity-conflict');
    }
    assert.equal((await fetch(`${base}${service.signer.sign(goodUrl, {})}`)).status, 200);
    assert.equal(calls.includes(child), false);
    assert.equal(calls.includes(knownWrapper), false);
  } finally {
    await service.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('browser bridge rejects an HLS wrapper with a quarantined variant', async () => {
  const previousLocation = globalThis.location;
  globalThis.location = { protocol: 'https:', hostname: 'putra1996.github.io', origin: 'https://putra1996.github.io' };
  setStaticHostForTests(true);
  setEdgeRelayForTests(false);
  setCustomRelayUrl('');
  resetRelayStateForTests();
  const source = 'https://provider.example/antv/master.m3u8';
  const child = 'https://op-group1-swiftservehd-1.dens.tv/s/s07/01.m3u8';
  const requests = [];
  const mockFetch = async url => {
    requests.push(String(url));
    return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1500000\n${child}\n`, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  };
  try {
    assert.equal(await probeStreamViaBridge(source, { fetchImpl: mockFetch, allowGateways: false }), 'offline');
    const Loader = createStaticBridgeHlsLoader(mockFetch);
    const result = await loadWithBridge(Loader, source);
    assert.equal(result.error?.code, 422);
    assert.match(result.error?.text, /identitas kanal/i);
    assert.equal(requests.includes(child), false);
  } finally {
    setCustomRelayUrl('');
    setEdgeRelayForTests(null);
    setStaticHostForTests(false);
    resetRelayStateForTests();
    globalThis.location = previousLocation;
  }
});
