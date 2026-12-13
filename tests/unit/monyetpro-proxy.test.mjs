import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../../api/monyetpro.js';

const SAMPLE = `#EXTM3U
#EXTINF:-1 tvg-id="sctv" group-title="Nasional",SCTV HD
https://cdn.example/sctv.m3u8
#EXTINF:-1 tvg-id="rcti" group-title="Nasional",RCTI HD
https://cdn.example/rcti.m3u8
`;

function mockFetch(status = 200, body = SAMPLE) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(body, { status });
  return () => { globalThis.fetch = original; };
}

test('satu sumber: playlist diteruskan dengan data-source MonyetPro', async () => {
  const restore = mockFetch();
  try {
    const response = await handler(new Request('https://e.test/api/monyetpro?src=vision'));
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-tivora-channels'), '2');
    assert.match(text, /data-source="MonyetPro"/);
    assert.match(text, /SCTV HD/);
    assert.doesNotMatch(text, /\(vision\)/);
  } finally { restore(); }
});

test('gabungan: tiap kanal diberi akhiran sumber', async () => {
  const restore = mockFetch();
  try {
    const response = await handler(new Request('https://e.test/api/monyetpro?src=all'));
    const text = await response.text();
    // 7 sumber x 2 kanal
    assert.equal(response.headers.get('x-tivora-channels'), '14');
    assert.match(text, /SCTV HD \(vision\)/);
    assert.match(text, /RCTI HD \(event-vision\)/);
  } finally { restore(); }
});

test('sumber menolak: tetap 200 + M3U valid + X-Tivora-Error', async () => {
  const restore = mockFetch(403, 'Forbidden');
  try {
    const response = await handler(new Request('https://e.test/api/monyetpro?src=unifi'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-tivora-error'), 'status 403');
    assert.match(await response.text(), /^#EXTM3U/);
  } finally { restore(); }
});

test('audit mengembalikan ringkasan JSON semua sumber', async () => {
  const restore = mockFetch();
  try {
    const response = await handler(new Request('https://e.test/api/monyetpro?audit=1'));
    const report = await response.json();
    assert.equal(report.sources.length, 7);
    assert.equal(report.sources[0].channels, 2);
    assert.equal(report.sources[0].isM3U, true);
    assert.equal(report.sources[0].drmClearKey, 0);
  } finally { restore(); }
});

test('baris #KODIPROP ikut diteruskan (playlist DASH ClearKey)', async () => {
  const dash = `#EXTM3U
#EXTINF:-1 tvg-id="u1" group-title="Unifi",TV1 HD
#KODIPROP:inputstream=inputstream.adaptive
#KODIPROP:inputstream.adaptive.license_type=clearkey
#KODIPROP:inputstream.adaptive.license_key=aaaa:bbbb
https://cdn.example/tv1.mpd
`;
  const restore = mockFetch(200, dash);
  try {
    const response = await handler(new Request('https://e.test/api/monyetpro?src=unifi'));
    const text = await response.text();
    assert.equal(response.headers.get('x-tivora-channels'), '1');
    assert.match(text, /#KODIPROP:inputstream.adaptive.license_key=aaaa:bbbb/);
    assert.match(text, /https:\/\/cdn\.example\/tv1\.mpd/);
  } finally { restore(); }
});

test('src tidak dikenal dijawab M3U kosong dengan penanda galat', async () => {
  const response = await handler(new Request('https://e.test/api/monyetpro?src=ngawur'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-tivora-error'), 'src tidak dikenal');
});
