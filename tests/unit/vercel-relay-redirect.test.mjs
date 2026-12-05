import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../../api/relay.js';

const MANIFEST = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nsegment.ts\n';

function stubFetch() {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    return new Response(MANIFEST, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  };
  return {
    calls,
    restore: () => { globalThis.fetch = original; },
  };
}

function relayRequest(origin, target, extra = '') {
  return new Request(`${origin}/api/relay?url=${encodeURIComponent(target)}${extra}`);
}

test('Vercel relay hands proxyable playback to the Cloudflare Worker (307)', async () => {
  const target = 'https://cdn.example/live/index.m3u8';
  const response = await handler(relayRequest('https://free-tv-seven.vercel.app', target));
  assert.equal(response.status, 307);
  const location = response.headers.get('location') || '';
  assert.match(location, /^https:\/\/lively-meadow-c248\.puraputra04\.workers\.dev/);
  assert.ok(location.includes(encodeURIComponent(target)), location);
  assert.equal(response.headers.get('x-relay'), 'cloudflare');
  assert.match(response.headers.get('access-control-allow-origin') || '', /\*/);
});

test('?proxy=1 keeps the request on the Vercel relay (Cloudflare failover path)', async () => {
  const stub = stubFetch();
  try {
    const response = await handler(relayRequest('https://free-tv-seven.vercel.app', 'https://cdn.example/live/index.m3u8', '&proxy=1'));
    assert.notEqual(response.status, 307);
    assert.equal(stub.calls.length, 1, 'request diproksi lokal, bukan dialihkan');
    assert.match(stub.calls[0], /^https:\/\/cdn\.example\/live\/index\.m3u8$/);
  } finally {
    stub.restore();
  }
});

test('ports Cloudflare cannot reach stay on the Vercel relay', async () => {
  const stub = stubFetch();
  try {
    const response = await handler(relayRequest('https://free-tv-seven.vercel.app', 'https://cdn.example:9000/live/index.m3u8'));
    assert.notEqual(response.status, 307);
    assert.equal(response.status, 200);
    assert.equal(stub.calls.length, 1);
  } finally {
    stub.restore();
  }
});

test('deployments without the owner Worker are never redirected', async () => {
  const stub = stubFetch();
  try {
    const response = await handler(relayRequest('https://my-fork.vercel.app', 'https://cdn.example/live/index.m3u8'));
    assert.notEqual(response.status, 307);
    assert.equal(response.status, 200);
  } finally {
    stub.restore();
  }
});

test('private targets are rejected before any relay decision', async () => {
  const response = await handler(relayRequest('https://free-tv-seven.vercel.app', 'http://127.0.0.1/secret.m3u8'));
  assert.equal(response.status, 403);
});
