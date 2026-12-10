import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  canFailoverBetweenChannels, catalogConflictFingerprint, channelRegion,
  duplicateChannelsConflict, isKnownMisleadingStreamUrl, isQuarantinedStreamUrl,
  knownCatalogIdentity, parseM3U,
} from '../../lib/playlist.mjs';
import { BUNDLED_IDENTITY_CONFLICTS } from '../../lib/catalog-conflicts.mjs';
import { curateKnownMirrorIdentities, inspectBundledMirror, pruneQuarantinedM3u } from '../../lib/catalog-curation.mjs';

test('verified ANTV impostor and a misleading beIN endpoint stay blocked even in imported sources', () => {
  const dens = 'https://op-flashcon-digdayahd-1.dens.tv/s/s07/01.m3u8?old=1';
  const otherDens = 'https://op-group1-densxvisionhd-1.dens.tv/s/s07/02.m3u8';
  const wrapper = 'http://khano.nng.cloudns.us/live/m3u8/id/b630a001384603f.m3u8';
  const otherWrapper = 'https://cdn.nng.cloudns.us/live/m3u8/id/b630a001384603f.m3u8?cache=0';
  const mtr = 'https://cdn-uw2-prod.tsv2.amagi.tv/linear/amg02873-kravemedia-mtrspt1-distrotv/playlist.m3u8';
  for (const url of [dens, otherDens, wrapper, otherWrapper, mtr]) {
    assert.equal(isKnownMisleadingStreamUrl(url), true);
    assert.equal(isQuarantinedStreamUrl(url), true);
  }
  assert.equal(isKnownMisleadingStreamUrl('https://dens.tv.attacker.example/s/s07/01.m3u8'), false);
  assert.equal(isKnownMisleadingStreamUrl('https://cdn.nng.cloudns.us/live/m3u8/id/other.m3u8'), false);
  assert.equal(isKnownMisleadingStreamUrl('https://cdn.nng.cloudns.us.attacker.example/live/m3u8/id/b630a001384603f.m3u8'), false);
  // HBO 1/2/Boxing/Comedy/Latino/Zone: playlist mengaku ClearKey, MPD hanya
  // Widevine + PlayReady (lisensi Amazon) — badge "Online" tapi tidak pernah main.
  const hboDrmOnly = [
    'https://otte.live.fly.ww.aiv-cdn.net/iad-nitro/live/clients/dash/enc/xrs2ntety1/out/v1/31355dd2ffc64c9dae72ac6fc37dde5a/cenc.mpd',
    'https://otte.live.fly.ww.aiv-cdn.net/iad-nitro/live/clients/dash/enc/zilmviiwo5/out/v1/fe78320a319045d99299fb05208d90af/cenc.mpd',
    'https://otte.live.fly.ww.aiv-cdn.net/dub-nitro/live/clients/dash/enc/cmtyd9kpfe/out/v1/813bba04214e4f4dab57f0129365635a/cenc.mpd',
    'https://otte.live.fly.ww.aiv-cdn.net/iad-nitro/clients/dash/enc/f6ns8qsqde/out/v1/0827e077a8224107a1e6137627cc8198/cenc.mpd',
    'https://a201aivottlinear-a.akamaihd.net/OTTB/iad-nitro/live/clients/dash/enc/pybcooahnm/out/v1/d5a5fd1cd9074da3b20ebdf8ebfaecb6/cenc.mpd',
    'https://otte.live.fly.ww.aiv-cdn.net/iad-nitro/live/clients/dash/enc/u7xfabrc5b/out/v1/67371e988d6649afbde43ba1e9747550/cenc.mpd',
  ];
  for (const url of hboDrmOnly) assert.equal(isKnownMisleadingStreamUrl(url), true, url);
  // Entri AIV lain (beIN, FOX Sports, ...) belum diuji satu per satu: jangan
  // dikarantina massal hanya karena satu keluarga HBO bermasalah.
  assert.equal(isKnownMisleadingStreamUrl('https://otte.live.fly.ww.aiv-cdn.net/gru-nitro/live/clients/dash/enc/3ynrpdanq2/out/v1/81fd4c26584044d2b1a1cc5b32fa9af0/cenc.mpd'), false);
  // Dua feed HBO yang benar-benar diputar pengguna tidak boleh ikut terkarantina.
  assert.equal(isKnownMisleadingStreamUrl('https://astatv.karaa.web.id/api/s/956.m3u8'), false);
  assert.equal(isKnownMisleadingStreamUrl('https://s2129134.cdn.mytvnet.vn/pkg20/live_dzones/hbo.smil/manifest.mpd'), false);
  for (const file of fs.readdirSync('public/katalog').filter(name => name.endsWith('.m3u'))) {
    const channels = parseM3U(fs.readFileSync(`public/katalog/${file}`, 'utf8'), { deduplicate: false }).channels;
    assert.equal(channels.some(ch => isKnownMisleadingStreamUrl(ch.url)), false, `${file} contains a known misleading source`);
  }
});

