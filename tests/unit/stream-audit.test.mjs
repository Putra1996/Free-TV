import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auditChannels,
  auditProblems,
  auditRowsToCsv,
  auditSummarySentence,
  bucketGroup,
  classifyAuditOutcome,
  createAuditRow,
  inspectChannelStream,
  summarizeAudit,
} from '../../src/lib/stream-audit.js';
import {
  fetchResourceViaBridge,
  isRelaySideFailure,
  probeStreamViaBridge,
  resetRelayStateForTests,
  setCloudflareRelayUrl,
  unwrapRelayUrl,
} from '../../src/lib/https-relay.js';

const LIVE_PLAYLIST = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:12\n#EXTINF:4,\nseg01.ts\n';
const LIVE_MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\nchunklist.m3u8\n';
const LIVE_CHILD = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg02.ts\n';
const DRM_PLAYLIST = '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://example"\n#EXTINF:3,\nsegment.ts\n';

function mediaResponse(type = 'video/mp2t') {
  return new Response(new Uint8Array([0x47, 0x40, 0x11, 0x10, 1, 2, 3, 4]), {
    status: 200,
    headers: { 'content-type': type },
  });
}

test('classifyAuditOutcome memisahkan masalah server dari bug aplikasi', () => {
  assert.equal(classifyAuditOutcome({ status: 'online' }), 'online');
  assert.equal(classifyAuditOutcome({ status: 'offline', code: 'hls-drm' }), 'rights');
  assert.equal(classifyAuditOutcome({ status: 'offline', code: 'oxygen-rights-blackout' }), 'rights');
  assert.equal(classifyAuditOutcome({ status: 'offline', code: 'oxygen-legacy-encoder' }), 'rights');
  // 403 dari host sumber = server menolak, bukan bug aplikasi.
  assert.equal(classifyAuditOutcome({ status: 'offline', statusCode: 403, via: 'direct' }), 'server');
  assert.equal(classifyAuditOutcome({ status: 'offline', statusCode: 404, via: 'edge-relay' }), 'server');
  // Relay kita sendiri yang gagal (kuota/5xx/CORS) = bagian aplikasi.
  assert.equal(classifyAuditOutcome({ status: 'offline', statusCode: 429, via: 'edge-relay' }), 'relay');
  assert.equal(classifyAuditOutcome({ status: 'offline', statusCode: 503, via: 'custom' }), 'relay');
  assert.equal(classifyAuditOutcome({ status: 'offline', via: 'edge-relay', errorName: 'TypeError' }), 'relay');
  // Jaringan pengguna memblokir permintaan langsung.
  assert.equal(classifyAuditOutcome({ status: 'offline', via: 'direct', errorName: 'TypeError' }), 'network');
  // Sumber membalas tetapi manifest tidak bisa dipakai aplikasi.
  assert.equal(classifyAuditOutcome({ status: 'offline', statusCode: 200, code: 'manifest-invalid' }), 'app');
  assert.equal(bucketGroup('relay'), 'app');
  assert.equal(bucketGroup('rights'), 'server');
  assert.equal(bucketGroup('unknown'), 'unknown');
});

test('createAuditRow dan summarizeAudit menghitung kedua sisi penyebab', () => {
  const rows = [
    createAuditRow({ id: 'a', name: 'SCTV', url: 'https://x/a.m3u8' }, { status: 'online' }),
    createAuditRow({ id: 'b', name: 'RCTI', url: 'https://x/b.m3u8' }, { status: 'offline', statusCode: 404 }),
    createAuditRow({ id: 'c', name: 'Indosiar', url: 'https://x/c.m3u8' }, { status: 'offline', statusCode: 429, via: 'edge-relay' }),
    createAuditRow({ id: 'd', name: 'Moji', url: 'https://x/d.m3u8' }, { status: 'offline', code: 'hls-drm' }),
  ];
  assert.equal(rows[0].bucket, 'online');
  assert.equal(rows[2].side, 'app');
  const summary = summarizeAudit(rows);
  assert.equal(summary.total, 4);
  assert.equal(summary.online, 1);
  assert.equal(summary.server, 1);
  assert.equal(summary.relay, 1);
  assert.equal(summary.rights, 1);
  assert.equal(summary.serverSide, 2);
  assert.equal(summary.appSide, 1);
  assert.equal(summary.playablePercent, 25);
  assert.match(auditSummarySentence(rows), /Diperiksa 4 kanal/);
  assert.deepEqual(auditProblems(rows).map(row => row.name), ['Indosiar', 'Moji', 'RCTI']);
});

