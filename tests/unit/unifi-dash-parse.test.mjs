import test from 'node:test';
import assert from 'node:assert/strict';
import { parseM3U } from '../../lib/playlist.mjs';

// Potongan nyata dari /api/monyetpro?src=unifi (11 Des 2026): DASH + ClearKey,
// URL bertanda tangan hdntl yang kedaluwarsa ~24 jam.
const SAMPLE = `#EXTM3U
#EXT-X-VERSION:3
# Playlist MonyetPro (1 sumber)
#EXTINF:-1 data-source="MonyetPro" vpn="malaysia" tvg-id="101" tvg-name="TV1" tvg-logo="https://img.example/tv1.png" group-title="UNIFI TV | MALAYSIA",TV1
#KODIPROP:inputstreamaddon=inputstream.adaptive
#KODIPROP:inputstream.adaptive.manifest_type=mpd
#KODIPROP:inputstream.adaptive.license_type=org.w3.clearkey
#EXTVLCOPT:http-user-agent=Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:136.0) Gecko/20100101 Firefox/136.0
#KODIPROP:inputstream.adaptive.license_key=1fe3d74e8cbc4ee0b071a64257068e38:77ece75d9526f5beac0ab6bf1ee3bd89
https://ngtv-live-cbj.gcdn.co/Content/DASH/Live/channel(TV1)/master.mpd?hdntl=st=1797137992~exp=1797227992~hmac=abc123
`;

test('playlist Unifi (DASH + ClearKey) terbaca lengkap oleh parser aplikasi', () => {
  const { channels, skipped } = parseM3U(SAMPLE, { baseUrl: 'https://free-tv-seven.vercel.app/api/monyetpro?src=unifi' });
  assert.equal(skipped, 0);
  assert.equal(channels.length, 1);
  const channel = channels[0];
  assert.equal(channel.name, 'TV1');
  assert.equal(channel.group, 'UNIFI TV | MALAYSIA');
  assert.equal(channel.streamKind, 'dash');
  assert.equal(channel.drm?.type, 'clearkey');
  assert.deepEqual(Object.keys(channel.drm?.clearKeys || {}), ['1fe3d74e8cbc4ee0b071a64257068e38']);
  assert.match(channel.url, /master\.mpd\?hdntl=/);
  assert.match(String(channel.headers?.['user-agent'] || ''), /Firefox\/136/);
});

test('URL bertanda tangan tetap utuh (tanda ~ dan () tidak dipotong)', () => {
  const { channels } = parseM3U(SAMPLE);
  assert.match(channels[0].url, /exp=1797227992~hmac=abc123$/);
  assert.match(channels[0].url, /channel\(TV1\)/);
});
