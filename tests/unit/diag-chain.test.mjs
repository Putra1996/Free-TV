import test from 'node:test';
import assert from 'node:assert/strict';

const mod = await import('../../api/diag.js');

function stub(steps) {
  const seen = [];
  globalThis.fetch = async input => {
    const url = String(input);
    seen.push(url);
    const handler = steps.find(([needle]) => url.includes(needle));
    if (!handler) return new Response('nope', { status: 404 });
    return handler[1]();
  };
  return seen;
}

const realFetch = globalThis.fetch;

test('mode rantai menguji ping, manifest, lalu segmen pertama', async () => {
  const seen = stub([
    ['ping=1', () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })],
    ['index.m3u8', () => new Response('#EXTM3U\n#EXTINF:3,\nseg1.ts\n', { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } })],
    ['seg1.ts', () => new Response(new Uint8Array([0x47, 0, 0]), { status: 200, headers: { 'content-type': 'video/mp2t' } })],
  ]);
  try {
    const res = await mod.default(new Request('https://free-tv-seven.vercel.app/api/diag?chain=1&url=https%3A%2F%2Frelay.workers.dev%2F&host=cdn2-reg2'));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.steps.map(step => step.label), ['ping', 'manifest', 'segment']);
    assert.equal(body.steps[2].firstByte, 0x47, 'byte pertama MPEG-TS harus 0x47');
    assert.ok(seen.some(url => url.includes('cdn2-reg2.mm.oxygen.id')), 'host uji harus dipakai');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('host relay workers.dev diizinkan, host lain tetap ditolak', async () => {
  globalThis.fetch = realFetch;
  const denied = await mod.default(new Request('https://free-tv-seven.vercel.app/api/diag?url=https%3A%2F%2Fevil.example.com%2Fx'));
  assert.equal(denied.status, 403);
  const allowed = await mod.default(new Request('https://free-tv-seven.vercel.app/api/diag?url=https%3A%2F%2Frelay.workers.dev%2F%3Fping%3D1'));
  assert.notEqual(allowed.status, 403);
});