test('auditChannels mendedupe URL, menghormati konkurensi, dan melaporkan progres', async () => {
  const channels = [
    { id: '1', name: 'SCTV', url: 'https://cdn.example/sctv.m3u8' },
    { id: '2', name: 'SCTV cadangan', url: 'https://cdn.example/sctv.m3u8' },
    { id: '3', name: 'RCTI', url: 'https://cdn.example/rcti.m3u8' },
    { id: '4', name: 'GTV', url: 'https://cdn.example/gtv.m3u8' },
  ];
  const probed = [];
  let active = 0;
  let peak = 0;
  const progress = [];
  const rows = await auditChannels({
    channels,
    concurrency: 2,
    inspect: async channel => {
      probed.push(channel.url);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active -= 1;
      return channel.url.includes('sctv')
        ? { status: 'online' }
        : { status: 'offline', statusCode: 500, via: 'direct' };
    },
    onProgress: state => progress.push(state.done),
  });

  assert.deepEqual(probed.sort(), ['https://cdn.example/gtv.m3u8', 'https://cdn.example/rcti.m3u8', 'https://cdn.example/sctv.m3u8'], 'URL duplikat hanya diperiksa sekali');
  assert.equal(rows.length, 4);
  assert.equal(peak, 2, 'konkurensi tidak boleh melebihi batas');
  assert.equal(rows.filter(row => row.bucket === 'online').length, 2);
  assert.equal(rows.find(row => row.name === 'RCTI').bucket, 'server');
  assert.equal(progress.at(-1), 4, 'progres diakhiri dengan total kanal');
});

test('auditChannels berhenti tanpa melempar saat dibatalkan', async () => {
  const controller = new AbortController();
  const rows = await auditChannels({
    channels: [{ id: '1', name: 'A', url: 'https://cdn.example/a.m3u8' }, { id: '2', name: 'B', url: 'https://cdn.example/b.m3u8' }],
    concurrency: 1,
    signal: controller.signal,
    inspect: async () => {
      controller.abort();
      return { status: 'online' };
    },
  });
  assert.ok(rows.length <= 2);
});

test('auditRowsToCsv mengutip nama berisi koma dan tanda kutip', () => {
  const csv = auditRowsToCsv([
    { name: 'SCTV, HD', group: 'Nasional', bucket: 'server', bucketLabel: 'Server mati', statusCode: 404, via: 'direct', detail: 'Katakan "mati"', url: 'https://x/a.m3u8' },
  ]);
  const lines = csv.trim().split('\n');
  assert.equal(lines[0], 'Kanal,Grup,Kategori,Sisi,HTTP,Via,Detail,URL');
  assert.match(lines[1], /^"SCTV, HD",Nasional,Server mati,server,404,direct,"Katakan ""mati""",https:\/\/x\/a\.m3u8$/);
});

test('unwrapRelayUrl membuka URL segmen yang tertanam di relay', () => {
  const inner = 'https://cdn1-reg2.mm.oxygen.id/hls/sctv/jy770acniw.ts';
  assert.equal(
    unwrapRelayUrl(`https://lively-meadow-c248.puraputra04.workers.dev/?url=${encodeURIComponent(inner)}`),
    inner,
  );
  assert.equal(
    unwrapRelayUrl(`https://free-tv-seven.vercel.app/api/relay?url=${encodeURIComponent(inner)}&rewrite=1`),
    inner,
  );
  assert.equal(unwrapRelayUrl(`https://cdn.example/live.m3u8?url=${encodeURIComponent(inner)}`), '', 'host asing tidak dibuka');
  assert.equal(unwrapRelayUrl('https://cdn.example/live.m3u8'), '');
  assert.equal(unwrapRelayUrl('bukan url'), '');
});

test('isRelaySideFailure hanya menandai kegagalan relay, bukan kegagalan sumber', () => {
  assert.equal(isRelaySideFailure({ status: 429, via: 'edge-relay' }), true);
  assert.equal(isRelaySideFailure({ status: 503, via: 'edge-relay-backup' }), true);
  assert.equal(isRelaySideFailure({ name: 'TypeError', via: 'custom' }), true);
  assert.equal(isRelaySideFailure({ status: 429, via: 'direct' }), false, 'host sumber 429 bukan kegagalan relay');
  assert.equal(isRelaySideFailure({ status: 404, via: 'edge-relay' }), false, '404 dari hulu tetap masalah sumber');
  assert.equal(isRelaySideFailure({ name: 'TypeError', via: 'direct' }), false);
});

test('probeStreamViaBridge memakai unknown saat relay sendiri gagal (bukan Offline palsu)', async () => {
  resetRelayStateForTests();
  setCloudflareRelayUrl('https://relay.test/proxy');
  const mockFetch = async () => new Response('quota exceeded', { status: 429, headers: { 'content-type': 'text/plain' } });
  try {
    assert.equal(
      await probeStreamViaBridge('https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8', { fetchImpl: mockFetch, allowGateways: true }),
      'unknown',
    );
    // Tanpa relay, 429 dari host sumber tetap berarti sumber sedang membatasi.
    resetRelayStateForTests();
    assert.equal(
      await probeStreamViaBridge('https://cdn.example/rate-limited.m3u8', { fetchImpl: mockFetch, allowGateways: false }),
      'offline',
    );
  } finally {
    setCloudflareRelayUrl('');
    resetRelayStateForTests();
  }
});

