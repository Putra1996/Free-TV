import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../worker/index.js';
import {
  getCloudflareRelayUrl,
  getPlaybackEdgeRelayUrl,
  hasBackgroundProbeRelay,
  hasDefaultCloudflareRelay,
  resetRelayStateForTests,
  setCloudflareRelayUrl,
  setCustomRelayUrl,
} from '../../src/lib/https-relay.js';
import { setEdgeRelayForTests, setStaticHostForTests } from '../../src/lib/runtime.js';

const WORKER_ORIGIN = 'https://relay.example.workers.dev';
const OWNER_PAGES = 'https://putra1996.github.io';
const DEFAULT_RELAY = 'https://lively-meadow-c248.puraputra04.workers.dev';

const mediaPlaylist = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:4',
  '#EXT-X-KEY:METHOD=AES-128,URI="keys/key.bin"',
  '#EXTINF:4,',
  'seg1.ts',
  '#EXTINF:4,',
  'https://other.example/seg2.ts',
  '',
].join('\n');

async function withUpstream(handler, run) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => handler(String(input), init);
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

function relay(query = '', { method = 'GET', origin = OWNER_PAGES, headers = {} } = {}) {
  return new Request(`${WORKER_ORIGIN}/?${query}`, {
    method,
    headers: { ...(origin === null ? {} : { Origin: origin }), ...headers },
  });
}

test('worker relay answers CORS preflight and health checks', async () => {
  const preflight = await worker.fetch(relay('', { method: 'OPTIONS' }), {});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

  const ping = await worker.fetch(relay('ping=1'), {});
  assert.equal(ping.status, 200);
  assert.equal((await ping.json()).relay, 'tivora-workers');
});

test('worker relay rejects requests without a target or with unsafe targets', async () => {
  const missing = await worker.fetch(relay(''), {});
  assert.equal(missing.status, 400);
  assert.equal(missing.headers.get('access-control-allow-origin'), '*');

  const invalid = await worker.fetch(relay('url=not-a-url'), {});
  assert.equal(invalid.status, 400);

  const privateHost = await worker.fetch(relay(`url=${encodeURIComponent('http://192.168.1.9/live.m3u8')}`), {});
  assert.equal(privateHost.status, 403);

  const selfLoop = await worker.fetch(relay(`url=${encodeURIComponent(`${WORKER_ORIGIN}/x.m3u8`)}`), {});
  assert.equal(selfLoop.status, 403);
}, { timeout: 5000 });

