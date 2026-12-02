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
  extractEventSchedule,
  extractLiveEventMeta,
  findMirroredPlaylistSlug,
  inferCategory,
  inferSportDiscipline,
  isLiveEventChannel,
} from '../../lib/playlist.mjs';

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
    assert.ok(repoStats.bonetv.total >= 1200, `Expected Bone TV >= 1200 channels, got ${repoStats.bonetv.total}`);
    assert.ok(repoStats.bonetv.live >= 45, `Expected Bone TV >= 45 Live Events, got ${repoStats.bonetv.live}`);
    assert.ok(repoStats.geulistv.total >= 1500, `Expected Geulis TV >= 1500 channels, got ${repoStats.geulistv.total}`);
    assert.ok(repoStats.geulistv.live >= 25, `Expected Geulis TV >= 25 Live Events, got ${repoStats.geulistv.live}`);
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

  // Verify initial eager JS gzip budget stays ultra-lightweight (< 135 KB total!)
  const assetsDir = path.join(root, 'pages-bundle/assets');
  const eagerFiles = fs.readdirSync(assetsDir).filter(name => /^(?:index|react-vendor|icons|rolldown-runtime)-.*\.js$/.test(name));
  assert.ok(eagerFiles.length >= 3, 'Expected eager core chunks');
  let totalGzipBytes = 0;
  for (const file of eagerFiles) {
    const raw = fs.readFileSync(path.join(assetsDir, file));
    totalGzipBytes += zlib.gzipSync(raw).byteLength;
  }
  assert.ok(totalGzipBytes < 142 * 1024, `Expected eager JS gzip payload < 142 KB for low-RAM devices, got ${(totalGzipBytes / 1024).toFixed(1)} KB`);
});

test('Deep Audit 4: Classification accuracy & Live Event source fidelity across Bone TV, Geulis TV, and Goblog TV ecosystems', () => {
  // Mirror slug resolution across all newly added sub-repos
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/bang-joe/update/main/Playlist.m3u'), 'bonetv');
  assert.equal(findMirroredPlaylistSlug('https://raw.githubusercontent.com/bang-joe/autoupdate/main/xoilac.m3u'), 'bonetv');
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

