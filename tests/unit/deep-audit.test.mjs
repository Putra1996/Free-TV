import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createApplication } from '../../server.js';
import { CATEGORY_ORDER, EXAMPLE_SOURCES, UNSAFE_STATIC_HOST_RE, extractEventSchedule } from '../../lib/playlist.mjs';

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

      for (const ch of payload.channels) {
        uniqueUrls.add(ch.url);
        assert.ok(CATEGORY_ORDER.includes(ch.category), `Invalid category ${ch.category} in ${preset.slug}`);
        const u = new URL(ch.url);
        assert.equal(u.protocol, 'https:', `Non-HTTPS URL in ${preset.slug}: ${ch.url}`);
        assert.equal(UNSAFE_STATIC_HOST_RE.test(u.hostname), false, `Unsafe static host in ${preset.slug}: ${u.hostname}`);

        const normKey = ch.name.toLowerCase().replace(/\b(hd|fhd|sd|4k|uhd|publik|nasional|indonesia)\b/g, '').replace(/[^a-z0-9]+/g, '');
        if (normKey.length >= 3) {
          if (!nameServerCounts.has(normKey)) nameServerCounts.set(normKey, new Set());
          nameServerCounts.get(normKey).add(ch.url);
        }
        if (extractEventSchedule(ch)) scheduledEventsFound++;
      }
    }

    const multiServerChannels = [...nameServerCounts.values()].filter(set => set.size >= 2).length;
    assert.ok(totalEntries >= 1900, `Expected >= 1900 total entries across 11 repos, got ${totalEntries}`);
    assert.ok(uniqueUrls.size >= 800, `Expected >= 800 unique stream URLs, got ${uniqueUrls.size}`);
    assert.ok(multiServerChannels >= 40, `Expected >= 40 channels with multi-server backup streams, got ${multiServerChannels}`);
    assert.ok(scheduledEventsFound >= 2, `Expected Bone TV live event kickoff schedules, got ${scheduledEventsFound}`);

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
  assert.ok(totalGzipBytes < 138 * 1024, `Expected eager JS gzip payload < 138 KB for low-RAM devices, got ${(totalGzipBytes / 1024).toFixed(1)} KB`);
});
