import test from 'node:test';
import assert from 'node:assert/strict';
import { filterHonestPlaylist } from '../../lib/playlist-honest.mjs';

const FIXTURE = `#EXTM3U
<================== JUDUL ==================>
#EXTINF:-1 tvg-id="RCTI.id",RCTI (R+)
#EXTGRP:Indonesia Channels
#EXTVLCOPT:http-user-agent=android-R+
#EXTVLCOPT:http-referrer=https://www.rctiplus.com/
http://qtv.my.id/vision/index.m3u8?id=1

#EXTINF:-1,Indosiar (V+)
#EXTGRP:Indonesia Channels
#KODIPROP:inputstream.adaptive.license_type=com.widevine.alpha
#KODIPROP:inputstream.adaptive.license_key=https://bandeltv.xyz/drm.php?id=9
https://example.com/indosiar.mpd

#EXTINF:-1,Metro TV (dens)
#EXTGRP:Indonesia Channels
#EXTVLCOPT:http-user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64)
https://op-flashcon-digdayahd-1.dens.tv/h/h12/index.m3u8
`;

test('membuang entri yang butuh Referer/User-Agent palsu', () => {
  const result = filterHonestPlaylist(FIXTURE);
  assert.ok(!result.playlist.includes('qtv.my.id'));
  assert.ok(result.skipped >= 1);
});

test('membuang entri dengan server lisensi DRM pihak ketiga', () => {
  const result = filterHonestPlaylist(FIXTURE);
  assert.ok(!result.playlist.includes('bandeltv.xyz'));
  assert.ok(!result.playlist.includes('indosiar.mpd'));
});

test('menyimpan kanal yang bisa diputar apa adanya dan memberi group-title', () => {
  const result = filterHonestPlaylist(FIXTURE);
  assert.equal(result.kept, 1);
  assert.match(result.playlist, /#EXTM3U/);
  assert.match(result.playlist, /Metro TV \(dens\) group-title="Indonesia Channels"/);
  assert.match(result.playlist, /https:\/\/op-flashcon-digdayahd-1\.dens\.tv\/h\/h12\/index\.m3u8/);
});

test('membuang entri yang host-nya sudah terbukti mati (hgmtv.com)', () => {
  const deadFixture = `#EXTM3U
#EXTINF:-1,Garuda TV
#EXTGRP:Indonesia Channels
https://hgmtv.com:19360/garudatvlivestreaming/480p.m3u8

#EXTINF:-1,Garuda TV (Oxygen)
#EXTGRP:Indonesia Channels
https://cdn1-reg2.mm.oxygen.id/hls/garudatv/index.m3u8
`;
  const result = filterHonestPlaylist(deadFixture);
  assert.equal(result.kept, 1);
  assert.equal(result.skipped, 1);
  assert.ok(!result.playlist.includes('hgmtv.com'));
  assert.match(result.playlist, /cdn1-reg2\.mm\.oxygen\.id\/hls\/garudatv\/index\.m3u8/);
  assert.match(result.skippedReason, /host sudah mati/);
});
