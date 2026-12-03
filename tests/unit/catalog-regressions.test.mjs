import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalChannelBaseKey, parseM3U } from '../../lib/playlist.mjs';

test('all catalog metadata matches the actual channel count and excludes verified bad endpoints', () => {
  const root = path.join(process.cwd(), 'public/katalog');
  const metadata = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const blocked = /(?:cdn5-reg2\.mm\.oxygen\.id|cdn4-reg2\.mm\.oxygen\.id:8080|mm\.oxygen\.id\/hls\/tvri\/index\.m3u8|flv\.intechmedia\.net\/live\/ch(?:62|107|112|118|119)\.m3u8)/i;
  for (const file of fs.readdirSync(root).filter(name => name.endsWith('.m3u'))) {
    const channels = parseM3U(fs.readFileSync(path.join(root, file), 'utf8')).channels;
    const slug = file.replace(/\.m3u$/, '');
    if (metadata.sources[slug]) assert.equal(metadata.sources[slug].channels, channels.length, `${file}: stale channel count`);
    for (const channel of channels) {
      assert.doesNotMatch(channel.url, blocked, `${file}: ${channel.name}`);
      if (/dens\.tv\/s\/s05\//i.test(channel.url)) assert.equal(canonicalChannelBaseKey(channel.name), 'jtv');
    }
  }
});

test('JTV and TVMu aliases group together while preserving regional server labels', () => {
  const items = [
    ['JTV Surabaya HD (Oxygen)', 'https://cdn1-reg2.mm.oxygen.id/hls/jtv/index.m3u8'],
    ['JTV Surabaya HD (Oxygen Reg3)', 'https://cdn1-reg3.mm.oxygen.id/hls/jtv/index.m3u8'],
    ['JTV Jawa Timur', 'https://example.com/jtv.m3u8'],
    ['Trans TV HD (DensTV)', 'https://op-flashcon-digdayahd-1.dens.tv/s/s05/01.m3u8'],
    ['TVMu Muhammadiyah', 'https://example.com/tvmu.m3u8'],
    ['TV Mu', 'https://example.com/tvmu2.m3u8'],
  ];
  const text = '#EXTM3U\n' + items.map(([name, url]) => `#EXTINF:-1 group-title="TV Indonesia",${name}\n${url}`).join('\n');
  const channels = parseM3U(text).channels;
  assert.deepEqual(channels.slice(0, 4).map(ch => canonicalChannelBaseKey(ch.name)), ['jtv', 'jtv', 'jtv', 'jtv']);
  assert.equal(channels[0].name, items[0][0]);
  assert.equal(channels[1].name, items[1][0]);
  assert.equal(channels[3].name, 'JTV HD (DensTV)');
  assert.equal(canonicalChannelBaseKey(channels[4].name), canonicalChannelBaseKey(channels[5].name));
});