test('inspectChannelStream menguji sampai segmen pertama', async () => {
  resetRelayStateForTests();
  const playlistUrl = 'https://cdn.example/live/index.m3u8';
  const onlineFetch = async url => {
    const target = String(url);
    if (target.endsWith('index.m3u8')) return new Response(LIVE_PLAYLIST, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    if (target.endsWith('seg01.ts')) return mediaResponse();
    return new Response('Not Found', { status: 404 });
  };
  const online = await inspectChannelStream({ id: 'a', name: 'Live', url: playlistUrl }, { fetchImpl: onlineFetch });
  assert.equal(online.status, 'online');
  assert.equal(online.code, '');

  // Playlist hidup tetapi segmennya ditolak CDN: harus terbaca sebagai offline
  // di sisi server, bukan "online" palsu.
  const blockedSegmentFetch = async url => {
    const target = String(url);
    if (target.endsWith('index.m3u8')) return new Response(LIVE_PLAYLIST, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
  };
  const blocked = await inspectChannelStream({ id: 'b', name: 'Segmen mati', url: playlistUrl }, { fetchImpl: blockedSegmentFetch });
  assert.equal(blocked.status, 'offline');
  assert.equal(classifyAuditOutcome({ status: blocked.status, statusCode: blocked.statusCode, via: blocked.via, code: blocked.code }), 'server');
  assert.equal(blocked.statusCode, 403);

  const masterFetch = async url => {
    const target = String(url);
    if (target.endsWith('master.m3u8')) return new Response(LIVE_MASTER, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    if (target.endsWith('chunklist.m3u8')) return new Response(LIVE_CHILD, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    if (target.endsWith('seg02.ts')) return mediaResponse();
    return new Response('Not Found', { status: 404 });
  };
  const master = await inspectChannelStream({ id: 'c', name: 'Master', url: 'https://cdn.example/live/master.m3u8' }, { fetchImpl: masterFetch });
  assert.equal(master.status, 'online', 'master playlist diikuti sampai varian dan segmen');

  const drmFetch = async () => new Response(DRM_PLAYLIST, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  const drm = await inspectChannelStream({ id: 'd', name: 'DRM', url: playlistUrl }, { fetchImpl: drmFetch });
  assert.equal(drm.code, 'hls-drm');
  assert.equal(classifyAuditOutcome({ status: drm.status, code: drm.code }), 'rights');

  setCloudflareRelayUrl('https://relay.test/proxy');
  const quotaFetch = async () => new Response('quota', { status: 429, headers: { 'content-type': 'text/plain' } });
  const quota = await inspectChannelStream({ id: 'e', name: 'Kuota relay', url: 'https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8' }, { fetchImpl: quotaFetch });
  assert.equal(quota.via, 'edge-relay');
  assert.equal(classifyAuditOutcome({ status: quota.status, statusCode: quota.statusCode, via: quota.via, errorName: quota.errorName, code: quota.code }), 'relay');
  setCloudflareRelayUrl('');
  resetRelayStateForTests();
});

test('segmen yang dipaku ke relay mati dirutekan ulang ke sumbernya', async () => {
  resetRelayStateForTests();
  const worker = 'https://lively-meadow-c248.puraputra04.workers.dev';
  const segment = 'https://cdn1-reg2.mm.oxygen.id/hls/sctv/jy770acniw.ts';
  const pinned = `${worker}/?url=${encodeURIComponent(segment)}`;
  const calls = [];
  const mockFetch = async url => {
    const target = String(url);
    calls.push(target);
    // Worker sedang kena kuota / diblokir jaringan pengguna.
    if (target.startsWith(worker)) throw Object.assign(new TypeError('Failed to fetch'), { status: 0 });
    if (target === segment) return mediaResponse();
    return new Response('Not Found', { status: 404 });
  };
  const result = await fetchResourceViaBridge(pinned, { fetchImpl: mockFetch, binary: true, timeoutMs: 4000 });
  assert.equal(result.upstreamUrl, segment, 'URL relay dibuka menjadi URL sumber');
  assert.equal(result.via, 'direct');
  assert.ok(calls.includes(segment), 'segmen harus diambil langsung dari CDN setelah relay gagal');
  resetRelayStateForTests();
});

test('probe memakai satu permintaan walau relay lama mengabaikan probe=1', async () => {
  resetRelayStateForTests();
  setCloudflareRelayUrl('https://relay.test/proxy');
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\nseg.ts\n', {
      status: 200,
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
    });
  };
  try {
    assert.equal(await probeStreamViaBridge('https://cdn.example/live/index.m3u8', { fetchImpl: mockFetch, allowGateways: true }), 'online');
    assert.equal(calls, 1, 'manifest pada respons probe sudah cukup, tanpa permintaan kedua');
  } finally {
    setCloudflareRelayUrl('');
    resetRelayStateForTests();
  }
});
