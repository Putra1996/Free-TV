import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../../api/mcmc.js';

const SAMPLE = `#EXTM3U
#EXTINF:-1 tvg-id="ch-004-0004" tvg-name="iNews" group-title="ETV Lite - Nasional",iNews
https://nonton.mcmc.my.id/live/ch-004-0004.m3u8
#EXTINF:-1 tvg-id="cubmu-227" tvg-name="tvN MOVIES" group-title="ETV Lite - Movies",tvN MOVIES
https://nonton.mcmc.my.id/live/cubmu-227.mpd
`;

test('proxy /api/mcmc meneruskan playlist apa adanya + hitungan kanal', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(SAMPLE, { status: 200 });
  try {
    const response = await handler(new Request('https://example.test/api/mcmc'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('x-tivora-channels'), '2');
    assert.equal(await response.text(), SAMPLE);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('proxy /api/mcmc tetap 200 ketika sumber menolak', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('ditolak', { status: 403 });
  try {
    const response = await handler(new Request('https://example.test/api/mcmc'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-tivora-error'), 'status 403');
    assert.match(await response.text(), /^#EXTM3U/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('proxy /api/mcmc menjawab 204 untuk preflight', async () => {
  const response = await handler(new Request('https://example.test/api/mcmc', { method: 'OPTIONS' }));
  assert.equal(response.status, 204);
});
