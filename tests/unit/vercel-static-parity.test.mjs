import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  fetchResourceViaBridge,
  getBackupEdgeRelayUrl,
  getPlaybackEdgeRelayUrl,
  hasBackgroundProbeRelay,
  resetRelayStateForTests,
  resolveEdgeRelayUrl,
  setCloudflareRelayUrl,
  setCustomRelayUrl,
  setPagesRelayEnabled,
} from '../../src/lib/https-relay.js';
import { setEdgeRelayForTests, setStaticHostForTests } from '../../src/lib/runtime.js';

const root = path.resolve(import.meta.dirname, '../..');
const WORKER = 'https://lively-meadow-c248.puraputra04.workers.dev';
const VERCEL = 'https://free-tv-seven.vercel.app';
const SAME_ORIGIN = `${VERCEL}/api/relay`;
const DIRECT_SOURCE = 'https://cdn.example/live/index.m3u8';
const IPTV_SOURCE = 'http://103.165.207.108:8000/play/a004/index.m3u8';
const MANIFEST = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nsegment.ts\n';

async function withVercelDeployment(run) {
  const previous = {
    location: globalThis.location,
    flag: globalThis.__TIVORA_CLOUDFLARE_RELAY__,
    pagesFlag: globalThis.__TIVORA_PAGES_RELAY__,
  };
  globalThis.location = {
    protocol: 'https:',
    hostname: 'free-tv-seven.vercel.app',
    pathname: '/',
    origin: VERCEL,
  };
  globalThis.__TIVORA_CLOUDFLARE_RELAY__ = true;
  globalThis.__TIVORA_PAGES_RELAY__ = true;
  setStaticHostForTests(true);
  setEdgeRelayForTests(true);
  setCustomRelayUrl('');
  setCloudflareRelayUrl('');
  setPagesRelayEnabled(true);
  try {
    await run();
  } finally {
    setCustomRelayUrl('');
    setCloudflareRelayUrl('');
    setPagesRelayEnabled(true);
    resetRelayStateForTests();
    setEdgeRelayForTests(null);
    setStaticHostForTests(false);
    globalThis.location = previous.location;
    if (previous.flag === undefined) delete globalThis.__TIVORA_CLOUDFLARE_RELAY__;
    else globalThis.__TIVORA_CLOUDFLARE_RELAY__ = previous.flag;
    if (previous.pagesFlag === undefined) delete globalThis.__TIVORA_PAGES_RELAY__;
    else globalThis.__TIVORA_PAGES_RELAY__ = previous.pagesFlag;
  }
}

test('the static Vercel build opts into the Cloudflare relay', () => {
  const html = fs.readFileSync(path.join(root, 'dist/index.html'), 'utf8');
  assert.match(html, /__TIVORA_CLOUDFLARE_RELAY__/, 'dist/index.html must enable the Cloudflare relay flag');
});

test('Vercel deployment follows direct -> Cloudflare -> Vercel order', async () => {
  await withVercelDeployment(async () => {
    // Cloudflare adalah relay utama untuk target yang port-nya didukung.
    assert.equal(getPlaybackEdgeRelayUrl(DIRECT_SOURCE), WORKER);
    assert.equal(resolveEdgeRelayUrl(DIRECT_SOURCE), WORKER);
    // Relay same-origin Vercel disiapkan sebagai cadangan.
    assert.equal(getBackupEdgeRelayUrl(DIRECT_SOURCE), SAME_ORIGIN);
    // Port :8000 hanya bisa lewat Vercel karena Worker menolaknya.
    assert.equal(resolveEdgeRelayUrl(IPTV_SOURCE), SAME_ORIGIN);
    assert.equal(getBackupEdgeRelayUrl(IPTV_SOURCE), '');
    // Probe latar belakang tetap memakai Cloudflare, bukan fungsi Vercel.
    assert.equal(hasBackgroundProbeRelay(), true);
    // Sumber yang bisa diputar langsung tidak menyentuh relay sama sekali.
    const requests = [];
    const result = await fetchResourceViaBridge(DIRECT_SOURCE, {
      fetchImpl: async url => {
        requests.push(String(url));
        return new Response(MANIFEST, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
      },
      expectManifest: true,
    });
    assert.equal(result.via, 'direct');
    assert.deepEqual(requests, [DIRECT_SOURCE]);
  });
});

test('Vercel standby requests carry proxy=1 when Cloudflare is down', async () => {
  await withVercelDeployment(async () => {
    const requests = [];
    const result = await fetchResourceViaBridge(DIRECT_SOURCE, {
      fetchImpl: async url => {
        const target = String(url);
        requests.push(target);
        if (target === DIRECT_SOURCE) throw new TypeError('Failed to fetch');
        if (target.startsWith(WORKER)) throw new TypeError('Failed to fetch');
        return new Response(MANIFEST, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
      },
      expectManifest: true,
    });
    assert.equal(result.via, 'edge-relay-backup');
    const standbyRequest = requests.find(url => url.startsWith(SAME_ORIGIN));
    assert.ok(standbyRequest, requests.join('\n'));
    assert.match(standbyRequest, /proxy=1/, 'standby relay must not bounce back to the failing Worker');
  });
});
