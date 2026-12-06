import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCastMedia,
  buildCastStreamUrl,
  castContentType,
  castUnsupportedReason,
  hasLockedUpstreamHeaders,
  planCastAttempts,
  rankCastCandidates,
} from '../../src/lib/cast-media.js';

const RELAY = 'https://lively-meadow-c248.puraputra04.workers.dev';
const VERCEL_RELAY = 'https://free-tv-seven.vercel.app/api/relay';

test('sumber https tanpa header dikirim apa adanya ke TV', () => {
  const url = 'https://stream.example.com/live/index.m3u8';
  assert.equal(buildCastStreamUrl(url, { relays: [RELAY] }), url);
});

test('sumber yang butuh Referer dibungkus relay https (header disuntikkan server)', () => {
  const url = 'https://live.cnnindonesia.com/transtv/smil:transtv.smil/playlist.m3u8';
  const castUrl = buildCastStreamUrl(url, {
    headers: { referer: 'https://www.cnnindonesia.com/' },
    relays: [RELAY],
  });
  assert.ok(castUrl.startsWith(`${RELAY}?url=`), castUrl);
  assert.match(castUrl, /rewrite=1/);
  const encoded = castUrl.slice(`${RELAY}?url=`.length).split('&')[0];
  assert.equal(decodeURIComponent(encoded), url, 'URL sumber ter-encode utuh');
});

test('sumber http:// selalu lewat relay karena perangkat Cast hanya menerima https', () => {
  const castUrl = buildCastStreamUrl('http://iptv.example.com:8000/live.m3u8', { relays: [RELAY] });
  assert.ok(castUrl.startsWith('https://'), castUrl);
  assert.ok(castUrl.includes(encodeURIComponent('http://iptv.example.com:8000/live.m3u8')));
});

test('host yang memang butuh relay (mis. dens.tv) tetap dibungkus walau tanpa header', () => {
  const castUrl = buildCastStreamUrl('https://live.dens.tv/hls/abc/index.m3u8', { relays: [RELAY] });
  assert.ok(castUrl.startsWith(`${RELAY}?url=`), castUrl);
});

test('tanpa relay aktif, sumber http tidak bisa dikirim ke TV dan alasannya jelas', () => {
  assert.equal(buildCastStreamUrl('http://old.example.com/live.m3u8', { relays: [] }), '');
  const media = buildCastMedia({ url: 'http://old.example.com/live.m3u8', name: 'Lama' }, { relays: [] });
  assert.equal(media.ok, false);
  assert.match(media.reason, /relay/i);
});

test('header sumber ikut dikirim ke relay lewat query agar CDN tidak menolak TV', () => {
  const castUrl = buildCastStreamUrl('https://live.dens.tv/hls/abc/index.m3u8', {
    headers: { referer: 'https://www.dens.tv/', origin: 'https://www.dens.tv' },
    relays: [RELAY],
  });
  assert.match(castUrl, new RegExp(`referer=${encodeURIComponent('https://www.dens.tv/')}`), castUrl);
  assert.match(castUrl, new RegExp(`origin=${encodeURIComponent('https://www.dens.tv')}`), castUrl);
});

test('relay same-origin mendapat tanda proxy agar tidak dialihkan balik ke Worker', () => {
  const castUrl = buildCastStreamUrl('https://stream.example.com/live.m3u8', {
    headers: { referer: 'https://example.com/' },
    relays: [VERCEL_RELAY],
    sameOriginRelay: VERCEL_RELAY,
  });
  assert.match(castUrl, /&proxy=1$/);
});

test('relay khusus dengan placeholder {url} dipakai sesuai formatnya', () => {
  const castUrl = buildCastStreamUrl('https://stream.example.com/live.m3u8', {
    headers: { origin: 'https://example.com' },
    relays: ['https://relay.example.net/play/{url}'],
  });
  assert.ok(castUrl.startsWith(`https://relay.example.net/play/${encodeURIComponent('https://stream.example.com/live.m3u8')}`), castUrl);
});

test('tipe media ditentukan dari alamat sumber, bukan alamat relay', () => {
  assert.equal(castContentType('https://a.example.com/live/index.m3u8'), 'application/x-mpegurl');
  assert.equal(castContentType('https://a.example.com/movie.mp4'), 'video/mp4');
  assert.equal(castContentType('https://a.example.com/manifest.mpd'), 'application/dash+xml');
  const media = buildCastMedia(
    { url: 'https://a.example.com/live/index.m3u8', name: 'Contoh', headers: { referer: 'https://a.example.com/' } },
    { relays: [RELAY] },
  );
  assert.equal(media.ok, true);
  assert.equal(media.contentType, 'application/x-mpegurl');
  assert.equal(media.streamType, 'LIVE');
  assert.equal(media.viaRelay, true);
});

