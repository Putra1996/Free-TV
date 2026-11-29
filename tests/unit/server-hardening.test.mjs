import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../server.js';
import { PlaybackClient } from '../../src/lib/playback-client.js';

async function startFixture() {
  let receivedInputUrl = '';
  const service = createApplication({
    port: 0,
    signingKey: 'server-hardening-test-key',
    compatibility: {
      capacity: 2,
      create: async ({ input }) => {
        receivedInputUrl = input;
        return { ready: Promise.resolve(), diagnostics: () => ({ speed: 1 }), stop: async () => {} };
      },
    },
  });
  const server = http.createServer(service.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const actualPort = server.address().port;
  service.setPort(actualPort);
  return {
    base: `http://127.0.0.1:${actualPort}`,
    actualPort,
    receivedInputUrl: () => receivedInputUrl,
    signer: service.signer,
    end: async () => {
      await service.close();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

test('dynamic port propagation updates loopback conversion inputUrl on ephemeral ports', async () => {
  const app = await startFixture();
  try {
    const streamUrl = app.signer.sign('https://media.example/live.m3u8');
    const response = await fetch(`${app.base}/api/compat/acquire`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ownerId: randomUUID(), requestId: randomUUID(), generation: 1, streamUrl, quality: '720', mode: 'full' }),
    });
    assert.equal(response.status, 200);
    assert.ok(app.receivedInputUrl().startsWith(`http://127.0.0.1:${app.actualPort}/api/stream?token=`));
  } finally {
    await app.end();
  }
});

test('large playlist JSON payloads are gzip-compressed when client accepts gzip', async () => {
  const app = await startFixture();
  try {
    const entries = Array.from({ length: 40 }, (_, index) => `#EXTINF:-1 group-title="Berita",Channel ${index + 1}\nhttps://media.example/ch-${index + 1}.m3u8`).join('\n');
    const response = await fetch(`${app.base}/api/playlist/file`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept-encoding': 'gzip' },
      body: JSON.stringify({ name: 'Paket Uji', filename: 'uji.m3u8', content: `#EXTM3U\n${entries}` }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-encoding'), 'gzip');
    const body = await response.json();
    assert.equal(body.channels.length, 40);
    assert.equal(body.name, 'Paket Uji');
  } finally {
    await app.end();
  }
});

test('health endpoint exposes transcoding capability and prewarm gracefully handles mixed URLs', async () => {
  const app = await startFixture();
  try {
    const health = await (await fetch(`${app.base}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(typeof health.transcoding, 'boolean');

    const prewarm = await fetch(`${app.base}/api/play/prewarm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ urls: ['http://8.8.8.8/live.m3u8', 'http://127.0.0.1/blocked.m3u8', 'not-a-url'] }),
    });
    assert.equal(prewarm.status, 200);
    const data = await prewarm.json();
    assert.equal(data.ok, true);
    assert.equal(data.warmed, 1);
  } finally {
    await app.end();
  }
});

test('PlaybackClient deduplicates concurrent token requests and caches prefetched channels', async () => {
  let playCalls = 0;
  let prewarmCalls = 0;
  const client = new PlaybackClient({
    request: async (path, data) => {
      if (path === '/api/play') {
        playCalls++;
        await new Promise(resolve => setTimeout(resolve, 15));
        return { streamUrl: `/api/stream?u=${encodeURIComponent(data.url)}`, kind: 'hls', capabilities: { transcoding: true } };
      }
      if (path === '/api/play/prewarm') {
        prewarmCalls++;
        return { ok: true, warmed: data.urls.length };
      }
      return { ok: true };
    },
  });

  const channel = { id: 'ch-1', name: 'Satu', url: 'https://8.8.8.8/one.m3u8', headers: {} };
  const [first, second] = await Promise.all([
    client.source(channel, new AbortController().signal),
    client.source(channel, new AbortController().signal),
  ]);
  assert.equal(playCalls, 1);
  assert.equal(first.streamUrl, second.streamUrl);

  client.prefetch(channel);
  await client.source(channel, new AbortController().signal);
  assert.equal(playCalls, 1);

  client.prewarm([channel, { id: 'ch-2', name: 'Dua', url: 'https://1.1.1.1/two.m3u8', headers: {} }]);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(prewarmCalls, 1);
});