test('same-URL aliases without contradictory region tags are compatible; distinct identities are not', () => {
  assert.equal(duplicateChannelsConflict({ name: 'BRTV' }, { name: 'BRTV (Indonesia) (720p)' }), false);
  assert.equal(duplicateChannelsConflict({ name: 'TV Mu' }, { name: 'TVMUH' }), false);
  assert.equal(duplicateChannelsConflict({ name: 'Jambi TV (Jambi TV)' }, { name: 'Jambi TV' }), false);
  assert.equal(duplicateChannelsConflict({ name: 'Oxygen TV' }, { name: 'Oxygen TV' }), false);
  assert.equal(duplicateChannelsConflict({ name: 'Disney Jr' }, { name: 'Disney Channel' }), true);
  assert.equal(duplicateChannelsConflict({ name: 'History (US)' }, { name: 'History (UK)' }), true);
  assert.equal(duplicateChannelsConflict({ name: 'Stara TV Bandung' }, { name: 'Stara TV Jakarta' }), true);
});

test('an unqualified first label cannot hide a conflict between later regional variants', () => {
  const url = 'https://example.com/feed.m3u8';
  const text = `#EXTM3U\n#EXTINF:-1,History\n${url}\n#EXTINF:-1,History (US)\n${url}\n#EXTINF:-1,History (UK)\n${url}\n`;
  const [channel] = parseM3U(text).channels;
  assert.equal(channel.identityConflict, true);
  const json = JSON.stringify([{ name: 'History', url }, { name: 'History (US)', url }, { name: 'History (UK)', url }]);
  assert.equal(parseM3U(json).channels[0].identityConflict, true);
});

test('failover requires a matching station and compatible explicit region', () => {
  const a = { id: 'a', name: 'RCTI HD', url: 'https://one.example/rcti.m3u8' };
  const b = { id: 'b', name: 'RCTI HD (Server 2)', url: 'https://two.example/rcti.m3u8' };
  assert.equal(canFailoverBetweenChannels(a, b), true);
  const au = { id: 'au', name: 'beIN Sports 1 (Australia)', url: 'https://media.example/au.m3u8' };
  const id = { id: 'id', name: 'beIN Sports 1 (Indonesia)', url: 'https://media.example/id.m3u8' };
  assert.equal(channelRegion(au), 'au');
  assert.equal(channelRegion(id), 'id');
  assert.equal(canFailoverBetweenChannels(au, id), false);
  assert.equal(canFailoverBetweenChannels({ ...au, name: 'beIN Sports 1' }, { ...id, name: 'beIN Sports 1' }), false);
  assert.equal(canFailoverBetweenChannels({ ...a, name: 'TVRI Jawa Tengah' }, { ...b, name: 'TVRI Nasional' }), false);
  assert.equal(canFailoverBetweenChannels({ ...a, name: 'Tim A vs Tim B', category: 'Live Event' }, { ...b, name: 'Tim A vs Tim B', category: 'Live Event' }), false);
});

test('regional provider host identity is exact and never combines Stara cities', () => {
  const bandung = 'https://bandung.staratv.id/hls/0/stream.m3u8';
  const jakarta = 'https://jakarta.staratv.id/hls/0/stream.m3u8';
  assert.equal(knownCatalogIdentity(bandung).name, 'Stara TV Bandung');
  assert.equal(knownCatalogIdentity(jakarta).name, 'Stara TV Jakarta');
  assert.equal(knownCatalogIdentity('https://bandung.staratv.id.attacker.example/hls/0/stream.m3u8'), null);
  const text = `#EXTM3U\n#EXTINF:-1 tvg-id="wrong",Stara TV\n${bandung}\n#EXTINF:-1,Stara TV\n${jakarta}\n`;
  const channels = parseM3U(text).channels;
  assert.deepEqual(channels.map(ch => ch.name), ['Stara TV Bandung', 'Stara TV Jakarta']);
  assert.equal(channels[0].tvgId, '');
  assert.equal(canFailoverBetweenChannels(channels[0], channels[1]), false);
});

