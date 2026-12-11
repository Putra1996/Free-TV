import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTvstreamPlaylist, wibStamp } from '../../lib/tvstream.mjs';
import handler from '../../api/tvstream.js';

const kickoff = Date.UTC(2026, 11, 11, 4, 30); // 11 Des 11:30 WIB
const sample = {
  data: [
    {
      matchId: 'match-live',
      matchTime: kickoff - 30 * 60 * 1000,
      status: 'live',
      leagueName: 'Premier League',
      leagueLogo: 'https://img.example/pl.png',
      homeName: 'GMSC',
      awayName: 'Waves FC',
      liveList: [{ name: 'Server 1' }, { name: 'Server 2' }, { name: 'Server 3' }, { name: 'Server 4' }],
    },
    {
      matchId: 'match-soon',
      matchTime: kickoff,
      status: 'upcoming',
      leagueName: 'Saudi Pro League',
      homeName: 'Al Qadsiah',
      awayName: 'Al Fateh',
      liveList: [{ name: 'Server 1' }, { name: 'Server 2' }],
    },
    {
      matchId: 'match-far',
      matchTime: kickoff + 5 * 24 * 60 * 60 * 1000,
      status: 'upcoming',
      leagueName: 'Serie A',
      homeName: 'A',
      awayName: 'B',
      liveList: [{ name: 'Server 1' }],
    },
    {
      matchId: 'match-past',
      matchTime: kickoff - 6 * 60 * 60 * 1000,
      status: 'upcoming',
      leagueName: 'Ligue 1',
      homeName: 'C',
      awayName: 'D',
      liveList: [{ name: 'Server 1' }],
    },
    {
      matchId: 'match-ended',
      matchTime: kickoff - 3 * 60 * 60 * 1000,
      status: 'ended',
      leagueName: 'La Liga',
      homeName: 'E',
      awayName: 'F',
      liveList: [{ name: 'Server 1' }],
    },
  ],
};

test('mengubah JSON TVStream menjadi playlist live event dengan multi-server', () => {
  const m3u = buildTvstreamPlaylist(sample, { now: kickoff });
  const lines = m3u.split('\n').filter(line => line.startsWith('#EXTINF'));
  assert.equal(lines.length, 6, '4 server untuk laga live + 2 server untuk laga terjadwal');
  assert.ok(m3u.startsWith('#EXTM3U'));

  assert.match(lines[0], /group-title="Live Event \| LIVE \| Premier League"/);
  assert.match(lines[0], /data-source="TVStream Indonesia"/);
  assert.match(lines[0], /tvg-id="match-live_srv1"/);
  assert.match(lines[0], /\[11\/12 11:00\] GMSC vs Waves FC \(Server 1\)$/);
  assert.match(lines[0], /tvg-logo="https:\/\/img\.example\/pl\.png"/);
  assert.match(lines[0], new RegExp(`tvg-start="${Math.round((kickoff - 30 * 60 * 1000) / 1000)}"`));

  assert.match(lines[4], /group-title="Live Event \| UPCOMING \| Saudi Pro League"/);
  assert.match(lines[4], /\[11\/12 11:30\] Al Qadsiah vs Al Fateh \(Server 1\)$/);

  const urls = m3u.split('\n').filter(line => line.startsWith('https://'));
  assert.deepEqual(urls.slice(0, 2), [
    'https://tvstreamindonesia.my.id/api/live-stream?matchId=match-live&serverIndex=0',
    'https://tvstreamindonesia.my.id/api/live-stream?matchId=match-live&serverIndex=1',
  ]);
  assert.equal(urls.length, 6);
});

test('laga yang sudah lewat atau terlalu jauh tidak dimasukkan', () => {
  const m3u = buildTvstreamPlaylist(sample, { now: kickoff });
  assert.equal(m3u.includes('match-past'), false);
  assert.equal(m3u.includes('match-far'), false);
  assert.equal(m3u.includes('match-ended'), false);
});

test('payload kosong atau rusak tetap menghasilkan playlist valid', () => {
  assert.equal(buildTvstreamPlaylist(null).trim().split('\n')[0], '#EXTM3U');
  assert.equal(buildTvstreamPlaylist({}).includes('#EXTINF'), false);
  assert.equal(buildTvstreamPlaylist({ data: [{ matchId: 'x', status: 'live', liveList: [] }] }).includes('#EXTINF'), false);
});

test('nama dengan tanda kutip atau baris baru tidak merusak atribut M3U', () => {
  const m3u = buildTvstreamPlaylist({
    data: [{
      matchId: 'm1',
      matchTime: kickoff,
      status: 'upcoming',
      leagueName: 'Cup "Spesial"',
      homeName: 'Klub\nBaru',
      awayName: 'Lawan',
      liveList: [{ name: 'Server 1' }],
    }],
  }, { now: kickoff });
  const line = m3u.split('\n').find(item => item.startsWith('#EXTINF'));
  assert.equal(/"/.test(line.slice(line.indexOf(',') + 1)), false, 'nama tidak boleh memuat kutip ganda');
  assert.equal(line.split('\n').length, 1, 'tidak boleh ada baris baru di dalam entri');
});

test('cap waktu WIB dihitung dari UTC+7', () => {
  assert.equal(wibStamp(Date.UTC(2026, 11, 11, 4, 30)), '11/12 11:30 WIB');
  assert.equal(wibStamp(Date.UTC(2026, 11, 11, 17, 5)), '12/12 00:05 WIB');
});

test('handler mengembalikan M3U dengan CORS dan header jumlah pertandingan', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(sample), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    const response = await handler(new Request('https://example.test/api/tvstream.m3u'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('x-tivora-matches'), '5');
    assert.match(response.headers.get('content-type'), /mpegurl/);
    const body = await response.text();
    assert.match(body, /#EXTINF:-1 tvg-id="match-soon_srv1"/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('handler tidak pernah membuat aplikasi error ketika situs sumber mati', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('network down'); };
  try {
    const response = await handler(new Request('https://example.test/api/tvstream.m3u'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-tivora-error'), 'fetch gagal');
    assert.equal((await response.text()).startsWith('#EXTM3U'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
  const originalStatus = globalThis.fetch;
  globalThis.fetch = async () => new Response('err', { status: 503 });
  try {
    const fallback = await handler(new Request('https://example.test/api/tvstream.m3u'));
    assert.equal(fallback.status, 200);
    assert.equal(fallback.headers.get('x-tivora-error'), 'status 503');
  } finally {
    globalThis.fetch = originalStatus;
  }
});
