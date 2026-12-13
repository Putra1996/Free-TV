import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../../api/diag.js';

test('menolak host di luar mm.oxygen.id', async () => {
  const response = await handler(new Request('https://e.test/api/diag?url=https://cdn.example/a.ts'));
  assert.equal(response.status, 403);
});

test('melaporkan status, ukuran, dan cap jari isi segmen', async () => {
  const originalFetch = globalThis.fetch;
  const payload = new Uint8Array([0x47, 0x40, 0x11, 0x10, 1, 2, 3, 4]);
  globalThis.fetch = async () => new Response(payload, { status: 200, headers: { 'content-type': 'video/mp2t' } });
  try {
    const response = await handler(new Request('https://e.test/api/diag?url=https://cdn1-reg2.mm.oxygen.id/hls/sctv/abc.ts'));
    const report = await response.json();
    assert.equal(report.status, 200);
    assert.equal(report.bytes, 8);
    assert.equal(report.contentType, 'video/mp2t');
    assert.match(report.sha1, /^[0-9a-f]{12}$/);
    assert.match(report.head, /^G@/);
  } finally { globalThis.fetch = originalFetch; }
});

test('mengizinkan host DensTV (jalur cadangan pemutaran di Pages)', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  try {
    const response = await handler(new Request('https://e.test/api/diag?url=https://op-flashcon-digdayahd-1.dens.tv/h/h06/01.m3u8'));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).bytes, 3);
  } finally { globalThis.fetch = originalFetch; }
});
