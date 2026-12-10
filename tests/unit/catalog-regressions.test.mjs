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

test('HBO hanya berisi sumber yang benar-benar bisa diputar', () => {
  const root = path.join(process.cwd(), 'public/katalog');
  // Diuji lewat relay produksi 2026-12-10: cdn.useetv.com/live/hbo* menjawab 401
  // (sisanya bukan manifest), dan delivery.tvprem.net/stream/hbo* dialihkan ke
  // satu rekaman 2024 di cdn.macan.tv — bukan siaran langsung.
  const deadHbo = /(?:cdn\.useetv\.com\/live\/(?:hbo|hbofam|hbohits|hbosig)|delivery\.tvprem\.net\/stream\/hbo(?:_family|_hits|_signature)?\/)/i;
  // 2026-12-11: enam entri HBO 1/2/Boxing/Comedy/Latino/Zone mengaku ClearKey di
  // playlist, tetapi MPD-nya hanya memuat Widevine + PlayReady (lisensi Amazon)
  // dan "kunci" di playlist hanyalah KID Widevine. Badge "Online" menyala, video
  // tidak pernah muncul. Jangan pernah masukkan lagi keluarga AIV ini sebagai HBO.
  const hboDrmOnly = /(?:aiv-cdn\.net\/.*\/clients\/dash\/enc\/|a201aivottlinear-a\.akamaihd\.net\/)/i;
  const hboSource = /^https:\/\/astatv\.karaa\.web\.id\/api\/s\/956\.m3u8$/;
  const vietnamHbo = /^https:\/\/s2129134\.cdn\.mytvnet\.vn\/pkg20\/live_dzones\/hbo\.smil\/manifest\.mpd$/;
  for (const slug of ['utama', 'hiburan', 'olahraga', 'goblogtv', 'geulistv', 'bonetv']) {
    const channels = parseM3U(fs.readFileSync(path.join(root, `${slug}.m3u`), 'utf8')).channels;
    const hbo = channels.filter(ch => /HBO/i.test(ch.name));
    assert.ok(hbo.length >= 1, `${slug}: grup HBO hilang`);
    assert.ok(hbo.some(ch => hboSource.test(ch.url)), `${slug}: HBO tanpa sumber AstaTV yang bisa diputar`);
    for (const ch of hbo) {
      assert.doesNotMatch(ch.url, deadHbo, `${slug}: ${ch.name} memakai endpoint HBO yang mati`);
      assert.doesNotMatch(ch.url, hboDrmOnly, `${slug}: ${ch.name} memakai DASH DRM yang tidak bisa didekripsi browser`);
    }
  }
  const bone = parseM3U(fs.readFileSync(path.join(root, 'bonetv.m3u'), 'utf8')).channels.filter(ch => /HBO/i.test(ch.name));
  assert.ok(bone.some(ch => vietnamHbo.test(ch.url)), 'bonetv: feed HBO Vietnam (ClearKey asli) hilang');
});

test('SCTV tetap memakai server Oxygen multi-region dan tidak memakai jebakan SAMPLE-AES AstaTV', () => {
  const root = path.join(process.cwd(), 'public/katalog');
  for (const slug of ['utama', 'geulistv', 'bonetv', 'olahraga', 'goblogtv']) {
    const channels = parseM3U(fs.readFileSync(path.join(root, `${slug}.m3u`), 'utf8')).channels;
    const sctv = channels.filter(ch => /^SCTV/i.test(ch.name));
    const oxygen = sctv.filter(ch => /mm\.oxygen\.id\/hls\/sctv\//i.test(ch.url));
    assert.ok(oxygen.length >= 4, `${slug}: SCTV butuh >= 4 server Oxygen`);
    for (const ch of sctv) {
      assert.doesNotMatch(ch.url, /astatv\.karaa\.web\.id\/api\/s\/871\.m3u8/i, `${slug}: SCTV AstaTV 871 terenkripsi SAMPLE-AES`);
    }
  }
});
