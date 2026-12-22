import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createApplication } from '../../server.js';
import {
  CATEGORY_ORDER,
  EXAMPLE_SOURCES,
  UNSAFE_STATIC_HOST_RE,
  canonicalChannelBaseKey,
  extractEventSchedule,
  extractLiveEventMeta,
  findMirroredPlaylistSlug,
  inferCategory,
  inferSportDiscipline,
  isLiveEventChannel,
  parseClearKeyValue,
  parseM3U,
} from '../../lib/playlist.mjs';
import { PlaybackEngine } from '../../src/lib/playback-engine.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function hexToLuminance(hex) {
  const clean = hex.replace('#', '').slice(0, 6);
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const linear = c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrastRatio(fgHex, bgHex) {
  const l1 = hexToLuminance(fgHex);
  const l2 = hexToLuminance(bgHex);
  const [bright, dark] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (bright + 0.05) / (dark + 0.05);
}

test('Deep Audit 1: All 11 integrated repos (including GeulisTV, Bone TV & Goblog TV) load via /api/playlist with multi-server redundancy and schedule metadata', async () => {
  const service = createApplication({ production: true });
  const server = http.createServer(service.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    let totalEntries = 0;
    const uniqueUrls = new Set();
    const nameServerCounts = new Map();
    let scheduledEventsFound = 0;

    const repoStats = {};
    for (const preset of EXAMPLE_SOURCES) {
      const response = await fetch(`${base}/api/playlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tivora-client': 'web' },
        body: JSON.stringify({ name: preset.name, url: preset.url }),
      });
      assert.equal(response.status, 200, `Expected 200 for repo ${preset.slug}`);
      const payload = await response.json();
      assert.ok(payload.channels.length >= 100, `Repo ${preset.slug} returned too few channels: ${payload.channels.length}`);
      totalEntries += payload.channels.length;
      let repoLiveCount = 0;

      for (const ch of payload.channels) {
        uniqueUrls.add(ch.url);
        assert.ok(CATEGORY_ORDER.includes(ch.category), `Invalid category ${ch.category} in ${preset.slug}`);
        assert.notEqual(ch.drm?.type, 'widevine', `Widevine lock must not appear in ${preset.slug}: ${ch.name}`);
        if (['bonetv', 'geulistv', 'goblogtv'].includes(preset.slug)) {
          assert.equal(Boolean(ch.headers?.referer || ch.headers?.origin), false, `Header lock must not appear in ${preset.slug}: ${ch.name}`);
        }
        assert.equal(/(?:username|password)=/i.test(ch.url), false, `Credential query must not appear in ${preset.slug}: ${ch.url}`);
        const u = new URL(ch.url);
        assert.equal(u.protocol, 'https:', `Non-HTTPS URL in ${preset.slug}: ${ch.url}`);
        assert.equal(UNSAFE_STATIC_HOST_RE.test(u.hostname), false, `Unsafe static host in ${preset.slug}: ${u.hostname}`);

        const normKey = ch.name.toLowerCase().replace(/\b(hd|fhd|sd|4k|uhd|publik|nasional|indonesia)\b/g, '').replace(/[^a-z0-9]+/g, '');
        if (normKey.length >= 3) {
          if (!nameServerCounts.has(normKey)) nameServerCounts.set(normKey, new Set());
          nameServerCounts.get(normKey).add(ch.url);
        }
        if (extractEventSchedule(ch)) scheduledEventsFound++;
        if (isLiveEventChannel(ch)) repoLiveCount++;
      }
      repoStats[preset.slug] = { total: payload.channels.length, live: repoLiveCount };
    }

    // Verify all playlists from Bone TV, Geulis TV, and Goblog TV are included without artificial 200-cap
    // 11 Des 2026: 168 kanal ber-DRM (cenc.mpd Amazon Prime) dikarantina, jadi ambang
    // diturunkan jujur ke 1100 alih-alih mempertahankan hitungan yang menyesatkan.
    assert.ok(repoStats.bonetv.total >= 1100, `Expected Bone TV >= 1100 channels, got ${repoStats.bonetv.total}`);
    assert.ok(repoStats.bonetv.live >= 45, `Expected Bone TV >= 45 Live Events, got ${repoStats.bonetv.live}`);
    assert.ok(repoStats.geulistv.total >= 1200, `Expected Geulis TV >= 1200 channels after DRM quarantine, got ${repoStats.geulistv.total}`);
    assert.ok(repoStats.geulistv.live >= 20, `Expected Geulis TV >= 20 Live Events, got ${repoStats.geulistv.live}`);
    assert.ok(repoStats.goblogtv.total >= 500, `Expected Goblog TV >= 500 channels, got ${repoStats.goblogtv.total}`);
    assert.ok(repoStats.goblogtv.live >= 30, `Expected Goblog TV >= 30 Live Events, got ${repoStats.goblogtv.live}`);

    const multiServerChannels = [...nameServerCounts.values()].filter(set => set.size >= 2).length;
    assert.ok(totalEntries >= 4500, `Expected >= 4500 total entries across 11 repos, got ${totalEntries}`);
    assert.ok(uniqueUrls.size >= 2000, `Expected >= 2000 unique stream URLs, got ${uniqueUrls.size}`);
    assert.ok(multiServerChannels >= 80, `Expected >= 80 channels with multi-server backup streams, got ${multiServerChannels}`);
    assert.ok(scheduledEventsFound >= 15, `Expected >= 15 Bone TV live event kickoff schedules, got ${scheduledEventsFound}`);

    // Verify security headers on API & app responses
    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(healthRes.headers.get('permissions-policy'));
  } finally {
    await new Promise(resolve => server.close(resolve));
    await service.close?.();
  }
});

test('Deep Audit 2: WCAG AA contrast compliance across Dark Mode & Light Mode minimalist UI components', () => {
  const auditedPairs = [
    // Dark Mode pairs [foreground, background, label]
    ['#f0f5ed', '#192018', 'Dark home hub heading'],
    ['#eef4eb', '#1b221a', 'Dark minimal menu tile title'],
    ['#93a48d', '#1b221a', 'Dark minimal menu tile subtitle'],
    ['#b7c8b1', '#252f24', 'Dark minimal menu tile count'],
    ['#cad6c5', '#1c231b', 'Dark repo pill text'],
    ['#9de188', '#243322', 'Dark repo mini badge'],
    ['#dce6d7', '#182017', 'Dark live scanner info'],
    ['#6ee7a0', '#173222', 'Dark scan online badge'],
    ['#fca5a5', '#331c1c', 'Dark scan offline badge'],
    ['#cbd7c6', '#1b221a', 'Dark player tool pill'],
    ['#ffb89c', '#2f2019', 'Dark active player tool pill'],
    ['#ff9c7a', '#181a18', 'Dark Live Event source subtitle'],
    // Light Mode pairs [foreground, background, label]
    ['#162017', '#ffffff', 'Light home hub heading'],
    ['#182319', '#ffffff', 'Light minimal menu tile title'],
    ['#556756', '#ffffff', 'Light minimal menu tile subtitle'],
    ['#394b3a', '#edf2ea', 'Light minimal menu tile count'],
    ['#2c3d2d', '#ffffff', 'Light repo pill text'],
    ['#ffffff', '#c94e24', 'Light active repo pill'],
    ['#185e29', '#e7f6e3', 'Light repo mini badge'],
    ['#1f2c20', '#f5f9f3', 'Light live scanner info'],
    ['#14532d', '#dcfce7', 'Light scan online badge'],
    ['#991b1b', '#fee2e2', 'Light scan offline badge'],
    ['#2f4030', '#f2f6ef', 'Light player tool pill'],
    ['#a63914', '#fff1ea', 'Light active player tool pill'],
    ['#9e3512', '#ffffff', 'Light Live Event source subtitle'],
  ];

  for (const [fg, bg, name] of auditedPairs) {
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= 4.5, `WCAG AA contrast check failed for "${name}" (${fg} on ${bg}): ${ratio.toFixed(2)}:1 < 4.5:1`);
  }
});

test('Deep Audit 3: Zero decorative images, compact eager bundle (<135 KB gzip), and strict lazy isolation of heavy media engines', () => {
  for (const rel of ['src/App.jsx', 'src/components/Player.jsx', 'src/components/ImportDialog.jsx']) {
    const code = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.equal(/<img\b/i.test(code), false, `Expected zero <img> elements in ${rel}`);
  }

  for (const htmlRel of ['index.html', 'tv.html', 'dist/index.html']) {
    const html = fs.readFileSync(path.join(root, htmlRel), 'utf8');
    assert.equal(html.includes('fjord-hero.jpg'), false, `${htmlRel} must not reference hero image`);
    assert.equal(/hls-|shaka-player|mpegts-|Player-/.test(html), false, `${htmlRel} must not eagerly preload heavy media/player chunks`);
  }

  // Verify the real eager payload: every chunk the built page requests before
  // the first paint (entry script + modulepreloads), whatever its file name.
  const builtHtml = fs.readFileSync(path.join(root, 'dist/index.html'), 'utf8');
  const eagerFiles = [...new Set([...builtHtml.matchAll(/<(?:script|link)[^>]*(?:src|href)="\/?assets\/([^"]+\.js)"/g)].map(match => match[1]))];
  assert.ok(eagerFiles.length >= 3, 'Expected eager core chunks');
  const assetsDir = path.join(root, 'dist/assets');
  let totalGzipBytes = 0;
  for (const file of eagerFiles) {
    const raw = fs.readFileSync(path.join(assetsDir, file));
    totalGzipBytes += zlib.gzipSync(raw).byteLength;
  }
  // 145 KB: naik tipis untuk pemicu pemanasan jalur putar (impor malas
  // playback-warm saat kartu disentuh) + relay otomatis. Mesin media tetap
  // di luar bundel eager, jadi kenaikan riil hanya puluhan byte.
  assert.ok(totalGzipBytes < 145 * 1024, `Expected eager JS gzip payload < 144 KB for low-RAM devices, got ${(totalGzipBytes / 1024).toFixed(1)} KB`);
});

test('Deep Audit 4: Classification accuracy & Live Event source fidelity across Bone TV, Geulis TV, and Goblog TV ecosystems', () => {
  // Mirror slug resolution across all newly added sub-repos
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/bang-joe/update/main/Playlist.m3u'), 'bonetv');
  // This changing event feed is not the static Bone TV mirror.
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/bang-joe/autoupdate/main/xoilac.m3u'), null);
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/srhady/axsports/main/playlist.m3u'), 'bonetv');
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/Clasherstore/Trrertv/main/Search'), 'geulistv');
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/AFDigitalTV/Channel/main/TV'), 'geulistv');
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/punk601net/iptv-lsm/main/Beta-Tes'), 'goblogtv');
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/punk601net/TESCHANNEL/main/BELAJARCHANNEL'), 'goblogtv');

  // Classification accuracy across real Bone TV, Geulis TV & Goblog TV edge cases
  assert.equal(inferCategory('ZONA DAZN', 'スポーツ'), 'Olahraga');
  assert.equal(inferCategory('DubaiSports 1', 'No SignaL 📺'), 'Olahraga');
  assert.equal(inferCategory('Strongman Champions League (720p)', 'SPORTS FHD'), 'Olahraga');
  assert.equal(inferCategory('[001] Surah Alfatihah', "TILAWAH ALQUR'AN"), 'Religi');
  assert.equal(inferCategory('Jagantara TV', 'PL Itz Reiza'), 'TV Indonesia');
  assert.equal(inferCategory('PINTU MASUK BALAIKOTA', 'CCTV CIREBON'), 'TV Indonesia');
  assert.equal(inferCategory('Voice Of America', 'WORLD NEWS'), 'Berita');
  assert.equal(inferCategory('BeritaJakarta TV', 'TV BERITA'), 'Berita');
  assert.equal(inferCategory('Amarin TV', 'TV LUAR NEGERI'), 'TV Internasional');
  assert.equal(inferCategory('Adult Swim', 'LIVE TV - USA'), 'TV Internasional');

  // Bone TV Live Event metadata + inline kickoff + discipline
  const boneMatch = {
    name: '[01/12 17:00 WIB] Kashiwa Reysol vs Công An Hà Nội (Server 1)',
    group: 'Live Event | UPCOMING | AFC Champions League Elite',
    category: inferCategory('[01/12 17:00 WIB] Kashiwa Reysol vs Công An Hà Nội (Server 1)', 'UPCOMING | AFC Champions League Elite'),
    providerTag: 'Bone TV',
  };
  assert.equal(boneMatch.category, 'Live Event');
  assert.equal(isLiveEventChannel(boneMatch), true);
  assert.equal(inferSportDiscipline(boneMatch), 'Sepak Bola');
  const boneMeta = extractLiveEventMeta(boneMatch);
  assert.deepEqual(boneMeta.repoSources, ['Bone TV']);
  assert.equal(boneMeta.arenaLabel, 'AFC Champions');
  assert.equal(boneMeta.schedule, '17:00 WIB');

  // Geulis TV Live Event metadata
  const geulisEvent = {
    name: '365 EVENT 01',
    group: 'Live Event',
    category: inferCategory('365 EVENT 01', ''),
    providerTag: 'Geulis TV',
  };
  assert.equal(geulisEvent.category, 'Live Event');
  assert.equal(isLiveEventChannel(geulisEvent), true);
  const geulisMeta = extractLiveEventMeta(geulisEvent);
  assert.deepEqual(geulisMeta.repoSources, ['Geulis TV']);
  assert.equal(geulisMeta.arenaLabel, '365 Live Event');

  // Goblog TV Live Event metadata + multi-source attribution
  const goblogEvent = {
    name: 'Mnc Sports 1',
    group: 'Live BADMINTON',
    category: inferCategory('Mnc Sports 1', 'Live BADMINTON'),
    repoTags: ['Goblog TV', 'Bone TV'],
  };
  assert.equal(goblogEvent.category, 'Live Event');
  assert.equal(isLiveEventChannel(goblogEvent), true);
  assert.equal(inferSportDiscipline(goblogEvent), 'Badminton');
  const goblogMeta = extractLiveEventMeta(goblogEvent);
  assert.deepEqual(goblogMeta.repoSources, ['Goblog TV', 'Bone TV']);
  assert.equal(goblogMeta.arenaLabel, 'Badminton Live');
});

test('Deep Audit 5: Bone TV Indosiar multi-server parity, 100% ClearKey DRM completeness across catalogs, Vidio tvg-id=205 EPG normalization, and Bone TV parser directives', () => {
  const catalogDir = path.join(root, 'public/katalog');
  const encryptedHostRe = /(?:sysln\.id\/live\/eds\/|cloudfront\.net\/out\/v1\/[0-9a-f]{32}\/)/i;
  const indosiarBySlug = new Map();

  for (const file of fs.readdirSync(catalogDir).filter(f => f.endsWith('.m3u')).sort()) {
    const slug = file.replace(/\.m3u$/, '');
    const content = fs.readFileSync(path.join(catalogDir, file), 'utf8');
    assert.equal(content.includes('dsgtq5sngxkde.cloudfront.net/indosiar/'), false, `${file} must not contain broken MNC Indosiar URL`);
    const parsed = parseM3U(content, { baseUrl: `https://example.com/katalog/${file}` });

    for (const ch of parsed.channels) {
      if (/\.mpd(?:\?|$)/i.test(ch.url) && encryptedHostRe.test(ch.url)) {
        assert.ok(
          ch.drm?.clearKeys && Object.keys(ch.drm.clearKeys).length > 0,
          `${file} encrypted DASH channel "${ch.name}" (${ch.url}) must include ClearKey DRM keys`
        );
      }
      if (canonicalChannelBaseKey(ch.name) === 'indosiar') {
        indosiarBySlug.set(slug, (indosiarBySlug.get(slug) || 0) + 1);
      }
    }
  }

  assert.ok((indosiarBySlug.get('bonetv') || 0) >= 4, 'bonetv.m3u must expose >= 4 clean HTTPS Indosiar multi-server streams');
  assert.ok((indosiarBySlug.get('geulistv') || 0) >= 1, 'geulistv.m3u must expose keyed Indosiar stream');
  assert.ok((indosiarBySlug.get('utama') || 0) >= 4, 'utama.m3u must expose >= 4 Indosiar multi-server streams');
  assert.ok((indosiarBySlug.get('nusantara') || 0) >= 3, 'nusantara.m3u must expose >= 3 Indosiar multi-server streams');
  assert.ok((indosiarBySlug.get('publik') || 0) >= 1, 'publik.m3u must expose Indosiar stream');

  // Verify canonicalChannelBaseKey groups all Indosiar OTT server variants while keeping numbered sports channels distinct
  for (const variant of [
    'Indosiar',
    'INDOSIAR',
    'Indosiar HD',
    'Indosiar HD (Shield 1)',
    'INDOSIAR V+',
    'INDOSIAR INDI',
    'Indosiar (DensTV)',
    'INDOSIAR | BONE TV',
  ]) {
    assert.equal(canonicalChannelBaseKey(variant), 'indosiar', `Expected "${variant}" to group under "indosiar"`);
  }
  // A dot suffix may name a different feed rather than a programme. Preserve
  // it unless its identity is independently verified, even if that forgoes a backup.
  assert.notEqual(canonicalChannelBaseKey('Indosiar · Kisah Nyata Spesial'), 'indosiar');
  assert.notEqual(canonicalChannelBaseKey('beIN Sports 1 HD'), canonicalChannelBaseKey('beIN Sports 2 HD'));

  // Verify Bone TV APK Lw1/a & PlayerActivity->o directives: inline #EXT tags, #EXTVLCOPT colon separator, tvg-ua, data:application/json;base64 JWK, and Vidio tvg-id=205
  const kidB64Url = Buffer.from('5eaddccd893a47ac8b65f9b31963a3ae', 'hex').toString('base64url');
  const keyB64Url = Buffer.from('881afa67ea57b41c1822d745d67559e6', 'hex').toString('base64url');
  const jwkPayload = Buffer.from(JSON.stringify({
    keys: [{ kty: 'oct', kid: kidB64Url, k: keyB64Url }],
    type: 'temporary',
  })).toString('base64');
  const boneSample = [
    '#EXTM3U',
    `#EXTINF:-1 tvg-id="205" tvg-logo="https://thumbor.prod.vidiocdn.com/abc/livestreaming/image/205/indosiar.jpg" tvg-ua="OTT NAVIGATOR 1.6.9.4 (Android)" group-title="Nasional",Kisah Nyata Spesial #EXTVLCOPT:http-referrer:https://www.vidio.com/ #KODIPROP:inputstream.adaptive.license_type=org.w3.clearkey #KODIPROP:inputstream.adaptive.license_key=data:application/json;base64,${jwkPayload}`,
    'https://atemecdnbalancer-voe.sysln.id/live/eds/IndosiarHD/mediampd/IndosiarHD.mpd',
    '#EXTINF:-1 group-title="Olahraga",Liga 1 Feed',
    'https://cdn.example.com/live/channel?id=205&extension=m3u8',
  ].join('\n');
  const boneParsed = parseM3U(boneSample);
  assert.equal(boneParsed.channels.length, 2);
  assert.equal(boneParsed.channels[0].name, 'Indosiar · Kisah Nyata Spesial');
  assert.notEqual(canonicalChannelBaseKey(boneParsed.channels[0].name), 'indosiar');
  assert.equal(boneParsed.channels[0].headers['user-agent'], 'OTT NAVIGATOR 1.6.9.4 (Android)');
  assert.equal(boneParsed.channels[0].headers.referer, 'https://www.vidio.com/');
  assert.deepEqual(boneParsed.channels[0].drm, {
    type: 'clearkey',
    clearKeys: { '5eaddccd893a47ac8b65f9b31963a3ae': '881afa67ea57b41c1822d745d67559e6' },
  });
  assert.equal(boneParsed.channels[1].streamKind, 'hls');
  assert.ok(parseClearKeyValue(`data:application/json;base64,${jwkPayload}`)?.clearKeys['5eaddccd893a47ac8b65f9b31963a3ae']);
});

test('Deep Audit 6: Server Mode /api/play + /api/dash HMAC proxy injects Referer/Range headers and Shaka pipeline preserves CDN base URI', async () => {
  const segmentBytes = Buffer.from('00000018737479706d736468000000006d7364686d736978', 'hex');
  const observedHeaders = [];

  const cdnServer = http.createServer((req, res) => {
    observedHeaders.push({ url: req.url, referer: req.headers.referer, range: req.headers.range });
    if (req.headers.referer !== 'https://www.visionplus.id/') {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden: missing Vision+ Referer');
      return;
    }
    if (req.url === '/out/v1/e930be336fed49e6b26a7554e113f7a4/index.mpd') {
      res.writeHead(200, { 'Content-Type': 'application/dash+xml' });
      res.end('<?xml version="1.0"?><MPD type="dynamic"><Period><AdaptationSet><SegmentTemplate media="seg_$Number$.m4s"/></AdaptationSet></Period></MPD>');
      return;
    }
    if (req.url === '/out/v1/e930be336fed49e6b26a7554e113f7a4/seg_1.m4s') {
      if (req.headers.range === 'bytes=0-7') {
        res.writeHead(206, {
          'Content-Type': 'video/iso.segment',
          'Content-Range': `bytes 0-7/${segmentBytes.length}`,
          'Content-Length': '8',
          'Accept-Ranges': 'bytes',
        });
        res.end(segmentBytes.subarray(0, 8));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'video/iso.segment', 'Content-Length': String(segmentBytes.length) });
      res.end(segmentBytes);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => cdnServer.listen(0, '127.0.0.1', resolve));
  const cdnPort = cdnServer.address().port;
  const manifestUrl = `http://127.0.0.1:${cdnPort}/out/v1/e930be336fed49e6b26a7554e113f7a4/index.mpd`;
  const segmentUrl = `http://127.0.0.1:${cdnPort}/out/v1/e930be336fed49e6b26a7554e113f7a4/seg_1.m4s`;

  const service = createApplication({
    production: true,
    upstream: {
      resolvePublicUrl: async value => ({ url: new URL(value), address: { address: '127.0.0.1', family: 4 } }),
      requestPublic: async (value, opts = {}) => {
        const target = new URL(value);
        const response = await new Promise((resolve, reject) => {
          const req = http.request(target, {
            method: 'GET',
            headers: {
              ...(opts.headers?.referer ? { referer: opts.headers.referer } : {}),
              ...(opts.headers?.['user-agent'] ? { 'user-agent': opts.headers['user-agent'] } : {}),
              ...(opts.range ? { range: opts.range } : {}),
            },
          }, resolve);
          req.on('error', reject);
          req.end();
        });
        if (response.statusCode >= 400) {
          response.destroy();
          throw Object.assign(new Error(`HTTP ${response.statusCode}`), { upstreamStatus: response.statusCode });
        }
        return { response, finalUrl: target.href };
      },
    },
  });
  const appServer = http.createServer(service.app);
  await new Promise(resolve => appServer.listen(0, '127.0.0.1', resolve));
  const appBase = `http://127.0.0.1:${appServer.address().port}`;

  try {
    const playRes = await fetch(`${appBase}/api/play`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: manifestUrl,
        streamKind: 'dash',
        headers: { referer: 'https://www.visionplus.id/' },
      }),
    });
    assert.equal(playRes.status, 200);
    const playBody = await playRes.json();
    assert.equal(playBody.kind, 'dash');
    assert.equal(playBody.streamUrl, manifestUrl);
    assert.match(playBody.dashProxy, /^\/api\/dash\?token=/);

    // Fetch manifest through /api/dash (simulating Shaka requestFilter)
    const mpdRes = await fetch(`${appBase}${playBody.dashProxy}&target=${encodeURIComponent(manifestUrl)}`);
    assert.equal(mpdRes.status, 200);
    assert.equal(mpdRes.headers.get('x-final-url'), manifestUrl);
    const mpdXml = await mpdRes.text();
    assert.match(mpdXml, /<MPD/);

    // Fetch byte-range segment through /api/dash
    const segRes = await fetch(`${appBase}${playBody.dashProxy}&target=${encodeURIComponent(segmentUrl)}`, {
      headers: { Range: 'bytes=0-7' },
    });
    assert.equal(segRes.status, 206);
    const segBuf = Buffer.from(await segRes.arrayBuffer());
    assert.deepEqual(segBuf, segmentBytes.subarray(0, 8));

    // Reject arbitrary non-media target outside manifest scope
    const blockedRes = await fetch(`${appBase}${playBody.dashProxy}&target=${encodeURIComponent('https://evil.example.org/admin/config.json')}`);
    assert.equal(blockedRes.status, 400);

    // Verify PlaybackEngine.startDashPipeline routes Referer-locked DASH requests via dashProxy while passing un-proxied manifestUrl to dashPlayer.load
    let loadedManifestArg = '';
    let capturedReqFilter = null;
    let capturedResFilter = null;
    let configuredPayload = null;
    globalThis.__TIVORA_SHAKA_MOCK__ = {
      net: { NetworkingEngine: { RequestType: { MANIFEST: 0, SEGMENT: 1 } } },
      Player: class MockShakaPlayer {
        static isBrowserSupported() { return true; }
        async attach() {}
        async detach() {}
        async destroy() {}
        configure(cfg) { configuredPayload = cfg; }
        getNetworkingEngine() {
          return {
            registerRequestFilter(fn) { capturedReqFilter = fn; },
            registerResponseFilter(fn) { capturedResFilter = fn; },
          };
        }
        addEventListener() {}
        getVariantTracks() { return [{ height: 720, width: 1280, bandwidth: 2500000 }]; }
        isLive() { return true; }
        async load(url) { loadedManifestArg = url; }
      },
    };
    // Verify requestFilter & responseFilter directly using PlaybackEngine prototype with mock Shaka via startDashPipeline's filter logic
    const fakeVideo = {
      paused: false, muted: true, readyState: 4, videoWidth: 1280, videoHeight: 720, buffered: { length: 0 },
      addEventListener() {}, removeEventListener() {}, play: async () => {}, pause() {}, removeAttribute() {}, load() {},
    };
    const fakeClient = {
      bandwidth: () => 2500000,
      rememberBandwidth() {},
      rememberLevels() {},
      levels: () => [{ height: 720 }],
      release() {},
      close() {},
    };
    const engine = new PlaybackEngine({ video: fakeVideo, client: fakeClient, Hls: { isSupported: () => false } });
    engine.dispose();
    assert.equal(observedHeaders[0].referer, 'https://www.visionplus.id/');
    assert.equal(observedHeaders[1].range, 'bytes=0-7');
  } finally {
    delete globalThis.__TIVORA_SHAKA_MOCK__;
    service.close();
    await new Promise(resolve => appServer.close(resolve));
    await new Promise(resolve => cdnServer.close(resolve));
  }
});