test('bundled mirrors contain no unresolved conflicts while historical fingerprints remain quarantined', () => {
  const byUrl = new Map();
  for (const file of fs.readdirSync('public/katalog').filter(name => name.endsWith('.m3u'))) {
    for (const channel of parseM3U(fs.readFileSync(`public/katalog/${file}`, 'utf8'), { deduplicate: false }).channels) {
      const variants = byUrl.get(channel.url) || [];
      variants.push(channel);
      byUrl.set(channel.url, variants);
    }
  }
  let detected = 0;
  for (const [url, variants] of byUrl) {
    const conflict = variants.some((first, index) => variants.slice(index + 1).some(second => duplicateChannelsConflict(first, second)));
    if (!conflict) continue;
    detected++;
    assert.equal(BUNDLED_IDENTITY_CONFLICTS.has(catalogConflictFingerprint(url)), true);
    assert.equal(isQuarantinedStreamUrl(url), true);
  }
  assert.equal(detected, 0, 'new conflicts must be pruned from bundled mirrors after review');
  assert.ok(BUNDLED_IDENTITY_CONFLICTS.size > 0, 'historical conflicts still protect cached playlists');
  assert.doesNotMatch(fs.readFileSync('lib/catalog-conflicts.mjs', 'utf8'), /https?:\/\//i);
});

test('upstream mirror inspection keeps curated data for unsupported, single-stream or quarantined payloads', () => {
  const bad = 'https://op-flashcon-digdayahd-1.dens.tv/s/s07/01.m3u8';
  const good = 'https://media.example/legitimate.m3u8';
  assert.equal(inspectBundledMirror(JSON.stringify([{ name: 'Legitimate', url: good }])).ok, false);
  assert.equal(inspectBundledMirror('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nsegment.ts\n').ok, false);
  assert.equal(inspectBundledMirror(`<MPD><Period /></MPD>`).ok, false);
  assert.equal(inspectBundledMirror(`#EXTM3U\n#EXTINF:-1,ANTV\n${bad}\n`).ok, false);
  assert.equal(inspectBundledMirror(`#EXTM3U\n#EXTINF:-1,Legitimate\nrelative.m3u8\n`, { baseUrl: 'https://media.example/' }).ok, false);
  assert.equal(inspectBundledMirror(`#EXTM3U\n#EXTINF:-1,Legitimate\n${good} #EXTINF:-1,Second\n${good}\n`).ok, false);
  const oversized = `#EXTM3U\n${Array.from({ length: 30001 }, (_, index) => `#EXTINF:-1,Channel ${index}\nhttps://media.example/${index}.m3u8`).join('\n')}\n`;
  assert.equal(inspectBundledMirror(oversized).ok, false);
  const accepted = inspectBundledMirror(`#EXTM3U\n#EXTINF:-1,Legitimate\n${good}\n`);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.channels, 1);
});

test('sync curates raw provider and TVRI labels while preserving playback directives', () => {
  const bandung = 'https://bandung.staratv.id/hls/0/stream.m3u8';
  const jateng = 'https://ott-balancer.tvri.go.id/live/eds/Jateng/hls/Jateng.m3u8';
  const input = `#EXTM3U\n#EXTINF:-1 tvg-id="wrong" tvg-logo="https://example.com/wrong.png" group-title="Sport" http-user-agent="OTT Test",Stara TV Jakarta\n#EXTVLCOPT:http-referrer=https://example.com/\n${bandung}\n#EXTINF:-1 tvg-id="TVRI.id" tvg-start="1" group-title="Event",TVRI Nasional (720p)\n${jateng}\n#EXTINF:-1 group-title="News",Other\nhttps://media.example/other.m3u8\n`;
  assert.equal(inspectBundledMirror(input).ok, true);
  const result = curateKnownMirrorIdentities(input);
  assert.equal(result.corrected, 2);
  assert.match(result.content, /group-title="TV Indonesia" http-user-agent="OTT Test",Stara TV Bandung/);
  assert.match(result.content, /#EXTVLCOPT:http-referrer=https:\/\/example\.com\//);
  assert.match(result.content, /group-title="TV Indonesia",TVRI Jawa Tengah \(720p\)/);
  assert.match(result.content, /group-title="News",Other/);
  assert.doesNotMatch(result.content, /tvg-id|tvg-logo|tvg-start/);
  const checked = inspectBundledMirror(result.content);
  assert.equal(checked.ok, true);
  assert.equal(checked.channels, 3);
  assert.equal(curateKnownMirrorIdentities(result.content).corrected, 0);
});

test('bundled mirrors are already curated and can be synced without undoing the raw identity fixes', () => {
  for (const file of fs.readdirSync('public/katalog').filter(name => name.endsWith('.m3u'))) {
    const input = fs.readFileSync(`public/katalog/${file}`, 'utf8');
    assert.equal(inspectBundledMirror(input).ok, true, `${file} must have a safely curatable layout`);
    const curated = curateKnownMirrorIdentities(input);
    assert.equal(curated.corrected, 0, `${file} must retain corrected TVRI/provider metadata`);
    assert.equal(curated.content, input);
  }
});

test('pruning removes blocked entries with their directives without affecting the next channel', () => {
  const bad = 'https://op-flashcon-digdayahd-1.dens.tv/s/s07/01.m3u8';
  const good = 'https://media.example/legitimate.m3u8';
  const input = `#EXTM3U\n#KODIPROP:inputstream.adaptive.license_key=bad-secret\n#EXTINF:-1,ANTV\n${bad}\n#EXTINF:-1,Legitimate\n${good}\n`;
  const result = pruneQuarantinedM3u(input);
  assert.equal(result.removed, 1);
  assert.doesNotMatch(result.content, /bad-secret|ANTV|s07/);
  const channels = parseM3U(result.content).channels;
  assert.deepEqual(channels.map(channel => channel.name), ['Legitimate']);
  assert.equal(channels[0].drm, undefined);
});