test('worker relay refuses foreign websites but allows native players', async () => {
  await withUpstream(
    async () => new Response(mediaPlaylist, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    async () => {
      const foreign = await worker.fetch(relay(`url=${encodeURIComponent('https://cdn.example/live/index.m3u8')}`, { origin: 'https://evil.example' }), {});
      assert.equal(foreign.status, 403);

      const noOrigin = await worker.fetch(relay(`url=${encodeURIComponent('https://cdn.example/live/index.m3u8')}`, { origin: null }), {});
      assert.equal(noOrigin.status, 200);

      const envAllowed = await worker.fetch(
        relay(`url=${encodeURIComponent('https://cdn.example/live/index.m3u8')}`, { origin: 'https://my.example' }),
        { ALLOWED_ORIGINS: 'https://my.example' },
      );
      assert.equal(envAllowed.status, 200);
    },
  );
});

test('worker relay rewrites HLS playlists back through itself', async () => {
  await withUpstream(
    async () => new Response(mediaPlaylist, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    async () => {
      const res = await worker.fetch(relay(`url=${encodeURIComponent('https://cdn.example/live/index.m3u8')}`), {});
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /vnd\.apple\.mpegurl/);
      assert.equal(res.headers.get('x-final-url'), 'https://cdn.example/live/index.m3u8');

      const body = await res.text();
      assert.ok(body.startsWith('#EXTM3U'));
      const lines = body.split('\n');
      assert.equal(lines[4], `${WORKER_ORIGIN}/?url=${encodeURIComponent('https://cdn.example/live/seg1.ts')}`);
      assert.equal(lines[6], `${WORKER_ORIGIN}/?url=${encodeURIComponent('https://other.example/seg2.ts')}`);
      assert.match(lines[2], new RegExp(`URI="${WORKER_ORIGIN}/\\?url=${encodeURIComponent('https://cdn.example/live/keys/key.bin').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
    },
  );
});

test('worker relay keeps playlists verbatim when rewrite=0', async () => {
  await withUpstream(
    async () => new Response(mediaPlaylist, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    async () => {
      const res = await worker.fetch(
        relay(`url=${encodeURIComponent('https://cdn.example/live/index.m3u8')}&rewrite=0`),
        {},
      );
      assert.equal((await res.text()).trim(), mediaPlaylist.trim());
    },
  );
});

test('worker relay forwards upstream headers and streams media segments', async () => {
  let seenHeaders = null;
  await withUpstream(
    async (_url, init) => {
      seenHeaders = init?.headers;
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 206,
        headers: {
          'content-type': 'video/mp2t',
          'content-range': 'bytes 0-2/3',
          'accept-ranges': 'bytes',
        },
      });
    },
    async () => {
      const res = await worker.fetch(
        relay(
          `url=${encodeURIComponent('https://cdn.example/live/seg1.ts')}` +
            `&referer=${encodeURIComponent('https://cdn.example/')}` +
            `&ua=${encodeURIComponent('CustomUA/1.0')}`,
          { headers: { Range: 'bytes=0-2' } },
        ),
        {},
      );
      assert.equal(res.status, 206);
      assert.equal(res.headers.get('content-range'), 'bytes 0-2/3');
      assert.equal(res.headers.get('accept-ranges'), 'bytes');
      assert.equal(seenHeaders.get('referer'), 'https://cdn.example/');
      assert.equal(seenHeaders.get('user-agent'), 'CustomUA/1.0');
      assert.equal(seenHeaders.get('range'), 'bytes=0-2');
    },
  );
});

test('worker relay reports unreachable sources as JSON errors', async () => {
  await withUpstream(
    async () => {
      throw new TypeError('network down');
    },
    async () => {
      const res = await worker.fetch(relay(`url=${encodeURIComponent('https://cdn.example/live/index.m3u8')}`), {});
      assert.equal(res.status, 502);
      const payload = await res.json();
      assert.equal(payload.ok, false);
      assert.match(payload.error, /tidak dapat dihubungi/);
    },
  );
});

async function withOwnerPages(flagValue, run) {
  const previous = {
    location: globalThis.location,
    localStorage: globalThis.localStorage,
    flag: globalThis.__TIVORA_CLOUDFLARE_RELAY__,
  };
  const store = new Map();
  globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
  };
  globalThis.location = { protocol: 'https:', hostname: 'putra1996.github.io', pathname: '/Free-TV/', origin: OWNER_PAGES };
  if (flagValue === undefined) delete globalThis.__TIVORA_CLOUDFLARE_RELAY__;
  else globalThis.__TIVORA_CLOUDFLARE_RELAY__ = flagValue;
  setStaticHostForTests(true);
  setEdgeRelayForTests(false);
  setCustomRelayUrl('');
  setCloudflareRelayUrl('');
  try {
    await run(store);
  } finally {
    setCustomRelayUrl('');
    setCloudflareRelayUrl('');
    resetRelayStateForTests();
    setEdgeRelayForTests(null);
    setStaticHostForTests(false);
    globalThis.location = previous.location;
    globalThis.localStorage = previous.localStorage;
    if (previous.flag === undefined) delete globalThis.__TIVORA_CLOUDFLARE_RELAY__;
    else globalThis.__TIVORA_CLOUDFLARE_RELAY__ = previous.flag;
  }
}

test('owner Pages build uses the deployed Cloudflare relay by default', async () => {
  await withOwnerPages(true, async store => {
    assert.equal(hasDefaultCloudflareRelay(), true);
    assert.equal(getCloudflareRelayUrl(), DEFAULT_RELAY);
    assert.equal(getPlaybackEdgeRelayUrl(), DEFAULT_RELAY);
    assert.equal(hasBackgroundProbeRelay(), true);

    setCloudflareRelayUrl('https://custom-relay.example');
    assert.equal(getCloudflareRelayUrl(), 'https://custom-relay.example');
    assert.equal(store.get('tivora.cloudflare-relay-url.v1'), 'https://custom-relay.example');

    globalThis.location.hostname = 'someone-else.github.io';
    setCloudflareRelayUrl('');
    assert.equal(getCloudflareRelayUrl(), '', 'forks do not spend this account\u2019s quota');
  });
});

test('builds without the Cloudflare flag keep the previous relay order', async () => {
  await withOwnerPages(undefined, async () => {
    assert.equal(hasDefaultCloudflareRelay(), false);
    assert.equal(getCloudflareRelayUrl(), '');
    assert.equal(getPlaybackEdgeRelayUrl(), '');
    assert.equal(hasBackgroundProbeRelay(), false);
  });
});

test('worker relay honours probe=1 with JSON status instead of a playlist', async () => {
  await withUpstream(
    async () => new Response(mediaPlaylist, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    async () => {
      const res = await worker.fetch(relay(`url=${encodeURIComponent('https://cdn.example/live/index.m3u8')}&probe=1`), {});
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /application\/json/);
      const payload = await res.json();
      assert.equal(payload.status, 'online');
      assert.equal(payload.ok, true);
    },
  );

  await withUpstream(
    async () => new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } }),
    async () => {
      const payload = await (await worker.fetch(relay(`url=${encodeURIComponent('https://cdn.example/dead.m3u8')}&probe=1`), {})).json();
      assert.equal(payload.status, 'offline');
      assert.equal(payload.httpStatus, 403);
    },
  );

  // Master playlist: probe harus ikut memeriksa varian pertama.
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000\nchunklist.m3u8\n';
  await withUpstream(
    async input => (String(input).endsWith('chunklist.m3u8')
      ? new Response('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg.ts\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } })
      : new Response(master, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } })),
    async () => {
      const payload = await (await worker.fetch(relay(`url=${encodeURIComponent('https://cdn.example/live/master.m3u8')}&probe=1`), {})).json();
      assert.equal(payload.status, 'online');
      assert.match(payload.variant, /chunklist\.m3u8/);
    },
  );
});
