import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { canonicalChannelBaseKey, parseM3U, resolveIndonesianStationIdentity } from '../../lib/playlist.mjs';

const ott = slug => `https://ott-balancer.tvri.go.id/live/eds/${slug}/hls/${slug}.m3u8`;

test('official TVRI national, regional, World and Sport paths keep distinct identities', () => {
  const entries = [
    ['Nasional', 'TVRI Nasional', 'tvri'],
    ['Jateng', 'TVRI Jawa Tengah', 'tvrijawatengah'],
    ['Jatim', 'TVRI Jawa Timur', 'tvrijawatimur'],
    ['Pabar', 'TVRI Papua Barat', 'tvripapuabarat'],
    ['Sulut', 'TVRI Sulawesi Utara', 'tvrisulawesiutara'],
    ['SportHD', 'TVRI Sport', 'tvrisport'],
    ['TVRIWorld', 'TVRI World', 'tvriworld'],
  ];
  for (const [slug, expected, key] of entries) {
    const name = resolveIndonesianStationIdentity('TVRI Nasional (720p)', { url: ott(slug) });
    assert.equal(name, `${expected} (720p)`);
    assert.equal(canonicalChannelBaseKey(name), key);
  }
  const regionalVariant = 'https://ott-balancer.tvri.go.id/live/eds/Jateng/hls/Jateng-avc1_1500000=10006-mp4a_96000=20001.m3u8';
  assert.equal(resolveIndonesianStationIdentity('TVRI Nasional 2', { url: regionalVariant }), 'TVRI Jawa Tengah');
  assert.equal(resolveIndonesianStationIdentity('TVRI Nasional', { url: 'https://ott-balancer.tvri.go.id.attacker.example/live/eds/Jateng/hls/a.m3u8' }), 'TVRI Nasional');
  assert.equal(resolveIndonesianStationIdentity('Custom', { url: ott('Unknown') }), 'Custom');
});

test('M3U and JSON imports correct an official TVRI path without changing an unrelated source', () => {
  const playlist = `#EXTM3U\n#EXTINF:-1,TVRI Nasional 2\n${ott('Jateng')}\n#EXTINF:-1,TVRI Nasional\n${ott('Nasional')}\n#EXTINF:-1,TVRI\nhttps://example.com/tvri.m3u8\n`;
  const m3u = parseM3U(playlist).channels;
  assert.deepEqual(m3u.map(ch => ch.name), ['TVRI Jawa Tengah', 'TVRI Nasional', 'TVRI']);
  const json = parseM3U(JSON.stringify([{ name: 'TVRI Nasional', url: ott('Jateng') }])).channels;
  assert.equal(json[0].name, 'TVRI Jawa Tengah');
});

test('identity evidence must come from the provider host, not unrelated numeric IDs or URL text', () => {
  const innocent = 'https://example.com/live.m3u8';
  assert.equal(resolveIndonesianStationIdentity('Other station', { url: innocent, tvgId: '205', groupTitle: 'Nasional' }), 'Other station');
  assert.equal(resolveIndonesianStationIdentity('Other station', { url: 'https://example.com/mm.oxygen.id/hls/indosiar/index.m3u8' }), 'Other station');
  assert.equal(resolveIndonesianStationIdentity('Other station', { url: 'https://op-flashcon-digdayahd-1.dens.tv.attacker.example/h/h207/01.m3u8' }), 'Other station');
  assert.equal(resolveIndonesianStationIdentity('Other station', { url: innocent, tvgId: '205', logoUrl: 'https://vidiocdn.com.attacker.example/livestreaming/image/205/logo.png' }), 'Other station');
  const logoUrl = 'https://thumbor.prod.vidiocdn.com/foo/livestreaming/image/205/indosiar.png';
  assert.equal(resolveIndonesianStationIdentity('SCTV', { url: innocent, logoUrl }), 'Indosiar');
  assert.equal(resolveIndonesianStationIdentity('Kisah Nyata Spesial', { url: innocent, logoUrl }), 'Indosiar · Kisah Nyata Spesial');
});

test('failover grouping retains regional and other meaningful qualifiers', () => {
  assert.equal(canonicalChannelBaseKey('RCTI HD (Publik)'), canonicalChannelBaseKey('RCTI HD'));
  assert.equal(canonicalChannelBaseKey('TVRI Nasional HD'), canonicalChannelBaseKey('TVRI (HD) (DensTV)'));
  assert.equal(canonicalChannelBaseKey('TVRI Jateng (720p)'), canonicalChannelBaseKey('TVRI (Jawa Tengah) [Not 24/7]'));
  assert.equal(canonicalChannelBaseKey('TVRI Central Java'), canonicalChannelBaseKey('TVRI Jawa Tengah'));
  assert.notEqual(canonicalChannelBaseKey('TVRI Nasional HD'), canonicalChannelBaseKey('TVRI (Jawa Tengah)'));
  assert.notEqual(canonicalChannelBaseKey('TVRI (Jawa Tengah)'), canonicalChannelBaseKey('TVRI (Jawa Timur)'));
  assert.notEqual(canonicalChannelBaseKey('HBO (Asia)'), canonicalChannelBaseKey('HBO (US)'));
  assert.notEqual(canonicalChannelBaseKey('CNN · International'), canonicalChannelBaseKey('CNN · Indonesia'));
  assert.equal(canonicalChannelBaseKey('SCTV HD (Oxygen Reg2-B)'), canonicalChannelBaseKey('SCTV HD (Oxygen Reg3)'));
});

test('bundled TVRI regional streams do not appear as national or generic TVRI', () => {
  let checked = 0;
  for (const file of readdirSync('public/katalog').filter(name => name.endsWith('.m3u'))) {
    const contents = readFileSync(`public/katalog/${file}`, 'utf8');
    for (const channel of parseM3U(contents).channels) {
      const slug = /ott-balancer\.tvri\.go\.id\/live\/eds\/([^/]+)\/hls\//i.exec(channel.url)?.[1];
      if (!slug || slug.toLowerCase() === 'nasional') continue;
      checked++;
      assert.notEqual(canonicalChannelBaseKey(channel.name), 'tvri', `${file}: ${channel.name} refers to ${slug}`);
    }
    // Check the original EXTINF labels as well: the parser itself repairs them,
    // which would otherwise hide a regression in the downloadable catalogs.
    let rawLabel = '';
    for (const line of contents.split(/\r?\n/)) {
      if (line.startsWith('#EXTINF:')) rawLabel = line.slice(line.indexOf(',') + 1).trim();
      const slug = /^https?:\/\/ott-balancer\.tvri\.go\.id\/live\/eds\/([^/]+)\/hls\//i.exec(line)?.[1];
      if (!slug || slug.toLowerCase() === 'nasional') continue;
      const labelWithoutServerNumber = rawLabel.replace(/\s+\d+\s*$/, '');
      assert.notEqual(canonicalChannelBaseKey(labelWithoutServerNumber), 'tvri', `${file}: ${rawLabel} refers to ${slug}`);
    }
  }
  assert.ok(checked > 50, 'expected to audit the bundled regional TVRI feeds');
});
