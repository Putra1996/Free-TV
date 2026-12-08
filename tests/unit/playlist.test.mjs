import test from 'node:test';
import assert from 'node:assert/strict';
import { inferCategory, parseM3U, redactSource, stableId, stripUnbalancedTrailingParens } from '../../lib/playlist.mjs';
import { cleanHeaders, isPublicAddress, resolvePublicUrl } from '../../lib/upstream.mjs';

const base = 'https://media.example.com/dir/playlist.m3u';

test('reads UTF-8 metadata, commas in attributes and channel names, and relative URLs', () => {
  const { channels } = parseM3U('﻿#EXTM3U\r\n#EXTINF:-1 tvg-id="doc.id" tvg-logo="https://example.com/logo.png" group-title="News, World",News, Today\r\n../live/index.m3u8\r\n', { baseUrl: base });
  assert.equal(channels.length, 1);
  assert.equal(channels[0].name, 'News, Today');
  assert.equal(channels[0].category, 'News, World');
  assert.equal(channels[0].url, 'https://media.example.com/live/index.m3u8');
  assert.equal(channels[0].tvgId, 'doc.id');
});

test('infers categories and quality when the source has no useful groups', () => {
  const { channels } = parseM3U('#EXTM3U\n#EXTINF:-1 group-title="-",ESPN 2 HD\nhttps://example.com/sports.m3u8\n#EXTINF:-1 group-title="-",Nat Geo HD\nhttps://example.com/nature.m3u8');
  assert.equal(channels[0].category, 'Olahraga');
  assert.equal(channels[1].category, 'Dokumenter');
  assert.equal(channels[0].quality, 'HD');
  assert.equal(inferCategory('Disney Jr'), 'Anak-anak');
  assert.equal(inferCategory('Independent', 'Movies'), 'Film');
});

test('preserves playlist-supplied playback headers without leaking them across entries', () => {
  const { channels } = parseM3U('#EXTM3U\n#EXTINF:-1,First\n#EXTVLCOPT:http-user-agent=Example Player\n#EXTVLCOPT:http-referrer=https://example.com/\nhttps://example.com/1.m3u8\n#EXTINF:-1,Second\nhttps://example.com/2.m3u8|User-Agent=Other%20Player');
  assert.equal(channels[0].headers['user-agent'], 'Example Player');
  assert.equal(channels[0].headers.referer, 'https://example.com/');
  assert.equal(channels[1].headers['user-agent'], 'Other Player');
  assert.equal(channels[1].headers.referer, undefined);
});

test('deduplicates identical URLs and ignores unsupported protocols', () => {
  const { channels, skipped } = parseM3U('#EXTM3U\n#EXTINF:-1,One\nhttps://example.com/1.m3u8\n#EXTINF:-1,Duplicate\nhttps://example.com/1.m3u8\n#EXTINF:-1,Unsupported\nfile:///local/stream\n#EXTINF:-1,Two\nhttps://example.com/2.m3u8');
  assert.equal(channels.length, 2);
  assert.equal(skipped, 1);
  assert.notEqual(channels[0].id, channels[1].id);
});

test('treats an HLS master or media manifest as one playable stream', () => {
  const master = parseM3U('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000\nvideo.m3u8', { baseUrl: base, title: 'Demo' });
  assert.equal(master.channels.length, 1);
  assert.equal(master.channels[0].url, base);
  assert.equal(master.channels[0].name, 'Demo');
  assert.equal(master.isStream, true);
  assert.throws(() => parseM3U('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\npart.ts'), /URL aslinya/);
});

test('rejects HTML, empty playlists, and unsupported file contents', () => {
  assert.throws(() => parseM3U('<html>404</html>'), /bukan playlist/);
  assert.throws(() => parseM3U(''), /bukan playlist/);
  assert.throws(() => parseM3U('#EXTM3U\n'), /Tidak ada channel/);
});

test('supports EXTGRP and single-quoted attributes', () => {
  const { channels } = parseM3U("#EXTM3U\n#EXTINF:-1 tvg-id='world.id',World\n#EXTGRP:Documentary\nhttps://example.com/world.m3u8");
  assert.equal(channels[0].category, 'Dokumenter');
  assert.equal(channels[0].tvgId, 'world.id');
});

test('uses stable channel IDs and redacts source query secrets from display', () => {
  assert.equal(stableId('https://example.com/live'), stableId('https://example.com/live'));
  assert.equal(redactSource('https://example.com/get.php?token=secret'), 'https://example.com/get.php?••••');
});

test('allows only public unicast addresses for upstream fetching', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1']) assert.equal(isPublicAddress(address), false, address);
  assert.equal(isPublicAddress('190.60.57.58'), true);
  assert.equal(isPublicAddress('8.8.8.8'), true);
});

test('rejects non-web URL schemes, embedded credentials, and local URLs', async () => {
  await assert.rejects(resolvePublicUrl('file:///etc/hosts'), /HTTP\/HTTPS/);
  await assert.rejects(resolvePublicUrl('http://user:password@example.com/'), /kredensial/);
  await assert.rejects(resolvePublicUrl('http://127.0.0.1/'), /lokal atau internal/);
});

test('only forwards safe playback headers', () => {
  const headers = cleanHeaders({ cookie: 'secret', authorization: 'secret', referer: 'https://example.com/', 'user-agent': 'bad\r\nvalue' });
  assert.equal(headers.cookie, undefined);
  assert.equal(headers.authorization, undefined);
  assert.equal(headers.referer, 'https://example.com/');
  assert.match(headers['user-agent'], /Tivora/);
});

test('keeps parentheses that belong to the URL and strips only stray closers', () => {
  // URL sah berakhiran ")" (format HLS MediaKind) tidak boleh dipotong.
  assert.equal(
    stripUnbalancedTrailingParens('https://japaneast.av.mk.io/x/index.qfm/manifest(format=m3u8-cmaf)'),
    'https://japaneast.av.mk.io/x/index.qfm/manifest(format=m3u8-cmaf)',
  );
  assert.equal(stripUnbalancedTrailingParens('https://example.com/live.m3u8)'), 'https://example.com/live.m3u8');
  assert.equal(stripUnbalancedTrailingParens('https://example.com/live)),'), 'https://example.com/live');
  const { channels } = parseM3U('#EXTM3U\n#EXTINF:-1,Rai 1\nhttps://media.example.com/manifest(format=m3u8-cmaf)');
  assert.equal(channels[0].url, 'https://media.example.com/manifest(format=m3u8-cmaf)');
});