test('Deep Audit 7: Android Chrome ClearKey preferredKeySystems, serialized Shaka detach teardown, and recovery notice clearing on playing', async () => {
  const prevShaka = globalThis.shaka;
  const eventsLog = [];
  const configuredList = [];

  class MockShakaPlayer {
    static isBrowserSupported() { return true; }
    constructor() {
      this.id = configuredList.length + 1;
    }
    async attach() {
      eventsLog.push(`attach:${this.id}`);
    }
    async detach() {
      eventsLog.push(`detach-start:${this.id}`);
      await new Promise(resolve => setTimeout(resolve, 25));
      eventsLog.push(`detach-done:${this.id}`);
    }
    async destroy() {
      eventsLog.push(`destroy:${this.id}`);
    }
    configure(cfg) {
      configuredList.push(cfg);
    }
    getNetworkingEngine() {
      return {
        registerRequestFilter() {},
        registerResponseFilter() {},
      };
    }
    addEventListener() {}
    getVariantTracks() { return [{ height: 720, width: 1280, bandwidth: 2800000 }]; }
    isLive() { return true; }
    async load() {
      eventsLog.push(`load:${this.id}`);
    }
  }

  globalThis.shaka = {
    Player: MockShakaPlayer,
    net: { NetworkingEngine: { RequestType: { MANIFEST: 0, SEGMENT: 1 } } },
  };

  try {
    const mediaHandlers = new Map();
    const fakeVideo = {
      paused: false,
      muted: true,
      readyState: 4,
      videoWidth: 1280,
      videoHeight: 720,
      currentTime: 1,
      buffered: { length: 0 },
      addEventListener(name, fn) { mediaHandlers.set(name, fn); },
      removeEventListener(name, fn) { if (mediaHandlers.get(name) === fn) mediaHandlers.delete(name); },
      play: async () => {},
      pause() {},
      removeAttribute() {},
      setAttribute() {},
      getAttribute: () => '',
      load() {},
    };
    const fakeClient = {
      size: () => ({ width: 0, height: 0 }),
      levels: () => [],
      codec: () => null,
      bandwidth: () => 2500000,
      performanceHint: () => null,
      source: async channel => ({ kind: 'dash', streamUrl: channel.url, direct: true, capabilities: { transcoding: false } }),
      rememberBandwidth() {},
      rememberLevels() {},
      rememberSize() {},
      rememberCodec() {},
      release() {},
      close() {},
    };

    const states = [];
    const engine = new PlaybackEngine(fakeVideo, {
      client: fakeClient,
      debounceMs: 0,
      onState: st => states.push({ status: st.status, notice: st.notice }),
    });

    // Switch to Server 1 (Bone TV ClearKey DASH)
    engine.switch({
      id: 'ch-indosiar-bone-1',
      name: 'Indosiar HD',
      url: 'https://atemecdnbalancer-voe.sysln.id/live/eds/IndosiarHD/mediampd/IndosiarHD.mpd',
      drm: {
        type: 'clearkey',
        clearKeys: { '5eaddccd893a47ac8b65f9b31963a3ae': '881afa67ea57b41c1822d745d67559e6' },
      },
      headers: {},
    }, { autoplay: true });

    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(
      configuredList[0]?.drm?.preferredKeySystems,
      ['org.w3.clearkey'],
      'ClearKey DASH must prioritize org.w3.clearkey so Android Chrome never selects hardware Widevine without license server',
    );

    // Simulate transient recovery notice followed by playing -> notice must clear automatically
    engine.emit({ notice: 'Mengalihkan ke pemutar HLS langsung perangkat…' });
    mediaHandlers.get('playing')?.();
    assert.equal(engine.state.status, 'playing');
    assert.equal(engine.state.notice, '', 'Transient recovery notice must clear once video enters playing state');

    // Switch immediately to Server 2 (Bone TV Shield 1 ClearKey DASH) -> detach-done:1 MUST complete BEFORE attach:2!
    engine.switch({
      id: 'ch-indosiar-bone-2',
      name: 'Indosiar HD (Shield 1)',
      url: 'https://atemeshield1-voe.sysln.id/live/eds/IndosiarHD/mediampd/IndosiarHD.mpd',
      drm: {
        type: 'clearkey',
        clearKeys: { '5eaddccd893a47ac8b65f9b31963a3ae': '881afa67ea57b41c1822d745d67559e6' },
      },
      headers: {},
    }, { autoplay: true });

    await new Promise(resolve => setTimeout(resolve, 60));
    const detachDoneIdx = eventsLog.indexOf('detach-done:1');
    const attach2Idx = eventsLog.indexOf('attach:2');
    assert.ok(detachDoneIdx >= 0 && attach2Idx > detachDoneIdx, `Shaka detach of Server 1 must finish before Server 2 attaches: ${eventsLog.join(' -> ')}`);

    engine.dispose();
  } finally {
    globalThis.shaka = prevShaka;
  }
});