test('kanal ber-DRM dan kanal Oxygen terenkripsi ditolak sebelum sesi dibuka', () => {
  assert.match(castUnsupportedReason({ url: 'https://a.example.com/x.m3u8', drm: { type: 'widevine' } }), /DRM/);
  assert.match(castUnsupportedReason({ url: 'https://mm.oxygen.id/live/abc/playlist.m3u8' }), /Oxygen/);
  assert.equal(castUnsupportedReason({ url: 'https://a.example.com/x.m3u8' }), '');
  const media = buildCastMedia({ url: 'https://a.example.com/x.m3u8', drm: { type: 'widevine' }, name: 'DRM' }, { relays: [RELAY] });
  assert.equal(media.ok, false);
});

test('kandidat tanpa DRM dan https dicoba lebih dulu saat failover', () => {
  const ranked = rankCastCandidates([
    { id: 'drm', url: 'https://a.example.com/x.m3u8', drm: { type: 'widevine' } },
    { id: 'http', url: 'http://b.example.com/x.m3u8' },
    { id: 'https', url: 'https://c.example.com/x.m3u8' },
    { id: 'kosong' },
  ]);
  assert.deepEqual(ranked.map(item => item.id), ['https', 'http', 'drm']);
  assert.equal(hasLockedUpstreamHeaders({ referer: 'https://x' }), true);
  assert.equal(hasLockedUpstreamHeaders({}), false);
});

test('setiap server dicoba dulu pada relay utama, lalu relay cadangan', () => {
  const candidates = rankCastCandidates([
    { id: 'a', name: 'A', url: 'https://live.dens.tv/a/index.m3u8' },
    { id: 'b', name: 'B', url: 'https://live.dens.tv/b/index.m3u8' },
    { id: 'direct', name: 'D', url: 'https://open.example.com/d.m3u8' },
    { id: 'drm', name: 'X', url: 'https://x.example.com/x.m3u8', drm: { type: 'widevine' } },
  ]);
  const attempts = planCastAttempts(candidates, [RELAY, VERCEL_RELAY], VERCEL_RELAY);

  assert.deepEqual(
    attempts.map(item => `${item.channel.id}:${item.direct ? 'langsung' : (item.relays[0] || 'direct')}`),
    [
      `a:${RELAY}`, `a:${VERCEL_RELAY}`, `a:langsung`,
      `b:${RELAY}`, `b:${VERCEL_RELAY}`, `b:langsung`,
      `direct:direct`,
    ],
  );
  assert.equal(attempts.some(item => item.channel.id === 'drm'), false, 'kanal DRM tidak dimasukkan ke rencana');
  assert.ok(attempts.every(item => item.sameOriginRelay === VERCEL_RELAY));
});

test('relay non-https ditolak; yang tersisa hanya percobaan langsung sebagai usaha terakhir', () => {
  const attempts = planCastAttempts(
    [{ id: 'a', url: 'https://live.dens.tv/a/index.m3u8' }],
    ['http://relay-tidak-aman.example.com'],
  );
  assert.equal(attempts.length, 1, 'tidak memakai relay non-https');
  assert.equal(attempts[0].direct, true);
  assert.equal(planCastAttempts([{ id: 'a', url: 'https://live.dens.tv/a/index.m3u8' }], ['http://relay-tidak-aman.example.com'], '', { includeDirectLast: false }).length, 0);
});

test('percobaan "langsung" mengirim URL sumber apa adanya walau butuh header', () => {
  const attempt = planCastAttempts(
    [{ id: 'a', url: 'https://live.dens.tv/a/index.m3u8', headers: { referer: 'https://www.dens.tv/' } }],
    [RELAY],
  ).find(item => item.direct);
  assert.ok(attempt, 'ada percobaan langsung');
  const media = buildCastMedia(attempt.channel, { relays: [], forceDirect: true });
  assert.equal(media.ok, true);
  assert.equal(media.url, 'https://live.dens.tv/a/index.m3u8');
  assert.equal(media.viaRelay, false);
});
